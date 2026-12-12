// Porchlight frontend: calm family-app UI. Vanilla JS; one SSE stream drives it.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const C = { ok: "#1f9d55", watch: "#e08a00", action: "#e0412f", unknown: "#9aa0a8", low: "#34a065", moderate: "#e09b2d", high: "#e0503f", yes: "#34a065", no: "#e0503f", caution: "#e09b2d" };
const TINT = { ok: "#f1faf4", watch: "#fffaf0", action: "#fff4f2", unknown: "#f7f6f3" };
const STATE = { action: "Check on them now", watch: "Keep an eye on it", ok: "Looks OK", unknown: "No information yet" };
const LABEL = { power: "Power", roads: "Roads", weather: "Weather", help: "Help nearby", ok: "OK", watch: "Watch", action: "Act now", unknown: "No info",
  yes: "Yes", no: "No", caution: "Caution", low: "Low risk", moderate: "Moderate risk", high: "High risk" };
const ICON = { power: "⚡", roads: "🚧", weather: "🌧", help: "✚" };
const KIND = { outage: "⚡", road_closure: "🚧", flooding: "🌊", tree_down: "🌲", other: "⚠️" };
const MATCH = { exact: ["✓", "Exact quote found in the source"], fuzzy: ["≈", "Close match in the source text"], none: ["!", "Quote NOT found in the source"] };
const KT = { official: ["Official", "#2b6cb0"], news: ["News", "#6b6b6b"], social: ["Social", "#c0503a"], web: ["Web", "#999"] };
const LANGS = ["English", "Spanish", "Vietnamese", "Chinese", "Korean", "Tagalog", "Russian", "Somali", "Amharic", "Ukrainian"];
const AV = ["#e07a5f", "#3d85c6", "#6aa84f", "#8e7cc3", "#e69138", "#45818e"];

let members = [], presets = [], view = "live", screen = "home", selected = null, tab = "overview", focusSec = null;
let lastSig = "", maps = [], radarTimer = null;
const trace = [];
const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const checked = JSON.parse(ls.get("pl-checked") || "{}");

// ---- helpers ----
const ago = (iso) => { if (!iso) return "never"; const s = (Date.now() - Date.parse(iso)) / 1000; if (s < 60) return "just now"; if (s < 3600) return `${Math.round(s / 60)} min ago`; return new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }); };
const host = (u) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return u || ""; } };
const fmtDate = (d) => (d && !isNaN(Date.parse(d)) ? new Date(d).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const fmtAsOf = (iso) => new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const fmtNum = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : String(n));
const quoteLink = (url, quote) => { const w = String(quote || "").replace(/[“”"]/g, "").trim().split(/\s+/); if (!url || w.length < 4) return url; const a = w.slice(0, 5).join(" "), b = w.length > 9 ? w.slice(-3).join(" ") : ""; return `${url.split("#")[0]}#:~:text=${encodeURIComponent(a)}${b ? "," + encodeURIComponent(b) : ""}`; };
const toast = (html, ms = 5000) => { const t = $("#toast"); t.innerHTML = html; t.classList.remove("hidden"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.add("hidden"), ms); };
async function api(path, opts = {}) { const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || r.statusText); return d; }
const cardFor = (m, v = view) => (v === "live" ? m.card : m.snapshots?.[v]?.card);
const avColor = (m) => AV[[...m.id].reduce((a, c) => a + c.charCodeAt(0), 0) % AV.length];
const initial = (m) => (m.name || "?").trim()[0].toUpperCase();
const evAttr = (x, src) => `data-ev="${esc(JSON.stringify({ source: src || x.source, quote: x.quote, match: x.match, published: x.published }))}"`;
const kt = (k) => (KT[k] ? `<span class="kt" style="color:${KT[k][1]};border-color:${KT[k][1]}">${KT[k][0]}</span>` : "");
const claimHTML = (x) => `<span class="claim ${esc(x.match)}" ${evAttr(x)}>${esc(x.text)}</span><span class="mk ${esc(x.match)}">${MATCH[x.match]?.[0] || "!"}</span>`;
const srcLink = (x) => `${kt(x.kind)}<a class="src" href="${esc(quoteLink(x.source, x.quote))}" target="_blank" rel="noopener">${esc(host(x.source))}${x.published ? " · " + esc(fmtDate(x.published)) : ""}</a>`;
const busy = (m) => m.running || m.asking || m.prepping;
$("#h-lang").innerHTML = LANGS.map((l) => `<option>${l}</option>`).join("");

// ---- config ----
api("/api/config").then((c) => {
  presets = c.presets || [];
  $("#mode").textContent = c.mode === "replay" ? "Offline data" : "Live";
  $("#mode").classList.toggle("live", c.mode !== "replay");
  if (c.missing.length) { $("#banner").textContent = `Add ${c.missing.join(" and ")} to .env and restart the server.`; $("#banner").classList.remove("hidden"); }
  renderAll(true);
});

// ---- time control ----
function renderTimebar() {
  if (!members.length) return ($("#timebar").innerHTML = "");
  $("#timebar").innerHTML = `<div class="seg">${[...presets.map((p) => [p.asOf, p.label.replace(/,.*$/, ""), p.label.split(", ")[1] || ""]), ["live", "Now", ""]]
    .map(([v, a, b]) => `<button class="${view === v ? "on" : ""}" data-v="${esc(v)}">${esc(a)}${b ? `<small>${esc(b)}</small>` : ""}</button>`).join("")}</div>
    <button class="play" id="play" title="Re-run the agent for everyone at each moment of the Dec 8–11 storm, using only what was published by then">▶ Replay the storm</button>`;
  document.querySelectorAll("#timebar .seg button").forEach((b) => (b.onclick = () => setView(b.dataset.v)));
  $("#play").onclick = async () => { await api("/api/replay", { method: "POST", body: "{}" }); toast("<b>Replaying the storm</b> · the agent re-checks everyone at each moment, using only what was published by then", 6000); setView(presets[0]?.asOf || "live"); };
}
function setView(v) { go(() => { view = v; if (v !== "live" && (tab === "ask" || tab === "prep")) tab = "overview"; renderAll(true); }, { top: false }); }

// ---- stream ----
function connect() {
  const es = new EventSource("/api/stream");
  es.addEventListener("members", (e) => {
    members = JSON.parse(e.data);
    if (selected && !members.find((m) => m.id === selected)) { selected = null; screen = "home"; }
    renderAll();
  });
  es.addEventListener("recent", (e) => { trace.length = 0; trace.push(...JSON.parse(e.data).reverse()); renderTrace(); });
  es.addEventListener("step", (e) => {
    const ev = JSON.parse(e.data);
    trace.unshift(ev); if (trace.length > 300) trace.pop();
    renderTrace(); renderPill(ev);
    if (ev.kind === "done" && ev.changed) { const m = members.find((x) => x.id === ev.memberId); notify(`${m?.name || "Family"}: something changed`, "Open Porchlight to see what's new."); }
    if (ev.kind === "start" && /^Storm Replay/.test(ev.text) && view !== "live") { const p = presets.find((x) => ev.text.includes(fmtAsOf(x.asOf))); if (p && view !== p.asOf) setView(p.asOf); }
  });
  es.onerror = () => { es.close(); setTimeout(connect, 2000); };
}
connect();

function renderAll(force) {
  $("#hero").classList.toggle("hidden", members.length > 0);
  $("#home").classList.toggle("hidden", !members.length || screen !== "home");
  $("#person").classList.toggle("hidden", !members.length || screen !== "person");
  renderTimebar(); renderPill();
  if (!members.length) return;
  if (screen === "home") renderHome(force); else renderPerson(force);
}
// Smooth navigation: View Transitions API morphs shared elements (avatar, headline, card).
function go(fn, { top = true } = {}) {
  const run = () => {
    document.body.classList.add("enter"); clearTimeout(go.t); go.t = setTimeout(() => document.body.classList.remove("enter"), 700);
    fn(); if (top) window.scrollTo(0, 0);
  };
  if (document.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) document.startViewTransition(run);
  else { run(); document.querySelector(screen === "home" ? "#home" : "#person")?.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "ease-out" }); }
}
function clearMaps() { maps.forEach((m) => m.remove()); maps = []; clearInterval(radarTimer); }

