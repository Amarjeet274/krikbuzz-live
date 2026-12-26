# Krikbuzz Live — Architecture

## Scope and design goals

Krikbuzz Live is a mobile-first match centre for a fictional, continuously simulated T20 match (ID `demo`). The backend persists a globally increasing delivery sequence, broadcasts committed deliveries, and makes the match usable without waiting for an LLM. This is not a feed from real cricket matches. It models legal deliveries, wides, no-balls, wickets, runs, strike rotation and 20-over innings; it is not a complete professional cricket rules engine.

## System overview

```mermaid
flowchart LR
    Browser["React + Vite + TS + Tailwind + Zustand"] -->|"HTTPS REST; JWT bearer"| API["Express API"]
    Browser <-->|"WSS: /ws?matchId=demo&since=seq"| Hub["Native ws hub"]
    Sim["Always-live simulator"] --> TX["MongoDB transaction / match lock"]
    API --> TX
    API --> DB[("MongoDB replica set")]
    TX --> DB
    TX -->|"After commit"| Hub
    TX -->|"After commit"| Redis[("Optional Redis Pub/Sub")]
    Redis --> Hub2["Second ws hub"]
    Hub2 <--> Fan2["Other fans"]
    DB --> Worker["Leased async commentary worker"]
    Worker --> Scheduler["Priority scheduler + durable request gate"]
    API -->|"Moderation / Q&A"| Scheduler
    Scheduler <--> DB
    Scheduler --> LLM["OpenAI-compatible AI provider"]
    Worker -->|"Validated enrichment"| DB
    Worker --> Hub
    Worker --> Redis
    Browser --> PWA["Service worker / local cache / voice / push"]
```

The Docker build compiles UI assets and the Express server serves them on the same origin as the API and WebSocket endpoint. The service must stay running to generate deliveries. A MongoDB replica set is required for transactions; Redis is optional for one instance and needed for immediate pub/sub across instances. Nothing in the browser requires access to secret provider keys.

## Source map

| Path | Responsibility |
|---|---|
| `client/src/main.tsx` | Responsive scoreboard, tabs, auth, predictions, chat, assistant and controls |
| `client/src/store.ts` | Zustand state, REST, reconnect/deduplication, offline data |
| `client/public/sw.js` | Offline application shell and push |
| `server/src/domain.ts` | Pure scoring, bucket scoring, prediction eligibility and grounded fact selection |
| `server/src/index.ts` | Express routes, MongoDB transactions, native ws hub, simulator, AI work claims, pub/sub and push |
| `server/src/ai.ts` | Provider requests, factual option selection, moderation and Q&A |
| `server/src/ai-scheduler.ts` | Local priority queue, rolling request caps, admission, retry/backoff |
| `server/src/ai-budget-mongo.ts` | Durable shared budget and provider lease |
| `tests/` | Unit, contract, load, advanced concurrency and AI recovery tests |

## Data model and invariants

| Collection | Essential fields | Index / invariant |
|---|---|---|
| states | matchId, seq, innings, runs, wickets, legalBalls, overRuns, overStarted, batters, bowlers, striker, lastBallAt | Unique matchId; shared revision write serializes simulator and prediction writes |
| balls | matchId, seq, innings, over, ballInOver, kind, legal, batRuns, extras, runs, wicket, score, nextScore, commentary, commentarySource, createdAt, optional AI claim/lease/attempts | Unique (matchId, seq); AI queue indexes by source/lease and source/seq |
| users | email, name, passwordHash, role | Unique email; fan signup; admin seeded by server environment |
| predictions | matchId, userId, innings, over, bucket, status, actual, points, createdAt | Unique (matchId, userId, innings, over); over lookup; settle/void in transaction |
| messages | id, matchId, userId, name, text, createdAt | matchId + createdAt; store only after moderation passes |
| rateLimits | key, hits, expiresAt | Unique key; TTL expiresAt; transactional sliding windows |
| summaries | matchId, innings, highlights, source | Unique (matchId, innings) |
| subscriptions | browser push endpoint and keys | Unique endpoint; optional VAPID |
| aiBudgets | _id (quota scope), hits, nextAt, cooldownUntil, owner, leaseUntil, failures, revision | One ledger per shared upstream allowance; transaction ensures one admission lease |

The score and ball history are authoritative; Redis is a notification mechanism, not an authoritative log. Delivery sequence never resets at an innings transition. Previously persisted ball scoring fields are not overwritten by AI enrichment.

## Delivery and replay

```mermaid
sequenceDiagram
    participant S as Simulator
    participant M as MongoDB
    participant W as WebSocket hub
    participant C as Client
    S->>M: Transaction: lock, read state, apply delivery,<br/>insert sequenced ball, settle predictions, write state
    M-->>S: Commit
    S->>W: Publish committed ball
    W-->>C: type=ball, seq=N
    C--xW: Network interrupted
    C->>W: Connect with since=N
    Note over W: Register peer before querying DB
    W->>M: Query seq > N ascending
    M-->>W: Missed deliveries
    W-->>C: Replay N+1…latest
    Note over W: Concurrent publishes mark replay dirty;<br/>drain again before ready
    W-->>C: ready, then consecutive live events
```

