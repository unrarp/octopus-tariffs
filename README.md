# octopus-tariffs

How have Octopus Energy tariff prices moved over time, and would a fix or the
variable have been cheaper? <https://unrarp.github.io/octopus-tariffs/> charts
the unit rates and standing charges of Octopus's fixed and Flexible tariffs
against the Ofgem price cap, in every region, and costs any tariffs you pick
from a date of your choosing at your own usage.

A Claude Code routine collects daily and commits the result here; GitHub Pages
serves `docs/`.

## What the site shows

- **Rates** (default): stepped lines of electricity and gas unit rates per
  family, with the standing charges in shorter charts under them; the Ofgem
  price cap is a line to switch on.
- **Annual cost**: estimated £ per year or month at your usage, dual fuel or
  electricity only.
- **Your tariff** ("I'm on", since a date): a thick "You" line on every chart at
  the rates it charges you over its fixed term.
- **Chips** are the legend: each toggles its line on every chart, yours
  included, and hovering one emphasises its line. The price cap and any family
  with nothing on sale today start switched off and sit last; Flexible tracks
  the cap to within its standing charge, and a family switches back on by
  itself the day it returns to sale. With a tariff of yours each
  chip reads its £/yr difference from it. A fixed tariff of yours also draws
  the rate it started on as a thin line over the days before its term. Each y
  axis starts at zero.
  Tooltips name the version on sale that day, with units, and hovering a day on
  one rates panel shows that day on all four.
- **Layout**: light or dark follows the OS until the theme button picks the
  other, remembered in the browser. A phone folds the inputs behind a one-line
  summary and the legend entries that start off behind a count. Text,
  headings and charts are set in Public Sans, vendored under
  `docs/vendor/fonts/` with its Open Font License.
