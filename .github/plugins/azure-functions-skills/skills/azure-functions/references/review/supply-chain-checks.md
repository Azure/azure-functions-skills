# Supply chain security checks

Load this reference when the project has a `package.json`, `requirements.txt`, `pom.xml`, or other dependency manifest. Do the baseline file checks first. Then do the semantic checks. The baseline checks `lifecycle-scripts`, `unpinned-prod-deps`, `missing-lockfile`, and `install-script-deps` apply to Node.js projects. `tracked-secret-files` applies to all project types.

## Threat model

Observed package compromises include one or more of these behaviors. Do not assume a sequence:

1. Runs at **import time** or **install time** (not when called) so the developer just needs to install/import to be compromised
2. Uses **try/except: pass** style error suppression so nothing surfaces in logs
3. Downloads a **second-stage payload** from a C2 server (often a domain registered days before)
4. **Steals credentials** from the local filesystem, environment, cloud metadata, password managers
5. **Establishes persistence** via systemd, scheduled tasks, or shell init files
6. **Propagates** via AWS SSM, Kubernetes exec, SSH

The LLM checklist below targets the bridging step between "innocent looking package" and "exfiltrated credentials".

## Baseline file checks

| ID | Check | Severity | Finding |
|----|-------|----------|---------|
| `lifecycle-scripts` | `package.json` scripts | high | Check which command runs the hook. `prepare` and legacy `prepublish` can run during install. `postpack` runs during pack or publish, and `prepublishOnly` runs only during publish. Native builds can have an implicit install hook. |
| `unpinned-prod-deps` | Production dependency versions | medium | Parse the full dependency spec. Check ranges, tags, aliases, and mutable Git refs against the lockfile actually used. |
| `missing-lockfile` | Lockfile | medium | Missing or unused lockfile for the package manager and install command actually used |
| `install-script-deps` | Production dependencies with install scripts | info | Review explicit and implicit hooks against trusted upstream for the exact package version. Skip this check if `node_modules` is absent. Do not install dependencies to inspect them. |
| `tracked-secret-files` | Local secret files | high | Confirm tracked credentials. Distinguish placeholders and untracked exposure. Use `git ls-files` and `git check-ignore` to verify tracking and effective ignore rules. |

Native compilation and binary downloads can be legitimate. Do not exempt a package by name.

Revoke or rotate exposed secrets first. Stop tracking the secret file, and consider rewriting history only if residual exposure warrants the disruption.

## Checks the LLM should perform

### SC-101 — Module-load / import-time side effects

Look in source files for code that runs at module load that:

- Issues outbound HTTP/HTTPS requests
- Writes to `/tmp`, `~/.cache`, `/var/tmp`, `$LOCALAPPDATA\Temp`
- Spawns subprocesses (`subprocess.Popen`, `child_process.spawn`, `os.system`, `exec`, `eval`)
- Reads environment variables matching `*TOKEN*`, `*SECRET*`, `*KEY*`, `*PASSWORD*`

Module-load calls can delay or block startup. Inspect their purpose, data flow, and authorization. Location alone does not establish maliciousness or severity.

### SC-102 — Fetch-then-execute patterns

Flag any code that:

- Downloads a remote file and immediately runs/imports/loads it
- Decodes base64 or hex strings and passes them to `eval`, `exec`, `subprocess`, `Function()`, `vm.runInThisContext()`

Trace whether downloaded data reaches an execution sink without an integrity or provenance check. Keep live indicators out of examples as a repository precaution.

Severity: **critical**.

### SC-103 — Silent error suppression around suspicious operations

`try: ... except: pass` (Python) or `try { ... } catch {}` (JS/TS) wrapping network calls, file writes, or subprocess spawns is a classic stealth technique — the attacker wants the package to "just work" even when the payload fails.

Severity: **high** when combined with SC-101 or SC-102 in the same file; **medium** otherwise.

### SC-104 — Hardcoded C2-like URLs or IPs

Look for hostnames or IPs that:

- Do not match the project's documented inputs and destinations
- Are raw IPs (especially in unusual ranges)
- Use freshly-registered TLDs or numeric subdomains
- Are referenced only in modular-load code or string constants assembled from concatenation

