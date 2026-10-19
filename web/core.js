// Shared by the dashboard, the widgets and Quick Tools.
//   WD.data / WD.config / WD.state  — pushed by the app (WD.receive)
//   WD.on(fn)                       — re-render when anything changes
//   alerts(), briefing(), workstreams(), reviewGroups(), dayTimeline()
//     — the judgement calls, in one place, so every surface agrees.

const WD = {
  data: {}, config: {}, state: {}, updated: {}, listeners: [],
  bridge(msg) {
    return window.webkit && window.webkit.messageHandlers.bridge
      ? window.webkit.messageHandlers.bridge.postMessage(msg) : Promise.reject("Open this inside the Manara app.");
  },
  async boot() {
    try {
      const b = JSON.parse(await WD.bridge({ cmd: "boot" }));
      WD.config = JSON.parse(b.config || "{}"); WD.state = JSON.parse(b.state || "{}"); WD.updated = b.updated || {};
      for (const [k, v] of Object.entries(b.data || {})) WD.data[k] = safeParse(v);
    } catch (e) { WD.bootError = String(e); }
    applyLook(); WD.emit();
  },
  receive(kind, name, payload) {
    if (kind === "data") { WD.data[name] = safeParse(payload); WD.updated[name] = Date.now(); }
    if (kind === "config") WD.config = safeParse(payload) || {};
    if (kind === "state") {
      const next = safeParse(payload) || {};
      if (JSON.stringify(next) === JSON.stringify(WD.state)) return;   // our own change, echoed back
      WD.state = next;
    }
    applyLook(); WD.emit(kind, name);
  },
  on(fn) { WD.listeners.push(fn); },
  emit(kind, name) { WD.listeners.forEach((fn) => { try { fn(kind, name); } catch (e) { console.error(e); } }); },
  setState(key, value) { WD.state[key] = value; WD.bridge({ cmd: "state", key, value }).catch(() => {}); applyLook(); WD.emit("state", key); },
  open(url) { if (url) WD.bridge({ cmd: "open", url }).catch(() => {}); },
  copy(text) { return WD.bridge({ cmd: "copy", text }); },
};
window.WD = WD;   // the app pushes updates to window.WD (a top-level const is not on window)
const safeParse = (s) => { try { return typeof s === "string" ? JSON.parse(s) : s; } catch (e) { return null; } };

// ── look: text size, hide ───────────────────────────────────────────────────
function textScale() { return Number(WD.state.textScale || WD.config.textScale || 1); }
/** The theme from Settings → Appearance. Liquid Glass needs the app's backdrop, which
 *  only the dashboard window has: other pages show Graphite instead. */
function theme() {
  let t = WD.config.appearance?.theme || "graphite";
  if (t === "system") t = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "graphite";
  if (t === "glass" && !/(dashboard|widget)\.html$/.test(location.pathname)) t = "graphite";   // widgets get the app's glass too
  return t;
}
matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => applyLook());
// Called on every push: write only what changed, so a data push never invalidates
// the whole page's style.
let lookSig = "";
function applyLook() {
  const root = document.documentElement, scale = textScale(), t = theme(), glass = WD.config.appearance?.glass || "smoked";
  const next = `${scale}|${t}|${glass}`;
  if (next !== lookSig) {
    lookSig = next;
    root.style.setProperty("--scale", scale);
    root.dataset.theme = t;
    root.dataset.glass = glass;
  }
  if (document.body && document.body.classList.contains("hidden") !== !!WD.state.hidden) document.body.classList.toggle("hidden", !!WD.state.hidden);
}
document.addEventListener("keydown", (e) => {
  if (!e.metaKey) return;
  const k = e.key;
  if (k === "=" || k === "+") { e.preventDefault(); WD.setState("textScale", Math.min(1.6, +(textScale() + 0.05).toFixed(2))); }
  else if (k === "-") { e.preventDefault(); WD.setState("textScale", Math.max(0.8, +(textScale() - 0.05).toFixed(2))); }
  else if (k === "0") { e.preventDefault(); WD.setState("textScale", 1); }
  else if (k.toLowerCase() === "h" && e.shiftKey) { e.preventDefault(); WD.setState("hidden", !WD.state.hidden); }
});

