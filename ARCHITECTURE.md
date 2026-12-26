# Krikbuzz Live architecture

One Node 26 process owns the simulated match `demo`. All times are server times. A single SQLite file holds the durable state.

```mermaid
flowchart LR
  UI[Mobile or desktop browser] -->|HTTP JSON| API[Node API]
  UI -->|since cursor| Hub[WebSocket hub]
  Hub -->|ordered ball events| UI
  Sim[2.5 second simulator] --> Score[Delivery and scoring logic]
  Score -->|atomic commit| DB[(SQLite WAL)]
  Score -->|after commit| Hub
  DB -->|ordered replay| Hub
  API <--> DB
  API -->|chat and standings| Hub
  API -->|moderation and intent| AI[OpenAI-compatible provider]
  Score -->|async commentary| AI
  AI --> Guard[Validate commentary grammar]
  Guard --> DB
  Guard --> Hub
  UI --> Cache[Service worker shell and local score history]
```

## Data model

| Table | Keys and contents | Purpose |
| --- | --- | --- |
| users | id, unique email, name, salt, hash, role | Signups always receive fan access. The server reads current roles for each protected request. |
| sessions | hash primary key, uid, expires | A digest identifies each bearer token. Sessions expire after seven days. |
| balls | seq integer primary key, data JSON | One immutable delivery outcome and cumulative score snapshot per sequence. Commentary can change asynchronously. |
| picks | composite key (uid, innings, over), bucket, points | NULL means unsettled. A completed over awards 10, 3 or 0. |
| chat | implicit rowid, uid, name, text, time | Accepted messages only. The UI loads the latest 50. |

The match is implicit in all tables. Adding another match requires a match ID in the storage keys, rate-limit scope and socket subscriptions. Innings IDs keep increasing through restarts and successive fixtures. Leaderboard totals span all loops.

## Ordering and recovery

1. Calculate a new snapshot from the last committed delivery. Wides count toward runs and the over bucket but never increment legal balls. The first delivery, even a wide, closes that over to new picks.
2. Insert the delivery and settle eligible picks in one transaction. Broadcast after commit. A crash between commit and broadcast leaves a replayable row.
3. On reconnect, the browser supplies the last saved sequence. The single event loop reads rows in ascending order and queues all rows after that cursor before the next simulation tick can run. The browser rejects gaps and reconnects. Commentary updates use the original sequence and never advance the cursor.
4. Resume after restart from the highest sequence. A missing cursor requests the full history. A snapshot per ball simplifies recovery at the cost of repeated data.

## Trust boundaries and trade-offs

- Question classification selects a server-owned answer. The server uses stored batting and innings aggregates for all numbers. A wrong classification may answer the wrong question. Unsupported intents return a refusal.
- Commentary never delays scoring. Chat waits for moderation when configured and fails closed on provider errors. Rate limits are process-local and reset on restart.
- The local cache supports offline reading. It does not queue writes. Bearer tokens in browser storage are exposed to any successful same-origin script injection.
- Full-history replay, synchronous SQLite work, per-client buffers and outbound bandwidth constrain scale. With 100,000 clients and a 1 KB payload every 2.5 seconds, ball traffic alone averages about 40 MB/s before protocol overhead. Delivery within a second requires much higher burst capacity.
- For multiple gateways, elect one simulator, share transactional storage, and publish committed sequence IDs via Redis. Subscribe before reading the replay high-water mark, buffer events during replay, discard duplicates and repair gaps from storage. Bound queues and disconnect slow readers. Use shared rate limits. Redis and horizontal scaling are design proposals only.
