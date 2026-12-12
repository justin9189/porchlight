// Claude tool-use agent: decides what to search/read, then submits a structured
// status card where every claim carries a verbatim quote. The server checks each
// quote against the text the tools actually returned (quote-level grounding).
// Supports "Storm Replay": run the whole check as of a past moment.
const tavily = require("./tavily");
const geo = require("./geo");

const MODEL = () => process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
const MAX_TURNS = 7;

const CONTACTS = {
  "911": { number: "911", en: "Emergency (life-threatening)" },
  pse: { number: "1-888-225-5773", en: "Puget Sound Energy outages" },
  scl: { number: "206-684-3000", en: "Seattle City Light outages" },
  snopud: { number: "425-783-1001", en: "Snohomish PUD outages" },
  "211": { number: "211", en: "WA 211: shelters, food, help" },
  "511": { number: "511", en: "WSDOT road conditions" },
};

const OFFICIAL_DOMAINS = [
  "pse.com", "seattle.gov", "kingcounty.gov", "wsdot.wa.gov", "weather.gov", "snopud.com",
  "piercecountywa.gov", "snohomishcountywa.gov", "mil.wa.gov",
  "mynorthwest.com", "king5.com", "komonews.com", "kiro7.com", "fox13seattle.com", "seattletimes.com",
];

const CLAIM = {
  type: "object",
  properties: {
    text: { type: "string", description: "One short sentence in the target language" },
    source: { type: "string", description: "URL exactly as returned by a tool" },
    quote: { type: "string", description: "5-25 words copied VERBATIM from that source's tool result text (original language). No paraphrase, no ellipses." },
  },
  required: ["text", "source", "quote"],
};

