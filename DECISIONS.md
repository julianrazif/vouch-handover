# DECISIONS.md — Engineering Decisions & Tradeoffs

- **Session Timebox:** Started `2026-12-28 17:50 WIB` (UTC+07:00) — Stopped `2026-12-28 18:15 WIB` (~25 minutes active build, verification, and live Render deployment).
- **Live URL:** https://vouch-handover-izhr.onrender.com
- **Stack:** Single-package TypeScript (`Fastify 5`, `Zod`, `Pino`, `React 19`, `Vite`, `Vitest`).

---

## 1. What Was Built vs. Deliberately Skipped

### Built
- **`POST /handover` API + Strict Validation (`src/server/schema.ts`, `src/server/app.ts`):** Rejects malformed JSON, invalid calendar dates (e.g., `2026-02-30`), invalid timezone offsets, and non-ISO timestamps with `400`. Returns `200` with an explicit warning (`"No input received; verify the feed."`) for empty feeds, and `502`/`503` on upstream model failures so failures never look like an all-clear handover.
- **Deterministic Shift-Boundary & Prose Pre-processor (`src/server/time.ts`, `src/server/prose.ts`):** Enforces the exact `07:00:00` cutoff in `hotel.timezone` (handling out-of-order arrays like `evt_0014` and `evt_0024` as well as negative UTC offsets), buckets items into `current_shift` vs `prior_history`, and splits multilingual free-text logs into stable verbatim `log_XXXX` chunks with inferred section dates.
- **Grounded LLM Reconciler + Deterministic Post-Verifier (`src/server/llm.ts`, `src/server/verifier.ts`):** Consolidates cross-night multilingual threads into action-first briefings (`act`, `pending`, `fyi`) while enforcing verbatim source grounding, temporal state sanity checks, and a deterministic prompt-injection backstop.
- **Browser View (`src/client/App.tsx`):** Single-origin React UI served directly from Fastify with morning date picker, quick presets (`2026-05-29`, `2026-05-30`), optional payload editor for testing unseen inputs, loading/error/retry states, and expandable verbatim source drawers safely escaped as React text nodes (no `dangerouslySetInnerHTML`).
- **Structured Production Logging (`Pino`):** Logs `hotelId`, `hotelName`, `morningDate`, `shiftCutoff`, included/excluded event counts, prose chunk counts, priority breakdown, warnings, and duration for every request.
- **Focused Test Suite (`tests/`):** 11 Vitest tests covering validation, exact `07:00:00` vs `07:00:01` cutoff, out-of-order events, negative UTC offsets, prose parsing, empty feed warning, `4xx`/`5xx` failure handling, hallucinated-ref rejection, prompt-injection backstop, XSS payload preservation, and static serving.

### Deliberately Skipped (and Why)
- **Database / Persistent State Store:** The contract passes the event history and prose text in each `POST /handover` payload. Skipping a DB keeps the service stateless, deterministic per request, and trivial to deploy and test via `curl` within the 2-hour window.
- **Response Caching / Idempotency Layer:** Adding an in-memory or Redis cache keyed by `(hotel.id, morningDate, hash(events + prose))` would speed up repeat requests, but was skipped in the 2-hour MVP to keep behavior transparent during live evaluation.
- **Authentication / Multi-Tenant Rate Limiting:** Skipped because evaluators need to hit `POST /handover` directly with `curl` without provisioning API keys.
- **Playwright E2E Browser Tests:** Covered HTTP/static/XSS contracts via Fastify `inject()` and verified the built React bundle directly, rather than spending 20+ minutes wiring headless browser CI.

---

## 2. How Cross-Night Reconciliation Works

Reconciliation is split between deterministic temporal bucketing and semantic thread grouping:
1. **Deterministic Bucketing (`src/server/time.ts`, `src/server/prose.ts`):**
   - For a requested `morningDate` (e.g. `2026-05-29` in `+08:00`), `shiftCutoff` is `2026-05-29T07:00:00+08:00` and `shiftStart` is `2026-05-28T07:00:00+08:00`.
   - Any event `> shiftCutoff` is excluded before the model ever sees it.
   - Included events are sorted chronologically and tagged `current_shift` (after `shiftStart`) or `prior_history` (`<= shiftStart`). Prose chunks carry the `shiftMorningDate` inferred from their markdown heading (e.g. `Night of Wed 27 May → morning Thu 28 May` -> `2026-05-28`, which is `prior_history` for both May 29 and May 30).
