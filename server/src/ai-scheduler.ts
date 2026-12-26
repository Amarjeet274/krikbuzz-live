// Shared, conservative request budget. In production the state is persisted in MongoDB.
export type Priority = "moderation" | "question" | "background";
export type Policy = {
  rpm: number;
  rpd: number;
  reserveRpm: number;
  reserveRpd: number;
  spacingMs: number;
  leaseMs: number;
  waitMs: number;
  maxQueue: number;
};
export type BudgetState = {
  hits: number[];
  nextAt: number;
  cooldownUntil: number;
  owner: string | null;
  leaseUntil: number;
  failures: number;
};
export type Reservation =
  { ok: true; owner: string } | { ok: false; retryAt: number; reason: string };
export type Outcome = { status: number; retryAfterMs?: number };
export const emptyBudget = (): BudgetState => ({
  hits: [],
  nextAt: 0,
  cooldownUntil: 0,
  owner: null,
  leaseUntil: 0,
  failures: 0,
});
export const defaultPolicy: Policy = {
  rpm: 10,
  rpd: 100,
  reserveRpm: 2,
  reserveRpd: 20,
  spacingMs: 500,
  leaseMs: 30000,
  waitMs: 4000,
  maxQueue: 100,
};
export function numberEnv(
  name: string,
  fallback: number,
  min: number,
  max: number,
) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw Error(`${name} must be an integer from ${min} to ${max}`);
  return value;
}
export function readPolicy(): Policy {
  const rpm = numberEnv("AI_RPM", 10, 1, 10000),
    rpd = numberEnv("AI_RPD", 100, 1, 100000);
  return {
    rpm,
    rpd,
    reserveRpm: numberEnv("AI_RESERVE_RPM", Math.min(2, rpm - 1), 0, rpm - 1),
    reserveRpd: numberEnv("AI_RESERVE_RPD", Math.min(20, rpd - 1), 0, rpd - 1),
    spacingMs: numberEnv("AI_MIN_INTERVAL_MS", 500, 0, 600000),
    leaseMs: numberEnv("AI_HTTP_TIMEOUT_MS", 8000, 100, 120000) + 10000,
    waitMs: numberEnv("AI_REQUEST_WAIT_MS", 4000, 0, 30000),
    maxQueue: numberEnv("AI_MAX_QUEUE", 100, 1, 1000),
  };
}
export function reserveBudget(
  previous: BudgetState,
  policy: Policy,
  priority: Priority,
  now: number,
  owner: string,
): { state: BudgetState; result: Reservation } {
  const state = {
    ...previous,
    hits: previous.hits.filter((t) => t > now - 86400000).sort((a, b) => a - b),
  };
  const denied = (retryAt: number, reason: string) => ({
    state,
    result: { ok: false as const, retryAt, reason },
  });
  if (state.cooldownUntil > now)
    return denied(state.cooldownUntil, "provider cooldown");
  if (state.owner && state.leaseUntil > now)
    return denied(state.leaseUntil, "provider busy");
  const background = priority === "background";
  const daily = policy.rpd - (background ? policy.reserveRpd : 0),
    minute = policy.rpm - (background ? policy.reserveRpm : 0);
  const lastMinute = state.hits.filter((t) => t > now - 60000);
  let until = 0;
  if (state.hits.length >= daily)
    until = Math.max(until, state.hits[state.hits.length - daily] + 86400000);
  if (lastMinute.length >= minute)
    until = Math.max(until, lastMinute[lastMinute.length - minute] + 60000);
  if (until > now) return denied(until, "request budget");
  if (state.nextAt > now) return denied(state.nextAt, "request spacing");
  state.hits.push(now);
  state.owner = owner;
  state.leaseUntil = now + policy.leaseMs;
  state.nextAt = now + policy.spacingMs;
  return { state, result: { ok: true, owner } };
}
// Parse both HTTP Retry-After forms. Never shorten a provider-specified delay.
export function parseRetryAfter(
  value: string | null,
  now = Date.now(),
): number | undefined {
  if (!value) return;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const ms = Number(trimmed) * 1000;
    return Number.isFinite(ms) ? Math.ceil(ms) : undefined;
  }
  const date = Date.parse(trimmed);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}