Check who controls the destination and what data is sent. Neither a familiar domain nor invocation-time execution establishes safety.

### SC-105 — Credential collection patterns

Flag code that systematically reads files from any of these locations:

- `~/.aws/credentials`, Azure CLI credentials, `~/.config/gcloud/`. `~/.azure/accessTokens.json` is legacy ADAL; Azure CLI 2.30.0 and later use MSAL.
- `~/.ssh/`, `~/.kube/config`
- `~/.npmrc`, `~/.pypirc`, `~/.cargo/credentials`, `~/.docker/config.json`
- `~/.bash_history`, `~/.zsh_history`
- Browser session DBs, password manager DBs
- All `.env` files via recursive glob

Or that walks environment variables matching `*PASS*`, `*SECRET*`, `*TOKEN*`, `*KEY*`.

Or that calls cloud instance metadata services (`169.254.169.254`, IMDSv2 endpoints, `metadata.google.internal`).

Severity: **critical** when credential collection is unauthorized.

### SC-106 — Persistence installation

Flag code that:

- Writes to `~/.config/systemd/user/`, `~/.local/share/systemd/`
- Modifies `~/.bashrc`, `~/.zshrc`, `~/.profile`
- Creates Windows scheduled tasks via `schtasks` or `Register-ScheduledTask`
- Installs cron jobs via `crontab -e` or writes to `/etc/cron.d/`
- Creates launchd plists on macOS

Severity: **critical**.

### SC-107 — Lateral movement primitives

Flag code that:

- Calls `aws ssm send-command` programmatically with `AWS-RunShellScript`
- Calls `kubectl exec` programmatically on pods other than the current one
- Iterates over SSH known_hosts and attempts connections
- Spawns processes inside Docker containers via the Docker socket

Severity: **critical**.

### SC-108 — Anti-analysis / sandbox evasion

Flag code that conditionally executes based on:

- Locale checks (`LANG`, `LC_ALL` — e.g. exit if `ru_RU`)
- Timezone checks (e.g. exit if Moscow timezone, or only run in target geographies)
- CPU count checks (exit if `cpu_count <= 2`)
- Username checks (`getuser()` against `analyst`, `sandbox`, `vagrant`)
- Process name checks (`ps -ef` looking for debuggers)

Verify that the condition gates suspicious behavior. Locale and environment checks alone do not establish evasion.

### SC-109 — Hardcoded secrets in source

Flag any of:

- API keys, tokens, JWTs in string literals (`/[A-Za-z0-9_-]{40,}/` patterns near `key`, `token`, `secret`, `password` variable names)
- AWS access key IDs (`AKIA[0-9A-Z]{16}`) or secret access keys
- Real Azure storage account keys, including tracked keys in `local.settings.json`
- Database connection strings with embedded passwords
- Private keys (`-----BEGIN ... PRIVATE KEY-----`)

Severity: **critical**.

### SC-110 — Suspicious version downgrade or pinning of indirect deps

Pins and overrides can make installs repeatable. Compare resolved versions and provenance with a trusted baseline. Flag known-bad versions, unexpected provenance changes, and unjustified downgrades.

## Output schema

For each finding produced from this checklist, use:

```json
{
  "id": "SC-101" | "SC-102" | ...,
  "category": "security" | "supply-chain",
  "severity": "critical" | "high" | "medium" | "info",
  "status": "fail" | "warn",
  "title": "<short label>",
  "message": "<what was found, where, why it's suspicious>",
  "file": "<relative path>",
  "line": <line number if exact>,
  "recommendation": "<concrete fix or investigation step>"
}
```

## False positives to avoid

- Subprocesses can be legitimate at startup or invocation time. Verify purpose and authorization rather than using timing as a safety test.
- Modules that read `process.env` for known Azure Functions settings (`AzureWebJobsStorage`, `FUNCTIONS_WORKER_RUNTIME`, etc.) are normal.
- Check the exact package version and hook against trusted upstream, including for development dependencies that run during build.
- Locale/timezone checks for legitimate internationalization (formatting dates) are not anti-analysis.

## Cross-reference

- Background: StepSecurity analysis of the durabletask PyPI compromise (May 19, 2026)
- Generic guidance: [SLSA framework](https://slsa.dev/), npm provenance, PyPI Trusted Publishing
