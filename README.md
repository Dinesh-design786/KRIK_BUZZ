# Krikbuzz Live

Use Node 26. Run `npm ci`, then `npm start`. Open http://localhost:3000. The demo creates 45 historical deliveries and adds a ball every 2.5 seconds. Set PORT and DB to override the port and SQLite path. Use one process and a persistent disk. Serve through HTTPS with WebSocket upgrades for remote use.

Watch anonymously. Sign up with a name, email and password of at least eight characters to chat, ask and predict. To promote an existing user from the server console run `node --env-file-if-exists=.env admin.js fan@example.com`. Signup ignores role fields. Passwords use salted scrypt. Only hashes of the random seven-day bearer tokens are stored on the server. Sign out clears local credentials. Tokens remain valid until expiry.

## AI configuration

Create an untracked .env file with AI_KEY. Optional AI_URL defaults to https://api.openai.com/v1/chat/completions and AI_MODEL defaults to gpt-4o-mini. Use a compatible chat completions provider. It receives ball facts, questions and chat text. Budget for a commentary request every 2.5 seconds and one request per question or chat message that passes local filters.

The first broadcast includes factual template commentary. A background request composes a constrained line. Only an allowed opening for that outcome and a valid player phrase can replace the original. Clients receive a commentary event keyed by seq. Historical seed balls use templates. Questions are classified into a fixed set of supported current-innings queries. The server renders the answer using the stored delivery snapshot, including cumulative batting totals. Model prose and numbers never enter the answer. Unknown labels get a refusal. Intent misclassification remains possible.

Without a key, templates, narrow question patterns and an English abuse filter run locally. This mode has limited language coverage. When configured moderation fails the server returns 503. Abuse returns 422. Attempted messages count toward the limit, including rejected ones.

## Match and replay

Innings IDs increase across loops. Odd innings are India, even innings Australia chasing the previous score plus one. Overs are one-based. A wide adds one without advancing the legal count. Wickets here are legal dot balls. A partial final over settles on its actual total. Picks open for the following over, including the next innings at over 20. If an innings ends early, unplayed future overs award no points. A unique database key prevents duplicate picks. The synchronous write transaction commits the ball and prediction scores together.

GET /api/matches/demo/balls?since=42 and /ws?matchId=demo&since=42 use an exclusive cursor. The socket handler queues SQLite rows in ascending sequence before yielding the event loop to the simulator. WebSocket ordering preserves that boundary. The client saves its latest 40 deliveries and reconnects from the last sequence. The service worker caches the app shell. Reload once online before testing offline. Voice input depends on browser speech recognition and microphone permission.

## Verification

Run `npm test` for scoring, auth, role checks, prediction restrictions, chat, grounded answers and a 50-client replay and delivery check. Run `node browser-check.js` with Chrome installed for a browser smoke test. Both run isolated in-memory servers without paid calls.

## Deployment limits

At 100,000 viewers, socket memory, outbound bandwidth and synchronous fan-out are likely bottlenecks. New clients starting at zero also replay the entire history. Measure send queues, event loop lag and tail latency. Bootstrap from a recent snapshot, page older history, and move fan-out to several gateways with bounded queues. Use a single simulator leader, shared transactional storage and Redis pub/sub with sequence gap recovery. Buffer live events during replay and deduplicate at the cursor. Move rate limits to shared storage, add authentication throttling, token revocation and monitoring before public deployment.
