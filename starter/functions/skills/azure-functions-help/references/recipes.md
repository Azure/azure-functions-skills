# Prompts worth copying

Swap in the real app, resource group, and paths. Informal wording works. If the agent does not
pick up the skill, start the prompt with `Use the azure-functions skill.`

## Start

- `Check my environment for Azure Functions work in this folder.`
- `List my Function Apps and flag anything unhealthy.`

## Inspect

- `Show the plan, runtime, scale, identity, and networking of <app>.`
- `List the functions in <app> with their triggers and routes.`
- `Show failures and slow requests for <app> over the last hour.`
- `Show the deployment history of <app>.`
- `What changed on <app> in the last 24 hours?`

## Build and deploy

- `Create a TypeScript HTTP function in ./api and run it locally.`
- `Add a queue trigger to this project.`
- `Create a Flex Consumption app for this project and deploy it. Show me the plan first.`
- `Deploy this project to the staging slot of <app>.`

## Configure

- `List the settings on <app>. Names only.`
- `Move the storage connection on <app> to managed identity.`
- `Make <setting> on <app> a Key Vault reference.`
- `Allow CORS from https://contoso.com on <app>.`
- `Set the maximum instance count of <app> to 40.`

## Network

- `Why can't <app> reach my storage account?`
- `Integrate <app> with subnet <subnet> in VNet <vnet>.`
- `Add a private endpoint for <app> in subnet <subnet>.`
- `Allow only my IP address to call <app>.`

## Diagnose

- `<app> returns 500s since this morning. Find the cause; change nothing.`
- `My functions don't show up after deploy. Why?`
- `Stream the logs of <app> for two minutes.`

## Operate

- `Restart <app> and confirm it comes back healthy.`
- `Call the <function> function on <app> once.`
- `Swap staging into production for <app>.`
- `Stop <app>.`

## Review and migrate

These start only when asked.

- `/azure-functions-doctor`
- `Review this project for Azure Functions best practices; report only.`
- `Is anything in <app> near end of support?`
- `Migrate this project to the isolated worker model; save a plan first.`
- `Upgrade this Node.js app to the v4 programming model.`
- `Migrate my Go custom handler to the Go worker with azure-functions; assess and save a plan only.`

## Product questions

- `Which triggers does Flex Consumption support?`
- `How do I use an identity-based connection for Service Bus?`
- `What is the default function timeout on each hosting plan?`

## Steer in one line

- `Use app <app> in resource group <rg>.`
- `Plan only; don't apply.`
- `Approved. Apply it.`
- `Do it on the staging slot.`
- `Use the azure-functions skill.`
