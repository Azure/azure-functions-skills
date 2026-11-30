# Playbook: create (local; R1 for files)

Use for: start a new Functions project, add a function or trigger to an existing project, or
pick an official sample. Deploying to Azure is [deploy.md](deploy.md).

## Docs first

Run `docs search <trigger> <language>` (for example `blob trigger python`) and `docs get <id>`
before you write trigger, binding, or `host.json` code. Programming models differ by language
and version (Python v2 decorators, Node.js v4 `app.*`, .NET isolated worker, Go worker).

## Steps

0. **Identify the existing programming model.** Before selecting a template, confirm the
   language and model from source and configuration. Preserve both when adding a function.
   For Go, inspect `host.json`, local runtime settings, source, and modules. A compiled
   executable or `native` alone does not identify the Go worker. If the evidence is missing
   or conflicts, resolve the model before editing. A new app has no model to preserve.
1. **Local tools.** `env check --dir <folder> [--lang <l>] [--plan <p>]`. Fix every `error`
   finding (show the install command) before you continue.
2. **Pick a template.** `templates list --lang <l> [--resource <r>] [--search <words>]`.
   Use only an `id` from the list; never guess one. Say which template you picked and why.
   Keep the runtime version from `data.runtimeVersions` (`default`) unless the user asks.
   For an existing Go custom handler, skip template retrieval and follow the Go guidance
   below before local verification.
3. **Get it.** `templates get <id> --dir <folder>`.
   - Empty folder: it writes a full project (code, `host.json`, `infra/`, `azure.yaml`).
   - Existing project: it stages the template under `.azure-functions/templates/<id>` and
     changes nothing else. Go to 4.
4. **Merge into an existing project** (staged copy only).
   - Keep the project's language, programming model, folder layout, and existing `infra/`.
     Never replace the project's IaC with the template's; copy only resources the new
     trigger needs, and show the diff.
   - Copy the function code, then add missing packages to the dependency file and missing
     settings to `local.settings.json` (`UseDevelopmentStorage=true` for local storage).
   - To add a function without a template: write it from the `docs get` example. Outside Go,
     `func new --template "<name>" --name <fn>` also works.
   - Delete the staged folder when the user is done with it.
5. **Run it locally.** `local verify --dir <folder>` installs dependencies, starts `func` on a
   free port, lists indexed functions, calls one eligible HTTP function if available, and stops the host.
   Check `data.invocation` and `NoHttpCall` to see whether it made a call. Add
   `--start-azurite` for storage triggers (exit 6 `AzuriteNotRunning`), `--invoke <fn>` to pick
   an HTTP function. On failure read `data.hostOutput` and fix the first error. Java (exit 3):
   `mvn clean package` then `mvn azure-functions:run`. To keep the host running for the user,
   run `func start` yourself.
6. **Next.** Deploy with [deploy.md](deploy.md).

## Go

- **Existing Go custom handler.** Keep `host.json.customHandler`, runtime `custom`, and
  per-function `function.json`. Extend the existing dispatcher or HTTP-forwarding code and
  add the matching metadata. Do not merge worker templates. Use [migrate.md](migrate.md)
  only when the user explicitly requests migration.
- **Existing Go worker app.** Merge only the needed template code, dependencies, and
  settings, or add an `app.*` registration using the selected worker release's APIs. Add the
  blank import for an SDK-type factory that requires it, such as Go Blob. Do not create `function.json` or run
  `func new`, `func init`, or `go mod init`.
- **New Go app.** Use a Go worker template. If no suitable template can be retrieved, use
  `func init <project-name> --worker-runtime go` in an approved empty directory and register
  the requested trigger with the documented API. Do not substitute another trigger or
  language. Template infrastructure is not evidence that resources exist or permission to
  deploy.
- For the worker, set `FUNCTIONS_WORKER_RUNTIME=native` locally. Core Tools detects Go from `go.mod`.
  Pin a published compatible worker release; `v1.0.0` was the first GA release.
  The core worker requires Go 1.24+. Check each extension module's `go.mod` for higher
  minimums, such as Go 1.25. Run `env check --plan <p>` for the target's Core Tools minimum.
- `func start` builds for the local OS before starting the host. A compile error appears
  as a host start failure. Check `app.*` registrations and extension blank imports if no
  functions are indexed. See `docs get go-worker` for registration and build details.

## Guardrails

- Writing files is R1: say which folder and files change. `templates get` never overwrites;
  use `--dry-run` to preview.
- Never put secrets in code or committed files; `local.settings.json` stays out of git.
