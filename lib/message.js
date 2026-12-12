// "Message them in their language": Claude turns the current card into a short,
// warm check-in text in the family member's own language, plus an English gloss.
const { callClaude } = require("./agent");

const TOOL = {
  name: "submit_message",
  description: "Submit the message.",
  input_schema: {
    type: "object",
    properties: {
      message: { type: "string", description: "The text to send, in the family member's language. 2-5 short lines, warm, plain words, ends with a simple question they can answer (e.g. 'Do you have power?'). Include at most one phone number if useful." },
      english: { type: "string", description: "English translation of the message, for the sender" },
    },
    required: ["message", "english"],
  },
};

async function makeMessage(member, card, sender = "your family") {
  const req = {
    model: process.env.CLAUDE_MODEL || "claude-sonnet-5-5",
    max_tokens: 1200,
    system: `You write a short check-in text message from a relative to a family member (often an elderly parent) during a storm. Write it in ${member.lang}, natural and warm, like a real family text, not a news report. Use only facts from the status card. Never invent facts. Don't alarm them unnecessarily; give one or two concrete, useful points (e.g. outages nearby, a road closed, a shelter, a number to call) and ask how they are.`,
    tools: [TOOL],
    tool_choice: { type: "tool", name: "submit_message" },
    messages: [{ role: "user", content: JSON.stringify({ to: member.name, language: member.lang, from: sender, card: {
      headline: card.headline, subline: card.subline,
      sections: Object.fromEntries(Object.entries(card.sections || {}).map(([k, s]) => [k, { status: s.status, metric: s.metric, summary: s.summary }])),
      actions: card.actions, shelters: (card.help_locations || []).map((h) => `${h.name}, ${h.address}, ${h.hours || ""}`), contacts: card.contacts,
    } }) }],
  };
  let resp = await callClaude(req);
  if (!resp.content.some((b) => b.type === "tool_use")) {
    resp = await callClaude({ ...req, messages: [...req.messages, { role: "assistant", content: resp.content }, { role: "user", content: "Call the submit_message tool now with your answer." }] });
  }
  const out = resp.content.find((b) => b.type === "tool_use")?.input;
  if (!out) throw new Error("No message returned");
  return { ...out, lang: member.lang, at: new Date().toISOString() };
}

module.exports = { makeMessage };