// ---- onboarding / add ----
const digits = (p) => { let d = String(p || "").replace(/\D/g, ""); if (d.length === 10) d = "1" + d; return d; };
async function addMember(name, address, lang, phone) {
  const m = await api("/api/members", { method: "POST", body: JSON.stringify({ name, address, lang, phone }) });
  go(() => { selected = m.id; screen = "person"; view = "live"; tab = "overview"; renderAll(true); });
}
$("#hero-form").onsubmit = async (e) => { e.preventDefault(); try { await addMember($("#h-name").value.trim(), $("#h-addr").value.trim(), $("#h-lang").value, $("#h-phone").value.trim()); } catch (err) { toast(esc(err.message)); } };
document.querySelectorAll(".examples a").forEach((a) => (a.onclick = () => { $("#h-addr").value = a.dataset.a; if (!$("#h-name").value) $("#h-name").value = "Mom"; }));
$("#home-link").onclick = (e) => { e.preventDefault(); goHome(); };
$("#notify").onclick = async () => { if (!("Notification" in window)) return toast("This browser doesn't support notifications"); const p = await Notification.requestPermission(); toast(p === "granted" ? "<b>Alerts on.</b> You'll be notified when something changes." : "Notifications blocked"); };
function notify(t, b) { toast(`<b>${esc(t)}</b> ${esc(b)}`, 8000); try { if (Notification.permission === "granted") new Notification(t, { body: b }); } catch {} }

// ---- evidence popover ----
document.addEventListener("mouseover", (e) => {
  const el = e.target.closest("[data-ev]"), pop = $("#pop");
  if (!el) return pop.classList.add("hidden");
  const ev = JSON.parse(el.dataset.ev), [sym, label] = MATCH[ev.match] || MATCH.none;
  pop.innerHTML = `<div class="pm ${esc(ev.match)}">${sym} ${esc(label)}</div><blockquote>“${esc(ev.quote)}”</blockquote><div class="ps">${esc(host(ev.source))}${ev.published ? " · " + esc(fmtDate(ev.published)) : ""}</div>${ev.source ? `<div class="ph">Click to open the source with this quote highlighted</div>` : ""}`;
  const r = el.getBoundingClientRect();
  pop.style.left = Math.min(window.innerWidth - 380, Math.max(10, r.left)) + "px";
  pop.style.top = (r.bottom + 200 > window.innerHeight ? r.top - 175 : r.bottom + 8) + "px";
  pop.classList.remove("hidden");
});
document.addEventListener("click", (e) => { const el = e.target.closest("[data-ev]"); if (!el) return; const ev = JSON.parse(el.dataset.ev); if (ev.source) window.open(quoteLink(ev.source, ev.quote), "_blank", "noopener"); });

// ---- HOME ----
function chipsFor(c) {
  if (!c) return "";
  const out = [];
  if (c.outage_customers) out.push(`⚡ ${fmtNum(c.outage_customers)} out nearby`);
  else if (c.sections?.power?.metric) out.push(`⚡ ${c.sections.power.metric}`);
  for (const k of ["roads", "weather", "help"]) if (c.sections?.[k]?.metric) out.push(`${ICON[k]} ${c.sections[k].metric}`);
  return out.slice(0, 4).map((x) => `<span>${esc(x)}</span>`).join("");
}
const FEATURES = [
  { id: "check", icon: "🔎", title: "Live check", desc: "An AI agent searches news, the power company and the Weather Service for their exact address.", tab: "overview" },
  { id: "verify", icon: "🧾", title: "Every sentence has a receipt", desc: "Hover any underlined sentence to see the exact quote from its source. Click to open it highlighted.", tab: "overview" },
  { id: "replay", icon: "⏪", title: "Replay the storm", desc: "See how Dec 8–11 unfolded, re-checked at each moment with only what was known then.", tab: "timeline" },
  { id: "map", icon: "🛰", title: "Map & live radar", desc: "Outages, closed roads, downed trees and shelters near them, with rain radar on top.", tab: "map" },
  { id: "prep", icon: "🌦", title: "Next 24 hours", desc: "Turns the official forecast into a short checklist before the next storm hits.", tab: "prep" },
  { id: "ask", icon: "💬", title: "Ask anything", desc: "“Is it safe for her to drive tonight?”: researched live, answered with sources.", tab: "ask" },
  { id: "message", icon: "✉️", title: "Text them in their language", desc: "Writes a warm check-in in Vietnamese, Spanish, Chinese… ready for WhatsApp or SMS.", tab: null },
  { id: "watch", icon: "📡", title: "Keeps watching", desc: "Re-runs its searches every 30 min and notifies you only when something actually changes.", tab: null },
];
const RANK = { action: 0, watch: 1, unknown: 2, ok: 3 };
const focusMember = () => [...members].sort((a, b) => (RANK[cardFor(a)?.overall] ?? 2) - (RANK[cardFor(b)?.overall] ?? 2))[0];