export function retryBackoff(attempt: number, base = 2000, max = 900000) {
  return Math.min(max, base * 2 ** Math.min(Math.max(attempt - 1, 0), 20));
}
export function finishBudget(
  previous: BudgetState,
  owner: string,
  outcome: Outcome,
  now: number,
): BudgetState {
  if (previous.owner !== owner) return previous;
  const next = { ...previous, owner: null, leaseUntil: 0 };
  const failure =
    outcome.status === 429 ||
    outcome.status === 0 ||
    outcome.status >= 500 ||
    [401, 403, 404].includes(outcome.status);
  if (failure) {
    next.failures++;
    const base =
      outcome.status === 429
        ? outcome.retryAfterMs === undefined
          ? 60000
          : 1000
        : [401, 403, 404].includes(outcome.status)
          ? 300000
          : 2000;
    const backoff = retryBackoff(next.failures, base);
    next.cooldownUntil = Math.max(
      next.cooldownUntil,
      now + Math.max(backoff, outcome.retryAfterMs ?? 0),
    );
  } else {
    next.failures = 0;
  }
  return next;
}
export interface BudgetStore {
  reserve(priority: Priority): Promise<Reservation>;
  finish(owner: string, outcome: Outcome): Promise<number>;
}
// In-memory adapter solely for unit tests and direct module use. Server installs Mongo adapter.
export class MemoryBudget implements BudgetStore {
  state = emptyBudget();
  policy: Policy;
  clock: () => number;
  constructor(policy: Policy, clock = Date.now) {
    this.policy = policy;
    this.clock = clock;
  }
  async reserve(priority: Priority) {
    const { state, result } = reserveBudget(
      this.state,
      this.policy,
      priority,
      this.clock(),
      crypto.randomUUID(),
    );
    this.state = state;
    return result;
  }
  async finish(owner: string, outcome: Outcome) {
    this.state = finishBudget(this.state, owner, outcome, this.clock());
    return this.state.cooldownUntil;
  }
}
export class AiDeferred extends Error {
  retryAt: number;
  constructor(retryAt: number, reason: string) {
    super(`AI deferred: ${reason}`);
    this.retryAt = retryAt;
  }
}
export class ProviderError extends Error {
  status: number;
  retryAfterMs?: number;
  retryAt?: number;
  constructor(status: number, retryAfterMs?: number) {
    super(`AI HTTP ${status}`);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}
const rank: Record<Priority, number> = {
  moderation: 0,
  question: 1,
  background: 2,
};
type Job = {
  priority: Priority;
  task: () => Promise<unknown>;
  resolve: (v: any) => void;
  reject: (e: unknown) => void;
  deadline: number;
};
export class AiScheduler {
  store: BudgetStore;
  policy: Policy;
  private queue: Job[] = [];
  private running = false;
  constructor(store: BudgetStore, policy: Policy) {
    this.store = store;
    this.policy = policy;
  }
  run<T>(priority: Priority, task: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.queue.length >= this.policy.maxQueue) {
        reject(new AiDeferred(Date.now() + 1000, "local queue full"));
        return;
      }
      this.queue.push({
        priority,
        task,
        resolve,
        reject,
        deadline: Date.now() + this.policy.waitMs,
      });
      void this.drain();
    });
  }
  private async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        this.queue.sort((a, b) => rank[a.priority] - rank[b.priority]);
        const job = this.queue.shift()!;
        try {
          if (
            job.priority !== "background" &&
            Date.now() > job.deadline &&
            this.policy.waitMs > 0
          )
            throw new AiDeferred(
              Date.now() + 1000,
              "interactive queue deadline",
            );
          let reservation = await this.store.reserve(job.priority);
          if (!reservation.ok) {
            const retry =
              reservation.reason === "provider busy"
                ? Date.now() + 150
                : reservation.retryAt; // poll short waits; another instance may finish early
            if (
              job.priority !== "background" &&
              this.policy.waitMs > 0 &&
              retry <= job.deadline &&
              ["provider busy", "request spacing"].includes(reservation.reason)
            ) {
              this.queue.push(job);
              await new Promise((r) =>
                setTimeout(r, Math.max(25, Math.min(150, retry - Date.now()))),
              );
              continue;
            }
            throw new AiDeferred(reservation.retryAt, reservation.reason);
          }
          let value: unknown;
          try {
            value = await job.task();
          } catch (e) {
            const err = e instanceof ProviderError ? e : new ProviderError(0);
            try {
              err.retryAt = await this.store.finish(reservation.owner, {
                status: err.status,
                retryAfterMs: err.retryAfterMs,
              });
            } catch {
              /* lease expires if storage is down */
            }
            throw err;
          }
          await this.store.finish(reservation.owner, { status: 200 });
          job.resolve(value);
        } catch (e) {
          job.reject(e);
        }
      }
    } finally {
      this.running = false;
      if (this.queue.length) void this.drain();
    }
  }
}
