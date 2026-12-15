/* The untracked note on a timed launch's channel cards (15 December 2026):
 * the TL build shares the signups and sales that carried no channel out over
 * the tracked ones hour by hour (etl/tl.py fold_untracked), so they vanish
 * from view; when they were more than snap.untrackedShare.noteFrom (10%) of
 * the release's signups or sales, the card says how much of its split rests
 * on that sharing, with Direct's share beside it when the page's Direct switch
 * spreads Direct the same way, as the LE page notes its untracked orders. */
import React from "react";
import { fmt } from "../format.mjs";

export default function UntrackedNote({ snap, kind = "units" }) {
  const u = snap && snap.untrackedShare;
  if (!u) return null;
  const v = kind === "signups" ? u.signups : u.units;
  const d = kind === "signups" ? u.signupsDirect : u.unitsDirect;
  const from = u.noteFrom ?? 0.1;
  if (!(v > from)) return null;
  const word = kind === "signups" ? "signups" : "sales";
  const p = (x) => `${fmt(x * 100, 0)}%`;
  const withDirect = !!u.directSpread && d > 0;
  const text = withDirect
    ? `${p(v)} of ${word} were untracked and ${p(d)} came Direct: both are shared across channels by each hour's mix`
    : `${p(v)} of ${word} were untracked and are shared across channels by each hour's mix`;
  return (
    <div className="un-note" title="Untracked: tracking failed (cookies declined, ad blockers, in-app browsers). Direct: the address typed in or a bookmark. Each hour they are shared across the channels by that hour's mix, so the totals are right but the split between channels is partly estimated.">
      <span className="un-dot" />{text}
    </div>
  );
}
