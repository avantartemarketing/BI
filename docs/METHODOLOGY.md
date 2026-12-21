# Target-setting methodology

How every target on the Launch Performance dashboard is derived - the inputs, the
benchmark basket behind them, the step-by-step model, and how a launch-total target
becomes a day-by-day expectation and a forward projection.

This page describes **Limited Edition (LE) draw releases**. The full technical
specification, including data sources and known data-quality issues, lives in the
repository (`docs/DATA_MODEL.md`).

---

## 1. The currency: secured units

Everything on the Overview tab is measured in one unified metric, the sell-through's
own count of what is spoken for:

```
secured units = units paid (all routes, incl. private room)
              + draft orders raised and not yet paid
              + rate × eligible entry units still in the draw
```

The rate is the release's entry → order rate from the Target setting tab, 0.8 unless
typed, because historically 80% of eligible entries convert to orders; the entries in
hand are allocated across the products by the maximum-quantity rule before the rate
is applied (the sell-through card's own count, below). Only *unconverted* entries
carry the rate - a converted entry is already a sale, so counting both would
double-count. Each channel's share is its units paid (every order on the channel
of its own purchase event) and its entries in hand, scaled in proportion to this
count so the channels always sum to the hero.

**One count of units sold, over one window.** Every card counts the same units
sold: the units paid in the Shopify orders table, never the funnel's own
purchase count, over the same days. The window opens at the campaign start (the
private room, else the announce), or at the first paid order where that came
first - but never more than 45 days before the announce - and shuts two days
after the close, when the last winners have paid. What is paid outside it counts
on no card, and the sell-through's Paid popup says how much that is. Once the
window has shut, drafts and entries in hand no longer count: the page is the
units paid, each channel its own. A paid order the funnel has no purchase event for still counts, on
Untracked; when such orders are more than 5% of the window the page says so
above the tabs, because the channel split is then short of evidence. (Why: the
two feeds were matched order by order and agree, except that the funnel
undercounts orders of several units and counts some test and refunded orders;
the cards disagreed mostly because they counted different days. DATA_MODEL
§6.3.) The hero target equals the
edition size (sellout); demand beyond it shows as **oversubscribed** on the hero,
flattens the trajectory at the sellout and is the last step of the waterfall,
"Beyond sellout". Funnel and paid modules stay denominated in sessions, entries and
spend - the things marketing moves directly - and price entries at the same rate.

### Sell-through, per product

The sell-through card counts each product of a release separately, and the
headline is those rows added up:

```
sell-through(product) = units paid
                      + draft orders not yet paid
                      + entries in hand counted on the product × 0.8
```

At close the row adds the units the projection says are still to come that
land on it: the entrants still to come are taken to look like the entrants so
far (every entry pattern as a fresh entrant with the same works and quantity,
scaled to the projection) and placed by the same allocation rule against the
room left, so a popular work's run is never read as the quiet one's, a
flexible entrant goes where there is room, and what a work that is nearly sold
out cannot take is turned away rather than handed to the others (6 October
2026). Without an entry pattern to read, the units follow the works' demand so
far, each held to its room, the excess going on to the works with room.

Until the feeds carry sales by product and draft orders, the card wears an
**Incomplete data** stamp: the sales the draw cannot name a product for are
split across the products by edition size, and drafts are not drawn.

**Entries in hand are allocated, not simply counted.** A release runs one draw
per product, and a collector can enter several draws while wanting fewer pieces
than they entered for: someone who enters four products with a maximum quantity
of two is one conversion on two of them, not four. The allocator resolves that
at close for revenue, awarding the priciest of their products with a unit
left, so the prediction counts the same way before close - each such entrant
is counted on their maximum quantity of products, placed one unit at a time
on the priciest of the products they entered that still has room, then on
whichever has the most room left. Winners who have not paid are not counted:
the order an advisor sends them after a failed payment is in the drafts for
72 hours, and unpaid after that it is out, as is a winner with no order at
all. The card says how many entrants moved and where they went.

The 0.8 is the entry → order rate (80% of eligible entries historically become
orders). An entry made as a PRE-ORDER converts higher, at 0.95: the card is
already authorised, so it is charged at the draw rather than invoiced
afterwards. Both rates are the release's: they can be set on the Target setting
tab, alongside each product's name and edition size, and every product converts
at the same two (a product no longer carries a pre-order rate of its own). Sales
the draw cannot name a product for (private room, pre-orders) are shown at
release level rather than guessed onto a product.

**Direct as a source.** The Overview has a Direct switch. As a channel, Direct
is what the funnel export attributes to it. Spread, its sessions, entries and
units are shared out over the other channels, and the benchmark's channel
split is read the same way. Totals, what has been sold and the paid budget do
not move - paid's cost per unit moves with the share it takes on - while the
channel cards, the funnel and paid's units do, and the plan's pace shifts a
little with the channel mix. The Target setting tab always reads Direct as a
channel. A timed launch's page has the same switch, in signups before its
window and units inside it (docs/TL_SPEC.md §3b).

**Who Direct's people were (21 December 2026).** Until then all of Direct went
to every channel in proportion to what each did that day, the way the
untracked rows are shared. That handed paid a share of the collectors who
came back by typing the address: on the draws about 60% of Direct's sales are
to people whose account already existed, and an ad does not send someone who
already holds an account to type the address. So what Direct brought is now
split by the account behind it:

- an account is **existing** on a launch when it was made a day or more before
  the launch first reached it (its first signup, entry or purchase there), and
  **new** otherwise;
- what Direct brought from **existing** accounts goes to the channels that are
  not paid, in proportion to what their own existing accounts did that day;
- what it brought from **new** accounts goes to every channel, paid included,
  in proportion to what its own *tracked new* accounts did that day - the
  share of the new people each channel can be seen to bring, not its share of
  everyone;
