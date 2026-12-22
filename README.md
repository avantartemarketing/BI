# Avant Arte Launch BI

Launch-performance dashboard for releases (LE-first), built from the reverse-engineered
target-setting model. **Read [`docs/DATA_MODEL.md`](docs/DATA_MODEL.md) first** - it specifies
how every number and target is calculated, where each feed comes from, and the data-quality
issues found in the current tooling.

## Layout

```
docs/DATA_MODEL.md      the specification: target model, benchmarks, across-time curves,
                        paid model, draw-entry semantics, metric map, data-quality register
docs/BENCHMARK_SPEC.md  the benchmark / target / stretch contract: basket medians, the even
                        uplift K, the snapshot additions, the drawing grammar
docs/SOCIAL.md         the Instagram page: the weekly Emplifi and Meta exports, etl/social.py,
                        the OKRs it tracks and what is still open
docs/PLAN_MODEL.md      the plan model: a launch read by the comms that go out, built beside the
                        clock and on the launch page behind its Targets from switch (the feeds,
                        the price list, the back-test, the plan-based view)
etl/                    Python pipeline
  release_inputs.json     hand-entered launch inputs per release (the human decisions)
  benchmarks.json         frozen benchmark values (v1; recompute policy in docs §4)
  sellthrough.py          the per-product sell-through rule (entries in hand allocated by
                          maximum quantity, for revenue; docs §6.3) - the reference;
                          shared/sellThrough.mjs is the same rule for the server and the web app
  extract_spend.py        Meta spend by campaign × day  (from the workbook snapshot)
  extract_content.py      Emplifi posts by campaign     (from the content export)
  build.py                computes targets, trajectory curves, and per-release snapshots
  baskets.py              baskets of comparable launches and the medians the benchmark reads
  pull_airtable.py        edition pricing from Airtable's Pipeline table -> data/release_pricing.csv
  pricing.py              the join from that file to the release panel (python3 etl/pricing.py
                          prints the matching report and the unmatched releases)
  release_features.py     one row per release from the daily funnel (data/app/release_features.csv)
  paid_cost.py            the price of a paid entry as the plan reads it: the cost curve and the
                          leave-one-out backtest that picks its slope on every build (step 5)
  plan_model.py           the plan model: a launch's comms plan priced against a usual one
                          (docs/PLAN_MODEL.md); plan_prices.json is its price list and
                          plan_backtest.json its back-test, both written by analysis/plan_backtest.py
  funnel_daily.py         every launch day by day, for the Agent and the connector: the two tables
                          data/app/funnel_daily.csv and tl_funnel_daily.csv (docs/DATA_MODEL.md 6.1a)
  plan_view.py            the plan-based view of a live draw launch, laid under variants.plan on
                          its page: the plan's path per channel, the plan card's rows and pieces,
                          and suggested actions valued by the price list (docs/PLAN_MODEL.md 6)
  analysis/               one-off studies behind documented decisions (cpe_elasticity.py and
                          cpe_elasticity_challenge.py - the price of a bigger day,
                          cost_backtest.py - the standing backtest of the plan's cost per entry
                          on the live panel,
                          projection_backtest.py - the range on the projection at close, writes
                          etl/projection_backtest.json which build.py reads,
                          tier_curve_probe.py, release_clusters.py - the baskets of comparables,
                          price_probe.py - whether price belongs in the basket; it does,
                          plan_backtest.py - the plan model's price list and its standing
                          back-test against the clock)
data/
  units_by_country.csv    units paid per release by the country the order ships to (counts
                          only; the Orders by country card), pulled with the orders pair
  spend_daily.csv         extracted spend facts: Meta's spend, in euros, the page's currency
  content_posts.csv       extracted content facts (manual Emplifi export; see below)
  notion_posts.csv        posts by release, date and channel, from the Notion log (live)
  notion_campaigns.csv    the campaign dates and the marketing lead per release, from the same log (live)
  notion_plan.csv         the comms plan row by row (date, channel, title), from the same log (live);
                          what the Suggested actions card proposes changes against
  notion_comms.csv        the team's full comms plan from Notion's Comms database, a line per
                          piece and campaign, and notion_comms_campaigns.csv, the campaigns' codes
                          and dates (server/commsPlan.js, in the hourly refresh; "The plan model" below)
  release_clusters.csv    every release's campaign window, features, basket and edition pricing
                          (docs/RELEASE_CLUSTERS.md; pricing columns in docs/DATA_MODEL.md 4a.2½)
  release_pricing.csv     one row per Airtable product record: price (EUR), units, launch type,
                          dates, medium; of people only the marketing lead's and project
                          manager's display names and the latter's Slack member ID, for the
                          mention (etl/pull_airtable.py)
  orders_by_product.csv   per release x Shopify product: units paid, awaiting payment (draft orders),
                          list price, the price paid for a frame, prints with a frame on offer and
                          the frames bought with them (docs 6.4) - aggregates from Order_Line_Concept
                          (server/bigquery.js, docs 2.4)
  draw_products.csv       the product each draw is for, read from its winners' paid orders and its
                          entrants' pre-authorisation drafts, a release's draws paired together so
                          each has its own work (server/drawPairs.js): the draw to product map
  draw_claims.csv         per draw, the claims a draw round has made that the order table has not
                          caught up with (winners still holding an open pre-authorisation draft on the
                          draw's product, no paid order); written with the orders, never committed (docs 6.3)
  units_paid.csv          the same paid units per product, CET day and channel (each order on its
                          purchase event's channel): the units sold every card counts (docs 6.3)
  release_cluster_baskets.json  per-basket quartiles by channel and campaign stage
  app/                    what the UI reads: index.json, curves.json, releases/<id>.json
  app/release_products.json  per release, the draws (one per product) and the entry patterns
                          the per-product sell-through runs on - counts only, no identifier
  app/funnel_daily.csv    every draw launch day by day and channel, with the day of the campaign:
                          visits, entrants, entries, units and the steps through its pages; and
                          app/tl_funnel_daily.csv, the timed launches' days (visits, signups,
                          units). Rebuilt on every full refresh, not committed (docs 6.1a)
tests/                  the sell-through rule on fixtures, in both languages, and its parity
                        (python3 tests/test_sellthrough.py runs both sides), the events
                        aggregation on a synthetic feed, the build block, the save path
server/index.js         Express service: serves the SPA + /api/* + the spend decision log
server/mcp/             the connector: the same read-only data as an MCP server at /mcp, for a
                        Claude outside the dashboard ("The connector" below)
docs/CONNECTOR_GUIDE.md what that Claude reads first: the tools, the tables, the channel groups,
                        the traps
web/                    React (Vite) SPA - the dashboard per the design handoff
render.yaml             Render deployment (single web service)
sources/                NOT in git: raw exports (workbooks, CSVs, draw entries with PII)
```

## Running locally

```bash
npm ci
npm run build          # builds web/dist
npm start              # serves on :10000
```

Dev mode: `npm start` in one shell (API), `npm run dev` in another (Vite on :5173, proxies /api).

Edition pricing and the per-product target economics (needs `AIRTABLE_TOKEN`, `AIRTABLE_BASE_ID`,
`AIRTABLE_TABLE` in the environment; the live refresh runs this every cycle when the token is set; like every script the refresh runs, it uses pandas and the standard library only, since
that is all Render's Python has (a `requests` import there failed the Airtable step on every refresh
until 24 September, and the header showed it only as "Sources stale");
`AIRTABLE_FIELD_<column>` names a field spelled another way, e.g.
`AIRTABLE_FIELD_MARKETING_LEAD="Marketing owner"` or `AIRTABLE_FIELD_EDITION_SIZE="Units"`; a
required field is also looked for under the names it has carried before, `FORMER_NAMES` in the
script, so the rename of "Units" to "Units [Edition Size]" on 7 October 2026, which stopped the
pull for a day with "fields not in the table: 'Units'" in the header, is the last one to):

```bash
python3 etl/pull_airtable.py --list-fields              # field names and types only
python3 etl/pull_airtable.py                            # -> data/release_pricing.csv
python3 etl/analysis/release_clusters.py --pricing-only # re-attach prices to the panel on file
python3 etl/pricing.py                                  # the matching report: what matched how, and what did not
```

## Every release, not just the targeted ones

The ETL builds a page for **every** release the funnel data mentions (`discover_releases` in
`etl/build.py`), not only the ones with target inputs in `etl/release_inputs.json`:

- **Targeted** releases (inputs on file) get the full build: targets, expected-today,
  projections, paid ROI, sell-through. Their snapshots live in `data/app/releases/` and are
  committed, so the app has pages at boot.
- **Everything else** gets an actuals-only page (`build_actuals`): secured units, channel
  mix, trajectory, sold units, email and social where a campaign code could be matched.
  Snapshots go to `data/app/derived/` (not committed; rebuilt every refresh). The page
  carries `targeted: false`, the header says **No targets**, and the target-driven cards
  are replaced by one that explains what is missing and offers **Set up targets**.
- **Dates** come from the campaign clock the export carries: announce from
  `days_since_announcement`, campaign length from the pct column (both exact against the
  hand-entered releases), close = announce + length. A release seen only before its
  announce is reconstructed the other way and can be a day out. A release with no clock is
  **catalogue** - a work still drawing traffic - and is shown over its last 90 days.
- **In flight** = announced and today is before the close. The sidebar lists those, fewest
  days to launch first. A release with dates whose announce is still ahead sits under
  Upcoming with the days to it, whether or not the funnel has rows for it yet
  (`web/src/sections.mjs`; 8 October 2026 - before, it sat last in flight with its opening
  date, so Ai Weiwei's Lego draw read "opens 22 d" in flight three weeks before its
  announce). Each row is the artist alone on one line (the work's title, "Multiple" and
  the quarter are left to the hover, which carries the full name; 8 October 2026, a title
  on some rows and not others read as inconsistent), with the days left on the right and a
  grey verb before the count where it is not to the section's own event ("opens 8 d" on a
  timed launch taking signups, "closes 24 d" on an upcoming launch whose announce has
  passed); an artist with two rows in a list gets the quarter in grey after the name, and
  "timed" on a timed launch, so the rows can be told apart (5 October 2026, from the sidebar
  canvas; before, the full name wrapped over two lines above the date). In the hover, the date; a date
  outside the page's year carries its year. The artist alone could not tell apart an
  artist's many launches. The row's tooltip carries the day of the window and the pace the
  dot means, so there is no key under the list. Every other release is reachable from the
  search box (artist, title, quarter, id), on the same row with the date it closed. A
  closed or catalogue release you pick stays pinned under **Viewing** while selected.
