/* The Instagram page (?view=social): @avant.arte's organic performance from
 * the weekly Emplifi and Meta exports (etl/social.py, docs/SOCIAL.md). It
 * reads one file, /api/social, and works everything out here: the 2027 Q1
 * OKRs (objective 06, organic audience growth), the strategy deck's quarter
 * by quarter charts, an explorer to set metrics side by side, the content
 * categories compared, campaigns, competitors and the posts still waiting
 * for an Emplifi label. Carousels are orange and reels taupe, as on the
 * strategy slides. */
import React, { useEffect, useMemo, useState } from "react";
import { Card, Head, Seg } from "./ui.jsx";
import { BarChart, COL, Frame, HBarChart, LineChart, box, labX, labY, lk, niceAxis, noTip, sw, tipAt, useW } from "./charts.jsx";
import { Hamburger, Insta, Lines, People, Target, Trend } from "./icons.jsx";
import "./cards.css";

/* the quarter's targets: change here for the next quarter (docs/SOCIAL.md) */
export const TARGETS = { quarter: "Q1 2027", follows: 41400, eng: 20200, posts: 9, seriesMed: 1000, seriesTests: 3, seriesMinPosts: 3 };
const PIVOT = "2026-3";   // the move to hook-led carousels

const C = { car: "#e8915a", reel: "#b3a89c", img: "#6b635b", camp: COL.IND, acq: COL.GREEN, unl: COL.SOFT };
const FMT_COL = { Carousel: C.car, Reel: C.reel, Image: C.img };
const CAT_COL = { NT: C.car, Campaign: C.camp, "Artist acquisition": C.acq };

