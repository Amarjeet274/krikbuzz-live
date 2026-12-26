# Krikbuzz Live

A mobile-first, always-live **simulated** T20 cricket match centre. Built for the Round 2 full-stack challenge. A fictional Mumbai Meteors vs Delhi Falcons match loops forever with a globally increasing sequence, one delivery approximately every 2.4 seconds. No external cricket data is used.

## Start locally (recommended)

Prerequisites: Node.js 24 LTS, npm, Docker Desktop (or access to a MongoDB replica set). Clone/unzip, open a terminal in this folder:

```bash
cp .env.example .env  # Windows PowerShell: Copy-Item .env.example .env
npm ci
# Edit .env: random JWT secret, admin password and AI credentials
# Generate a secret: node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
docker compose up --build
```

Open **http://localhost:5000**. Docker starts MongoDB replica set, Redis, and the same-origin web/API/WebSocket server. MongoDB transactions require a replica set (standalone MongoDB does not work). MongoDB/Redis ports are loopback-only. This compose configuration is for local development; use managed authenticated services in production.

### Live development

```bash
docker compose up -d mongo redis
npm run dev -w server    # terminal 1; reads root .env
npm run dev -w client    # terminal 2; http://localhost:5173
```

For dev with Docker Redis, set REDIS_URL=redis://127.0.0.1:6379. `npm run build` type checks both apps and builds frontend assets. To serve the built files outside Docker, provide environment variables (or use `npm run dev -w server` after build). The server resolves `../client/dist` from its workspace by default.

## AI setup (mandatory for full scoring)

Set `AI_API_KEY`, `AI_BASE_URL` and `AI_MODEL` to a valid OpenAI-compatible provider. The example uses Groq and `qwen/qwen3.8-27b`; verify availability and actual limits in your provider dashboard. The worker groups up to `AI_BATCH_SIZE` deliveries into one request, flushes after `AI_BATCH_WAIT_MS`, and displays the immediate factual fallback while waiting. All AI routes share a durable request budget and a one-request lease in MongoDB. Moderation and Q&A have priority over queued local background work and reserved quota. HTTP 429 respects Retry-After; persistent jobs retry with exponential backoff instead of being discarded. Configured chat fails closed with HTTP 503 when moderation is unavailable; Q&A can return verified facts without a model. No secret is sent to the client.

**Capacity matters:** at ~2.4 seconds per ball, the worst-case volume is about 36,000 balls/day, or ~3,000 fully packed 12-ball AI calls/day (plus partially filled batches, moderation, questions and summaries). The conservative example budget of 100 requests/day does NOT cover an always-live demo. Use sufficient authorized provider quota (including token quotas) and configure actual limits. Batching reduces requests, not the number of balls or the provider's limits. Queue lag can grow when quota is insufficient. Without a key, deterministic fallback works but the full AI requirement is not satisfied.

The model selects among server-constructed factual text alternatives, never unrestricted numerical claims. Batch results must contain exactly one valid option index per ball. Q&A routes supported queries to verified stored score statistics and uses AI to select a factual rendering; unsupported questions explicitly refuse. See [AI upgrade and testing guide](docs/UPGRADE_AI.md) for settings, Windows instructions, quotas and tests.

## Features

- JWT Bearer auth, hashed passwords, fan/admin authorization; admin created server-side from environment (no role signup escalation).
- MongoDB match state and immutable sequenced delivery history; legal balls, extras, wickets, strike and run rate.
- Native WebSocket `/ws?matchId=demo&since=0` with ordered reconnect replay and no replay/live race. Redis Pub/Sub optional for multiple instances; periodic sequence audit recovers missing broadcasts.
- Predictions: current over before any delivery or next over while current over is underway, one per user/innings/over. Atomic locking/scoring; 10 correct, 3 adjacent, 0 otherwise. Partial final over scored on actual runs; future unplayed predictions voided.
- Match chat, sliding 5-per-10-second user limit, moderation, persisted messages.
- Grounded batched ball commentary, persistent retry/lease, shared request budget, prioritized Ask the match and moderation, three innings highlights.
- Responsive accessible scoreboard, feed, scorecard, predictions, rankings, chat, assistant, admin controls and status/error messages.
- PWA cached shell and latest score/feed on device; reconnect when online. Browser speech recognition fills question input. Optional VAPID wicket push alerts.

## Contract

Public `GET /api/health` returns `{ "status": "ok" }`. `GET /api/matches` returns an array with `id`, `seq`, `score`. `GET /api/matches/demo/balls?since=42` returns `{balls:[...]}` sorted ascending. WebSocket messages include `{type:"ball",seq,innings,over,ballInOver,kind,runs,wicket,score,nextScore,commentary,...}`. `score` is the result of that delivery; `nextScore` is the active scoreboard after innings rollover. Other socket event types: `ready`, `chat`, `leaderboard`, `commentary`, `summary`.

| Method | Path | Body / auth |
|---|---|---|
| POST | /api/auth/signup | email, password, name |
| POST | /api/auth/login | email, password |
| POST | /api/matches/demo/predictions | innings, over (1-based), bucket `0-5`, `6-10`, `11+`; fan Bearer |
| GET | /api/matches/demo/leaderboard | `{leaderboard}` |
| POST | /api/matches/demo/chat | text; Bearer |
| POST | /api/matches/demo/ask | question; returns `{answer}` |
| POST | /api/matches/demo/simulate | admin Bearer only |

Duplicate/locked predictions return 409; unauthenticated protected routes 401; wrong role 403; abusive chat 422; rate limits 429. Extra endpoints support recent history, prediction history, chat history, summaries and push subscriptions.

