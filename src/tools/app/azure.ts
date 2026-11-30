import { EXIT, ToolError, type Finding } from './output.js';
import { scrubText } from './redact.js';

export const ARM_ENDPOINT = 'https://management.azure.com';
export const ARM_RESOURCE = 'https://management.azure.com';
export const LOGS_ENDPOINT = 'https://api.loganalytics.io';
export const LOGS_RESOURCE = 'https://api.loganalytics.io';
export const SCM_RESOURCE = 'https://appservice.azure.com';

export interface StreamReader {
  read(): Promise<{ done: true; value?: undefined } | { done: false; value: Uint8Array }>;
  cancel(): Promise<void>;
}

export interface HttpResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  /** Raw bytes, for archives such as template tarballs. */
  arrayBuffer?(): Promise<ArrayBuffer>;
  /** Present on real fetch responses; used only for bounded streaming reads. */
  body?: { getReader(): StreamReader } | null;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string | Uint8Array; signal?: AbortSignal }) => Promise<HttpResponse>;
export type TokenProvider = (resource: string) => Promise<string>;

export interface AzureClientDeps {
  fetch: FetchLike;
  getToken: TokenProvider;
  sleep: (ms: number) => Promise<void>;
}

export interface RequestOptions {
  body?: unknown;
  /** Reads are retried on throttling and transient server errors; writes never are. */
  idempotent?: boolean;
  /** Sent as-is instead of JSON (for example a Kudu VFS file or a zip package). Set Content-Type in `headers`. */
  rawBody?: string | Uint8Array;
  headers?: Record<string, string>;
  /** Do not print service or transport error text when the request can carry setting values. */
  omitErrorDetails?: boolean;
}

const MAX_RETRIES = 3;

export class AzureError extends ToolError {
  constructor(
    readonly httpStatus: number,
    readonly azureCode: string,
    message: string,
    findings: Finding[] = [],
  ) {
    super(EXIT.azure, message, { findings, data: { httpStatus, code: azureCode } });
  }
}

export class AzureClient {
  constructor(private readonly deps: AzureClientDeps) {}

  arm<T>(method: string, path: string, apiVersion: string, options: RequestOptions = {}): Promise<T> {
    const separator = path.includes('?') ? '&' : '?';
    const url = `${ARM_ENDPOINT}${path}${separator}api-version=${encodeURIComponent(apiVersion)}`;
    return this.request<T>(method, url, ARM_RESOURCE, options);
  }

  async request<T>(method: string, url: string, resource: string, options: RequestOptions = {}): Promise<T> {
    return (await this.send(method, url, resource, options)).body as T;
  }

  /** Sends one request and returns status, the headers needed for polling, and the parsed body. Throws AzureError on failure. */
  async send(method: string, url: string, resource: string, options: RequestOptions = {}): Promise<AzureResponse> {
    const idempotent = options.idempotent ?? method.toUpperCase() === 'GET';
    const token = await this.deps.getToken(resource);
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json', ...options.headers };
    const body = options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
    if (body !== undefined && options.rawBody === undefined) headers['Content-Type'] = 'application/json';

    for (let attempt = 0; ; attempt++) {
      let response: HttpResponse;
      try {
        response = await this.deps.fetch(url, { method: method.toUpperCase(), headers, body });
      } catch (error) {
        if (idempotent && attempt < MAX_RETRIES) {
          await this.deps.sleep(backoff(attempt));
          continue;
        }
        const detail = options.omitErrorDetails ? '' : `: ${scrubText(String(error))}`;
        throw new AzureError(0, 'NetworkError', `Request to ${describeUrl(url)} failed${detail}`);
      }
      const text = await response.text();
      if (response.status >= 200 && response.status < 300) {
        return { status: response.status, headers: pickHeaders(response), body: parseBody(text) };
      }
      if (idempotent && attempt < MAX_RETRIES && (response.status === 429 || response.status >= 500)) {
        await this.deps.sleep(retryAfter(response) ?? backoff(attempt));
        continue;
      }
      throw toAzureError(response.status, options.omitErrorDetails ? undefined : text, url);
    }
  }

