# AI Trading Assistant — architecture

This document describes how the AI assistant is put together, what it can truthfully do,
and how each piece maps to the existing TradeReplay Pro code. It is the reference for the
phased build in the implementation plan.

## 1. Model & runtime facts

- **Model:** Gemma 4 E2B (Google DeepMind), released 2026, Apache-2.0, self-hosted only.
  - 2.3B effective parameters (5.1B with embeddings), 128K context.
  - Inputs: text, image, audio (small variants); output: text.
  - It is *not* a hosted API: it needs a local inference runtime.
- **Runtime:** any OpenAI-compatible chat-completions server. The supported, tested paths are
  **Ollama** (native `/api/chat`, JSON-schema `format`) and **llama.cpp / vLLM** (`/v1/chat/completions`).
  The service auto-detects which one answers and can be pointed at a remote GPU box with
  `TRADEREPLAY_AI_URL`.

### Running it locally

1. Start the runtime, e.g. `ollama serve` (default `http://127.0.0.1:11434`).
2. Pull the Gemma 4 E2B tag you want to run, then set `TRADEREPLAY_AI_MODEL` to that exact tag.
   The default is `gemma-4-e2b`; the service does not guess aliases.
3. Optionally set `TRADEREPLAY_AI_VISION_MODEL` if a separate vision model should read the chart
   PNG. When it is unset the chat model is used, and if the server reports no vision support the
   image is simply not sent.
4. Start TradeReplay Pro as usual. `GET /api/ai/status` reports reachability, the model name and
   the capabilities it actually detected. Until a server answers, the assistant shows
   "model offline" and both chat and analysis return **503** — no reply is fabricated.
- **Images:** the overlay is drawn on a canvas, so the client can render a PNG snapshot of the
  visible chart and send it as a data URL. The server strips it to base64 and forwards it to
  Ollama `images` or OpenAI `image_url`. Gemma 4 E2B's vision encoder handles it.
  Chart *facts* still come from candle data; the image is a secondary check, never the source
  of numbers.
- **Audio:** Gemma 4 E2B can accept audio, but neither Ollama nor llama.cpp expose audio input
  in their chat APIs yet. Voice therefore uses the browser's Web Speech API for speech-to-text
  and `speechSynthesis` for text-to-speech. The conversation text still goes through Gemma.

## 2. Server: `lib/ai.mjs`

- Reads configuration from environment only:
  - `TRADEREPLAY_AI_URL` (default `http://127.0.0.1:11434`)
  - `TRADEREPLAY_AI_PROVIDER` (`auto` | `ollama` | `openai`)
  - `TRADEREPLAY_AI_MODEL` (default `gemma-4-e2b`)
  - `TRADEREPLAY_AI_VISION_MODEL` (optional; defaults to the chat model)
  - `TRADEREPLAY_AI_KEY` (optional bearer token for remote OpenAI-compatible servers)
  - `TRADEREPLAY_AI_TIMEOUT_MS` (default 120000)
- Endpoints (all authenticated, same-origin, no key ever reaches the page):
  - `GET  /api/ai/status` — reachable? model present? vision model present? capabilities.
  - `POST /api/ai/chat` — conversation → text, with optional `context` and `image`.
  - `POST /api/ai/analyze` — chart context → **validated structured JSON** (schema below).
  - `GET/POST/PATCH/DELETE /api/ai/memory` — long-term memories (kind, key, value, importance).
  - `GET/POST/DELETE /api/ai/conversations` — saved conversations.
  - `GET/POST/DELETE /api/ai/observations` — observed behaviour events.
  - `GET/POST /api/ai/analyses` — cached analysis snapshots for the Suggestions page.
- When no model answers, `status` says so and `chat`/`analyze` return **503**. The app then
  shows an honest "AI model offline" state. It never invents a model reply.
- Structured output is validated in `lib/ai.mjs` against a small schema; invalid output is a
  502 with the model's raw text (truncated) so it can be debugged, never silently accepted.
- Per-user rate limit (burst + daily) and one in-flight request per user.

### Configuration quick start

