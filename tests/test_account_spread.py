#!/usr/bin/env python3
"""The Direct spread by who the people were (docs 1.3, 21 December 2026).

On a draw launch Direct and organic search are both shared out. What they
brought from accounts new to the launch goes to every channel in proportion
to its own new accounts that day, Avant Arte's social counted
SOCIAL_NEW_WEIGHT times; what they brought from accounts that already existed
goes to the channels that are not paid, on their own existing accounts. A
column with no account behind it (the sessions) is shared on the whole mix.
On a timed launch the same holds for the signups, Direct alone: search stays
a channel there, and the window's orders and units are shared as before.
Totals are kept, and a feed that does not say which accounts are new is
shared as it always was.
python3 tests/test_account_spread.py (needs pandas)"""
import sys, pathlib
from datetime import date, timedelta
ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "etl"))
import numpy as np
import pandas as pd
import build, tl, aggregate_events as agg, aggregate_tl

failed = 0
def check(cond, msg):
    global failed
    if not cond: failed += 1; print("FAIL", msg)
def close(a, b, tol=1e-9):
    return a is not None and b is not None and abs(a - b) <= tol * max(abs(b), 1.0)

W = build.SOCIAL_NEW_WEIGHT
E = "Draw_Entries_Eligible_Units"
d1, d2, d3 = date(2026, 12, 1), date(2026, 12, 2), date(2026, 12, 3)

# ---- the draw build: a window of three days
#          channel            day  sessions entries  new share of the entries
rows = [("Direct",           d1, 100.0, 20.0, 0.5), ("Organic Search", d1, 50.0, 10.0, 0.8),
        ("Paid Social",      d1, 200.0, 30.0, 0.9), ("AA Email Man",   d1, 100.0, 40.0, 0.1),
        ("AA Meta",          d1, 50.0, 10.0, 0.5),
        ("Direct",           d2, 10.0, 5.0, 0.4),   ("AA Email Man",   d2, 10.0, 5.0, 0.0),   # no new account to take day 2's new part
        ("Direct",           d3, 4.0, 2.0, 0.0),    ("Paid Social",    d3, 6.0, 3.0, 1.0)]     # no existing account to take day 3's
win = pd.DataFrame([r[:4] for r in rows], columns=["channel", "event_date", "Sessions_Total", E])
idx = pd.MultiIndex.from_tuples([(r[1], r[0]) for r in rows], names=["event_date", "channel"])
day = pd.DataFrame({E: [r[4] for r in rows]}, index=idx)
shares = {"day": day, "channel": day.groupby(level="channel").mean(), "all": pd.Series({E: 0.5})}
out = build.share_direct(win, shares)
check(not set(out["channel"]) & set(build.SPREAD_SOURCES), "Direct and search both leave the frame")
for col in ("Sessions_Total", E):
    check(close(float(out[col].sum()), float(win[col].sum())), f"{col}: the window's total is kept ({out[col].sum()} vs {win[col].sum()})")
got = out.set_index(["event_date", "channel"])[E]
# day 1: the sources hold 20 x .5 + 10 x .8 = 18 from new accounts and 12 from existing ones.
# New weights: paid 30 x .9 = 27, email 40 x .1 = 4, social 10 x .5 x W. Existing (paid takes none): email 36, social 5.
new_w = {"Paid Social": 27.0, "AA Email Man": 4.0, "AA Meta": 5.0 * W}
tw = sum(new_w.values())
# day 2's 2 new entries find no new account that day, and day 3's 2 existing ones no existing account off paid:
# each is pooled and shared on the window's weights (new: day 1's and paid's 3 on day 3; existing: email 36 + 5, social 5)
win_new = {"Paid Social": 27.0 + 3.0, "AA Email Man": 4.0, "AA Meta": 5.0 * W}
twn = sum(win_new.values())
exp_paid_d1 = 30 + 18 * 27 / tw + 2 * 27 / twn
exp_email_d1 = 40 + 18 * 4 / tw + 12 * 36 / 41 + 2 * 4 / twn + 2 * 36 / 46
exp_social_d1 = 10 + 18 * 5 * W / tw + 12 * 5 / 41 + 2 * 5 * W / twn + 2 * 5 / 46
check(close(got[(d1, "Paid Social")], exp_paid_d1), f"paid takes its share of the new accounts and none of the existing ones: {got[(d1, 'Paid Social')]} vs {exp_paid_d1}")
check(close(got[(d1, "AA Email Man")], exp_email_d1), f"email takes little of the new and most of the existing: {got[(d1, 'AA Email Man')]} vs {exp_email_d1}")
check(close(got[(d1, "AA Meta")], exp_social_d1), f"social's new accounts count {W} times: {got[(d1, 'AA Meta')]} vs {exp_social_d1}")
check(close(got[(d2, "AA Email Man")], 5 + 3 + 2 * 5 / 46), f"day 2's existing part lands on email that day: {got[(d2, 'AA Email Man')]}")
check(close(got[(d3, "Paid Social")], 3 + 2 * 3 / twn), f"day 3's existing part never lands on paid: {got[(d3, 'Paid Social')]}")
# the sessions have no account behind them: both sources on the whole mix of the day
s1 = out.set_index(["event_date", "channel"])["Sessions_Total"]
check(close(s1[(d1, "Paid Social")], 200 + 150 * 200 / 350), f"sessions are shared on the whole mix: {s1[(d1, 'Paid Social')]}")
# less to paid than the rule before it gave, on a frame where Direct leans existing
before = build.redistribute_channel(win, "Direct")
check(float(out.loc[out["channel"] == "Paid Social", E].sum()) < float(before.loc[before["channel"] == "Paid Social", E].sum()) + 10,
      "paid's entries are bounded by the old rule's plus search's")
