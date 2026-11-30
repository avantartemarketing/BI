/* The figures the Agent draws that are plotted on axes: a trend (lines, or
 * areas that stack), columns (side by side or stacked), a scatter and a heat
 * grid, with the small line a tile or a table cell carries. They follow the
 * dashboard's chart grammar and are built on its frame (charts.jsx): thin
 * marks, hairline grids, the values in a hover readout and in the key, and
 * labels in the text colours, never a series' own. What differs from the
 * cards is what a chat answer needs and a card does not: several named
 * series at once (agentFormat.mjs has the colour order and how it was
 * chosen), a line named at its end, a usual range shaded behind the lines,
 * and a day marked. The forms laid out in rows are in agentRows.jsx. */
import React, { useState } from "react";
import { Frame, Keys, COL, sw, lk, P2, box, labY, labX, tipAt, noTip, rr, topBar, useW } from "./charts.jsx";
import { line } from "./chartLine.mjs";
import { useBoxSize } from "./ui.jsx";
import { SERIES, HEAT, inkOn, fmtValue, niceTicks, spreadLabels, shortLabel, someTicks, looksOf } from "./agentFormat.mjs";

const dashWord = (da) => (da === "1 4" ? "dotted" : da && da !== "none" ? "dashed" : "solid");
const END_LABEL = { color: "#3a3a3c", fontSize: 11.5, lineHeight: 1.2, background: "rgba(255,255,255,.88)", padding: "1px 3px", borderRadius: 3, transform: "translate(0,-50%)" };
const poly = (pts) => pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("");

/* ---------------------------------------------------------------- a trend: lines, or areas
 * spec.type "line": every series a line, the actual with a wash under it. "area": one series filled to the
 * baseline, several stacked on each other. band: a usual range shaded behind; marks: days with an upright;
 * end_labels: each line named at its end, the labels moved apart where two lines end together. */
