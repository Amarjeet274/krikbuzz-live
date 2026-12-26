// Run with a fresh DB and mock provider MOCK_429_BATCHES=1, AI_BATCH_SIZE=3, AI_BATCH_WAIT_MS=500, AI_RPM=600, AI_RPD=10000, AI_RESERVE_RPM=0, AI_RESERVE_RPD=0, AI_MIN_INTERVAL_MS=0.
import assert from "node:assert/strict";
import { MongoClient } from "mongodb";
import { setTimeout as sleep } from "node:timers/promises";
const base = process.env.TEST_URL || "http://127.0.0.1:5000";
const mock = process.env.MOCK_URL || "http://127.0.0.1:5099";
const mongo = new MongoClient(
  process.env.MONGODB_URI ||
    "mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true",
);
await mongo.connect();
const db = mongo.db(process.env.MONGODB_DB || "krikbuzz");
const deadline = Date.now() + 25000;
let sawDeferred = false,
  sawRecovery = false,
  deferredSeq;
try {
  while (Date.now() < deadline) {
    const stats = await (await fetch(mock + "/stats")).json();
    const balls = await db
      .collection("balls")
      .find({ commentarySource: "fallback", aiAttempts: { $gte: 1 } })
      .toArray();
    if (balls.length && stats.errors === 1) {
      sawDeferred = true;
      deferredSeq = balls[0].seq;
    }
    if (sawDeferred) {
      const recovered = await db
        .collection("balls")
        .findOne({ seq: deferredSeq, commentarySource: "ai" });
      if (recovered && stats.batches >= 2 && stats.balls >= 2) {
        sawRecovery = true;
        break;
      }
    }
    const status = (await (await fetch(base + "/api/matches")).json())[0];
    assert.ok(Number.isInteger(status.seq));
    await sleep(150);
  }
  assert.ok(sawDeferred, "persistent retry after 429 observed");
  assert.ok(sawRecovery, "same deferred ball later enriched");
  const stats = await (await fetch(mock + "/stats")).json();
  assert.equal(stats.errors, 1);
  console.log("429 recovery passed:", { deferredSeq, ...stats });
} finally {
  await mongo.close();
}
