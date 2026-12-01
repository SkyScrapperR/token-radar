# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/SkyScrapperR/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/SkyScrapperR/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for make.fun's [Build the best token launch radar](https://make.fun/bounty/token-radar-01) bounty. It reads the sealed DefiLlama snapshot, keeps every protocol that records no token and is not a wrapped, staked, bridged or exchange product (198 of 758, the 40-protocol watchlist included), ranks them by an implied launch value, and writes a costed farm plan for each one. The static dashboard rebuilds the same board in the browser and checks it against `board.json`.

![Board](screenshots/1-board.png)

## The model

`implied value = TVL × peer multiple × momentum × track record × family`, all from the snapshot's own fields:

- **Peer multiple**: market cap ÷ TVL of the 119 protocols whose token has a market cap on record, by category, shrunk toward the market-wide median (0.246×).
- **Momentum**: 1 + 0.75 × the 7-day TVL change, capped at ±20%.
- **Track record**: 0.70 on day 0 rising to 1.00 after two years listed with no token.
- **Family**: 0.5 when a same-brand protocol records a token, or when DefiLlama files the protocol under a parent.

Implied values and farm costs are estimates, not prices or a forecast that any token will launch. The method view in the dashboard prints every category multiple.

## Run it

```sh
node main.ts --input path/to/snapshot.json --output out
```

Node 22.18 or later, no install. Open `out/dashboard/index.html` in a browser; it works with no network.

| Path | What it is |
| --- | --- |
| `main.ts` | Grader entrypoint: snapshot in, `board.json`, `data.js`, dashboard, screenshots and `dossier.json` out |
| `dashboard/model.js` | The value model and farm planner, shared by `main.ts` and the page |
| `dashboard/app.js`, `app.css`, `index.html` | The board, detail, token-on-record, set-aside and method views |
| `vendor/makefun-board.ts` | make.fun's dossier library, unmodified |

---

<sub>Entered on [make.fun](https://make.fun/?ref=edq55gj8&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