async function runFeature(f) {
  const m = (selected && members.find((x) => x.id === selected)) || focusMember();
  if (!m) return toast("Add someone first.");
  if (f.id === "replay") { await api("/api/replay", { method: "POST", body: "{}" }); toast("<b>Replaying the storm</b> for everyone · about 2 minutes", 6000); selected = m.id; screen = "person"; tab = "timeline"; return setView(presets[0]?.asOf || "live"); }
  if (f.id === "message") return openMessage(m);
  if (f.id === "watch") {
    try { if ("Notification" in window) await Notification.requestPermission(); } catch {}
    await api("/api/monitor/tick", { method: "POST" });
    return toast("<b>Watching.</b> Re-running every saved search now; you'll get a notification only if something changes.", 7000);
  }
  if (f.id === "check") api(`/api/members/${m.id}/check`, { method: "POST" });
  if ((f.id === "prep" || f.id === "ask") && view !== "live") view = "live";
  go(() => { selected = m.id; screen = "person"; tab = f.tab || "overview"; renderAll(true); });
}

function confirmRemove(m, btn) {
  if (btn.dataset.armed) return api(`/api/members/${m.id}`, { method: "DELETE" }).then(() => { toast(`Removed ${esc(m.name)}`); goHome(); });
  btn.dataset.armed = 1; btn.textContent = "Tap again to remove"; btn.classList.add("danger");
  setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = "Remove"; btn.classList.remove("danger"); } }, 4000);
}

function renderHome(force) {
  const sig = JSON.stringify([view, members.map((m) => [m.id, busy(m), cardFor(m)?.as_of, cardFor(m)?.overall, cardFor(m)?.incidents?.map((i) => i.lat)])]);
  if (!force && sig === lastSig) return; lastSig = sig;
  clearMaps();
  const h = new Date().getHours();
  const need = members.filter((m) => cardFor(m)?.overall === "action");
  $("#greet-e").textContent = view === "live" ? new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }) : "⏪ Storm replay";
  $("#greet-h").textContent = view === "live" ? `Good ${h < 12 ? "morning" : h < 18 ? "afternoon" : "evening"}.` : fmtAsOf(view);
  $("#greet-p").textContent = need.length ? `${need.map((m) => m.name).join(" and ")} could use a check-in.` : members.some(busy) ? "Checking on your family…" : "Here's how your family is doing.";
  $("#cards").innerHTML = members.map((m) => {
    const c = cardFor(m), st = c?.overall || "unknown";
    return `<div class="fcard st-${st}" data-id="${m.id}" style="view-transition-name:card-${m.id}">
      <div class="glowbar" style="background:linear-gradient(90deg, ${C[st]}, ${C[st]}55)"></div>
      <div class="top"><div class="avatar ring ${busy(m) ? "busy" : ""}" style="--c:${C[st]};background:${avColor(m)};view-transition-name:av-${m.id}">${esc(initial(m))}</div>
        <div class="who"><b>${esc(m.name)}</b><small>📍 ${esc(m.address)}</small></div>
        <button class="menu-btn" data-menu="${m.id}" title="More">⋯</button>
        <div class="menu hidden" id="menu-${m.id}"><button data-act="open">Open</button><button data-act="msg">Message in ${esc(m.lang || "English")}</button><button data-act="contact">Edit contact info</button><button data-act="check">Re-check now</button><button data-act="rm">Remove</button></div></div>
      <div class="state" style="color:${C[st]}"><span class="sdot" style="background:${C[st]}"></span> ${c ? STATE[st] : busy(m) ? "Checking…" : view === "live" ? "Not checked yet" : "Not replayed yet"}</div>
      <div class="hl" style="view-transition-name:hl-${m.id}">${esc(c?.headline || (busy(m) ? "The agent is looking at live sources…" : ""))}</div>
      <div class="chips">${chipsFor(c)}</div>
      <div class="foot"><span>${view === "live" ? "Updated " + ago(m.last_checked) : "As of " + fmtAsOf(view)}</span><span class="foot-btns">${m.phone ? `<a class="soft sm callbtn" href="tel:${esc(m.phone)}" title="Call ${esc(m.phone)}">📞 Call</a>` : ""}${c ? `<button class="soft sm" data-msg="${m.id}">✉️ Message</button>` : ""}</span></div>
    </div>`;
  }).join("") +
  `<div class="fcard addcard" id="addcard"><div id="add-cta"><div class="plus">+</div><div>Add someone you worry about</div></div>
    <form id="add" class="hidden"><input id="f-name" placeholder="Name"><input id="f-addr" placeholder="Where they live" required><input id="f-phone" type="tel" placeholder="Phone (optional)">
      <label class="lang-l">Text them in <select id="f-lang">${LANGS.map((l) => `<option>${l}</option>`).join("")}</select></label><button>Check on them</button></form></div>`;
  $("#features").innerHTML = FEATURES.map((f) => `<button class="feat" data-f="${f.id}"><span class="fi">${f.icon}</span><b>${esc(f.title)}</b><span>${esc(f.desc)}</span></button>`).join("");
  $("#features").querySelectorAll(".feat").forEach((b) => (b.onclick = () => runFeature(FEATURES.find((f) => f.id === b.dataset.f))));
  $("#homemapwrap").innerHTML = members.some((m) => m.coords) ? `<div class="h5 sect-t">Everyone on the map <span class="sect-sub" id="rt-home"></span></div>
    <div class="mapwrap"><div id="homemap" class="mapbox"></div><div class="mapbar">🏠 family · ⚡ outage · 🚧 closure · 🌲 tree down · 🌊 flooding · ✚ shelter <span style="margin-left:auto">Rain radar: NOAA NEXRAD via Iowa Environmental Mesonet</span></div></div>` : "";
  document.querySelectorAll(".fcard[data-id]").forEach((el) => (el.onclick = (e) => {
    const id = el.dataset.id, m = members.find((x) => x.id === id);
    const menuBtn = e.target.closest("[data-menu]");
    if (menuBtn) { document.querySelectorAll(".menu").forEach((x) => x.id !== "menu-" + id && x.classList.add("hidden")); $("#menu-" + id).classList.toggle("hidden"); return; }
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "rm") return confirmRemove(m, e.target.closest("[data-act]"));
    if (act === "msg" || e.target.closest("[data-msg]")) { $("#menu-" + id)?.classList.add("hidden"); return openMessage(m); }
    if (e.target.closest(".callbtn")) return;
    if (act === "contact") { $("#menu-" + id)?.classList.add("hidden"); return openContact(m); }
    if (act === "check") { $("#menu-" + id)?.classList.add("hidden"); api(`/api/members/${id}/check`, { method: "POST" }); return toast(`Re-checking ${esc(m.name)}…`); }
    go(() => { selected = id; screen = "person"; tab = "overview"; renderAll(true); });
  }));
  $("#add-cta").onclick = () => { $("#add").classList.remove("hidden"); $("#add-cta").classList.add("hidden"); $("#f-name").focus(); };
  $("#add").onsubmit = async (e) => { e.preventDefault(); try { await addMember($("#f-name").value.trim(), $("#f-addr").value.trim(), $("#f-lang").value, $("#f-phone").value.trim()); } catch (err) { toast(esc(err.message)); } };
  if (window.L && members.some((m) => m.coords)) drawMap("homemap", members.map((m) => ({ m, c: cardFor(m) })), 9, "rt-home");
}
document.addEventListener("click", (e) => { if (!e.target.closest(".menu") && !e.target.closest("[data-menu]")) document.querySelectorAll(".menu").forEach((x) => x.classList.add("hidden")); });

