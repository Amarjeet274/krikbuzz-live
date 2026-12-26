import express, { type RequestHandler } from "express";
import { createRequire } from "node:module";
import type { HelmetOptions } from "helmet";
import cors from "cors";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { MongoClient, ObjectId, type ClientSession } from "mongodb";
import { createClient } from "redis";
import { WebSocketServer, WebSocket } from "ws";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { z } from "zod";
import webpush from "web-push";
import {
  fresh,
  applyDelivery,
  randomDelivery,
  snapshot,
  canPredict,
  bucketFor,
  points,
  factAnswer,
  buckets,
  type State,
  type Ball,
  type Bucket,
} from "./domain.ts";
import {
  aiConfigured,
  commentaryBatch,
  chooseBatch,
  installBudget,
  aiPolicy,
  batchSize,
  batchWaitMs,
  aiTimeoutMs,
  moderate,
  answerWithAI,
} from "./ai.ts";
import { MongoBudget } from "./ai-budget-mongo.ts";
import { AiDeferred, ProviderError, retryBackoff } from "./ai-scheduler.ts";
const env = process.env;
const port = Number(env.PORT || 5000);
const secret = env.JWT_SECRET;
if (!secret || secret.length < 32)
  throw Error("JWT_SECRET must be at least 32 characters");
const mongo = new MongoClient(
  env.MONGODB_URI || "mongodb://localhost:27017/?replicaSet=rs0",
);
await mongo.connect();
const db = mongo.db(env.MONGODB_DB || "krikbuzz");
const states = db.collection<State>("states"),
  balls = db.collection<
    Ball & {
      aiLease?: number;
      aiAttempts?: number;
      aiClaim?: string;
      aiQueueVersion?: number;
    }
  >("balls"),
  users = db.collection("users"),
  predictions = db.collection("predictions"),
  messages = db.collection("messages"),
  limits = db.collection("rateLimits"),
  subscriptions = db.collection("subscriptions"),
  summaries = db.collection("summaries");
await Promise.all([
  states.createIndex({ matchId: 1 }, { unique: true }),
  balls.createIndex({ matchId: 1, seq: 1 }, { unique: true }),
  balls.createIndex({ commentarySource: 1, aiLease: 1 }),
  balls.createIndex({ commentarySource: 1, seq: 1 }),
  users.createIndex({ email: 1 }, { unique: true }),
  predictions.createIndex(
    { matchId: 1, userId: 1, innings: 1, over: 1 },
    { unique: true },
  ),
  predictions.createIndex({ matchId: 1, innings: 1, over: 1 }),
  messages.createIndex({ matchId: 1, createdAt: -1 }),
  limits.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
  subscriptions.createIndex({ endpoint: 1 }, { unique: true }),
  summaries.createIndex({ matchId: 1, innings: 1 }, { unique: true }),
]);
// The same quota ledger is shared by all replicas and survives process restarts.
if (aiConfigured) {
  const gate = new MongoBudget(
    mongo,
    db.collection("aiBudgets"),
    aiPolicy,
    env.AI_QUOTA_SCOPE || "default",
  );
  await gate.init();
  installBudget(gate);
  // Revive fallback jobs abandoned by the old six-attempt worker, once per document.
  await balls.updateMany(
    {
      commentarySource: "fallback",
      aiQueueVersion: { $ne: 2 },
      $or: [{ aiAttempts: { $exists: true } }, { aiLease: { $exists: true } }],
    },
    {
      $set: { aiQueueVersion: 2, aiAttempts: 0 },
      $unset: { aiLease: "", aiClaim: "" },
    },
  );
}
await states.updateOne(
  { matchId: "demo" },
  { $setOnInsert: fresh() },
  { upsert: true },
);
if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD) {
  if (env.ADMIN_PASSWORD.length < 12)
    throw Error("ADMIN_PASSWORD must be >=12 chars");
  await users.updateOne(
    { email: env.ADMIN_EMAIL.toLowerCase() },
    {
      $setOnInsert: {
        email: env.ADMIN_EMAIL.toLowerCase(),
        name: "Match Admin",
        passwordHash: await bcrypt.hash(env.ADMIN_PASSWORD, 12),
        role: "admin",
      },
    },
    { upsert: true },
  );
}
class HttpError extends Error {
  status: number;
  retryAt?: number;
  constructor(status: number, message: string, retryAt?: number) {
    super(message);
    this.status = status;
    this.retryAt = retryAt;
  }
}
const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};
const getState = async (session?: ClientSession) => {
  const s = await states.findOne({ matchId: "demo" }, { session });
  if (!s) throw Error("Missing demo state");
  const { _id, ...state } = s;
  return state;
};
async function tx<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = mongo.startSession();
  try {
    return (await session.withTransaction(() => fn(session))) as T;
  } finally {
    await session.endSession();
  }
}
// Every state-changing transaction writes the same state document first. MongoDB retries write conflicts.
async function lock(session: ClientSession) {
  await states.updateOne(
    { matchId: "demo" },
    { $inc: { revision: 1 } as any },
    { session },
  );
  return getState(session);
}
const publicUser = (u: any) => ({
  id: String(u._id),
  email: u.email,
  name: u.name,
  role: u.role,
});
const token = (u: any) =>
  jwt.sign({ sub: String(u._id) }, secret, {
    expiresIn: "7d",
    algorithm: "HS256",
  });
