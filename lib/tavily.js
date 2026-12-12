// Thin Tavily REST client (search + extract). Zero dependencies.
const fs = require("fs");
const path = require("path");

const BASE = "https://api.tavily.com";
const FIXTURES = process.env.FIXTURES === "1";
let fixtureData = null;
function fixtures() {
  if (!fixtureData) fixtureData = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "fixtures", "tavily.json"), "utf8"));
  return fixtureData;
}

async function post(endpoint, body) {
  const res = await fetch(BASE + endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.TAVILY_API_KEY}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45000),
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`Tavily ${endpoint} ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    err.body = text;
    throw err;
  }
  return JSON.parse(text);
}

const clip = (s, n) => (s || "").replace(/\s+/g, " ").trim().slice(0, n);

/**
 * Search. `maxAgeHours` follows the Tavily monitor pattern: a re-run on a cadence
 * should not get cached copies older than the cadence. If the API rejects the
 * parameter we retry once without it.
 */
async function search({ query, include_domains, time_range, start_date, end_date, max_results = 6, maxAgeHours, _monitor }) {
  if (FIXTURES) {
    // Replay mode: the first monitor pass "discovers" one newer article so the
    // change-detection flow can be demoed offline.
    if (_monitor && fixtures().late && !fixtures().late.shown && /power|outage/i.test(query)) {
      fixtures().late.shown = true;
      return [{ ...fixtures().late, published: new Date().toISOString() }];
    }
    const all = fixtures().search.concat(fixtures().late?.shown ? [{ ...fixtures().late, published: fixtures().late.publishedAt || (fixtures().late.publishedAt = new Date().toISOString()) }] : []);
    const words = query.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
    const scored = all
      .map((r) => ({ r, s: words.filter((w) => (r.title + r.content).toLowerCase().includes(w)).length }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, max_results)
      .map((x) => x.r);
    return scored;
  }
  const body = {
    query,
    search_depth: "advanced",
    max_results,
    include_answer: false,
    include_raw_content: false,
    include_published_date: true,
  };
  if (start_date || end_date) {
    if (start_date) body.start_date = start_date;
    if (end_date) body.end_date = end_date;
  } else body.time_range = time_range || "week";
  if (include_domains?.length) body.include_domains = include_domains;
  if (maxAgeHours != null) body.max_age_hours = maxAgeHours;
  let data;
  try {
    data = await post("/search", body);
  } catch (e) {
    if (e.status === 400 && (body.max_age_hours != null || body.include_published_date)) {
      if (/max_age/i.test(e.body || "") || !/published/i.test(e.body || "")) delete body.max_age_hours;
      if (/published/i.test(e.body || "")) delete body.include_published_date;
      data = await post("/search", body);
    } else throw e;
  }
  return (data.results || []).map((r) => ({
    url: r.url,
    title: clip(r.title, 200),
    content: clip(r.content, 700),
    published: r.published_date || null,
  }));
}

/** Extract only the chunks relevant to `query` from known pages. */
async function extract({ urls, query }) {
  if (FIXTURES) {
    return urls.map((u) => {
      const hit = fixtures().search.find((r) => r.url === u);
      return hit ? { url: u, content: hit.content } : { url: u, error: "not in fixtures" };
    });
  }
  const body = { urls: urls.slice(0, 5), extract_depth: "basic", format: "text" };
  if (query) {
    body.query = query;
    body.chunks_per_source = 3;
  }
  const data = await post("/extract", body);
  const ok = (data.results || []).map((r) => ({ url: r.url, content: clip(r.raw_content, 3500) }));
  const bad = (data.failed_results || []).map((r) => ({ url: r.url, error: r.error || "failed" }));
  return [...ok, ...bad];
}

module.exports = { search, extract };
