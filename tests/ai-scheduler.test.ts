import test from "node:test";
import assert from "node:assert/strict";
import {
  AiScheduler,
  AiDeferred,
  ProviderError,
  MemoryBudget,
  defaultPolicy,
  emptyBudget,
  reserveBudget,
  finishBudget,
  parseRetryAfter,
  retryBackoff,
} from "../server/src/ai-scheduler.ts";
const policy = {
  ...defaultPolicy,
  rpm: 4,
  rpd: 6,
  reserveRpm: 1,
  reserveRpd: 2,
  spacingMs: 0,
  leaseMs: 1000,
  waitMs: 1000,
};
test("rolling limits preserve foreground reservation and enforce global in-flight lease", async () => {
  let time = 100000000;
  const b = new MemoryBudget(policy, () => time);
  for (let i = 0; i < 3; i++) {
    const r = await b.reserve("background");
    assert.ok(r.ok);
    const concurrent = await b.reserve("moderation");
    assert.equal(concurrent.ok, false);
    await b.finish(r.owner, { status: 200 });
  }
  const blocked = await b.reserve("background");
  assert.equal(blocked.ok, false);
  const r = await b.reserve("moderation");
  assert.ok(r.ok);
  await b.finish(r.owner, { status: 200 });
  assert.equal((await b.reserve("question")).ok, false);
  time += 60001;
  assert.equal(
    (await b.reserve("background")).ok,
    false,
    "daily interactive reserve protected",
  );
  const q = await b.reserve("question");
  assert.ok(q.ok);
  await b.finish(q.owner, { status: 200 });
  time += 86400001;
  assert.ok((await b.reserve("background")).ok);
});
test("Retry-After seconds/date and exponential backoff are handled", () => {
  assert.equal(parseRetryAfter("2"), 2000);
  const now = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(parseRetryAfter("Thu, 01 Jan 2026 00:00:10 GMT", now), 10000);
  assert.equal(parseRetryAfter("nonsense"), undefined);
  assert.equal(retryBackoff(1), 2000);
  assert.equal(retryBackoff(3), 8000);
  assert.equal(retryBackoff(100), 900000);
});
test("429 cooldown applies to all priorities and does not permit stale owners to release another lease", () => {
  const now = 100000;
  const one = reserveBudget(emptyBudget(), policy, "background", now, "first");
  const state = finishBudget(
    one.state,
    "first",
    { status: 429, retryAfterMs: 120000 },
    now,
  );
  assert.equal(state.cooldownUntil, now + 120000);
  assert.equal(
    reserveBudget(state, policy, "moderation", now + 1000, "second").result.ok,
    false,
  );
  const next = reserveBudget(state, policy, "question", now + 120001, "second");
  assert.ok(next.result.ok);
  assert.equal(
    finishBudget(next.state, "first", { status: 200 }, now + 120002).owner,
    "second",
  );
});
test("scheduler chooses moderation before Q&A and commentary, without parallel fetches", async () => {
  const p = { ...policy, rpm: 20, rpd: 100, reserveRpm: 0, reserveRpd: 0 };
  const scheduler = new AiScheduler(new MemoryBudget(p), p);
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const first = scheduler.run("background", async () => {
    order.push("first");
    await gate;
  });
  await new Promise((r) => setTimeout(r, 5));
  const low = scheduler.run("background", async () => {
    order.push("low");
  });
  const question = scheduler.run("question", async () => {
    order.push("question");
  });
  const high = scheduler.run("moderation", async () => {
    order.push("high");
  });
  release();
  await Promise.all([first, low, question, high]);
  assert.deepEqual(order, ["first", "high", "question", "low"]);
});
test("scheduler rejects 429 then blocks further network calls during shared cooldown", async () => {
  let now = 100000;
  const p = { ...policy };
  const store = new MemoryBudget(p, () => now);
  const scheduler = new AiScheduler(store, p);
  let calls = 0;
  await assert.rejects(
    scheduler.run("background", async () => {
      calls++;
      throw new ProviderError(429, 3000);
    }),
    (e) => e instanceof ProviderError && e.retryAt === 103000,
  );
  await assert.rejects(
    scheduler.run("moderation", async () => {
      calls++;
    }),
    AiDeferred,
  );
  assert.equal(calls, 1);
  now += 3001;
  await scheduler.run("question", async () => {
    calls++;
  });
  assert.equal(calls, 2);
});
