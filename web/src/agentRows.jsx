/* The figures the Agent draws that are laid out in rows, and its tiles and
 * tables: a ranking (bars down the page, one series or stacked), a gap
 * either side of a line, two values a row joined, progress against targets,
 * a funnel, a waterfall, a whole split into its parts, a row of headline
 * tiles, and a table whose cells can draw. They are HTML laid out by the
 * browser, so a row's label, its bar and its figure keep their places at any
 * width, on a phone as on a desk. The forms plotted on axes are in
 * agentFigures.jsx; the colours and the number formats in agentFormat.mjs.
 *
 * The same few rules run through all of them: a thin bar with its data end
 * rounded and its baseline square, a gap of the card's white between
 * touching marks, the figure printed at the bar's end in the text colour,
 * a key whenever there are two series, and a readout on every row. */
import React, { useState } from "react";
import { Keys, COL, sw, lk } from "./charts.jsx";
import { Up, Dn } from "./icons.jsx";
import { useBoxSize } from "./ui.jsx";
import { Spark } from "./agentFigures.jsx";
import { SERIES, HEAT, inkOn, fmtValue, fmtSigned, toneOf, looksOf } from "./agentFormat.mjs";

const pctOf = fmtValue("percent", false);
/* a share as a whole per cent where it has two figures, so a column of them reads cleanly: 82%, 6.9% */
const whole = (v) => (Math.abs(v) >= 0.1 ? `${Math.round(v * 100)}%` : pctOf(v));
/* the room a column of labels takes, from its longest: about 6.7px a letter at 12.5px, within limits */
const labW = (labels, max = 190) => Math.round(Math.min(max, Math.max(64, Math.max(...labels.map((s) => String(s).length)) * 7.3 + 8)));
const roomFor = (texts) => Math.round(Math.min(96, Math.max(30, Math.max(...texts.map((s) => String(s).length)) * 6.8 + 14)));

/* the readout a hovered row shows, under it (over it for the last rows, so it stays on the card) */
function RowTip({ title, rows, up }) {
  return (
    <div className={`tip af-rtip${up ? " up" : ""}`}>
      <div className="tt">{title}</div>
      {rows.map((r, i) => <div className="tr" key={i}><span style={r.k || undefined} />{r.n}<b>{r.v}</b></div>)}
    </div>
  );
}
/* Where a bar's figure goes: just past the bar's end, or past a mark that stands within a tenth of the track
 * beyond it, where the figure would otherwise sit on the mark. A mark further out is left to stand alone, so
 * the figure is never read as the mark's. */
const past = (value, mark, top) => (mark > value && (mark - value) / top < 0.1 ? mark : value);
const hoverProps = (i, setHover) => ({ onMouseEnter: () => setHover(i), onTouchStart: () => setHover(i) });
const isLate = (i, n) => n > 3 && i >= n - 2;

/* ---------------------------------------------------------------- a ranking
 * One series: a bar a row, its figure at the tip. Several: stacked along the row, the total at the tip and a
 * key. A target or benchmark series is an upright mark on each row. */
