import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { boolFlag, intFlag, listFlag, stringFlag, type ParsedArgs } from '../args.js';
import { ARM_ENDPOINT, ARM_RESOURCE, AzureError, LOGS_RESOURCE, SCM_RESOURCE, type AzureResponse } from '../azure.js';
import { loadApiIndex, type ApiOperation } from '../api.js';
import { EXIT, ToolError, type Finding } from '../output.js';
import { redactResponse, scrubText } from '../redact.js';
import { isOutcomeUnknown, outcomeUnknown, requireApproval, type WritePlan } from './common.js';
import type { CommandSpec, ToolContext } from './types.js';

const METHODS = new Set(['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE']);
const MAX_OUTPUT_CHARS = 80_000;

interface Target {
  url: string;
  path: string;
  resource: string;
  kind: 'arm' | 'scm' | 'logs';
}

/** Accepts an ARM path or an https URL on an allowed Azure host, and picks the token audience for it. */
export function resolveTarget(raw: string): Target {
  const absolute = raw.startsWith('/') ? `${ARM_ENDPOINT}${raw}` : raw;
  let parsed: URL;
  try {
    parsed = new URL(absolute);
  } catch {
    throw new ToolError(EXIT.usage, `"${raw}" is not an ARM path (starting with /subscriptions or /providers) or an https URL.`);
  }
  if (parsed.protocol !== 'https:') throw new ToolError(EXIT.usage, 'Only https URLs are allowed.');
  const host = parsed.host.toLowerCase();
  const kind = host === 'management.azure.com' ? 'arm' : host === 'api.loganalytics.io' ? 'logs' : /\.scm\.([a-z0-9-]+\.)?azurewebsites\.net$/.test(host) ? 'scm' : undefined;
  if (!kind) {
    throw new ToolError(EXIT.usage, `Host ${host} is not allowed. Use management.azure.com (ARM), <app>.scm.azurewebsites.net (Kudu), or api.loganalytics.io.`);
  }
  const resource = kind === 'arm' ? ARM_RESOURCE : kind === 'logs' ? LOGS_RESOURCE : SCM_RESOURCE;
  return { url: absolute, path: parsed.pathname, resource, kind };
}

