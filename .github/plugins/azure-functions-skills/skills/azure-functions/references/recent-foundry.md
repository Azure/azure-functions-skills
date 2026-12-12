# Microsoft Foundry changes that affect Functions apps

These entries cover only how each change affects building or connecting an Azure Functions app. Confirm status and limits at the linked source before relying on an entry.

## Hosted agents in Foundry Agent Service

- **Status:** GA since 2026-06 (last verified 2026-12)
- **What it is:** Foundry runs a custom agent container and manages its endpoint, scaling, and identity. The Functions app can call the agent instead of hosting its runtime.
- **Applies when:** Choosing where to run custom agent code, or calling a hosted agent from a function.
- **Watch for:** A hosted agent container implements a Foundry hosting protocol, not the Functions trigger and binding contract. Fetch the hosted agent quickstart before writing code.
- **Source:** https://learn.microsoft.com/azure/foundry/agents/quickstarts/quickstart-hosted-agent, https://learn.microsoft.com/azure/foundry/agents/concepts/hosted-agents

## External model gateways for Foundry Agent Service

- **Status:** Preview announced 2025-11. Check protocol support for the selected gateway and model (last verified 2026-12)
- **What it is:** A Foundry project connection routes the agent's model calls through Azure AI Gateway, Azure API Management, or a supported external gateway. The function still invokes the agent, not the model gateway.
- **Applies when:** A function calls a Foundry agent whose model traffic must follow a shared routing or access policy.
- **Watch for:** Responses routing needs an OpenAI v1 base URL ending in `/openai/v1`. The selected gateway connection and the model must both support the Responses API. Fetch the prompt agent quickstart and gateway configuration guide before writing code.
- **Source:** https://learn.microsoft.com/azure/foundry/agents/quickstarts/prompt-agent, https://learn.microsoft.com/azure/foundry/agents/how-to/ai-gateway

## Foundry visual workflow designer retirement

- **Status:** The visual designer and in-portal workflow execution are unsupported after 2026-12-01 (last verified 2026-12)
- **What it is:** Foundry moved multi-agent workflow authoring to a code-first model. Foundry still runs YAML-based workflows deployed as hosted agents.
- **Applies when:** A Functions app calls a Foundry workflow, or the user asks how to build a multi-agent workflow in the Foundry portal.
- **Do instead:** Use Microsoft Agent Framework and deploy the workflow as a hosted agent. Fetch the hosted workflow sample before writing code for the agent or its Functions caller.
- **Source:** https://learn.microsoft.com/azure/foundry/agents/concepts/workflow#migration-guide, https://github.com/microsoft-foundry/foundry-samples/tree/main/samples/csharp/hosted-agents/agent-framework/workflows

## Foundry Memory

- **Status:** Preview since 2025-11. Preview refresh announced 2026-06 (last verified 2026-12)
- **What it is:** A Foundry memory store persists and retrieves selected information across agent conversations. The current preview supports store-level retention defaults.
- **Applies when:** A function calls an agent that should remember user preferences or conversation facts across sessions.
- **Watch for:** Memory scope controls whose data is retrieved. Supply `scope` explicitly when you call the memory API directly. Fetch the persistent memory quickstart before writing code.
- **Source:** https://learn.microsoft.com/azure/foundry/agents/quickstarts/quickstart-memory-hosted-agent, https://learn.microsoft.com/azure/foundry/agents/how-to/memory-usage

## Foundry toolboxes

- **Status:** Unified tool catalog preview announced 2025-11 (last verified 2026-12)
- **What it is:** A toolbox publishes its own versioned MCP endpoint, and agents connect to that endpoint. Its tools point to a Functions MCP server. Multiple agents can reuse one toolbox.
- **Applies when:** More than one Foundry agent needs the same Functions tools or shared tool connection settings.
- **Watch for:** A toolbox does not turn an HTTP-triggered function into an MCP server. Verify the remote MCP endpoint and its authentication. Fetch the toolbox quickstart before writing code.
- **Source:** https://learn.microsoft.com/azure/foundry/agents/quickstarts/quickstart-toolbox-agent, https://learn.microsoft.com/azure/foundry/agents/how-to/tools/toolbox

## Agent-to-Agent endpoints in Foundry

- **Status:** A2A 1.0 GA for non-hosted agent endpoints. Native hosted-agent A2A passthrough is preview (last verified 2026-12)
- **What it is:** A Foundry agent can expose an Agent-to-Agent (A2A) endpoint. A function can discover its agent card and invoke it with A2A requests instead of using the Foundry client protocol.
- **Applies when:** A Functions app must call agents over a shared protocol rather than use a Foundry-specific client.
- **Watch for:** Select A2A 1.0 explicitly. A request without a version defaults to 0.3, which native hosted agents do not support. Fetch the incoming A2A and native hosted-agent samples before writing code.
- **Source:** https://learn.microsoft.com/azure/foundry/agents/how-to/enable-agent-to-agent-endpoint, https://learn.microsoft.com/azure/foundry/agents/how-to/host-agent-to-agent-server