function tools(replay) {
  const t = [
    {
      name: "web_search",
      description:
        "Real-time web search via Tavily. Returns titles, URLs, publish dates and snippets. Use short specific queries with the neighborhood/city name. Set official_only=true to restrict to utilities, government and major local news." +
        (replay ? " REPLAY MODE: results are automatically limited to pages published before the replay time." : ""),
      input_schema: {
        type: "object",
        properties: {
          query: { type: "string" },
          official_only: { type: "boolean" },
          ...(replay ? {} : { time_range: { type: "string", enum: ["day", "week"] } }),
        },
        required: ["query"],
      },
    },
    {
      name: "official_weather_alerts",
      description: replay
        ? "National Weather Service alerts that were in effect at the home location at the replay time. Call once."
        : "Active National Weather Service alerts for the exact home location (official). Call once.",
      input_schema: { type: "object", properties: {} },
    },
    {
      name: "submit_status",
      description: "Submit the final status card. Call exactly once, at the end.",
      input_schema: {
        type: "object",
        properties: {
          overall: { type: "string", enum: ["ok", "watch", "action", "unknown"], description: "How worried a relative should be right now. action = serious conditions in her area now (widespread outages, closures, warnings): call her. watch = some risk or mixed signals. ok = positive evidence things are normal. unknown = nothing found." },
          headline: { type: "string", description: "MAX 12 words, target language. Lead with what matters for her, e.g. 'Major windstorm: 87,000 without power in her area'." },
          subline: { type: "string", description: "One short sentence of context, incl. what could not be confirmed for her street (target language)." },
          sections: {
            type: "object",
            properties: Object.fromEntries(
              ["power", "roads", "weather", "help"].map((k) => [
                k,
                {
                  type: "object",
                  properties: {
                    status: { type: "string", enum: ["ok", "watch", "action", "unknown"], description: "Reflects conditions in her area, not only her exact street" },
                    metric: { type: "string", description: "2-5 word key fact for a dashboard tile, target language, e.g. '87,000 out in PSE area', '228th Ave SE closed', 'Wind Advisory until 4 PM', '1 shelter open tonight', 'No reports found'" },
                    claims: { type: "array", items: CLAIM, maxItems: 3 },
                    gap: { type: "string", description: "If nothing was found, say so plainly (target language). Empty otherwise." },
                  },
                  required: ["status", "metric", "claims"],
                },
              ])
            ),
            required: ["power", "roads", "weather", "help"],
          },
          outage_customers: { type: ["integer", "null"], description: "Customers without power in her utility/area right now as stated in a source (largest relevant figure), else null" },
          outage_source: { type: "string", description: "URL for outage_customers, or empty" },
          incidents: {
            type: "array",
            maxItems: 10,
            description: "Specific located events found in sources (outage areas, closed roads, flooding, downed trees) anywhere in the region, so they can be mapped.",
            items: {
              type: "object",
              properties: {
                kind: { type: "string", enum: ["outage", "road_closure", "flooding", "tree_down", "other"] },
                label: { type: "string", description: "Short label, target language" },
                location: { type: "string", description: "Geocodable place: street + city, intersection + city, bridge name, or town. English." },
                source: { type: "string" },
                quote: { type: "string", description: "Verbatim 5-25 words from the source" },
              },
              required: ["kind", "label", "location", "source", "quote"],
            },
          },
          help_locations: {
            type: "array",
            description: "Open warming centers / shelters / charging spots found in sources, with a street address or a geocodable building name + city.",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                address: { type: "string" },
                kind: { type: "string", enum: ["warming_center", "shelter", "charging", "food", "other"] },
                hours: { type: "string" },
                source: { type: "string" },
                quote: { type: "string", description: "Verbatim 5-25 words from the source" },
              },
              required: ["name", "address", "kind", "source", "quote"],
            },
          },
          actions: { type: "array", items: { type: "string" }, maxItems: 4 },
          contact_ids: { type: "array", items: { type: "string", enum: Object.keys(CONTACTS) } },
          changes: { type: "array", items: { type: "string" }, description: "What materially changed vs the previous card. Empty if none." },
          coverage_note: { type: "string", description: "What you could NOT verify for this address (target language)" },
        },
        required: ["overall", "headline", "subline", "sections", "incidents", "help_locations", "actions", "contact_ids", "changes", "coverage_note"],
      },
    },
  ];
  if (!replay) {
    t.splice(1, 0, {
      name: "read_pages",
      description:
        "Read up to 4 pages (from search results) via Tavily Extract, returning only passages relevant to `focus`. Use to confirm specifics and to get exact quotes.",
      input_schema: {
        type: "object",
        properties: { urls: { type: "array", items: { type: "string" }, maxItems: 4 }, focus: { type: "string" } },
        required: ["urls", "focus"],
      },
    });
  }
  return t;
}

function systemPrompt(replay) {
  return `You are Porchlight, an agent that checks on a family member's home in the Seattle / Puget Sound area during storms, for a relative who may be far away.

Workflow:
1. Call official_weather_alerts once.
2. Search for power outages, road closures, and open warming centers/shelters near the address. Run independent searches in parallel (multiple tool calls in one turn). Include the neighborhood or city in each query.${replay ? "" : " Try official_only=true first for outages and roads."}
${replay ? "3." : "3. Use read_pages to confirm specifics and collect exact quotes.\n4."} Call submit_status. Aim to finish in ${replay ? "2-3" : "3-4"} turns.

Before each batch of tool calls, write ONE short English sentence saying what you are checking (shown live to the user).

Grounding rules (enforced by software, violations are deleted):
- Every claim needs a source URL from tool results and a quote copied VERBATIM (5-25 consecutive words) from that source's returned text. The server string-matches every quote; paraphrased quotes are marked unverified and claims citing unseen URLs are removed.
- Never invent outages, roads, places, times, or phone numbers.
- Ignore results about other states/regions and anything older than ~7 days before "now".
- Region-wide news is NOT proof this address is affected, but it DOES raise how worried a relative should be. If there are widespread outages, closures or warnings in her area right now, use "action" (overall and the section) and say in the claim/subline that her specific street could not be confirmed.
- Source quality: prefer official sources (utilities, .gov, NWS) and established news outlets. Use social media posts only when nothing else covers it, and then write "a social media post says...". Older than 3 days relative to "now" = say the date explicitly.
- If nothing is found for a topic: status "unknown", no claims, and explain in "gap". Never turn missing info into "ok". "ok" needs positive evidence (e.g. NWS shows no alerts for this point; power reported restored).
- Incidents: extract every specific located event you saw (even outside the neighborhood) so the regional map is useful.
- User-facing strings (headline, claim text, gap, labels, actions, hours, coverage_note, changes) must be in the target language, simple enough for an elderly reader, with "as of" times. Quotes stay verbatim in the source language.
- If a previous card is given, fill "changes" with what is materially different now.
- contact_ids: relevant utility for the area, 211, 911.
${replay ? `
STORM REPLAY MODE: "now" is a moment in the past. Write the card exactly as it would have read at that moment, using only information published before it. Do not mention that this is a replay. Do not use knowledge of what happened later.` : ""}
Preferred sources: ${OFFICIAL_DOMAINS.join(", ")}.`;
}