export function TrendChart({ spec }) {
  const [ref, W] = useW(560);
  const [hover, setHover] = useState(null);
  const f = fmtValue(spec.format, false), fa = fmtValue(spec.format, true);
  const xs = spec.x, n = xs.length, series = spec.series;
  const looks = looksOf(series);
  const stacked = spec.type === "area" && series.length > 1;
  const vals = stacked
    ? series.map((_, si) => xs.map((__, i) => series.slice(0, si + 1).reduce((a, s) => a + (s.values[i] || 0), 0)))
    : series.map((s) => s.values);
  const band = spec.band || null;
  const all = [...vals.flat(), ...(band ? [...band.low, ...band.high] : [])].filter((v) => v != null);
  const ax = niceTicks(Math.min(0, ...all), Math.max(0, ...all));
  const marks = spec.marks || [];
  const ends = !!spec.end_labels && !stacked && W >= 440;
  const R = ends ? Math.round(Math.min(W * 0.3, Math.max(48, Math.max(...series.map((s) => s.name.length)) * 6.2 + 18))) : 10;
  const H = 264, L = 44, T = marks.some((m) => m.label) ? 26 : 12, B = 26;
  const o = { W, H, L, R, T, B };
  const x = (i) => (n === 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (n - 1));
  const y = (v) => T + (1 - (v - ax.min) / (ax.max - ax.min)) * (H - T - B);
  const paths = [], labs = [], hits = [], kids = [];

  let g = "";
  ax.ticks.forEach((t) => { g += `M${L} ${(y(t) + 0.5).toFixed(1)}H${W - R}`; labs.push(labY(o, fa(t), L - 8, y(t))); });
  paths.push({ d: g, st: COL.GRID, sw: 1 });
  if (ax.min < 0) paths.push({ d: `M${L} ${(y(0) + 0.5).toFixed(1)}H${W - R}`, st: "#e2e2e6", sw: 1 });
  someTicks(xs, W < 440 ? 4 : 6, W < 440 ? 5 : 8).forEach(([i, t]) => labs.push(labX(o, t, x(i), H - B + 9)));

  if (band) {
    const up = [], dn = [];
    band.high.forEach((v, i) => { if (v != null && band.low[i] != null) { up.push([x(i), y(v)]); dn.unshift([x(i), y(band.low[i])]); } });
    if (up.length > 1) paths.push({ d: poly([...up, ...dn]) + "Z", fl: COL.PALE });
  }
  marks.forEach((m) => {
    paths.push({ d: `M${x(m.i).toFixed(1)} ${T}V${H - B}`, st: "#b4b4ba", sw: 1, da: "2 3" });
    if (m.label) labs.push({ t: m.label, s: { left: P2(x(m.i), W), top: P2(T - 7, H), transform: "translate(-50%,-100%)" } });
  });

  const washed = series.findIndex((s) => s.style === "actual" || (!s.style && series.length === 1));
  series.forEach((s, si) => {
    const look = looks[si];
    const pts = vals[si].map((v, i) => (v == null ? null : [x(i), y(v)]));
    const real = pts.filter(Boolean);
    if (stacked && real.length > 1) {
      const under = si ? vals[si - 1].map((v, i) => [x(i), y(v || 0)]) : xs.map((_, i) => [x(i), y(0)]);
      paths.push({ d: poly([...pts.map((p, i) => p || [x(i), y(0)]), ...under.reverse()]) + "Z", fl: look.color, fo: 0.28 });
    } else if (!stacked && (spec.type === "area" || si === washed) && real.length > 1) {
      paths.push({ d: line(pts) + `L${real[real.length - 1][0].toFixed(1)} ${y(0).toFixed(1)}L${real[0][0].toFixed(1)} ${y(0).toFixed(1)}Z`, fl: look.color, fo: spec.type === "area" ? 0.1 : 0.07 });
    }
    paths.push({ d: line(pts), st: look.color, sw: stacked ? 1.5 : look.w, da: look.da });
    // a series of one day is a dot, since a line needs two
    if (real.length === 1) kids.push(<circle key={`o${si}`} cx={real[0][0]} cy={real[0][1]} r="3.5" fill={look.color} stroke="#fff" strokeWidth="2" />);
  });

  // each line named at its end: the lines that end on the same day share out the room down that edge
  if (ends) {
    const groups = new Map();
    series.forEach((s, si) => {
      if (looks[si].quiet) return;
      let li = -1;
      vals[si].forEach((v, i) => { if (v != null) li = i; });
      if (li < 0) return;
      if (!groups.has(li)) groups.set(li, []);
      groups.get(li).push(si);
    });
    for (const [li, list] of groups) {
      const ys = spreadLabels(list.map((si) => y(vals[si][li])), 14, T + 6, H - B - 6);
      list.forEach((si, k) => {
        kids.push(<circle key={`e${si}`} cx={x(li)} cy={y(vals[si][li])} r="3.5" fill={looks[si].color} stroke="#fff" strokeWidth="2" />);
        labs.push({ t: series[si].name, s: { ...END_LABEL, left: P2(x(li) + 8, W), top: P2(ys[k], H), ...(series[si].style === "actual" ? { color: COL.INK, fontWeight: 500 } : {}) } });
      });
    }
  }

  const keyOf = (si) => (stacked ? sw(looks[si].color) : lk(looks[si].color, dashWord(looks[si].da)));
  let tip = noTip;
  if (hover != null) {
    paths.push({ d: `M${x(hover).toFixed(1)} ${T}V${H - B}`, st: "#c4c4c8", sw: 1 });
    series.forEach((s, si) => { const v = vals[si][hover]; if (v != null && !looks[si].quiet) kids.push(<circle key={`h${si}`} cx={x(hover)} cy={y(v)} r="4" fill={looks[si].color} stroke="#fff" strokeWidth="2" />); });
    const rows = series.map((s, si) => ({ n: s.name, v: f(s.values[hover]), k: keyOf(si) }));
    if (stacked) rows.push({ n: "Total", v: f(vals[series.length - 1][hover]), k: null });
    if (band) rows.push({ n: band.name, v: band.low[hover] == null ? "-" : `${f(band.low[hover])} to ${f(band.high[hover])}`, k: sw(COL.PALE) });
    tip = tipAt(o, x(hover), shortLabel(xs[hover]), rows);
  }
  const step = n > 1 ? (W - L - R) / (n - 1) : W - L - R;
  for (let i = 0; i < n; i++) hits.push({ s: box(o, x(i) - step / 2, 0, step, H - B), e: () => setHover(i) });
  const legend = series.length + (band ? 1 : 0) < 2 ? [] : [
    ...series.map((s, si) => ({ n: s.name, k: keyOf(si) })),
    ...(band ? [{ n: band.name, k: sw(COL.PALE) }] : []),
  ];
  return <Frame o={o} paths={paths} labs={labs} hits={hits} tip={tip} legend={legend} aria={spec.title} setHover={setHover} plotRef={ref}>{kids}</Frame>;
}

