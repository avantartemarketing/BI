/* The diagnosis's figures: what the diagnosis sheet shows, drawn.
 *
 * A diagnosis is read as much as it is argued, so the skill
 * (server/agent/skills/diagnose.md) comes with figures made here from the
 * evidence it gathered (server/agent/diagnose.js): the launch's headline
 * numbers, every stage beside what was expected of it, the launch beside the
 * artist's earlier ones, its pace day by day, and where the shortfall comes
 * from. Each is offered to the model by name; it places the ones that show
 * its point with a marker in the answer, and one it does not place is never
 * shown (server/agent/index.js).
 *
 * The numbers are the sheet's own, formatted: nothing is worked out here that
 * the sheet did not already carry, bar a figure's distance from its yardstick.
 * The model writes the argument and never has to copy a number into a table.
 * Each spec is checked like any other figure (server/agent/charts.js). */
"use strict";

const { check } = require("./charts");

const has = (v) => typeof v === "number" && isFinite(v);
const n0 = (v) => (has(v) ? Math.round(v).toLocaleString("en-GB") : "-");
const eur = (v) => (has(v) ? "€" + n0(v) : "-");
/* a rate as people say it: 21%, 7.8%, 0.3% */
function pct(v) {
  if (!has(v)) return "-";
  const p = v * 100, a = Math.abs(p);
  return (a >= 10 ? p.toFixed(0) : a >= 0.095 || a === 0 ? p.toFixed(1).replace(/\.0$/, "") : p.toFixed(2)) + "%";
}
/* how far a figure is from its yardstick, as a fraction; none where the sheet says there is too little to read */
const dev = (now, yard, read) => (read !== "too few to read" && has(now) && has(yard) && yard > 0 ? now / yard - 1 : null);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const plural = (n, one, many) => `${n0(n)} ${n === 1 ? one : many || one + "s"}`;

/* the sheet's first-pass reading as a pill: the word, and whether it is good news */
const READS = { "well short": ["Well short", "bad"], short: ["Short", "warn"], "in line": ["In line", "good"], ahead: ["Ahead", "good"], "too few to read": ["Too few to read", "none"] };
const pill = (read) => (READS[read] ? { label: READS[read][0], tone: READS[read][1] } : null);

/* "York So Good They Named It Once (2025 Q2)" in the room a column head or a line's end has */
function tiny(launch, withQuarter = true) {
  const m = /^(.*?)\s*\((\d{4} Q\d)\)$/.exec(String(launch || ""));
  let t = m ? m[1] : String(launch || "");
  if (t.length > 17) { const cut = t.slice(0, 16); const sp = cut.lastIndexOf(" "); t = (sp > 6 ? cut.slice(0, sp) : cut).trim() + "…"; }
  return m && withQuarter ? `${t} (${m[2].replace(" ", "\u00a0")})` : t;   // the quarter never breaks across lines
}
/* names for lines and columns: the title alone where that tells them apart */
function shortNames(launches) {
  const bare = launches.map((l) => tiny(l, false));
  return launches.map((l, i) => (bare.filter((b) => b === bare[i]).length > 1 ? tiny(l, true) : bare[i]));
}

const stageOf = (sheet, name) => (sheet.stages || []).find((s) => s.stage === name) || null;

