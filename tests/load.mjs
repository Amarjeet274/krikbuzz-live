import { WebSocket } from "ws";
import assert from "node:assert/strict";
const url = process.env.TEST_URL || "http://localhost:5000";
const second = process.env.TEST_URL_2 || url;
const clients = Number(process.env.CLIENTS || 50),
  count = Number(process.env.BALLS || 5);
const match = (await (await fetch(url + "/api/matches")).json()).find(
  (x) => x.id === "demo",
);
const start = match.seq;
const deliveries = new Map(),
  sockets = [];
let ready = 0;
await new Promise((resolve, reject) => {
  let done = false;
  const timeout = setTimeout(() => end(Error("Timed out")), 40000);
  function end(err) {
    if (done) return;
    done = true;
    clearTimeout(timeout);
    sockets.forEach((s) => s.close());
    err ? reject(err) : resolve();
  }
  for (let i = 0; i < clients; i++) {
    const host = i % 2 ? second : url;
    const ws = new WebSocket(
      host.replace(/^http/, "ws") + `/ws?matchId=demo&since=${start}`,
    );
    sockets.push(ws);
    let last = start;
    ws.on("error", end);
    ws.on("message", (raw) => {
      try {
        const b = JSON.parse(raw);
        if (b.type === "ready") {
          ready++;
          return;
        }
        if (b.type !== "ball") return;
        assert.equal(b.seq, ++last, `Client ${i} sequence`);
        if (ready < clients) return;
        const row = deliveries.get(b.seq) || {
          first: Date.now(),
          last: 0,
          clients: new Set(),
          created: b.createdAt,
        };
        row.clients.add(i);
        row.last = Date.now();
        deliveries.set(b.seq, row);
        const complete = [...deliveries.entries()].filter(
          ([, r]) => r.clients.size === clients,
        );
        if (complete.length >= count) {
          for (const [seq, r] of complete) {
            assert.ok(r.last - r.first < 1000, `Fan-out spread seq ${seq}`);
            assert.ok(
              r.last - r.created < 1000,
              `End-to-end latency seq ${seq}: ${r.last - r.created}`,
            );
            console.log(
              `seq=${seq} clients=${r.clients.size} spread=${r.last - r.first}ms latency=${r.last - r.created}ms`,
            );
          }
          end();
        }
      } catch (e) {
        end(e);
      }
    });
  }
});
console.log(
  `${clients} clients received ${count} consecutive live deliveries within 1s (requires synced clocks).`,
);