// ---- grounding helpers --------------------------------------------------------
function normUrl(u) {
  try {
    const x = new URL(u);
    x.hash = "";
    [...x.searchParams.keys()].filter((k) => k.startsWith("utm_") || k === "teaserSource").forEach((k) => x.searchParams.delete(k));
    return (x.host.replace(/^www\./, "") + x.pathname.replace(/\/$/, "") + x.search).toLowerCase();
  } catch {
    return String(u).toLowerCase();
  }
}
const normText = (s) => String(s || "").toLowerCase().normalize("NFKC").replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Returns "exact" | "fuzzy" | null. */
function matchQuote(quote, text) {
  const q = normText(quote), t = normText(text);
  if (!q || !t) return null;
  if (q.split(" ").length < 3) return null;
  if (t.includes(q)) return "exact";
  const words = q.split(" ").filter((w) => w.length > 2);
  if (words.length < 4) return null;
  const set = new Set(t.split(" "));
  return words.filter((w) => set.has(w)).length / words.length >= 0.85 ? "fuzzy" : null;
}

// ---- Claude call --------------------------------------------------------------
async function callClaude(body) {
  if (process.env.FAKE_LLM === "1") return require("./fake-llm").respond(body);
  const res = await fetch((process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com") + "/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(150000),
  });
  const text = await res.text();
  // Some models reject forced tool use. Fall back to auto + an explicit instruction.
  if (res.status === 400 && /tool_choice/.test(text) && body.tool_choice && body.tool_choice.type !== "auto") {
    const name = body.tool_choice.name;
    return callClaude({
      ...body,
      tool_choice: { type: "auto" },
      system: (body.system || "") + (name ? `\n\nYou MUST respond by calling the ${name} tool now. Do not answer in plain text.` : ""),
    });
  }
  if (!res.ok) throw new Error(`Claude ${res.status}: ${text.slice(0, 400)}`);
  return JSON.parse(text);
}

const pacificDate = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" }); // YYYY-MM-DD

/**
 * Run the agent for one family member.
 * asOf (ISO string, optional): Storm Replay. Everything is limited to what was published before it.
 */
