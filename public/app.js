// Porchlight frontend. Vanilla JS; one SSE stream drives everything.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const COLORS = { ok: "#2e7d4f", watch: "#c27c0e", action: "#c0392b", unknown: "#8a8478", low: "#2e7d4f", moderate: "#c27c0e", high: "#c0392b",
  yes: "#2e7d4f", no: "#c0392b", caution: "#c27c0e" };
const LABEL = { power: "Power", roads: "Roads", weather: "Weather alerts", help: "Help nearby",
  ok: "OK", watch: "Watch", action: "Act now", unknown: "No info", unverified: "unverified", yes: "Yes", no: "No", caution: "Caution",
  low: "Low risk", moderate: "Moderate risk", high: "High risk" };
const ICON = { power: "⚡", roads: "🚧", weather: "🌧", help: "✚" };
const RING = { ok: "✓", watch: "!", action: "!!", unknown: "?" };
const KIND = { outage: "⚡", road_closure: "🚧", flooding: "🌊", tree_down: "🌲", other: "⚠️" };
const MATCH = { exact: ["✓", "Exact quote found in source"], fuzzy: ["≈", "Close match in source text"], none: ["!", "Quote NOT found in source text"] };
const LANGS = ["English", "Spanish", "Vietnamese", "Korean", "Russian", "Tagalog", "Somali", "Amharic", "Ukrainian"];

let members = [];
let presets = [];
let selected = null;   // member id or "region"
let view = "live";     // "live" or ISO as-of time
let tab = "details";
let focusSec = null;
let lastSig = "";
let map = null;
const trace = [];
const checked = JSON.parse(localStorageGet("pl-checked") || "{}");

function localStorageGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localStorageSet(k, v) { try { localStorage.setItem(k, v); } catch {} }