// ---- help sheet ----
$("#help-btn").onclick = () => {
  $("#sheet-bg").classList.remove("hidden");
  $("#sheet").innerHTML = `<h3>What Porchlight can do</h3><div class="sub">Built with Claude (the agent that decides what to check and writes the card) and Tavily (live web search and page reading).</div>
    <div class="helplist">${FEATURES.map((f) => `<button class="feat row" data-f="${f.id}"><span class="fi">${f.icon}</span><div><b>${esc(f.title)}</b><span>${esc(f.desc)}</span></div></button>`).join("")}</div>
    <div class="sheet-actions" style="margin-top:14px"><button class="soft" id="m-close">Close</button></div>`;
  $("#sheet").querySelectorAll(".feat").forEach((b) => (b.onclick = () => { $("#sheet-bg").classList.add("hidden"); runFeature(FEATURES.find((f) => f.id === b.dataset.f)); }));
  $("#m-close").onclick = () => $("#sheet-bg").classList.add("hidden");
};

// ---- PERSON ----
function renderPerson(force) {
  const m = members.find((x) => x.id === selected);
  if (!m) { screen = "home"; return renderAll(true); }
  const c = cardFor(m);
  const sig = JSON.stringify([view, tab, m.id, busy(m), m.last_checked, c?.as_of, m.asks?.[0]?.at, m.prep?.at, c?.help_locations?.map((h) => h.lat), c?.incidents?.map((h) => h.lat), Object.keys(m.snapshots || {}).length, m.history?.length]);
  if (!force && sig === lastSig) return; lastSig = sig;
  const ae = document.activeElement, keepId = ae?.id, keepVal = ae?.value;
  clearMaps();
  const P = $("#person-in");
  const back = `<div class="p-top"><button class="back" id="back">← Everyone</button>${view === "live" ? `<button class="soft sm" id="p-rm">Remove</button>` : ""}</div>`;
  if (!c) {
    P.innerHTML = back + (view === "live"
      ? `<div class="cta"><div class="lamp big"></div><h3>Checking on ${esc(m.name)}…</h3><p>Looking at live news, the power company and the National Weather Service.<br>About 30 seconds. <a href="#" id="see">See what it's doing →</a></p></div>`
      : `<div class="cta"><h3>${esc(m.name)} on ${esc(fmtAsOf(view))}</h3><p>${m.running ? "Replaying this moment now…" : "Not replayed yet. The agent will use only what was published before this moment."}</p>${m.running ? "" : `<button id="b-rep">Replay this moment</button>`}</div>`);
    $("#back").onclick = goHome;
    $("#p-rm")?.addEventListener("click", (e) => confirmRemove(m, e.target));
    $("#see")?.addEventListener("click", (e) => { e.preventDefault(); $("#drawer").classList.remove("hidden"); });
    $("#b-rep")?.addEventListener("click", () => api("/api/replay", { method: "POST", body: JSON.stringify({ as_of: view }) }));
    return;
  }
  const st = c.overall || "unknown", g = c.grounding || {}, ok = (g.exact || 0) + (g.fuzzy || 0), mix = c.source_mix;
  const metric = (k) => { const s = c.sections?.[k] || { status: "unknown" }; return `<div class="metric" data-sec="${k}"><div class="lab"><span>${ICON[k]} ${LABEL[k]}</span><span class="sdot" style="background:${C[s.status]}"></span></div><div class="val" style="color:${s.status === "unknown" ? "#a8a296" : "inherit"}">${esc(s.metric || (s.claims?.length ? LABEL[s.status] : "No info"))}</div></div>`; };
  const tabs = [["overview", "🧾 Status & sources", "every sentence verified"], ["map", "🛰 Map & radar", "incidents + live rain"], ["timeline", "⏪ Storm timeline", "how it unfolded"],
    ...(view === "live" ? [["prep", "🌦 Next 24 hours", "forecast → checklist"], ["ask", "💬 Ask anything", "answered with sources"]] : [])];
  P.innerHTML = `${back}
    ${view !== "live" ? `<div><span class="replay-tag">⏪ Replay · as it would have looked on ${esc(fmtAsOf(view))}</span></div>` : ""}
    <div class="p-hero" style="background:${TINT[st]};--sc:${C[st]};view-transition-name:card-${m.id}">
      <div class="avatar ${st === "action" ? "pulse" : ""} ${busy(m) ? "busy" : ""}" style="background:${C[st]};view-transition-name:av-${m.id}">${esc(initial(m))}</div>
      <div style="flex:1;min-width:0">
        <div class="state" style="color:${C[st]}">${STATE[st]}</div>
        <h2 style="view-transition-name:hl-${m.id}">${esc(c.headline)}</h2>
        ${c.subline ? `<div class="sub">${esc(c.subline)}</div>` : ""}
        <div class="meta"><span>${esc(m.name)} · ${esc(m.address)} · ${view === "live" ? "updated " + esc(ago(m.last_checked)) : "as of " + esc(fmtAsOf(view))}</span>
          <span class="badge" title="Every sentence carries a verbatim quote that was matched against what Tavily returned">✓ ${ok}/${g.claims || 0} sentences verified</span>
          ${mix ? `<span class="badge mix">${["official", "news", "social", "web"].filter((k) => mix[k]).map((k) => `${mix[k]} ${k}`).join(" · ")}</span>` : ""}
          ${g.unmatched ? `<span class="badge warn">${g.unmatched} flagged</span>` : ""}${g.removed ? `<span class="badge bad">${g.removed} removed</span>` : ""}</div>
      </div></div>
    ${c.changes?.length ? `<div class="changes">🔔 <b>What changed:</b> ${esc(c.changes.join(" · "))}</div>` : ""}
    <div class="metrics">${["power", "roads", "weather", "help"].map(metric).join("")}</div>
    <div class="ftabs" style="view-transition-name:ftabs">${tabs.map(([k, l, d]) => `<button class="${tab === k ? "on" : ""}" data-tab="${k}"><b>${l}</b><small>${d}</small></button>`).join("")}</div>
    <div class="panel" id="panel" style="view-transition-name:panel"></div>
    <div class="actionbar">
      <button class="blue" id="b-msg">✉️ Text ${esc(m.name)}${m.lang && m.lang !== "English" ? ` in ${esc(m.lang)}` : ""}</button>
      ${view === "live" ? `<button class="soft" id="b-ask">💬 Ask</button>` : ""}
      ${view === "live" ? `<button class="soft" id="b-check" ${m.running ? "disabled" : ""}>${m.running ? "Checking…" : "↻ Check now"}</button>` : `<button class="soft" id="b-rep2" ${m.running ? "disabled" : ""}>↻ Replay again</button>`}
    </div>`;
  $("#back").onclick = goHome;
  $("#p-rm")?.addEventListener("click", (e) => confirmRemove(m, e.target));
  $("#b-ask")?.addEventListener("click", () => { tab = "ask"; renderPerson(true); setTimeout(() => $("#askq")?.focus(), 50); });
  $("#b-msg").onclick = () => openMessage(m);
  $("#b-check")?.addEventListener("click", () => api(`/api/members/${m.id}/check`, { method: "POST" }));
  $("#b-rep2")?.addEventListener("click", () => api("/api/replay", { method: "POST", body: JSON.stringify({ as_of: view }) }));
  P.querySelectorAll(".ftabs button").forEach((b) => (b.onclick = () => go(() => { tab = b.dataset.tab; renderPerson(true); }, { top: false })));
  P.querySelectorAll(".metric").forEach((b) => (b.onclick = () => { tab = "overview"; focusSec = b.dataset.sec; renderPerson(true); }));
  const panel = $("#panel");
  if (tab === "overview") renderOverview(panel, m, c);
  else if (tab === "map") renderMapTab(panel, m, c);
  else if (tab === "timeline") renderTimeline(panel, m);
  else if (tab === "prep") renderPrep(panel, m);
  else renderAsk(panel, m);
  if (keepId && document.getElementById(keepId) && keepVal != null) { const el = document.getElementById(keepId); el.value = keepVal; el.focus(); }
}
function goHome() { go(() => { screen = "home"; renderAll(true); }); }

