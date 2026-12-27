# Krikbuzz Live — Architecture

## System Diagram

```mermaid
flowchart LR
  Sim[Ball Simulator<br/>demo match, 2.5s/ball] -->|appendBall seq++| Store[(Store: JSON + WAL-safe atomic writes)]
  Sim -->|publish event| Bus[PubSub Bus<br/>Local EventEmitter / Redis]
  Sim -.->|async non-blocking| AI[AI Service<br/>Gemini/Groq/OpenAI + Grounded Templates]
  AI -.->|commentary & summary| Bus
  Bus --> Hub[WebSocket Hub /ws<br/>replay since=seq + fan-out]
  Hub -->|real-time JSON frames| Client[Mobile-First PWA Client<br/>60fps Canvas Pitch + SW Offline]
  Client -->|REST Bearer Auth| API[Express API]
  API --> Store
  API --> AI
```

## Components

1. **Ball Simulator (`src/cricket/simulator.js`)**: Drives the always-live `demo` match (India vs Australia, 5-over T20 Blitz) at 2.5s per ball, looping forever across match cycles while keeping `seq` strictly monotonically increasing.
2. **Cricket Engine (`src/cricket/scorecard.js`)**: Single source of truth that derives runs, wickets, legal-ball overs, run rate, target/RRR, fall of wickets, batting/bowling cards, over lock checks, and structured `facts` directly from the sequenced ball log.
3. **WebSocket Hub (`src/ws/hub.js`) & PubSub (`src/ws/pubsub.js`)**:
   - Endpoint: `/ws?matchId=<id>&since=<seq>`.
   - On reconnect, puts the socket in `replaying = true` with a temporary `replayQueue`, binary-searches missed balls (`seq > since`), sends them in ascending order, flushes queued live events deduplicated by `seq <= client.lastSentSeq`, then emits `sync_complete`.
   - Serializes each broadcast payload once (O(N) fan-out) with a `1 MB` backpressure cap and 30s ping/pong heartbeats.
   - Switches cleanly to Redis pub/sub when `REDIS_URL` is configured (G1).
4. **AI Service (`src/ai/aiService.js`)**:
   - **M6a Commentary**: Fire-and-forget async call after the ball is already broadcast so LLM latency never blocks the live feed.
   - **M6b Ask the Match**: Extracts deterministic `facts` from stored balls, refuses out-of-scope queries immediately, and verifies every numeric value in any LLM response against `facts` (`verifyNumericGrounding`) before returning it.
   - **M5 Moderation**: Blocks abuse, hate speech, harassment, and spam links with HTTP `422` (refunding the rate-limit slot so blocked spam doesn't affect valid message limits).
   - **G2 Innings Summary**: Emits 3 grounded highlights when each innings completes.
5. **Frontend (`public/`)**: Zero-build mobile-first PWA with an offscreen-cached 60fps HTML5 Canvas cricket pitch stage (`public/components/pitchStage.js`), modular UI components (`public/components/ui.js`), offline scorecard snapshot caching (`public/sw.js`), wicket browser alerts, and Voice "Ask the match" (Web Speech API).

## Data Model

| Entity | Key Fields | Constraints / Notes |
| --- | --- | --- |
| `User` | `id`, `email`, `passwordHash`, `name`, `role`, `createdAt` | Unique lowercase `email`; `bcryptjs` hash; signup enforces `role: "fan"` |
| `Match` | `id`, `title`, `oversPerInnings`, `cycle`, `latestSeq`, `teams` | `id: "demo"` always seeded and live |
| `Ball` | `matchId`, `seq`, `cycle`, `innings`, `over`, `ballInOver`, `isLegal`, `batter`, `bowler`, `runs`, `extras`, `extraType`, `totalRuns`, `isWicket`, `commentary` | Strictly increasing integer `seq` per match; binary-searchable for `since=<seq>` |
| `Prediction` | `id`, `matchId`, `userId`, `cycle`, `innings`, `over`, `bucket`, `status`, `actualRuns`, `points`, `outcome` | Unique `(matchId, userId, cycle, innings, over)`; locked once over starts; scored `10` exact / `3` adjacent / `0` miss |
| `ChatMessage` | `id`, `matchId`, `userId`, `userName`, `role`, `text`, `createdAt` | Rate limited `5 / 10s` per user (`429`); moderated (`422`); capped at last 500 per match |
| `InningsSummary` | `id`, `matchId`, `cycle`, `innings`, `team`, `score`, `overs`, `highlights[]` | Generated asynchronously on innings end (G2) |

## Key Trade-Offs

- **Atomic JSON store (`data/db.json`) vs PostgreSQL**: Chosen so the project starts instantaneously with zero native C++ build steps (`npm install && npm start`) on Windows/Linux/containers. Trade-off: single-writer process — for multi-node production, swap `src/db/store.js` to PostgreSQL + Redis streams.
- **Zero-build ES modules frontend vs Vite/React bundler**: Eliminates transpilation issues, keeps bundle size tiny, and enables instant offline Service Worker caching with an offscreen-baked 60fps pitch canvas. Trade-off: less ecosystem ergonomics than TypeScript + React for a very large team.
- **Deterministic grounding + optional LLM vs LLM-only**: Prevents hallucinated stats and guarantees instant responses even without an API key. Trade-off: template phrasing is less varied when no LLM key is configured.
- **Long-running Node server vs Serverless (Vercel)**: `src/server.js` runs full WebSockets (`/ws`) + always-live `setInterval` simulator on Render/Railway/Koyeb/localhost, while `api/index.js` + `vercel.json` supports serverless REST deployments using `/tmp`.

## What Breaks First at 100,000 Fans

1. **Single-process WebSocket hub**: File descriptor limits, memory (~2–5 GB), and synchronous `ws.send()` loops spike tail latency. *Mitigation:* Horizontally scale stateless WS gateway pods behind an L7 load balancer connected via Redis pub/sub (`src/ws/pubsub.js`) or NATS.
2. **File-backed store (`data/db.json`)**: Full JSON flush won't scale across pods. *Mitigation:* Move to PostgreSQL (unique constraints on `(match_id, seq)` and predictions) + Redis sorted sets/streams for hot ball replay and leaderboards.
3. **Thundering-herd reads & AI bursts**: Cache `GET /api/matches` and `balls` at CDN edge (`s-maxage=1`), deduplicate `/ask` responses per `(matchId, latestSeq, question)`, and queue async commentary generation.