// ---- helpers ------------------------------------------------------------------
const ago = (iso) => {
  if (!iso) return "never";
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
};
const host = (u) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return u; } };
const fmtDate = (d) => (d && !isNaN(Date.parse(d)) ? new Date(d).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const fmtAsOf = (iso) => new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const quoteLink = (url, quote) => {
  const words = String(quote || "").replace(/[“”"]/g, "").trim().split(/\s+/);
  if (!url || words.length < 4) return url;
  const start = words.slice(0, 5).join(" "), end = words.length > 9 ? words.slice(-3).join(" ") : "";
  return `${url.split("#")[0]}#:~:text=${encodeURIComponent(start)}${end ? "," + encodeURIComponent(end) : ""}`;
};
function toast(html, ms = 5000) {
  const t = $("#toast");
  t.innerHTML = html;
  t.classList.remove("hidden");
  clearTimeout(toast.h);
  toast.h = setTimeout(() => t.classList.add("hidden"), ms);
}
async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || r.statusText);
  return d;
}
const cardFor = (m, v = view) => (v === "live" ? m.card : m.snapshots?.[v]?.card);
const evAttr = (x) => `data-ev="${esc(JSON.stringify({ source: x.source, quote: x.quote, match: x.match, title: x.title, published: x.published }))}"`;
const claimHTML = (x) => `<span class="claim ${esc(x.match)}" ${evAttr(x)}>${esc(x.text)}</span><span class="mk ${esc(x.match)}">${MATCH[x.match]?.[0] || "!"}</span>`;
const pill = (k) => `<span class="pill" style="background:${COLORS[k] || COLORS.unknown}">${LABEL[k] || esc(k)}</span>`;
const langOpts = () => LANGS.map((l) => `<option>${l}</option>`).join("");
$("#h-lang").innerHTML = langOpts();
$("#f-lang").innerHTML = langOpts();

// ---- config + time bar ----------------------------------------------------------
api("/api/config").then((c) => {
  presets = c.presets || [];
  $("#mode").textContent = c.mode === "replay" ? "Offline data" : "Live";
  $("#mode").classList.toggle("live", c.mode !== "replay");
  $("#tick").title += ` (every ${c.monitor_minutes} min)`;
  if (c.missing.length) {
    $("#banner").textContent = `Add ${c.missing.join(" and ")} to .env and restart the server.`;
    $("#banner").classList.remove("hidden");
  }
  renderTimebar();
});

function renderTimebar() {
  if (!members.length) { $("#timebar").innerHTML = ""; return; }
  const chip = (v, label, sub) => `<button class="tchip ${view === v ? "on" : ""}" data-v="${esc(v)}"><b>${esc(label)}</b><small>${esc(sub)}</small></button>`;
  $("#timebar").innerHTML = `<span class="tb-label">Storm replay</span>` +
    presets.map((p) => chip(p.asOf, p.label, p.sub)).join(`<span class="tb-line"></span>`) +
    `<span class="tb-line"></span>` + chip("live", "Now", "live") +
    `<button id="play" class="play" title="Re-run the agent for everyone at each moment of the Dec 8–11 storm, using only what was published by then">▶ Play the storm</button>`;
  document.querySelectorAll(".tchip").forEach((b) => (b.onclick = () => setView(b.dataset.v)));
  $("#play").onclick = async () => {
    await api("/api/replay", { method: "POST", body: "{}" });
    toast("<b>Storm replay</b> re-running the agent at each moment of the storm…", 6000);
    setView(presets[0]?.asOf || "live");
  };
}
function setView(v) {
  view = v;
  if (v !== "live" && (tab === "ask" || tab === "prep")) tab = "details";
  renderTimebar(); renderMembers(); render(true);
}

// ---- stream -------------------------------------------------------------------
function connect() {
  const es = new EventSource("/api/stream");
  es.addEventListener("members", (e) => {
    const had = members.length;
    members = JSON.parse(e.data);
    if (!selected && members.length) selected = members[0].id;
    if (selected && selected !== "region" && !members.find((m) => m.id === selected)) selected = members[0]?.id || null;
    if (!had && members.length) renderTimebar();
    renderMembers();
    render();
    renderPill();
  });
  es.addEventListener("recent", (e) => {
    trace.length = 0;
    trace.push(...JSON.parse(e.data).reverse());
    renderTrace();
  });
  es.addEventListener("step", (e) => {
    const ev = JSON.parse(e.data);
    trace.unshift(ev);
    if (trace.length > 300) trace.pop();
    renderTrace();
    renderPill(ev);
    if (ev.kind === "done" && ev.changed) {
      const m = members.find((x) => x.id === ev.memberId);
      notify(`${m?.name || "Family"}: something changed`, "Open Porchlight to see what's new.");
    }
    if (ev.kind === "start" && /^Storm Replay/.test(ev.text) && view !== "live") {
      const p = presets.find((x) => ev.text.includes(fmtAsOf(x.asOf)));
      if (p && view !== p.asOf) setView(p.asOf);
    }
  });
  es.onerror = () => { es.close(); setTimeout(connect, 2000); };
}
connect();

// ---- rail ---------------------------------------------------------------------
function renderMembers() {
  $("#hero").classList.toggle("hidden", members.length > 0);
  $("#app").classList.toggle("hidden", members.length === 0);
  const dots = (m) => [...presets.map((p) => p.asOf), "live"].map((v) => {
    const c = cardFor(m, v);
    return `<i title="${v === "live" ? "Now" : esc(fmtAsOf(v))}" class="${v === view ? "cur" : ""}" style="background:${c ? COLORS[c.overall] : "#ddd5c6"}"></i>`;
  }).join("");
  $("#members").innerHTML = members.map((m) => {
    const c = cardFor(m);
    const busy = m.running || m.asking || m.prepping;
    return `<div class="m ${m.id === selected ? "sel" : ""}" data-id="${m.id}">
      <span class="dot ${busy ? "running" : ""}" style="background:${COLORS[c?.overall] || COLORS.unknown}"></span>
      <div><b>${esc(m.name)}</b><small>${esc(m.address)}</small>
      <small>${busy ? "agent working…" : "checked " + ago(m.last_checked)}</small><span class="spark">${dots(m)}</span></div></div>`;
  }).join("") +
    (members.length > 1 || selected === "region" ? `<div class="m ${selected === "region" ? "sel" : ""}" data-id="region"><span class="dot" style="background:#3a3128"></span>
      <div><b>Region map</b><small>Everyone + incidents</small></div></div>` : "");
  document.querySelectorAll("#rail .m").forEach((el) => (el.onclick = () => { selected = el.dataset.id; renderMembers(); render(true); }));
}

async function addMember(name, address, lang) {
  const m = await api("/api/members", { method: "POST", body: JSON.stringify({ name, address, lang }) });
  selected = m.id; view = "live"; tab = "details";
  renderTimebar();
  return m;
}
$("#hero-form").onsubmit = async (e) => {
  e.preventDefault();
  try { await addMember($("#h-name").value.trim(), $("#h-addr").value.trim(), $("#h-lang").value); }
  catch (err) { toast(esc(err.message)); }
};
document.querySelectorAll(".examples a").forEach((a) => (a.onclick = () => { $("#h-addr").value = a.dataset.a; $("#h-name").focus(); }));
$("#add-open").onclick = () => { $("#add").classList.remove("hidden"); $("#add-open").classList.add("hidden"); $("#f-name").focus(); };
$("#add-cancel").onclick = () => { $("#add").classList.add("hidden"); $("#add-open").classList.remove("hidden"); };
$("#add").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await addMember($("#f-name").value.trim(), $("#f-addr").value.trim(), $("#f-lang").value);
    $("#f-name").value = ""; $("#f-addr").value = "";
    $("#add-cancel").click();
  } catch (err) { toast(esc(err.message)); }
};
$("#tick").onclick = async () => { await api("/api/monitor/tick", { method: "POST" }); toast("<b>Monitor</b> re-running saved searches for everyone…"); };
$("#notify").onclick = async () => {
  if (!("Notification" in window)) return toast("This browser doesn't support notifications");
  const p = await Notification.requestPermission();
  $("#notify").textContent = p === "granted" ? "Alerts on" : "Alerts blocked";
};
function notify(title, body) {
  toast(`<b>${esc(title)}</b> ${esc(body)}`, 8000);
  try { if (Notification.permission === "granted") new Notification(title, { body }); } catch {}
}

