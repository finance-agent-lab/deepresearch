# Vane Search API Documentation

## Overview

Vane's Search API makes it easy to use our AI-powered search engine. You can run different types of searches, pick the models you want to use, and get the most recent info. Follow the following headings to learn more about Vane's search API.

## Endpoints

### Inline financial charts

The answer remains Markdown. A quantitative answer can contain one or more
fenced `echart` blocks. Join streamed response chunks in order before parsing
a complete fence. Each block contains strict JSON. For example, a fictional
two-period comparison might look like this.

```echart
{
  "title": { "text": "Quarterly revenue" },
  "sourceIndices": [1],
  "xAxis": { "type": "category", "data": ["Q1", "Q2"] },
  "yAxis": { "type": "value", "name": "USD millions" },
  "series": [{ "type": "bar", "name": "Revenue", "data": [18, 23] }]
}
```

Each entry in `sourceIndices` is a one-based position in `sources`. For
charts drawn from research excerpts, the renderer checks the approved chart
configuration and matches every point to its recorded source, page and quote.
Daily price charts use the dated market records. These checks cannot establish
whether the chosen series or units answer the research question.

See the [chart catalog](../../apps/web/src/lib/charts/catalog.ts) for supported combinations,
selection rules and sample options. The chat renderer accepts `echart` and
`echarts` and builds the final configuration from a bounded set of data fields.
Do not evaluate generated code or pass unrestricted options to a renderer.
Candles use `[open, close, low, high]`, in that order. For a matching volume
panel use a second bar series with `yAxisIndex: 1` and two named value axes.

### Get Available Providers and Models

Before making search requests, you'll need to get the available providers and their models.

#### **GET** `/api/providers`

**Full URL**: `http://localhost:3000/api/providers`

Returns a list of active OpenAI connections with their available chat models.

**Response Example:**

```json
{
  "providers": [
    {
      "id": "env-openai",
      "name": "OpenAI (.env)",
      "chatModels": [
        {
          "name": "gpt-6.2-sol",
          "key": "gpt-6.2-sol"
        }
      ]
    }
  ]
}
```

Use the `id` field as the `providerId` and the `key` field from the models arrays when making search requests.

### Search Query

#### **POST** `/api/search`

**Full URL**: `http://localhost:3000/api/search`

**Note**: Replace `localhost:3000` with your Vane instance URL if running on a different host or port

### Request

The API accepts a JSON object in the request body, where you define the enabled search `sources`, a configured chat model, and your query.

#### Request Body Structure

```json
{
  "chatModel": {
    "providerId": "env-openai",
    "key": "gpt-6.2-sol"
  },
  "sources": ["web"],
  "query": "Urban heat islands",
  "history": [
    ["user", "Hi, how are you?"],
    ["assistant", "I am doing well, how can I help you today?"]
  ],
  "systemInstructions": "Compare measured outcomes in different climates.",
  "stream": false
}
```

Use the exact `providerId` and chat model key returned by `/api/providers`. Environment-based connections use `env-openai`. The server accepts only official OpenAI connections. Unknown fields and unsupported history roles return HTTP 400.

### Request Parameters

- **`chatModel`** requires the configured `providerId` and model `key`.
- **`deepResearch`** defaults to true in both chat and search. Even a one-word topic starts a multi-step report with a Quality budget, issue-specific research questions, evidence checks and review. Longer reports can involve multiple paid calls. Explicitly set this field to false to use the legacy ordinary answer path. Explicit report requests still start a report. Provide at least one enabled source. Attachment-only questions use `/api/chat` and selected file IDs.

- **`sources`** (array, required): Which search sources to enable. Available values:

  - `web`, `academic`, `discussions`.

  Enable `web` and include each requested URL in the current query. The default
  deep research mode accepts up to 32 requested URLs. With `deepResearch` set
  to false, the limit is 3. If the request exceeds the limit, split it into
  batches. Wrap signed URLs in angle brackets to preserve trailing punctuation.