/* ---------------------------------------------------------------- columns
 * spec.type "bar": the series side by side in each slot; "stacked_bar": on top of each other, a gap of the
 * card's white between them. A target or benchmark series is a level mark across its slot. With one series,
 * or a stack, and few enough columns each column prints its figure on its cap. */
const squareBar = (x, y, w, h) => (h <= 0.2 ? "" : `M${x} ${y}H${x + w}V${y + h}H${x}Z`);
const bottomBar = (x, y, w, h, r) => { if (h <= 0) return ""; r = Math.min(r, w / 2, h); return `M${x} ${y}V${y + h - r}Q${x} ${y + h} ${x + r} ${y + h}H${x + w - r}Q${x + w} ${y + h} ${x + w} ${y + h - r}V${y}Z`; };

export function ColumnsChart({ spec }) {
  const [ref, W] = useW(560);
  const [hover, setHover] = useState(null);
  const f = fmtValue(spec.format, false), fa = fmtValue(spec.format, true);
  const xs = spec.x, n = xs.length;
  const looks = looksOf(spec.series);
  const bars = spec.series.map((s, i) => ({ ...s, look: looks[i] })).filter((s) => !s.look.ref);
  const refs = spec.series.map((s, i) => ({ ...s, look: looks[i] })).filter((s) => s.look.ref);
  const stacked = spec.type === "stacked_bar" && bars.length > 1;
  const totals = xs.map((_, i) => bars.reduce((a, s) => a + Math.max(0, s.values[i] || 0), 0));
  const seen = [...(stacked ? totals : bars.flatMap((s) => s.values)), ...refs.flatMap((s) => s.values)].filter((v) => v != null);
  const ax = niceTicks(Math.min(0, ...seen), Math.max(0, ...seen));
  const H = 264, L = 44, R = 6, T = 18, B = 26;
  const o = { W, H, L, R, T, B };
  const slot = (W - L - R) / n;
  const ns = stacked ? 1 : Math.max(1, bars.length);
  const bw = Math.max(2, Math.min(24, (slot * 0.72 - (ns - 1) * 2) / ns));
  const groupW = ns * bw + (ns - 1) * 2;
  const y = (v) => T + (1 - (v - ax.min) / (ax.max - ax.min)) * (H - T - B);
  const x0 = (i, si) => L + slot * i + (slot - groupW) / 2 + (stacked ? 0 : si * (bw + 2));
  const paths = [], labs = [], hits = [];
  paths.push(hover == null ? {} : { d: rr(L + slot * hover + 1, T - 6, slot - 2, H - T - B + 6, 4), fl: COL.HOVER });
  let g = "";
  ax.ticks.forEach((t) => { if (t) g += `M${L} ${(y(t) + 0.5).toFixed(1)}H${W - R}`; labs.push(labY(o, fa(t), L - 8, y(t))); });
  paths.push({ d: g, st: COL.GRID, sw: 1 });
  paths.push({ d: `M${L} ${(y(0) + 0.5).toFixed(1)}H${W - R}`, st: "#e2e2e6", sw: 1 });
  bars.forEach((s, si) => {
    let d = "";
    s.values.forEach((v, i) => {
      if (v == null || v === 0) return;
      if (stacked) {
        const below = bars.slice(0, si).reduce((a, b) => a + Math.max(0, b.values[i] || 0), 0);
        const isTop = !bars.slice(si + 1).some((b) => (b.values[i] || 0) > 0);
        const y1 = y(below + v), h = y(below) - y1 - (below > 0 ? 2 : 0);
        d += isTop ? topBar(x0(i, si), y1, bw, h, 4) : squareBar(x0(i, si), y1, bw, h);
      } else {
        d += v >= 0 ? topBar(x0(i, si), y(v), bw, Math.max(y(0) - y(v), 1), 4) : bottomBar(x0(i, si), y(0), bw, Math.max(y(v) - y(0), 1), 4);
      }
    });
    paths.push({ d, fl: s.look.color });
  });
  refs.forEach((rf) => {
    let d = "";
    rf.values.forEach((v, i) => { if (v == null) return; const a = L + slot * i + (slot - groupW) / 2; d += `M${(a - 5).toFixed(1)} ${y(v).toFixed(1)}H${(a + groupW + 5).toFixed(1)}`; });
    paths.push({ d, st: rf.style === "target" ? COL.GREY : COL.INK, sw: 2, da: rf.style === "benchmark" ? "1 4" : "none" });
  });
  // the figure on each cap, where there is one bar a slot, room for it, and no level mark to run through it
  if ((stacked || bars.length === 1) && !refs.length && n <= 14 && slot >= 34) {
    xs.forEach((_, i) => {
      const v = stacked ? totals[i] : bars[0].values[i];
      if (v == null || (stacked && v === 0)) return;
      labs.push({ t: fa(v), s: { left: P2(L + slot * i + slot / 2, W), top: P2(v >= 0 ? y(v) - 5 : y(v) + 5, H), transform: `translate(-50%,${v >= 0 ? "-100%" : "0"})`, color: "#3a3a3c" } });
    });
  }
  someTicks(xs, W < 440 ? 4 : 6, W < 440 ? 5 : 8).forEach((t) => labs.push(labX(o, t[1], L + slot * t[0] + slot / 2, H - B + 9)));
  for (let i = 0; i < n; i++) hits.push({ s: box(o, L + slot * i, 0, slot, H - B), e: () => setHover(i) });
  const keyOfRef = (rf) => lk(rf.style === "target" ? COL.GREY : COL.INK, rf.style === "benchmark" ? "dotted" : "solid");
  const tip = hover == null ? noTip : tipAt(o, L + slot * hover + slot / 2, shortLabel(xs[hover]), [
    ...bars.map((s) => ({ n: s.name, v: f(s.values[hover]), k: sw(s.look.color) })),
    ...(stacked ? [{ n: "Total", v: f(totals[hover]), k: null }] : []),
    ...refs.map((rf) => ({ n: rf.name, v: f(rf.values[hover]), k: keyOfRef(rf) })),
  ]);
  const legend = bars.length + refs.length < 2 ? [] : [...bars.map((s) => ({ n: s.name, k: sw(s.look.color) })), ...refs.map((rf) => ({ n: rf.name, k: keyOfRef(rf) }))];
  return <Frame o={o} paths={paths} labs={labs} hits={hits} tip={tip} legend={legend} aria={spec.title} setHover={setHover} plotRef={ref} />;
}

