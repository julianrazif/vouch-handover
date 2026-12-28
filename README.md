# Vouch Night-Shift Handover Service

An automated, grounded morning handover service built for the Vouch Full Stack Engineer (Builder) technical assessment. It ingests structured front-desk JSON events and multilingual free-text relief logs, reconciles threads across multiple nights, and serves an action-first morning briefing over `POST /handover` plus a React browser view for morning selection and verbatim source inspection.

## Live Deployment

- **Browser View:** https://vouch-handover-izhr.onrender.com
- **API Endpoint:** `POST https://vouch-handover-izhr.onrender.com/handover`
- **Health Check:** `GET https://vouch-handover-izhr.onrender.com/healthz`

> Note: Hosted on Render free tier — the first request after 15 minutes of inactivity may take ~30–45s to wake up.

## Architecture

3-stage pipeline in a single TypeScript package (`Fastify 5` + `Zod` + `Pino` + `React 19` + `Vite` + `Vitest`):

1. **Deterministic Pre-processor (`schema.ts`, `time.ts`, `prose.ts`):**
   - Strictly validates JSON shape, `YYYY-MM-DD` calendar dates, UTC offset strings (`+08:00`, `-05:00`, `Z`), and ISO-8601 timestamps with explicit offsets (`400` on invalid input).
   - Computes the `07:00:00` shift cutoff in `hotel.timezone`, excludes events strictly after the cutoff, sorts out-of-order events chronologically, and tags each event as `current_shift` vs `prior_history`.
   - Splits `proseText` by shift headings and bullet/paragraph entries into verbatim `log_0001..log_NNNN` chunks, inferring each section's shift morning date so future prose sections are excluded cleanly.
2. **Grounded LLM Reconciler (`llm.ts`):**
   - Calls an OpenAI-compatible chat completions endpoint (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`) with strict untrusted-data boundaries (`<UNTRUSTED_HOTEL_LOGS>`) against prompt injection.
   - Consolidates multi-night threads across languages, classifies `priority` (`act` | `pending` | `fyi`) and `state` (`still_open` | `newly_resolved` | `new_tonight` | `resolved_earlier`), preserves relative date anchors, and flags contradictions/missing evidence.
3. **Deterministic Post-Verifier (`verifier.ts`, `service.ts`):**
   - Populates `sources[id].text` strictly from the original verbatim input (never model-rewritten text).
   - Rejects hallucinated source references with `502` rather than returning ungrounded claims or a fake empty handover.
   - Enforces temporal state consistency against source buckets and runs a deterministic prompt-injection backstop so suspicious guest instructions can never be silently dropped or obeyed.
   - Emits structured Pino JSON logs per request (`hotelId`, `morningDate`, `shiftCutoff`, `includedEvents`, `excludedFutureEvents`, `proseChunks`, `priorityBreakdown`, `warnings`, `durationMs`).

## Quick Start (Local)

```bash
npm install
npm test
npm run typecheck
npm run build

LLM_BASE_URL=https://ai.sumopod.com/v1 \
LLM_API_KEY=<your-api-key> \
LLM_MODEL=claude-sonnet-5-5 \
npm start
```

Open `http://localhost:3000` for the browser view.

## Sample `curl` Requests

### 1. Empty Feed Check (returns `200` with explicit feed warning)

```bash
curl -sS -X POST https://vouch-handover-izhr.onrender.com/handover \
  -H "Content-Type: application/json" \
  -d '{
    "hotel": { "id": "lumen-sg", "name": "Lumen Boutique Hotel", "timezone": "+08:00" },
    "events": [],
    "proseText": "",
    "morningDate": "2026-05-30"
  }' | jq .
```

### 2. Full Sample Dataset (`morningDate: "2026-05-30"` or `"2026-05-29"`)

```bash
node -e '
  const fs = require("fs");
  const ev = JSON.parse(fs.readFileSync("data/events.json", "utf8"));
  const prose = fs.readFileSync("data/night-logs.md", "utf8");
  process.stdout.write(JSON.stringify({
    hotel: ev.hotel,
    events: ev.events,
    proseText: prose,
    morningDate: "2026-05-30"
  }));
' | curl -sS -X POST https://vouch-handover-izhr.onrender.com/handover \
  -H "Content-Type: application/json" \
  --data-binary @- | jq .
```

## Deploying to Render

This repo includes `render.yaml`. Connect the repository in Render as a Web Service (Node), and configure:
- `LLM_BASE_URL`
- `LLM_API_KEY`
- `LLM_MODEL` (default `claude-sonnet-5-5`)

Build command: `npm install && npm run build`
Start command: `npm start`
Health check path: `/healthz`
