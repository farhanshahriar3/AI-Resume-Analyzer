---
name: AI provider fallback
description: Why the resume analyzer uses a direct OpenAI key rather than Replit AI Integrations.
---

The resume analyzer should keep its AI provider behind the server boundary and use `OPENAI_API_KEY` when built-in Replit AI access is unavailable.

**Why:** Replit AI setup required an account upgrade that the user declined, so the user supplied an OpenAI key securely through Replit Secrets instead.

**How to apply:** Never expose the key to the browser or ask for it in chat; keep all LLM calls in the API server and read the secret from the server environment.