// ---- evidence popover -------------------------------------------------------------
const pop = document.createElement("div");
pop.id = "pop"; pop.className = "hidden";
document.body.appendChild(pop);
document.addEventListener("mouseover", (e) => {
  const el = e.target.closest("[data-ev]");
  if (!el) return pop.classList.add("hidden");
  const ev = JSON.parse(el.dataset.ev);
  const [sym, label] = MATCH[ev.match] || MATCH.none;
  pop.innerHTML = `<div class="pm ${esc(ev.match)}">${sym} ${esc(label)}</div><blockquote>“${esc(ev.quote)}”</blockquote>
    <div class="ps">${esc(host(ev.source || ""))}${ev.published ? " · " + esc(fmtDate(ev.published)) : ""}</div>
    ${ev.source ? `<div class="ph">Click to open the source with this quote highlighted</div>` : ""}`;
  const r = el.getBoundingClientRect();
  pop.style.left = Math.min(window.innerWidth - 380, Math.max(10, r.left)) + "px";
  pop.style.top = (r.bottom + 260 > window.innerHeight ? r.top - 10 - 170 : r.bottom + 8) + "px";
  pop.classList.remove("hidden");
});
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-ev]");
  if (!el) return;
  const ev = JSON.parse(el.dataset.ev);
  if (ev.source) window.open(quoteLink(ev.source, ev.quote), "_blank", "noopener");
});

