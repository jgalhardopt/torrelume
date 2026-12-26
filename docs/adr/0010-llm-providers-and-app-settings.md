# ADR-0010: model providers as a registry, the choice as a setting

Status: accepted, September 2026. Table: docs/01 §9.12.

## Decision

### Decision 1. One registry, one OpenAI-compatible client

Providers are `gemini`, `deepseek`, `openrouter` and `qwen`. The last three share one chat-completions adapter with a base URL, a
key and a model; Gemini keeps its own. Keys stay in the environment.

### §2. The model is data, not an environment variable

The table `app_settings` holds the setting `llm.triage`: a primary and an optional fallback, each a provider and a model. The older
environment variables still work when the row is absent. A row that cannot be read is ignored, not fatal: triage on the
defaults is better than no triage.

### §3. The panel

Settings → Atlas triage models offers a curated list with prices where they are known, accepts any model id, shows whether a
key is present but never the key, and tests the choice with one small call.

### §4. Scope

The setting covers the triage chain and the call summaries that reuse it. A new use gets its own `llm.<use>` setting with the same
shape.