/* ---------------------------------------------------------------- a scatter
 * Points by x and y, coloured by group (three groups hold apart in any pairing; a fourth and on share the
 * order's later hues and lean on the readout). Each point answers the pointer from a wider circle than it shows. */
export function ScatterChart({ spec }) {
  const [ref, W] = useW(560);
  const [hover, setHover] = useState(null);
  const H = 286, L = 48, R = 12, T = spec.y_label ? 30 : 12, B = spec.x_label ? 42 : 26;
  const pts = spec.points;
  const xsv = pts.map((p) => p.x), ysv = pts.map((p) => p.y);
  const ya = niceTicks(Math.min(0, ...ysv), Math.max(0, ...ysv));
  const xa = niceTicks(Math.min(0, ...xsv), Math.max(0, ...xsv), 4);
  const x = (v) => L + ((v - xa.min) / (xa.max - xa.min)) * (W - L - R);
  const y = (v) => T + (1 - (v - ya.min) / (ya.max - ya.min)) * (H - T - B);
  const groups = [...new Set(pts.map((p) => p.group).filter(Boolean))];
  const colorOf = (p) => (p.group ? SERIES[Math.min(groups.indexOf(p.group), SERIES.length - 1)] : COL.IND);
  const fy = fmtValue(spec.format, true), fx = fmtValue(spec.x_format, true);
  const fyl = fmtValue(spec.format, false), fxl = fmtValue(spec.x_format, false);
  const hp = hover != null ? pts[hover] : null;
  return (
    <>
      <div className="plot" ref={ref} onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} className="svg" role="img" aria-label={spec.title}>
          {ya.ticks.map((t) => <path key={`y${t}`} d={`M${L} ${y(t) + 0.5}H${W - R}`} stroke={t === 0 ? "#e2e2e6" : COL.GRID} strokeWidth="1" />)}
          {pts.map((p, i) => <circle key={i} cx={x(p.x)} cy={y(p.y)} r={hover === i ? 6 : 4.5} fill={colorOf(p)} stroke="#fff" strokeWidth="2" />)}
          {pts.map((p, i) => <circle key={`t${i}`} cx={x(p.x)} cy={y(p.y)} r="12" fill="transparent" onMouseEnter={() => setHover(i)} onTouchStart={() => setHover(i)} />)}
        </svg>
        {ya.ticks.map((t) => <span key={`ly${t}`} className="lab" style={{ left: P2(L - 8, W), top: P2(y(t), H), transform: "translate(-100%,-50%)" }}>{fy(t)}</span>)}
        {xa.ticks.map((t) => <span key={`lx${t}`} className="lab" style={{ left: P2(x(t), W), top: P2(H - B + 9, H), transform: "translate(-50%,0)" }}>{fx(t)}</span>)}
        {spec.x_label && <span className="lab" style={{ left: P2(L + (W - L - R) / 2, W), top: P2(H - 12, H), transform: "translate(-50%,0)", color: "#6b6b6f" }}>{spec.x_label}</span>}
        {spec.y_label && <span className="lab" style={{ left: 0, top: 2, color: "#6b6b6f" }}>{spec.y_label}</span>}
        {hp && (
          <div className="tip" style={{ top: 0, left: P2(x(hp.x), W), transform: `translateX(${x(hp.x) / W > 0.55 ? "calc(-100% - 10px)" : "10px"})` }}>
            <div className="tt">{hp.label || "Point"}</div>
            <div className="tr"><span style={sw(colorOf(hp))} />{spec.x_label || "x"}<b>{fxl(hp.x)}</b></div>
            <div className="tr"><span style={sw(colorOf(hp))} />{spec.y_label || "y"}<b>{fyl(hp.y)}</b></div>
          </div>
        )}
      </div>
      {groups.length > 0 && <Keys legend={groups.map((gname, i) => ({ n: gname, k: sw(SERIES[Math.min(i, SERIES.length - 1)]) }))} />}
    </>
  );
}

