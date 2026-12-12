// Scripted stand-in for Claude (FAKE_LLM=1). Produces real Messages-API-shaped
// responses so the agent loop, tools, grounding and replay are exercised offline.
let n = 0;
const id = () => "toolu_fake_" + ++n;

function urlsFromToolResults(messages) {
  const urls = [];
  for (const m of messages) {
    if (m.role !== "user" || !Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (b.type !== "tool_result") continue;
      for (const match of String(b.content).matchAll(/"(?:url|source_url)":"([^"]+)"/g)) urls.push(match[1]);
    }
  }
  return [...new Set(urls)];
}

function respond({ messages, tools }) {
  if (tools.some((t) => t.name === "submit_message")) {
    return { stop_reason: "tool_use", content: [{ type: "tool_use", id: id(), name: "submit_message", input: {
      message: "Bà ơi, con thấy tin bão gió lớn ở Sammamish, khoảng 86.000 nhà bị mất điện. Nhà bà có điện không ạ? Nếu cần chỗ ấm, gọi 211 nha bà.",
      english: "Grandma, I saw news of a big windstorm in Sammamish, about 86,000 homes lost power. Do you have power? If you need a warm place, call 211.",
    } }] };
  }
  if (tools.some((t) => t.name === "submit_prep")) {
    return { stop_reason: "tool_use", content: [{ type: "tool_use", id: id(), name: "submit_prep", input: {
      risk: "moderate", headline: "Windy rain this afternoon and tonight. Get ready before dark.",
      timeline: [
        { when: "This afternoon", what: "Steady rain, gusts up to 40 mph.", quote: "with gusts as high as 40 mph" },
        { when: "Tonight", what: "Rain likely until about 4 AM, low near 38.", quote: "Rain likely, mainly before 4am" },
        { when: "Sunday", what: "Showers easing.", quote: "A chance of showers" },
      ],
      checklist: [
        { item: "Charge her phone and a power bank this afternoon", why: "Gusts can knock out power", quote: "with gusts as high as 40 mph" },
        { item: "Bring in or tie down patio furniture", why: "Strong south wind", quote: "South wind 15 to 25 mph" },
        { item: "Skip driving tonight if possible", why: "Rain and gusts after dark", quote: "made up words not in forecast" },
      ],
    } }] };
  }
  const asking = tools.some((t) => t.name === "submit_answer");
  const turn0 = messages.filter((m) => m.role === "assistant").length;
  if (asking && turn0 >= 1) {
    const urls = urlsFromToolResults(messages);
    const u = urls.find((x) => /komonews/.test(x));
    return { stop_reason: "tool_use", content: [{ type: "tool_use", id: id(), name: "submit_answer", input: {
      verdict: "caution", short_answer: "Probably OK, but check for downed trees and closures before leaving.",
      claims: u ? [{ text: "A downed pole closed 23rd Ave S on Thursday.", source: u, quote: "Downed power pole on 23rd Ave S blocking all traffic" }] : [],
      gap: "No live traffic data for tonight.", actions: ["Check WSDOT 511 before leaving"],
    } }] };
  }
  const turn = messages.filter((m) => m.role === "assistant").length;
  const ctx = JSON.parse(messages[0].content.slice(messages[0].content.indexOf("{")));
  const place = ctx.address.split(",")[0];
  const canRead = tools.some((t) => t.name === "read_pages");
  if (turn === 0) {
    return { stop_reason: "tool_use", content: [
      { type: "text", text: `Checking official NWS alerts for ${place} and searching outages, roads and shelters in parallel.` },
      { type: "tool_use", id: id(), name: "official_weather_alerts", input: {} },
      { type: "tool_use", id: id(), name: "web_search", input: { query: `power outage ${place} Puget Sound Energy`, official_only: true } },
      { type: "tool_use", id: id(), name: "web_search", input: { query: `road closure ${place} downed trees SDOT` } },
      { type: "tool_use", id: id(), name: "web_search", input: { query: `severe weather shelter warming center open ${place}` } },
    ] };
  }
  const urls = urlsFromToolResults(messages);
  if (turn === 1 && canRead) {
    return { stop_reason: "tool_use", content: [
      { type: "text", text: "Reading the most recent outage reports to confirm restoration status." },
      { type: "tool_use", id: id(), name: "read_pages", input: { urls: urls.filter((u) => /mynorthwest|pnwdaily/.test(u)).slice(0, 2), focus: "restoration status King County" } },
    ] };
  }
  const u = (re) => urls.find((x) => re.test(x));
  const claim = (re, text, quote) => (u(re) ? [{ text, source: u(re), quote }] : []);
  const has = (re) => !!u(re);
  const peak = has(/komonews/) && !has(/pnwdaily/);
  const power = [
    ...claim(/pnwdaily/, "As of Friday morning, most PSE customers had power back.", "Most Puget Sound Energy customers have power back after Thursday's windstorm"),
    ...claim(/mynorthwest\.com\/pacific/, "Thursday evening about 10,000 King County customers were still out.", "with roughly 10,000 impacted in King County"),
    ...claim(/komonews/, "Thursday late morning PSE reported more than 80,000 customers without power.", "Puget Sound Energy was reporting 310 outages and 86,321 customers without power"),
  ].slice(0, 2);
  const changed = !!ctx.previous_card;
  return { stop_reason: "tool_use", content: [{ type: "tool_use", id: id(), name: "submit_status", input: {
    overall: peak ? "action" : power.length ? "watch" : "unknown",
    headline: peak
      ? `Major windstorm: 86,000 without power near ${place}`
      : power.length ? `Most power is back near ${place}, but her street could not be confirmed.` : `No storm reports found yet near ${place}.`,
    outage_customers: peak ? 86321 : power.length ? 10000 : null, outage_source: peak ? u(/komonews/) : u(/mynorthwest\.com\/pacific/) || "",
    subline: "Her street could not be confirmed; live outage maps can't be read.",
    sections: {
      power: { metric: peak ? "86,321 out in PSE area" : power.length ? "Most power restored" : "No reports found", status: peak ? "action" : power.length ? "watch" : "unknown", claims: power, gap: power.length ? "" : "No outage reports found yet." },
      roads: { metric: has(/komonews/) ? "23rd Ave S closed" : "No closures found", status: has(/komonews/) ? "watch" : "unknown", claims: claim(/komonews/, "A downed power pole closed 23rd Ave S in Seattle.", "Downed power pole on 23rd Ave S blocking all traffic"), gap: "" },
      weather: { metric: "Wind Advisory", status: "watch", claims: [
        ...claim(/weather\.gov/, "The National Weather Service has an alert for this location.", "Wind Advisory: south winds 20 to 30 mph with gusts up to 55 mph"),
        ...claim(/sos\.city/, "The flood watch covers Mason County, not Seattle.", "The official flood watch, so far, covers Mason County, not Seattle"),
      ] },
      help: { metric: has(/nextdoor/) ? "1 shelter open tonight" : "None found", status: has(/nextdoor/) ? "ok" : "unknown", claims: claim(/nextdoor/, "A severe weather shelter is open nightly, 7 PM to 9 AM. Pets allowed.", "Doors open at 7 p.m. each night at Highline United Methodist Church") },
    },
    incidents: [
      ...(has(/komonews/) ? [
        { kind: "road_closure", label: "Downed pole blocks 23rd Ave S", location: "23rd Ave S & S Walker St, Seattle", source: u(/komonews/), quote: "Downed power pole on 23rd Ave S blocking all traffic between S Walker St & S Hill St" },
        { kind: "tree_down", label: "SR 161 closed by downed tree", location: "SR 161 & E 234th St, Graham", source: u(/komonews/), quote: "SR 161 is closed in Graham near E 234th St. due to a downed tree" },
      ] : []),
      ...(has(/sos\.city/) ? [{ kind: "flooding", label: "Flood watch", location: "Shelton, WA", source: u(/sos\.city/), quote: "this paraphrase does not appear in the source at all" }] : []),
      { kind: "outage", label: "Made-up outage (should be removed)", location: "Nowhere", source: "https://made-up.example.com/x", quote: "x y z w" },
    ],
    help_locations: has(/nextdoor/) ? [{ name: "Highline United Methodist Church", address: "Highline United Methodist Church, Burien, WA", kind: "shelter", hours: "7 PM to 9 AM", source: u(/nextdoor/), quote: "Doors open at 7 p.m. each night at Highline United Methodist Church" }] : [],
    actions: ["Call her to check if the power is on", "Charge phones and keep a flashlight ready", "Stay at least 35 feet from downed lines", "Call 211 for a shelter"],
    contact_ids: ["pse", "scl", "211", "bogus"],
    changes: changed ? ["Power: status changed since the previous check"] : [],
    coverage_note: "Live outage maps cannot be read, so power on her street could not be confirmed.",
  } }] };
}

module.exports = { respond };