check(build.share_direct(win, None).equals(build.redistribute_channel(win, "Direct")), "a feed that does not say who is new is spread as it was: Direct alone, on the whole mix")
# a row the day's reading does not cover takes its channel's over the window, then the window's (the frames' own
# values are read-only under pandas 3, which once stopped every draw page here)
thin = {"day": day.drop(index=[(d2, "AA Email Man"), (d3, "Paid Social")]), "channel": shares["channel"].drop(index=["Paid Social"]), "all": shares["all"]}
o2 = build.share_direct(win, thin)
check(close(float(o2[E].sum()), float(win[E].sum())) and not o2[E].isna().any(), "a thin reading still keeps the window's total")
# a frame's own column can stand for an account-based one (the line's ad set rows)
f = win.rename(columns={E: "rows"})[["channel", "event_date", "rows"]]
g = build.share_direct(f, shares, {"rows": E})
check(close(float(g.set_index(["event_date", "channel"])["rows"][(d1, "Paid Social")]), exp_paid_d1), "fold_line_paid's rows are shared as the page's entries are")
# nothing to share over, nothing lost that keep_units cannot see
alone = win[win["channel"].isin(build.SPREAD_SOURCES)]
al = build.share_direct(alone, shares)
check(set(al["channel"]) == {"Organic Search"} and close(float(al[E].sum()), float(alone[E].sum())), "with nothing else in the window search stays a channel and takes Direct, as it did")
check(build.share_direct(alone[alone["channel"] == "Direct"], shares).empty, "a window of Direct alone comes back empty, as before (keep_units puts it back)")

# ---- the new accounts' share of a window, read off the feeds
at = pd.DataFrame([{"channel": c, "event_date": d, "simple_release_name": "R", "campaign_stage": "launch", "Sessions_Total": s, E: e,
                    "Total_Product_Units": 0.0, "Product_Units_Private_Room": 0.0, "Draw_Entries_Total_Units_No_Conv": 0.0}
                   for c, d, s, e, _ in rows])
build._NEW_PARTS = {"R": pd.DataFrame([{"event_date": d, "channel": c, E: e * f} for c, d, _, e, f in rows])}
sh = build.new_shares("R", at, None, d1, d3)
check(sh is not None and close(float(sh["day"][E][(d1, "Paid Social")]), 0.9) and close(float(sh["day"][E][(d2, "AA Email Man")]), 0.0),
      "new_shares: the part over the whole, per channel and day")
check(close(float(sh["channel"][E]["Direct"]), (10 + 2 + 0) / 27) and close(float(sh["all"][E]), sum(e * f for _, _, _, e, f in rows) / sum(e for _, _, _, e, _ in rows)),
      "and per channel and in all over the window, for the days that have no reading")
check("Sessions_Total" not in sh["day"].columns, "the sessions have no account")
check(build.new_shares("Another", at, None, d1, d3) is None, "a release the file does not know has no shares")
build._NEW_PARTS = None

# ---- the benchmark's split: each group pulls on what moves as the cohort's did
profile = {"units": 800.0, "sessions": 40000.0, "entries": 1000.0, "cost_per_purchase": 50.0,
           "units_by_group": {"aa_email": 300.0, "aa_social": 50.0, "referral_artist": 30.0, "organic_search": 40.0, "direct_other": 180.0, "paid": 200.0},
           "sessions_by_group": {"aa_email": 10000.0, "aa_social": 2000.0, "referral_artist": 500.0, "organic_search": 3000.0, "direct_other": 4500.0, "paid": 20000.0},
           "share_units": {}, "share_sessions": {}}