- **Compare tariffs**: a running-cost chart of the tariffs you pick (to start
  with: yours, Flexible and each fixed family's version on sale today), from a
  date: solid to today at the rates each would have charged, then dashed for
  the next 12 months as if today's rates stayed the same. A fixed tariff rolls
  on to Flexible at its term end. "vs yours", the opening view, draws the difference
  from your tariff (else Flexible); "£ paid" draws each running total; "if I switch" starts
  each line at your exit fee on a switch date and adds what that tariff would
  cost against staying put, so it pays back where it crosses £0. Under the
  chart, a row per pick keys its line and gives its total so far and over the
  next 12 months, or its payback day; the row's × removes it.
  When the next price cap is already published, a line says what it does to a
  year at your usage, since the dashed lines hold today's rates.
- Definitions live in the (i) dialog, linked from each term; there are no
  inline hints.
- A region select (remembered, else geolocated, else London) and a window
  control (6 months, 1 year, 2 years, all).

## How the data is made

```
families.json ─► src/collect.js ─► data/products/<code>.json          product detail
                                   data/rates/<tariffCode>/<rel>.csv  one CSV per rate endpoint, append-only
products + rates + families.json + cap.json + src/vat.js
        ─► src/build.js ─► docs/data/** + docs/index.html (+ hashed assets)
        ─► src/validate.js   shape and invariants
```

- **Collect** reads Octopus's public API (no auth) for every `OCTOPUS_ENERGY`
  product whose code matches `log.match` in `families.json`, and stores each
  product's detail and the full history of each rate endpoint it lists, for
  every region. Fixed products are collected too: a fixed rate can still step
  when a levy or VAT change passes through. A run refetches the detail of
  every product on sale or in term, and its rate histories only when that
  detail changed: the detail carries today's rates for every region, so an
  unchanged one means no row took effect. `data/` and `docs/` (except
  `docs/vendor/`) are machine-written; never edit them by hand.
- **Build** derives everything else: family membership, sale windows, daily
  series, the comparison data. Nothing derived is stored in `data/`. The
  series JSON in `docs/data/` holds one run per change of rate or version, not
  a row per day: the routine commits it daily, and a row per day made the
  repo grow by megabytes a day. `src/site/lib/runs.js` owns the format; the CSVs
  still have a row per day, which adds about 0.15 MB a day.
- **Inc VAT is derived, not copied.** The API prices a rate row that is still
  open at today's VAT rather than the period's, so the build takes
  `value_exc_vat` and applies the schedule in `src/vat.js`. Validation checks
  the result against the API's figure on closed rows inside one VAT period, so
  a VAT change missing from the schedule fails loudly.
- **The price cap** comes from `cap.json`, kept by hand because Ofgem
  publishes no machine-readable feed. Each quarter, when Ofgem announces the
  next cap, add one row per region (`from`, `to`, `region`, `electricity` and
  `gas` `unit`/`standing` exc VAT, `typicalBill`, `source`). Until a period is
  entered the cap line stops at the last one and validation warns. Validation
  also fails a rate of zero or below, and warns when a period starts far from
  Flexible's rate that day, the sign of a mistyped row.
- **Comparisons start 2023-07-01.** The Energy Price Guarantee is not modelled,
  so earlier dates are not offered.
- **Rate limit.** The API sits behind CloudFront, which answers HTTP 429 after
  roughly 1,500 requests in three minutes at 8 in flight. `src/net.js` spaces
  request starts 250 ms apart (about 4 a second) and waits out a 429 with
  1, 2, 5, 5 and 10 minute backoffs. A full backfill takes over an hour; a
  daily refresh under a minute on a quiet day, a few minutes when a product's
  rates changed.

## Adding a tariff family

1. Add an entry to `families.json` (`id`, `label`, `kind`, `match`, `series`,
   `fuels`) and put its `match` pattern in `log.match`, verbatim. A code may
   match one family only, and a variant sold beside the standard product
   (Low Standing Charge, half-hourly) needs its own family or none: inside the
   standard family it replaces that family's line while both are on sale. A
   new family also needs a colour slot in `PALETTE` (`src/site/app.js`). The
   broad `^OE-FIX-12M-` and `^OE-FIX-18M-` entries stay in `log.match` so such
   variants are still collected and can become families later with their
   history.
2. Run `npm run collect`; it backfills the new family's whole history. Then
   `npm run build && npm run check`, and commit `families.json`, `data/` and
   `docs/` together.

A family whose rates have a new shape needs a series module under
`src/series/` too. Time-of-use families (Go, Cosy, Intelligent Go) also need a
compact store first: their windowed rows repeat daily, so a one-row-per-window
CSV runs to about 80-530 KB per endpoint.

## Routine

Every day at 06:00 UTC (`0 6 * * *`) a Claude Code routine runs
`node src/routine.js` in a fresh clone of `master`. Its saved prompt only
points to [`ROUTINE.md`](ROUTINE.md), so behaviour changes are commits. The
script collects, builds, runs `npm run check:core`, and if anything under
`data/` or `docs/` differs commits both and pushes `HEAD:master`. A
non-fast-forward push fails the run and the next run redoes it. Every
successful run, including an unchanged one, pings `$HEALTHCHECK_URL`; any error
pings `$HEALTHCHECK_URL/fail`. The routine's cloud environment sets
`HEALTHCHECK_URL` (a routine cannot carry variables) and allows
`api.octopus.energy` and `hc-ping.com` on its network; the session runs the
script as one command that is killed after 40 minutes.

`node src/routine.js --probe` pings `$HEALTHCHECK_URL/start` (it fails when the
URL is unset), makes one API request, commits a `.routine-probe` timestamp to
`master` and pings the healthcheck. It is run once before the
first real run to prove the push and both hosts.

## Developing

```sh
npm ci
git config core.hooksPath hooks   # runs `npm run check` before every push
```

Zero runtime dependencies, plain ESM, Node >= 22; Playwright and Biome are the
only devDependencies.

| script | runs |
|---|---|
| `npm test` | `node --test 'test/**/*.test.js'` |
| `npm run check:syntax` | `node --check` over `src/` and `scripts/` |
| `npm run check:data` | `node src/validate.js` |
| `npm run check:lint` | `biome check` |
| `npm run check:browser` | Playwright smoke test (local only) |
| `npm run check:core` | test + syntax + data: what the routine runs before a commit |
| `npm run check` | everything: what `hooks/pre-push` runs |

To preview, serve a directory whose `octopus-tariffs/` entry points at `docs/`
with any static server, and open `/octopus-tariffs/`; the site uses relative
URLs and expects that prefix.