async function runAgent({ member, previous, monitorDiff, emit = () => {}, maxAgeHours, asOf, question }) {
  const ask = !!question;
  const replay = !!asOf;
  const asOfMs = replay ? Date.parse(asOf) : Date.now();
  const seen = new Map(); // normUrl -> {url,title,published,text}
  const searches = [];
  let nws = null;
  const remember = (r) => {
    const k = normUrl(r.url);
    const prev = seen.get(k) || { text: "" };
    const add = [r.title, r.content].filter(Boolean).join("\n");
    seen.set(k, {
      url: prev.url || r.url,
      title: prev.title || r.title,
      published: prev.published || r.published || null,
      text: prev.text.includes(add) ? prev.text : prev.text + "\n" + add,
    });
  };

  const home = member.coords || (await geo.geocode(member.address));
  if (home) member.coords = home;

  async function runTool(name, input) {
    if (name === "web_search") {
      const params = { query: input.query, include_domains: input.official_only ? OFFICIAL_DOMAINS : undefined };
      if (replay) {
        params.start_date = pacificDate(asOfMs - 7 * 864e5);
        params.end_date = pacificDate(asOfMs + 864e5); // day-granular; exact cut below
        params.max_results = 10;
      } else {
        params.time_range = input.time_range || "week";
        params.maxAgeHours = maxAgeHours;
      }
      emit({ kind: "search", text: `${input.query}${input.official_only ? "  · official sources" : ""}` });
      let results = await tavily.search(params);
      if (replay) {
        const before = results.length;
        results = results.filter((r) => !r.published || Date.parse(r.published) <= asOfMs);
        if (before !== results.length) emit({ kind: "note", text: `Replay: hid ${before - results.length} result(s) published after the replay time` });
      }
      const { maxAgeHours: _m, max_results: _x, ...saved } = params;
      searches.push(saved);
      results.forEach(remember);
      if (!results.length) return "No results. Try a broader query or official_only=false.";
      return JSON.stringify(results);
    }
    if (name === "read_pages") {
      const urls = (input.urls || []).slice(0, 4);
      emit({ kind: "read", text: urls.map((u) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return u; } }).join(", ") });
      const pages = await tavily.extract({ urls, query: input.focus });
      pages.forEach((p) => { if (!p.error) remember({ url: p.url, content: p.content }); });
      return JSON.stringify(pages);
    }
    if (name === "official_weather_alerts") {
      if (!home) return "Home location could not be geocoded; NWS alerts unavailable. Rely on web_search.";
      emit({ kind: "alerts", text: `National Weather Service · ${home.lat.toFixed(3)}, ${home.lon.toFixed(3)}${replay ? " · as of replay time" : ""}` });
      nws = replay ? await geo.nwsAlertsAt(home.lat, home.lon, asOf) : await geo.nwsAlerts(home.lat, home.lon);
      const summary = nws.alerts.length
        ? nws.alerts.map((a) => `${a.event}: ${a.headline}`).join("\n")
        : `NWS reports no active alerts for this exact point${replay ? " at that time" : ""}.`;
      remember({ url: nws.url, title: "National Weather Service alerts", published: new Date(asOfMs).toISOString(), content: summary });
      return JSON.stringify({ source_url: nws.url, alerts: nws.alerts, text: summary });
    }
    return `Unknown tool ${name}`;
  }

  const context = {
    family_member: member.name,
    address: member.address,
    resolved_location: home ? home.label : "unknown",
    target_language: process.env.APP_LANG || "English",
    now: new Date(asOfMs).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "full", timeStyle: "short" }) + " Pacific",
    previous_card: previous ? slim(previous) : null,
    monitor_detected: monitorDiff || null,
  };
  if (ask) {
    context.question = question;
    context.current_card = member.card ? slim(member.card) : null;
  }
  const messages = [{ role: "user", content: ask
    ? `Answer this question from a family member, then call submit_answer.\nQUESTION: ${question}\n${JSON.stringify(context, null, 1)}`
    : `Check on this home and submit a status card.\n${JSON.stringify(context, null, 1)}` }];
  const FINAL = ask ? "submit_answer" : "submit_status";
  const T = ask ? [...tools(replay).filter((t) => t.name !== "submit_status"), ANSWER_TOOL] : tools(replay);
  const S = systemPrompt(replay) + (ask ? ASK_PROMPT : "");

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const last = turn === MAX_TURNS - 1;
    const resp = await callClaude({
      model: MODEL(),
      max_tokens: 6000,
      system: S,
      tools: T,
      tool_choice: last ? { type: "tool", name: FINAL } : { type: "auto" },
      messages,
    });
    messages.push({ role: "assistant", content: resp.content });
    for (const b of resp.content) if (b.type === "text" && b.text.trim()) emit({ kind: "note", text: b.text.trim() });

    const calls = resp.content.filter((b) => b.type === "tool_use");
    const submit = calls.find((c) => c.name === FINAL);
    if (submit) return ask ? finalizeAnswer(submit.input, { seen, emit, question }) : finalize(submit.input, { seen, searches, nws, home, emit, asOf });

    if (!calls.length) {
      messages.push({ role: "user", content: `Please call ${FINAL} now.` });
      continue;
    }
    const results = await Promise.all(
      calls.map(async (c) => {
        try {
          return { type: "tool_result", tool_use_id: c.id, content: await runTool(c.name, c.input || {}) };
        } catch (e) {
          emit({ kind: "error", text: `${c.name}: ${e.message.slice(0, 140)}` });
          return { type: "tool_result", tool_use_id: c.id, content: `Error: ${e.message}`, is_error: true };
        }
      })
    );
    messages.push({ role: "user", content: results });
  }
  throw new Error("Agent did not submit a status card");
}

