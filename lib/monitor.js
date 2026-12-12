// Family watchlist + Tavily-monitor-style change detection.
// Baseline = the exact searches the agent ran + the URLs it saw + NWS alert ids.
// A tick re-runs those searches (cheap, no LLM). Only when something new shows up
// do we wake Claude to explain what changed.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { EventEmitter } = require("events");
const tavily = require("./tavily");
const geo = require("./geo");
const { runAgent, normUrl } = require("./agent");

const DATA = path.join(__dirname, "..", "data", "members.json");
const bus = new EventEmitter();
bus.setMaxListeners(100);

let members = [];
try { members = JSON.parse(fs.readFileSync(DATA, "utf8")); } catch {}
const running = new Set();

function save() {
  fs.mkdirSync(path.dirname(DATA), { recursive: true });
  fs.writeFileSync(DATA, JSON.stringify(members, null, 1));
}
const publicView = (m) => {
  const { baseline, ...rest } = m;
  return { ...rest, running: running.has(m.id), asking: running.has(m.id + ":ask"), prepping: running.has(m.id + ":prep"), baseline_queries: baseline?.searches?.length || 0 };
};
const recent = [];
const emit = (memberId, ev) => {
  const e = { memberId, at: new Date().toISOString(), ...ev };
  recent.push(e);
  if (recent.length > 120) recent.shift();
  bus.emit("event", e);
};

function list() { return members.map(publicView); }
function get(id) { return members.find((m) => m.id === id); }

const cleanPhone = (p) => String(p || "").replace(/[^\d+()\-\s.]/g, "").trim().slice(0, 24);
function add({ name, address, lang, phone, email }) {
  const m = { id: crypto.randomUUID().slice(0, 8), name: name || address, address, lang: lang || "English", phone: cleanPhone(phone), email: String(email || "").trim().slice(0, 120), created: new Date().toISOString(), history: [] };
  members.push(m);
  save();
  bus.emit("members");
  return m;
}
function update(id, f) {
  const m = get(id);
  if (!m) throw new Error("member not found");
  if (f.name != null && String(f.name).trim()) m.name = String(f.name).trim().slice(0, 60);
  if (f.lang) m.lang = String(f.lang).slice(0, 40);
  if (f.phone != null) m.phone = cleanPhone(f.phone);
  if (f.email != null) m.email = String(f.email).trim().slice(0, 120);
  save();
  bus.emit("members");
  return m;
}
function remove(id) {
  members = members.filter((m) => m.id !== id);
  save();
  bus.emit("members");
}

