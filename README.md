# Porchlight

**Keep a light on for family far away.**
Track 3: Ready for Anything · Claude Community × Tavily Build Day, Seattle

When an atmospheric river knocks out power for 84,000 homes in Western Washington, the people who worry most are often far away, or need the news in their own language. You tell Porchlight who you're worried about and where they live. An agent built on Claude and Tavily checks live sources for that exact address and writes a short status card in their language. **Every sentence carries a verbatim quote that the software checks against the source.** After that, Porchlight keeps watching.

## Features

| Feature | What it does |
|---|---|
| **Agent check** | Claude (tool use) decides what to look up. It runs Tavily **Search** queries in parallel, reads the pages with Tavily **Extract** (query-focused chunks), and pulls official **NWS alerts** for the geocoded point. Every step streams live to the agent drawer. |
| **Quote-level grounding** | Each claim must carry a 5–25 word verbatim quote. The server string-matches each quote against the text Tavily actually returned and labels it *exact*, *close*, or *not found*. Claims that cite a URL the agent never fetched are removed. Hover a sentence to see its quote, and click it to open the source with the quote highlighted (scroll-to-text fragment). |
| **Storm Replay** | Re-runs the whole agent *as of* a past moment (Dec 8, Dec 10 at peak, Dec 11). It uses Tavily `start_date`/`end_date`, drops results published after that moment, and checks the NWS alerts that were in effect then. **Play the storm** walks every family member through the timeline and shows what changed at each step. |
| **Monitor** | Follows the Tavily monitor pattern. The baseline is the agent's own searches, the URLs it saw, and the NWS alert IDs. Each tick re-runs those searches with `max_age_hours` (no LLM cost). Claude only runs again when a new URL published after the baseline shows up, or when an NWS alert starts or ends. It then writes "what changed" and sends a browser notification. |
| **List + Region map** | Shelters and located incidents (outages, closures, downed trees, flooding) are deduplicated, geocoded, and shown on one map for the whole family, each with its quote. |
| **Ask Porchlight** | Free-form questions such as "Is it safe for Mom to drive to Bellevue tonight?". The agent researches and returns a Yes / No / Caution verdict with quote-verified sentences. If the sources can't answer, it says "unknown" and does not guess. |
| **Live rain radar** | NOAA NEXRAD reflectivity (Iowa Environmental Mesonet) animated over the map. In Storm Replay it uses the historical WMS, so you can watch the radar as it looked at that moment. |
| **Storm timeline** | A chart of customers without power and the concern level at each replay moment. Each point is a full agent run that uses only what was published by then. |
| **Text them in their language** | Claude turns the status card into a warm, short check-in text in the family member's language (Vietnamese, Spanish, Chinese, …) with an English gloss, ready for WhatsApp or SMS. |
| **Contact info** | Save a phone number or email for each person for one-tap call, text and WhatsApp. It's stored locally only. |
| **Prep 24h** | Pulls the official NWS forecast and hourly peaks for the address. Claude turns them into a timeline and a checklist, and every item quotes the forecast text. |
| **Honest unknowns** | "No info" is never shown as "OK". Region-wide news is never treated as proof about a specific street. Phone numbers come only from a fixed list. |

**Tavily used:** Search (with date windows and `max_age_hours`), Extract, Monitor pattern, List pattern.

**Robustness:** the app works on models that reject forced `tool_choice` (it falls back to auto with an explicit instruction), and it has an offline replay mode for demos without network.

## Run

```bash
cp .env.example .env          # add TAVILY_API_KEY and ANTHROPIC_API_KEY
node server.js                # → http://localhost:3000
```

Needs Node 18+ and has zero npm dependencies. Options: `CLAUDE_MODEL`, `MONITOR_MINUTES` (default 30), `PORT`.

Offline backup demo (real Tavily results recorded on Build Day, plus a scripted agent): `FIXTURES=1 FAKE_LLM=1 node server.js`

## Architecture

```
browser ──SSE── server.js
                 └─ lib/monitor.js   watchlist, baselines, cadence, diff, replay, ask, prep
                     ├─ lib/agent.js claude tool loop → finalize() quote-level grounding
                     │    ├─ web_search  → Tavily /search  (date window in replay)
                     │    ├─ read_pages  → Tavily /extract (query + chunks)
                     │    ├─ official_weather_alerts → api.weather.gov (active / historical)
                     │    └─ submit_status | submit_answer (structured, quoted claims)
                     ├─ lib/prep.js  NWS forecast → Claude prep plan (quoted)
                     └─ lib/geo.js   Nominatim geocoding, NWS, distances
```

## Submission

**Description:** Porchlight lets you check on family in the Seattle area during storms. A Claude agent uses Tavily Search and Extract plus official NWS data to build a status card for one address, covering outages, roads, alerts and shelters. Every sentence is backed by a verbatim quote that the software checks against the source. It keeps monitoring with Tavily, can replay a past storm as it unfolded, and answers questions like "is it safe to drive tonight?".

## 2-minute demo script

1. **0:00 Hook:** "Thursday's atmospheric river cut power to 84,000 Western Washington customers. If your mom lives here and you don't, how do you know she's OK?"
2. **0:10 Add someone.** Type "Grandma · Sammamish". The agent pill shows it working: NWS, parallel Tavily searches, then reading pages.
3. **0:30 Trust.** Hover a sentence to show the quote popover ("✓ exact quote"), then click it to open the source with the quote highlighted. Point at the grey "No info" tile: it never guesses.
4. **0:50 Play the storm.** Step from Tue to Thu noon (red, outages, incidents on the region map) to Fri (recovering), with "Changed:" lines at each step.
5. **1:20 Ask:** "Is it safe for her to drive to Bellevue tonight?" It answers with a verdict and quoted evidence.
6. **1:40 Prep 24h:** the NWS forecast becomes a checklist.
7. **1:50 Close:** "Claude decides what to check, Tavily brings back live sources, and every sentence comes with its receipt."
