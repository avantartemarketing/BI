/* A figure the Agent puts in the chat: a chart, a row of headline tiles or a
 * table, from a spec the server has checked (server/agent/charts.js) - one
 * the model asked for with its make_chart tool, or one a skill drew from the
 * evidence it gathered (server/agent/figures.js). Drawn in the dashboard's
 * chart style so it reads like a card, and living only in the chat.
 *
 * Every chart can be read as a table (the press at its top right): the
 * figures behind it, for anyone who would rather read numbers than marks,
 * and for copying out. The forms themselves are in agentFigures.jsx (plotted
 * on axes) and agentRows.jsx (laid out in rows, with the tiles and tables). */
import React, { useMemo, useState } from "react";
import { TrendChart, ColumnsChart, ScatterChart, Heatmap } from "./agentFigures.jsx";
import { HBars, Diverging, Dumbbell, Meters, Funnel, Waterfall, Split, Tiles, RichTable, DataTable } from "./agentRows.jsx";
import { tableView, tableText, asTSV } from "./agentFormat.mjs";
import { Bars, Check, Copy, TableIcon } from "./icons.jsx";

function Plot({ spec }) {
  const oneSigned = spec.series && spec.series.length === 1 && spec.series[0].values.some((v) => v < 0) && spec.x.length <= 40;
  switch (spec.type) {
    case "line": case "area": return <TrendChart spec={spec} />;
    // a single series that goes below zero reads as gained and lost, either side of a line
    case "bar": return oneSigned ? <Diverging spec={spec} /> : <ColumnsChart spec={spec} />;
    case "stacked_bar": return <ColumnsChart spec={spec} />;
    case "hbar": return oneSigned ? <Diverging spec={spec} /> : <HBars spec={spec} />;
    case "diverging": return <Diverging spec={spec} />;
    case "dumbbell": return <Dumbbell spec={spec} />;
    case "split": return <Split spec={spec} />;
    case "funnel": return <Funnel spec={spec} />;
    case "waterfall": return <Waterfall spec={spec} />;
    case "meters": return <Meters spec={spec} />;
    case "heatmap": return <Heatmap spec={spec} />;
    case "scatter": return <ScatterChart spec={spec} />;
    case "table": return <RichTable spec={spec} />;
    default: return <div className="achart-note">This figure could not be drawn.</div>;
  }
}

/* figures are drawn from model output: one that will not draw shows its title and a note, not a blank page */
class Guard extends React.Component {
  constructor(p) { super(p); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(prev) { if (this.state.failed && prev.children !== this.props.children) this.setState({ failed: false }); }
  render() { return this.state.failed ? <div className="achart-note">This figure could not be drawn.</div> : this.props.children; }
}

/* copy a table out as text a spreadsheet takes, and say so for a moment */
export function CopyPress({ text, label = "Copy the table" }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(typeof text === "function" ? text() : text); setDone(true); setTimeout(() => setDone(false), 1400); } catch { /* a browser that will not give the clipboard: nothing to say */ }
  };
  return <button type="button" className="ib atool" aria-label={done ? "Copied" : label} title={done ? "Copied" : label} onClick={copy}>{done ? <Check w={13} /> : <Copy w={13} />}</button>;
}

export default function AgentChart({ spec }) {
  const [asTable, setAsTable] = useState(false);
  const view = useMemo(() => (spec ? tableView(spec) : null), [spec]);
  if (!spec) return null;
  if (spec.type === "tiles") {
    return (
      <figure className="afig">
        <figcaption className="afig-cap"><span className="achart-t">{spec.title}</span>{spec.subtitle && <span className="achart-s">{spec.subtitle}</span>}</figcaption>
        <Guard><Tiles spec={spec} /></Guard>
        {spec.note && <div className="achart-src">{spec.note}</div>}
      </figure>
    );
  }
  const isTable = spec.type === "table";
  const copyText = () => { const t = isTable ? tableText(spec) : view; return t ? asTSV(t.head, t.rows) : ""; };
  return (
    <figure className={`achart t-${spec.type}${isTable || asTable ? " flush" : ""}`}>
      <figcaption>
        <div className="achart-h">
          <span className="achart-t">{spec.title}</span>
          {spec.subtitle && <span className="achart-s">{spec.subtitle}</span>}
        </div>
        <div className="achart-tools">
          {(isTable || asTable) && <CopyPress text={copyText} />}
          {view && (
            <button type="button" className="ib atool" aria-pressed={asTable} aria-label={asTable ? "Show the chart" : "Show as a table"} title={asTable ? "Show the chart" : "Show as a table"} onClick={() => setAsTable((v) => !v)}>
              {asTable ? <Bars w={13} /> : <TableIcon w={13} />}
            </button>
          )}
        </div>
      </figcaption>
      <Guard>{asTable && view ? <DataTable view={view} /> : <Plot spec={spec} />}</Guard>
      {(spec.note || spec.source) && (
        <div className="achart-foot">
          {spec.note && <div className="achart-src">{spec.note}</div>}
          {spec.source && <div className="achart-src">Source: {spec.source}</div>}
        </div>
      )}
    </figure>
  );
}