```sh
# Local Ollama on the default port, model tag as shown by `ollama list`
ollama serve
ollama pull <gemma-4-e2b-tag>

TRADEREPLAY_AI_PROVIDER=ollama \
TRADEREPLAY_AI_URL=http://127.0.0.1:11434 \
TRADEREPLAY_AI_MODEL=<gemma-4-e2b-tag> \
node server.mjs

curl -s http://127.0.0.1:5173/api/ai/status   # after logging in (cookie)
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `TRADEREPLAY_AI_URL` | `http://127.0.0.1:11434` | Ollama or OpenAI-compatible base URL. |
| `TRADEREPLAY_AI_PROVIDER` | `auto` | `auto` probes both; `ollama` or `openai` skips probing. |
| `TRADEREPLAY_AI_MODEL` | `gemma-4-e2b` | Exact tag/model id; aliases are not guessed. |
| `TRADEREPLAY_AI_VISION_MODEL` | chat model | Separate model for the optional chart PNG. |
| `TRADEREPLAY_AI_KEY` | — | Bearer token for a remote OpenAI-compatible server. |
| `TRADEREPLAY_AI_TIMEOUT_MS` | `120000` | Per-request timeout. |

All `/api/ai/*` routes require a signed-in session. State-changing requests also pass the
normal same-origin check (`Origin`/`Sec-Fetch-Site`/`X-TradeReplay: 1`). The model URL and key
never leave the server process.

### Offline behaviour

| Situation | What the app does |
| --- | --- |
| No runtime reachable | `status.ok = false`; panel says "model offline"; chat shows an honest error and a Retry button; no reply is generated. |
| Runtime up, model tag missing | `status.ok = false` with the model name; chat returns 503. |
| Runtime up, model replies outside the schema | `/api/ai/analyze` returns 502 with the truncated raw text; the computed review is still shown. |
| `TRADEREPLAY_AI_URL` empty/disabled | `/api/ai/*` returns 503 `ai_disabled`. |
| Vision unsupported | The image is omitted; text context and computed facts are still sent. |

Everything the Suggestions page reports (counts, win rate, R, P&L impact, progress) is computed
locally in `analysis.js`. The model narrative is optional labels only; it never replaces them.

### Where the user finds it

- `#ai-btn` in the chart header, the floating `AI` button, or **Alt+I** opens the side panel.
  Tabs: Chat, Concepts, Observe, Suggestions.
- The chart's **AI Suggestions** segment lives under Dashboard → Analytics → AI Suggestions
  (backtest sessions only).
- Memory is edited from the panel header; every item can be inspected, renamed, edited or deleted.

## 3. Client modules (`public/js/ai/`)