A ready peer gets consecutive deliveries immediately; gaps trigger a database drain. A 500 ms audit repairs missed ball broadcasts. Clients ignore duplicate sequence numbers and reconnect if a gap remains. Slow consumers with excessive socket buffers are disconnected and can reconnect. Non-ball updates do not share the ball sequence/replay guarantee. An innings loops after 120 legal balls or 10 wickets; legal balls alone determine overs and run rate.

## Predictions and auth

Over numbers are 1-based. A fan can predict the current over before its first delivery, or the immediately following over while the current over is underway. Even a wide/no-ball starts an over and locks that over's prediction. A unique index prevents duplicate entries; both simulator and prediction creation write the match lock within a MongoDB transaction. Completed over totals map to 0–5, 6–10 or 11+; points are 10 for exact, 3 for adjacent, 0 otherwise. Unplayed predictions at innings end are voided.

Passwords are bcrypt hashes; HS256 bearer JWTs expire after seven days and the role is retrieved from the database. The server ignores client-supplied signup roles. Simulate is admin-only and predictions fan-only. The admin account is provisioned via private environment variables. The app does not expose credentials in the UI or docs.

## AI pipeline and grounded answers

```mermaid
flowchart TD
    A["Committed delivery with factual fallback"] --> B["Broadcast immediately"]
    A --> C["Persist pending commentary on ball"]
    C --> D["Claim batch with expiring lease"]
    E["Chat moderation"] --> F["Priority scheduler and shared quota"]
    Q["Ask the match"] --> F
    D --> F
    F --> L["LLM: choose factual text / classify"]
    L --> V{"Valid response?"}
    V -->|"Yes: commentary"| X["Persist validated result and publish"]
    V -->|"429 / temporary failure: commentary"| R["Retry-After / exponential backoff; retain work"]
    R --> C
    V -->|"Unavailable: chat"| N["503; fail closed"]
    V -->|"Unavailable: Q&A"| G["Return server-computed facts"]
```

The model is given factual text alternatives computed from match data, and asked to select one index per ball. The whole batch is validated before persistence. Supported Q&A is computed from stored score state, so the model cannot introduce unsupported statistics; unsupported questions refuse. Moderation applies a basic abuse rule and, when configured, an LLM classification; an invalid or unavailable model response fails closed. Innings summaries immediately persist three server-derived highlights, with best-effort AI enrichment.

The scheduler admits moderation before questions before background work within a process; interactive calls have reserved request capacity. All replicas sharing a provider allowance must use the same Mongo database, policy, quota scope and synchronized clocks. A rolling minute/day budget plus an in-flight lease coordinates admission. HTTP 429 creates a persisted, shared cooldown; the longer of Retry-After and exponential backoff applies. Background claims are durable on ball documents. A crash leaves a lease which expires; jobs are retried, not discarded.

## Exact contract

See the endpoint table in README.md. Required paths: GET /api/health, POST /api/auth/signup, POST /api/auth/login, GET /api/matches, GET /api/matches/:id/balls?since=seq, WS /ws?matchId=id&since=seq, POST /api/matches/:id/predictions, GET /api/matches/:id/leaderboard, POST /api/matches/:id/chat, POST /api/matches/:id/ask, POST /api/matches/:id/simulate (admin only). The single supported match ID is demo. Ball messages carry type=ball and integer seq.

## Trade-offs and what breaks first at 100,000 fans

| Design | Trade-off / next step |
|---|---|
| One match-state write lock | Atomic correctness; high write contention under many predictions. Partition by match, optimize admission/settlement and benchmark. |
| Native ws + one JSON payload per peer | Simple contract, but CPU, memory, buffers and bandwidth grow with connected fans. Pre-serialize broadcasts, regional hubs, backpressure, and horizontal fanout. |
| Redis Pub/Sub | Low latency; non-durable notifications. Ball gaps repaired from Mongo; consider durable stream offsets for other events. |
| Full history and indexed replay | Reliable catch-up; unbounded storage and expensive very-old replays. Add archive/replay tiers and pagination without losing required replay semantics. |
| Shared provider lease | Conservative quota enforcement; cannot absorb huge concurrent AI demand. Provision adequate capacity, design bounded queue latency and separate authorized budgets. |
| Grounded choices rather than free text | Strong numerical guardrails; less varied commentary and limited question coverage. Expand deterministic fact retrieval safely. |
| JWT in browser storage | Easy bearer contract; XSS defense, revocation and refresh need further hardening. |
| PWA / voice / push | Platform and permission dependent; no new score while offline. |
| AI capacity | At 2.4 seconds per delivery, up to 36,000/day or around 3,000 full 12-ball calls/day plus interactive traffic. Observed Groq daily cap of 100 cannot sustain this; provider quota and local cooldown may delay enrichment or block chat. |
| Real deployment | Local test success does not establish public network SLA, availability through 31 Jan, or 100k capacity. |

See docs/VERIFICATION.md and docs/WALKTHROUGH.md for recorded tests and walkthrough preparation. No public deployment or real AI-provider end-to-end success is claimed in this document.