- Avant Arte's own social is counted **two and a half times** in that second
  share (`SOCIAL_NEW_WEIGHT`). A post has no button: someone who sees a launch
  there goes and finds the site, where an email or an ad is clicked, so social
  is under-counted among the tracked new people by about that much (measured
  20 December 2026 against paid's rate);
- on a **draw launch organic search is shared out the same way**, and reads
  zero with the switch on Spread: it rises and falls with the ads and the
  posts as Direct does. On a **timed launch search stays a channel**, and only
  the signups are split by account: a sale in the window by someone who never
  signed up is shared as before;
- the sessions have no account behind them and are shared on the whole mix,
  as before (search's with them on a draw). The Untracked fold does not change.

A day with nothing to weigh a part by is pooled and shared on the launch's mix
of the same weights, then on the whole mix, then on the window's sessions, so
totals are kept. A feed pulled before it said which accounts were new is
shared as it was. The benchmark is read the same way: the share that leaves
Direct and search lands on the basket's own groups, each weighed by how hard
it pulled on that share over the recent draw launches (`spread_landing`: on
21 December 2026 social took 1.5 times its size, email, the artist and Other
about their size, and paid 0.63 of its size). A group the basket has nothing
on takes nothing, so the switch never gives a basket a paid budget.

## 2. The inputs (Target setting tab)

Almost nothing on the **Target setting** tab is typed. The figures come from
the systems that already hold them, per product, and the tab shows where each
came from; what a person decides is which Meta campaigns are the release's,
which channels it will not run, and which basket it is measured against.
Saving rebuilds the release's targets, plan curves and projections from its
basket; it takes a few seconds.

**From Airtable, per product** (the Pipeline table, one record per work):
the edition size, the target sell-through, the unit price, the artist's and
Avant Arte's profit per unit, the deal's revenue share or profit share, and
the framing take-up and profit per frame (a work with no take-up of its own
takes the share of paid prints that took a frame over the last twelve
months' launches whose frames cost a like share of the print's price, read
from the orders on every build; the frame's price comes from Airtable's
Framing table, or the work's own orders once it has sold). The release's target is the
products' editions at their target sell-through, summed; its launch value the
target units at their prices, in euros; its profits per unit the products'
weighted by target units; and the paid-budget split follows from the deal -
on a profit-share deal Avant Arte carries its share of the profit (Airtable's
`AA split`), on a revenue-share (royalty) deal, where the artist or estate
takes a commission on revenue (`Revenue Commission %`), it carries the ads
outright; which deal a work is on is read off those percentages (an AA split
under the whole profit is a profit share, a commission with no such split a
revenue share: docs/DATA_MODEL.md 4a.2½, from 27 November 2026, when
Airtable's `Commission Type` stopped deciding it). A
profit-share deal can carry a revenue cut too: the artist's commission is
taken first and the profit split after, so the split still says who funds
the ads, and the cut is shown beside it. The artist's share of the ads is
its own share of the profit (Airtable's `Artist profit share`, else what
Avant Arte and a partner leave), so on a three-way split with a gallery or an
estate (`Partner profit share`) each side carries its third. Until
Airtable holds a figure, it can be typed over on the products table, and a
work Airtable has no record for can be added by hand.

**From the Notion log:** the private room opens with the early-access email,
then the announce and the launch (the day the draw closes), and the marketing
lead's name as the log records it. Where the log has no date yet, what was
typed stands, then the funnel export's own campaign clock, then Airtable's
planned dates; where it names no lead, Airtable's field, then what was typed.

| Decision | What it does |
| --- | --- |
| Meta campaigns | Which ad campaigns the paid actuals are read from, summed. The draw campaign named for the code is ticked on its own |
| Channels in plan | Running paid; the artist's own channels. A group switched off leaves the benchmark and the target, and the other channels carry the whole sellout |
| Benchmark basket | The comparable past launches the release is measured against: the suggested basket (the launches whose demand is nearest this edition's size, at a price nearest its own; the artist's own launches first, recent ones preferred) or one picked by hand |
| Entry → order rate, pre-order → order rate | What share of entries in hand become orders on the sell-through card; empty means the panel's 80% and 95% |

A release set up before the model went per product still carries the
release-level figures it was set up with (target, edition, price, profits).
They stand in for its totals, and the tab says so, until they are cleared
there; the products then carry them.

## 3. The benchmark: a basket of comparable launches

Every reference number on the page comes from the release's **benchmark basket**:
the past draw launches most like this one, matched on edition size and unit
price, with the artist's own earlier launches first and recent launches
preferred. The benchmark is that basket's **median**, per metric and per channel
group: units of demand, sessions and eligible entries at close, each group's
share of them, each group's conversion rate, the campaign length, and the pace
through the window. The basket is suggested automatically and can be changed on
the Target setting tab; a release is never in its own basket.

**Units are demand, not sales.** A launch that sold out with people left
wanting reads as the demand it had: its units sold, plus what the eligible
entrants left without a unit, and the entrants whose payment failed, would have
bought at the 80% entry rate - the same reading as a live release's secured
units. We are the Revolution sold 987 of 1,000 with 668 eligible entrants left
wanting 658 units and 109 entries whose payment failed: on sales it looks like a
launch that needed all of its traffic for 987 units; on demand it reached about
1,600. A comparable that did not sell out reads as its sales, and a winner who
did not pay adds nothing: they were offered a unit. The picker and the Target
setting tab say how many of the basket sold out short and what their median
sales were. (Why: read on sales, a basket of sold-out launches asks the next one
for more sessions and entries per unit than it needs, and calls the difference a
stretch; on the nine releases benchmarked in September 2026 the uplift fell by
4-30%, Warhol's from ×3.0 to ×2.1.)

Until September 2026 the model was a stack of quartile picks instead - a Low /
Medium / High chosen per channel from the whole historical panel. That model was
retired: it asked a question about the panel rather than about this launch, and
nobody used it once baskets existed. What survives of it is a handful of
constants (`etl/benchmarks.json`): the 0.8 eligible-entry → order rate (0.95 for
pre-orders), the 20% cannibalisation, the 35% frame take-up, since 10 October 2026 only
the fallback behind the last twelve months' take-up by the frame's price against the
print's (the profit per frame is always the product's own), the 6% budget sense
check, the paid spend rules, and two tables read at the median only - the
channel order split, which places a channel group's target on its individual
channels, and the cost per purchase, the price of a paid unit when neither the
release nor its basket has one (Step 5).

## 4. The target model, step by step

### Step 1 - the uplift

```
K = target units / benchmark units of demand
```

The target is the edition, or the part of it being sold. K is the stretch as
one multiple. By default it is an even uplift applied to **every volume** the
basket reports - units, sessions, entries and spend - in every channel group
and on every day of the campaign. **Conversion rates are held at the
benchmark**: a target that quietly assumes the site converts better than it
ever has is a target nobody can act on, so the stretch is asked of traffic and
spend only.

**Where the stretch comes from.** Often the plan knows where the extra will
come from - most of it from more paid spend, or an artist expected to
outperform - and the Target setting tab can say so: a share of the stretch per
channel group. Each group's target is then its benchmark plus its share of the
gap to the edition, its sessions and entries lifted to match, and the paid
budget follows the paid units; a group with nothing placed on it stays at its
benchmark. Blank means the basket's own shares, which is the even uplift. A
channel not in plan takes none, and a cut (a target below the basket's median)
is placed the same way, never taking a channel below zero.

### Step 2 - channel groups

```
target_units(g)    = benchmark_units(g) + stretch × share(g)    for each of the six groups
                   = benchmark_units(g) × K when the shares are the basket's own
target_sessions(g) = benchmark_sessions(g) × target_units(g) / benchmark_units(g)
```

The six groups are AA Email, AA Social (the brand's own social: Instagram and X), the
artist's own channels, organic search, other (direct and the remaining referrals), and paid. A group switched off under
**Channels in plan** leaves the benchmark first: its medians go to zero, the
benchmark units drop to what the other groups add up to, and K is the target
over that smaller number - so the channels in plan carry the whole sellout
between them.

Organic units are no longer split into a draw half and a private-room half. The
private room is still measured - the sell-through card counts it and the basket
records its share - but it is not a target of its own: every organic unit is
targeted through its channel group, which is how the LE workbook has set its
targets since September 2026.

### Step 3 - channels inside a group

The funnel export is trustworthy at the group level, so the basket knows what a
group sells, not what each channel inside it sells. A group's target is placed
on its channels with the historical **order-split medians** (each channel's
median share of units), renormalised inside the group. Conversion inside a group
is the group's benchmark rate.

### Step 4 - entries

```
target_entries(c) = target_units(c) / 0.8
entries target    = target units / 0.8
```

Every unit is asked for as an eligible entry converting at the panel's 80% rate.
The benchmark beside it is the basket's median units asked for the same way, so
the row keeps the K ratio; what the basket's launches actually drew in entries
stays on the snapshot as data.

### Step 5 - paid budget

```
paid_units   = benchmark_paid_units × K
paid_entries = paid_units ÷ paid entry to unit rate
paid_budget  = the spend that buys them on the cost curve
```

The paid units are asked for as paid entries at the basket's paid entry to unit
rate (its launches' paid units of demand over their paid entries; the panel's
rate where the basket has none), and the entries are priced on a curve, not at
a constant (9 November 2026, `etl/paid_cost.py`). Across the panel's launches
the average price of a paid entry rose with how much the launch spent in all, a
launch spending twice as much paying about half as much again per entry, and
that, not Meta's auction price, is most of the spread between launches. The
average price over a campaign that spends S in all is

```
average price(S) = reference price × ((K + S) ÷ (K + €10,000)) ^ slope
```

the reference price being what a launch pays per entry at the reference spend of
€10,000 (a typical campaign), K the wear-out's scale (€100, §7), and the slope
chosen on every build by a leave-one-out backtest over the costed panel (below),
held between 0.20 (the wear-out a campaign's own days show, §7) and 0.70. The
budget is the spend S at which S ÷ average price(S) is the entries wanted:
buying twice the entries costs more than twice, and the last entry costs more
than the average (the derivative, average × (K + S) ÷ (K + S − slope × S)), so
the plan can say what the marginal entry is costing.

The price comes in this order: the release's own figure, where one is typed on
the Target setting tab (a cost per entry, the average the plan expects, or the
older cost per unit; either prices flat, entries or units at that price); else
the basket's median reference price over its launches with a reading (each
one's Meta spend under its campaign code to the close, a code several launches
share split between them by their paid entries, over its paid entries, brought
to the reference spend on the curve), once three or more have one; else the
costed panel's median reference price (€159 at the time of writing; the build
log and the tab carry today's); and only while the panel is too thin to
backtest, the constant €177 per unit. The tab says which priced the release.

**The backtest** (`etl/paid_cost.py backtest`; `python3
etl/analysis/cost_backtest.py` prints it): each launch with 20 paid entries and
€500 of spend is left out in turn and its average price per paid entry
predicted from the others, by the panel's median (what the plan fell back to
until 9 November 2026), by the nearest eight launches by price and demand (a
basket's kind of answer) and by the curve at each slope on a grid; the slope
kept is the one whose neighbourhood on the grid misses least. On 9 November
2026, over 27 launches: the median missed by a factor of 1.53 either way and
had 48% of launches within ±50%; the curve at 0.55 by 1.44 and 56%; the nearest
eight by 1.77 and 41%; a regression on spend, organic sessions and price
fitted well in sample (R² 0.69) and no better than the median out of it, which
is why the plan carries a curve and no more features. The build logs the table
on every refresh, and a method replaces the curve only when it beats it there.

Sense check: **paid budget should stay under 6% of launch value** - the dashboard
flags a breach but does not block it. A release that will not run paid says so
with the switch: paid leaves the benchmark, and its target and budget are zero.

### Step 6 - status colours

The colours read the target and the benchmark, never a fixed haircut. The dot
beside each release in the sidebar is green at or ahead of target, amber behind
target but at or ahead of the benchmark's pace for today, red behind the
benchmark as well, and hollow when no targets are set; where there is no
benchmark pace to read, amber is anything no more than 10% behind target. The
rungs of Funnel by channel and the Page funnel are green at or above their
target, amber when less than 10% short of it and red when 10% or more short,
with a cost rung judged the other way round (the Page funnel's rates are held
at the benchmark, so their target is the benchmark itself). The LE workbook's 25% buffer
(`target inc. buffer = 0.75 × target`) colours nothing on the page.

### Worked example - an illustrative release

This release is made up, with round numbers so the arithmetic can be followed
by hand; it is not a release on the dashboard. A real release's own figures are
on its Target setting tab, and shift-clicking a figure on its page shows the
working with them.

An edition of 300 at €1,500 a unit, so the launch value is €450,000. Its basket
is the 8 launches whose demand and price are nearest its 300 units at €1,500,
and their median demand is 240 units: **K = 300 ÷ 240 = 1.25**. Each group's benchmark is its median share of
units times those 240, and its target is that times K:

| Group | Median share of units | Benchmark | Target (× 1.25) |
| --- | --- | --- | --- |
| AA Email | 40% | 96 | 120 |
| AA Social | 5% | 12 | 15 |
| Artist's own channels | 2.5% | 6 | 7.5 |
| Organic Search | 7.5% | 18 | 22.5 |
| Other | 25% | 60 | 75 |
| Paid | 20% | 48 | 60 |
| All six | 100% | 240 | 300 |

Inside a group the target is placed on its channels by the order-split
medians: AA Email's 120 go about 93% to the manual sends and 7% to the
automated flows, 112 and 8. Sessions take the same uplift, the basket's median
of 20,000 becoming a target of 20,000 × 1.25 = 25,000, while the conversion
rates stay the basket's. Entries target 300 ÷ 0.8 = 375, against 240 ÷ 0.8 =
300 for the benchmark.

No cost per entry is typed for the release, and 6 of the 8 launches in the
basket have a cost per paid entry on file, so the median of their reference
prices, €150 an entry at €10,000 of spend, prices the paid entries on the curve
(slope 0.5 here; the build picks today's). The basket's launches brought 1.2
paid units of demand per paid entry, so the 60 paid units are 50 entries, and
the spend that buys 50 entries on the curve is **€5,668**: €113 an entry on
average, €94 a unit, and €223 for the last entry bought. That is 1.3% of the
launch value and inside the 6% sense check; the benchmark's 48 units at the
same €94 are €4,534. Had fewer than three of the launches had a reading, the
whole costed panel's reference price would have priced it the same way; and
while the panel is too thin to backtest at all, the constant €177 per unit:
60 × €177 = €10,620.

Paid runs from the day after the announce to the close. On a campaign 25 days
long that is 24 days, so the plan spends €5,668 ÷ 24 = €236 a day, and 13
days after the announce the paid plan by today is (13 − 1) ÷ 24 = half of it:
30 of the 60 units, and €2,834 spent. The organic groups are read off the
basket's own pace curves instead (§5).

## 5. Targets across time: the campaign clock

A launch-total target is spread over days using **the median curves of the
release's basket** (§3), not straight lines.

1. Every day of a campaign is stamped with `pdsa` - percent of days since
   announcement (0 = announce, 1 = draw close; negative = early access).
2. For each clean, completed launch in the basket (fully observed window, ≥20
   entries), compute the cumulative share of its final total reached at each
   pdsa, per metric (sessions, draw entries, units) and per channel group.
3. The **median across the basket's launches is the target trajectory**. Where
   fewer than 4 of them can shape a series, that series comes from the pooled
   panel of every clean, completed launch in the export (76 at the 24 September
   build), and a channel group the panel cannot shape either reads the
   all-channel curve. Only the median is used: the trajectory chart draws no
   percentile band.
4. `expected today = target_total × curve(pdsa_today)` - this is the "expected"
   tick every module compares against.

**Units are planned on the entry-timed shape.** The page counts secured units
(§1), which take a draw entry the day it is made, while the funnel records a
draw's units on the draw-close date, when the winners are allocated. So each
organic channel group's unit plan, its expected-by-today and the path of its
projection (§6) follow the group's draw-entries curve, not the unit-booking curve: a
booking-shaped plan put about a quarter of the email and social targets on the
final day, and the projection read that as demand still to come. Entry timing
reflects when the demand actually came in; a genuine (smaller) last-chance surge
remains in the curve. Sessions targets follow the sessions curve.

**Paid follows its budget, not a curve.** Paid starts the day after the announce
and runs to the close, and its budget is planned evenly over those days, so its
plan by any day is the even daily share of its target (§6).

## 6. Forward projections

The organic channels project their **current trajectory**. Paid projects at
the **recommended spend** (27 October 2026): the schedule that steps from
today's spend to the level where the next euro returns what it costs (§7), so
the projection at close, the Spend levels card and the Paid spend card read
one assumption, which the Sell-through at close card states in a line. Until
then paid projected the run rate as-is, with the recommendation beside it.
Today's spend held flat to the close stays beside the projection
(`paid.ifContinued`, with its own stops and sell-through at close), so the
Slack update can say what the lever is worth.

**Organic channels.** The remaining volume follows the channel's historic
entry-timed shape (§5); its level scales with demonstrated performance, trusted
in proportion to how much of the campaign has been observed:

```
w    = curve(pdsa_today)                    share of campaign the curve says is done
r    = clamp(actual / expected, 0.25, 2.5)  demonstrated performance vs plan
proj = actual + target × (1 − w) × (1 + w × (r − 1))
```

Early in a campaign (w small) the projection is essentially the plan; late on, it
scales with what the channel actually delivered. The daily path to that endpoint
is shaped by the curve, not drawn straight.

**Paid.** Projection = projected spend ÷ projected efficiency, day by day: the
schedule's spend on each future day (today's part day at the run rate, then
the recommendation, then steps of at most 30% a day toward the level, §7),
divided by the cost path's price for that day (§7: each day's budget prices
its own entries through the elasticity, and the days before it add to the
wear-out clock). Projected entries convert to units at 0.8.
Today counts for what is left of it, so the spend projected at close is the spend
to date, today so far included, plus the last full day's spend over the full days
after today and the rest of today, and the entries in hand today stay in.
The run rate does not run blindly to the close (6 October 2026): it stops where
the recommendation's two limits (§7) say spending on would be wasted - on the day
the units it buys close the gap the organic channels leave to the sellout (that
day's spend cut to the units still needed), and before the first day the price of
a converting unit on the cost path, read before the close's lift as the ROI floor
is, passes the floor's price. So the spend projected at close runs to the stop or
the close, whichever comes first, and the units beside it are what those days buy.
At the recommended spend the stops land on the close or not at all, which is what
sized it; a paced cut still above the floor's spend stops before the close. The
flat run to the close stays beside the projection for the card's hover
(`ifContinued`), and the same projection at the recommended spend
(`atRecommended`, with the sell-through at close it would reach) gives the Slack
update its line on the paid lever.
Paid starts the day after the announce and runs to the close; its plan by today is the
even daily budget's share of its target over those days, not the panel's historic paid
shape, so every card reads the same paid plan.

## 7. Paid in-flight model

Daily, per release, with spend read from the matched Meta campaign and entries
from the Paid Social channel:

```
converting units = units bought by paid entrants whose claim has been tried
                 + pre-order entry units still waiting on a draw × pre-order rate
                 + other entry units still waiting on a draw × entry rate
adjusted CPE     = spend / converting units           cost per converting unit
ROI              = (1 − cannibalisation) × profit per unit / (adjusted CPE × budget share)
```

**Claims tried read as they came out** (20 October 2026). Pre-orders are given
through the window as they come in (the entry wins and is charged); the draw is
held on launch day, when the entries stop. An entrant's claim has been tried
once one of their entries won, they bought, or the release's launch day has
passed (the feed's last day is after it): from then on what they paid for is
the answer - the pieces they bought in the release, nothing for a loser or a
winner who did not pay. The launch day is the feed's `launch_date`, its latest
value per release (a postponed launch keeps its final day); a release the feed
carries no launch day for settles a draw once it has a winner and has taken no
entries for seven days (`SETTLED_DAYS` in `etl/aggregate_events.py`). Until 22
October 2026 a winner alone settled a draw, so from the first pre-order given
the window's undrawn entries read as losers (Cai Guo-Qiang 2026 Q4 read 0 ROI
on 21 October on four paid entries and €1,481 of spend). What still waits
reads at the rates: the
pre-order → order rate for entries made as pre-orders (0.95, the card already
authorised) and the entry → order rate for the rest (0.8), both the Target
setting tab's when typed. The waiting units are the entrant's open entries, one
unit each on the draw, capped at the eligible units the funnel credits them
(their maximum quantity) less what they bought. Each entrant's figures land on
the day and channel of their eligible entry (`etl/aggregate_events.py`
`conversion_parts`, columns `Conv_Units_*` in the rebuilt funnel), so the Direct
switch and the Untracked fold spread them as they spread the entries. Before
this every paid entry read at 0.8 whatever became of it, which undercounted a
launch whose paid entries were mostly pre-orders (Andy Warhol Estate 2026: 589
converting entries on the card against 631 paid units on the channels card)
and overcounted an oversubscribed one, whose losing entries convert to nothing.
A draw with no winner flags on file (the older feed) reads at the rates
throughout, and a funnel without the columns (`FUNNEL_SOURCE=export`) reads
every entry at the entry rate, as before. The forward cost path still prices
future entries at the entry rate (below): they have not been drawn yet.

The cannibalisation is the release's own from the Target setting tab (20% unless
typed).

The headline and the chart line are the **trailing-3-calendar-day** rolling
version of this: a window with spend but no entries reads as ROI 0 (money out,
nothing in), and CPE is treated as unknown until entries return. A window
whose entries all lost their draws reads 0 the same way. The card's
3d / 1d switch reads the last full day alone instead: the quickest read and
the noisiest, and the dotted projection then starts from that day's price.

The units the Paid spend card draws are the paid group's secured units (§1), the
same figure as its column on the channels card; the converting units above
are what the cost per entry and the ROI are priced on. The two come close once
the draws have run but are not the same count: the channels card credits a sale
to the channel of its purchase, the ROI to the channel the entrant entered from. The Paid ROI chart's bars are the full
days plus the day so far, which is drawn but carries no ROI point, so the bars
sum to the spend to date.

The profit per unit and the budget share are the release's own, from the Target
setting tab (§2): the products' figures weighted by their target units (AA's
includes the framing uplift). The card shows Avant Arte's ROI by default and
can be switched to the artist's reading of the same days - the artist's profit
per unit over the artist's share of the spend. The spend divides as the profit
does: on a profit split each side carries its share of the profit, so on a deal
where Avant Arte takes 30% of the profit it carries 30% of the ads; on a
revenue-share deal Avant Arte carries them all and the artist none, so there is
no artist ROI to show. Where no product records its deal, half is assumed and
the card says "50/50 split assumed" until the AA profit share (or AA revenue
share) is typed on the Target setting tab: Avant Arte's own share, not the
artist's. The ? popup on the card sets out the working
with the release's figures.

The spend is Meta's, billed in euros, and the page runs in euros, so every
figure on it is euros (a product priced in another currency is converted at a
fixed rate). The
cannibalisation is the release's own from the Target setting tab where one is
typed, else the 20% standard. Framing profit is Avant Arte's alone: it sits in
AA's profit per unit and never in the artist's.

**Budget to sell out** (the sizing decision). Paid is sized to top up only the
gap organic is *not* on course to fill - not to buy the whole remaining edition
by itself:

```
secured now     = units paid + draft orders + orders expected from the draw, work by work,
                  capped at the edition        (the hero's secured units, §1)
organic to come = shape-following organic projection of further secured units (§6)
sell-out gap    = max(whole edition − secured now − organic to come, 0)
entries needed  = sell-out gap ÷ rate       (every unit asked for as an entry, as in the targets)
supply spend    = the daily spend whose entries fill the gap by the close, at the price below
budget          = supply spend × days left
```

The gap is to the whole edition, never to the target: a launch is always run
to sell out, the target being the plan (9 October 2026). A launch pacing well
ahead organically can therefore read a recommendation of €0/day: nothing extra
is needed to secure sell-out, whatever the current ROI.

**A work spoken for turns paid entries away** (10 October 2026, day by day
since 11 October 2026). The entrants still to come, organic and paid alike,
are taken to look like the entrants so far, the sell-through's cohort rule
(§6), and placed work by work against the room, day by day: the organic
course lands along each channel's curve, paid's entries on top, and an
entrant for a work already full buys nothing. So until a work fills every
entry converts, and from the day it fills only the share of entrants for the
works still open does: on the Cattelan multiple, once Not Afraid of Love is
full, only the Novecento entries paid brings count. The ROI line ahead steps
down on that day rather than sloping, the chart marks and names the day, the
Paid card dates it, and the entries needed, the price of a converting unit at
the close, the floor and the two stops all read the same placement: paid
stops on the day the room runs out, organic and paid together, or before the
first day the price over the share that converts passes the floor. A paid
entry that wins a unit before a work fills counts in full, though the organic
course might have filled the work later: the sale is real, the fill a
forecast. Without a per-work feed every entry converts until the gap is
closed, as before.

**Price rises as the spend adds up, and with the size of the day.** Within a
campaign, what a euro buys falls as the campaign's total spend grows: each
doubling of what it has spent makes the next entry about 15% dearer (13% fewer
entries a euro). A bigger day costs more on top: doubling a day's budget makes
each of its entries about 23% dearer. The draw's last two days buy more, as the
deadline pulls people in. On a future day, at a flat daily spend s:

```
cpe(day, s) = cpe_window × lift_window × (s / spend_window)^eps
              × ((K + spent before the day) / (K + spent at the window))^w ÷ lift(day)
```

`cpe_window` is the trailing three days' price, paid at that window's daily
spend (`spend_window`) and at its place on the clock (`spent at the window`,
its spend-weighted spend so far). The wear-out `w` is 0.20 and `K` €100; the
elasticity `eps` to the day's budget is 0.30 (doubling the day's budget makes
an entry about 23% dearer; see the challenge below for why it is not the plain
fit's 0.15). `lift(day)` is the close's: ×1.53 on the close day
and ×1.40 the day before (95% ranges ×1.26 to ×1.87 and ×1.07 to ×1.83), 1
before that, where the day before those reads ×1.07 ± 0.14 and nothing earlier
shows. `lift_window` takes it back out of a trailing window that itself fell
in those days, so the price underneath is what the path carries forward. All
of it is measured on our own campaigns: 42 Meta draw campaigns tied to a
release, 705 campaign-days up to the draw's close, entries as Poisson with one
level per campaign and the days to the close from the funnel export's own
campaign clock (`etl/analysis/cpe_elasticity.py`, 28 September 2026). Spend
after a draw has closed (72 campaign-days, €62k for 230 entries) is left out:
the forecast never runs past the close. A campaign with 8 days of its own has
its pair fitted, with the close's lift held at the panel's, and shrunk to the
panel's together: a campaign that ramps its budget as it goes cannot tell a
bigger day from more spend so far, so the pair moves towards the panel along
the line its data cannot pin down. A release's own figures are in the
explainer on its Paid spend recommendation and in the card's floor popup.

**What the close's lift is.** An entry is attributed to the channel of the
session the person signed up in, and a draw started and not finished counts
as signing up, so the rush could have been credit deferred from earlier paid
sign-ups coming back on the final day after an email: a pool the final day's
spend does nothing to, which no budget should be multiplied by. The events
feed, read at account level (`etl/analysis/close_rush.py`, aggregates only),
says it is not. Of 5,228 paid entries with a sign-up on the same release,
4,873 (93%) entered on the day they signed up; of the 528 paid entries on the
final two days, 458 (87%) signed up on those days and 70 came back from
earlier; of the 27,974 paid sign-ups across 58 releases who had not entered
by the final two days, 70 (0.3%) did so then. The lift is the final days' own
paid sign-ups, who enter at once: within a campaign a euro buys ×1.15 as many
sign-ups on the close day (×1.08 the day before) and each sign-up is ×1.22
(×1.20) as likely to enter. So the path lifts the final days' spend
(`cpe_close_lift_applied`; switched off, the path runs on the curve alone,
the fit keeps the lift, and the projection runs about a fifth low over a
campaign's last fifth). The lift's reach on a very big final day is the one
thing the panel cannot pin down: the final days' entries read it shrinking by
6% per doubling of the day's spend against the campaign's usual, ± 6%, so a
day at four times the usual could be buying ×1.35 rather than ×1.53.

Why spend so far and not days: on the panel it fits better than a straight
drift a day (deviance 1254 against 1294, where the straight drift read 4.6% a
day), and a back-test that cut past campaigns at 40, 60 and 80% of their run
and predicted the rest from the spend they actually had missed by 46% against
the old drift's 57% (median, either direction; 32 campaigns). It also says what
a drift a day could not: a bigger budget wears the audience out faster,
because the clock moves with the money. The sign-ups the draw campaigns bring
and the link clicks of every campaign, the sign-up campaigns included, wear
out alike (17% and 14% fewer a euro per doubling). Without the close's lift
every version under-predicted the last fifth of a campaign by about a fifth;
with it, on the 29 campaigns with 14 days up to their close, the miss falls
from 46% to 42% overall and the bias from −7% to +2% (−18% to −3% in the last
fifth).

**The day's-budget penalty, challenged (27 October 2026).** The fit above read
the elasticity at 0.08 in September (a doubled day 6% dearer), and 0.15 on the
47 campaigns and 814 campaign-days of today's export. Both read low, because
the budget is set by people watching the price: a cheaper-than-expected day is
followed by a bigger budget, and cheapness persists from one day to the next
(the residuals' autocorrelation is +0.23), so the fit sees big days that were
cheap because they were made big on cheap days. Read in ways that sidestep
that (`etl/analysis/cpe_elasticity_challenge.py`): consecutive days alone,
conditional on the pair's entries, give 0.27 ± 0.05; two-day windows around
budget steps of 30% or more give 0.36 on 194 rises and 0.33 on 81 cuts; and a
backtest that cuts each campaign at 40, 60 and 80% of its run, anchors on the
trailing three days as the dashboard does and predicts the rest of its entries
from the spend it actually had misses least between 0.25 and 0.35 (30%
against 36% at the old pair), with no bias where the old pair over-predicted
entries by 8%. Meta's own price barely moves with the day's budget (impressions
a euro fall 6% per doubling): the penalty is in what an impression is worth,
the extra impressions a bigger day buys reaching people who enter less.
Entries do not lag the spend that bought them (yesterday's budget adds 0.03 to
today's), so the same-day readings stand. The prior is therefore 0.30 ± 0.10
and the wear-out 0.20 ± 0.13 (today's plain fit, flat on the backtest from
0.15 to 0.25). What it means for the next euro: the return on it is roughly
(1 − eps − w/2) times the average return on the remaining spend, 0.6 at the
new pair against 0.8 at the old, so the old pair overstated the marginal
return by about a third and sized the budget too high.

The ROI floor reads the price at the close underneath the lift, the path's
worst day: the deadline's rush is a bonus on the last two days, and a budget
that only clears the floor because of it would be paying under it on every
day before.

```
sell-out s  : Σ over the days left of s / cpe(day, s) = units still to secure
profit(s)   : (1 − cannibalisation) × AA profit/unit × units(s) − AA budget share × s × days left
level       : the s that earns the most, where the next euro returns what it costs
              (marginal ROI 1), capped at sell-out s
```

**The level is where the next euro pays for itself** (27 October 2026). The
profit from the spend still to come is concave in the daily spend, because an
entry costs more the bigger the day and the more has been spent, so it has
one peak: the spend at which the return on the next euro is exactly 1
(`CostPath.spend_for_profit`). Above it every further euro buys entries worth
less than they cost; below it profit is left on the table. The sellout caps
it, since entries past the sellout buy nothing. Until then the level was the
spend at which the path ended on the ROI floor at the close, a floor on the
worst day, and the workbook's cumulative-ROI bands (below 0.9 cut, above 1.3
raise) and forced decrease sat on top; the floor's spend is still published
for the card's working (`budget.roiSpend`) and the band read (`budget.band`),
but neither sets the spend. The return on the next euro is roughly
(1 − eps − w/2) times the average return on the remaining spend, so the band's
"raise above 1.3" was a fixed stand-in for marginal ROI 1 at the old pair; the
model now reads it directly. A release that could only sell out by spending
fifty times today's budget is told so by the peak, which comes long before
the supply figure does. A next euro that does not pay even on the smallest
day puts the level at nothing, a cut like any other, held to 30% a day; only
a gap already filled stops paid at once.

**The level is read under uncertainty (11 November 2026).** The peak above is
the point estimate's, and it rests on little: the window's price is three
days' spend over a handful of entries, and the elasticity, the wear-out and
the close's lift are each known only within a range. On a window of three or
four entries the peak could sit at ten times today's spend (a release at
EUR 363 a day was told EUR 4,282, a 1,080% raise). So the path is run 2,000
times, each run drawing the price (the entry rate behind the window's count,
Gamma(entries + 1/2)), the elasticity (sd 0.10), the wear-out (sd 0.13) and
the close's lift (its 95% ranges, shrinking a little on a day bigger than the
campaign's usual one, an assumption), and the level is the **cautious peak**:
the daily spend that earns the most if the campaign turns out dear, the peak
of the profit's 25th percentile across the runs (`PathDraws.cautious_level`).
It is never above the point estimate's peak or the spend that sells out. Where
no spend pays in the dear case while the point estimate still does, paid is
not stopped on the doubt alone: the level is the point estimate's held to
today's spend, never a raise. The 30% a day pacing, the zero-conversion rules
and the stop when the edition is spoken for are as they were, and the
projection, the Paid ROI chart's line and the sell-through at close all run
at this level. Every step toward the level is held to 30%, the last included
(until then a step within a tenth of the level jumped to it).

**The spend levels** (the Spend levels card, `paid.levels`). The card is on every
draw launch with a paid block (12 November 2026): where the build has no level to
give (the last three full days bought no entries, so there is no price of an
entry to set one from; the release has closed or is on its last day; no targets)
it stays and says why, read from the snapshot's own days. Until then it was left
out of the page. With a level, the card leads with two figures, each under its own
small label (27 November 2026): the last full day's spend, labelled "Yesterday" on a page
built today (the day's date when the feed is behind), and the recommended daily
budget, labelled "Recommended", which is tomorrow's (the first paced step), with the
change between them as a share after it ("No change" for a hold, "Stop" for a stop);
beside them the chance the level it is heading for loses money (the share of runs in
which the spend still to come earns less than AA's share of it). The figure the build
calls today's spend is that last full day's, today's being part of a day, so the card
names the day, on the chart's mark as well. From 13 to 27 November 2026 the head was
the recommended figure alone, "a day", and the owner found it did not say that it was
the recommendation; four heads were shown and this one chosen. That spend and the
level it is heading for are marked on the chart and the working is on the head's
hover; its chart is the profit from the spend
still to come at each flat daily spend, the median run with the range eight in
ten runs land in, and a dotted mark at the campaign's biggest day so far, past
which the price is an extrapolation. The table went with the redesign; the
block still carries it. As it was before: four levels, none,
half the level, the level and double, each the schedule scaled and run through
the same placement, with the units at close, the spend to come, the ROI on it
and the return on the next euro; and the profit from the spend still to come
at a flat daily spend from nothing to two and a half times the level, with the
same at the ends of the elasticity prior's width (0.20 and 0.40), so the card
can show where the peak may sit.

**One forward path.** That single path serves the paid projection on the
trajectory and the Paid ROI chart's dotted line (both at today's spend) and the
recommendation (at the recommended spend). The floor is on **ROI at close**:
the recommended spend is the level at which the path ends on the floor. The
cards therefore cannot disagree - a projection heading under 1 and an
"increase" recommendation could only coexist while they ran on different
assumptions, which they did until this was unified.

**Where the old drift came from.** In the LE template the 5 / 7 / 10% figures
are a typed constant in the SPEND RULES block, labelled "Expected Increase in
Spend (%)" by third, which the daily forecast reads as the growth of cost per
unit; there is no derivation behind them, and the TL template labels its own
2.16% a day "(assumed)". They are the cost rise along the workbook's own
ramping spend path, so applied as a pure time drift on top of a spend
elasticity they counted the same effect twice. The model then ran on a fitted
drift a day (2.5%) until 28 September 2026, when the spend-so-far curve
replaced it; the workbook's figures are kept in `etl/benchmarks.json` for
reference.

The pacing rules themselves are the **TL template's** "ROI / SPEND RULES" block
(cumulative ROI below 0.9 decrease, 0.9–1.3 maintain, above 1.3 increase;
changes under 10% ignored, over 30% capped at 30%; ROI under target for three
days), applied to LE for want of a fuller LE block. The LE template's own
rules are thinner and different: ±10% steps, "max increase per day 2.0",
target ROI 1.1, a 30% cut on a day that spent and bought nothing, and a pause
after three such days. The two zero-conversion rules are applied as written;
which of the two step-size regimes LE should run under is an open question for
the paid team.

**Pacing rules:** daily changes are capped at ±30% and changes under 10% are
ignored (27 October 2026: the cumulative-ROI bands and the forced decrease no
longer apply, above). The recommendation is the level, paced by these rules
from today's spend: tomorrow's step, with the schedule stepping on to the
level (`budget.target`, `budget.schedule`). The card's "Capped by" names what
bound it in a word (Next euro, Sellout, Pacing, Plan, Zero, Pause, Steady),
with the rule in full at the head of its tooltip and the unconstrained
figures beneath. With no spend yet there is no price to anchor on: the first
day starts at the plan's daily rate. ROI shown against the recommendation is
the ROI at the close at that spend level's cost per entry.

## 7c. The sell-through at close and its range

The Sell-through at close card (`closeForecast`, 27 October 2026) prints the
projection at close (§6) with a likely range and a word on how sure it is, the
release and each work, and the paid spend it assumes (§6: the recommended
schedule, as a daily figure against today's and the total at close).

The range is read from where completed launches landed around the projection
of what was still to come (`etl/analysis/projection_backtest.py`, written to
`etl/projection_backtest.json`): every configured LE release whose campaign
has closed is built as the dashboard would have built it at 15, 30, 45, 60, 75
and 90% of the way from the announce to the close, the funnel and the spend
cut at that day and the orders feed's totals and the draws' counts set aside
(they are the final figures and would leak the answer), and each cut's
projection of what was still to come is read against what did come. The 10th
and 90th percentiles of that ratio by cut are the range's multipliers on the
still-to-come, interpolated to the day; the card calls it where 8 in 10 past
launches landed. The confidence word follows from the range's width around
the projection: within ±10% high, within ±25% medium, wider low; a closed
release reads high with no range.

What the first run says (8 releases, 48 cuts): the projection is unbiased
through the middle of a campaign (median ratio 1.0 at 15 to 45%, the 10th to
90th percentiles 0.35 to 1.6) and **reads low in the last quarter** (median
1.1 at 60%, 1.3 at 75%, 1.9 at 90%; 90th percentiles 1.7, 2.1 and 3.8): the
last days bring more than the entry-timed curve and the entries in hand at
0.8 say, on draws that sell out (Mondrian, Dali) and on ones that do not
(Schnabel 146 projected at day 22 of 24, 166 at the close). So late in a
campaign the range sits above the projection, which is the honest reading
until the projection's last days are recalibrated (a multiplier on the
still-to-come by campaign fraction, the backtest's median, would do it; not
applied without the owner's say-so). The panel is thin, so the percentiles
are near the ends of what was seen; the n is published with the range.

## 7b. A release selling two lines of work on one page

Some releases sell two kinds of edition at once: Ai Weiwei's three prints at
EUR 2,500 beside four toy-brick colourways at EUR 550, on one release page,
with one email, one post and one Meta campaign. The model reads such a
release as **lines of work**. The split is typed: on the Target setting
tab's works sheet each work carries a Line, and two names (Prints, Toy
bricks) make two lines, a work with none typed going to Other works. The
release code is one code across both lines on a real release, so Airtable
cannot draw the split; where nothing is typed and the works carry two
release codes, the codes stand in. Every other release has one line and
nothing on its page moves. (Built 14 and 15 October 2026; the design is in
`docs/LINES_PLAN.md`.)

**Each line is benchmarked and targeted on its own.** A line's target is its
products' editions at their target sell-through, its price the average of
its target units, and its basket the eight launches whose demand and price
are nearest *its* size and price (section 3), the artist's own first. Its K is its target over its
basket's median demand, and where its stretch comes from is set per line on
the Target setting tab. A blended basket matched on the whole release would
compare a EUR 2,500 print and a EUR 550 brick against the same launches, and
nothing on file is 3,300 units; two baskets, each read where it belongs, is
the honest reading.

**The page is the lines added up, except for traffic.** The release's units,
entries and paid budget are the lines' summed, and each channel group's
uplift is the ratio of those sums. Its organic sessions are not summed: one
email reaches one audience, so for each organic group the sessions target
is the larger line's reading (its basket's sessions at its own K), the
sessions benchmark the larger line's median, and the release's conversion is
the lines' entries over those shared sessions. A line's conversion on the
shared page is derived the same way, its entries over the shared sessions,
never read from a basket. The entries curve of each line is its own
basket's; the sessions curve the larger line's.

**Each line has a page.** The Line switch on the Overview reads the page for
one line: its entries are its own draws' by day and channel (the event feed
records one draw per product), its units its own works' orders, its
sell-through rows its works, and its sessions the shared page's, said so on
the page. Paid is the one thing with comms of its own: a line names its Meta
ad set(s) on the Target setting tab, and its spend, cost per entry, ROI,
run-rate projection and recommendation run on them alone, while the
combined page's paid cards read the whole campaign. A paid entry's profit is
the product it entered for: a line's ROI reads its works' profit per unit
weighted by the paid entries on each, so the prints' ad set and the
bricks' are judged on what they actually sell. The converting units it is
priced on (section 7) are its own draws' as well: each draw carries what its
entrants bought once their claim was tried and what still waits, by day and
channel, and a line's page reads those of its draws (9 November 2026; a feed
from before the draws carried them shares the release's out by the line's
share of each channel-day's entries). Until then the whole release's
converting units stood on every line's page, so the prints' ad set on Ai
Weiwei's toy-brick release read its EUR 11.5k of spend against the 114
units the whole campaign had converted, when its own 40 paid entries had
made 37 of them: a converting entry at EUR 98 instead of EUR 301, and an
ROI three times what it was (16.3 for 5.3 on one set of economics, the
bricks' 3.1 for 2.1). The release page, which reads the whole campaign
against all of its conversions, was right throughout.

**A win waits until it is paid (12 November 2026).** A pre-order that has been
given, or a draw won, whose order has not landed yet counted as nothing from
the hour it was given to the hour it was paid, so a day's ROI fell to 0 on an
entry that was in fact sold (the bricks' ad set read 0.00 on 9 November on one
entry and EUR 560). It now keeps waiting at its rate, 0.95 for a pre-order and
the entry rate for a plain entry, until the order lands, or until two days
after launch day have gone by without one (`PAY_GRACE_DAYS`; with no launch
day on the feed, until the draw has been quiet for seven days), when it is a
win that did not pay.

**A line's paid ROI credits its ad sets with their own entries (10 November
2026).** Both lines' ads land on the one page, so a click on a prints ad can
end in a toy-brick entry. By 9 November the prints' ad set on Ai Weiwei's
release had brought 59 entrants, 25 of whom entered a toy-brick draw, and the
bricks' ad set 51, 3 of whom entered a print (the site's count by the ad's
campaign tag; Meta's own, 59 and 50, agrees). Read by its draws, as above, the
bricks' page credited its ad set's spend with the 25 the prints' spend had
bought, and the prints' page left them out. So where the feed carries the tag,
a line's converting units are those of the entrants its own ad sets brought,
on whichever line's draw they entered, and each is priced as the work it
entered: a toy brick sold by the prints' ad set earns a toy brick's profit, a
print sold by the bricks' ad set a print's. An entry that names neither line's
ad set (no tag, another campaign) stays with the draw it entered. The entries
the paid cards print are counted the same way since 12 November 2026: the ad
set's own, whatever work each was for. Only the
paid ROI moves, its cost per converting entry and profit per unit with it; the
line's entries, units, channels and sell-through are still its own draws' and
works', and the spend recommendation values a euro ahead as the ad sets'
euros have returned so far. Valuing every entry Meta attributes to the
prints' ad set as a print, the way the Slack ROI update did, overstates it by
the same 25 entrants.

**Direct goes to the ad set that brought the day's paid entries (13 November
2026).** The page folds Untracked into the tracked channels, and Direct too
when the Direct switch spreads it (1.3), over the channels of a line's works
day by day. Paid's share of that fold is now the ad sets' in proportion to
the entries each brought on those works that day, and the Entries by line
table carries it with the paid cards: Direct is in both when the switch
spreads it and in neither when it does not. Until then the fold landed on
the paid entries of the line's own draws whoever's ad set had brought them,
and the other ad set's entries were taken off without the Direct they had
drawn, while the table counted the ad sets' entries as they came. On 12
November the toy bricks took 8 Direct entries, 2 from AA's own Meta posts and
1 paid one, which had clicked the prints' ad set: with Direct spread, the
bricks' ad set, which had brought no entry for four days, read 3 entries on
its ROI card and an ROI of 0.33, and none in its table.

**The combined page prices paid's units as the works they were entered for
(10 November 2026).** Its paid ROI read every converting unit at the
release's profit per unit weighted by target units, the plan's mix: 992 toy
bricks to 300 prints on Ai Weiwei's release, EUR 335 a unit. Paid sells more
of the prints than the plan's share (28% of its converting units that day
against 23%), so the campaign read low, 2.9 for about 3.2. The profit per
unit is now every work's own, framing uplift included, weighted by the
paid converting units on its draw, as on a line's page. The economics shown
elsewhere on the page stay the plan's, and a release with one line is not
touched.

**Two things to know.** The allocator awards a flexible entrant the priciest
work they entered first, so someone in both lines' draws is counted on the
prints until a work fills. And the sell-through card's allocation runs over
every work on every view: a line's page shows its works' rows out of the
same allocation, never one run on its works alone. The units still to come
on a line's page are the line's own, though (its ad set's and its organic
course), so they are placed on its works alone: the entrants so far kept to
the line's draws stand for the ones still to come (`line_patterns`, 9
November 2026). Spread over every work and then read on the line's rows, a
line read only its share of them, and its paid ROI ahead started that share
below the ROI just measured (Ai Weiwei's prints a third of it, with a spend
plan sized to match).

## 7d. Suggested actions

A live draw launch gets a card at the top of its Overview: **Suggested
actions**. Each row is one change to the plan as it stands, comms and paid in
one list, never a fresh to-do list:

- **Add**: something the plan does not hold (a mid-campaign email, a 48-hour
  reminder, an artist post that was planned and brought nobody).
- **Change**: a planned item done differently (the last chance email sent to
  the full list, the paid daily budget raised or cut).
- **Drop**: something stopped (paid, when the next euro no longer pays).

A launch on course for its target gets no comms changes: the extra sends are
better kept for a launch that needs them. Its paid change still shows. The
plan-based view, whose suggestions are everything that could be added, each
valued (docs/PLAN_MODEL.md 6), follows the same rule from 27 November 2026:
on a card that reads on course they sit under **On course without these**,
each with what it was worth, and can still be accepted (`etl/list_load.py
settle`). Until then that view held only its general sends, and a launch two
units from selling out was offered three posts and two emails above its one
change worth making, the paid spend to stop.

A timed launch gathering signups has the card on its plan-based view alone
(docs/PLAN_MODEL.md 6b), sized in signups by the sales open: the paid
budget's own pace against today's spend first, since paid is most of a timed
launch's signups, then an announcement sent wider and a post.

**What it reads.** Three things: the launch's own page (where it is heading,
and whether AA Email is short on visits or on visits turning into entries),
the plan (the rows the team logs in Notion, read every refresh) and the
record (what comparable launches sent, and what it brought, from the HubSpot
sends on file). Comparable launches are the benchmark basket's members; with
fewer than four of them on file, every draw launch that closed in the last
two years stands in, and the row says "recent launches".