| Module | Responsibility |
| --- | --- |
| `client.js` | Thin `/api/ai/*` fetch wrapper, status cache, request cancellation. |
| `context.js` | Builds the **chart context** from the live `ChartView`: symbol, timeframe, replay clock, last N OHLC bars, visible range, indicators with current values, user drawings, strategy, session, trade state. No screenshots needed for facts. |
| `concepts.js` | Deterministic detection engine: swings, BOS/CHoCH/MSS, FVG (+ CE, mitigation, fill), order blocks, breaker blocks, mitigation blocks, liquidity sweeps, EQH/EQL, BSL/SSL, premium/discount, SMT divergence when a correlated series is available. Pure functions over bars. |
| `ai-drawings.js` | `AIDrawingLayer` — a separate chart primitive (not the user's `DrawingLayer`) with its own ids, show/hide, accept (copy to user drawings), edit and delete. Re-computed on new candles, deduplicated by concept+level+time. |
| `analysis.js` | Strategy rule engine + trade behaviour analysis. Pure functions over real trades; every finding returns evidence, count, sample size and confidence. Detects risk violations, RR below rule, outside session, overtrading, revenge trades, early exits, held losers, plus entry-quality checks when entry-time bars/context exist. Also identifies positive behaviours. |
| `memory.js` | Client-side view of the server memories, retrieval by relevance, and the memory editor model. |
| `panel.js` | The panel: AI button, chat, chart snapshot capture, voice input/output, observation mode, notifications, drawings controls and the inspect popover. Uses `client`, `context` and the modules above. |
| `suggestions.js` | The **AI Suggestions** page: overall analysis, repeated mistakes, keep doing, stop doing, action plan, historical progress and coverage. Fed by `analysis.js`. |
| `snapshot.js` | Renders the visible chart pane to a PNG data URL for the optional vision check. Facts still come from candles. |
| `voice.js` | Web Speech API speech-to-text/text-to-speech, interruption, and voice-command parsing. |
| `observation.js` | Local, event-driven rule checks with dedupe keys and cooldowns. |

App wiring lives in `app.js` (panel instance, chart/account hooks, `#ai-btn`) and
`dashboard.js` (the `suggestions` Analytics segment, scope switch, rule editor). There is no
separate `index.js`/`assistant.js`; those names were placeholders in the plan.

## 4. Data & look-ahead rules

- The analysis engine receives trades exactly as recorded (`entry`, `exit`, `risk`, `pnl`,
  `maeR`, `mfeR`, times, tags, strategy).
- Entry-quality checks (confirmation, liquidity sweep, FVG quality, HTF bias) are computed
  from `bars.slice(0, entryIndex + 1)` only. Future candles are never read.
- If the bars needed for a check are not available (different symbol, too little history),
  the check returns **unknown** and is excluded from percentages; the UI shows coverage.
- Statistics are computed by `metrics.js` / the existing dashboard maths. The AI page reuses
  `collectOverviewData` and `computeMetrics` rather than inventing a second statistics stack.

## 5. Memory

- Kinds: `profile` (experience, instruments, sessions, timeframes, RR), `rule` (strategy rule
  values), `behaviour` (observed habits), `correction` (user corrections), `outcome` (what was
  accepted/rejected), `note`.
- Each memory has a stable `key`, a JSON value, importance and source. New evidence updates
  the same key instead of piling up duplicates. The model is told the `updated_at` so it can
  discount stale rules when the user changes strategy.
- The user can inspect, edit and delete every memory. Deletion is permanent.

## 6. Observation mode

- Event-driven, not per-frame: checks run when a trade closes, the replay clock steps, the chart
  context changes or a drawing is committed. There is no inference per candle and no interval
  that runs the model. A small local rules engine produces an evidence-bearing alert; the model
  is only asked to explain a finding the trader opens.
- Checks: open risk above the limit, a position without a recorded stop, a loss beyond plan,
  trades inside the revenge window after a loss, the daily loss limit, a run of losses, and a
  replay-context change that invalidates the current read. Each alert carries the symbol, trade
  id and values it was derived from.
- Notifications are deduplicated by `kind + key` with a cooldown, and the user can turn
  observation and voice off. The UI always shows whether observation is active.

## 7. What this build does **not** claim

- It does not place or modify orders.
- It does not predict prices or call a strategy profitable without sample size.
- It does not pretend the model is connected when it is not.
- It does not copy LuxAlgo's SMC source; the concept detection is original (see `smc.js`).

## 8. Phases

1. Inspect codebase and design (this document).
2. Server AI service, configuration, structured validation, persistence tables.
3. Chart context and context-aware panel.
4. Concept detection + AI drawing layer.
5. Assistant chat + voice + snapshot.
6. Persistent memory and memory UI.
7. Trade behaviour analysis (rule engine, evidence).
8. AI Suggestions page in Analytics.
9. Strategy rule editor / structured rules.
10. Verification: unit checks for pure functions, headless browser flows, offline-model behaviour.

## 9. Implementation status

- **Rule editor:** the Suggestions page exposes an "Edit the rules used above" field. Plain
  text ("risk 1%, RR 1:2.5, max 2 trades per day, stop after 3 losses, London only") or a JSON
  object both work. The text is stored on the session's strategy and re-used by Observation and
  the review. Ratios such as `1:2.5` parse; clock times such as `8:30` do not.
- **Confirmed vs forming:** a concept is only marked confirmed when the candle that completes
  it has closed. The newest FVG/order block/structure/sweep can show as *forming* on the live
  bar; nothing reads a bar after the replay cursor.
- **AI drawings:** own primitive, gold dashed ink and an `AI ·` tag, independent kinds and
  show/hide state per symbol, deterministic ids, accept-into-user-drawings with dedupe, remove
  per concept, and click-to-inspect with evidence.
- **Memory:** add, edit in place, rename, delete, clear. Rules saved while a strategy is active
  carry its id/name; after switching strategy they show a **stale** badge and are labelled
  stale in the model prompt instead of being silently applied.
- **Verification performed:** Node checks for the concept engine (no future indices,
  deterministic ids, forming flags), rule parsing (`1:2.5` parses, `8:30` does not) and trade
  analysis; headless Chromium flows for panel layout at desktop/mobile widths, concept painting
  and picking, inspect-popover **Accept** (adds one tagged user drawing) and **Remove** (unpaints
  the concept, writes the hidden id and survives reload), accept dedupe, memory CRUD,
  observation on/off + dedupe + dismiss + persistence, Suggestions sections and scope switch,
  snapshot capture, and the offline model state (503, no invented reply). The temporary
  `?aiDebug` hook used to drive these flows was removed; the final smoke run uses the normal UI
  only and reports no console or page errors.
  A live model reply was **not** tested because no runtime is installed on the build machine;
  that is reported honestly rather than simulated.