const app = express();

if (env.TRUST_PROXY === "1") {
  app.set("trust proxy", 1);
}

const require = createRequire(import.meta.url);

const helmet = require("helmet") as (
  options?: HelmetOptions
) => RequestHandler;

app.use(helmet({ contentSecurityPolicy: false }));

app.use(cors({
  origin: env.CORS_ORIGIN ? env.CORS_ORIGIN.split(",") : false
}));

app.use(express.json({ limit: "16kb" }));
async function auth(req: any, _res: any, next: any) {
  try {
    const raw = req.headers.authorization;
    if (!raw?.startsWith("Bearer ")) fail(401, "Bearer token required");
    let id: string;
    try {
      id = String(
        (jwt.verify(raw.slice(7), secret!, { algorithms: ["HS256"] }) as any)
          .sub,
      );
    } catch {
      throw new HttpError(401, "Invalid or expired token");
    }
    if (!ObjectId.isValid(id)) fail(401, "Invalid token");
    const u = await users.findOne({ _id: new ObjectId(id) });
    if (!u) fail(401, "User not found");
    req.user = publicUser(u);
    next();
  } catch (e) {
    next(e);
  }
}
const admin = (req: any, _res: any, next: any) =>
  req.user.role === "admin" ? next() : next(new HttpError(403, "Admin only"));
const fan = (req: any, _res: any, next: any) =>
  req.user.role === "fan" ? next() : next(new HttpError(403, "Fan only"));