/* ---------------------------------------------------------------- a heat grid
 * Rows by columns, each cell shaded on one hue, light for little and dark for much, a gap of white between
 * cells. A cell prints its figure where it has room; every cell has a readout, and the scale is under the grid. */
export function Heatmap({ spec }) {
  const [ref, w] = useBoxSize();
  const [hover, setHover] = useState(null);
  const f = fmtValue(spec.format, false), fa = fmtValue(spec.format, true);
  const flat = spec.values.flat().filter((v) => v != null);
  const lo = flat.length ? Math.min(...flat) : 0, hi = flat.length ? Math.max(...flat) : 1;
  const stepOf = (v) => (hi === lo ? 3 : Math.min(HEAT.length - 1, Math.floor(((v - lo) / (hi - lo)) * HEAT.length)));
  const nx = spec.x.length;
  const labW = Math.round(Math.min(150, Math.max(56, Math.max(...spec.y.map((s) => s.length)) * 6.4 + 10)));
  const cellW = w ? (w - labW - 8 - (nx - 1) * 2) / nx : 30;
  const showVals = cellW >= 34;
  const every = Math.max(1, Math.ceil(40 / Math.max(cellW + 2, 1)));
  return (
    <>
      <div className="af-heat" ref={ref} style={{ gridTemplateColumns: `${labW}px repeat(${nx}, minmax(0, 1fr))` }} onMouseLeave={() => setHover(null)} role="img" aria-label={spec.title}>
        <span />
        {spec.x.map((xl, i) => <span key={`x${i}`} className="af-hx">{i % every === 0 ? shortLabel(xl) : ""}</span>)}
        {spec.y.map((yl, r) => (
          <React.Fragment key={r}>
            <span className="af-hy" title={yl}>{yl}</span>
            {spec.values[r].map((v, c) => {
              const fill = v == null ? "#f7f7f9" : HEAT[stepOf(v)];
              return (
                <span key={c} className={`af-hc${hover && hover.r === r && hover.c === c ? " on" : ""}`} style={{ background: fill, color: inkOn(fill) }}
                  onMouseEnter={(e) => setHover({ r, c, left: e.currentTarget.offsetLeft + e.currentTarget.offsetWidth / 2, top: e.currentTarget.offsetTop + e.currentTarget.offsetHeight + 6 })}>
                  {showVals && v != null ? fa(v) : ""}
                </span>
              );
            })}
          </React.Fragment>
        ))}
        {hover && (
          <div className="tip" style={{ left: hover.left, top: hover.top, transform: `translateX(${w && hover.left / w > 0.6 ? "-100%" : "-12px"})` }}>
            <div className="tt">{spec.y[hover.r]}</div>
            <div className="tr"><span style={sw(spec.values[hover.r][hover.c] == null ? "#f7f7f9" : HEAT[stepOf(spec.values[hover.r][hover.c])])} />{shortLabel(spec.x[hover.c])}<b>{f(spec.values[hover.r][hover.c])}</b></div>
          </div>
        )}
      </div>
      <div className="af-scale" aria-hidden="true"><span>{f(lo)}</span>{HEAT.map((c) => <i key={c} style={{ background: c }} />)}<span>{f(hi)}</span></div>
    </>
  );
}

/* ---------------------------------------------------------------- a small line
 * The trend in a tile or a table cell: the run in grey, the latest point in the accent. No axes: it shows a
 * shape, and the figure beside it carries the value. */
export function Spark({ values, w = 72, h = 22, label }) {
  const v = (values || []).filter((q) => q != null);
  if (v.length < 2) return null;
  const lo = Math.min(...v), hi = Math.max(...v);
  const X = (i) => 3 + (i * (w - 6)) / (values.length - 1);
  const Y = (q) => (hi === lo ? h / 2 : 3 + (1 - (q - lo) / (hi - lo)) * (h - 6));
  const pts = values.map((q, i) => (q == null ? null : [X(i), Y(q)]));
  const last = pts.filter(Boolean).pop();
  return (
    <svg className="af-spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label || "Trend"}>
      <path d={line(pts)} fill="none" stroke={COL.GREY} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={last[0]} cy={last[1]} r="2.6" fill={COL.IND} stroke="#fff" strokeWidth="1.5" />
    </svg>
  );
}
