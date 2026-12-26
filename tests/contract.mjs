import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { setTimeout as sleep } from "node:timers/promises";
const base = process.env.TEST_URL || "http://localhost:5000";
const route = "/api/matches/demo";
async function request(path, body, token) {
  const r = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, data: await r.json() };
}
const email = `contract-${crypto.randomUUID()}@example.test`,
  password = "Test-secure-password123";
assert.deepEqual((await request("/api/health")).data, { status: "ok" });
const signup = await request("/api/auth/signup", {
  email,
  password,
  name: "Contract Fan",
  role: "admin",
});
assert.equal(signup.status, 201);
assert.equal(signup.data.user.role, "fan");
const token = signup.data.token;
assert.equal(
  (await request("/api/auth/login", { email, password })).status,
  200,
);
assert.equal((await request(route + "/simulate", {}, token)).status, 403);
assert.equal((await request(route + "/simulate", {})).status, 401);
const list = (await request("/api/matches")).data;
const demo = list.find((x) => x.id === "demo");
assert.ok(demo);
const wsurl = base.replace(/^http/, "ws") + "/ws?matchId=demo&since=";
function collect(since, n) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsurl + since),
      received = [];
    const timer = setTimeout(() => {
      ws.terminate();
      reject(Error("Realtime timeout"));
    }, 20000);
    ws.on("message", (raw) => {
      const b = JSON.parse(raw);
      if (b.type !== "ball") return;
      received.push(b);
      try {
        assert.equal(b.seq, since + received.length);
      } catch (e) {
        clearTimeout(timer);
        ws.terminate();
        reject(e);
        return;
      }
      if (received.length === n) {
        clearTimeout(timer);
        ws.close();
        resolve(received);
      }
    });
    ws.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}
const initial = await collect(demo.seq, 2);
const last = initial.at(-1).seq;
await sleep(6000);
const replay = await collect(last, 2);
assert.equal(replay[0].seq, last + 1);
const rest = (await request(route + "/balls?since=" + last)).data.balls;
assert.ok(rest.length >= 2);
assert.equal(rest[0].seq, last + 1);
const current = (await request("/api/matches")).data.find(
  (x) => x.id === "demo",
).score;
const over = current.over + (current.overStarted ? 1 : 0);
if (over <= 20) {
  const p = { innings: current.innings, over, bucket: "6-10" };
  const first = await request(route + "/predictions", p, token);
  assert.equal(first.status, 201);
  assert.equal((await request(route + "/predictions", p, token)).status, 409);
}
assert.ok(
  Array.isArray((await request(route + "/leaderboard")).data.leaderboard),
);
assert.equal(
  (await request(route + "/chat", { text: "you are an idiot" }, token)).status,
  422,
);
const chat = await request(route + "/chat", { text: "Great game!" }, token);
assert.equal(chat.status, 201);
assert.ok(
  (await request(route + "/chat")).data.messages.some(
    (m) => m.id === chat.data.message.id,
  ),
);
for (let i = 0; i < 3; i++)
  assert.equal(
    (await request(route + "/chat", { text: "Good cricket" }, token)).status,
    201,
  );
assert.equal(
  (await request(route + "/chat", { text: "Good cricket" }, token)).status,
  429,
);
assert.match(
  (
    await request(route + "/ask", {
      question: "Who won the World Cup yesterday?",
    })
  ).data.answer,
  /cannot answer/i,
);
assert.ok(
  (await request(route + "/ask", { question: "Who is the top scorer?" })).data
    .answer,
);
console.log(
  "Contract suite passed: auth, RBAC, replay, prediction, chat, Q&A.",
);