function renderOverview(P, m, c) {
  const sec = (k) => {
    const s = c.sections?.[k] || { status: "unknown", claims: [] };
    return `<div class="section" id="sec-${k}"><h4>${ICON[k]} ${LABEL[k]}<span class="st" style="color:${C[s.status]}">${LABEL[s.status]}${s.unverified ? " · unverified" : ""}</span></h4>
      ${s.claims?.length ? `<ul>${s.claims.map((x) => `<li>${claimHTML(x)} ${srcLink(x)}</li>`).join("")}</ul>` : `<div class="gap">${esc(s.gap || s.summary || "Nothing found.")}</div>`}</div>`;
  };
  P.innerHTML = `<div class="cols"><div>${["power", "roads", "weather", "help"].map(sec).join("")}
      <div class="coverage" style="padding:4px 4px 0">Hover any underlined sentence to see the exact quote behind it. Click to open the source with the quote highlighted.</div></div>
    <div class="side">
      <div class="box contactbox"><h5>Contact ${esc(m.name)}</h5>
        ${m.phone ? `<div class="cphone">${esc(m.phone)}</div><div class="cbtns"><a class="cbtn" href="tel:${esc(m.phone)}">📞 Call</a><a class="cbtn" href="sms:${esc(m.phone)}">💬 Text</a><a class="cbtn wa" href="https://wa.me/${digits(m.phone)}" target="_blank" rel="noopener">WhatsApp</a></div>`
          : `<div class="coverage">Add their phone number so you can call or text them in one tap.</div>`}
        <div class="clang">Messages in <b>${esc(m.lang || "English")}</b>${m.email ? ` · ${esc(m.email)}` : ""}</div>
        <button class="soft sm" id="b-contact" style="margin-top:10px">${m.phone ? "Edit contact info" : "+ Add phone number"}</button></div>
      ${c.actions?.length ? `<div class="box"><h5>What to do</h5><ul>${c.actions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></div>` : ""}
      ${c.contacts?.length ? `<div class="box"><h5>Phone numbers</h5><div class="contacts">${c.contacts.map((x) => `<a href="tel:${esc(x.number.replace(/[^0-9]/g, ""))}">${esc(x.en)}<b>${esc(x.number)}</b></a>`).join("")}</div></div>` : ""}
      ${c.coverage_note ? `<div class="box"><h5>What we couldn't check</h5><div class="coverage">${esc(c.coverage_note)}</div></div>` : ""}

    </div></div>`;

  $("#b-contact")?.addEventListener("click", () => openContact(m));
  if (focusSec) { const el = document.getElementById("sec-" + focusSec); if (el) { window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 90, behavior: "smooth" }); el.classList.add("flash"); } focusSec = null; }
}

function placeItems(c, who) {
  const row = (ic, title, sub, x) => `<div class="li"><span class="ic">${ic}</span><div><b>${esc(title)}</b><small>${sub}</small>
    <small><span class="claim ${esc(x.match)}" ${evAttr(x)}>“${esc((x.quote || "").slice(0, 90))}${(x.quote || "").length > 90 ? "…" : ""}”</span><span class="mk ${esc(x.match)}">${MATCH[x.match]?.[0]}</span> ${srcLink(x)}</small></div></div>`;
  return [
    ...(c?.help_locations || []).map((h) => row("✚", h.name, `${esc(h.address)}${h.hours ? " · " + esc(h.hours) : ""}${h.km != null ? ` · ${h.km} km away` : ""}`, h)),
    ...(c?.incidents || []).map((i) => row(KIND[i.kind] || "⚠️", i.label, `${esc(i.location)}${i.km != null ? ` · ${i.km} km away` : ""}${who ? " · near " + esc(who) : ""}`, i)),
  ];
}
function renderMapTab(P, m, c) {
  const items = placeItems(c);
  P.innerHTML = `<div class="mapwrap"><div id="pmap" class="mapbox"></div>
    <div class="mapbar"><span class="radar-time" id="rt-p"></span><span>Rain radar: NOAA NEXRAD via Iowa Environmental Mesonet</span><span style="margin-left:auto">🏠 home · ⚡ outage · 🚧 closure · 🌲 tree · 🌊 flood · ✚ shelter</span></div></div>
    <div class="list">${items.join("") || `<div class="empty-note">No shelters or located incidents in the sources${view === "live" ? " right now. Try the replay: Thu Dec 10." : "."}</div>`}</div>`;
  if (window.L && m.coords) drawMap("pmap", [{ m, c }], 11, "rt-p");
}

// ---- storm timeline chart ----
function renderTimeline(P, m) {
  const pts = [...presets.map((p) => ({ v: p.asOf, label: p.label.replace(/,.*$/, ""), sub: p.sub })), { v: "live", label: "Now", sub: "live" }]
    .map((p) => ({ ...p, c: cardFor(m, p.v) }));
  const W = 900, H = 260, L = 70, R = 30, T = 30, B = 50;
  const vals = pts.map((p) => p.c?.outage_customers || 0);
  const max = Math.max(1000, ...vals) * 1.15;
  const x = (i) => L + (i * (W - L - R)) / (pts.length - 1);
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const have = pts.map((p, i) => ({ ...p, i, val: p.c?.outage_customers })).filter((p) => p.val != null);
  const path = have.map((p, k) => `${k ? "L" : "M"}${x(p.i)},${y(p.val)}`).join(" ");
  const area = have.length > 1 ? `${path} L${x(have[have.length - 1].i)},${y(0)} L${x(have[0].i)},${y(0)} Z` : "";
  const grid = [0, .5, 1].map((f) => `<line x1="${L}" x2="${W - R}" y1="${y(max * f / 1.15)}" y2="${y(max * f / 1.15)}" stroke="#eee8dd"/><text x="${L - 10}" y="${y(max * f / 1.15) + 4}" text-anchor="end" font-size="12" fill="#a39d92">${fmtNum(Math.round(max * f / 1.15))}</text>`).join("");
  const dots = pts.map((p, i) => {
    const st = p.c?.overall || "unknown", v = p.c?.outage_customers;
    const cy = v != null ? y(v) : y(0);
    const ev = p.c?.sections?.power?.claims?.[0];
    return `<g style="cursor:pointer" data-v="${esc(p.v)}">
      <circle cx="${x(i)}" cy="${cy}" r="${p.c ? 9 : 6}" fill="${p.c ? C[st] : "#ddd6c8"}" stroke="#fff" stroke-width="3"/>
      ${v != null ? `<text x="${x(i)}" y="${cy - 16}" text-anchor="middle" font-size="14" font-weight="700" fill="#1c1b19">${fmtNum(v)}</text>` : ""}
      <text x="${x(i)}" y="${H - 22}" text-anchor="middle" font-size="13" font-weight="${view === p.v ? 800 : 600}" fill="#1c1b19">${esc(p.label)}</text>
      <text x="${x(i)}" y="${H - 6}" text-anchor="middle" font-size="11" fill="#a39d92">${esc(p.sub)}</text></g>`;
  }).join("");
  P.innerHTML = `<div class="chartcard">
    <div class="h5">Customers without power near ${esc(m.name)} · Dec 8–12 storm</div>
    <svg viewBox="0 0 ${W} ${H}">${grid}<defs><linearGradient id="ga" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#e0503f" stop-opacity=".25"/><stop offset="1" stop-color="#e0503f" stop-opacity="0"/></linearGradient></defs>
      ${area ? `<path d="${area}" fill="url(#ga)"/>` : ""}${path ? `<path d="${path}" fill="none" stroke="#e0503f" stroke-width="3" stroke-linejoin="round"/>` : ""}${dots}</svg>
    <div class="cap">Each point is a full agent run using only what was published by then. Dot color = how worried you should have been. Hover a point to see the quote behind it; click to jump to that moment.</div>
    <div class="tl-rows">${pts.map((p) => `<div class="tl-row" data-v="${esc(p.v)}"><div class="when">${esc(p.label)}<small>${esc(p.sub)}</small></div>
      <div><span class="sdot" style="background:${p.c ? C[p.c.overall] : "#ddd6c8"}"></span> <b>${p.c ? esc(p.c.headline) : "Not run yet"}</b>
      ${p.c?.changes?.length ? `<div class="gap" style="font-size:14px">${esc(p.c.changes[0])}</div>` : ""}</div></div>`).join("")}</div>
    ${pts.some((p) => !p.c) ? `<button id="b-play3" style="margin-top:14px">▶ Replay the storm</button>` : ""}
  </div>`;
  P.querySelectorAll("[data-v]").forEach((el) => (el.onclick = (e) => { e.stopPropagation(); tab = "overview"; setView(el.dataset.v); }));
  $("#b-play3")?.addEventListener("click", () => $("#play").click());
}

// ---- maps + radar ----
const emoji = (ch, cls = "") => L.divIcon({ className: "emo " + cls, html: `<span>${ch}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] });
function drawMap(id, list, zoom, timeEl) {
  const first = list.find((x) => x.m.coords); if (!first) return;
  const map = L.map(id, { scrollWheelZoom: false, zoomControl: true }).setView([first.m.coords.lat, first.m.coords.lon], zoom);
  maps.push(map);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
  addRadar(map, timeEl);
  const pts = [];
  for (const { m, c } of list) {
    if (!m.coords) continue;
    const st = c?.overall || "unknown";
    pts.push([m.coords.lat, m.coords.lon]);
    L.marker([m.coords.lat, m.coords.lon], { icon: L.divIcon({ className: "homepin", html: `<div style="background:${C[st]}">${esc(initial(m))}</div>`, iconSize: [34, 34], iconAnchor: [17, 17] }), zIndexOffset: 1000 })
      .addTo(map).bindTooltip(esc(m.name), { direction: "top", offset: [0, -16] }).bindPopup(`<b>${esc(m.name)}</b><br>${esc(c?.headline || "")}`);
    for (const h of c?.help_locations || []) if (h.lat != null) { pts.push([h.lat, h.lon]); L.marker([h.lat, h.lon], { icon: emoji("✚", "help") }).addTo(map).bindPopup(`<b>${esc(h.name)}</b><br>${esc(h.address)}<br>${esc(h.hours || "")}`); }
    for (const i of c?.incidents || []) if (i.lat != null) { pts.push([i.lat, i.lon]); L.marker([i.lat, i.lon], { icon: emoji(KIND[i.kind] || "⚠️") }).addTo(map).bindPopup(`<b>${esc(i.label)}</b><br>${esc(i.location)}<br><i>“${esc(i.quote)}”</i>`); }
  }
  if (pts.length > 1) map.fitBounds(pts, { padding: [50, 50], maxZoom: 12 });
  setTimeout(() => map.invalidateSize(), 60);
}
// NEXRAD reflectivity from Iowa Environmental Mesonet: live tile cache (last 50 min)
// or the time-enabled WMS for Storm Replay, animated as a loop.
function addRadar(map, timeEl) {
  const frames = [];
  if (view === "live") {
    for (const m of [50, 40, 30, 20, 10, 0]) {
      frames.push({ t: new Date(Date.now() - m * 60000), layer: L.tileLayer(`https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913${m ? `-m${String(m).padStart(2, "0")}m` : ""}/{z}/{x}/{y}.png`, { opacity: 0, zIndex: 5 }) });
    }
  } else {
    const end = Math.floor(Date.parse(view) / 300000) * 300000;
    for (let k = 6; k >= 0; k--) {
      const t = new Date(end - k * 20 * 60000);
      frames.push({ t, layer: L.tileLayer.wms("https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q-t.cgi?", { layers: "nexrad-n0q-wmst", format: "image/png", transparent: true, time: t.toISOString().replace(/\.\d+Z$/, "Z"), opacity: 0, zIndex: 5 }) });
    }
  }
  frames.forEach((f) => f.layer.addTo(map));
  let i = 0;
  const show = () => {
    frames.forEach((f, k) => f.layer.setOpacity(k === i ? 0.6 : 0));
    const el = timeEl && document.getElementById(timeEl);
    if (el) el.textContent = "🌧 Radar " + frames[i].t.toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" }) + (view === "live" ? "" : " · " + fmtAsOf(view).split(",")[0]);
    i = (i + 1) % frames.length;
  };
  show();
  clearInterval(radarTimer);
  radarTimer = setInterval(show, 700);
}

