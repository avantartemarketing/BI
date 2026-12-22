/* The pre-announcement check: two days before a launch is announced, its
 * Slack channel is filled in if nobody has, and the deal Airtable holds for
 * it is posted there for the project manager to confirm.
 *
 * Asked by the repository owner on 21 December 2026: "2 days before the
 * announcement date on a launch, if the slack channel isn't populated an AI
 * agent works it out and populates. Then after that it posts a message in
 * the channel saying what the current AA and artist profit per unit is in
 * Airtable, and profit and revenue share, and asks the PM to confirm
 * they're correct."
 *
 * When. A launch is due from two days before its announcement (the page's
 * windowStart) to the announcement day itself, so a day the service was
 * down is caught up; a due day that lands on a weekend moves back to the
 * Friday. The check runs every half hour and acts only on a weekday inside
 * working hours in London (PRELAUNCH_HOURS, default 9-17), so nobody is
 * mentioned at three in the morning. A launch whose announcement is a
 * stand-in (Airtable has none, derived.dates_assumed) is left alone.
 *
 * The channel. A channel saved on the Target setting tab is used as it is.
 * Without one, the finder lists the workspace's public channels, keeps
 * those carrying the artist's name (or the campaign code), and asks the
 * model which is this launch's, with each channel's topic, purpose, size
 * and age. The model gives its best guess and says whether it is sure (the
 * repository owner, 21 December 2026: "it should make its best guess");
 * any channel on the shortlist is taken, saved as the release's channel as
 * if typed on the tab, with who put it there. A guess the model was not
 * sure of is still used, and one line to SLACK_ALERT_CHANNEL says where
 * the figures went and why, so a wrong one is caught. A channel shared
 * with another company is never offered: the figures are internal. Without
 * the model the best guess is the shortest channel carrying the artist's
 * whole name. Only when no channel has anything to do with the artist is
 * nothing posted, and the alert channel is told.
 *
 * The message is slack.composeAirtableEconomicsBlocks: Airtable's own
 * figures for the launch's works (inputs.json's sourced block), so a launch
 * nobody has set up yet is covered. The project manager is the one typed on
 * the tab, else Airtable's PM Slack ID; with neither, they are named
 * without a mention.
 *
 * Once only. What was done is kept in PRELAUNCH_STATE_PATH (default: beside
 * the Slack channels' document, so it sits on the same persistent disk) and
 * the post is also recorded on the release's Slack entry; a launch whose
 * unit economics were already sent, by this check or by the tab's button,
 * is not sent again. PRELAUNCH_CHECK=off switches the whole thing off.
 * tests/prelaunch.mjs runs it against a stand-in Slack and model. */
const fs = require("fs");
const path = require("path");
const slack = require("./slack");

const ROOT = path.resolve(__dirname, "..");
const DATA = () => process.env.APP_DATA_PATH || path.join(ROOT, "data", "app");
const STATE_PATH = () => process.env.PRELAUNCH_STATE_PATH || path.join(path.dirname(slack.STATE_PATH), "prelaunch.json");
const LEAD_DAYS = 2;
const MODEL = process.env.PRELAUNCH_MODEL || process.env.AGENT_MODEL || "claude-opus-5-5";
const FINDER = "the channel finder";

// ---------------------------------------------------------------- when

const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const dayMs = (s) => { const t = Date.parse(String(s).slice(0, 10) + "T00:00:00Z"); return Number.isNaN(t) ? null : t; };
/* The day the check falls due: LEAD_DAYS before the announcement, moved
 * back to the Friday when that is a Saturday or a Sunday. */
function triggerDay(announce) {
  const a = dayMs(announce);
  if (a === null) return null;
  let t = a - LEAD_DAYS * DAY;
  const wd = new Date(t).getUTCDay();
  if (wd === 6) t -= DAY;
  if (wd === 0) t -= 2 * DAY;
  return iso(t);
}
/* due from its trigger day to the announcement day itself */
function isDue(announce, today) {
  const trig = triggerDay(announce);
  return !!trig && today >= trig && today <= String(announce).slice(0, 10);
}
/* London's date, hour and weekday at `now` */
function londonClock(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short",
  }).formatToParts(now).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), weekend: parts.weekday === "Sat" || parts.weekday === "Sun" };
}
function workingHours(clock) {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(String(process.env.PRELAUNCH_HOURS || "9-17"));
  const [from, to] = m ? [Number(m[1]), Number(m[2])] : [9, 17];
  return !clock.weekend && clock.hour >= from && clock.hour < to;
}

