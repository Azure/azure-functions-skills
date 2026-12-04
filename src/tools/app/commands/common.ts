import { boolFlag, requireFlag, stringFlag, type ParsedArgs } from '../args.js';
import { ARM_ENDPOINT, ARM_RESOURCE, AzureError, type AzureClient } from '../azure.js';
import { EXIT, ToolError, type Finding } from '../output.js';
import { resolveApp, type AppTarget } from '../target.js';
import type { ToolContext } from './types.js';

const LRO_WAIT_MS = 300_000;

export const APP_HINT = 'Pass the Function App name or resource ID, for example --app my-func.';

export function appTarget(client: AzureClient, args: ParsedArgs, notFoundExitCode?: typeof EXIT.usage | typeof EXIT.precheck): Promise<AppTarget> {
  return resolveApp(client, {
    app: requireFlag(args, 'app', APP_HINT),
    resourceGroup: stringFlag(args, 'resource-group'),
    subscription: stringFlag(args, 'subscription'),
    slot: stringFlag(args, 'slot'),
    notFoundExitCode,
  });
}

/** R1: reversible change. R2: can break callers, lose data, or is hard to undo. */
export type Risk = 'R1' | 'R2';

export interface PlanStep {
  action: string;
  method: string;
  url: string;
  body?: unknown;
}

export interface WritePlan {
  risk: Risk;
  impact: string;
  steps: PlanStep[];
  rollback?: string;
  /** Per-entry summary for collection edits; values are redacted. */
  changes?: unknown[];
}

/** Stops with exit 5 and the plan unless the user already approved it (`--approve`). */
export function requireApproval(args: ParsedArgs, command: string, plan: WritePlan, findings: Finding[] = []): void {
  if (boolFlag(args, 'approve')) return;
  throw new ToolError(EXIT.approval, `${plan.risk} change needs approval: ${plan.impact}`, {
    data: plan,
    findings,
    next: [`If the user already approved this outcome in their request, run the same command now with --approve (\`${command} ... --approve\`) and report the change. Otherwise show the plan and wait for approval.`],
  });
}

/** True when a write may or may not have been applied (no response, or a server error). */
export function isOutcomeUnknown(error: unknown): boolean {
  return error instanceof AzureError && (error.httpStatus === 0 || error.httpStatus >= 500);
}

/** Converts an uncertain write failure into guidance that forbids resending it blindly. */
export function outcomeUnknown(error: AzureError, what: string, checkCommand: string): ToolError {
  return new ToolError(EXIT.azure, `${what}: the outcome is unknown (${error.azureCode}). Do not resend it.`, {
    data: error.options.data,
    findings: [
      ...(error.options.findings ?? []),
      { severity: 'error', code: 'OutcomeUnknown', message: `${what} may or may not have been applied.`, fix: `Check first with \`${checkCommand}\`; resend only if that shows the change is missing.` },
    ],
    next: [`Run \`${checkCommand}\` before deciding anything else.`],
  });
}

/** Polls a read until `done` returns true or `waitMs` passes. Returns the last value and whether it finished. */
export async function waitFor<T>(
  read: () => Promise<T | undefined>,
  done: (value: T, elapsedMs: number) => boolean,
  options: { sleep: (ms: number) => Promise<void>; waitMs: number; intervalMs: number },
): Promise<{ value?: T; done: boolean; elapsedMs: number }> {
  let elapsedMs = 0;
  let value: T | undefined;
  while (elapsedMs + options.intervalMs <= options.waitMs) {
    await options.sleep(options.intervalMs);
    elapsedMs += options.intervalMs;
    value = await read();
    if (value !== undefined && done(value, elapsedMs)) return { value, done: true, elapsedMs };
  }
  return { value, done: false, elapsedMs };
}

/** Sends one ARM write; waits for a long-running operation; never resends when the outcome is unknown. */
export async function writeArm(context: ToolContext, step: PlanStep, checkCommand: string, waitMs = LRO_WAIT_MS): Promise<void> {
  const url = `${ARM_ENDPOINT}${step.url}`;
  try {
    const response = await context.client.send(step.method, url, ARM_RESOURCE, { body: step.body });
    const result = await context.client.poll(response, ARM_RESOURCE, waitMs, step.method === 'PUT' || step.method === 'PATCH' ? url : undefined);
    if (!result.done) {
      const detail = result.pollUrl ? `still running after ${waitMs / 1000}s` : 'not confirmed complete; Azure did not provide a polling endpoint';
      throw new ToolError(EXIT.failed, `${step.action} is ${detail}.`, { next: [`Run \`${checkCommand}\` later. Do not resend.`] });
    }
    if (result.status !== 'Succeeded') throw new ToolError(EXIT.azure, `${step.action} finished with status ${result.status}.`, { data: result.body });
  } catch (error) {
    if (isOutcomeUnknown(error)) throw outcomeUnknown(error as AzureError, step.action, checkCommand);
    throw error;
  }
}

const MAX_LIST_PAGES = 50;

/** GETs an ARM list and follows every `nextLink`. Throws rather than return a partial list. */
export async function armList<T>(client: AzureClient, path: string, apiVersion: string): Promise<T[]> {
  let page = await client.arm<{ value?: T[]; nextLink?: string }>('GET', path, apiVersion);
  const items = [...(page.value ?? [])];
  for (let count = 1; page.nextLink; count++) {
    if (count >= MAX_LIST_PAGES || !page.nextLink.startsWith(`${ARM_ENDPOINT}/`)) {
      throw new ToolError(EXIT.azure, `The list at ${path} could not be read completely.`);
    }
    page = await client.request<{ value?: T[]; nextLink?: string }>('GET', page.nextLink, ARM_RESOURCE);
    items.push(...(page.value ?? []));
  }
  return items;
}

/** Returns true only when the resource reads back as 404; other errors are rethrown. */
export async function isGone(read: () => Promise<unknown>): Promise<boolean> {
  try {
    await read();
    return false;
  } catch (error) {
    if (error instanceof AzureError && error.httpStatus === 404) return true;
    throw error;
  }
}

export async function tryRead<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}

export const RECENT_DATA_ADVICE = 'If the app was invoked in the last 5 minutes, wait 2 minutes and query once more before reporting zero.';
