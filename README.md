# Krikbuzz Live

Follow a simulated India vs Australia T20 match from your phone. Watch the score without signing in, then join the chat, predict the next over or ask who leads the batting.

[Workflow](#match-workflow) · [Architecture](#architecture-diagram) · [Data model](#data-model) · [Trade-offs](#engineering-trade-offs) · [API](#api-contract) · [Verification](#verification)

## Setup and test logins

1. Install Node 26 and run `npm ci` from the repository root.
2. Copy [.env.example](.env.example) to `.env` with `Copy-Item .env.example .env` in PowerShell or `cp .env.example .env` on Unix. The defaults work without a model key.
3. Run `npm start`. Visit http://localhost:3000 in a fresh browser window. The score should change within a few seconds.
4. For a local test login, run `node --env-file-if-exists=.env test-login.js` in another terminal. It creates a random fan, verifies login and prints credentials once. The account persists in the local database. For a hosted demo, use **Sign in → Create account** with a unique email and password. No email delivery is required.
5. To test admin access locally, create a second test fan. Replace the example email in `node --env-file-if-exists=.env admin.js fan@example.com` with that fan’s email. Never publish an admin password.

Signup requires a name, email and password of at least eight characters. The server assigns the fan role regardless of the request body. Sign out clears the browser’s copy of the token. The token remains valid until expiry.

## Match workflow

1. **Open the match.** A new database starts with 45 simulated deliveries. The client connects to `/ws?matchId=demo&since=0` on its first visit and displays the latest score, batting figures and commentary.
2. **Predict the next over.** A signed-in fan picks `0-5`, `6-10` or `11+`. The first delivery of the predicted over locks it, even if that delivery is a wide.
3. **Score each delivery.** Every 2.5 seconds the simulator calculates the next score. SQLite saves the ball and any points due in one transaction. An exact bucket earns 10 points, an adjacent bucket earns 3 and the remaining bucket earns 0.
4. **Update every viewer.** After commit, the hub broadcasts the ball and, when applicable, the updated standings. A validated AI commentary line can replace the initial template later without changing the score.
5. **Chat or ask.** The server allows five chat attempts per fan per ten seconds. It stores and broadcasts accepted messages. For questions such as “Who is the top scorer?”, the server selects the highest batting total from the current innings snapshot.
6. **Reconnect after a network loss.** If the last saved sequence was 42 and the server has reached 45, the client sends `since=42`. The hub queues 43, 44 and 45 in order before the next live delivery. The browser reconnects if it sees a gap.

## Architecture diagram

One Node.js process runs the HTTP API, simulator and WebSocket hub. Only the browser and the optional model provider sit outside the application host.

```mermaid
flowchart TB
    Fan[Mobile or desktop browser]
    Fan -->|HTTP requests| API
    Fan -->|Last saved sequence| Hub
    Hub -->|Replay and live events| Fan
    subgraph Host[Application host]
        API[Node.js API] <-->|Accounts, picks and chat| DB[(SQLite in WAL mode)]
        Sim[Ball simulator] --> Score[Score delivery and settle picks]
        Score -->|Atomic write| DB
        Score -->|After commit| Hub[WebSocket hub]
        DB -->|Ordered replay| Hub
        API -->|Accepted chat| Hub
        Guard[Validate commentary] --> DB
        Guard --> Hub
    end
    Score -->|Background request| AI[Optional LLM provider]
    AI -->|Candidate line| Guard
    API <-->|Moderation and question classification| AI
```

## Data model

| SQLite table | Identity and fields | How the app uses it |
| --- | --- | --- |
| `users` | Primary key `id`, unique `email`, `name`, `salt`, `hash`, `role` | Stores salted scrypt password hashes and server-assigned roles. |
| `sessions` | Primary key `hash`, `uid`, `expires` | Maps a bearer-token digest to a user for seven days. |
| `balls` | Integer primary key `seq`, JSON `data` | Stores the delivery, cumulative score, batting figures and commentary. The latest row restores the simulator after restart. |
| `picks` | Composite primary key `(uid, innings, over)`, `bucket`, `points` | Enforces one prediction per fan per over. Unsettled points are NULL. The leaderboard sums settled points by user. |
| `chat` | SQLite `rowid`, `uid`, `name`, `text`, `time` | Stores accepted messages. The client loads the latest 50. |

The application links each `uid` to `users.id`. SQLite does not enforce these relationships with foreign keys. The single match ID `demo` is implicit. Sequences and innings IDs continue across fixtures, so leaderboard totals also span fixtures.

## Engineering trade-offs

| Decision | Benefit | Cost or limitation |
| --- | --- | --- |
| One simulator and one event loop | Replay and live delivery share a clear order. | Long replays and synchronous database work can delay other viewers. A second independent simulator would create conflicting deliveries. |
| Full score snapshot per delivery | Fast recovery and grounded answers without rebuilding the innings. | Repeated batting data increases storage and first-load traffic. |
| Server-rendered answers from a fixed set of intents | Every displayed statistic comes from recorded play. | Unsupported questions receive a refusal. Classification can still choose the wrong intent. |
| Background commentary and synchronous moderation | Scoring continues while the provider responds. Chat is checked before publication. | Commentary may arrive later. Configured moderation outages temporarily block chat. |
| Browser cache for offline reading | Fans can reopen the last saved scorecard without network access. | Offline scores may be stale. Predictions and chat require a connection. |

See [ARCHITECTURE.md](ARCHITECTURE.md) for crash recovery, trust boundaries and the proposed multi-instance design.

## Feature status

| Area | Status |
| --- | --- |
| M1–M3 | Fan/admin access, SQLite delivery log, live score and ordered replay implemented. Local 50-client test passed. |
| M4–M5 | Prediction locking, scoring, standings, chat and rate limiting implemented. Model moderation requires AI_KEY. |
| M6 | Constrained commentary and question classification integrated. Only fallback mode tested locally. |
| M7 | Mobile and desktop smoke checks passed. Keyboard and screen-reader coverage is partial. |
| Bonus | Offline shell and scorecard tested in Chrome. Voice questions require browser support and microphone access. |
| Pending | Redis gateways, AI innings highlights, wicket push notifications and public deployment verification. |

## API contract

Use `demo` for `:id` and `<id>`. Protected calls use `Authorization: Bearer <token>`. JSON request fields appear below.

| Method | Path | Input or result |
| --- | --- | --- |
| GET | `/api/health` | `{"status":"ok"}` |
| POST | `/api/auth/signup` | email, password, name → token, user |
| POST | `/api/auth/login` | email, password → token, user |
| GET | `/api/matches` | matches |
| GET | `/api/matches/:id/balls?since=<seq>` | balls strictly after seq |
| WebSocket | `/ws?matchId=<id>&since=<seq>` | JSON events with type ball and increasing integer seq |
| POST | `/api/matches/:id/predictions` | innings, over, bucket (`0-5`, `6-10`, `11+`) |
| GET | `/api/matches/:id/leaderboard` | leaderboard |
| POST | `/api/matches/:id/chat` | text |
| POST | `/api/matches/:id/ask` | question → answer |
| POST | `/api/matches/:id/simulate` | Admin only. Advances one delivery. |

## AI usage log

| Stage | Tool and use | Validation |
| --- | --- | --- |
| Development | OpenAI Codex assisted with the simulator, API, UI, tests and documentation. | Node tests and Playwright Chrome smoke checks. |
| Runtime commentary | Chat completions compose a short constrained phrase from the delivery. | Validate the opening and player placeholders before saving. |
| Runtime questions | Chat completions classify the question. | Render only stored statistics from the selected answer template. |
| Runtime moderation | Chat completions label user text SAFE or BLOCK after local checks. | Reject abuse with 422 and unavailable moderation with 503. |

No hosted model calls were verified during local testing. Do not commit keys, generated logins, session tokens or database files.

## AI configuration

Create an untracked .env file with AI_KEY. Optional AI_URL defaults to https://api.openai.com/v1/chat/completions and AI_MODEL defaults to gpt-4o-mini. Use a compatible chat completions provider. It receives ball facts, questions and chat text. Budget for a commentary request every 2.5 seconds and one request per question or chat message that passes local filters.

The first broadcast includes factual template commentary. A background request composes a constrained line. Only an allowed opening for that outcome and a valid player phrase can replace the original. Clients receive a commentary event keyed by seq. Historical seed balls use templates. Questions are classified into a fixed set of supported current-innings queries. The server renders the answer using the stored delivery snapshot, including cumulative batting totals. Model prose and numbers never enter the answer. Unknown labels get a refusal. Intent misclassification remains possible.

Without a key, templates, narrow question patterns and an English abuse filter run locally. This mode has limited language coverage. When configured moderation fails the server returns 503. Abuse returns 422. Attempted messages count toward the limit, including rejected ones.

## Match and replay

Innings IDs increase across loops. Odd innings are India, even innings Australia chasing the previous score plus one. Overs are one-based. A wide adds one without advancing the legal count. Wickets here are legal dot balls. A partial final over settles on its actual total. Picks open for the following over, including the next innings at over 20. If an innings ends early, unplayed future overs award no points. A unique database key prevents duplicate picks. The synchronous write transaction commits the ball and prediction scores together.

GET /api/matches/demo/balls?since=42 and /ws?matchId=demo&since=42 use an exclusive cursor. The socket handler queues SQLite rows in ascending sequence before yielding the event loop to the simulator. WebSocket ordering preserves that boundary. The client saves its latest 40 deliveries and reconnects from the last sequence. The service worker caches the app shell. Reload once online before testing offline. Voice input depends on browser speech recognition and microphone permission.

## Verification

With Chrome installed, run `node check-link.js` against the running local server or `node check-link.js https://your-host.example` against a deployed origin. It opens an isolated browser context with no prior login, checks the scoreboard, waits for a newer ball and checks health.

Run `npm test` for scoring, auth, role checks, prediction restrictions, chat, grounded answers and a 50-client replay and delivery check. Run `node browser-check.js` with Chrome installed for a browser smoke test. Both run isolated in-memory servers without paid calls.

## Deployment limits

Set `PORT` and `DB` to override the port and SQLite file path. Use one process with a persistent disk and serve over HTTPS with WebSocket upgrades enabled.

At 100,000 viewers, socket memory, outbound bandwidth and synchronous fan-out are likely bottlenecks. New clients starting at zero also replay the entire history. Measure send queues, event loop lag and tail latency. Bootstrap from a recent snapshot, page older history, and move fan-out to several gateways with bounded queues. Use a single simulator leader, shared transactional storage and Redis pub/sub with sequence gap recovery. Buffer live events during replay and deduplicate at the cursor. Move rate limits to shared storage, add authentication throttling, token revocation and monitoring before public deployment.