/* 41400 -> 41.4k, 1234567 -> 1.23m */
export const k = (v) => {
  if (v == null || Number.isNaN(v)) return "-";
  const a = Math.abs(v);
  if (a >= 1e6) return `${+(v / 1e6).toFixed(2)}m`;
  if (a >= 1e4) return `${+(v / 1e3).toFixed(1)}k`;
  if (a >= 1e3) return `${+(v / 1e3).toFixed(2)}k`;
  return Math.round(v).toLocaleString("en-GB");
};
const signed = (v) => (v > 0 ? "+" : v < 0 ? "-" : "") + k(Math.abs(v));
const median = (a) => {
  const s = a.filter((v) => v != null).sort((x, y) => x - y);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sum = (a) => a.reduce((t, v) => t + (v || 0), 0);
const qlab = (key) => { const [y, q] = key.split("-"); return `Q${q} ${y.slice(2)}`; };
const DAY = 864e5;
const dayOf = (iso) => Date.parse(iso + "T00:00:00Z");
const longDate = (iso) => new Date(dayOf(iso)).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shortDate = (iso) => new Date(dayOf(iso)).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const mlab = (m) => new Date(dayOf(m + "-01")).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
const Sect = ({ children, icon }) => <h2 className="wide sect">{icon}<span className="sn">{children}</span></h2>;
const Note = ({ children }) => <div className="sc-note">{children}</div>;
const ax = (top) => niceAxis(top * 1.08 || 1, 3);

/* ---------------------------------------------------------------- the sums */
function okrOf(posts, asOf) {
  const qk = posts[posts.length - 1].qkey;
  const [y, q] = qk.split("-").map(Number);
  const qStart = Date.UTC(y, (q - 1) * 3, 1);
  const weeks = Math.max(1, (dayOf(asOf) - qStart) / (7 * DAY) + 1 / 7);
  const nt = posts.filter((p) => p.qkey === qk && p.category === "NT");
  const follows = sum(nt.map((p) => p.follows));
  const series = seriesOf(posts);
  return {
    qk, qStart, weeks, nt, follows, pace: follows / weeks,
    medEng: median(nt.map((p) => p.engagements || 0)),
    perWeek: nt.length / weeks,
    seriesTested: series.length,
    seriesHit: series.filter((s) => s.posts >= TARGETS.seriesMinPosts && s.med >= TARGETS.seriesMed).length,
  };
}
function seriesOf(posts) {
  const by = {};
  posts.filter((p) => p.category === "NT" && p.format === "Carousel" && p.series && p.follows != null)
    .forEach((p) => { (by[p.series] = by[p.series] || []).push(p); });
  return Object.entries(by).map(([name, v]) => ({ name, posts: v.length, med: median(v.map((p) => p.follows)), best: Math.max(...v.map((p) => p.follows)) }))
    .sort((a, b) => b.med - a.med);
}
const periodOf = (p, per) => (per === "week" ? p.week : per === "month" ? p.month : p.qkey);
const perLab = (key, per) => (per === "week" ? shortDate(key) : per === "month" ? mlab(key) : qlab(key));
const stat = (vals, how) => (how === "total" ? sum(vals) : how === "median" ? median(vals) : vals.length ? sum(vals) / vals.length : null);
const rolling = (vals, n = 4) => vals.map((_, i) => (i < n - 1 ? null : sum(vals.slice(i - n + 1, i + 1)) / n));
/* every tick label for a short axis, about six for a long one */
const ticksFor = (labels) => { const step = Math.max(1, Math.ceil(labels.length / 6)); return labels.map((l, i) => [i, l]).filter(([i]) => i % step === 0); };

/* ---------------------------------------------------------------- a dot plot
 * points: [{ t (day number), v, color, title, rows }] on a time axis; lines:
 * [{ v, color, da, name }] across it. sqrt: a square-root scale, so a few
 * big posts don't flatten the rest. */
function Dots({ H = 250, L = 44, R = 10, T = 10, B = 26, points, lines = [], ymax, yticks, sqrt, xticks, aria, legend }) {
  const [ref, W] = useW();
  const [hover, setHover] = useState(null);
  const o = { W, H, L, R, T, B };
  const ts = points.map((p) => p.t);
  const t0 = Math.min(...ts) - 2, t1 = Math.max(...ts) + 2;
  const x = (t) => L + ((t - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const f = sqrt ? Math.sqrt : (v) => v;
  const y = (v) => T + (1 - f(Math.max(0, v)) / f(ymax)) * (H - T - B);
  const paths = [], labs = [], hits = [];
  let g = "";
  yticks.forEach((t) => { g += `M${L} ${(y(t) + 0.5).toFixed(1)}H${W - R}`; labs.push(labY(o, k(t), L - 8, y(t))); });
  paths.push({ d: g, st: COL.GRID, sw: 1 });
  (xticks || []).forEach(([t, l]) => labs.push(labX(o, l, x(t), H - B + 9)));
  lines.forEach((ln) => paths.push({ d: `M${L} ${y(ln.v).toFixed(1)}H${W - R}`, st: ln.color, sw: 1.5, da: ln.da || "none" }));
  const tip = hover == null ? noTip : tipAt(o, x(points[hover].t), points[hover].title, points[hover].rows);
  points.forEach((p, i) => hits.push({ s: box(o, x(p.t) - 5, y(Math.min(p.v, ymax)) - 5, 10, 10), e: () => setHover(i) }));
  return (
    <Frame o={o} paths={paths} labs={labs} hits={hits} tip={tip} legend={legend} aria={aria} setHover={setHover} plotRef={ref}>
      {points.map((p, i) => <circle key={i} cx={x(p.t)} cy={y(Math.min(p.v, ymax))} r={hover === i ? 5 : 3.5} fill={p.color} fillOpacity={0.85} stroke="#fff" strokeWidth="1" />)}
    </Frame>
  );
}

/* ---------------------------------------------------------------- the OKRs */
function Tile({ title, v, u, target, ok, okText, badText, aside }) {
  return (
    <Card title={title}>
      <Head v={v} u={u} deltas={[ok == null ? null : { t: ok ? okText : badText, dir: ok ? "up" : "dn" }]} />
      <div className="sc-sub">Target {target}{aside ? <> · {aside}</> : null}</div>
    </Card>
  );
}

function Okrs({ posts, asOf, okr }) {
  const proj = okr.pace * 13;
  const gapEng = okr.medEng - TARGETS.eng, gapVol = okr.perWeek - TARGETS.posts;
  return (
    <>
      <div className="wide sc-tiles">
        <Tile title="NT follows, quarter to date" v={k(okr.follows)} target={`${k(TARGETS.follows)} a quarter`}
          ok={proj >= TARGETS.follows} okText={`on pace for ${k(proj)}`} badText={`on pace for ${k(proj)}`} />
        <Tile title="Median NT engagements" v={k(okr.medEng)} target={k(TARGETS.eng)}
          ok={gapEng >= 0} okText={`${k(gapEng)} above`} badText={`${k(-gapEng)} below`}
 aside="every post counted; each upload updates them" />
        <Tile title="NT posts per week" v={okr.perWeek.toFixed(1)} target={`${TARGETS.posts} a week`}
          ok={gapVol >= 0} okText="on target" badText={`${(-gapVol).toFixed(1)} a week short`}
          aside={`${(okr.perWeek / 7).toFixed(2)} a day, against today's aim of 1`} />
        <Tile title="Series at 1,000+ follows" v={String(okr.seriesHit)} u={`of ${okr.seriesTested} tested`}
          target={`${TARGETS.seriesTests}+ tested, 1+ hitting`} ok={okr.seriesHit >= 1 && okr.seriesTested >= TARGETS.seriesTests}
          okText="met" badText={okr.seriesTested >= TARGETS.seriesTests ? "none at 1,000 yet" : `${TARGETS.seriesTests - okr.seriesTested} more to test`} />
      </div>
      <CumFollows posts={posts} asOf={asOf} okr={okr} />
      <WeeklyVolume posts={posts} asOf={asOf} />
      <EngDots okr={okr} />
      <SeriesDots posts={posts} />
    </>
  );
}

function CumFollows({ posts, asOf, okr }) {
  const [y, q] = okr.qk.split("-").map(Number);
  const prevStart = Date.UTC(q === 1 ? y - 1 : y, q === 1 ? 9 : (q - 2) * 3, 1);
  const prevKey = q === 1 ? `${y - 1}-4` : `${y}-${q - 1}`;
  const cum = (key, start, upto) => {
    const nt = posts.filter((p) => p.qkey === key && p.category === "NT");
    return Array.from({ length: 14 }, (_, i) => (i > upto ? null : sum(nt.filter((p) => Math.floor((dayOf(p.date) - start) / (7 * DAY)) < i).map((p) => p.follows))));
  };
  const now = cum(okr.qk, okr.qStart, Math.min(13, Math.ceil(okr.weeks)));
  const last = cum(prevKey, prevStart, 13);
  const pace = Array.from({ length: 14 }, (_, i) => (TARGETS.follows * i) / 13);
  const { ymax, ticks } = ax(Math.max(TARGETS.follows, ...last.filter(Boolean)));
  return (
    <Card title="NT follows this quarter against the pace needed">
      <LineChart n={14} ymax={ymax} yticks={ticks} yfmt={k} xticks={[0, 4, 8, 13].map((i) => [i, `wk ${i}`])}
        series={[
          { name: `${qlab(okr.qk)} so far`, color: C.car, vals: now, area: true, value: k(okr.follows) },
          { name: qlab(prevKey), color: C.reel, vals: last, value: k(last[13]) },
          { name: `Target pace (${k(TARGETS.follows)})`, color: COL.INK, vals: pace, w: 1.5, da: "4 4" },
        ]}
        dotAt={(i) => now[i]} title={(i) => `After week ${i}`}
        rows={(i) => [{ n: qlab(okr.qk), v: k(now[i]), k: sw(C.car) }, { n: qlab(prevKey), v: k(last[i]), k: sw(C.reel) }, { n: "Target pace", v: k(pace[i]), k: lk(COL.INK, "dashed") }]}
        aria="Cumulative follows from NT posts by week of the quarter, against the target pace" />
      <Note>Follows count once per post, in the week it went out. The newest posts keep adding follows for about a week.</Note>
    </Card>
  );
}

function WeeklyVolume({ posts, asOf }) {
  const end = dayOf(asOf), mon = end - ((new Date(end).getUTCDay() + 6) % 7) * DAY;
  const weeks = Array.from({ length: 26 }, (_, i) => new Date(mon - (25 - i) * 7 * DAY).toISOString().slice(0, 10));
  const cnt = weeks.map((w) => {
    const nt = posts.filter((p) => p.week === w && p.category === "NT");
    const c = (f) => nt.filter((p) => p.format === f).length;
    return { Carousel: c("Carousel"), Reel: c("Reel"), Image: nt.length - c("Carousel") - c("Reel"), all: nt.length };
  });
  const { ymax, ticks } = ax(Math.max(TARGETS.posts, ...cnt.map((c) => c.all)));
  return (
    <Card title="NT posts each week">
      <BarChart overlay gw={0.7} ymax={ymax} yticks={ticks} cats={weeks.map(shortDate)} xlab={ticksFor(weeks.map(shortDate)).filter(([i]) => i % 5 === 0)}
        series={[
          { name: "Carousels", color: C.car, vals: cnt.map((c) => c.all) },
          { name: "Reels", color: C.reel, vals: cnt.map((c) => c.Reel + c.Image) },
          { name: "Images", color: C.img, vals: cnt.map((c) => c.Image || null) },
        ]}
        refs={[{ name: `Target (${TARGETS.posts})`, color: COL.INK, da: "3 3", vals: weeks.map(() => TARGETS.posts) }, { name: "Today's aim, 1 a day", color: COL.GREY, da: "1 4", vals: weeks.map(() => 7) }]}
        title={(i) => `Week of ${shortDate(weeks[i])}`}
        rows={(i) => [{ n: "Carousels", v: cnt[i].Carousel, k: sw(C.car) }, { n: "Reels", v: cnt[i].Reel, k: sw(C.reel) }, { n: "Images", v: cnt[i].Image, k: sw(C.img) }, { n: "All NT", v: cnt[i].all }]}
        aria="NT posts per week for the last 26 weeks by format, against the weekly target" />
    </Card>
  );
}

function EngDots({ okr }) {
  const pts = okr.nt.filter((p) => p.engagements != null).map((p) => ({
    t: dayOf(p.date) / DAY, v: p.engagements, color: FMT_COL[p.format] || C.img,
    title: `${shortDate(p.date)} · ${p.format}`, rows: [{ n: "Engagements", v: k(p.engagements) }, { n: p.caption.slice(0, 38) + "...", v: "" }],
  }));
  if (!pts.length) return null;
  const { ymax, ticks } = ax(Math.max(TARGETS.eng, ...pts.map((p) => p.v)));
  const months = [...new Set(okr.nt.map((p) => p.month))];
  return (
    <Card title="Engagements on each NT post this quarter">
      <Dots points={pts} ymax={ymax} yticks={ticks}
        xticks={months.map((m) => [dayOf(m + "-01") / DAY, mlab(m)]).filter(([t]) => t >= Math.min(...pts.map((p) => p.t)))}
        lines={[{ v: okr.medEng, color: COL.DARK, name: "Median so far" }, { v: TARGETS.eng, color: COL.INK, da: "4 4", name: "Target median" }]}
        legend={[{ n: "Carousel", k: sw(C.car) }, { n: "Reel", k: sw(C.reel) }, { n: "Median so far", v: k(okr.medEng), k: lk(COL.DARK) }, { n: "Target median", v: k(TARGETS.eng), k: lk(COL.INK, "dashed") }]}
        aria="Engagements per NT post this quarter with the median and target lines" />
      <Note>One viral post moves the average but not the median.</Note>
    </Card>
  );
}

/* the window the carousel chart shows: the latest month, quarter or year in the exports, or everything since follows begin */
const WINDOWS = [["month", "This month"], ["quarter", "This quarter"], ["year", "This year"], ["all", "All time"]];
function SeriesDots({ posts }) {
  const [win, setWin] = useState("quarter");
  const last = posts[posts.length - 1].date;
  const start = win === "all" ? "2025-01-01" : win === "year" ? last.slice(0, 4) + "-01-01" : win === "month" ? last.slice(0, 7) + "-01"
    : `${last.slice(0, 4)}-${String(Math.floor((+last.slice(5, 7) - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;
  const inWin = posts.filter((p) => p.date >= start);
  const car = inWin.filter((p) => p.category === "NT" && p.format === "Carousel" && p.follows != null);
  const series = seriesOf(inWin);
  const pts = car.map((p) => ({
    t: dayOf(p.date) / DAY, v: p.follows, color: p.series ? C.car : C.unl,
    title: `${shortDate(p.date)}${p.series ? " · " + p.series : ""}`, rows: [{ n: "Follows", v: k(p.follows) }, { n: p.caption.slice(0, 38) + "...", v: "" }],
  }));
  const top = Math.max(1000, ...pts.map((p) => p.v));
  const ymax = Math.ceil(top / 1000) * 1000;
  // the x axis: years over all time, months over a year or a quarter, weeks within a month
  const xt = win === "all" ? ["2025", "2026", "2027"].filter((y) => `${y}-01-01` <= last).map((y) => [dayOf(`${y}-01-01`) / DAY, y])
    : win === "month" ? car.filter((p, i, a) => i === 0 || p.week !== a[i - 1].week).map((p) => [dayOf(p.date) / DAY, shortDate(p.date)])
    : [...new Set(car.map((p) => p.month))].map((m) => [Math.max(dayOf(m + "-01"), dayOf(car[0].date)) / DAY, mlab(m)]);
  return (
    <Card title="Follows per NT carousel">
      <div className="sc-segs"><Seg label="Window" value={win} onChange={setWin} options={WINDOWS} /></div>
      {pts.length === 0 ? <div className="sc-muted">No NT carousels with follows in this window yet.</div> : <Dots sqrt points={pts} ymax={ymax} yticks={[0, 100, 500, 1000, ymax > 3000 ? Math.round(ymax / 2000) * 1000 : null, ymax].filter((v, i, a) => v != null && a.indexOf(v) === i)}
        xticks={xt}
        lines={[{ v: 500, color: COL.GREY, da: "3 3" }, { v: 1000, color: COL.INK, da: "4 4" }]}
        legend={[{ n: "Part of a series", k: sw(C.car) }, { n: "Other NT carousel", k: sw(C.unl) }, { n: "1,000 follows", k: lk(COL.INK, "dashed") }]}
        aria="Follows for every NT carousel in the chosen window, with lines at 500 and 1,000" />}
      <div style={{ overflowX: "auto" }}><table>
        <thead><tr><th>Series</th><th>Posts</th><th>Median follows</th><th>Best post</th></tr></thead>
        <tbody>
          {series.map((s) => <tr key={s.name}><td>{s.name}</td><td>{s.posts}</td><td>{k(s.med)}</td><td>{k(s.best)}</td></tr>)}
          {!series.length && <tr><td colSpan={4} className="sc-muted">No series labelled yet.</td></tr>}
        </tbody>
      </table></div>
      <Note>A series is read from its Emplifi label, so give every new acquisition-led series its own label before the first post goes out.</Note>
    </Card>
  );
}

/* ---------------------------------------------------------------- quarter by quarter */
/* the period a post or a week falls in, on the Over time section's scale */
const keyOf = (date, per) => (per === "year" ? date.slice(0, 4) : per === "month" ? date.slice(0, 7) : `${date.slice(0, 4)}-${Math.floor((+date.slice(5, 7) - 1) / 3) + 1}`);
const labOf = (key, per) => (per === "year" ? key : per === "month" ? mlab(key) : qlab(key));
/* the pivot to hook-led carousels on each scale (none between years) */
const PIVOT_AT = { quarter: PIVOT, month: "2026-07", year: null };
/* where each chart starts on each scale: follows exist from 2025, engagements and reach from Q3 2024 */
const FROM = { follows: { year: "2025", quarter: "2025-1", month: "2025-01" }, eng: { year: "2024", quarter: "2024-3", month: "2024-07" }, growth: { year: "2022", quarter: "2024-1", month: "2025-01" } };

function PLines({ title, keys, per, nt, value, fmt, note, aria }) {
  const vals = (f) => keys.map((x) => value(nt.filter((p) => keyOf(p.date, per) === x && p.format === f)));
  const reel = vals("Reel"), car = vals("Carousel");
  const all = [...reel, ...car].filter((v) => v != null);
  const { ymax, ticks } = ax(Math.max(...all));
  const piv = PIVOT_AT[per] ? keys.indexOf(PIVOT_AT[per]) : -1;
  const labels = keys.map((x, i) => labOf(x, per) + (i === keys.length - 1 ? "*" : ""));
  return (
    <Card title={title}>
      <LineChart n={keys.length} ymax={ymax} yticks={ticks} yfmt={fmt} xticks={ticksFor(labels)} marks={piv > 0 ? [piv - 0.5] : []}
        series={[{ name: "Reels", color: C.reel, vals: reel, value: fmt(reel[reel.length - 1]) }, { name: "Carousels", color: C.car, vals: car, value: fmt(car[car.length - 1]) }]}
        dotAt={(i) => car[i]} title={(i) => labels[i]}
        rows={(i) => [{ n: "Reels", v: fmt(reel[i]), k: sw(C.reel) }, { n: "Carousels", v: fmt(car[i]), k: sw(C.car) }]} aria={aria} />
      {note && <Note>{note}</Note>}
    </Card>
  );
}

function OverTime({ posts, followers, yearly, per }) {
  const nt = posts.filter((p) => p.category === "NT" && (p.format === "Reel" || p.format === "Carousel"));
  const keysFrom = (from) => [...new Set(nt.map((p) => keyOf(p.date, per)))].filter((x) => x >= from).sort();
  const fk = keysFrom(FROM.follows[per]), ek = keysFrom(FROM.eng[per]);
  const fol = fk.map((x) => {
    const of = (f) => sum(nt.filter((p) => keyOf(p.date, per) === x && p.format === f).map((p) => p.follows));
    return { r: of("Reel"), c: of("Carousel") };
  });
  const flab = fk.map((x, i) => labOf(x, per) + (i === fk.length - 1 ? "*" : ""));
  const { ymax, ticks } = ax(Math.max(...fol.map((f) => f.r + f.c)));
  const per1k = (v) => { const w = v.filter((p) => p.follows != null && p.reach); return w.length ? (sum(w.map((p) => p.follows)) / sum(w.map((p) => p.reach))) * 1000 : null; };
  // the account's net growth: the weekly change in followers, added up by period
  const g = {};
  if (per === "year") yearly.forEach((r) => { g[String(r.year)] = r.growth; });   // year end to year end, exactly
  else followers.forEach((f) => { if (f.growth != null) { const x = keyOf(f.week, per); g[x] = (g[x] || 0) + f.growth; } });
  const gk = Object.keys(g).filter((x) => x >= FROM.growth[per]).sort();
  const gv = gk.map((x) => g[x]);
  const glab = gk.map((x, i) => labOf(x, per) + (i === gk.length - 1 ? "*" : ""));
  const ga = ax(Math.max(...gv));
  const gneg = Math.min(0, ...gv) < 0 ? niceAxis(-Math.min(...gv) * 1.08, 1).ymax : 0;
  const scale = { year: "year", quarter: "quarter", month: "month" }[per];
  return (
    <>
      <Card title={`Follows from NT posts by ${scale}`}>
        <BarChart overlay gw={0.5} ymax={ymax} yticks={ticks} yfmt={k} cats={flab} xlab={ticksFor(flab)}
          series={[{ name: "Carousels", color: C.car, vals: fol.map((f) => f.r + f.c) }, { name: "Reels", color: C.reel, vals: fol.map((f) => f.r) }]}
          title={(i) => flab[i]} rows={(i) => [{ n: "Carousels", v: k(fol[i].c), k: sw(C.car) }, { n: "Reels", v: k(fol[i].r), k: sw(C.reel) }, { n: "All NT", v: k(fol[i].r + fol[i].c) }]}
          aria={`Follows from NT posts each ${scale}, reels and carousels stacked`} />
        <Note>Lifetime follows per post, from Instagram's export matched to Emplifi's labels. Instagram's export has follows from 2025.</Note>
      </Card>
      <PLines title="Follows per 1,000 accounts reached, NT posts" keys={fk} per={per} nt={nt} value={per1k} fmt={(v) => (v == null ? "-" : v.toFixed(1))}
        aria={`Follows per 1,000 accounts reached, reels and carousels, each ${scale}`} />
      <PLines title="Median engagements per NT post" keys={ek} per={per} nt={nt} value={(v) => median(v.map((p) => p.engagements))} fmt={k}
        note="Engagements are likes, comments, shares and saves." aria={`Median engagements per NT post, reels and carousels, each ${scale}`} />
      <PLines title="Median reach per NT post" keys={ek} per={per} nt={nt} value={(v) => median(v.map((p) => p.reach))} fmt={k}
        aria={`Median accounts reached per NT post, reels and carousels, each ${scale}`} />
      <Card title={`Net follower growth by ${scale}`}>
        <BarChart gw={0.5} ymax={ga.ymax} yticks={gneg ? [...ga.ticks] : ga.ticks} yfmt={k} cats={glab} xlab={ticksFor(glab)}
          series={[{ name: "Earlier", color: "#f4c9a8", vals: gv.map((v, i) => (i === gv.length - 1 || v < 0 ? null : v)) }, { name: "Latest, so far", color: C.car, vals: gv.map((v, i) => (i === gv.length - 1 && v >= 0 ? v : null)) }]}
          title={(i) => glab[i]} rows={(i) => [{ n: "Net new followers", v: signed(gv[i]) }]}
          aria={`Net change in @avant.arte followers each ${scale}`} />
        <Note>Emplifi's follower count, as reported.{gv.some((v) => v < 0) ? " Periods that lost followers are left blank here." : ""} The strategy deck's 2026 figure adds back about 20k accounts Instagram removed in May's bot clean-up.</Note>
      </Card>
    </>
  );
}

/* ---------------------------------------------------------------- explore */
const METRICS = [
  ["growth", "Account follower growth"], ["follows", "Follows from posts"], ["shares", "Shares"], ["saves", "Saves"],
  ["engagements", "Engagements"], ["reach", "Reach"], ["views", "Views"], ["posts", "Posts"],
];
const CATS = [["all", "All"], ["NT", "NT"], ["Campaign", "Campaign"], ["Artist acquisition", "Acquisition"]];

function Explore({ posts, followers }) {
  const [on, setOn] = useState(() => new Set(["growth", "follows", "shares", "saves"]));
  const [per, setPer] = useState("month");
  const [cat, setCat] = useState("NT");
  const [how, setHow] = useState("total");
  const [from, setFrom] = useState("2025");
  const fp = posts.filter((p) => p.date >= `${from}-01-01` && (cat === "all" ? p.category !== "Unlabelled" : p.category === cat));
  const keys = [...new Set(posts.filter((p) => p.date >= `${from}-01-01`).map((p) => periodOf(p, per)))].sort();
  const labels = keys.map((x) => perLab(x, per));
  const growthBy = {};
  followers.forEach((f) => {
    if (f.growth == null || f.week < `${from}-01-01`) return;
    const key = per === "week" ? f.week : per === "month" ? f.week.slice(0, 7) : `${f.week.slice(0, 4)}-${Math.floor((+f.week.slice(5, 7) - 1) / 3) + 1}`;
    growthBy[key] = (growthBy[key] || 0) + f.growth;
  });
  const valuesOf = (m) => keys.map((x) => {
    if (m === "growth") return growthBy[x] ?? null;
    const ps = fp.filter((p) => periodOf(p, per) === x);
    if (m === "posts") return ps.length;
    return stat(ps.map((p) => p[m]).filter((v) => v != null), how);
  });
  const toggle = (m) => setOn((s) => { const n = new Set(s); n.has(m) ? n.delete(m) : n.add(m); return n; });
  const howWord = { total: "total", mean: "average per post", median: "median per post" }[how];
  return (
    <>
      <div className="wide sc-controls">
        <div className="sc-chips" role="group" aria-label="Metrics">
          {METRICS.map(([m, l]) => <button key={m} className={`chip${on.has(m) ? " on" : ""}`} aria-pressed={on.has(m)} onClick={() => toggle(m)}>{l}</button>)}
        </div>
        <div className="sc-segs">
          <Seg label="Period" value={per} onChange={setPer} options={[["week", "Weekly"], ["month", "Monthly"], ["quarter", "Quarterly"]]} />
          <Seg label="Content" value={cat} onChange={setCat} options={CATS} />
          <Seg label="Measure" value={how} onChange={setHow} options={[["total", "Total"], ["mean", "Average"], ["median", "Median"]]} />
          <Seg label="From" value={from} onChange={setFrom} options={[["2024", "Since 2024"], ["2025", "Since 2025"], ["2026", "2026"]]} />
        </div>
      </div>
      {METRICS.filter(([m]) => on.has(m)).map(([m, l]) => {
        const vals = valuesOf(m);
        const roll = rolling(vals.map((v) => v || 0));
        const nums = vals.filter((v) => v != null);
        const lo = Math.min(0, ...nums), hi = Math.max(1, ...nums);
        const a = ax(hi);
        const neg = lo < 0 ? niceAxis(-lo * 1.08, 1).ymax : 0;
        const color = m === "growth" ? C.camp : cat === "all" ? COL.DARK : CAT_COL[cat];
        const sub = m === "growth" ? "whole account" : m === "posts" ? "count" : howWord;
        return (
          <Card key={m} title={`${l} · ${sub}`}>
            <LineChart n={keys.length} ymin={-neg} ymax={a.ymax} yticks={neg ? [-neg, ...a.ticks] : a.ticks} yfmt={k} xticks={ticksFor(labels)}
              series={[{ name: l, color, vals, area: true }, { name: "Rolling average, last 4", color: COL.GREY, vals: roll, w: 1.5, da: "4 4" }]}
              dotAt={(i) => vals[i]} title={(i) => labels[i]} rows={(i) => [{ n: l, v: k(vals[i]), k: sw(color) }, { n: "Rolling average", v: k(roll[i]), k: lk(COL.GREY, "dashed") }]}
              aria={`${l} by ${per}`} noLegend />
          </Card>
        );
      })}
      <Note>Account follower growth is the whole account's net change, so it ignores the content and measure switches. Each chart has the same timeline, so rises and falls line up.</Note>
    </>
  );
}

function Categories({ posts }) {
  const [m, setM] = useState("views");
  const [how, setHow] = useState("mean");
  const [per, setPer] = useState("quarter");
  const ps = posts.filter((p) => p.date >= "2025-01-01");
  const keys = [...new Set(ps.map((p) => periodOf(p, per)))].sort();
  const labels = keys.map((x) => perLab(x, per));
  const series = ["NT", "Campaign", "Artist acquisition"].map((c) => ({
    name: c, color: CAT_COL[c],
    vals: keys.map((x) => stat(ps.filter((p) => p.category === c && periodOf(p, per) === x).map((p) => p[m]).filter((v) => v != null), how)),
  }));
  const a = ax(Math.max(...series.flatMap((s) => s.vals).filter((v) => v != null)));
  return (
    <Card wide title="Content categories compared">
      <div className="sc-segs">
      <Seg label="Metric" value={m} onChange={setM} options={[["follows", "Follows"], ["views", "Views"], ["reach", "Reach"], ["engagements", "Engagements"], ["shares", "Shares"], ["saves", "Saves"]]} />
      <Seg label="Measure" value={how} onChange={setHow} options={[["mean", "Average"], ["median", "Median"], ["total", "Total"]]} />
      <Seg label="Period" value={per} onChange={setPer} options={[["month", "Monthly"], ["quarter", "Quarterly"]]} />
      </div>
      <LineChart H={280} n={keys.length} ymax={a.ymax} yticks={a.ticks} yfmt={k} xticks={ticksFor(labels)} series={series}
        title={(i) => labels[i]} rows={(i) => series.map((s) => ({ n: s.name, v: k(s.vals[i]), k: sw(s.color) }))}
        aria="The chosen metric per period for NT, campaign and artist acquisition posts" />
    </Card>
  );
}

/* ---------------------------------------------------------------- campaigns, competitors, labels */
function Campaigns({ campaigns }) {
  const [sort, setSort] = useState("first");
  const [all, setAll] = useState(false);
  const rows = [...campaigns].sort((a, b) => (sort === "first" ? (a.first < b.first ? 1 : -1) : b[sort] - a[sort]));
  const shown = all ? rows : rows.slice(0, 20);
  return (
    <Card wide title="Campaigns on @avant.arte">
      <div className="sc-segs">
      <Seg label="Sort by" value={sort} onChange={setSort} options={[["first", "Newest"], ["views", "Views"], ["engagements", "Engagements"]]} />
      <Seg label="Rows" value={all ? "all" : "20"} onChange={(v) => setAll(v === "all")} options={[["20", "Top 20"], ["all", `All ${rows.length}`]]} />
      </div>
      <div style={{ overflowX: "auto" }}>
        <table>
          <thead><tr><th>Campaign code</th><th>First post</th><th>Feed posts</th><th>Stories</th><th>Views</th><th>Engagements</th></tr></thead>
          <tbody>{shown.map((r) => <tr key={r.campaign}><td>{r.campaign}</td><td>{shortDate(r.first)} {r.first.slice(2, 4)}</td><td>{r.posts}</td><td>{r.stories}</td><td>{k(r.views)}</td><td>{k(r.engagements)}</td></tr>)}</tbody>
        </table>
      </div>
      <Note>Every feed post and story labelled with a campaign code, added up from Emplifi. @avantarteinsiders and X join once they are in the Emplifi export.</Note>
    </Card>
  );
}

function Competitors({ competitors }) {
  if (!competitors.length) return null;
  const end = competitors.reduce((a, c) => (c.end > a ? c.end : a), "");
  const now = competitors.filter((c) => c.end === end).sort((a, b) => b.growth - a.growth);
  const start = now[0].start;
  const top = niceAxis(Math.max(1, ...now.map((c) => c.growth)), 3).ymax;
  const bot = niceAxis(Math.max(1, ...now.map((c) => -c.growth)) * 1.3, 1).ymax;
  const us = now.findIndex((c) => c.profile === "Avant Arte");
  return (
    <Card wide title={`Net new followers, ${shortDate(start)} to ${shortDate(end)}`}>
      <HBarChart L={150} bh={11} H={34 + now.length * 26} xmin={-bot} xmax={top} xticks={[-bot, 0, top / 2, top]} xfmt={(t) => (t > 0 ? "+" : "") + k(t)}
        rows={now.map((c) => c.profile)} diverging vals={now.map((c) => c.growth)} posColor={C.camp} negColor={COL.RED}
        greyRows={now.map((c, i) => (i !== us && c.growth >= 0 ? i : -1)).filter((i) => i >= 0)} valFmt={(v) => signed(v)}
        title={(i) => now[i].profile} rows2={(i) => [{ n: "Followers", v: k(now[i].followers) }, { n: "Growth", v: `${signed(now[i].growth)} (${now[i].growthPct ?? "-"}%)` }]}
        legend={[{ n: "Avant Arte", k: sw(C.camp) }, { n: "Other accounts", k: sw(COL.SOFT) }, { n: "Lost followers", k: sw(COL.RED) }]}
        aria="Net follower growth for Avant Arte and the tracked accounts over the latest window" />
      <Note>From Emplifi's profiles summary. One export gives one window; exported every Monday for the last 7 days, it builds a trend.</Note>
    </Card>
  );
}

function Unlabelled({ rows }) {
  if (!rows.length) return null;
  return (
    <Card wide title={`Posts without an Emplifi label (${rows.length})`}>
      <table>
        <thead><tr><th>Date</th><th style={{ textAlign: "left" }}>Format</th><th style={{ textAlign: "left" }}>Post</th></tr></thead>
        <tbody>{[...rows].reverse().slice(0, 12).map((r) => (
          <tr key={r.url}><td>{shortDate(r.date)} {r.date.slice(2, 4)}</td><td style={{ textAlign: "left" }}>{r.format}</td>
            <td style={{ textAlign: "left", whiteSpace: "normal" }}><a href={r.url} target="_blank" rel="noreferrer">{r.caption.slice(0, 80)}...</a></td></tr>
        ))}</tbody>
      </table>
      <Note>These count in no category until they are labelled in Emplifi; the next export picks the label up.</Note>
    </Card>
  );
}

/* ---------------------------------------------------------------- the page */
export default function Social({ onMenu }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => { fetch("/api/social").then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then(setD).catch((e) => setErr(String(e.message || e))); }, []);
  const [per, setPer] = useState("quarter");   // the Over time section's scale
  const okr = useMemo(() => (d ? okrOf(d.posts, d.asOf) : null), [d]);
  return (
    <main className="page">
      <header className="phead">
        <button className="ib menub" style={{ marginLeft: -8 }} aria-label="Open the sidebar" onClick={onMenu}><Hamburger /></button>
        <span className="name">Instagram</span>
        <span className="work">@avant.arte</span>
        <span style={{ flex: 1 }} />
        {d && <span className="fresh" title={`Emplifi to ${d.emplifiThrough}, Instagram to ${d.instagramThrough}, competitors to ${d.competitorsThrough}`}>Exports to {longDate(d.asOf)}</span>}
      </header>
      {err && <div className="body plain">The Instagram data could not be loaded ({err}).</div>}
      {d && okr && (
        <>
          <div className="strip">
            <span>So far in {qlab(okr.qk)}, NT posts have brought <b>{k(okr.follows)}</b> follows, <b>{k(okr.pace)}</b> a week. The {TARGETS.quarter} target needs about <b>{k(TARGETS.follows / 13)}</b> a week.</span>
          </div>
          <div className="body">
            <div className="grid2">
              <Sect icon={<Target />}>OKRs · {qlab(okr.qk)} against the {TARGETS.quarter} targets</Sect>
              <Okrs posts={d.posts} asOf={d.asOf} okr={okr} />
              <h2 className="wide sect sc-sect"><Lines /><span className="sn">Over time, NT posts</span><span style={{ flex: 1 }} />
                <Seg big label="Time scale" value={per} onChange={setPer} options={[["month", "Monthly"], ["quarter", "Quarterly"], ["year", "Yearly"]]} /></h2>
              <OverTime posts={d.posts} followers={d.followers} yearly={d.yearly} per={per} />
              <Sect icon={<Trend />}>Explore</Sect>
              <Explore posts={d.posts} followers={d.followers} />
              <Categories posts={d.posts} />
              <Sect icon={<Insta />}>Campaigns</Sect>
              <Campaigns campaigns={d.campaigns} />
              <Sect icon={<People />}>Competitors</Sect>
              <Competitors competitors={d.competitors} />
              <Unlabelled rows={d.unlabelled} />
              <details className="wide sc-defs">
                <summary>How the numbers are worked out</summary>
                <ul>
                  <li>NT, campaign and artist acquisition posts come from Emplifi's label groups. Posts with no label group count in no category.</li>
                  <li>Follows per post come from Meta Business Suite's Instagram content export (lifetime follows), matched to Emplifi by post ID.</li>
                  <li>Engagements (likes, comments, shares, saves) and reach are Emplifi's. Views are Instagram's, or Emplifi's impressions where a post is not in Instagram's export.</li>
                  <li>Feed posts only (carousels, reels, images, collaborations). Stories count only in the campaigns table.</li>
                  <li>Every post counts as soon as it is out: its figures keep growing for about a week, and each weekly upload replaces them with the latest. A period still in progress is starred. The dashed line on the Over time charts marks the move to hook-led carousels in Q3 2026.</li>
                  <li>Targets for {TARGETS.quarter}: {k(TARGETS.follows)} NT follows a quarter, a median of {k(TARGETS.eng)} engagements per NT post, {TARGETS.posts} NT posts a week, and at least one carousel series of {TARGETS.seriesMinPosts}+ posts at a median of {TARGETS.seriesMed.toLocaleString("en-GB")} follows.</li>
                </ul>
              </details>
            </div>
          </div>
        </>
      )}
      {!d && !err && <div className="body plain"><div className="sc-muted">Loading…</div></div>}
    </main>
  );
}
