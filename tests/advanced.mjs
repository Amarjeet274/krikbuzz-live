// Run only against an isolated demo DB with an administrator configured.
import assert from "node:assert/strict";
import { WebSocket } from "ws";
const base = process.env.TEST_URL || "http://localhost:5000";
const path = "/api/matches/demo";
const second = process.env.TEST_URL_2 || base;
async function api(url, body, token, host = base) {
  const res = await fetch(host + url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, data: await res.json() };
}
const admin = await api("/api/auth/login", {
  email: process.env.TEST_ADMIN_EMAIL,
  password: process.env.TEST_ADMIN_PASSWORD,
});
assert.equal(admin.status, 200);
assert.equal(admin.data.user.role, "admin");
const adminToken = admin.data.token;
const fan = (
  await api("/api/auth/signup", {
    email: `advanced-${crypto.randomUUID()}@example.test`,
    password: "test-password-12345",
    name: "Advanced Test",
  })
).data;
const token = fan.token;
const m = (await api("/api/matches")).data.find((x) => x.id === "demo");
const s = m.score;
const over = s.over + (s.overStarted ? 1 : 0);
assert.ok(over <= 20, "Run on a fresh or early innings");
const data = { innings: s.innings, over, bucket: "6-10" };
const duplicates = await Promise.all([
  api(path + "/predictions", data, token),
  api(path + "/predictions", data, token, second),
]);
assert.deepEqual(duplicates.map((r) => r.status).sort(), [201, 409]);
let settled;
for (let i = 0; i < 35; i++) {
  const r = await api(
    path + "/simulate",
    {},
    adminToken,
    i % 2 ? second : base,
  );
  assert.equal(r.status, 200);
  const current = r.data.ball;
  if (current.innings === data.innings && current.over === data.over) {
    assert.equal((await api(path + "/predictions", data, token)).status, 409);
  }
  const mine = (
    await api(path + "/predictions", undefined, token)
  ).data.predictions.find(
    (p) => p.innings === data.innings && p.over === data.over,
  );
  if (mine.status !== "pending") {
    settled = mine;
    break;
  }
}
assert.ok(settled);
if (settled.status === "settled") {
  const expected = settled.actual === "6-10" ? 10 : 3;
  assert.equal(settled.points, expected);
  const b = (await api(path + "/leaderboard")).data.leaderboard.find(
    (x) => x.userId === fan.user.id,
  );
  assert.equal(b.points, expected);
  const seqBalls = (await api(path + "/balls?since=" + m.seq)).data.balls;
  for (let i = 1; i < seqBalls.length; i++)
    assert.equal(seqBalls[i].seq, seqBalls[i - 1].seq + 1);
} else assert.equal(settled.status, "void");
const ws = new WebSocket(
  second.replace(/^http/, "ws") +
    `/ws?matchId=demo&since=${(await api("/api/matches")).data[0].seq}`,
);
const text = `Cross-instance chat ${crypto.randomUUID()}`;
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    ws.terminate();
    reject(Error("Chat not received"));
  }, 10000);
  ws.on("error", reject);
  ws.on("message", async (raw) => {
    const e = JSON.parse(raw);
    if (e.type === "ready") {
      const r = await api(path + "/chat", { text }, token);
      if (r.status !== 201) {
        clearTimeout(timer);
        reject(Error(JSON.stringify(r)));
      }
    }
    if (e.type === "chat" && e.message.text === text) {
      clearTimeout(timer);
      ws.close();
      resolve();
    }
  });
});
console.log(
  "Advanced contract passed: concurrent prediction uniqueness, lock, settlement/void, admin simulate, cross-instance chat.",
);