/* ---------------------------------------------------------------- the headline */
function headline(sheet) {
  const o = sheet.outcome;
  if (!o || !has(o.now)) return null;
  const r = sheet.release || {};
  const tl = /timed/.test(r.kind || "");
  const signups = /signups/.test(o.counts || "");
  const closed = r.state === "closed";
  const what = signups ? "Signups so far" : closed || /units sold$/.test(o.counts || "") ? "Units sold" : "Sold or spoken for";
  const yard = has(o.plan) ? o.plan : has(o.reference) ? o.reference : null;
  const tone = o.read && READS[o.read] ? READS[o.read][1] : undefined;
  const items = [{
    label: what, value: o.now,
    ...(yard !== null ? { delta: o.now - yard, delta_note: has(o.plan) ? "against the plan by now" : "against similar launches by now", tone: tone === "none" ? undefined : tone, good: "up" } : {}),
  }];
  if (has(o.plan)) items.push({ label: closed ? "Planned" : "Planned by now", value: o.plan, note: has(o.target) && !closed ? `of a ${n0(o.target)} target` : undefined });
  if (has(o.reference)) items.push({ label: "Similar launches", value: o.reference, note: [closed ? null : "by now", has(o.referenceAtClose) && !closed ? `${n0(o.referenceAtClose)} by their close` : has(o.referenceByOpening) ? `${n0(o.referenceByOpening)} by their opening` : null].filter(Boolean).join(", ") || undefined });
  if (has(o.headingFor)) {
    const range = o.likelyRangeAtClose ? String(o.likelyRangeAtClose).replace(/\s*\(.*$/, "") : null;
    items.push({ label: "Heading for", value: o.headingFor, note: range ? `likely ${range}` : has(o.target) ? `of a ${n0(o.target)} target` : undefined,
      ...(has(o.target) ? { delta: o.headingFor - o.target, delta_note: "against the target", good: "up" } : {}) });
  } else if (has(o.target) && closed) items.push({ label: "Target", value: o.target });
  const when = [r.state ? cap(String(r.state).replace(/^live: /, "")) : null, r.todaySoFar ? cap(r.todaySoFar) : null].filter(Boolean).join(" · ");
  return { key: "headline", about: `where the launch stands: ${what.toLowerCase()}, the plan and similar launches by now, and what it is heading for`,
    spec: { type: "tiles", title: tl && signups ? "Where the signups stand" : "Where it stands", subtitle: when || undefined, items } };
}

/* ---------------------------------------------------------------- every stage beside what was expected */
function stages(sheet) {
  const r = sheet.release || {};
  const targeted = !!r.targetsSet;
  const closed = r.state === "closed";
  const rows = [];
  const row = (name, nowText, yardText, d, read, extra) => { rows.push([name, nowText, yardText || "-", d, read ? (typeof read === "string" ? pill(read) : read) : null]); return extra; };
  const told = stageOf(sheet, "Told") || {};
  const e = told.emails || {};
  if (has(e.delivered)) {
    const yard = has(e.plan) ? e.plan : has(e.reference) ? e.reference : null;
    row("Emails delivered", n0(e.delivered), yard !== null ? n0(yard) : null, dev(e.delivered, yard, e.read), e.read);
  }
  const resp = stageOf(sheet, "Responded");
  if (resp) {
    if (resp.opened && has(resp.opened.now)) row("Emails opened", pct(resp.opened.now), has(resp.opened.usual) ? pct(resp.opened.usual) : null, dev(resp.opened.now, resp.opened.usual, resp.opened.read), resp.opened.read);
    if (resp.clicked && has(resp.clicked.now)) row("Emails clicked", pct(resp.clicked.now), has(resp.clicked.usual) ? pct(resp.clicked.usual) : null, dev(resp.clicked.now, resp.clicked.usual, resp.clicked.read), resp.clicked.read);
  }
  const ads = told.ads || {};
  if (has(ads.planByNow) && ads.planByNow > 0 || ads.started) {
    row("Ad spend", eur(ads.spendSoFar || 0), has(ads.planByNow) ? eur(ads.planByNow) : null, dev(ads.spendSoFar || 0, ads.planByNow),
      ads.started ? ads.read : { label: "Not started", tone: "none" });
  }
  const vis = stageOf(sheet, "Visited");
  if (vis && vis.total && has(vis.total.now)) {
    const yard = has(vis.total.plan) ? vis.total.plan : has(vis.total.reference) ? vis.total.reference : null;
    row("Visits", n0(vis.total.now), yard !== null ? n0(yard) : null, dev(vis.total.now, yard, vis.total.read), vis.total.read);
  }
  const look = stageOf(sheet, "Looked at a work");
  if (look && !look.note && look.everythingButAds && has(look.everythingButAds.rate)) {
    const x = look.everythingButAds;
    row("Release page to a work", pct(x.rate), has(x.reference) ? pct(x.reference) : null, dev(x.rate, x.reference, x.read), x.read);
  }
  const ent = stageOf(sheet, "Entered");
  const page = ent && ent.fromAWorkPage && ent.fromAWorkPage.everythingButAds;
  if (page && has(page.rate)) row("Work page to entry", pct(page.rate), has(page.reference) ? pct(page.reference) : null, dev(page.rate, page.reference, page.read), page.read);
  else if (page && has(page.visitors) && page.visitors > 0) row("Work page to entry", `${n0(page.wentOn || 0)} of ${n0(page.visitors)}`, has(page.reference) ? pct(page.reference) : null, null, page.read);
  const su = stageOf(sheet, "Signed up");
  const signupsLead = /signups/.test((sheet.outcome || {}).counts || "");
  if (su && su.total && has(su.total.now) && !signupsLead) row("Signups", n0(su.total.now), null, null, null);
  const bought = stageOf(sheet, "Bought");
  if (bought && bought.fromSignups && has(bought.fromSignups.ordersPerSignup)) {
    const x = bought.fromSignups;
    row("Orders per signup", pct(x.ordersPerSignup), has(x.assumed) ? pct(x.assumed) : null, dev(x.ordersPerSignup, x.assumed, x.read), x.read);
  }
  const o = sheet.outcome || {};
  if (has(o.now)) {
    const yard = has(o.plan) ? o.plan : has(o.reference) ? o.reference : null;
    row(signupsLead ? "Signups so far" : closed ? "Units sold" : "Sold or spoken for", n0(o.now), yard !== null ? n0(yard) : null, dev(o.now, yard, o.read), o.read);
  }
  if (rows.length < 3) return null;
  const yardName = targeted ? (closed ? "Expected" : "Expected by now") : closed ? "Similar launches" : "Similar launches by now";
  return { key: "stages", about: "every stage of the funnel in order, this launch beside what was expected of it by now, how far above or below as a bar, and the sheet's first-pass reading",
    spec: { type: "table", title: targeted ? "Each stage beside what was expected by now" : "Each stage beside similar past launches",
      subtitle: targeted ? "Expected is what the plan has by now, and the usual rate at each step" : "Each of them read at the same point of its own campaign",
      columns: [{ name: "Stage" }, { name: "This launch", align: "right" }, { name: yardName, align: "right" }, { name: "Against it", as: "diff" }, { name: "Reading", as: "status" }],
      rows } };
}

/* ---------------------------------------------------------------- beside the artist's earlier launches */
function earlier(sheet) {
  const c = sheet.comparison || {};
  const list = c.sameArtist || [];
  if (!list.length) return null;
  const r = sheet.release || {};
  const tl = /timed/.test(r.kind || "");
  const names = shortNames(list.map((m) => m.launch));
  const by = (arr) => Object.fromEntries((arr || []).map((x) => [x.launch, x]));
  const vis = stageOf(sheet, "Visited") || {}, look = stageOf(sheet, "Looked at a work") || {}, ent = stageOf(sheet, "Entered") || {}, su = stageOf(sheet, "Signed up") || {}, bought = stageOf(sheet, "Bought") || {};
  const V = by(vis.sameArtist), L = by(look.sameArtist), P = by((ent.fromAWorkPage || {}).sameArtist), E = by(tl ? su.sameArtist : ent.sameArtist), B = by(bought.sameArtist);
  const rows = [];
  const line = (label, mine, f) => { const cells = list.map((m) => f(m.launch, m)); if (cells.some((x) => x && x !== "-") || (mine && mine !== "-")) rows.push([label, mine || "-", ...cells.map((x) => x || "-")]); };
  line("Visits", vis.total && has(vis.total.now) ? n0(vis.total.now) : null, (k) => (V[k] && has(V[k].byThisPoint) ? n0(V[k].byThisPoint) : null));
  if (!tl) {
    const lk = look.everythingButAds, pg = (ent.fromAWorkPage || {}).everythingButAds;
    line("Release page to a work", lk && has(lk.rate) ? pct(lk.rate) : null, (k) => (L[k] && has(L[k].everythingButAds) ? pct(L[k].everythingButAds) : null));
    line("Work page to entry", pg && has(pg.rate) ? pct(pg.rate) : null, (k) => (P[k] && has(P[k].everythingButAds) ? pct(P[k].everythingButAds) : null));
    line("Entries", ent.soFar && has(ent.soFar.entries) ? n0(ent.soFar.entries) : null, (k) => (E[k] && E[k].byThisPoint && has(E[k].byThisPoint.entries) ? n0(E[k].byThisPoint.entries) : null));
    line("Units paid", bought.now && has(bought.now.unitsPaid) ? n0(bought.now.unitsPaid) : null, (k) => (B[k] && has(B[k].unitsPaidByThisPoint) ? n0(B[k].unitsPaidByThisPoint) : null));
  } else {
    line("Signups", su.total && has(su.total.now) ? n0(su.total.now) : null, (k) => (E[k] && E[k].byThisPoint && has(E[k].byThisPoint.signups) ? n0(E[k].byThisPoint.signups) : null));
    const mine = su.total && vis.total && has(su.total.now) && vis.total.now >= 30 ? pct(su.total.now / vis.total.now) : null;
    line("Signups per visit", mine, (k) => (E[k] && E[k].byThisPoint && has(E[k].byThisPoint.signupsPerVisit) ? pct(E[k].byThisPoint.signupsPerVisit) : null));
  }
  if (rows.length < 2) return null;
  const main = tl ? "signups" : "entries";
  const closing = [];
  const pushIf = (label, f) => { const cells = list.map((m) => f(m.launch, m)); if (cells.some((x) => x && x !== "-")) closing.push([label, "-", ...cells.map((x) => x || "-")]); };
  pushIf(`Share of its ${main} in by this point`, (k) => (E[k] && E[k].shareOfFinalByThisPoint && has(E[k].shareOfFinalByThisPoint[main]) ? pct(E[k].shareOfFinalByThisPoint[main]) : null));
  pushIf(`${cap(main)} by the ${tl ? "opening" : "close"}`, (k) => (E[k] && E[k].final && has(E[k].final[main]) ? n0(E[k].final[main]) : null));
  pushIf("Units sold", (k, m) => { const u = tl ? (B[k] || {}).units : m.finalUnits; return has(u) ? (has(m.edition) && !tl ? `${n0(u)} of ${n0(m.edition)}` : n0(u)) : null; });
  if (closing.length) rows.push({ section: "How each one ended" }, ...closing);
  const facts = [];
  if (list.some((m) => has(m.edition)) || has(r.edition)) facts.push(["Edition", has(r.edition) ? n0(r.edition) : "-", ...list.map((m) => (has(m.edition) ? n0(m.edition) : "-"))]);
  if (list.some((m) => has(m.price)) || has(r.unitPrice)) facts.push(["Price", has(r.unitPrice) ? eur(r.unitPrice) : "-", ...list.map((m) => (has(m.price) ? eur(m.price) : "-"))]);
  const mineDays = /of (\d+)/.exec(r.state || "");
  if (list.some((m) => has(m.campaignDays))) facts.push([tl ? "Days to the opening" : "Campaign", mineDays ? `${mineDays[1]} days` : "-", ...list.map((m) => (has(m.campaignDays) ? `${n0(m.campaignDays)} days` : "-"))]);
  if (facts.length) rows.push({ section: "What differs" }, ...facts);
  const artist = r.artist || "the artist";
  return { key: "earlier", about: `this launch beside ${artist}'s ${plural(list.length, "earlier launch", "earlier launches")} at the same point of each campaign, then how each ended and what differs between them`,
    spec: { type: "table", title: `Beside ${artist}'s earlier launch${list.length === 1 ? "" : "es"}`,
      subtitle: c.point ? `Each read at ${String(c.point).replace(/^the same share of each campaign as this one has run/, "the same point of its own campaign")}` : undefined,
      columns: [{ name: "By this point" }, { name: "This\u00a0launch", align: "right" }, ...names.map((n) => ({ name: n, align: "right" }))],
      rows, highlight_column: 1 } };
}

/* ---------------------------------------------------------------- the pace, day by day */
function paceFigures(sheet, pace) {
  if (!pace || !pace.self) return [];
  const r = sheet.release || {};
  const artist = r.artist || "the artist";
  const names = shortNames(pace.earlier.map((m) => m.launch));
  const x = pace.days.map((d) => `Day ${d}`);
  const out = [];
  const add = (f, key, word, about) => {
    const mine = pace.self[f];
    if (!mine || !mine.some((v) => has(v) && v > 0) && !pace.earlier.some((m) => m[f].some((v) => v > 0))) return;
    const series = [{ name: "This launch", values: mine, style: "actual" }];
    pace.earlier.forEach((m, i) => series.push({ name: names[i], values: m[f], style: "comparison" }));
    const withRef = pace.ref && pace.earlier.length <= 1;
    if (withRef) series.push({ name: `Similar past launches (middle of ${pace.ref.launches})`, values: pace.ref[f].median, style: "benchmark" });
    if (series.length < 2) return;
    const against = pace.earlier.length ? `${artist}'s earlier launch${pace.earlier.length === 1 ? "" : "es"}` : "similar past launches";
    out.push({ key, about,
      spec: { type: "line", title: `${word} so far, beside ${against}`,
        subtitle: `Running total by day of this campaign. Each other launch is read at the same point of its own${pace.wholeCampaign ? "" : `; the first ${pace.days[pace.days.length - 1]} days of ${pace.of}`}`,
        x, series, end_labels: true,
        ...(withRef ? { band: { name: "Their middle half", low: pace.ref[f].low, high: pace.ref[f].high } } : {}),
        ...(pace.today !== null && pace.today < pace.days[pace.days.length - 1] ? { marks: [{ at: `Day ${pace.today}`, label: "Today" }] } : {}),
        source: "Each launch's own day-by-day figures" } });
  };
  const mainWord = pace.main === "signups" ? "Signups" : "Entries";
  add("main", "pace_" + pace.main, mainWord, `${mainWord.toLowerCase()} day by day as a running total, this launch against the others at the same point: the picture of whether it is keeping pace`);
  add("visits", "pace_visits", "Visits", "visits day by day as a running total, this launch against the others at the same point");
  if (pace.kind === "LE") add("units", "pace_units", "Units paid", "units paid day by day as a running total, this launch against the others at the same point");
  return out;
}

/* ---------------------------------------------------------------- where the gap comes from */
const PART_WORDS = { "visits, ads apart": "Visits (ads apart)", "what those visits turned into": "What those visits turned into", "ad spend, more or less than planned": "Ad spend against the plan", "what the ads returned for the spend": "What the ads returned" };
function gapFigures(sheet) {
  const g = sheet.gap;
  if (!g) return [];
  const unit = /signups/.test(g.unit || "") ? "signups" : "units";
  const vsPlan = !!g.againstPlan;
  const side = vsPlan ? g.againstPlan : g.againstReference;
  const yard = vsPlan ? "the plan" : "similar past launches";
  const out = [];
  if (side && has(side.total) && Array.isArray(side.parts) && side.parts.some((p) => has(p[unit]) && p[unit] !== 0)) {
    const parts = side.parts.filter((p) => has(p[unit]));
    const t = Math.round(side.total);
    out.push({ key: "gap", about: `the ${unit} gained or lost so far against ${yard}, split between visits, what the visits turned into, and the ads: how much of the gap each carries`,
      spec: { type: "diverging", title: t === 0 ? `Level with ${yard}: what gained and what lost` : `Where the ${n0(Math.abs(t))} ${unit} ${t < 0 ? "behind" : "ahead"} come from`,
        subtitle: `${cap(unit)} gained or lost so far against ${yard}`,
        x: parts.map((p) => PART_WORDS[p.part] || cap(p.part)), series: [{ name: `${cap(unit)} against ${yard}`, values: parts.map((p) => p[unit]) }],
        baseline: vsPlan ? "Plan" : "Similar launches", format: "number" } });
  }
  const ch = (g.byChannel || []).map((c) => ({ name: c.channel, v: vsPlan ? c.net : c.netAgainstReference })).filter((c) => has(c.v));
  if (ch.length > 1 && ch.some((c) => Math.abs(c.v) >= 0.5)) {
    out.push({ key: "gap_by_channel", about: `the same gap channel by channel: the ${unit} each channel has gained or lost against ${yard}`,
      spec: { type: "diverging", title: `${cap(unit)} gained or lost, channel by channel`, subtitle: `So far, against ${yard}. Ads are read as one figure: what was spent and what it returned together`,
        x: ch.map((c) => c.name), series: [{ name: `${cap(unit)} against ${yard}`, values: ch.map((c) => Math.round(c.v * 10) / 10) }], baseline: vsPlan ? "Plan" : "Similar launches", format: "number" } });
  }
  return out;
}

/* ---------------------------------------------------------------- the channels, the emails, the works, the ads */
function channelTables(sheet) {
  const r = sheet.release || {};
  const targeted = !!r.targetsSet;
  const yardName = targeted ? "Expected by now" : "Similar launches";
  const out = [];
  const vis = stageOf(sheet, "Visited");
  if (vis && Array.isArray(vis.byChannel) && vis.byChannel.length > 1) {
    const rows = vis.byChannel.map((c) => { const yard = has(c.plan) ? c.plan : has(c.reference) ? c.reference : null; return [c.channel, has(c.now) ? c.now : null, yard !== null ? n0(yard) : "-", dev(c.now, yard, c.read), pill(c.read)]; });
    out.push({ key: "visits_by_channel", about: "visits channel by channel beside what was expected of each by now",
      spec: { type: "table", title: "Visits, channel by channel", subtitle: `So far, beside ${targeted ? "what the plan has by now" : "similar past launches at the same point"}`,
        columns: [{ name: "Channel" }, { name: "Visits", format: "number", as: "bar" }, { name: yardName, align: "right" }, { name: "Against it", as: "diff" }, { name: "Reading", as: "status" }], rows } });
  }
  const bought = stageOf(sheet, "Bought");
  const per = bought && bought.perVisitByChannel;
  if (Array.isArray(per) && per.length > 1 && per.some((c) => has(c.now) && c.now > 0)) {
    const rows = per.map((c) => { const yard = has(c.plan) ? c.plan : has(c.reference) ? c.reference : null; return [c.channel, has(c.now) ? pct(c.now) : "-", yard !== null ? pct(yard) : "-", dev(c.now, yard, c.read), pill(c.read)]; });
    out.push({ key: "sold_per_visit", about: "what visits turned into, channel by channel: units sold or spoken for per visit beside the usual rate",
      spec: { type: "table", title: "What visits turned into, channel by channel", subtitle: "Units sold or spoken for per visit, beside the usual rate for each channel",
        columns: [{ name: "Channel" }, { name: "This launch", align: "right" }, { name: "Usual", align: "right" }, { name: "Against it", as: "diff" }, { name: "Reading", as: "status" }], rows } });
  }
  const su = stageOf(sheet, "Signed up");
  if (su && Array.isArray(su.byChannel) && su.byChannel.length > 1) {
    const rows = su.byChannel.map((c) => { const yard = has(c.plan) ? c.plan : has(c.reference) ? c.reference : null; return [c.channel, has(c.signups) ? c.signups : null, yard !== null ? n0(yard) : "-", has(c.perVisit) ? pct(c.perVisit) : "-", has(c.perVisitReference) ? pct(c.perVisitReference) : "-", pill(c.read)]; });
    out.push({ key: "signups_by_channel", about: "signups channel by channel, with each channel's signups per visit beside the usual rate",
      spec: { type: "table", title: "Signups, channel by channel", subtitle: "So far. The reading is each channel's signups per visit against similar past launches",
        columns: [{ name: "Channel" }, { name: "Signups", format: "number", as: "bar" }, { name: yardName, align: "right" }, { name: "Per visit", align: "right" }, { name: "Usual", align: "right" }, { name: "Reading", as: "status" }], rows } });
  }
  return out;
}

/* a send's name without the code the email tool files it under: "181126_GEN_Artist_TL_26 - Announcement" -> "Announcement" */
const sendName = (name) => { const s = String(name || "Send"); const m = /^(\S*_\S*)\s+-\s+(.+)$/.exec(s); return m ? m[2] : s; };

function emailsTable(sheet) {
  const told = stageOf(sheet, "Told");
  const list = told && told.emails && told.emails.list;
  if (!Array.isArray(list) || !list.length) return null;
  const resp = stageOf(sheet, "Responded") || {};
  const usual = [resp.opened && has(resp.opened.usual) ? `${pct(resp.opened.usual)} opened` : null, resp.clicked && has(resp.clicked.usual) ? `${pct(resp.clicked.usual)} clicked` : null].filter(Boolean).join(" and ");
  const day = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || "")); return m ? `${Number(m[3])} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1]}` : "-"; };
  return { key: "emails", about: "the emails sent so far, one row a send: when, how many were delivered, and the share opened and clicked",
    spec: { type: "table", title: "The emails so far", subtitle: usual ? `A launch's emails usually run at ${usual}` : undefined,
      columns: [{ name: "Send" }, { name: "Sent", align: "right" }, { name: "Delivered", format: "number", as: "bar" }, { name: "Opened", format: "percent", align: "right" }, { name: "Clicked", format: "percent", align: "right" }],
      rows: list.map((s) => [sendName(s.name), day(s.date), has(s.delivered) ? s.delivered : null, has(s.opened) ? s.opened : null, has(s.clicked) ? s.clicked : null]) } };
}