function templateRegex(template: string): RegExp {
  const pattern = template
    .split(/(\{[^}]+\})/)
    .map(part => {
      if (part === '{resourceUri}' || part === '{scope}') return '.+';
      if (/^\{[^}]+\}$/.test(part)) return '[^/]+';
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${pattern}$`, 'i');
}

/** Finds the pinned api-version for an ARM path from the bundled API index (most specific template wins). */
export function lookupApiVersion(operations: readonly ApiOperation[], method: string, path: string): string | undefined {
  const matches = operations
    .filter(operation => !operation.host && templateRegex(operation.path).test(path))
    .sort((a, b) => Number(b.method === method) - Number(a.method === method) || literalLength(b.path) - literalLength(a.path));
  return matches[0]?.apiVersion;
}

function literalLength(template: string): number {
  return template.replace(/\{[^}]+\}/g, '').length;
}

export function isReadRequest(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD') return true;
  if (method !== 'POST') return false;
  return /\/list[a-z]*$/i.test(path) || /\/query$/i.test(path) || /\/Microsoft\.ResourceGraph\/resources$/i.test(path);
}

const COLLECTION_PUT = /\/config\/(appsettings|connectionstrings|authsettingsv2|web|azurestorageaccounts|metadata)$/i;

function planFindings(method: string, path: string): Finding[] {
  const findings: Finding[] = [];
  if (method === 'PUT' && COLLECTION_PUT.test(path)) {
    findings.push({
      severity: 'warning',
      code: 'ReplacesCollection',
      message: 'PUT replaces the whole collection; anything not in the body is deleted.',
      fix: 'Read the current values first (for app settings: `rest POST <app>/config/appsettings/list`), merge, then send the full set. Prefer `settings set` when available.',
    });
  }
  if (method === 'DELETE') findings.push({ severity: 'warning', code: 'Delete', message: 'DELETE is R2: state what stops working and how to roll back before asking for approval.' });
  return findings;
}

async function readBody(args: ParsedArgs, context: ToolContext): Promise<unknown> {
  const source = stringFlag(args, 'body-file');
  if (source === undefined) return undefined;
  const text = await context.readInput(source);
  try {
    return JSON.parse(text);
  } catch {
    throw new ToolError(EXIT.usage, `--body-file ${source} is not valid JSON.`);
  }
}

function queryParams(pairs: readonly string[]): string[] {
  return pairs.map(pair => {
    const eq = pair.indexOf('=');
    if (eq <= 0) throw new ToolError(EXIT.usage, `--query must look like name=value, got "${pair}".`);
    return `${encodeURIComponent(pair.slice(0, eq))}=${encodeURIComponent(pair.slice(eq + 1))}`;
  });
}

function buildUrl(target: Target, method: string, context: ToolContext, explicitVersion: string | undefined, params: string[]): string {
  const hasVersion = /[?&]api-version=/i.test(target.url);
  if (target.kind === 'arm' && !hasVersion) {
    const indexPath = join(context.referencesDir, 'api-index.json');
    const version = explicitVersion ?? (existsSync(indexPath) ? lookupApiVersion(loadApiIndex(indexPath).operations, method, target.path) : undefined);
    if (!version) {
      throw new ToolError(EXIT.usage, `No pinned api-version for ${target.path}. Pass --api-version.`, {
        next: ['Find the operation and its version with `api find <words>`.'],
      });
    }
    params = [`api-version=${encodeURIComponent(version)}`, ...params];
  }
  if (params.length === 0) return target.url;
  return `${target.url}${target.url.includes('?') ? '&' : '?'}${params.join('&')}`;
}

interface WriteOutcome {
  status: number;
  operationStatus?: string;
  body: unknown;
  pending?: Finding;
}

/** Sends one approved write, polls it to a terminal state, and never resends when the outcome is unknown. */
async function sendWrite(context: ToolContext, method: string, url: string, target: Target, body: unknown, waitSeconds: number): Promise<WriteOutcome> {
  const display = scrubText(url.replace(ARM_ENDPOINT, ''));
  let response: AzureResponse;
  try {
    response = await context.client.send(method, url, target.resource, { body, idempotent: false });
  } catch (error) {
    if (isOutcomeUnknown(error)) throw outcomeUnknown(error as AzureError, `${method} ${display}`, 'changes --app <app> --since 15m` or `rest GET <resource>');
    throw error;
  }
  const resourceUrl = target.kind === 'arm' && (method === 'PUT' || method === 'PATCH') ? url : undefined;
  const result = await context.client.poll(response, target.resource, waitSeconds * 1000, resourceUrl);
  const operationStatus = result.pollUrl || !result.done ? result.status : undefined;
  if (!result.done) {
    return {
      status: response.status,
      operationStatus,
      body: response.body,
      pending: {
        severity: 'warning',
        code: 'OperationPending',
        message: result.pollUrl ? `Still running after ${waitSeconds}s.` : 'Not confirmed complete; Azure did not provide a polling endpoint.',
        fix: result.pollUrl ? `Check later with \`rest GET ${scrubText(result.pollUrl)}\`. Do not resend the write.` : 'Check the resource later. Do not resend the write.',
      },
    };
  }
  if (result.status !== 'Succeeded') {
    throw new ToolError(EXIT.azure, `${method} ${display} finished with status ${result.status}.`, { data: redactResponse(target.path, result.body) });
  }
  const finalBody = result.body !== undefined && result.pollUrl && !response.headers['azure-asyncoperation'] ? result.body : response.body;
  return { status: response.status, operationStatus, body: finalBody };
}
function fitOutput(body: unknown): { body: unknown; findings: Finding[] } {
  const size = JSON.stringify(body ?? null).length;
  if (size <= MAX_OUTPUT_CHARS) return { body, findings: [] };
  if (body && typeof body === 'object' && Array.isArray((body as { value?: unknown }).value)) {
    const items = (body as { value: unknown[] }).value;
    const kept: unknown[] = [];
    let used = 0;
    for (const item of items) {
      used += JSON.stringify(item).length;
      if (used > MAX_OUTPUT_CHARS) break;
      kept.push(item);
    }
    return {
      body: { ...(body as object), value: kept },
      findings: [{ severity: 'info', code: 'Truncated', message: `Showing ${kept.length} of ${items.length} items.`, fix: 'Narrow the request with --query $filter=... / $top=..., or a more specific path.' }],
    };
  }
  return {
    body: `${JSON.stringify(body).slice(0, MAX_OUTPUT_CHARS)}...`,
    findings: [{ severity: 'info', code: 'Truncated', message: `The response is ${size} characters; output was cut.`, fix: 'Request a narrower path or fewer properties.' }],
  };
}