app.param("id", (req, res, next, id) =>
  id === "demo" ? next() : res.status(404).json({ error: "Match not found" }),
);
const schema = z.object({
  email: z
    .string()
    .email()
    .max(254)
    .transform((x) => x.toLowerCase()),
  password: z.string().min(8).max(72),
});
app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
app.post("/api/auth/signup", async (req, res) => {
  await rateLimit(`signup:${req.ip}`, 10, 60000);
  const data = schema
    .extend({ name: z.string().trim().min(1).max(60) })
    .parse(req.body);
  const u = {
    email: data.email,
    name: data.name,
    passwordHash: await bcrypt.hash(data.password, 12),
    role: "fan",
  };
  try {
    const r = await users.insertOne(u);
    const user = publicUser({ ...u, _id: r.insertedId });
    res.status(201).json({ token: token(userWithId(user)), user });
  } catch (e: any) {
    if (e.code === 11000) fail(409, "Email already registered");
    throw e;
  }
});
function userWithId(u: any) {
  return { ...u, _id: u.id };
}
app.post("/api/auth/login", async (req, res) => {
  await rateLimit(`login:${req.ip}`, 20, 60000);
  const data = schema.parse(req.body);
  const u = await users.findOne({ email: data.email });
  if (!u || !(await bcrypt.compare(data.password, u.passwordHash)))
    throw new HttpError(401, "Invalid credentials");
  res.json({ token: token(u), user: publicUser(u) });
});
app.get("/api/matches", async (_req, res) => {
  const s = await getState();
  res.json([
    {
      id: "demo",
      name: "Mumbai Meteors vs Delhi Falcons",
      status: "live",
      format: "T20 demo",
      seq: s.seq,
      score: snapshot(s),
    },
  ]);
});
const sinceValue = (v: unknown) => {
  const n = Number(v ?? 0);
  if (!Number.isSafeInteger(n) || n < 0) fail(400, "Invalid since");
  return n;
};
app.get("/api/matches/:id/balls", async (req, res) => {
  const since = sinceValue(req.query.since);
  res.json({
    balls: await balls
      .find(
        { matchId: "demo", seq: { $gt: since } },
        {
          projection: {
            _id: 0,
            aiLease: 0,
            aiAttempts: 0,
            aiClaim: 0,
            aiQueueVersion: 0,
          },
        },
      )
      .sort({ seq: 1 })
      .toArray(),
  });
});
app.get("/api/matches/:id/recent", async (_req, res) =>
  res.json({
    balls: (
      await balls
        .find(
          { matchId: "demo" },
          {
            projection: {
              _id: 0,
              aiLease: 0,
              aiAttempts: 0,
              aiClaim: 0,
              aiQueueVersion: 0,
            },
          },
        )
        .sort({ seq: -1 })
        .limit(100)
        .toArray()
    ).reverse(),
  }),
);
async function board() {
  return predictions
    .aggregate([
      { $match: { matchId: "demo" } },
      {
        $group: {
          _id: "$userId",
          name: { $first: "$name" },
          points: { $sum: { $ifNull: ["$points", 0] } },
          settled: { $sum: { $cond: [{ $eq: ["$status", "settled"] }, 1, 0] } },
          correct: { $sum: { $cond: [{ $eq: ["$points", 10] }, 1, 0] } },
        },
      },
      { $sort: { points: -1, correct: -1, _id: 1 } },
      { $limit: 100 },
      {
        $project: {
          _id: 0,
          userId: "$_id",
          name: 1,
          points: 1,
          settled: 1,
          correct: 1,
        },
      },
    ])
    .toArray();
}
app.get("/api/matches/:id/leaderboard", async (_req, res) =>
  res.json({ leaderboard: await board() }),
);
app.get("/api/matches/:id/predictions", auth, async (req: any, res) =>
  res.json({
    predictions: await predictions
      .find(
        { matchId: "demo", userId: req.user.id },
        { projection: { _id: 0 } },
      )
      .sort({ innings: -1, over: -1 })
      .limit(30)
      .toArray(),
  }),
);
app.post("/api/matches/:id/predictions", auth, fan, async (req: any, res) => {
  const p = z
    .object({
      innings: z.number().int().positive(),
      over: z.number().int().min(1).max(20),
      bucket: z.enum(buckets),
    })
    .parse(req.body);
  try {
    await tx(async (session) => {
      const s = await lock(session);
      if (!canPredict(s, p.innings, p.over))
        fail(409, "Prediction window is closed");
      await predictions.insertOne(
        {
          ...p,
          matchId: "demo",
          userId: req.user.id,
          name: req.user.name,
          status: "pending",
          createdAt: Date.now(),
        },
        { session },
      );
    });
  } catch (e: any) {
    if (e.code === 11000) fail(409, "Already predicted this over");
    throw e;
  }
  res.status(201).json({ prediction: p });
});
// Native ws transport. Replay subscribes before querying and serializes all delivery catch-up per socket.
type Peer = {
  ws: WebSocket;
  last: number;
  running: boolean;
  dirty: boolean;
  ready: boolean;
  pending: any[];
};
const peers = new Set<Peer>();
const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
const server = createServer(app);
function send(peer: Peer, event: any) {
  if (peer.ws.readyState !== WebSocket.OPEN) return;
  if (peer.ws.bufferedAmount > 2_000_000) {
    peer.ws.close(1013, "Slow consumer; reconnect");
    return;
  }
  peer.ws.send(JSON.stringify(event));
}
async function drain(peer: Peer) {
  peer.dirty = true;
  if (peer.running) return;
  peer.running = true;
  try {
    while (peer.dirty && peer.ws.readyState === WebSocket.OPEN) {
      peer.dirty = false;
      const cursor = balls
        .find(
          { matchId: "demo", seq: { $gt: peer.last } },
          {
            projection: {
              _id: 0,
              aiLease: 0,
              aiAttempts: 0,
              aiClaim: 0,
              aiQueueVersion: 0,
            },
          },
        )
        .sort({ seq: 1 });
      for await (const b of cursor) {
        if (b.seq <= peer.last) continue;
        send(peer, b);
        peer.last = b.seq;
      }
    }
    if (!peer.ready) {
      peer.ready = true;
      for (const event of peer.pending) send(peer, event);
      peer.pending = [];
      send(peer, { type: "ready", seq: peer.last });
    }
  } catch (e) {
    console.error("Replay error", e);
    peer.ws.close(1011, "Replay error");
  } finally {
    peer.running = false;
    if (peer.dirty) void drain(peer);
  }
}
function localEvent(event: any) {
  for (const peer of peers) {
    if (event.type === "ball") {
      if (peer.ready && !peer.running && event.seq === peer.last + 1) {
        send(peer, event);
        peer.last = event.seq;
      } else if (event.seq > peer.last) void drain(peer);
    } else if (peer.ready) send(peer, event);
    else if (peer.pending.length < 500) peer.pending.push(event);
  }
}
let redisPub: ReturnType<typeof createClient> | undefined,
  redisSub: ReturnType<typeof createClient> | undefined;
