// Tests atomic quota sharing with two independent instances and restart persistence.
import assert from "node:assert/strict";
import { MongoClient } from "mongodb";
import { MongoBudget } from "../server/src/ai-budget-mongo.ts";
import { defaultPolicy } from "../server/src/ai-scheduler.ts";
const uri =
  process.env.MONGODB_URI ||
  "mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true";
const a = new MongoClient(uri),
  b = new MongoClient(uri);
await Promise.all([a.connect(), b.connect()]);
const name = process.env.MONGODB_DB || "krikbuzz";
const scope = "test-" + crypto.randomUUID();
const p = {
  ...defaultPolicy,
  rpm: 3,
  rpd: 4,
  reserveRpm: 1,
  reserveRpd: 1,
  spacingMs: 0,
};
const x = new MongoBudget(a, a.db(name).collection("aiBudgets"), p, scope);
const y = new MongoBudget(b, b.db(name).collection("aiBudgets"), p, scope);
try {
  await Promise.all([x.init(), y.init()]);
  const reservations = await Promise.all([
    x.reserve("background"),
    y.reserve("background"),
  ]);
  assert.equal(reservations.filter((r) => r.ok).length, 1);
  const winner = reservations.find((r) => r.ok);
  await x.finish(winner.owner, { status: 200 });
  const r = await y.reserve("background");
  assert.ok(r.ok);
  await y.finish(r.owner, { status: 200 });
  assert.equal((await x.reserve("background")).ok, false);
  const q = await y.reserve("moderation");
  assert.ok(q.ok);
  await y.finish(q.owner, { status: 429, retryAfterMs: 2000 });
  const restart = new MongoBudget(
    a,
    a.db(name).collection("aiBudgets"),
    p,
    scope,
  );
  await restart.init();
  const blocked = await restart.reserve("question");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "provider cooldown");
  console.log(
    "Shared Mongo quota test passed: atomic lease, reserved capacity, persisted 429 cooldown.",
  );
} finally {
  await a.db(name).collection("aiBudgets").deleteOne({ _id: scope });
  await Promise.all([a.close(), b.close()]);
}
