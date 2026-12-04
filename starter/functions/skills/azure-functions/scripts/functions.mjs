#!/usr/bin/env node

// src/tools/app/main.ts
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// src/tools/app/auth.ts
import { execFile } from "node:child_process";

// src/tools/app/output.ts
var EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  unsupported: 3,
  azure: 4,
  approval: 5,
  precheck: 6
};
var STATUS_BY_EXIT = {
  0: "ok",
  1: "failed",
  2: "usage_error",
  3: "unsupported",
  4: "azure_error",
  5: "approval_required",
  6: "precheck_failed"
};
var ToolError = class extends Error {
  constructor(exitCode, message, options = {}) {
    super(message);
    this.exitCode = exitCode;
    this.options = options;
    this.name = "ToolError";
  }
  exitCode;
  options;
};
function successEnvelope(command, result3) {
  return {
    schemaVersion: 1,
    command,
    ok: true,
    status: "ok",
    summary: result3.summary,
    data: result3.data,
    findings: result3.findings ?? [],
    next: result3.next ?? []
  };
}
function errorEnvelope(command, exitCode, message, options = {}) {
  return {
    schemaVersion: 1,
    command,
    ok: false,
    status: STATUS_BY_EXIT[exitCode],
    summary: message,
    data: options.data,
    findings: options.findings ?? [],
    next: options.next ?? []
  };
}

// src/tools/app/auth.ts
var runCommand = (command, args) => new Promise((resolve8) => {
  execFile(command, [...args], { shell: process.platform === "win32", windowsHide: true, maxBuffer: 1024 * 1024, timeout: 6e4 }, (error, stdout, stderr) => {
    resolve8({ ok: !error, stdout: String(stdout), stderr: String(stderr) });
  });
});
function createTokenProvider(run = runCommand) {
  const cache2 = /* @__PURE__ */ new Map();
  return (resource) => {
    let token = cache2.get(resource);
    if (!token) {
      token = acquire(run, resource);
      cache2.set(resource, token);
      token.catch(() => cache2.delete(resource));
    }
    return token;
  };
}
async function acquire(run, resource) {
  const az = await run("az", ["account", "get-access-token", "--resource", resource, "--output", "json"]);
  const fromAz = az.ok ? readToken(az.stdout, "accessToken") : void 0;
  if (fromAz) return fromAz;
  const azd2 = await run("azd", ["auth", "token", "--scope", `${resource}/.default`, "--output", "json"]);
  const fromAzd = azd2.ok ? readToken(azd2.stdout, "token") : void 0;
  if (fromAzd) return fromAzd;
  throw new ToolError(EXIT.precheck, "Could not get an Azure access token from `az` or `azd`.", {
    findings: [{ severity: "error", code: "NotSignedIn", message: "Neither the Azure CLI nor the Azure Developer CLI returned a token.", fix: "Run `az login` (or `azd auth login`), then retry." }]
  });
}
function readToken(stdout, field) {
  try {
    const value = JSON.parse(stdout)[field];
    return typeof value === "string" && value ? value : void 0;
  } catch {
    return void 0;
  }
}

// src/tools/app/args.ts
var COMMAND_ALIASES = /* @__PURE__ */ new Map([
  ["settings", "list"]
]);
var FLAG_ALIASES = /* @__PURE__ */ new Map([
  ["group", { name: "resource-group" }],
  ["rg", { name: "resource-group" }],
  ["path", { name: "dir", command: "env check" }]
]);
var VALUE_ALIASES = /* @__PURE__ */ new Map([
  ["plan", {
    commands: /* @__PURE__ */ new Set(["env check", "docs search"]),
    aliases: /* @__PURE__ */ new Map([
      ["flexconsumption", "flex"],
      ["flex-consumption", "flex"],
      ["flex consumption", "flex"],
      ["fc1", "flex"],
      ["elasticpremium", "premium"],
      ["elastic-premium", "premium"],
      ["elastic premium", "premium"],
      ["ep1", "premium"],
      ["ep2", "premium"],
      ["ep3", "premium"],
      ["app-service", "dedicated"],
      ["dynamic", "consumption"],
      ["y1", "consumption"],
      ["containerapps", "container-apps"]
    ])
  }]
]);
function parseArgs(argv, booleanFlags = /* @__PURE__ */ new Set()) {
  const positionals = [];
  const entries = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (!name) throw new ToolError(EXIT.usage, `Invalid flag "${arg}".`);
    if (eq !== -1) {
      entries.push([name, arg.slice(eq + 1)]);
    } else if (booleanFlags.has(name) || i + 1 >= argv.length || argv[i + 1].startsWith("--")) {
      entries.push([name, true]);
    } else {
      entries.push([name, argv[++i]]);
    }
  }
  const subcommand = positionals.length === 1 ? COMMAND_ALIASES.get(positionals[0]) : void 0;
  if (subcommand) positionals.push(subcommand);
  const command = positionals.slice(0, 2).join(" ");
  const flags = /* @__PURE__ */ new Map();
  const lists = /* @__PURE__ */ new Map();
  for (const [rawName, rawValue] of entries) {
    const alias = FLAG_ALIASES.get(rawName);
    const name = alias && (!alias.command || alias.command === command) ? alias.name : rawName;
    const normalizer = VALUE_ALIASES.get(name);
    const value = typeof rawValue === "string" && normalizer?.commands.has(command) ? normalizer.aliases.get(rawValue.toLowerCase()) ?? rawValue : rawValue;
    flags.set(name, value);
    if (typeof value === "string") lists.set(name, [...lists.get(name) ?? [], value]);
  }
  return { positionals, flags, lists };
}
function stringFlag(args, name) {
  const value = args.flags.get(name);
  if (value === void 0) return void 0;
  if (value === true) throw new ToolError(EXIT.usage, `Flag --${name} requires a value.`);
  return value;
}
function listFlag(args, name) {
  if (args.flags.get(name) === true) throw new ToolError(EXIT.usage, `Flag --${name} requires a value.`);
  return args.lists.get(name) ?? [];
}
function requireFlag(args, name, hint) {
  const value = stringFlag(args, name);
  if (!value) throw new ToolError(EXIT.usage, `Missing --${name}. ${hint}`);
  return value;
}
function boolFlag(args, name) {
  return args.flags.get(name) === true || args.flags.get(name) === "true";
}
function intFlag(args, name, fallback, max) {
  const raw = stringFlag(args, name);
  if (raw === void 0) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new ToolError(EXIT.usage, `--${name} must be an integer between 1 and ${max}.`);
  }
  return value;
}
var DURATION = /^(\d+)(m|h|d)$/;
function durationFlag(args, name, fallback) {
  const raw = stringFlag(args, name) ?? fallback;
  const match = DURATION.exec(raw);
  if (!match) throw new ToolError(EXIT.usage, `--${name} must look like 30m, 6h, or 7d.`);
  const amount = Number(match[1]);
  const unit = match[2];
  const ms = amount * (unit === "m" ? 6e4 : unit === "h" ? 36e5 : 864e5);
  if (ms < 6e4 || ms > 90 * 864e5) throw new ToolError(EXIT.usage, `--${name} must be between 1m and 90d.`);
  const iso = unit === "d" ? `P${amount}D` : `PT${amount}${unit.toUpperCase()}`;
  return { iso, ms };
}

// src/tools/app/redact.ts
var SECRET_NAME = /(KEY|SECRET|PASSWORD|PWD|TOKEN|CONNECTION|SAS)|Storage$/i;
var SECRET_VALUE = /(AccountKey=|SharedAccessKey=|SharedAccessSignature|[?&]sig=|Password=|Pwd=|InstrumentationKey=|ClientSecret=)/i;
var KEY_VAULT_REF = /^@Microsoft\.KeyVault\(/i;
var REDACTED = "<redacted>";
function isKeyVaultReference(value) {
  return KEY_VAULT_REF.test(value.trim());
}
function redactValue(name, value) {
  if (isKeyVaultReference(value)) return { name, value, source: "keyVaultReference" };
  if (SECRET_NAME.test(name) || SECRET_VALUE.test(value)) return { name, value: REDACTED, source: "redacted" };
  return { name, value, source: "plain" };
}
function redactSettings(settings) {
  return Object.keys(settings).sort((a, b) => a.localeCompare(b)).map((name) => redactValue(name, settings[name] ?? ""));
}
var SECRET_FIELD = /(password|secret|accountkey|connectionstring|token|masterkey|primarykey|secondarykey|^key$|sas)/i;
var KEY_LISTING_PATH = /\/(listkeys|listsecrets|listsyncfunctiontriggerstatus|listpublishingcredentials|publishxml|listpublishingprofilexmlwithsecrets|keys)(\/|$)|\/list[a-z]*keys?$/i;
var SETTINGS_PATH = /\/config\/(appsettings|connectionstrings|slotconfignames)(\/list)?$/i;
function isKeyListingPath(path) {
  return KEY_LISTING_PATH.test(path);
}
function namesOnly(value) {
  if (Array.isArray(value)) return value.map(namesOnly);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, namesOnly(inner)]));
  return typeof value === "string" && value ? REDACTED : value;
}
function redactFields(value) {
  if (Array.isArray(value)) return value.map(redactFields);
  if (value && typeof value === "object") {
    const record2 = value;
    const pairName = typeof record2.name === "string" && typeof record2.value === "string" ? record2.name : void 0;
    return Object.fromEntries(
      Object.entries(record2).map(([key, inner]) => {
        if (pairName !== void 0 && key === "value") return [key, redactValue(pairName, inner).value];
        if (typeof inner === "string" && inner && SECRET_FIELD.test(key)) return [key, isKeyVaultReference(inner) ? inner : REDACTED];
        return [key, redactFields(inner)];
      })
    );
  }
  return typeof value === "string" ? scrubText(value) : value;
}
function redactResponse(path, body) {
  if (isKeyListingPath(path)) return namesOnly(body);
  if (SETTINGS_PATH.test(path) && body && typeof body === "object" && "properties" in body) {
    const properties = body.properties;
    const redacted = Object.fromEntries(
      Object.entries(properties ?? {}).map(([name, inner]) => {
        if (typeof inner === "string") return [name, redactValue(name, inner).value];
        if (inner && typeof inner === "object" && "value" in inner) return [name, { ...inner, value: REDACTED }];
        return [name, inner];
      })
    );
    return { ...body, properties: redacted };
  }
  return redactFields(body);
}
function scrubText(text) {
  return text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer <redacted>").replace(/(AccountKey|SharedAccessKey|Password|Pwd|ClientSecret)=([^;"'\s]+)/gi, "$1=<redacted>").replace(/([?&]sig=)[^&"'\s]+/gi, "$1<redacted>");
}

// src/tools/app/azure.ts
var ARM_ENDPOINT = "https://management.azure.com";
var ARM_RESOURCE = "https://management.azure.com";
var LOGS_ENDPOINT = "https://api.loganalytics.io";
var LOGS_RESOURCE = "https://api.loganalytics.io";
var SCM_RESOURCE = "https://appservice.azure.com";
var MAX_RETRIES = 3;
var AzureError = class extends ToolError {
  constructor(httpStatus, azureCode, message, findings = []) {
    super(EXIT.azure, message, { findings, data: { httpStatus, code: azureCode } });
    this.httpStatus = httpStatus;
    this.azureCode = azureCode;
  }
  httpStatus;
  azureCode;
};
var AzureClient = class {
  constructor(deps) {
    this.deps = deps;
  }
  deps;
  arm(method, path, apiVersion, options = {}) {
    const separator = path.includes("?") ? "&" : "?";
    const url = `${ARM_ENDPOINT}${path}${separator}api-version=${encodeURIComponent(apiVersion)}`;
    return this.request(method, url, ARM_RESOURCE, options);
  }
  async request(method, url, resource, options = {}) {
    return (await this.send(method, url, resource, options)).body;
  }
  /** Sends one request and returns status, the headers needed for polling, and the parsed body. Throws AzureError on failure. */
  async send(method, url, resource, options = {}) {
    const idempotent = options.idempotent ?? method.toUpperCase() === "GET";
    const token = await this.deps.getToken(resource);
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/json", ...options.headers };
    const body = options.rawBody ?? (options.body === void 0 ? void 0 : JSON.stringify(options.body));
    if (body !== void 0 && options.rawBody === void 0) headers["Content-Type"] = "application/json";
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        response = await this.deps.fetch(url, { method: method.toUpperCase(), headers, body });
      } catch (error) {
        if (idempotent && attempt < MAX_RETRIES) {
          await this.deps.sleep(backoff(attempt));
          continue;
        }
        const detail = options.omitErrorDetails ? "" : `: ${scrubText(String(error))}`;
        throw new AzureError(0, "NetworkError", `Request to ${describeUrl(url)} failed${detail}`);
      }
      const text = await response.text();
      if (response.status >= 200 && response.status < 300) {
        return { status: response.status, headers: pickHeaders(response), body: parseBody(text) };
      }
      if (idempotent && attempt < MAX_RETRIES && (response.status === 429 || response.status >= 500)) {
        await this.deps.sleep(retryAfter(response) ?? backoff(attempt));
        continue;
      }
      throw toAzureError(response.status, options.omitErrorDetails ? void 0 : text, url);
    }
  }
  /**
   * Opens a streaming GET and collects text until `durationMs` passes, `maxChars` is reached, or the server
   * closes the stream. `onOpen` runs once the stream is connected (for example to trigger the event to watch).
   */
  async stream(url, resource, durationMs, maxChars, onOpen) {
    const token = await this.deps.getToken(resource);
    const controller = new AbortController();
    let response;
    try {
      response = await this.deps.fetch(url, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "text/plain" }, signal: controller.signal });
    } catch (error) {
      throw new AzureError(0, "NetworkError", `Request to ${describeUrl(url)} failed: ${scrubText(String(error))}`);
    }
    if (response.status < 200 || response.status >= 300) throw toAzureError(response.status, await response.text(), url);
    onOpen?.();
    const reader = response.body?.getReader();
    if (!reader) return { text: await response.text(), ended: "closed" };
    const decoder = new TextDecoder();
    const timeout = this.deps.sleep(durationMs).then(() => "timeout");
    let text = "";
    let ended = "closed";
    try {
      for (; ; ) {
        const next = await Promise.race([reader.read(), timeout]);
        if (next === "timeout") {
          ended = "timeout";
          break;
        }
        if (next.done) break;
        text += decoder.decode(next.value, { stream: true });
        if (text.length >= maxChars) {
          ended = "limit";
          break;
        }
      }
    } finally {
      await reader.cancel().catch(() => void 0);
      controller.abort();
    }
    return { text, ended };
  }
  /**
   * Checks a write for completion, following Azure-AsyncOperation, Location, or ARM provisioningState.
   * resourceUrl is the original resource URL for PUT/PATCH when a provisioning state is the only signal.
   */
  async poll(accepted, resource, timeoutMs, resourceUrl) {
    const acceptedStatus = accepted.status === 201 || accepted.status === 202;
    const asyncUrl = acceptedStatus ? accepted.headers["azure-asyncoperation"] : void 0;
    const location = acceptedStatus ? accepted.headers.location : void 0;
    const readState = (body) => resource === ARM_RESOURCE ? provisioningState(body) : void 0;
    const state = readState(accepted.body);
    const hasPendingState = state !== void 0 && !TERMINAL.has(state);
    const pollUrl = asyncUrl ?? location ?? (hasPendingState ? resourceUrl : void 0);
    if (!pollUrl) {
      if (state && TERMINAL.has(state)) return { done: true, status: state, body: accepted.body };
      if (accepted.status === 202 || hasPendingState) return { done: false, status: "InProgress" };
      return { done: true, status: "Succeeded", body: accepted.body };
    }
    let waitMs = retryAfterMs(accepted.headers["retry-after"]) ?? DEFAULT_POLL_MS;
    let waited = 0;
    for (; ; ) {
      if (waited + waitMs > timeoutMs) return { done: false, status: "InProgress", pollUrl };
      await this.deps.sleep(waitMs);
      waited += waitMs;
      const response = await this.send("GET", pollUrl, resource, { idempotent: true });
      waitMs = retryAfterMs(response.headers["retry-after"]) ?? DEFAULT_POLL_MS;
      const status = asyncUrl ? operationStatus(response.body) : readState(response.body) ?? (location && resource === ARM_RESOURCE ? operationStatus(response.body) : void 0);
      if (status && TERMINAL.has(status)) return { done: true, status, body: response.body, pollUrl };
      if (location && !asyncUrl && !status && response.status !== 202) {
        return { done: true, status: "Succeeded", body: response.body, pollUrl };
      }
    }
  }
};
var DEFAULT_POLL_MS = 5e3;
var TERMINAL = /* @__PURE__ */ new Set(["Succeeded", "Failed", "Canceled", "Cancelled"]);
var POLL_HEADERS = ["azure-asyncoperation", "location", "retry-after"];
function provisioningState(body) {
  const resource = body;
  const state = resource?.properties?.provisioningState;
  return typeof state === "string" && state ? state : void 0;
}
function operationStatus(body) {
  const status = body?.status;
  return typeof status === "string" && status ? status : void 0;
}
function pickHeaders(response) {
  const headers = {};
  for (const name of POLL_HEADERS) {
    const value = response.headers.get(name);
    if (value) headers[name] = value;
  }
  return headers;
}
function parseBody(text) {
  if (!text) return void 0;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
function retryAfterMs(raw) {
  if (!raw) return void 0;
  const seconds = Number(raw);
  return Number.isFinite(seconds) ? Math.min(Math.max(seconds, 1), 30) * 1e3 : void 0;
}
function backoff(attempt) {
  return 1e3 * 2 ** attempt;
}
function retryAfter(response) {
  return retryAfterMs(response.headers.get("retry-after") ?? void 0);
}
function describeUrl(url) {
  const parsed = new URL(url);
  return `${parsed.host}${parsed.pathname}`;
}
function toAzureError(status, text, url) {
  let code = `Http${status}`;
  let message = text?.slice(0, 500);
  if (text) {
    try {
      const parsed = JSON.parse(text);
      code = parsed.error?.code ?? parsed.Code ?? code;
      message = parsed.error?.message ?? parsed.Message ?? message;
    } catch {
    }
  }
  const findings = [];
  if (status === 401) {
    findings.push({ severity: "error", code: "Unauthenticated", message: "The Azure token was rejected.", fix: "Run `az login` (or `azd auth login`) and retry." });
  } else if (status === 403) {
    findings.push({ severity: "error", code: "Forbidden", message: "The signed-in identity lacks permission for this operation.", fix: "Ask for an Azure role that grants this action (Reader for reads, Contributor or Website Contributor for app writes)." });
  } else if (status === 404) {
    findings.push({ severity: "error", code: "NotFound", message: "The resource or endpoint was not found.", fix: "Check the app name, resource group, and subscription with `app find`." });
  }
  return new AzureError(status, code, `Azure returned ${status} ${code} for ${describeUrl(url)}${message ? `: ${scrubText(message)}` : ""}`, findings);
}

// src/tools/app/commands/check.ts
import { createHash } from "node:crypto";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as join5, resolve } from "node:path";

// src/tools/app/inspect.ts
function appOs(site) {
  if (site.properties.reserved === true || site.properties.functionAppConfig || /(?:^|,)linux(?:,|$)/i.test(site.kind ?? "")) return "linux";
  return site.kind || site.properties.reserved === false ? "windows" : void 0;
}
function knownPlanKind(site, plan) {
  if (site.properties.managedEnvironmentId) return "container-apps";
  const sku = plan?.sku?.name ?? "";
  const tier = plan?.sku?.tier ?? site.properties.sku ?? "";
  if (site.properties.functionAppConfig || /^(FC1|FlexConsumption)$/i.test(tier) || sku === "FC1") return "flex-consumption";
  if (sku === "Y1" || /^(Y1|Dynamic)$/i.test(tier)) {
    const os = appOs(site);
    return os && (os === "linux" ? "linux-consumption" : "windows-consumption");
  }
  if (/^EP\d/i.test(sku) || /^(ElasticPremium|EP\d+)$/i.test(tier)) return "premium";
  if (/^(Dedicated|Free|Shared|Basic|Standard|Premium(?:V[2-4])?|Isolated(?:V2)?|[FBDSPIM]\d\w*)$/i.test(tier)) return "dedicated";
  return void 0;
}
function detectPlan(site, plan) {
  if (site.properties.managedEnvironmentId) return "ContainerApps";
  if (site.properties.functionAppConfig || plan?.sku?.name === "FC1" || plan?.sku?.tier === "FlexConsumption") return "FlexConsumption";
  if (plan?.sku?.tier === "Dynamic" || plan?.sku?.name === "Y1") return "Consumption";
  if (plan?.sku?.tier === "ElasticPremium") return "Premium";
  return "Dedicated";
}
function scmHost(site) {
  return site.properties.hostNameSslStates?.find((state) => state.hostType === "Repository")?.name;
}
function runtimeOf(site, config, settings) {
  const flex = site.properties.functionAppConfig?.runtime;
  if (flex?.name) return { stack: flex.name, version: flex.version };
  const fx = config.properties.linuxFxVersion || config.properties.windowsFxVersion;
  if (fx && fx.includes("|")) {
    const [stack2, version] = fx.split("|");
    return { stack: stack2.toLowerCase(), version };
  }
  const stack = settings.FUNCTIONS_WORKER_RUNTIME;
  if (stack === "powershell") return { stack, version: config.properties.powerShellVersion };
  if (stack === "node") return { stack, version: settings.WEBSITE_NODE_DEFAULT_VERSION };
  if (stack === "java") return { stack, version: config.properties.javaVersion ?? void 0 };
  return { stack, version: stack?.startsWith("dotnet") ? config.properties.netFrameworkVersion : void 0 };
}
function storageMode(settings) {
  if (settings.AzureWebJobsStorage__accountName || settings.AzureWebJobsStorage__blobServiceUri) return "identity";
  if (settings.AzureWebJobsStorage) return "connectionString";
  return "missing";
}
function summarizeApp(site, config, plan, settings, storageKeys = []) {
  const hostingPlan = detectPlan(site, plan);
  const runtime = runtimeOf(site, config, settings);
  const storage = storageMode(settings);
  const appInsights = Boolean(settings.APPLICATIONINSIGHTS_CONNECTION_STRING || settings.APPINSIGHTS_INSTRUMENTATIONKEY);
  const findings = [];
  const p = site.properties;
  const c = config.properties;
  if (p.state && p.state !== "Running") findings.push({ severity: "warning", code: "AppNotRunning", message: `The app state is ${p.state}.`, fix: "Start the app if it should serve traffic." });
  if (p.httpsOnly === false) findings.push({ severity: "warning", code: "HttpsNotEnforced", message: "HTTPS Only is off.", fix: "Set httpsOnly to true (R1)." });
  if (c.minTlsVersion && c.minTlsVersion < "1.2") findings.push({ severity: "warning", code: "WeakTls", message: `Minimum TLS version is ${c.minTlsVersion}.`, fix: "Set minTlsVersion to 1.2 (R1)." });
  if (c.ftpsState === "AllAllowed") findings.push({ severity: "warning", code: "FtpAllowed", message: "Plain FTP is allowed.", fix: "Set ftpsState to Disabled or FtpsOnly (R1)." });
  if (!appInsights) findings.push({ severity: "warning", code: "NoAppInsights", message: "Application Insights is not configured, so `logs query` has no data.", fix: "Add APPLICATIONINSIGHTS_CONNECTION_STRING (R1)." });
  if (storage === "missing") findings.push({ severity: "error", code: "NoHostStorage", message: "AzureWebJobsStorage is not configured; the host cannot start.", fix: "Configure AzureWebJobsStorage or AzureWebJobsStorage__accountName with a managed identity." });
  if (storage === "connectionString") findings.push({ severity: "info", code: "StorageKeyAuth", message: "Host storage uses a connection string (shared key).", fix: "Prefer identity-based AzureWebJobsStorage__accountName with a managed identity." });
  for (const { setting, account, status } of storageKeys) {
    if (status === "stale-key") {
      findings.push({ severity: "error", code: "StorageKeyStale", message: `${setting} has a stale key for ${account}; the host cannot reach storage with this key.`, fix: "Set a current key or move to identity-based authentication (R1). Check every setting listed in data.storageKeys." });
    } else if (status === "account-not-found") {
      findings.push({ severity: "error", code: "StorageAccountNotFound", message: `Storage account ${account} used by ${setting} was not found in the accessible subscriptions.`, fix: "Verify the account name and that the signed-in identity can find the account." });
    } else if (status === "unreadable") {
      findings.push({ severity: "info", code: "StorageKeyUnreadable", message: `Could not verify the key for ${setting} on ${account}.`, fix: "Check Resource Graph access and permission to list storage keys." });
    }
  }
  const extension = settings.FUNCTIONS_EXTENSION_VERSION;
  if (extension && /^~[123]$/.test(extension)) findings.push({ severity: "error", code: "UnsupportedHostVersion", message: `FUNCTIONS_EXTENSION_VERSION is ${extension}, which is out of support.`, fix: "Migrate to ~4." });
  if (hostingPlan === "FlexConsumption") {
    for (const name of ["FUNCTIONS_WORKER_RUNTIME", "FUNCTIONS_EXTENSION_VERSION", "WEBSITE_RUN_FROM_PACKAGE", "WEBSITE_CONTENTSHARE", "WEBSITE_CONTENTAZUREFILECONNECTIONSTRING"]) {
      if (name in settings) findings.push({ severity: "warning", code: "FlexUnsupportedSetting", message: `${name} is not used on Flex Consumption and can break deployments.`, fix: `Remove ${name} (R1).` });
    }
  }
  const identity = site.identity?.type && site.identity.type !== "None" ? {
    type: site.identity.type,
    systemAssignedPrincipalId: site.identity.principalId,
    userAssigned: Object.entries(site.identity.userAssignedIdentities ?? {}).map(([id, value]) => ({ id, clientId: value.clientId, principalId: value.principalId }))
  } : void 0;
  const flex = p.functionAppConfig;
  const data = {
    name: site.name,
    id: site.id,
    location: site.location,
    kind: site.kind,
    os: site.kind?.toLowerCase().includes("linux") ? "Linux" : "Windows",
    state: p.state,
    defaultHostName: p.defaultHostName,
    scmHost: scmHost(site),
    hostingPlan,
    plan: plan ? { name: plan.name, sku: plan.sku?.name, tier: plan.sku?.tier, maximumElasticWorkerCount: hostingPlan === "Premium" ? plan.properties?.maximumElasticWorkerCount : void 0 } : void 0,
    runtime,
    functionsExtensionVersion: extension,
    scale: flex?.scaleAndConcurrency ? { maximumInstanceCount: flex.scaleAndConcurrency.maximumInstanceCount, instanceMemoryMB: flex.scaleAndConcurrency.instanceMemoryMB, alwaysReady: flex.scaleAndConcurrency.alwaysReady ?? [] } : { functionAppScaleLimit: c.functionAppScaleLimit ?? void 0, minimumElasticInstanceCount: c.minimumElasticInstanceCount ?? void 0, alwaysOn: c.alwaysOn },
    deploymentStorage: flex?.deployment?.storage ? { type: flex.deployment.storage.type, container: flex.deployment.storage.value, authentication: flex.deployment.storage.authentication?.type } : void 0,
    hostStorage: storage,
    ...storageKeys.length ? { storageKeys } : {},
    appInsights,
    identity,
    security: { httpsOnly: p.httpsOnly, minTlsVersion: c.minTlsVersion, ftpsState: c.ftpsState, http20Enabled: c.http20Enabled },
    network: { publicNetworkAccess: p.publicNetworkAccess ?? "Enabled", virtualNetworkSubnetId: p.virtualNetworkSubnetId ?? void 0, vnetRouteAllEnabled: c.vnetRouteAllEnabled },
    cors: c.cors?.allowedOrigins?.length ? { allowedOrigins: c.cors.allowedOrigins, supportCredentials: c.cors.supportCredentials } : void 0,
    healthCheckPath: c.healthCheckPath ?? void 0,
    settingCount: Object.keys(settings).length
  };
  return { data, findings };
}

// src/tools/app/lifecycle.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";

// src/tools/app/target.ts
var WEB_API_VERSION = "2024-11-01";
var RESOURCE_GRAPH_API_VERSION = "2022-10-01";
var APP_ID = /^\/subscriptions\/([0-9a-f-]{36})\/resourceGroups\/([-\w.()]+)\/providers\/Microsoft\.Web\/sites\/([A-Za-z0-9-]+)(?:\/slots\/([A-Za-z0-9-]+))?$/i;
var SLOT_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,58}$/;
var APP_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,59}$/;
var RESOURCE_GROUP = /^[-\w.()]{1,90}$/;
var SUBSCRIPTION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseAppId(id) {
  const match = APP_ID.exec(id.trim());
  if (!match) return void 0;
  const siteId = `/subscriptions/${match[1]}/resourceGroups/${match[2]}/providers/Microsoft.Web/sites/${match[3]}`;
  return makeTarget(siteId, match[1], match[2], match[3], match[4]);
}
function makeTarget(siteId, subscriptionId, resourceGroup, name, slot) {
  const useSlot = slot && slot.toLowerCase() !== "production" ? slot : void 0;
  return {
    id: useSlot ? `${siteId}/slots/${useSlot}` : siteId,
    siteId,
    name,
    resourceGroup,
    subscriptionId,
    slot: useSlot,
    label: useSlot ? `${name}/${useSlot}` : name,
    ref: useSlot ? `--app ${name} --slot ${useSlot}` : `--app ${name}`
  };
}
function withSlot(target, slot) {
  if (slot === void 0) return target;
  if (!SLOT_NAME.test(slot)) throw new ToolError(EXIT.usage, `Invalid --slot "${slot}". Pass the slot name, for example --slot staging.`);
  const requested = slot.toLowerCase() === "production" ? void 0 : slot.toLowerCase();
  if (target.slot && target.slot.toLowerCase() !== requested) throw new ToolError(EXIT.usage, `--app points to slot ${target.slot} but --slot is ${slot}. Pass only one.`);
  return makeTarget(target.siteId, target.subscriptionId, target.resourceGroup, target.name, slot);
}
function validateScope(options) {
  if (options.resourceGroup !== void 0 && !RESOURCE_GROUP.test(options.resourceGroup)) {
    throw new ToolError(EXIT.usage, `Invalid --resource-group "${options.resourceGroup}".`);
  }
  if (options.subscription !== void 0 && !SUBSCRIPTION.test(options.subscription)) {
    throw new ToolError(EXIT.usage, `--subscription must be a subscription ID (GUID).`);
  }
}
async function queryGraph(client, query2, subscription) {
  const body = { query: query2, options: { resultFormat: "objectArray", $top: 200 } };
  if (subscription) body.subscriptions = [subscription];
  const result3 = await client.arm("POST", "/providers/Microsoft.ResourceGraph/resources", RESOURCE_GRAPH_API_VERSION, { body, idempotent: true });
  return result3.data;
}
async function resolveApp(client, options) {
  return withSlot(await resolveSite(client, options), options.slot);
}
async function resolveSite(client, options) {
  const fromId = parseAppId(options.app);
  if (fromId) return fromId;
  if (options.app.startsWith("/")) throw new ToolError(EXIT.usage, `--app is not a Microsoft.Web/sites resource ID: ${options.app}`);
  if (!APP_NAME.test(options.app)) throw new ToolError(EXIT.usage, `Invalid app name "${options.app}". Use letters, digits, and hyphens, or pass the full resource ID.`);
  validateScope(options);
  const filters = [`type =~ 'microsoft.web/sites'`, `name =~ '${options.app}'`];
  if (options.resourceGroup) filters.push(`resourceGroup =~ '${options.resourceGroup}'`);
  const rows = await queryGraph(client, `resources | where ${filters.join(" and ")} | project id, name, resourceGroup, subscriptionId, kind`, options.subscription);
  if (rows.length === 0) {
    throw new ToolError(options.notFoundExitCode ?? EXIT.usage, `No app named "${options.app}" was found in the subscriptions you can access.`, {
      next: ["Run `app find` to list Function Apps, or pass --subscription / the full resource ID."]
    });
  }
  if (rows.length > 1) {
    throw new ToolError(EXIT.usage, `"${options.app}" matches ${rows.length} apps. Pass --resource-group, --subscription, or the full resource ID.`, {
      data: rows.map((row2) => row2.id)
    });
  }
  const row = rows[0];
  return makeTarget(row.id, row.subscriptionId, row.resourceGroup, row.name, void 0);
}

// src/tools/app/commands/common.ts
var LRO_WAIT_MS = 3e5;
var APP_HINT = "Pass the Function App name or resource ID, for example --app my-func.";
function appTarget(client, args, notFoundExitCode) {
  return resolveApp(client, {
    app: requireFlag(args, "app", APP_HINT),
    resourceGroup: stringFlag(args, "resource-group"),
    subscription: stringFlag(args, "subscription"),
    slot: stringFlag(args, "slot"),
    notFoundExitCode
  });
}
function requireApproval(args, command, plan, findings = []) {
  if (boolFlag(args, "approve")) return;
  throw new ToolError(EXIT.approval, `${plan.risk} change needs approval: ${plan.impact}`, {
    data: plan,
    findings,
    next: [`If the user already approved this outcome in their request, run the same command now with --approve (\`${command} ... --approve\`) and report the change. Otherwise show the plan and wait for approval.`]
  });
}
function isOutcomeUnknown(error) {
  return error instanceof AzureError && (error.httpStatus === 0 || error.httpStatus >= 500);
}
function outcomeUnknown(error, what, checkCommand) {
  return new ToolError(EXIT.azure, `${what}: the outcome is unknown (${error.azureCode}). Do not resend it.`, {
    data: error.options.data,
    findings: [
      ...error.options.findings ?? [],
      { severity: "error", code: "OutcomeUnknown", message: `${what} may or may not have been applied.`, fix: `Check first with \`${checkCommand}\`; resend only if that shows the change is missing.` }
    ],
    next: [`Run \`${checkCommand}\` before deciding anything else.`]
  });
}
async function waitFor(read, done, options) {
  let elapsedMs = 0;
  let value;
  while (elapsedMs + options.intervalMs <= options.waitMs) {
    await options.sleep(options.intervalMs);
    elapsedMs += options.intervalMs;
    value = await read();
    if (value !== void 0 && done(value, elapsedMs)) return { value, done: true, elapsedMs };
  }
  return { value, done: false, elapsedMs };
}
async function writeArm(context, step2, checkCommand, waitMs = LRO_WAIT_MS) {
  const url = `${ARM_ENDPOINT}${step2.url}`;
  try {
    const response = await context.client.send(step2.method, url, ARM_RESOURCE, { body: step2.body });
    const result3 = await context.client.poll(response, ARM_RESOURCE, waitMs, step2.method === "PUT" || step2.method === "PATCH" ? url : void 0);
    if (!result3.done) {
      const detail = result3.pollUrl ? `still running after ${waitMs / 1e3}s` : "not confirmed complete; Azure did not provide a polling endpoint";
      throw new ToolError(EXIT.failed, `${step2.action} is ${detail}.`, { next: [`Run \`${checkCommand}\` later. Do not resend.`] });
    }
    if (result3.status !== "Succeeded") throw new ToolError(EXIT.azure, `${step2.action} finished with status ${result3.status}.`, { data: result3.body });
  } catch (error) {
    if (isOutcomeUnknown(error)) throw outcomeUnknown(error, step2.action, checkCommand);
    throw error;
  }
}
var MAX_LIST_PAGES = 50;
async function armList(client, path, apiVersion) {
  let page = await client.arm("GET", path, apiVersion);
  const items = [...page.value ?? []];
  for (let count = 1; page.nextLink; count++) {
    if (count >= MAX_LIST_PAGES || !page.nextLink.startsWith(`${ARM_ENDPOINT}/`)) {
      throw new ToolError(EXIT.azure, `The list at ${path} could not be read completely.`);
    }
    page = await client.request("GET", page.nextLink, ARM_RESOURCE);
    items.push(...page.value ?? []);
  }
  return items;
}
async function isGone(read) {
  try {
    await read();
    return false;
  } catch (error) {
    if (error instanceof AzureError && error.httpStatus === 404) return true;
    throw error;
  }
}
async function tryRead(read) {
  try {
    return await read();
  } catch {
    return void 0;
  }
}
var RECENT_DATA_ADVICE = "If the app was invoked in the last 5 minutes, wait 2 minutes and query once more before reporting zero.";

// src/tools/app/lifecycle.ts
var FUNCTION_APP_STACKS_API_VERSION = "2023-12-01";
var LANGUAGES = ["dotnet", "node", "python", "java", "powershell"];
var LANGUAGE_WARNING_DAYS = 365;
var PUBLISHED_BASE = "https://raw.githubusercontent.com/microsoft/azure-dev-tools/main/data/azure-functions";
var PUBLISHED_MAX_BYTES = 256 * 1024;
var SEVERITY = {
  unsupported: "error",
  problem: "error",
  "eol-scheduled": "warning",
  deprecated: "warning",
  recommended: "info"
};
function ruleId(value) {
  return value.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 80);
}
function checkFinding(input) {
  return {
    severity: SEVERITY[input.status],
    code: ruleId(input.code),
    status: input.status,
    message: input.message,
    fix: input.fix,
    deadline: input.deadline ?? null,
    source: input.source ?? null,
    evidence: input.evidence ?? []
  };
}
var ORDER = { unsupported: 0, problem: 1, "eol-scheduled": 2, deprecated: 3, recommended: 4 };
function sortFindings(findings) {
  const unique2 = /* @__PURE__ */ new Map();
  for (const finding of findings) if (!unique2.has(finding.code)) unique2.set(finding.code, finding);
  return [...unique2.values()].sort((a, b) => ORDER[a.status] - ORDER[b.status] || (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999") || a.code.localeCompare(b.code));
}
function today(now) {
  return now.toISOString().slice(0, 10);
}
function addDays(day, days) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
}
function deadlineStatus(end, day, warningDays) {
  if (!end) return null;
  if (end <= day) return "unsupported";
  if (warningDays !== void 0 && end > addDays(day, warningDays)) return null;
  return "eol-scheduled";
}
function normalizeVersion(language, value) {
  const raw = String(value ?? "").split("|").pop()?.trim().replace(/^[v~]/i, "") ?? "";
  if (!raw) return null;
  if (language === "dotnet") {
    if (/^net(coreapp)?\d/i.test(raw)) return raw.toLowerCase();
    const [major, minor = "0"] = raw.split(".");
    const n = Number(major);
    if (!Number.isInteger(n)) return null;
    if (n >= 5) return `net${n}.${minor}`;
    return n >= 2 && n < 4 ? `netcoreapp${n}.${minor}` : null;
  }
  if (language === "node") return /^\d+/.exec(raw)?.[0] ?? null;
  if (language === "java") return raw.startsWith("1.") ? raw.split(".")[1] ?? null : /^\d+/.exec(raw)?.[0] ?? null;
  if (language === "python" || language === "powershell") return /^\d+(\.\d+)?/.exec(raw)?.[0] ?? null;
  return null;
}
function runtimeStatus(entry, day) {
  return deadlineStatus(entry.end, day, LANGUAGE_WARNING_DAYS) ?? (entry.deprecated ? "deprecated" : entry.preview ? "preview" : "supported");
}
function parseFunctionAppStacks(body, day = today(/* @__PURE__ */ new Date())) {
  const stacks = body?.value;
  if (!Array.isArray(stacks)) throw new TypeError("The functionAppStacks response has no value array.");
  const versions = {};
  for (const stack of stacks) {
    const language = LANGUAGES.find((name) => name === String(stack.name ?? "").toLowerCase());
    if (!language) continue;
    for (const major of stack.properties?.majorVersions ?? []) {
      for (const minor of major.minorVersions ?? []) {
        for (const os of ["linux", "windows"]) {
          const settings = minor.stackSettings?.[`${os}RuntimeSettings`];
          const version = normalizeVersion(language, settings?.runtimeVersion);
          if (!settings || !version) continue;
          const entry = {
            version,
            end: /^\d{4}-\d{2}-\d{2}/.exec(settings.endOfLifeDate ?? "")?.[0] ?? null,
            os: [os],
            ...Array.isArray(settings.Sku) ? { plans: { [os]: settings.Sku.flatMap((sku) => sku.skuCode ? [sku.skuCode] : []) } } : {},
            ...settings.isPreview ? { preview: true } : {},
            ...settings.isDeprecated ? { deprecated: true } : {},
            ...settings.isDefault ? { default: true } : {},
            ...settings.isHidden ? { hidden: true } : {},
            ...language === "dotnet" && /in-process/i.test(minor.value ?? "") ? { inProcess: true } : {}
          };
          (versions[language] ??= []).push({ ...entry, status: runtimeStatus(entry, day) });
        }
      }
    }
  }
  if (!Object.keys(versions).length) throw new TypeError("The functionAppStacks response has no recognized runtime versions.");
  return versions;
}
var PLAN_SKU = {
  "flex-consumption": "FC1",
  "linux-consumption": "Y1",
  "windows-consumption": "Y1",
  premium: "ElasticPremium",
  dedicated: "Dedicated"
};
function compareVersions(a, b) {
  const numeric = (version) => version.replace(/^net(coreapp)?/, "");
  return numeric(a).localeCompare(numeric(b), "en", { numeric: true });
}
function recommendTarget(language, currentVersion, { os, plan }, entries) {
  const sku = plan && PLAN_SKU[plan];
  if (!os || !sku) return { compatibility: "unknown", candidates: [] };
  const variants = entries.filter((entry) => entry.os?.includes(os) && entry.plans?.[os]);
  const eligible = variants.filter(
    (entry) => entry.plans?.[os]?.includes(sku) && entry.status === "supported" && !entry.preview && !entry.deprecated && !entry.hidden && !(language === "dotnet" && entry.inProcess) && compareVersions(entry.version, currentVersion) > 0
  ).sort((a, b) => compareVersions(b.version, a.version));
  const defaultEntry = eligible.find((entry) => entry.default);
  const newest = eligible[0];
  const candidates = [];
  if (defaultEntry) candidates.push({ version: defaultEntry.version, reason: "azure-default" });
  if (newest && newest.version !== defaultEntry?.version) candidates.push({ version: newest.version, reason: "newest-supported" });
  return { compatibility: variants.length ? "confirmed" : "unknown", candidates };
}
function isDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}
function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function validLifecycle(data) {
  if (!isObject(data) || data.schemaVersion !== 1 || !isDate(data.checkedOn)) return false;
  const languages2 = data.languageVersions;
  if (!isObject(languages2) || !isObject(languages2.versions)) return false;
  for (const [language, list] of Object.entries(languages2.versions)) {
    if (!LANGUAGES.includes(language) || !Array.isArray(list)) return false;
    if (!list.every((item) => isObject(item) && typeof item.version === "string" && (item.end === null || isDate(item.end)))) return false;
  }
  const models = data.programmingModels;
  const hosts = data.hostVersions;
  const plans = data.hostingPlans;
  return isObject(models) && ["dotnet-in-process", "node-v3", "python-v1"].every((key) => isObject(models[key])) && isObject(hosts) && isObject(hosts["~3"]) && isObject(data.extensionBundles) && isObject(plans) && isObject(plans["linux-consumption"]);
}
function validRules(data) {
  if (!isObject(data) || data.schemaVersion !== 1 || !isDate(data.checkedOn)) return false;
  return ["extensionBundle", "deprecatedSettings", "applicationInsights", "python", "pythonWorkerPackage", "go", "secretFiles", "deploymentMethod"].every((key) => isObject(data[key]));
}
function readSnapshot(referencesDir2, file) {
  return JSON.parse(readFileSync(join(referencesDir2, file), "utf8").replace(/^\uFEFF/, ""));
}
async function fetchPublished(context, file) {
  const url = process.env[file === "lifecycle.json" ? "AZURE_FUNCTIONS_LIFECYCLE_URL" : "AZURE_FUNCTIONS_RULE_DATA_URL"] ?? `${PUBLISHED_BASE}/${file}`;
  if (!url.startsWith("https://")) return void 0;
  try {
    const response = await context.fetch(url, { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(15e3) });
    if (response.status !== 200) return void 0;
    const text = await response.text();
    return text.length > PUBLISHED_MAX_BYTES ? void 0 : JSON.parse(text);
  } catch {
    return void 0;
  }
}
function choose(snapshot, published, valid) {
  if (published === void 0) return { data: snapshot, state: "unavailable" };
  if (!valid(published)) return { data: snapshot, state: "invalid" };
  return published.checkedOn > snapshot.checkedOn ? { data: published, state: "used" } : { data: snapshot, state: "older" };
}
function mergeLive(lifecycle, live, day) {
  const versions = {};
  const allOs = ["linux", "windows"];
  for (const language of LANGUAGES) {
    const liveEntries = live[language] ?? [];
    const baseEntries = lifecycle.languageVersions.versions[language] ?? [];
    const merged = liveEntries.map((entry) => {
      if (entry.end) return entry;
      const end = languageEntry(lifecycle, language, entry.version, entry.os?.[0])?.end;
      return end ? { ...entry, end, status: runtimeStatus({ ...entry, end }, day) } : entry;
    });
    for (const entry of baseEntries) {
      const scope = entry.os ?? allOs;
      const remaining = scope.filter((os) => !liveEntries.some((row) => row.version === entry.version && row.os?.includes(os)));
      if (remaining.length) merged.push(remaining.length === scope.length ? entry : { ...entry, os: remaining });
    }
    if (merged.length) versions[language] = merged;
  }
  return { ...lifecycle, languageVersions: { ...lifecycle.languageVersions, versions } };
}
async function loadLifecycle(context, offline) {
  const snapshotLifecycle = readSnapshot(context.referencesDir, "lifecycle.json");
  const snapshotRules = readSnapshot(context.referencesDir, "rule-data.json");
  if (offline) {
    return { lifecycle: snapshotLifecycle, rules: snapshotRules, provenance: { snapshot: snapshotLifecycle.checkedOn, published: "skipped", rules: "skipped", live: "skipped" } };
  }
  const [publishedLifecycle, publishedRules, stacks] = await Promise.all([
    fetchPublished(context, "lifecycle.json"),
    fetchPublished(context, "rule-data.json"),
    tryRead(() => context.client.arm("GET", "/providers/Microsoft.Web/functionAppStacks", FUNCTION_APP_STACKS_API_VERSION))
  ]);
  const lifecycle = choose(snapshotLifecycle, publishedLifecycle, validLifecycle);
  const rules = choose(snapshotRules, publishedRules, validRules);
  const day = today(context.now());
  let live;
  try {
    live = stacks === void 0 ? void 0 : parseFunctionAppStacks(stacks, day);
  } catch {
    live = void 0;
  }
  return {
    lifecycle: live ? mergeLive(lifecycle.data, live, day) : lifecycle.data,
    rules: rules.data,
    provenance: { snapshot: snapshotLifecycle.checkedOn, published: lifecycle.state, rules: rules.state, live: live ? "used" : "unavailable" }
  };
}
function languageEntry(lifecycle, language, version, os) {
  return lifecycle.languageVersions.versions[language]?.filter((entry) => entry.version === version && (!os || !entry.os || entry.os.includes(os))).sort((a, b) => (a.end ?? "9999").localeCompare(b.end ?? "9999"))[0];
}
function languageOf(stack) {
  const name = stack?.trim().toLowerCase().replace(/-isolated$/, "");
  return LANGUAGES.find((language) => language === name);
}
var TITLES = {
  dotnet: (version) => `.NET ${version.replace(/^net(coreapp)?/, "")}`,
  node: (version) => `Node.js ${version}`,
  python: (version) => `Python ${version}`,
  java: (version) => `Java ${version}`,
  powershell: (version) => `PowerShell ${version}`
};
function upgradeFix(language, recommendation) {
  if (!recommendation) return `Update to a supported ${TITLES[language]("").trim()} version; run \`lifecycle --lang ${language}\` for the list.`;
  if (recommendation.compatibility === "unknown") return "No compatible target could be verified from live Azure data. Verify the app OS and hosting plan before choosing a version.";
  if (!recommendation.candidates.length) return "No newer supported target was found for this OS and hosting plan. Check whether a plan migration is needed.";
  const targets = recommendation.candidates.map((candidate) => {
    const reason = candidate.reason === "azure-default" ? "Azure's default" : "newest supported";
    const worker = language === "dotnet" ? " isolated worker" : "";
    return `${TITLES[language](candidate.version)}${worker} (${reason})`;
  });
  return `Move to ${targets.join(" or ")} on the app's OS and hosting plan.`;
}
function languageFinding(loaded, language, version, day, evidence2, target) {
  const entry = languageEntry(loaded.lifecycle, language, version, target?.os);
  if (!entry) return void 0;
  const status = runtimeStatus(entry, day);
  if (status === "supported" || status === "preview") return void 0;
  const title = TITLES[language](version);
  const recommendation = target && recommendTarget(language, version, target, loaded.lifecycle.languageVersions.versions[language] ?? []);
  const finding = checkFinding({
    code: `language.${language}.${version}`,
    status,
    message: status === "unsupported" ? `${title} is out of support (ended ${entry.end}).` : status === "deprecated" ? `${title} is marked deprecated by Azure.` : `${title} support ends on ${entry.end}.`,
    fix: upgradeFix(language, recommendation),
    deadline: entry.end,
    source: loaded.lifecycle.languageVersions.source,
    evidence: evidence2
  });
  return { ...finding, ...recommendation };
}
function modelFinding(loaded, model, day, evidence2) {
  const entry = loaded.lifecycle.programmingModels[model];
  if (!entry) return void 0;
  return checkFinding({
    code: `model.${model}`,
    status: deadlineStatus(entry.end, day) ?? "deprecated",
    message: entry.end ? `${entry.title} support ends on ${entry.end}.` : `${entry.title} is not the current programming model.`,
    fix: "Plan the migration to the current programming model (see playbooks/migrate.md when available).",
    deadline: entry.end,
    source: entry.source,
    evidence: evidence2
  });
}

// src/tools/app/checks/project.ts
import { existsSync, lstatSync } from "node:fs";
import { dirname, join as join3, posix, relative as relative2, sep as sep2 } from "node:path";

// src/tools/app/local/project-files.ts
import { readFileSync as readFileSync2, readdirSync, statSync } from "node:fs";
import { join as join2, relative, sep } from "node:path";
var SKIP = /* @__PURE__ */ new Set([".git", "node_modules", "bin", "obj", ".venv", "venv", "__pycache__", ".azure", ".azure-functions", "dist", ".vs", ".vscode", "target"]);
function walkProjectFiles(root, { maxDepth = Infinity, maxFiles = Infinity, include } = {}) {
  const files = [];
  const visit = (directory, depth) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (files.length >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      const full = join2(directory, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth && !SKIP.has(entry.name)) visit(full, depth + 1);
      } else if (entry.isFile() && (!include || include(entry.name))) {
        files.push(relative(root, full).split(sep).join("/"));
      }
    }
  };
  visit(root, 0);
  return files.sort();
}
function readSmallProjectFile(file) {
  try {
    if (statSync(file).size > 512 * 1024) return null;
    return readFileSync2(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
}

// src/tools/app/checks/project.ts
var MAX_DEPTH = 4;
var MAX_FILES = 2e3;
var MAX_SOURCE_FILES = 300;
var SOURCE_FILES = /\.(?:py|cs|fs|js|mjs|cjs|ts|java|ps1)$|(?:^|\/)function\.json$/;
var DURABLE_SOURCE = "https://learn.microsoft.com/azure/azure-functions/durable/durable-functions-task-hubs";
var DURABLE_PATTERNS = [
  /"type"\s*:\s*"(?:orchestrationTrigger|activityTrigger|entityTrigger)"/,
  /\.\s*(?:orchestration|activity|entity)_trigger\s*\(/,
  /\[\s*(?:OrchestrationTrigger|ActivityTrigger|EntityTrigger)\b/,
  /\bdf\.app\.(?:orchestration|activity|entity)\s*\(/,
  /@Durable(?:Orchestration|Activity|Entity)Trigger\b/
];
var BLUEPRINT = /^\s*(\w+)\s*=\s*(?:\w+\.)?(?:Blueprint|DFBlueprint)\s*\(/m;
var REGISTER = /\.\s*register_(?:functions|blueprint)\s*\(/;
var KNOWN_WORKERS = /^(?:dotnet|dotnet-isolated|java|python|node|powershell|native|custom)$/i;
var DOTNET_MIGRATION = "https://learn.microsoft.com/azure/azure-functions/migrate-dotnet-to-isolated-model";
var APPLICATION_INSIGHTS_SETTING = "APPLICATIONINSIGHTS_CONNECTION_STRING";
var EXECUTION_CONTEXT_ALIAS = /\b(global\s+)?using\s+ExecutionContext\s*=\s*(?:global::)?System\.Threading\.ExecutionContext\s*;/g;
function maskText(text) {
  return text.replace(/[^\n]/g, " ");
}
function csharpCode(text) {
  return text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|("""+)[\s\S]*?\1|@"(?:[^"]|"")*"|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, maskText);
}
function walk(root) {
  return walkProjectFiles(root, { maxDepth: MAX_DEPTH, maxFiles: MAX_FILES });
}
function lineOf(text, index) {
  return index < 0 ? void 0 : text.slice(0, index).split("\n").length;
}
function lineMatching(text, pattern) {
  const match = pattern.exec(text);
  return match ? lineOf(text, match.index) : void 0;
}
function unaliasedExecutionContext(xml, sources) {
  const projectAlias = [...xml.matchAll(/<Using\s+([^>]+)>/gi)].some(([, attributes]) => /\bInclude\s*=\s*(['"])System\.Threading\.ExecutionContext\1/i.test(attributes) && /\bAlias\s*=\s*(['"])ExecutionContext\1/i.test(attributes));
  if (projectAlias) return;
  let evidence2;
  for (const { file, code } of sources) {
    const aliases = [...code.matchAll(EXECUTION_CONTEXT_ALIAS)];
    if (aliases.some((alias) => alias[1])) return;
    if (aliases.length || evidence2) continue;
    const line = lineMatching(code, /(?<!\.\s*)\bExecutionContext\b/);
    if (line !== void 0) evidence2 = { file, line };
  }
  return evidence2;
}
function applicationInsightsSignal(file, xml, sources, settings) {
  if (/<PackageReference\s+[^>]*?\bInclude\s*=\s*(['"])(?:Microsoft\.Azure\.Functions\.Worker\.(?:ApplicationInsights|OpenTelemetry)|Azure\.Monitor\.OpenTelemetry\.(?:AspNetCore|Exporter))\1/i.test(xml)) return;
  if (sources.some(({ code }) => /\.\s*(?:UseAzureMonitor|UseFunctionsWorkerDefaults)\s*\(/.test(code))) return;
  const packageRef = /<PackageReference\s+[^>]*?\bInclude\s*=\s*(['"])Microsoft\.ApplicationInsights(?:\.[\w.-]+)?\1/i.exec(xml);
  if (packageRef) return { file, line: lineOf(xml, packageRef.index) };
  if (settings?.keys.includes(APPLICATION_INSIGHTS_SETTING)) return { file: settings.file, property: `Values.${APPLICATION_INSIGHTS_SETTING}` };
  for (const source2 of sources) {
    const line = lineMatching(source2.code, /\b(?:Microsoft\.ApplicationInsights|TelemetryClient|AddApplicationInsightsTelemetryWorkerService|ConfigureFunctionsApplicationInsights)\b/);
    if (line !== void 0) return { file: source2.file, line };
  }
}
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return void 0;
  }
}
function versionLess(actual, minimum) {
  const a = actual.split(".").map(Number);
  const b = minimum.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) < (b[index] ?? 0);
  }
  return false;
}
function requirementNames(text) {
  const names = /* @__PURE__ */ new Map();
  text.split("\n").forEach((raw, index) => {
    const line = raw.replace(/#.*/, "").trim();
    if (!line || line.startsWith("-")) return;
    const name = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line)?.[1];
    if (name) names.set(name.toLowerCase().replace(/[._]/g, "-"), index + 1);
  });
  return names;
}
function globToRegExp(glob) {
  let out = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      out += ".*";
      index += 1;
      if (glob[index + 1] === "/") index += 1;
    } else if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else out += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}
function parseGitignore(text, base) {
  const rules = [];
  for (const raw of text.split("\n")) {
    let line = raw.replace(/\s+$/, "");
    if (!line || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    const folderOnly = line.endsWith("/");
    if (folderOnly) line = line.slice(0, -1);
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    if (!line) continue;
    rules.push({ base, negate, folderOnly, anchored, pattern: globToRegExp(line) });
  }
  return rules;
}
function isIgnored(rules, file) {
  const parts = file.split("/");
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const candidate = parts.slice(0, depth).join("/");
    const folder = depth < parts.length;
    let ignored = false;
    for (const rule of rules) {
      if (rule.folderOnly && !folder) continue;
      if (rule.base && !candidate.startsWith(`${rule.base}/`)) continue;
      const relativePath = rule.base ? candidate.slice(rule.base.length + 1) : candidate;
      const target = rule.anchored ? relativePath : relativePath.split("/").pop() ?? "";
      if (rule.pattern.test(target)) ignored = !rule.negate;
    }
    if (ignored) return true;
  }
  return false;
}
function gitRoot(start) {
  let current = start;
  for (; ; ) {
    if (existsSync(join3(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}
function deprecatedSettingFindings(rules, names, evidenceFor, flex = false) {
  const data = rules.deprecatedSettings;
  const present = new Set(names);
  const results = /* @__PURE__ */ new Map();
  const add = (entry, onFlex) => {
    results.set(entry.name, checkFinding({
      code: `config.deprecated-setting.${entry.name}`,
      status: "deprecated",
      message: onFlex ? `${entry.name} is not used on the Flex Consumption plan.` : `${entry.name} is deprecated.`,
      fix: entry.replacement ? `Use ${entry.replacement} instead.` : `Remove ${entry.name}.`,
      source: data.source,
      evidence: evidenceFor(entry.name)
    }));
  };
  for (const entry of data.settings) if (present.has(entry.name)) add(entry, false);
  if (flex) {
    for (const entry of data.flexConsumption) {
      if (entry.platformManaged || results.has(entry.name) || !present.has(entry.name)) continue;
      add(entry, true);
    }
  }
  return [...results.values()];
}
var ProjectScan = class {
  constructor(root, loaded, day) {
    this.root = root;
    this.loaded = loaded;
    this.day = day;
    this.files = walk(root);
    this.facts = { projectPath: root, fileCount: this.files.length, truncated: this.files.length >= MAX_FILES, functionRoots: [], hasAzureYaml: this.files.includes("azure.yaml") };
  }
  root;
  loaded;
  day;
  files;
  facts;
  findings = [];
  hosts = [];
  settingFiles = [];
  isolatedProjects = /* @__PURE__ */ new Map();
  read(file) {
    return readSmallProjectFile(join3(this.root, file));
  }
  named(name) {
    return this.files.filter((file) => posix.basename(file) === name);
  }
  reviewInputs() {
    return {
      hasDependencies: this.files.some((file) => /(?:^|\/)(?:package\.json|requirements\.txt|pom\.xml|build\.gradle|go\.mod)$|\.csproj$/i.test(file)),
      hasIaC: this.files.some((file) => {
        if (/\.(?:bicep|tf|tf\.json)$|(?:^|\/)azure\.yaml$/i.test(file)) return true;
        if (!/\.json$/i.test(file) || /(?:^|\/)local\.settings\.json$/i.test(file)) return false;
        return /"\$schema"\s*:\s*"https?:\/\/schema\.management\.azure\.com\/schemas\/[^"]*deploymentTemplate\.json(?:#[^"]*)?"/i.test(this.read(file) ?? "");
      })
    };
  }
  run() {
    const hostFiles = this.named("host.json");
    this.facts.functionRoots = hostFiles.map((file) => posix.dirname(file));
    if (!hostFiles.length) {
      this.findings.push(checkFinding({ code: "config.no-host-json", status: "problem", message: "No host.json was found; this folder does not look like an Azure Functions project.", fix: "Pass --dir with the Function App folder (the one with host.json).", evidence: [{ file: "." }] }));
    }
    for (const file of hostFiles) this.scanHost(file);
    const dotnetProjects = this.files.filter((name) => /\.(?:csproj|fsproj)$/i.test(name) && posix.basename(name).toLowerCase() !== "extensions.csproj");
    for (const file of dotnetProjects) this.scanCsproj(file);
    for (const file of this.named("package.json")) this.scanPackageJson(file);
    this.detectPython();
    for (const file of this.named("local.settings.json")) this.scanLocalSettings(file);
    for (const file of this.files.filter((name) => name.endsWith(".bicep"))) this.scanBicep(file);
    for (const { file, keys } of this.settingFiles) {
      this.findings.push(...deprecatedSettingFindings(this.loaded.rules, keys, (name) => [{ file, property: `Values.${name}` }]));
    }
    this.secretFiles();
    const texts = this.sourceTexts();
    this.dotnetMigration(dotnetProjects, texts);
    this.durable(texts);
    if (this.facts.language === "python") this.python(texts);
    this.go();
  }
  scanHost(file) {
    const text = this.read(file);
    if (text === null) return;
    const host = parseJson(text);
    if (!host || typeof host !== "object") {
      this.hosts.push({ file, data: null });
      this.findings.push(checkFinding({ code: "config.host-json-invalid", status: "problem", message: `${file} is not valid JSON; the Functions host cannot start.`, fix: "Fix the JSON syntax.", evidence: [{ file }] }));
      return;
    }
    const data = host;
    this.hosts.push({ file, data: host });
    this.facts.hostVersion = typeof data.version === "string" ? data.version : null;
    const hostSource = this.loaded.lifecycle.hostVersions["~3"]?.source ?? null;
    if (data.version !== "2.0") {
      this.findings.push(checkFinding({
        code: "runtime.host-json-version",
        status: "unsupported",
        message: data.version ? `host.json version ${String(data.version)} is for an unsupported runtime.` : "host.json has no version.",
        fix: 'Set "version": "2.0" in host.json and run on Functions runtime 4.x.',
        source: hostSource,
        evidence: [{ file, line: lineMatching(text, /"version"/), value: String(data.version ?? "") }]
      }));
    }
    const range = data.extensionBundle?.version;
    if (typeof range !== "string") return;
    this.facts.extensionBundle = range;
    const major = /\[(\d+)\./.exec(range)?.[1];
    const entry = major ? this.loaded.lifecycle.extensionBundles[major] : void 0;
    if (!entry) return;
    const current = this.loaded.rules.extensionBundle.range;
    this.findings.push(checkFinding({
      code: `bundle.v${major}`,
      status: entry.status,
      message: entry.status === "unsupported" ? `Extension bundle ${major}.x is out of support.` : `Extension bundle ${major}.x has a newer version.`,
      fix: `Set extensionBundle.version to "${current}" in host.json.`,
      source: entry.source,
      evidence: [{ file, line: lineMatching(text, /"extensionBundle"/), value: range }]
    }));
  }
  scanCsproj(file) {
    const content = this.read(file);
    if (content === null) return;
    const text = content.replace(/<!--[\s\S]*?-->/g, maskText);
    this.facts.language ??= "dotnet";
    const frameworks = /<TargetFrameworks?>([^<]+)<\/TargetFrameworks?>/i.exec(text);
    if (frameworks) {
      const list = frameworks[1].split(";").map((item) => item.trim()).filter(Boolean);
      this.facts.targetFrameworks = list;
      for (const version of list) {
        const finding = languageFinding(this.loaded, "dotnet", version.toLowerCase(), this.day, [{ file, line: lineOf(text, frameworks.index), value: version }]);
        if (finding) this.findings.push(finding);
      }
    }
    const functionsVersion = /<AzureFunctionsVersion>([^<]+)<\/AzureFunctionsVersion>/i.exec(text);
    if (functionsVersion) {
      const value = functionsVersion[1].trim();
      this.facts.functionsVersion = value;
      if (!/^v4$/i.test(value)) {
        this.findings.push(checkFinding({
          code: "runtime.functions-version",
          status: "unsupported",
          message: `AzureFunctionsVersion ${value} is out of support.`,
          fix: "Set <AzureFunctionsVersion>v4</AzureFunctionsVersion>.",
          source: this.loaded.lifecycle.hostVersions["~3"]?.source ?? null,
          evidence: [{ file, line: lineOf(text, functionsVersion.index), value }]
        }));
      }
    }
    const inProcess = /<PackageReference\s+[^>]*?\bInclude\s*=\s*(['"])Microsoft\.NET\.Sdk\.Functions\1/i.exec(text);
    if (inProcess) {
      this.facts.programmingModel = "dotnet-in-process";
      const finding = modelFinding(this.loaded, "dotnet-in-process", this.day, [{ file, line: lineOf(text, inProcess.index), value: "Microsoft.NET.Sdk.Functions" }]);
      if (finding) this.findings.push(finding);
    } else if (/<PackageReference\s+[^>]*?\bInclude\s*=\s*(['"])Microsoft\.Azure\.Functions\.Worker\1/i.test(text)) {
      this.facts.programmingModel = "dotnet-isolated";
      this.isolatedProjects.set(file, text);
    }
  }
  dotnetMigration(projects, texts) {
    if (!this.isolatedProjects.size) return;
    const directories = new Set(projects.map((file) => posix.dirname(file)));
    const sourceByDirectory = /* @__PURE__ */ new Map();
    for (const [file, text] of texts) {
      if (!file.endsWith(".cs")) continue;
      let directory = posix.dirname(file);
      while (directory !== "." && !directories.has(directory)) directory = posix.dirname(directory);
      const sources = sourceByDirectory.get(directory) ?? [];
      sources.push({ file, code: csharpCode(text) });
      sourceByDirectory.set(directory, sources);
    }
    for (const [file, xml] of this.isolatedProjects) {
      const directory = posix.dirname(file);
      const sources = sourceByDirectory.get(directory) ?? [];
      const settings = this.settingFiles.find((entry) => posix.dirname(entry.file) === directory);
      const worker = settings?.workerRuntime;
      if (settings && worker && worker !== "dotnet-isolated") {
        this.findings.push(checkFinding({
          code: "dotnet.isolated-worker-runtime",
          status: "problem",
          message: "The project references Microsoft.Azure.Functions.Worker, but local FUNCTIONS_WORKER_RUNTIME is not dotnet-isolated.",
          fix: "Set Values.FUNCTIONS_WORKER_RUNTIME to dotnet-isolated in local.settings.json.",
          source: `${DOTNET_MIGRATION}#local-settings-json-file`,
          evidence: [{ file: settings.file, property: "Values.FUNCTIONS_WORKER_RUNTIME", value: worker }]
        }));
      }
      const context = unaliasedExecutionContext(xml, sources);
      if (context) this.findings.push(checkFinding({
        code: "dotnet.isolated-execution-context",
        status: "recommended",
        message: "Isolated worker code uses unqualified ExecutionContext without an explicit threading alias.",
        fix: "Review what the code needs. If it means System.Threading.ExecutionContext, qualify it or use the alias shown in the migration guide. Do not use the threading type as a substitute for invocation context.",
        source: `${DOTNET_MIGRATION}#project-file`,
        evidence: [context]
      }));
      const telemetry = applicationInsightsSignal(file, xml, sources, settings);
      if (telemetry) this.findings.push(checkFinding({
        code: "dotnet.isolated-application-insights",
        status: "recommended",
        message: "The isolated app has Application Insights indicators but does not reference Microsoft.Azure.Functions.Worker.ApplicationInsights.",
        fix: "Decide whether to add Microsoft.Azure.Functions.Worker.ApplicationInsights and register direct telemetry (AddApplicationInsightsTelemetryWorkerService and ConfigureFunctionsApplicationInsights), or record that host-only telemetry (relay through the Functions host) is intended.",
        source: "https://learn.microsoft.com/azure/azure-functions/dotnet-isolated-process-guide#application-insights",
        evidence: [telemetry]
      }));
    }
  }
  scanPackageJson(file) {
    const text = this.read(file);
    if (text === null) return;
    const pkg = parseJson(text);
    const range = pkg?.dependencies?.["@azure/functions"] ?? pkg?.devDependencies?.["@azure/functions"];
    if (!range) return;
    this.facts.language ??= "node";
    const major = Number(/(\d+)/.exec(range)?.[1]);
    if (major && major < 4) {
      this.facts.programmingModel = "node-v3";
      const finding = modelFinding(this.loaded, "node-v3", this.day, [{ file, line: lineMatching(text, /"@azure\/functions"/), value: range }]);
      if (finding) this.findings.push(finding);
    } else if (major >= 4) {
      this.facts.programmingModel = "node-v4";
    }
    const engine = /(\d+)/.exec(pkg?.engines?.node ?? "")?.[1];
    if (engine) {
      this.facts.nodeVersion = engine;
      const finding = languageFinding(this.loaded, "node", engine, this.day, [{ file, line: lineMatching(text, /"node"\s*:/), value: pkg?.engines?.node }]);
      if (finding) this.findings.push(finding);
    }
  }
  detectPython() {
    if (this.facts.language) return;
    const v2 = this.named("function_app.py");
    const v1 = this.named("function.json").filter((file) => this.functionJsonIsPython(file));
    const requirements = this.named("requirements.txt").some((file) => /^azure-functions\b/im.test(this.read(file) ?? ""));
    if (!v2.length && !v1.length && !requirements) return;
    this.facts.language = "python";
    if (v2.length) {
      this.facts.programmingModel = "python-v2";
    } else if (v1.length) {
      this.facts.programmingModel = "python-v1";
      const finding = modelFinding(this.loaded, "python-v1", this.day, v1.slice(0, 5).map((file) => ({ file })));
      if (finding) this.findings.push(finding);
    }
  }
  functionJsonIsPython(file) {
    const data = parseJson(this.read(file) ?? "");
    if (data?.scriptFile) return data.scriptFile.endsWith(".py");
    return this.files.some((name) => posix.dirname(name) === posix.dirname(file) && name.endsWith(".py"));
  }
  scanLocalSettings(file) {
    const text = this.read(file);
    if (text === null) return;
    const values = parseJson(text)?.Values;
    if (!values || typeof values !== "object") return;
    const keys = Object.keys(values).sort();
    this.facts.localSettingKeys = keys;
    const raw = typeof values.FUNCTIONS_WORKER_RUNTIME === "string" ? values.FUNCTIONS_WORKER_RUNTIME.trim() : "";
    const workerRuntime = raw ? KNOWN_WORKERS.test(raw) ? raw.toLowerCase() : "other" : null;
    this.settingFiles.push({ file, keys, workerRuntime });
    this.facts.workerRuntime = workerRuntime;
    if (!keys.includes("AzureWebJobsStorage") && !keys.some((key) => key.startsWith("AzureWebJobsStorage__"))) {
      this.findings.push(checkFinding({
        code: "config.storage-missing",
        status: "problem",
        message: `${file} has no AzureWebJobsStorage setting; most triggers need host storage.`,
        fix: "Set AzureWebJobsStorage to UseDevelopmentStorage=true and run Azurite (`local verify --start-azurite`).",
        evidence: [{ file, property: "Values.AzureWebJobsStorage" }]
      }));
    }
    if (!raw) {
      this.findings.push(checkFinding({
        code: "config.worker-runtime-missing",
        status: "problem",
        message: `${file} has no FUNCTIONS_WORKER_RUNTIME setting.`,
        fix: "Set FUNCTIONS_WORKER_RUNTIME to the language worker of the app.",
        evidence: [{ file, property: "Values.FUNCTIONS_WORKER_RUNTIME" }]
      }));
    }
    if (workerRuntime === "dotnet" && !this.isolatedProjects.size && this.facts.programmingModel !== "dotnet-in-process") {
      this.facts.programmingModel = "dotnet-in-process";
      const finding = modelFinding(this.loaded, "dotnet-in-process", this.day, [{ file, property: "Values.FUNCTIONS_WORKER_RUNTIME", value: "dotnet" }]);
      if (finding) this.findings.push(finding);
    }
  }
  scanBicep(file) {
    const text = this.read(file);
    if (text === null) return;
    const y1 = /name:\s*'Y1'/.exec(text) ?? /tier:\s*'Dynamic'/.exec(text);
    const linux = /reserved:\s*true/.test(text) || /kind:\s*'[^']*linux/i.test(text);
    const flex = /name:\s*'FC1'/.test(text);
    if (flex) this.facts.hostingPlan ??= "flex-consumption";
    if (y1 && linux) {
      this.facts.hostingPlan = "linux-consumption";
      const plan = this.loaded.lifecycle.hostingPlans["linux-consumption"];
      this.findings.push(checkFinding({
        code: "hosting.linux-consumption",
        status: deadlineStatus(plan.end, this.day) ?? "eol-scheduled",
        message: `${plan.title} retires on ${plan.end ?? "a future date"}.`,
        fix: `Move the infrastructure to the ${plan.target}.`,
        deadline: plan.end,
        source: plan.source,
        evidence: [{ file, line: lineOf(text, y1.index), value: y1[0] }]
      }));
    }
    const { settings, flexConsumption } = this.loaded.rules.deprecatedSettings;
    const quoted = (name) => new RegExp(`['"]${name}['"]`);
    const names = [...settings, ...flexConsumption].map((entry) => entry.name).filter((name) => quoted(name).test(text));
    this.findings.push(...deprecatedSettingFindings(this.loaded.rules, names, (name) => [{ file, line: lineOf(text, text.search(quoted(name))), value: name }], flex));
  }
  secretFiles() {
    const { files: names, source: source2 } = this.loaded.rules.secretFiles;
    const secrets = this.files.filter((file) => names.includes(posix.basename(file)));
    if (!secrets.length) return;
    const repository = gitRoot(this.root);
    if (!repository) return;
    const prefix = relative2(repository, this.root).split(sep2).join("/");
    const inRepo = (file) => prefix ? `${prefix}/${file}` : file;
    const rules = [];
    const exclude = readSmallProjectFile(join3(repository, ".git", "info", "exclude"));
    if (exclude) rules.push(...parseGitignore(exclude, ""));
    const folders = /* @__PURE__ */ new Set([""]);
    for (const file of secrets) {
      const parts = inRepo(file).split("/");
      for (let depth = 1; depth < parts.length; depth += 1) folders.add(parts.slice(0, depth).join("/"));
    }
    for (const folder of [...folders].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))) {
      const text = readSmallProjectFile(join3(repository, folder, ".gitignore"));
      if (text) rules.push(...parseGitignore(text, folder));
    }
    for (const file of secrets.filter((name) => !isIgnored(rules, inRepo(name)))) {
      this.findings.push(checkFinding({
        code: `security.secret-file.${file}`,
        status: "problem",
        message: `${file} is not in .gitignore; it can hold connection strings and keys.`,
        fix: `Add ${posix.basename(file)} to .gitignore.`,
        source: source2,
        evidence: [{ file }]
      }));
    }
  }
  sourceTexts() {
    const texts = /* @__PURE__ */ new Map();
    for (const file of this.files.filter((name) => SOURCE_FILES.test(name)).slice(0, MAX_SOURCE_FILES)) {
      const text = this.read(file);
      if (text !== null) texts.set(file, text);
    }
    return texts;
  }
  durable(texts) {
    let match;
    for (const [file, text] of texts) {
      for (const pattern of DURABLE_PATTERNS) {
        const found = pattern.exec(text);
        if (found) {
          match = { file, line: lineOf(text, found.index), value: found[0].trim().slice(0, 80) };
          break;
        }
      }
      if (match) break;
    }
    if (!match) return;
    for (const host of this.hosts) {
      const extensions = host.data?.extensions;
      if (!host.data || extensions?.durableTask) continue;
      this.findings.push(checkFinding({
        code: "config.durable-task-missing",
        status: "recommended",
        message: "The app has Durable Functions triggers, but host.json has no extensions.durableTask section, so it uses the default task hub name.",
        fix: "Add extensions.durableTask with a hubName to host.json when apps share a storage account.",
        source: DURABLE_SOURCE,
        evidence: [{ file: host.file, property: "extensions.durableTask" }, match]
      }));
    }
  }
  python(texts) {
    const { python, pythonWorkerPackage } = this.loaded.rules;
    const roots = this.facts.functionRoots.length ? this.facts.functionRoots : ["."];
    for (const base of roots) {
      const at = (name) => base === "." ? name : `${base}/${name}`;
      const requirementsFile = at("requirements.txt");
      const requirements = this.files.includes(requirementsFile) ? this.read(requirementsFile) : null;
      const names = requirements === null ? null : requirementNames(requirements);
      const providesFunctions = names !== null && [python.functionsPackage, ...python.functionsPackageProviders ?? []].some((name) => names.has(name));
      if (names && this.facts.programmingModel === "python-v2" && !providesFunctions) {
        this.findings.push(checkFinding({ code: "python.functions-package-missing", status: "problem", message: `requirements.txt does not list ${python.functionsPackage}; the Python v2 model needs it.`, fix: `Add ${python.functionsPackage} to requirements.txt.`, source: python.source, evidence: [{ file: requirementsFile }] }));
      }
      if (names?.has(pythonWorkerPackage.package)) {
        this.findings.push(checkFinding({
          code: "python.worker-package",
          status: "recommended",
          message: `requirements.txt lists ${pythonWorkerPackage.package}; the platform supplies the Python worker.`,
          fix: `Remove ${pythonWorkerPackage.package}. To control the runtime version on Python 3.13 and later, use ${pythonWorkerPackage.runtimePackage}.`,
          source: pythonWorkerPackage.source,
          evidence: [{ file: requirementsFile, line: names.get(pythonWorkerPackage.package), value: pythonWorkerPackage.package }]
        }));
      }
      const app = texts.get(at("function_app.py"));
      if (app !== void 0 && !REGISTER.test(app)) {
        for (const [file, text] of texts) {
          if (!file.endsWith(".py") || file === at("function_app.py") || base !== "." && !file.startsWith(`${base}/`)) continue;
          const blueprint = BLUEPRINT.exec(text);
          if (!blueprint) continue;
          this.findings.push(checkFinding({
            code: `python.blueprint-unregistered.${file}`,
            status: "problem",
            message: `The Blueprint in ${file} is not registered; function_app.py never calls register_functions, so the host does not find its functions.`,
            fix: "Register the Blueprint in function_app.py with app.register_functions(...).",
            source: python.source,
            evidence: [{ file, line: lineOf(text, blueprint.index), value: blueprint[1] }, { file: at("function_app.py") }]
          }));
        }
      }
      const present = python.deployExclusions.filter((item) => existsSync(join3(this.root, base, item)));
      if (!present.length) continue;
      const ignoreFile = at(".funcignore");
      const ignore = this.files.includes(ignoreFile) ? this.read(ignoreFile) : null;
      const listed = new Set((ignore ?? "").split("\n").map((line) => line.trim().replace(/^\//, "").replace(/\/$/, "")).filter(Boolean));
      const missing = present.filter((item) => !listed.has(item));
      if (!missing.length) continue;
      const items = missing.join(", ");
      this.findings.push(checkFinding({
        code: "python.deploy-exclusions",
        status: "recommended",
        message: ignore === null ? "The project has no .funcignore file." : `.funcignore does not exclude ${items}.`,
        fix: `Add ${items} to .funcignore so they stay out of the deployment package.`,
        source: python.source,
        evidence: [{ file: ignoreFile, value: items }]
      }));
    }
  }
  go() {
    const { go } = this.loaded.rules;
    const modules = this.named("go.mod");
    for (const { file, data } of this.hosts) {
      const handler = data?.customHandler;
      if (!handler || typeof handler !== "object" || Array.isArray(handler)) continue;
      const description = handler.description;
      const executable = description?.defaultExecutablePath;
      const goExecutable = typeof executable === "string" && /(?:\.go$|(?:^|[/\\])go(?:\.exe)?$)/i.test(executable);
      const base = posix.dirname(file);
      const goModule = modules.some((module) => {
        const moduleBase = posix.dirname(module);
        return moduleBase === base || moduleBase === "." || base.startsWith(`${moduleBase}/`);
      });
      const goSource = this.files.some((name) => posix.dirname(name) === base && name.endsWith(".go"));
      if (!goExecutable && !goModule && !goSource) continue;
      this.findings.push(checkFinding({
        code: "go.custom-handler",
        status: "recommended",
        message: "This app is a Go custom handler and can migrate to the Go worker.",
        fix: "Keep the custom-handler model when adding functions. To migrate, use the migrate playbook: docs get migrate/custom-handlers-to-go.",
        source: go.customHandlerSource ?? go.source,
        evidence: [{ file, property: "customHandler" }]
      }));
    }
    for (const file of modules) {
      const text = this.read(file);
      if (!text || !text.toLowerCase().includes(go.workerModule.toLowerCase())) continue;
      this.facts.language ??= "go";
      const directive = /^[ \t]*go[ \t]+(\d+\.\d+(?:\.\d+)?)[ \t]*$/m.exec(text);
      if (directive && versionLess(directive[1], go.minimumVersion)) {
        this.findings.push(checkFinding({ code: "go.version", status: "problem", message: `go.mod sets Go ${directive[1]}; the Azure Functions Go worker needs ${go.minimumVersion} or later.`, fix: `Set the go directive in go.mod to ${go.minimumVersion} or later.`, source: go.source, evidence: [{ file, line: lineOf(text, directive.index), value: directive[1] }] }));
      }
      const worker = this.facts.workerRuntime;
      if (worker && worker !== go.workerRuntime) {
        this.findings.push(checkFinding({ code: "go.worker-runtime", status: "problem", message: `FUNCTIONS_WORKER_RUNTIME is ${worker}; Go apps run on the ${go.workerRuntime} worker.`, fix: `Set FUNCTIONS_WORKER_RUNTIME to ${go.workerRuntime}.`, source: go.source, evidence: [{ file: "local.settings.json", property: "Values.FUNCTIONS_WORKER_RUNTIME", value: worker }] }));
      }
    }
  }
};
function scanProject(root, loaded, day) {
  if (!existsSync(root) || !lstatSync(root).isDirectory()) throw new Error(`The folder does not exist: ${root}`);
  const scan = new ProjectScan(root, loaded, day);
  scan.run();
  return { facts: scan.facts, findings: scan.findings, reviewInputs: scan.reviewInputs() };
}

// src/tools/app/checks/app.ts
function planKind(site, plan) {
  return knownPlanKind(site, plan) ?? "dedicated";
}
function runFromPackage(value) {
  const text = value?.trim();
  if (!text) return "unset";
  if (text === "0") return "zero";
  if (text === "1") return "one";
  return /^https:\/\//i.test(text) ? "url" : "other";
}
function customRules(rules) {
  return (rules ?? []).filter((rule) => !(rule.ipAddress?.toLowerCase() === "any" && rule.action?.toLowerCase() === "allow")).length;
}
var MONITORING_TYPES = /\/providers\/microsoft\.(insights\/components|operationalinsights\/workspaces)\/[^/]+$/;
function alertCount(site, scopes) {
  const id = site.id.toLowerCase();
  const group = id.replace(/\/providers\/.*$/, "");
  const subscription = group.replace(/\/resourcegroups\/.*$/, "");
  return scopes.filter((list) => list.some((scope) => {
    const value = scope.toLowerCase();
    return value === id || value.startsWith(`${id}/`) || value === group || value === subscription || value.startsWith(`${group}/`) && MONITORING_TYPES.test(value);
  })).length;
}
function accessFindings(documents, kind, facts) {
  const { site, config, settings } = documents;
  const c = config.properties;
  const findings = [];
  facts.access = {
    publicNetworkAccess: site.properties.publicNetworkAccess ?? "Enabled",
    ipRestrictions: customRules(c.ipSecurityRestrictions),
    scmIpRestrictions: customRules(c.scmIpSecurityRestrictions),
    defaultAction: c.ipSecurityRestrictionsDefaultAction ?? "Allow",
    easyAuth: documents.easyAuth ?? null,
    basicAuth: { scm: documents.basicAuth?.scm ?? null, ftp: documents.basicAuth?.ftp ?? null }
  };
  if (documents.basicAuth?.scm) {
    findings.push(checkFinding({ code: "security.basic-auth.scm", status: "recommended", message: "Basic auth publishing credentials are allowed for the SCM (Kudu) site, so a leaked publish profile can deploy code.", fix: "Set basicPublishingCredentialsPolicies/scm allow=false (`rest PUT`, R1); `deploy code` uses Microsoft Entra ID tokens.", evidence: [{ property: "basicPublishingCredentialsPolicies/scm.allow", value: "true" }] }));
  }
  if (documents.basicAuth?.ftp) {
    findings.push(checkFinding({ code: "security.basic-auth.ftp", status: "recommended", message: "Basic auth publishing credentials are allowed for FTP.", fix: "Set basicPublishingCredentialsPolicies/ftp allow=false (`rest PUT`, R1).", evidence: [{ property: "basicPublishingCredentialsPolicies/ftp.allow", value: "true" }] }));
  }
  if (c.ftpsState === "AllAllowed") {
    findings.push(checkFinding({ code: "security.ftp", status: "recommended", message: "Plain FTP is allowed (ftpsState AllAllowed), so credentials and files can travel unencrypted.", fix: "Set ftpsState to Disabled, or FtpsOnly if FTP is needed (`rest PATCH` on config/web, R1).", evidence: [{ property: "siteConfig.ftpsState", value: c.ftpsState }] }));
  }
  if (c.minTlsVersion === "1.0" || c.minTlsVersion === "1.1") {
    findings.push(checkFinding({ code: "security.min-tls", status: "deprecated", message: `The minimum inbound TLS version is ${c.minTlsVersion}; TLS 1.0 and 1.1 are deprecated.`, fix: "Set minTlsVersion to 1.2 or later (`rest PATCH` on config/web, R1) after checking old clients.", evidence: [{ property: "siteConfig.minTlsVersion", value: c.minTlsVersion }] }));
  }
  if (c.remoteDebuggingEnabled) {
    findings.push(checkFinding({ code: "security.remote-debugging", status: "recommended", message: "Remote debugging is on, which opens extra ports.", fix: "Turn it off when you are not debugging (remoteDebuggingEnabled=false, R1).", evidence: [{ property: "siteConfig.remoteDebuggingEnabled", value: "true" }] }));
  }
  if (!settings.APPLICATIONINSIGHTS_CONNECTION_STRING && !settings.APPINSIGHTS_INSTRUMENTATIONKEY && kind !== "container-apps") {
    findings.push(checkFinding({ code: "monitoring.no-application-insights", status: "recommended", message: "No Application Insights connection is set, so there are no execution logs, failures, or traces.", fix: "Create or pick an Application Insights resource and set APPLICATIONINSIGHTS_CONNECTION_STRING (`settings set`, R1).", evidence: [{ property: "APPLICATIONINSIGHTS_CONNECTION_STRING" }] }));
  }
  if (documents.alertScopes) {
    facts.alertRules = alertCount(site, documents.alertScopes);
    if (facts.alertRules === 0) {
      findings.push(checkFinding({ code: "monitoring.no-alerts", status: "recommended", message: "No metric or log alert rule targets the app, its resource group, or the subscription, so failures go unnoticed.", fix: "Add an alert on failed requests or exceptions (for example a log alert on the Application Insights resource) with an action group.", evidence: [{ property: "Microsoft.Insights/metricAlerts, scheduledQueryRules" }] }));
    }
  }
  return findings;
}
function checkApp(documents, loaded, day) {
  const { site, config, plan, settings } = documents;
  const { lifecycle, rules } = loaded;
  const kind = planKind(site, plan);
  const runtime = runtimeOf(site, config, settings);
  const language = languageOf(runtime.stack);
  const version = language ? normalizeVersion(language, runtime.version) : null;
  const extension = settings.FUNCTIONS_EXTENSION_VERSION?.trim();
  const worker = settings.FUNCTIONS_WORKER_RUNTIME?.trim().toLowerCase();
  const facts = { hostingPlan: kind, runtime: { language: language ?? runtime.stack, version }, extensionVersion: extension, state: site.properties.state, functionCount: documents.functions?.length };
  const findings = [];
  const { linuxFxVersion, netFrameworkVersion } = config.properties;
  const container = /^DOCKER\|/i.test(linuxFxVersion ?? "") || /container/i.test(site.kind ?? "");
  if (worker === "dotnet" || worker === "dotnet-isolated") facts.workerRuntime = worker;
  if (language === "dotnet" || facts.workerRuntime) {
    if (linuxFxVersion && /^dotnet(?:-isolated)?\|\d+(?:\.\d+)*$/i.test(linuxFxVersion)) facts.linuxFxVersion = linuxFxVersion;
    if (netFrameworkVersion && /^v?\d+(?:\.\d+)*$/i.test(netFrameworkVersion)) facts.netFrameworkVersion = netFrameworkVersion;
  }
  if (site.properties.state && site.properties.state !== "Running") {
    findings.push(checkFinding({ code: "health.not-running", status: "problem", message: `The app state is ${site.properties.state}.`, fix: "Start the app if it should serve traffic (`app start`).", evidence: [{ property: "properties.state", value: site.properties.state }] }));
  }
  if (documents.functions && documents.functions.length === 0) {
    findings.push(checkFinding({ code: "health.no-functions", status: "problem", message: "The host reports no functions.", fix: "Check the latest deployment (`deployments list`) and startup errors (`logs query --preset errors`).", evidence: [{ property: "functions" }] }));
  }
  if (extension && kind !== "flex-consumption") {
    const major = /^~([123])$/.exec(extension)?.[0];
    if (major) {
      const host = lifecycle.hostVersions[major];
      findings.push(checkFinding({
        code: "runtime.extension-version",
        status: deadlineStatus(host?.end, day) ?? "deprecated",
        message: `FUNCTIONS_EXTENSION_VERSION is ${extension}; Functions runtime ${extension.slice(1)}.x is out of support${host?.end ? ` (ended ${host.end})` : ""}.`,
        fix: "Migrate to runtime 4.x (FUNCTIONS_EXTENSION_VERSION=~4) after you test the app.",
        deadline: host?.end ?? null,
        source: host?.source ?? null,
        evidence: [{ property: "FUNCTIONS_EXTENSION_VERSION", value: extension }]
      }));
    } else if (extension !== "~4") {
      findings.push(checkFinding({ code: "runtime.extension-pinned", status: "recommended", message: `FUNCTIONS_EXTENSION_VERSION is pinned to ${extension}, so the app misses runtime fixes.`, fix: "Set FUNCTIONS_EXTENSION_VERSION to ~4 unless a pin is needed for a known regression.", source: lifecycle.hostVersions["~3"]?.source ?? null, evidence: [{ property: "FUNCTIONS_EXTENSION_VERSION", value: extension }] }));
    }
  }
  const explicitStack = runtimeOf(site, config, {}).stack?.toLowerCase();
  if (explicitStack === "dotnet-isolated" && worker && worker !== explicitStack && KNOWN_WORKERS.test(worker)) {
    facts.programmingModel = "dotnet-isolated";
    const stackEvidence = site.properties.functionAppConfig?.runtime?.name ? { property: "functionAppConfig.runtime.name", value: "dotnet-isolated" } : linuxFxVersion ? { property: "siteConfig.linuxFxVersion", value: linuxFxVersion } : { property: "siteConfig.windowsFxVersion", value: config.properties.windowsFxVersion };
    findings.push(checkFinding({
      code: "dotnet.isolated-worker-runtime",
      status: kind === "flex-consumption" ? "recommended" : "problem",
      message: `The Azure stack says .NET isolated, but the FUNCTIONS_WORKER_RUNTIME app setting is ${worker}.`,
      fix: kind === "flex-consumption" ? "Verify the deployed code matches functionAppConfig.runtime; Flex Consumption uses that stack rather than FUNCTIONS_WORKER_RUNTIME." : "Verify the deployed code is isolated, then follow the migration guide to coordinate the app setting change with the isolated deployment.",
      source: kind === "flex-consumption" ? "https://learn.microsoft.com/azure/azure-functions/functions-app-settings#flex-consumption-plan-deprecations" : "https://learn.microsoft.com/azure/azure-functions/migrate-dotnet-to-isolated-model#before-you-publish-your-migrated-project",
      evidence: [{ property: "FUNCTIONS_WORKER_RUNTIME", value: worker }, stackEvidence]
    }));
  } else if (worker === "dotnet") {
    facts.programmingModel = "dotnet-in-process";
    const finding = modelFinding(loaded, "dotnet-in-process", day, [{ property: "FUNCTIONS_WORKER_RUNTIME", value: "dotnet" }]);
    if (finding) findings.push(finding);
  } else if (worker === "dotnet-isolated") {
    facts.programmingModel = "dotnet-isolated";
  }
  if (language && version) {
    const finding = languageFinding(loaded, language, version, day, [{ property: "runtime", value: `${runtime.stack}|${runtime.version ?? ""}` }], {
      os: appOs(site),
      plan: knownPlanKind(site, plan)
    });
    if (finding) findings.push(finding);
  }
  if (kind === "linux-consumption") {
    const entry = lifecycle.hostingPlans["linux-consumption"];
    findings.push(checkFinding({ code: "hosting.linux-consumption", status: deadlineStatus(entry.end, day) ?? "eol-scheduled", message: `${entry.title} retires on ${entry.end ?? "a future date"}.`, fix: `Move the app to the ${entry.target}.`, deadline: entry.end, source: entry.source, evidence: [{ property: "serverFarm.sku", value: plan?.sku?.name ?? "Dynamic" }] }));
    const stop = entry.runtimeStop;
    if (stop && extension === stop.hostVersion) {
      findings.push(checkFinding({ code: "hosting.linux-consumption.runtime-stop", status: deadlineStatus(stop.end, day) ?? "eol-scheduled", message: `Apps on runtime ${stop.hostVersion} in the ${entry.title} stop running on ${stop.end}.`, fix: `Migrate to runtime ~4 and the ${entry.target}.`, deadline: stop.end, source: stop.source, evidence: [{ property: "FUNCTIONS_EXTENSION_VERSION", value: extension }] }));
    }
  }
  if (kind === "windows-consumption") {
    const entry = lifecycle.hostingPlans["windows-consumption"];
    if (entry?.status === "legacy") {
      findings.push(checkFinding({ code: "hosting.windows-consumption.legacy", status: "recommended", message: `The ${entry.title} is a legacy plan.`, fix: `Consider the ${entry.target} for new work.`, source: entry.source, evidence: [{ property: "serverFarm.sku", value: plan?.sku?.name ?? "Dynamic" }] }));
    }
  }
  findings.push(...deprecatedSettingFindings(rules, Object.keys(settings), (name) => [{ property: name }], kind === "flex-consumption"));
  const insights = rules.applicationInsights;
  if (settings[insights.instrumentationKey] && !settings[insights.connectionString]) {
    findings.push(checkFinding({ code: "monitoring.instrumentation-key", status: "deprecated", message: `${insights.instrumentationKey} is set without ${insights.connectionString}; instrumentation key ingestion is retired.`, fix: `Set ${insights.connectionString} and remove ${insights.instrumentationKey}.`, source: insights.source, evidence: [{ property: insights.instrumentationKey }] }));
  }
  if (site.properties.httpsOnly === false) {
    findings.push(checkFinding({ code: "config.https-only", status: "recommended", message: "HTTPS Only is off, so HTTP endpoints accept plain HTTP.", fix: "Set httpsOnly to true (`rest PATCH` on the site, R1).", evidence: [{ property: "properties.httpsOnly", value: "false" }] }));
  }
  const recommended = rules.deploymentMethod.recommended[kind];
  const runFrom = runFromPackage(settings.WEBSITE_RUN_FROM_PACKAGE);
  if (recommended && !container) {
    if (kind === "linux-consumption" && runFrom === "one") {
      findings.push(checkFinding({ code: "config.run-from-package.wrong-on-linux-consumption", status: "problem", message: "WEBSITE_RUN_FROM_PACKAGE=1 is not supported on the Linux Consumption plan; deployments can fail or not load.", fix: "Deploy with a package URL (WEBSITE_RUN_FROM_PACKAGE=<blob URL>) or move to Flex Consumption.", source: rules.deploymentMethod.source, evidence: [{ property: "WEBSITE_RUN_FROM_PACKAGE", value: runFrom }] }));
    } else if (kind !== "linux-consumption" && runFrom === "unset") {
      findings.push(checkFinding({ code: "config.run-from-package.missing", status: "recommended", message: "WEBSITE_RUN_FROM_PACKAGE is not set, so the app runs from extracted files.", fix: "Deploy with `deploy code`, which runs from the package (WEBSITE_RUN_FROM_PACKAGE=1).", source: rules.deploymentMethod.source, evidence: [{ property: "WEBSITE_RUN_FROM_PACKAGE", value: runFrom }] }));
    }
  }
  findings.push(...accessFindings(documents, kind, facts));
  return { facts, findings };
}

// src/tools/app/docs.ts
import { existsSync as existsSync2, readdirSync as readdirSync2, readFileSync as readFileSync3, statSync as statSync2 } from "node:fs";
import { join as join4, relative as relative3 } from "node:path";
function slugify(title) {
  return title.toLowerCase().replace(/^\d+[a-z]?\.\s*/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
function parseDoc(id, markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let title = id;
  const sections = [];
  let current;
  let inFence = false;
  const flush = () => {
    if (!current) return;
    let slug = slugify(current.title) || "section";
    let suffix = 2;
    while (sections.some((section) => section.id === `${id}/${slug}`)) slug = `${slugify(current.title)}-${suffix++}`;
    sections.push({ id: `${id}/${slug}`, file: id, title: current.title, content: current.lines.join("\n").trim() });
  };
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (!inFence && /^# /.test(line) && title === id) {
      title = line.slice(2).trim();
      continue;
    }
    if (!inFence && /^## /.test(line)) {
      flush();
      current = { title: line.slice(3).trim(), lines: [line] };
      continue;
    }
    current?.lines.push(line);
  }
  flush();
  return { id, title, content: markdown.trim(), sections };
}
function loadDocs(root) {
  if (!existsSync2(root)) {
    throw new ToolError(EXIT.failed, `Docs folder not found at ${root}. Reinstall the azure-functions-skills plugin.`);
  }
  const files = [];
  const walk2 = (dir) => {
    for (const entry of readdirSync2(dir).sort()) {
      const full = join4(dir, entry);
      if (statSync2(full).isDirectory()) walk2(full);
      else if (entry.endsWith(".md")) {
        const id = relative3(root, full).replaceAll("\\", "/").replace(/\.md$/, "").toLowerCase();
        files.push(parseDoc(id, readFileSync3(full, "utf-8")));
      }
    }
  };
  walk2(root);
  return files;
}
function findDoc(docs, id) {
  const wanted = id.toLowerCase().replace(/\.md$/, "").replace(/^\/+/, "");
  for (const file of docs) {
    if (file.id === wanted) return file;
    const section = file.sections.find((candidate) => candidate.id === wanted);
    if (section) return section;
  }
  return void 0;
}
function tokenize(text) {
  return text.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length >= 2);
}
function searchDocs(docs, query2, limit) {
  const terms = [...new Set(tokenize(query2))];
  if (terms.length === 0) return [];
  const hits = [];
  for (const section of docs.flatMap((file) => file.sections)) {
    const title = section.title.toLowerCase();
    const body = section.content.toLowerCase();
    let score = 0;
    let matched = 0;
    for (const term of terms) {
      const inTitle = title.includes(term);
      const occurrences = Math.min(countOccurrences(body, term), 10);
      if (inTitle || occurrences > 0) matched++;
      score += (inTitle ? 5 : 0) + occurrences;
    }
    if (score === 0) continue;
    score *= matched / terms.length;
    hits.push({ id: section.id, title: section.title, score: Math.round(score * 10) / 10, snippet: snippet(section.content, terms) });
  }
  return hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, limit);
}
function countOccurrences(text, term) {
  let count = 0;
  for (let index = text.indexOf(term); index !== -1; index = text.indexOf(term, index + term.length)) count++;
  return count;
}
function snippet(content, terms) {
  const lines = content.split("\n").slice(1).filter((line2) => line2.trim());
  const line = lines.find((candidate) => terms.some((term) => candidate.toLowerCase().includes(term))) ?? lines[0] ?? "";
  const trimmed = line.trim();
  return trimmed.length > 160 ? `${trimmed.slice(0, 157)}...` : trimmed;
}

// src/tools/app/commands/check.ts
var OFFLINE_NOTE = "--offline uses only the bundled lifecycle snapshot; otherwise a newer published copy and live functionAppStacks metadata are used (see data.provenance).";
var METRIC_ALERTS_API_VERSION = "2018-03-01";
var LOG_ALERTS_API_VERSION = "2023-12-01";
var MAX_INVENTORY_CONFIG_READS = 20;
var LANGUAGE_SECTIONS = {
  dotnet: "c-net",
  node: "node-js-typescript",
  python: "python",
  java: "java",
  powershell: "powershell",
  go: "go"
};
function counts(findings) {
  const by = (status) => findings.filter((finding) => finding.status === status).length;
  const parts = [["unsupported", by("unsupported")], ["problem", by("problem")], ["eol-scheduled", by("eol-scheduled")], ["deprecated", by("deprecated")], ["recommended", by("recommended")]].filter(([, count]) => count).map(([status, count]) => `${count} ${status}`);
  return `${findings.length} finding(s)${parts.length ? ` (${parts.join(", ")})` : ""}`;
}
function nextSteps(findings, recheck) {
  if (!findings.length) return ["No rule found a problem. For a deeper review, follow playbooks/review.md."];
  const next = ['Fix "unsupported" and "problem" findings first; each finding has a fix and evidence.'];
  if (findings.some((finding) => /^(?:language|model|runtime|hosting|bundle)\./.test(finding.code) && finding.status !== "recommended")) {
    next.push("Lifecycle findings mean a migration (runtime, language, model, or plan); plan it with the user before changing code.");
  }
  next.push(`After a fix, run \`${recheck}\` again.`);
  return next;
}
function writeReviewChecklist(referencesDir2, scan) {
  const recipes = ["review/source-only-checks", "review/ai-semantic-checks"];
  const section = LANGUAGE_SECTIONS[scan.facts.language ?? ""];
  if (section) recipes.push(`review/language-checks/${section}`);
  if (scan.reviewInputs.hasDependencies) recipes.push("review/supply-chain-checks");
  if (scan.reviewInputs.hasIaC) recipes.push("review/iac-azure-resource-checks");
  const docs = loadDocs(referencesDir2);
  const content = "# Azure Functions review checklist\n\n" + recipes.map((id) => {
    const doc = findDoc(docs, id);
    if (!doc) throw new ToolError(EXIT.failed, `Review recipe ${id} is missing. Reinstall the azure-functions-skills plugin.`);
    return doc.content;
  }).join("\n\n---\n\n") + "\n";
  const hash = createHash("sha256").update(scan.facts.projectPath).digest("hex").slice(0, 24);
  const file = join5(tmpdir(), `azure-functions-review-${hash}.md`);
  const staging = mkdtempSync(join5(tmpdir(), "azure-functions-review-"));
  try {
    const pending = join5(staging, "checklist.md");
    writeFileSync(pending, content, { encoding: "utf8", mode: 384 });
    renameSync(pending, file);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return { file, recipes, chars: content.length };
}
async function languages(args, context) {
  const loaded = await loadLifecycle(context, boolFlag(args, "offline"));
  const filter = stringFlag(args, "lang")?.toLowerCase();
  if (filter && !LANGUAGES.includes(filter)) {
    throw new ToolError(EXIT.usage, `Unknown language: ${filter}.`, { next: [`Use one of: ${LANGUAGES.join(", ")}.`] });
  }
  const day = today(context.now());
  const result3 = {};
  for (const language of filter ? [filter] : LANGUAGES) {
    result3[language] = (loaded.lifecycle.languageVersions.versions[language] ?? []).map((entry) => ({
      ...entry,
      status: runtimeStatus(entry, day)
    }));
  }
  return { loaded, result: result3, day };
}
async function inventory(resourceGroup, args, context) {
  let subscription = stringFlag(args, "subscription");
  validateScope({ resourceGroup, subscription });
  if (!subscription) {
    const account = await context.run("az", ["account", "show", "--query", "id", "--output", "tsv"]);
    subscription = account.ok ? account.stdout.trim() : "";
    if (!subscription) throw new ToolError(EXIT.precheck, "No active Azure CLI subscription. Run `az login` or pass --subscription <id>.");
    validateScope({ subscription });
  }
  const path = `/subscriptions/${subscription}/resourceGroups/${encodeURIComponent(resourceGroup)}/providers/Microsoft.Web/sites`;
  const [sites, loaded] = await Promise.all([
    armList(context.client, path, WEB_API_VERSION),
    loadLifecycle(context, boolFlag(args, "offline"))
  ]);
  const day = today(context.now());
  let configReads = 0;
  const apps = await Promise.all(sites.filter((site) => site.kind?.toLowerCase().split(",").includes("functionapp")).map(async (site) => {
    const os = appOs(site);
    const plan = knownPlanKind(site);
    let runtime = runtimeOf(site, { properties: site.properties.siteConfig ?? {} }, {});
    if ((!runtime.stack || !runtime.version) && plan !== "flex-consumption" && configReads < MAX_INVENTORY_CONFIG_READS) {
      const target = parseAppId(site.id ?? "");
      if (target && !target.slot && target.subscriptionId.toLowerCase() === subscription.toLowerCase() && target.resourceGroup.toLowerCase() === resourceGroup.toLowerCase()) {
        configReads += 1;
        const config = await tryRead(() => context.client.arm("GET", `${target.siteId}/config/web`, WEB_API_VERSION));
        if (config?.properties) {
          const configured = runtimeOf(site, config, {});
          if (configured.stack) runtime = configured;
        }
      }
    }
    const language = languageOf(runtime.stack);
    const version = language ? normalizeVersion(language, runtime.version) : null;
    const entry = language && version ? languageEntry(loaded.lifecycle, language, version, os) : void 0;
    const recommendation = language && version ? recommendTarget(language, version, { os, plan }, loaded.lifecycle.languageVersions.versions[language] ?? []) : { compatibility: "unknown", candidates: [] };
    return {
      name: site.name,
      language: language ?? runtime.stack ?? null,
      version,
      os: os ?? null,
      plan: plan ?? null,
      status: entry ? runtimeStatus(entry, day) : "unknown",
      end: entry?.end ?? null,
      ...recommendation
    };
  }));
  return {
    summary: `${apps.length} Function App(s) in ${resourceGroup}; ${apps.filter((app) => app.status === "unsupported").length} out of support, ${apps.filter((app) => app.status === "eol-scheduled").length} ending within ${LANGUAGE_WARNING_DAYS} days, ${apps.filter((app) => app.status === "unknown").length} unknown.`,
    data: { resourceGroup, provenance: loaded.provenance, apps },
    next: apps.some((app) => app.status === "unknown") ? ["Use `check app --app <name>` for apps whose runtime or support status could not be determined from the available configuration."] : []
  };
}
var checkCommands = [
  {
    name: "lifecycle",
    usage: "lifecycle [--lang <dotnet|node|python|java|powershell> | --resource-group <rg> [--subscription <id>]] [--offline]",
    description: "List lifecycle data, or inventory a resource group\u2019s Function App runtimes and supported upgrade targets.",
    details: [
      'Status is "unsupported" on or after the end date, "eol-scheduled" within 365 days of it, or "deprecated", "preview", or "supported". A null end means no confirmed date.',
      "With --resource-group, inventory uses the Azure CLI active subscription unless --subscription is passed. Missing runtime data is reported as unknown.",
      OFFLINE_NOTE
    ],
    async handler(args, context) {
      const resourceGroup = stringFlag(args, "resource-group");
      if (resourceGroup !== void 0) {
        if (stringFlag(args, "lang") !== void 0) throw new ToolError(EXIT.usage, "Use either --lang or --resource-group, not both.");
        return inventory(resourceGroup, args, context);
      }
      if (stringFlag(args, "subscription") !== void 0) throw new ToolError(EXIT.usage, "--subscription requires --resource-group.");
      const { loaded, result: result3, day } = await languages(args, context);
      const { lifecycle } = loaded;
      return {
        summary: `Lifecycle data as of ${day} (snapshot ${loaded.provenance.snapshot}, live ${loaded.provenance.live}).`,
        data: {
          provenance: loaded.provenance,
          languages: result3,
          programmingModels: lifecycle.programmingModels,
          hostVersions: lifecycle.hostVersions,
          extensionBundles: lifecycle.extensionBundles,
          hostingPlans: lifecycle.hostingPlans
        },
        next: ["Compare these versions with `check project` or `check app` findings; plan upgrades before the end date."]
      };
    }
  },
  {
    name: "check project",
    usage: "check project [--dir <path>] [--offline]",
    description: "Scan a local Functions project with deterministic rules: lifecycle, configuration, packaging, and secret files.",
    details: [
      "Does not modify the project; scans up to 4 folders deep and 2000 files. Writes the matching review checklist to a temporary file.",
      "Each finding has code (rule ID), status, severity, deadline, source, and evidence (file, line, property).",
      OFFLINE_NOTE
    ],
    async handler(args, context) {
      const dir = resolve(stringFlag(args, "dir") ?? process.cwd());
      const loaded = await loadLifecycle(context, boolFlag(args, "offline"));
      let scan;
      try {
        scan = scanProject(dir, loaded, today(context.now()));
      } catch (error) {
        throw new ToolError(EXIT.usage, error.message, { next: ["Pass --dir with the Function App folder."] });
      }
      const findings = sortFindings(scan.findings);
      const reviewChecklist = writeReviewChecklist(context.referencesDir, scan);
      return {
        summary: `${counts(findings)} in ${dir}.`,
        data: { provenance: loaded.provenance, facts: scan.facts, reviewChecklist },
        findings,
        next: nextSteps(findings, "check project")
      };
    }
  },
  {
    name: "check app",
    usage: "check app --app <name|id> [--offline]",
    description: "Check a deployed Function App with deterministic rules: lifecycle, health, deprecated settings, security exposure, monitoring and alerts, and deployment.",
    details: [
      "Read-only. Reads the site, its config, the plan, the functions list, basic auth policies, authentication (EasyAuth) state, and alert rules. Reports only recognized non-secret setting values.",
      "data.facts.access summarizes exposure (public network access, IP restriction counts, EasyAuth, basic auth); null means it could not be read.",
      "For .NET apps, data.facts includes the recognized worker runtime and .NET stack settings when available.",
      OFFLINE_NOTE
    ],
    async handler(args, context) {
      const { client } = context;
      const app = await appTarget(client, args);
      const [loaded, site, config, settings, functions, scm, ftp, auth, metricAlerts, logAlerts] = await Promise.all([
        loadLifecycle(context, boolFlag(args, "offline")),
        client.arm("GET", app.id, WEB_API_VERSION),
        client.arm("GET", `${app.id}/config/web`, WEB_API_VERSION),
        client.arm("POST", `${app.id}/config/appsettings/list`, WEB_API_VERSION, { idempotent: true }),
        tryRead(() => client.arm("GET", `${app.id}/functions`, WEB_API_VERSION)),
        tryRead(() => client.arm("GET", `${app.id}/basicPublishingCredentialsPolicies/scm`, WEB_API_VERSION)),
        tryRead(() => client.arm("GET", `${app.id}/basicPublishingCredentialsPolicies/ftp`, WEB_API_VERSION)),
        tryRead(() => client.arm("GET", `${app.id}/config/authsettingsV2`, WEB_API_VERSION)),
        tryRead(() => armList(client, `/subscriptions/${app.subscriptionId}/providers/Microsoft.Insights/metricAlerts`, METRIC_ALERTS_API_VERSION)),
        tryRead(() => armList(client, `/subscriptions/${app.subscriptionId}/providers/Microsoft.Insights/scheduledQueryRules`, LOG_ALERTS_API_VERSION))
      ]);
      const plan = site.properties.serverFarmId ? await tryRead(() => client.arm("GET", site.properties.serverFarmId, WEB_API_VERSION)) : void 0;
      const alertScopes = metricAlerts && logAlerts ? [...metricAlerts, ...logAlerts].map((rule) => rule.properties?.scopes ?? []) : void 0;
      const result3 = checkApp({
        site,
        config,
        plan,
        settings: settings.properties ?? {},
        functions: functions?.value,
        basicAuth: { scm: scm?.properties?.allow, ftp: ftp?.properties?.allow },
        easyAuth: auth?.properties?.platform?.enabled,
        alertScopes
      }, loaded, today(context.now()));
      const findings = sortFindings(result3.findings);
      return {
        summary: `${counts(findings)} on ${app.name}.`,
        data: { provenance: loaded.provenance, facts: result3.facts },
        findings,
        next: nextSteps(findings, `check app --app ${app.name}`)
      };
    }
  }
];

// src/tools/app/commands/ops.ts
var POLL_MS = 1e4;
function readHostStatus(client, app) {
  return client.arm("GET", `${app.id}/hostruntime/admin/host/status`, WEB_API_VERSION);
}
function isRestarted(before, after, elapsedMs) {
  if (after.state !== "Running") return false;
  if (before?.instanceId && after.instanceId && before.instanceId !== after.instanceId) return true;
  if (typeof after.processUptime !== "number") return false;
  if (typeof before?.processUptime === "number") return after.processUptime < before.processUptime;
  return after.processUptime <= elapsedMs + POLL_MS;
}
var opsCommands = [
  {
    name: "host status",
    usage: "host status --app <name|id> [--slot <s>] [--full]",
    description: "Show the Functions host state, version, extension bundle, and uptime.",
    details: ["--full returns the raw host status payload from the runtime (all fields).", "Function list, trigger types, and disabled state: `functions list`."],
    handler: async (args, { client }) => {
      const app = await appTarget(client, args);
      const status = await readHostStatus(client, app);
      const findings = [];
      if (status.state !== "Running") {
        findings.push({ severity: "error", code: "HostNotRunning", message: `Host state is ${status.state ?? "unknown"}${status.errors?.length ? `: ${status.errors.join("; ")}` : ""}.`, fix: "Check `logs query --preset errors` and `settings list` (storage and Key Vault references)." });
      }
      return {
        summary: `${app.label}: host ${status.state ?? "unknown"}, version ${status.version ?? "unknown"}.`,
        data: boolFlag(args, "full") ? status : { state: status.state, version: status.version, platformVersion: status.platformVersion, extensionBundle: status.extensionBundle, uptimeSeconds: typeof status.processUptime === "number" ? Math.round(status.processUptime / 1e3) : void 0, errors: status.errors },
        findings
      };
    }
  },
  {
    name: "keys list",
    usage: "keys list --app <name|id> [--slot <s>] [--function <name>]",
    description: "List host key names (master, function, system), or one function's key names with --function. Values are never printed.",
    handler: async (args, { client }) => {
      const app = await appTarget(client, args);
      const fn = stringFlag(args, "function");
      if (fn) {
        const keys2 = await client.arm("POST", `${app.id}/functions/${encodeURIComponent(fn)}/listkeys`, WEB_API_VERSION, { idempotent: true });
        const names = Object.keys(keys2 ?? {});
        return {
          summary: `${app.label}/${fn}: ${names.length} function key(s). Values are hidden.`,
          data: { function: fn, keys: names },
          next: ["To call the function with a key, let the user copy it themselves; do not print key values."]
        };
      }
      const keys = await client.arm("POST", `${app.id}/host/default/listkeys`, WEB_API_VERSION, { idempotent: true });
      return {
        summary: `${app.label}: ${Object.keys(keys.functionKeys ?? {}).length} function key(s), ${Object.keys(keys.systemKeys ?? {}).length} system key(s). Values are hidden.`,
        data: { masterKey: Boolean(keys.masterKey), functionKeys: Object.keys(keys.functionKeys ?? {}), systemKeys: Object.keys(keys.systemKeys ?? {}) },
        next: ["To call a function with a key, let the user copy it themselves; do not print key values."]
      };
    }
  },
  {
    name: "restart",
    usage: "restart --app <name|id> [--slot <s>] [--approve] [--wait 180]",
    description: "Restart the app once and verify the new host process through the host status.",
    handler: async (args, { client, sleep }) => {
      const app = await appTarget(client, args);
      const waitSeconds = intFlag(args, "wait", 180, 900);
      requireApproval(args, `restart ${app.ref}`, {
        risk: "R1",
        impact: `Restart ${app.label}. In-flight executions stop; the app is unavailable for a short time.`,
        steps: [{ action: "restart", method: "POST", url: `${app.id}/restart` }],
        rollback: "None needed; the app comes back on its own."
      });
      const before = await tryRead(() => readHostStatus(client, app));
      try {
        await client.arm("POST", `${app.id}/restart`, WEB_API_VERSION);
      } catch (error) {
        if (isOutcomeUnknown(error)) throw outcomeUnknown(error, `Restart of ${app.label}`, `host status ${app.ref}`);
        throw error;
      }
      const result3 = await waitFor(() => tryRead(() => readHostStatus(client, app)), (status, elapsed) => isRestarted(before, status, elapsed), { sleep, waitMs: waitSeconds * 1e3, intervalMs: POLL_MS });
      const data = { verified: result3.done, waitedSeconds: Math.round(result3.elapsedMs / 1e3), state: result3.value?.state, before: before && { instanceId: before.instanceId, uptimeSeconds: secondsOf(before) }, after: result3.value && { instanceId: result3.value.instanceId, uptimeSeconds: secondsOf(result3.value) } };
      if (result3.done) return { summary: `${app.label} restarted and the host is Running.`, data };
      return {
        summary: `${app.label}: restart was sent once, but a new host process was not confirmed within ${waitSeconds}s.`,
        data,
        findings: [{ severity: "warning", code: "RestartNotVerified", message: "The restart request succeeded but the host status did not show a new process yet.", fix: "Do not restart again. Run `host status` in a minute; if the host is not Running, check `logs query --preset errors`." }]
      };
    }
  }
];
function secondsOf(status) {
  return typeof status.processUptime === "number" ? Math.round(status.processUptime / 1e3) : void 0;
}

// src/tools/app/checks/storage.ts
function connectionStorageAccount(value) {
  return /(?:^|;)\s*AccountName\s*=\s*([^;]+)/i.exec(value)?.[1].trim();
}
function validStorageAccount(name) {
  return name !== void 0 && /^[a-z0-9]{3,24}$/.test(name);
}
async function resolveStorageIds(client, names) {
  const valid = [...new Set(names.filter(validStorageAccount))];
  if (!valid.length) return /* @__PURE__ */ new Map();
  const rows = await queryGraph(client, `resources | where type =~ 'microsoft.storage/storageaccounts' and name in~ (${valid.map((name) => `'${name}'`).join(", ")}) | project id, name`);
  return new Map(rows.map(({ name, id }) => [name.toLowerCase(), id]));
}
function parseStorageConnections(settings) {
  return Object.entries(settings).flatMap(([setting, value]) => {
    const account = connectionStorageAccount(value);
    const key = /(?:^|;)\s*AccountKey\s*=\s*([^;]+)/i.exec(value)?.[1].trim();
    return account && key ? [{ setting, account, key }] : [];
  });
}
async function checkStorageKeys(client, connections) {
  const accounts = [...new Set(connections.map((connection) => connection.account.toLowerCase()))];
  if (!accounts.length) return [];
  let ids = /* @__PURE__ */ new Map();
  let graphReadable = true;
  try {
    ids = await resolveStorageIds(client, accounts);
  } catch {
    graphReadable = false;
  }
  const keys = new Map(await Promise.all([...ids].map(async ([name, id]) => {
    try {
      const result3 = await client.arm(
        "POST",
        `${id}/listKeys`,
        "2023-05-01",
        { omitErrorDetails: true }
      );
      return [name, result3.keys?.flatMap(({ keyName, value }) => (keyName === "key1" || keyName === "key2") && value ? [value] : [])];
    } catch {
      return [name, void 0];
    }
  })));
  return connections.map(({ setting, account, key }) => {
    const name = account.toLowerCase();
    const current = keys.get(name);
    const status = !graphReadable ? "unreadable" : !ids.has(name) ? "account-not-found" : !current?.length ? "unreadable" : current.includes(key) ? "current" : "stale-key";
    return { setting, account, status };
  });
}

// src/tools/app/commands/settings.ts
var FLEX_UNSUPPORTED_SETTINGS = /* @__PURE__ */ new Set([
  "ENABLE_ORYX_BUILD",
  "FUNCTIONS_EXTENSION_VERSION",
  "FUNCTIONS_WORKER_RUNTIME",
  "FUNCTIONS_WORKER_RUNTIME_VERSION",
  "FUNCTIONS_MAX_HTTP_CONCURRENCY",
  "FUNCTIONS_WORKER_PROCESS_COUNT",
  "FUNCTIONS_WORKER_DYNAMIC_CONCURRENCY_ENABLED",
  "SCM_DO_BUILD_DURING_DEPLOYMENT",
  "WEBSITE_CONTENTAZUREFILECONNECTIONSTRING",
  "WEBSITE_CONTENTOVERVNET",
  "WEBSITE_CONTENTSHARE",
  "WEBSITE_DNS_SERVER",
  "WEBSITE_MAX_DYNAMIC_APPLICATION_SCALE_OUT",
  "WEBSITE_NODE_DEFAULT_VERSION",
  "WEBSITE_RUN_FROM_PACKAGE",
  "WEBSITE_SKIP_CONTENTSHARE_VALIDATION",
  "WEBSITE_VNET_ROUTE_ALL"
]);
var CONNECTION_STRING_TYPES = ["Custom", "SQLAzure", "SQLServer", "MySql", "PostgreSQL", "RedisCache", "DocDb", "ServiceBus", "EventHub", "NotificationHub", "ApiHub"];
var SETTING_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,255}$/;
var KV_WAIT_MS = 6e4;
var KV_POLL_MS = 1e4;
function valueOf(entry) {
  return typeof entry === "string" ? entry : entry?.value;
}
function sameEntry(a, b) {
  if (a === void 0 || b === void 0) return a === b;
  if (typeof a === "string" || typeof b === "string") return a === b;
  return a.value === b.value && a.type.toLowerCase() === b.type.toLowerCase();
}
function listCollection(client, app, kind) {
  return client.arm("POST", `${app.id}/config/${kind}/list`, WEB_API_VERSION, { idempotent: true, omitErrorDetails: true });
}
async function hostingPlanOf(client, app) {
  const site = await client.arm("GET", app.id, WEB_API_VERSION);
  const plan = !site.properties.functionAppConfig && site.properties.serverFarmId ? await tryRead(() => client.arm("GET", site.properties.serverFarmId, WEB_API_VERSION)) : void 0;
  return detectPlan(site, plan);
}
function stripFinalNewline(text) {
  return text.replace(/\r?\n$/, "");
}
async function requestedValues(args, context) {
  const values = /* @__PURE__ */ new Map();
  const name = stringFlag(args, "name");
  const inline = stringFlag(args, "value");
  const file = stringFlag(args, "value-file");
  if (inline !== void 0 && file !== void 0) throw new ToolError(EXIT.usage, "Use either --value or --value-file, not both.");
  if (name !== void 0) {
    if (inline === void 0 && file === void 0) throw new ToolError(EXIT.usage, `Pass --value <v> or --value-file <file|-> for ${name}.`);
    values.set(name, file !== void 0 ? stripFinalNewline(await context.readInput(file)) : inline);
  } else if (inline !== void 0 || file !== void 0) {
    throw new ToolError(EXIT.usage, "--value and --value-file need --name.");
  }
  for (const pair of listFlag(args, "set")) {
    const eq = pair.indexOf("=");
    if (eq < 1) throw new ToolError(EXIT.usage, "--set expects NAME=VALUE.");
    values.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  if (values.size === 0) throw new ToolError(EXIT.usage, "Nothing to set. Pass --name <n> --value <v>, --name <n> --value-file <file|->, or --set NAME=VALUE (repeatable).");
  return values;
}
function validateNames(names) {
  for (const name of names) {
    if (!SETTING_NAME.test(name)) throw new ToolError(EXIT.usage, `Invalid setting name "${name}". Use letters, digits, and _ . : -.`);
  }
}
function connectionStringType(args) {
  const raw = stringFlag(args, "type") ?? "Custom";
  const type = CONNECTION_STRING_TYPES.find((item) => item.toLowerCase() === raw.toLowerCase());
  if (!type) throw new ToolError(EXIT.usage, `Unknown --type "${raw}". Use one of: ${CONNECTION_STRING_TYPES.join(", ")}.`);
  return type;
}
function kindOf(args) {
  return boolFlag(args, "connection-string") ? "connectionstrings" : "appsettings";
}
function collectionLabel(kind) {
  return kind === "appsettings" ? "app settings" : "connection strings";
}
async function applyEdits(args, context, app, kind, edit, command, extraSteps = []) {
  const { client } = context;
  const current = (await listCollection(client, app, kind)).properties ?? {};
  const edits = edit(current);
  const merged = { ...current };
  const changes = [];
  for (const [name, next] of edits) {
    const existingName = Object.keys(current).find((key) => key.toLowerCase() === name.toLowerCase());
    const before = existingName === void 0 ? void 0 : current[existingName];
    if (next === void 0) {
      if (existingName === void 0) {
        changes.push({ name, action: "unchanged" });
        continue;
      }
      delete merged[existingName];
      changes.push({ name: existingName, action: "remove" });
      continue;
    }
    if (existingName !== void 0) delete merged[existingName];
    merged[existingName ?? name] = next;
    const action = before === void 0 ? "add" : sameEntry(before, next) ? "unchanged" : "update";
    changes.push({ name: existingName ?? name, action });
  }
  const effective = changes.filter((change) => change.action !== "unchanged");
  if (effective.length === 0) return { changes, verified: true, findings: [] };
  const destructive = effective.some((change) => change.action !== "add");
  const step2 = { action: `replace ${collectionLabel(kind)} (full merged collection, ${Object.keys(merged).length} entries)`, method: "PUT", url: `${app.id}/config/${kind}?api-version=${WEB_API_VERSION}` };
  requireApproval(args, command, {
    risk: destructive ? "R2" : "R1",
    impact: `${effective.map((change) => `${change.action} ${change.name}`).join(", ")} on ${app.label}. Every other entry is kept. The app restarts.`,
    steps: [step2, ...extraSteps],
    rollback: destructive ? "Set the previous values again; the tool cannot restore secret values it never printed, so keep them before you approve." : `settings delete ${app.ref} ${effective.map((change) => `--name ${change.name}`).join(" ")}${kind === "connectionstrings" ? " --connection-string" : ""}`,
    changes
  });
  try {
    await client.arm("PUT", `${app.id}/config/${kind}`, WEB_API_VERSION, { body: { properties: merged }, omitErrorDetails: true });
  } catch (error) {
    if (isOutcomeUnknown(error)) throw outcomeUnknown(error, `Update of ${collectionLabel(kind)}`, `settings list ${app.ref}`);
    throw error;
  }
  const after = (await listCollection(client, app, kind)).properties ?? {};
  const findings = [];
  const verified = effective.every((change) => change.action === "remove" ? !(change.name in after) : sameEntry(after[change.name], merged[change.name]));
  if (!verified) findings.push({ severity: "warning", code: "SettingsNotVerified", message: "The read-back does not match the requested change yet.", fix: `Run \`settings list ${app.ref}\` in a minute. Do not resend.` });
  if (kind !== "appsettings") return { changes, verified, findings };
  const keyVault = await checkKeyVaultReferences(context, app, effective, merged);
  findings.push(...keyVault.findings);
  return { changes, verified, findings, keyVaultReferences: keyVault.statuses.length ? keyVault.statuses : void 0 };
}
async function checkKeyVaultReferences(context, app, changes, merged) {
  const names = changes.filter((change) => change.action !== "remove" && isKeyVaultReference(valueOf(merged[change.name]) ?? "")).map((change) => change.name);
  const findings = [];
  const statuses = [];
  for (const name of names) {
    const read = () => tryRead(() => context.client.arm("GET", `${app.id}/config/configreferences/appsettings/${encodeURIComponent(name)}`, WEB_API_VERSION, { omitErrorDetails: true }));
    let status = await read();
    if (status?.properties?.status !== "Resolved" && !isFinalFailure(status?.properties?.status)) {
      status = (await waitFor(read, (value) => value.properties?.status === "Resolved" || isFinalFailure(value.properties?.status), { sleep: context.sleep, waitMs: KV_WAIT_MS, intervalMs: KV_POLL_MS })).value ?? status;
    }
    const state = status?.properties?.status;
    statuses.push({ name, status: state ?? "Unknown" });
    if (state !== "Resolved") {
      findings.push({ severity: "error", code: "KeyVaultReferenceUnresolved", message: `${name}: ${state ?? "status unavailable"}.`, fix: 'Grant the app identity "Key Vault Secrets User" on the vault (separate approval), check the secret URI and vault network access, then run `settings list`.' });
    }
  }
  return { findings, statuses };
}
function readSlotConfigNames(client, app) {
  return tryRead(() => client.arm("GET", `${app.siteId}/config/slotConfigNames`, WEB_API_VERSION));
}
function stickyField(kind) {
  return kind === "appsettings" ? "appSettingNames" : "connectionStringNames";
}
async function planSticky(client, app, kind, names) {
  const current = (await readSlotConfigNames(client, app))?.properties ?? {};
  const lists = { appSettingNames: [...current.appSettingNames ?? []], connectionStringNames: [...current.connectionStringNames ?? []] };
  const field = stickyField(kind);
  const added = names.filter((name) => !lists[field].some((existing) => existing.toLowerCase() === name.toLowerCase()));
  if (added.length === 0) return void 0;
  lists[field].push(...added);
  return { step: { action: `mark ${added.join(", ")} as slot settings (sticky)`, method: "PUT", url: `${app.siteId}/config/slotConfigNames?api-version=${WEB_API_VERSION}`, body: { properties: lists } }, added };
}
async function applySticky(context, app, kind, plan) {
  try {
    await context.client.arm("PUT", `${app.siteId}/config/slotConfigNames`, WEB_API_VERSION, { body: plan.step.body });
  } catch (error) {
    if (isOutcomeUnknown(error)) throw outcomeUnknown(error, "Update of slot setting names", `slots list --app ${app.name}`);
    throw error;
  }
  const after = (await readSlotConfigNames(context.client, app))?.properties?.[stickyField(kind)] ?? [];
  const verified = plan.added.every((name) => after.some((existing) => existing.toLowerCase() === name.toLowerCase()));
  return { verified, findings: verified ? [] : [{ severity: "warning", code: "StickyNotVerified", message: "slotConfigNames does not show the new sticky names yet.", fix: `Run \`slots list --app ${app.name}\` in a minute. Do not resend.` }] };
}
function isFinalFailure(status) {
  return Boolean(status && status !== "Resolved" && status !== "Initialized");
}
function flexFindings(plan, kind, names) {
  if (plan !== "FlexConsumption" || kind !== "appsettings") return [];
  return [...names].filter((name) => FLEX_UNSUPPORTED_SETTINGS.has(name.toUpperCase())).map((name) => ({ severity: "error", code: "FlexUnsupportedSetting", message: `${name} is not used on Flex Consumption.`, fix: "Use properties.functionAppConfig instead (`docs search flex consumption deprecations`)." }));
}
function keyVaultSummary(statuses) {
  if (!statuses?.length) return "";
  const unresolved = statuses.filter((item) => item.status !== "Resolved");
  return unresolved.length === 0 ? ` Key Vault reference resolved: ${statuses.map((item) => item.name).join(", ")}.` : ` Key Vault reference not resolved: ${unresolved.map((item) => `${item.name} (${item.status})`).join(", ")}.`;
}
function result(app, kind, applied) {
  const effective = applied.changes.filter((change) => change.action !== "unchanged");
  const summary = effective.length === 0 ? `${app.label}: nothing to change; the ${collectionLabel(kind)} already match.` : `${app.label}: ${effective.map((change) => `${change.action} ${change.name}`).join(", ")}${applied.verified ? " (verified)" : " (not verified yet)"}.${keyVaultSummary(applied.keyVaultReferences)}`;
  return {
    summary,
    data: { verified: applied.verified, changes: applied.changes, ...applied.keyVaultReferences ? { keyVaultReferences: applied.keyVaultReferences } : {} },
    findings: applied.findings,
    next: effective.length ? ["The app restarts after a settings change. If the host matters, run `host status` once."] : []
  };
}
var settingsCommands = [
  {
    name: "settings set",
    usage: "settings set --app <name|id> [--slot <s>] (--name <n> (--value <v> | --value-file <file|->) | --set NAME=VALUE ...) [--connection-string [--type Custom]] [--sticky] [--approve]",
    description: "Add or update app settings (or connection strings): merges into the full collection, keeps every other value, verifies, and checks Key Vault references. Values are never printed.",
    details: [
      'Use --value-file - (stdin) for secrets so the value is not in the command line; one trailing newline is removed. Prefer a Key Vault reference: --value "@Microsoft.KeyVault(SecretUri=https://<vault>.vault.azure.net/secrets/<name>)".',
      "--sticky also marks the names as slot settings (config/slotConfigNames on the site), so they stay with their slot during a swap.",
      "Adding a setting is R1; replacing an existing value is R2. Every change restarts the app.",
      "On Flex Consumption, settings that the plan does not use (for example WEBSITE_RUN_FROM_PACKAGE, FUNCTIONS_WORKER_RUNTIME) are rejected with exit 6.",
      "To disable one function: --set AzureWebJobs.<FunctionName>.Disabled=true."
    ],
    handler: async (args, context) => {
      const app = await appTarget(context.client, args);
      const kind = kindOf(args);
      if (kind === "appsettings" && stringFlag(args, "type") !== void 0) throw new ToolError(EXIT.usage, "--type applies only with --connection-string.");
      const type = kind === "connectionstrings" ? connectionStringType(args) : void 0;
      const values = await requestedValues(args, context);
      validateNames(values.keys());
      const blocked = flexFindings(await hostingPlanOf(context.client, app), kind, values.keys());
      if (blocked.length) throw new ToolError(EXIT.precheck, `Pre-check failed: ${blocked.map((finding) => finding.message).join(" ")}`, { findings: blocked });
      const command = `settings set ${app.ref}`;
      const sticky = boolFlag(args, "sticky") ? await planSticky(context.client, app, kind, [...values.keys()]) : void 0;
      const applied = await applyEdits(args, context, app, kind, () => new Map([...values].map(([name, value]) => [name, type ? { value, type } : value])), command, sticky ? [sticky.step] : []);
      if (!sticky) return result(app, kind, applied);
      if (!applied.changes.some((change) => change.action !== "unchanged")) {
        requireApproval(args, command, { risk: "R1", impact: `Mark ${sticky.added.join(", ")} on ${app.name} as slot settings: they stay with their slot during a swap.`, steps: [sticky.step], rollback: "Remove the names from config/slotConfigNames with `rest put`." });
      }
      const stuck = await applySticky(context, app, kind, sticky);
      const output = result(app, kind, { ...applied, verified: applied.verified && stuck.verified, findings: [...applied.findings, ...stuck.findings] });
      return { ...output, summary: `${output.summary} Sticky: ${sticky.added.join(", ")}.`, data: { ...output.data, sticky: sticky.added } };
    }
  },
  {
    name: "settings delete",
    usage: "settings delete --app <name|id> [--slot <s>] --name <n> [--name <n2> ...] [--connection-string] [--approve]",
    description: "Remove app settings (or connection strings) by name; keeps every other value and verifies (R2).",
    handler: async (args, context) => {
      const app = await appTarget(context.client, args);
      const kind = kindOf(args);
      const names = listFlag(args, "name");
      if (names.length === 0) throw new ToolError(EXIT.usage, "Pass --name <setting> (repeatable).");
      validateNames(names);
      const applied = await applyEdits(args, context, app, kind, () => new Map(names.map((name) => [name, void 0])), `settings delete ${app.ref}`);
      return result(app, kind, applied);
    }
  }
];

// src/tools/app/commands/read.ts
var ACTIVITY_LOG_API_VERSION = "2015-04-01";
function listSettings(client, app) {
  return client.arm("POST", `${app.id}/config/appsettings/list`, WEB_API_VERSION, { idempotent: true, omitErrorDetails: true });
}
var DEPLOYMENT_STATUS = { 0: "Pending", 1: "Building", 2: "Deploying", 3: "Failed", 4: "Success" };
var LOG_PRESETS = {
  errors: "union traces, exceptions | where cloud_RoleName =~ '{app}' and severityLevel >= 3 | project timestamp, itemType, operation_Name, message = coalesce(message, outerMessage), problemId, operation_Id | order by timestamp desc",
  exceptions: "exceptions | where cloud_RoleName =~ '{app}' | project timestamp, operation_Name, type, outerMessage, problemId, operation_Id | order by timestamp desc",
  failures: "requests | where cloud_RoleName =~ '{app}' and success == false | project timestamp, operation_Name, resultCode, duration, operation_Id | order by timestamp desc",
  requests: "requests | where cloud_RoleName =~ '{app}' | summarize count = count(), failures = countif(success == false), p95ms = percentile(duration, 95) by operation_Name | order by count desc",
  traces: "traces | where cloud_RoleName =~ '{app}' | project timestamp, severityLevel, operation_Name, message | order by timestamp desc",
  instances: "union requests, traces | where cloud_RoleName =~ '{app}' | summarize instances = dcount(cloud_RoleInstance) by bin(timestamp, 5m) | order by timestamp desc"
};
var AI_COMPONENT_ID = /^\/subscriptions\/[0-9a-f-]{36}\/resourceGroups\/[-\w.()]+\/providers\/Microsoft\.Insights\/components\/[-\w.()]+$/i;
var GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function instrumentationKeyOf(settings) {
  const fromConnection = /InstrumentationKey=([^;]+)/i.exec(settings.APPLICATIONINSIGHTS_CONNECTION_STRING ?? "")?.[1];
  const key = (fromConnection ?? settings.APPINSIGHTS_INSTRUMENTATIONKEY ?? "").trim();
  return GUID.test(key) ? key : void 0;
}
function roleName(app) {
  return app.slot ? `${app.name}-${app.slot}` : app.name;
}
async function findAppInsights(client, app, explicit) {
  if (explicit) {
    if (!AI_COMPONENT_ID.test(explicit)) throw new ToolError(EXIT.usage, "--app-insights must be a Microsoft.Insights/components resource ID.");
    return explicit;
  }
  const key = instrumentationKeyOf((await listSettings(client, app)).properties);
  if (!key) {
    throw new ToolError(EXIT.precheck, "The app has no Application Insights connection string, so there are no logs to query.", {
      findings: [{ severity: "error", code: "NoAppInsights", message: "APPLICATIONINSIGHTS_CONNECTION_STRING is not set.", fix: "Connect Application Insights (R1), or pass --app-insights <component-id>." }]
    });
  }
  const rows = await queryGraph(client, `resources | where type =~ 'microsoft.insights/components' and properties.InstrumentationKey =~ '${key}' | project id, name, resourceGroup, subscriptionId`);
  if (rows.length !== 1) {
    throw new ToolError(EXIT.precheck, "Could not find the Application Insights resource for this app in the subscriptions you can access.", {
      next: ["Pass --app-insights <component-resource-id>."]
    });
  }
  return rows[0].id;
}
function cell(value) {
  if (typeof value !== "string") return value;
  const scrubbed = scrubText(value);
  return scrubbed.length > 1500 ? `${scrubbed.slice(0, 1500)}...` : scrubbed;
}
function isNoise(operation) {
  if (!operation) return false;
  return /^Microsoft\.Authorization\/policies\//i.test(operation) || /\/list[^/]*\/action$/i.test(operation);
}
var readCommands = [
  {
    name: "app find",
    usage: "app find [--name <part>] [--resource-group <rg>] [--subscription <id>]",
    description: "List Function Apps you can access.",
    handler: async (args, { client }) => {
      const name = stringFlag(args, "name");
      const resourceGroup = stringFlag(args, "resource-group");
      const subscription = stringFlag(args, "subscription");
      if (name !== void 0 && !/^[A-Za-z0-9-]{1,60}$/.test(name)) throw new ToolError(EXIT.usage, "--name may contain only letters, digits, and hyphens.");
      validateScope({ resourceGroup, subscription });
      const filters = [`type =~ 'microsoft.web/sites'`, `kind contains 'functionapp'`];
      if (name) filters.push(`name contains '${name}'`);
      if (resourceGroup) filters.push(`resourceGroup =~ '${resourceGroup}'`);
      const rows = await queryGraph(
        client,
        `resources | where ${filters.join(" and ")} | project id, name, resourceGroup, subscriptionId, location, kind, state = tostring(properties.state), sku = tostring(properties.sku) | order by name asc`,
        subscription
      );
      return {
        summary: `${rows.length} Function App(s) found.`,
        data: rows.map((row) => ({ ...row, portal: `https://portal.azure.com/#@/resource${row.id}` })),
        next: rows.length ? ["Run `app inspect --app <name>` for details."] : ["Check the signed-in account with `az account show`, or pass --subscription."]
      };
    }
  },
  {
    name: "app inspect",
    usage: "app inspect --app <name|id> [--slot <s>]",
    description: "Summarize region, plan, OS, runtime, slots, scale, identity, security, network, and storage, with findings.",
    handler: async (args, { client }) => {
      const app = await appTarget(client, args);
      const [site, config, settings] = await Promise.all([
        client.arm("GET", app.id, WEB_API_VERSION),
        client.arm("GET", `${app.id}/config/web`, WEB_API_VERSION),
        listSettings(client, app)
      ]);
      const appSettings = settings.properties ?? {};
      const planRead = site.properties.serverFarmId ? client.arm("GET", site.properties.serverFarmId, WEB_API_VERSION) : Promise.resolve(void 0);
      const [plan, storageKeys, slotResources] = await Promise.all([
        planRead,
        checkStorageKeys(client, parseStorageConnections(appSettings)),
        app.slot ? [] : planRead.then((plan2) => detectPlan(site, plan2) === "FlexConsumption" ? [] : tryRead(() => armList(client, `${app.siteId}/slots`, WEB_API_VERSION)))
      ]);
      const { data, findings } = summarizeApp(site, config, plan, appSettings, storageKeys);
      const slots = (slotResources ?? []).map((slot) => slot.name.split("/").pop() ?? slot.name);
      const slotSummary = slotResources ? `${slots.length} slot(s)` : "slots not verified";
      const runtime = [data.runtime.stack, data.runtime.version].filter(Boolean).join(" ") || "unknown runtime";
      return {
        summary: `${site.name} in ${site.location}: ${data.hostingPlan} (${data.plan?.sku ?? site.properties.sku ?? "unknown SKU"}), ${data.os}, ${runtime}, ${site.properties.state ?? "unknown state"}, ${slotSummary}, ${findings.length} finding(s).`,
        data: { ...data, slots },
        findings,
        next: ["`functions list`, `settings list`, `deployments list`, `logs query`, and `changes` take the same --app."]
      };
    }
  },
  {
    name: "functions list",
    usage: "functions list --app <name|id> [--slot <s>]",
    description: "List functions with trigger type, route, and enabled state (no keys).",
    handler: async (args, { client }) => {
      const app = await appTarget(client, args);
      const result3 = await client.arm("GET", `${app.id}/functions`, WEB_API_VERSION);
      const functions = result3.value.map((fn) => {
        const trigger = fn.properties.config?.bindings?.find((binding) => binding.type?.toLowerCase().endsWith("trigger"));
        return {
          name: fn.name.split("/").pop(),
          trigger: trigger?.type,
          route: trigger?.route,
          methods: trigger?.methods,
          authLevel: trigger?.authLevel,
          schedule: trigger?.schedule,
          source: trigger?.queueName ?? trigger?.topicName ?? trigger?.eventHubName,
          isDisabled: fn.properties.isDisabled ?? false,
          invokeUrlTemplate: fn.properties.invoke_url_template ?? void 0
        };
      });
      const findings = functions.length ? [] : [{ severity: "warning", code: "NoFunctions", message: "The host reports no functions.", fix: "Check the latest deployment (`deployments list`) and startup errors (`logs query --preset errors`)." }];
      return { summary: `${functions.length} function(s) in ${app.label}.`, data: functions, findings };
    }
  },
  {
    name: "settings list",
    usage: "settings list --app <name|id> [--slot <s>]",
    description: "List names and metadata for app settings and connection strings, including Key Vault reference status. Values are not shown.",
    handler: async (args, { client }) => {
      const app = await appTarget(client, args);
      const [settings, connectionStrings, sticky] = await Promise.all([
        listSettings(client, app),
        client.arm("POST", `${app.id}/config/connectionstrings/list`, WEB_API_VERSION, { idempotent: true, omitErrorDetails: true }),
        readSlotConfigNames(client, app)
      ]);
      const isSticky = (names, name) => (names ?? []).some((item) => item.toLowerCase() === name.toLowerCase()) || void 0;
      const views = redactSettings(settings.properties).map(({ name, source: source2 }) => ({ name, source: source2, sticky: isSticky(sticky?.properties?.appSettingNames, name) }));
      const findings = [];
      let keyVaultReferences;
      if (views.some((view) => view.source === "keyVaultReference")) {
        const refs = await client.arm("GET", `${app.id}/config/configreferences/appsettings`, WEB_API_VERSION, { omitErrorDetails: true });
        keyVaultReferences = refs.value.map((ref) => ({ name: ref.name.split("/").pop() ?? ref.name, status: ref.properties.status }));
        for (const ref of keyVaultReferences.filter((item) => item.status && item.status !== "Resolved")) {
          findings.push({ severity: "error", code: "KeyVaultReferenceUnresolved", message: `${ref.name}: ${ref.status}.`, fix: 'Grant the app identity "Key Vault Secrets User" on the vault and check the secret URI.' });
        }
      }
      return {
        summary: `${views.length} app setting(s), ${Object.keys(connectionStrings.properties).length} connection string(s). Values are not shown.`,
        data: {
          appSettings: views,
          connectionStrings: Object.entries(connectionStrings.properties).map(([name, { type }]) => ({ name, type, sticky: isSticky(sticky?.properties?.connectionStringNames, name) })),
          keyVaultReferences
        },
        findings
      };
    }
  },
  {
    name: "deployments list",
    usage: "deployments list --app <name|id> [--slot <s>] [--top 10]",
    description: "List recent code deployments from the SCM (Kudu) endpoint.",
    handler: async (args, { client }) => {
      const app = await appTarget(client, args);
      const site = await client.arm("GET", app.id, WEB_API_VERSION);
      const host = scmHost(site);
      if (!host) throw new ToolError(EXIT.unsupported, "This app has no SCM endpoint, so deployment history is not available here.", { next: ["Fall back to `docs get inspection/deployments`."] });
      const deployments = await client.request("GET", `https://${host}/api/deployments`, SCM_RESOURCE);
      const top = intFlag(args, "top", 10, 50);
      const rows = deployments.sort((a, b) => (b.start_time ?? "").localeCompare(a.start_time ?? "")).slice(0, top).map((d) => ({ id: d.id, status: DEPLOYMENT_STATUS[d.status] ?? String(d.status), active: d.active, deployer: d.deployer, message: d.message || void 0, start: d.start_time, end: d.end_time ?? void 0 }));
      const findings = rows[0]?.status === "Failed" ? [{ severity: "error", code: "LatestDeploymentFailed", message: `The latest deployment ${rows[0].id} failed.`, fix: `Read its log: GET https://${host}/api/deployments/${rows[0].id}/log` }] : [];
      return { summary: `${rows.length} deployment(s) for ${app.label}.`, data: rows, findings };
    }
  },
  {
    name: "logs query",
    usage: `logs query --app <name|id> [--slot <s>] [--preset ${Object.keys(LOG_PRESETS).join("|")}] [--kql <query> | --kql-file <file|->] [--since 1h] [--top 50] [--app-insights <id>]`,
    description: "Query Application Insights logs for the app (default preset: errors).",
    handler: async (args, { client, readInput: readInput2 }) => {
      const app = await appTarget(client, args);
      const kqlFile = stringFlag(args, "kql-file");
      if (kqlFile && stringFlag(args, "kql")) throw new ToolError(EXIT.usage, "Use either --kql or --kql-file, not both.");
      const kql = kqlFile ? (await readInput2(kqlFile)).trim() : stringFlag(args, "kql");
      const presetName = stringFlag(args, "preset") ?? (kql ? void 0 : "errors");
      if (kql && presetName) throw new ToolError(EXIT.usage, "Use either --preset or a custom query, not both.");
      const preset = presetName ? LOG_PRESETS[presetName] : void 0;
      if (presetName && !preset) throw new ToolError(EXIT.usage, `Unknown --preset "${presetName}". Use one of: ${Object.keys(LOG_PRESETS).join(", ")}.`);
      const since = durationFlag(args, "since", "1h");
      const top = intFlag(args, "top", 50, 500);
      const componentId = await findAppInsights(client, app, stringFlag(args, "app-insights"));
      const query2 = kql ?? (preset ?? "").replaceAll("{app}", roleName(app));
      const runQuery = (text) => client.request("POST", `${LOGS_ENDPOINT}/v1${componentId}/query`, LOGS_RESOURCE, { body: { query: text, timespan: since.iso }, idempotent: true });
      let result3;
      try {
        result3 = await runQuery(query2);
      } catch (error) {
        if (error instanceof AzureError && error.httpStatus === 400) {
          throw new AzureError(error.httpStatus, error.azureCode, error.message, [
            ...error.options.findings ?? [],
            { severity: "error", code: "KqlRejected", message: "Application Insights rejected the query.", fix: "Quote column names that are KQL keywords as ['count'] or ['name'], use classic table names (requests, traces, exceptions, dependencies), and check the syntax with a smaller query." }
          ]);
        }
        throw error;
      }
      const table = result3.tables[0] ?? { columns: [], rows: [] };
      const rows = table.rows.slice(0, top).map((row) => Object.fromEntries(table.columns.map((column, i) => [column.name, cell(row[i])])));
      const findings = [];
      if (table.rows.length === 0) {
        findings.push({ severity: "info", code: "NoRows", message: "No rows. Telemetry usually arrives 1-5 minutes after the event.", fix: RECENT_DATA_ADVICE });
        if (preset) {
          const roles = await tryRead(() => runQuery("union requests, traces, exceptions | summarize count() by cloud_RoleName | top 5 by count_"));
          const names = (roles?.tables[0]?.rows ?? []).map((row) => String(row[0])).filter((name) => name && name.toLowerCase() !== app.name.toLowerCase());
          if (names.length) {
            findings.push({ severity: "warning", code: "NoRowsForRoleName", message: `Presets filter on cloud_RoleName == '${roleName(app)}', but this Application Insights resource has telemetry for: ${names.join(", ")}.`, fix: "If one of these is this app (for example a slot or a custom role name), rerun with --kql and that cloud_RoleName." });
          }
        }
      }
      return {
        summary: `${table.rows.length} row(s) from ${presetName ? `preset ${presetName}` : "custom KQL"} over ${since.iso}${table.rows.length > top ? `, showing ${top}` : ""}.`,
        data: { appInsights: componentId, query: query2, rows },
        findings
      };
    }
  },
  {
    name: "changes",
    usage: "changes --app <name|id> [--slot <s>] [--since 24h] [--top 30] [--all]",
    description: "List control-plane changes to the app from the Activity Log (--all includes policy evaluations and list/read actions).",
    handler: async (args, { client, now }) => {
      const app = await appTarget(client, args);
      const since = durationFlag(args, "since", "24h");
      const top = intFlag(args, "top", 30, 200);
      const from = new Date(now().getTime() - since.ms).toISOString();
      const filter = encodeURIComponent(`eventTimestamp ge '${from}' and resourceUri eq '${app.id}'`);
      const select = encodeURIComponent("eventTimestamp,operationName,status,caller,correlationId,level");
      const result3 = await client.arm(
        "GET",
        `/subscriptions/${app.subscriptionId}/providers/Microsoft.Insights/eventtypes/management/values?$filter=${filter}&$select=${select}`,
        ACTIVITY_LOG_API_VERSION
      );
      const latest2 = /* @__PURE__ */ new Map();
      const includeAll = boolFlag(args, "all");
      for (const event of result3.value) {
        if (!includeAll && isNoise(event.operationName?.value)) continue;
        const key = `${event.correlationId ?? event.eventTimestamp}|${event.operationName?.value ?? ""}`;
        const seen = latest2.get(key);
        if (!seen || seen.eventTimestamp < event.eventTimestamp) latest2.set(key, event);
      }
      const rows = [...latest2.values()].sort((a, b) => b.eventTimestamp.localeCompare(a.eventTimestamp)).slice(0, top).map((event) => ({ time: event.eventTimestamp, operation: event.operationName?.localizedValue ?? event.operationName?.value, status: event.status?.value, caller: event.caller, level: event.level }));
      const failures = rows.filter((row) => row.status === "Failed");
      return {
        summary: `${rows.length} change(s) to ${app.label} since ${from}${failures.length ? `, ${failures.length} failed` : ""}.`,
        data: rows,
        findings: failures.map((row) => ({ severity: "warning", code: "ChangeFailed", message: `${row.operation} failed at ${row.time} (caller ${row.caller ?? "unknown"}).` }))
      };
    }
  }
];

// src/tools/app/commands/monitor.ts
var METRICS_API_VERSION = "2023-10-01";
var RESOURCE_HEALTH_API_VERSION = "2022-10-01";
var INTERVALS = ["PT1M", "PT5M", "PT15M", "PT30M", "PT1H", "PT6H", "PT12H", "P1D"];
var MAX_POINTS = 60;
var HISTORY = 5;
var FLEX_DEFAULTS = ["OnDemandFunctionExecutionCount", "OnDemandFunctionExecutionUnits", "AlwaysReadyFunctionExecutionCount", "Http5xx"];
var CLASSIC_DEFAULTS = ["FunctionExecutionCount", "FunctionExecutionUnits", "Http5xx", "Requests", "AverageResponseTime", "MemoryWorkingSet"];
var FLEX_INSTANCE_METRIC = "automatic scaling instance count";
function autoInterval(ms) {
  const hours = ms / 36e5;
  if (hours <= 1) return "PT1M";
  if (hours <= 6) return "PT5M";
  if (hours <= 48) return "PT1H";
  if (hours <= 24 * 7) return "PT6H";
  return "P1D";
}
function aggregationKey(primary) {
  switch ((primary ?? "Average").toLowerCase()) {
    case "total":
      return "total";
    case "maximum":
      return "maximum";
    case "minimum":
      return "minimum";
    case "count":
      return "count";
    default:
      return "average";
  }
}
function windowValue(key, data, values) {
  if (!values.length) return null;
  const sum = (items) => items.reduce((total, item) => total + item, 0);
  switch (key) {
    case "total":
    case "count":
      return sum(values);
    case "maximum":
      return Math.max(...values);
    case "minimum":
      return Math.min(...values);
    default: {
      const weighted = data.filter((point) => typeof point.average === "number" && typeof point.count === "number" && point.count > 0);
      if (weighted.length === values.length) {
        const count = sum(weighted.map((point) => point.count));
        return sum(weighted.map((point) => point.average * point.count)) / count;
      }
      return sum(values) / values.length;
    }
  }
}
function summarize(series, definition, interval) {
  const aggregation = definition?.primaryAggregationType ?? "Average";
  const key = aggregationKey(aggregation);
  const data = (series.timeseries ?? []).flatMap((item) => item.data ?? []);
  const withValue = data.filter((point) => typeof point[key] === "number");
  const points = withValue.map((point) => ({ time: point.timeStamp, value: point[key] }));
  const maxima = data.map((point) => point.maximum).filter((value2) => typeof value2 === "number");
  let value = windowValue(key, withValue, points.map((point) => point.value));
  if (value !== null) value = Math.round(value * 1e3) / 1e3;
  const failed = series.errorCode && series.errorCode.toLowerCase() !== "success";
  return {
    name: series.name.value,
    unit: series.unit ?? definition?.unit,
    aggregation,
    interval,
    value,
    maximum: maxima.length ? Math.max(...maxima) : key === "maximum" ? value : null,
    points: points.filter((point) => point.value !== 0).slice(-MAX_POINTS),
    ...failed ? { error: `${series.errorCode}: ${series.errorMessage ?? ""}`.trim() } : {}
  };
}
function supportedGrains(definition) {
  const grains = (definition.metricAvailabilities ?? []).map((item) => item.timeGrain?.toUpperCase()).filter((grain) => !!grain && INTERVALS.includes(grain));
  return grains.length ? INTERVALS.filter((grain) => grains.includes(grain)) : INTERVALS;
}
function grainFor(definition, wanted) {
  const grains = supportedGrains(definition);
  return grains.find((grain) => INTERVALS.indexOf(grain) >= INTERVALS.indexOf(wanted)) ?? grains[grains.length - 1];
}
function aggregationsFor(definition) {
  const supported = definition.supportedAggregationTypes?.map((item) => item.toLowerCase());
  const primary = (definition.primaryAggregationType ?? "Average").toLowerCase();
  return ["Total", "Average", "Maximum", "Minimum", "Count"].filter((item) => (item !== "Minimum" || primary === "minimum") && (!supported || supported.includes(item.toLowerCase()) || item.toLowerCase() === primary)).join(",");
}
function eventTime(status) {
  return status.properties?.occuredTime ?? status.properties?.occurredTime;
}
async function requestCounts(client, app, timespan) {
  const componentId = await findAppInsights(client, app, void 0);
  const role = roleName(app).replace(/'/g, "");
  const query2 = `requests | where cloud_RoleName =~ '${role}' | summarize requests=sum(itemCount), failed=sumif(itemCount, success == false), http5xx=sumif(itemCount, toint(resultCode) >= 500 and toint(resultCode) < 600)`;
  const result3 = await client.request("POST", `${LOGS_ENDPOINT}/v1${componentId}/query`, LOGS_RESOURCE, { body: { query: query2, timespan }, idempotent: true });
  if (result3.error) throw new Error(`Application Insights returned ${result3.error.code ?? "an error"}; counts would be incomplete.`);
  const table = result3.tables?.[0];
  const row = table?.rows[0] ?? [];
  const count = (name) => {
    const value = row[table?.columns.findIndex((column) => column.name === name) ?? -1];
    return typeof value === "number" ? value : 0;
  };
  return { source: "application-insights", appInsights: componentId, requests: count("requests"), failed: count("failed"), http5xx: count("http5xx") };
}
var monitorCommands = [
  {
    name: "metrics",
    usage: "metrics --app <name|id> [--slot <s>] [--since 24h] [--interval <PT1M|PT5M|PT15M|PT30M|PT1H|PT6H|PT12H|P1D>] [--metric <a,b>]",
    description: "Azure Monitor platform metrics for the app: plan defaults (executions, units, 5xx, instances) or --metric names, checked against the app metric definitions.",
    handler: async (args, { client, now }) => {
      const since = durationFlag(args, "since", "24h");
      const explicitInterval = stringFlag(args, "interval");
      if (explicitInterval !== void 0 && !INTERVALS.includes(explicitInterval.toUpperCase())) {
        throw new ToolError(EXIT.usage, `--interval must be one of ${INTERVALS.join(", ")}.`);
      }
      const requested = listFlag(args, "metric").flatMap((item) => item.split(",")).map((item) => item.trim()).filter(Boolean);
      const app = await appTarget(client, args);
      const site = await client.arm("GET", app.id, WEB_API_VERSION);
      const plan = site.properties.serverFarmId ? await tryRead(() => client.arm("GET", site.properties.serverFarmId, WEB_API_VERSION)) : void 0;
      const kind = planKind(site, plan);
      const definitions = (await client.arm("GET", `${app.id}/providers/Microsoft.Insights/metricDefinitions`, METRICS_API_VERSION)).value ?? [];
      const byName = new Map(definitions.map((item) => [item.name.value.toLowerCase(), item]));
      let names;
      let unavailable = [];
      if (requested.length) {
        const missing = requested.filter((name) => !byName.has(name.toLowerCase()));
        if (missing.length) {
          throw new ToolError(EXIT.usage, `The app has no metric named ${missing.join(", ")}.`, {
            data: { available: definitions.map((item) => item.name.value).sort() },
            next: ["Pick names from data.available."]
          });
        }
        names = requested.map((name) => byName.get(name.toLowerCase()).name.value);
      } else {
        const defaults = kind === "flex-consumption" ? FLEX_DEFAULTS : CLASSIC_DEFAULTS;
        unavailable = defaults.filter((name) => !byName.has(name.toLowerCase())).sort();
        names = defaults.filter((name) => byName.has(name.toLowerCase())).map((name) => byName.get(name.toLowerCase()).name.value);
        if (kind === "flex-consumption") {
          const instances = definitions.find((item) => item.name.localizedValue?.toLowerCase() === FLEX_INSTANCE_METRIC);
          if (instances) names.push(instances.name.value);
        }
      }
      if (!names.length) {
        throw new ToolError(EXIT.precheck, "The app reports none of the default metrics.", {
          data: { available: definitions.map((item) => item.name.value).sort() },
          next: ["Pass --metric with names from data.available."]
        });
      }
      const end = now();
      const timespan = `${new Date(end.getTime() - since.ms).toISOString()}/${end.toISOString()}`;
      const wanted = explicitInterval?.toUpperCase() ?? autoInterval(since.ms);
      const chosen = names.map((name) => byName.get(name.toLowerCase()));
      if (explicitInterval !== void 0) {
        const unsupported = chosen.filter((item) => !supportedGrains(item).includes(wanted));
        if (unsupported.length) {
          throw new ToolError(EXIT.usage, `--interval ${wanted} is not supported by ${unsupported.map((item) => `${item.name.value} (${supportedGrains(item).join(", ")})`).join("; ")}.`, {
            next: ["Omit --interval to let the tool pick a supported grain, or pick one listed above."]
          });
        }
      }
      const groups = /* @__PURE__ */ new Map();
      for (const item of chosen) {
        const grain = explicitInterval !== void 0 ? wanted : grainFor(item, wanted);
        const aggregation = aggregationsFor(item);
        const key = `${grain}|${aggregation}`;
        const group = groups.get(key) ?? { interval: grain, aggregation, names: [] };
        group.names.push(item.name.value);
        groups.set(key, group);
      }
      const metrics = [];
      for (const group of groups.values()) {
        const query2 = new URLSearchParams({ metricnames: group.names.join(","), timespan, interval: group.interval, aggregation: group.aggregation });
        const result3 = await client.arm("GET", `${app.id}/providers/Microsoft.Insights/metrics?${query2.toString()}`, METRICS_API_VERSION);
        metrics.push(...(result3.value ?? []).map((series) => summarize(series, byName.get(series.name.value.toLowerCase()), group.interval)));
      }
      const intervals = [...new Set([...groups.values()].map((group) => group.interval))];
      const interval = intervals.length === 1 ? intervals[0] : intervals.join("/");
      const findings = [];
      const failed = metrics.filter((metric) => metric.error);
      if (failed.length) {
        findings.push({ severity: "warning", code: "MetricQueryFailed", message: `Azure Monitor could not return ${failed.map((metric) => `${metric.name} (${metric.error})`).join("; ")}.`, fix: "Retry with --metric for the failed names and a different --interval, or check the metric definition." });
      }
      const errors = metrics.find((metric) => metric.name.toLowerCase() === "http5xx" && !metric.error);
      if (errors?.value) {
        findings.push({ severity: "warning", code: "Http5xx", message: `${errors.value} HTTP 5xx response(s) in the window.`, fix: "Run `logs query --preset failures` for the same window." });
      }
      let requests;
      if (unavailable.some((name) => name.toLowerCase() === "http5xx")) {
        requests = await tryRead(() => requestCounts(client, app, timespan));
        findings.push({
          severity: "info",
          code: "Http5xxUnavailable",
          message: requests ? `The ${kind} plan defines no Http5xx platform metric; data.requests counts requests and 5xx from Application Insights for the same window (ingestion can lag 1-5 minutes).` : `The ${kind} plan defines no Http5xx platform metric, so these metrics cannot show HTTP server errors.`,
          fix: "Run `logs query --preset failures` for the same window to see the failed requests."
        });
        if (requests?.http5xx) {
          findings.push({ severity: "warning", code: "Http5xx", message: `${requests.http5xx} HTTP 5xx response(s) in the window (Application Insights).`, fix: "Run `logs query --preset failures` for the same window." });
        }
      }
      const answered = metrics.filter((metric) => !metric.error);
      if ((answered.length || !metrics.length) && answered.every((metric) => metric.value === null)) {
        findings.push({ severity: "info", code: "NoMetricData", message: "No metric data points in the window.", fix: "Widen --since; metrics can lag a few minutes, and an idle app reports none." });
      }
      if (!failed.length && metrics.every((metric) => metric.value === 0 || metric.value === null) && (requests?.requests ?? 0) === 0) {
        findings.push({ severity: "info", code: "RecentDataMayLag", message: `Platform metrics lag about 3 minutes and Application Insights 1-5 minutes. ${RECENT_DATA_ADVICE}` });
      }
      return {
        summary: `${metrics.length} metric(s) for ${app.label} over ${since.iso} at ${interval}.`,
        data: { plan: kind, timespan, interval, metrics, ...unavailable.length ? { unavailable } : {}, ...requests ? { requests } : {} },
        findings,
        next: ["For per-request detail use `logs query`; for instance counts see `docs get inspection/observed-scale-how-many-instances-actually-ran`."]
      };
    }
  },
  {
    name: "health",
    usage: "health --app <name|id> [--slot <s>]",
    description: "Azure Resource Health for the app (current state and recent non-available events) plus the app state.",
    handler: async (args, { client }) => {
      const app = await appTarget(client, args);
      const site = await client.arm("GET", app.id, WEB_API_VERSION);
      const base = `${app.siteId}/providers/Microsoft.ResourceHealth/availabilityStatuses`;
      const current = await tryRead(() => client.arm("GET", `${base}/current`, RESOURCE_HEALTH_API_VERSION));
      const history = current ? await tryRead(() => client.arm("GET", base, RESOURCE_HEALTH_API_VERSION)) : void 0;
      const state = site.properties.state ?? "Unknown";
      const findings = [];
      if (state.toLowerCase() === "stopped") findings.push({ severity: "warning", code: "AppStopped", message: `${app.label} is stopped; no trigger runs.`, fix: "Start it (R1, operate playbook) if this is not intended." });
      const availability = current?.properties ? { state: current.properties.availabilityState ?? "Unknown", summary: current.properties.summary, reason: current.properties.reasonType, since: eventTime(current), reported: current.properties.reportedTime, resourceId: app.siteId, scope: app.slot ? "parent-site" : "site" } : null;
      if (!availability) {
        findings.push({ severity: "info", code: "ResourceHealthUnreadable", message: "Resource Health could not be read (no access, or not reported for this resource).", fix: "Use `host status` and `logs query` instead." });
      } else if (availability.state === "Unavailable") {
        findings.push({ severity: "error", code: "ResourceHealthUnavailable", message: `Resource Health: Unavailable. ${availability.summary ?? ""}`.trim() });
      } else if (availability.state === "Degraded") {
        findings.push({ severity: "warning", code: "ResourceHealthDegraded", message: `Resource Health: Degraded. ${availability.summary ?? ""}`.trim() });
      } else if (availability.state === "Unknown") {
        findings.push({ severity: "info", code: "ResourceHealthNotReported", message: `Resource Health reports Unknown. ${availability.summary ?? ""}`.trim(), fix: "Judge health from `host status`, `metrics`, and `logs query` instead." });
      }
      const events = (history?.value ?? []).filter((item) => item.properties?.availabilityState && !["Available", "Unknown"].includes(item.properties.availabilityState)).slice(0, HISTORY).map((item) => ({ state: item.properties?.availabilityState, time: eventTime(item), reason: item.properties?.reasonType, summary: item.properties?.summary }));
      let host;
      if (!availability || availability.state === "Unknown") {
        const status = await tryRead(() => readHostStatus(client, app));
        host = status ? { state: status.state, version: status.version, ...status.errors?.length ? { errors: status.errors } : {} } : null;
        if (status?.state && status.state !== "Running" && state.toLowerCase() !== "stopped") {
          findings.push({ severity: "warning", code: "HostNotRunning", message: `The Functions host is ${status.state}.${status.errors?.length ? ` ${status.errors.join(" ")}` : ""}`, fix: "Run `logs query --preset errors` for the cause (diagnose playbook)." });
        }
      }
      const hostText = host === void 0 ? "" : `; host ${host?.state ?? "unreadable"}`;
      return {
        summary: `${app.label}: ${state}; Resource Health ${availability?.state ?? "unavailable"}${hostText}${app.slot ? " (reported for the production site; Resource Health has no per-slot status)" : ""}.`,
        data: { state, availability, history: events, ...host !== void 0 ? { host } : {} },
        findings,
        next: ["`host status` shows the Functions host; `metrics` and `logs query` show what ran."]
      };
    }
  }
];

// src/tools/app/commands/delete.ts
var RESOURCES_API_VERSION = "2021-04-01";
async function groupTarget(context, name, subscription) {
  validateScope({ resourceGroup: name, subscription });
  if (subscription) {
    const id = `/subscriptions/${subscription}/resourceGroups/${name}`;
    try {
      const group = await context.client.arm("GET", id, RESOURCES_API_VERSION);
      return { subscriptionId: subscription, name: group.name, id };
    } catch (error) {
      if (error instanceof AzureError && error.httpStatus === 404) throw missingGroup(name);
      throw error;
    }
  }
  const rows = await queryGraph(context.client, `resourcecontainers | where type =~ 'microsoft.resources/subscriptions/resourcegroups' and name =~ '${name}' | project id, name, resourceGroup, subscriptionId`);
  if (!rows.length) throw missingGroup(name);
  if (rows.length > 1) {
    throw new ToolError(EXIT.usage, `Resource group "${name}" exists in ${rows.length} subscriptions. Pass --subscription.`, { data: rows.map((row) => row.subscriptionId) });
  }
  return { subscriptionId: rows[0].subscriptionId, name: rows[0].name, id: `/subscriptions/${rows[0].subscriptionId}/resourceGroups/${rows[0].name}` };
}
function missingGroup(name) {
  return new ToolError(EXIT.usage, `No resource group named "${name}" was found in the subscriptions you can access.`, {
    next: ["Check the name, or pass --subscription with the subscription ID."]
  });
}
var deleteCommands = [
  {
    name: "app delete",
    usage: "app delete --app <name|id> [--delete-empty-plan] [--approve]",
    description: "Delete a Function App (R2). The App Service plan stays unless --delete-empty-plan is passed and no other app uses it.",
    details: [
      "Storage accounts, Application Insights, and other resources stay; delete them with `group delete` or `rest DELETE`.",
      "There is no undo: redeploy from the template and code to restore. For a deployment slot use `rest DELETE <slot id>`."
    ],
    handler: async (args, context) => {
      const app = await appTarget(context.client, args);
      if (app.slot) {
        throw new ToolError(EXIT.usage, "app delete removes a whole app, not a slot.", { next: [`To delete slot ${app.slot}, plan \`rest DELETE ${app.id}\` (R2) with the user.`] });
      }
      const deletePlan = boolFlag(args, "delete-empty-plan");
      const step2 = { action: `delete ${app.name}`, method: "DELETE", url: `${app.id}?deleteEmptyServerFarm=${deletePlan ? "true" : "false"}&api-version=${WEB_API_VERSION}` };
      const site = await context.client.arm("GET", app.id, WEB_API_VERSION);
      requireApproval(args, `app delete ${app.ref}${deletePlan ? " --delete-empty-plan" : ""}`, {
        risk: "R2",
        impact: `Delete Function App ${app.name} in ${app.resourceGroup}${deletePlan ? ", and its App Service plan if no other app uses it" : ""}. Its functions, settings, keys, and slots are lost; storage and Application Insights stay.`,
        steps: [step2],
        rollback: "None. Recreate the app from its template (`infra provision`) and redeploy (`deploy code`).",
        changes: [{ app: app.id, plan: site.properties?.serverFarmId, deletePlanIfEmpty: deletePlan }]
      });
      await writeArm(context, step2, `app inspect ${app.ref}`);
      let gone;
      try {
        gone = await isGone(() => context.client.arm("GET", app.id, WEB_API_VERSION));
      } catch {
        gone = void 0;
      }
      if (gone) {
        return { summary: `${app.name} was deleted.`, data: { deleted: true, app: app.id }, next: ["Delete the rest of the resource group with `group delete` if nothing else in it is needed."] };
      }
      return {
        summary: `${app.name}: the delete request succeeded, but ${gone === false ? "the app still reads back" : "the result could not be read back"}.`,
        data: { deleted: false, verified: false, app: app.id },
        next: ["Wait a minute and run `app inspect` (not found means deleted); do not resend the delete."]
      };
    }
  },
  {
    name: "group delete",
    usage: "group delete --resource-group <name> [--subscription <id>] [--approve] [--wait 1200]",
    description: "Delete a resource group and every resource in it (R2). The plan lists each resource first.",
    details: ["Waits up to --wait seconds (default 1200) for Azure to finish; a group deletion keeps running in Azure after the wait ends."],
    handler: async (args, context) => {
      const name = requireFlag(args, "resource-group", "Pass the resource group name, for example --resource-group rg-demo.");
      const waitSeconds = intFlag(args, "wait", 1200, 3600);
      const group = await groupTarget(context, name, stringFlag(args, "subscription"));
      const resources = await armList(context.client, `${group.id}/resources`, RESOURCES_API_VERSION);
      const step2 = { action: `delete resource group ${group.name}`, method: "DELETE", url: `${group.id}?api-version=${RESOURCES_API_VERSION}` };
      requireApproval(args, `group delete --resource-group ${group.name} --subscription ${group.subscriptionId}`, {
        risk: "R2",
        impact: `Delete resource group ${group.name} and its ${resources.length} resource(s). Data in storage accounts, databases, and Key Vaults is lost (Key Vaults may stay soft-deleted).`,
        steps: [step2],
        rollback: "None. Recreate the resources from their templates; lost data cannot be restored.",
        changes: resources.map((resource) => ({ name: resource.name, type: resource.type }))
      });
      let accepted;
      try {
        accepted = await context.client.send("DELETE", `${ARM_ENDPOINT}${step2.url}`, ARM_RESOURCE);
      } catch (error) {
        if (isOutcomeUnknown(error)) throw outcomeUnknown(error, step2.action, `group delete --resource-group ${group.name} --subscription ${group.subscriptionId}`);
        throw error;
      }
      const result3 = await context.client.poll(accepted, ARM_RESOURCE, waitSeconds * 1e3);
      const data = { deleted: result3.done && result3.status === "Succeeded", resourceGroup: group.name, subscriptionId: group.subscriptionId, resources: resources.length };
      if (data.deleted) {
        const verifiedAbsent = await tryRead(() => isGone(() => context.client.arm("GET", group.id, RESOURCES_API_VERSION))) === true;
        if (verifiedAbsent) {
          return { summary: `Resource group ${group.name} and its ${resources.length} resource(s) were deleted; a GET on the group returns 404 (verified).`, data: { ...data, verifiedAbsent } };
        }
        return {
          summary: `Azure reported deletion of ${group.name} succeeded, but its absence was not verified.`,
          data: { ...data, verifiedAbsent },
          findings: [{ severity: "warning", code: "GroupAbsenceUnverified", message: "The verification GET did not return 404.", fix: "Do not resend. Check again shortly with `rest GET` on the group." }]
        };
      }
      if (!result3.done) {
        return {
          summary: `Deletion of ${group.name} was accepted and is still running after ${waitSeconds}s.`,
          data: { ...data, verifiedAbsent: false },
          findings: [{ severity: "info", code: "DeleteInProgress", message: "Azure keeps deleting the group in the background.", fix: "Do not resend. Check later with `rest GET` on the group; 404 means it is gone." }]
        };
      }
      throw new ToolError(EXIT.azure, `Deletion of ${group.name} finished with status ${result3.status}.`, { data: result3.body, next: ["Read the error; a lock or a dependent resource in another group can block deletion."] });
    }
  }
];

// src/tools/app/commands/deploy.ts
import { createHash as createHash3 } from "node:crypto";
import { existsSync as existsSync6, mkdirSync as mkdirSync2, mkdtempSync as mkdtempSync2, readdirSync as readdirSync5, readFileSync as readFileSync6, rmSync as rmSync2, unlinkSync, writeFileSync as writeFileSync3 } from "node:fs";
import { tmpdir as tmpdir3 } from "node:os";
import { join as join9, resolve as resolve3 } from "node:path";

// src/tools/app/project.ts
import { existsSync as existsSync3, readdirSync as readdirSync3, readFileSync as readFileSync4 } from "node:fs";
import { join as join6 } from "node:path";
var RUNTIME_LANGUAGE = {
  python: "python",
  node: "node",
  dotnet: "dotnet",
  "dotnet-isolated": "dotnet",
  java: "java",
  powershell: "powershell",
  custom: "custom"
};
var MARKERS = [
  { language: "go", test: (files) => files.find((file) => file === "go.mod") },
  { language: "dotnet", test: (files) => files.find((file) => /\.(cs|fs|vb)proj$/i.test(file)) },
  { language: "java", test: (files) => files.find((file) => /^(pom\.xml|build\.gradle(\.kts)?)$/.test(file)) },
  { language: "node", test: (files) => files.find((file) => file === "package.json") },
  { language: "python", test: (files) => files.find((file) => /^(requirements\.txt|pyproject\.toml|function_app\.py)$/.test(file)) },
  { language: "powershell", test: (files) => files.find((file) => /^(profile\.ps1|requirements\.psd1)$/.test(file)) }
];
function normalizeLanguage(value) {
  const key = value.toLowerCase();
  const aliases = { typescript: "node", ts: "node", javascript: "node", js: "node", nodejs: "node", csharp: "dotnet", "c#": "dotnet", "dotnet-isolated": "dotnet", py: "python", golang: "go", pwsh: "powershell" };
  if (aliases[key]) return aliases[key];
  return ["python", "node", "dotnet", "java", "go", "powershell", "custom"].find((language) => language === key);
}
function readJson(path) {
  try {
    const value = JSON.parse(readFileSync4(path, "utf-8").replace(/^\uFEFF/, ""));
    return value && typeof value === "object" ? value : void 0;
  } catch {
    return void 0;
  }
}
function detectProject(dir) {
  const info = { dir, functionsProject: false, evidence: [] };
  if (!existsSync3(dir)) return info;
  const host = existsSync3(join6(dir, "host.json")) ? readJson(join6(dir, "host.json")) ?? {} : void 0;
  if (host) {
    info.functionsProject = true;
    info.evidence.push("host.json");
    if (host.customHandler) {
      info.language = "custom";
      return info;
    }
  }
  const values = readJson(join6(dir, "local.settings.json"))?.Values;
  const runtime = typeof values?.FUNCTIONS_WORKER_RUNTIME === "string" ? values.FUNCTIONS_WORKER_RUNTIME.toLowerCase() : void 0;
  if (runtime) {
    info.workerRuntime = runtime;
    const native = typeof values?.FUNCTIONS_CLI_NATIVE_LANGUAGE === "string" ? values.FUNCTIONS_CLI_NATIVE_LANGUAGE.toLowerCase() : void 0;
    info.language = runtime === "native" && native === "go" ? "go" : RUNTIME_LANGUAGE[runtime];
    if (info.language) {
      info.evidence.push("local.settings.json");
      return info;
    }
  }
  const files = readdirSync3(dir);
  for (const marker of MARKERS) {
    const file = marker.test(files);
    if (file) {
      info.language = marker.language;
      info.evidence.push(file);
      break;
    }
  }
  return info;
}
function compareVersions2(a, b) {
  const left = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

// src/tools/app/zip.ts
var END_SIGNATURE = 101010256;
var CENTRAL_SIGNATURE = 33639248;
var LOCAL_SIGNATURE = 67324752;
var DESCRIPTOR_SIGNATURE = 134695760;
var END_MIN = 22;
function fail(message) {
  throw new Error(`Invalid zip: ${message}`);
}
function readZip(zip) {
  let end = -1;
  for (let i = zip.length - END_MIN; i >= Math.max(0, zip.length - END_MIN - 65535); i--) {
    if (zip.readUInt32LE(i) === END_SIGNATURE) {
      end = i;
      break;
    }
  }
  if (end < 0) fail("no end of central directory record.");
  const count = zip.readUInt16LE(end + 10);
  let position = zip.readUInt32LE(end + 16);
  if (count === 65535 || position === 4294967295) fail("ZIP64 is not supported.");
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (position + 46 > zip.length || zip.readUInt32LE(position) !== CENTRAL_SIGNATURE) fail("broken central directory.");
    const nameLength = zip.readUInt16LE(position + 28);
    const length = 46 + nameLength + zip.readUInt16LE(position + 30) + zip.readUInt16LE(position + 32);
    entries.push({
      name: zip.toString("utf-8", position + 46, position + 46 + nameLength).replaceAll("\\", "/"),
      compressedSize: zip.readUInt32LE(position + 20),
      size: zip.readUInt32LE(position + 24),
      offset: zip.readUInt32LE(position + 42),
      record: zip.subarray(position, position + length)
    });
    position += length;
  }
  return entries;
}
function filterZip(zip, entries, keep) {
  const locals = [];
  const records = [];
  let offset = 0;
  for (const entry of entries.filter(keep)) {
    const start = entry.offset;
    if (zip.readUInt32LE(start) !== LOCAL_SIGNATURE) fail(`broken local header for ${entry.name}.`);
    const flags = zip.readUInt16LE(start + 6);
    let length = 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28) + entry.compressedSize;
    if (flags & 8) length += zip.readUInt32LE(start + length) === DESCRIPTOR_SIGNATURE ? 16 : 12;
    if (start + length > zip.length) fail(`${entry.name} runs past the end of the archive.`);
    locals.push(zip.subarray(start, start + length));
    const record2 = Buffer.from(entry.record);
    record2.writeUInt32LE(offset, 42);
    records.push(record2);
    offset += length;
  }
  const directory = Buffer.concat(records);
  const end = Buffer.alloc(END_MIN);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(records.length, 8);
  end.writeUInt16LE(records.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

// src/tools/app/commands/local.ts
import { createHash as createHash2 } from "node:crypto";
import { existsSync as existsSync5, mkdirSync, readdirSync as readdirSync4, readFileSync as readFileSync5, statSync as statSync3, writeFileSync as writeFileSync2 } from "node:fs";
import { tmpdir as tmpdir2 } from "node:os";
import { extname, join as join8, resolve as resolve2 } from "node:path";

// src/tools/app/local/exec.ts
import { spawn, spawnSync } from "node:child_process";
import { existsSync as existsSync4 } from "node:fs";
import { request } from "node:http";
import { createConnection, createServer } from "node:net";
import { delimiter, posix as posix2, win32 } from "node:path";
var DEFAULT_TIMEOUT_MS = 6e4;
var OUTPUT_LIMIT = 64 * 1024;
var STOP_GRACE_MS = 5e3;
var NATIVE_FIRST = [".exe", ".com"];
var UNSAFE_FOR_CMD = /["%^&|<>!\r\n]/;
function resolveExecutable(command, platform, env, exists = existsSync4) {
  const windows = platform === "win32";
  const joinPath = windows ? win32.join : posix2.join;
  const extensions = windows ? orderExtensions((env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)) : [""];
  if (windows ? win32.isAbsolute(command) : posix2.isAbsolute(command)) {
    const candidates = windows && /\.[A-Za-z0-9]+$/.test(command) ? [command] : extensions.map((extension) => `${command}${extension}`);
    return candidates.find((candidate) => exists(candidate)) ?? null;
  }
  const path = env.PATH ?? env.Path ?? "";
  for (const directory of path.split(windows ? ";" : delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = joinPath(directory, `${command}${extension}`);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}
function orderExtensions(extensions) {
  const lower = extensions.map((extension) => extension.toLowerCase());
  return [...lower.filter((extension) => NATIVE_FIRST.includes(extension)), ...lower.filter((extension) => !NATIVE_FIRST.includes(extension))];
}
function buildInvocation(file, args, platform) {
  if (platform !== "win32" || !/\.(?:cmd|bat)$/i.test(file)) return { file, args: [...args], verbatim: false };
  const unsafe = args.findIndex((argument) => UNSAFE_FOR_CMD.test(argument));
  if (unsafe !== -1) throw new Error(`Argument ${unsafe + 1} contains a character that cmd.exe interprets (" % ^ & | < > ! or a line break).`);
  const quoted = args.map((argument) => argument === "" || /\s/.test(argument) ? `"${argument}"` : argument);
  return { file: "cmd.exe", args: ["/d", "/s", "/c", `"${[`"${file}"`, ...quoted].join(" ")}"`], verbatim: true };
}
function createRunner(environment, platform) {
  return (command, args, options = {}) => new Promise((resolve8) => {
    const env = options.env ?? environment;
    const file = resolveExecutable(command, platform, env);
    if (!file) return resolve8({ code: null, stdout: "", stderr: "", notFound: true, timedOut: false });
    let invocation;
    try {
      invocation = buildInvocation(file, args, platform);
    } catch (error) {
      return resolve8({ code: null, stdout: "", stderr: error.message, notFound: false, timedOut: false });
    }
    const child = spawn(invocation.file, invocation.args, {
      cwd: options.cwd,
      env: { ...env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: invocation.verbatim
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => {
      stdout = (stdout + chunk.toString("utf-8")).slice(-OUTPUT_LIMIT);
    });
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString("utf-8")).slice(-OUTPUT_LIMIT);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve8({ code: null, stdout, stderr: stderr || error.message, notFound: false, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve8({ code: timedOut ? null : code, stdout, stderr, notFound: false, timedOut });
    });
  });
}
function createStarter(environment, platform) {
  return (command, args, options) => {
    const env = options.env ?? environment;
    const file = resolveExecutable(command, platform, env);
    if (!file) return null;
    const invocation = buildInvocation(file, args, platform);
    const child = spawn(invocation.file, invocation.args, {
      cwd: options.cwd,
      env: { ...env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: invocation.verbatim,
      // A separate process group lets POSIX stop the host together with its worker.
      detached: platform !== "win32"
    });
    let output = "";
    let exit;
    const append = (chunk) => {
      output = (output + chunk.toString("utf-8")).slice(-OUTPUT_LIMIT);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const exited = new Promise((resolve8) => {
      child.on("exit", (code) => {
        exit = code;
        resolve8();
      });
      child.on("error", (error) => {
        output += `
${error.message}`;
        exit = null;
        resolve8();
      });
    });
    const closePipes = () => {
      child.stdout.destroy();
      child.stderr.destroy();
    };
    return {
      pid: child.pid,
      output: () => output,
      exitCode: () => exit,
      release: () => {
        closePipes();
        child.unref();
      },
      stop: async () => {
        const pid = child.pid;
        if (pid === void 0) return;
        if (platform === "win32") {
          if (exit === void 0) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        } else if (signalGroup(pid, "SIGTERM")) {
          await Promise.race([exited, delay(STOP_GRACE_MS)]);
          const deadline = Date.now() + STOP_GRACE_MS;
          while (signalGroup(pid, 0) && Date.now() < deadline) await delay(100);
          if (signalGroup(pid, 0)) signalGroup(pid, "SIGKILL");
        }
        await Promise.race([exited, delay(STOP_GRACE_MS)]);
        closePipes();
      }
    };
  };
}
function delay(ms) {
  return new Promise((resolve8) => {
    setTimeout(resolve8, ms).unref();
  });
}
function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}
var loopbackRequest = (url, options = {}) => new Promise((resolvePromise) => {
  const target = new URL(url);
  if (target.protocol !== "http:") return resolvePromise(null);
  const timeoutMs = options.timeoutMs ?? 1e4;
  let settled = false;
  const resolve8 = (value) => {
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
    method: options.method ?? "GET",
    agent: false,
    headers: body === void 0 ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    timeout: timeoutMs
  }, (response) => {
    let text = "";
    response.setEncoding("utf-8");
    response.on("data", (chunk) => {
      if (text.length < OUTPUT_LIMIT) text += chunk;
    });
    response.on("end", () => {
      const headers = {};
      for (const [name, value] of Object.entries(response.headers)) {
        if (value !== void 0) headers[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
      }
      resolve8({ status: response.statusCode ?? 0, headers, body: text });
    });
    response.on("error", () => resolve8(null));
    response.on("close", () => resolve8(null));
  });
  const deadline = setTimeout(() => {
    outgoing.destroy();
    resolve8(null);
  }, timeoutMs);
  deadline.unref();
  outgoing.on("timeout", () => outgoing.destroy());
  outgoing.on("error", () => resolve8(null));
  if (body !== void 0) outgoing.write(body);
  outgoing.end();
});
function portInUse(port) {
  return new Promise((resolve8) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const finish = (inUse) => {
      socket.destroy();
      resolve8(inUse);
    };
    socket.setTimeout(1e3, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}
function freePort() {
  return new Promise((resolve8, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => port ? resolve8(port) : reject(new Error("No free port was found.")));
    });
  });
}
function createLocalDeps(environment = process.env, platform = process.platform) {
  return {
    platform,
    env: environment,
    run: createRunner(environment, platform),
    start: createStarter(environment, platform),
    http: loopbackRequest,
    portInUse,
    freePort
  };
}
function withPath(env, platform, folders) {
  const key = platform === "win32" && env.PATH === void 0 && env.Path !== void 0 ? "Path" : "PATH";
  return { ...env, [key]: [...folders, env[key] ?? ""].filter(Boolean).join(platform === "win32" ? ";" : ":") };
}

// src/tools/app/local/migration-scan.ts
import { join as join7, posix as posix3 } from "node:path";

// src/tools/app/local/migration-code.ts
function emptyCodeInventory() {
  return {
    functionNameAttributes: evidence(),
    startup: evidence(),
    loggerParameters: evidence(),
    asyncCollectors: evidence(),
    binders: evidence(),
    executionContext: evidence(),
    newtonsoftAttributes: evidence(),
    outputParameters: evidence(),
    httpTriggers: evidence(),
    timerTriggers: evidence(),
    bindingAttributes: evidence(),
    durableApis: evidence(),
    webJobsImports: evidence()
  };
}
var SAMPLE_LIMIT = 10;
function evidence() {
  return { count: 0, samples: [] };
}
function record(entry, location) {
  entry.count++;
  if (entry.samples.length < SAMPLE_LIMIT) entry.samples.push(location);
}
function maskSource(source2) {
  const starts = /\/\/|\/\*|"{3,}|@"|"|'/g;
  const literal = /@"(?:""|[^"])*"|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])+'/y;
  const chunks = [];
  let cursor = 0;
  for (let match = starts.exec(source2); match; match = starts.exec(source2)) {
    const token = match[0];
    let end;
    if (token === "//" || token === "/*" || token.length >= 3) {
      const delimiter2 = token === "//" ? "\n" : token === "/*" ? "*/" : token;
      const close = source2.indexOf(delimiter2, starts.lastIndex);
      end = close < 0 ? source2.length : close + delimiter2.length;
    } else {
      literal.lastIndex = match.index;
      end = literal.test(source2) ? literal.lastIndex : starts.lastIndex;
    }
    chunks.push(source2.slice(cursor, match.index), source2.slice(match.index, end).replace(/[^\n]/g, " "));
    cursor = end;
    starts.lastIndex = end;
  }
  chunks.push(source2.slice(cursor));
  return chunks.join("");
}
function closeParen(source2, open) {
  let depth = 1;
  for (let i = open + 1; i < source2.length; i++) {
    if (source2[i] === "(") depth++;
    if (source2[i] === ")" && --depth === 0) return i;
  }
  return -1;
}
function readAttributes(source2, start) {
  const items = [];
  let cursor = start + 1;
  const head = /\s*(?:(?:assembly|module|return|method|field|property|param|type|event|typevar)\s*:\s*)?((?:(?:\w+\s*::|\w+\s*\.)\s*)*@?\w+)\s*/y;
  while (cursor < source2.length) {
    head.lastIndex = cursor;
    const match = head.exec(source2);
    if (!match) return void 0;
    const name = match[1].match(/\w+$/)?.[0].replace(/Attribute$/, "") ?? "";
    cursor = head.lastIndex;
    let args = "";
    if (source2[cursor] === "(") {
      const end = closeParen(source2, cursor);
      if (end < 0) return void 0;
      args = source2.slice(cursor + 1, end);
      cursor = end + 1;
    }
    items.push({ name, index: match.index + match[0].indexOf(match[1]), args });
    const separator = /\s*([,\]])/y;
    separator.lastIndex = cursor;
    const next = separator.exec(source2);
    if (!next) return void 0;
    cursor = separator.lastIndex;
    if (next[1] === "]") return { items, end: cursor };
  }
  return void 0;
}
function parametersAfter(source2, start) {
  const tail3 = /\s*/y;
  let cursor = start;
  do {
    tail3.lastIndex = cursor;
    cursor = tail3.exec(source2) ? tail3.lastIndex : cursor;
    if (source2[cursor] !== "[") break;
    const group = readAttributes(source2, cursor);
    if (!group) return void 0;
    cursor = group.end;
  } while (cursor < source2.length);
  const signature = /[^([{;=]*\w\s*(?:<[^<>]*>\s*)?\(/y;
  signature.lastIndex = cursor;
  if (!signature.test(source2)) return void 0;
  const open = signature.lastIndex - 1;
  const end = closeParen(source2, open);
  return end < 0 ? void 0 : { text: source2.slice(open + 1, end), offset: open + 1 };
}
function summarizeStartup(code, startup) {
  const declared = new Set(startup.declarations.map((at) => at.class));
  for (const at of startup.declarations) record(code.startup, at);
  const registered = /* @__PURE__ */ new Set();
  for (const at of startup.registrations) {
    if (declared.has(at.class.split(".").at(-1) ?? at.class) || registered.has(at.class)) continue;
    registered.add(at.class);
    record(code.startup, at);
  }
}
function locateMigrationCode(file, source2, code, startup) {
  const text = maskSource(source2);
  const newlines = [...text.matchAll(/\n/g)].map((match) => match.index);
  function location(index) {
    let low = 0;
    let high = newlines.length;
    while (low < high) {
      const mid = low + high >>> 1;
      if (newlines[mid] < index) low = mid + 1;
      else high = mid;
    }
    return { file, line: low + 1 };
  }
  const stjImport = /\busing\s+(?:global::)?System\.Text\.Json\.Serialization\s*;/.test(text);
  const newtonsoftImport = /\busing\s+(?:global::)?Newtonsoft\.Json\s*;/.test(text);
  let isolated = false;
  const boundOut = /\s*out\s+/y;
  for (const match of text.matchAll(/\bclass\s+(@?\w+)(?:\s*\([^{};]*\))?\s*:\s*(?:[\w.]+\s*::\s*)?(?:\w+\s*\.\s*)*FunctionsStartup\b/g)) {
    startup.declarations.push({ ...location(match.index), class: match[1] });
  }
  for (const bracket of text.matchAll(/\[/g)) {
    const group = readAttributes(text, bracket.index);
    if (!group) continue;
    for (const attribute2 of group.items) {
      const at = location(attribute2.index);
      if (/(?:Trigger|Input|Output)$/.test(attribute2.name) || /^(?:Blob|Queue|Table|CosmosDB|DocumentDB|ServiceBus|EventHub|EventGrid|SignalR|SignalRConnectionInfo|DurableClient|OrchestrationClient|SendGrid|Kafka|RabbitMQ|TwilioSms)$/i.test(attribute2.name)) {
        record(code.bindingAttributes, { ...at, attribute: attribute2.name });
      }
      switch (attribute2.name) {
        case "FunctionName": {
          record(code.functionNameAttributes, at);
          const parameters = parametersAfter(text, group.end);
          if (!parameters) break;
          const logger = /\bILogger\s*(?:<[\w\s.,:<>?[\]]+?>\s*)?\??\s+@?\w+/g;
          for (const match of parameters.text.matchAll(logger)) record(code.loggerParameters, location(parameters.offset + match.index));
          break;
        }
        case "Function":
          isolated = true;
          break;
        case "FunctionsStartup": {
          const type = /\btypeof\s*\(\s*(?:global::\s*)?([@\w.]+)\s*\)/.exec(attribute2.args)?.[1];
          if (type) startup.registrations.push({ ...at, class: type });
          break;
        }
        case "HttpTrigger":
          record(code.httpTriggers, at);
          break;
        case "TimerTrigger":
          record(code.timerTriggers, at);
          break;
        default:
          if (/^Json(?:Property|Object|Array|Dictionary|Container|ISerializable)$/.test(attribute2.name) || /^Json(?:Converter|Ignore|Required|Constructor|ExtensionData)$/.test(attribute2.name) && (newtonsoftImport || !stjImport) && !/^System\s*\.\s*Text\s*\.\s*Json\s*\.\s*Serialization/.test(text.slice(attribute2.index, attribute2.index + 80).replace(/^global::\s*/, ""))) {
            record(code.newtonsoftAttributes, at);
          }
      }
    }
    boundOut.lastIndex = group.end;
    if (boundOut.test(text)) record(code.outputParameters, location(bracket.index));
  }
  const usages = [
    [/\bIAsyncCollector\s*</g, code.asyncCollectors],
    [/\b(?:I?Binder)\b/g, code.binders],
    [/\bExecutionContext\b/g, code.executionContext],
    [/\bIDurable(?:OrchestrationContext|OrchestrationClient|ActivityContext|EntityContext|EntityClient|Client)\b/g, code.durableApis],
    [/\busing\s+(?:(?:static|@\w+|\w+\s*=)\s+)?(?:global::)?Microsoft\s*\.\s*Azure\s*\.\s*WebJobs\b/g, code.webJobsImports]
  ];
  for (const [pattern, target] of usages) {
    for (const match of text.matchAll(pattern)) record(target, location(match.index));
  }
  return isolated;
}

// src/tools/app/local/migration-scan.ts
var WORKER = "Microsoft.Azure.Functions.Worker";
var WEBJOBS_EXTENSIONS = "Microsoft.Azure.WebJobs.Extensions";
var EXTENSION = (suffix) => `${WORKER}.Extensions.${suffix}`;
var INSIGHTS = ["Microsoft.ApplicationInsights.WorkerService", `${WORKER}.ApplicationInsights`];
var EXECUTION_CONTEXT = '<Using Include="System.Threading.ExecutionContext" Alias="ExecutionContext" />';
var PACKAGE_REPLACEMENTS = new Map([
  ...[
    "Storage.Blobs",
    "Storage.Queues",
    "Tables",
    "CosmosDB",
    "ServiceBus",
    "EventHubs",
    "EventGrid",
    "SignalRService",
    "DurableTask",
    "DurableTask.SqlServer",
    "DurableTask.Netherite",
    "SendGrid",
    "Kafka",
    "RabbitMQ",
    "Timer"
  ].map(
    (suffix) => [`${WEBJOBS_EXTENSIONS}.${suffix}`.toLowerCase(), [EXTENSION(suffix)]]
  ),
  [`${WEBJOBS_EXTENSIONS}.storage`.toLowerCase(), ["Storage.Blobs", "Storage.Queues", "Tables"].map(EXTENSION)],
  [`${WEBJOBS_EXTENSIONS}.documentdb`.toLowerCase(), [EXTENSION("CosmosDB")]],
  [`${WEBJOBS_EXTENSIONS}.http`.toLowerCase(), [EXTENSION("Http.AspNetCore")]],
  ["microsoft.durabletask.sqlserver.azurefunctions", [EXTENSION("DurableTask.SqlServer")]],
  ["microsoft.azure.durabletask.netherite.azurefunctions", [EXTENSION("DurableTask.Netherite")]],
  ["microsoft.azure.webjobs.logging.applicationinsights", INSIGHTS],
  ["microsoft.applicationinsights.aspnetcore", INSIGHTS]
]);
var MANIFEST_MODEL = /^(?:microsoft\.net\.sdk\.functions|microsoft\.azure\.functions\.extensions)$/i;
var WORKER_PACKAGE = /^Microsoft\.Azure\.Functions\.Worker(?:\.Sdk)?$/i;
var ISOLATED_SDK = /(?:^|;)\s*Azure\.Functions\.Sdk(?=[/;\s]|$)/i;
var LEGACY_PACKAGE = /^Microsoft\.Azure\.WebJobs(?:\.|$)/i;
function targetsNetFramework(targetFramework) {
  return !!targetFramework && targetFramework.split(";").every((tfm) => /^(?:net4\d\d?|\.netframework(?:,version=v4(?:\.\d+)*)?)$/i.test(tfm.trim()));
}
function packageAction(name, version, role, netFramework) {
  const key = name.toLowerCase();
  if (role !== "app") return { name, version, action: "keep" };
  const replacement = netFramework && key === `${WEBJOBS_EXTENSIONS}.http`.toLowerCase() ? [EXTENSION("Http")] : PACKAGE_REPLACEMENTS.get(key);
  if (replacement) return { name, version, action: "replace", replacement };
  if (MANIFEST_MODEL.test(name) || LEGACY_PACKAGE.test(name) || key === `${WORKER}.Sdk`.toLowerCase()) {
    return { name, version, action: "remove" };
  }
  return { name, version, action: "keep" };
}
function tags(xml, element) {
  return xml.matchAll(new RegExp(`<${element}(?=\\s|/?>)((?:[^<>"']|"[^"]*"|'[^']*')*)>`, "gi"));
}
function attribute(attributes, name) {
  return [...attributes.matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/gs)].find((match) => match[1].toLowerCase() === name.toLowerCase())?.[3]?.trim() || void 0;
}
function property(xml, name) {
  return new RegExp(`<${name}\\b[^>]*>\\s*([^<>]+?)\\s*</${name}>`, "i").exec(xml)?.[1]?.trim() || void 0;
}
function references(xml, element) {
  const packages = [];
  for (const tag of tags(xml, element)) {
    const name = attribute(tag[1], "Include") ?? attribute(tag[1], "Update");
    if (!name) continue;
    const body = tag[1].endsWith("/") ? "" : xml.slice(tag.index + tag[0].length).split(new RegExp(`</${element}>|<${element}\\b`, "i"), 1)[0];
    const version = attribute(tag[1], "VersionOverride") ?? property(body, "VersionOverride") ?? attribute(tag[1], "Version") ?? property(body, "Version") ?? null;
    packages.push({ name, version });
  }
  return packages;
}
function nearest(map, directory) {
  for (let folder = directory; ; folder = posix3.dirname(folder)) {
    const found = map.get(folder);
    if (found !== void 0 || folder === ".") return found;
  }
}
function projectSdk(xml) {
  return [
    attribute(tags(xml, "Project").next().value?.[1] ?? "", "Sdk"),
    ...[...tags(xml, "Sdk")].map((tag) => {
      const name = attribute(tag[1], "Name");
      const version = attribute(tag[1], "Version");
      return name && version ? `${name}/${version}` : name;
    })
  ].filter(Boolean).join(";") || null;
}
function usesFunctionsSdk(xml) {
  return ISOLATED_SDK.test(projectSdk(xml) ?? "");
}
function manifest(path, xml, central) {
  const sdk = projectSdk(xml);
  const targetFramework = property(xml, "TargetFramework") ?? property(xml, "TargetFrameworks") ?? null;
  const packages = references(xml, "PackageReference").map(({ name, version }) => ({ name, version: version ?? central?.get(name.toLowerCase()) ?? null }));
  return { path, xml, sdk, targetFramework, packages, extensions: posix3.basename(path).toLowerCase() === "extensions.csproj" };
}
function readSettings(project, file, read) {
  let values = {};
  const text = file ? read(file) : "";
  if (text) {
    try {
      const parsed = JSON.parse(text);
      if (parsed?.Values && typeof parsed.Values === "object") values = parsed.Values;
    } catch {
      return { snapshot: { project, localSettings: file ?? null, workerRuntime: null }, insights: false, invalid: true };
    }
  }
  const keys = new Map(Object.entries(values).map(([key, value]) => [key.toUpperCase(), value]));
  const runtime = keys.get("FUNCTIONS_WORKER_RUNTIME");
  const workerRuntime = typeof runtime === "string" ? /^(?:dotnet(?:-isolated)?|node|python|powershell|java|custom)$/i.test(runtime) ? runtime.toLowerCase() : "other" : null;
  return {
    snapshot: { project, localSettings: file ?? null, workerRuntime },
    insights: ["APPLICATIONINSIGHTS_CONNECTION_STRING", "APPINSIGHTS_INSTRUMENTATIONKEY"].some((key) => keys.has(key)),
    invalid: false
  };
}
function checklist(project, code, settings, xml, insights) {
  const edits = [];
  const add = (text) => {
    edits.push(`${project.path}: ${text}`);
  };
  const hasPackage = (name) => project.packages.some((item) => item.name.toLowerCase() === name.toLowerCase());
  const netFramework = targetsNetFramework(project.targetFramework);
  const http = code.httpTriggers.count || hasPackage(`${WEBJOBS_EXTENSIONS}.Http`) || hasPackage(EXTENSION("Http.AspNetCore")) || hasPackage(EXTENSION("Http"));
  if (!ISOLATED_SDK.test(project.sdk ?? "")) add("Set the project SDK to Azure.Functions.Sdk with a supported version. Verify the target framework is supported.");
  add(`${hasPackage(WORKER) ? "Keep" : "Add"} the explicit ${WORKER} package reference.`);
  for (const item of project.packages) {
    if (item.action === "remove") {
      const review = LEGACY_PACKAGE.test(item.name) && /\.extensions\./i.test(item.name) ? " Check binding support and choose an isolated alternative before removing it." : "";
      add(`Remove ${item.name}.${review}`);
    } else if (item.action === "replace") {
      const missing = item.replacement.filter((name) => !hasPackage(name));
      add(missing.length ? `Replace ${item.name} with ${missing.join(", ")}.` : `Remove ${item.name}; the replacement packages are already referenced.`);
    }
  }
  if (http && !netFramework) {
    if (!hasPackage(EXTENSION("Http.AspNetCore")) && !hasPackage(`${WEBJOBS_EXTENSIONS}.Http`)) add(`Add ${EXTENSION("Http.AspNetCore")} for the HTTP trigger.`);
    if (![...tags(xml, "FrameworkReference")].some((tag) => attribute(tag[1], "Include")?.toLowerCase() === "microsoft.aspnetcore.app")) {
      add("Add FrameworkReference Microsoft.AspNetCore.App.");
    }
  } else if (http && !hasPackage(EXTENSION("Http")) && !hasPackage(`${WEBJOBS_EXTENSIONS}.Http`)) {
    add(`Add ${EXTENSION("Http")} for HTTP on .NET Framework.`);
  }
  if (code.timerTriggers.count && !hasPackage(EXTENSION("Timer")) && !hasPackage(`${WEBJOBS_EXTENSIONS}.Timer`)) add(`Add ${EXTENSION("Timer")} for TimerTrigger.`);
  if (insights) {
    const supplied = new Set(project.packages.flatMap((item) => item.action === "replace" ? item.replacement : [item.name]));
    const missing = INSIGHTS.filter((name) => !supplied.has(name) && !hasPackage(name));
    if (missing.length) add(`Add ${missing.join(" and ")} for Application Insights.`);
  }
  add(`Create or update Program.cs to start the isolated worker with ${http && !netFramework ? "ConfigureFunctionsWebApplication" : "ConfigureFunctionsWorkerDefaults"}.`);
  if (code.startup.count) add("Move FunctionsStartup service and configuration setup to Program.cs. Remove the startup class and assembly attribute after porting.");
  if (insights) add("Configure Application Insights in Program.cs with AddApplicationInsightsTelemetryWorkerService and ConfigureFunctionsApplicationInsights. Review worker log filters.");
  if (code.functionNameAttributes.count) add("Replace [FunctionName] with [Function] and use the isolated worker namespaces.");
  else if (code.webJobsImports.count) add("Replace Microsoft.Azure.WebJobs imports with isolated worker namespaces.");
  if (code.bindingAttributes.count) add("Update the listed trigger and binding attributes, parameter types, and return types to their isolated equivalents.");
  if (code.loggerParameters.count) add("Remove ILogger function parameters. Use constructor-injected ILogger<T> or FunctionContext.GetLogger.");
  if (code.asyncCollectors.count || code.outputParameters.count) add("Replace IAsyncCollector<T> and bound out parameters with return values or output properties. Use an Azure SDK client for dynamic writes.");
  if (code.binders.count) add("Replace Binder and IBinder with Azure SDK clients for dynamic bindings.");
  if (code.durableApis.count) add("Update in-process Durable Functions interfaces to isolated Durable Task types and verify orchestrator compatibility.");
  if (code.executionContext.count) {
    add("Replace WebJobs ExecutionContext with FunctionContext where invocation context is needed.");
    if (![...tags(xml, "Using")].some((tag) => attribute(tag[1], "Include") === "System.Threading.ExecutionContext" && attribute(tag[1], "Alias") === "ExecutionContext")) {
      add(`If code still refers to System.Threading.ExecutionContext, add ${EXECUTION_CONTEXT} to resolve the name.`);
    }
  }
  if (code.newtonsoftAttributes.count) add("Review Newtonsoft.Json attributes. System.Text.Json is the default; migrate the attributes or configure Newtonsoft.Json explicitly.");
  if (settings.workerRuntime !== "dotnet-isolated") add(`Set Values.FUNCTIONS_WORKER_RUNTIME=dotnet-isolated in ${settings.localSettings ?? posix3.join(posix3.dirname(project.path), "local.settings.json")}.`);
  add("Review host.json for binding-version changes. Build and verify triggers, outputs, and logging locally.");
  return edits;
}
function scanMigration(root) {
  const files = walkProjectFiles(root, { include: (file) => /\.(?:csproj|cs)$/i.test(file) || /^(?:host\.json|local\.settings\.json|Directory\.Packages\.props)$/i.test(file) });
  const inventory2 = { projects: [], code: emptyCodeInventory(), settings: [], checklist: [], notes: [] };
  function read(path) {
    const text = readSmallProjectFile(join7(root, path));
    if (text === null) inventory2.notes.push(`Skipped ${path}: unreadable or larger than 512 KiB.`);
    return text ?? "";
  }
  const byDirectory = /* @__PURE__ */ new Map();
  const central = /* @__PURE__ */ new Map();
  const settings = /* @__PURE__ */ new Map();
  const hosts = /* @__PURE__ */ new Set();
  for (const path of files) {
    const folder = posix3.dirname(path);
    switch (posix3.basename(path).toLowerCase()) {
      case "directory.packages.props":
        central.set(folder, new Map(references(read(path).replace(/<!--[\s\S]*?-->/g, ""), "PackageVersion").map(({ name, version }) => [name.toLowerCase(), version])));
        break;
      case "local.settings.json":
        settings.set(folder, path);
        break;
      case "host.json":
        hosts.add(folder);
        break;
    }
  }
  for (const path of files.filter((file) => /\.csproj$/i.test(file))) {
    const folder = posix3.dirname(path);
    const project = manifest(path, read(path).replace(/<!--[\s\S]*?-->/g, ""), nearest(central, folder));
    const projects = byDirectory.get(folder) ?? [];
    projects.push(project);
    byDirectory.set(folder, projects);
  }
  const source2 = /* @__PURE__ */ new Map();
  for (const path of files.filter((file) => /\.cs$/i.test(file))) {
    const projects = nearest(byDirectory, posix3.dirname(path));
    if (!projects) continue;
    const folder = posix3.dirname(projects[0].path);
    const paths = source2.get(folder) ?? [];
    paths.push(path);
    source2.set(folder, paths);
  }
  for (const [folder, projects] of byDirectory) {
    const candidates = projects.filter((project) => !project.extensions);
    const clearApps = candidates.filter((project) => project.packages.some((item) => MANIFEST_MODEL.test(item.name) || WORKER_PACKAGE.test(item.name)) || ISOLATED_SDK.test(project.sdk ?? "") || property(project.xml, "AzureFunctionsVersion"));
    const owner = clearApps.length === 1 ? clearApps[0] : candidates.length === 1 ? candidates[0] : void 0;
    const code = emptyCodeInventory();
    const startup = { declarations: [], registrations: [] };
    let isolated = false;
    if (owner) {
      for (const file of source2.get(folder) ?? []) {
        if (locateMigrationCode(file, read(file), code, startup)) isolated = true;
      }
      summarizeStartup(code, startup);
    } else if (candidates.length > 1 && source2.has(folder)) {
      inventory2.notes.push(`Skipped C# source in ${folder}: multiple projects share the directory. Inspect their Compile items to resolve ownership.`);
    }
    const legacy = code.functionNameAttributes.count > 0 || code.startup.count > 0;
    for (const item of projects) {
      const { snapshot, insights, invalid } = readSettings(item.path, item === owner ? settings.get(folder) : void 0, read);
      if (invalid) inventory2.notes.push(`Could not parse ${snapshot.localSettings}. Check its JSON and read the worker runtime manually.`);
      const sourceOwner = item === owner;
      const app = clearApps.includes(item) || sourceOwner && (legacy || isolated || hosts.has(folder));
      const role = item.extensions ? "extensions" : app ? "app" : "non-app";
      const inProcessEvidence = item.packages.some((pkg) => MANIFEST_MODEL.test(pkg.name)) || sourceOwner && legacy;
      const isolatedEvidence = ISOLATED_SDK.test(item.sdk ?? "") || item.packages.some((pkg) => WORKER_PACKAGE.test(pkg.name)) || sourceOwner && isolated;
      const model = !app ? "unknown" : inProcessEvidence ? "in-process" : isolatedEvidence ? "isolated" : snapshot.workerRuntime === "dotnet" || item.packages.some((pkg) => LEGACY_PACKAGE.test(pkg.name)) ? "in-process" : snapshot.workerRuntime === "dotnet-isolated" ? "isolated" : "unknown";
      const packages = item.packages.map(({ name, version }) => packageAction(name, version, role, targetsNetFramework(item.targetFramework)));
      const project = { path: item.path, role, sdk: item.sdk, targetFramework: item.targetFramework, model, packages };
      inventory2.projects.push(project);
      if (!app) continue;
      inventory2.settings.push(snapshot);
      if (sourceOwner) {
        for (const key of Object.keys(code)) {
          inventory2.code[key].count += code[key].count;
          const target = inventory2.code[key].samples;
          target.push(...code[key].samples.slice(0, 10 - target.length));
        }
      }
      if (model === "in-process") {
        inventory2.checklist.push(...checklist(
          project,
          sourceOwner ? code : emptyCodeInventory(),
          snapshot,
          item.xml,
          insights || packages.some((pkg) => /applicationinsights/i.test(pkg.name))
        ));
      } else if (model === "unknown") {
        inventory2.notes.push(`Confirm the worker model for ${item.path} before applying migration edits.`);
      }
    }
  }
  inventory2.projects.sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
  return inventory2;
}

// src/tools/app/commands/local.ts
var AZURITE_PORTS = { blob: 1e4, queue: 10001, table: 10002 };
var AZURITE_IMAGE = "mcr.microsoft.com/azure-storage/azurite";
var STATE_DIR = ".azure-functions";
var POLL_MS2 = 1e3;
var INSTALL_TIMEOUT_MS = 9e5;
var BODY_LIMIT = 2e3;
var TAIL_LINES = 40;
var WORKER_RUNTIME = { python: "python", node: "node", dotnet: "dotnet-isolated", powershell: "powershell", go: "native" };
var TRIGGERS = [
  ["timer", /timer_trigger\(|\bapp\.schedule\(|\bapp\.timer\(|\[TimerTrigger|@TimerTrigger|"timerTrigger"/],
  ["blob", /blob_trigger\(|\bapp\.storageBlob\(|\[BlobTrigger|@BlobTrigger|"blobTrigger"/],
  ["queue", /queue_trigger\(|\bapp\.storageQueue\(|\[QueueTrigger|@QueueTrigger|"queueTrigger"/],
  ["eventhub", /event_hub_message_trigger\(|\bapp\.eventHub\(|\[EventHubTrigger|@EventHubTrigger|"eventHubTrigger"/],
  ["durable", /orchestration_trigger\(|df\.app\.orchestration\(|\[OrchestrationTrigger|"orchestrationTrigger"|DFApp\(/]
];
var STORAGE_TRIGGERS = /* @__PURE__ */ new Set(["timer", "blob", "queue", "eventhub", "durable"]);
var SOURCE_EXTENSIONS = /* @__PURE__ */ new Set([".py", ".js", ".mjs", ".cjs", ".ts", ".mts", ".cs", ".fs", ".java", ".ps1", ".go", ".json"]);
var SKIPPED = /* @__PURE__ */ new Set(["node_modules", ".venv", "venv", "bin", "obj", "dist", "target", "infra", "tests", "test", "__pycache__", ".git", STATE_DIR]);
function readJson2(path) {
  try {
    const value = JSON.parse(readFileSync5(path, "utf-8").replace(/^\uFEFF/, ""));
    return value && typeof value === "object" ? value : void 0;
  } catch {
    return void 0;
  }
}
function findFunctionDir(root) {
  if (existsSync5(join8(root, "host.json"))) return root;
  const yaml = existsSync5(join8(root, "azure.yaml")) ? readFileSync5(join8(root, "azure.yaml"), "utf-8") : "";
  for (const match of yaml.matchAll(/^\s+project:\s*["']?([^"'\s#]+)/gm)) {
    const candidate = resolve2(root, match[1]);
    if (existsSync5(join8(candidate, "host.json"))) return candidate;
  }
  const children = safeList(root).filter((name) => !SKIPPED.has(name) && existsSync5(join8(root, name, "host.json")));
  return children.length === 1 ? join8(root, children[0]) : void 0;
}
function safeList(dir) {
  try {
    return readdirSync4(dir);
  } catch {
    return [];
  }
}
function scanTriggers(dir) {
  const found = /* @__PURE__ */ new Set();
  let files = 0;
  const walk2 = (folder, depth) => {
    if (depth > 5 || files > 1e3) return;
    for (const name of safeList(folder)) {
      const path = join8(folder, name);
      if (SKIPPED.has(name)) continue;
      let stats;
      try {
        stats = statSync3(path);
      } catch {
        continue;
      }
      if (stats.isDirectory()) walk2(path, depth + 1);
      else if (SOURCE_EXTENSIONS.has(extname(name).toLowerCase()) && stats.size < 1e6 && name !== "local.settings.json") {
        files++;
        const text = readFileSync5(path, "utf-8");
        for (const [kind, pattern] of TRIGGERS) if (pattern.test(text)) found.add(kind);
      }
    }
  };
  walk2(dir, 0);
  return [...found];
}
function ensureStateDir(dir) {
  const state = join8(dir, STATE_DIR);
  mkdirSync(state, { recursive: true });
  if (!existsSync5(join8(state, ".gitignore"))) writeFileSync2(join8(state, ".gitignore"), "*\n");
  return state;
}
function localWorkDir(dir) {
  const project = createHash2("sha256").update(resolve2(dir).toLowerCase()).digest("hex").slice(0, 16);
  const workDir = join8(tmpdir2(), "azure-functions-local", project);
  mkdirSync(workDir, { recursive: true });
  return workDir;
}
function tail(text) {
  return scrubText(text.split(/\r?\n/).slice(-TAIL_LINES).join("\n"));
}
function hashFiles(dir, files) {
  const hash = createHash2("sha256");
  for (const file of files) hash.update(`${file}\0${existsSync5(join8(dir, file)) ? readFileSync5(join8(dir, file)) : ""}\0`);
  return hash.digest("hex");
}
function ensureSettings(dir, language) {
  const path = join8(dir, "local.settings.json");
  const existing = readJson2(path);
  if (existing) return { created: false, values: existing.Values ?? {} };
  const values = { FUNCTIONS_WORKER_RUNTIME: WORKER_RUNTIME[language] ?? language, AzureWebJobsStorage: "UseDevelopmentStorage=true" };
  if (language === "go") values.FUNCTIONS_CLI_NATIVE_LANGUAGE = "go";
  writeFileSync2(path, `${JSON.stringify({ IsEncrypted: false, Values: values }, null, 2)}
`, { flag: "wx" });
  return { created: true, values };
}
function requiredServices(triggers) {
  const services = /* @__PURE__ */ new Set(["blob"]);
  if (triggers.some((kind) => kind === "queue" || kind === "blob" || kind === "durable")) services.add("queue");
  if (triggers.includes("durable")) services.add("table");
  return [...services];
}
async function probeAzurite(deps, required) {
  const services = Object.keys(AZURITE_PORTS);
  const answers = await Promise.all(services.map((service) => deps.http(`http://127.0.0.1:${AZURITE_PORTS[service]}/`, { timeoutMs: 2e3 })));
  const byService = new Map(services.map((service, index) => [service, answers[index]]));
  const foreign = services.filter((service) => {
    const answer = byService.get(service);
    return answer !== null && answer !== void 0 && !/azurite/i.test(answer.headers.server ?? "");
  });
  const missing = required.filter((service) => !byService.get(service));
  if (foreign.length) return { state: "conflict", missing, foreign };
  if (!missing.length) return { state: "running", missing, foreign };
  return { state: answers.every((answer) => !answer) ? "not-running" : "incomplete", missing, foreign };
}
async function startAzurite(run, required) {
  const { deps, dir, workDir } = run;
  const location = join8(workDir, "azurite");
  const process2 = deps.start("azurite", ["--silent", "--skipApiVersionCheck", "--location", location], { cwd: dir });
  if (process2) {
    run.azurite = { stop: () => process2.stop(), release: () => process2.release() };
  } else {
    const ports = Object.values(AZURITE_PORTS).flatMap((port) => ["-p", `127.0.0.1:${port}:${port}`]);
    const result3 = await deps.run("docker", ["run", "-d", "--rm", ...ports, AZURITE_IMAGE], { timeoutMs: INSTALL_TIMEOUT_MS });
    const container = result3.stdout.trim().split(/\s+/).pop() ?? "";
    if (result3.notFound || result3.code !== 0 || !container) {
      throw new ToolError(EXIT.precheck, "Azurite could not be started.", {
        findings: [{ severity: "error", code: "AzuriteUnavailable", message: result3.notFound ? "Neither the azurite command nor docker is on PATH." : tail(result3.stderr || result3.stdout), fix: "Install Azurite with `npm install -g azurite`, or start Docker Desktop, then run `local verify --start-azurite` again." }]
      });
    }
    run.azurite = { stop: async () => {
      await deps.run("docker", ["stop", container], { timeoutMs: 6e4 });
    }, release: () => void 0 };
  }
  for (let attempt = 0; attempt < 60; attempt++) {
    if ((await probeAzurite(deps, required)).state === "running") return;
    await run.context.sleep(POLL_MS2);
  }
  throw new ToolError(EXIT.precheck, "Azurite started but did not answer within 60 seconds.", {
    findings: [{ severity: "error", code: "AzuriteNotReady", message: `Azurite did not answer on ports ${required.map((service) => AZURITE_PORTS[service]).join(", ")}.`, fix: "Start Azurite yourself in another terminal (`azurite`), then rerun without --start-azurite." }]
  });
}
async function prepareStorage(run, args, values, triggers) {
  const raw = typeof values.AzureWebJobsStorage === "string" ? values.AzureWebJobsStorage : "";
  const connection = !raw ? "missing" : /UseDevelopmentStorage=true|127\.0\.0\.1|localhost/i.test(raw) ? "azurite" : raw.startsWith("@Microsoft.KeyVault") ? "keyvault" : "azure";
  const storageTriggers = triggers.filter((kind) => STORAGE_TRIGGERS.has(kind));
  const need = storageTriggers.length ? "required" : "optional";
  if (connection === "missing" && need === "required") {
    throw new ToolError(EXIT.precheck, "AzureWebJobsStorage is empty, but the app has storage-backed triggers.", {
      findings: [{ severity: "error", code: "StorageNotConfigured", message: `${storageTriggers.join(", ")} triggers need AzureWebJobsStorage.`, fix: 'Set "AzureWebJobsStorage": "UseDevelopmentStorage=true" in local.settings.json, then rerun with --start-azurite.' }]
    });
  }
  if (connection !== "azurite") return { connection, need, azurite: "not-needed" };
  const required = requiredServices(triggers);
  const probe2 = await probeAzurite(run.deps, required);
  const blocking = need === "required";
  if (probe2.state === "running") return { connection, need, azurite: "running" };
  if (probe2.state === "conflict" || probe2.state === "incomplete") {
    const finding = probe2.state === "conflict" ? { severity: blocking ? "error" : "warning", code: "AzuritePortConflict", message: `Another program answers on port ${probe2.foreign.map((service) => AZURITE_PORTS[service]).join(", ")}.`, fix: "Stop that program, or point AzureWebJobsStorage at a running Azurite." } : { severity: blocking ? "error" : "warning", code: "AzuriteIncomplete", message: `Azurite is running without the ${probe2.missing.join(", ")} service.`, fix: "Restart Azurite with all services (`azurite`, not `azurite-blob`)." };
    if (blocking) throw new ToolError(EXIT.precheck, finding.message, { findings: [finding] });
    run.findings.push(finding);
    return { connection, need, azurite: probe2.state };
  }
  if (boolFlag(args, "start-azurite")) {
    await startAzurite(run, required);
    return { connection, need, azurite: "started" };
  }
  if (blocking) {
    throw new ToolError(EXIT.precheck, "The app uses development storage, and Azurite is not running.", {
      findings: [{ severity: "error", code: "AzuriteNotRunning", message: `${storageTriggers.join(", ")} triggers need Azurite on ports ${required.map((service) => AZURITE_PORTS[service]).join(", ")}.`, fix: "Rerun with --start-azurite, or start `azurite` in another terminal." }]
    });
  }
  run.findings.push({ severity: "info", code: "AzuriteNotRunning", message: "Azurite is not running. HTTP functions run without it.", fix: "Add --start-azurite to start it." });
  return { connection, need, azurite: "not-running" };
}
async function requireCommand(run, command, args, code, fix) {
  const result3 = await run.deps.run(command, args, { cwd: run.dir });
  if (result3.notFound) {
    throw new ToolError(EXIT.precheck, `${command} is not on PATH.`, { findings: [{ severity: "error", code, message: `${command} was not found.`, fix }], next: ["Run `env check` for install commands."] });
  }
}
async function step(run, steps, command, args, env) {
  steps.push([command, ...args].join(" "));
  const result3 = await run.deps.run(command, args, { cwd: run.dir, timeoutMs: INSTALL_TIMEOUT_MS, env });
  if (result3.notFound || result3.code !== 0) {
    throw new ToolError(EXIT.failed, `\`${[command, ...args].join(" ")}\` failed.`, {
      findings: [{ severity: "error", code: "InstallFailed", message: result3.notFound ? `${command} was not found.` : result3.timedOut ? "The command timed out." : tail(result3.stderr || result3.stdout), fix: "Fix the dependency error, then rerun `local verify`." }]
    });
  }
  return result3.stdout;
}
async function install(run, language, skip, steps) {
  const { deps, dir, workDir } = run;
  let env = deps.env;
  if (language === "go") env = { ...env, FUNCTIONS_CLI_NATIVE_LANGUAGE: "go" };
  if (language === "python") {
    const bin = join8(dir, ".venv", deps.platform === "win32" ? "Scripts" : "bin");
    const python = join8(bin, deps.platform === "win32" ? "python.exe" : "python");
    env = { ...withPath(env, deps.platform, [bin]), VIRTUAL_ENV: join8(dir, ".venv"), languageWorkers__python__defaultExecutablePath: python };
  }
  const inputs = language === "python" ? ["requirements.txt"] : language === "node" ? ["package.json", "package-lock.json"] : [];
  if (skip || !inputs.length || !existsSync5(join8(dir, inputs[0]))) return { env, skipped: true };
  const marker = join8(workDir, "local-install.json");
  const hash = hashFiles(dir, inputs);
  const installed = language === "python" ? existsSync5(String(env.languageWorkers__python__defaultExecutablePath)) : existsSync5(join8(dir, "node_modules"));
  if (installed && readJson2(marker)?.hash === hash) return { env, skipped: true };
  if (language === "python") {
    const python = String(env.languageWorkers__python__defaultExecutablePath);
    const hasVenv = existsSync5(python);
    const uv = await deps.run("uv", ["--version"], { cwd: dir });
    if (!uv.notFound && uv.code === 0) {
      if (!hasVenv) await step(run, steps, "uv", ["venv", ".venv"]);
      await step(run, steps, "uv", ["pip", "install", "--python", python, "-r", "requirements.txt"]);
    } else {
      if (!hasVenv) {
        const base = (await deps.run("python", ["--version"], { cwd: dir })).notFound ? "python3" : "python";
        await step(run, steps, base, ["-m", "venv", ".venv"]);
      }
      await step(run, steps, python, ["-m", "pip", "install", "-r", "requirements.txt"]);
    }
  } else {
    await step(run, steps, "npm", ["install"]);
    const scripts = readJson2(join8(dir, "package.json"))?.scripts;
    if (scripts?.build) await step(run, steps, "npm", ["run", "build"]);
  }
  writeFileSync2(marker, `${JSON.stringify({ language, hash }, null, 2)}
`);
  return { env, skipped: false };
}
async function waitForHost(run, port, timeoutSeconds) {
  let state = "Starting";
  for (let attempt = 0; attempt < timeoutSeconds; attempt++) {
    const exit = run.host?.exitCode();
    if (exit !== void 0) {
      throw new ToolError(EXIT.failed, `The Functions host exited during startup (code ${exit}).`, {
        data: { hostOutput: tail(run.host?.output() ?? "") },
        findings: [{ severity: "error", code: "HostExited", message: "func start stopped before the host was running.", fix: "Read data.hostOutput, fix the first error, then rerun `local verify`." }]
      });
    }
    const response = await run.deps.http(`http://127.0.0.1:${port}/admin/host/status`, { timeoutMs: 2e3 });
    state = parseState(response) ?? state;
    if (state === "Running") return state;
    await run.context.sleep(POLL_MS2);
  }
  throw new ToolError(EXIT.failed, `The Functions host did not reach Running within ${timeoutSeconds} seconds (last state: ${state}).`, {
    data: { hostOutput: tail(run.host?.output() ?? "") },
    findings: [{ severity: "error", code: "HostNotReady", message: `Last host state: ${state}.`, fix: "Read data.hostOutput. If the build is slow, rerun with a larger --timeout." }]
  });
}
function parseState(response) {
  if (response?.status !== 200) return void 0;
  try {
    const state = JSON.parse(response.body).state;
    return typeof state === "string" ? state : void 0;
  } catch {
    return void 0;
  }
}
async function readIndex(run, port) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await run.deps.http(`http://127.0.0.1:${port}/admin/functions`, { timeoutMs: 5e3 });
    if (response?.status === 200) {
      try {
        const list = JSON.parse(response.body);
        if (Array.isArray(list) && list.length) return list;
      } catch {
      }
    }
    await run.context.sleep(POLL_MS2 * 2);
  }
  return [];
}
function triggerOf(fn) {
  return fn.config?.bindings?.find((binding) => /trigger$/i.test(binding.type ?? ""))?.type ?? "unknown";
}
async function invoke(run, port, index, requested) {
  const http = index.filter((fn) => /^httpTrigger$/i.test(triggerOf(fn)) && fn.invoke_url_template);
  const target = requested ? http.find((fn) => fn.name === requested) : http.find((fn) => !String(fn.invoke_url_template).includes("{"));
  if (!target) {
    if (requested) {
      throw new ToolError(EXIT.usage, `"${requested}" is not an HTTP function in this app.`, { data: { httpFunctions: http.map((fn) => fn.name) } });
    }
    run.findings.push({ severity: "info", code: "NoHttpCall", message: http.length ? "Every HTTP route has a parameter, so none was called." : "The app has no HTTP functions; the host and index were checked only.", fix: http.length ? "Pass --invoke <name> to call one." : void 0 });
    return null;
  }
  const url = new URL(String(target.invoke_url_template));
  const local = `http://127.0.0.1:${port}${url.pathname}${url.search}`;
  const methods = (target.config?.bindings?.find((binding) => /^httpTrigger$/i.test(binding.type ?? ""))?.methods ?? []).map((method2) => method2.toUpperCase());
  const method = !methods.length || methods.includes("GET") ? "GET" : "POST";
  const response = await run.deps.http(local, { method, body: method === "POST" ? "{}" : void 0, timeoutMs: 3e4 });
  const result3 = { function: target.name ?? "", method, status: response?.status ?? 0, body: scrubText((response?.body ?? "").slice(0, BODY_LIMIT)) };
  if (!response || response.status >= 500) {
    run.findings.push({ severity: "error", code: "InvocationFailed", message: `${method} ${url.pathname} returned ${response?.status ?? "no response"}.`, fix: "Read data.hostOutput for the exception, fix it, then rerun." });
  } else if (response.status >= 400) {
    run.findings.push({ severity: "warning", code: "InvocationRejected", message: `${method} ${url.pathname} returned ${response.status}; the function may need input.`, fix: `Call it with the input it expects, for example \`curl -X ${method} ${local}\` while \`func start\` runs.` });
  }
  return result3;
}
async function hostDir(run, language, steps, env, values) {
  const needsBuildOutput = language === "dotnet" && readdirSync4(run.dir).filter((file) => /\.(cs|fs|vb)proj$/i.test(file)).some((file) => usesFunctionsSdk(readFileSync5(join8(run.dir, file), "utf-8")));
  if (!needsBuildOutput) return { cwd: run.dir, env };
  const output = await step(run, steps, "dotnet", ["build", "--nologo", "-t:Build", "-getProperty:TargetDir"]);
  const target = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop();
  if (!target || !existsSync5(resolve2(run.dir, target))) {
    throw new ToolError(EXIT.failed, "dotnet build did not produce a build output folder.", {
      findings: [{ severity: "error", code: "BuildOutputMissing", message: `Expected the build output at ${target ?? "(no TargetDir reported)"}.`, fix: "Run `dotnet build` in the project folder, fix any errors, then rerun local verify." }]
    });
  }
  const cwd = resolve2(run.dir, target);
  if (existsSync5(join8(cwd, "local.settings.json")) || !existsSync5(join8(run.dir, "local.settings.json"))) return { cwd, env };
  run.findings.push({
    severity: "info",
    code: "TargetLocalSettingsMissing",
    message: `local.settings.json is missing from ${cwd}, where func starts. Its Values were passed to func as environment variables.`,
    fix: 'To run func yourself, add <None Update="local.settings.json" CopyToOutputDirectory="PreserveNewest" /> to the project file.'
  });
  const settingsEnv = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value)]));
  return { cwd, env: { ...settingsEnv, ...env } };
}
async function verify(args, context) {
  const root = resolve2(stringFlag(args, "dir") ?? ".");
  const dir = findFunctionDir(root);
  if (!dir) {
    throw new ToolError(EXIT.precheck, `No host.json was found in ${root}, its azure.yaml services, or one child folder.`, {
      findings: [{ severity: "error", code: "NotAFunctionsProject", message: "This folder is not an Azure Functions project.", fix: "Pass --dir <function app folder>, or create one with `templates list` and `templates get`." }],
      next: ["Read playbooks/create.md."]
    });
  }
  const project = detectProject(dir);
  const language = project.language;
  if (!language || language === "java" || language === "custom") {
    throw new ToolError(EXIT.unsupported, `local verify does not run ${language ?? "this"} projects yet.`, {
      findings: [{ severity: "info", code: "LanguageNotSupported", message: language === "java" ? "Java needs a Maven or Gradle build first." : "The language could not be detected or is a custom handler.", fix: language === "java" ? "Run `mvn clean package` then `mvn azure-functions:run`." : "Build the handler, then run `func start` yourself." }]
    });
  }
  const deps = context.local;
  const workDir = localWorkDir(dir);
  const run = { deps, context, dir, workDir, findings: [] };
  const timeout = intFlag(args, "timeout", 120, 900);
  const settings = ensureSettings(dir, language);
  const triggers = scanTriggers(dir);
  const data = {
    functionDir: dir,
    workDir,
    language,
    settings: { created: settings.created },
    triggers,
    storage: { connection: "missing", need: "optional", azurite: "not-needed" },
    install: { skipped: true, steps: [] },
    host: null,
    functions: [],
    invocation: null,
    hostOutput: void 0,
    cleanup: { host: "not-started", azurite: "not-started" }
  };
  if (settings.created) run.findings.push({ severity: "info", code: "LocalSettingsCreated", message: "Created local.settings.json with development storage.", fix: "Add app settings your code reads to Values. Do not commit this file." });
  try {
    await requireCommand(run, "func", ["--version"], "CoreToolsMissing", "Install Azure Functions Core Tools 4.x (`env check` shows the command).");
    if (language === "go") await requireCommand(run, "go", ["version"], "GoMissing", "Install Go 1.24 or later from https://go.dev/dl/.");
    if (language === "dotnet") await requireCommand(run, "dotnet", ["--version"], "DotnetMissing", "Install the .NET SDK your project targets.");
    data.storage = await prepareStorage(run, args, settings.values, triggers);
    data.install.skipped = false;
    const installed = await install(run, language, boolFlag(args, "no-install"), data.install.steps);
    data.install.skipped = installed.skipped;
    const requestedPort = stringFlag(args, "port");
    const port = requestedPort ? intFlag(args, "port", 7071, 65535) : await deps.portInUse(7071) ? await deps.freePort() : 7071;
    const host = await hostDir(run, language, data.install.steps, installed.env, settings.values);
    run.host = deps.start("func", ["start", "--port", String(port)], host) ?? void 0;
    if (!run.host) throw new ToolError(EXIT.precheck, "func is not on PATH.", { findings: [{ severity: "error", code: "CoreToolsMissing", message: "func was not found.", fix: "Install Azure Functions Core Tools 4.x." }] });
    const state = await waitForHost(run, port, timeout);
    data.host = { port, state };
    const index = await readIndex(run, port);
    data.functions = index.map((fn) => ({ name: fn.name ?? "", trigger: triggerOf(fn) }));
    if (!index.length) {
      run.findings.push({ severity: "error", code: "NoFunctionsIndexed", message: "The host is running but indexed no functions.", fix: "Read data.hostOutput. Common causes: an import error, a missing decorator registration, or a build that did not run." });
    } else {
      data.invocation = await invoke(run, port, index, stringFlag(args, "invoke"));
    }
    if (run.findings.some((finding) => finding.severity === "error")) data.hostOutput = tail(run.host.output());
  } catch (error) {
    if (error instanceof ToolError) {
      const extra = error.options.data ?? {};
      await cleanup(run, args, data.cleanup);
      throw new ToolError(error.exitCode, error.message, { ...error.options, data: { ...data, ...extra }, findings: [...run.findings, ...error.options.findings ?? []] });
    }
    await cleanup(run, args, data.cleanup);
    throw error;
  }
  await cleanup(run, args, data.cleanup);
  const failed = run.findings.some((finding) => finding.severity === "error");
  if (failed) throw new ToolError(EXIT.failed, "The host started, but the local check failed.", { data, findings: run.findings });
  return {
    summary: `Host ran on port ${data.host?.port} with ${data.functions.length} function(s)${data.invocation ? `; ${data.invocation.method} ${data.invocation.function} returned ${data.invocation.status}` : ""}. The host is stopped.`,
    data,
    findings: run.findings,
    next: ["Run `func start` yourself to keep the host running while you test.", "Deploy when ready: read playbooks/deploy.md."]
  };
}
async function cleanup(run, args, state) {
  if (run.host) {
    await run.host.stop();
    state.host = "stopped";
  }
  if (run.azurite) {
    if (boolFlag(args, "keep-azurite")) {
      run.azurite.release();
      state.azurite = "kept";
    } else {
      await run.azurite.stop();
      state.azurite = "stopped";
    }
  }
}
var localCommands = [
  {
    name: "local verify",
    usage: "local verify [--dir <path>] [--port <n>] [--timeout <s>] [--invoke <function>] [--start-azurite] [--keep-azurite] [--no-install]",
    description: "Run the project locally once: install dependencies, start func on a free port, list indexed functions, call one HTTP function, then stop the host.",
    details: [
      "Finds host.json in --dir, an azure.yaml service, or one child folder. Creates local.settings.json when it is missing.",
      "Python uses .venv (uv when available); Node runs npm install and npm run build. Reinstalls only when requirements change.",
      "Storage-backed triggers need Azurite: --start-azurite starts it (azurite or docker) and stops it afterward unless --keep-azurite.",
      "The install marker and local Azurite files are kept outside the project in data.workDir.",
      "Java and custom handlers exit 3. Output: functions, invocation {status, body}, and hostOutput on failure (secrets redacted)."
    ],
    handler: verify
  }
];

// src/tools/app/commands/deploy.ts
var DEPLOYER = "azure_functions_skills";
var PACK_TIMEOUT_MS = 9e5;
var TRACK_INTERVAL_MS = 5e3;
var VERIFY_WAIT_MS = 18e4;
var VERIFY_INTERVAL_MS = 1e4;
var LOG_LINES = 20;
var STATUS = { 0: "Pending", 1: "Building", 2: "Deploying", 3: "Failed", 4: "Success" };
var NEVER_TOP = /* @__PURE__ */ new Set([".azure-functions", ".git", ".venv", ".vscode"]);
function isLocalOnly(name) {
  const parts = name.split("/");
  const base = parts[parts.length - 1];
  return NEVER_TOP.has(parts[0]) || parts.includes("__pycache__") || base === "local.settings.json" || base === ".env" || base.startsWith(".env.");
}
var TOOLING_TOP = /* @__PURE__ */ new Set(["infra", ".devcontainer", ".github", "azure.yaml"]);
function excludeFilter(dir) {
  const useDefaults = !existsSync6(join9(dir, ".funcignore"));
  return (name) => isLocalOnly(name) || useDefaults && TOOLING_TOP.has(name.split("/")[0]);
}
function sha256(data) {
  return createHash3("sha256").update(data).digest("hex");
}
function planIdOf(appId, endpoint, packageSha) {
  return sha256(`${appId.toLowerCase()}
${endpoint}
${packageSha}`).slice(0, 16);
}
function projectDir(args) {
  const root = resolve3(stringFlag(args, "dir") ?? ".");
  const dir = findFunctionDir(root);
  if (!dir) {
    throw new ToolError(EXIT.precheck, `No host.json was found in ${root}, its azure.yaml services, or one child folder.`, {
      findings: [{ severity: "error", code: "NotAFunctionsProject", message: "This folder is not an Azure Functions project.", fix: "Pass --dir <function app folder>." }]
    });
  }
  const project = detectProject(dir);
  if (!project.language || project.language === "java" || project.language === "custom") {
    throw new ToolError(EXIT.unsupported, `deploy code does not package ${project.language ?? "this"} projects yet.`, {
      findings: [{ severity: "info", code: "LanguageNotSupported", message: project.language === "java" ? "Java packages come from Maven or Gradle." : "The language could not be detected or is a custom handler.", fix: project.language === "java" ? "Run `mvn clean package azure-functions:deploy`, or zip the staging folder and follow `docs get authoring/deploy-code-r1-to-a-slot-r2-to-production`." : "Zip the folder with host.json at the root and follow `docs get authoring/deploy-code-r1-to-a-slot-r2-to-production`." }]
    });
  }
  return { dir, language: project.language, workerRuntime: project.workerRuntime };
}
function stateDir(dir) {
  const state = join9(ensureStateDir(dir), "deploy");
  mkdirSync2(state, { recursive: true });
  return state;
}
async function pack(context, dir, language, workerRuntime) {
  const out = mkdtempSync2(join9(tmpdir3(), "func-pack-"));
  try {
    const env = { ...context.local.env };
    if (!workerRuntime) env.FUNCTIONS_WORKER_RUNTIME = WORKER_RUNTIME[language];
    if (language === "go") env.FUNCTIONS_CLI_NATIVE_LANGUAGE = "go";
    const args = ["pack", ...language === "python" ? ["--no-build"] : [], "--output", out];
    const result3 = await context.local.run("func", args, { cwd: dir, env, timeoutMs: PACK_TIMEOUT_MS });
    const output = scrubText(`${result3.stdout}
${result3.stderr}`.trim().split(/\r?\n/).slice(-LOG_LINES).join("\n"));
    if (result3.notFound) {
      throw new ToolError(EXIT.precheck, "func is not on PATH.", { findings: [{ severity: "error", code: "CoreToolsMissing", message: "Packaging uses `func pack` from Core Tools 4.x.", fix: "Install Azure Functions Core Tools 4.x (`env check` shows the command)." }] });
    }
    const zipName = readdirSync5(out).find((name) => name.toLowerCase().endsWith(".zip"));
    if (result3.code !== 0 || !zipName) {
      throw new ToolError(EXIT.failed, result3.timedOut ? "`func pack` timed out." : "`func pack` failed.", { data: { packOutput: output }, findings: [{ severity: "error", code: "PackFailed", message: "The project could not be built or packaged.", fix: "Read data.packOutput, fix the build, and run `local verify` before deploying." }] });
    }
    return { zip: readFileSync6(join9(out, zipName)), output };
  } finally {
    rmSync2(out, { recursive: true, force: true });
  }
}
async function readSite(client, app) {
  const site = await client.arm("GET", app.id, WEB_API_VERSION);
  const plan = site.properties.serverFarmId && !site.properties.functionAppConfig ? await tryRead(() => client.arm("GET", site.properties.serverFarmId, WEB_API_VERSION)) : void 0;
  const hostingPlan = detectPlan(site, plan);
  const linux = (site.kind ?? "").includes("linux");
  if (hostingPlan === "ContainerApps" || hostingPlan === "Consumption" && linux) {
    throw new ToolError(EXIT.unsupported, `deploy code does not support ${hostingPlan === "ContainerApps" ? "Container Apps hosting" : "Linux Consumption"}.`, {
      findings: [{ severity: "info", code: "PlanNotSupported", message: hostingPlan === "ContainerApps" ? "Container Apps hosting deploys a container image." : "Linux Consumption is retiring and deploys from a package URL.", fix: hostingPlan === "ContainerApps" ? "Build and push an image, then update the app image." : "Migrate to Flex Consumption (`docs search migrate linux consumption flex`)." }]
    });
  }
  const host = scmHost(site);
  if (!host) throw new ToolError(EXIT.unsupported, "This app has no SCM endpoint.", { next: ["Follow `docs get authoring/deploy-code-r1-to-a-slot-r2-to-production`."] });
  return { site, hostingPlan, host };
}
function endpointOf(host, hostingPlan, remoteBuild) {
  return hostingPlan === "FlexConsumption" ? { endpoint: `https://${host}/api/publish?RemoteBuild=${remoteBuild}&Deployer=${DEPLOYER}`, contentType: "application/zip" } : { endpoint: `https://${host}/api/zipdeploy?isAsync=true&Deployer=${DEPLOYER}`, contentType: "application/octet-stream" };
}
async function latest(client, host) {
  return tryRead(() => client.request("GET", `https://${host}/api/deployments/latest`, SCM_RESOURCE));
}
async function planDeploy(args, context, app) {
  const { client } = context;
  const { dir, language, workerRuntime } = projectDir(args);
  const { site, hostingPlan, host } = await readSite(client, app);
  const findings = [];
  const packed = await pack(context, dir, language, workerRuntime);
  let entries;
  try {
    entries = readZip(packed.zip);
  } catch (error) {
    throw new ToolError(EXIT.failed, `The package from func pack could not be read: ${String(error)}`);
  }
  const names = entries.map((entry) => entry.name);
  if (!names.includes("host.json")) {
    throw new ToolError(EXIT.precheck, "The package has no host.json at its root.", {
      data: { sample: names.slice(0, 10) },
      findings: [{ severity: "error", code: "HostJsonNotAtRoot", message: "The host cannot start without host.json at the package root.", fix: "Pass --dir <folder that contains host.json>." }]
    });
  }
  const isExcluded = excludeFilter(dir);
  const excluded = names.filter(isExcluded);
  const kept = entries.filter((entry) => !isExcluded(entry.name));
  const zip = excluded.length ? filterZip(packed.zip, entries, (entry) => !isExcluded(entry.name)) : packed.zip;
  const has2 = (prefix) => kept.some((entry) => entry.name.startsWith(prefix));
  const remoteBuild = language === "python" && !has2(".python_packages/") || language === "node" && !has2("node_modules/");
  if (hostingPlan !== "FlexConsumption") {
    const settings = (await client.arm("POST", `${app.id}/config/appsettings/list`, WEB_API_VERSION, { idempotent: true })).properties;
    if (remoteBuild && settings.SCM_DO_BUILD_DURING_DEPLOYMENT?.toLowerCase() !== "true") {
      throw new ToolError(EXIT.precheck, "The package needs a remote build, but the app does not build during deployment.", {
        findings: [{ severity: "error", code: "RemoteBuildDisabled", message: `${language} dependencies are installed on the server, which needs SCM_DO_BUILD_DURING_DEPLOYMENT=true.`, fix: `Run \`settings set ${app.ref} --set SCM_DO_BUILD_DURING_DEPLOYMENT=true\` (approval needed), then plan again.` }]
      });
    }
    if (!remoteBuild && settings.WEBSITE_RUN_FROM_PACKAGE !== "1") {
      findings.push({ severity: "info", code: "RunFromPackageOff", message: "WEBSITE_RUN_FROM_PACKAGE is not 1, so files are extracted to wwwroot.", fix: `Recommended: \`settings set ${app.ref} --set WEBSITE_RUN_FROM_PACKAGE=1\` (approval needed).` });
    }
  }
  const state = stateDir(dir);
  const packagePath = join9(state, "package.zip");
  writeFileSync3(packagePath, zip);
  const packageSha256 = sha256(zip);
  const { endpoint, contentType } = endpointOf(host, hostingPlan, remoteBuild);
  const planId = planIdOf(app.id, endpoint, packageSha256);
  const saved = { planId, appId: app.id, endpoint, contentType, packageSha256 };
  writeFileSync3(join9(state, "plan.json"), `${JSON.stringify(saved, null, 2)}
`);
  const previous = await latest(client, host);
  const risk = app.slot ? "R1" : "R2";
  const pkg = { path: packagePath, bytes: zip.length, files: kept.length, sha256: packageSha256, excluded };
  if (excluded.length) findings.push({ severity: "info", code: "LocalFilesExcluded", message: `${excluded.length} local-only file(s) were left out of the package (local.settings.json, .env, caches, tool state).`, fix: "Add them to .funcignore to skip them at pack time." });
  throw new ToolError(EXIT.approval, `${risk} change needs approval: deploy ${pkg.files} file(s) to ${app.label} (${hostingPlan}).`, {
    data: {
      planId,
      risk,
      impact: `Replaces the running code of ${app.label}.${app.slot ? "" : " Production traffic is affected."}`,
      app: app.label,
      hostingPlan,
      runtime: site.properties.functionAppConfig?.runtime,
      language,
      endpoint,
      remoteBuild,
      package: pkg,
      previousDeployment: previous ? { id: previous.id, status: STATUS[previous.status] ?? String(previous.status) } : null,
      rollback: app.slot ? "Deploy the previous package to the slot again." : "Redeploy the previous package, or swap back if you deployed through a slot."
    },
    findings,
    next: [`Show this plan to the user. After they approve, run \`deploy code ${app.ref} --dir ${dir} --plan ${planId} --approve\`. The package is not rebuilt.`]
  });
}
function loadPlan(dir, planId, app) {
  const state = stateDir(dir);
  const planPath = join9(state, "plan.json");
  const packagePath = join9(state, "package.zip");
  const mismatch = (message) => new ToolError(EXIT.precheck, message, {
    findings: [{ severity: "error", code: "PlanMismatch", message, fix: `Plan again without --approve: \`deploy code ${app.ref} --dir ${dir}\`, and show the new plan to the user.` }]
  });
  if (!existsSync6(planPath) || !existsSync6(packagePath)) throw mismatch("No saved deployment plan was found (it is removed after use).");
  let saved;
  try {
    saved = JSON.parse(readFileSync6(planPath, "utf-8"));
  } catch {
    throw mismatch("The saved deployment plan is not valid JSON.");
  }
  const zip = readFileSync6(packagePath);
  if (saved.planId !== planId) throw mismatch(`--plan ${planId} is not the saved plan.`);
  if (saved.appId.toLowerCase() !== app.id.toLowerCase()) throw mismatch(`The saved plan targets ${saved.appId}, not ${app.id}.`);
  if (sha256(zip) !== saved.packageSha256 || planIdOf(saved.appId, saved.endpoint, saved.packageSha256) !== planId) throw mismatch("The package or plan changed after approval.");
  return { saved, zip, planPath };
}
async function deploymentLog(client, host, id) {
  const log = await tryRead(() => client.request("GET", `https://${host}/api/deployments/${id}/log`, SCM_RESOURCE));
  return (log ?? []).slice(-LOG_LINES).map((line) => scrubText(line.message ?? ""));
}
async function applyDeploy(args, context, app, planId) {
  const { client } = context;
  const { dir } = projectDir(args);
  const { saved, zip, planPath } = loadPlan(dir, planId, app);
  const { host } = await readSite(client, app);
  if (!saved.endpoint.startsWith(`https://${host}/`)) throw new ToolError(EXIT.precheck, "The SCM host of the app changed since the plan was made.", { next: [`Plan again: \`deploy code ${app.ref} --dir ${dir}\`.`] });
  const waitMs = intFlag(args, "wait", 900, 1800) * 1e3;
  const previous = await latest(client, host);
  unlinkSync(planPath);
  const check = `deployments list ${app.ref}`;
  let location;
  try {
    const response = await client.send("POST", saved.endpoint, SCM_RESOURCE, { rawBody: zip, headers: { "Content-Type": saved.contentType }, idempotent: false });
    location = response.headers.location;
  } catch (error) {
    if (isOutcomeUnknown(error)) throw outcomeUnknown(error, "Code upload", check);
    throw error;
  }
  const trackUrl = location ? new URL(location, `https://${host}`) : void 0;
  const url = trackUrl && trackUrl.host === host ? trackUrl.toString() : `https://${host}/api/deployments/latest`;
  const tracked = await waitFor(
    () => tryRead(() => client.request("GET", url, SCM_RESOURCE)),
    (deployment2) => deployment2.id !== previous?.id && (deployment2.status === 3 || deployment2.status === 4 && deployment2.complete !== false),
    { sleep: context.sleep, waitMs, intervalMs: TRACK_INTERVAL_MS }
  );
  const deployment = tracked.value && tracked.value.id !== previous?.id ? tracked.value : void 0;
  const summary = deployment ? { id: deployment.id, status: STATUS[deployment.status] ?? String(deployment.status) } : null;
  if (!tracked.done || !deployment) {
    throw new ToolError(EXIT.failed, `The deployment did not finish within ${waitMs / 1e3}s.`, {
      data: { deployment: summary },
      findings: [{ severity: "warning", code: "DeploymentStillRunning", message: "The upload was accepted; the build or deployment is still running.", fix: `Check with \`${check}\`. Do not upload again.` }],
      next: [`Run \`${check}\` in a minute.`]
    });
  }
  if (deployment.status === 3) {
    throw new ToolError(EXIT.failed, `Deployment ${deployment.id} failed.`, {
      data: { deployment: summary, log: await deploymentLog(client, host, deployment.id) },
      findings: [{ severity: "error", code: "DeploymentFailed", message: "The server rejected the package or the remote build failed.", fix: "Read data.log, fix the cause locally (`local verify`), then plan a new deployment." }]
    });
  }
  const listed = await waitFor(
    () => tryRead(() => client.arm("GET", `${app.id}/functions`, WEB_API_VERSION)),
    (result3) => result3.value.length > 0,
    { sleep: context.sleep, waitMs: VERIFY_WAIT_MS, intervalMs: VERIFY_INTERVAL_MS }
  );
  const functions = (listed.value?.value ?? []).map((fn) => fn.name.split("/").pop() ?? fn.name);
  if (!functions.length) {
    throw new ToolError(EXIT.failed, `Deployment ${deployment.id} succeeded, but the host lists no functions after ${VERIFY_WAIT_MS / 1e3}s.`, {
      data: { deployment: summary, functions },
      findings: [{ severity: "error", code: "NoFunctionsAfterDeploy", message: "The code is deployed but no function was indexed.", fix: `Check \`logs query ${app.ref} --preset errors\` and \`host status ${app.ref}\`. If they look healthy, sync triggers once: \`rest POST ${app.id}/syncfunctiontriggers --api-version ${WEB_API_VERSION} --approve\`.` }]
    });
  }
  return {
    summary: `Deployment ${deployment.id} succeeded on ${app.label}; ${functions.length} function(s) listed.`,
    data: { deployment: summary, functions },
    next: [`Smoke test: \`functions invoke ${app.ref} --function <name>\`, or \`logs tail ${app.ref} --invoke <name>\`.`]
  };
}
async function deployCode(args, context) {
  const planId = stringFlag(args, "plan");
  const approved2 = boolFlag(args, "approve");
  if (approved2 && !planId) throw new ToolError(EXIT.usage, "--approve needs --plan <planId> from the plan output.", { next: ["Run `deploy code --app <app> --dir <dir>` first to get a plan."] });
  if (planId && !approved2) throw new ToolError(EXIT.usage, "--plan is only used together with --approve.");
  const app = await appTarget(context.client, args);
  return planId ? applyDeploy(args, context, app, planId) : planDeploy(args, context, app);
}
var deployCommands = [
  {
    name: "deploy code",
    usage: "deploy code --app <name|id> [--slot <s>] [--dir <path>] [--plan <planId> --approve] [--wait 900]",
    description: "Package the project with `func pack`, show a deployment plan (exit 5), then upload the approved package over SCM, track it, and confirm the functions are listed.",
    details: [
      "Flex Consumption uses /api/publish; Premium, Dedicated, and Windows Consumption use /api/zipdeploy. Linux Consumption, Container Apps, Java, and custom handlers exit 3.",
      "local.settings.json, .env files, __pycache__, .git, .venv, .vscode, and .azure-functions are always left out. Python and Node without bundled dependencies use a remote build.",
      "The plan saves .azure-functions/deploy/package.zip and plan.json. --plan <id> --approve uploads that exact package once; the plan is then removed.",
      "Never uploads twice: on a timeout or server error, check `deployments list` instead."
    ],
    handler: deployCode
  }
];

// src/tools/app/commands/docs.ts
import { join as join11 } from "node:path";

// src/tools/app/api.ts
import { existsSync as existsSync7, readFileSync as readFileSync7 } from "node:fs";
function loadApiIndex(path) {
  if (!existsSync7(path)) throw new ToolError(EXIT.failed, `API index not found at ${path}. Reinstall the azure-functions-skills plugin.`);
  return JSON.parse(readFileSync7(path, "utf-8"));
}
var SYNONYMS = {
  easy: ["auth"],
  easyauth: ["auth"],
  authentication: ["auth"],
  kudu: ["scm", "deployments"],
  env: ["settings"],
  environment: ["settings"],
  variables: ["settings"],
  appsettings: ["application", "settings"],
  vnet: ["virtual", "network"],
  keyvault: ["configreferences"],
  kv: ["configreferences"],
  logs: ["query"],
  plan: ["serverfarms"]
};
function expandTerms(query2) {
  return [...new Set(tokenize(query2))].map((term) => [.../* @__PURE__ */ new Set([term, ...SYNONYMS[term] ?? []])]);
}
function findOperations(index, query2, options) {
  const groups = expandTerms(query2);
  if (groups.length === 0) return [];
  const method = options.method?.toUpperCase();
  const hits = [];
  for (const operation of index.operations) {
    if (method && operation.method !== method) continue;
    const idTerms = new Set(tokenize(operation.id));
    const pathText = operation.path.replace(/\{[^}]+\}/g, "").toLowerCase();
    const summary = operation.summary.toLowerCase();
    let score = 0;
    let matched = 0;
    for (const group of groups) {
      const groupScore = Math.max(...group.map((term) => (idTerms.has(term) ? 4 : 0) + (pathText.includes(term) ? 2 : 0) + (summary.includes(term) ? 1 : 0)));
      if (groupScore > 0) matched++;
      score += groupScore;
    }
    if (matched === 0) continue;
    score = score * (matched / groups.length) - operation.path.length / 1e3;
    hits.push({ ...operation, score: Math.round(score * 100) / 100 });
  }
  return hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, options.limit);
}

// src/tools/app/learn.ts
import { existsSync as existsSync8, readFileSync as readFileSync8 } from "node:fs";
import { join as join10 } from "node:path";
import { gunzipSync } from "node:zlib";
var LEARN_INDEX_FILE = "learn-index.json.gz";
var LEARN_PREFIX = "learn:";
var LANGUAGES2 = {
  csharp: "csharp",
  "c#": "csharp",
  dotnet: "csharp",
  ".net": "csharp",
  javascript: "javascript",
  js: "javascript",
  node: "javascript",
  nodejs: "javascript",
  typescript: "typescript",
  ts: "typescript",
  python: "python",
  py: "python",
  java: "java",
  powershell: "powershell",
  pwsh: "powershell",
  go: "go"
};
var PLANS = {
  flex: "flex-consumption-plan",
  "flex-consumption": "flex-consumption-plan",
  consumption: "consumption-plan",
  premium: "premium-plan",
  "elastic-premium": "premium-plan",
  dedicated: "dedicated-plan",
  "app-service": "dedicated-plan",
  container: "container-apps",
  "container-apps": "container-apps",
  aca: "container-apps"
};
var PLAN_PIVOTS = new Set(Object.values(PLANS));
var STOP_WORDS = /* @__PURE__ */ new Set(["the", "to", "an", "and", "or", "of", "in", "on", "for", "with", "is", "are", "do", "does", "how", "my", "me", "what", "can", "it", "be", "by", "from", "azure", "functions", "function"]);
var K1 = 1.2;
var B = 0.75;
var SECTION_TITLE_BOOST = 3;
var ARTICLE_TITLE_BOOST = 1;
var cache = /* @__PURE__ */ new Map();
function loadLearnIndex(assetsDir2) {
  const path = join10(assetsDir2, LEARN_INDEX_FILE);
  const cached = cache.get(path);
  if (cached) return cached;
  if (!assetsDir2 || !existsSync8(path)) return void 0;
  const index = JSON.parse(gunzipSync(readFileSync8(path)).toString("utf-8"));
  cache.set(path, index);
  return index;
}
function normalizeFilter(filter) {
  const result3 = {};
  if (filter.lang) {
    const lang = LANGUAGES2[filter.lang.toLowerCase()];
    if (!lang) throw new ToolError(EXIT.usage, `Unknown --lang "${filter.lang}". Use one of: csharp, javascript, typescript, python, java, powershell, go.`);
    result3.lang = `programming-language-${lang}`;
  }
  if (filter.plan) {
    const plan = PLANS[filter.plan.toLowerCase()];
    if (!plan) throw new ToolError(EXIT.usage, `Unknown --plan "${filter.plan}". Use one of: flex, consumption, premium, dedicated, container-apps.`);
    result3.plan = plan;
  }
  return result3;
}
function matchesFilter(section, filter) {
  const pivots = section.pivots ?? [];
  if (filter.lang) {
    const languages2 = pivots.filter((pivot) => pivot.startsWith("programming-language-"));
    if (languages2.length && !languages2.includes(filter.lang)) return false;
  }
  if (filter.plan) {
    const plans = pivots.filter((pivot) => PLAN_PIVOTS.has(pivot));
    if (plans.length && !plans.includes(filter.plan)) return false;
  }
  return true;
}
function learnSectionUrl(article, section) {
  return article.sections[0] === section ? article.url : `${article.url}#${section.id}`;
}
function counts2(tokens, weight, into) {
  for (const token of tokens) into.set(token, (into.get(token) ?? 0) + weight);
}
function searchLearn(index, query2, filter, limit) {
  const terms = [...new Set(tokenize(query2).filter((term) => !STOP_WORDS.has(term)))];
  if (terms.length === 0) return [];
  const wanted = new Set(terms);
  const docs = [];
  const df = /* @__PURE__ */ new Map();
  let totalLength = 0;
  for (const article of index.articles) {
    for (const section of article.sections) {
      if (!matchesFilter(section, filter)) continue;
      const textTokens = tokenize(section.text);
      const tf = /* @__PURE__ */ new Map();
      counts2(textTokens.filter((token) => wanted.has(token)), 1, tf);
      const titles = /* @__PURE__ */ new Map();
      for (const token of tokenize(article.title)) if (wanted.has(token)) titles.set(token, ARTICLE_TITLE_BOOST);
      for (const token of tokenize(section.title)) if (wanted.has(token)) titles.set(token, SECTION_TITLE_BOOST + (titles.get(token) ?? 0));
      totalLength += textTokens.length;
      docs.push({ article, section, tf, titles, length: textTokens.length });
      for (const term of /* @__PURE__ */ new Set([...tf.keys(), ...titles.keys()])) df.set(term, (df.get(term) ?? 0) + 1);
    }
  }
  const average = totalLength / Math.max(docs.length, 1);
  const hits = [];
  for (const doc of docs) {
    const matched = /* @__PURE__ */ new Set([...doc.tf.keys(), ...doc.titles.keys()]);
    if (matched.size === 0) continue;
    let score = 0;
    for (const term of matched) {
      const idf = Math.log(1 + (docs.length - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5));
      const frequency = doc.tf.get(term) ?? 0;
      score += idf * (frequency * (K1 + 1) / (frequency + K1 * (1 - B + B * doc.length / average)) + (doc.titles.get(term) ?? 0));
    }
    score *= matched.size / terms.length;
    const hit = {
      id: `${LEARN_PREFIX}${doc.article.id}#${doc.section.id}`,
      title: doc.section.title,
      article: doc.article.title,
      url: learnSectionUrl(doc.article, doc.section),
      score: Math.round(score * 100) / 100,
      snippet: snippet2(doc.section.text, terms)
    };
    if (doc.section.pivots) hit.pivots = doc.section.pivots;
    hits.push(hit);
  }
  return hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, limit);
}
function snippet2(text, terms) {
  const lines = text.split("\n").map((line2) => line2.trim()).filter(Boolean);
  const line = lines.find((candidate) => terms.some((term) => candidate.toLowerCase().includes(term))) ?? lines[0] ?? "";
  return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}
function isLearnId(id) {
  return id.toLowerCase().startsWith(LEARN_PREFIX);
}
function findLearn(index, id) {
  const [articleId, sectionId] = id.slice(LEARN_PREFIX.length).replace(/\.md$/, "").split("#");
  const article = index.articles.find((candidate) => candidate.id.toLowerCase() === articleId.toLowerCase());
  if (!article) return void 0;
  if (sectionId === void 0) return { article };
  const slug = sectionId.toLowerCase();
  const section = article.sections.find((candidate) => candidate.id === slug || candidate.aliases?.includes(slug));
  return section ? { article, section } : void 0;
}

// src/tools/app/commands/docs.ts
var LAYERS = ["all", "recipe", "learn"];
var MAX_CONTENT = 3e4;
var LEARN_SEARCH_URL = "https://learn.microsoft.com/api/search";
var FUNCTIONS_PATH = /\/azure\/(azure-functions|durable-task)\//;
function query(positionals, command) {
  const text = positionals.join(" ").trim();
  if (!text) throw new ToolError(EXIT.usage, `Provide search words, for example: ${command} "easy auth".`);
  return text;
}
function layerFlag(value) {
  const layer = (value ?? "all").toLowerCase();
  if (!LAYERS.includes(layer)) throw new ToolError(EXIT.usage, `Unknown --layer "${value}". Use all, recipe, or learn.`);
  return layer;
}
function source(index) {
  return { repository: index.source.repository, commit: index.source.commit, license: index.source.license, attribution: index.source.attribution };
}
function cap(text) {
  return text.length > MAX_CONTENT ? { content: `${text.slice(0, MAX_CONTENT)}
...`, truncated: true } : { content: text, truncated: false };
}
async function searchOnline(context, text, limit) {
  try {
    const url = `${LEARN_SEARCH_URL}?search=${encodeURIComponent(text)}&locale=en-us&$top=25`;
    const response = await context.fetch(url, { method: "GET", headers: { Accept: "application/json" } });
    if (response.status !== 200) return void 0;
    const body = JSON.parse(await response.text());
    return (body.results ?? []).filter((result3) => result3.url && FUNCTIONS_PATH.test(result3.url)).slice(0, limit).map((result3) => ({ title: result3.title ?? result3.url ?? "", url: result3.url ?? "", snippet: result3.description ?? "", online: true }));
  } catch {
    return void 0;
  }
}
var docsCommands = [
  {
    name: "docs list",
    usage: "docs list",
    description: "List recipe documents and their section IDs, and the bundled Learn index version.",
    handler: async (_args, context) => {
      const docs = loadDocs(context.referencesDir);
      const index = loadLearnIndex(context.assetsDir);
      return {
        summary: `${docs.length} recipe documents, ${docs.reduce((sum, doc) => sum + doc.sections.length, 0)} sections.${index ? ` Learn index: ${index.articles.length} articles at ${index.source.commit.slice(0, 7)}.` : ""}`,
        data: {
          recipes: docs.map((doc) => ({ id: doc.id, title: doc.title, sections: doc.sections.map((section) => section.id) })),
          learn: index ? { ...source(index), generatedAt: index.source.generatedAt, articles: index.articles.length } : void 0
        },
        next: ["Find content with `docs search <words>`; read one section with `docs get <id>`."]
      };
    }
  },
  {
    name: "docs search",
    usage: "docs search <words> [--layer all|recipe|learn] [--lang python] [--plan flex] [--top 5]",
    description: "Search the recipes (how this tool does it) and the bundled Microsoft Learn docs for Azure Functions (product facts).",
    handler: async (args, context) => {
      const text = query(args.positionals, "docs search");
      const layer = layerFlag(stringFlag(args, "layer"));
      const filter = normalizeFilter({ lang: stringFlag(args, "lang"), plan: stringFlag(args, "plan") });
      const top = intFlag(args, "top", 5, 20);
      const findings = [];
      const recipes = layer === "learn" ? [] : searchDocs(loadDocs(context.referencesDir), text, top);
      let learn = [];
      if (layer !== "recipe") {
        const index = loadLearnIndex(context.assetsDir);
        if (index) learn = searchLearn(index, text, filter, top);
        else findings.push({ severity: "warning", code: "LearnIndexMissing", message: "The bundled Learn index is not installed.", fix: "Reinstall the azure-functions-skills plugin." });
        if (recipes.length === 0 && learn.length === 0) {
          const online = await searchOnline(context, text, top);
          if (online) learn = online;
          else findings.push({ severity: "info", code: "LearnSearchOffline", message: "The online Learn search was not reachable." });
        }
      }
      const best = recipes[0]?.id ?? (learn[0] && "id" in learn[0] ? learn[0].id : void 0);
      return {
        summary: `${recipes.length} recipe section(s) and ${learn.length} Learn section(s) match "${text}".`,
        data: { recipes, learn },
        findings,
        next: best ? [`Read the best match with \`docs get ${best}\`. Prefer recipes for how to do it with this tool; use Learn sections for product facts and limits.`] : learn.length ? ["These are online Learn results; open the URL only if needed. Do not run more web searches for the same question."] : ["Try other words or `api find <words>`. If still nothing, ask the user instead of guessing."]
      };
    }
  },
  {
    name: "docs get",
    usage: "docs get <recipe-id | learn:<article>[#section]>",
    description: "Print one recipe document or section, or one Microsoft Learn article outline or section with its URL.",
    handler: async (args, context) => {
      const id = args.positionals[0];
      if (!id) throw new ToolError(EXIT.usage, "Provide a document or section ID from `docs search` or `docs list`.");
      if (isLearnId(id)) {
        const index = loadLearnIndex(context.assetsDir);
        if (!index) throw new ToolError(EXIT.failed, "The bundled Learn index is not installed. Reinstall the azure-functions-skills plugin.");
        const found = findLearn(index, id);
        if (!found) {
          const hits = searchLearn(index, id.replace(/^learn:/i, "").replace(/[/#-]/g, " "), {}, 3);
          throw new ToolError(EXIT.usage, `No Learn article or section "${id}".`, { data: hits.map((hit) => hit.id), next: ["Pick one of the suggested IDs, or run `docs search <words> --layer learn`."] });
        }
        const { article, section } = found;
        if (section) {
          const { content, truncated } = cap(section.text);
          return {
            summary: `${section.title} \u2014 ${article.title} (Microsoft Learn)`,
            data: { id: `learn:${article.id}#${section.id}`, title: section.title, article: article.title, url: learnSectionUrl(article, section), pivots: section.pivots, content, source: source(index) },
            findings: truncated ? [{ severity: "info", code: "Truncated", message: `Content was cut at ${MAX_CONTENT} characters.`, fix: `Open ${learnSectionUrl(article, section)} for the rest.` }] : []
          };
        }
        return {
          summary: `${article.title} (Microsoft Learn): ${article.sections.length} sections.`,
          data: { id: `learn:${article.id}`, title: article.title, description: article.description, date: article.date, url: article.url, sections: article.sections.map((item) => ({ id: `learn:${article.id}#${item.id}`, title: item.title, pivots: item.pivots })), source: source(index) },
          next: ["Read only the section you need with `docs get learn:<article>#<section>`."]
        };
      }
      const docs = loadDocs(context.referencesDir);
      const doc = findDoc(docs, id);
      if (!doc) {
        const hits = searchDocs(docs, id.replace(/[/-]/g, " "), 3);
        throw new ToolError(EXIT.usage, `No document or section "${id}".`, {
          data: hits.map((hit) => hit.id),
          next: ["Pick one of the suggested IDs, or run `docs list`."]
        });
      }
      return { summary: `${doc.title} (${doc.id})`, data: { id: doc.id, title: doc.title, content: doc.content } };
    }
  },
  {
    name: "api find",
    usage: "api find <words> [--method GET|PUT|PATCH|POST|DELETE] [--top 8]",
    description: "Search the pinned REST API index (Microsoft.Web and related monitoring APIs).",
    handler: async (args, context) => {
      const text = query(args.positionals, "api find");
      const method = stringFlag(args, "method");
      if (method && !/^(GET|PUT|PATCH|POST|DELETE)$/i.test(method)) throw new ToolError(EXIT.usage, "--method must be GET, PUT, PATCH, POST, or DELETE.");
      const hits = findOperations(loadApiIndex(join11(context.referencesDir, "api-index.json")), text, { method, limit: intFlag(args, "top", 8, 25) });
      if (hits.length === 0) {
        return { summary: `No REST operation matches "${text}".`, data: [], next: ["Stop and ask the user; do not guess a URL."] };
      }
      return {
        summary: `${hits.length} operations match "${text}".`,
        data: hits,
        next: [
          "Fill {placeholders} from `app inspect`, then call it with `rest <METHOD> <path>`; the api-version is filled in for you.",
          "Writes print a plan and exit 5 until the user approves; then rerun with --approve."
        ]
      };
    }
  }
];

// src/tools/app/commands/env.ts
import { resolve as resolve4 } from "node:path";
var PLANS2 = ["flex", "premium", "dedicated"];
var SEMVER = /(\d+\.\d+(?:\.\d+)?)/;
var CORE_TOOLS = {
  name: "Core Tools",
  probes: [["func", ["--version"]]],
  version: SEMVER,
  install: { win32: "winget install --exact --id Microsoft.Azure.FunctionsCoreTools", darwin: "brew tap azure/functions && brew install azure-functions-core-tools@4" },
  docs: "https://learn.microsoft.com/azure/azure-functions/functions-run-local"
};
var AZURE_CLI = {
  name: "Azure CLI",
  probes: [["az", ["version", "--output", "json"]]],
  version: /"azure-cli"\s*:\s*"(\d+\.\d+\.\d+)"/,
  install: { win32: "winget install --exact --id Microsoft.AzureCLI", darwin: "brew update && brew install azure-cli" },
  docs: "https://learn.microsoft.com/cli/azure/install-azure-cli"
};
var AZD = {
  name: "Azure Developer CLI",
  probes: [["azd", ["version", "--output", "json"]]],
  version: SEMVER,
  install: { win32: "winget install --exact --id Microsoft.Azd", darwin: "brew install azure/azd/azd" },
  docs: "https://learn.microsoft.com/azure/developer/azure-developer-cli/install-azd"
};
var LANGUAGES3 = {
  python: {
    name: "Python",
    probes: [["python", ["--version"]], ["python3", ["--version"]], ["py", ["-3", "--version"]]],
    version: /Python (\d+\.\d+(?:\.\d+)?)/,
    min: "3.10",
    gaMax: "3.13",
    install: { win32: "winget install --exact --id Python.Python.3.13", darwin: "brew install python@3.13" },
    docs: "https://learn.microsoft.com/azure/azure-functions/supported-languages"
  },
  node: {
    name: "Node.js",
    probes: [["node", ["--version"]]],
    version: /v(\d+\.\d+\.\d+)/,
    min: "22",
    gaMax: "24",
    isGa: (version) => Number.parseInt(version, 10) % 2 === 0,
    install: { win32: "winget install --exact --id OpenJS.NodeJS.LTS", darwin: "brew install node@24" },
    docs: "https://learn.microsoft.com/azure/azure-functions/supported-languages"
  },
  dotnet: {
    name: ".NET SDK",
    probes: [["dotnet", ["--version"]]],
    version: SEMVER,
    min: "8.0",
    install: { win32: "winget install --exact --id Microsoft.DotNet.SDK.8", darwin: "brew install --cask dotnet-sdk" },
    docs: "https://learn.microsoft.com/dotnet/core/install/"
  },
  java: {
    name: "Java",
    probes: [["java", ["-version"]]],
    version: /version "(\d+(?:\.\d+)*)/,
    min: "11",
    install: { win32: "winget install --exact --id Microsoft.OpenJDK.21", darwin: "brew install --cask microsoft-openjdk@21" },
    docs: "https://learn.microsoft.com/azure/azure-functions/functions-reference-java"
  },
  go: {
    name: "Go",
    probes: [["go", ["version"]]],
    version: /go(\d+\.\d+(?:\.\d+)?)/,
    min: "1.24",
    install: { win32: "winget install --exact --id GoLang.Go", darwin: "brew install go" },
    docs: "https://learn.microsoft.com/azure/azure-functions/functions-reference-go"
  },
  powershell: {
    name: "PowerShell",
    probes: [["pwsh", ["--version"]]],
    version: /PowerShell (\d+\.\d+\.\d+)/,
    min: "7.4",
    install: { win32: "winget install --exact --id Microsoft.PowerShell", darwin: "brew install --cask powershell" },
    docs: "https://learn.microsoft.com/powershell/scripting/install/installing-powershell"
  }
};
async function probe(run, spec) {
  for (const [command, args] of spec.probes) {
    const result3 = await run(command, args);
    if (!result3.ok) continue;
    const version = spec.version.exec(result3.stdout)?.[1] ?? spec.version.exec(result3.stderr ?? "")?.[1];
    if (version) return { command, version };
  }
  return {};
}
function installFix(spec, platform) {
  const command = spec.install[platform];
  return command ? `Run \`${command}\` (see ${spec.docs}).` : `Install it by following ${spec.docs}.`;
}
function asPlatform(value) {
  return value === "win32" || value === "darwin" ? value : "linux";
}
function coreToolsFloor(language, plan) {
  if (language !== "go") return "4.0";
  return plan === "premium" || plan === "dedicated" ? "4.16.0" : "4.12";
}
async function signIn(run, az, azd2) {
  if (az.command) {
    const result3 = await run("az", ["account", "show", "--output", "json"]);
    if (result3.ok) {
      try {
        const account = JSON.parse(result3.stdout);
        return { signedIn: true, via: "az", subscriptionId: account.id, subscription: account.name, tenantId: account.tenantId };
      } catch {
      }
    }
  }
  if (azd2.command && (await run("azd", ["auth", "login", "--check-status"])).ok) return { signedIn: true, via: "azd" };
  return { signedIn: false };
}
var envCommands = [
  {
    name: "env check",
    usage: "env check [--dir .] [--lang python|node|dotnet|java|go|powershell] [--plan flex|premium|dedicated]",
    description: "Check local tools (Core Tools, language toolchain, az/azd) and Azure sign-in for the project in --dir.",
    details: [
      "Detects the language from host.json, local.settings.json, and marker files; --lang overrides it for a new project.",
      "Only the matching language toolchain is checked. Go needs Core Tools 4.12+ on Flex and 4.16.0+ on Premium/Dedicated.",
      "Exit 6 when a required tool is missing or too old; findings carry an install command for this OS.",
      "data: { ready, project, tools[{ name, version, status, required, min }], account{ signedIn, via, subscriptionId } }."
    ],
    handler: async (args, context) => {
      const dir = resolve4(stringFlag(args, "dir") ?? process.cwd());
      const plan = stringFlag(args, "plan")?.toLowerCase();
      if (plan && !PLANS2.includes(plan)) throw new ToolError(EXIT.usage, `Unknown --plan "${plan}". Use flex, premium, or dedicated.`);
      const langFlag = stringFlag(args, "lang");
      const override = langFlag ? normalizeLanguage(langFlag) : void 0;
      if (langFlag && !override) throw new ToolError(EXIT.usage, `Unknown --lang "${langFlag}". Use python, node, dotnet, java, go, or powershell.`);
      const project = detectProject(dir);
      const language = override ?? project.language;
      const developing = project.functionsProject || Boolean(override);
      const platform = asPlatform(context.platform);
      const run = context.run;
      const languageSpec = language && language !== "custom" ? LANGUAGES3[language] : void 0;
      const [func, az, azd2, lang] = await Promise.all([probe(run, CORE_TOOLS), probe(run, AZURE_CLI), probe(run, AZD), languageSpec ? probe(run, languageSpec) : Promise.resolve(void 0)]);
      const account = await signIn(run, az, azd2);
      const findings = [];
      const tools = [];
      const funcMin = coreToolsFloor(language, plan);
      if (!func.version) {
        tools.push({ name: CORE_TOOLS.name, status: "missing", required: developing, min: funcMin });
        findings.push({ severity: developing ? "error" : "warning", code: "CoreToolsMissing", message: "Azure Functions Core Tools (`func`) is not on PATH; it is needed to create, run, and package functions locally.", fix: installFix(CORE_TOOLS, platform) });
      } else if (compareVersions2(func.version, funcMin) < 0) {
        tools.push({ name: CORE_TOOLS.name, command: func.command, version: func.version, status: "outdated", required: true, min: funcMin });
        findings.push({ severity: "error", code: "CoreToolsTooOld", message: `Core Tools ${func.version} is older than ${funcMin}${language === "go" ? ` required for Go${plan ? ` on ${plan}` : ""}` : ""}.`, fix: installFix(CORE_TOOLS, platform) });
      } else {
        tools.push({ name: CORE_TOOLS.name, command: func.command, version: func.version, status: "ok", required: developing, min: funcMin });
        if (language === "go" && !plan && compareVersions2(func.version, "4.16.0") < 0) {
          findings.push({ severity: "info", code: "GoPremiumNeedsNewerCoreTools", message: `Core Tools ${func.version} supports Go on Flex Consumption only; Elastic Premium and Dedicated need 4.16.0+.` });
        }
      }
      if (languageSpec) {
        const base = { name: languageSpec.name, command: lang?.command, version: lang?.version, required: true, min: languageSpec.min };
        if (!lang?.version) {
          tools.push({ ...base, status: "missing" });
          findings.push({ severity: "error", code: "LanguageMissing", message: `${languageSpec.name} is not on PATH.`, fix: installFix(languageSpec, platform) });
        } else if (compareVersions2(lang.version, languageSpec.min) < 0) {
          tools.push({ ...base, status: "outdated" });
          findings.push({ severity: "error", code: "LanguageVersionUnsupported", message: `${languageSpec.name} ${lang.version} is older than ${languageSpec.min}, the oldest version Azure Functions supports.`, fix: installFix(languageSpec, platform) });
        } else if (languageSpec.gaMax && compareVersions2(lang.version.split(".").slice(0, languageSpec.gaMax.split(".").length).join("."), languageSpec.gaMax) > 0 || languageSpec.isGa && !languageSpec.isGa(lang.version)) {
          tools.push({ ...base, status: "not-ga" });
          findings.push({ severity: "warning", code: "LanguageVersionNotGa", message: `${languageSpec.name} ${lang.version} is not generally available on Azure Functions; it may be preview or unsupported.`, fix: `Use ${languageSpec.gaMax ?? "a supported version"} unless the user opts into preview. Confirm with \`docs search "supported languages"\`.` });
        } else {
          tools.push({ ...base, status: "ok" });
        }
      }
      tools.push(az.version ? { name: AZURE_CLI.name, command: az.command, version: az.version, status: "ok", required: false } : { name: AZURE_CLI.name, status: "missing", required: false });
      tools.push(azd2.version ? { name: AZD.name, command: azd2.command, version: azd2.version, status: "ok", required: false } : { name: AZD.name, status: "missing", required: false });
      if (!az.version && !azd2.version) {
        findings.push({ severity: "warning", code: "NoAzureSignInTool", message: "Neither `az` nor `azd` is installed; Azure commands need one of them for sign-in.", fix: installFix(AZURE_CLI, platform) });
      } else if (!azd2.version) {
        findings.push({ severity: "info", code: "AzdMissing", message: "`azd` is needed only to provision infrastructure from a template (`azd provision`).", fix: installFix(AZD, platform) });
      }
      if (!account.signedIn) {
        findings.push({ severity: "warning", code: "NotSignedIn", message: "Not signed in to Azure; local development works, but Azure commands will fail.", fix: az.version ? "Run `az login`." : azd2.version ? "Run `azd auth login`." : "Install the Azure CLI, then run `az login`." });
      }
      if (!project.functionsProject) {
        findings.push({ severity: "info", code: "NotAFunctionsProject", message: `No host.json in ${dir}.`, fix: "To start a project, follow playbooks/create.md. Pass --lang to check a language toolchain now." });
      } else if (!language) {
        findings.push({ severity: "warning", code: "LanguageUnknown", message: "Could not tell the project language from local.settings.json or marker files.", fix: "Rerun with --lang <language>." });
      } else if (language === "custom") {
        findings.push({ severity: "info", code: "CustomHandler", message: "Custom handler project; check its build toolchain yourself (see host.json customHandler)." });
      }
      const ready = !findings.some((finding) => finding.severity === "error");
      const data = { ready, project: { ...project, language }, plan, tools, account };
      const missing = tools.filter((tool) => tool.required && tool.status !== "ok" && tool.status !== "not-ga").map((tool) => tool.name);
      if (!ready) {
        throw new ToolError(EXIT.precheck, `Environment is not ready: ${missing.join(", ") || "see findings"}.`, {
          data,
          findings,
          next: ["Show the user each failing tool and its install command; do not install software without approval. Rerun `env check` afterwards."]
        });
      }
      return {
        summary: `Environment ready${language ? ` for ${language}` : ""}; ${account.signedIn ? `signed in via ${account.via}` : "not signed in to Azure"}.`,
        data,
        findings
      };
    }
  }
];

// src/tools/app/commands/infra.ts
import { createHash as createHash4 } from "node:crypto";
import { existsSync as existsSync9, mkdirSync as mkdirSync3, readdirSync as readdirSync6, readFileSync as readFileSync9, statSync as statSync4, unlinkSync as unlinkSync2, writeFileSync as writeFileSync4 } from "node:fs";
import { basename, join as join12, relative as relative4, resolve as resolve5 } from "node:path";
var PREVIEW_TIMEOUT_MS = 6e5;
var ENV_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
var VALUE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
var SECRET_NAME2 = /SECRET|PASSWORD|TOKEN|KEY|CONNECTION/i;
var AZD_MANAGED = /* @__PURE__ */ new Set(["AZURE_ENV_NAME", "AZURE_LOCATION", "AZURE_SUBSCRIPTION_ID", "AZURE_PRINCIPAL_ID", "AZURE_PRINCIPAL_TYPE"]);
var KNOWN_DEFAULTS = { VNET_ENABLED: "false" };
var CHANGE = /^\s*(Create|Modify|Delete|Deploy|NoChange|Ignore|Skip|Unsupported)\s*:\s*(.+?)\s*:\s*(\S.*?)\s*$/;
var TAIL_LINES2 = 30;
var SUBSCRIPTIONS_API_VERSION = "2022-12-01";
function sha2562(text) {
  return createHash4("sha256").update(text).digest("hex");
}
function stateDir2(dir) {
  const state = join12(ensureStateDir(dir), "provision");
  mkdirSync3(state, { recursive: true });
  return state;
}
function tail2(result3) {
  return scrubText(`${result3.stdout}
${result3.stderr}`.split(/\r?\n/).filter((line) => line.trim()).slice(-TAIL_LINES2).join("\n"));
}
function projectDir2(args) {
  const dir = resolve5(stringFlag(args, "dir") ?? ".");
  if (!existsSync9(dir) || !statSync4(dir).isDirectory()) throw new ToolError(EXIT.usage, `--dir is not a folder: ${dir}`);
  if (!existsSync9(join12(dir, "azure.yaml"))) {
    throw new ToolError(EXIT.precheck, "The folder has no azure.yaml.", {
      findings: [{
        severity: "error",
        code: "NoAzdProject",
        message: "infra provision runs azd with the project azure.yaml and infra/ Bicep files.",
        fix: "For an existing project, run `templates get <id> --dir <project> --stage`, copy azure.yaml and infra/ from .azure-functions/templates/<id>/ into the project, set each service `project:` path, then plan again."
      }]
    });
  }
  const yaml = readFileSync9(join12(dir, "azure.yaml"), "utf-8");
  if (/^\s*provider:\s*["']?terraform/m.test(yaml) || existsSync9(join12(dir, "infra", "main.tf"))) {
    throw new ToolError(EXIT.unsupported, "Terraform infrastructure is not supported by infra provision.", {
      next: ["Follow `docs search terraform function app` and run Terraform yourself with the user's approval."]
    });
  }
  if (!existsSync9(join12(dir, "infra", "main.bicep"))) {
    throw new ToolError(EXIT.precheck, "The project has no infra/main.bicep.", {
      findings: [{ severity: "error", code: "NoBicep", message: "azd provisions the Bicep files under infra/.", fix: "Stage a template with `templates get <id> --stage` and copy its infra/ folder." }]
    });
  }
  return dir;
}
function filesFingerprint(dir) {
  const files = [join12(dir, "azure.yaml")];
  const walk2 = (folder) => {
    for (const name of readdirSync6(folder).sort()) {
      const path = join12(folder, name);
      if (statSync4(path).isDirectory()) walk2(path);
      else files.push(path);
    }
  };
  walk2(join12(dir, "infra"));
  const hash = createHash4("sha256");
  for (const file of files) hash.update(`${relative4(dir, file).replace(/\\/g, "/")}\0`).update(readFileSync9(file)).update("\0");
  return hash.digest("hex");
}
function fingerprintOf(files, environment, values) {
  const sorted = Object.keys(values).sort().map((name) => [name, values[name]]);
  return sha2562(JSON.stringify({ files, environment, values: sorted }));
}
function planIdOf2(fingerprint) {
  return sha2562(`provision
${fingerprint}`).slice(0, 16);
}
function parameterInputs(dir) {
  const path = join12(dir, "infra", "main.parameters.json");
  if (!existsSync9(path)) return [];
  let parsed;
  try {
    parsed = JSON.parse(readFileSync9(path, "utf-8"));
  } catch {
    throw new ToolError(EXIT.precheck, "infra/main.parameters.json is not valid JSON.");
  }
  const inputs = [];
  for (const [parameter, entry] of Object.entries(parsed.parameters ?? {})) {
    for (const match of JSON.stringify(entry?.value ?? "").matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?:=([^}]*))?\}/g)) {
      inputs.push({ name: match[1], parameter, fallback: match[2] });
    }
  }
  return inputs;
}
function bicepParams(dir) {
  const text = readFileSync9(join12(dir, "infra", "main.bicep"), "utf-8");
  const params = /* @__PURE__ */ new Map();
  let decorators = "";
  for (const line of text.split(/\r?\n/)) {
    const match = /^param\s+(\w+)\s+(\w+)(\s*=)?/.exec(line);
    if (match) {
      const allowed = /@allowed\(\[([\s\S]*?)\]\)/.exec(decorators);
      params.set(match[1], { type: match[2], hasDefault: Boolean(match[3]), allowed: allowed ? [...allowed[1].matchAll(/'([^']+)'/g)].map((item) => item[1]) : void 0 });
      decorators = "";
    } else if (/^\s*(@|[\]})'\w,]|$)/.test(line)) {
      decorators += `${line}
`;
    } else {
      decorators = "";
    }
  }
  return params;
}
function parseSets(args) {
  const sets = /* @__PURE__ */ new Map();
  for (const pair of listFlag(args, "set")) {
    const eq = pair.indexOf("=");
    const name = eq > 0 ? pair.slice(0, eq) : "";
    if (!VALUE_NAME.test(name)) throw new ToolError(EXIT.usage, `--set needs NAME=VALUE; got "${pair}".`);
    if (AZD_MANAGED.has(name)) throw new ToolError(EXIT.usage, `${name} is managed by azd; use --env, --location, or --subscription.`);
    sets.set(name, pair.slice(eq + 1));
  }
  return sets;
}
function displayValue(name, value) {
  return SECRET_NAME2.test(name) && value ? "<redacted>" : value;
}
async function azd(context, dir, args, timeoutMs = 6e4) {
  const result3 = await context.local.run("azd", args, { cwd: dir, timeoutMs, env: { ...context.local.env, AZD_SKIP_UPDATE_CHECK: "true" } });
  if (result3.notFound) {
    throw new ToolError(EXIT.precheck, "The Azure Developer CLI (azd) is not installed.", {
      findings: [{ severity: "error", code: "AzdMissing", message: "infra provision runs azd provision.", fix: "Run `env check` for the install command." }]
    });
  }
  return result3;
}
async function environmentValues(context, dir, environment) {
  if (!existsSync9(join12(dir, ".azure", environment, ".env"))) return void 0;
  const result3 = await azd(context, dir, ["env", "get-values", "-e", environment, "--output", "json"]);
  if (result3.code !== 0) throw new ToolError(EXIT.failed, `azd could not read environment ${environment}.`, { data: { output: tail2(result3) } });
  try {
    return JSON.parse(result3.stdout);
  } catch {
    throw new ToolError(EXIT.failed, `azd returned unreadable values for environment ${environment}.`);
  }
}
function defaultEnvironment(dir) {
  try {
    return JSON.parse(readFileSync9(join12(dir, ".azure", "config.json"), "utf-8")).defaultEnvironment;
  } catch {
    return void 0;
  }
}
async function azdDefault(context, dir, key) {
  const result3 = await azd(context, dir, ["config", "get", key]);
  const value = result3.code === 0 ? result3.stdout.trim().replace(/^"|"$/g, "") : "";
  return value && !value.startsWith("{") ? value : void 0;
}
async function subscriptionChoices(context) {
  const list = await tryRead(() => context.client.arm("GET", "/subscriptions", SUBSCRIPTIONS_API_VERSION));
  return (list?.value ?? []).filter((item) => item.state === "Enabled").map((item) => ({ id: item.subscriptionId, name: item.displayName }));
}
function parseChanges(output) {
  return output.split(/\r?\n/).map((line) => CHANGE.exec(line)).filter((match) => Boolean(match)).map((match) => ({ action: match[1], type: match[2], name: match[3] }));
}
function savePlan(dir, plan) {
  writeFileSync4(join12(stateDir2(dir), "plan.json"), `${JSON.stringify(plan, null, 2)}
`);
}
function loadPlan2(dir, planId) {
  const path = join12(stateDir2(dir), "plan.json");
  if (!existsSync9(path)) throw new ToolError(EXIT.precheck, "No saved provisioning plan was found (it is removed after use).", { next: ["Run `infra provision` without --plan to plan again."] });
  const plan = JSON.parse(readFileSync9(path, "utf-8"));
  if (plan.planId !== planId) {
    throw new ToolError(EXIT.precheck, "The plan id does not match the saved plan.", {
      findings: [{ severity: "error", code: "PlanMismatch", message: `Saved plan is ${plan.planId}; --plan was ${planId}.`, fix: "Plan again and get approval for the new plan." }]
    });
  }
  return plan;
}
async function planProvision(args, context) {
  const dir = projectDir2(args);
  const sets = parseSets(args);
  const requestedEnv = stringFlag(args, "env");
  if (requestedEnv !== void 0 && !ENV_NAME.test(requestedEnv)) throw new ToolError(EXIT.usage, "--env may contain only letters, digits, and hyphens (64 characters at most).");
  validateScope({ subscription: stringFlag(args, "subscription") });
  const login = await azd(context, dir, ["auth", "login", "--check-status"]);
  if (login.code !== 0) {
    throw new ToolError(EXIT.precheck, "azd is not signed in.", {
      findings: [{ severity: "error", code: "AzdSignedOut", message: tail2(login), fix: "Ask the user to run `azd auth login`, then plan again." }]
    });
  }
  const findings = [];
  const needed = [];
  const environment = requestedEnv ?? defaultEnvironment(dir);
  const existing = environment ? await environmentValues(context, dir, environment) : void 0;
  if (!environment) {
    needed.push({ name: "environment", option: "--env", reason: "No azd environment exists yet.", suggested: `${basename(dir).toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+/, "").slice(0, 50) || "func"}-dev` });
  }
  const pick = (name, option, requested, current) => {
    if (requested && current && requested.toLowerCase() !== current.toLowerCase()) {
      throw new ToolError(EXIT.precheck, `Environment ${environment} already targets ${name} ${current}.`, {
        findings: [{ severity: "error", code: "EnvironmentTargetMismatch", message: `${option} ${requested} differs from the environment value ${current}.`, fix: `Drop ${option}, or plan a new environment with --env <name>.` }]
      });
    }
    return requested ?? current;
  };
  let subscriptionId = pick("subscription", "--subscription", stringFlag(args, "subscription"), existing?.AZURE_SUBSCRIPTION_ID) ?? await azdDefault(context, dir, "defaults.subscription");
  if (!subscriptionId) {
    const choices = await subscriptionChoices(context);
    if (choices.length === 1) subscriptionId = choices[0].id;
    else needed.push({ name: "subscription", option: "--subscription", reason: "No subscription is set in the environment or the azd defaults.", allowed: choices.slice(0, 20).map((item) => `${item.id} (${item.name})`) });
  }
  const params = bicepParams(dir);
  const allowedLocations = params.get("location")?.allowed;
  const location = pick("location", "--location", stringFlag(args, "location"), existing?.AZURE_LOCATION) ?? await azdDefault(context, dir, "defaults.location");
  if (!location) needed.push({ name: "location", option: "--location", reason: "No location is set in the environment or the azd defaults.", allowed: allowedLocations });
  else if (allowedLocations && !allowedLocations.includes(location)) {
    throw new ToolError(EXIT.precheck, `The template does not allow location ${location}.`, {
      findings: [{ severity: "error", code: "LocationNotAllowed", message: `Allowed: ${allowedLocations.join(", ")}.`, fix: "Plan again with an allowed --location." }]
    });
  }
  const values = [];
  const seen = /* @__PURE__ */ new Set();
  const inputs = parameterInputs(dir);
  for (const input of inputs) {
    if (AZD_MANAGED.has(input.name) || seen.has(input.name)) continue;
    seen.add(input.name);
    const param = params.get(input.parameter);
    const set = sets.get(input.name);
    const current = existing?.[input.name];
    if (set !== void 0) values.push({ name: input.name, value: set, source: "option" });
    else if (current !== void 0) values.push({ name: input.name, value: current, source: "environment" });
    else if (input.fallback !== void 0 || param?.hasDefault) continue;
    else if (KNOWN_DEFAULTS[input.name] !== void 0) values.push({ name: input.name, value: KNOWN_DEFAULTS[input.name], source: "known default" });
    else needed.push({ name: input.name, option: `--set ${input.name}=<value>`, reason: `Template parameter ${input.parameter}${param ? ` (${param.type})` : ""} has no default.`, allowed: param?.allowed ?? (param?.type === "bool" ? ["true", "false"] : void 0) });
  }
  for (const [name, value] of sets) if (!seen.has(name)) values.push({ name, value, source: "option" });
  for (const value of values) {
    if (params.get(inputs.find((input) => input.name === value.name)?.parameter ?? "")?.type === "bool" && !/^(true|false)$/i.test(value.value)) {
      throw new ToolError(EXIT.usage, `${value.name} must be true or false.`);
    }
  }
  if (needed.length || !environment || !subscriptionId || !location) {
    throw new ToolError(EXIT.usage, `Missing ${needed.length} provisioning input(s): ${needed.map((item) => item.name).join(", ")}.`, {
      data: { inputsNeeded: needed },
      next: ["Ask the user for each input (show suggested and allowed values), then plan again with the listed options."]
    });
  }
  if (!existing) {
    const created = await azd(context, dir, ["env", "new", environment, "--subscription", subscriptionId, "--location", location, "--no-prompt"]);
    if (created.code !== 0) throw new ToolError(EXIT.failed, `azd could not create environment ${environment}.`, { data: { output: tail2(created) } });
  }
  for (const value of values) {
    if (existing?.[value.name] === value.value) continue;
    const set = await azd(context, dir, ["env", "set", value.name, value.value, "-e", environment]);
    if (set.code !== 0) throw new ToolError(EXIT.failed, `azd could not set ${value.name}.`, { data: { output: tail2(set) } });
  }
  const preview = await azd(context, dir, ["provision", "--preview", "--no-prompt", "-e", environment], PREVIEW_TIMEOUT_MS);
  if (preview.code !== 0) {
    throw new ToolError(EXIT.azure, preview.timedOut ? "azd provision --preview timed out." : "azd provision --preview failed.", {
      data: { output: tail2(preview) },
      next: ["Read data.output. Fix the template inputs or permissions, then plan again. Nothing was changed in Azure."]
    });
  }
  const changes = parseChanges(preview.stdout);
  if (!changes.length) findings.push({ severity: "warning", code: "PreviewUnparsed", message: "No resource changes were found in the azd preview output; show data.previewOutput to the user." });
  const finalValues = await environmentValues(context, dir, environment) ?? {};
  const fingerprint = fingerprintOf(filesFingerprint(dir), environment, finalValues);
  const planId = planIdOf2(fingerprint);
  const resourceGroups = changes.filter((change) => /resource group/i.test(change.type)).map((change) => change.name);
  savePlan(dir, { planId, environment, subscriptionId, location, fingerprint, resourceGroups });
  const destructive = changes.some((change) => change.action === "Delete" || change.action === "Modify");
  const risk = destructive ? "R2" : "R1";
  const counts3 = changes.reduce((all, change) => ({ ...all, [change.action]: (all[change.action] ?? 0) + 1 }), {});
  throw new ToolError(EXIT.approval, `${risk} change needs approval: provision environment ${environment} (${Object.entries(counts3).map(([action, count]) => `${count} ${action}`).join(", ") || "see preview"}).`, {
    data: {
      planId,
      risk,
      environment,
      environmentExisted: Boolean(existing),
      subscriptionId,
      location,
      impact: destructive ? "Changes or deletes existing Azure resources." : "Creates Azure resources that are billed until deleted.",
      values: values.map((value) => ({ ...value, value: displayValue(value.name, value.value) })),
      changes,
      ...changes.length ? {} : { previewOutput: scrubText(preview.stdout).slice(-4e3) },
      rollback: destructive ? "Modified resources keep no backup; redeploy the previous template to restore settings. Deleted resources cannot be restored." : `Delete the created resource group${resourceGroups.length > 1 ? "s" : ""} (${resourceGroups.join(", ") || "see changes"}) to remove everything.`
    },
    findings,
    next: [`Show the changes and values to the user. After they approve, run \`infra provision --dir ${dir} --plan ${planId} --approve\`.`]
  });
}
async function applyProvision(args, context, planId) {
  const dir = projectDir2(args);
  const plan = loadPlan2(dir, planId);
  const requestedEnv = stringFlag(args, "env");
  if (requestedEnv && requestedEnv !== plan.environment) throw new ToolError(EXIT.precheck, `The plan is for environment ${plan.environment}, not ${requestedEnv}.`);
  const values = await environmentValues(context, dir, plan.environment);
  if (!values || fingerprintOf(filesFingerprint(dir), plan.environment, values) !== plan.fingerprint) {
    throw new ToolError(EXIT.precheck, "The infra files or environment values changed after the plan.", {
      findings: [{ severity: "error", code: "PlanMismatch", message: "azure.yaml, infra/, or the azd environment differ from what was approved.", fix: "Plan again and get approval for the new plan." }]
    });
  }
  unlinkSync2(join12(stateDir2(dir), "plan.json"));
  const waitSeconds = intFlag(args, "wait", 1800, 3600);
  const started = Date.now();
  const result3 = await azd(context, dir, ["provision", "--no-prompt", "-e", plan.environment], waitSeconds * 1e3);
  const seconds = Math.round((Date.now() - started) / 1e3);
  if (result3.code !== 0) {
    throw new ToolError(result3.timedOut ? EXIT.failed : EXIT.azure, result3.timedOut ? `azd provision did not finish in ${waitSeconds}s.` : "azd provision failed.", {
      data: { environment: plan.environment, seconds, output: tail2(result3) },
      findings: [{ severity: "error", code: result3.timedOut ? "ProvisionStillRunning" : "ProvisionFailed", message: "Some resources may already exist.", fix: "Read data.output, fix the cause, then plan again. ARM deployments are idempotent, so a new approved plan converges the resources." }],
      next: ["Plan again with `infra provision --dir <dir>` and show the new preview before any retry."]
    });
  }
  const after = await environmentValues(context, dir, plan.environment) ?? {};
  const groups = [...new Set([after.AZURE_RESOURCE_GROUP, ...plan.resourceGroups].filter((name) => Boolean(name)))];
  const apps = [];
  for (const group of groups) {
    const list = await tryRead(() => context.client.arm("GET", `/subscriptions/${plan.subscriptionId}/resourceGroups/${group}/providers/Microsoft.Web/sites`, WEB_API_VERSION));
    apps.push(...(list?.value ?? []).filter((site) => site.kind?.includes("functionapp")));
  }
  const findings = [];
  if (!apps.length) findings.push({ severity: "warning", code: "NoFunctionAppFound", message: `No Function App was found in ${groups.join(", ") || "the provisioned resource groups"}.`, fix: "Run `app find` to locate it." });
  return {
    summary: `Provisioned environment ${plan.environment} in ${seconds}s; ${apps.length} Function App(s) found.`,
    data: {
      environment: plan.environment,
      seconds,
      resourceGroups: groups,
      apps: apps.map((app) => ({ name: app.name, id: app.id, defaultHostName: app.properties?.defaultHostName, state: app.properties?.state })),
      outputs: Object.fromEntries(Object.entries(after).filter(([name]) => !AZD_MANAGED.has(name)).map(([name, value]) => [name, displayValue(name, value)]))
    },
    findings,
    next: apps.length ? apps.map((app) => `Deploy code: \`deploy code --app ${app.id} --dir ${dir}\` (plan first, then approval).`) : []
  };
}
var infraCommands = [
  {
    name: "infra provision",
    usage: "infra provision [--dir <path>] [--env <name>] [--location <region>] [--subscription <id>] [--set NAME=VALUE]... [--plan <planId> --approve] [--wait 1800]",
    description: "Provision the azure.yaml + infra/ Bicep project with azd: preview the changes (exit 5), then provision after approval and list the new Function Apps",
    details: [
      "Plan: resolves the azd environment, subscription, location, and every template input without a default (missing ones exit 2 with data.inputsNeeded), writes them to the local azd environment, runs `azd provision --preview`, and stops with data.changes.",
      "Apply: refuses the plan when azure.yaml, infra/, or the environment values changed (exit 6 PlanMismatch), runs `azd provision` once, and lists the Function Apps in the provisioned resource groups.",
      "Code is deployed separately with `deploy code`. Terraform projects exit 3."
    ],
    handler: async (args, context) => {
      const planId = stringFlag(args, "plan");
      const approve = boolFlag(args, "approve");
      if (approve !== Boolean(planId)) throw new ToolError(EXIT.usage, "Use --plan <planId> together with --approve.");
      if (!planId) return planProvision(args, context);
      return applyProvision(args, context, planId);
    }
  }
];

// src/tools/app/commands/invoke.ts
var BODY_LIMIT2 = 4e3;
var SAFE_METHODS = /* @__PURE__ */ new Set(["GET", "HEAD", "OPTIONS"]);
function readFunction(client, app, fn) {
  return client.arm("GET", `${app.id}/functions/${encodeURIComponent(fn)}`, WEB_API_VERSION);
}
function triggerOf2(fn) {
  const bindings = fn.properties.config?.bindings ?? [];
  return bindings.find((binding) => binding.type?.toLowerCase().endsWith("trigger")) ?? bindings.find((binding) => binding.direction === "in");
}
function splitPair(raw, separator, flag) {
  const index = raw.indexOf(separator);
  if (index <= 0) throw new ToolError(EXIT.usage, `--${flag} must look like name${separator}value, got "${raw}".`);
  return [raw.slice(0, index).trim(), raw.slice(index + 1).trim()];
}
function buildUrl(template, request2) {
  const url = new URL(template);
  if (request2.path !== void 0) url.pathname = request2.path.startsWith("/") ? request2.path : `/${request2.path}`;
  if (/[{}]|%7B|%7D/i.test(url.pathname)) {
    throw new ToolError(EXIT.usage, `The route has parameters (${decodeURIComponent(url.pathname)}). Pass the concrete path with --path, for example --path /api/items/42.`);
  }
  for (const pair of request2.query ?? []) {
    const [name, value] = splitPair(pair, "=", "query");
    url.searchParams.append(name, value);
  }
  return url;
}
function parseResponseBody(text, secrets) {
  let clean = text;
  for (const secret of secrets) clean = clean.split(secret).join("<redacted>");
  clean = scrubText(clean);
  if (clean.length === 0) return void 0;
  try {
    const parsed = JSON.parse(clean);
    if (clean.length <= BODY_LIMIT2) return parsed;
  } catch {
  }
  return clean.length > BODY_LIMIT2 ? `${clean.slice(0, BODY_LIMIT2)}\u2026 (${clean.length} chars, truncated)` : clean;
}
async function send(fetch2, now, method, url, headers, body, secrets) {
  const started = now().getTime();
  let response;
  try {
    response = await fetch2(url, { method, headers, body });
  } catch (error) {
    throw new ToolError(EXIT.azure, `Request to ${new URL(url).host} failed: ${scrubText(String(error))}`, {
      next: ["Check that the app is running (`host status`) and reachable from this machine (private endpoints or access restrictions block it)."]
    });
  }
  const text = await response.text();
  return { status: response.status, elapsedMs: Math.max(0, now().getTime() - started), body: parseResponseBody(text, secrets) };
}
async function functionKey(client, app, fn, authLevel) {
  if (authLevel === "anonymous") return void 0;
  if (authLevel === "function") {
    const keys = await client.arm("POST", `${app.id}/functions/${encodeURIComponent(fn)}/listkeys`, WEB_API_VERSION, { idempotent: true });
    const key = keys?.default ?? Object.values(keys ?? {})[0];
    if (key) return key;
  }
  return masterKey(client, app);
}
async function masterKey(client, app) {
  const keys = await client.arm("POST", `${app.id}/host/default/listkeys`, WEB_API_VERSION, { idempotent: true });
  if (!keys.masterKey) throw new ToolError(EXIT.azure, `${app.label}: no master key was returned.`, { next: [`Run \`keys list ${app.ref}\` to inspect the host keys.`] });
  return keys.masterKey;
}
function statusFindings(status, keyUsed, app) {
  if (status === 401 || status === 403) {
    return [{
      severity: "error",
      code: keyUsed ? "KeyRejected" : "AccessDenied",
      message: keyUsed ? `The runtime rejected the key returned by ARM (${status}). After a swap or deployment the host key store can be out of sync with ARM; a restart does not fix it.` : `The function returned ${status} without a key (authentication or access restrictions in front of the app).`,
      fix: keyUsed ? `Sync triggers once (R1): \`rest POST ${app.id}/syncfunctiontriggers --approve\`, wait 20 seconds, and call again. If it persists: \`host status ${app.ref}\` and \`settings list ${app.ref}\` (AzureWebJobsSecretStorageType, AzureWebJobsStorage). Never print key values while investigating.` : "Check App Service authentication and access restrictions with `rest get` on config/authsettingsV2 and config/web."
    }];
  }
  if (status === 404) return [{ severity: "warning", code: "RouteNotFound", message: "The function URL returned 404.", fix: `Check \`functions list ${app.ref}\` for the route and whether the latest deployment is active.` }];
  if (status >= 500) return [{ severity: "error", code: "FunctionFailed", message: `The function returned ${status}.`, fix: `Run \`logs query ${app.ref} --preset errors --since 30m\`.` }];
  return [];
}
async function invokeFunction(context, app, fn, request2, known) {
  const envelope = known ?? await readFunction(context.client, app, fn);
  const trigger = triggerOf2(envelope);
  const triggerType = trigger?.type ?? "unknown";
  const findings = [];
  if (envelope.properties.isDisabled) findings.push({ severity: "warning", code: "FunctionDisabled", message: `${fn} is disabled; the call is expected to fail.`, fix: `Check AzureWebJobs.${fn}.Disabled in \`settings list\`.` });
  if (triggerType.toLowerCase() === "httptrigger") {
    const template = envelope.properties.invoke_url_template;
    if (!template) throw new ToolError(EXIT.azure, `${fn} has no invoke URL; the host may not have indexed it yet.`, { next: [`Run \`functions list ${app.ref}\` and \`host status ${app.ref}\`.`] });
    const authLevel = (trigger?.authLevel ?? "function").toLowerCase();
    const url2 = buildUrl(template, request2).toString();
    const method = (request2.method ?? trigger?.methods?.[0] ?? "GET").toUpperCase();
    const key2 = await functionKey(context.client, app, fn, authLevel);
    const headers = { Accept: "application/json, text/plain, */*" };
    for (const raw of request2.headers ?? []) {
      const [name, value] = splitPair(raw, ":", "header");
      headers[name] = value;
    }
    if (request2.body !== void 0 && !Object.keys(headers).some((name) => name.toLowerCase() === "content-type")) headers["Content-Type"] = "application/json";
    if (key2) headers["x-functions-key"] = key2;
    const response2 = await send(context.fetch, context.now, method, url2, headers, request2.body, key2 ? [key2] : []);
    findings.push(...statusFindings(response2.status, Boolean(key2), app));
    return { result: { function: fn, trigger: triggerType, method, url: url2, authLevel, ...response2 }, findings };
  }
  const site = await context.client.arm("GET", app.id, WEB_API_VERSION);
  const host = site.properties.defaultHostName;
  if (!host) throw new ToolError(EXIT.azure, `${app.label} has no default host name.`);
  const key = await masterKey(context.client, app);
  const url = `https://${host}/admin/functions/${encodeURIComponent(fn)}`;
  const body = JSON.stringify({ input: request2.body ?? "" });
  const response = await send(context.fetch, context.now, "POST", url, { "Content-Type": "application/json", "x-functions-key": key }, body, [key]);
  if (response.status !== 202) findings.push(...statusFindings(response.status, true, app));
  return { result: { function: fn, trigger: triggerType, method: "POST", url, status: response.status, elapsedMs: response.elapsedMs, body: response.body }, findings };
}
var invokeCommands = [
  {
    name: "functions invoke",
    usage: 'functions invoke --app <name|id> [--slot <s>] --function <name> [--method GET] [--path /api/x/1] [--query k=v]... [--header "Name: value"]... [--body <json> | --body-file <path|->] [--approve]',
    description: "Call one function once and return the status, time, and response body. Keys are fetched through ARM and never printed.",
    details: [
      "HTTP triggers: uses the function URL; adds the function key (authLevel function) or master key (admin). Anonymous functions get no key. GET/HEAD/OPTIONS run directly; other methods need --approve (R1).",
      "Routes with parameters need --path. --query and --header can repeat.",
      "Other triggers (timer, queue, ...): POST /admin/functions/<name> with the master key; --body becomes the input string. Needs --approve (it runs the function once). Expect 202; check results with `logs query`.",
      "401 with a key usually means the host key store is out of sync after a swap or deployment \u2014 see the KeyRejected finding (sync triggers, not restart)."
    ],
    handler: async (args, context) => {
      const app = await appTarget(context.client, args);
      const fn = requireFlag(args, "function", "Pass the function name from `functions list`.");
      const bodyFile = stringFlag(args, "body-file");
      const inline = stringFlag(args, "body");
      if (bodyFile !== void 0 && inline !== void 0) throw new ToolError(EXIT.usage, "Pass only one of --body and --body-file.");
      const body = bodyFile !== void 0 ? await context.readInput(bodyFile) : inline;
      const request2 = { method: stringFlag(args, "method"), path: stringFlag(args, "path"), query: listFlag(args, "query"), headers: listFlag(args, "header"), body };
      const preview = await readFunction(context.client, app, fn);
      const trigger = triggerOf2(preview);
      const isHttp = trigger?.type?.toLowerCase() === "httptrigger";
      const method = (request2.method ?? trigger?.methods?.[0] ?? "GET").toUpperCase();
      if (isHttp && !SAFE_METHODS.has(method)) {
        requireApproval(args, `functions invoke ${app.ref} --function ${fn} --method ${method}`, {
          risk: "R1",
          impact: `Send ${method} to ${fn} on ${app.label} once. The function runs for real with this body.`,
          steps: [{ action: "call function", method, url: preview.properties.invoke_url_template ?? fn }],
          rollback: "None; undo any side effects of the function yourself."
        });
      }
      if (!isHttp) {
        requireApproval(args, `functions invoke ${app.ref} --function ${fn}`, {
          risk: "R1",
          impact: `Run ${fn} (${triggerOf2(preview)?.type ?? "unknown trigger"}) once on ${app.label} through the admin endpoint. Its side effects happen for real.`,
          steps: [{ action: "run function", method: "POST", url: `https://<host>/admin/functions/${fn}` }],
          rollback: "None; undo any side effects of the function yourself."
        });
      }
      const { result: result3, findings } = await invokeFunction(context, app, fn, request2, preview);
      const ok = result3.status >= 200 && result3.status < 300;
      return {
        summary: `${app.label}/${fn}: ${result3.method} \u2192 ${result3.status} in ${result3.elapsedMs} ms${ok ? "" : " (see findings)"}.`,
        data: result3,
        findings,
        next: ok && result3.status === 202 ? [`Check the run with \`logs query ${app.ref} --preset traces --since 15m\`.`] : void 0
      };
    }
  }
];

// src/tools/app/commands/logstream.ts
var MAX_SECONDS = 120;
var MAX_CHARS = 2e5;
var MAX_LINES = 200;
var LINE_LIMIT = 1e3;
var INVOKE_DELAY_MS = 2e3;
var SENTINEL_PATH = "/api/vfs/LogFiles/Application/Functions/Host/debug_sentinel";
var SENTINEL_TEXT = "This is a system managed marker file used to control runtime debug mode behavior.";
var BANNER = /connected to log-streaming service|No new trace in the past/i;
function logLines(text) {
  const seen = /* @__PURE__ */ new Set();
  const lines = [];
  const segments = text.split("\n");
  const partial = text.endsWith("\n") ? void 0 : segments.pop()?.trim();
  for (const raw of segments) {
    const line = raw.trim();
    if (!line || BANNER.test(line) || seen.has(line)) continue;
    seen.add(line);
  }
  if (partial && !BANNER.test(partial) && ![...seen].some((line) => line.startsWith(partial))) seen.add(partial);
  for (const line of seen) {
    const scrubbed = scrubText(line);
    lines.push(scrubbed.length > LINE_LIMIT ? `${scrubbed.slice(0, LINE_LIMIT)}...` : scrubbed);
  }
  return { lines: lines.slice(-MAX_LINES), total: lines.length };
}
var logStreamCommands = [
  {
    name: "logs tail",
    usage: "logs tail --app <name|id> [--slot <s>] [--seconds 30] [--invoke <function>] [--approve]",
    description: "Watch the live log stream for a bounded time (no portal needed), with the current instance list. --invoke calls a function once while watching.",
    details: [
      "Windows: streams existing Functions file logs over Kudu without changing the app. With --invoke, it also tries to enable file logging for 15 minutes by writing a debug marker.",
      "Linux (Premium/Dedicated): streams the container log over Kudu; no debug mode is needed.",
      "Flex Consumption and Container Apps have no Kudu log stream: use `logs query` (Application Insights, 1-5 minute delay).",
      "--seconds 1-120 (default 30). Returns up to 200 de-duplicated, redacted lines; the connection banner is dropped.",
      "--invoke <function>: calls the function about 2 s after the stream opens (HTTP GET runs directly; other triggers need --approve) and returns its status with the lines.",
      "Output: data.lines, data.instances {count, names}, data.invoke, data.debugMode, data.ended (timeout | limit | closed)."
    ],
    handler: async (args, context) => {
      const { client, sleep } = context;
      const seconds = intFlag(args, "seconds", 30, MAX_SECONDS);
      const app = await appTarget(client, args);
      const fnName = stringFlag(args, "invoke");
      const site = await client.arm("GET", app.id, WEB_API_VERSION);
      const plan = detectPlan(site);
      const host = scmHost(site);
      if (plan === "FlexConsumption" || plan === "ContainerApps" || !host) {
        throw new ToolError(EXIT.unsupported, `${app.label} has no Kudu log stream (${plan === "Dedicated" ? "no SCM endpoint" : plan}).`, {
          next: [`Use \`logs query ${app.ref} --preset traces --since 15m\` (Application Insights; new events take 1-5 minutes to appear).`]
        });
      }
      const preview = fnName ? await readFunction(client, app, fnName) : void 0;
      if (fnName && preview) {
        const trigger = triggerOf2(preview);
        const method = (trigger?.methods?.[0] ?? "GET").toUpperCase();
        if (trigger?.type?.toLowerCase() !== "httptrigger" || method !== "GET") {
          requireApproval(args, `logs tail ${app.ref} --invoke ${fnName}`, {
            risk: "R1",
            impact: `Run ${fnName} (${trigger?.type ?? "unknown trigger"}) once on ${app.label} while watching the log stream. Its side effects happen for real.`,
            steps: [{ action: "run function", method: trigger?.type?.toLowerCase() === "httptrigger" ? method : "POST", url: preview.properties.invoke_url_template ?? `https://<host>/admin/functions/${fnName}` }],
            rollback: "None; undo any side effects of the function yourself."
          });
        }
      }
      const findings = [];
      const linux = (site.kind ?? "").toLowerCase().includes("linux");
      let debugMode = linux ? "not needed (Linux container log)" : "not changed (read-only)";
      if (!linux && fnName) {
        try {
          await client.send("PUT", `https://${host}${SENTINEL_PATH}`, SCM_RESOURCE, { rawBody: SENTINEL_TEXT, headers: { "If-Match": "*" } });
          debugMode = "on for 15 min (function logs are written to files)";
        } catch (error) {
          debugMode = "could not be turned on";
          findings.push({ severity: "warning", code: "DebugModeNotSet", message: `Could not write the debug marker, so function logs may not appear: ${error instanceof Error ? error.message : String(error)}`, fix: "Check that you can write to the app (Website Contributor) and that SCM basic or Entra access is allowed." });
        }
      }
      const instances = await tryRead(() => client.arm("GET", `${app.id}/instances`, WEB_API_VERSION));
      const path = linux ? "/api/logstream" : "/api/logstream/application/functions";
      let invoking;
      const streamed = await client.stream(`https://${host}${path}`, SCM_RESOURCE, seconds * 1e3, MAX_CHARS, () => {
        if (!fnName) return;
        invoking = sleep(INVOKE_DELAY_MS).then(() => invokeFunction(context, app, fnName, { method: "GET" }, preview)).catch((error) => ({ findings: [{ severity: "error", code: "InvokeFailed", message: `Calling ${fnName} failed: ${error instanceof Error ? scrubText(error.message) : String(error)}`, fix: `Retry with \`functions invoke ${app.ref} --function ${fnName}\` for details.` }] }));
      });
      const invoked = invoking ? await invoking : void 0;
      if (invoked) findings.push(...invoked.findings);
      const { lines, total } = logLines(streamed.text);
      if (lines.length === 0) {
        findings.push({
          severity: "info",
          code: "NoLogLines",
          message: `No log lines in ${seconds}s. The stream only shows new events.${!linux && !fnName ? " Windows shows only events already being written to files." : ""}`,
          fix: `Trigger the function while watching (\`--invoke <function>\`), widen --seconds, or read recent history with \`logs query ${app.ref} --preset traces --since 30m\`.`
        });
      }
      const instanceNames = instances?.value.map((instance) => instance.name);
      const invokeSummary = invoked?.result ? ` ${fnName} \u2192 ${invoked.result.status}.` : "";
      return {
        summary: `${lines.length} log line(s) from ${app.label} in ${seconds}s; ${instanceNames ? `${instanceNames.length} instance(s)` : "instances unknown"}.${invokeSummary}`,
        data: {
          seconds,
          stream: `https://${host}${path}`,
          debugMode,
          ended: streamed.ended,
          instances: instanceNames ? { count: instanceNames.length, names: instanceNames } : void 0,
          invoke: invoked?.result,
          lines,
          truncatedLines: total > lines.length ? total - lines.length : void 0
        },
        findings
      };
    }
  }
];

// src/tools/app/commands/migrate.ts
import { statSync as statSync5 } from "node:fs";
import { resolve as resolve6 } from "node:path";
var usage = "migrate scan --dir <folder>";
var migrateCommands = [{
  name: "migrate scan",
  usage,
  description: "Inventory local C# Functions projects for migration to the isolated worker model. Read-only and offline.",
  details: [
    "Returns project roles and package actions, code counts with up to 10 file and line samples per category, local worker runtime settings, and a checklist for in-process apps.",
    "Static scan only: review MSBuild imports, shared or excluded files, aliases, and binding-specific changes before editing. Files over 512 KiB are skipped and reported.",
    "Exit 3 means no .csproj was found. Other C# projects and extensions.csproj are reported but do not produce migration checklists."
  ],
  handler: async (args) => {
    if (args.positionals.length) throw new ToolError(EXIT.usage, `Unexpected positional arguments. Usage: ${usage}`);
    const root = resolve6(requireFlag(args, "dir", `Usage: ${usage}`));
    if (!statSync5(root, { throwIfNoEntry: false })?.isDirectory()) {
      throw new ToolError(EXIT.usage, `--dir must point to an existing folder. Usage: ${usage}`);
    }
    const data = scanMigration(root);
    if (!data.projects.length) throw new ToolError(EXIT.unsupported, "No C# project (.csproj) found under --dir. Pass the app folder or its parent.");
    const apps = data.projects.filter((project) => project.model === "in-process").length;
    return { summary: `Scanned ${data.projects.length} C# project(s). Found ${apps} in-process Functions app(s).`, data };
  }
}];

// src/tools/app/commands/network-inspect.ts
var PRIVATE_DNS_API_VERSION = "2024-06-01";
var STORAGE_API_VERSION = "2023-05-01";
var VAULT_API_VERSION = "2023-07-01";
function unique(values) {
  return [...new Map(values.flatMap((value) => value ? [[value.toLowerCase(), value]] : [])).values()];
}
function has(values, value) {
  return value !== void 0 && values.some((item) => item.toLowerCase() === value.toLowerCase());
}
function hostname(value) {
  if (!value) return void 0;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.hostname.toLowerCase() : void 0;
  } catch {
    return void 0;
  }
}
function storageUriAccount(value) {
  return /^([a-z0-9]{3,24})\.(?:blob|queue|table|file|dfs)\.(?:privatelink\.)?core\.(?:windows\.net|usgovcloudapi\.net|chinacloudapi\.cn)$/.exec(hostname(value) ?? "")?.[1];
}
function storageConnectionAccount(value) {
  const account = connectionStorageAccount(value ?? "")?.toLowerCase();
  return validStorageAccount(account) ? account : void 0;
}
function vaultReference(value) {
  const reference = /^@Microsoft\.KeyVault\(([^)]+)\)$/i.exec(value.trim())?.[1];
  if (!reference) return void 0;
  const fields = new Map(reference.split(";").map((field) => {
    const [key, val] = field.split("=", 2);
    return [key.trim().toLowerCase(), val?.trim()];
  }));
  const name = fields.get("vaultname")?.toLowerCase() ?? /^([a-z][a-z0-9-]{2,23})\.vault\.(?:azure\.net|usgovcloudapi\.net|azure\.cn)$/.exec(hostname(fields.get("secreturi")) ?? "")?.[1];
  return name && /^[a-z][a-z0-9-]{2,23}$/.test(name) ? name : void 0;
}
function dependencies(settings, deploymentUri) {
  const dependencies2 = /* @__PURE__ */ new Map();
  const add = (kind, name, role, group) => {
    if (!name) return;
    const key = `${kind}:${name}`;
    const dependency = dependencies2.get(key) ?? { kind, name, requirements: [] };
    if (!dependency.requirements.some((r) => r.role === role && r.group === group)) dependency.requirements.push({ role, group });
    dependencies2.set(key, dependency);
  };
  const declared = settings.AzureWebJobsStorage__accountName?.trim().toLowerCase();
  const host = storageConnectionAccount(settings.AzureWebJobsStorage) ?? (validStorageAccount(declared) ? declared : storageUriAccount(settings.AzureWebJobsStorage__serviceUri));
  add("storage", host, "host", "blob");
  for (const service of ["blob", "queue", "table"]) {
    const fromUri = storageUriAccount(settings[`AzureWebJobsStorage__${service}ServiceUri`]);
    add("storage", fromUri, "host", service);
  }
  add("storage", storageConnectionAccount(settings.WEBSITE_CONTENTAZUREFILECONNECTIONSTRING), "content", "file");
  add("storage", storageUriAccount(deploymentUri), "deployment", "blob");
  for (const value of Object.values(settings)) add("keyvault", vaultReference(value), "keyvault-reference", "vault");
  return [...dependencies2.values()];
}
async function readIntegration(client, appId, site, apiVersion) {
  let subnetId = site.properties.virtualNetworkSubnetId;
  if (subnetId === void 0) {
    try {
      const swift = await client.arm("GET", `${appId}/networkConfig/virtualNetwork`, WEB_API_VERSION);
      subnetId = swift.properties?.subnetResourceId;
    } catch (error) {
      if (!(error instanceof AzureError) || error.httpStatus !== 404) throw error;
    }
  }
  if (!subnetId) return null;
  const vnetId = subnetId.replace(/\/subnets\/[^/]+$/i, "");
  const [subnet, vnet] = await Promise.all([
    client.arm("GET", subnetId, apiVersion),
    client.arm("GET", vnetId, apiVersion)
  ]);
  const p = subnet.properties;
  return {
    subnetId,
    vnetId,
    addressPrefixes: unique([p?.addressPrefix, ...p?.addressPrefixes ?? []]),
    delegations: unique((p?.delegations ?? []).map((item) => item.properties?.serviceName)),
    networkSecurityGroupId: p?.networkSecurityGroup?.id,
    routeTableId: p?.routeTable?.id,
    natGatewayId: p?.natGateway?.id,
    serviceEndpoints: unique((p?.serviceEndpoints ?? []).map((item) => item.service)),
    dnsServers: vnet.properties?.dhcpOptions?.dnsServers ?? [],
    peeredVnets: unique((vnet.properties?.virtualNetworkPeerings ?? []).flatMap((peer) => peer.properties?.peeringState === "Connected" ? [peer.properties.remoteVirtualNetwork?.id] : []))
  };
}
function accessRestrictions({ properties: p }) {
  const project = (rules) => (rules ?? []).map((rule) => ({
    name: rule.name,
    priority: rule.priority,
    action: rule.action,
    ipAddress: rule.ipAddress,
    tag: rule.tag,
    vnetSubnetResourceId: rule.vnetSubnetResourceId
  }));
  return {
    site: project(p.ipSecurityRestrictions),
    siteDefaultAction: p.ipSecurityRestrictionsDefaultAction,
    scm: project(p.scmIpSecurityRestrictions),
    scmDefaultAction: p.scmIpSecurityRestrictionsDefaultAction,
    scmUsesSiteRules: p.scmIpSecurityRestrictionsUseMain
  };
}
async function readEndpoints(client, targetId, connections, apiVersion) {
  const inbound = new Map(connections.flatMap(({ properties: p }) => {
    const id = p?.privateEndpoint?.id;
    return id ? [[id.toLowerCase(), { id, connection: p }]] : [];
  }));
  return Promise.all([...inbound.values()].map(async ({ id, connection }) => {
    const [endpoint, zoneGroups] = await Promise.all([
      client.arm("GET", id, apiVersion),
      armList(client, `${id}/privateDnsZoneGroups`, apiVersion)
    ]);
    const p = endpoint.properties;
    const links = [...p?.privateLinkServiceConnections ?? [], ...p?.manualPrivateLinkServiceConnections ?? []].filter((link) => !link.properties?.privateLinkServiceId || has([targetId], link.properties.privateLinkServiceId));
    const groupIds = unique(links.flatMap((link) => link.properties?.groupIds ?? []));
    const nics = await Promise.all(unique((p?.networkInterfaces ?? []).map((nic) => nic.id)).map(
      (nic) => client.arm("GET", nic, apiVersion)
    ));
    const configs = nics.flatMap((nic) => nic.properties?.ipConfigurations ?? []);
    const nicIps = unique(configs.map((config) => config.properties?.privateIPAddress));
    const ips = nicIps.length ? nicIps : unique([...connection.ipAddresses ?? [], ...(p?.customDnsConfigs ?? []).flatMap((config) => config.ipAddresses ?? [])]);
    const ipsByGroup = Object.fromEntries(groupIds.map((group) => [group, groupIds.length === 1 ? ips : unique(configs.filter((config) => has([group], config.properties?.privateLinkConnectionProperties?.groupId)).map((config) => config.properties?.privateIPAddress))]));
    return {
      id,
      subnetId: p?.subnet?.id,
      groupIds,
      ips,
      ipsByGroup,
      connectionState: connection.privateLinkServiceConnectionState?.status ?? links[0]?.properties?.privateLinkServiceConnectionState?.status,
      dnsZoneIds: unique(zoneGroups.flatMap((zoneGroup) => (zoneGroup.properties?.privateDnsZoneConfigs ?? []).map((config) => config.properties?.privateDnsZoneId)))
    };
  }));
}
async function locateTargets(client, discovered, findings) {
  const vaults = discovered.filter((d) => d.kind === "keyvault");
  const [storageIds, vaultRows] = await Promise.all([
    resolveStorageIds(client, discovered.filter((d) => d.kind === "storage").map((d) => d.name)),
    vaults.length ? queryGraph(client, `resources | where type =~ 'microsoft.keyvault/vaults' and name in~ (${vaults.map((vault) => `'${vault.name}'`).join(", ")}) | project id, name`) : []
  ]);
  const vaultIds = new Map(vaultRows.map((vault) => [vault.name.toLowerCase(), vault.id]));
  return discovered.flatMap((dependency) => {
    const id = (dependency.kind === "storage" ? storageIds : vaultIds).get(dependency.name);
    if (id) return [{ dependency, id }];
    findings.push({ code: "NetworkTargetNotFound", severity: "warning", message: `${dependency.kind} ${dependency.name} was not found in Resource Graph.`, fix: "Verify the resource exists and that the signed-in identity can read its subscription." });
    return [];
  });
}
async function readTargets(client, discovered, apiVersion, findings) {
  const located = await locateTargets(client, discovered, findings);
  return Promise.all(located.map(async ({ dependency, id }) => {
    const version = dependency.kind === "storage" ? STORAGE_API_VERSION : VAULT_API_VERSION;
    const { properties: p } = await client.arm("GET", id, version);
    return {
      ...dependency,
      id,
      publicNetworkAccess: p?.publicNetworkAccess,
      defaultAction: p?.networkAcls?.defaultAction,
      networkAcls: p?.networkAcls,
      privateEndpoints: await readEndpoints(client, id, p?.privateEndpointConnections ?? [], apiVersion)
    };
  }));
}
function publicAccessDisabled(access) {
  return access?.toLowerCase() === "disabled";
}
function subnetAllowed(acls, subnetId) {
  return acls?.virtualNetworkRules?.some((rule) => has([subnetId], rule.id) && (!rule.state || rule.state.toLowerCase() === "succeeded")) ?? false;
}
async function inspectStorageFirewall(client, app, site, subnetId) {
  const findings = [];
  const unreadable = (what) => ({
    code: "StorageFirewallCheckUnavailable",
    severity: "warning",
    message: `Could not read ${what} to verify storage access from the target subnet.`,
    fix: "Verify read permissions and use `network inspect` to check storage connectivity."
  });
  const settings = await tryRead(() => listSettings(client, app));
  if (!settings) findings.push(unreadable("app settings"));
  const deploymentUri = site.properties.functionAppConfig?.deployment?.storage?.value;
  const storage = dependencies(settings?.properties ?? {}, deploymentUri).filter((target) => target.kind === "storage" && target.requirements.some((r) => r.role === "host" || r.role === "deployment"));
  const located = await tryRead(() => locateTargets(client, storage, findings));
  if (!located) return [...findings, unreadable("Resource Graph storage results")];
  const checks = await Promise.all(located.map(async ({ dependency, id }) => {
    const account = await tryRead(() => client.arm("GET", id, STORAGE_API_VERSION));
    if (!account?.properties) return [unreadable(`storage account ${dependency.name}`)];
    const { publicNetworkAccess, networkAcls, privateEndpointConnections } = account.properties;
    const disabled = publicAccessDisabled(publicNetworkAccess);
    if (!disabled && (networkAcls?.defaultAction?.toLowerCase() !== "deny" || subnetAllowed(networkAcls, subnetId))) return [];
    if (privateEndpointConnections?.some((connection) => connection.properties?.privateLinkServiceConnectionState?.status?.toLowerCase() === "approved")) return [];
    return [{
      code: "StorageBlocksSubnet",
      severity: "warning",
      message: `Storage account ${dependency.name} blocks access from the target subnet.`,
      fix: `Add the Microsoft.Storage service endpoint to the subnet and a storage virtual network rule for the subnet${disabled ? " (enable public access from selected networks first)" : ""}, or configure a private endpoint and private DNS zone. See \`network inspect\` and \`docs search storage private endpoint functions\`.`
    }];
  }));
  return [...findings, ...checks.flat()];
}
var STORAGE_DNS_GROUPS = /* @__PURE__ */ new Set(["blob", "queue", "table", "file", "dfs", "web", "blob_secondary", "queue_secondary", "table_secondary", "dfs_secondary", "web_secondary"]);
function expectDns(appName, appEndpoints, targets) {
  const expected = /* @__PURE__ */ new Map();
  const add = (zone, record2, outbound, endpoint, group) => {
    const key = `${zone}/${record2}/${outbound}`;
    const item = expected.get(key) ?? { zone, record: record2, outbound, endpointIps: [] };
    item.endpointIps.push(endpoint.ipsByGroup[group] ?? []);
    expected.set(key, item);
  };
  for (const endpoint of appEndpoints.filter(approved)) {
    for (const group of endpoint.groupIds) {
      if (!/^sites(?:-|$)/i.test(group)) continue;
      add("privatelink.azurewebsites.net", appName, false, endpoint, group);
      add("privatelink.azurewebsites.net", `${appName}.scm`, false, endpoint, group);
    }
  }
  for (const target of targets) {
    for (const endpoint of target.privateEndpoints.filter(approved)) {
      for (const group of endpoint.groupIds) {
        const service = group.toLowerCase();
        if (target.kind === "keyvault" && service === "vault") add("privatelink.vaultcore.azure.net", target.name, true, endpoint, group);
        if (target.kind === "storage" && STORAGE_DNS_GROUPS.has(service)) {
          add(`privatelink.${service.replace(/_secondary$/, "")}.core.windows.net`, service.endsWith("_secondary") ? `${target.name}-secondary` : target.name, true, endpoint, group);
        }
      }
    }
  }
  return [...expected.values()];
}
function approved(endpoint) {
  return endpoint.connectionState?.toLowerCase() === "approved";
}
async function readDnsRecord(client, zoneId, name) {
  try {
    const record2 = await client.arm(
      "GET",
      `${zoneId}/A/${encodeURIComponent(name)}`,
      PRIVATE_DNS_API_VERSION
    );
    return { name, ips: unique((record2.properties?.aRecords ?? []).map((address) => address.ipv4Address)) };
  } catch (error) {
    if (error instanceof AzureError && error.httpStatus === 404) return void 0;
    throw error;
  }
}
async function readDns(client, resourceIds, expected, groupZoneIds, integration) {
  if (!expected.length) return [];
  const subscriptions = unique(resourceIds.map((id) => /^\/subscriptions\/([^/]+)\//i.exec(id)?.[1]));
  const discovered = (await Promise.all(subscriptions.map(
    (subscription) => armList(client, `/subscriptions/${subscription}/providers/Microsoft.Network/privateDnsZones`, PRIVATE_DNS_API_VERSION)
  ))).flat();
  const names = new Set(expected.map((item) => item.zone));
  const relevant = unique([
    ...discovered.filter((zone) => names.has(zone.name.toLowerCase())).map((zone) => zone.id),
    ...groupZoneIds.filter((id) => names.has(id.split("/").at(-1)?.toLowerCase() ?? ""))
  ]);
  return Promise.all(relevant.map(async (zoneId) => {
    const zone = zoneId.split("/").at(-1)?.toLowerCase() ?? "";
    const recordNames = unique(expected.filter((item) => item.zone === zone).map((item) => item.record));
    const [links, records] = await Promise.all([
      armList(client, `${zoneId}/virtualNetworkLinks`, PRIVATE_DNS_API_VERSION),
      Promise.all(recordNames.map((name) => readDnsRecord(client, zoneId, name)))
    ]);
    const linkedVnets = unique(links.flatMap(({ properties: p }) => (!p?.virtualNetworkLinkState || p.virtualNetworkLinkState === "Completed") && (!p?.provisioningState || p.provisioningState === "Succeeded") ? [p?.virtualNetwork?.id] : []));
    return {
      zone,
      zoneId,
      linkedVnets,
      linkedToIntegrationVnet: has(linkedVnets, integration?.vnetId),
      linkedPeeredVnets: (integration?.peeredVnets ?? []).filter((id) => has(linkedVnets, id)),
      records: records.filter((record2) => record2 !== void 0)
    };
  }));
}
function dnsFindings(expected, dns, integrated) {
  return expected.flatMap(({ zone, record: record2, outbound, endpointIps }) => {
    const findings = [];
    const candidates = dns.filter((d) => d.zone === zone);
    const fqdn = `${record2}.${zone}`;
    if (!candidates.length) return [{ code: "PrivateDnsZoneMissing", severity: "warning", message: `No Azure Private DNS zone was found for ${fqdn}.`, fix: "Verify the private DNS zone or equivalent custom DNS is available to the calling network." }];
    const direct = candidates.filter((d) => d.linkedToIntegrationVnet);
    if (outbound && integrated && !direct.length) {
      const peer = candidates.some((d) => d.linkedPeeredVnets.length);
      findings.push({
        code: "PrivateDnsZoneNotLinked",
        severity: "warning",
        message: `${zone} is not linked to the integration VNet.${peer ? " A peered VNet is linked, but peering alone does not provide private DNS resolution." : ""}`,
        fix: "Link the integration VNet, or verify its DNS servers forward to a resolver in a linked VNet."
      });
    }
    const applicable = outbound && direct.length ? direct : candidates;
    const expectedIps = unique(endpointIps.flat());
    const observed = applicable.flatMap((item) => item.records.filter((r) => has([record2], r.name) && r.ips.length));
    if (!observed.length) {
      findings.push({ code: "PrivateDnsRecordMissing", severity: "warning", message: `No A record was found for ${fqdn} in the applicable zones.`, fix: "Check the private endpoint DNS zone group or add the appropriate private A record through your DNS configuration." });
    } else if (expectedIps.length && !observed.some((r) => r.ips.some((ip) => has(expectedIps, ip)) && (endpointIps.some((ips) => !ips.length) || r.ips.every((ip) => has(expectedIps, ip))))) {
      findings.push({ code: "PrivateDnsAddressMismatch", severity: "warning", message: `A record addresses for ${fqdn} (${unique(observed.flatMap((r) => r.ips)).join(", ")}) do not match the endpoint NIC addresses (${expectedIps.join(", ")}).`, fix: "Verify the intended endpoint and reconcile the A record with its NIC addresses." });
    }
    return findings;
  });
}
function dependencyFindings(app, targets) {
  const findings = [];
  for (const target of targets) {
    const disabled = publicAccessDisabled(target.publicNetworkAccess);
    const restricted = disabled || target.defaultAction?.toLowerCase() === "deny";
    if (!restricted) continue;
    const integration = app.integration;
    if (!integration) findings.push({ code: "PrivateDependencyWithoutIntegration", severity: "warning", message: `${target.kind} ${target.name} restricts public access, but the app has no VNet integration.`, fix: "Verify the app has a permitted route, such as VNet integration to a network that can reach the private endpoint." });
    const subnetRule = !disabled && integration && subnetAllowed(target.networkAcls, integration.subnetId);
    const serviceEndpoint = subnetRule && integration.serviceEndpoints.some((service) => target.kind === "storage" ? /^Microsoft\.Storage(?:\.Global)?$/i.test(service) : /^Microsoft\.KeyVault$/i.test(service));
    const groups = unique(target.privateEndpoints.filter(approved).flatMap((endpoint) => endpoint.groupIds));
    if (!serviceEndpoint) {
      for (const group of unique(target.requirements.map((requirement) => requirement.group))) {
        if (has(groups, group)) continue;
        findings.push({
          code: target.kind === "storage" ? "StoragePrivateEndpointMissing" : "KeyVaultPrivateEndpointMissing",
          severity: "warning",
          message: `${target.name} restricts public access and has no approved ${group} private endpoint.`,
          fix: "Verify the required service has a reachable private endpoint or an allowed public-endpoint route where public access is enabled."
        });
      }
    }
    if (target.kind === "storage" && target.requirements.some((r) => r.role === "host") && !serviceEndpoint) {
      const conditional = ["queue", "table"].filter((group) => !has(groups, group) && !target.requirements.some((r) => r.group === group));
      if (conditional.length) findings.push({ code: "HostStorageSubservices", severity: "info", message: `${target.name} has no approved private endpoint for ${conditional.join(" or ")}. These services may be required by triggers or extensions.`, fix: "Check the deployed functions and extensions before adding endpoints." });
    }
    if (target.requirements.some((r) => r.role === "content") && !app.contentShareVnetRouting && !app.legacyContentOverrideVnet) {
      findings.push({ code: "ContentShareVnetRouting", severity: "warning", message: `The Azure Files content share in ${target.name} is restricted, but content share traffic is not configured to use the VNet.`, fix: "Verify outboundVnetRouting.contentShareTraffic (or allTraffic) and the legacy vnetContentShareEnabled / WEBSITE_CONTENTOVERRIDEVNET settings." });
    }
    if (target.requirements.some((r) => r.role === "deployment") && (!integration || !serviceEndpoint && !has(groups, "blob"))) {
      findings.push({ code: "FlexDeploymentStorageReachability", severity: "warning", message: `Flex deployment storage ${target.name} may be unreachable.`, fix: "Verify integrated VNet access to the deployment blob endpoint, private DNS or service endpoint rules, and deployment identity permissions." });
    }
  }
  return findings;
}
async function inspectNetwork(client, args, apiVersion) {
  const target = await appTarget(client, args, EXIT.precheck);
  let site;
  try {
    site = await client.arm("GET", target.id, WEB_API_VERSION);
  } catch (error) {
    if (error instanceof AzureError && [401, 404].includes(error.httpStatus)) {
      throw new ToolError(EXIT.precheck, `Could not read ${target.label}: ${error.httpStatus}.`, { next: ["Verify Azure login and that the Function App or slot exists."] });
    }
    throw error;
  }
  const findings = [];
  const [config, settings, integration, appEndpoints] = await Promise.all([
    client.arm("GET", `${target.id}/config/web`, WEB_API_VERSION),
    listSettings(client, target).then((result3) => result3.properties ?? {}),
    readIntegration(client, target.id, site, apiVersion),
    armList(client, `${target.id}/privateEndpointConnections`, WEB_API_VERSION).then((connections) => readEndpoints(client, target.id, connections, apiVersion))
  ]);
  const p = site.properties;
  const deploymentUri = p.functionAppConfig?.deployment?.storage?.value;
  const targets = await readTargets(client, dependencies(settings, deploymentUri), apiVersion, findings);
  if (settings.AzureWebJobsStorage && !storageConnectionAccount(settings.AzureWebJobsStorage)) {
    findings.push({ code: "HostStorageNotResolved", severity: "info", message: "The host storage connection setting does not expose a storage account name.", fix: "Verify the account behind the connection without reading or printing the secret." });
  }
  const app = {
    id: target.id,
    publicNetworkAccess: p.publicNetworkAccess ?? null,
    vnetRouteAllEnabled: p.vnetRouteAllEnabled ?? config.properties.vnetRouteAllEnabled ?? (settings.WEBSITE_VNET_ROUTE_ALL === void 0 ? void 0 : /^(1|true)$/i.test(settings.WEBSITE_VNET_ROUTE_ALL)),
    outboundVnetRouting: p.outboundVnetRouting,
    contentShareVnetRouting: p.outboundVnetRouting?.allTraffic || (p.outboundVnetRouting?.contentShareTraffic ?? p.vnetContentShareEnabled),
    legacyContentOverrideVnet: /^(1|true)$/i.test(settings.WEBSITE_CONTENTOVERRIDEVNET ?? ""),
    flexRoutesAllTraffic: Boolean(p.functionAppConfig && integration),
    accessRestrictions: accessRestrictions(config),
    integration,
    privateEndpoints: appEndpoints
  };
  const allEndpoints = [...appEndpoints, ...targets.flatMap((item) => item.privateEndpoints)];
  const records = expectDns(target.slot ? `${target.name}-${target.slot}` : target.name, appEndpoints, targets);
  const dns = await readDns(
    client,
    [target.id, ...integration ? [integration.subnetId] : [], ...targets.map((item) => item.id), ...allEndpoints.map((item) => item.id)],
    records,
    allEndpoints.flatMap((item) => item.dnsZoneIds),
    integration
  );
  for (const endpoint of allEndpoints) {
    if (!approved(endpoint)) findings.push({ code: "PrivateEndpointNotApproved", severity: "warning", message: `Private endpoint ${endpoint.id} is not confirmed approved (${endpoint.connectionState ?? "unknown"}).`, fix: "Verify the private endpoint connection state on the target resource." });
    else if (!endpoint.ips.length) findings.push({ code: "PrivateEndpointAddressUnknown", severity: "warning", message: `No private IP was found for ${endpoint.id}.`, fix: "Verify the endpoint NIC IP configuration before checking private DNS." });
  }
  findings.push(...dependencyFindings(app, targets), ...dnsFindings(records, dns, Boolean(integration)));
  const data = { app, targets, dns, findings };
  return {
    summary: `${target.label}: ${integration ? "VNet integrated" : "no VNet integration"}, ${allEndpoints.length} private endpoint(s), ${dns.length} relevant DNS zone(s), ${findings.length} finding(s).`,
    data,
    findings,
    next: ["Use `docs get networking/diagnose-connectivity-r0` for follow-up. ARM configuration does not prove DNS resolution or connectivity from a caller."]
  };
}

// src/tools/app/commands/network.ts
var NETWORK_API_VERSION = "2024-05-01";
var PROVIDER_API_VERSION = "2021-04-01";
var PROVIDER_WAIT_MS = 3e5;
var HOST_WAIT_MS = 12e4;
var RULES = {
  FlexConsumption: { delegation: "Microsoft.App/environments", minPrefix: 27, recommendedPrefix: 27, needsAppProvider: true },
  Premium: { delegation: "Microsoft.Web/serverFarms", minPrefix: 28, recommendedPrefix: 26, needsAppProvider: false },
  Dedicated: { delegation: "Microsoft.Web/serverFarms", minPrefix: 28, recommendedPrefix: 26, needsAppProvider: false }
};
var VNET_ID = /^(\/subscriptions\/[0-9a-f-]{36}\/resourceGroups\/[-\w.()]+\/providers\/Microsoft\.Network\/virtualNetworks\/[-\w.]+)(\/subnets\/([-\w.]+))?$/i;
var RESOURCE_NAME = /^[A-Za-z0-9][-\w.]{0,79}$/;
function cidr(prefix) {
  const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/.exec(prefix.trim());
  if (!match) throw new ToolError(EXIT.usage, `Not an IPv4 CIDR: ${prefix}`);
  const length = Number(match[5]);
  const address = (Number(match[1]) << 24 | Number(match[2]) << 16 | Number(match[3]) << 8 | Number(match[4])) >>> 0;
  const size = 2 ** (32 - length);
  const start = address - address % size;
  return { start, end: start + size - 1, length };
}
function formatIp(value) {
  return [24, 16, 8, 0].map((shift) => value >>> shift & 255).join(".");
}
function findFreePrefix(spaces, used, length) {
  const ipv4 = (prefix) => !prefix.includes(":");
  const taken = used.filter(ipv4).map(cidr);
  const size = 2 ** (32 - length);
  for (const space of spaces.filter(ipv4).map(cidr)) {
    if (space.length > length) continue;
    for (let start = space.start; start + size - 1 <= space.end; start += size) {
      const end = start + size - 1;
      if (!taken.some((block) => block.start <= end && start <= block.end)) return `${formatIp(start)}/${length}`;
    }
  }
  return void 0;
}
function prefixesOf(subnet) {
  return subnet.properties?.addressPrefixes ?? (subnet.properties?.addressPrefix ? [subnet.properties.addressPrefix] : []);
}
function sameId(a, b) {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}
async function loadSite(client, app) {
  const site = await client.arm("GET", app.id, WEB_API_VERSION);
  const plan = !site.properties.functionAppConfig && site.properties.serverFarmId ? await client.arm("GET", site.properties.serverFarmId, WEB_API_VERSION) : void 0;
  return { site, hostingPlan: detectPlan(site, plan) };
}
function withVersion(path, version) {
  return `${path}?api-version=${version}`;
}
async function freeAddressSpace(client, subscriptionId) {
  const rows = await queryGraph(client, "resources | where type =~ 'microsoft.network/virtualnetworks' | project id, prefixes = properties.addressSpace.addressPrefixes", subscriptionId);
  const used = rows.flatMap((row) => Array.isArray(row.prefixes) ? row.prefixes.filter((item) => typeof item === "string") : []);
  const space = findFreePrefix(["10.0.0.0/8", "172.16.0.0/12"], used, 16) ?? findFreePrefix(["192.168.0.0/16"], used, 24);
  if (!space) throw new ToolError(EXIT.usage, "Every private range is already used by a VNet in this subscription. Pass --address-space <cidr>.");
  return space;
}
async function chooseSubnet(args, context, app, site, rule) {
  const { client } = context;
  const subnetFlag = stringFlag(args, "subnet");
  const vnetFlag = stringFlag(args, "vnet");
  const createSubnet = boolFlag(args, "create-subnet");
  const createVnet = boolFlag(args, "create-vnet");
  const modes = [Boolean(subnetFlag), Boolean(vnetFlag && createSubnet), createVnet].filter(Boolean).length;
  if (modes !== 1 || vnetFlag && !createSubnet) {
    throw new ToolError(EXIT.usage, "Choose one: --subnet <subnet-id>, --vnet <vnet-id|name> --create-subnet, or --create-vnet.");
  }
  const subnetName = stringFlag(args, "subnet-name") ?? "snet-functions";
  if (!RESOURCE_NAME.test(subnetName)) throw new ToolError(EXIT.usage, `Invalid --subnet-name "${subnetName}".`);
  const delegations = [{ name: "delegation", properties: { serviceName: rule.delegation } }];
  if (createVnet) {
    const vnetName = stringFlag(args, "vnet-name") ?? `vnet-${app.name}`;
    if (!RESOURCE_NAME.test(vnetName)) throw new ToolError(EXIT.usage, `Invalid --vnet-name "${vnetName}".`);
    const vnetId2 = `/subscriptions/${app.subscriptionId}/resourceGroups/${app.resourceGroup}/providers/Microsoft.Network/virtualNetworks/${vnetName}`;
    if (await tryRead(() => client.arm("GET", vnetId2, NETWORK_API_VERSION))) {
      throw new ToolError(EXIT.usage, `VNet ${vnetName} already exists. Use --vnet ${vnetId2} --create-subnet instead.`);
    }
    const explicitSpace = stringFlag(args, "address-space");
    const findings2 = [];
    let space = explicitSpace;
    if (!space) {
      space = await freeAddressSpace(client, app.subscriptionId);
      findings2.push({ severity: "info", code: "AddressSpaceChosen", message: `Chose ${space}, which overlaps no VNet in subscription ${app.subscriptionId}.`, fix: "Peered networks in other subscriptions and on-premises ranges are not checked; pass --address-space if you plan to peer or connect a VPN." });
    }
    const prefix = findFreePrefix([space], [], rule.recommendedPrefix);
    if (!prefix) throw new ToolError(EXIT.usage, `--address-space ${space} is smaller than /${rule.recommendedPrefix}.`);
    return {
      subnetId: `${vnetId2}/subnets/${subnetName}`,
      findings: findings2,
      steps: [{ action: "create vnet", method: "PUT", url: withVersion(vnetId2, NETWORK_API_VERSION), body: { location: site.location, properties: { addressSpace: { addressPrefixes: [space] }, subnets: [{ name: subnetName, properties: { addressPrefix: prefix, delegations } }] } } }]
    };
  }
  const vnetMatch = VNET_ID.exec(subnetFlag ?? vnetFlag ?? "");
  let vnetId = vnetMatch?.[1];
  if (!vnetId && vnetFlag && RESOURCE_NAME.test(vnetFlag)) vnetId = `/subscriptions/${app.subscriptionId}/resourceGroups/${app.resourceGroup}/providers/Microsoft.Network/virtualNetworks/${vnetFlag}`;
  if (!vnetId || subnetFlag && !vnetMatch?.[3]) throw new ToolError(EXIT.usage, subnetFlag ? "--subnet must be a full subnet resource ID." : "--vnet must be a VNet resource ID or a VNet name in the app resource group.");
  const vnet = await client.arm("GET", vnetId, NETWORK_API_VERSION);
  const findings = [];
  if (vnet.location && site.location && vnet.location.replace(/\s/g, "").toLowerCase() !== site.location.replace(/\s/g, "").toLowerCase()) {
    findings.push({ severity: "error", code: "VnetRegionMismatch", message: `The VNet is in ${vnet.location}; the app is in ${site.location}.`, fix: "Use a VNet in the same region, or --create-vnet." });
  }
  if (createSubnet) {
    if ((vnet.properties?.subnets ?? []).some((subnet2) => subnet2.name?.toLowerCase() === subnetName.toLowerCase())) {
      throw new ToolError(EXIT.usage, `Subnet ${subnetName} already exists. Pass --subnet ${vnetId}/subnets/${subnetName}, or a different --subnet-name.`);
    }
    const used = (vnet.properties?.subnets ?? []).flatMap(prefixesOf);
    const prefix = findFreePrefix(vnet.properties?.addressSpace?.addressPrefixes ?? [], used, rule.recommendedPrefix);
    if (!prefix) findings.push({ severity: "error", code: "NoFreeAddressSpace", message: `No free /${rule.recommendedPrefix} range is left in the VNet.`, fix: "Add address space to the VNet, use another VNet, or --create-vnet." });
    const subnetId2 = `${vnetId}/subnets/${subnetName}`;
    return { subnetId: subnetId2, findings, steps: prefix ? [{ action: "create subnet", method: "PUT", url: withVersion(subnetId2, NETWORK_API_VERSION), body: { properties: { addressPrefix: prefix, delegations } } }] : [] };
  }
  const subnetId = subnetFlag;
  const subnet = await client.arm("GET", subnetId, NETWORK_API_VERSION);
  const lengths = prefixesOf(subnet).map((prefix) => cidr(prefix).length);
  if (lengths.length && Math.min(...lengths) > rule.minPrefix) {
    findings.push({ severity: "error", code: "SubnetTooSmall", message: `The subnet is /${Math.min(...lengths)}; this plan needs /${rule.minPrefix} or larger (/${rule.recommendedPrefix} recommended).`, fix: "Use --vnet <id> --create-subnet to add a correctly sized subnet." });
  }
  const services = (subnet.properties?.delegations ?? []).map((item) => item.properties?.serviceName ?? "");
  if (services.some((service) => service.toLowerCase() !== rule.delegation.toLowerCase())) {
    findings.push({ severity: "error", code: "SubnetDelegatedElsewhere", message: `The subnet is delegated to ${services.join(", ")}; this plan needs ${rule.delegation}.`, fix: "Use an empty subnet or create a new one with --create-subnet." });
  }
  if ((subnet.properties?.ipConfigurations?.length ?? 0) > 0 || (subnet.properties?.privateEndpoints?.length ?? 0) > 0) {
    findings.push({ severity: "error", code: "SubnetInUse", message: "The subnet already has network interfaces or private endpoints.", fix: "Integration needs a dedicated subnet. Use --create-subnet." });
  }
  const steps = [];
  if (services.length === 0) {
    steps.push({ action: "delegate subnet", method: "PUT", url: withVersion(subnetId, NETWORK_API_VERSION), body: { properties: { ...subnet.properties, delegations } } });
  }
  return { subnetId, findings, steps };
}
var networkCommands = [
  {
    name: "network inspect",
    usage: "network inspect --app <name|id> [--slot <s>]",
    description: "Read VNet integration, app and dependency private endpoints, private DNS links and records, and configuration mismatches (R0).",
    handler: (args, { client }) => inspectNetwork(client, args, NETWORK_API_VERSION)
  },
  {
    name: "vnet integrate",
    usage: "vnet integrate --app <name|id> [--slot <s>] (--subnet <subnet-id> | --vnet <vnet-id|name> --create-subnet [--subnet-name snet-functions] | --create-vnet [--vnet-name <name>] [--address-space <cidr, default: first free private /16>]) [--approve]",
    description: "Connect the app to a VNet subnet for outbound traffic: checks region, size, delegation, and providers, creates what is missing, integrates, and verifies.",
    handler: async (args, context) => {
      const { client } = context;
      const app = await appTarget(client, args);
      const { site, hostingPlan } = await loadSite(client, app);
      const rule = RULES[hostingPlan];
      if (!rule) {
        throw new ToolError(EXIT.precheck, `VNet integration is not available on ${hostingPlan}.`, {
          findings: [{ severity: "error", code: "PlanNotSupported", message: `${hostingPlan} apps cannot use regional VNet integration.`, fix: hostingPlan === "Consumption" ? "Move to Flex Consumption (`docs search migrate flex consumption`)." : "Configure networking on the Container Apps environment." }]
        });
      }
      const choice = await chooseSubnet(args, context, app, site, rule);
      const current = site.properties.virtualNetworkSubnetId;
      if (sameId(current, choice.subnetId) && choice.steps.length === 0) {
        return { summary: `${app.label} is already integrated with this subnet.`, data: { verified: true, subnetId: choice.subnetId } };
      }
      const errors = choice.findings.filter((finding) => finding.severity === "error");
      if (errors.length) throw new ToolError(EXIT.precheck, `Pre-check failed: ${errors.map((finding) => finding.code).join(", ")}.`, { findings: choice.findings });
      const storageFindings = await inspectStorageFirewall(client, app, site, choice.subnetId);
      const storageBlocked = storageFindings.some((finding) => finding.code === "StorageBlocksSubnet");
      const steps = [];
      if (rule.needsAppProvider) {
        const provider = await client.arm("GET", `/subscriptions/${app.subscriptionId}/providers/Microsoft.App`, PROVIDER_API_VERSION);
        if (provider.registrationState !== "Registered") {
          steps.push({ action: "register Microsoft.App", method: "POST", url: withVersion(`/subscriptions/${app.subscriptionId}/providers/Microsoft.App/register`, PROVIDER_API_VERSION) });
        }
      }
      steps.push(...choice.steps);
      steps.push({ action: "integrate app", method: "PATCH", url: withVersion(app.id, WEB_API_VERSION), body: { properties: { virtualNetworkSubnetId: choice.subnetId } } });
      requireApproval(args, `vnet integrate ${app.ref}`, {
        risk: current ? "R2" : "R1",
        impact: `${current ? `Move ${app.label} from ${current} to` : `Integrate ${app.label} with`} ${choice.subnetId}. The app restarts; outbound traffic goes through the VNet${hostingPlan === "FlexConsumption" ? " (all traffic on Flex Consumption)" : ""}. Storage and other dependencies must stay reachable from the subnet (NSG, route table, private DNS).`,
        steps,
        rollback: current ? `vnet integrate ${app.ref} --subnet ${current}` : `vnet remove ${app.ref}`
      }, [...choice.findings, ...storageFindings]);
      const check = `app inspect ${app.ref}`;
      for (const step2 of steps) {
        if (step2.action === "register Microsoft.App") {
          await writeArm(context, step2, check);
          const registered = await waitFor(
            () => tryRead(() => client.arm("GET", `/subscriptions/${app.subscriptionId}/providers/Microsoft.App`, PROVIDER_API_VERSION)),
            (provider) => provider.registrationState === "Registered",
            { sleep: context.sleep, waitMs: PROVIDER_WAIT_MS, intervalMs: 1e4 }
          );
          if (!registered.done) throw new ToolError(EXIT.failed, "Microsoft.App provider registration is still in progress.", { next: ["Wait a few minutes, then rerun the same command with --approve; completed steps are skipped."] });
        } else {
          await writeArm(context, step2, check);
        }
      }
      const after = await client.arm("GET", app.id, WEB_API_VERSION);
      const verified = sameId(after.properties.virtualNetworkSubnetId, choice.subnetId);
      const host = verified && !storageBlocked ? await waitFor(() => tryRead(() => readHostStatus(client, app)), (status) => status.state === "Running", { sleep: context.sleep, waitMs: HOST_WAIT_MS, intervalMs: 1e4 }) : void 0;
      const findings = [];
      if (!verified) findings.push({ severity: "warning", code: "IntegrationNotVerified", message: "virtualNetworkSubnetId does not match yet.", fix: "Run `app inspect` in a minute. Do not resend." });
      if (host && !host.done) {
        findings.push({ severity: "warning", code: "HostNotVerified", message: `The host is ${host.value?.state ?? "unreachable"} after integration${host.value?.errors?.length ? `: ${host.value.errors.join("; ")}` : ""}.`, fix: "Check that storage, Key Vault, and other dependencies are reachable from the subnet (NSG, route table, private DNS), then `logs query --preset errors --since 15m`. Roll back with the rollback command if needed." });
      }
      return {
        summary: verified ? `${app.label} is integrated with ${choice.subnetId}${host?.done ? " and the host is Running" : ""}.` : `${app.label}: the integration request succeeded but the app does not show the subnet yet.`,
        data: { verified, hostState: host?.value?.state, ...storageBlocked ? { hostWaitSkipped: "storage-firewall" } : {}, subnetId: choice.subnetId, steps: steps.map((step2) => step2.action) },
        findings: [...choice.findings.filter((item) => item.severity === "info"), ...storageFindings, ...findings],
        next: storageBlocked ? ["Open the storage path using a service endpoint and subnet rule or a private endpoint and private DNS zone. Check with `network inspect`, then run `host status`."] : host?.done ? [] : ["Check the app still starts: `host status`, then `logs query --preset errors --since 15m`."]
      };
    }
  },
  {
    name: "vnet remove",
    usage: "vnet remove --app <name|id> [--slot <s>] [--approve]",
    description: "Disconnect the app from its VNet subnet and verify. The VNet and subnet are kept.",
    handler: async (args, context) => {
      const { client } = context;
      const app = await appTarget(client, args);
      const site = await client.arm("GET", app.id, WEB_API_VERSION);
      const current = site.properties.virtualNetworkSubnetId;
      if (!current) return { summary: `${app.label} has no VNet integration.`, data: { verified: true } };
      const step2 = { action: "remove integration", method: "DELETE", url: withVersion(`${app.id}/networkConfig/virtualNetwork`, WEB_API_VERSION) };
      requireApproval(args, `vnet remove ${app.ref}`, {
        risk: "R2",
        impact: `Disconnect ${app.label} from ${current}. The app restarts; private resources reachable only through the VNet become unreachable.`,
        steps: [step2],
        rollback: `vnet integrate ${app.ref} --subnet ${current}`
      });
      await writeArm(context, step2, `app inspect ${app.ref}`);
      const after = await client.arm("GET", app.id, WEB_API_VERSION);
      const verified = !after.properties.virtualNetworkSubnetId;
      return {
        summary: verified ? `${app.label} is no longer integrated. The subnet was kept.` : `${app.label}: removal was sent but the app still shows a subnet.`,
        data: { verified, subnetKept: current },
        findings: verified ? [] : [{ severity: "warning", code: "RemovalNotVerified", message: "virtualNetworkSubnetId is still set.", fix: "Run `app inspect` in a minute. Do not resend." }],
        next: ["Delete the subnet or VNet only if nothing else uses it, with `rest DELETE <id>` and user approval."]
      };
    }
  }
];

// src/tools/app/commands/rest.ts
import { existsSync as existsSync10 } from "node:fs";
import { join as join13 } from "node:path";
var METHODS = /* @__PURE__ */ new Set(["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE"]);
var MAX_OUTPUT_CHARS = 8e4;
function resolveTarget(raw) {
  const absolute = raw.startsWith("/") ? `${ARM_ENDPOINT}${raw}` : raw;
  let parsed;
  try {
    parsed = new URL(absolute);
  } catch {
    throw new ToolError(EXIT.usage, `"${raw}" is not an ARM path (starting with /subscriptions or /providers) or an https URL.`);
  }
  if (parsed.protocol !== "https:") throw new ToolError(EXIT.usage, "Only https URLs are allowed.");
  const host = parsed.host.toLowerCase();
  const kind = host === "management.azure.com" ? "arm" : host === "api.loganalytics.io" ? "logs" : /\.scm\.([a-z0-9-]+\.)?azurewebsites\.net$/.test(host) ? "scm" : void 0;
  if (!kind) {
    throw new ToolError(EXIT.usage, `Host ${host} is not allowed. Use management.azure.com (ARM), <app>.scm.azurewebsites.net (Kudu), or api.loganalytics.io.`);
  }
  const resource = kind === "arm" ? ARM_RESOURCE : kind === "logs" ? LOGS_RESOURCE : SCM_RESOURCE;
  return { url: absolute, path: parsed.pathname, resource, kind };
}
function templateRegex(template) {
  const pattern = template.split(/(\{[^}]+\})/).map((part) => {
    if (part === "{resourceUri}" || part === "{scope}") return ".+";
    if (/^\{[^}]+\}$/.test(part)) return "[^/]+";
    return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }).join("");
  return new RegExp(`^${pattern}$`, "i");
}
function lookupApiVersion(operations, method, path) {
  const matches = operations.filter((operation) => !operation.host && templateRegex(operation.path).test(path)).sort((a, b) => Number(b.method === method) - Number(a.method === method) || literalLength(b.path) - literalLength(a.path));
  return matches[0]?.apiVersion;
}
function literalLength(template) {
  return template.replace(/\{[^}]+\}/g, "").length;
}
function isReadRequest(method, path) {
  if (method === "GET" || method === "HEAD") return true;
  if (method !== "POST") return false;
  return /\/list[a-z]*$/i.test(path) || /\/query$/i.test(path) || /\/Microsoft\.ResourceGraph\/resources$/i.test(path);
}
var COLLECTION_PUT = /\/config\/(appsettings|connectionstrings|authsettingsv2|web|azurestorageaccounts|metadata)$/i;
function planFindings(method, path) {
  const findings = [];
  if (method === "PUT" && COLLECTION_PUT.test(path)) {
    findings.push({
      severity: "warning",
      code: "ReplacesCollection",
      message: "PUT replaces the whole collection; anything not in the body is deleted.",
      fix: "Read the current values first (for app settings: `rest POST <app>/config/appsettings/list`), merge, then send the full set. Prefer `settings set` when available."
    });
  }
  if (method === "DELETE") findings.push({ severity: "warning", code: "Delete", message: "DELETE is R2: state what stops working and how to roll back before asking for approval." });
  return findings;
}
async function readBody(args, context) {
  const source2 = stringFlag(args, "body-file");
  if (source2 === void 0) return void 0;
  const text = await context.readInput(source2);
  try {
    return JSON.parse(text);
  } catch {
    throw new ToolError(EXIT.usage, `--body-file ${source2} is not valid JSON.`);
  }
}
function queryParams(pairs) {
  return pairs.map((pair) => {
    const eq = pair.indexOf("=");
    if (eq <= 0) throw new ToolError(EXIT.usage, `--query must look like name=value, got "${pair}".`);
    return `${encodeURIComponent(pair.slice(0, eq))}=${encodeURIComponent(pair.slice(eq + 1))}`;
  });
}
function buildUrl2(target, method, context, explicitVersion, params) {
  const hasVersion = /[?&]api-version=/i.test(target.url);
  if (target.kind === "arm" && !hasVersion) {
    const indexPath = join13(context.referencesDir, "api-index.json");
    const version = explicitVersion ?? (existsSync10(indexPath) ? lookupApiVersion(loadApiIndex(indexPath).operations, method, target.path) : void 0);
    if (!version) {
      throw new ToolError(EXIT.usage, `No pinned api-version for ${target.path}. Pass --api-version.`, {
        next: ["Find the operation and its version with `api find <words>`."]
      });
    }
    params = [`api-version=${encodeURIComponent(version)}`, ...params];
  }
  if (params.length === 0) return target.url;
  return `${target.url}${target.url.includes("?") ? "&" : "?"}${params.join("&")}`;
}
async function sendWrite(context, method, url, target, body, waitSeconds) {
  const display = scrubText(url.replace(ARM_ENDPOINT, ""));
  let response;
  try {
    response = await context.client.send(method, url, target.resource, { body, idempotent: false });
  } catch (error) {
    if (isOutcomeUnknown(error)) throw outcomeUnknown(error, `${method} ${display}`, "changes --app <app> --since 15m` or `rest GET <resource>");
    throw error;
  }
  const resourceUrl = target.kind === "arm" && (method === "PUT" || method === "PATCH") ? url : void 0;
  const result3 = await context.client.poll(response, target.resource, waitSeconds * 1e3, resourceUrl);
  const operationStatus2 = result3.pollUrl || !result3.done ? result3.status : void 0;
  if (!result3.done) {
    return {
      status: response.status,
      operationStatus: operationStatus2,
      body: response.body,
      pending: {
        severity: "warning",
        code: "OperationPending",
        message: result3.pollUrl ? `Still running after ${waitSeconds}s.` : "Not confirmed complete; Azure did not provide a polling endpoint.",
        fix: result3.pollUrl ? `Check later with \`rest GET ${scrubText(result3.pollUrl)}\`. Do not resend the write.` : "Check the resource later. Do not resend the write."
      }
    };
  }
  if (result3.status !== "Succeeded") {
    throw new ToolError(EXIT.azure, `${method} ${display} finished with status ${result3.status}.`, { data: redactResponse(target.path, result3.body) });
  }
  const finalBody = result3.body !== void 0 && result3.pollUrl && !response.headers["azure-asyncoperation"] ? result3.body : response.body;
  return { status: response.status, operationStatus: operationStatus2, body: finalBody };
}
function fitOutput(body) {
  const size = JSON.stringify(body ?? null).length;
  if (size <= MAX_OUTPUT_CHARS) return { body, findings: [] };
  if (body && typeof body === "object" && Array.isArray(body.value)) {
    const items = body.value;
    const kept = [];
    let used = 0;
    for (const item of items) {
      used += JSON.stringify(item).length;
      if (used > MAX_OUTPUT_CHARS) break;
      kept.push(item);
    }
    return {
      body: { ...body, value: kept },
      findings: [{ severity: "info", code: "Truncated", message: `Showing ${kept.length} of ${items.length} items.`, fix: "Narrow the request with --query $filter=... / $top=..., or a more specific path." }]
    };
  }
  return {
    body: `${JSON.stringify(body).slice(0, MAX_OUTPUT_CHARS)}...`,
    findings: [{ severity: "info", code: "Truncated", message: `The response is ${size} characters; output was cut.`, fix: "Request a narrower path or fewer properties." }]
  };
}
function parseBatch(text, source2) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ToolError(EXIT.usage, `--file ${source2} is not valid JSON.`);
  }
  if (!Array.isArray(raw) || raw.length === 0) throw new ToolError(EXIT.usage, `--file ${source2} must be a non-empty JSON array of steps.`);
  return raw.map((item, index) => {
    const step2 = item ?? {};
    const method = typeof step2.method === "string" ? step2.method.toUpperCase() : "";
    const valid = METHODS.has(method) && typeof step2.path === "string" && (step2.apiVersion === void 0 || typeof step2.apiVersion === "string") && (step2.query === void 0 || Array.isArray(step2.query) && step2.query.every((pair) => typeof pair === "string"));
    if (!valid) throw new ToolError(EXIT.usage, `Batch step ${index + 1} needs {"method": "PUT|PATCH|POST|DELETE|GET", "path": "<arm-path|https-url>"} with optional "apiVersion", "query": ["name=value"], and "body".`);
    return { method, path: step2.path, apiVersion: step2.apiVersion, query: step2.query, body: step2.body };
  });
}
function stepRef(step2) {
  return { method: step2.method, path: step2.display };
}
var restCommands = [
  {
    name: "rest",
    usage: "rest <GET|POST|PUT|PATCH|DELETE> <arm-path|https-url> [--api-version <v>] [--query name=value]... [--body-file <file|->] [--approve] [--wait 120]",
    description: "Call any Azure REST operation (fallback for tasks without a command). Fills api-version from the index, gates writes on --approve, polls long-running operations, never resends uncertain writes, and redacts secrets.",
    handler: async (args, context) => {
      const [rawMethod, rawUrl, ...extra] = args.positionals;
      const method = rawMethod?.toUpperCase();
      if (!method || !METHODS.has(method) || !rawUrl || extra.length > 0) {
        throw new ToolError(EXIT.usage, "Usage: rest <METHOD> <arm-path|https-url>. Quote the path, and pass query parameters with --query name=value.");
      }
      const target = resolveTarget(rawUrl);
      const read = isReadRequest(method, target.path);
      const body = await readBody(args, context);
      const url = buildUrl2(target, method, context, stringFlag(args, "api-version"), queryParams(listFlag(args, "query")));
      const display = scrubText(url.replace(ARM_ENDPOINT, ""));
      if (read) {
        const response = await context.client.send(method, url, target.resource, { body, idempotent: true });
        const fitted2 = fitOutput(redactResponse(target.path, response.body));
        return { summary: `${method} ${display} -> ${response.status}.`, data: { status: response.status, body: fitted2.body }, findings: fitted2.findings, next: [] };
      }
      const plan = { risk: method === "DELETE" ? "R2" : "R1", impact: `${method} ${display}`, steps: [{ action: "request", method, url: display, body }] };
      requireApproval(args, `rest ${method} ${rawUrl}`, plan, planFindings(method, target.path));
      const outcome = await sendWrite(context, method, url, target, body, intFlag(args, "wait", 120, 1800));
      const fitted = fitOutput(redactResponse(target.path, outcome.body));
      return {
        summary: `${method} ${display} -> ${outcome.status}${outcome.operationStatus ? ` (${outcome.operationStatus})` : ""}.`,
        data: { status: outcome.status, operationStatus: outcome.operationStatus, body: fitted.body },
        findings: [...outcome.pending ? [outcome.pending] : [], ...fitted.findings],
        next: boolFlag(args, "lean") ? [] : ["Verify the change with one GET of the resource; do not repeat the write."]
      };
    }
  },
  {
    name: "rest batch",
    usage: "rest batch --file <file|-> [--approve] [--wait 300]",
    description: "Run several dependent REST writes (for example subnet, private endpoint, DNS zone, zone link, DNS zone group, public access off) with one approval. The file is a JSON array of {method, path, apiVersion?, query?, body?}. Steps run in order; each long-running write finishes before the next starts. Stops at the first failure and reports completed and not-run steps.",
    handler: async (args, context) => {
      const source2 = stringFlag(args, "file");
      if (!source2 || args.positionals.length > 0) throw new ToolError(EXIT.usage, "Usage: rest batch --file <file|->.");
      const steps = parseBatch(await context.readInput(source2), source2).map((step2) => {
        const target = resolveTarget(step2.path);
        const url = buildUrl2(target, step2.method, context, step2.apiVersion, queryParams(step2.query ?? []));
        return { ...step2, target, url, display: scrubText(url.replace(ARM_ENDPOINT, "")) };
      });
      const writes = steps.filter((step2) => !isReadRequest(step2.method, step2.target.path));
      if (writes.length > 0) {
        const plan = {
          risk: writes.some((step2) => step2.method === "DELETE") ? "R2" : "R1",
          impact: `${writes.length} write(s) in order: ${writes.map((step2) => `${step2.method} ${step2.display.split("?")[0].split("/").slice(-2).join("/")}`).join(", ")}`,
          steps: steps.map((step2) => ({ action: "request", method: step2.method, url: step2.display, body: step2.body }))
        };
        requireApproval(args, "rest batch --file <file>", plan, writes.flatMap((step2) => planFindings(step2.method, step2.target.path)));
      }
      const waitSeconds = intFlag(args, "wait", 300, 1800);
      const completed = [];
      for (const [index, step2] of steps.entries()) {
        let pending;
        try {
          if (isReadRequest(step2.method, step2.target.path)) {
            const response = await context.client.send(step2.method, step2.url, step2.target.resource, { body: step2.body, idempotent: true });
            completed.push({ ...stepRef(step2), status: response.status });
          } else {
            const outcome = await sendWrite(context, step2.method, step2.url, step2.target, step2.body, waitSeconds);
            pending = outcome.pending;
            if (!pending) completed.push({ ...stepRef(step2), status: outcome.status, operationStatus: outcome.operationStatus });
          }
        } catch (error) {
          const failure = error instanceof ToolError ? error : new ToolError(EXIT.azure, String(error));
          const notRun = steps.slice(index + 1).map(stepRef);
          if (failure.options.findings?.some((finding) => finding.code === "OutcomeUnknown")) {
            throw new ToolError(failure.exitCode, `Batch stopped at step ${index + 1} of ${steps.length}: ${failure.message}`, {
              data: { completed, unknown: stepRef(step2), notRun },
              findings: failure.options.findings,
              next: [...failure.options.next ?? [], "Read the unknown step's resource first. Include that step in a new batch only if the read shows the change is missing; then add the not-run steps."]
            });
          }
          throw new ToolError(failure.exitCode, `Batch stopped at step ${index + 1} of ${steps.length}: ${failure.message}`, {
            data: { completed, failed: { ...stepRef(step2), error: failure.message, detail: failure.options.data }, notRun },
            findings: failure.options.findings,
            next: [...failure.options.next ?? [], "Fix the failed step, then rerun a batch with only the failed and not-run steps. Completed steps are already applied."]
          });
        }
        if (pending) {
          return {
            summary: `Batch paused at step ${index + 1} of ${steps.length}: the write is still running.`,
            data: { completed, pending: stepRef(step2), notRun: steps.slice(index + 1).map(stepRef) },
            findings: [pending],
            next: ["Do not resend the pending write. Check it until it reports Succeeded, then run a batch with only the not-run steps. If it fails, fix it and include it again."]
          };
        }
      }
      return {
        summary: `${completed.length} of ${steps.length} steps succeeded.`,
        data: { completed },
        findings: [],
        next: boolFlag(args, "lean") ? [] : ["Verify the end state with one read (for example `app inspect` or one `rest GET`); do not repeat the writes."]
      };
    }
  }
];

// src/tools/app/commands/slots.ts
var SWAP_WAIT_MS = 9e5;
var HOST_POLL_MS = 1e4;
var RESYNC_WAIT_MS = 2e4;
function slotName(target) {
  return target.slot ?? "production";
}
function productionOf(app) {
  return { ...app, id: app.siteId, slot: void 0, label: app.name, ref: `--app ${app.name}` };
}
async function contentShareOf(client, target) {
  const settings = await tryRead(() => client.arm("POST", `${target.id}/config/appsettings/list`, WEB_API_VERSION, { idempotent: true }));
  return settings?.properties.WEBSITE_CONTENTSHARE || void 0;
}
async function activeBuild(client, site) {
  const scm = site && scmHost(site);
  if (!scm) return void 0;
  const deployments = await tryRead(() => client.request("GET", `https://${scm}/api/deployments`, SCM_RESOURCE));
  return deployments?.find((item) => item.active)?.id;
}
function sharedShareFindings(states) {
  const byShare = /* @__PURE__ */ new Map();
  for (const state of states) if (state.contentShare) byShare.set(state.contentShare, [...byShare.get(state.contentShare) ?? [], state.name]);
  return [...byShare.values()].filter((names) => names.length > 1).map((names) => ({
    severity: "warning",
    code: "SharedContentShare",
    message: `${names.join(" and ")} use the same WEBSITE_CONTENTSHARE, so they share one content file share; deploying to one slot changes the other.`,
    fix: `Give each slot its own share: \`settings set --slot <s> --name WEBSITE_CONTENTSHARE --value <unique-name> --sticky\` (lowercase, max 63 chars), then deploy again.`
  }));
}
async function readSlot(client, target) {
  const [site, host, contentShare] = await Promise.all([
    tryRead(() => client.arm("GET", target.id, WEB_API_VERSION)),
    tryRead(() => readHostStatus(client, target)),
    contentShareOf(client, target)
  ]);
  return { target, site, host, contentShare };
}
async function keyVaultFindings(client, target) {
  const refs = await tryRead(() => client.arm("GET", `${target.id}/config/configreferences/appsettings`, WEB_API_VERSION));
  return (refs?.value ?? []).filter((ref) => ref.properties.status && ref.properties.status !== "Resolved").map((ref) => ({
    severity: "error",
    code: "KeyVaultReferenceUnresolved",
    message: `${slotName(target)}: ${ref.name.split("/").pop()} is ${ref.properties.status}. ${ref.properties.details ?? ""}`.trim(),
    fix: `Slots have their own managed identity. Grant this slot's identity "Key Vault Secrets User" on the vault, then run \`settings list ${target.ref}\`.`
  }));
}
function sameName(a, b) {
  return (a ?? "").toLowerCase() === b.toLowerCase();
}
var slotsCommands = [
  {
    name: "slots list",
    usage: "slots list --app <name|id>",
    description: "List production and deployment slots with state, host name, sticky (slot) setting names, and content-share conflicts.",
    details: ["stickySettings are the names that stay with their slot during a swap (config/slotConfigNames). Values are never printed."],
    handler: async (args, { client }) => {
      const app = await appTarget(client, args);
      const production = productionOf(app);
      const [site, slots, sticky] = await Promise.all([
        client.arm("GET", production.id, WEB_API_VERSION),
        client.arm("GET", `${production.id}/slots`, WEB_API_VERSION),
        tryRead(() => client.arm("GET", `${production.id}/config/slotConfigNames`, WEB_API_VERSION))
      ]);
      const targets = [
        { target: production, site },
        ...slots.value.map((slot) => ({ target: withSlot(production, slot.name.split("/").pop() ?? slot.name), site: slot }))
      ];
      const shares = await Promise.all(targets.map((item) => contentShareOf(client, item.target)));
      const rows = targets.map((item, index) => ({
        name: slotName(item.target),
        state: item.site.properties.state,
        hostName: item.site.properties.defaultHostName,
        contentShare: shares[index],
        lastSwap: item.site.properties.slotSwapStatus ?? void 0
      }));
      const findings = sharedShareFindings(rows);
      return {
        summary: `${app.name}: ${rows.length} slot(s) including production.`,
        data: {
          slots: rows,
          stickySettings: { appSettings: sticky?.properties.appSettingNames ?? [], connectionStrings: sticky?.properties.connectionStringNames ?? [] }
        },
        findings,
        next: ["Swap with `slots swap --app <app> --slot <s>`; mark a setting slot-specific with `settings set ... --sticky`."]
      };
    }
  },
  {
    name: "slots swap",
    usage: "slots swap --app <name|id> --slot <source> [--target production] [--check-function <name>] [--wait 900] [--approve]",
    description: "Swap a slot into production (or --target) once, then verify the swap, both hosts, deployed builds, and Key Vault references.",
    details: [
      "Pre-checks: the source host must be Running; a shared WEBSITE_CONTENTSHARE is reported.",
      "Verification: slotSwapStatus on the target, both hosts Running, active deployment IDs before/after, Key Vault reference status on both slots.",
      "--check-function calls that function on both slots after the swap (HTTP triggers only). If a slot rejects its keys (401), the tool syncs that slot's triggers once and calls again.",
      "Rollback: run the same swap again."
    ],
    handler: async (args, context) => {
      const { client, sleep } = context;
      const source2 = stringFlag(args, "slot");
      if (!source2 || source2.toLowerCase() === "production") throw new ToolError(EXIT.usage, "Pass the source slot with --slot, for example --slot staging. Production is the default --target.");
      const targetName = stringFlag(args, "target") ?? "production";
      if (targetName.toLowerCase() === source2.toLowerCase()) throw new ToolError(EXIT.usage, "--slot and --target must differ.");
      const waitMs = intFlag(args, "wait", SWAP_WAIT_MS / 1e3, 1800) * 1e3;
      const from = await appTarget(client, args);
      const to = withSlot(productionOf(from), targetName);
      const command = `slots swap ${from.ref}${to.slot ? ` --target ${to.slot}` : ""}`;
      const [before, after] = await Promise.all([readSlot(client, from), readSlot(client, to)]);
      const findings = sharedShareFindings([{ name: slotName(from), contentShare: before.contentShare }, { name: slotName(to), contentShare: after.contentShare }]);
      if (!before.site) throw new ToolError(EXIT.usage, `Slot ${from.label} was not found.`, { next: [`Run \`slots list --app ${from.name}\`.`] });
      if (before.host?.state !== "Running") {
        throw new ToolError(EXIT.precheck, `${from.label} host is ${before.host?.state ?? "unreachable"}; swapping it would put a broken build into ${slotName(to)}.`, {
          findings,
          next: [`Fix the source first: \`host status ${from.ref}\`, \`logs query ${from.ref} --preset errors\`.`]
        });
      }
      if (after.host?.state !== "Running") findings.push({ severity: "warning", code: "TargetHostNotRunning", message: `${to.label} host is ${after.host?.state ?? "unreachable"} before the swap.` });
      const step2 = { action: `swap ${slotName(from)} into ${slotName(to)}`, method: "POST", url: `${from.id}/slotsswap?api-version=${WEB_API_VERSION}`, body: { targetSlot: slotName(to), preserveVnet: true } };
      requireApproval(args, command, {
        risk: "R2",
        impact: `Swap ${from.label} into ${to.label}. Traffic on ${to.label} moves to the build now in ${slotName(from)}; non-sticky settings move with the code. Brief cold start on both slots.`,
        steps: [step2],
        rollback: command
      }, findings);
      const builds = { before: { [slotName(to)]: await activeBuild(client, after.site), [slotName(from)]: await activeBuild(client, before.site) }, after: {} };
      const started = context.now().getTime();
      await writeArm(context, step2, `slots list --app ${from.name}`, waitMs);
      const targetSite = await client.arm("GET", to.id, WEB_API_VERSION);
      const status = targetSite.properties.slotSwapStatus;
      const swapRecorded = sameName(status?.sourceSlotName, slotName(from)) && sameName(status?.destinationSlotName, slotName(to));
      const hosts = await Promise.all([from, to].map((target) => waitFor(() => tryRead(() => readHostStatus(client, target)), (value) => value.state === "Running", { sleep, waitMs: 18e4, intervalMs: HOST_POLL_MS })));
      builds.after[slotName(to)] = await activeBuild(client, targetSite);
      builds.after[slotName(from)] = await activeBuild(client, before.site);
      if (!swapRecorded) findings.push({ severity: "warning", code: "SwapNotRecorded", message: `${to.label} does not show this swap in slotSwapStatus yet (${JSON.stringify(status ?? null)}).`, fix: `Do not swap again. Run \`slots list --app ${from.name}\` in a minute.` });
      const moved = builds.before[slotName(from)] && builds.after[slotName(to)] ? builds.before[slotName(from)] === builds.after[slotName(to)] : void 0;
      if (moved === false) findings.push({ severity: "warning", code: "BuildNotMoved", message: `${slotName(to)} now reports build ${builds.after[slotName(to)]}, expected ${builds.before[slotName(from)]}.`, fix: "Check `deployments list` on both slots." });
      hosts.forEach((host, index) => {
        const target = index === 0 ? from : to;
        if (!host.done) findings.push({ severity: "error", code: "HostNotRunning", message: `${target.label} host is ${host.value?.state ?? "unreachable"} after the swap.`, fix: `Run \`host status ${target.ref}\` and \`logs query ${target.ref} --preset errors\`.` });
      });
      findings.push(...await keyVaultFindings(client, to), ...await keyVaultFindings(client, from));
      let checks;
      const checkFunction = stringFlag(args, "check-function");
      if (checkFunction) {
        checks = [];
        for (const target of [to, from]) {
          let outcome = await tryRead(() => invokeFunction(context, target, checkFunction, {}));
          let resynced;
          if (outcome?.findings.some((finding) => finding.code === "KeyRejected")) {
            await client.arm("POST", `${target.id}/syncfunctiontriggers`, WEB_API_VERSION);
            await sleep(RESYNC_WAIT_MS);
            outcome = await tryRead(() => invokeFunction(context, target, checkFunction, {}));
            resynced = true;
            const fixed = !outcome?.findings.some((finding) => finding.code === "KeyRejected");
            if (fixed) findings.push({ severity: "info", code: "KeysResynced", message: `${target.label} rejected its keys after the swap; syncing triggers fixed it.` });
          }
          checks.push({ slot: slotName(target), status: outcome?.result.status, elapsedMs: outcome?.result.elapsedMs, body: outcome?.result.body, ...resynced ? { resynced } : {} });
          findings.push(...outcome?.findings ?? []);
        }
      }
      const verified = swapRecorded && hosts.every((host) => host.done);
      return {
        summary: verified ? `Swapped ${from.label} into ${to.label}; both hosts are Running.` : `Swap of ${from.label} into ${to.label} completed but verification is incomplete (see findings).`,
        data: { verified, swap: status, elapsedSeconds: Math.round((context.now().getTime() - started) / 1e3), builds, checks, rollback: command },
        findings,
        next: boolFlag(args, "approve") ? [`Roll back if needed: \`${command} --approve\`.`] : void 0
      };
    }
  }
];

// src/tools/app/commands/templates.ts
import { existsSync as existsSync11, mkdirSync as mkdirSync4, readdirSync as readdirSync7, writeFileSync as writeFileSync5 } from "node:fs";
import { dirname as dirname2, join as join14, relative as relative5, resolve as resolve7, sep as sep3 } from "node:path";

// src/tools/app/tarball.ts
import { gunzipSync as gunzipSync2 } from "node:zlib";
var BLOCK = 512;
var MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
var MAX_FILES2 = 5e3;
function readString(block, offset, length) {
  const slice = block.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString("utf-8");
}
function readOctal(block, offset, length) {
  const text = readString(block, offset, length).trim();
  return text ? parseInt(text, 8) : 0;
}
function paxPath(data) {
  let offset = 0;
  let path;
  while (offset < data.length) {
    const space = data.indexOf(32, offset);
    if (space === -1) break;
    const length = Number(data.subarray(offset, space).toString("utf-8"));
    if (!Number.isInteger(length) || length <= 0) break;
    const record2 = data.subarray(space + 1, offset + length - 1).toString("utf-8");
    const eq = record2.indexOf("=");
    if (eq !== -1 && record2.slice(0, eq) === "path") path = record2.slice(eq + 1);
    offset += length;
  }
  return path;
}
function safeRelative(path) {
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  if (path.startsWith("/") || path.includes("\\") || /^[a-zA-Z]:/.test(path) || parts.some((part) => part === "..")) {
    throw new Error(`Unsafe path in template archive: ${path}`);
  }
  return parts.join("/");
}
function extractTarGz(archive, folder) {
  const tar = gunzipSync2(archive, { maxOutputLength: MAX_UNPACKED_BYTES });
  const prefix = safeRelative(folder);
  const files = [];
  let offset = 0;
  let nextPath;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const size = readOctal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 48);
    const data = tar.subarray(offset + BLOCK, offset + BLOCK + size);
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "x") {
      nextPath = paxPath(data);
      continue;
    }
    if (type === "L") {
      nextPath = readString(data, 0, data.length);
      continue;
    }
    if (type === "g") continue;
    const ustarPrefix = readString(header, 345, 155);
    const name = nextPath ?? (ustarPrefix ? `${ustarPrefix}/${readString(header, 0, 100)}` : readString(header, 0, 100));
    nextPath = void 0;
    if (type !== "0" && type !== "7") continue;
    const withoutTop = name.split("/").slice(1).join("/");
    const relative6 = safeRelative(withoutTop);
    if (!relative6) continue;
    let path = relative6;
    if (prefix) {
      if (!relative6.startsWith(`${prefix}/`)) continue;
      path = relative6.slice(prefix.length + 1);
    }
    files.push({ path, content: Buffer.from(data) });
    if (files.length > MAX_FILES2) throw new Error(`The template archive has more than ${MAX_FILES2} files.`);
  }
  return files;
}

// src/tools/app/commands/templates.ts
var MANIFEST_SOURCES = [
  { name: "cdn", url: "https://cdn.functions.azure.com/public/templates-manifest/manifest.json" },
  { name: "github", url: "https://raw.githubusercontent.com/Azure/azure-functions-templates/dev/Functions.Templates/Template-Manifest/manifest.json" }
];
var HOSTED_SKILLS = "hosted-skills";
var LIST_LIMIT = 40;
var STAGE_ROOT = join14(".azure-functions", "templates");
var IGNORED_ENTRIES = /* @__PURE__ */ new Set([".git", ".azure-functions"]);
var MANIFEST_LANGUAGES = {
  python: ["Python"],
  node: ["JavaScript", "TypeScript"],
  javascript: ["JavaScript"],
  typescript: ["TypeScript"],
  dotnet: ["CSharp"],
  java: ["Java"],
  go: ["Go"],
  powershell: ["PowerShell"]
};
var PLACEHOLDERS = {
  Python: ["pythonVersion"],
  JavaScript: ["nodeVersion"],
  TypeScript: ["nodeVersion"],
  Java: ["javaVersion"],
  CSharp: ["dotnetVersion"],
  PowerShell: ["powershellVersion"],
  Go: ["goVersion"]
};
async function fetchManifest(fetch2) {
  const failures = [];
  for (const source2 of MANIFEST_SOURCES) {
    try {
      const response = await fetch2(source2.url, { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(2e4) });
      if (response.status !== 200) {
        failures.push(`${source2.name}: HTTP ${response.status}`);
        continue;
      }
      const body = JSON.parse(await response.text());
      if (!Array.isArray(body.templates)) {
        failures.push(`${source2.name}: no templates array`);
        continue;
      }
      return { version: String(body.version ?? "unknown"), source: source2.name, runtimeVersions: body.runtimeVersions ?? {}, templates: body.templates };
    } catch (error) {
      failures.push(`${source2.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new ToolError(EXIT.precheck, "Could not download the Azure Functions template manifest.", {
    data: failures,
    next: ["Check network access to cdn.functions.azure.com or raw.githubusercontent.com, then retry."]
  });
}
function manifestLanguages(raw) {
  const key = raw.toLowerCase();
  const languages2 = MANIFEST_LANGUAGES[key] ?? MANIFEST_LANGUAGES[normalizeLanguage(raw) ?? ""];
  if (!languages2) throw new ToolError(EXIT.usage, `Unknown --lang "${raw}". Use python, node, typescript, javascript, dotnet, java, go, or powershell.`);
  return languages2;
}
function isHostedSkills(template) {
  return (template.categories ?? []).includes(HOSTED_SKILLS);
}
function searchable(template) {
  return [template.id, template.displayName, template.shortDescription, template.resource, ...template.tags ?? [], ...template.categories ?? []].filter(Boolean).join(" ").toLowerCase();
}
function byPriority(a, b) {
  return (a.priority ?? 99) - (b.priority ?? 99) || a.id.localeCompare(b.id);
}
function suggestions(templates, id) {
  const words = id.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return templates.map((template) => ({ id: template.id, score: words.filter((word) => template.id.toLowerCase().includes(word)).length })).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 5).map((entry) => entry.id);
}
function tarballUrl(template) {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(template.repositoryUrl);
  if (!match) throw new ToolError(EXIT.unsupported, `Template ${template.id} is not hosted on github.com (${template.repositoryUrl}).`);
  const ref = (template.gitRef || "HEAD").split("/").map(encodeURIComponent).join("/");
  return `https://codeload.github.com/${match[1]}/${match[2]}/tar.gz/${ref}`;
}
async function download(fetch2, template) {
  const url = tarballUrl(template);
  const response = await fetch2(url, { method: "GET", headers: {}, signal: AbortSignal.timeout(12e4) });
  if (response.status !== 200 || !response.arrayBuffer) {
    throw new ToolError(EXIT.failed, `Downloading template ${template.id} failed (HTTP ${response.status}).`, { data: { url }, next: ["Retry once. If it still fails, check access to codeload.github.com."] });
  }
  try {
    return extractTarGz(Buffer.from(await response.arrayBuffer()), template.folderPath || ".");
  } catch (error) {
    throw new ToolError(EXIT.failed, `Template ${template.id} could not be unpacked: ${error instanceof Error ? error.message : String(error)}`);
  }
}
function hasContent(dir) {
  return existsSync11(dir) && readdirSync7(dir).some((entry) => !IGNORED_ENTRIES.has(entry));
}
function fillPlaceholders(files, language, version) {
  if (!version) return files;
  const names = ["runtimeVersion", ...PLACEHOLDERS[language] ?? []];
  return files.map((file) => {
    if (file.content.includes(0)) return file;
    const text = file.content.toString("utf-8");
    const filled = names.reduce((current, name) => current.split(`{{${name}}}`).join(version), text);
    return filled === text ? file : { ...file, content: Buffer.from(filled, "utf-8") };
  });
}
function writeAll(target, files) {
  for (const file of files) {
    const path = resolve7(target, file.path);
    if (!path.startsWith(target + sep3)) throw new ToolError(EXIT.failed, `Refusing to write outside ${target}: ${file.path}`);
    if (existsSync11(path)) throw new ToolError(EXIT.precheck, `${relative5(target, path)} already exists; nothing was overwritten.`);
  }
  for (const file of files) {
    const path = resolve7(target, file.path);
    mkdirSync4(dirname2(path), { recursive: true });
    writeFileSync5(path, file.content, { flag: "wx" });
  }
}
var templatesCommands = [
  {
    name: "templates list",
    usage: "templates list [--lang python|node|typescript|dotnet|java|go|powershell] [--resource http|timer|blob|queue|...] [--iac bicep|terraform] [--search <words>] [--all]",
    description: "List official Azure Functions project templates from the template manifest. Pick an id here; never guess one.",
    details: [
      "Rows: id, displayName, language, resource, iac, summary. Sorted by manifest priority; the first row per filter is the recommended starter.",
      "data.runtimeVersions shows supported, preview, deprecated, and default language versions for Azure Functions.",
      `Hosted Skills templates are hidden; use the Hosted Skills skill for them. Shows ${LIST_LIMIT} rows unless --all.`
    ],
    handler: async (args, context) => {
      const manifest2 = await fetchManifest(context.fetch);
      const lang = stringFlag(args, "lang");
      const languages2 = lang ? manifestLanguages(lang) : void 0;
      const resource = stringFlag(args, "resource")?.toLowerCase();
      const iac = stringFlag(args, "iac")?.toLowerCase();
      const words = (stringFlag(args, "search") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const matches = manifest2.templates.filter((template) => (!languages2 || languages2.includes(template.language)) && (!resource || template.resource?.toLowerCase() === resource) && (!iac || template.iac?.toLowerCase() === iac) && words.every((word) => searchable(template).includes(word)));
      const hidden = matches.filter(isHostedSkills).length;
      const visible = matches.filter((template) => !isHostedSkills(template)).sort(byPriority);
      const shown = boolFlag(args, "all") ? visible : visible.slice(0, LIST_LIMIT);
      const findings = [];
      if (hidden) findings.push({ severity: "info", code: "HostedSkillsTemplatesHidden", message: `${hidden} Hosted Skills template(s) hidden; use the Hosted Skills skill for those.` });
      if (shown.length < visible.length) findings.push({ severity: "info", code: "Truncated", message: `Showing ${shown.length} of ${visible.length}; narrow with --lang, --resource, or --search, or pass --all.` });
      const runtimeVersions = Object.fromEntries(Object.entries(manifest2.runtimeVersions).filter(([name]) => !languages2 || languages2.includes(name)));
      return {
        summary: `${visible.length} template(s) match (manifest ${manifest2.version}).`,
        data: {
          manifest: { version: manifest2.version, source: manifest2.source },
          runtimeVersions,
          templates: shown.map((template) => ({
            id: template.id,
            displayName: template.displayName,
            language: template.language,
            resource: template.resource,
            iac: template.iac,
            summary: template.shortDescription
          }))
        },
        findings,
        next: visible.length ? ["Run `templates get <id> --dir <folder>` with an id from this list."] : ["Broaden the filters, or run `templates list` without --search."]
      };
    }
  },
  {
    name: "templates get",
    usage: "templates get <id> [--dir .] [--stage] [--runtime-version <v>] [--dry-run]",
    description: "Download a template. Writes a new project into an empty --dir; otherwise stages it under .azure-functions/templates/<id> for you to merge.",
    details: [
      "Downloads the pinned gitRef from GitHub in one request (no API rate limit) and keeps only the template folder.",
      "Never overwrites files. --stage forces staging even into an empty folder.",
      "Fills {{runtimeVersion}} and language placeholders such as {{pythonVersion}} with --runtime-version or the manifest default.",
      "A staged copy includes .template.json with the source; merge only the function code and settings you need (see playbooks/create.md)."
    ],
    handler: async (args, context) => {
      const id = args.positionals[0];
      if (!id) throw new ToolError(EXIT.usage, "Missing template id. Run `templates list` to find one.");
      const dir = resolve7(stringFlag(args, "dir") ?? process.cwd());
      const manifest2 = await fetchManifest(context.fetch);
      const template = manifest2.templates.find((entry) => entry.id === id);
      if (!template) {
        throw new ToolError(EXIT.usage, `Unknown template "${id}". Use an id from \`templates list\`.`, { data: suggestions(manifest2.templates, id) });
      }
      const staged = boolFlag(args, "stage") || hasContent(dir);
      const target = staged ? join14(dir, STAGE_ROOT, template.id) : dir;
      if (staged && existsSync11(target)) {
        throw new ToolError(EXIT.precheck, `${relative5(dir, target)} already exists from an earlier run.`, { next: [`Merge from that copy, or delete ${target} and rerun.`] });
      }
      const findings = [];
      const versions = manifest2.runtimeVersions[template.language] ?? {};
      const runtimeVersion = stringFlag(args, "runtime-version") ?? versions.default;
      if (runtimeVersion && versions.deprecated?.includes(runtimeVersion)) {
        findings.push({ severity: "warning", code: "RuntimeVersionDeprecated", message: `${template.language} ${runtimeVersion} is deprecated on Azure Functions.`, fix: `Use ${versions.default ?? "a supported version"}.` });
      } else if (runtimeVersion && versions.preview?.includes(runtimeVersion)) {
        findings.push({ severity: "warning", code: "RuntimeVersionPreview", message: `${template.language} ${runtimeVersion} is in preview on Azure Functions.` });
      } else if (runtimeVersion && versions.supported && !versions.supported.includes(runtimeVersion)) {
        findings.push({ severity: "warning", code: "RuntimeVersionUnknown", message: `${template.language} ${runtimeVersion} is not in the manifest's supported list (${versions.supported.join(", ")}).` });
      }
      const files = fillPlaceholders(await download(context.fetch, template), template.language, runtimeVersion);
      if (!files.length) throw new ToolError(EXIT.failed, `Template ${template.id} has no files under "${template.folderPath}".`);
      const dryRun = boolFlag(args, "dry-run");
      if (!dryRun) {
        mkdirSync4(target, { recursive: true });
        writeAll(resolve7(target), files);
        if (staged) {
          const source2 = { id: template.id, repositoryUrl: template.repositoryUrl, gitRef: template.gitRef, folderPath: template.folderPath, manifestVersion: manifest2.version, fetchedAt: context.now().toISOString() };
          writeFileSync5(join14(target, ".template.json"), `${JSON.stringify(source2, null, 2)}
`);
        }
      }
      const paths = files.map((file) => file.path).sort();
      const mode = staged ? "staged" : "new";
      return {
        summary: `${dryRun ? "Would write" : "Wrote"} ${files.length} file(s) from ${template.id} to ${target} (${mode}).`,
        data: {
          mode,
          dir: target,
          dryRun,
          files: files.length,
          runtimeVersion,
          template: { id: template.id, language: template.language, repositoryUrl: template.repositoryUrl, gitRef: template.gitRef, folderPath: template.folderPath || "." },
          paths: paths.slice(0, 60)
        },
        findings,
        next: staged ? [`Follow playbooks/create.md (existing project): copy only the needed function code, settings, and dependencies from ${target}; keep the project's programming model and infra.`] : [`Follow playbooks/create.md: run \`env check --dir "${dir}"\`, then build and run the app locally.`]
      };
    }
  }
];

// src/tools/app/cli.ts
var COMMANDS = [...envCommands, ...templatesCommands, ...localCommands, ...infraCommands, ...deployCommands, ...docsCommands, ...readCommands, ...checkCommands, ...migrateCommands, ...monitorCommands, ...logStreamCommands, ...invokeCommands, ...settingsCommands, ...opsCommands, ...deleteCommands, ...slotsCommands, ...networkCommands, ...restCommands];
var BOOLEAN_FLAGS = /* @__PURE__ */ new Set(["lean", "help", "approve", "all", "full", "create-subnet", "create-vnet", "connection-string", "sticky", "stage", "dry-run", "start-azurite", "keep-azurite", "no-install", "offline", "delete-empty-plan"]);
var FALLBACK = [
  "Fall back to REST now: `docs search <task>` then `docs get <id>` for a recipe, `api find <words>` for the operation, then `rest <METHOD> <path>`.",
  "Writes still need a plan and user approval. Never guess a URL."
];
function help() {
  return {
    summary: "functions: Azure Functions operations over Azure REST APIs. Output is JSON; exit codes: 0 ok, 2 usage, 3 unsupported (fall back to REST), 4 Azure error, 5 approval needed, 6 pre-check failed. Every --app command also takes --slot <name>, --resource-group, and --subscription. Run `<command> --help` for output fields and limits.",
    data: COMMANDS.map((command) => ({ usage: command.usage, description: command.description }))
  };
}
function findCommand(positionals) {
  for (const words of [2, 1]) {
    const name = positionals.slice(0, words).join(" ");
    const spec = COMMANDS.find((command) => command.name === name);
    if (spec) return { spec, rest: positionals.slice(words) };
  }
  return void 0;
}
var GLOBAL_FLAGS = { lean: "[--lean]", help: "[--help]" };
var APP_FLAGS = { slot: "[--slot <name>]", "resource-group": "[--resource-group <name>]", subscription: "[--subscription <id>]" };
function namedFlags(spec) {
  return [...spec.usage.matchAll(/--([a-z][a-z0-9-]*)/g)].map((match) => match[1]);
}
function commonFlags(named) {
  return named.includes("app") ? { ...GLOBAL_FLAGS, ...APP_FLAGS } : GLOBAL_FLAGS;
}
function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}
function checkFlags(spec, flags) {
  const named = namedFlags(spec);
  const allowed = /* @__PURE__ */ new Set([...Object.keys(commonFlags(named)), ...named]);
  const unknown = [...flags.keys()].filter((name) => !allowed.has(name));
  if (!unknown.length) return;
  const hints = unknown.map((name) => {
    const close = [...allowed].filter((candidate) => candidate.startsWith(name) || name.startsWith(candidate) || distance(name, candidate) <= 2);
    return close.length ? `--${name} (did you mean --${close.join(" or --")}?)` : `--${name}`;
  });
  throw new ToolError(EXIT.usage, `Unknown flag for ${spec.name}: ${hints.join(", ")}. Usage: ${spec.usage}`);
}
async function runCli(argv, deps) {
  let commandName = argv.filter((arg) => !arg.startsWith("--")).slice(0, 2).join(" ") || "help";
  try {
    const args = parseArgs(argv, BOOLEAN_FLAGS);
    const lean = args.flags.get("lean") === true;
    if (args.positionals.length === 0 || args.positionals[0] === "help") {
      return { exitCode: EXIT.ok, output: successEnvelope("help", help()) };
    }
    const match = findCommand(args.positionals);
    if (!match) {
      throw new ToolError(EXIT.unsupported, `"${args.positionals.slice(0, 2).join(" ")}" is not a functions command.`, {
        data: COMMANDS.map((command) => command.name),
        next: FALLBACK
      });
    }
    commandName = match.spec.name;
    if (args.flags.get("help") === true) {
      return {
        exitCode: EXIT.ok,
        output: successEnvelope(commandName, {
          summary: match.spec.description,
          data: { usage: match.spec.usage, details: match.spec.details, commonFlags: Object.values(commonFlags(namedFlags(match.spec))).join(" ") }
        })
      };
    }
    checkFlags(match.spec, args.flags);
    const context = { client: new AzureClient(deps), run: deps.run ?? runCommand, platform: deps.platform ?? process.platform, local: deps.local ?? createLocalDeps(), referencesDir: deps.referencesDir, assetsDir: deps.assetsDir, now: deps.now, sleep: deps.sleep, fetch: deps.fetch, readInput: deps.readInput };
    const result3 = await match.spec.handler({ ...args, positionals: match.rest }, context);
    const envelope = successEnvelope(commandName, result3);
    return { exitCode: EXIT.ok, output: lean ? envelope.data ?? null : envelope };
  } catch (error) {
    return { exitCode: exitCodeOf(error), output: toErrorEnvelope(commandName, error) };
  }
}
function exitCodeOf(error) {
  return error instanceof ToolError ? error.exitCode : EXIT.failed;
}
function toErrorEnvelope(command, error) {
  if (error instanceof ToolError) {
    const next = error.options.next ?? (error.exitCode === EXIT.azure ? azureNext(command) : []);
    return errorEnvelope(command, error.exitCode, error.message, { ...error.options, next });
  }
  const message = error instanceof Error ? error.message : String(error);
  return errorEnvelope(command, EXIT.failed, `Unexpected failure: ${scrubText(message)}`, { next: FALLBACK });
}
function azureNext(command) {
  return command.startsWith("docs") || command.startsWith("api") ? [] : ["Follow the findings. For a read, you may retry once with `rest GET <path>`. Never resend a write until `changes` or a GET shows it did not apply."];
}

// src/tools/app/main.ts
var referencesDir = process.env.FUNCTIONS_APP_REFERENCES_DIR ?? fileURLToPath(new URL("../references/", import.meta.url));
var assetsDir = process.env.FUNCTIONS_APP_ASSETS_DIR ?? fileURLToPath(new URL("../assets/", import.meta.url));
async function readInput(source2) {
  if (source2 !== "-") return readFile(source2, "utf-8");
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf-8");
}
if (typeof fetch !== "function") {
  const envelope = errorEnvelope("startup", EXIT.unsupported, `Node.js ${process.version} has no fetch; this tool needs Node.js 18 or later.`, {
    next: ["Fall back to REST with `az rest` and the recipes in references/ (quote URLs that contain &)."]
  });
  process.stdout.write(`${JSON.stringify(envelope, null, 2)}
`);
  process.exit(EXIT.unsupported);
}
var result2 = await runCli(process.argv.slice(2), {
  fetch: (url, init) => fetch(url, init),
  getToken: createTokenProvider(),
  sleep: (ms) => new Promise((resolve8) => setTimeout(resolve8, ms)),
  referencesDir,
  assetsDir,
  now: () => /* @__PURE__ */ new Date(),
  readInput
});
process.stdout.write(`${JSON.stringify(result2.output, null, 2)}
`);
process.exitCode = result2.exitCode;
