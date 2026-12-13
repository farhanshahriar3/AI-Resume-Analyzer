# Resume Analyzer

An AI-powered resume coach that reviews extracted PDF text for general role readiness or against a supplied job description, calculates an evidence-based weighted score, and emails a detailed improvement report.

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
- `artifacts/api-server/src/routes/resume.ts` — Gemini analysis, server-calculated scoring, and report delivery.
- `artifacts/api-server/src/lib/analysis.ts` — structured response validation, evidence checks, fixed rubric weights, and score calculation.
- `lib/api-spec/openapi.yaml` — source-of-truth contract for `POST /api/resume/analyze`.
- `lib/api-client-react/src/generated/` and `lib/api-zod/src/generated/` — generated client hooks and validation schemas.

## Architecture decisions

- PDF text is extracted in the browser before the resume content is sent to the API.
- The frontend sends an explicit `role_readiness` or `job_match` mode. Job match requires a non-empty job description; general readiness never switches modes based on job-description text.
- Gemini receives a mode-specific structured schema and keyword contract. Job-match keywords must be grounded in both the posting and resume evidence; role-readiness suggestions are never reported as job-description matches.
- Gemini analysis and email delivery are server-only operations; the browser receives only the validated, backend-scored result.
- The six fixed rubric weights total 100%; the backend calculates the final score from the validated dimension scores.
- Resume text is capped at 60,000 characters for analysis, and truncation is disclosed in the result.

## Product

Users can upload a text-based PDF resume, choose general CV readiness or a specific job match, optionally select a target role for general readiness, and provide a job description for job-match mode. They receive a transparent 0–100 weighted score, per-dimension evidence and gaps, mode-appropriate keyword analysis, prioritized recommendations, an ATS estimate, analysis limitations, and an emailed report.

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._

## Gotchas

- `GEMINI_API_KEY` must exist as a Replit Secret for analysis.
- Gmail must be connected to the environment for report delivery.
- Run API codegen after changing `lib/api-spec/openapi.yaml`.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
