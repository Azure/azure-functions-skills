# Go worker build and registration

Use this reference after confirming the app uses the Go worker. Confirm with its
`github.com/azure/azure-functions-golang-worker` dependency, `worker.Start` in source,
or `FUNCTIONS_CLI_NATIVE_LANGUAGE=go` in local configuration. Neither `native` nor
the presence of an executable proves the model. If the evidence conflicts, inspect
`host.json.customHandler` and the executable's source before changing settings.

The module path is lowercase (`github.com/azure/...`) although the GitHub repository is
`Azure/azure-functions-golang-worker`. Go module paths are case-sensitive; use the lowercase
form in `go get` and every import.

## Registration

Use the [Go developer reference](https://learn.microsoft.com/azure/azure-functions/functions-reference-go)
and the [Go worker documentation](https://azure.github.io/azure-functions-golang-worker/).
Check trigger support and signatures in the selected
[worker release](https://github.com/Azure/azure-functions-golang-worker/releases).
Event Hubs and Service Bus batch handlers use `app.EventHubBatch`,
`app.ServiceBusQueueBatch`, or `app.ServiceBusTopicBatch` with slices of the
corresponding message type. Match handler shape and cardinality.

Register triggers in code. Add a blank import for SDK-type factories that require it,
such as Go Blob. Generic host triggers need a compatible host extension.
Return HTTP responses with `http.ResponseWriter`. For unsupported additional input
bindings or non-HTTP output bindings, use the Azure SDK for Go. The
[`middleware/durabletask`](https://github.com/Azure/azure-functions-golang-worker/tree/main/middleware/durabletask)
module supports orchestration, activity, and the `durabletask.ClientInput()` input
binding. Verify the selected module, provider, extension, and release stage for the target.
The module requires Go 1.25+ and Durable Task extension 3.15.0+. Entities and
Flex worker-only container deployments do not support this integration.

## Build a Linux package

On Flex, use Core Tools v4.12 or later in the v4 series. Prefer `func pack`.
It targets Linux without changing the shell environment.
`func start` instead builds for the local OS: `bin\app.exe` on Windows and `bin/app`
on Linux or macOS. Do not package the local Windows executable for Azure.

If you use `func pack --no-build`, supply a Linux x64 binary at `bin/app`, including
on Windows. Check that the build succeeded before packaging. The binary must be
Linux ELF x64 and must not have an `.exe` extension.

Bash:

```bash
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o bin/app .
```

PowerShell:

```powershell
$previousCgo = $env:CGO_ENABLED
$previousGoos = $env:GOOS
$previousGoarch = $env:GOARCH
try {
    $env:CGO_ENABLED = '0'
    $env:GOOS = 'linux'
    $env:GOARCH = 'amd64'
    go build -o bin\app .
    if ($LASTEXITCODE -ne 0) { throw "Go build failed; do not package bin/app." }
} finally {
    $env:CGO_ENABLED = $previousCgo
    $env:GOOS = $previousGoos
    $env:GOARCH = $previousGoarch
}
```