const ANSWER_TOOL = {
  name: "submit_answer",
  description: "Submit the answer to the user's question. Call exactly once, at the end.",
  input_schema: {
    type: "object",
    properties: {
      verdict: { type: "string", enum: ["yes", "no", "caution", "unknown"], description: "Short verdict for a yes/no-style question; 'caution' when it depends; 'unknown' if sources can't say" },
      short_answer: { type: "string", description: "1-2 plain sentences in the target language" },
      claims: { type: "array", items: CLAIM, maxItems: 5 },
      gap: { type: "string", description: "What could not be confirmed (target language)" },
      actions: { type: "array", items: { type: "string" }, maxItems: 3 },
    },
    required: ["verdict", "short_answer", "claims", "gap", "actions"],
  },
};
const ASK_PROMPT = `

ASK MODE: The family member asked a specific question (in "question"). Search for exactly what it needs (routes, closures, conditions, places, timing). Finish in 2-3 turns with submit_answer. Same grounding rules: every claim needs a verbatim quote. If sources can't answer it, verdict "unknown" and say so; never guess about safety.`;

function finalizeAnswer(a, { seen, emit, question }) {
  const stats = { claims: 0, exact: 0, fuzzy: 0, unmatched: 0, removed: 0 };
  a.claims = (a.claims || []).map((item) => {
    const hit = seen.get(normUrl(item.source));
    if (!hit) { stats.removed++; return null; }
    const m = matchQuote(item.quote, hit.text) || "none";
    stats.claims++; stats[m === "none" ? "unmatched" : m]++;
    return { ...item, source: hit.url, title: hit.title, published: hit.published, match: m, kind: srcKind(hit.url) };
  }).filter(Boolean);
  a.question = question;
  a.at = new Date().toISOString();
  a.grounding = stats;
  emit({ kind: "verify", text: `Answer grounding: ${stats.exact + stats.fuzzy}/${stats.claims} claims matched a verbatim quote${stats.removed ? `, ${stats.removed} removed` : ""}` });
  return { answer: a };
}

// Previous card without bulky grounding data, for the "what changed" comparison.
function slim(card) {
  return {
    overall: card.overall,
    headline: card.headline,
    sections: Object.fromEntries(Object.entries(card.sections || {}).map(([k, s]) => [k, { status: s.status, summary: s.summary }])),
  };
}