export function HBars({ spec }) {
  const [hover, setHover] = useState(null);
  const f = fmtValue(spec.format, false);
  const looks = looksOf(spec.series);
  const all = spec.series.map((s, i) => ({ ...s, look: looks[i] }));
  const bars = all.filter((s) => !s.look.ref), refs = all.filter((s) => s.look.ref);
  const totals = spec.x.map((_, i) => bars.reduce((a, s) => a + Math.max(0, s.values[i] || 0), 0));
  const top = Math.max(1e-9, ...totals, ...refs.flatMap((r) => r.values.filter((v) => v != null)));
  const n = spec.x.length;
  const refKey = (rf) => lk(COL.INK, rf.style === "benchmark" ? "dotted" : "solid");
  return (
    <>
      <div className="af-rows" style={{ "--lab": `${labW(spec.x)}px`, "--room": `${roomFor(totals.map(f))}px` }} onMouseLeave={() => setHover(null)} role="img" aria-label={spec.title}>
        {spec.x.map((name, i) => (
          <div className={`af-row${hover === i ? " on" : ""}`} key={i} {...hoverProps(i, setHover)}>
            <span className="af-rl" title={name}>{name}</span>
            <span className="af-track">
              {totals[i] > 0 && (
                <span className="af-stack" style={{ width: `calc((100% - var(--room)) * ${totals[i] / top})` }}>
                  {bars.map((s, si) => { const v = Math.max(0, s.values[i] || 0); return v > 0 ? <i key={si} style={{ flex: `${v} 1 0`, background: s.look.color }} /> : null; })}
                </span>
              )}
              <span className="af-val" style={{ left: `calc((100% - var(--room)) * ${past(totals[i], Math.max(0, ...refs.map((rf) => rf.values[i] || 0)), top) / top} + 7px)` }}>{f(totals[i])}</span>
              {refs.map((rf, k) => (rf.values[i] == null ? null : <i key={k} className={`af-tick${rf.style === "benchmark" ? " dotted" : ""}`} style={{ left: `calc((100% - var(--room)) * ${rf.values[i] / top})` }} />))}
            </span>
            {hover === i && <RowTip title={name} up={isLate(i, n)} rows={[
              ...bars.map((s) => ({ n: s.name, v: f(s.values[i]), k: sw(s.look.color) })),
              ...(bars.length > 1 ? [{ n: "Total", v: f(totals[i]), k: null }] : []),
              ...refs.map((rf) => ({ n: rf.name, v: f(rf.values[i]), k: refKey(rf) })),
            ]} />}
          </div>
        ))}
      </div>
      {bars.length + refs.length > 1 && <Keys legend={[...bars.map((s) => ({ n: s.name, k: sw(s.look.color) })), ...refs.map((rf) => ({ n: rf.name, k: refKey(rf) }))]} />}
    </>
  );
}

/* ---------------------------------------------------------------- gained or lost
 * One signed series either side of a line: indigo to the right where it added, orange to the left where it
 * cost, the figure at each bar's end, as the Overview's gap card draws it. The line sits where the two sides
 * need it, so a launch that only lost does not give half the card to nothing. */
export function Diverging({ spec }) {
  const [hover, setHover] = useState(null);
  const s = spec.series[0];
  const vals = s.values.map((v) => v || 0);
  const fs = fmtSigned(spec.format);
  const neg = Math.max(0, ...vals.map((v) => -v)), pos = Math.max(0, ...vals);
  const z = Math.min(0.8, Math.max(0.2, neg / (neg + pos || 1)));
  const scale = Math.max(neg / z, pos / (1 - z)) || 1;
  const inner = "(100% - 2 * var(--room))";
  const at = (frac, px = 0) => `calc(var(--room) + ${inner} * ${frac}${px ? ` ${px > 0 ? "+" : "-"} ${Math.abs(px)}px` : ""})`;
  const n = spec.x.length;
  return (
    <div className="af-rows div" style={{ "--lab": `${labW(spec.x)}px`, "--room": `${roomFor(vals.map(fs))}px` }} onMouseLeave={() => setHover(null)} role="img"
      aria-label={`${spec.title}: ${spec.x.map((name, i) => `${name} ${fs(vals[i])}`).join(", ")}`}>
      {spec.x.map((name, i) => {
        const v = vals[i], w = Math.abs(v) / scale;
        return (
          <div className={`af-row${hover === i ? " on" : ""}`} key={i} {...hoverProps(i, setHover)}>
            <span className="af-rl" title={name}>{name}</span>
            <span className="af-track">
              <i className="af-zero" style={{ left: at(z) }} />
              {v !== 0 && <i className={`af-bar ${v > 0 ? "pos" : "neg"}`} style={{ left: at(v > 0 ? z : z - w, v > 0 ? 1 : 0), width: `calc(${inner} * ${w} - 1px)` }} />}
              <span className="af-val" style={v < 0 ? { left: at(z - w, -7), transform: "translate(-100%,-50%)" } : { left: at(z + w, 7) }}>{fs(v)}</span>
            </span>
            {hover === i && <RowTip title={name} up={isLate(i, n)} rows={[{ n: s.name, v: fs(v), k: sw(v >= 0 ? COL.IND : COL.ORANGE) }]} />}
          </div>
        );
      })}
      {spec.baseline && <div className="af-row base" aria-hidden="true"><span /><span className="af-track"><span className="af-basel" style={{ left: at(z) }}>{spec.baseline}</span></span></div>}
    </div>
  );
}