- **Campaign codes** for unconfigured releases come from the release's own orders (the code
  its order lines carry, `orders_by_product.csv`), else from the Airtable launch it matched,
  when exactly one code the feeds use is that code, in the feeds' spelling
  (`source_campaign_codes`); a code the orders give several releases (a group show such as
  `Multiple_Amphorae_24`) is left off every page. Only where neither names one are they
  guessed from the codes the email and content feeds use (`AntonyMic_LE_26`), by artist and
  year; a guess is only taken when it is unambiguous. The page labels the code with where it
  came from, and it can be corrected in Target setting. The build warns of a Meta draw
  campaign the orders tie to one release that no page claims. The code's
  middle segment is not treated as a release type - every release in the LE export is an LE,
  whatever the feed tagged it (the content feed tags Warhol's 2026 LE `AndyWarhol_TL_26`).

**Setting targets** on such a release uses the same Target setting tab, starting from the
derived defaults; edition size, price and both profits are required. Saving writes the
inputs to `data/inputs.saved.json` (never to the ETL's own `data/app/inputs.json`, which is
output) and reruns the full ETL, which promotes the release.

## Keeping state across deploys (Render)

Render's disk resets on every deploy. Seven things live on it and are lost without these:

| What | Symptom when lost | Fix |
|---|---|---|
| Session secret | everyone is signed out after each deploy | set `SESSION_SECRET` (any long random string) under Environment |
| `sources/` - the pulled feeds: the funnel export, the events, browsing and pages feeds and their incremental bookmarks, the HubSpot sends | every deploy starts with no feed, so the boot refresh is a full multi-year pull plus the whole ETL, and until it finishes the page serves the snapshots committed in the repo, however old their data; a second deploy in that time kills the refresh and starts it over | `SOURCES_PATH` on the disk: the boot refresh is then an incremental pull |
| `data/app/` - the built pages, the index and the inputs document (the 350-odd actuals-only and upcoming pages are not in the repo) | after a deploy every page not in the repo reads "not built yet" until the boot refresh has pulled the feeds and built the catalogue, minutes at best; the upcoming pages alone are rebuilt from Airtable within seconds of the start | `APP_DATA_PATH` on the disk: the last run's pages serve at once and the refresh updates them; the repo's copies seed an empty disk |
| `data/users.json` | roles set in Permissions reset; people are re-added as users on their next Google sign-in | `USERS_PATH` on a persistent disk |
| `data/inputs.saved.json` | targets edited in the dashboard revert to the repo defaults | `SAVED_INPUTS_PATH` on the disk |
| `data/targets.log.jsonl`, `data/decisions.log.jsonl` | the audit trails restart | `TARGETS_LOG`, `DECISIONS_PATH` on the disk |
| `data/slack.json` | the Slack channel set per release is forgotten; the Post to Slack button goes grey | `SLACK_STATE_PATH` on the disk |

`SESSION_SECRET` is the one-line fix for re-logins and needs no disk. For the rest, add a
persistent disk to the service (Render → the service → Disks → Add disk; 1 GB is plenty), mount it
at `/var/data`, and set the seven variables under Environment (`render.yaml` carries the same disk
and paths for a service created from the blueprint). Until this is done the Target setting tab
shows a red warning on every release, since every save would be lost on the next deploy. Set

```
SOURCES_PATH=/var/data/sources
APP_DATA_PATH=/var/data/app
USERS_PATH=/var/data/users.json
SAVED_INPUTS_PATH=/var/data/inputs.saved.json
TARGETS_LOG=/var/data/targets.log.jsonl
DECISIONS_PATH=/var/data/decisions.log.jsonl
SLACK_STATE_PATH=/var/data/slack.json
```

`SOURCES_PATH` is a directory (the server creates it); the feeds are about 250 MB, so the
1 GB disk still has room. The first refresh after setting it is a full pull, since the disk
starts empty; every deploy after that finds the feeds and their bookmarks in place. The
checked-in `sources/all_sent_emails.csv` stands in for the email panels until the first
HubSpot pull has written the disk's own copy.

`render.yaml` lists the same keys, but Render ignores that file for a service created in the
dashboard, so they have to be set by hand. The ETL's own output (`data/app/`) is regenerated
on every refresh and needs nothing.

## Refreshing data

**Live (production):** on boot and every hour the server rewrites
`sources/across_time.csv` and `data/spend_daily.csv`, pulls Airtable's Pipeline table (and its
Framing table, for the frames' prices) to
`data/release_pricing.csv` when `AIRTABLE_TOKEN`, `AIRTABLE_BASE_ID` and `AIRTABLE_TABLE`
are set (the launches ahead of the funnel appear in the sidebar as Upcoming, docs
`DATA_MODEL.md` 1.7), and reruns the ETL in place - no redeploy needed. Force a pull with `POST /api/refresh` or `GET /api/refresh/status?run=1`
(signed-in session required): both **start** the refresh and return at once with
`running: true`; poll `GET /api/refresh/status` for the outcome, or hover the header's
freshness line, which shows the same thing. That line answers two questions apart
(`shared/freshness.mjs`): the page's own age first, "Updated 08:46" from the page's `builtAt`
since 13 November 2026 (the longer "Data through 30 Sep (today so far) · built 08:46", from
`asOf` and `builtAt`, is in its hover with the muted notes, a refresh in progress and the feeds
that are off; a page two or more days behind leads with "Data through" and its day), red only
when the data is two or more days behind;
then the pipeline's health, in amber and never red, since none of it says the figures on screen
are wrong: "refresh failing since 22:08 yesterday" (`failingSince`, the first failed attempt of
the current run), "1 page not built" (`etlPagesFailed`, `etlFailedPages`), a side feed that
failed, a feed with no token. It used to read "Sources stale" off the refresh's failure flag
alone, so a page rebuilt an hour ago read stale because a later step of the refresh had failed.
A page built from data older than the last full
day also carries an amber banner under the header: how many days behind it is, and what the
refresh is doing about it, with the time it started. The page reloads itself when that refresh
lands. Data through yesterday is normal until the first refresh of the day and is not flagged. A refresh is a multi-year BigQuery pull
plus the ETL and takes a few minutes - longer than Render's proxy will hold a request
open, so an endpoint that waited for it came back as a 502.

**One page's failure never stops the build.** `build.py` builds each page under a guard
(`guard_page`): a page that raises is skipped with its id and error on the build's `pages failed:`
line, keeps its previous file and its previous row in the index, and every other page is built
and the index written. The refresh then counts as succeeded with `etlPagesFailed` pages missing,
which the header names. Before, a launch titled with a dozen works stopped the build after every
release page was written and before the index, so every refresh failed for an evening (28
September 2026) while the header said the sources were stale over fresh figures.

**Alerts.** Set `SLACK_ALERT_CHANNEL` (a channel name or id the Slack app can post to, with
`SLACK_BOT_TOKEN`) and the second consecutive troubled refresh, a failed feed or step or a page
that did not build, posts one line there with what is failing, once per run of trouble, and one
line when it recovers. Nobody hovers the header's tooltip: without the alert the 28 September
failure ran all evening before anyone saw it.
There are two paths to the same two files, and BigQuery wins whenever it is configured.

### BigQuery (preferred; `server/bigquery.js`)

Reads `le_funnel_report_split_touch_export` and `ads_insights_AA_export` (Meta spend by ad,
summed to campaign × ad set × day so a line of work reads its own ad sets) straight from
`avantarte-data-production.AA_company_tables` - the origin of every funnel and spend
number in the dashboard, and since 25 November 2026 the only one: the Google Sheet
fallback (the *LE Paid Calculator* tabs, query exports capped at 50,000 rows that
silently dropped the oldest days) is no longer read.

- `BIGQUERY_SERVICE_ACCOUNT_JSON` - the key file's contents, verbatim (falls back to
  `GOOGLE_SERVICE_ACCOUNT_JSON` if one account does both jobs). The account needs
  **BigQuery Data Viewer** on the dataset and **BigQuery Job User** on the project.
- `BQ_PROJECT` (default `avantarte-data-production`), `BQ_DATASET` (default
  `AA_company_tables`), `BQ_FUNNEL_TABLE`, `BQ_SPEND_TABLE` (default `ads_insights_AA_export`;
  `meta_ads_insights_export`, the campaign-level table, is still read if named, with no ad sets), `BQ_LOCATION`.
- `BQ_SINCE` (default `2025-01-01`) - how far back to pull. Widening it is the whole
  point of this path; it also sets the bill, since BigQuery charges per byte scanned and
  both queries filter on the partition column - and the memory, see below.
- `BIGQUERY=off` stops the funnel and spend refresh (the previous files keep serving and
  the header reads **Sources stale**). `BQ_ALLOW_SHRINK=1` disables the guard
  that refuses to replace a long history with a much shorter one.
- The timed launches' pair (`sources/tl_events.csv`, `sources/tl_browsing.csv`, from
  `TL_Funnel_Report_v2`; "Timed launches" below) runs from `BQ_TL_SINCE` (default
  `2019-01-01`, every completed launch, since the TL panel is what the history is for);
  `BQ_TL=off` skips it, `node server/bigquery.js --write --tl` pulls it alone.

The funnel table is required; **spend is optional**. A service account granted the funnel
dataset but not the spend table still refreshes the funnel; the previous
`data/spend_daily.csv` keeps serving and the header reads **Sources stale** until the
account is granted the spend table. There is no sheet fallback. `BQ_SPEND=off` skips the
BigQuery spend query outright (not flagged stale).

**Incremental.** The hourly refresh does not re-pull the window. It asks BigQuery for the
last `BQ_OVERLAP_DAYS` (default 45) only, keeps the older local rows, and swaps the merged
file in atomically (`sources/across_time.meta.json` records the window, columns and last
date). The overlap is not a nicety: entry-to-order conversion keeps changing a day's row
until the draw settles, so recent history is live. A **full** pull runs every
`BQ_FULL_EVERY_DAYS` (default 7), on `?run=1&full=1`, when `BQ_SINCE` or the column set
changes, or when there is no local file (which on Render is after every deploy unless
`SOURCES_PATH` keeps the feeds on the persistent disk) - and it reports how many days older than the
overlap changed upstream since the last full pull, so "historic data doesn't change" is
measured rather than assumed. An upstream backfill (announcement dates for the back
catalogue, say) rewrites the clock columns years back; the weekly full pull is what picks
it up, or force one. An incremental pull that comes back thin (fewer than half the rows
the local file has for the overlap) is refused rather than written, since writing it
would delete the last 45 days.

**Renames.** The one change the overlap cannot carry is a release renamed or removed
upstream. The platform renames every row at once, the incremental pull re-pulls only the
last 45 days, and the rows older than that keep the old name locally, so the funnel seems to
carry both names and the build lists the release twice, under each (Roy Lichtenstein
Estate's quarter was corrected from 2027 Q4 to 2026 Q4 and sat in the sidebar as two rows
on 30 September 2026). Every incremental pull now compares the release names in the rows it
keeps with the overlap's: a name that stood in the overlap and still stands before it, but
that the re-pull no longer carries, turns the pull into a full one at once. Once a day
(`BQ_NAMES_CHECK_HOURS`, default 24) the kept rows' names are also checked against upstream's
in the rows before the overlap, for a release renamed with no row in the overlap; that query
scans one column, 0.6 GB on the event table, hence daily. The note says which name went. The
same check runs on the browsing feed, which the rebuilt export the build reads is made from.