/** Full agent check (manual, first run, monitor-triggered, or Storm Replay with asOf). */
async function check(id, { reason = "manual", monitorDiff, asOf } = {}) {
  const m = get(id);
  if (!m) throw new Error("member not found");
  if (running.has(id)) return;
  running.add(id);
  bus.emit("members");
  const when = asOf ? new Date(asOf).toLocaleString("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null;
  emit(id, { kind: "start", text: asOf ? `Storm Replay: ${m.name} as of ${when}` : reason === "monitor" ? "Monitor found new information, asking Claude to update the card" : `Checking ${m.address}` });
  const t0 = Date.now();
  try {
    m.snapshots = m.snapshots || {};
    // For replay, compare against the latest earlier snapshot.
    const prevSnap = asOf
      ? Object.keys(m.snapshots).filter((k) => k < asOf).sort().pop()
      : null;
    const out = await runAgent({
      member: m,
      previous: asOf ? (prevSnap ? m.snapshots[prevSnap].card : null) : m.card || null,
      monitorDiff,
      asOf,
      emit: (ev) => emit(id, ev),
      maxAgeHours: monitorMaxAge(),
    });
    m.coords = out.home || m.coords;
    if (asOf) {
      m.snapshots[asOf] = { card: out.card, checked: new Date().toISOString() };
    } else {
      m.card = out.card;
      m.evidence = out.evidence;
      m.last_checked = new Date().toISOString();
      m.baseline = {
        at: m.last_checked,
        searches: out.searches,
        urls: out.evidence.map((e) => normUrl(e.url)),
        nws_alert_ids: out.nws_alert_ids,
      };
      if (out.card.changes?.length) m.history.unshift({ at: m.last_checked, reason, changes: out.card.changes });
      m.history = m.history.slice(0, 20);
    }
    save();
    if (m.coords) attachMap(m, out.card).catch(console.error); // geocode places in background
    emit(id, { kind: "done", text: `Done in ${((Date.now() - t0) / 1000).toFixed(0)}s`, changed: !asOf && !!out.card.changes?.length });
  } catch (e) {
    console.error(e);
    emit(id, { kind: "error", text: e.message.slice(0, 300) });
  } finally {
    running.delete(id);
    bus.emit("members");
  }
}

async function attachMap(m, card) {
  const withWA = (q) => (/\b(wa|washington)\b/i.test(q) ? q : q + ", WA");
  for (const h of card.help_locations || []) {
    if (h.lat != null) continue;
    const g = await geo.geocode(withWA(h.address || h.name));
    if (g) { h.lat = g.lat; h.lon = g.lon; h.km = +geo.distanceKm(m.coords, g).toFixed(1); }
  }
  (card.help_locations || []).sort((a, b) => (a.km ?? 1e9) - (b.km ?? 1e9));
  bus.emit("members");
  for (const i of card.incidents || []) {
    if (i.lat != null) continue;
    const g = await geo.geocode(withWA(i.location));
    if (g) { i.lat = g.lat; i.lon = g.lon; i.km = +geo.distanceKm(m.coords, g).toFixed(1); }
  }
  save();
  bus.emit("members");
}

// ---- Ask Porchlight + Prep 24h --------------------------------------------------
async function ask(id, question) {
  const m = get(id);
  if (!m) throw new Error("member not found");
  const key = id + ":ask";
  if (running.has(key)) return;
  running.add(key);
  bus.emit("members");
  emit(id, { kind: "start", text: `Ask: ${question}` });
  const t0 = Date.now();
  try {
    const out = await runAgent({ member: m, question, emit: (ev) => emit(id, ev) });
    m.asks = [out.answer, ...(m.asks || [])].slice(0, 6);
    save();
    emit(id, { kind: "done", text: `Answered in ${((Date.now() - t0) / 1000).toFixed(0)}s` });
  } catch (e) {
    console.error(e);
    emit(id, { kind: "error", text: e.message.slice(0, 300) });
  } finally { running.delete(key); bus.emit("members"); }
}

async function prep(id) {
  const m = get(id);
  if (!m) throw new Error("member not found");
  const key = id + ":prep";
  if (running.has(key)) return;
  running.add(key);
  bus.emit("members");
  emit(id, { kind: "start", text: `Prep 24h for ${m.name}` });
  try {
    m.prep = await require("./prep").makePrep(m, (ev) => emit(id, ev));
    save();
    emit(id, { kind: "done", text: "Prep plan ready" });
  } catch (e) {
    console.error(e);
    emit(id, { kind: "error", text: e.message.slice(0, 300) });
  } finally { running.delete(key); bus.emit("members"); }
}

// ---- Storm Replay -------------------------------------------------------------
// Key moments of the Dec 8-11, 2026 atmospheric-river storms (Pacific time).
const PRESETS = [
  { id: "tue", label: "Tue Dec 8, 2 PM", sub: "first front", asOf: "2026-12-08T22:00:00.000Z" },
  { id: "thu", label: "Thu Dec 10, noon", sub: "peak winds", asOf: "2026-12-10T20:00:00.000Z" },
  { id: "fri", label: "Fri Dec 11, 9 AM", sub: "cleanup", asOf: "2026-12-11T17:00:00.000Z" },
];
let replaying = false;
async function replay(asOfList) {
  if (replaying) return;
  replaying = true;
  try {
    for (const asOf of asOfList) {
      // two members at a time
      const queue = [...members];
      await Promise.all([0, 1].map(async () => { while (queue.length) await check(queue.shift().id, { asOf }); }));
    }
  } finally { replaying = false; }
}

// ---- monitor ------------------------------------------------------------------
const intervalMin = () => Math.max(1, +(process.env.MONITOR_MINUTES || 30));
// Tavily monitor convention: max_age_hours = cadence; 0 when cadence < 1h.
const monitorMaxAge = () => (intervalMin() < 60 ? 0 : Math.round(intervalMin() / 60));

/** Cheap re-check of the baseline. Returns the diff, and wakes Claude if non-empty. */
async function monitorOne(m) {
  if (!m.baseline || running.has(m.id)) return null;
  emit(m.id, { kind: "monitor", text: `Re-running ${m.baseline.searches.length} saved searches + NWS` });
  const known = new Set(m.baseline.urls);
  const since = Date.parse(m.baseline.at) - 60 * 60 * 1000;
  const fresh = [];
  await Promise.all(
    m.baseline.searches.map(async (s) => {
      try {
        const rs = await tavily.search({ ...s, maxAgeHours: monitorMaxAge(), _monitor: true });
        for (const r of rs) {
          const pub = Date.parse(r.published || "");
          // New URL *and* published after the baseline: avoids alerting on ranking churn.
          if (!known.has(normUrl(r.url)) && pub && pub > since && !fresh.some((f) => f.url === r.url)) fresh.push(r);
        }
      } catch (e) {
        emit(m.id, { kind: "error", text: `monitor search failed: ${e.message.slice(0, 100)}` });
      }
    })
  );
  let newAlerts = [], endedAlerts = [];
  if (m.coords) {
    try {
      const nws = await geo.nwsAlerts(m.coords.lat, m.coords.lon);
      const before = new Set(m.baseline.nws_alert_ids || []);
      const now = new Set(nws.alerts.map((a) => a.id));
      newAlerts = nws.alerts.filter((a) => !before.has(a.id));
      endedAlerts = [...before].filter((id) => !now.has(id));
    } catch {}
  }
  m.last_monitored = new Date().toISOString();
  const diff = {
    new_articles: fresh.map(({ url, title, published }) => ({ url, title, published })),
    new_nws_alerts: newAlerts.map((a) => ({ event: a.event, headline: a.headline })),
    ended_nws_alerts: endedAlerts.length,
  };
  const changed = fresh.length || newAlerts.length || endedAlerts.length;
  if (!changed) {
    emit(m.id, { kind: "monitor", text: "No new information since last check" });
    save();
    bus.emit("members");
    return diff;
  }
  emit(m.id, {
    kind: "monitor",
    text: `Found ${fresh.length} new article(s), ${newAlerts.length} new / ${endedAlerts.length} ended NWS alert(s)`,
  });
  await check(m.id, { reason: "monitor", monitorDiff: diff });
  return diff;
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    for (const m of members) await monitorOne(m);
  } finally { ticking = false; }
}
function start() {
  setInterval(tick, intervalMin() * 60 * 1000);
  console.log(`Monitor: every ${intervalMin()} min (max_age_hours=${monitorMaxAge()})`);
}

module.exports = { update, ask, prep, PRESETS, replay, recent: () => recent, bus, list, get, add, remove, check, monitorOne, tick, start, intervalMin };
