The installed `azure-functions-advisor` skill asks question 3. After you report
items 1 and 2, load that skill and follow its Conversation section: ask what the
user wants to build, one question at a time, with a few outcome-oriented
examples and an open-ended option. Do not ask a separate question first.

Stay in `azure-functions-advisor` until the user has a design. Then hand off:

- To create a project from scratch, use `azure-functions-template`.
- To build, change, or troubleshoot an existing project, use `azure-functions`.
- To review an existing local project before deployment, tell the user to type
  `/azure-functions-doctor`. It runs only when the user types it.
- To build an AI agent or event-driven capability with Hosted Skills, use
  `azure-functions-hosted-skills`. It uses the `azure-functions-connector-*`
  skills when the design needs a Connector.
- If they ask what the skills can do, use `azure-functions-help`.

Use `azure-functions-hosted-skills-migrate` only if the user asks for it by
name.