// ---- next 24h ----
function renderPrep(P, m) {
  const p = m.prep;
  if (m.prepping) return (P.innerHTML = `<div class="thinking">Reading the National Weather Service forecast for ${esc(m.name)}'s exact location…</div>`);
  if (!p) { P.innerHTML = `<div class="cta"><h3>Get ahead of the next 24 hours</h3><p>Turns the official forecast for ${esc(m.address)} into a short checklist. Every item quotes the forecast.</p><button id="b-prep">Make a plan</button></div>`; $("#b-prep").onclick = () => api(`/api/members/${m.id}/prep`, { method: "POST" }); return; }
  const pl = p.plan, key = (i) => `${m.id}|${p.at}|${i}`, ev = (x) => `data-ev="${esc(JSON.stringify({ source: p.source, quote: x.quote, match: x.match }))}"`;
  P.innerHTML = `<div style="display:flex;align-items:center;gap:12px;margin-bottom:14px"><span class="verdict" style="background:${C[pl.risk]}">${LABEL[pl.risk]}</span><b style="font-size:19px">${esc(pl.headline)}</b>
      <button class="soft" id="b-prep" style="margin-left:auto">↻ Refresh</button></div>
    <div class="fc">${p.forecast.map((f) => `<div><b>${esc(f.name)}</b><span class="big">${esc(f.temp)}</span>${esc(f.short)}<br><small>💨 ${esc(f.wind)}${f.pop != null ? ` · 💧 ${f.pop}%` : ""}</small></div>`).join("")}</div>
    ${p.peaks ? `<div class="peaks"><span>Peak gust <b>${p.peaks.max_gust_mph} mph</b></span><span>Rain chance up to <b>${p.peaks.max_pop}%</b></span><span>Low <b>${p.peaks.min_temp_f}°F</b></span>${(p.alerts || []).map((a) => `<span style="color:#c0392b">⚠️ ${esc(a)}</span>`).join("")}</div>` : ""}
    <div class="two"><div><div class="h5">What to expect</div><div class="tl">${pl.timeline.map((t) => `<div><b>${esc(t.when)}</b><span class="claim ${esc(t.match)}" ${ev(t)}>${esc(t.what)}</span><span class="mk ${esc(t.match)}">${MATCH[t.match]?.[0]}</span></div>`).join("")}</div></div>
      <div><div class="h5">Before it hits</div>${pl.checklist.map((x, i) => `<label class="ck ${checked[key(i)] ? "done" : ""}"><input type="checkbox" data-k="${esc(key(i))}" ${checked[key(i)] ? "checked" : ""}><div><span>${esc(x.item)}</span><small><span class="claim ${esc(x.match)}" ${ev(x)}>${esc(x.why)}</span><span class="mk ${esc(x.match)}">${MATCH[x.match]?.[0]}</span></small></div></label>`).join("")}</div></div>
    <div class="coverage" style="margin-top:10px">Source: National Weather Service ${esc(p.office || "")} forecast · ✓ ${p.grounding.ok}/${p.grounding.total} items quote it · made ${esc(ago(p.at))}</div>`;
  $("#b-prep").onclick = () => api(`/api/members/${m.id}/prep`, { method: "POST" });
  P.querySelectorAll("input[type=checkbox]").forEach((cb) => (cb.onchange = () => { checked[cb.dataset.k] = cb.checked; ls.set("pl-checked", JSON.stringify(checked)); cb.closest("label").classList.toggle("done", cb.checked); }));
}