function worksTable(sheet) {
  const w = stageOf(sheet, "Which work");
  if (!w || !Array.isArray(w.works) || w.works.length < 2) return null;
  const targeted = !!(sheet.release || {}).targetsSet;
  return { key: "works", about: "the works one by one: edition, units paid, what the entries in hand are likely to add, and what was expected of each by now",
    spec: { type: "table", title: "Work by work",
      columns: [{ name: "Work" }, { name: "Edition", format: "number", align: "right" }, { name: "Paid", format: "number", align: "right" }, { name: "Likely from entries", format: "number", align: "right" }, { name: targeted ? "Expected by now" : "Similar launches", format: "number", align: "right" }, { name: "Reading", as: "status" }],
      // whole units: a share of an entry in hand, or of a plan, is not something to read out
      rows: w.works.map((x) => [x.work, has(x.edition) ? x.edition : null, has(x.paid) ? x.paid : null, has(x.likelyFromEntries) ? Math.round(x.likelyFromEntries) : null, has(x.planByNow) ? Math.round(x.planByNow) : has(x.referenceByNow) ? Math.round(x.referenceByNow) : null, pill(x.read)]) } };
}

function adsTiles(sheet) {
  const a = sheet.ads;
  if (!a || !a.started) return null;
  const items = [];
  if (has(a.spendSoFar)) items.push({ label: "Ad spend so far", value: a.spendSoFar, format: "euro", ...(has(a.planByNow) ? { delta: a.spendSoFar - a.planByNow, delta_format: "euro", delta_note: "against the plan by now" } : {}),
    note: has(a.budgetForTheCampaign) ? `of a ${eur(a.budgetForTheCampaign)} budget` : has(a.budgetBeforeTheWindow) ? `of ${eur(a.budgetBeforeTheWindow)} before sales open` : undefined });
  const cost = a.costPerEntry || a.costPerSignup;
  const costWord = a.costPerEntry ? "Cost per entry" : "Cost per signup";
  if (cost && has(cost.now)) { const yard = has(cost.plan) ? cost.plan : has(cost.reference) ? cost.reference : null;
    items.push({ label: costWord, value: cost.now, format: "euro", ...(yard !== null ? { delta: cost.now - yard, delta_format: "euro", delta_note: has(cost.plan) ? "against the plan" : "against similar launches", good: "down" } : {}), note: has(cost.lastThreeDays) ? `${eur(cost.lastThreeDays)} over the last three days` : undefined }); }
  const back = a.profitBackPerEuro;
  if (back && has(back.now)) items.push({ label: "Profit back per €1 of ads", value: `€${back.now.toFixed(2)}`, ...(has(back.aim) ? { delta: back.now - back.aim, delta_format: "euro", delta_note: `against an aim of €${back.aim.toFixed(2)}`, good: "up" } : {}) });
  if (items.length < 2) return null;
  return { key: "ads", about: "the ads so far: what has been spent against the plan, what an entry or signup is costing, and the profit back per euro",
    spec: { type: "tiles", title: "The ads so far", items } };
}

/* Every figure the sheet can draw, in the order a diagnosis reads: [{ key, about, spec }]. A figure whose
 * numbers the sheet does not carry is left out, and so is one that will not pass the check. */
function diagnosisFigures(sheet, pace) {
  if (!sheet || sheet.nothingYet) return [];
  const made = [];
  const add = (f) => { for (const x of [].concat(f || [])) if (x) made.push(x); };
  const safe = (fn) => { try { add(fn()); } catch { /* a figure the sheet cannot fill is skipped */ } };
  safe(() => headline(sheet));
  safe(() => stages(sheet));
  safe(() => earlier(sheet));
  safe(() => paceFigures(sheet, pace));
  safe(() => gapFigures(sheet));
  safe(() => channelTables(sheet));
  safe(() => emailsTable(sheet));
  safe(() => worksTable(sheet));
  safe(() => adsTiles(sheet));
  const out = [];
  for (const f of made) { try { out.push({ key: f.key, about: f.about, spec: check(f.spec) }); } catch { /* skipped */ } }
  return out;
}

module.exports = { diagnosisFigures, tiny, shortNames, pct };