pull = {"aa_email": 1.2, "aa_social": 2.0, "referral_artist": 1.0, "direct_other": 1.0, "paid": 0.5}
norm = {"units": 0.5, "sessions": 0.6, "entries": 0.5, "n": 20, "landing": {"units": pull, "sessions": pull, "n": 20}}
sp = build.spread_profile(profile, norm)
ug = sp["units_by_group"]
moved = 180 * 0.5 + 40
tot = 300 * 1.2 + 50 * 2.0 + 30 + 90 + 200 * 0.5
check(close(sum(ug.values()), 800.0, 1e-6), f"the benchmark's units are kept: {sum(ug.values())}")
check(ug["organic_search"] == 0.0 and close(ug["direct_other"], 90 + moved * 90 / tot, 1e-6), f"search moves whole, Direct's share of its group with it: {ug}")
check(close(ug["paid"], 200 + moved * 100 / tot, 1e-6) and close(ug["aa_email"], 300 + moved * 360 / tot, 1e-6), "and each group takes by its size and its pull")
check(close(sp["cost_scale"], 200 / (200 + moved * 100 / tot), 1e-6) and close(sp["cost_per_purchase"] * ug["paid"], 50.0 * 200, 1e-6), "the paid budget does not move with the switch")
unpaid_basket = {**profile, "units_by_group": {**profile["units_by_group"], "paid": 0.0}}
np_ = build.spread_profile(unpaid_basket, norm)
check(np_["units_by_group"]["paid"] == 0.0 and "cost_scale" not in np_, "a basket with no paid units is given none: the switch makes no budget")
flat = build.spread_profile(profile, {k: v for k, v in norm.items() if k != "landing"})
check(flat["units_by_group"]["organic_search"] > 0 and close(flat["units_by_group"]["paid"], 200 + 90 * 200 / 710, 1e-6), "without the cohort's reading the split is spread as it was")

# what no channel did any of itself goes on the window's sessions, so the window's total holds
lone = pd.DataFrame([("Organic Search", d1, 10.0, 3.0), ("Paid Social", d1, 30.0, 0.0), ("AA Email Man", d1, 10.0, 0.0)],
                    columns=["channel", "event_date", "Sessions_Total", E])
lo = build.share_direct(lone, shares).set_index("channel")
check(close(float(lo[E].sum()), 3.0) and close(float(lo.loc["Paid Social", E]), 3.0 * 30 / 40), f"entries only search has are kept, on the sessions: {lo[E].to_dict()}")
bare = lone.assign(Sessions_Total=[10.0, 0.0, 0.0])
bo = build.share_direct(bare, shares)
check(close(float(bo["Sessions_Total"].sum()), 10.0) and close(float(bo[E].sum()), 3.0), "and where the other channels have no sessions either, evenly: nothing is lost")

# ---- the draw aggregation: the new accounts' part of each column
ev = pd.DataFrame({
    agg.CH: ["Direct", "Direct", "Paid Social", "Direct"], "event_date": pd.to_datetime(["2026-12-01"] * 4),
    "event_name": ["draw entry intent", "draw entry intent", "draw entry intent", "purchase"], "aa_account_id": ["a", "b", "c", "b"],
    "simple_release_name": ["R"] * 4, "draw_id": ["d", "d", "d", None], "units_once": [1.0, 2.0, 1.0, 0.0], "order_pieces": [0.0, 0.0, 0.0, 2.0],
    "account_known": [False, True, False, True], "exclusion_reason": [None] * 4, "launch_date": pd.to_datetime(["2026-12-10"] * 4),
    **{c: [None] * 4 for c in agg.CLOCK}, **{c: [False] * 4 for c in agg.FLAGS}})
ev["draw_entry_eligible"] = [True, True, True, False]
ev["route"] = "Other"
de, pu = ev[ev["event_name"] == "draw entry intent"], ev[ev["event_name"] == "purchase"]
new = agg.new_account_parts(de, pu, agg.conversion_rows(de, pu, as_of=pd.Timestamp("2026-12-02")))
byc = new.set_index(agg.CH)
check(close(float(byc.loc["Direct", E]), 1.0) and close(float(byc.loc["Direct", "Draw_Entries"]), 1.0) and close(float(byc.loc["Paid Social", E]), 1.0),
      f"the entries of the accounts new to the launch, and the people behind them: {new.to_dict('records')}")