// ---- main render -------------------------------------------------------------------
function render(force) {
  if (!members.length) return;
  if (selected === "region") return renderRegion(force);
  const m = members.find((x) => x.id === selected);
  if (!m) return;
  const c = cardFor(m);
  const sig = JSON.stringify([view, tab, m.id, m.running, m.asking, m.prepping, m.last_checked, c?.as_of, m.asks?.[0]?.at, m.prep?.at,
    c?.help_locations?.map((h) => h.lat), c?.incidents?.map((h) => h.lat), m.history?.length, Object.keys(m.snapshots || {}).length]);
  if (!force && sig === lastSig) return;
  lastSig = sig;
  // keep focus/typing in the ask box across re-renders
  const ae = document.activeElement, keepId = ae?.id, keepVal = ae?.value, keepSel = ae?.selectionStart;
  if (map) { map.remove(); map = null; }

  if (!c) {
    $("#main").innerHTML = view === "live"
      ? `<div class="cta"><div class="lamp big"></div><h3>Checking on ${esc(m.name)}…</h3><p>The agent is searching live sources. About 20–40 seconds.<br><a href="#" id="see-agent">Watch it work →</a></p></div>`
      : `<div class="cta"><h3>${esc(m.name)} on ${esc(fmtAsOf(view))}</h3>
         <p>${m.running ? "Replaying this moment now…" : "Not replayed yet. The agent will search only what was published before this moment."}</p>
         ${m.running ? "" : `<button id="b-rep">Replay this moment</button>`}</div>`;
    $("#b-rep")?.addEventListener("click", () => api("/api/replay", { method: "POST", body: JSON.stringify({ as_of: view }) }));
    $("#see-agent")?.addEventListener("click", (e) => { e.preventDefault(); openDrawer(); });
    return;
  }
  const g = c.grounding || {}, grounded = (g.exact || 0) + (g.fuzzy || 0);
  const tileHTML = (k) => {
    const s = c.sections?.[k] || { status: "unknown", claims: [] };
    const line = s.claims?.[0]?.text || s.gap || s.summary || "Nothing found.";
    return `<div class="tile ${focusSec === k && tab === "details" ? "on" : ""}" data-sec="${k}" style="border-top-color:${COLORS[s.status] || COLORS.unknown}">
      <h4><span>${ICON[k]} ${LABEL[k]}</span>${pill(s.status)}</h4><p>${esc(line)}</p></div>`;
  };
  const nInc = (c.incidents || []).length + (c.help_locations || []).length;
  const tabs = [["details", "Details"], ["map", "Map", nInc], ...(view === "live" ? [["prep", "Prep 24h"], ["ask", "Ask", m.asks?.length]] : []), ["history", "History"]];
  $("#main").innerHTML = `
    ${view !== "live" ? `<div><span class="replay-tag">⏪ Storm replay · as it would have looked on ${esc(fmtAsOf(view))}</span></div>` : ""}
    <div class="status">
      <div class="ring" style="background:${COLORS[c.overall] || COLORS.unknown}">${RING[c.overall] || "?"}</div>
      <div class="status-text">
        <div class="headline">${esc(c.headline)}</div>
        <div class="meta"><span>${esc(m.name)} · ${esc(m.address)} · ${view === "live" ? "checked " + esc(ago(m.last_checked)) : "as of " + esc(fmtAsOf(view))}</span>
          <span class="badge" title="Each sentence carries a verbatim quote string-matched against what Tavily returned">✓ ${grounded}/${g.claims || 0} sentences quote-verified</span>
          ${g.unmatched ? `<span class="badge warn" title="Quote not found in the source">${g.unmatched} flagged</span>` : ""}
          ${g.removed ? `<span class="badge bad" title="Cited a page the agent never fetched">${g.removed} removed</span>` : ""}</div>
      </div>
      <div class="status-actions">
        ${view === "live"
          ? `<button id="b-check" ${m.running ? "disabled" : ""}>${m.running ? "Checking…" : "Check now"}</button>`
          : `<button id="b-rep2" ${m.running ? "disabled" : ""}>Replay again</button>`}
        <button class="ghost" id="b-copy" title="Copy a plain-text summary to send by text">Copy</button>
      </div>
    </div>
    ${c.changes?.length ? `<div class="changes" title="${esc(c.changes.join(" · "))}">🔔 <b>Changed:</b> ${esc(c.changes.join(" · "))}</div>` : ""}
    <div class="tiles">${["power", "roads", "weather", "help"].map(tileHTML).join("")}</div>
    <div class="tabs">${tabs.map(([k, l, n]) => `<button class="tab ${tab === k ? "on" : ""}" data-tab="${k}">${l}${n ? `<span class="n">${n}</span>` : ""}</button>`).join("")}</div>
    <div class="panel" id="panel"></div>`;

  $("#b-check")?.addEventListener("click", () => api(`/api/members/${m.id}/check`, { method: "POST" }));
  $("#b-rep2")?.addEventListener("click", () => api("/api/replay", { method: "POST", body: JSON.stringify({ as_of: view }) }));
  $("#b-copy").onclick = () => copyMsg(m, c);
  document.querySelectorAll(".tab").forEach((b) => (b.onclick = () => { tab = b.dataset.tab; render(true); }));
  document.querySelectorAll(".tile").forEach((t) => (t.onclick = () => { tab = "details"; focusSec = t.dataset.sec; render(true); }));

  const P = $("#panel");
  if (tab === "details") renderDetails(P, m, c);
  else if (tab === "map") renderMapTab(P, m, c);
  else if (tab === "prep") renderPrep(P, m);
  else if (tab === "ask") renderAsk(P, m);
  else renderHistory(P, m);

  if (keepId && document.getElementById(keepId) && keepVal != null) {
    const el = document.getElementById(keepId);
    el.value = keepVal; el.focus();
    try { el.setSelectionRange(keepSel, keepSel); } catch {}
  }
}