const instance = crypto.randomUUID();
if (env.REDIS_URL) {
  redisPub = createClient({ url: env.REDIS_URL });
  redisSub = redisPub.duplicate();
  redisPub.on("error", (e) => console.error("Redis pub", e.message));
  redisSub.on("error", (e) => console.error("Redis sub", e.message));
  await Promise.all([redisPub.connect(), redisSub.connect()]);
  await redisSub.subscribe("krikbuzz:events", (raw) => {
    try {
      const e = JSON.parse(raw);
      if (e.origin !== instance) localEvent(e.event);
    } catch (e) {
      console.error(e);
    }
  });
}
function publish(event: any) {
  localEvent(event);
  if (redisPub?.isReady)
    void redisPub
      .publish("krikbuzz:events", JSON.stringify({ origin: instance, event }))
      .catch(console.error);
}
server.on("upgrade", (req, socket, head) => {
  try {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname !== "/ws" || url.searchParams.get("matchId") !== "demo") {
      socket.destroy();
      return;
    }
    const since = sinceValue(url.searchParams.get("since"));
    wss.handleUpgrade(req, socket, head, (ws) => {
      const peer: Peer = {
        ws,
        last: since,
        running: false,
        dirty: false,
        ready: false,
        pending: [],
      };
      peers.add(peer);
      ws.on("close", () => peers.delete(peer));
      ws.on("error", () => {
        peers.delete(peer);
        ws.terminate();
      });
      ws.on("pong", () => alive.add(ws));
      alive.add(ws);
      void drain(peer);
    });
  } catch {
    socket.destroy();
  }
});
const alive = new WeakSet<WebSocket>();
const heartbeat = setInterval(() => {
  for (const p of peers) {
    if (!alive.has(p.ws)) p.ws.terminate();
    else {
      alive.delete(p.ws);
      p.ws.ping();
    }
  }
}, 30000);
// Polling repairs missed Redis messages, even during Redis reconnects.
let auditRunning = false;
const audit = setInterval(async () => {
  if (auditRunning || !peers.size) return;
  auditRunning = true;
  try {
    const s = await getState();
    for (const p of peers) if (p.last < s.seq) void drain(p);
  } catch (e) {
    console.error(e);
  } finally {
    auditRunning = false;
  }
}, 500);
async function rateLimit(key: string, max: number, ms: number) {
  try {
    await limits.updateOne(
      { key },
      { $setOnInsert: { hits: [], expiresAt: new Date(Date.now() + ms) } },
      { upsert: true },
    );
  } catch (e: any) {
    if (e.code !== 11000) throw e;
  }
  await tx(async (session) => {
    const now = Date.now();
    const d = await limits.findOne({ key }, { session });
    const hits = (d?.hits || []).filter((t: number) => t > now - ms);
    if (hits.length >= max) fail(429, "Rate limit exceeded; try again shortly");
    hits.push(now);
    await limits.updateOne(
      { key },
      { $set: { hits, expiresAt: new Date(now + ms) } },
      { upsert: true, session },
    );
  });
}
await limits.createIndex({ key: 1 }, { unique: true });
app.get("/api/matches/:id/chat", async (_req, res) =>
  res.json({
    messages: (
      await messages
        .find({ matchId: "demo" }, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .limit(100)
        .toArray()
    ).reverse(),
  }),
);
app.post("/api/matches/:id/chat", auth, async (req: any, res) => {
  const { text } = z
    .object({ text: z.string().trim().min(1).max(300) })
    .parse(req.body);
  await rateLimit(`chat:${req.user.id}`, 5, 10000);
  let allowed: boolean;
  try {
    allowed = await moderate(text);
  } catch (e) {
    const retryAt =
      e instanceof AiDeferred || e instanceof ProviderError
        ? e.retryAt
        : undefined;
    throw new HttpError(
      503,
      "Moderation temporarily unavailable. Please retry.",
      retryAt,
    );
  }
  if (!allowed) fail(422, "Message blocked by moderation");
  const message = {
    id: crypto.randomUUID(),
    matchId: "demo",
    userId: req.user.id,
    name: req.user.name,
    text,
    createdAt: new Date().toISOString(),
  };
  await messages.insertOne(message);
  publish({ type: "chat", message });
  res.status(201).json({ message });
});
app.post("/api/matches/:id/ask", async (req, res) => {
  const { question } = z
    .object({ question: z.string().trim().min(1).max(500) })
    .parse(req.body);
  await rateLimit(`ask:${req.ip}`, 15, 60000);
  const fact = factAnswer(await getState(), question);
  res.json({
    answer: fact
      ? await answerWithAI(fact, question)
      : "I cannot answer that from the stored match data. Ask about the current score, top scorer, wickets, run rate, or previous innings.",
  });
});
const pushEnabled = Boolean(
  env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT,
);
if (pushEnabled)
  webpush.setVapidDetails(
    env.VAPID_SUBJECT!,
    env.VAPID_PUBLIC_KEY!,
    env.VAPID_PRIVATE_KEY!,
  );
app.get("/api/push/key", (_req, res) =>
  res.json({ publicKey: pushEnabled ? env.VAPID_PUBLIC_KEY : null }),
);
app.post("/api/push/subscribe", auth, async (req: any, res) => {
  if (!pushEnabled) fail(503, "Push not configured");
  const sub = z
    .object({
      endpoint: z.string().url().max(2000),
      keys: z.object({
        p256dh: z.string().max(200),
        auth: z.string().max(100),
      }),
    })
    .parse(req.body);
  const endpoint = new URL(sub.endpoint);
  if (
    endpoint.protocol !== "https:" ||
    ![
      "fcm.googleapis.com",
      "updates.push.services.mozilla.com",
      "web.push.apple.com",
      "wns.windows.com",
    ].some(
      (host) =>
        endpoint.hostname === host || endpoint.hostname.endsWith("." + host),
    )
  )
    fail(400, "Unsupported push endpoint");
  await subscriptions.updateOne(
    { endpoint: sub.endpoint },
    { $set: { ...sub, userId: req.user.id } },
    { upsert: true },
  );
  res.status(201).json({ ok: true });
});
async function pushWicket(b: Ball) {
  if (!pushEnabled) return;
  for await (const sub of subscriptions.find()) {
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: sub.keys },
        JSON.stringify({ title: "Wicket!", body: b.commentary, url: "/" }),
      );
    } catch (e: any) {
      if ([404, 410].includes(e.statusCode))
        await subscriptions.deleteOne({ _id: sub._id });
    }
  }
}
async function tick(force = false) {
  const result = await tx(async (session) => {
    const s = await lock(session);
    const now = Date.now();
    if (!force && now - s.lastBallAt < 2400) return null;
    const result = applyDelivery(s, randomDelivery(), now);
    await states.updateOne(
      { matchId: "demo" },
      { $set: result.next },
      { session },
    );
    await balls.insertOne(result.ball, { session });
    if (result.settle) {
      const actual = bucketFor(result.completedRuns);
      for (const guess of buckets)
        await predictions.updateMany(
          {
            matchId: "demo",
            innings: result.ball.innings,
            over: result.ball.over,
            bucket: guess,
            status: "pending",
          },
          {
            $set: { status: "settled", actual, points: points(guess, actual) },
          },
          { session },
        );
    }
    if (result.ball.inningsEnd)
      await predictions.updateMany(
        { matchId: "demo", innings: result.ball.innings, status: "pending" },
        { $set: { status: "void", points: 0 } },
        { session },
      );
    return result;
  });
  if (!result) return null;
  const b = result.ball;
  publish(b);
  if (result.settle)
    void board()
      .then((leaderboard) => publish({ type: "leaderboard", leaderboard }))
      .catch(console.error);
  if (b.wicket) void pushWicket(b).catch(console.error);
  if (b.inningsEnd) void summarize(b).catch(console.error);
  return b;
}
async function summarize(b: Ball) {
  const top = [...b.score.batters].sort((a, b) => b.runs - a.runs)[0];
  const bowler = [...b.score.bowlers].sort((a, b) => b.wickets - a.wickets)[0];
  const facts = [
    `${b.score.team} finished on ${b.score.runs}/${b.score.wickets} in ${b.score.overs} overs.`,
    `${top.name} led the batting with ${top.runs} runs.`,
    `${bowler.name} took ${bowler.wickets} wickets; innings run rate ${b.score.runRate.toFixed(2)}.`,
  ];
  // Publish facts immediately; consume one background AI request for all three highlights.
  const summary = {
    matchId: "demo",
    innings: b.innings,
    highlights: facts,
    source: "fallback",
  };
  await summaries.updateOne(
    { matchId: "demo", innings: b.innings },
    { $set: summary },
    { upsert: true },
  );
  publish({ type: "summary", summary });
  if (aiConfigured) {
    try {
      const highlights = await chooseBatch(
        facts.map((f) => [f, `Highlight: ${f}`]),
      );
      const enriched = { ...summary, highlights, source: "ai" };
      await summaries.updateOne(
        { matchId: "demo", innings: b.innings },
        { $set: enriched },
      );
      publish({ type: "summary", summary: enriched });
    } catch (e) {
      console.warn("Summary AI deferred:", String(e));
    }
  }
}
app.get("/api/matches/:id/summaries", async (_req, res) =>
  res.json({
    summaries: await summaries
      .find({ matchId: "demo" }, { projection: { _id: 0 } })
      .sort({ innings: -1 })
      .limit(10)
      .toArray(),
  }),
);
app.post("/api/matches/:id/simulate", auth, admin, async (_req, res) =>
  res.json({ ball: await tick(true) }),
);
let busy = false;
const simulator = setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    await tick();
  } catch (e) {
    console.error("Simulator", e);
  } finally {
    busy = false;
  }
}, 300);
// Persistent batch queue stored on the original ball documents. Immediate fallback lines
// are already visible. Claim leases are independent of the shared provider budget.
let aiBusy = false,
  workerNextAt = 0;