Check the connection without writing anything: `node server/bigquery.js` prints the plan
(full or incremental, and why), row counts and GB scanned; add `--write` to replace the
CSVs, `--full` to force a full pull, `--events` to pull the event-level feed alone, `--orders`
the orders-by-product pair alone.

**What the account can see.** `node server/bigquery.js --schema` lists every dataset, table
and view the service account can list, with column names and types, from the metadata
endpoints - no query runs and no row is read - and names the tables that carry both a product
column and an order or draw column, which is the question behind sales and drafts by product
(docs §6.3). Signed in, `/api/bigquery/schema?format=text` serves the same listing from the
live service (`?refresh=1` lists again; the JSON form without `format`), so a newly granted
table can be checked without a shell. Address-shaped column names are flagged in the listing
and are never selected by anything here.

**Event-level feed.** The same pull also takes the conversion events (signup, draw entry
intent, purchase) of `LE_Funnel_Report` into `sources/le_events.csv`. That table carries
customer email addresses; the pull is written so the address never leaves BigQuery - an
explicit column list, a header check, and an address scan on every cell that aborts the
pull rather than write (docs/DATA_MODEL.md §2.1). `BQ_EVENTS_TABLE` points it at the data
team's email-free view once one exists, `BQ_EVENTS_SINCE` (default 2019-01-01) sets the
window, `BQ_EVENTS=off` skips it. The file holds pseudonymous account ids, which are still
personal data: it stays under `sources/`, is served by no endpoint, and nothing derived from
it leaves the server with an identifier column.

**Orders and drafts by product.** The pull also reads `Order_Line_Concept`, the Shopify order
lines, into three aggregate files, written together or not at all: `data/orders_by_product.csv` (per release and product: units
paid, orders awaiting payment, list price, the median price paid for a frame (the band the
assumed frames per print is read in, docs 1.6); the draw's own pre-authorisation drafts, one per
live entry, are counted apart and never shown as drafts; and the framing, the prints a frame
was on offer for and the frames bought with them, on the paid orders, the pre-authorisation
drafts and the orders awaiting payment, joined to the prints through the order, docs 6.4) and `data/draw_products.csv` (the product each
draw is for: the one its winners paid for and its entrants hold pre-authorisation drafts on, a
release's draws paired together so each has its own work and one entrant in a single draw settles
which, `server/drawPairs.js`, held to hand-built cases by `node tests/draw_pairs.mjs`; joined inside
BigQuery on the pseudonymous account id; until a draw has entries a launch still open lists its
works by their Airtable names, each a row from the first day, docs 6.3 and
`python3 tests/test_list_works.py`),
`data/draw_claims.csv` (per draw, the winners whose claim the order table has not caught up
with yet, so claiming pre-orders never dips the sell-through while the orders land; counted
only above each draw's lowest count over the last six hours, from a day of pulls kept in
`draw_claims_history.json` on the sources disk, docs/DATA_MODEL.md 6.3) and
`data/units_paid.csv` (the same paid units per product, order day and channel, each order
on the channel of its own purchase event, `Untracked` where the event feed never saw it: the
units sold every card counts, over one window, docs/DATA_MODEL.md 6.3). That table
carries email addresses too; nothing selects them, and only counts per release and product
leave (docs/DATA_MODEL.md 2.4). An order tagged `upsell_order_merged` (an upsell folded into the order it followed, its
lines now there too) is left out of everything, as the data team's Metabase questions leave it
out; a frame goes to the work its SKU names, else it is shared across the order's prints (docs
6.4). `BQ_ORDERS=off` skips the three, `BQ_ORDERS_TABLE` renames the table. Without
`units_paid.csv` a page counts the funnel's own units, as before, and its snapshot says so
(`unitsSource: "funnel"`).

**The export, rebuilt here.** The pull also counts sessions and page views per channel-day
inside BigQuery (`sources/le_browsing.csv`, `--browsing` pulls it alone, `BQ_BROWSING=off`
skips it), and `etl/aggregate_events.py` - run before `build.py` on every refresh - rebuilds
the daily export from that and the conversion events with the definitions in
docs/DATA_MODEL.md §2.2, reconciles the rebuild against the export column by column
(`data/app/reconciliation.json`, and the verdict in the refresh status), and writes
`data/app/release_people.csv`: per release, unique entrants and buyers, returning collectors,
overlap with the artist's previous releases, winners who did not pay and entries whose payment
failed (the demand the benchmark counts, docs §4a.2). It also fills in the campaign clock for the
releases the upstream feed has no dates for (upstream dates always win, but an announce on or
after the release's own close is a placeholder and is inferred; otherwise the first
big traffic spike or the day the draw opens, and the allocation day - docs §1.5), recorded
in `data/app/release_windows.csv`, which takes the across-time curve panel from 24 campaigns
to 96. The build reads the rebuilt file
(`sources/across_time.rebuilt.csv`); `FUNNEL_SOURCE=export` makes it read the export
instead. Beside it the aggregation writes `sources/across_time.new_accounts.csv`, the part of
each account-based column made by accounts new to the launch, which the Direct spread reads
(docs/METHODOLOGY.md §1.3); without it Direct is shared as it was before 21 December 2026. A missing or stale rebuilt file makes the build fall back to the export and say so. The aggregation peaks at about 330 MB, in line with the build;
`AGG_PROFILE=1` prints its memory after each stage.

**Sessions through the pages.** The pull also counts, at session grain inside BigQuery, the
sessions that saw a release's release page, how many of them went on to a product page, the
sessions that saw a product page and how many of those entered the draw, per channel × day ×
release (`sources/le_pages.csv`, `--pages` pulls it alone, `BQ_PAGES=off` skips it; the same
incremental merge, rename check and guards as the browsing feed, and no identifier leaves).
The build reads it into every page's `pageFunnel` block, the Page funnel card's four rates -
paid and organic release page → product page, paid and organic product page → draw entry -
against the basket's median by the same point of its launches' campaigns (docs/DATA_MODEL.md
§2.6). Without the file the card says the feed has not been pulled.

**Memory.** The live service runs on Render's 2 GB instance, and the start script caps
Node's heap at 768 MB. Results are streamed to disk a page at a time and the local files
are read a line or a megabyte at a time, so the pull itself is flat however deep
`BQ_SINCE` goes. The ETL is what scales: pandas peaks at roughly 90 MB plus 0.4 MB per
1,000 funnel rows, and the table runs about 430 rows a day. Measured on the 512 MB starter
instance, when the cap was 192 MB:

| `BQ_SINCE` | funnel rows | ETL peak | with Node | on 512 MB |
|---|---|---|---|---|
| 2025-01-01 | ~260k | ~175 MB | ~325 MB | comfortable |
| 2024-01-01 | ~420k | ~240 MB | ~390 MB | comfortable |
| 2023-01-01 | ~575k | ~300 MB | ~450 MB | fits, little headroom |

By 30 November 2026 the whole box peaked around 870 MB in a refresh (the build's pandas
steps, with the funnel at ~460k rows), so Node's 768 MB beside the build still fits in
2 GB with room to spare. Until that day the cap was still the starter instance's 192 MB,
and the refresh's row count read the whole funnel file into memory at once: the server
died out of memory 21 times between 12 and 30 November, each time 12-15 seconds into a
refresh. Back on the 512 MB instance the cap must come down to 192 MB again.

If the process is ever killed out of memory the symptom is the whole app going 502 for a
moment (Render's events list a failed server with exit code 134, and the log reads
"JavaScript heap out of memory") and the header reading **Source status unknown**
afterwards. The service's log, events and memory graph can be read through Render's API
(`/v1/logs`, `/v1/services/<id>/events`, `/v1/metrics/memory`).

### Re-running the benchmark panel

The panel the baskets are cut from (`data/release_clusters.csv`, with
`data/release_cluster_baskets.json`) is written by `etl/analysis/release_clusters.py`, by hand:
the hourly refresh never runs it, and the pages read it as committed. Each run writes the channel
attribution it read and the day it ran on every row (`attribution_basis`, `attribution_through`,
`panel_built`), and each launch's Direct share of its group, which the Direct switch reads. The
build warns in its log (`panel: ...`, never stopping the refresh) when a closed page's units split
is more than 0.05 from its own panel row on any group - the feed's attribution has moved since the
panel was read - and when a launch the panel has "in flight" closed at least 7 days ago. Either
means a re-run is due. It needs:

- BigQuery with a full pull reaching back to the panel's start:
  `BQ_SINCE=2023-01-01 node server/bigquery.js --write --full` (the default `BQ_SINCE` of
  2025-01-01 would leave out every launch before 2025, as "window starts before the export");
- a local Python with scikit-learn and scipy besides pandas (Render's has pandas only), then
  `python3 etl/analysis/release_clusters.py` from the repo root, which also re-attaches the
  Airtable pricing;
- a look at the cluster names, which are attached by rank (docs/RELEASE_CLUSTERS.md §8, item 4),
  and at the launches it now settles or leaves out;
- committing the two files; the next refresh rebuilds every page and the picker's candidates.

A re-run lets a closed release's basket take in launches that closed after it (on the September
2026 panel, James Jean, Mondrian and Zeng Fanzhi would move), so decide first whether it should.

### Google Sheet (removed)

The *LE Paid Calculator* sheet is no longer read (25 November 2026). `SHEET_ID`,
`SHEET_FUNNEL_TAB` and `SHEET_SPEND_TAB` do nothing; `REFRESH_MINUTES` still sets the
refresh interval and `SHEETS_REFRESH=off` still disables the scheduler.

Whichever path ran, and whether it worked, is on `GET /api/refresh/status` and in the
tooltip behind the header's source-freshness line. A Python step that failed is named by
its error first (the exception, and the `etl/` line it came from), then the tail of its
traceback; the status keeps 300 characters, which with the tail alone were pathlib's own
frames while the error sat past the cut.

Target inputs saved from the dashboard survive the rerun (`build.py` overlays
`data/app/inputs.json` over the repo defaults). If a pull or the ETL fails, the previous
snapshots keep serving.

