# Resume Analyzer

An AI-powered resume coach that reviews PDF resumes for a target role, scores them for ATS readiness, and emails a detailed improvement report.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5000)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `artifacts/resume-analyzer/` — React/Vite web app with upload, role selection, loading state, and results UI.
- `artifacts/api-server/src/routes/resume.ts` — server-side Gemini analysis and Gmail report delivery.
- `lib/api-spec/openapi.yaml` — source-of-truth contract for `POST /api/resume/analyze`.
- `lib/api-client-react/src/generated/` and `lib/api-zod/src/generated/` — generated client hooks and validation schemas.

## Architecture decisions

- PDF text is extracted in the browser before the resume content is sent to the API.
- The AI role is optional; the server asks the model to infer a target role when the user leaves it unset.
- Gemini analysis and Gmail delivery are server-only operations; the browser receives only the validated result.

## Product

Users can upload a text-based PDF resume, select Backend Developer, Frontend Developer, HR / Human Resources, a custom role, or AI-inferred evaluation, then receive a 0–100 score, strengths, missing skills, ATS feedback, actionable suggestions, a recommendation, and a Gmail report.

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._

## Gotchas

- `GEMINI_API_KEY` must exist as a Replit Secret for analysis.
- Gmail must be connected to the environment for report delivery.
- Run API codegen after changing `lib/api-spec/openapi.yaml`.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
