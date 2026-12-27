# Krikbuzz Live — Real-Time Cricket Match Centre with AI

A mobile-first, real-time cricket match centre engineered to deliver ball-by-ball updates in under a second, replay every missed delivery on reconnect with zero gaps or duplicates, run locked over predictions with live leaderboards, moderate fan chat, and power strictly grounded AI commentary and Q&A.

## Quick Start

```bash
npm install
cp .env.example .env   # optional — works out of the box with grounded AI templates
npm start
```

Open **http://localhost:3000** in your browser.

- **Demo match ID:** `demo` (India vs Australia T20 Blitz, always live, loops forever with strictly increasing `seq`)
- **Seeded Admin login:** `admin@krikbuzz.live` / `admin123` (configurable via `.env`)

## Running Tests

```bash
npm test            # Unit + API contract tests
npm run test:load   # 50 concurrent WebSocket fan-out (<1s) + reconnect replay test
npm run test:all    # Full suite
```

## Architecture

```mermaid
flowchart LR
  Sim[Ball Simulator] -->|appendBall seq++| Store[(Atomic JSON Store)]
  Sim -->|publish event| Bus[PubSub Bus: Local / Redis]
  Sim -.->|async non-blocking| AI[AI Service: Gemini/Groq/OpenAI/Grounded]
  AI -.->|commentary event| Bus
  Bus --> Hub[WebSocket Hub /ws]
  Hub -->|replay since=seq + live| Clients[Mobile-First PWA Clients]
  Clients -->|REST Bearer Auth| API[Express API]
  API --> Store
  API --> AI
```

## API & WebSocket Contract

| Endpoint | Auth | Description |
| --- | --- | --- |
| `GET /api/health` | Public | Returns `{ "status": "ok", ... }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `201 { token, user }` (enforces `role: "fan"`) |
| `POST /api/auth/login` | Public | `{ email, password }` → `200 { token, user }` |
| `GET /api/auth/me` | Bearer | Returns authenticated user profile |
| `GET /api/matches` | Public | Lists matches including live scorecard snapshot |
| `GET /api/matches/:id` | Public | Match metadata, live scorecard, and innings summaries |
| `GET /api/matches/:id/balls?since=<seq>` | Public | `{ balls: [...] }` strictly after `seq`, sorted ascending |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Replays missed balls in order, then streams `{ type: "ball", seq, ... }` |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`); locks on over start, 1 per fan/over |
| `GET /api/matches/:id/predictions` | Bearer | Current user's predictions and scored outcomes |
| `GET /api/matches/:id/leaderboard` | Public | Live ranked leaderboard (`10` exact, `3` adjacent, `0` miss) |
| `GET /api/matches/:id/chat` | Public | Recent moderated chat messages |
| `POST /api/matches/:id/chat` | Bearer | `{ text }` — rate limited (5 / 10s → `429`), AI moderated (`422` on abuse) |
| `POST /api/matches/:id/ask` | Optional | `{ question }` → `{ answer, grounded, refused, source }` |
| `GET /api/matches/:id/summaries` | Public | AI innings summaries with 3 highlights (G2) |
| `POST /api/matches/:id/simulate` | Admin | Emits next/custom ball, burst, pause, or resume (`403` for fans) |

## Feature Checklist