**The order of questions** is the marketing team's lever playbook's: is the
launch short at all; where is the gap, reach or conversion; then which lever.
A reach gap gets a reach lever (the wide last chance send, the bundle email);
a conversion gap gets a conversion lever (the 48-hour reminder, the deep-dive
email). A change is proposed only when at least two comparable launches did
the same thing, or at least one recent launch in ten.

**Paid.** The paid row is the Spend levels card's own recommendation, said as
an action: tomorrow's daily budget against today's spend (a step toward the
level the card recommends), paid started where nothing is being spent, or
paid stopped with the card's reason. The two figures on the row are the two
the card leads with, the last full day's spend and the next step, and the
reason names the spend without a day's word ("The next euro returns 2.4 at
EUR 2,289 a day"), since the card calls it yesterday's (27 November 2026). A
timed launch gathering signups takes the same row on its plan-based view, in
signups by the open (docs/PLAN_MODEL.md 6b). Within 5% of today's spend is a hold and
shows no row. A raise is sized in the units the recommended level adds by the
close; a cut or a stop shows the spend it saves to the close, with the units
it gives up in the reason. A release that runs an ad set per line of work
gets one paid row per line.

**The comms rules today** (email and the artist's channels):

| Change | Proposed when |
|---|---|
| Change: last chance email to the full list | The last week, AA Email short on visits, and no last chance email has gone to at least half the launch's biggest send |
| Add: last chance email | The last five days, the plan logs its emails and holds none in the last two days |
| Add: 48-hour reminder email | Two to five days left, AA Email short on conversion, none planned or sent two days out |
| Add: re-send to non-openers | The biggest send is two to ten days old, was opened less than the lowest quarter of comparable launches' biggest sends, and nothing has followed it |
| Add: mid-campaign email (bundle for reach, deep-dive for conversion) | Day five or later, five or more days left, none sent or planned |
| Add: artist post | An artist post was in the plan in the last week and their channels have brought almost no visits |
| Add: artist last chance story | Three days or fewer left, nothing of the artist's still in the plan, and their channels at under half the visits expected |

The artist rules and "Not in the plan" need the plan on file; without it the
card proposes only what it can see from the sends.

**The size** on a row is rough, and is a range for that reason: the clicks a
send of that kind brought on comparable launches (their lower and upper
quartiles, or the two readings when only two launches did it) times the units
this launch has had per email click so far, and never more than the launch
has left to sell against its target (a paid raise's size is one figure, the
Spend levels card's own). Clicks follow the list a send goes to,
so when the recent launches stand in, only those whose biggest send was
between half and twice this launch's are read. A change with too little
behind it says "No estimate" rather than guess.

**The list's load.** An email to everyone always looks like the biggest win on
its own page, and the email history prices no cost for it: a send does no
worse for the list having been emailed that week, and the list's response has
more than halved in two years while the list more than doubled, which the
history cannot tell apart. So the cost is held as a rule the team sets, read
across every launch at once (`etl/list_load.py`):

- A **general send** is an email to half the list or more. The list is the
  widest send of the last 120 days.
- **The count** for a week is the general sends that have gone (HubSpot) and
  those still in a launch's plan (Notion): a launch's announcement, and a timed
  launch's email to the people outside its flow; a re-send is not one. One a
  launch a week. The plan
  names an email and not who it goes to, and launches that share a bundle each
  list their own, so the count of what is to come runs high: about three in
  four planned general sends went as their own (16 weeks to November 2026).
  The card names the sends it counted.
- **The load** is emails a person a week over four weeks: the week a
  suggestion falls in and the three before it. What has gone is counted in
  deliveries; a planned general send counts 0.7 of an email a person, and the
  days still to come take the usual targeted email of the last twelve weeks.
- **The scale.** Up to 2.0 emails a person a week the list is at its usual
  load, and any launch that is short can be offered a general send. Up to 2.5
  it is busy, and only the launch with the most at stake that week is offered
  one: the units it is heading to fall short by, times the price of a unit (a
  timed launch before its window: the units its sales forecast leaves short).
  Past 2.5 none is.
- **The cap.** Never more than 3 general sends in a week, gone and planned
  together, whatever the load.
- One general send a week for a launch, and none for a launch on course.

A general send the rule lets through says which of the week's it would be
("General send 3 of 3"). One it does not sits under **Held back** with the
reason in a line and what it was worth; it can still be accepted, except in a
week at the cap. Emails to fewer than half the list, posts and paid are
untouched on a launch that is short; on one that is on course everything but
paid is held (above). An email the plan-based view offers at two audiences (the full
list, and about three times its usual one) is one row, the larger the rule
leaves standing, and opens to the other as an alternative: as two rows they
read as two things to do (24 November 2026). The card's first line gives the list's state, this week's count
against the cap and the load, and opens to the sends counted this week and
next.

The four figures (the cap, the two steps of the scale, the half) are the
team's to set. For scale: in 2026 the list had a median 2.05 emails a person
a week (a quarter of weeks over 2.4, the busiest 3.5; over four weeks, 1.6 to
2.1 in the middle half and never over 2.6), and its weeks held no general
send 6 times, one 14 times, two 21 times, three 4 times and four once.

**Accept and Dismiss** are a record on the dashboard (who, and when), undone
from the card's menu. Nothing is written to the plan in Notion or to Meta. A
change stops being proposed by itself once the send appears in HubSpot, the
row appears in the plan, or the spend moves. **Ask** hands the question to
the Agent.

The card is shown to admins only while the rules are new.

## 8. Where the numbers come from

- **Units sold** come from the Shopify orders table in BigQuery, per product, day
  and channel (the channel of each order's purchase event), pulled on every
  refresh with the other orders figures.
- **Daily funnel** (sessions, entries, units by channel × day) and **Meta spend**
  are pulled live from BigQuery (the LE Funnel Report's daily export and the Meta
  ads insights table) on boot and every hour. BigQuery is the only source: when
  a pull fails the previous numbers keep serving and the header reads "Sources
  stale". The *LE Paid Calculator* Google Sheet is no longer read (25 November
  2026).
  The header's "data through" day is the newest day in the feed, which while the
  feed is live is today, part-observed: the actuals run through it and the header says
  "today so far". The paid pacing rules, the run rates and whether a campaign is complete
  read only full days, and every reference "by today" is read at the share of today seen,
  so a morning reading is not behind for hours that have not happened.
- **Email** stats pull live from HubSpot on every refresh (`HUBSPOT_TOKEN`); the
  checked-in CSV is the last pull and serves only until the first refresh. The header
  says "emails through" a date whenever the feed falls more than a week behind the
  build. **Instagram content** (Emplifi) is an uploaded snapshot.
- **Artist posts** pull live from the team's Notion log when connected. Their
  benchmark is the median artist-post count among the completed campaigns on
  file, pro-rated by days elapsed, and blank until at least two have logged
  posts. Until 7 October 2026 the campaigns were pooled by a Low / Medium /
  High posting tier typed on the Target setting tab; with a handful of
  campaigns ever saved the tiers had nothing to pool and the all-campaign median
  stood in anyway, so the tier went. An artist with no channels of their own
  (the switch on the tab) is expected to post nothing.
- **Benchmarks** come from the release's basket, cut from the draw panel on every
  build. The few constants that remain (`etl/benchmarks.json`) are versioned and
  dated; recomputing them is a deliberate act, not a side effect of new data.

Open-ended judgement calls - the basket, the channels in plan, the cost per
purchase, the Meta campaign match - live on each release's Target setting tab,
where every change is logged.
