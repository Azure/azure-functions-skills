---
name: azure-functions
description: "Load before writing, changing, upgrading, migrating, deploying, or troubleshooting any Azure Functions app, even when you know Functions well. Covers code, triggers and bindings, Durable Functions, host.json and app settings, extensions, language versions, hosting plans, security, scaling, and deployment. Also load when a function app calls Foundry agents, API Management, Container Apps, Storage, Key Vault, Event Grid, Event Hubs, Service Bus, Cosmos DB, or MCP. Holds Azure changes newer than your training data and easy-to-miss gotchas. Not for Hosted Skills (agents.config.yaml or azurefunctions-agents-runtime); use azure-functions-hosted-skills. Not for Connector Namespace work; use azure-functions-connector-*."
---

# Azure Functions

You already know Azure Functions. This skill adds only what your training data lacks or gets wrong. Trust current official sources over remembered knowledge.

## Check for changes newer than your training

Azure Functions ships runtime, extension, and hosting changes faster than model training data can keep up. Code or configuration built only from remembered knowledge tends to use removed properties, old defaults, or unsupported versions.

- Read [references/recent-capabilities.md](references/recent-capabilities.md) when the task touches a language version or its end of support, the Go or .NET worker, an extension bundle update, Event Hubs, RabbitMQ, Flex Consumption (containers, rolling updates, TLS), MCP servers or MCP Apps, OpenAI or other AI bindings, durable AI agents, the Durable Task Scheduler, Node.js Service Bus message settlement, or an event-driven AI step that Hosted Skills could replace. The file ends with a dated list of recent enhancements; scan it before ruling an option out. Treat each entry as a starting pointer, not as proof: verify it against its linked source before relying on it.
- When the app uses another Azure service, read the matching file. Each covers only how recent changes affect a Functions app:
  - [references/recent-foundry.md](references/recent-foundry.md): Foundry hosted agents, Microsoft-Decision models, workflows, memory, toolboxes, Agent-to-Agent, Foundry IQ, routines.
  - [references/recent-hosting.md](references/recent-hosting.md): Functions on Container Apps, Container Apps Express, App Service TLS and Python retirements.
  - [references/recent-integration.md](references/recent-integration.md): API Management and Azure AI Gateway, MCP governance, Event Grid, Service Bus and Event Hubs networking, Azure Monitor.
  - [references/recent-data-network.md](references/recent-data-network.md): Storage account and DNS retirements, Key Vault keys, Cosmos DB, Private Link, VNet.
  Read every file that matches the task in one batch of parallel reads.
- Read [references/gotchas.md](references/gotchas.md) when the task touches admin endpoints, metrics and scale, deployment confirmation, or Python HTTP streaming and Blob bindings.
- Do not stop at the reference files; they can be incomplete. When a version, default, or property matters, check current official documentation or release notes.

To create a new project from scratch, load the `azure-functions-template` skill.

## Act safely

Explain cost, resource changes, and security implications before consequential actions. Obtain authorization before provisioning, deploying, or making destructive changes. Never claim a command, deployment, or test succeeded unless you observed it.
