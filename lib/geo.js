// Geocoding (OpenStreetMap Nominatim) + official NWS alerts (api.weather.gov).
// Both are free and keyless but require a descriptive User-Agent.
const UA = "Porchlight/1.0 (Claude x Tavily Build Day; family storm check)";
const FIXTURES = process.env.FIXTURES === "1";

const cache = new Map();
let lastNominatim = 0;

async function geocode(q) {
  const key = q.trim().toLowerCase();
  if (cache.has(key)) return cache.get(key);
  if (FIXTURES) {
    const r = { lat: 47.6687, lon: -122.3843, label: q };
    cache.set(key, r);
    return r;
  }
  // Nominatim usage policy: max 1 request/second.
  const wait = 1100 - (Date.now() - lastNominatim);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatim = Date.now();
  const query = /\bwa\b|washington/i.test(q) ? q : `${q}, Washington`;
  const url =
    "https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&q=" + encodeURIComponent(query);
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(10000) });
    const arr = await res.json();
    const r = arr[0] ? { lat: +arr[0].lat, lon: +arr[0].lon, label: arr[0].display_name } : null;
    cache.set(key, r);
    return r;
  } catch {
    return null;
  }
}

/** Active NWS alerts for a point. Returns [{id, event, severity, headline, area, ends, url}] */
async function nwsAlerts(lat, lon) {
  const url = `https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`;
  if (FIXTURES) {
    return {
      url,
      alerts: [
        {
          id: "fixture-1",
          event: "Flood Watch",
          severity: "Moderate",
          headline: "Flood Watch issued for Mason County until 4 PM Sat Dec 12",
          area: "Mason County",
          ends: "2026-12-12T16:00:00-08:00",
          url,
        },
      ],
    };
  }
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/geo+json" },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`NWS ${res.status}`);
  const data = await res.json();
  return {
    url,
    alerts: (data.features || []).map((f) => ({
      id: f.properties.id,
      event: f.properties.event,
      severity: f.properties.severity,
      headline: f.properties.headline,
      area: f.properties.areaDesc,
      ends: f.properties.ends || f.properties.expires,
      instruction: (f.properties.instruction || "").slice(0, 400),
      url: f.properties["@id"] || f.id || url,
    })),
  };
}

/** NWS alerts that were in effect at a past moment (Storm Replay). */
async function nwsAlertsAt(lat, lon, asOf) {
  const t = Date.parse(asOf);
  const start = new Date(t - 48 * 3600e3).toISOString().replace(/\.\d+Z$/, "Z");
  const end = new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
  const url = `https://api.weather.gov/alerts?point=${lat.toFixed(4)},${lon.toFixed(4)}&start=${start}&end=${end}`;
  if (FIXTURES) {
    const day = new Date(t).getUTCDate();
    const alerts = day >= 8 && day <= 10
      ? [{ id: "fx-wind-" + day, event: "Wind Advisory", severity: "Moderate", headline: "Wind Advisory: south winds 20 to 30 mph with gusts up to 55 mph", area: "Seattle and Vicinity", ends: null, url }]
      : [];
    return { url, alerts };
  }
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/geo+json" }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`NWS ${res.status}`);
  const data = await res.json();
  const alerts = (data.features || [])
    .map((f) => f.properties)
    .filter((p) => p.messageType !== "Cancel")
    .filter((p) => {
      const from = Date.parse(p.onset || p.effective || p.sent);
      const to = Date.parse(p.ends || p.expires);
      return (!from || from <= t) && (!to || to >= t);
    })
    .map((p) => ({ id: p.id, event: p.event, severity: p.severity, headline: p.headline, area: p.areaDesc, ends: p.ends || p.expires, url: p["@id"] || url }));
  // Collapse updates of the same alert type.
  const seen = new Set();
  return { url, alerts: alerts.filter((a) => !seen.has(a.event) && seen.add(a.event)) };
}

/** NWS forecast (next ~36h, 12h periods) + hourly peaks for the next 24h. */
async function nwsForecast(lat, lon) {
  if (FIXTURES) {
    const url = "https://api.weather.gov/gridpoints/SEW/124,69/forecast";
    return { url, office: "SEW", periods: [
      { name: "This Afternoon", start: new Date().toISOString(), temp: "47°F", wind: "S 15 to 25 mph", short: "Rain", detailed: "Rain. High near 47. South wind 15 to 25 mph, with gusts as high as 40 mph. Chance of precipitation is 90%.", pop: 90 },
      { name: "Tonight", start: new Date(Date.now() + 6 * 3600e3).toISOString(), temp: "38°F", wind: "S 10 to 20 mph", short: "Rain Likely", detailed: "Rain likely, mainly before 4am. Low around 38. South wind 10 to 20 mph, with gusts as high as 30 mph. Chance of precipitation is 70%.", pop: 70 },
      { name: "Sunday", start: new Date(Date.now() + 18 * 3600e3).toISOString(), temp: "44°F", wind: "SW 5 to 10 mph", short: "Chance Showers", detailed: "A chance of showers. Mostly cloudy, with a high near 44. Chance of precipitation is 40%.", pop: 40 },
    ], hourly: { max_gust_mph: 40, max_pop: 90, min_temp_f: 37 } };
  }
  const h = { headers: { "User-Agent": UA, Accept: "application/geo+json" }, signal: AbortSignal.timeout(12000) };
  const pt = await (await fetch(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`, h)).json();
  const fUrl = pt.properties?.forecast, hUrl = pt.properties?.forecastHourly;
  if (!fUrl) throw new Error("NWS has no forecast for this point");
  const [f, hr] = await Promise.all([
    fetch(fUrl, h).then((r) => r.json()),
    hUrl ? fetch(hUrl, h).then((r) => r.json()).catch(() => null) : null,
  ]);
  const periods = (f.properties?.periods || []).slice(0, 3).map((p) => ({
    name: p.name, start: p.startTime, temp: `${p.temperature}°${p.temperatureUnit}`, wind: `${p.windDirection} ${p.windSpeed}`,
    short: p.shortForecast, detailed: p.detailedForecast, pop: p.probabilityOfPrecipitation?.value ?? null,
  }));
  let hourly = null;
  const hp = hr?.properties?.periods?.slice(0, 24) || [];
  if (hp.length) {
    const gusts = hp.map((p) => parseInt(String(p.windGust || p.windSpeed || "").match(/(\d+)\s*mph$/)?.[1] || String(p.windSpeed).match(/(\d+)/)?.[1] || 0));
    hourly = {
      max_gust_mph: Math.max(...gusts),
      max_pop: Math.max(...hp.map((p) => p.probabilityOfPrecipitation?.value || 0)),
      min_temp_f: Math.min(...hp.map((p) => p.temperature)),
    };
  }
  return { url: fUrl, office: pt.properties?.gridId, periods, hourly };
}

function distanceKm(a, b) {
  const R = 6371, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

module.exports = { geocode, nwsAlerts, nwsAlertsAt, nwsForecast, distanceKm };