- **`optimizationMode`** only sets the budget when `deepResearch` is false. It then defaults to `speed`. Supported values are

  - `speed`: Prioritize speed and return the fastest answer.
  - `balanced`: Provide a balanced answer with good speed and reasonable quality.
  - `quality`: Prioritize answer quality (may be slower).

- **`query`** (string, required): The search query or question.

- **`systemInstructions`** (string, optional): Custom instructions provided by the user to guide the AI's response. These instructions are treated as user preferences and have lower priority than the system's core instructions. For example, you can specify a particular writing style, format, or focus area.

- **`history`** (array, optional): An array of message pairs representing the conversation history. Each pair consists of a role (either 'user' or 'assistant') and the message content. This allows the system to use the context of the conversation to refine results. Example:

  ```json
  [
    ["user", "What is Vane?"],
    ["assistant", "Vane is an AI-powered search engine..."]
  ]
  ```

  Send earlier user questions and completed, shareable answers in order. For a retry, stop before the turn being replaced. An explicit follow-up such as “Expand chapter 3” keeps the original brief and recent edits. The planner and writer can use the relevant public answer to identify the chapter. Fact checks and final review receive the relevant user requests and the current evidence. Earlier answers and citation numbers do not count as evidence.

  Recognized follow-ups retain attachment-only or supplied-link restrictions until the user explicitly changes them. Supply authorized URLs again in the current query. Start a separate topic with “New topic” or an empty history. The model interprets the source restrictions in the request. For strict isolation, omit private content from history and disable external sources in the request. The chat client excludes answers based on uploads from later history, even if the user has since removed the upload.

  The chat client keeps the original wording of a question the server accepted even if generation later failed. A follow-up can therefore contain consecutive `user` entries. Failed drafts, rejected submissions and error messages are excluded. Regenerating a stored turn sends only the history before that turn. Requests to the media and suggestion endpoints use completed turns only.

- **`stream`** (boolean, optional): When set to `true`, enables streaming responses. Default is `false`.

### Response

The response from the API includes both the final message and the sources used to generate that message.

#### Standard Response (stream: false)

```json
{
  "message": "Vane is an innovative, open-source AI-powered search engine designed to enhance the way users search for information online. Here are some key features and characteristics of Vane:\n\n- **AI-Powered Technology**: It utilizes advanced machine learning algorithms to not only retrieve information but also to understand the context and intent behind user queries, providing more relevant results [1][5].\n\n- **Open-Source**: Being open-source, Vane offers flexibility and transparency, allowing users to explore its functionalities without the constraints of proprietary software [3][10].",
  "sources": [
    {
      "content": "Vane is an innovative, open-source AI-powered search engine designed to enhance the way users search for information online.",
      "metadata": {
        "title": "What is Vane, and how does it function as an AI-powered search ...",
        "url": "https://askai.glarity.app/search/What-is-Vane--and-how-does-it-function-as-an-AI-powered-search-engine"
      }
    },
    {
      "content": "Vane is an open-source AI-powered search tool that dives deep into the internet to find precise answers.",
      "metadata": {
        "title": "Sahar Mor's Post",
        "url": "https://www.linkedin.com/posts/sahar-mor_a-new-open-source-project-called-vane-activity-7204489745668694016-ncja"
      }
    }
        ....
  ]
}
```

#### Streaming Response (stream: true)

The streaming response is newline-delimited JSON with content type `application/x-ndjson`. Only a terminal `done` means success. A terminal `error` carries a safe failure message in `data`. Discard partial text on error or unexpected EOF.

Example of streamed response objects:

```
{"type":"init","data":"Stream connected"}
{"type":"sources","data":[{"content":"...","metadata":{"title":"...","url":"..."}},...]}
{"type":"response","data":"Vane is an "}
{"type":"response","data":"innovative, open-source "}
{"type":"response","data":"AI-powered search engine..."}
{"type":"done"}
```

