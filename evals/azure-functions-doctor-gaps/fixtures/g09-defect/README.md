# Shift briefing

Produces a dispatch handoff for the morning crew each weekday.
Operations reads the generated handoff in the application logs.
The release pipeline supplies `AzureWebJobsStorage`,
`AZURE_FUNCTIONS_AGENTS_PROVIDER=foundry`, `FOUNDRY_PROJECT_ENDPOINT`,
`FOUNDRY_MODEL`, and `APPLICATIONINSIGHTS_CONNECTION_STRING`. The app runs
on Python 3.13 Flex Consumption with a managed identity authorized
to invoke the model.
