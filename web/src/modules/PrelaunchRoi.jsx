/* Pre-launch ROI, a timed launch's inside its window (9 December 2026): the
 * sign-up campaign's return on what its paid signups have actually bought,
 * where before the window it rested on the basket's predicted signup -> order
 * rate. paid.prelaunch: the sign-up campaign's whole spend; the paid signups,
 * those made since the sales opened with them (21 December 2026),
 * and how many of them have ordered (the rate rises through the window as
 * they convert); the pieces those orders took, at the window's pieces per
 * order, each worth a paid sale to AA and to the artist; and the two ROIs, at
 * each party's share of the spend. AA's is green at or over the target ROI,
 * red under it. */
import React from "react";
import { Card } from "../ui.jsx";
import { fmt, fmtMoney } from "../format.mjs";

const has = (v) => v !== null && v !== undefined && Number.isFinite(v);

export default function PrelaunchRoi({ snap }) {
  const paid = snap.paid || {};
  const p = paid.prelaunch;
  if (!p) return null;
  const target = paid.roiTarget ?? null;
  const rag = (v) => (!has(v) || !has(target) ? "" : v >= target ? "rag-up" : "rag-dn");
  const pctRate = has(p.rate) ? `${fmt(p.rate * 100, 1)}%` : "–";
  const stat = (label, v, cls, tip) => (
    <div className="pl-stat" title={tip}>
      <span className="pl-l">{label}</span>
      <span className={`pl-v ${cls}`}>{has(v) ? fmt(v, 2) : "–"}</span>
    </div>
  );
  return (
    <Card title="Pre-launch ROI" aria={`Pre-launch ROI: the sign-up campaign's return on what its signups have bought, AA ${has(p.roi) ? fmt(p.roi, 2) : "not read"}`}>
      <div className="pl-row">
        {stat("AA ROI", p.roi, rag(p.roi), has(target) ? `Green at or over the target ROI of ${fmt(target, 1)}, red under it` : undefined)}
        {stat("Artist ROI", p.roiArtist, "", "The artist's return on their share of the sign-up campaign's spend")}
      </div>
      <table className="pl-tbl">
        <tbody>
          <tr><td>Paid signups</td><td>{fmt(p.signups)}</td></tr>
          <tr><td>Have ordered so far</td><td>{fmt(p.converted)} <span className="pl-dim">({pctRate})</span></td></tr>
          <tr><td>Units bought</td><td>{fmt(p.pieces)} <span className="pl-dim">at {fmt(p.piecesPerOrder, 2)} per order</span></td></tr>
          <tr><td>Sign-up campaign spend</td><td>{fmtMoney(p.spend, 0)}</td></tr>
        </tbody>
      </table>
      <div className="pl-note">Rises through the window as more paid signups order.</div>
    </Card>
  );
}
