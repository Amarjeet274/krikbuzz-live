# Deployment guide

## Single same-origin service (recommended)

1. Create a GitHub repository and upload the extracted project. Commit `.env.example`, never `.env` or credentials. Keep `package-lock.json`.
2. Create a MongoDB Atlas project, database user with read/write permissions for your database, and replica-set cluster. Configure provider egress/network access appropriately. Copy the driver's connection string into `MONGODB_URI` (URL-encode the password).
3. Create a Docker web service on your hosting provider using this repository and root Dockerfile. The app serves frontend, REST, and WebSocket on one host. A sample `render.yaml` is included; choose a non-sleeping plan so the simulator runs continuously. Railway or another always-on Docker host also works. Pricing and provider settings may change; use their dashboard. Do not use serverless-only functions for this long-lived WebSocket/simulator service.
4. Configure production AI quota settings from `docs/UPGRADE_AI.md` (all replicas sharing quota must use the same scope and settings). Configure `MONGODB_URI`, `MONGODB_DB`, a cryptographically random `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `AI_API_KEY`, `AI_BASE_URL` and `AI_MODEL`. Use `TRUST_PROXY=1` only when exactly one trusted reverse proxy terminates connections and sanitizes forwarding headers. `PORT` is supplied by the host. Optionally set `REDIS_URL` for a managed Redis instance shared by replicas.
5. Deploy; verify `/api/health`, `/api/matches`, the UI and WSS upgrade. The HTTPS frontend automatically uses WSS. No extra CORS is needed for same-origin deployment.
6. Optional push: generate VAPID keys with `npx web-push generate-vapid-keys`, set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT=mailto:your-email@example.com`. Use a secure HTTPS origin, allow notification permission, sign in and click the bell. Browser/OS support varies.
7. Run `TEST_URL=https://your-service.example npm run test:contract` and `TEST_URL=https://your-service.example npm run test:load` from a machine with stable network and synchronized clock. Check status, AI commentary labels, AI quota, abuse moderation and reconnect behavior on a real phone.
8. Submit the deployed base URL (not the GitHub/ZIP URL). Keep the service awake for evaluation. For 2 replicas configure shared Mongo, Redis and the same JWT secret; use a WebSocket-capable load balancer and adequate CPU/memory. No separate singleton simulator is required because transaction coordination throttles the shared state.

## Operational cautions

Demo history grows indefinitely to honor replay. Monitor Mongo storage and archive strategy for large-scale deployment. Keep public chat clean; enforce additional hosting-layer auth request rate limits. Avoid exposing MongoDB or Redis directly to the public internet. Rotate secrets if leaked. Provider free tiers may sleep or exhaust quotas. Push subscriptions and JWTs remain valid until expiry/revocation; logout clears the local token only.
