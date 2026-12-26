// Local deterministic test double, never deploy this as an AI provider.
import { createServer } from "node:http";
let calls = 0,
  batches = 0,
  balls = 0,
  errors = 0;
const failBatch = Number(process.env.MOCK_429_BATCHES || 0);
const retryAfter = process.env.MOCK_RETRY_AFTER || "2";
createServer(async (req, res) => {
  if (req.url === "/stats") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ calls, batches, balls, errors }));
    return;
  }
  let raw = "";
  for await (const c of req) raw += c;
  const b = JSON.parse(raw);
  const system = b.messages[0].content;
  const user = b.messages[1].content;
  calls++;
  let content;
  if (system.includes("JSON array of zero-based")) {
    batches++;
    const { items } = JSON.parse(user);
    if (batches <= failBatch) {
      errors++;
      res.writeHead(429, {
        "Retry-After": retryAfter,
        "Content-Type": "application/json",
      });
      res.end(JSON.stringify({ error: "mock rate limit" }));
      return;
    }
    balls += items.length;
    content = JSON.stringify(items.map((x) => Math.min(1, x.length - 1)));
  } else
    content = system.includes("Classify")
      ? /unlisted abusive phrase/i.test(user)
        ? "BLOCK"
        : "ALLOW"
      : "1";
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
}).listen(5099, "127.0.0.1");