check(float(byc.loc["Direct", "Total_Product_Units"]) == 0.0, "a purchase by an account that already existed is in no new part")
check(agg.new_account_parts(de.drop(columns=["account_known"]), pu, None) is None, "an older feed has no new part, and the build shares Direct as it did")

# ---- the timed launches: the signups by who signed up, Direct alone
f = pd.DataFrame([
    ("R", "2026-12-01", "Direct", 20.0, 100.0, 4.0), ("R", "2026-12-01", "Paid Social", 30.0, 200.0, 6.0), ("R", "2026-12-01", "AA Email Man", 40.0, 100.0, 8.0),
    ("R", "2026-12-01", "AA Meta", 10.0, 50.0, 2.0), ("R", "2026-12-01", "Organic Search", 10.0, 50.0, 2.0),
    ("R", "2026-12-02", "Direct", 5.0, 10.0, 0.0), ("R", "2026-12-02", "AA Email Man", 5.0, 10.0, 0.0),
], columns=["release", "date", "channel", "signups", "sessions", "units"])
f["day"] = pd.to_datetime(f["date"]).dt.date
f["group"] = f["channel"].map(tl.GROUP_OF)
acc = f[["release", "date", "channel", "signups"]].copy()
acc["signups_new"] = [10.0, 27.0, 4.0, 5.0, 8.0, 2.0, 0.0]
o = tl.spread_direct(f, ["day", "date"], new=acc, on=["release", "date", "channel"])
for col in ("signups", "sessions", "units"):
    check(close(float(o[col].sum()), float(f[col].sum())), f"TL {col}: the total is kept")
t1 = o[o["date"] == "2026-12-01"].set_index("channel")
tw = 27 + 4 + 5 * W + 8
check(close(float(t1.loc["Paid Social", "signups"]), 30 + 10 * 27 / tw), f"TL: paid takes its share of Direct's new signups alone: {t1.loc['Paid Social', 'signups']}")
check(close(float(t1.loc["AA Email Man", "signups"]), 40 + 10 * 4 / tw + 10 * 36 / 43), "TL: email takes most of the existing ones")
check(close(float(t1.loc["Organic Search", "signups"]), 10 + 10 * 8 / tw + 10 * 2 / 43), "TL: search stays a channel and takes its share")
check(close(float(t1.loc["Paid Social", "sessions"]), 200 + 100 * 200 / 400) and close(float(t1.loc["Paid Social", "units"]), 6 + 4 * 6 / 18),
      "TL: the sessions and the window's units are shared on the whole mix, as before")
old = tl.spread_direct(f, ["day", "date"])
check(close(float(old[(old["channel"] == "Paid Social") & (old["date"] == "2026-12-01")]["signups"].sum()), 30 + 20 * 30 / 90), "TL: without the accounts, the whole mix as before")
# the feed's frames come apart at the door: the cards read the counts they always read
daily = f.drop(columns=["day", "group"]).assign(signups_new=acc["signups_new"])
plain, beside = tl.split_new(daily, ["release", "date", "channel"])
check("signups_new" not in plain.columns and list(beside.columns) == ["release", "date", "channel", "signups", "signups_new"], "split_new: the new accounts' part is read apart from the frame")
check(tl.split_new(plain, ["release", "date", "channel"])[1] is None, "and an older file has none")
# the aggregation writes it beside the counts
tev = pd.DataFrame({"release": ["R"] * 3, "date": ["2026-12-01"] * 3, "channel": ["Direct"] * 3, "signup": [True, True, False], "purchase": [False, False, True],
                    "converted": [True, False, False], "release_sub": [True, True, False], "product_sub": [False, False, False], "cancelled": [False] * 3,
                    "pieces": [0.0, 0.0, 1.0], "private": [False] * 3, "with_signup": [False, False, True], "fresh": [True, False, False]})
mf = aggregate_tl.metric_frame(tev, ["release", "date", "channel"]).iloc[0]
check(mf["signups"] == 2 and mf["signups_new"] == 1 and mf["signups_converted_new"] == 1 and mf["signups_release_new"] == 1, f"aggregate_tl: the signups by new accounts beside the signups: {mf.to_dict()}")
check("signups_new" not in aggregate_tl.metric_frame(tev.drop(columns=["fresh"]), ["release", "date", "channel"]).columns, "and none from a feed without the test")

# ---- the day-by-day tables share as the pages do (etl/funnel_daily.py)
import funnel_daily as fd
names, roles = fd.channel_names(build.DISPLAY_GROUPS), fd.channel_roles(build.DISPLAY_GROUPS)
windows = [{"release": "R", "announce": d1, "close": d3, "start": d1, "end": d3, "orders": False},
           {"release": "Q", "announce": d1, "close": d3, "start": d1, "end": d3, "orders": False}]