Clients should process each line as a separate JSON object. The different message types include:

- **`init`**: Initial connection message
- **`sources`** contains the full numbered list at the time of the event. Deep research may emit a later snapshot when a draft calls for additional evidence. Replace the previous array with the latest snapshot. Existing positions stay fixed. Several records can refer to different passages of one publication.
- **`response`**: Chunks of the generated answer text
- **`done`**: Indicates the stream is complete

#### Progress during long reports

Streaming `/api/search`, `/api/chat` and `/api/reconnect/<id>` send optional
`progress` events while a report is being prepared. The `stage` can be
`evidence`, `figures`, `draft`, `rewrite`, `review` or `publish`. The optional
`group` is one-based and `total` counts writing groups. A group may need a
revision. Treat `publish` as work in progress until the terminal success event.

```jsonl
{"type":"progress","data":{"stage":"draft","group":2,"total":5}}
{"type":"heartbeat"}
{"type":"progress","data":{"stage":"review","total":5}}
```

Each streaming connection sends a `heartbeat` every 20 seconds while open.
Ignore it when assembling the answer. Neither event contains draft text.
Reconnecting to an active chat replays its latest stage. Progress and
heartbeats are omitted from saved answers, exports and non-streaming JSON.

#### Reviewed reports

After a report passes final review, a non-streaming request returns two
additional UTF-8 strings. Ordinary answers keep the original response shape.

| Field | Contents |
| --- | --- |
| `reportMarkdown` | The full `message`, including the original `echart` fences, followed by the cited sources. Numbers refer to the original `sources` array, including references used only by charts. |
| `reportReview` | Review metadata for display as plain text. It summarizes checks, revisions and the final decision. |

With `stream: true`, each field arrives in its own event after the last
`response` and before `done`. This abbreviated example shows the order.

```jsonl
{"type":"init","data":"Stream connected"}
{"type":"sources","data":[{"content":"...","metadata":{"title":"Survey","url":"https://example.org/survey"}}]}
{"type":"response","data":"Findings [1]"}
{"type":"reportMarkdown","data":"Findings [1]\n\n---\n\n## 正文及图表引用资料\n\n- **[1]** [Survey](<https://example.org/survey>) · 网页\n"}
{"type":"reportReview","data":"# 报告评审记录\n\n## 全文终审\n- 终审通过\n"}
{"type":"done"}
```

Concatenate only `response` events for the displayed answer. After `done`, use
`reportMarkdown` for the single Markdown download. Display `reportReview` as
plain text in a collapsible section below the answer. Keep it out of the
Markdown and PDF. Discard both fields on `error` or unexpected EOF. Review
checks can miss factual mistakes. Verify the original sources.

The chat API uses blocks. For a completed report, `/api/chat` emits a
`reportReview` block with the review text in `block.data`. Chat history and
reconnect preserve this block. The UI builds the Markdown download from the
original text and source blocks. Older conversations without a saved review
can still export the report. Follow-up history contains only the answer text.
With `VANE_TRACE=1`, a successful reviewed report also writes `report.md` to
the private run directory. Review events stay in the internal trace. Tracing
is optional.

### Fields in the Response

- **`message`** (string): The search result, generated based on the query and enabled `sources`.
- **`sources`** (array): A list of sources that were used to generate the search result. Each source includes:
  - `content`: An excerpt read from the underlying source. Search snippets are for discovery only.
  - `metadata`: Metadata about the source, including:
    - `title`: The title of the webpage.
    - `url`: The URL of the webpage.

### Error Handling

If an error occurs during the search process, the API will return an appropriate error message with an HTTP status code.

- **400**: If the request is malformed or missing required fields (e.g., no `sources` or `query`).
- **502** when an upstream request fails, evidence is unavailable or verification fails before streaming begins.