// ---- ask ----
function renderAsk(P, m) {
  const qs = [`Is it safe for ${m.name} to drive to Bellevue tonight?`, `Is a warming center open near ${m.name} tonight?`, `When will power be fully back near ${m.name}?`];
  const last = trace.find((e) => e.memberId === m.id);
  P.innerHTML = `<form class="askbox" id="askf"><input id="askq" placeholder="Ask anything about ${esc(m.name)}'s situation…" autocomplete="off"><button ${m.asking ? "disabled" : ""}>${m.asking ? "Looking…" : "Ask"}</button></form>
    <div class="qchips">${qs.map((q) => `<button type="button" data-q="${esc(q)}">${esc(q)}</button>`).join("")}</div>
    ${m.asking ? `<div class="thinking">🔎 ${last ? esc(last.text) : "Searching…"}</div>` : ""}
    ${(m.asks || []).map((a) => `<div class="ans"><div class="q">${esc(a.question)} · ${esc(ago(a.at))} · ✓ ${(a.grounding?.exact || 0) + (a.grounding?.fuzzy || 0)}/${a.grounding?.claims || 0} verified</div>
      <div class="a"><span class="verdict" style="background:${C[a.verdict] || C.unknown}">${LABEL[a.verdict] || "Unknown"}</span><span>${esc(a.short_answer)}</span></div>
      ${a.claims?.length ? `<ul>${a.claims.map((x) => `<li>${claimHTML(x)} ${srcLink(x)}</li>`).join("")}</ul>` : ""}
      ${a.gap ? `<div class="gap" style="margin-top:8px;font-size:14px">${esc(a.gap)}</div>` : ""}
      ${a.actions?.length ? `<ul>${a.actions.map((x) => `<li>👉 ${esc(x)}</li>`).join("")}</ul>` : ""}</div>`).join("") || (m.asking ? "" : `<div class="empty-note">Answers are researched live, and every sentence shows its source.</div>`)}`;
  const send = (q) => q && api(`/api/members/${m.id}/ask`, { method: "POST", body: JSON.stringify({ question: q }) }).then(() => { const i = $("#askq"); if (i) i.value = ""; }).catch((e) => toast(esc(e.message)));
  $("#askf").onsubmit = (e) => { e.preventDefault(); send($("#askq").value.trim()); };
  P.querySelectorAll("[data-q]").forEach((b) => (b.onclick = () => send(b.dataset.q)));
}