/* ---------------------------------------------------------------- two values a row
 * Each row's two figures as dots on one scale from zero, joined, the first series in the light step of the
 * indigo and the second in the indigo itself; each dot's figure outside it. */
export function Dumbbell({ spec }) {
  const [hover, setHover] = useState(null);
  const [a, b] = spec.series;
  const f = fmtValue(spec.format, false);
  const seen = [...a.values, ...b.values].filter((v) => v != null);
  const lo = Math.min(0, ...seen), hi = Math.max(0, ...seen, 1e-9);
  const frac = (v) => (v - lo) / (hi - lo);
  const inner = "(100% - 2 * var(--room))";
  const at = (v, px = 0) => `calc(var(--room) + ${inner} * ${frac(v)}${px ? ` ${px > 0 ? "+" : "-"} ${Math.abs(px)}px` : ""})`;
  const dot = (c) => ({ width: 8, height: 8, borderRadius: "50%", flex: "0 0 8px", background: c });
  const A = "#a7aeec", B = COL.IND;
  const n = spec.x.length;
  return (
    <>
      <div className="af-rows" style={{ "--lab": `${labW(spec.x)}px`, "--room": `${roomFor(seen.map(f))}px` }} onMouseLeave={() => setHover(null)} role="img" aria-label={spec.title}>
        {spec.x.map((name, i) => {
          const va = a.values[i], vb = b.values[i];
          const both = va != null && vb != null;
          const left = both ? Math.min(va, vb) : va ?? vb, right = both ? Math.max(va, vb) : va ?? vb;
          return (
            <div className={`af-row${hover === i ? " on" : ""}`} key={i} {...hoverProps(i, setHover)}>
              <span className="af-rl" title={name}>{name}</span>
              <span className="af-track">
                {both && va !== vb && <i className="af-join" style={{ left: at(left), width: `calc(${inner} * ${frac(right) - frac(left)})` }} />}
                {va != null && <i className="af-dot" style={{ left: at(va), background: A }} />}
                {vb != null && <i className="af-dot" style={{ left: at(vb), background: B }} />}
                {left != null && both && va !== vb && <span className="af-val" style={{ left: at(left, -10), transform: "translate(-100%,-50%)" }}>{f(left)}</span>}
                {right != null && <span className="af-val" style={{ left: at(right, 10) }}>{f(right)}</span>}
              </span>
              {hover === i && <RowTip title={name} up={isLate(i, n)} rows={[{ n: a.name, v: f(va), k: dot(A) }, { n: b.name, v: f(vb), k: dot(B) }]} />}
            </div>
          );
        })}
      </div>
      <Keys legend={[{ n: a.name, k: dot(A) }, { n: b.name, k: dot(B) }]} />
    </>
  );
}

/* ---------------------------------------------------------------- progress against targets
 * A name, a bar and a figure a row: the fill on a track of the same hue, running to the target, and an
 * upright where the target was once the fill has passed it. */
