# Python HTTP streaming

Use this reference to enable streaming in a Python v2 Functions app.

1. Read [HTTP streams](https://learn.microsoft.com/en-us/azure/azure-functions/functions-bindings-http-webhook-trigger?pivots=programming-language-python#http-streams-1) and [Python 3.13+ updates](https://learn.microsoft.com/en-us/azure/azure-functions/functions-reference-python#python-313-updates). Use current support guidance, not the Preview label or old version examples in the [2024 announcement](https://techcommunity.microsoft.com/blog/azurecompute/azure-functions-support-for-http-streams-in-python-is-now-in-preview/4146697).
2. Use `check project --dir <folder>`, `lifecycle --lang python`, and the effective versions to confirm Python programming model v2, a currently supported Python version, and Functions runtime 4.34.1 or later. The historical Python 3.8 feature minimum is not a recommendation to use an unsupported language version.
3. Add `azurefunctions-extensions-http-fastapi` to `requirements.txt`; keep `azure-functions`. Import `Request` and `StreamingResponse` from `azurefunctions.extensions.http.fastapi`. These types follow the [Starlette `Request` API](https://starlette.dev/requests/) and the [FastAPI response classes](https://fastapi.tiangolo.com/reference/responses/); use those references when you adapt request and response code.
4. For Python 3.12 and earlier, set `PYTHON_ENABLE_INIT_INDEXING` to `"1"` in local settings. Propose the same Azure app setting through the configure playbook and apply it only with separate approval. Python 3.13 and later do not require a special app setting for HTTP streaming. Do not upgrade Python only to avoid this setting. Preserve unrelated settings. A missing setting typically fails at load with `FunctionLoadError: cannot load the <name> function: 'req' binding type "httpTrigger" and dataType "None" in function.json do not match the corresponding function parameter's Python type annotation "Request"`. The fix is this setting, not a code change.
5. Migrate **all HTTP functions in the same app**, including blueprints. Mixed old and streaming HTTP models are not supported. Use the extension `Request` and `req.query_params` instead of `req.params`. For JSON bodies, `await req.json()` is the usual replacement for `req.get_json()`; check the existing parsing and error contracts where the app depends on them. Adapt other request uses as needed. Keep routes, methods, authorization and function names.
6. Return `StreamingResponse(generator, media_type="text/event-stream")` for SSE. The generator must yield events as they become available. Do not collect it into a list or join all events before returning. Use async waits rather than `time.sleep` in async code. Handle cancellation and resource cleanup for long-lived streams. For small non-streamed bodies in other endpoints, use compatible `Response` or `JSONResponse` from the same extension; those endpoints do not need artificial chunking.

Response defaults change: unlike `func.HttpResponse`, the extension's base
`Response` does not set `text/plain` by default. For an existing text response,
set the media type explicitly:

```python
from azurefunctions.extensions.http.fastapi import Response

return Response(content=text, status_code=status, media_type="text/plain")
```

Preserve status, body and Content-Type for both success and error responses.
JSON and SSE responses retain their own media types; do not change them to text.

## Checks

1. Check registration, routes, methods and authorization for every HTTP function, including blueprints.
2. Check success and error status, body and Content-Type for each endpoint, not only the streaming endpoint.
3. Use a finite event source to check order, incremental delivery and termination without buffering.

Direct ASGI checks do not prove Functions host indexing, authentication enforcement,
or streaming through the network and proxy. Run `local verify --dir <folder>` for
local host evidence. Test Azure authentication and network behavior separately when
authorized. Report what remains unverified.

## Definition of done

These stable IDs are shared by planning, phase review, final review, and evaluation.
For each app and phase, record `pass`, `fail`, `blocked`, or `not-applicable`, with
artifact, proof, and applicability reason. N/A needs a condition below, not a tool or
permission gap.

| ID | Required condition | Evidence and applicability |
| --- | --- | --- |
| PS-01 | Prerequisites: Python programming model v2, a supported Python version, and Functions runtime 4.34.1 or later | Effective versions |
| PS-02 | `azurefunctions-extensions-http-fastapi` is in `requirements.txt`, and `azure-functions` stays | `requirements.txt` diff |
| PS-03 | `PYTHON_ENABLE_INIT_INDEXING=1` is set for Python 3.12 and earlier; other settings do not change | Settings diff; N/A for Python 3.13 and later |
| PS-04 | All HTTP functions in the app, including blueprints, use the extension types, with the same routes, methods, authorization, and names | Function inventory before and after |
| PS-05 | Each endpoint keeps status, body, and Content-Type for success and error responses | Tests for each endpoint |
| PS-06 | The streaming endpoint sends events in order, as they become available, and ends | Test with a finite event source |

When a Python language stage is requested or required, also apply `PY-POST-01` to
`PY-POST-03` from `docs get migrate/python-language`. Removing
`PYTHON_ENABLE_INIT_INDEXING` after a move to Python 3.13 or later needs approval.