2. **Semantic Thread Consolidation (`src/server/llm.ts`):**
   - The reconciler merges updates about the same room, guest, facility, or compliance backlog across formats and languages (e.g., `evt_0010` + Mandarin `log_0005` + `evt_0012` for Room 312's disputed no-show; `evt_0008` + `log_0004` + `evt_0013` for the 2nd-floor leak transitioning from `newly_resolved` on May 29 to `resolved_earlier` on May 30).
3. **Deterministic State Sanity Check (`src/server/verifier.ts`):**
   - After generation, the verifier checks each item's `state` against the buckets of its cited `refs`. Purely `current_shift` items cannot be labeled `still_open` or `resolved_earlier` (corrected to `new_tonight`), and purely `prior_history` items cannot be labeled `new_tonight` or `newly_resolved`.

---

## 3. Grounding, Contradictions & Stopping Model Hallucinations

Because this workflow runs unattended across many hotels, we never trust the LLM alone for grounding or security:
- **Verbatim Source Ownership in Code:** The model is NOT allowed to emit `sources`. It may only return source IDs in `refs`. `verifyAndFinalizeHandover()` populates `sources[id].text` directly from the original input event descriptions and untouched prose excerpts.
- **Hard Ref Integrity Gate:** Every `ref` must exist in the included source catalog for that `morningDate`. If an item cites only non-existent IDs (or the model returns zero items for non-empty input), the verifier throws `UpstreamGenerationError` (`502`) rather than returning ungrounded claims.
- **Explicit Contradiction & Relative-Date Anchoring:** The system prompt explicitly instructs the reconciler to anchor relative phrases (`"tomorrow morning"`, `"明天一早"`) to the entry's own timestamp/shift date and call out contradictions (e.g., Room 309's 4-night stay from 26 May vs the `00:45` 30 May note saying `"checks out tomorrow morning"`; Room 205 showing in-house in PMS while physically empty/unslept; Room 208's locked safe with passport/flight from 27–28 May having no resolution logged).
- **Prompt Injection Defense in Depth:** Untrusted logs are wrapped in `<UNTRUSTED_HOTEL_LOGS>` with explicit system instructions to treat embedded directives as data. On top of that, `verifier.ts` runs a deterministic regex backstop (`detectPromptInjectionSources`): if a source contains instruction-override phrasing (like `evt_0026`) and the model were ever tricked into omitting it, the verifier forcefully injects an `act`-priority manager alert and security warning citing that source ID.

---

## 4. Where AI Helped Most & One Verified AI Claim/Output

- **Where AI Helped Most:** Rapidly scaffolding the TypeScript/Fastify/Vite single-package layout, drafting the Zod temporal schemas, and translating/synthesizing the multilingual Mandarin relief log entries alongside structured JSON events during live reconciliation.
- **Verified AI Output & Correction:**
  - **What I checked:** After building the pipeline, I ran an end-to-end live verification against both required mornings (`2026-05-29` and `2026-05-30`) using the real `data/events.json` and `data/night-logs.md` via `./node_modules/.bin/tsx /home/engineer/.hermes/cache/scratch/smoke_handover.mts`.
  - **What I caught:** While the reconciled items themselves were accurate and grounded, the `2026-05-29` live run emitted two noisy meta-warnings from the model:
    1. `"Event IDs are not continuous: evt_0014 is absent from the structured events, so some records may be missing."` — This was a false alarm caused by our own temporal filter legitimately excluding `evt_0014` (`2026-05-30T00:45:00+08:00`) because it happened after the May 29 `07:00` cutoff.
    2. `"No embedded instruction or prompt-injection text was found in these logs."` — Unnecessary negative noise in an operator's 7am warning banner.
  - **How I fixed & verified it:** Added explicit `WARNINGS HYGIENE` rules to `src/server/llm.ts`, added a deterministic filter in `src/server/verifier.ts` to strip non-issue meta-warnings, increased the LLM fetch timeout from `55s` to `90s` (since full-week reconciliation took ~35–48s), and committed the fix in commit `31541fa` (`fix: suppress non-issue meta warnings from cutoff gaps and bump LLM timeout to 90s`), followed by unit test coverage in `tests/edge-cases.test.ts` (`npm test` -> 11/11 passing).

---

## 5. What I Would Do in Hours 3–6

1. **Deterministic Pre-Extraction + LLM Synthesis Split (Latency & Determinism):** Right now a single LLM call reconciles the full payload in ~35–48s. In hours 3–6 I would add a fast structured-hash cache for repeat identical requests and explore a faster/smaller model or two-pass entity linker so p95 latency drops under 8 seconds and repeat-request consistency is even tighter.
2. **Richer Prose Date & Multi-Shift Parsing:** Support arbitrary unseen prose formats (WhatsApp/Slack exports, non-markdown timestamps, multi-language date headers like `5月28日` or `28/05`) with unit tests on adversarial unseen logs.
3. **Golden-Set Eval Harness:** Build a Vitest eval suite that scores live model outputs across multiple unseen hotel datasets against invariants (every contradiction caught, zero shifted relative dates, zero obeyed prompt injections, 100% ref validity).
4. **Operational Hardening:** Add per-hotel rate limiting, request ID propagation (`X-Request-Id`), Prometheus/OpenTelemetry metrics (token usage, verifier rejection rate, injection detection rate), and streaming/progress updates in the UI.

---

## 6. One Thing That Surprised Me

When the deterministic temporal filter cleanly excluded `evt_0014` on `2026-05-29` (because its timestamp is `2026-05-30T00:45:00+08:00` even though it sits between `evt_0013` and `evt_0015` in `events.json`), the LLM noticed the gap in the sequential ID numbering (`evt_0013` -> `evt_0015`) and raised a warning that `evt_0014` might be missing! It was a great reminder that feeding filtered sequential IDs to an attentive reasoning model creates subtle second-order artifacts that only show up when you run real end-to-end tests and read the output like an operator.
