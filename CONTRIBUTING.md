# How to Contribute to Vane

Thanks for your interest in contributing to Vane! Your help makes this project better. This guide explains how to contribute effectively.

Vane is a modern AI chat application with advanced search capabilities.

## Project Structure

Use Node.js 24 and pnpm 11 from the workspace root.

- **PDF extraction (`packages/pdf`)** handles local bytes, page numbering, table geometry and optional OCR. Keep network access, application configuration and storage in the web application.

- **UI Components and Pages**:
  - **Components (`apps/web/src/components`)**: Reusable UI components.
  - **Pages and Routes (`apps/web/src/app`)**: Next.js app directory structure with page components.
    - Main app routes include: home (`/`), chat (`/c`), discover (`/discover`), and library (`/library`).
  - **API Routes (`apps/web/src/app/api`)**: Server endpoints implemented with Next.js route handlers.
- **Backend Logic (`apps/web/src/lib`)**: Contains all the backend functionality including search, database, and API logic.
  - The search system lives in `apps/web/src/lib/agents/search`.
  - The search pipeline is split into classification, research, widgets, and writing.
  - Database functionality is in `apps/web/src/lib/db`.
  - OpenAI model adapters are in `apps/web/src/lib/models/providers`, and models are loaded via `apps/web/src/lib/models/registry.ts`.
  - Prompt templates are in `apps/web/src/lib/prompts`.
  - SearXNG integration is in `apps/web/src/lib/searxng.ts`.
  - Upload search lives in `apps/web/src/lib/uploads`.

### Where to make changes

If you are not sure where to start, use this section as a map.

- **Search behavior and reasoning**

  - `apps/web/src/lib/agents/search` contains the core chat and search pipeline.
  - `classifier.ts` decides whether research is needed and what should run.
  - `researcher/` gathers information in the background.

- **Add or change a search capability**

  - Research tools (web, academic, discussions, uploads, scraping) live in `apps/web/src/lib/agents/search/researcher/actions`.
  - Tools are registered in `apps/web/src/lib/agents/search/researcher/actions/index.ts`.

- **Add or change widgets**

  - Widgets live in `apps/web/src/lib/agents/search/widgets`.
  - Widgets run in parallel with research and show structured results in the UI.

- **Model integrations**

  - Providers live in `apps/web/src/lib/models/providers`.
  - Keep model calls on the official OpenAI endpoint. Retrieval uses SQLite FTS5 and BM25 with evidence decisions by the selected OpenAI model. Run `pnpm verify` before delivery.

- **Architecture docs**
  - High level overview: `docs/architecture/README.md`
  - High level flow: `docs/architecture/WORKING.md`

## API Documentation

Vane includes API documentation for programmatic access.

- **Search API**: For detailed documentation, see `docs/API/SEARCH.md`.

## Setting Up Your Environment

Before diving into coding, setting up your local environment is key. Here's what you need to do:

1. Run `pnpm install --frozen-lockfile` to install all dependencies.
2. Run `pnpm setup:browser` and `pnpm setup:search` for local services. Use `pnpm dev` to start the application in development mode.
3. Open http://localhost:3000 and complete the setup in the UI (API keys, models, search backend URL, etc.).

Database migrations are applied automatically on startup.

For full installation options (Docker and non Docker), see the installation guide in the repository README.

**Please note**: Docker configurations are present for setting up production environments, whereas `pnpm dev` is used for development purposes.

## Coding and Contribution Practices

Before committing changes:

1. Ensure that your code functions correctly by thorough testing.
2. Always run `pnpm format:write` to format your code according to the project's coding standards. This helps maintain consistency and code quality.
3. We currently do not have a code of conduct, but it is in the works. In the meantime, please be mindful of how you engage with the project and its community.

Following these steps will help maintain the integrity of Vane's codebase and facilitate a smoother integration of your valuable contributions. Thank you for your support and commitment to improving Vane.
