# Krikbuzz Live — AI quota update (22–24 Dec 2026)

## Upgrade your Windows project without losing data

1. Stop the old backend. Extract this ZIP into a **new** folder as a backup-safe upgrade. The UI source and cricket domain are unchanged. This ZIP is based on the original delivered project, so merge any edits you made locally rather than overwriting unrelated files.
2. Copy your existing `.env` into the new `krikbuzz-live` root privately. Do not commit it. Keep your local `MONGODB_URI=mongodb://127.0.0.1:27018/?replicaSet=rs0&directConnection=true`, `MONGODB_DB=krikbuzz`, current (rotated) JWT secret, admin details and provider API key. Do not run rs.initiate again. MongoDB history, users, predictions and messages are not deleted or reset. The first new AI-enabled startup revives old v1 commentary failures once (only internal `aiLease`, `aiAttempts` and version metadata are touched).
3. Merge the additional AI variables shown below, keeping exactly one entry for each variable. Choose the actual quota from your provider account rather than blindly raising limits. Current example model `qwen/qwen3.8-27b` assumes it is available on your account.
4. Run `npm ci`, `npm test`, `npm run build`. Start MongoDB on port 27018 if it is not already running, then `npm run dev -w server` and `npm run dev -w client` in separate terminals. The Vite proxy now explicitly uses IPv4 127.0.0.1:5000 to avoid localhost ambiguity.

## AI configuration (conservative example, not a guarantee of provider allowance)

```env
AI_BASE_URL=https://api.groq.com/openai/v1
AI_MODEL=qwen/qwen3.8-27b
AI_API_KEY=your-real-secret-key
AI_RPM=10
AI_RPD=100
AI_RESERVE_RPM=2
AI_RESERVE_RPD=20
AI_MIN_INTERVAL_MS=500
AI_REQUEST_WAIT_MS=4000
AI_MAX_QUEUE=100
AI_HTTP_TIMEOUT_MS=8000
AI_BATCH_SIZE=12
AI_BATCH_WAIT_MS=30000
AI_QUOTA_SCOPE=default
```

| Variable | Behavior |
|---|---|
| AI_RPM / AI_RPD | Rolling 60-second / 24-hour request caps; admitted attempts count even if rejected by provider |
| AI_RESERVE_RPM / AI_RESERVE_RPD | Reserve part of each cap for moderation and Q&A; strictly less than respective caps |
| AI_MIN_INTERVAL_MS | Minimum time between starting provider requests, in addition to rolling caps |
| AI_REQUEST_WAIT_MS | Maximum local queue/short spacing or busy wait for interactive jobs, excluding provider call timeout |
| AI_MAX_QUEUE | Bounded local in-memory queue of pending requests (commentary work itself is durable) |
| AI_HTTP_TIMEOUT_MS | Fetch deadline; shared lease expires after timeout plus 10 seconds if process dies |
| AI_BATCH_SIZE / AI_BATCH_WAIT_MS | Flush a full batch or an eligible oldest job above this age, whichever comes first; queue backlog/quotas may delay longer |
| AI_QUOTA_SCOPE | Keep the same value, database, clock synchronization, and limits across all replicas sharing the same upstream quota; never change to bypass an exhausted quota |

The AI quota ledger lives in `aiBudgets`; the durable commentary queue is in `balls` (`commentarySource=fallback`, `aiLease`, `aiClaim`, `aiAttempts`, `aiQueueVersion`). It is safe to restart processes. An old lease expires and work becomes eligible again. The version migration removes old v1 retry metadata only, not cricket data. The provider and per-job backoff cap the exponential component at 15 minutes, but a longer upstream Retry-After or local daily-budget delay takes precedence. No pending ball is deleted or deliberately discarded. 429s can still happen due to provider limits, token limits or other apps sharing credentials; the system learns cooldown, not additional quota. A long cooldown and stored retry times survive restarts.

## Capacity and walk-through

