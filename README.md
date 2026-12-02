# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/SkyScrapperR/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/SkyScrapperR/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's [Build the best token launch radar](https://make.fun/bounty/token-radar-01) bounty. From the sealed DefiLlama snapshot it ranks the 181 protocols that record no token and pass both the house's product rule and the radar's own (the 40-protocol watchlist included) by **implied value = value if it launches × launch odds**, shows a P25–P75 range for each, and checks whether farming it pays at a stated ticket. The static dashboard refits everything in the browser and compares it with `board.json`.

![Board](screenshots/1-board.png)

## Who is on the board

- The house's product rule, applied at every TVL, sets aside 144 tokenless records: a wrapped, staked, bridged or exchange product rides a token that already trades.
- The radar's own rules set aside 17 more, each from the snapshot's fields and never by a list of names; the Set aside tab lists them first, marked radar, each with its reason:
  - the brand already records a traded token (6: GMX Solana, Solv Strategies, Manta CeDeFi, Kava Mint, Flying Tulip ftUSD, MetalX Swap), so its launch would not be new. The test is a match on the name's first word, read from the snapshot as a sign and not as proof: Kava Mint is set aside because Kava Lend records HARD, and each reason on the Set aside tab names the record it matched;
  - the name holds a traded ticker behind a receipt prefix (1: Valantis stHYPE Restaking, whose HYPE trades);
  - the team is already ranked through another listing on a chain they share (10, among them Exponent ×3, Stellar ×3, Figure, Theo, Loopscale, Felix, UltraYield and Plasma): one launch, ranked once, under its highest-valued listing. Two listings with no chain in common stay apart (Katana DEX on Ronin and Katana Pre-Launch on Ethereum, Project 0 and Project X).
- A watchlist protocol is never set aside: Mezo Earn, whose brand records MEZO, stays on the board with that flag.

## The model (fitted on the snapshot, tested before it is kept)