// ---------------------------------------------------------------- what the dashboard holds

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
function readSnapshot(id) {
  for (const dir of ["releases", "derived"]) {
    const snap = readJson(path.join(DATA(), dir, `${id}.json`));
    if (snap) return snap;
  }
  return null;
}
/* Every launch not yet announced or announced today, soonest first, as the
 * check reads it: its dates, Airtable's works and project manager. */
function launches(today) {
  const index = readJson(path.join(DATA(), "index.json")) || {};
  const sourced = (readJson(path.join(DATA(), "inputs.json")) || {}).sourced || {};
  const out = [];
  for (const row of index.releases || []) {
    if (!row || !["live", "upcoming"].includes(row.status)) continue;
    const snap = readSnapshot(row.id);
    const announce = snap && snap.windowStart ? String(snap.windowStart).slice(0, 10) : null;
    if (!announce || announce < today) continue;
    const at = (sourced[row.id] || {}).airtable || {};
    const dropped = new Set((((snap.economics || {}).excludedProducts) || []).map((p) => String((p && p.airtable_id) || p)));
    const pm = snap.projectManager || {};
    out.push({
      id: row.id, artist: snap.artist || row.artist || row.id, title: snap.title || "", type: snap.type || row.type || "LE",
      releaseName: snap.releaseName || row.releaseName || row.id, announce,
      assumed: !!(snap.derived && snap.derived.dates_assumed),
      campaignCode: snap.campaignCode || (snap.airtable && snap.airtable.airtable_release) || null,
      works: (at.products || []).filter((p) => p && !dropped.has(String(p.airtable_id))),
      pm: { name: at.project_manager || pm.name || null, slackId: at.pm_slack_id || pm.slackId || null },
    });
  }
  return out.sort((a, b) => (a.announce < b.announce ? -1 : a.announce > b.announce ? 1 : 0));
}

// ---------------------------------------------------------------- what was done

function readState() { return readJson(STATE_PATH()) || {}; }
function note(id, patch) {
  const doc = readState();
  doc[id] = { ...(doc[id] || {}), ...patch, at: new Date().toISOString() };
  const p = STATE_PATH();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p + ".tmp", JSON.stringify(doc, null, 1));
  fs.renameSync(p + ".tmp", p);
  return doc[id];
}

// ---------------------------------------------------------------- the channel finder

const STOP = new Set(["the", "and", "estate", "studio", "foundation", "van", "von", "der", "del", "los", "las"]);
const plain = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const squash = (s) => plain(s).replace(/[^a-z0-9]/g, "");
/* The channels that could be the launch's: those whose name carries the
 * artist's whole name, one of its distinctive words or the campaign code.
 * Channels shared with another company are left out. Best first: the whole
 * name before a word of it, then the shorter name. */
function shortlist(launch, channels, max = 25) {
  const whole = squash(launch.artist);
  const words = plain(launch.artist).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w));
  const code = squash(launch.campaignCode);
  const scored = [];
  for (const c of channels || []) {
    if (!c || !c.name || c.external) continue;
    const name = squash(c.name);
    const score = whole && name.includes(whole) ? 3 : code && code.length >= 6 && name.includes(code) ? 3
      : words.some((w) => name.includes(w)) ? 1 : 0;
    if (score) scored.push({ score, c });
  }
  scored.sort((a, b) => b.score - a.score || a.c.name.length - b.c.name.length);
  return scored.slice(0, max).map((x) => x.c);
}
/* without the model: the best guess is the shortest channel carrying the
 * artist's whole name (the shortlist's order); sure only when it is the one
 * candidate and named for them alone */