export function Meters({ spec }) {
  const f = fmtValue(spec.format, false);
  return (
    <div className="af-rows meters" style={{ "--lab": `${labW(spec.items.map((t) => t.label), 170)}px` }} role="img" aria-label={spec.title}>
      {spec.items.map((t, i) => {
        const top = Math.max(t.value, t.target);
        return (
          <div className="af-row" key={i} title={t.note || undefined}>
            <span className="af-rl" title={t.label}>{t.label}</span>
            <span className="af-meter">
              <i style={{ width: `${(t.value / top) * 100}%` }} />
              {t.value > t.target && <b style={{ left: `${(t.target / top) * 100}%` }} />}
            </span>
            <span className="af-mv"><b>{f(t.value)}</b> of {f(t.target)}<span className="af-mp">{whole(t.value / t.target)}</span></span>
          </div>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------- a funnel
 * The steps in order, each a bar on one baseline with its figure at the tip, and beside it the share of the
 * step before that came this far. A comparison is an upright on each row. */
export function Funnel({ spec }) {
  const [hover, setHover] = useState(null);
  const f = fmtValue(spec.format, false);
  const its = spec.items;
  const top = Math.max(1e-9, ...its.map((t) => Math.max(t.value, t.compare || 0)));
  const cmp = its.some((t) => t.compare !== undefined);
  const n = its.length;
  return (
    <>
      <div className="af-rows funnel" style={{ "--lab": `${labW(its.map((t) => t.label), 170)}px`, "--room": `${roomFor(its.map((t) => f(t.value)))}px` }} onMouseLeave={() => setHover(null)} role="img" aria-label={spec.title}>
        {its.map((t, i) => {
          const prev = i ? its[i - 1].value : null;
          const through = prev > 0 ? pctOf(t.value / prev) : null;
          return (
            <div className={`af-row${hover === i ? " on" : ""}`} key={i} {...hoverProps(i, setHover)}>
              <span className="af-rl" title={t.label}>{t.label}</span>
              <span className="af-track">
                {t.value > 0 && <span className="af-stack" style={{ width: `calc((100% - var(--room)) * ${t.value / top})` }}><i style={{ flex: "1 1 0", background: COL.IND }} /></span>}
                <span className="af-val" style={{ left: `calc((100% - var(--room)) * ${past(t.value, t.compare || 0, top) / top} + 7px)` }}>{f(t.value)}</span>
                {t.compare !== undefined && <i className="af-tick" style={{ left: `calc((100% - var(--room)) * ${t.compare / top})` }} />}
              </span>
              <span className="af-step">{through ? <><b>{through}</b><span className="af-w"> of the step before</span></> : null}</span>
              {hover === i && <RowTip title={t.label} up={isLate(i, n)} rows={[
                { n: "This step", v: f(t.value), k: sw(COL.IND) },
                ...(through ? [{ n: "Of the step before", v: through, k: null }] : []),
                ...(i && its[0].value > 0 ? [{ n: "Of the first step", v: pctOf(t.value / its[0].value), k: null }] : []),
                ...(t.compare !== undefined ? [{ n: spec.compare_name || "Compared with", v: f(t.compare), k: lk(COL.INK) }] : []),
              ]} />}
            </div>
          );
        })}
      </div>
      {cmp && <Keys legend={[{ n: "This launch", k: sw(COL.IND) }, { n: spec.compare_name || "Compared with", k: lk(COL.INK) }]} />}
    </>
  );
}

/* ---------------------------------------------------------------- a waterfall
 * A level, the steps that raise or lower it, and the level they reach: each step a bar from where the last
 * one ended, indigo up and orange down, a hairline carrying the level to the next row. */
export function Waterfall({ spec }) {
  const [hover, setHover] = useState(null);
  const f = fmtValue(spec.format, false), fs = fmtSigned(spec.format);
  let run = 0;
  const lastTotal = spec.items.map((t) => !!t.total).lastIndexOf(true);
  const rows = spec.items.map((t, i) => {
    if (t.total) { run = t.value; return { ...t, from: 0, to: t.value, color: i === lastTotal && i > 0 ? COL.IND : COL.GREY }; }
    const from = run; run += t.value;
    return { ...t, from, to: run, color: t.value >= 0 ? COL.MID : COL.ORANGE };
  });
  const lo = Math.min(0, ...rows.flatMap((r) => [r.from, r.to])), hi = Math.max(0, ...rows.flatMap((r) => [r.from, r.to]), 1e-9);
  const frac = (v) => (v - lo) / (hi - lo);
  const at = (v, px = 0) => `calc((100% - var(--room)) * ${frac(v)}${px ? ` + ${px}px` : ""})`;
  const n = rows.length;
  return (
    <div className="af-rows fall" style={{ "--lab": `${labW(rows.map((r) => r.label))}px`, "--room": `${roomFor(rows.map((r) => (r.total ? f(r.value) : fs(r.value))))}px` }} onMouseLeave={() => setHover(null)} role="img" aria-label={spec.title}>
      {rows.map((r, i) => {
        const a = Math.min(r.from, r.to), b = Math.max(r.from, r.to);
        return (
          <div className={`af-row${hover === i ? " on" : ""}${r.total ? " total" : ""}`} key={i} {...hoverProps(i, setHover)}>
            <span className="af-rl" title={r.label}>{r.label}</span>
            <span className="af-track">
              {i < n - 1 && <i className="af-conn" style={{ left: at(r.to) }} />}
              <i className={`af-bar ${r.total ? "pos" : r.value >= 0 ? "pos" : "neg"}`} style={{ left: at(a), width: `max(2px, calc((100% - var(--room)) * ${frac(b) - frac(a)}))`, background: r.color }} />
              <span className="af-val" style={{ left: at(b, 7) }}>{r.total ? f(r.value) : fs(r.value)}</span>
            </span>
            {hover === i && <RowTip title={r.label} up={isLate(i, n)} rows={r.total ? [{ n: "Level", v: f(r.value), k: sw(r.color) }] : [{ n: "Change", v: fs(r.value), k: sw(r.color) }, { n: "Level after it", v: f(r.to), k: null }]} />}
          </div>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------- a whole in its parts
 * One whole: a tall bar cut into its parts, each printing its share where it fits, and a key that names them
 * with their amounts. Several wholes: a bar a row on the same 100%. Never a pie: lengths on one line are
 * compared more truly than angles. */
export function Split({ spec }) {
  const [ref, w] = useBoxSize();
  const [hover, setHover] = useState(null);
  const f = fmtValue(spec.format, false);
  const parts = spec.series;
  const wholes = spec.x.map((name, i) => { const vals = parts.map((p) => Math.max(0, p.values[i] || 0)); return { name, vals, tot: vals.reduce((a, c) => a + c, 0) }; });
  const one = wholes.length === 1;
  const tall = wholes.length <= 6;
  const n = wholes.length;
  const bar = (wh, withRef) => (
    <span className={`af-split${tall ? " tall" : ""}`} ref={withRef ? ref : undefined}>
      {wh.vals.map((v, pi) => {
        if (!(v > 0)) return null;
        const share = v / wh.tot, px = (w || 0) * share;
        return <i key={pi} style={{ flex: `${v} 1 0`, background: SERIES[pi], color: inkOn(SERIES[pi]) }}>{tall && px >= 40 ? `${Math.round(share * 100)}%` : ""}</i>;
      })}
    </span>
  );
  const tipRows = (wh) => [...parts.map((p, pi) => ({ n: p.name, v: `${f(wh.vals[pi])} · ${wh.tot > 0 ? pctOf(wh.vals[pi] / wh.tot) : "-"}`, k: sw(SERIES[pi]) })), { n: "Total", v: f(wh.tot), k: null }];
  return (
    <>
      {one ? (
        <div className="af-rows one" onMouseLeave={() => setHover(null)} role="img" aria-label={spec.title}>
          <div className="af-row solo" {...hoverProps(0, setHover)}>{bar(wholes[0], true)}{hover === 0 && <RowTip title={wholes[0].name} rows={tipRows(wholes[0])} />}</div>
        </div>
      ) : (
        <div className="af-rows splits" style={{ "--lab": `${labW(spec.x, 170)}px` }} onMouseLeave={() => setHover(null)} role="img" aria-label={spec.title}>
          {wholes.map((wh, i) => (
            <div className={`af-row${hover === i ? " on" : ""}`} key={i} {...hoverProps(i, setHover)}>
              <span className="af-rl" title={wh.name}>{wh.name}</span>
              {wh.tot > 0 ? bar(wh, i === 0) : <span className="af-split none" />}
              {hover === i && <RowTip title={wh.name} up={isLate(i, n)} rows={tipRows(wh)} />}
            </div>
          ))}
        </div>
      )}
      <Keys legend={parts.map((p, pi) => ({ n: p.name, k: sw(SERIES[pi]), v: one ? f(wholes[0].vals[pi]) : undefined }))} />
    </>
  );
}

/* ---------------------------------------------------------------- headline tiles
 * One to six numbers that lead: a label, the figure, the change against something with which way is good,
 * a quiet note, and a small trend where there is one. */
const TONE_OF_DELTA = (t) => {
  if (t.tone === "good" || t.tone === "bad" || t.tone === "warn") return t.tone;
  if (!t.good || !t.delta) return "flat";
  return (t.delta > 0) === (t.good === "up") ? "good" : "bad";
};
export function Tiles({ spec }) {
  return (
    <div className="af-tiles" style={{ "--n": spec.items.length }}>
      {spec.items.map((t, i) => {
        const tone = TONE_OF_DELTA(t);
        return (
          <div className="af-tile" key={i}>
            <div className="af-tl" title={t.label}>{t.label}</div>
            <div className="af-tv">{fmtValue(t.format || spec.format, false)(t.value)}</div>
            {t.delta !== undefined && (
              <div className={`af-td ${tone}`}>
                {t.delta > 0 ? <Up /> : t.delta < 0 ? <Dn /> : null}
                <b>{fmtSigned(t.delta_format || t.format || spec.format)(t.delta)}</b>
                {t.delta_note ? <span>{t.delta_note}</span> : null}
              </div>
            )}
            {t.note ? <div className="af-tn">{t.note}</div> : null}
            {t.spark ? <Spark values={t.spark} w={120} h={26} label={`${t.label}: the trend`} /> : null}
          </div>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------- a table whose cells can draw
 * A column shows its values as written, or draws them: a bar beside the number, a signed change coloured by
 * which way is good, a small bar either side of a centre line for a distance from a yardstick, a status
 * pill, a sparkline, or the cell shaded by its value. A row can be a heading for the rows under it, the last
 * row a total, and one column can be stressed. */
export function StatusPill({ label, tone }) {
  const t = tone || toneOf(label);
  return <span className={`apill ${t}`}><i />{label}</span>;
}

const looksNumeric = (s) => /^[-+−€£$]?[\d.,]+%?[a-z]*$/i.test(String(s).replace(/\s/g, ""));

export function RichTable({ spec }) {
  const cols = spec.columns;
  const lastRow = spec.rows.length - 1;
  const body = spec.rows.filter(Array.isArray);
  // a total is not one of the things it adds up: the bars and the shading are scaled to the rows above it
  const scaled = spec.rows.filter((r, ri) => Array.isArray(r) && !(spec.total_row && ri === lastRow));
  const maxOf = cols.map((c, ci) => (c.as === "bar" || c.as === "heat" ? c.max || Math.max(1e-9, ...scaled.map((r) => (typeof r[ci] === "number" ? Math.abs(r[ci]) : 0))) : 0));
  const right = cols.map((c, ci) => {
    if (c.align) return c.align === "right";
    if (c.as === "delta" || c.as === "heat") return true;
    if (c.as !== "text") return false;
    const filled = body.map((r) => r[ci]).filter((v) => v !== null && v !== "-" && v !== "");
    return ci > 0 && filled.length > 0 && filled.every((v) => typeof v === "number" || looksNumeric(v));
  });
  const cell = (c, ci, v, isTotal) => {
    if (v === null || v === undefined) return <span className="dim">-</span>;
    if (isTotal && (c.as === "bar" || c.as === "heat")) return c.as === "bar" ? <span className="af-cbar"><span className="n">{fmtValue(c.format, false)(v)}</span><span className="t" /></span> : fmtValue(c.format, false)(v);
    switch (c.as) {
      case "status": return <StatusPill label={v.label} tone={v.tone} />;
      case "spark": return <Spark values={v} label={c.name} />;
      case "bar": return <span className="af-cbar"><span className="n">{fmtValue(c.format, false)(v)}</span><span className="t"><i style={{ width: `${Math.min(1, Math.abs(v) / maxOf[ci]) * 100}%` }} /></span></span>;
      case "delta": {
        const good = c.good ? (v > 0) === (c.good === "up") : null;
        return <span className={`af-td ${v === 0 || good === null ? "flat" : good ? "good" : "bad"}`}>{v > 0 ? <Up /> : v < 0 ? <Dn /> : null}<b>{fmtSigned(c.format)(v)}</b></span>;
      }
      case "diff": {
        const w = Math.min(1, Math.abs(v)) * 50;
        return <span className="af-diff"><span className="n">{fmtSigned(c.format || "percent")(v).replace(/\.\d+%$/, "%")}</span><span className="t"><i className={v >= 0 ? "pos" : "neg"} style={v >= 0 ? { left: "50%", width: `${w}%` } : { right: "50%", width: `${w}%` }} /></span></span>;
      }
      case "heat": {
        const fill = HEAT[Math.min(HEAT.length - 3, Math.floor((Math.abs(v) / maxOf[ci]) * (HEAT.length - 2)))];
        return <span className="af-heatc" style={{ background: fill, color: inkOn(fill) }}>{fmtValue(c.format, false)(v)}</span>;
      }
      default: return typeof v === "number" ? fmtValue(c.format, false)(v) : v;
    }
  };
  const cls = (ci) => `${right[ci] ? "num" : ""}${spec.highlight_column === ci ? " hi" : ""}${cols[ci].as !== "text" ? ` c-${cols[ci].as}` : ""}`.trim();
  return (
    <div className="atable rich">
      <table>
        <thead><tr>{cols.map((c, ci) => <th key={ci} className={cls(ci)} scope="col">{c.name}</th>)}</tr></thead>
        <tbody>
          {spec.rows.map((r, ri) => (Array.isArray(r) ? (
            <tr key={ri} className={spec.total_row && ri === lastRow ? "total" : undefined}>{cols.map((c, ci) => (ci === 0
              ? <th key={ci} scope="row" className={cls(ci)}>{cell(c, ci, r[ci], spec.total_row && ri === lastRow)}</th>
              : <td key={ci} className={cls(ci)}>{cell(c, ci, r[ci], spec.total_row && ri === lastRow)}</td>))}</tr>
          ) : (
            <tr key={ri} className="asect"><th colSpan={cols.length} scope="colgroup">{r.section}</th></tr>
          )))}
        </tbody>
      </table>
    </div>
  );
}

/* a figure as its table: the numbers behind a chart, for reading or for copying out */
export function DataTable({ view }) {
  return (
    <div className="atable data">
      <table>
        <thead><tr>{view.head.map((h, i) => <th key={i} className={view.numeric[i] ? "num" : ""} scope="col">{h}</th>)}</tr></thead>
        <tbody>{view.rows.map((r, ri) => <tr key={ri}>{r.map((c, ci) => (ci === 0 ? <th key={ci} scope="row">{c}</th> : <td key={ci} className={view.numeric[ci] ? "num" : ""}>{c}</td>))}</tr>)}</tbody>
      </table>
    </div>
  );
}