- **M1 Auth & Roles:** `bcryptjs` password hashing, JWT Bearer auth, server-enforced `fan` and `admin` RBAC (signup ignores any client-supplied `role`).
- **M2 Live Feed & Scorecard:** Monotonic `seq` per ball, legal vs illegal extras (`wide`, `noball` don't increment overs), exact run rate, target/RRR, fall of wickets.
- **M3 Realtime & Replay:** Single-serialization O(N) fan-out, backpressure cap (`1 MB`), heartbeat pings, and replay-before-live queue with `lastSentSeq` deduplication.
- **M4 Predictions & Leaderboard:** Server-enforced over lock, unique `(matchId, userId, cycle, innings, over)` constraint, auto-scoring on over completion (`10` exact / `3` adjacent), live WS leaderboard updates.
- **M5 Fan Chat:** Realtime WS broadcast, sliding-window rate limiter (`5 msgs / 10 s` → `429`), AI moderation blocking abuse/hate/spam (`422`).
- **M6 AI Features:** Non-blocking async 1-line commentary per ball; strictly grounded "Ask the Match" with refusal on unanswerable queries and numeric citation verification.
- **M7 Product Quality:** Mobile-first responsive dark stadium UI, bottom tab navigation on mobile, 3-column desktop grid, offline/error/empty states, ARIA live regions, keyboard focus rings.
- **G1 Redis Pub/Sub Scaling:** Built-in `PubSub` adapter in `src/ws/pubsub.js` switches to Redis when `REDIS_URL` is configured (install `ioredis`).
- **G2 Innings Summaries:** Generates 3 grounded highlights at the end of every innings and pushes them live.
- **Bonus Features:** Browser push alerts for wickets, offline-capable PWA (`manifest.json` + `sw.js` + cached scorecard snapshot), and Voice "Ask the match" via Web Speech API.

## Walkthrough Answers

### 1. How a reconnecting fan gets missed balls (without gaps or duplicates)
1. Every delivery is assigned a strictly increasing integer `seq` (`1, 2, 3, ...`) — even across demo match loops, `seq` never resets.
2. When a fan's WebSocket reconnects at `/ws?matchId=demo&since=<lastSeq>`, `src/ws/hub.js` puts that socket in `replaying = true` mode with a temporary `replayQueue`.
3. It binary-searches stored balls for `seq > since` and streams them in ascending order, updating `client.lastSentSeq`.
4. Any live ball published during the replay is appended to `replayQueue` instead of racing ahead.
5. After replay finishes, `replayQueue` is flushed while skipping any event with `seq <= client.lastSentSeq`, guaranteeing strict ascending order, zero missed balls, and zero duplicates.

### 2. How we stop the AI from inventing stats
1. **Single source of truth:** `extractMatchFacts()` computes every stat (score, overs, run rate, top scorer, bowling figures, extras, fall of wickets, recent balls, leaderboard) deterministically from the persisted ball log.
2. **Explicit refusal:** Out-of-scope questions (weather, salaries, future predictions, unrelated topics) are refused immediately without calling an LLM.
3. **Numeric grounding verifier:** When an LLM key (Gemini/Groq/OpenAI/OpenRouter) is enabled, the prompt restricts answers solely to the JSON facts, and `verifyNumericGrounding()` inspects every number in the LLM reply against the facts object. If a hallucinated number appears, it discards the reply and falls back to the exact deterministic answer.

### 3. What breaks first at 100,000 fans (and how to scale it)
1. **First bottleneck — single-instance WebSocket hub & memory/file descriptors:** One Node.js process holding 100k TLS+WS sockets hits file descriptor limits, high RAM (~2–5 GB), and synchronous `send()` loop latency spikes during wickets/sixes.
   - *Fix:* Run horizontally scaled stateless WS gateway pods behind an L7 load balancer (ALB/NGINX/Envoy) connected via **Redis pub/sub** (already abstracted in `src/ws/pubsub.js`) or NATS/Kafka.
2. **Second bottleneck — JSON file persistence (`data/db.json`):** Rewriting a full JSON snapshot won't scale across pods or high write concurrency.
   - *Fix:* Move to PostgreSQL (with unique constraints on `(match_id, seq)` and `(match_id, user_id, innings, over)`) + Redis sorted sets/streams for hot ball replay (`since=<seq>`) and leaderboards (`ZADD`/`ZREVRANGE`).
3. **Third bottleneck — AI & read spikes:** Thundering-herd refreshes during a final-over thriller can overwhelm REST endpoints and LLM rate limits.
   - *Fix:* Cache `GET /api/matches` and `GET /api/matches/:id/balls` at the CDN edge (`Cache-Control: s-maxage=1`), cache identical `/ask` questions per `(matchId, latestSeq, normalizedQuestion)`, and keep commentary generation strictly async behind a bounded queue.