interface BatchStep {
  method: string;
  path: string;
  apiVersion?: string;
  query?: string[];
  body?: unknown;
}

interface PreparedStep extends BatchStep {
  target: Target;
  url: string;
  display: string;
}

function parseBatch(text: string, source: string): BatchStep[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ToolError(EXIT.usage, `--file ${source} is not valid JSON.`);
  }
  if (!Array.isArray(raw) || raw.length === 0) throw new ToolError(EXIT.usage, `--file ${source} must be a non-empty JSON array of steps.`);
  return raw.map((item: unknown, index) => {
    const step = (item ?? {}) as Partial<Record<keyof BatchStep, unknown>>;
    const method = typeof step.method === 'string' ? step.method.toUpperCase() : '';
    const valid = METHODS.has(method)
      && typeof step.path === 'string'
      && (step.apiVersion === undefined || typeof step.apiVersion === 'string')
      && (step.query === undefined || (Array.isArray(step.query) && step.query.every(pair => typeof pair === 'string')));
    if (!valid) throw new ToolError(EXIT.usage, `Batch step ${index + 1} needs {"method": "PUT|PATCH|POST|DELETE|GET", "path": "<arm-path|https-url>"} with optional "apiVersion", "query": ["name=value"], and "body".`);
    return { method, path: step.path as string, apiVersion: step.apiVersion as string | undefined, query: step.query as string[] | undefined, body: step.body };
  });
}