// ---- message sheet ----
async function openMessage(m) {
  if (!m) return;
  const bg = $("#sheet-bg"), sh = $("#sheet");
  bg.classList.remove("hidden");
  sh.innerHTML = `<h3>Message ${esc(m.name)}</h3><div class="sub">Writing a check-in text in ${esc(m.lang || "English")} from what Porchlight found…</div><div class="bubble" style="opacity:.5">…</div>`;
  try {
    const r = await api(`/api/members/${m.id}/message`, { method: "POST", body: JSON.stringify({ as_of: view }) });
    const enc = encodeURIComponent(r.message);
    sh.innerHTML = `<h3>Message ${esc(m.name)}</h3><div class="sub">In ${esc(r.lang)}, written from the status card. Only facts from verified sources.</div>
      <div class="bubble">${esc(r.message)}</div>${r.lang !== "English" ? `<div class="gloss">${esc(r.english)}</div>` : `<div style="height:14px"></div>`}
      ${m.phone ? `<div class="sub" style="margin:0 0 10px">Sending to <b>${esc(m.phone)}</b></div>` : `<div class="sub" style="margin:0 0 10px">No phone saved · <a href="#" id="m-addphone">add one</a> to send directly</div>`}
      <div class="sheet-actions"><a class="wa" href="https://wa.me/${m.phone ? digits(m.phone) : ""}?text=${enc}" target="_blank" rel="noopener">WhatsApp</a><a class="sms" href="sms:${m.phone ? esc(m.phone) : ""}?&body=${enc}">Text message</a>${m.phone ? `<a class="soft callbtn2" href="tel:${esc(m.phone)}">📞 Call</a>` : ""}
        <button class="soft" id="m-copy">Copy</button><button class="soft" id="m-close" style="margin-left:auto">Close</button></div>`;
    $("#m-addphone")?.addEventListener("click", (e) => { e.preventDefault(); openContact(m); });
    $("#m-copy").onclick = () => navigator.clipboard?.writeText(r.message).then(() => toast("<b>Copied</b>"));
    $("#m-close").onclick = () => bg.classList.add("hidden");
  } catch (e) {
    sh.innerHTML = `<h3>Couldn't write the message</h3><div class="sub">${esc(e.message)}</div><button class="soft" id="m-close">Close</button>`;
    $("#m-close").onclick = () => bg.classList.add("hidden");
  }
}
function openContact(m) {
  $("#sheet-bg").classList.remove("hidden");
  $("#sheet").innerHTML = `<h3>Contact info for ${esc(m.name)}</h3><div class="sub">Used for one-tap call, text and WhatsApp. Stays on your computer.</div>
    <form id="cform" class="cform">
      <label>Name<input id="c-name" value="${esc(m.name)}"></label>
      <label>Phone<input id="c-phone" type="tel" value="${esc(m.phone || "")}" placeholder="e.g. 206-555-0142"></label>
      <label>Email (optional)<input id="c-email" type="email" value="${esc(m.email || "")}" placeholder="name@example.com"></label>
      <label>Text them in<select id="c-lang">${LANGS.map((l) => `<option ${l === m.lang ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <div class="sheet-actions"><button>Save</button><button type="button" class="soft" id="m-close">Cancel</button></div>
    </form>`;
  $("#m-close").onclick = () => $("#sheet-bg").classList.add("hidden");
  $("#cform").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api(`/api/members/${m.id}`, { method: "PATCH", body: JSON.stringify({ name: $("#c-name").value, phone: $("#c-phone").value, email: $("#c-email").value, lang: $("#c-lang").value }) });
      $("#sheet-bg").classList.add("hidden"); toast("<b>Saved.</b>"); lastSig = ""; renderAll(true);
    } catch (err) { toast(esc(err.message)); }
  };
  setTimeout(() => $("#c-phone").focus(), 50);
}
$("#sheet-bg").onclick = (e) => { if (e.target.id === "sheet-bg") $("#sheet-bg").classList.add("hidden"); };

// ---- agent pill + drawer ----
$("#agent-pill").onclick = () => $("#drawer").classList.toggle("hidden");
$("#dr-close").onclick = () => $("#drawer").classList.add("hidden");
function renderPill(ev) {
  const b = members.some(busy), p = $("#agent-pill");
  p.classList.toggle("hidden", !members.length);
  p.classList.toggle("busy", b);
  const latest = ev || trace[0], name = latest ? members.find((m) => m.id === latest.memberId)?.name : "";
  $("#pill-text").textContent = b && latest ? `${name ? name + ": " : ""}${latest.text}` : "What the agent did";
}
function renderTrace() {
  const name = (id) => members.find((m) => m.id === id)?.name || "";
  $("#trace").innerHTML = trace.slice(0, 200).map((e) => `<li class="${esc(e.kind)}"><time>${new Date(e.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}</time>${members.length > 1 ? `<span class="who">${esc(name(e.memberId))}</span>` : ""}${esc(e.text)}</li>`).join("");
}
setInterval(() => { if (screen === "home") renderHome(true); }, 60000);