const eligible = (now: number) => ({
  commentarySource: "fallback",
  $or: [{ aiLease: { $exists: false } }, { aiLease: { $lte: now } }],
});
const worker = setInterval(async () => {
  if (!aiConfigured || aiBusy || Date.now() < workerNextAt) return;
  aiBusy = true;
  try {
    const now = Date.now();
    const jobs = await balls
      .find(eligible(now))
      .sort({ seq: 1 })
      .limit(batchSize)
      .toArray();
    if (!jobs.length) return;
    // Flush on size OR oldest-job age, ensuring a partial batch eventually gets processed.
    if (jobs.length < batchSize && now - jobs[0].createdAt < batchWaitMs)
      return;
    const claim = crypto.randomUUID();
    const claimed: typeof jobs = [];
    const lease =
      Date.now() + Math.max(60000, aiTimeoutMs + aiPolicy.waitMs + 20000);
    for (const job of jobs) {
      const b = await balls.findOneAndUpdate(
        { _id: job._id, ...eligible(Date.now()) },
        { $set: { aiLease: lease, aiClaim: claim, aiQueueVersion: 2 } },
        { returnDocument: "after" },
      );
      if (b) claimed.push(b);
    }
    if (!claimed.length) return;
    try {
      const lines = await commentaryBatch(claimed);
      for (let i = 0; i < claimed.length; i++) {
        const b = claimed[i],
          line = lines[i];
        const saved = await balls.updateOne(
          { _id: b._id, aiClaim: claim, commentarySource: "fallback" },
          {
            $set: { commentary: line, commentarySource: "ai" },
            $unset: { aiLease: "", aiClaim: "" },
          },
        );
        if (saved.modifiedCount)
          publish({
            type: "commentary",
            seq: b.seq,
            commentary: line,
            commentarySource: "ai",
          });
      }
    } catch (e) {
      // Admission denial does not count as a provider attempt. 429 and transient
      // failures are retried indefinitely with bounded backoff, never discarded.
      const denied = e instanceof AiDeferred;
      const providerRetry =
        e instanceof AiDeferred || e instanceof ProviderError
          ? e.retryAt || 0
          : 0;
      const attempt = Math.max(
        1,
        ...claimed.map((b) => (b.aiAttempts || 0) + 1),
      );
      const delay = denied ? 1000 : retryBackoff(attempt);
      const retryAt = Math.max(Date.now() + delay, providerRetry);
      workerNextAt = retryAt;
      await balls.updateMany(
        { aiClaim: claim, commentarySource: "fallback" },
        {
          $set: { aiLease: retryAt },
          $unset: { aiClaim: "" },
          ...(denied ? {} : { $inc: { aiAttempts: 1 } }),
        },
      );
      console.warn(
        `Commentary batch deferred (${claimed.length} balls); retry ${new Date(retryAt).toISOString()}: ${String(e)}`,
      );
    }
  } catch (e) {
    workerNextAt = Date.now() + 2000;
    console.error("Commentary worker", String(e));
  } finally {
    aiBusy = false;
  }
}, 500);
app.use("/api", (_req, res) =>
  res.status(404).json({ error: "Endpoint not found" }),
);
const staticDir = resolve(env.CLIENT_DIST || "../client/dist");
if (existsSync(staticDir)) {
  app.use(express.static(staticDir));
  app.get(/.*/, (_req, res) => res.sendFile(resolve(staticDir, "index.html")));
}
app.use((err: any, _req: any, res: any, _next: any) => {
  if (err instanceof z.ZodError) {
    res
      .status(400)
      .json({ error: err.issues.map((x) => x.message).join("; ") });
    return;
  }
  if (err instanceof HttpError) {
    if (err.retryAt && err.retryAt > Date.now())
      res.setHeader(
        "Retry-After",
        String(Math.ceil((err.retryAt - Date.now()) / 1000)),
      );
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err.status === 400) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});
server.listen(port, "0.0.0.0", () =>
  console.log(
    `Krikbuzz Live :${port}; AI ${aiConfigured ? "configured" : "fallback only"}`,
  ),
);
async function shutdown() {
  clearInterval(simulator);
  clearInterval(worker);
  clearInterval(heartbeat);
  clearInterval(audit);
  for (const p of peers) p.ws.terminate();
  server.close();
  await redisSub?.quit();
  await redisPub?.quit();
  await mongo.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