  /**
   * Opens a streaming GET and collects text until `durationMs` passes, `maxChars` is reached, or the server
   * closes the stream. `onOpen` runs once the stream is connected (for example to trigger the event to watch).
   */
  async stream(url: string, resource: string, durationMs: number, maxChars: number, onOpen?: () => void): Promise<StreamResult> {
    const token = await this.deps.getToken(resource);
    const controller = new AbortController();
    let response: HttpResponse;
    try {
      response = await this.deps.fetch(url, { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'text/plain' }, signal: controller.signal });
    } catch (error) {
      throw new AzureError(0, 'NetworkError', `Request to ${describeUrl(url)} failed: ${scrubText(String(error))}`);
    }
    if (response.status < 200 || response.status >= 300) throw toAzureError(response.status, await response.text(), url);
    onOpen?.();
    const reader = response.body?.getReader();
    if (!reader) return { text: await response.text(), ended: 'closed' };
    const decoder = new TextDecoder();
    const timeout = this.deps.sleep(durationMs).then(() => 'timeout' as const);
    let text = '';
    let ended: StreamResult['ended'] = 'closed';
    try {
      for (;;) {
        const next = await Promise.race([reader.read(), timeout]);
        if (next === 'timeout') {
          ended = 'timeout';
          break;
        }
        if (next.done) break;
        text += decoder.decode(next.value, { stream: true });
        if (text.length >= maxChars) {
          ended = 'limit';
          break;
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      controller.abort();
    }
    return { text, ended };
  }

  /**
   * Checks a write for completion, following Azure-AsyncOperation, Location, or ARM provisioningState.
   * resourceUrl is the original resource URL for PUT/PATCH when a provisioning state is the only signal.
   */
  async poll(accepted: AzureResponse, resource: string, timeoutMs: number, resourceUrl?: string): Promise<PollResult> {
    const acceptedStatus = accepted.status === 201 || accepted.status === 202;
    const asyncUrl = acceptedStatus ? accepted.headers['azure-asyncoperation'] : undefined;
    const location = acceptedStatus ? accepted.headers.location : undefined;
    const readState = (body: unknown): string | undefined => resource === ARM_RESOURCE ? provisioningState(body) : undefined;
    const state = readState(accepted.body);
    const hasPendingState = state !== undefined && !TERMINAL.has(state);
    const pollUrl = asyncUrl ?? location ?? (hasPendingState ? resourceUrl : undefined);
    if (!pollUrl) {
      if (state && TERMINAL.has(state)) return { done: true, status: state, body: accepted.body };
      if (accepted.status === 202 || hasPendingState) return { done: false, status: 'InProgress' };
      return { done: true, status: 'Succeeded', body: accepted.body };
    }
    let waitMs = retryAfterMs(accepted.headers['retry-after']) ?? DEFAULT_POLL_MS;
    let waited = 0;
    for (;;) {
      if (waited + waitMs > timeoutMs) return { done: false, status: 'InProgress', pollUrl };
      await this.deps.sleep(waitMs);
      waited += waitMs;
      const response = await this.send('GET', pollUrl, resource, { idempotent: true });
      waitMs = retryAfterMs(response.headers['retry-after']) ?? DEFAULT_POLL_MS;
      const status = asyncUrl ? operationStatus(response.body)
        : readState(response.body) ?? (location && resource === ARM_RESOURCE ? operationStatus(response.body) : undefined);
      if (status && TERMINAL.has(status)) return { done: true, status, body: response.body, pollUrl };
      if (location && !asyncUrl && !status && response.status !== 202) {
        return { done: true, status: 'Succeeded', body: response.body, pollUrl };
      }
    }
  }
}

export interface AzureResponse {
  status: number;
  /** Lower-case names; only the headers used for long-running operations. */
  headers: Record<string, string>;
  body: unknown;
}

export interface StreamResult {
  text: string;
  ended: 'timeout' | 'limit' | 'closed';
}

export interface PollResult {
  done: boolean;
  status: string;
  body?: unknown;
  pollUrl?: string;
}

const DEFAULT_POLL_MS = 5000;
const TERMINAL = new Set(['Succeeded', 'Failed', 'Canceled', 'Cancelled']);
const POLL_HEADERS = ['azure-asyncoperation', 'location', 'retry-after'];

function provisioningState(body: unknown): string | undefined {
  const resource = body as { properties?: { provisioningState?: unknown } } | undefined;
  const state = resource?.properties?.provisioningState;
  return typeof state === 'string' && state ? state : undefined;
}

function operationStatus(body: unknown): string | undefined {
  const status = (body as { status?: unknown } | undefined)?.status;
  return typeof status === 'string' && status ? status : undefined;
}

function pickHeaders(response: HttpResponse): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const name of POLL_HEADERS) {
    const value = response.headers.get(name);
    if (value) headers[name] = value;
  }
  return headers;
}

function parseBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function retryAfterMs(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const seconds = Number(raw);
  return Number.isFinite(seconds) ? Math.min(Math.max(seconds, 1), 30) * 1000 : undefined;
}

function backoff(attempt: number): number {
  return 1000 * 2 ** attempt;
}

function retryAfter(response: HttpResponse): number | undefined {
  return retryAfterMs(response.headers.get('retry-after') ?? undefined);
}

function describeUrl(url: string): string {
  const parsed = new URL(url);
  return `${parsed.host}${parsed.pathname}`;
}

function toAzureError(status: number, text: string | undefined, url: string): AzureError {
  let code = `Http${status}`;
  let message = text?.slice(0, 500);
  if (text) {
    try {
      const parsed = JSON.parse(text) as { error?: { code?: string; message?: string }; Code?: string; Message?: string };
      code = parsed.error?.code ?? parsed.Code ?? code;
      message = parsed.error?.message ?? parsed.Message ?? message;
    } catch {
      // Non-JSON error bodies are reported as text.
    }
  }
  const findings: Finding[] = [];
  if (status === 401) {
    findings.push({ severity: 'error', code: 'Unauthenticated', message: 'The Azure token was rejected.', fix: 'Run `az login` (or `azd auth login`) and retry.' });
  } else if (status === 403) {
    findings.push({ severity: 'error', code: 'Forbidden', message: 'The signed-in identity lacks permission for this operation.', fix: 'Ask for an Azure role that grants this action (Reader for reads, Contributor or Website Contributor for app writes).' });
  } else if (status === 404) {
    findings.push({ severity: 'error', code: 'NotFound', message: 'The resource or endpoint was not found.', fix: 'Check the app name, resource group, and subscription with `app find`.' });
  }
  return new AzureError(status, code, `Azure returned ${status} ${code} for ${describeUrl(url)}${message ? `: ${scrubText(message)}` : ''}`, findings);
}