function plainPick(launch, candidates) {
  const whole = squash(launch.artist);
  const named = candidates.filter((c) => whole && squash(c.name).includes(whole));
  if (!named.length) return null;
  const sure = candidates.length === 1 && squash(named[0].name) === whole;
  return { channel: named[0].name, sure, reason: sure ? "the only channel carrying the artist's name" : "the shortest channel carrying the artist's name; the model was not available to choose" };
}

const FINDER_SYSTEM = `You match an art launch to the Slack channel its team works in, at Avant Arte, a company that publishes limited editions with artists.

Each artist usually has one channel named for them, where the people working with that artist talk. A launch sometimes has a channel of its own, often with the work's title or the kind of launch in its name ("tl" is a timed launch, "le" a limited edition). An artist's channel is often still named as it was when the deal was being pitched: a channel ending "-pitch" is that artist's working channel, where the team carries on once the deal is signed, and for an artist's estate the channel ending "-estate" is the artist's channel (the repository owner confirmed both on 21 December 2026). Other channels carrying an artist's name are for something else: content work ("-content"), an exhibition, insurance, shipping, a production job (names starting "project-"), or a different launch.

Pick the channel where this launch's own team would expect a question about its pricing and profit split: the launch's own channel when one clearly exists for this launch, otherwise the artist's channel. Choose only from the channels listed, and always give your best guess: name the likeliest channel even when two could be right. Say you are sure only when one channel is plainly right. Answer with no channel only when none of those listed has anything to do with this artist.`;
const FINDER_SCHEMA = {
  type: "object", additionalProperties: false, required: ["channel", "sure", "reason"],
  properties: {
    channel: { type: ["string", "null"], description: "The best guess: a channel's name exactly as listed. Null only when no listed channel has anything to do with the artist." },
    sure: { type: "boolean", description: "True only when the channel is plainly this launch's; false for a best guess." },
    reason: { type: "string", description: "One short sentence a colleague could read." },
  },
};
let client = null;
/* One question to the model, answered as {channel, sure, reason}; null
 * without a key. Injectable for the test (opts.ask). */
async function askModel(launch, candidates) {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const AnthropicSDK = require("@anthropic-ai/sdk");
  const Anthropic = AnthropicSDK.default || AnthropicSDK;
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 2 });
  const lines = candidates.map((c) => `- ${c.name}${c.topic ? ` | topic: ${c.topic}` : ""}${c.purpose ? ` | purpose: ${c.purpose}` : ""} | ${c.members} members | created ${c.created || "unknown"}`);
  const works = launch.works.map((p) => p.name).filter(Boolean).slice(0, 12).join("; ");
  const ask = [
    `Launch: ${launch.releaseName}`,
    `Artist: ${launch.artist}`,
    `Kind: ${launch.type === "TL" ? "timed launch" : "limited edition draw"}`,
    works ? `Works: ${works}` : null,
    launch.campaignCode ? `Campaign code: ${launch.campaignCode}` : null,
    `Announced on: ${launch.announce}`,
    "", "Channels:", ...lines,
  ].filter((l) => l !== null).join("\n");
  const msg = await client.messages.create({
    model: MODEL, max_tokens: 2000, system: FINDER_SYSTEM,
    output_config: { effort: "low", format: { type: "json_schema", schema: FINDER_SCHEMA } },
    messages: [{ role: "user", content: ask }],
  });
  if (msg.stop_reason === "refusal") return { channel: null, sure: false, reason: "the model declined to answer" };
  const text = (msg.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  try { return JSON.parse(text); } catch { return { channel: null, sure: false, reason: "the model's answer could not be read" }; }
}
/* The launch's channel, worked out: {channel, sure, reason, by}, the best
 * guess among the shortlist; {channel: null, reason, candidates} only when
 * no channel has anything to do with the artist. */