Email stats can also refresh live: set `HUBSPOT_TOKEN` to a HubSpot **Private App**
token (Settings → Integrations → Private Apps, Marketing Email read scope) and each
refresh pulls every sent marketing email's delivered/open/click counts into
`sources/all_sent_emails.csv` (`server/hubspot.js`). The listing comes back oldest first, so
the pull asks only for emails created in the last two years (well inside its page cap), keeps
older sends from the file it already has, and opens its status line with `sends through
<date>`; a pull that still hits the cap says `CAPPED`. A row is replaced by the email's
HubSpot id (the file's `Id` column), so an email renamed after it went replaces its own row
rather than standing beside it under the old name; a row from before the column is dropped
when a pulled email went at the same second with the same delivered count, and the status
line counts those as `dropped as the same send under an earlier name`. The header shows `emails through
<date>` in amber whenever that date is more than a week behind the build. Emails join a release when the
HubSpot campaign name is the release's campaign code, when the code appears in the
email or campaign name, or when an `Artist_Type_YY` token in either names the same
artist and year as exactly one known code (so `AndyWarhol_LE_26` sends join the
`AndyWarhol_TL_26` Meta code); known codes are every configured, saved and discovered
release. That join never folds a code some feed already uses (the sends' Campaign column,
the Meta campaigns, the content feed's `campaign_code`) into a sibling: it is that campaign's
own (`ZengFanzhi_TL_26`, the Rainbow launch, is not `ZengFanzhi_LE_26`). The GEN/CUS/INS
send-type filter still reads the name convention. The
`emails` field of `/api/refresh/status` says, per targeted release, how many sends in
the last 60 days joined it and lists the recent sends that joined nothing - the first
place to look when a release's email rows are blank. The email references are
recomputed from that file at every refresh: open rate, click rate, clicks per open and
sessions per click (AA Email sessions over tracked clicks) as the median pooled rate
across completed draw launches of the last 24 months (configured and discovered), each
release's read without its own sends and without the launches that closed after it. The
delivered target is the sends the release's own AA Email sessions plan implies by today
at those rates, so a release sending to a small list is judged against a volume that fits
it, and the benchmark's sends are the same at the basket's pace (the waterfall's walk from
the benchmark reads those); the median delivered total across completed configured launches
on the pooled delivery-timing curve is the fallback until two launches give a
sessions-per-click median.
The dashboard's 19.6% and 4.3% defaults apply only until two launches qualify. Without the
token the committed CSV snapshot (sends to 14 Aug 2026) is used.

Instagram content (`data/content_posts.csv`) remains a manual export - the live refresh
runs `aggregate_events.py` and `build.py` only, never `extract_content.py`, and the
Emplifi workbook it reads is not on the server - so it is frozen wherever it was last
regenerated by hand. The Notion log above supersedes it for the AA Meta post count;
impressions and engagements still come from it, and nothing reads those.

The same token also serves a one-off **email text export**: open
`/api/emails/content/status?run=1` (add `&years=3` to widen the default two-year window),
poll the same URL without `run=1` until `running` is false, then download
`/api/emails/content.csv`: one row per sent email with its name, subject, preview text,
campaign, send date, delivered / opened / clicked and the email's text with HTML stripped
(`server/emailContent.js`). The status shows the first email's field names and how many
rows came out empty, which is the check that the text extraction matched HubSpot's shape.

Posts refresh from the team's **Notion log**: set `NOTION_TOKEN` to an
internal-integration secret (notion.so → Settings → Integrations → develop your own)
and share the posts database page with that integration. Each refresh queries
the database (`server/notion.js`), matches rows to releases by campaign code / release
name / artist name found in any text column, and writes `data/notion_posts.csv`
(`campaign_code,date,channel,posts`). `NOTION_ARTIST_POSTS_DB` overrides the database id.
The same pass reads each row's words for the moment it records - an early-access email
(which opens the private room), the announce, the launch or draw close - and writes
`data/notion_campaigns.csv` (`campaign_code,release_name,private_room_open,announce_date,
launch_end,marketing_lead,...`), which the build reads before anything typed;
`NOTION_CAMPAIGNS_DB` names a campaigns database whose date columns (matched by name:
early access / private room, announce, launch / close) override those. The **marketing
lead** comes across in the same file, from a column named for it (`Marketing lead`,
`Campaign lead`, `Lead`, `Owner`): in the team's database it is a relation to a person's
page, and the pull reads the person's name off that page: a `Full name`, `Display name` or
`Name` property, a first and last name, the title where it is a name, or the Notion account
beside a title that is only a handle (`clare.ferris`), else that handle spelled as a name; a
people, select, text, formula or rollup property reads too. It looks on the post row itself and, one hop on, on the
release page the row links to (the campaigns database, where the lead is actually kept),
the most specific column name winning; a campaigns database named by `NOTION_CAMPAIGNS_DB`
supplies its own lead column over both. A release's lead is the name most of its rows
carry. A people property is read for display names only, never an email. For the names to
come through, the linked databases (the campaigns database and the team database its lead
pages live in) must be shared with the integration like the posts database is; the refresh
status says which column it read (`marketing lead for 12 releases (from "Release →
Marketing Lead")`), that it found a column but could read no names (with how many linked
pages it could not open), or that it found none. The Target setting tab marks the lead
`Notion`, `Airtable` or `typed`, in that order of precedence.

The channel comes from the database's Channel column - values are written by hand
("AA IG Main", "Artist post", "Partner post") so they are read by shape, not from a
list: anything starting `AA` or naming Avant Arte is the brand's own account, then
artist, then partner, and anything else is kept as `other` and named in the refresh
status line so a new channel shows up as a question rather than landing silently in a
bucket. The status line also prints every column, with the values in each
choice-typed one, which is how to check the split without opening Notion.

Two rungs read it. The AA Meta "Posts" rung takes the brand rows, and the Referral
artist "Posts" rung the artist rows, compared against the tier benchmark: median posts
among completed campaigns in the same Referral Artist tier (the channel quality pick),
pro-rated by days elapsed - the same benchmark-by-cohort approach as every other
channel. Partner rows are carried in the file and claimed by neither.

The AA Meta rung has a second source, the Emplifi export below, and Notion wins
wherever the log was being kept - decided per release, on whether any row at all falls
in that release's window, so campaigns that ran before the log existed keep the numbers
they have. Notion records a row per post and no format, so a Notion count goes to
`posts` with `stories` at zero; `impressions` and `engagements` stay on the export, and
nothing reads them today. `social.postsSource` on the snapshot says which source a
release used. A count from the export says how far the export reaches
(`social.postsThrough`, its last day): where it stops before the release's window the AA Meta
Posts rung shows a dash rather than a zero, and where it stops inside the window the rung
reads "Posts to 13 Aug". Setting `NOTION_TOKEN` on the deploy (or regenerating the export)
is what brings the count up to date.

**Manual (local):** drop the source exports into `sources/` (file names in `etl/*.py`
headers), then:

```bash
pip install openpyxl pandas
npm run etl
```

The committed `data/app/*` snapshots were built from exports current to **2026-08-27**.
### Personal data in BigQuery

The LE Funnel Report table in BigQuery carries customer email addresses. The rule is
that an address never leaves BigQuery: not onto Render's disk, not into a Claude
session's terminal or transcript, not into a snapshot, a download or the repo. Three
things hold that line:

- **A tripwire in the query path.** Every result that passes through `query()` in
  `server/bigquery.js` is checked: a column named like an email field, or a cell that
  looks like an address, aborts the query with `PiiDetected` before anything is written
  or handed on. There is no override. Queries against that table must name their
  columns; `SELECT *` will trip it.
- **Per-contact analysis uses a keyed hash, computed in BigQuery.** `contactKeySql(col)`
  gives `TO_HEX(SHA256(CONCAT(@salt, LOWER(TRIM(col)))))`, with the salt passed as a
  query parameter from `PII_HASH_SALT`. The key is stable, so repeat buyers and sends per
  contact can be counted, and it cannot be turned back into an address without the salt,
  which lives only in the environment. An unsalted hash would not do: anyone holding a
  list of addresses could hash them and match.
- **Aggregate in BigQuery, not here.** Anything the dashboard shows is a count per
  release, date and channel. Group in the query so only aggregate rows travel.

The control that makes the rest unnecessary is on the data team's side: an
**authorized view** over the table that exposes the hashed key in place of the address,
with the raw table not granted to the service account at all. Ask for that; until it
exists, the three rules above are the fence. In a Claude session, never print sample
rows from that table - the terminal output is part of the retained conversation.

Draw-entry CSVs contain customer emails - they stay in `sources/` and only aggregated,
anonymised numbers reach `data/`.

The live refresh reads BigQuery (`avantarte-data-production.AA_company_tables.*`) only;
the sheet is no longer used.

## Suggested actions

A live draw launch gets a **Suggested actions** card at the top of its Overview: changes to
the plan as it stands (add, change, drop), comms and the paid budget in one list, each with a
rough size (the units it adds, or for a paid cut the spend it saves). They are proposed by
`etl/plan_changes.py` from the launch's page, the plan's rows in Notion
(`data/notion_plan.csv`, written by `server/notion.js` on every refresh), what comparable
launches sent (the HubSpot sends) and the Spend levels card's own recommendation. The card was
named Plan changes for its first hours; the module, the snapshot's `planChanges`, the route
and the setting keep that name. The rules and how a size is worked out are in
`docs/METHODOLOGY.md` 7d and `docs/DATA_MODEL.md` 8a; `python3 tests/test_plan_changes.py`
holds each rule to a hand-built launch.

An email to half the list or more (a general send) is held to the list's load, across every
launch at once (`etl/list_load.py`, run by the build once the pages are written): never more
than three general sends in a week, gone and planned together, and on a busy list only the
launch with the most at stake is offered one. What the rule holds sits under Held back on the
card with its reason. The cap, the scale's two steps and the half are constants at the top of
the module; `python3 tests/test_list_load.py` holds each rule to a hand-built case.

Accepting or dismissing a change is kept by `server/planChanges.js` in `plan_changes.json`
beside the decision log (so on the persistent disk with it; `PLAN_CHANGES_PATH` names another
place). Nothing is written to Notion or Meta. `node tests/plan_changes_route.mjs` runs the routes.

**Who sees it:** `PLAN_CHANGES_AUDIENCE` is `everyone` (the default since 16 November 2026),
`admins` (the default while the rules were new) or `off`. A value set by hand under
Environment on Render wins over the default, so one left at `admins` has to be changed or
removed there. The refresh status line's Notion part says how many plan rows it read
and how many of them are emails ("plan N rows (M email)"): a plan with no email rows
means the "Not in the plan" email rule stays quiet, by design.

## The plan model

A second reading of a draw launch, by the comms that go out, built beside the campaign clock
and replacing nothing: `docs/PLAN_MODEL.md` has what it is, what the history shows, how it
scores against the clock and how the page reads it.

**On the dashboard** it sits behind a switch. A live draw launch's page has **Targets from** at
the right of its chips: **Time** is the clock's page, unchanged and the default; **Plan** lays
the plan-based view over it (the build's `variants.plan`, from `etl/plan_view.py`): the
trajectory first, as on the clock's page, a plan card under it (a bar per phase with the emails
and posts inside), and every card read against the plan's path instead of the clock's curve. The
switch is only on a launch the build has read both ways: a draw in its window with targets set,
a campaign code and a plan on file in Notion. A launch selling two lines of work has it on its
combined page (All lines), not on a line's own. The build's `plan views:` line, which the
refresh's log carries, names the launches that have the view and says why a live launch has
none. The choice is kept per browser.

Its two feeds are pulled in the hourly refresh (`server/sheets.js`), with the tokens the
dashboard already uses, and can be run by hand:

```
node server/commsPlan.js --write        # Notion's Comms database -> data/notion_comms.csv, data/notion_comms_campaigns.csv
node server/emailAudiences.js --write   # HubSpot emails with their lists -> sources/email_audiences.csv
python3 etl/analysis/plan_backtest.py   # the price list and the back-test -> etl/plan_prices.json, etl/plan_backtest.json
```

Either pull without `--write` prints what it would write. In the refresh the Notion pull
reads only the rows going live from 120 days ago onwards (`NOTION_COMMS_DAYS`), under a
minute; by hand it reads the whole plan, which the back-test needs. A pull that fails in the refresh
leaves the previous file in place and is reported in the refresh's status (`commsPlan`,
`audiences`) and the log; it does not fail the refresh, and at worst the launch pages keep
an older plan view or none. The Notion integration needs the Comms, Channels and Campaigns
databases shared with it (`NOTION_COMMS_DB`, `NOTION_CHANNELS_DB` and `NOTION_CAMPAIGNS_DB`
override their ids). The HubSpot token needs the Marketing Email read scope, and
`crm.lists.read` as well for the lists' names (`sources/hubspot_lists.csv`); without it the
audiences are still written and the status line says the names are unavailable. The back-test
is run by hand and needs scipy, which the live build does not install; `etl/plan_model.py`
and `etl/plan_view.py` need only pandas, and read the committed `etl/plan_prices.json`. The
three pulled files are ignored by git and hold no person: list ids and counts only.
`python3 tests/test_plan_model.py` holds the model's parts to hand-built cases,
`python3 tests/test_plan_view.py` the page's view to a hand-built launch,
`node tests/comms_plan.mjs` the two pulls to stand-ins for the APIs, and
`node tests/plan_pieces.mjs` the plan's table of pieces to the names the build gives them.

A timed launch gathering signups has the view too (`etl/tl_plan.py`, docs/PLAN_MODEL.md 6b):
its signups outside paid on a price list of their own, `etl/tl_plan_prices.json`, and paid
read from the spend still to come. `python3 etl/analysis/tl_plan_backtest.py --write` re-fits
that list (it needs the timed launches' feeds, the Notion plan read in full and the HubSpot
audiences) and prints the readings behind it; `python3 tests/test_tl_plan.py` holds the
view's own parts to hand-built cases.

## Signing in

The app is behind **Sign in with Google**, restricted to the company Workspace domain.
Create a "Web application" OAuth client in Google Cloud Console (consent screen type
**Internal** so only avantarte.com accounts can sign in), give it the redirect URI
`https://<your host>/auth/google/callback`, and set `GOOGLE_OAUTH_CLIENT_ID` and
`GOOGLE_OAUTH_CLIENT_SECRET` on Render. The login page shows "Continue with Google"; the
server verifies the ID token itself (signature, issuer, audience, expiry, nonce, verified
email, domain) and issues a 90-day session cookie that renews itself on activity. An
account in the domain that is not yet on the Permissions tab is added as a user on first
sign-in; set `GOOGLE_LOGIN_ALLOWLIST_ONLY=1` to refuse those instead. `PUBLIC_URL` pins
the redirect base when the host header cannot be trusted. `/healthz` says whether the
Google client is configured and, if not, which variable name is unset.

The Permissions tab (admins only) is the access list plus a role per person. The first
listed email in `LOGIN_USERS` (default `tom.lloyd@avantarte.com`) seeds the admin when the
user store is missing, so the tab can never be orphaned; `SESSION_SECRET` is REQUIRED for
sign-ins to survive deploys (check it exists under the service's Environment tab).

Without a Google client configured - local development, or a broken deployment - the
login page falls back to the old password form (`LOGIN_PASSWORD`, default accounts from
`LOGIN_USERS`) and the dormant magic-link flow (`RESEND_API_KEY`, `MAIL_FROM`). The
moment the two Google variables are set, those routes answer 404.

## The connector (MCP)

The dashboard's data for a Claude outside the dashboard. `POST /mcp` is a Model Context
Protocol server (`server/mcp/index.js`): a colleague in claude.ai or Claude Code adds it
as a connector and asks questions of the same data, without the repository and without a
key of their own. It reads, and it can change one thing: which of a limited edition's works
are ticked (`set_works`, below). It cannot change a target, a date, a price, a page or the data.

**What it offers.** Eight tools that read, and one that writes. `start_here` hands over the guide
(`docs/CONNECTOR_GUIDE.md`: which tool answers what, the BigQuery tables and columns, the
channel groups, how Untracked and Direct are read, worked queries, the traps); keep that
file true, it is the context a chat has. Five are the Agent's read-only tools, unchanged:
`list_releases`, `get_release`, `describe_table`, `query_table`, `read_docs`. Two reach
BigQuery: `bigquery_tables` (the tables the dashboard is built on and any table's
columns, by name, since the service account is granted tables and cannot list the
dataset) and `bigquery_sql` (one SELECT, through `query()` in `server/bigquery.js`). The
dashboard's Agent has the same two, through the same guard (`server/agent/bigquery.js`), and
reads sections 3 to 8 of the guide in its prompt, so a change there reaches both.

**The one write.** `set_works` ticks or unticks works of a limited edition release, as the
tick on the Target setting tab's works grid does: a work left out stays on the grid and counts
nothing. The owner asked for it on 25 November 2026, when six plinths Airtable files beside
Ai Weiwei's works had each been read as an edition of 300 to sell (a target of 3,092 where
1,292 was meant) and could be unticked only from the dashboard. It takes only works the
release already has, will not leave a release with none ticked, changes no other setting,
writes the save to the targets log as the connector's (`actor: "connector"`), and rebuilds
that one page. It is marked as a write, so a client asks its user before it runs. Whoever
holds the connector's token can use it, as with everything else on the connector; rotating
`MCP_TOKEN` removes it from everyone. `node tests/set_works.mjs` runs it end to end.

Through the connector `get_release` takes two more things the Agent's does not: `targets_from:
"plan"` reads a live draw launch as its page shows it on Plan (docs/PLAN_MODEL.md 6), and
`settings: true` adds the release's target settings as saved on the Target setting tab. Both
are read: a Claude working on the model can then rebuild a page as the dashboard built it,
without the settings being typed out again by hand (asked for by the owner, 25 November 2026).

**Switching it on.** Set `MCP_TOKEN` on Render to a long random string (24 characters at
least; `openssl rand -base64 32` makes one). Unset, or shorter, the route answers 404 and
the server is as it was. Set, every request must carry it, as `Authorization: Bearer
<token>` or `X-API-Key: <token>`. The route sits ahead of the session gate, because a
Claude has no browser session; the token opens `/mcp` and nothing else.

**Adding it in claude.ai**, once, by an Owner: Organisation settings > Connectors > Add >
Custom > Web. Give it a name, the URL `https://<the dashboard's host>/mcp`, set
Authentication to "No sign in", and under Request headers add `Authorization` with the
value `Bearer <token>`. Members then find it under Customize > Connectors and click
Connect. claude.ai edits a connector by removing it and adding it again, which is also
how the token is rotated: change `MCP_TOKEN` on Render, then re-add.

**Adding it in Claude Code:**

```
claude mcp add --transport http avant-arte-bi https://<the dashboard's host>/mcp --header "Authorization: Bearer <token>"
```

**One shared credential.** Everyone who uses the connector reads as the connector: the
log cannot say who asked, and access is all or nothing, removed by rotating the token.
Per-person sign-in would be an OAuth flow on the dashboard's Google sign-in; not built.

**Limits** (environment, all optional): `MCP_RATE_PER_MIN` requests a minute across
everyone (120); `MCP_SQL_MAX_GB` the most one query may scan (10; the funnel tables are
not partitioned, so a typical query scans 0.3 to 1 GB); `MCP_SQL_WAIT_S` how long one may
run (90); `MCP_SQL_CONCURRENCY` queries at once (3). A result is cut at 1,000 rows and
says so.

**Personal data.** The SQL tool reports counts, not people. A query that reads an address
or a column that names a person (name, phone, handle, date of birth, order note) is
refused before it runs; a result carrying one is refused when its header arrives;
`query()` refuses an address column or a cell shaped like one, and every cell is masked
for an address on the way out. These are fences against accidents, not a boundary: the
token reads whatever the service account reads. The log line names the tool, the rows,
the bytes scanned and the time, and never the question, the query, the result or the
token.

`node tests/mcp.mjs` runs the route on a local port with a stand-in for BigQuery.

## Target setting

Each release has a **Target setting** tab: launch inputs, economics, and the
target model. Targets are set from a **basket of comparable launches** (docs
§4a, contract in `docs/BENCHMARK_SPEC.md`): the basket's median is the
**benchmark** - what launches like this one reach - the edition size is the
**target**, and the gap between them is the **stretch**. The target is the
benchmark times one even uplift `K = edition_size / benchmark units`, applied
to every volume in every channel on every day, with conversion rates held at
the benchmark. The basket is picked on a page of its own behind the basket
pill (the nearest launches on a map of units sold against price, with the
near misses to tick in); a release is never in its own basket.

**A release selling two lines of work** (prints beside toy bricks on one
page; `docs/METHODOLOGY.md` 7b, `docs/LINES_PLAN.md`) is split on this tab:
a Line name typed on each work in the side panel takes a name per work, and
two names make two lines (a work with none typed goes to Other works; the
release code is the same across both lines, so the split is typed, not read
from Airtable). The tab then shows a card per line instead of one basket and
one stretch: the line's name, its own basket (picked on its size and
price), where its stretch comes from, and the Meta ad sets its paid actuals
are read from (the ones the spend feed lists under the ticked campaigns, or a
name typed exactly as Meta spells it). The Overview gets a **Line** switch
beside the Direct one: All, then each line. A line's page reads its own
draws, works and ad set; the sessions are the shared page's, and a note under
the tabs says what is the line's own. The paid budget and the stretch on the
outcome strip are the lines summed.