## Tests

```bash
npm test                          # cricket domain + AI scheduler tests
npm run build                     # TypeScript and Vite production build
npm run test:contract             # requires running fresh demo backend
npm run test:load                 # 50 native WS clients, 5 events, <1 second
npm run test:quota                # shared Mongo quota integration
# See docs/UPGRADE_AI.md for mock settings and test:ai-worker (429 recovery).
# Against two instances:
docker compose --profile scale up --build
TEST_URL=http://localhost:5000 TEST_URL_2=http://localhost:5001 npm run test:load
```

`TEST_URL` can be a deployed HTTPS URL. The load script checks end-to-end timestamp latency (client and server clocks must be synchronized). Contract chat rate tests assume sufficiently fast AI or no AI key; provider latency can legitimately move messages out of the 10-second window. Run against a dedicated test DB, not production: creates a test fan and posts messages/predictions.

## Deployment / submission

See [Deployment guide](docs/DEPLOYMENT.md), [Architecture and walkthrough](docs/WALKTHROUGH.md), [Verification results](docs/VERIFICATION.md). This ZIP is source code, not a deployed live URL. Deploy before submitting, configure AI and run the live tests.

For concurrency and admin settlement tests, see `npm run test:advanced` in the verification document. Use a dedicated database and local admin credentials. The test double in `tests/mock-provider.mjs` is solely for test runs and is not a substitute for a real AI provider.

## Architecture

Read [ARCHITECTURE.md](ARCHITECTURE.md) for the system diagram, MongoDB data model, delivery/reconnect sequence, AI pipeline, exact contract and trade-offs.

## Evaluator test logins

- Anonymous visitor: open the live match centre; no login is needed to view public scores, commentary, leaderboard or Ask the Match.
- Fan: choose Sign in → sign up with a unique test email (for example, a new `round2-fan-<unique>@example.test` address), a display name and a password of at least eight characters. Then sign in using those same details. Signup is the self-service evaluator login path; the example address is not a pre-seeded account.
- If a fixed test fan account is required, create and verify one on the actual deployment and provide its disposable credentials through the evaluator's approved channel. Never publish private admin credentials. The admin user is set up by the server from `ADMIN_EMAIL` and `ADMIN_PASSWORD` environment variables (minimum 12-character password).

## Feature status and verification

| Requirement | Implementation / test status |
|---|---|
| M1 Auth and roles | Implemented; local contract/RBAC checks passed. |
| M2 Sequenced live feed | Implemented; scoring and simulator invariants tested. |
| M3 Realtime and replay | Implemented; local ordered replay and 50-client tests passed. |
| M4 Predictions | Implemented; unit, contract and concurrency/settlement tests passed locally. |
| M5 Fan chat | Implemented and passed controlled-provider contract/advanced tests; real Groq moderation has returned HTTP 503 while quota was exhausted. |
| M6 AI commentary and Q&A | Implemented; batching, grounding and recovery tested with a mock provider. Real Groq returned 429 (100/100 daily requests), so recent commentary remained factual fallback. Sufficient real model capacity and live verification still required. |
| M7 Responsive UX | UI and production builds available; public mobile/accessibility checks not confirmed. |
| G1 Redis scaling | Two backend instances with Redis passed local 50-client test. |
| G2 Innings highlights | Three stored factual highlights and best-effort AI enrichment; real-provider enrichment pending verification. |
| Bonus | PWA/offline score cache, wicket web push and browser voice input implemented; end-to-end public verification pending. |

Recorded test evidence: 20/20 unit tests and production build passed; controlled-provider contract, advanced contract, quota and 429 recovery tests passed. Locally, 50 clients received five consecutive balls with max 11 ms on the two-instance test; the author's subsequent Windows test reported max 20 ms. These are local measurements, not public latency guarantees. The author's real-provider contract stopped at chat moderation (503), despite passing build/unit/load checks. Public HTTPS tests and uptime must be verified after deployment.

## AI usage log (truthful disclosure)

The challenge permits AI tools, but requires the entrant to understand their code. This project's source and documentation were created with substantial ChatGPT assistance. The entrant supplied the challenge and stack requirements, ran the project locally, configured MongoDB replica-set connectivity and an AI provider, reported errors and test logs, and requested the AI reliability upgrade. The following is a summary of the actual assistance in this conversation, not a claim of independent authorship or separate Git commits.

| Phase | AI assistance | Verification / remaining work |
|---|---|---|
| Initial build | ChatGPT generated the React/Express/Mongo/ws project, simulator, authentication, predictions, fan chat, AI functions, tests, Docker and guides. | Local test suite, API checks and UI startup. Entrant must review implementation and explain it. |
| Windows setup and debugging | ChatGPT helped diagnose replica-set transaction errors, server connectivity, supported model selection and rate limits. | Entrant ran commands and shared local outputs. |
| AI reliability update | ChatGPT modified scheduler/worker to batch balls, persist retry jobs and shared quotas, prioritize interactive requests, handle Retry-After and backoff, and added regression tests. | Controlled mock-provider recovery, Mongo/Redis and WebSocket load tests; entrant reran tests in Windows. |
| Documentation and submission readiness | ChatGPT prepared architecture, feature status and submission guidance based on source and supplied logs. | Entrant must verify live deployment, actual account quota, documentation accuracy, genuine commit history and code understanding before submission. |

No real provider credentials or private admin passwords belong in source or Git history. The test double is NOT a production provider. Update this log if additional tools or material changes were used and record the actual deployment/test results before submission.