// ── formatting ──────────────────────────────────────────────────────────────
const TZ = () => WD.config.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
const h = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const minsSince = (t) => (Date.now() - new Date(t)) / 60000;
function ago(t) {
  if (!t) return "";
  const m = Math.max(0, Math.round(minsSince(t)));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.floor(m / 60)} h ago`;
  const d = Math.floor(m / 1440); return d === 1 ? "yesterday" : `${d} days ago`;
}
function span(mins) {   // a duration in plain words
  const m = Math.max(0, Math.round(mins));
  if (m < 60) return `${m} min`;
  if (m < 1440) { const hh = Math.floor(m / 60), mm = m % 60; return mm && hh < 3 ? `${hh} h ${mm} min` : `${hh} h`; }
  const d = Math.floor(m / 1440); return d === 1 ? "1 day" : `${d} days`;
}
// A formatter in the configured timezone, made once per (locale, options, zone):
// building an Intl.DateTimeFormat costs far more than using one, and a render asks ~50×.
const FMT = new Map();
function fmt(locale, opts) {
  const tz = TZ(), k = `${locale}|${tz}|${JSON.stringify(opts)}`;
  let f = FMT.get(k);
  if (!f) { f = new Intl.DateTimeFormat(locale, { ...opts, timeZone: tz }); FMT.set(k, f); }
  return f;
}
// The calendar day of a moment in the CONFIGURED timezone (not this Mac's), "2026-10-18".
// Every "is it today?" question goes through this, so travelling never shifts a day.
const dayKey = (t) => fmt("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
const daysBetween = (a, b) => Math.round((Date.parse(dayKey(b)) - Date.parse(dayKey(a))) / 86400000);
const clock = (t) => fmt("en-GB", { hour: "2-digit", minute: "2-digit" }).format(new Date(t));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;
const list = (a) => a.length <= 1 ? (a[0] || "") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
function hm(str) { const [a, b] = String(str || "0:0").split(":").map(Number); return a * 60 + (b || 0); }
const hhmm = (mins) => `${String(Math.floor(mins / 60) % 24).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;   // 600 → "10:00"
/** "starts in 5 min", or "starts now" in its last minute (never "in 0 min"). */
const startsIn = (mins) => (mins < 1 ? "starts now" : `starts in ${span(mins)}`);
const minutesOf = (d) => hm(fmt("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d));
function nowMinutes() { return minutesOf(new Date()); }
const weekdayOf = (d) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(fmt("en-GB", { weekday: "short" }).format(d));
function weekday() { return weekdayOf(new Date()); }
const workday = () => (WD.config.workday?.days || [0, 1, 2, 3, 4]).includes(weekday());
// hours since `t` that fell on working days (config.workday.days), in the configured time zone:
// a weekend does not count against an issue waiting for someone
function workHoursSince(t, now = Date.now()) {
  const days = WD.config.workday?.days || [0, 1, 2, 3, 4], d = new Date();
  const off = Date.parse(d.toLocaleString("en-US", { timeZone: TZ() })) - Date.parse(d.toLocaleString("en-US", { timeZone: "UTC" }));
  let hrs = 0;
  for (let x = Date.parse(t); x < now; x += 3600000)
    if (days.includes((Math.floor((x + off) / 86400000) + 4) % 7)) hrs += Math.min(1, (now - x) / 3600000);   // 1 Jan 1970 was a Thursday
  return hrs;
}
// The team's issues still in Triage (linear.triage), worst first: one nobody accepted within
// `days` working days is amber, within `redDays` red. An issue you made quiet stays listed but
// never warns. null when triage isn't configured.
function triageItems() {
  const tr = WD.data.linear?.triage;
  if (!tr) return null;
  const days = Number(WD.config.linear?.triage?.days) || 2, redDays = Number(WD.config.linear?.triage?.redDays) || 5;
  const quiet = WD.state.triageQuiet || {}, rank = { red: 0, amber: 1, "": 2 };
  const items = (tr.issues || []).map((i) => {
    const hrs = workHoursSince(i.since), age = hrs >= redDays * 24 ? "red" : hrs >= days * 24 ? "amber" : "";
    return { ...i, hrs, age, quiet: !!quiet[i.id], level: quiet[i.id] ? "" : age };
  }).sort((a, b) => a.quiet - b.quiet || rank[a.level] - rank[b.level] || Date.parse(a.since) - Date.parse(b.since));
  return { team: tr.team, days, redDays, items, red: items.filter((i) => i.level === "red"), amber: items.filter((i) => i.level === "amber"),
    url: `https://linear.app/${WD.config.linear?.workspace || ""}/team/${tr.team}/triage` };
}
const issuePrefixes = () => WD.config.claude?.issueKeys || [];
const isIssueKey = (k) => { const p = issuePrefixes(); return !p.length || p.includes(k.split("-")[0]); };

// ── calendar ────────────────────────────────────────────────────────────────
/** A work calendar with nothing changed for 10 days has stopped syncing: macOS keeps
 *  repeating its old meetings. The fix is signing in to that account again. */
function calendarStale() {
  const lc = WD.data.calendar?.lastChange;
  if (!lc || Date.now() - new Date(lc) < 10 * 86400000) return "";
  return `Your calendar hasn't synced since ${fmt("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(lc))} — the meetings shown may be wrong. Sign in again: System Settings → Internet Accounts`;
}
function meetings() {
  const c = WD.data.calendar;
  if (!c || c.error) return { error: c && c.error, list: [] };
  const today = dayKey(Date.now());
  const list = (c.events || []).filter((e) => !e.allDay).map((e) => ({ ...e, s: new Date(e.start), e: new Date(e.end) }))
    .sort((a, b) => a.s - b.s);
  const now = new Date();
  return {
    list: list.filter((e) => dayKey(e.s) === today),
    current: list.find((e) => e.s <= now && now < e.e),
    next: list.find((e) => e.s > now),
  };
}
/** The next standup, or the one on now: inMinutes is to its start (negative once it
 *  has started), endsIn to its end. */
function nextStandup() {
  // a calendar event called "…standup…" wins over the configured time
  const ev = (WD.data.calendar?.events || []).filter((e) => !e.allDay && /stand-?up/i.test(e.title))
    .map((e) => ({ s: new Date(e.start), e: new Date(e.end) })).filter((x) => x.e > Date.now()).sort((a, b) => a.s - b.s)[0];
  if (ev) {
    const mins = (ev.s - Date.now()) / 60000, days = daysBetween(Date.now(), ev.s);
    return { inMinutes: mins, endsIn: (ev.e - Date.now()) / 60000, day: days, at: clock(ev.s), until: clock(ev.e) };
  }
  const w = WD.config.workday || {}, at = hm(w.standup || "09:30"), days = w.days || [0, 1, 2, 3, 4];
  const now = new Date();
  for (let i = 0; i < 8; i++) {
    const d = new Date(now.getTime() + i * 86400000);
    if (!days.includes(weekdayOf(d))) continue;
    const mins = i === 0 ? at - nowMinutes() : i * 1440 + at - nowMinutes();
    if (mins > -30) return { inMinutes: mins, endsIn: mins + 30, day: i, at: w.standup || "09:30", until: hhmm(at + 30) };
  }
  return null;
}

// How many health runs in a row have given a system its current verdict.
// Kept per page (a reload starts again at 1, which only delays a notification).
const sysRuns = {};
function confirmSystem(s) {
  const at = WD.data.health?.checkedAt || "", r = sysRuns[s.name];
  if (!r || r.status !== s.status) sysRuns[s.name] = { status: s.status, at, n: 1 };
  else if (r.at !== at) { r.at = at; r.n++; }
  return sysRuns[s.name].n;
}

// What a system's tile shows: "checking" (amber) for a first failed run, "down" from the second
const sysShown = (s) => (s.status === "down" && confirmSystem(s) < 2 ? "checking" : s.status);

// What Claude's incident investigation is told when you press Investigate:
// the facts on screen, in one line (times in your timezone).
function incidentSubject(i) {
  return `Better Stack incident "${i.name}"${i.cause ? `, cause: ${i.cause}` : ""}, started ${i.started ? `${dayKey(i.started)} ${clock(i.started)} (${TZ()})` : "recently"}${i.url ? `, ${i.url}` : ""}`;
}
function systemSubject(s) {
  const word = { down: "down", warn: "degraded" }[s.status] || s.status;
  const urls = (s.http || []).map((x) => `${x.url} → ${x.code || "no answer"}`).join("; ");
  return `${s.name}${s.detail ? ` (${s.detail})` : ""} is ${word}: ${s.reasons.map((r) => r.text).join("; ")}${urls ? `. Health checks: ${urls}` : ""}. Seen at ${clock(Date.now())} ${TZ()}.`;
}

// Sources whose data failed or is older than three refresh intervals.
const SOURCE_NAME = { health: "System health", databases: "Database", sentry: "Sentry", rates: "Failure rate", github: "GitHub", linear: "Linear", basecamp: "Basecamp" };
// The app's default refresh seconds (Store.swift → collectors); config.intervals overrides.
const DEFAULT_EVERY = { health: 60, local: 60, github: 180, linear: 180, basecamp: 300, sessions: 120, today: 600, standup: 900, databases: 300, sentry: 300, rates: 600 };
function staleSources() {
  const out = [], iv = WD.config.intervals || {};
  // offline: one quiet line, not a failure per source
  if (WD.data.health?.offline || WD.data.local?.offline) return [{ name: "network", kind: "offline", text: "No network — the dashboard is showing the last data it had" }];
  for (const [k, name] of Object.entries(SOURCE_NAME)) {
    const d = WD.data[k];
    if (!d) continue;
    if (d.error) { out.push({ name: k, kind: "error", text: `${name} data couldn't be read — ${String(d.error).slice(0, 80)}` }); continue; }
    const at = Date.parse(d.checkedAt || "") || WD.updated[k];
    const every = (Number(iv[k]) || DEFAULT_EVERY[k]) * 1000;
    if (at && Date.now() - at > Math.max(3 * every, 10 * 60000)) out.push({ name: k, kind: "stale", text: `${name} data is ${span((Date.now() - at) / 60000)} old` });
  }
  return out;
}

// ── databases: when load is worth a warning. The panel and the alerts share these.
// A limit counts only when every point of the last `forMinutes` is over it, so one
// heavy query is a spike on the graph, not a warning. config.databases.warn overrides.
const DB_WARN = { cpu: 0.8, memory: 0.9, disk: 0.85, connections: 0.8, lagSeconds: 60, forMinutes: 15 };
const dbLimits = () => ({ ...DB_WARN, ...(WD.config.databases?.warn || {}) });
function sustained(points, over, mins) {
  const p = (points || []).filter((x) => x[1] != null);
  if (!p.length) return false;
  const recent = p.filter((x) => x[0] > p[p.length - 1][0] - mins * 60);
  return recent.length >= 2 && recent.every((x) => over(x[1]));
}
const pct = (v) => `${Math.round(v * 100)}%`;
const dbLabel = (d) => `${d.name}${d.detail ? ` ${d.detail}` : ""}`;
// What is wrong with one instance now: [{level, metric, text}], worst first.
function dbIssues(d) {
  const L = dbLimits(), s = d.series || {}, n = d.now || {}, out = [], mins = L.forMinutes;
  if (d.up === 0) out.push({ level: "red", metric: "up", text: "is down" });
  if (sustained(s.cpu, (v) => v >= L.cpu, mins)) out.push({ level: "amber", metric: "cpu", text: `CPU at ${pct(n.cpu)} for ${span(mins)}+` });
  if (d.maxConnections && sustained(s.connections, (v) => v >= L.connections * d.maxConnections, mins))
    out.push({ level: "amber", metric: "connections", text: `${Math.round(n.connections)} of ${d.maxConnections} connections in use` });
  if (sustained(s.memory, (v) => v >= L.memory, mins)) out.push({ level: "amber", metric: "memory", text: `memory at ${pct(n.memory)}` });
  // a disk that grows by itself fills up safely; only a fixed one is a warning
  if (!d.diskGrows && n.disk >= L.disk) out.push({ level: "amber", metric: "disk", text: `disk ${pct(n.disk)} full and it doesn't grow by itself` });
  if (d.replica && sustained(s.lag, (v) => v >= L.lagSeconds, mins)) out.push({ level: "amber", metric: "lag", text: `${span(n.lag / 60)} behind its primary` });
  return out;
}

// ── Sentry: when an error is spiking. The panel and the alerts share these.
// Each error title is compared with its OWN usual rate (its hourly average over the 7 days
// before the last 24 hours): an hour is a spike when it has at least `minEvents` errors AND
// `factor` times the usual. The spike runs on while the hours stay at half that (one quiet
// hour inside it is allowed). A spike seen at the same time of day on `recurringDays` of the
// days before is a recurring job: shown, never announced. config.sentry.spike overrides.
const SENTRY_SPIKE = { minEvents: 10, factor: 5, windowHours: 24, recurringDays: 2, recentHours: 2, stillGoingMinutes: 15, releaseHours: 3,
  critical: "payment|checkout|bnpl|refund|webhook" };
const sentryLimits = () => ({ ...SENTRY_SPIKE, ...(WD.config.sentry?.spike || {}) });
// the panel's window: 24 hours by default, or 3 or 7 days (alerts always look at 24 hours)
const SENTRY_WINDOWS = { 24: "24 h", 72: "3 days", 168: "7 days" };
const sentryHours = () => (SENTRY_WINDOWS[WD.state.sentryHours] ? Number(WD.state.sentryHours) : 24);
const sentryTitle = (t) => String(t || "").replace(/^ERR(OR)?\s*TITLE:\s*/i, "").trim();
// a short, readable name for a one-line summary: "Exception: Failed to authenticate with NEO
// provider" → "Failed to authenticate with NEO provider"; "FAILURE IN BNPL STATUS REFRESHING"
// → "Failure in BNPL status refreshing"
const SHOUT_WORDS = new Set("A AN AND AT BY FOR FROM IN IS NO NOT OF ON OR THE TO WITH".split(" "));
function sentryShort(t, max = 40) {
  let x = sentryTitle(t).replace(/^[\w.:]*(Error|Exception)\b:\s*/, "").replace(/\s*\([\w.:]*(Error|Exception)\)$/, "");
  if (/[A-Z]/.test(x) && x === x.toUpperCase()) x = cap(x.split(" ").map((w) => (/^[A-Z]{2,5}$/.test(w) && !SHOUT_WORDS.has(w) ? w : w.toLowerCase())).join(" "));
  return x.length > max ? `${x.slice(0, max - 1).trim()}…` : x;
}
// The spikes in one hourly series ([[epoch s, count]], oldest first) within the last
// `windowHours` (usual = the 7 days before that window): [{start, end, peak: [t, n], events, usual, active, recurring, days}]
function sentrySpikes(series, L = sentryLimits()) {
  const H = 3600, pts = (series || []).filter((p) => p[1] != null);
  if (pts.length < 2) return [];
  const last = pts[pts.length - 1][0], from = last - (L.windowHours - 1) * H;
  const before = pts.filter((p) => p[0] < from && p[0] >= from - 7 * 24 * H);
  const usual = before.length ? before.reduce((a, p) => a + p[1], 0) / before.length : 0;
  const hot = Math.max(L.minEvents, L.factor * usual), warm = Math.max(Math.ceil(L.minEvents / 2), hot / 2);
  const out = [];
  let cur = null, gap = null;
  for (const [t, v] of pts.filter((p) => p[0] >= from)) {
    if (!cur) { if (v >= hot) cur = { start: t, end: t, peak: [t, v], events: v }; continue; }
    if (v >= warm) { if (gap) cur.events += gap[1]; gap = null; cur.end = t; cur.events += v; if (v > cur.peak[1]) cur.peak = [t, v]; }
    else if (gap) { out.push(cur); cur = null; gap = null; }
    else gap = [t, v];
  }
  if (cur) out.push(cur);
  return out.map((s) => {
    // a job that fails on a schedule: on the days before, the same hours (an hour either side)
    // held a burst of the same size — at least half as many errors. A short burst on another
    // day inside a long spike's hours is not the same thing.
    let days = 0;
    for (let d = 1; d <= 7; d++) {
      const a = s.start - d * 24 * H - H, b = s.end - d * 24 * H + H;
      if (pts.filter((p) => p[0] >= a && p[0] <= b).reduce((n, p) => n + p[1], 0) >= 0.5 * s.events) days++;
    }
    return { ...s, usual, active: s.end >= last - H, recurring: days >= L.recurringDays, days };
  });
}
// Every signal worth a look, worst first: [{kind: spike|escalating|regressed, level: red|amber|info, …}]
// A spike whose Sentry issues are all resolved or ignored is not a signal: its stragglers (old
// tabs on the previous release) are a fixed problem. It is judged by ITS issues, the ones with
// an error at or after its start (t.issueList, from sentry.sh): an older issue with the same
// title, still open, says nothing about it. It comes back by itself when Sentry reopens the
// issue (every refresh reads the status again). Unknown status (lookup failed) hides nothing.
// `withResolved` returns those too, marked resolved: true (the card counts what it hid).
const sentryClosed = (t) => t.status === "resolved" || t.status === "ignored";
const isoSec = (x) => (x ? Date.parse(x) / 1000 || 0 : 0);
// the issues a spike's errors belong to: those with errors in its hours (sentry.sh `hours`,
// the last 24 hours); for an older spike, or older data, those with an error since it began
const spikeIssues = (t, s) => (t.issueList || []).filter((i) => (Array.isArray(i.hours) && s.start >= Date.now() / 1000 - 23 * 3600
  ? i.hours.some(([hr, n]) => n > 0 && hr >= s.start && hr <= s.end) : isoSec(i.last) >= s.start));
function spikeStatus(t, s) {
  if (!Array.isArray(t.issueList)) return t.status ?? null;   // older data: the title's own status
  const mine = spikeIssues(t, s), st = mine.map((i) => i.status);
  if (!mine.length || st.some((x) => !x)) return null;
  if (st.some((x) => x !== "resolved" && x !== "ignored")) return "open";
  if (t.whole === false) return null;
  return st.every((x) => x === "ignored") ? "ignored" : "resolved";
}
// What a spike's errors carry for a split tag (config sentry.splitTags, e.g. a provider):
// {tag, values: [[value, n]], total}, most first; null when nothing was split.
function spikeSplit(t, s) {
  for (const [tag, rows] of Object.entries(t.split || {})) {
    const n = {};
    for (const [hr, v, c] of rows) if (hr >= s.start && hr <= s.end) n[v] = (n[v] || 0) + c;
    const values = Object.entries(n).sort((a, b) => b[1] - a[1]);
    if (values.length) return { tag, values, total: values.reduce((a, v) => a + v[1], 0) };
  }
  return null;
}
// "Acme" when one value carries 80%+ of the spike, else null (for the one-line forms)
const splitMain = (b) => (b && b.values[0][1] >= 0.8 * b.total ? b.values[0][0] : null);
const splitText = (b) => (b ? b.values.slice(0, 4).map(([v, n]) => `${v} ${n}`).join(", ") + (b.values.length > 4 ? ` and ${b.values.length - 4} more` : "") : "");
// The failure rate behind a spike (config rates, scripts/rates.sh): for each value of its split
// tag, the attempts and failures from its first error to its last (or now): [{key, attempts, failed}]
function spikeRate(s) {
  const rows = WD.data.rates?.rows, tag = WD.config.rates?.splitTag;
  if (!rows?.length || !s.by || (tag && s.by.tag !== tag)) return null;
  const from = Math.floor((s.first || s.start) / 600) * 600, to = s.active ? Date.now() / 1000 : s.lastEvent || s.end + 3600;
  const out = s.by.values.map(([k]) => {
    let attempts = 0, failed = 0;
    for (const [at, key, n, f] of rows) if (String(key).toLowerCase() === String(k).toLowerCase() && at >= from && at < to) { attempts += n; failed += f; }
    return { key: k, attempts, failed };
  }).filter((r) => r.attempts);
  return out.length ? out : null;
}
// "Acme" or, with a rate, "Acme, 39 of 39 checkouts failed"
const splitShort = (g) => { const k = splitMain(g.by), r = g.rate?.find((x) => x.key === k); return r ? `${k}, ${r.failed} of ${r.attempts} ${WD.config.rates?.noun || "attempts"} failed` : k; };
const rateText = (r) => r.map((x) => `${x.key}: ${x.failed} of ${x.attempts} ${WD.config.rates?.noun || "attempts"} failed (${Math.round((100 * x.failed) / x.attempts)}%)`).join(", ");
// The project's last release (from the health checks: a system whose release repo is this
// project's slug, or sentry.projects[].repo) and where the spike started against it:
// "started 11 min before release #5814", when they are within `releaseHours`.
function spikeRelease(p, s, L = sentryLimits()) {
  const repo = p.repo || p.slug, sys = (WD.data.health?.systems || []).find((x) => x.release?.repo === repo), r = sys?.release?.last;
  const at = isoSec(r?.at), from = s.first || s.start;
  // after a release: within releaseHours; before one: only within the hour (a later release says little)
  if (!at || (from >= at ? from - at > L.releaseHours * 3600 : at - from > 3600)) return null;
  const d = span(Math.abs(from - at) / 60), name = r.pr ? `release #${r.pr}` : "the last release";
  return { at, pr: r.pr, url: r.url, text: from < at ? `started ${d} before ${name}` : `started ${d} after ${name}` };
}
// Silenced by you (state.sentrySilenced: {"<project slug>|<title>": until, epoch ms}): still on
// the card, folded into one line, but never in the headline or a notification until it expires.
const sentryKey = (g) => `${g.project.slug}|${g.title}`;
const SENTRY_SILENCE_DAYS = 7;
const sentrySilencedUntil = (g) => { const u = (WD.state.sentrySilenced || {})[sentryKey(g)]; return u && u > Date.now() ? u : 0; };
function sentrySignals(hours = 24, withResolved = false) {
  const d = WD.data.sentry;
  if (!d?.projects) return [];
  const L = { ...sentryLimits(), windowHours: hours }, day = hours <= 24, crit = new RegExp(L.critical, "i"), out = [], byslug = {}, now = Date.now() / 1000;
  for (const p of d.projects) {
    byslug[p.slug] = p;
    for (const t of p.titles || []) {
      const spikes = sentrySpikes(t.series, L), lastEv = isoSec(t.last);
      spikes.forEach((s0, n) => {
        const s = { ...s0 }, status = spikeStatus(t, s), closed = status === "resolved" || status === "ignored";
        if (closed && !withResolved) return;
        const mine = spikeIssues(t, s);
        // still going = an error of ITS issues in the last few minutes, not just a busy hour on
        // the graph (the hours lag), nor a lone error on another issue afterwards
        const own = mine.length ? Math.max(...mine.map((i) => isoSec(i.last))) : lastEv;
        if (n === spikes.length - 1 && own >= s.start && own < s.end + 2 * 3600) {
          s.lastEvent = own;
          if (s.active && now - own > L.stillGoingMinutes * 60) s.active = false;
        } else if (s.active && n === spikes.length - 1 && own && now - own > L.stillGoingMinutes * 60) s.active = false;
        // the first error, when every issue in it began inside the spike's first hour
        const firsts = mine.map((i) => isoSec(i.first));
        if (firsts.length && firsts.every((f) => f >= s.start)) { const f = Math.min(...firsts); if (f < s.start + 3600) s.first = f; }
        const level = s.recurring ? "info" : s.active && crit.test(t.title) ? "red" : "amber";
        const ev = day ? t.events24h : t.events7d ?? t.events24h, is = day ? t.issues24h : t.issues7d ?? t.issues24h;
        out.push({ kind: "spike", level, project: p, title: t.title, series: t.series, ...s, users: (day ? t.users24h : t.users7d ?? t.users24h) || 0,
          // one issue per event: the error's grouping is broken, so Sentry's issue list hides the spike
          split: is >= 5 && is >= 0.5 * ev ? is : 0,
          issues: mine.length ? mine.map((i) => i.short).filter(Boolean).slice(0, 3) : t.issues || [], issueIds: mine.map((i) => String(i.id)),
          related: mine.flatMap((i) => (i.related || []).map(String)), by: spikeSplit(t, s), release: spikeRelease(p, s, L),
          get rate() { return spikeRate(this); },
          id: `sentry.spike.${p.slug}.${t.title.slice(0, 60)}.${s.start}`, url: sentryTitleUrl(d.org, p, t.title),
          ...(closed ? { resolved: true, status } : {}) });
      });
    }
  }
  // one incident seen from two apps (Sentry links their issues by trace, and their hours
  // overlap): the project listed first in sentry.projects carries it, the other rides along
  const order = Object.fromEntries(d.projects.map((p, i) => [p.slug, i])), sp = out.filter((g) => g.kind === "spike" && !g.resolved);
  sp.sort((a, b) => order[a.project.slug] - order[b.project.slug]);
  for (const b of sp) for (const a of sp) {
    if (a === b || a.project.slug === b.project.slug || a.alsoOf || order[a.project.slug] > order[b.project.slug]) continue;
    const linked = a.related.some((x) => b.issueIds.includes(x)) || b.related.some((x) => a.issueIds.includes(x));
    if (!linked || a.start > b.end + 3600 || b.start > a.end + 3600) continue;
    b.alsoOf = a.id; (a.also ||= []).push(b);
    if (b.level === "red" && a.level !== "info") a.level = "red";
    a.active = a.active || b.active; a.users = Math.max(a.users, b.users);
    break;
  }
  for (const [kind, list] of [["escalating", d.escalating], ["regressed", d.regressed]])
    // Sentry keeps an issue "escalating" long after its last error: only one seen in the window counts
    for (const i of list || []) if (Date.now() - Date.parse(i.lastSeen) <= hours * 3600000) out.push({ kind, level: "amber", project: byslug[i.project] || { name: i.project, slug: i.project },
      title: i.title, issue: i, active: true, end: Date.parse(i.lastSeen) / 1000 || 0, id: `sentry.${kind}.${i.id}`, url: i.url });
  for (const g of out) { const u = sentrySilencedUntil(g); if (u) g.silenced = u; }
  const rank = { red: 0, amber: 1, info: 2 };
  // red first; then spikes (the ones still going first), then Sentry's own verdicts
  return out.sort((a, b) => rank[a.level] - rank[b.level] || (a.kind !== "spike") - (b.kind !== "spike") || b.active - a.active || b.end - a.end);
}
const sentryTitleUrl = (org, p, title) => `${org}/explore/discover/homepage/?dataset=errors&queryDataset=error-events&project=${p.id}`
  + `&query=${encodeURIComponent(`title:"${String(title).replace(/"/g, '\\"')}"`)}&field=issue&field=title&field=count()&sort=-count()&statsPeriod=24h&mode=aggregate&yAxis=count()`;
// a time, with the day when it isn't today ("Wed 16:00")
const sentryAt = (sec) => `${dayKey(sec * 1000) === dayKey(Date.now()) ? "" : `${fmt("en-GB", { weekday: "short" }).format(new Date(sec * 1000))} `}${clock(sec * 1000)}`;
const sentryFrom = (s) => sentryAt(s.first || s.start);
const sentryUntil = (s) => (s.active ? ", still going" : s.lastEvent ? `, stopped at ${clock(s.lastEvent * 1000)}` : ` to ${clock((s.end + 3600) * 1000)}`);
const sentrySpikeText = (s) => `${s.events} errors from ${sentryFrom(s)}${sentryUntil(s)} (usually ${s.usual < 1 ? "under 1" : Math.round(s.usual)} an hour)`;
const sentryIssueUrl = (short) => `${WD.data.sentry?.org || ""}/issues/${encodeURIComponent(short)}/`;
// the facts that ride along on a spike, for the card, the alert and the investigation
const sentryFacts = (s) => [s.issues?.length && s.issues.join(", "), s.rate ? rateText(s.rate) : s.by && `${s.by.tag}: ${splitText(s.by)}`, s.release?.text,
  ...(s.also || []).map((o) => `also in ${o.project.name}: ${sentryShort(o.title, 60)}${o.issues?.length ? ` (${o.issues.join(", ")})` : ""}, ${o.events} errors${o.users ? `, ${o.users} users` : ""}`)].filter(Boolean);
function sentrySubject(s) {
  return `Sentry ${s.kind === "spike" ? "spike" : s.kind} in ${s.project.name} (project ${s.project.slug}): "${sentryTitle(s.title)}". `
    + (s.kind === "spike" ? `${sentrySpikeText(s)}, peak ${s.peak[1]} in the hour from ${clock(s.peak[0] * 1000)}${s.split ? `; split into ${s.split} one-event issues` : ""}${sentryFacts(s).length ? `; ${sentryFacts(s).join("; ")}` : ""}. ` : `${s.issue.id}: ${s.issue.events} events, ${s.issue.users} users, ${s.issue.culprit || ""}. `)
    + `Seen at ${clock(Date.now())} ${TZ()}.`;
}

// ── what matters most: within a colour, the alert the briefing leads with ──────
// Customers affected now first (production down, payments failing), then what is
// time-bound (a meeting about to start), then people waiting on you, then your own
// work, then housekeeping (stale data, calendar sync).
const ALERT_WEIGHT = [
  [/^sys\..*\.down$|^inc\./, 100], [/^db\..*\.down$/, 95], [/^issue\./, 85], [/^meet\./, 80],
  [/^sentry\.spike\./, (a) => (a.level === "red" ? 90 : 60)], [/^sys\./, 70], [/^login\./, (a) => (a.level === "red" ? 65 : 40)],
  [/^db\./, 50], [/^errs\./, 45], [/^urgent\./, 45], [/^rev\./, 40], [/^triage\./, 38], [/^pr\./, 35], [/^sentry\./, 30],
  [/^standup\./, 30], [/^calendar\./, 20], [/^src\./, 15],
];
function alertWeight(a) {
  const hit = ALERT_WEIGHT.find(([re]) => re.test(a.id));
  return hit ? (typeof hit[1] === "function" ? hit[1](a) : hit[1]) : 25;
}

// ── what needs you: one list, used by the briefing, menu bar, widgets, notifications
function alerts() {
  const out = [];
  const add = (a) => out.push(a);
  const cfgN = WD.config.notifications || {};
  const muted = WD.state.muted || {};

  // systems: one failed check is not an outage. A verdict counts once two health
  // runs in a row agree (confirmSystem), and a degraded system that is deploying
  // right now is the expected blip of a rollout, not something to chase.
  for (const s of WD.data.health?.systems || []) {
    const runs = confirmSystem(s), deploying = !!s.release?.running;
    // the first failed run is amber ("checking again"); red, and the headline's "is down", from the second
    if (s.status === "down" && runs < 2) add({ id: `sys.${s.name}.down.first`, level: "amber", text: `${s.name}: ${s.reasons.find((r) => r.level === "down")?.text || "check failing"} — checking again`, url: s.reasons.find((r) => r.url)?.url });
    else if (s.status === "down") add({ id: `sys.${s.name}.down`, level: "red", text: `${s.name} is down — ${s.reasons.find((r) => r.level === "down")?.text || "check failing"}`, notify: cfgN.systemDown !== false && runs >= 2, url: s.reasons.find((r) => r.url)?.url, investigate: systemSubject(s) });
    else if (s.status === "warn" && !(deploying && runs < 3)) add({ id: `sys.${s.name}.warn.${s.reasons[0]?.text}`, level: "amber", text: `${s.name}: ${s.reasons.map((r) => r.text).join("; ")}` });
  }
  // databases: down is red; load held over a limit is amber, announced once a day
  for (const d of WD.data.databases?.instances || []) for (const i of dbIssues(d))
    add(i.level === "red"
      ? { id: `db.${d.id}.down`, level: "red", text: `${dbLabel(d)} database is down`, notify: cfgN.databaseDown !== false }
      : { id: `db.${d.id}.${i.metric}.${dayKey(Date.now())}`, level: "amber", text: `${dbLabel(d)} database: ${i.text}`, notify: cfgN.databaseLoad !== false });
  // Sentry: a spike happening now (or just over) is announced once; a recurring job never.
  // Sentry's own verdicts stay on the Errors card: an escalating issue interrupts you only
  // when it reaches people (10+ users) or is on the payment path; a returning one never.
  const L = sentryLimits(), crit = new RegExp(L.critical, "i");
  for (const g of sentrySignals()) {
    if (g.level === "info" || g.kind === "regressed" || g.silenced || g.alsoOf) continue;
    if (g.kind === "escalating" && !(g.issue.users >= 10 || crit.test(`${g.title} ${g.issue.culprit || ""}`))) continue;
    if (g.kind === "spike" && !g.active && Date.now() / 1000 - g.end > L.recentHours * 3600) continue;
    add({ id: g.kind === "spike" ? g.id : `${g.id}.${dayKey(Date.now())}`, level: g.level, url: g.url, investigate: sentrySubject(g), silence: sentryKey(g),
      // the headline's short form; the full text is one hover away
      short: g.kind === "spike" ? `${g.project.name} errors spiking: ${sentryShort(g.title, 60)}${splitMain(g.by) ? ` (${splitShort(g)})` : ""} — ${g.events} errors from ${sentryFrom(g)}${sentryUntil(g)}${g.also ? `, also in ${list(g.also.map((o) => o.project.name))}` : ""}`
        : `${g.project.name}: ${sentryShort(g.title, 60)} ${g.kind === "escalating" ? "is escalating" : "came back"}`,
      notify: g.kind === "spike" ? cfgN.sentrySpike !== false : cfgN.sentryEscalating !== false,
      text: g.kind === "spike" ? `${g.project.name} errors spiking: ${sentryTitle(g.title)} — ${sentrySpikeText(g)}${sentryFacts(g).length ? `. ${cap(sentryFacts(g).join("; "))}` : ""}`
        : `${g.project.name}: ${sentryTitle(g.title)} ${g.kind === "escalating" ? "is escalating in Sentry" : "came back after it was resolved"}` });
  }
  // a source that failed or went quiet: the calm on screen may not be real
  for (const st of staleSources()) add({ id: `src.${st.name}.${st.kind}`, level: "amber", text: st.text });
  // macOS keeps showing a calendar account's old copy when it stops syncing
  const cs = calendarStale();
  if (cs) add({ id: `calendar.stale.${dayKey(Date.now())}`, level: "amber", text: cs, notify: true });
  for (const i of WD.data.health?.incidents || []) add({ id: `inc.${i.name}.${i.started}`, level: "red", text: `Incident: ${i.name}${i.cause ? ` — ${i.cause}` : ""}`, url: i.url, notify: true, investigate: incidentSubject(i) });
  // logins that stop things working
  for (const l of WD.data.local?.logins || []) if (!l.ok) add({ id: `login.${l.name}.${dayKey(Date.now())}`, level: l.name === "Google Cloud" ? "red" : "amber", text: `${l.name} login expired`, fix: l.fix, signin: l.fix ? l.name : "", notify: cfgN.loginExpired !== false });
  // the team's triage: issues nobody accepted in time, once a day per colour (quiet ones never)
  const tri = triageItems();
  for (const [lvl, list, d] of tri ? [["red", tri.red, tri.redDays], ["amber", tri.amber, tri.days]] : [])
    if (list.length) add({ id: `triage.${tri.team}.${lvl}.${dayKey(Date.now())}`, level: lvl, url: tri.url, notify: cfgN.triageWaiting !== false,
      text: `${plural(list.length, `${tri.team} issue`)} waiting in Triage for over ${plural(d, "working day")}${list.length === 1 ? `: ${String(list[0].title).replace(/^\[[^\]]+\]\s*/, "")}` : ""}` });
  // tech issues: only the ones YOU marked red interrupt you
  for (const i of techItems()) {
    if (muted[i.id] || issueLevel(i) !== "red") continue;
    add({ id: `issue.${i.id}.${i.updated}`, level: "red", text: `${i.title}${i.why ? ` — ${i.why}` : ""}`, url: i.url, notify: cfgN.newUrgentIssue !== false, private: true });
  }
  const err = WD.data.basecamp?.errors;
  if (err && err.last24h >= 6 && err.lastHour > 2 * (err.last24h / 24)) add({ id: `errs.${new Date().getHours()}`, level: "amber", text: `${err.label}: ${err.lastHour} prod errors in the last hour (usually ${Math.round(err.last24h / 24)})`, url: err.url });
  // meetings
  const m = meetings();
  if (m.next && (m.next.s - Date.now()) / 60000 <= 10) add({ id: `meet.${m.next.id}`, level: "amber", text: `${m.next.title} ${startsIn((m.next.s - Date.now()) / 60000)}`, url: m.next.link, private: true });
  // an urgent issue with no PR yet is work that waits on you too
  for (const s of workstreams().streams) if (!s.prs.length && s.priority === 1)
    add({ id: `urgent.${s.issues[0].id}`, level: "amber", text: `Urgent: ${s.issues[0].id} ${String(s.title).replace(/^\[[^\]]+\]\s*/, "")} has no PR yet`, url: s.issues[0].url, private: true });
  // work that waits on you
  for (const g of reviewGroups()) if (g.level === "red") add({ id: `rev.${g.name}.${g.oldestHours}`, level: "amber", text: `${g.name}'s ${plural(g.prs.length, "PR")} ${g.prs.length === 1 ? "has" : "have"} waited ${span(g.oldestHours * 60)} for your review`, private: true });
  // one alert per piece of work, not per PR (a fix across two repos is one thing)
  for (const s of workstreams().streams) if (s.action.level === "red" && s.prs.length)
    add({ id: `pr.${s.prs.map((p) => p.repo + p.number).join(".")}.${s.action.kind}`, level: "amber", url: s.prs[0].url, private: true,
          text: `${s.action.text} on ${s.prs.map((p) => `${p.repo} #${p.number}`).join(" and ")}` });
  // the standup couldn't be written close to the standup
  const st = nextStandup();
  // (signed out is the "Claude login expired" alert above, with its Sign in)
  if (st && st.day === 0 && st.inMinutes < 120 && st.inMinutes > -30 && WD.data.standup?.error && !/signed out/i.test(WD.data.standup.error) && WD.data.standup.day !== dayKey(Date.now()))
    add({ id: `standup.${dayKey(Date.now())}`, level: "amber", text: "Today's standup couldn't be written — open Standup and try Write now" });

  const rank = { red: 0, amber: 1 };
  return out.sort((a, b) => rank[a.level] - rank[b.level] || alertWeight(b) - alertWeight(a));
}

// "Re: [12-03-101500] [High] Payments page shows the wrong total" → "Payments page shows the wrong total"
const cleanTitle = (t) => String(t || "").replace(/^(Re|Completed|Added|Assigned you|Mentioned you|Ping)\s*:\s*/i, "")
  .replace(/\s*\[[^\]]*\]\s*/g, " ").trim();
const baseUrl = (u) => String(u || "").split("#")[0].replace(/\/$/, "");

/** Technology issues: the open tickets in your Basecamp column. */
function techItems() {
  return (WD.data.basecamp?.issues || []).map((i) => ({ ...i, source: "column", mentions: [] }));
}
/** What was said TO you in Basecamp: unread @mentions and private chats (pings). */
function basecampMessages() { return WD.data.basecamp?.inbox?.items || []; }

/** A technology issue's colour is yours to set: every open issue starts yellow,
 *  turns red only when you make it red, and green means "not important for me". */
function issueLevel(i) { return (WD.state.issueLevel || {})[i.id] || "amber"; }

/** One sentence that says what matters right now. */
function briefing() {
  const a = alerts();
  const reds = a.filter((x) => x.level === "red"), ambers = a.filter((x) => x.level === "amber");
  const sys = WD.data.health?.systems || [];
  let line;
  const waiting = ["health", "github", "linear"].filter((k) => !WD.data[k]).map((k) => SOURCE_NAME[k]);
  if (!reds.length && waiting.length) return { line: `Still checking ${list(waiting)}…`, level: "unknown", count: ambers.length, alerts: a };
  const say = (x) => x.short || x.text;
  if (reds.length) line = say(reds[0]) + (reds.length > 1 ? `, and ${plural(reds.length - 1, "more thing")} need${reds.length - 1 === 1 ? "s" : ""} you now.` : ".");
  else if (ambers.length) line = say(ambers[0]) + (ambers.length > 1 ? ` — and ${ambers.length - 1} more to look at.` : ".");
  else if (sys.length && sys.every((s) => s.status === "ok")) line = "All systems normal. Nothing needs you right now.";
  else line = "Nothing needs you right now.";
  return { line, level: reds.length ? "red" : ambers.length ? "amber" : "clear", count: reds.length + ambers.length, alerts: a };
}

// "fix(api): ABC-123 totals are wrong" → "Totals are wrong"
const prTitle = (t) => cap(String(t || "").replace(/^\w+(\([\w-]+\))?!?:\s*/, "").replace(/^([A-Z]+-\d+\s*(…|\.\.\.|,|&)?\s*)+:?\s*/, ""));

// ── workstreams: PRs + Linear issues + Claude sessions, one row each ─────────
function workstreams() {
  const active = WD.data.linear?.active || [];
  const byId = Object.fromEntries(active.map((i) => [i.id, i]));
  const prs = (WD.data.github?.mine || []).map((p) => ({ ...p, issueKeys: (p.keys || []).filter((k) => isIssueKey(k)) }));
  // join PRs that share an active Linear issue (e.g. one fix across two repos)
  const groups = [];
  for (const p of prs) {
    const keys = p.issueKeys.filter((k) => byId[k]);
    const g = groups.find((x) => keys.some((k) => x.keys.has(k)));
    if (g) { g.prs.push(p); keys.forEach((k) => g.keys.add(k)); } else groups.push({ prs: [p], keys: new Set(keys) });
  }
  const rank = { red: 0, amber: 1, go: 2, quiet: 3 };
  const streams = groups.map((g) => {
    const issues = [...g.keys].map((k) => byId[k]).filter(Boolean);
    const pr = g.prs.slice().sort((a, b) => rank[a.action.level] - rank[b.action.level])[0];
    const title = g.prs.length > 1 && issues.length === 1 ? issues[0].title : prTitle(pr.title);
    return { title, prs: g.prs, issues, action: pr.action, priority: Math.min(...issues.map((i) => i.priority || 5), 5) };
  });
  // active issues whose PR already merged: one row per merged PR, not "No PR yet"
  const linked = new Set(streams.flatMap((s) => s.issues.map((i) => i.id)));
  for (const m of WD.data.github?.merged || []) {
    const issues = (m.keys || []).filter(isIssueKey).map((k) => byId[k]).filter((i) => i && !linked.has(i.id));
    if (!issues.length) continue;
    issues.forEach((i) => linked.add(i.id));
    streams.push({ title: prTitle(m.title),
      prs: [{ ...m, issueKeys: m.keys, merged: true }], issues, priority: Math.min(...issues.map((i) => i.priority || 5)),
      action: { kind: "merged", level: "quiet", text: `Merged ${ago(m.mergedAt)} into ${m.base} — move ${issues.length === 1 ? "the issue" : `its ${issues.length} issues`} on when it's released` } });
  }
  // urgent issues assigned to you that aren't started yet still belong in Focus
  for (const i of WD.data.linear?.all || []) if (i.priority === 1 && !byId[i.id] && !linked.has(i.id) && i.stateType !== "completed" && i.stateType !== "canceled") {
    linked.add(i.id);
    streams.push({ title: i.title, prs: [], issues: [i], priority: 1, action: { kind: "nopr", level: "red", text: `Urgent, ${String(i.state || "not started").toLowerCase()}, no PR yet` } });
  }
  // active issues with no PR yet
  for (const i of active) if (!linked.has(i.id)) streams.push({ title: i.title, prs: [], issues: [i], action: { kind: "nopr", level: "quiet", text: i.state === "In Progress" ? "No PR yet" : i.state }, priority: i.priority || 5 });
  // attach Claude sessions by issue key
  const sessions = WD.data.sessions?.sessions || [];
  const used = new Set();
  for (const s of streams) {
    const keys = new Set(s.issues.map((i) => i.id).concat(s.prs.flatMap((p) => p.issueKeys)));
    s.sessions = sessions.filter((x) => x.keys.some((k) => keys.has(k)));
    s.sessions.forEach((x) => used.add(x.id));
    s.lastTouched = [s.sessions[0]?.last, ...s.prs.map((p) => p.updated), ...s.issues.map((i) => i.updated)].filter(Boolean).sort().pop();
  }
  streams.sort((a, b) => rank[a.action.level] - rank[b.action.level] || a.priority - b.priority || String(b.lastTouched).localeCompare(String(a.lastTouched)));
  const loose = sessions.filter((s) => !used.has(s.id) && s.prompts >= 2 && isWork(s));
  const shown = new Set(streams.flatMap((s) => s.issues.map((i) => i.id)));
  return { streams, loose, next: (WD.data.linear?.next || []).filter((i) => !shown.has(i.id)) };
}

// ── reviews: grouped by teammate, team first ────────────────────────────────
function reviewGroups() {
  const reviews = WD.data.github?.reviews || [];
  const team = (WD.config.team || []).map((t) => t.name);
  const wait = WD.config.github?.reviewWaitHours || { amber: 24, red: 72 };
  const map = new Map();
  for (const r of reviews) {
    const name = r.teammate || "Others";
    if (!map.has(name)) map.set(name, []);
    map.get(name).push(r);
  }
  return [...map.entries()].map(([name, prs]) => {
    const oldestHours = Math.max(...prs.map((p) => p.waitingHours));
    const keys = [...new Set(prs.flatMap((p) => (p.keys || []).filter(isIssueKey)))];
    const isTeam = name !== "Others";
    return { name, isTeam, prs, keys, oldestHours,
             level: oldestHours >= wait.red ? "red" : (isTeam && oldestHours >= wait.amber) ? "amber" : "quiet" };
  }).sort((a, b) => (b.isTeam - a.isTeam) || (team.indexOf(a.name) - team.indexOf(b.name)) || b.oldestHours - a.oldestHours);
}

// ── the day: the standup, or what you did today ─────────────────────────────
// The day column switches by itself: the standup (your previous working day,
// written by standup.sh from the days Manara recorded)
// during the standup window, today's work the rest of the time. Tapping the
// other tab is a 10-minute peek, then it goes back to the automatic view.
const PEEK_MS = 10 * 60000;
function autoDayMode() {
  const w = WD.config.workday || {}, n = nowMinutes();
  return workday() && n >= hm(w.standupPanelFrom || "09:00") && n < hm(w.standupPanelUntil || "11:00") ? "standup" : "today";
}
function dayMode() {
  const forced = WD.state.dayMode;   // "standup" | "today" | undefined
  if (forced && forced !== autoDayMode() && WD.state.dayModeAt && Date.now() - WD.state.dayModeAt < PEEK_MS) return forced;
  return autoDayMode();
}
/** A quiet line saying when the column switches next. */
function dayModeNote() {
  const w = WD.config.workday || {}, mode = dayMode(), auto = autoDayMode();
  if (mode !== auto) return `Back to ${auto === "standup" ? "the standup" : "today"} in ${span((PEEK_MS - (Date.now() - WD.state.dayModeAt)) / 60000)}`;
  if (auto === "standup") return `Switches to today at ${w.standupPanelUntil || "11:00"}`;
  return workday() && nowMinutes() < hm(w.standupPanelFrom || "09:00") ? `Standup notes from ${w.standupPanelFrom || "09:00"}` : "";
}
function dayTimeline() {
  const t = WD.data.today || {}, out = [], today = dayKey(Date.now());
  // only today's: data kept from before midnight (e.g. while offline) is yesterday's
  const add = (at, kind, text, url, extra) => at && dayKey(at) === today && out.push({ at, kind, text, url, ...extra });
  for (const p of t.merged || []) add(p.at, "Merged", p.title, p.url, { ref: `${p.repo} #${p.number}` });
  for (const p of t.opened || []) if (!(t.merged || []).some((m) => m.url === p.url)) add(p.at, "Opened", p.title, p.url, { ref: `${p.repo} #${p.number}` });
  for (const p of t.reviewed || []) add(p.at, "Reviewed", p.title, p.url, { ref: `${p.repo} #${p.number}` });
  for (const i of WD.data.linear?.done || []) add(i.at, "Closed", i.title, i.url, { ref: i.id });
  for (const b of t.basecamp || []) add(b.at, b.kind === "comment" ? "Replied" : "Posted", cleanTitle(b.title), b.url, { ref: b.where });
  const claude = (WD.data.sessions?.sessions || []).filter((s) => isWork(s) && dayKey(s.last) === today && s.prompts >= 2).sort((a, b) => String(b.last).localeCompare(String(a.last)));
  for (const s of claude.slice(0, 2)) add(s.last, "Claude", s.title, null, { resume: s.resume, ref: s.folder === "~" ? "" : s.folder });
  if (claude.length > 2) add(claude[2].last, "Claude", `${plural(claude.length - 2, "more session")}: ${claude.slice(2, 5).map((s) => s.title).join(", ")}${claude.length > 5 ? "…" : ""}`, null, {});
  // meetings (macOS Calendar, so Google calendars added there too): the ones that
  // ended join the log; the one you're in and the rest of today are listed apart
  const now = new Date(), upcoming = [];
  for (const m of meetings().list) {
    if (m.e <= now) add(m.start, "Meeting", m.title, null, { ref: span((m.e - m.s) / 60000) });
    else upcoming.push({ at: m.start, kind: m.s <= now ? "Now" : upcoming.some((u) => u.kind !== "Now") ? "Later" : "Next", text: m.title, url: m.link || null,
                         ref: m.s <= now ? `until ${clock(m.e)}` : `${clock(m.s)}–${clock(m.e)}${m.tentative ? ", tentative" : ""}` });
  }
  // commits: one line per repo, at the latest commit
  const byRepo = {};
  for (const c of t.commits || []) (byRepo[c.repo] = byRepo[c.repo] || []).push(c);
  for (const [repo, cs] of Object.entries(byRepo)) { cs.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    add(cs[0].at, "Committed", cs.length === 1 ? cs[0].title : `${cs.length} commits — latest: ${cs[0].title}`, cs[0].url, { ref: repo }); }
  const commits = (t.commits || []).length;
  out.sort((a, b) => new Date(b.at) - new Date(a.at));
  const count = (k) => out.filter((x) => x.kind === k).length;
  const parts = [count("Merged") && `merged ${plural(count("Merged"), "PR")}`, count("Reviewed") && `reviewed ${count("Reviewed")}`,
                 count("Closed") && `closed ${plural(count("Closed"), "issue")}`, count("Meeting") && plural(count("Meeting"), "meeting"),
                 commits && plural(commits, "commit")].filter(Boolean);
  return { items: out, upcoming, summary: parts.length ? cap(list(parts)) + "." : "Nothing recorded yet today.", glance: dayGlance(out, claude, commits, byRepo) };
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
// A session is work if the collector says so (work folder, issue key, work word).
// Older data without the flag counts as work, so nothing disappears unexpectedly.
const isWork = (s) => s.work !== false;
/** The day at a glance, one line per source: meetings, Linear, pull requests, git, Claude. */
function dayGlance(items, claude, commits, byRepo) {
  const n = (k) => items.filter((x) => x.kind === k).length;
  const lin = WD.data.linear || {}, now = nowIssues();
  const inProgress = now.filter((i) => i.stateType === "started");
  const rows = [];
  const ms = meetings(), now0 = new Date();
  const later = ms.list.filter((m) => m.s > now0), done = ms.list.filter((m) => m.e <= now0), cur = ms.list.find((m) => m.s <= now0 && now0 < m.e);
  rows.push({ k: "Meetings", wait: !WD.data.calendar, v: ms.error === "no-access" ? "no calendar access — allow it in Settings"
    : calendarStale() ? "calendar out of date — sign in again in Internet Accounts"
    : ms.error ? "calendar unavailable"
    : !ms.list.length ? "none today"
    : [plural(ms.list.length, "meeting"), done.length && `${done.length} done`, cur && `now: ${cur.title}`,
       later[0] && `next: ${later[0].title} at ${clock(later[0].s)}`].filter(Boolean).join(" · ") });
  rows.push({ k: "Linear", v: [n("Closed") && `closed ${plural(n("Closed"), "issue")}`,
    inProgress.length ? `in progress: ${inProgress.slice(0, 2).map((i) => i.id).join(", ")}` : now[0] && `next: ${now[0].id}`].filter(Boolean).join(" · ") || "nothing moved yet" });
  rows.push({ k: "Pull requests", v: [n("Merged") && `merged ${n("Merged")}`, n("Opened") && `opened ${n("Opened")}`, n("Reviewed") && `reviewed ${n("Reviewed")}`].filter(Boolean).join(" · ") || "none yet" });
  rows.push({ k: "Git", v: commits ? `${plural(commits, "commit")} in ${list(Object.keys(byRepo))}` : "no commits yet" });
  rows.push({ k: "Claude", v: claude.length ? `${plural(claude.length, "work session")} — ${claude.slice(0, 2).map((s) => s.title).join(", ")}${claude.length > 2 ? "…" : ""}` : "no work sessions yet" });
  if (lin.error) rows[0].v = "Linear unavailable";
  // before a source has answered, "nothing yet" would be a false calm
  const waiting = [!WD.data.linear, !WD.data.today, !WD.data.today, !WD.data.sessions];
  rows.slice(1).forEach((r, i) => { if (waiting[i]) r.wait = true; });
  return rows.map(({ k, v, wait }) => ({ k, v: wait ? "checking…" : v }));
}
/** Your Linear issues in the order you'd pick them up: In Progress first, then by
 *  priority (Urgent → Low, none last), then the most recently touched. */
function nowIssues() {
  const all = WD.data.linear?.all || [];
  const stage = { started: 0, unstarted: 1, triage: 1, backlog: 2 };
  const pr = (p) => (p ? p : 5);
  return all.filter((i) => i.stateType !== "completed" && i.stateType !== "canceled")
    .sort((a, b) => (stage[a.stateType] ?? 3) - (stage[b.stateType] ?? 3) || pr(a.priority) - pr(b.priority) || String(b.updated).localeCompare(String(a.updated)));
}
function standupDraft() {
  return dayTimeline().items.filter((x) => x.kind !== "Claude").map((x) => `- ${x.kind} ${x.text}${x.ref ? ` (${x.ref})` : ""}`).join("\n");
}

// ── one computation per render ──────────────────────────────────────────────
// alerts() asks workstreams() twice, and the briefing, the columns and the header
// ask again. Inside WD.batch(fn) each judgement below runs once and is shared;
// outside a batch (tests, click handlers) every call computes fresh, as before.
let memoScope = null;
WD.batch = (fn) => { if (memoScope) return fn(); memoScope = new Map(); try { return fn(); } finally { memoScope = null; } };
const memo = (name, f) => function () {
  if (!memoScope || arguments.length) return f.apply(this, arguments);
  if (!memoScope.has(name)) memoScope.set(name, f());
  return memoScope.get(name);
};
alerts = memo("alerts", alerts); briefing = memo("briefing", briefing); workstreams = memo("workstreams", workstreams);
reviewGroups = memo("reviewGroups", reviewGroups); meetings = memo("meetings", meetings); nextStandup = memo("nextStandup", nextStandup);
dayTimeline = memo("dayTimeline", dayTimeline); nowIssues = memo("nowIssues", nowIssues); staleSources = memo("staleSources", staleSources);