async function findChannel(launch, { listChannels = slack.listChannels, ask = askModel } = {}) {
  const candidates = shortlist(launch, await listChannels());
  const names = candidates.map((c) => c.name);
  if (!candidates.length) return { channel: null, reason: "no public channel carries the artist's name", candidates: [] };
  let answer = null;
  try { answer = await ask(launch, candidates); } catch (e) {
    console.warn(`prelaunch: the model could not be asked about ${launch.id} (${String((e && e.message) || e).slice(0, 160)})`);
  }
  if (answer) {
    const pick = names.find((n) => n === String(answer.channel || "").replace(/^#/, ""));
    if (pick && slack.channelNameOk(pick)) return { channel: pick, sure: answer.sure === true, reason: String(answer.reason || "").slice(0, 300), by: "model" };
    // a channel that was never on the shortlist: the name's best guess stands in
    const fallback = answer.channel ? plainPick(launch, candidates) : null;
    if (fallback && slack.channelNameOk(fallback.channel)) return { ...fallback, sure: false, by: "name" };
    return { channel: null, reason: String(answer.reason || "no listed channel fits").slice(0, 300), candidates: names };
  }
  const guess = plainPick(launch, candidates);
  if (guess && slack.channelNameOk(guess.channel)) return { ...guess, by: "name" };
  return { channel: null, reason: "no channel carries the artist's whole name and the model was not available to choose", candidates: names };
}

// ---------------------------------------------------------------- one launch

const link = (id) => (process.env.PUBLIC_URL ? `${process.env.PUBLIC_URL.replace(/\/+$/, "")}/?release=${encodeURIComponent(id)}` : null);
async function alert(text) {
  const channel = process.env.SLACK_ALERT_CHANNEL;
  if (!channel) return;
  try { await slack.postMessage(channel, text); } catch (e) { console.warn(`prelaunch: alert not sent (${String((e && e.message) || e).slice(0, 160)})`); }
}
/* The project manager to ask: the one typed on the tab, looked up; else
 * Airtable's member ID; else their name alone. */
async function projectManager(launch, st) {
  if (st && st.pm) {
    try { return await slack.resolveMention(st.pm); } catch { /* fall through to Airtable's */ }
  }
  if (launch.pm.slackId) return { mention: `<@${launch.pm.slackId}>`, id: launch.pm.slackId, label: launch.pm.name || launch.pm.slackId };
  return launch.pm.name ? { mention: null, label: launch.pm.name } : null;
}
/* What the check does for one launch that is due. With dryRun nothing is
 * saved or posted and the answer says what would be. Returns {id, outcome,
 * ...}: "posted", "already sent", or "held" with the reason. */
async function handle(launch, { dryRun = false, today, deps = {} } = {}) {
  const base = { id: launch.id, release: launch.releaseName, announce: launch.announce };
  const done = readState()[launch.id] || {};
  let st = slack.stateFor(launch.id);
  if (done.postedAt || (st && st.lastEconomicsAt)) return { ...base, outcome: "already sent", channel: st && st.channel };
  const hold = async (reason, extra = {}) => {
    // said once per reason, not every half hour
    if (!dryRun && done.held !== reason) {
      note(launch.id, { held: reason });
      await alert(`Pre-announcement check: nothing posted for ${launch.releaseName} (announcing ${launch.announce}). ${reason}`);
    }
    return { ...base, outcome: "held", reason, ...extra };
  };
  if (launch.assumed) return hold("Airtable has no announcement date for it, so the date on the page is a stand-in.");
  if (!launch.works.length) return hold("No works in Airtable could be matched to it, so there are no figures to confirm.");

  let found = null;
  if (!st || !st.channel) {
    try { found = await findChannel(launch, deps); } catch (e) { return hold(`The channel could not be worked out: ${String((e && e.message) || e)}.`); }
    if (!found.channel) {
      return hold(`Its Slack channel could not be worked out (${found.reason})${found.candidates && found.candidates.length ? `; it could be ${found.candidates.slice(0, 6).map((n) => "#" + n).join(", ")}` : ""}. Set it on the Target setting tab and the figures will follow.`,
        { candidates: found.candidates });
    }
    if (!dryRun) {
      st = slack.setSlack(launch.id, { channel: found.channel }, FINDER);
      note(launch.id, { channel: found.channel, channelReason: found.reason, channelBy: found.by, channelSure: !!found.sure });
    }
  }
  const channel = (st && st.channel) || found.channel;
  const pm = await (dryRun && st && st.pm ? { mention: `@${st.pm}`, label: st.pm } : projectManager(launch, st));
  const { text, blocks } = slack.composeAirtableEconomicsBlocks({
    artist: launch.artist, title: launch.title, announce: launch.announce, products: launch.works, pm, link: link(launch.id), today,
  });
  const out = { ...base, channel, channelFound: found ? { by: found.by, sure: !!found.sure, reason: found.reason } : null, to: pm ? pm.label : null };
  if (dryRun) return { ...out, outcome: "would post", text, blocks };
  try {
    await slack.postMessage(channel, text, blocks);
  } catch (e) {
    return hold(`Slack refused the post to #${channel}: ${String((e && e.message) || e)}.`, { channel });
  }
  note(launch.id, { postedAt: new Date().toISOString(), channel, to: pm ? pm.label : null, held: null });
  slack.recordEconomicsPost(launch.id, "the pre-announcement check");
  if (found && !found.sure) await alert(`Pre-announcement check: the figures for ${launch.releaseName} went to #${channel} on a best guess (${found.reason}). If that is the wrong channel, change it on the Target setting tab.`);
  if (!pm || !pm.mention) await alert(`Pre-announcement check: the figures for ${launch.releaseName} went to #${channel}, but nobody was mentioned: Airtable has no PM Slack ID for it.`);
  return { ...out, outcome: "posted" };
}

// ---------------------------------------------------------------- the run

let running = false;
/* Every launch that is due, one after another. `force` skips the
 * working-hours rule (a dry run, or an admin pressing run). */
async function run({ now = new Date(), dryRun = false, force = false, id = null, deps = {} } = {}) {
  if (process.env.PRELAUNCH_CHECK === "off") return { skipped: "switched off (PRELAUNCH_CHECK=off)", results: [] };
  if (!dryRun && !process.env.SLACK_BOT_TOKEN) return { skipped: "Slack is not connected", results: [] };
  const clock = londonClock(now);
  if (!dryRun && !force && !workingHours(clock)) return { skipped: "outside working hours", results: [] };
  if (running) return { skipped: "a run is under way", results: [] };
  running = true;
  try {
    const results = [];
    for (const launch of launches(clock.date)) {
      if (id ? launch.id !== id : !isDue(launch.announce, clock.date)) continue;
      try { results.push(await handle(launch, { dryRun, today: clock.date, deps })); } catch (e) {
        console.error(`prelaunch: ${launch.id} failed -`, e);
        results.push({ id: launch.id, outcome: "failed", reason: String((e && e.message) || e).slice(0, 300) });
      }
    }
    return { today: clock.date, results };
  } finally { running = false; }
}
/* What is coming: each launch yet to be announced, the day its check falls
 * due, its channel if one is saved and what has been done. */
function status(now = new Date()) {
  const today = londonClock(now).date;
  const done = readState();
  return {
    on: process.env.PRELAUNCH_CHECK !== "off", today,
    launches: launches(today).map((l) => {
      const st = slack.stateFor(l.id) || {};
      const d = done[l.id] || {};
      return { id: l.id, release: l.releaseName, announce: l.announce, due: triggerDay(l.announce), dueNow: isDue(l.announce, today),
        channel: st.channel || null, channelBy: st.updatedBy || null, projectManager: l.pm.name, works: l.works.length,
        sent: d.postedAt || st.lastEconomicsAt || null, held: d.held || null };
    }),
  };
}
function start() {
  if (process.env.PRELAUNCH_CHECK === "off") { console.log("prelaunch: check disabled (PRELAUNCH_CHECK=off)"); return; }
  const tick = () => run().then((r) => {
    for (const x of r.results || []) console.log(`prelaunch: ${x.id} ${x.outcome}${x.channel ? ` #${x.channel}` : ""}${x.reason ? ` - ${x.reason}` : ""}`);
  }).catch((e) => console.error("prelaunch: run crashed -", e));
  // the first look waits for the boot refresh to have built today's pages
  setTimeout(tick, 10 * 60 * 1000).unref();
  setInterval(tick, 30 * 60 * 1000).unref();
  console.log("prelaunch: checking every 30m for launches two days from their announcement");
}

module.exports = { run, status, start, triggerDay, isDue, londonClock, shortlist, findChannel, launches, FINDER };