The older quartile levers (docs/DATA_MODEL.md §3) are gone from the page and,
since September 2026, from the build: a release that cannot be benchmarked
shows its actuals. Almost nothing on the tab is typed (docs/DATA_MODEL.md
§1.6): the products and their economics come from Airtable per work (edition,
target sell-through, price, profits per unit, the deal's revenue or profit
share, framing), with a cell to type over any figure Airtable does not hold
yet; the dates from the Notion log (the early-access email opens the private
room), then the funnel's clock, then Airtable; the marketing lead from the
Notion log, then Airtable. What the page asks is which Meta campaigns are the release's, which
channels are in plan - Running paid, the artist's own channels - and which
basket it is measured against (BENCHMARK_SPEC 4.3, 8).

Since 23 October 2026 the tab is the project page of the redesign (`web/src/TargetSetting.jsx`,
the timed launches' `TLTargets.jsx`, the shared pieces in `TargetsKit.jsx`): the title, then three
pills - the basket (how many launches, and `edited` once the suggestion has been; a basket has no
name, it is its launches; pressed, it opens the picker page), the channels in plan
(a multi-select menu: Running paid, the artist's own channels) and the stretch (even across
channels, all from paid, or Custom, which opens the coupled sliders) - then **Works** as a list,
one row a work with its target against its edition as a progress ring, its price, whether it
frames and, in amber, how many of its unit economics are missing; a row pressed puts the work's figures in the side panel (edition, sell-through, price, the
profits per unit, the shares, framing and its frame rows, in the release or not, Reset or Remove,
with every figure tagged by where it came from: Airtable, typed, the basket, a default). Under the
works, the **basket** as rows that link to each launch's page, and the **Dates** (private room,
announce, close; a lozenge names the date another feed has, "Funnel says 4 Sep", with Use beside
it). The side panel carries the outcome (target, benchmark, stretch, launch value), the conversion
rates, the paid plan (the Meta campaigns as a tick list with their spend and warnings, plus add by
name; the paid budget with its share of the value; the cost per unit; cannibalisation; the
campaign code only while no feed names one) and the team (the lead, the project manager, the
Slack channel). The page's ⋯ menu holds Send unit economics to the PM and Reset to Airtable's
figures. The strip under the header appears only when something is wrong (figures not durable,
an edition mismatch, high untracked traffic, the release-level figures still in force, a work's
unit economics incomplete: `economicsGaps` in `TargetsKit.jsx` names what a work in the release
lacks of the figures the paid ROI reads per unit - its edition or, on a timed launch, its units
target, the price, the artist's and Avant Arte's profit, a profit or revenue share, and the frame
profit when a frame is offered - and the strip names the work and the figures, or counts the
works when several, with Open to put the first in the side panel; it waits while release-level
figures are in force, since the works' figures carry nothing until those are dropped). The
figures recompute live in the browser via `shared/benchmarkModel.mjs` and `shared/economics.mjs`.
There is no artist posting tier (retired on 7 October 2026).

There is no Save button: every change **autosaves** (`POST /api/inputs/:id`, debounced) and a
toast says Saved with an Undo. The server answers at once; the Python ETL rebuilds the release behind the answer (`build.py --release <id>`, one page, not the catalogue, a first save included: the server removes the upcoming or actuals-only page the built one replaces) and the header shows a Rebuilding lozenge while the tab follows `GET /api/inputs/:id/build`, then reloads the page. A failed rebuild leaves the inputs saved and the lozenge turns red with a Retry; the page catches up on the next refresh. The single-release build reuses the parsed funnel frame and the untracked norm from the last build and prints a `timing:` line, which the refresh status shows.

## Timed launches

A timed launch (TL) sells for a fixed window - 24 or 48 hours, 7 days - after a
pre-window of signups, so its page has two states rather than one plan
(`docs/TL_SPEC.md`, agreed 1 October 2026): **signups** from the announce to the
open, watching signups against a signup target worked back from Airtable's units
target, and **window** from the sales open to the close, watching units sold against
that target by the hour; then **settling** for seven days and **closed**. The sidebar
row carries a `TL` badge and the state in words ("signups · opens in 11 d", "window
open · 31 h left"); the states' boundaries are worked back from Airtable's launch date
and window length (the open at Airtable's `launch_time`, else the feed's timestamp,
which runs an hour late in summer time and is corrected, else 14:00 Amsterdam time),
and every date can be typed over on the tab.

The pipeline is the LE one again with its own files: `server/bigquery.js` pulls the
two TL feeds under the same personal-data rule (every column named, never the address,
every cell scanned; the Shopify order id stays behind as it does for the LE feed),
`etl/aggregate_tl.py` turns them into counts per release, day, hour and channel
(`data/app/tl_daily.csv`, `tl_hourly.csv`, `tl_releases.csv`, rebuilt every refresh and
not committed), and `etl/tl.py`, called from `build.py`, matches the feed's releases to
Airtable's timed launches, works the dates and states out, cuts the **TL panel** of
completed launches (`data/app/tl_panel.csv`, 74 launches on 1 October 2026, with the
signup and sales pace curves in `tl_curves.json`), resolves the basket, sets the targets
and writes a page per launch (`data/app/derived/<id>_tl.json`, the `_tl` suffix since an
artist can have an LE and a TL of one name in a quarter). The page is the LE page: the same
cards in the shared layout, rendered off the LE-shaped blocks the build writes beside the TL
ones (`etl/tl.py le_blocks`: channels with daily series, funnel contributions, the waterfall,
the hero, paid pacing, sell-through rows and framing; the funnel's email stages read against
the TL email cohort, `email_cohort`, the panel's launches' pre-window sends), in signups by day before the window
opens and in units by hour inside it (`clock`), with `web/src/vocab.mjs` giving each card its
words; what differs is only what a timed launch has no equivalent for (the paid ROI read on what a
paid signup is assumed to be worth, `tl_paid_value`, with a cost view, budget pacing in place of the LE spend rules, a sell-through forecast by work before the window from the signups keyed to each work's product page and the basket's non-signup sales (`sell_forecast`, docs/TL_SPEC.md §4b, the signups-by-work pull `data/tl_signups_by_product.csv`), a pre-window signups card
once the window has opened, no draw, no Slack posts yet). `tests/test_tl_page.py` holds the
blocks to each other. A TL page runs on Airtable's
units target and the suggested basket before anyone saves. A record saved from that tab is typed TL
and is the TL build's alone: the LE build leaves TL-typed records out (`le_records`) and the index
carries one row per id (`one_row_per_id`), since on 5 October 2026 Bisa Butler's saved targets had
given her an LE page beside the TL page, two rows of one name in the sidebar. **Target setting** is the LE
tab's own components in TL words (`web/src/TLTargets.jsx`): the release and its dates (the
announce, the open in Amsterdam time, the window length, each with the other readings
beside it and one click to take one), the basket picked on the LE map over the TL panel
(`GET /api/tl/baskets/candidates`, the launches of the same window length first), the
channels in plan and the stretch sliders, the basket's channel table in signups and
sessions, the Airtable-style products grid with a units target per work in place of the
sell-through, and the assumptions (the signup → order rate, pieces per order, the paid
prices, cannibalisation). The header recomputes live from `shared/tlModel.mjs`, and
`POST /api/inputs/:id` accepts the TL fields. The TL basket rule is the LE rule's, shared
with the picker and read at the same clock (a closed launch at its own close);
`tests/test_tl_basket_parity.py` holds `etl/tl.py` and `shared/basketRule.mjs` to the same
members in the same order, as `tests/test_basket_parity.py` does for the LE baskets.

What the feed showed, and the model allows for: the sales start about a day before the
public open (the platform's early access, private-room orders), so the window state
begins with the first sales burst and the pace curve is measured from it; signups on
some launches carry no channel at all, so the paid cost per signup prices the untracked
ones in at the tracked paid share; a paid signup converts to an order at a fraction of
an email one, so the signup target's rate is the basket's rates by channel at its mix.
The window state reads the orders table: `server/bigquery.js` pulls, with the TL feeds,
every launch's order lines from three days before its launch date to sixteen after, by
hour, channel (the TL feed's purchase event, matched on the order id inside BigQuery) and
status (`data/tl_units_hourly.csv`), and the buyers of several pieces per launch
(`data/tl_buyers.csv`), aggregates only. Units in the window are the paid lines plus the
orders awaiting payment (drafts and pending), by pieces, from the sales open; the page
carries the hourly curve against the basket's pace, units by channel and by work against
each work's target, awaiting payment with its value, framing conversion against the basket
and Airtable's take-up, the multiples, cancelled and refunded apart, and the feed's
purchase events as the cross-check (it falls back to them where the orders table has no
lines for a launch yet). The refresh runs every `REFRESH_WINDOW_MINUTES` (default 30)
while a window is open or opens within the hour, hourly otherwise (`tests/refresh_interval.mjs`).
A completed launch can be replayed as it stood at any moment with
`python3 etl/tl.py --now=2026-06-30T20:00:00Z --write`, which is how the window state was
rehearsed on Gregory Crewdson's launch before Bisa Butler's opens. Slack posts for TLs and
a signup-led attribution of window sales are not built (spec §10).

## Posting sell-through to Slack

The sell-through card has a **Post to Slack** button. It sends the card as a Block Kit
message to the channel set for that release: the artist as the header; the works' shared
title and the campaign day on one line ("Brillo Box Collectable, day 20 of 27"); the table's
title; Slack's `table` block, one row per work with its paid units, all its units (paid,
drafts and the draw's forecast conversions, the asterisk's footnote; at close, the projection),
its target, how far along the target it is, its total units (the edition) and its sell-through
on them (capped at 100%, as the headline is), and its frame %
(frames per print on the same units as the all-units column: the paid prints and their frames,
the drafts and theirs, the draw's forecast conversions at the rate the entrants ask for; the
Framing card's headline; a dash for a work with no frame on offer; the column is left
out on a release without a framing option), and a bold **Total** row adding them up (the
frame % on the frames before rounding, so the Total is the card's own figure), the Work column
wrapping rather than cropping and the figures right-aligned (Slack's `data_table` block takes
no column settings and cut the names off); on a Today update, under the table at full size, the
close forecast marked `BETA` ("Projected sell-through at close: 24%, 1,449 of 6,100 units on
current results"): the figure the At close view's headline gives, words only until it has been
checked against real closes (5 October 2026), nothing on an At close update or once the campaign
is complete; under it, while a paid campaign is running and has a recommendation, one line on the
paid lever (6 October 2026). The forecast holds paid at its current daily spend, so the line
says what the card's recommendation would mean for the close, to one decimal and in units, as an
update rather than an instruction (the words agreed 8 October 2026): "This assumes paid stays at
€6,382 a day. There may be room to increase paid spend, in which case the forecast sell-through
rises to 19.4% (1,184 units)", or "There is no room to increase paid spend", or "We may have to
decrease paid spend to stay ROI-positive, in which case the forecast sell-through drops to 18.9%
(1,150 units)" ("stop" when the recommendation is nothing, "pause" on three days that bought no
entries). The reason is what bound the recommendation (`paid.budget.cap`, the Paid card's Capped
by chip): "to stay ROI-positive" ("to keep ROI above 1.2" on a release whose floor is not 1), "as
we are on course to sell out anyway" (where the line ends there, since the forecast does not
move) or, for a stop, "This assumes paid stops now, as we are on course to sell out without it.
Paid is at €875 a day" (the forecast already has paid stopped, the gap to the edition being
closed; a target that is part of the edition changes nothing, since paid runs to the sellout).
When paid has been switched off today (`paid.budget.offToday`: well into the day, the spend
feed's day so far carries spend on other campaigns and none on this one, 13 October 2026) the
figure is the last day paid ran and the line says so: "Paid is off today, after €1,288 a day
until yesterday. The forecast assumes it runs again at that rate." before the recommendation, or
for a stop "Paid is off today, after €1,288 a day until yesterday, and we are on course to sell
out without it"; the Paid card's Current row reads "off today" beside the figure. Then
"as it bought no entries
yesterday", "as it has bought no entries for three days", "as cumulative ROI is under 0.9", "as ROI
has been under target for three days"; the figure is the build's `paid.atRecommended`, the same projection
with paid at the recommended spend; then, in small type, the day the figures run to
(the page's as-of day, "so far" while that day is only partly in), the attribution when the
page has Direct on Spread, the totals (paid, awaiting payment, expected from the draw, at close the units still to come)
and the two framing readings behind the table's figure in plain sentences, and last the
footnote both asterisked columns point to: paid units, drafts and the forecast conversions
from draw entries. Every cell is plain text (`raw_text`), the Total row rich text in bold:
the two cell types Slack's table reads. Figures went out as `raw_number` cells for a while,
which Slack accepted and its phone app showed as blank rows under the header. A work's target
is the one typed for it on the Target setting tab when targets are set per product, else
the release's target split by edition share, the rule the card's references follow. The
message is composed on the server (`server/slack.js`) from the same snapshot the card
reads, by the card's own rules, at the horizon the page is on and with its Direct switch: on
Spread the button sends `directSpread` and the message is composed from the snapshot with
`variants.direct_spread` laid over it, as the cards are. The headline is the card's, on the
release's edition (the works' editions added up stand in only when it has none). It replaced a picture of
the card, which Slack fits to a fixed height whatever the file's size, then a table with
bars drawn in text, which wrapped on a phone, then a plain `table` block; the data table
was the one that read on a phone. The notification text is the headline alone.

The framing line gives the Framing card's two bars (docs 6.4): the frames bought with the
paid prints, with the count behind it, and the rate the entrants ask for on their
pre-authorised prints; the table's conversion sits between them, weighted by the units each
brings. Either alone where only one has anything to say. The plan's rate is not repeated in
the update, and a snapshot from before the framing block, or a release where no print has a
frame on offer, gets no line.

The button itself only ever reads Post to Slack, Posting, Done or Failed, so the card's head
never reflows; what happened is on its hover.

Setup, once:

1. Create a Slack app (api.slack.com/apps → Create New App → From scratch) in the
   workspace, add the bot scopes `chat:write` and `chat:write.public` under OAuth &
   Permissions, install it to the workspace, and copy the **Bot User OAuth Token**
   (`xoxb-…`) into `SLACK_BOT_TOKEN` on Render. The token lives only in the environment.
   `chat:write.public` lets the bot post in a public channel nobody invited it to; without
   it, invite the bot to each channel. An app installed before a scope was added needs
   the scope added and the app reinstalled.
2. For a private channel, invite the app to it (`/invite @<app name>`); a public channel
   needs nothing.
3. On the release's **Target setting** tab, type the channel name (without the `#`), or
   its ID, in **Slack channel** and press its own **Save**. It is stored in
   `data/slack.json` (`SLACK_STATE_PATH` on the disk), separately from the targets, so a
   release without targets can have a channel too. If `SLACK_STATE_PATH` points somewhere
   the service cannot write (an `EACCES` on `/var/data` means no disk is mounted there),
   the save still lands in `data/slack.json` and the field says so in amber: that copy
   resets on the next deploy, so mount the disk or unset the variable.

Slack's refusals come back on the button's hover in words (a channel name Slack cannot
find, the bot not invited to a private channel, the token revoked, a missing scope). The
address bar follows the sidebar (`?release=<id>`), so a release can be linked to directly.

### Confirming the unit economics

The Target setting tab's Works section has a **Send unit economics to PM** button. It posts the
unit economics, as saved and built, to the release's Slack channel, mentions the release's
project manager and asks them to check and confirm in thread, because the figures inform the
paid ROI model (profit per unit, net of cannibalisation, over the cost of a converting entry
and that party's share of the spend, docs 7). It is its own post, headed `Unit economics to
confirm · <artist>`, apart from the sell-through card's Post to Slack (the results update, headed
by the artist's name), which keeps its own button and message; the two share only the channel.
The message (`composeEconomicsBlocks`): a line saying the figures are all per unit, then per
work the price, the artist's and Avant Arte's group profit (before framing, as the works' rows
and Airtable carry it), the blended frame profit (the take-up times the profit per frame, Avant
Arte's alone) and the split, with an All works row carrying the release's figures per target unit
(a page with no sized works is one row); then the ask with the mentions, to check and confirm in
thread; last where the figures came from (Airtable, how many typed over), who sent it and a link
to the tab (`PUBLIC_URL`, else the request's host). The button is disabled while the tab has
unsaved edits, since the message carries the figures as saved.

The project manager comes from Airtable: the Pipeline table's **Project Manager** field (its
display name) and **PM Slack ID** formula (their Slack member ID), which `etl/pull_airtable.py`
pulls into `data/release_pricing.csv` as `project_manager` and `pm_slack_id` and the build
carries on the snapshot as `projectManager: {name, slackId}` (the commonest across the launch's
records). The mention uses the member ID as it is: no lookup, no extra Slack scope. The Project
manager field under Lead and Slack shows an `Airtable` tag while that stands, `no Slack ID` when
Airtable names someone whose PM Slack ID is empty, and whoever is typed there is mentioned instead
(`pm` on the release's entry in `data/slack.json`): a Slack member ID (profile menu, Copy member
ID), an @handle or an email. A typed email or handle is looked up when the button is pressed
(`users.lookupByEmail`, `users.list`), which needs the Slack app to carry the `users:read.email`
or `users:read` scope: add it under OAuth & Permissions, reinstall the app and replace
`SLACK_BOT_TOKEN`. Without the scope the button says so, and a member ID always works.
Besides the project manager, the people in `ECONOMICS_MENTIONS` are asked on every release
(member IDs, @handles or emails, comma-separated; the finance side's reviewer by default): each
is looked up when the button is pressed, and one who cannot be found is left out with a note in
the button's reply rather than holding the post back.
`POST /api/releases/:id/slack-economics` is the route (`{dryRun: true}` returns the message and
looks nobody up); the post is recorded on the entry as `lastEconomicsAt` and `lastEconomicsBy`,
apart from the sell-through posts.

### The pre-announcement check

Two days before a launch is announced, the service does two things by itself (`server/prelaunch.js`,
asked for on 21 December 2026). If the release has no Slack channel, it works one out and saves it,
as if typed on the Target setting tab. Then it posts what Airtable holds for the launch's deal to
that channel - per work the price, Avant Arte's and the artist's profit per unit, the profit share
and the revenue share, a blank reading "not filled in" - and asks the project manager to confirm in
thread or correct Airtable (`composeAirtableEconomicsBlocks`). It reads Airtable's own figures (the
works on `inputs.json`'s `sourced` block), not the page's, so a launch nobody has set up is covered.

- **When.** From two days before the announcement (the page's `windowStart`) to the announcement day,
  a due day on a weekend moving back to the Friday; only on weekdays inside `PRELAUNCH_HOURS`
  (default `9-17`, London). It looks every half hour. A launch whose announcement date is a stand-in
  (Airtable has none) is left alone.
- **The channel finder.** It lists the workspace's public channels (the Slack app needs the
  `channels:read` scope: add it, reinstall, replace `SLACK_BOT_TOKEN`), keeps those carrying the
  artist's name or the campaign code, and asks the model (`ANTHROPIC_API_KEY`, `PRELAUNCH_MODEL`,
  else the Agent's) which is the launch's, with each channel's topic, purpose, size and age. The
  model gives its best guess and says whether it is sure; any channel on that shortlist is taken
  (the owner, 21 December 2026: "it should make its best guess"). A channel ending `-pitch` or
  `-estate` is read as the artist's working channel. A channel shared with another company is
  never offered. Without the key, the guess is the shortest channel carrying the artist's whole name.
- **A guess is said.** When the model was not sure, the figures still go, and one line to
  `SLACK_ALERT_CHANNEL` says which channel they went to and why, so a wrong one is caught and
  changed on the tab.
- **When no channel has anything to do with the artist,** nothing is posted: one line goes to
  `SLACK_ALERT_CHANNEL` naming the launch. Set the channel on the tab and the figures follow on
  the next look.
- **Who is asked.** The project manager typed on the tab, else Airtable's PM Slack ID; with neither
  they are named without a mention and the alert channel is told.
- **Once only.** What was done is kept in `PRELAUNCH_STATE_PATH` (default `prelaunch.json` beside
  the Slack channels' document, so on the same disk), and a launch whose unit economics were
  already sent, by this or by the tab's button, is not sent again.
- `GET /api/prelaunch` lists the launches to come, the day each falls due and what has been done.
  `POST /api/prelaunch/run` (admins) runs it now: `{dryRun: true}` saves and posts nothing and
  returns what it would do, `{id}` takes one launch whether or not it is due.
  `PRELAUNCH_CHECK=off` switches the whole thing off. `node tests/prelaunch.mjs` is the check.

## Deploying on Render

The repo ships `render.yaml` - create a Blueprint service from the repo and Render will
`npm ci && npm run build` then `npm start`. The live branch is `main` (since 9 November 2026;
before that `claude/bi-dashboard-data-model-d6czue`): Render auto-deploys every push to it, and
every session pushes its work to `main` in the same step as to its own branch (CLAUDE.md,
Conventions), so the dashboard always runs the latest commit. The service's branch is set in
the Render dashboard under Settings -> Build & Deploy -> Branch. The paid-spend decision log
(`POST /api/decisions`) appends to `data/decisions.log.jsonl`; attach a persistent disk and
set `DECISIONS_PATH` if the log must survive deploys.

## What the dashboard shows

The app is laid out as Linear lays out a workspace (the redesign of 23 October 2026, from the
"BI dashboard: every screen" design canvas): a sidebar on the left, one page on the right.

**The sidebar** (`web/src/Sidebar.jsx`) carries the workspace menu top left (Methodology,
Permissions for admins, Sign out), a search button, Agent (the home page) and Releases (the
full list), then the releases in three groups - In flight, Upcoming and Recent - each row the release's type as a small tag in
its state colour (LE or TL, tinted green, amber or red; a grey outline without targets), the
artist's name, and on the right the days to launch: to the close of a draw, to the sale
opening on a timed launch ("Open" inside its window), darker within a week, and under Recent
the day it launched (`launchWords` in `rows.mjs`; 13 November 2026 - before, a row was a dot
and the name alone, and the type and the dates were only on the hover card). A section lists
its rows in the order of that count. Hovering a row shows a card with its state, its gap to
target and when it closes or opens. Cmd+K (Ctrl+K) opens a command bar over every release,
catalogue included (`CommandBar.jsx`). The groups come from `rows.mjs` off the index.

**The greys** are Linear's, measured off its light theme (15 November 2026): the sidebar and
the frame `#efefef` (`--bg`), a page `#f9f9f9` (`--panel`), and white (`--card`) only for what
is raised off the page - a card, a menu, the chat's box. Hovers, bands and rules drawn on a
page are a wash of black, so they read the same on the panel as on a card. The home page
fades from the panel's grey at its head to the frame's at its foot, as Linear's Agent page does.

**The home page** (`AgentHome.jsx`; 15 November 2026 - before, the app opened on the releases
list, which repeated the sidebar) is a chat with the Agent, laid out as Linear's Agent page:
one box in the middle, three examples under it (what needs attention, a chart, and the live
release furthest behind its target) and the last few chats under those; once a question is
asked the conversation runs down the page with the box at its foot. The header's name opens
the list of chats and New chat. A chat held on a release's Agent tab is listed here too, with
the artist beside it, and opens on that tab (`agentChat.js` holds every place's chat).

**Releases** (`Releases.jsx`), under Releases in the sidebar (`?view=releases`), lists every launch as Linear lists
issues: views All / In flight / Upcoming / Recent / Closed with their counts, LE and TL pills
to filter by type, and a header row over the columns - Launch, Type, Against target (a bar
to the target with a tick at 100%), Status (the gap to target, or the state in words), Lead
(an initial), Closes or opens.

**A release's page** (`ReleasePage.jsx`) has a header - the group as a crumb, the artist, the
work, the type badge, the Overview, Targets and Agent tabs (Set targets on a release without
targets), the freshness note and a **Display** menu that holds the settings that apply to
every release (Direct: Channel or Spread, default Spread, kept per browser). Under it one
quiet strip appears only when something is wrong (data older than the last full day, with a
Retry; a coverage gap; no targets yet; an announce date assumed; a line's basis) and can be
dismissed. Then the chips: the state with a progress ring (days left, Closed N days ago, the
TL state), the dates, the window length on a timed launch, the lead, Last 90 days on a
catalogue work, the horizon (Today or At close) on a live targeted release, and All lines on a
release selling two lines. The cards sit in a two-column grid (`Overview.jsx`), every chart
drawn by `charts.jsx` (line, column, bar, horizontal bar and waterfall charts with a hover
readout and a key under each; a line bends at its points where it used to turn a sharp corner
at each, half way to a full curve, the gentler of the two the owner was shown on 17 November
2026, and between two points never leaves the heights they span, so a running total never
dips and the hover dot still sits on the line: `chartLine.mjs`, `node tests/chart_line.mjs`),
each card with a figure, its unit and its deltas in the head
and its own options behind a ⋯ menu:

- **Unit trajectory** (Signup trajectory on a timed launch before its window): secured
  against the target curve and the benchmark curve, the projection dashed from today.
- **Units by channel**: a column per channel, the target in pale grey behind, the actual in
  indigo, the part above the target in lighter indigo, the benchmark a dotted tick; ⋯ swaps
  units for a share of target.
- **Gap to target**: a waterfall from the benchmark, up the stretch to the target line, then through organic traffic, organic
  conversion, paid spend and paid efficiency to the actual (or the projection), the target a
  dashed line; ⋯ swaps the drivers for the channels.
- **Paid ROI**: the ROI by day with the daily spend as faint bars behind, 3d / 1d (6h / 1h
  inside a timed launch's window) and AA / Artist switches in the head, the overall figure
  beside the headline.
- **Paid spend**: the spend to date "in total" against the budget's pace, the recommended
  daily budget as light bars after today, Capped by in the head.
- **Sell-through**: one table across the page, a row per work and the release last: paid, drafts, likely winners, total sold, the target to date and the gap to it, the target at close, the edition, sell-through, framing, and the forecast units and share at the close under the paid assumption a dropdown picks (recommended, today's spend held, none). Above the two bar cards it sums up
- **Sell-through by product**: a row per work, paid, drafts and the draw's forecast
  conversions on the edition (docs §6.3; the allocation rule and the Incomplete data stamp are
  as before); ⋯ holds Post to Slack.
- **Framing** (docs §6.4): the share of prints framed, buyers and entrants as bars with the
  basket's rate as a tick.
- **Email funnel**: open rate, click rate, release page to product page (when the release
  has more than one work) and product page to entry, each as its deviation from the basket.
- **Where the buyers are** on a release with geography, **Signups to outcome** and the
  **Sell-through** and **Framing forecast by work** on a timed launch (docs/TL_SPEC.md).
- **Funnel by channel**, beside it: sessions and conversion per channel against
  the plan; ⋯ swaps the table for the waterfall of units each added or cost.

An upcoming release shows what is known instead (Not live yet, the milestones, the works and
their edition and price, Set targets); a release without targets shows its actuals alone.

**The Agent**, the home page and the Agent tab of every release's page (`AgentHome.jsx`,
`AgentTab.jsx`; until 27 November 2026 a press floating bottom right of every page opened it
in a popup), answers questions
about the data: how a release is doing, what a figure means and how it is worked out, and
questions across launches that no card shows. It reads the release snapshots (with the
reader's Direct display, so its figures match the screen), the tables under `data/` (units
paid by day and channel, orders by product, spend, social posts, email sends, the LE and TL
panels, every launch day by day with the day of its campaign, the index), and the docs: `docs/AGENT_GUIDE.md` (how the dashboard is built, card by
card) and `docs/METHODOLOGY.md` are always in front of it, the rest it reads by section.
Below the channel it queries BigQuery itself (since 30 November 2026): the connector's two
tools, `bigquery_tables` and `bigquery_sql`, through the same guard
(`server/agent/bigquery.js`: one SELECT, no column that names a person, no address in a
result, counts not people), with the connector's guide to the event data, sections 3 to 8 of
`docs/CONNECTOR_GUIDE.md`, in its prompt. That is how it finds a partner, one email or post or
a referring site within a channel: the owner had asked it whether partners brought traffic to
a launch and it could not see past the channel. `AGENT_SQL=off` takes BigQuery away again;
`AGENT_SQL_MAX_GB` (default 10), `AGENT_SQL_WAIT_S` (60) and `AGENT_SQL_CONCURRENCY` (3) are
its limits, and its results are smaller than the connector's (100 rows by default, 500 at
most). The log line of a question adds the queries and the gigabytes they read.
It cannot change anything: its seven tools (`server/agent/tools.js`) and the two that reach
BigQuery only read, and a figure lives only in the chat.

**What an answer can carry.** The chat is a column for reading, about ninety characters a
line (680px, 15px text), as a chat with Claude reads; the owner asked for the narrower
measure and the fuller set of formats on 27 November 2026. An answer is Markdown, read into
blocks by `agentMarkdown.mjs` and drawn by `agentText.jsx` as React elements, never as HTML:
headings, lists inside lists, numbered and ticked lists, tables (figures to the right, a
cell that is only a status word as a coloured pill, a Total row stressed, a press to copy
it out), quotes, callouts, rules, code, and links that go only to the web
(`node tests/agent_markdown.mjs`). A figure is drawn from a spec the server has checked
(`server/agent/charts.js`): a line or stacked areas, columns side by side or stacked,
horizontal bars for a ranking, diverging bars for a gap, a dumbbell, a whole split into
parts (never a pie), a funnel, a waterfall, meters, a heat grid, a scatter, a row of
headline tiles, and a table whose columns can draw a bar, a signed change, a status pill or
a small trend line. They follow the dashboard's chart grammar and are built on its frame
(`AgentChart.jsx` the card and its table view, `agentFigures.jsx` the forms on axes,
`agentRows.jsx` the forms in rows with the tiles and tables, `agentFormat.mjs` the number
formats, the status words and the colour order). Up to eight series can share a chart, so
their colours start from the dashboard's indigo and orange and run on in an order chosen
with a palette validator, so neighbours stay apart for colour-blind readers; green, amber
and red are kept for status. No figure leans on colour alone: each has its key, a readout
on hover, and a press that shows it as a table of its numbers, which can be copied out
(`node tests/agent_figures.mjs`).

**The Agent tab** is the chat about one launch, laid out as the home page is: the box in the
middle of an empty page with three questions under it, then the conversation down the page
with the box at its foot. Each release has its own conversation and it is remembered: leaving
the tab, the page or the browser and coming back finds it where it was, and an answer keeps
streaming while the reader looks at another tab (the tab shows a dot until it lands). New
chat, in the header, starts another; the earlier ones stay in the header's list, under the
questions on an empty tab, and in the home page's list. All of it is kept in the reader's
browser and none on the server (`agentStore.mjs`: the last thirty chats across every release
and the home page, and which one each release's tab shows; `node tests/agent_store.mjs`). A
card that hands a question over (the Suggested actions card's Ask) opens the tab and asks it
there.

**Diagnose this release**, the press in the tab's box, asks with the diagnosis skill switched
on. A skill is a written method for one kind of question, a Markdown file under
`server/agent/skills/` that can be read and changed without touching the code
(`diagnose.md`). The server gathers the launch's diagnosis sheet (`server/agent/diagnose.js`)
and puts it in front of the model with the method: every stage of the funnel in order (told,
responded, visited, looked at a work, entered or signed up, bought, which work), each with
the launch's figure so far beside its plan by now, similar past launches by the same point of
their campaigns, and the same artist's earlier launches by the same point, read from the
launches' days (`funnel_daily`, docs/DATA_MODEL.md 6.1a) and cut at the same share of each
campaign; then the shortfall split in units between visits and conversion, channel by
channel. The diagnosis is illustrated: from the same evidence the server draws its figures
(`server/agent/figures.js`) before the model has written a word, with the sheet's exact
numbers: the headline tiles, every stage beside what was expected of it by now (its distance
as a bar, its first-pass reading as a pill), the launch beside the artist's earlier ones at
the same point, its pace day by day as a running total against them, the gap split in units,
and the channels, emails, works and ads for the stage they belong to. The model is told of
each by name and places the ones that make its point with a marker in the answer; one it does
not place is never shown, and it never has to copy a number into a table. The answer is a
finding with the headline, the stages and what they show, where it is going wrong with the
figures that show it, what was ruled out and what to check next. A typed "what is going
wrong here?" takes the same path: the model calls `diagnose_release`, which hands back the
sheet and its figures with the method. The sheet and the figures are arithmetic and reading
only, so `node tests/agent_skill.mjs` checks them, and the press's whole path against a
stand-in for the Claude API, with no key.

The server (`server/agent/`) runs the tool loop through the Claude API with the key in
`ANTHROPIC_API_KEY` and streams status lines, the answer and its figures back as server-sent
events. Optional: `AGENT_MODEL` and `AGENT_EFFORT` (default medium) to change the model or how
hard it thinks, `AGENT_HOURLY_LIMIT` (default 60 questions per person per hour). The docs and
the tool definitions sit behind a prompt-cache breakpoint, so the follow-up calls in one
question read them from the cache. Logs carry the release id, the steps, the tokens and the
time, never the questions or the answers. Without the key the Agent says it is not
configured. `node tests/agent_tools.mjs` checks the tools on the committed data;
`node tests/agent_bigquery.mjs` runs a question end to end through BigQuery's guard, with
stand-ins for the model and BigQuery. The log also names a skill when one was switched on
(`skill=diagnose`), and the queries and the gigabytes they read when there were any
(`sql=2 gb=2.84`).
Suggested actions are not on the page yet (behind a
`betaActions` flag until the agent that recommends them is designed).

**On a phone or a tablet.** The same pages at the width there is: up to 900px the sidebar is a
drawer behind the menu button, the cards run one under the other, the header keeps the name
and the tabs, and a tap on a plot brings up its readout.
