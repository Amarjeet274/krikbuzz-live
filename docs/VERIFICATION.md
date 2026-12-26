# Regression and AI rate-limit verification — 24 December 2026

The updated source was compiled and tested locally with Node.js 24, MongoDB 7.0.14 replica set, Redis 7.2.7, and the included deterministic HTTP mock provider. No real API key or public deployment was used. The original UI source and domain/scoring code are unchanged.

| Test | Result |
|---|---|
| Client and server TypeScript + Vite build | Passed |
| `npm test` | 20/20 passed (14 original tests + 6 new batching/scheduler checks) |
| `npm run test:ai-worker` | Passed: intentionally injected HTTP 429; deferred seq 1 persisted with retry metadata and was later enriched; 2 calls, 2 batches, 2 enriched balls, 1 mocked 429 observed at recovery |
| `npm run test:quota` | Passed: concurrent Mongo quota reservation, one active lease, interactive reserve and shared 429 cooldown across instances/reinitialization |
| `npm run test:contract` | Passed: auth, RBAC, ordered replay, predictions, chat and Q&A with mock provider |
| `npm run test:load` | Passed: 50 clients, 5 consecutive balls, 6–7 ms end-to-end latency, 2–4 ms fan-out spread |
| Two Node instances + Redis `npm run test:load` | Passed: 25 clients on each instance, 5 consecutive balls, 5–11 ms end-to-end latency, 2–8 ms spread |
| `npm run test:advanced` | Passed: concurrent prediction uniqueness, lock, settlement/void, admin simulation and cross-instance realtime chat |

The mock provider intentionally selected grounded options. The original direct-provider tests use the mock, and the server integration used permissive mock-only limits and three-ball batches to exercise fast recovery. These results verify local engineering behavior, not real Groq content quality, actual account quota, public latency, or a 100k-client benchmark. No production API contract or simulator cadence changed. Local latency is on one machine, not a public SLA.

## Remaining limitations

- A finite quota cannot guarantee one real AI line per delivery for an endlessly running match. With rolling 100 requests/day and 12-ball batches, enough quota for ~36,000 deliveries/day is not available. With a sufficient provider quota, batches generate one validated line per delivery; with insufficient quota, persistent pending work accumulates and fallback lines remain visible. No model output is fabricated or mislabeled as AI.
- Shared request counts and Retry-After are persistent; token quota is not estimated locally. The provider can still issue 429s. All replicas need identical quota settings/scope, shared Mongo and synchronized clocks. Priority sorting is local; the shared reserved budget and lease protect cross-instance interactive capacity but do not preempt already-started provider calls.
- Real-provider moderation fails closed when unavailable; users may receive 503. Summary enrichment is best effort (not durably retried). AI latency plus batching can delay commentary visibly; scoring and ball broadcast continue immediately.
- No public hosting/Docker deployment, mobile screen reader, real PWA installation/offline use, push, microphone or actual LLM behavior was retested. These original bonus features are unchanged. See `docs/UPGRADE_AI.md` for reproducing tests and real setup.
- The simulator models legal balls, wides, no-balls and legal wickets; it does not implement every advanced cricket rule. Full history is retained indefinitely; storage/replay and quota ledger growth require operational monitoring. This is a demo, not a security audit.
