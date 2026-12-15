# Integration, messaging, and monitoring changes that affect Functions apps

These entries cover only how each change affects building or connecting an Azure Functions app. Confirm status and limits at the linked source before relying on an entry.

## Azure AI Gateway

- **Status:** GA as a managed service since 2026-11. It was in preview as the AI Gateway tier of API Management (last verified 2026-12)
- **What it is:** A gateway for shared access to AI models and MCP tools. A function can call the gateway with a stable model alias instead of keeping a provider endpoint and credentials for every model.
- **Applies when:** A function calls models through a shared gateway, or an agent needs governed access to a function hosted as an MCP server.
- **Watch for:** Fetch the quickstart before writing code. The runtime key in the quickstart grants access to the whole gateway, not just one model. Choose the backend network configuration when creating the gateway. It cannot be changed later.
- **Source:** https://learn.microsoft.com/azure/ai-gateway/quickstart-create-ai-gateway

## Unified model API in API Management

- **Status:** GA on v2 tiers since 2026-11. Classic tiers have early access through the AI Gateway Early release channel (last verified 2026-12)
- **What it is:** API Management accepts OpenAI Chat Completions requests and translates them to OpenAI Chat Completions or Anthropic Messages based on the configured model alias.
- **Applies when:** A function calls both OpenAI-compatible and Anthropic models and already uses API Management.
- **Watch for:** Fetch the Python OpenAI SDK sample in the guide before writing code. Point the SDK at the API Management endpoint and use the client-facing model alias. Configure provider credentials on the gateway separately from client authentication.
- **Source:** https://learn.microsoft.com/azure/api-management/unified-model-api

## Govern a Functions MCP server with API Management

- **Status:** GA since 2025-11 (last verified 2026-12)
- **What it is:** API Management can expose operations on an existing API as MCP tools, or proxy an existing MCP server and apply gateway policies to it.
- **Applies when:** An agent needs governed access to an HTTP-triggered Functions API or a Functions app that already speaks MCP.
- **Watch for:** Import an existing MCP server as an MCP endpoint, not as a REST API to convert into tools. Match the backend transport. Streamable HTTP is the default, but the linked Functions sample uses SSE. Fetch the guide and sample before writing code.
- **Source:** https://learn.microsoft.com/azure/api-management/expose-existing-mcp-server, https://learn.microsoft.com/en-us/samples/azure-samples/remote-mcp-apim-functions-python/remote-mcp-apim-functions-python/

## Event Grid MQTT webhook authentication

- **Status:** GA since 2025-10 (last verified 2026-12)
- **What it is:** An Event Grid namespace can call an HTTP-triggered function to authenticate an MQTT client at connection time. The function returns `decision` and, on allow, `clientAuthenticationName`.
- **Applies when:** MQTT device credentials need validation against a custom identity store or credential policy.
- **Watch for:** Use an HTTP trigger, not an Event Grid trigger. Validate the Microsoft Entra token from the namespace's managed identity separately from the MQTT client's credentials. Fetch the namespace quickstart and the webhook request and response examples before writing code.
- **Source:** https://learn.microsoft.com/azure/event-grid/authenticate-with-namespaces-using-webhook-authentication, https://learn.microsoft.com/azure/event-grid/mqtt-publish-and-subscribe-portal

## Recent enhancements

The model knows these features. Each line names what changed; fetch the link before ruling an option out.

- 2026-07 Application Insights can restrict access to prompts, responses, and tool calls in `AppGenAIContent`. Protecting that table does not protect copies in older telemetry tables (preview). https://learn.microsoft.com/azure/azure-monitor/app/protect-sensitive-content
- 2026-07 Event Hubs namespaces support Network Security Perimeter. Use Microsoft Entra authentication for same-perimeter and cross-perimeter access rules (GA). https://learn.microsoft.com/azure/event-hubs/network-security-perimeter
- 2026-06 Azure Monitor ingests metrics, logs, and traces from an OpenTelemetry Collector over OTLP with Microsoft Entra authentication. Use this when a function exports to a shared collector (GA). https://learn.microsoft.com/azure/azure-monitor/containers/opentelemetry-protocol-ingestion
- 2026-06 Azure Monitor can evaluate availability and latency objectives from metrics in an Azure Monitor workspace. Use a user-assigned managed identity to read the source metrics and write results (GA). https://learn.microsoft.com/azure/azure-monitor/fundamentals/service-level-indicators-create
- 2026-06 API Management can proxy a function's JSON-RPC Agent-to-Agent endpoint and publish its agent card (GA). https://learn.microsoft.com/azure/api-management/agent-to-agent-api
- 2026-06 API Management workspaces can use the built-in gateway on v2 tiers. Import the function's OpenAPI definition in the workspace instead of using direct Function App import (GA). https://learn.microsoft.com/azure/api-management/workspaces-overview
- 2026-06 API Management can apply AI gateway policies to Anthropic and Vertex AI endpoints called by functions (GA). https://learn.microsoft.com/azure/api-management/genai-gateway-capabilities
- 2026-04 Stripe can send events to an Event Grid partner topic. Subscribe an Event Grid-triggered function instead of writing a Stripe webhook (GA). https://learn.microsoft.com/azure/event-grid/subscribe-to-stripe-events
- 2026-04 Service Bus namespaces support Network Security Perimeter. Plan Function App connectivity before enforcing public access rules on the namespace (GA). https://learn.microsoft.com/azure/service-bus-messaging/network-security-perimeter
- 2026-03 Queue Storage supports Microsoft Entra user delegation SAS. A function that issues a queue SAS can sign it without the account key (GA). https://learn.microsoft.com/rest/api/storageservices/get-user-delegation-key-queue