- **Value if it launches:** log(market cap ÷ TVL), fitted by least squares on the 92 traded tokens that pass the product rule. Every subset of the five candidate terms is scored on two held-out misses (each token left out, and the newer half priced from the older); the kept set has the lowest mean of the two among the sets a random-noise control cannot improve on both, so the choice does not depend on the order terms are tried.
  - Kept: size (cap ∝ TVL^0.39), years listed and chain reach. Rejected: category effect and 7-day growth.
  - Typical miss by time (fitted on the older half, the newer priced): ×2.05 with the terms picked on all the data, ×2.12 with the terms picked blind on the older half alone, against ×3.67 for a flat cap/TVL multiple on the same split. The board's first KPI shows the blind figure.
  - The P25–P75 and P10–P90 ranges come from the held-out misses; newer tokens landed inside them 57% and 74% of the time.
  - 200 seeded bootstrap refits of both halves give each coefficient a standard error (size ±0.12) and each row a P10–P90 rank range; each draw refits the odds with its own category rates too, so the ranges carry the odds' uncertainty as well as the value's (median width 45 places; #1 Bittensor dTAO 1–4). Only the top group's order is firm; past it, read ranks as bands.
  - A random-noise control is tried against every subset, in both models: a set that noise improves on both tests is not eligible. In the odds this rules out adding chain reach, whose average is a hair lower but whose noise twin beats it on both; the method page marks that row "noise beats it".
  - Each detail view re-runs the same fit on an edited record (TVL −30%, 7-day growth +20 points, six more months with no token, one more chain) to show what moves the value and the verdict; it prices through the same rounded path as the board, so its "As it is" row prints the board's own figures.
- **Launch odds:** the peers' record of recording a token, fitted on years listed; the other terms are chosen the same way, on the 5-fold and by-time Brier scores:
  - kept: size, category and 7-day growth, with the terms picked on all the data: Brier 0.199 5-fold against 0.251 for the base rate on the same folds, and 0.229 by time against 0.352 on the same split;
  - category enters as its token rate among the training rows only, shrunk toward the base rate, so no held-out test sees its own answer. Risk curators rarely tokenize, so their odds fall to about 40%;
  - the category shrinkage (8, the value model's, not tuned) matters little: at 16 or 32 the odds also keep chain reach and score slightly better by time (0.225, 0.224), the top 10 stay and 2 verdicts change; at 2 or 4 category drops out, 9 of the top 10 stay and 47 verdicts move across the FARM and MARGINAL lines;
  - 7-day growth carries a weight of −4.2 ± 1.5 log-odds: a pool growing fast this week is less likely to have a token yet;
  - a parent on record (18 rows), a name taken from the protocol's own chain (8 rows, chains themselves excepted, such as a DEX named after its L1, whose rewards may come in that chain's token) or, on the watchlist, a brand token is flagged, not priced;
  - a calibration table compares the held-out odds with what the peers record (by fifth: 12/14%, 33/39%, 52/50%, 68/66%, 85/81%).
- **Nested check of the selection itself** (terms picked on the older half alone, then scored on the newer half they never saw), computed by `dashboard/model.js` and tabled on the method page:
  - the value picks size and chain reach and misses newer tokens by ×2.12, against ×3.67 for a flat multiple on the same split: its terms hold up out of sample;
  - the odds pick size, 7-day growth and chain reach and score a Brier of 0.231 on the newer half, against 0.236 for years listed alone and 0.352 for the older half's base rate (all three on the same split). Years listed is well confirmed. The 0.005 gain of the extra terms is about one paired standard error over the 192 newer protocols (a one-off check, not on the page), so it may be noise: read it as no worse, not as proof. The board's odds KPI shows the blind 0.231 against the base rate;
  - years listed in the value and category in the odds are kept on all the data but not picked blind, so the method page lists them as unconfirmed.
- **Farm verdict:** modelled drop = implied value × drop share × ticket ÷ (pool + ticket), minus gas by chain plus about $2 of exchange withdrawal fee (shown as "Gas + fees") and, for idle deposits, a 4% T-bill.
  - The pool is TVL carried one more week at its 7-day pace (within ±30%): a fast-growing pool dilutes your slice. So 7-day growth counts twice, through the odds (fitted) and through the pool (mechanical); as a price term it failed the held-out tests, and each detail waterfall shows it at ×1.00 with that reason.
  - The ticket is sized to the pool: 0.02% of TVL, kept within $5,000–$50,000, so a $2B vault is farmed with a slice that can matter and a $5M pool still gets a usable one. At that size and a 5% share: 27 FARM, 123 MARGINAL, 31 SKIP, each with its reason and the smallest ticket that pays. Fixed $1,000, $5,000 and $25,000 tickets are one click away.
  - A simulated $100K book on the board spreads the budget over the FARM verdicts on screen, best net per dollar first, and follows the filters: over all rows, 15 farms come to a modelled +$2,198 for 66 hands-on hours. It is the farm model's arithmetic under the stated ticket, drop share and costs, not a result anyone has earned.
  - The FARM count follows the stated bars more than the data: an hourly bar of $15, $25 or $40 gives 56, 27 or 3 FARM; a pool ticket of 0.01%, 0.02% or 0.05% of TVL gives 12, 27 or 59; the stop rule at the 2.5th, 5th or 10th percentile gives 28, 27 or 24. Change them in `MODEL` and the page re-plans.
  - The method page tabulates the verdicts at every ticket size (pool-sized 27 FARM, $1,000 none, $5,000 11, $25,000 104), so the ticket assumption is in plain view.
  - A protocol whose last week already broke the stop rule is never FARM (3 are held back), since the plan would exit on day one.
  - Every board row says how to farm it (vault deposit, LP + swaps, KYC + subscribe…), for how many weeks and how many hands-on hours; FARM rows are marked at the edge.
  - Each plan has 10 or 11 tagged steps with cost and time, from a fresh wallet and a re-check that the protocol still records no token, to the exit, the tax ledger and the budget.
  - Plans are dated from the snapshot (weekly from 2026-11-16).
  - The stop rule is the board's own 5th-percentile weekly TVL change (−16.2%).
  - The board's first screen states which terms survived the tests for the value and for the odds, and each plan's verify step names the protocol's DefiLlama page (defillama.com/protocol/<slug>, as text).
  - The top of `dashboard/app.js` is a short reading guide: which function covers coverage and rank, the value, the odds, the term tests and the farm plans.
  - Each KPI and card names the function that computes it (`selectValueModel()`, `oddsModel()`, `bestSubset()`, `fitValue()`, `farmPlan()`, `priceOf()`), so a figure on screen can be checked against the source.
  - The wording lives in `lib/playbook.json`; every number comes from `dashboard/model.js`, and `main.ts` refuses to write a board whose pool tickets leave their band or that shows a FARM past the stop rule.

Every figure is an estimate from one snapshot, not a price or a forecast that a token will launch.

## Run it

```sh
node main.ts --input path/to/snapshot.json --output out
```

Node 22.18 or later, no install. Open `out/dashboard/index.html`; it works with no network.

| Path | What it is |
| --- | --- |
| `main.ts` | Grader entrypoint: snapshot in, `board.json`, `data.js`, dashboard, screenshots and `dossier.json` out, after checking every gate rule |
| `dashboard/model.js` | The fits, the odds and the farm planner, shared by `main.ts` and the page |
| `dashboard/app.js`, `style.css`, `index.html` | The board, detail, token-on-record, set-aside and method views |
| `lib/playbook.json` | Every sentence the page and the plans print (plan wording per product kind and chain, verdict reasons, method prose) and the non-EVM chain list, passed to the page in `data.js` |
| `vendor/makefun-board.ts` | make.fun's dossier library, unmodified |

---

<sub>Entered on [make.fun](https://make.fun/?ref=edq55gj8&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
