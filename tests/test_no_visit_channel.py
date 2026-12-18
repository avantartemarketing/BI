#!/usr/bin/env python3
"""An entry or signup made in no recorded visit is Untracked (docs/DATA_MODEL.md
1.3, 18 December 2026).

The feed credits an event with a channel by split touch and, for a draw entry
or a timed launch's signup made in no recorded visit, hands it the channel of
the account's later tracked visit (on a timed launch, the purchase). The
builds read such an event as Untracked instead, by the event's own channel,
so it is shared out with the rest of Untracked; purchases keep the channel
the feed gives them, and a file without the event's own channel is read as
credited. Run:
  python3 tests/test_no_visit_channel.py
"""
from __future__ import annotations

import pathlib
import sys
import tempfile

import pandas as pd

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "etl"))
import aggregate_events as le  # noqa: E402
import aggregate_tl as tl_agg  # noqa: E402

REL = "An Artist · A Work · 2026 Q4"


def tl_rows() -> pd.DataFrame:
    rows = [
        # event, own channel, credited channel, converted, account
        ("signup", "untracked", "AA Email Auto", "true", "a1"),    # lost its tag, bought from the automated email
        ("signup", "untracked", "Direct", "true", "a2"),           # lost its tag, bought on a direct visit
        ("signup", "Untracked", "untracked", "false", "a3"),       # lost its tag, has not bought
        ("signup", "Direct", "Direct", "true", "a4"),              # a recorded visit with no tag: Direct stays Direct
        ("signup", "Paid Social", "Paid Social", "false", "a5"),
        ("signup", "AA Email Auto", "AA Email Auto", "true", "a6"),  # signed up in a visit from the email itself
        ("purchase", "AA Email Auto", "AA Email Auto", "", "a1"),
        ("purchase", "untracked", "Paid Social", "", "a7"),        # a purchase keeps the feed's channel
        ("signup", "", "Organic Search", "false", "a8"),           # an empty own channel is not the marker
    ]
    f = pd.DataFrame(rows, columns=["event_name", tl_agg.OWN_CH, tl_agg.CH, "converted_signup", "aa_account_id"])
    f["event_timestamp"] = "2026-12-01T10:00:00.000Z"
    f["event_date"] = "2026-12-01"
    f[tl_agg.REL] = REL
    f["launch_date"] = "2026-12-10T17:00:00.000Z"
    f["order_pieces"] = f["event_name"].eq("purchase").astype(int)
    for c in tl_agg.EVENT_COLS:
        if c not in f.columns:
            f[c] = ""
    return f


def test_tl() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        path = pathlib.Path(tmp) / "tl_events.csv"
        tl_rows().to_csv(path, index=False)
        tl_agg.EVENTS = path
        ev = tl_agg.load_events()
        by = dict(zip(ev["aa_account_id"] + "/" + ev["event_name"], ev["channel"]))
        assert by["a1/signup"] == "Untracked" and by["a2/signup"] == "Untracked" and by["a3/signup"] == "Untracked", by
        assert by["a4/signup"] == "Direct" and by["a5/signup"] == "Paid Social" and by["a6/signup"] == "AA Email Auto", by
        assert by["a1/purchase"] == "AA Email Auto" and by["a7/purchase"] == "Paid Social", by
        assert by["a8/signup"] == "Organic Search", by
        # the conversions move with their signups: two of the three untracked ones ordered
        d = tl_agg.metric_frame(ev.rename(columns={tl_agg.REL: "release"}), ["release", "channel"]).set_index("channel")
        assert d.loc["Untracked", "signups"] == 3 and d.loc["Untracked", "signups_converted"] == 2, d
        assert d.loc["AA Email Auto", "signups"] == 1 and d.loc["AA Email Auto", "signups_converted"] == 1, d
        assert d.loc["Direct", "signups"] == 1 and d.loc["Direct", "signups_converted"] == 1, d
        assert d["signups"].sum() == 7 and d["signups_converted"].sum() == 4 and d["units"].sum() == 2, d
        c = tl_agg.conversions(ev)
        assert c.loc[c["channel"] == "Untracked", "signups"].sum() == 3, c
        # a file without the event's own channel is read as the feed credits it
        tl_rows().drop(columns=[tl_agg.OWN_CH]).to_csv(path, index=False)
        ev = tl_agg.load_events()
        by = dict(zip(ev["aa_account_id"] + "/" + ev["event_name"], ev["channel"]))
        assert by["a1/signup"] == "AA Email Auto" and by["a2/signup"] == "Direct" and by["a3/signup"] == "Untracked", by


def test_le() -> None:
    rows = [
        ("draw entry intent", "untracked", "Direct"),
        ("draw entry intent", "untracked", "Paid Social"),
        ("draw entry intent", "untracked", "untracked"),
        ("draw entry intent", "Direct", "Direct"),
        ("draw entry intent", "Paid Social", "Paid Social"),
        ("draw entry intent", None, "AA Email Man"),
        ("purchase", "untracked", "Paid Social"),       # a win charged with nobody on the site: the entry's channel
        ("purchase", "untracked", "untracked"),
    ]
    f = pd.DataFrame(rows, columns=["event_name", le.OWN_CH, le.CH])
    for dtype in ("category", object):
        g = f.astype({c: dtype for c in f.columns})
        out = le.entry_channel(g)
        assert le.OWN_CH not in out.columns and len(out) == len(f)
        assert out[le.CH].astype(str).tolist() == ["untracked", "untracked", "untracked", "Direct", "Paid Social",
                                                    "AA Email Man", "Paid Social", "untracked"], out[le.CH].tolist()
    # nothing to move: the frame's channel column is left as it came
    g = f[f["event_name"] == "purchase"].astype("category")
    out = le.entry_channel(g)
    assert out[le.CH].tolist() == g[le.CH].tolist() and str(out[le.CH].dtype) == "category"
    # an older file without the event's own channel comes back as it is
    old = f.drop(columns=[le.OWN_CH])
    assert le.entry_channel(old) is old
    assert le.OWN_CH in le.EVENT_COLS and tl_agg.OWN_CH in tl_agg.EVENT_COLS


if __name__ == "__main__":
    test_tl()
    test_le()
    print("no-visit channel: ok")
