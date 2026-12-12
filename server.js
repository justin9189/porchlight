// Porchlight: keep a light on for family far away.
// Zero dependencies. Node 18+.  node server.js
const http = require("http");
const fs = require("fs");
const path = require("path");

// tiny .env loader
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {}

const monitor = require("./lib/monitor");
const PORT = +(process.env.PORT || 3000);
const PUBLIC = path.join(__dirname, "public");

const missingKeys = () =>
  [
    process.env.FIXTURES !== "1" && !process.env.TAVILY_API_KEY && "TAVILY_API_KEY",
    process.env.FAKE_LLM !== "1" && !process.env.ANTHROPIC_API_KEY && "ANTHROPIC_API_KEY",
  ].filter(Boolean);

const json = (res, code, obj) => {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(obj));
};
const readBody = (req) =>
  new Promise((resolve) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { resolve({}); } });
  });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  try {
    // Server-sent events: one stream for everything (manual runs and monitor ticks).
    if (p === "/api/stream") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      const onEvent = (ev) => send("step", ev);
      const onMembers = () => send("members", monitor.list());
      monitor.bus.on("event", onEvent);
      monitor.bus.on("members", onMembers);
      onMembers();
      send("recent", monitor.recent());
      const ping = setInterval(() => res.write(": ping\n\n"), 20000);
      req.on("close", () => {
        clearInterval(ping);
        monitor.bus.off("event", onEvent);
        monitor.bus.off("members", onMembers);
      });
      return;
    }
    if (p === "/api/config") {
      return json(res, 200, {
        missing: missingKeys(),
        monitor_minutes: monitor.intervalMin(),
        mode: process.env.FIXTURES === "1" ? "replay" : "live",
        presets: monitor.PRESETS,
      });
    }
    if (p === "/api/members" && req.method === "GET") return json(res, 200, monitor.list());
    if (p === "/api/members" && req.method === "POST") {
      const miss = missingKeys();
      if (miss.length) return json(res, 400, { error: `Missing ${miss.join(", ")} in .env` });
      const body = await readBody(req);
      if (!body.address) return json(res, 400, { error: "address required" });
      const m = monitor.add(body);
      monitor.check(m.id, { reason: "first" }).catch(console.error);
      return json(res, 200, m);
    }
    let m;
    if ((m = p.match(/^\/api\/members\/([\w-]+)$/)) && req.method === "PATCH") {
      const body = await readBody(req);
      try { return json(res, 200, monitor.update(m[1], body)); } catch (e) { return json(res, 404, { error: e.message }); }
    }
    if ((m = p.match(/^\/api\/members\/([\w-]+)$/)) && req.method === "DELETE") {
      monitor.remove(m[1]);
      return json(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/members\/([\w-]+)\/check$/)) && req.method === "POST") {
      monitor.check(m[1]).catch(console.error);
      return json(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/members\/([\w-]+)\/ask$/)) && req.method === "POST") {
      const body = await readBody(req);
      if (!body.question?.trim()) return json(res, 400, { error: "question required" });
      monitor.ask(m[1], body.question.trim().slice(0, 300)).catch(console.error);
      return json(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/members\/([\w-]+)\/message$/)) && req.method === "POST") {
      const body = await readBody(req);
      const mem = monitor.get(m[1]);
      if (!mem) return json(res, 404, { error: "not found" });
      const card = body.as_of && body.as_of !== "live" ? mem.snapshots?.[body.as_of]?.card : mem.card;
      if (!card) return json(res, 400, { error: "No status card yet" });
      try {
        const msg = await require("./lib/message").makeMessage(mem, card);
        return json(res, 200, msg);
      } catch (e) { return json(res, 500, { error: e.message }); }
    }
    if ((m = p.match(/^\/api\/members\/([\w-]+)\/prep$/)) && req.method === "POST") {
      monitor.prep(m[1]).catch(console.error);
      return json(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/members\/([\w-]+)\/monitor$/)) && req.method === "POST") {
      const mem = monitor.get(m[1]);
      if (!mem) return json(res, 404, { error: "not found" });
      monitor.monitorOne(mem).catch(console.error);
      return json(res, 200, { ok: true });
    }
    if (p === "/api/replay" && req.method === "POST") {
      const body = await readBody(req);
      const list = (body.as_of ? [body.as_of] : monitor.PRESETS.map((x) => x.asOf)).filter((x) => !isNaN(Date.parse(x)));
      if (!list.length) return json(res, 400, { error: "bad as_of" });
      monitor.replay(list.map((x) => new Date(x).toISOString())).catch(console.error);
      return json(res, 200, { ok: true, runs: list.length });
    }
    if (p === "/api/monitor/tick" && req.method === "POST") {
      monitor.tick().catch(console.error);
      return json(res, 200, { ok: true });
    }

    // static
    const file = path.normalize(path.join(PUBLIC, p === "/" ? "index.html" : p));
    if (!file.startsWith(PUBLIC)) return res.writeHead(403).end();
    fs.readFile(file, (err, data) => {
      if (err) return res.writeHead(404).end("not found");
      const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" }[path.extname(file)] || "application/octet-stream";
      res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
      res.end(data);
    });
  } catch (e) {
    console.error(e);
    json(res, 500, { error: e.message });
  }
});

process.on("unhandledRejection", (e) => console.error("unhandled:", e));
server.listen(PORT, () => {
  console.log(`Porchlight → http://localhost:${PORT}`);
  const miss = missingKeys();
  if (miss.length) console.log(`⚠  Missing ${miss.join(", ")} — add them to .env (or run FIXTURES=1 FAKE_LLM=1 for an offline demo)`);
  monitor.start();
});