function stepRef(step: PreparedStep): { method: string; path: string } {
  return { method: step.method, path: step.display };
}
export const restCommands: CommandSpec[] = [
  {
    name: 'rest',
    usage: 'rest <GET|POST|PUT|PATCH|DELETE> <arm-path|https-url> [--api-version <v>] [--query name=value]... [--body-file <file|->] [--approve] [--wait 120]',
    description: 'Call any Azure REST operation (fallback for tasks without a command). Fills api-version from the index, gates writes on --approve, polls long-running operations, never resends uncertain writes, and redacts secrets.',
    handler: async (args, context) => {
      const [rawMethod, rawUrl, ...extra] = args.positionals;
      const method = rawMethod?.toUpperCase();
      if (!method || !METHODS.has(method) || !rawUrl || extra.length > 0) {
        throw new ToolError(EXIT.usage, 'Usage: rest <METHOD> <arm-path|https-url>. Quote the path, and pass query parameters with --query name=value.');
      }
      const target = resolveTarget(rawUrl);
      const read = isReadRequest(method, target.path);
      const body = await readBody(args, context);
      const url = buildUrl(target, method, context, stringFlag(args, 'api-version'), queryParams(listFlag(args, 'query')));
      const display = scrubText(url.replace(ARM_ENDPOINT, ''));

      if (read) {
        const response = await context.client.send(method, url, target.resource, { body, idempotent: true });
        const fitted = fitOutput(redactResponse(target.path, response.body));
        return { summary: `${method} ${display} -> ${response.status}.`, data: { status: response.status, body: fitted.body }, findings: fitted.findings, next: [] };
      }

      const plan: WritePlan = { risk: method === 'DELETE' ? 'R2' : 'R1', impact: `${method} ${display}`, steps: [{ action: 'request', method, url: display, body }] };
      requireApproval(args, `rest ${method} ${rawUrl}`, plan, planFindings(method, target.path));
      const outcome = await sendWrite(context, method, url, target, body, intFlag(args, 'wait', 120, 1800));
      const fitted = fitOutput(redactResponse(target.path, outcome.body));
      return {
        summary: `${method} ${display} -> ${outcome.status}${outcome.operationStatus ? ` (${outcome.operationStatus})` : ''}.`,
        data: { status: outcome.status, operationStatus: outcome.operationStatus, body: fitted.body },
        findings: [...(outcome.pending ? [outcome.pending] : []), ...fitted.findings],
        next: boolFlag(args, 'lean') ? [] : ['Verify the change with one GET of the resource; do not repeat the write.'],
      };
    },
  },
  {
    name: 'rest batch',
    usage: 'rest batch --file <file|-> [--approve] [--wait 300]',
    description: 'Run several dependent REST writes (for example subnet, private endpoint, DNS zone, zone link, DNS zone group, public access off) with one approval. The file is a JSON array of {method, path, apiVersion?, query?, body?}. Steps run in order; each long-running write finishes before the next starts. Stops at the first failure and reports completed and not-run steps.',
    handler: async (args, context) => {
      const source = stringFlag(args, 'file');
      if (!source || args.positionals.length > 0) throw new ToolError(EXIT.usage, 'Usage: rest batch --file <file|->.');
      const steps: PreparedStep[] = parseBatch(await context.readInput(source), source).map(step => {
        const target = resolveTarget(step.path);
        const url = buildUrl(target, step.method, context, step.apiVersion, queryParams(step.query ?? []));
        return { ...step, target, url, display: scrubText(url.replace(ARM_ENDPOINT, '')) };
      });
      const writes = steps.filter(step => !isReadRequest(step.method, step.target.path));
      if (writes.length > 0) {
        const plan: WritePlan = {
          risk: writes.some(step => step.method === 'DELETE') ? 'R2' : 'R1',
          impact: `${writes.length} write(s) in order: ${writes.map(step => `${step.method} ${step.display.split('?')[0].split('/').slice(-2).join('/')}`).join(', ')}`,
          steps: steps.map(step => ({ action: 'request', method: step.method, url: step.display, body: step.body })),
        };
        requireApproval(args, 'rest batch --file <file>', plan, writes.flatMap(step => planFindings(step.method, step.target.path)));
      }

      const waitSeconds = intFlag(args, 'wait', 300, 1800);
      const completed: { method: string; path: string; status: number; operationStatus?: string }[] = [];
      for (const [index, step] of steps.entries()) {
        let pending: Finding | undefined;
        try {
          if (isReadRequest(step.method, step.target.path)) {
            const response = await context.client.send(step.method, step.url, step.target.resource, { body: step.body, idempotent: true });
            completed.push({ ...stepRef(step), status: response.status });
          } else {
            const outcome = await sendWrite(context, step.method, step.url, step.target, step.body, waitSeconds);
            pending = outcome.pending;
            if (!pending) completed.push({ ...stepRef(step), status: outcome.status, operationStatus: outcome.operationStatus });
          }
        } catch (error) {
          const failure = error instanceof ToolError ? error : new ToolError(EXIT.azure, String(error));
          const notRun = steps.slice(index + 1).map(stepRef);
          if (failure.options.findings?.some(finding => finding.code === 'OutcomeUnknown')) {
            throw new ToolError(failure.exitCode, `Batch stopped at step ${index + 1} of ${steps.length}: ${failure.message}`, {
              data: { completed, unknown: stepRef(step), notRun },
              findings: failure.options.findings,
              next: [...(failure.options.next ?? []), 'Read the unknown step\'s resource first. Include that step in a new batch only if the read shows the change is missing; then add the not-run steps.'],
            });
          }
          throw new ToolError(failure.exitCode, `Batch stopped at step ${index + 1} of ${steps.length}: ${failure.message}`, {
            data: { completed, failed: { ...stepRef(step), error: failure.message, detail: failure.options.data }, notRun },
            findings: failure.options.findings,
            next: [...(failure.options.next ?? []), 'Fix the failed step, then rerun a batch with only the failed and not-run steps. Completed steps are already applied.'],
          });
        }
        if (pending) {
          return {
            summary: `Batch paused at step ${index + 1} of ${steps.length}: the write is still running.`,
            data: { completed, pending: stepRef(step), notRun: steps.slice(index + 1).map(stepRef) },
            findings: [pending],
            next: ['Do not resend the pending write. Check it until it reports Succeeded, then run a batch with only the not-run steps. If it fails, fix it and include it again.'],
          };
        }
      }
      return {
        summary: `${completed.length} of ${steps.length} steps succeeded.`,
        data: { completed },
        findings: [],
        next: boolFlag(args, 'lean') ? [] : ['Verify the end state with one read (for example `app inspect` or one `rest GET`); do not repeat the writes.'],
      };
    },
  },
];