// Source credibility class, shown next to every citation.
function srcKind(u) {
  let h = "";
  try { h = new URL(u).host.replace(/^www\./, "").toLowerCase(); } catch {}
  if (/(\.gov$|\.gov\.|pse\.com$|snopud\.com$|seattle\.gov|wa\.gov|weather\.gov|noaa\.gov|tpu\.org|pud)/.test(h)) return "official";
  if (/(facebook|instagram|twitter|x\.com|tiktok|youtube|reddit|nextdoor|threads\.net|linkedin)/.test(h)) return "social";
  if (/(mynorthwest|king5|komonews|kiro7|fox13seattle|seattletimes|kuow|cascadepbs|kingcounty|q13|heraldnet|thenewstribune|bellinghamherald|peninsuladailynews|apnews|reuters|nytimes|washingtonpost|axios|geekwire|publicola|thestranger|capitolhillseattle|westseattleblog|myballard|patch\.com|seattlepi|komo|kgw|wsdot|komo)/.test(h)) return "news";
  return "web";
}

function finalize(card, { seen, searches, nws, home, emit, asOf }) {
  const stats = { claims: 0, exact: 0, fuzzy: 0, unmatched: 0, removed: 0 };
  const ground = (item) => {
    const hit = seen.get(normUrl(item.source));
    if (!hit) { stats.removed++; return null; }
    const m = matchQuote(item.quote, hit.text);
    return { ...item, source: hit.url, title: hit.title, published: hit.published, match: m || "none", kind: srcKind(hit.url) };
  };

  card.sections = card.sections || {};
  for (const key of ["power", "roads", "weather", "help"]) {
    const s = card.sections[key] || { status: "unknown", claims: [] };
    s.claims = (s.claims || []).map(ground).filter(Boolean);
    for (const c of s.claims) {
      stats.claims++;
      if (c.match === "exact") stats.exact++;
      else if (c.match === "fuzzy") stats.fuzzy++;
      else stats.unmatched++;
    }
    s.summary = s.claims.map((c) => c.text).join(" ") || s.gap || "";
    // Status without any grounded claim can't stand as ok/action.
    if (!s.claims.some((c) => c.match !== "none") && s.status !== "unknown") s.unverified = true;
    card.sections[key] = s;
  }

  card.incidents = (card.incidents || []).map(ground).filter(Boolean).slice(0, 10);

  const byId = new Map();
  for (const h of (card.help_locations || []).map(ground).filter(Boolean)) {
    const id = (h.name + "|" + (h.address || "").split(",")[0]).toLowerCase().replace(/[^a-z0-9|]/g, "");
    if (!byId.has(id)) byId.set(id, h);
  }
  card.help_locations = [...byId.values()].slice(0, 8);

  card.contacts = [...new Set(["911", ...(card.contact_ids || [])])].filter((id) => CONTACTS[id]).map((id) => ({ id, ...CONTACTS[id] }));
  delete card.contact_ids;
  card.as_of = asOf || new Date().toISOString();
  if (card.outage_customers != null && !seen.get(normUrl(card.outage_source || ""))) { card.outage_customers = null; }
  card.grounding = stats;
  const mix = { official: 0, news: 0, social: 0, web: 0 };
  for (const s of Object.values(card.sections)) for (const c of s.claims) mix[c.kind]++;
  card.source_mix = mix;
  card.verification = { verified: stats.exact + stats.fuzzy, dropped: stats.removed, sources_seen: seen.size };

  emit({
    kind: "verify",
    text: `Grounding: ${stats.exact + stats.fuzzy}/${stats.claims} claims matched to a verbatim quote` +
      (stats.unmatched ? `, ${stats.unmatched} flagged` : "") + (stats.removed ? `, ${stats.removed} removed (unseen source)` : ""),
  });

  return {
    card,
    home,
    nws_alert_ids: (nws?.alerts || []).map((a) => a.id),
    searches,
    evidence: [...seen.values()].map(({ url, title, published }) => ({ url, title, published })),
  };
}

module.exports = { srcKind, runAgent, normUrl, matchQuote, callClaude, CONTACTS, CLAIM };