The simulator remains independent at its existing 2.4–2.7 second cadence. Immediate commentary is marked `fallback`; the AI update event retains the same seq and marks it `ai` only after a valid provider response and successful persistence. One batch selects grounded alternatives for every ball. Selection validation rejects malformed output; no free-text LLM numerical stats are displayed. A 12-ball batch reduces request count by up to ~12x versus one request per ball when full. At 36,000 balls/day that still requires roughly **3,000** full-batch calls/day plus overhead. The default 80 background requests/day after reservation are insufficient for 24/7 AI. With limited quota the backlog grows, and some live balls may remain fallback until quota recovers. Use a provider/account with sufficient allowed requests AND tokens/day; do not use multiple accounts/keys to evade limits.

Moderation > questions > background within each backend's queue. The persisted Mongo gate enforces shared cap/reservation and normally only one active request across replicas; already running jobs are not preempted. Strict global priority ordering between replicas is not implemented. If a provider refuses requests, chat with configured AI fails closed with HTTP 503 and Retry-After when known; abuse caught by the local rule still returns 422. Q&A remains grounded and may fall back to server facts. Summary highlights are immediately persisted; one best-effort batched enrichment follows, but unlike commentary it does not have persistent retry. Request limits are tracked, not token accounting; upstream token limits are handled by 429/backoff.

## Test in Windows without consuming your real AI quota

**Do not deploy the mock provider.** Use a separate database (`krikbuzz_ai_test`) to avoid adding test users/messages/AI quota records to your real database. These explicit elevated limits are only for the deterministic localhost test double, not production.

Terminal 1: start MongoDB replica set (if needed), as before.

Terminal 2 (root):
```powershell
node tests/mock-provider.mjs
```

Terminal 3 (root):
```powershell
$env:MONGODB_DB='krikbuzz_ai_test'
$env:AI_API_KEY='mock-only'
$env:AI_BASE_URL='http://127.0.0.1:5099/v1'
$env:AI_RPM='600'
$env:AI_RPD='10000'
$env:AI_RESERVE_RPM='0'
$env:AI_RESERVE_RPD='0'
$env:AI_MIN_INTERVAL_MS='0'
$env:AI_BATCH_SIZE='3'
$env:AI_BATCH_WAIT_MS='1500'
$env:AI_REQUEST_WAIT_MS='4000'
npm run dev -w server
```

Terminal 4 (root):
```powershell
$env:TEST_URL='http://127.0.0.1:5000'
$env:MONGODB_DB='krikbuzz_ai_test'
$env:MONGODB_URI='mongodb://127.0.0.1:27018/?replicaSet=rs0&directConnection=true'
npm test
npm run build
npm run test:contract
npm run test:load
npm run test:quota
# Optional: set TEST_ADMIN_EMAIL/TEST_ADMIN_PASSWORD from your local test admin account.
# npm run test:advanced
```

To explicitly test 429 recovery, use a new isolated DB and start the mock provider with `$env:MOCK_429_BATCHES='1'; $env:MOCK_RETRY_AFTER='2'; node tests/mock-provider.mjs` **before** starting the backend with those mock settings. Immediately run `npm run test:ai-worker` in Terminal 4 with the matching DB and URI. It observes a deferred ball then verifies the same sequence is enriched after the cooldown. This test must begin before the first retry completes. `GET http://127.0.0.1:5099/stats` shows mock call/batch counts. The unit suite independently verifies Retry-After parsing, quotas, priority, malformed selections and backoff without timing-sensitive real network calls.

When finished, stop the mock and test backend and **open a fresh PowerShell terminal** (or remove all temporary environment variables) to avoid accidentally using override settings. Start from your real `.env`. Never deploy with `AI_API_KEY=mock-only`, `AI_BASE_URL=http://127.0.0.1:5099/v1`, or inflated test caps. Check `GET /api/matches/demo/recent` for `commentarySource: ai` using your real provider and watch queued fallback counts. Run live contract and load tests after deployment; rapid-chat contract tests may need adequate provider capacity and latency, because the rate limit is a real 10-second sliding window.
