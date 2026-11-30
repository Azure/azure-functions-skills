import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { createConnection, createServer } from 'node:net';
import { delimiter, posix, win32 } from 'node:path';

export type Environment = Readonly<Record<string, string | undefined>>;

export interface RunResult {
  /** Exit code; `null` when the process did not start or timed out. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly notFound: boolean;
  readonly timedOut: boolean;
}

export interface RunOptions {
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly env?: Environment;
}

/** Runs a command with an argument array. Never builds a shell command from text. */
export type Runner = (command: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>;

export interface BackgroundProcess {
  readonly pid: number | undefined;
  /** The last 64 KB of combined output. */
  output(): string;
  /** `undefined` while running. */
  exitCode(): number | null | undefined;
  /** Stops the process tree. */
  stop(): Promise<void>;
  /** Leaves the process running after this tool exits. */
  release(): void;
}

export type Starter = (command: string, args: readonly string[], options: { cwd: string; env?: Environment }) => BackgroundProcess | null;

export interface LoopbackResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type LoopbackRequest = (url: string, options?: { method?: string; body?: string; timeoutMs?: number }) => Promise<LoopbackResponse | null>;

/** Local process and loopback access for `local verify`; replaced by fakes in tests. */
export interface LocalDeps {
  platform: NodeJS.Platform;
  env: Environment;
  run: Runner;
  start: Starter;
  http: LoopbackRequest;
  portInUse: (port: number) => Promise<boolean>;
  freePort: () => Promise<number>;
}

interface Invocation {
  file: string;
  args: string[];
  /** True when `args` is a complete cmd.exe command line. */
  verbatim: boolean;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const OUTPUT_LIMIT = 64 * 1024;
const STOP_GRACE_MS = 5_000;
const NATIVE_FIRST = ['.exe', '.com'];
const UNSAFE_FOR_CMD = /["%^&|<>!\r\n]/;

/** Finds a command on PATH. On Windows a native executable wins over a command script. */
export function resolveExecutable(command: string, platform: NodeJS.Platform, env: Environment, exists: (path: string) => boolean = existsSync): string | null {
  const windows = platform === 'win32';
  const joinPath = windows ? win32.join : posix.join;
  const extensions = windows ? orderExtensions((env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)) : [''];
  if (windows ? win32.isAbsolute(command) : posix.isAbsolute(command)) {
    const candidates = windows && /\.[A-Za-z0-9]+$/.test(command) ? [command] : extensions.map(extension => `${command}${extension}`);
    return candidates.find(candidate => exists(candidate)) ?? null;
  }
  const path = env.PATH ?? env.Path ?? '';
  for (const directory of path.split(windows ? ';' : delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = joinPath(directory, `${command}${extension}`);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

function orderExtensions(extensions: string[]): string[] {
  const lower = extensions.map(extension => extension.toLowerCase());
  return [...lower.filter(extension => NATIVE_FIRST.includes(extension)), ...lower.filter(extension => !NATIVE_FIRST.includes(extension))];
}

/** Node cannot start `.cmd` files directly; they go through cmd.exe, and risky arguments are refused, not escaped. */
export function buildInvocation(file: string, args: readonly string[], platform: NodeJS.Platform): Invocation {
  if (platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(file)) return { file, args: [...args], verbatim: false };
  // Name the position only: the argument may be a secret.
  const unsafe = args.findIndex(argument => UNSAFE_FOR_CMD.test(argument));
  if (unsafe !== -1) throw new Error(`Argument ${unsafe + 1} contains a character that cmd.exe interprets (" % ^ & | < > ! or a line break).`);
  const quoted = args.map(argument => (argument === '' || /\s/.test(argument) ? `"${argument}"` : argument));
  return { file: 'cmd.exe', args: ['/d', '/s', '/c', `"${[`"${file}"`, ...quoted].join(' ')}"`], verbatim: true };
}

export function createRunner(environment: Environment, platform: NodeJS.Platform): Runner {
  return (command, args, options = {}) => new Promise<RunResult>(resolve => {
    const env = options.env ?? environment;
    const file = resolveExecutable(command, platform, env);
    if (!file) return resolve({ code: null, stdout: '', stderr: '', notFound: true, timedOut: false });
    let invocation: Invocation;
    try {
      invocation = buildInvocation(file, args, platform);
    } catch (error) {
      return resolve({ code: null, stdout: '', stderr: (error as Error).message, notFound: false, timedOut: false });
    }
    const child = spawn(invocation.file, invocation.args, {
      cwd: options.cwd, env: { ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: invocation.verbatim,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => { stdout = (stdout + chunk.toString('utf-8')).slice(-OUTPUT_LIMIT); });
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf-8')).slice(-OUTPUT_LIMIT); });
    child.on('error', error => { clearTimeout(timer); resolve({ code: null, stdout, stderr: stderr || error.message, notFound: false, timedOut }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code: timedOut ? null : code, stdout, stderr, notFound: false, timedOut }); });
  });
}

export function createStarter(environment: Environment, platform: NodeJS.Platform): Starter {
  return (command, args, options) => {
    const env = options.env ?? environment;
    const file = resolveExecutable(command, platform, env);
    if (!file) return null;
    const invocation = buildInvocation(file, args, platform);
    const child = spawn(invocation.file, invocation.args, {
      cwd: options.cwd, env: { ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: invocation.verbatim,
      // A separate process group lets POSIX stop the host together with its worker.
      detached: platform !== 'win32',
    });
    let output = '';
    let exit: number | null | undefined;
    const append = (chunk: Buffer) => { output = (output + chunk.toString('utf-8')).slice(-OUTPUT_LIMIT); };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const exited = new Promise<void>(resolve => {
      child.on('exit', code => { exit = code; resolve(); });
      child.on('error', error => { output += `\n${error.message}`; exit = null; resolve(); });
    });
    const closePipes = () => { child.stdout.destroy(); child.stderr.destroy(); };
    return {
      pid: child.pid,
      output: () => output,
      exitCode: () => exit,
      release: () => { closePipes(); child.unref(); },
      stop: async () => {
        const pid = child.pid;
        if (pid === undefined) return;
        if (platform === 'win32') {
          if (exit === undefined) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        } else if (signalGroup(pid, 'SIGTERM')) {
          // Signal the group even after the parent ended: its worker may still run.
          await Promise.race([exited, delay(STOP_GRACE_MS)]);
          const deadline = Date.now() + STOP_GRACE_MS;
          while (signalGroup(pid, 0) && Date.now() < deadline) await delay(100);
          if (signalGroup(pid, 0)) signalGroup(pid, 'SIGKILL');
        }
        await Promise.race([exited, delay(STOP_GRACE_MS)]);
        closePipes();
      },
    };
  };
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => { setTimeout(resolve, ms).unref(); });
}

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

/** Requests a loopback URL directly; proxy settings are deliberately ignored. */
export const loopbackRequest: LoopbackRequest = (url, options = {}) => new Promise<LoopbackResponse | null>(resolvePromise => {
  const target = new URL(url);
  if (target.protocol !== 'http:') return resolvePromise(null);
  const timeoutMs = options.timeoutMs ?? 10_000;
  let settled = false;
  const resolve = (value: LoopbackResponse | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(deadline);
    resolvePromise(value);
  };
  const body = options.body;
  const outgoing = request({
    host: target.hostname,
    port: target.port || 80,
    path: `${target.pathname}${target.search}`,
    method: options.method ?? 'GET',
    agent: false,
    headers: body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    timeout: timeoutMs,
  }, response => {
    let text = '';
    response.setEncoding('utf-8');
    response.on('data', (chunk: string) => { if (text.length < OUTPUT_LIMIT) text += chunk; });
    response.on('end', () => {
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(response.headers)) {
        if (value !== undefined) headers[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
      }
      resolve({ status: response.statusCode ?? 0, headers, body: text });
    });
    response.on('error', () => resolve(null));
    response.on('close', () => resolve(null));
  });
  // `timeout` only covers idle sockets; this bounds a server that trickles data.
  const deadline = setTimeout(() => { outgoing.destroy(); resolve(null); }, timeoutMs);
  deadline.unref();
  outgoing.on('timeout', () => outgoing.destroy());
  outgoing.on('error', () => resolve(null));
  if (body !== undefined) outgoing.write(body);
  outgoing.end();
});

export function portInUse(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = (inUse: boolean) => { socket.destroy(); resolve(inUse); };
    socket.setTimeout(1_000, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('No free port was found.'))));
    });
  });
}

export function createLocalDeps(environment: Environment = process.env, platform: NodeJS.Platform = process.platform): LocalDeps {
  return {
    platform,
    env: environment,
    run: createRunner(environment, platform),
    start: createStarter(environment, platform),
    http: loopbackRequest,
    portInUse,
    freePort,
  };
}

/** Prepends folders to PATH using the platform separator and the existing key casing. */
export function withPath(env: Environment, platform: NodeJS.Platform, folders: string[]): Record<string, string | undefined> {
  const key = platform === 'win32' && env.PATH === undefined && env.Path !== undefined ? 'Path' : 'PATH';
  return { ...env, [key]: [...folders, env[key] ?? ''].filter(Boolean).join(platform === 'win32' ? ';' : ':') };
}
