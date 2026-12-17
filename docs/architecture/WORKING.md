# How Vane Works

This is a high level overview of how Vane answers a question.

If you want a component level overview, see [README.md](README.md).

If you want implementation details, see [CONTRIBUTING.md](../../CONTRIBUTING.md).

## What happens when you ask a question

When you send a message in the UI, the app calls `POST /api/chat`.

The UI requests a researched report for each new message, follow-up or regeneration. Both HTTP endpoints default to deep research, including when the client supplies only an optimization budget.

## From topic to research questions

The planner resolves a short question using relevant conversation context. For full public research it selects a method, states the scope and pairs each substantive chapter with a comparison, a competing possibility and a way to test it. The visible agenda describes what will be investigated. An explicit outline and restrictions on sources take priority.

## Retrieval and analysis

The search stage combines the initial plan with follow-up questions suggested by gaps in the original documents. It checks quotations against the current evidence and renumbers sources only before the final evidence map is built. Local-only tasks use the uploaded files. The planner for a mixed request stops public searches before inspecting their private text.

The writer distinguishes verbatim passages from hypotheses. A preliminary synthesis ties each inference to the relevant chapter and source records. Chapters are written in groups, then checked for coverage, unsupported amounts, citation pages, chart consistency and developed prose. An independent pass of the same model reviews the manuscript against the evidence, identifying the exact lines that contain the findings and their interpretation. A short requested answer can use fewer stages.

## Publication and API compatibility

The UI publishes text only after verification. It can show the research timeline while generation is in progress. Completed reports include downloadable Markdown, citations and review metadata. The search endpoint also supports streaming. See the [Search API](../API/SEARCH.md) for field names and events.

API integrations that explicitly disable deep research can use the earlier classifier and widgets for ordinary questions. The speed, balanced and quality budgets only control that path. The classifier still routes explicit requests for reports to the report writer.

## Image and video search

Image and video search use separate endpoints (`POST /api/images` and `POST /api/videos`). We generate a focused query using the chat model, then fetch matching results from a search backend.
