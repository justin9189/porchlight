// "Next 24h prep": official NWS forecast + active alerts -> Claude writes a
// grounded, time-ordered prep plan. Every item quotes the forecast/alert text.
const geo = require("./geo");
const { callClaude, matchQuote } = require("./agent");

const PREP_TOOL = {
  name: "submit_prep",
  description: "Submit the prep plan.",
  input_schema: {
    type: "object",
    properties: {
      risk: { type: "string", enum: ["low", "moderate", "high"] },
      headline: { type: "string", description: "One sentence, target language" },
      timeline: {
        type: "array", maxItems: 4,
        items: { type: "object", properties: {
          when: { type: "string", description: "e.g. 'Tonight', target language" },
          what: { type: "string", description: "What to expect, target language" },
          quote: { type: "string", description: "Verbatim words from the forecast/alert text" },
        }, required: ["when", "what", "quote"] },
      },
      checklist: {
        type: "array", maxItems: 6,
        items: { type: "object", properties: {
          item: { type: "string", description: "Concrete thing to do before it hits, target language" },
          why: { type: "string", description: "Short reason, target language" },
          quote: { type: "string", description: "Verbatim forecast/alert words that justify it" },
        }, required: ["item", "why", "quote"] },
      },
    },
    required: ["risk", "headline", "timeline", "checklist"],
  },
};

async function makePrep(member, emit = () => {}) {
  const home = member.coords || (await geo.geocode(member.address));
  if (!home) throw new Error("Could not locate the address");
  emit({ kind: "alerts", text: `NWS forecast · ${home.lat.toFixed(3)}, ${home.lon.toFixed(3)}` });
  const [fc, alerts] = await Promise.all([
    geo.nwsForecast(home.lat, home.lon),
    geo.nwsAlerts(home.lat, home.lon).catch(() => ({ alerts: [] })),
  ]);
  const sourceText = [
    ...fc.periods.map((p) => `${p.name}: ${p.detailed}`),
    ...alerts.alerts.map((a) => `${a.event}: ${a.headline} ${a.instruction || ""}`),
  ].join("\n");
  emit({ kind: "note", text: `Forecast: ${fc.periods.map((p) => `${p.name} ${p.short}`).join(" · ")}` });
  const req = {
    model: process.env.CLAUDE_MODEL || "claude-sonnet-5-5",
    max_tokens: 2500,
    system: `You turn an official National Weather Service forecast into a short prep plan for an elderly person at home in the Seattle area, written for their relative. Use ONLY the forecast and alert text given. Each timeline entry and checklist item must include a verbatim quote (3-20 words) from that text; it is string-checked. Practical, specific items (charge devices, secure outdoor items, check on medications that need power/refrigeration, avoid driving at peak gusts, clear storm drains, etc.) only when the forecast justifies them. If the forecast is calm, say so and keep the list short. All user-facing text in ${member.lang}.`,
    tools: [PREP_TOOL],
    tool_choice: { type: "tool", name: "submit_prep" },
    messages: [{ role: "user", content: JSON.stringify({ family_member: member.name, address: member.address, forecast: fc.periods, next_24h_peaks: fc.hourly, active_alerts: alerts.alerts, source_text: sourceText }) }],
  };
  let resp = await callClaude(req);
  if (!resp.content.some((b) => b.type === "tool_use")) {
    resp = await callClaude({ ...req, messages: [...req.messages, { role: "assistant", content: resp.content }, { role: "user", content: "Call the submit_prep tool now with your answer." }] });
  }
  const plan = resp.content.find((b) => b.type === "tool_use")?.input;
  if (!plan) throw new Error("No prep plan returned");
  let ok = 0, total = 0;
  for (const x of [...(plan.timeline || []), ...(plan.checklist || [])]) {
    x.match = matchQuote(x.quote, sourceText) || "none";
    total++; if (x.match !== "none") ok++;
  }
  emit({ kind: "verify", text: `Prep grounding: ${ok}/${total} items quote the NWS forecast` });
  return { at: new Date().toISOString(), source: fc.url, office: fc.office, forecast: fc.periods, peaks: fc.hourly, alerts: alerts.alerts.map((a) => a.event), plan, grounding: { ok, total } };
}

module.exports = { makePrep };