function renderDetails(P, m, c) {
  const sec = (k) => {
    const s = c.sections?.[k] || { status: "unknown", claims: [] };
    const srcs = (x) => `<a class="src" href="${esc(quoteLink(x.source, x.quote))}" target="_blank" rel="noopener">${esc(host(x.source))}${x.published ? " · " + esc(fmtDate(x.published)) : ""}</a>`;
    return `<div class="sec" id="sec-${k}" style="border-left-color:${COLORS[s.status] || COLORS.unknown}">
      <h4><span>${ICON[k]} ${LABEL[k]}</span><span>${s.unverified ? `<span class="pill warn">${LABEL.unverified}</span> ` : ""}${pill(s.status)}</span></h4>
      ${s.claims?.length ? `<ul>${s.claims.map((x) => `<li>${claimHTML(x)} ${srcs(x)}</li>`).join("")}</ul>` : `<div class="gap">${esc(s.gap || s.summary || "Nothing found.")}</div>`}
    </div>`;
  };
  P.innerHTML = `<div class="details">
    <div>${["power", "roads", "weather", "help"].map(sec).join("")}
      <div class="legend">Hover a sentence to see its quote · click to open the source with the quote highlighted · ✓ exact quote · ≈ close match · ! not found</div></div>
    <div class="side">
      ${c.coverage_note ? `<div class="coverage">ℹ️ ${esc(c.coverage_note)}</div>` : ""}
      ${c.actions?.length ? `<h5>What to do now</h5><ul>${c.actions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>` : ""}
      ${c.contacts?.length ? `<h5>Phone numbers</h5><div class="contacts">${c.contacts.map((x) => `<a href="tel:${esc(x.number.replace(/[^0-9]/g, ""))}">${esc(x.en)}<b>${esc(x.number)}</b></a>`).join("")}</div>` : ""}
      ${view === "live" ? `<h5 style="margin-top:18px">Remove</h5><button class="ghost" id="b-del">Remove ${esc(m.name)}</button>` : ""}
    </div></div>`;
  $("#b-del")?.addEventListener("click", (e) => {
    if (e.target.dataset.armed) return api(`/api/members/${m.id}`, { method: "DELETE" });
    e.target.dataset.armed = 1; e.target.textContent = "Click again to confirm";
  });
  if (focusSec) {
    const el = document.getElementById("sec-" + focusSec);
    if (el) { el.scrollIntoView({ block: "start" }); el.classList.add("flash"); }
    focusSec = null;
  }
}

function placeList(c, who) {
  const help = (c?.help_locations || []).map((h) => `<div class="li"><span class="ic">🏠</span><div><b>${esc(h.name)}</b><small>${esc(h.address)}${h.hours ? " · " + esc(h.hours) : ""}${h.km != null ? ` · ${h.km} km` : ""}</small>
      <small><span class="claim ${esc(h.match)}" ${evAttr(h)}>${esc(host(h.source))}</span><span class="mk ${esc(h.match)}">${MATCH[h.match]?.[0]}</span></small></div></div>`);
  const inc = (c?.incidents || []).map((i) => `<div class="li"><span class="ic">${KIND[i.kind] || "⚠️"}</span><div><b>${esc(i.label)}</b><small>${esc(i.location)}${i.km != null ? ` · ${i.km} km` : ""}${who ? " · near " + esc(who) : ""}</small>
      <small><span class="claim ${esc(i.match)}" ${evAttr(i)}>${esc(host(i.source))}</span><span class="mk ${esc(i.match)}">${MATCH[i.match]?.[0]}</span></small></div></div>`);
  return [...help, ...inc];
}

function renderMapTab(P, m, c) {
  const items = placeList(c);
  P.innerHTML = `<div class="mapwrap"><div><div id="map" class="mapbox"></div>
    <div class="legend">🏠 home · ⚡ outage · 🚧 road closure · 🌲 tree down · 🌊 flooding · ✚ shelter</div></div>
    <div class="list">${items.join("") || `<div class="empty-note">No shelters or located incidents in the sources${view === "live" ? " right now. Try Storm replay → Thu Dec 10, noon." : "."}</div>`}</div></div>`;
  if (window.L && m.coords) drawMap("map", [{ m, c }], 12);
}

function renderPrep(P, m) {
  const p = m.prep;
  if (m.prepping) { P.innerHTML = `<div class="thinking">Reading the National Weather Service forecast for ${esc(m.name)}'s exact location…</div>`; return; }
  if (!p) {
    P.innerHTML = `<div class="cta"><h3>Get ahead of the next 24 hours</h3><p>Pulls the official NWS forecast for ${esc(m.address)} and turns it into a prep checklist. Every item quotes the forecast.</p>
      <button id="b-prep">Make a prep plan</button></div>`;
    $("#b-prep").onclick = () => api(`/api/members/${m.id}/prep`, { method: "POST" });
    return;
  }
  const pl = p.plan, key = (i) => `${m.id}|${p.at}|${i}`;
  const ev = (x) => `data-ev="${esc(JSON.stringify({ source: p.source, quote: x.quote, match: x.match, title: "NWS forecast" }))}"`;
  P.innerHTML = `
    <div class="prep-head">${pill(pl.risk)}<b style="font-size:17px">${esc(pl.headline)}</b>
      <span class="badge" style="margin-left:auto">✓ ${p.grounding.ok}/${p.grounding.total} items quote the NWS forecast</span>
      <button class="ghost" id="b-prep">Refresh</button></div>
    <div class="fc">${p.forecast.map((f) => `<div><b>${esc(f.name)}</b><span class="big">${esc(f.temp)}</span> ${esc(f.short)}<br><small>💨 ${esc(f.wind)}${f.pop != null ? ` · 💧 ${f.pop}%` : ""}</small></div>`).join("")}</div>
    ${p.peaks ? `<div class="peaks"><span>Next 24h peak gust: <b>${p.peaks.max_gust_mph} mph</b></span><span>Max chance of rain: <b>${p.peaks.max_pop}%</b></span><span>Low: <b>${p.peaks.min_temp_f}°F</b></span>${(p.alerts || []).map((a) => `<span style="background:#fbe4e1">⚠️ ${esc(a)}</span>`).join("")}</div>` : ""}
    <div class="two">
      <div><h5>What to expect</h5><div class="tl">${pl.timeline.map((t) => `<div><b>${esc(t.when)}</b><span class="claim ${esc(t.match)}" ${ev(t)}>${esc(t.what)}</span><span class="mk ${esc(t.match)}">${MATCH[t.match]?.[0]}</span></div>`).join("")}</div></div>
      <div><h5>Before it hits</h5>${pl.checklist.map((x, i) => `<label class="ck ${checked[key(i)] ? "done" : ""}"><input type="checkbox" data-k="${esc(key(i))}" ${checked[key(i)] ? "checked" : ""}>
        <div><span>${esc(x.item)}</span><small><span class="claim ${esc(x.match)}" ${ev(x)}>${esc(x.why)}</span><span class="mk ${esc(x.match)}">${MATCH[x.match]?.[0]}</span></small></div></label>`).join("")}</div>
    </div>
    <div class="legend">Source: National Weather Service ${esc(p.office || "")} forecast · generated ${esc(ago(p.at))}</div>`;
  $("#b-prep").onclick = () => api(`/api/members/${m.id}/prep`, { method: "POST" });
  P.querySelectorAll("input[type=checkbox]").forEach((cb) => (cb.onchange = () => {
    checked[cb.dataset.k] = cb.checked;
    localStorageSet("pl-checked", JSON.stringify(checked));
    cb.closest("label").classList.toggle("done", cb.checked);
  }));
}

function renderAsk(P, m) {
  const qs = [`Is it safe for ${m.name} to drive to Bellevue tonight?`, `Is a warming center open near ${m.name} tonight?`, `When will power be fully restored near ${m.name}?`, `Are buses running near ${m.name}'s place?`];
  const ans = (a) => `<div class="ans"><div class="q">You asked: ${esc(a.question)} · ${esc(ago(a.at))} · ✓ ${(a.grounding?.exact || 0) + (a.grounding?.fuzzy || 0)}/${a.grounding?.claims || 0} quote-verified</div>
    <div class="a">${pill(a.verdict)}<span>${esc(a.short_answer)}</span></div>
    ${a.claims?.length ? `<ul>${a.claims.map((x) => `<li>${claimHTML(x)} <a class="src" href="${esc(quoteLink(x.source, x.quote))}" target="_blank">${esc(host(x.source))}</a></li>`).join("")}</ul>` : ""}
    ${a.gap ? `<div class="gap" style="margin-top:6px">${esc(a.gap)}</div>` : ""}
    ${a.actions?.length ? `<ul>${a.actions.map((x) => `<li>👉 ${esc(x)}</li>`).join("")}</ul>` : ""}</div>`;
  const last = trace.find((e) => e.memberId === m.id);
  P.innerHTML = `<form class="askbox" id="askf"><input id="askq" placeholder="Ask anything about ${esc(m.name)}'s situation…" autocomplete="off"><button ${m.asking ? "disabled" : ""}>${m.asking ? "Searching…" : "Ask"}</button></form>
    <div class="qchips">${qs.map((q) => `<button type="button" data-q="${esc(q)}">${esc(q)}</button>`).join("")}</div>
    ${m.asking ? `<div class="thinking">🔎 The agent is searching… ${last ? esc(last.text) : ""}</div>` : ""}
    ${(m.asks || []).map(ans).join("") || (m.asking ? "" : `<div class="empty-note">Answers are researched live with Tavily, and every sentence is backed by a quote.</div>`)}`;
  const send = (q) => q && api(`/api/members/${m.id}/ask`, { method: "POST", body: JSON.stringify({ question: q }) }).then(() => { $("#askq") && ($("#askq").value = ""); }).catch((e) => toast(esc(e.message)));
  $("#askf").onsubmit = (e) => { e.preventDefault(); send($("#askq").value.trim()); };
  P.querySelectorAll("[data-q]").forEach((b) => (b.onclick = () => send(b.dataset.q)));
}

function renderHistory(P, m) {
  const snaps = [...presets.map((p) => [p.asOf, p.label + " · " + p.sub]), ["live", "Now"]].map(([v, label]) => {
    const c = cardFor(m, v);
    return `<li data-v="${esc(v)}"><span class="dot" style="background:${c ? COLORS[c.overall] : "#ddd5c6"}"></span><div><b>${esc(label)}</b><br><small>${c ? esc(c.headline) : "not run yet"}</small></div></li>`;
  }).join("");
  P.innerHTML = `<div class="two"><div><h5>Storm timeline</h5><ul class="hist">${snaps}</ul>
      <button class="ghost" id="b-play2" style="margin-top:10px">▶ Play the storm</button></div>
    <div><h5>Monitor change log</h5>${m.history?.length ? `<ul class="hist">${m.history.map((h) => `<li><div><b>${esc(ago(h.at))}</b> <small>(${esc(h.reason)})</small><br>${h.changes.map(esc).join(" · ")}</div></li>`).join("")}</ul>`
      : `<div class="empty-note">No changes detected yet. The monitor re-runs the agent's saved searches and only wakes Claude when something new appears.</div>`}
      <button class="ghost" id="b-mon" ${m.running ? "disabled" : ""}>Run monitor now</button></div></div>`;
  P.querySelectorAll(".hist li[data-v]").forEach((li) => (li.onclick = () => { tab = "details"; setView(li.dataset.v); }));
  $("#b-play2").onclick = () => $("#play")?.click();
  $("#b-mon").onclick = () => { api(`/api/members/${m.id}/monitor`, { method: "POST" }); toast("<b>Monitor</b> re-running saved searches…"); };
}

// ---- maps ----------------------------------------------------------------------
const emojiIcon = (ch, cls = "") => L.divIcon({ className: "emo " + cls, html: `<span>${ch}</span>`, iconSize: [26, 26], iconAnchor: [13, 13] });
function drawMap(id, list, zoom) {
  const first = list.find((x) => x.m.coords);
  if (!first) return;
  map = L.map(id, { scrollWheelZoom: false }).setView([first.m.coords.lat, first.m.coords.lon], zoom);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
  const pts = [];
  for (const { m, c } of list) {
    if (!m.coords) continue;
    pts.push([m.coords.lat, m.coords.lon]);
    L.circleMarker([m.coords.lat, m.coords.lon], { radius: 13, color: "#fff", weight: 3, fillColor: COLORS[c?.overall] || COLORS.unknown, fillOpacity: 1 })
      .addTo(map).bindTooltip(`🏠 ${esc(m.name)}`, { permanent: true, direction: "top", offset: [0, -12] })
      .bindPopup(`<b>${esc(m.name)}</b><br>${esc(c?.headline || "Not checked")}`);
    for (const h of c?.help_locations || []) {
      if (h.lat == null) continue;
      pts.push([h.lat, h.lon]);
      L.marker([h.lat, h.lon], { icon: emojiIcon("✚", "help") }).addTo(map).bindPopup(`<b>${esc(h.name)}</b><br>${esc(h.address)}<br>${esc(h.hours || "")}<br><i>“${esc(h.quote)}”</i>`);
    }
    for (const i of c?.incidents || []) {
      if (i.lat == null) continue;
      pts.push([i.lat, i.lon]);
      L.marker([i.lat, i.lon], { icon: emojiIcon(KIND[i.kind] || "⚠️") }).addTo(map)
        .bindPopup(`<b>${esc(i.label)}</b><br>${esc(i.location)}<br><i>“${esc(i.quote)}”</i><br><a href="${esc(quoteLink(i.source, i.quote))}" target="_blank">${esc(host(i.source))}</a>`);
    }
  }
  if (pts.length > 1) map.fitBounds(pts, { padding: [40, 40], maxZoom: 13 });
  setTimeout(() => map && map.invalidateSize(), 50);
}

function renderRegion(force) {
  const sig = JSON.stringify([view, members.map((m) => [m.id, cardFor(m)?.as_of, cardFor(m)?.incidents?.map((i) => i.lat), cardFor(m)?.overall])]);
  if (!force && sig === lastSig) return;
  lastSig = sig;
  if (map) { map.remove(); map = null; }
  const list = members.map((m) => ({ m, c: cardFor(m) }));
  const counts = {};
  list.forEach(({ c }) => (counts[c?.overall || "unknown"] = (counts[c?.overall || "unknown"] || 0) + 1));
  const items = list.flatMap(({ m, c }) => placeList(c, m.name));
  $("#main").innerHTML = `
    ${view !== "live" ? `<div><span class="replay-tag">⏪ Storm replay · ${esc(fmtAsOf(view))}</span></div>` : ""}
    <div class="region-head"><div class="headline">Region map</div>
      <div class="meta">${Object.entries(counts).map(([k, n]) => `${pill(k)} ×${n}`).join(" ")} · ${items.length} places & incidents</div></div>
    <div class="panel"><div class="mapwrap"><div><div id="rmap" class="mapbox" style="height:100%"></div>
      <div class="legend">🏠 family home (color = status) · ⚡ outage · 🚧 road closure · 🌲 tree down · 🌊 flooding · ✚ shelter</div></div>
      <div class="list">${items.join("") || `<div class="empty-note">No located incidents${view === "live" ? " right now. Try Storm replay → Thu Dec 10, noon." : " at this moment."}</div>`}</div></div></div>`;
  if (window.L) drawMap("rmap", list, 10);
}

function copyMsg(m, c) {
  const lines = [`${m.name} · ${m.address}`, c.headline, ""];
  for (const k of ["power", "roads", "weather", "help"]) if (c.sections?.[k]?.summary) lines.push(`${LABEL[k]}: ${c.sections[k].summary}`);
  if (c.actions?.length) lines.push("", "What to do:", ...c.actions.map((a) => "• " + a));
  if (c.contacts?.length) lines.push("", ...c.contacts.map((x) => `${x.en}: ${x.number}`));
  const text = lines.join("\n");
  navigator.clipboard?.writeText(text).then(() => toast("<b>Copied.</b> Paste it into a text or WhatsApp."), () => prompt("Copy:", text));
}

// ---- agent pill + drawer -----------------------------------------------------------
function openDrawer() { $("#drawer").classList.remove("hidden"); }
$("#agent-pill").onclick = () => $("#drawer").classList.toggle("hidden");
$("#dr-close").onclick = () => $("#drawer").classList.add("hidden");
function renderPill(ev) {
  const busy = members.some((m) => m.running || m.asking || m.prepping);
  const p = $("#agent-pill");
  p.classList.toggle("hidden", !members.length);
  p.classList.toggle("busy", busy);
  const latest = ev || trace[0];
  const name = latest ? members.find((m) => m.id === latest.memberId)?.name : "";
  $("#pill-text").textContent = busy && latest ? `${name ? name + ": " : ""}${latest.text}` : "Agent log";
}
function renderTrace() {
  const name = (id) => members.find((m) => m.id === id)?.name || "";
  $("#trace").innerHTML = trace.slice(0, 200).map((e) =>
    `<li class="${esc(e.kind)}"><time>${new Date(e.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}</time>` +
    `${members.length > 1 ? `<span class="who">${esc(name(e.memberId))}</span>` : ""}${esc(e.text)}</li>`).join("");
}
setInterval(renderMembers, 30000);