at2 = pd.concat([at, at.assign(simple_release_name="Q")], ignore_index=True)
parts = {"R": pd.DataFrame([{"event_date": d, "channel": c, E: e * f, "Total_Product_Units": 0.0} for c, d, _, e, f in rows])}
tab = fd.le_table(at2, windows, names, new=parts, roles=roles)
r_tab, q_tab = tab[tab["release"] == "R"], tab[tab["release"] == "Q"]
page = out.assign(channel=out["channel"].map(names)).groupby(["event_date", "channel"])[["Sessions_Total", E]].sum()
for (d, ch), row in page.iterrows():
    t = r_tab[(r_tab["date"] == d.isoformat()) & (r_tab["channel"] == ch)]
    check(len(t) == 1 and close(float(t["entries_spread"].iloc[0]), round(float(row[E]), 2), 1e-9)
          and close(float(t["visits_spread"].iloc[0]), round(float(row["Sessions_Total"]), 2), 1e-9),
          f"the table's {ch} on {d} is the page's: {t[['visits_spread', 'entries_spread']].to_dict('records')} vs {row.to_dict()}")
for ch in (fd.DIRECT, roles["search"]):
    check(float(r_tab.loc[r_tab["channel"] == ch, ["visits_spread", "entries_spread"]].to_numpy().sum()) == 0.0, f"{ch} reads zero in the shared columns")
check(close(float(r_tab["entries_spread"].sum()), float(r_tab["entries"].sum()), 1e-6) and close(float(r_tab["visits_spread"].sum()), float(r_tab["visits"].sum()), 1e-6),
      "the table's two readings add up to the same totals")
# a launch the feed says nothing for is shared as it was: Direct alone, on the whole mix, search a channel
plain = fd.le_table(at2, windows, names)
check(q_tab.drop(columns=["release"]).reset_index(drop=True).equals(plain[plain["release"] == "Q"].drop(columns=["release"]).reset_index(drop=True)),
      "a launch without account data reads as before")
check(float(q_tab.loc[q_tab["channel"] == roles["search"], "entries_spread"].sum()) > 0, "and its search stays a channel")
check(list(tab.columns) == fd.LE_COLUMNS, "the table's columns do not change")
# the timed launches: Direct's signups by who signed up, search a channel, untracked apart
tdaily = pd.concat([f.drop(columns=["day", "group"]).assign(orders=0.0, signups_new=acc["signups_new"]),
                    pd.DataFrame([{"release": "R", "date": "2026-12-01", "channel": "Untracked", "signups": 7.0, "sessions": 9.0, "units": 1.0, "orders": 0.0, "signups_new": 7.0}])],
                   ignore_index=True)
tdaily["date"] = pd.to_datetime(tdaily["date"]).dt.date
twin = [{"release": "R", "announce": d1, "open": d3, "start": d1, "end": d3}]
tt = fd.tl_table(tdaily, twin, names, roles)
td1 = tt[tt["date"] == "2026-12-01"].set_index("channel")
# a day with nothing to weigh a part by: the page keeps it in its day, the table pools it over the launch's days
# (as its spread() always has), so the two agree launch by launch
tot_page = o.assign(name=o["channel"].map(names)).groupby("name")["signups"].sum()
tot_tab = tt.groupby("channel")["signups_spread"].sum()
for ch in (roles["paid"], "AA Email", roles["social"], roles["search"]):
    check(close(float(tot_tab[ch]), float(tot_page[ch]), 1e-3), f"TL table: {ch}'s signups over the launch are the page's: {tot_tab[ch]} vs {tot_page[ch]}")
check(float(td1.loc[fd.UNTRACKED, "signups_spread"]) == 7.0 and float(td1.loc[fd.DIRECT, "signups_spread"]) == 0.0, "TL table: untracked keeps its own and Direct reads zero")
check(close(float(tt["signups_spread"].sum()), float(tt["signups"].sum()), 1e-6), "TL table: the totals are kept")
old_tt = fd.tl_table(tdaily.drop(columns=["signups_new"]), twin, names, roles)
check(close(float(old_tt[old_tt["date"] == "2026-12-01"].set_index("channel").loc[roles["paid"], "signups_spread"]), round(30 + 20 * 30 / 90, 2)), "TL table: without the accounts, as before")

print("ok: account spread" if not failed else f"{failed} check(s) failed")
sys.exit(1 if failed else 0)
