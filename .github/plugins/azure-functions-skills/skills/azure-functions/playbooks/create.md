# Playbook: create (local; R1 for files)

Use for: start a new Functions project, add a function or trigger to an existing project, or
pick an official sample. Deploying to Azure is [deploy.md](deploy.md).

## Docs first

Run `docs search <trigger> <language>` (for example `blob trigger python`) and `docs get <id>`
before you write trigger, binding, or `host.json` code. Programming models differ by language
and version (Python v2 decorators, Node.js v4 `app.*`, .NET isolated worker, Go worker).

## Steps

1. **Local tools.** `env check --dir <folder> [--lang <l>] [--plan <p>]`. Fix every `error`
   finding (show the install command) before you continue.
2. **Pick a template.** `templates list --lang <l> [--resource <r>] [--search <words>]`.
   Use only an `id` from the list; never guess one. Say which template you picked and why.
   Keep the runtime version from `data.runtimeVersions` (`default`) unless the user asks.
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
   free port, lists indexed functions, calls one HTTP function, and stops the host. Add
   `--start-azurite` for storage triggers (exit 6 `AzuriteNotRunning`), `--invoke <fn>` to pick
   the function. On failure read `data.hostOutput` and fix the first error. Java (exit 3):
   `mvn clean package` then `mvn azure-functions:run`. To keep the host running for the user,
   run `func start` yourself.
6. **Next.** Deploy with [deploy.md](deploy.md).

## Go

- Use the Go worker: `FUNCTIONS_WORKER_RUNTIME=native` and `FUNCTIONS_CLI_NATIVE_LANGUAGE=go`
  in `local.settings.json`. Do not build a custom handler for new Go apps.
- There is no `func new` for Go; start from a Go template or the Go docs example.
- Go needs Core Tools 4.12+ (Flex) or 4.16+ (Premium/Dedicated); `env check --plan` tells you.

## Guardrails

- Writing files is R1: say which folder and files change. `templates get` never overwrites;
  use `--dry-run` to preview.
- Never put secrets in code or committed files; `local.settings.json` stays out of git.
