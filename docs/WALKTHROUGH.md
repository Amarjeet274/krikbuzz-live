# Architecture & 20-minute walkthrough

## System diagram

```mermaid
flowchart LR
  UI[React / Zustand / PWA] -->|REST + JWT| API[Express API]
  UI <-->|Native WS /ws| Hub[WebSocket hub]
  Sim[2.4s simulator] --> TX[Mongo transaction / match lock]
  API --> TX
  TX --> DB[(MongoDB state, balls, predictions)]
  TX --> Hub
  TX --> Redis[(Redis Pub/Sub)]
  Redis --> Hub2[Second hub]
  Hub2 <--> UI2[Fans]
  DB --> AI[Async leased commentary worker]
  AI --> Gate[Shared quota / priority scheduler]
  Gate --> LLM[OpenAI-compatible LLM]
  Gate --> DB
  AI --> DB
  AI --> Redis
```

### Source map
- `server/src/domain.ts`: pure scoring and prediction domain; start here. No DB or network, so easy to unit-test.
- `server/src/index.ts`: indexes, auth, REST, Mongo transactions, WS hub, simulator, durable AI worker, push, static serving.
- `server/src/ai.ts`: batch option selection, moderation, timeout, grounded Q&A. `ai-scheduler.ts` manages admission, priority, retries and cooldown; `ai-budget-mongo.ts` stores a shared rolling quota and distributed provider lease.
- `client/src/store.ts`: Zustand state, REST, replay/reconnect, offline save, deduplication.
- `client/src/main.tsx`: responsive interface; `client/public/sw.js`: offline shell and push.
- `tests/`: unit, API contract and 50-client network load tests.

## Explain the critical paths

1. **Delivery:** transaction writes a common match state revision, reads state, checks timestamp gate, computes next score, stores ball and settles predictions together. If two replicas race, Mongo retries the losing transaction. Only the committed ball is published. Sequence increments per delivery even for wides/no-balls; legal counter increments only for legal deliveries. Inning IDs never reset to preserve prediction uniqueness. Each innings finishes at 120 legal balls or 10 wickets. This is an endless pair of innings, not full chase/winner simulation. Illegal deliveries model one extra plus bat runs for no-balls; advanced dismissal/extra rules (byes, leg byes, free hit, run-outs) are outside this simulator's delivery model.
2. **Reconnect:** socket is registered before historical query, marks peer as replaying, queries DB for all seq greater than last acknowledged. Events arriving during replay mark dirty; cursor drains in order then checks again. For a ready peer a consecutive ball is sent immediately; gaps trigger DB recovery. Client discards duplicates and reconnects if sequence jumps. Redis distributes events and 500ms DB high-water audit repairs lost publication.
3. **Prediction:** over number is 1-based, unique `(matchId,userId,innings,over)` index. Same state-write transaction as simulator means no time-of-check race. Current over open only before its first delivery (including illegal); next over can be predicted during current one. At final delivery the simulator calculates bucket and updates all pending matching predictions inside the commit. Unplayed future overs voided.
4. **Moderation:** persistent sliding-window per-user rate limit before model call. Basic abuse check returns 422, configured LLM classifies other messages, unknown/error fails closed. Only allowed messages persist and fan out. HTML is rendered as escaped text by React.
5. **AI hallucination prevention:** no free-form generated numerical claims. Server computes score and supported Q&A statistics from Mongo state. LLM returns an integer selecting an approved sentence; invalid output falls back. Unknown questions refuse. Ball event contains an immediate factual sentence; background worker leases pending balls in Mongo and selects AI version, stores and broadcasts update. A slow provider never delays ball delivery. The worker groups deliveries and validates the entire index array before saving AI text. Pending commentary lives on the ball records; an expiring claim lets a replacement worker recover abandoned jobs. 429 honors Retry-After with exponential backoff and uses a persisted shared cooldown. Moderation and Q&A reserve part of the rolling minute/day budget and are prioritized in each server queue; already-running calls are not preempted. Failed admission does not increment job retry counts. Normal chat fails closed if moderation cannot run. Summaries publish facts immediately and try a single background AI request; summary enrichment is not retried.
6. **At 100,000 fans:** synchronous per-peer serialization/network buffers and bandwidth fail first, then socket memory, DB reconnect load, leaderboard aggregation and prediction write contention. Improve with single authoritative match partition, pre-serialized payload, distributed fanout workers, Redis streams or broker with durable offsets, regional hubs, backpressure disconnect, batched standings, cached snapshots and replay tiers. Load balancer supports upgrade and TLS; no single-node memory is source of truth. Mongo state lock is deliberately conservative, not designed for massive concurrent writes.
7. **Auth:** bcrypt hashes; JWT signed HS256, 7-day expiry, verified against DB role for each protected route. Signup ignores supplied roles. Admin seeded only from environment and does not promote an existing account. UI visibility does not replace server auth. Local-storage token simplifies evaluator Bearer contract; CSP hardening and token refresh/revocation would be next production steps.
8. **PWA:** service worker caches build shell/assets, local storage retains last score/feed, no cached authenticated API responses. Push via VAPID and explicit permission, no live data generated while offline. Voice recognition depends on support and microphone permission.

## Suggested demo flow

Open match, watch legal/illegal deliveries, sign up with a fan, submit a next-over prediction and show duplicate/locked state. Open a second browser/tab and post chat; try an insult (422). Ask top scorer and unsupported question. Disconnect network for several deliveries, reconnect and show sequential ball numbers (DevTools WS frames). Show leaderboard updating at over completion. Log in as admin and simulate; show fan request is 403. Explain database indexes and the test results. If AI configured, show asynchronous AI commentary updates.

Understand these paths yourself before submitting. Avoid claiming features have been verified when they have not.