## Foundry IQ knowledge bases

- **Status:** GA announced 2026-06. Query planning and answer synthesis are GA in Search REST API `2026-10-01`. Some features remain preview (last verified 2026-12)
- **What it is:** An Azure AI Search knowledge base retrieves content across configured sources. It can plan queries and return cited results or a synthesized answer.
- **Applies when:** A function retrieves grounding data for an app or calls a Foundry agent grounded in a knowledge base.
- **Watch for:** Check the API version and supported source types before replacing a custom retrieval path. Fetch the agentic retrieval quickstart before writing code.
- **Source:** https://learn.microsoft.com/azure/search/search-get-started-agentic-retrieval, https://learn.microsoft.com/azure/search/agentic-retrieval-overview

## Foundry Routines

- **Status:** Preview (last verified 2026-12)
- **What it is:** A project routine invokes an agent on a schedule, once at a specified time, or on a supported external event. Foundry queues the invocation and records the run.
- **Applies when:** A timer or event function would only forward a supported trigger to a Foundry agent.
- **Watch for:** Check the supported triggers before replacing a function. Routine dispatch does not support `AgentBlueprint` authentication. Fetch the scheduled-routine sample before writing code.
- **Source:** https://learn.microsoft.com/azure/foundry/agents/how-to/use-routines#create-and-test-a-scheduled-routine, https://learn.microsoft.com/azure/foundry/agents/concepts/routines

## Microsoft-Decision-1.1

- **Status:** GA (last verified 2026-12)
- **What it is:** A non-generative Foundry model. Given text, JSON, or images and typed questions, it returns a yes/no probability (`noul`), one label from a fixed set with probabilities (`choice`), or a position on an ordered scale (`score`). It writes no text or explanation.
- **Applies when:** A function classifies, routes, prioritizes, grades, or gates items, especially at high volume.
- **Do instead:** Call Microsoft-Decision-1.1 instead of prompting a generative model for a label. Its fixed response shape and probabilities need no output parsing. Escalate an item to a person or a generative model when the top probability is below a threshold you validated with labeled examples.
- **Watch for:** It gives no rationale. Use a generative model when the user needs an explanation or rewritten content. Deployment types are GlobalStandard, plus DataZoneStandard in some regions.
- **Source:** https://learn.microsoft.com/azure/foundry/foundry-models/how-to/use-foundry-models-microsoft-decision
## Recent enhancements

The model knows these features. Each line names what changed; fetch the link before ruling an option out.

- 2026-11 Azure Policy can audit or deny hosted agent versions without a compliant egress policy. Attach the runtime policy before deploying an agent that calls a Functions endpoint (preview). https://learn.microsoft.com/azure/foundry/agents/how-to/govern-hosted-agent-egress-azure-policy
- 2026-10 Foundry IQ can ingest Azure SQL rows as a knowledge source in Search REST API `2026-10-01` instead of using a function to copy the rows into a search index (GA). https://learn.microsoft.com/azure/search/agentic-knowledge-source-how-to-azure-sql
- 2026-06 Foundry IQ supports private ingestion for eligible indexed sources on Dedicated services. Configure Search outbound connectivity separately from the function's connection to Search (GA for supported paths). https://learn.microsoft.com/azure/search/search-indexer-howto-access-private
- 2026-06 Azure AI Search can route supported model calls through Azure API Management Premium v2. Check the API version for each skill, vectorizer, or knowledge base model (preview announced). https://learn.microsoft.com/azure/search/search-how-to-configure-azure-openai-api-management
- 2026-06 Foundry toolboxes can discover tools at runtime with `toolbox_search`. Clients consuming the toolbox initially see the discovery tools, not the individual tools (preview announced). https://learn.microsoft.com/azure/foundry/agents/how-to/tools/tool-search
- 2026-06 Voice Live can stream speech with a Foundry agent over a WebSocket instead of using an app-owned speech pipeline (GA integration). https://learn.microsoft.com/azure/ai-services/speech-service/voice-live-agents-quickstart
- 2026-03 Next-generation Foundry Agent Service uses the Responses API for agent calls. Use the current project endpoint and client examples instead of copying classic agent thread and run code (GA). https://learn.microsoft.com/azure/foundry/agents/quickstarts/prompt-agent
- 2025-11 Foundry Agent Service supports authenticated remote MCP connections. Match the Foundry connection's authentication to the Functions MCP endpoint instead of assuming anonymous access (preview announced). https://learn.microsoft.com/azure/foundry/agents/how-to/tools/model-context-protocol
- 2025-11 Foundry guardrails can apply to an agent instead of only to a model deployment. Configure the intervention point for the agent that calls your function (preview announced). https://learn.microsoft.com/azure/foundry/guardrails/how-to-create-guardrails
