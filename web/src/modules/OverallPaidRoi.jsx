/* Overall paid ROI, a timed launch's inside its window (15 December 2026):
 * both campaigns together. paid.overall: the sign-up campaign's spend and the
 * pieces its paid signups have bought, the launch campaign's spend and the
 * pieces bought by paid buyers who had not signed up, and the two summed, each
 * with AA's and the artist's ROI at their share of the spend. AA's headline
 * is green at or over the target ROI, red under it. */
import React from "react";
import { Card } from "../ui.jsx";
import { fmt, fmtMoney } from "../format.mjs";

const has = (v) => v !== null && v !== undefined && Number.isFinite(v);
const r2 = (v) => (has(v) ? fmt(v, 2) : "–");

export default function OverallPaidRoi({ snap }) {
  const paid = snap.paid || {};
  const o = paid.overall;
  if (!o) return null;
  const target = paid.roiTarget ?? null;
  const rag = (v) => (!has(v) || !has(target) ? "" : v >= target ? "rag-up" : "rag-dn");
  const row = (name, p, cls) => (
    <tr className={cls}>
      <td>{name}</td><td>{fmtMoney(p.spend, 0)}</td><td>{fmt(p.pieces)}</td>
      <td className={rag(p.roi)}>{r2(p.roi)}</td><td>{r2(p.roiArtist)}</td>
    </tr>
  );
  return (
    <Card title="Overall paid ROI" aria={`Overall paid ROI: both campaigns together, AA ${r2(o.roi)}, artist ${r2(o.roiArtist)}`}>
      <div className="pl-row">
        <div className="pl-stat" title={has(target) ? `Green at or over the target ROI of ${fmt(target, 1)}, red under it` : undefined}>
          <span className="pl-l">AA ROI</span><span className={`pl-v ${rag(o.roi)}`}>{r2(o.roi)}</span>
        </div>
        <div className="pl-stat" title="The artist's return on their share of both campaigns' spend">
          <span className="pl-l">Artist ROI</span><span className="pl-v">{r2(o.roiArtist)}</span>
        </div>
      </div>
      <table className="pl-tbl op-tbl">
        <thead><tr><th>Campaign</th><th>Spend</th><th>Pieces</th><th>AA ROI</th><th>Artist ROI</th></tr></thead>
        <tbody>
          {row("Sign-up", o.signup)}
          {row("Launch", o.launch)}
          {row("Total", o, "op-tot")}
        </tbody>
      </table>
      <div className="pl-note">Sign-up pieces are what paid signups have bought; launch pieces are buyers who had not signed up, with paid's share of Direct and untracked sales.</div>
    </Card>
  );
}
