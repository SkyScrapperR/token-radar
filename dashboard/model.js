// Token Launch Radar: the value model and the farm planner, in one plain script.
// main.ts requires this file to write board.json, and index.html loads it to rebuild every row in the
// browser from the same sealed snapshot, so the board, the detail view and board.json cannot disagree.
// No protocol is scored by name (the only names below are the house rule's exchange prefixes):
// every number comes from the snapshot's own fields.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RadarModel = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** The model's constants: the page prints them in the method panel. */
  const MODEL = {
    version: 'peer-multiple v1',
    ratio_floor: 0.02, // one traded peer's market cap / TVL is clamped to 0.02..8 before it counts
    ratio_cap: 8,
    shrink_peers: 4, // a category is pulled toward the market-wide median as if it had 4 more peers there
    growth_cap_pct: 20, // the 7-day TVL change counts within -20%..+20% ...
    growth_weight: 0.75, // ... at three-quarter weight: a momentum factor of x0.85..x1.15
    track_floor: 0.7, // TVL held with no token: x0.70 on day 0, rising to x1.00 ...
    track_full_days: 730, // ... after two years on record
    family_factor: 0.5, // half credit when a same-brand protocol records a token, or a parent is on record
  };

  // The house's watchlist rule for wrapped, staked and bridged products, applied here at every TVL.
  const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
  const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
  const WRAPPED = /\b(wrapped|staked|staking)\b/i;
  const EXCHANGE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/;

  const DAY_MS = 86400000;
  const round4 = (x) => Math.round(x * 1e4) / 1e4;
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const bySlug = (a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

  function median(xs) {
    const a = [...xs].sort((x, y) => x - y);
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  /** Whole days from listed_at to the snapshot date, or null when DefiLlama gives no date. */
  function ageDays(asOf, listedAt) {
    if (!listedAt) return null;
    const d = Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${listedAt}T00:00:00Z`)) / DAY_MS);
    return Number.isFinite(d) ? Math.max(0, d) : null;
  }

  const recordsToken = (p) => p.gecko_id !== null || p.symbol !== null;
  /** A name's first word: "Acme Lend" and "Acme Vaults" share the brand "acme". */
  const brandOf = (name) => name.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/)[0];

  /** Why a pre-token record is a product of something that already trades, or null. */
  function setAsideReason(p) {
    if (PRODUCT_CATEGORIES.has(p.category)) return `${p.category} category`;
    if (VERSIONED.test(p.name)) return 'Versioned name (a release of another protocol)';
    if (WRAPPED.test(p.name)) return 'Wrapped or staked product';
    if (EXCHANGE.test(p.name)) return 'Exchange-branded product';
    return null;
  }

  /**
   * Market cap per dollar of TVL, by category, from the snapshot's protocols whose token trades.
   * Each category's median (in log space) is shrunk toward the market-wide median, so a category
   * with one traded peer barely moves off the market and a category with fifteen mostly speaks for itself.
   */
  function peerMultiples(protocols, model) {
    const peers = protocols.filter((p) => recordsToken(p) && p.mcap_usd > 0 && p.category !== 'CEX');
    const logRatio = (p) => Math.log(clamp(p.mcap_usd / p.tvl_usd, model.ratio_floor, model.ratio_cap));
    const market = median(peers.map(logRatio));
    const groups = new Map();
    for (const p of peers) {
      const key = p.category ?? 'Uncategorised';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    }
    const categories = {};
    for (const [category, list] of groups) {
      const n = list.length;
      const own = median(list.map(logRatio));
      categories[category] = {
        n,
        own: round4(Math.exp(own)),
        multiple: round4(Math.exp((n * own + model.shrink_peers * market) / (n + model.shrink_peers))),
        peers: list
          .sort((a, b) => b.mcap_usd - a.mcap_usd || bySlug(a, b))
          .map((p) => ({ slug: p.slug, name: p.name, symbol: p.symbol, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd })),
      };
    }
    return { market: { n: peers.length, multiple: round4(Math.exp(market)) }, categories };
  }

  /** Where a protocol sits in its tokenless life, for the farm plan and the filter. */
  function launchWindow(age) {
    if (age === null) return 'Undated';
    if (age < 180) return 'Fresh';
    if (age < 545) return 'Maturing';
    return 'Overdue';
  }

  /** The implied value of one pre-token protocol: TVL x peer multiple x momentum x track record x family. */
  function impliedValue(p, ctx) {
    const m = ctx.model;
    const peer = ctx.multiples.categories[p.category] ?? { n: 0, multiple: ctx.multiples.market.multiple };
    const age = ageDays(ctx.asOf, p.listed_at);
    const growth = p.change_7d === null ? 0 : clamp(p.change_7d, -m.growth_cap_pct, m.growth_cap_pct);
    const momentum = round4(1 + (growth / 100) * m.growth_weight);
    const ageUsed = age ?? ctx.medianAge;
    const track = round4(m.track_floor + ((1 - m.track_floor) * Math.min(ageUsed, m.track_full_days)) / m.track_full_days);
    const family = ctx.familyTokens.get(brandOf(p.name)) ?? null;
    // At or above the floor, pre-token and clear of every name and category rule, yet off the watchlist:
    // the one rule left is DefiLlama's parentProtocol, so this is a product filed under a parent.
    const parent = !ctx.watch.has(p.slug) && p.tvl_usd >= ctx.floor;
    const familyFactor = family || parent ? m.family_factor : 1;
    const implied = Math.max(1, Math.round(p.tvl_usd * peer.multiple * momentum * track * familyFactor));
    return { implied, multiple: peer.multiple, peerCount: peer.n, momentum, track, familyFactor, family, parent, age, ageAssumed: age === null };
  }

  // ---------------------------------------------------------------- farm plans

  /** Gas per transaction by chain, in dollars: rough estimates, printed as estimates. */
  const gasPerTx = (chain) => (chain === 'Ethereum' ? 3 : chain === 'Bitcoin' ? 2 : chain === 'Tron' ? 1 : 0.05);
  const HOLD_DAYS = { Fresh: 90, Maturing: 60, Overdue: 45, Undated: 60 };

  const usd = (x) => `$${Math.round(x).toLocaleString('en-US')}`;
  const own = (n) => (/s$/i.test(n) ? `${n}'` : `${n}'s`);
  const gasText = (x) => (x < 1 ? `$${x.toFixed(2)}` : usd(x));

  /** What a category's farmer does, per kind of product. C is the capital in dollars. */
  const KIND_OF = {
    'Risk Curators': 'vault', 'Onchain Capital Allocator': 'vault', 'Yield Aggregator': 'vault', Yield: 'vault',
    'Liquidity Manager': 'vault', Farm: 'vault', 'Leveraged Farming': 'vault', 'Options Vault': 'vault',
    Indexes: 'vault', 'Governance Incentives': 'vault',
    Lending: 'lend', 'Uncollateralized Lending': 'lend', 'CDP Manager': 'lend',
    CDP: 'cdp', 'Anchor BTC': 'cdp', 'Decentralized BTC': 'cdp',
    'Basis Trading': 'mint', 'Stablecoin Wrapper': 'mint', 'Dual-Token Stablecoin': 'mint', CeDeFi: 'mint',
    RWA: 'rwa', Dexs: 'dex',
    Derivatives: 'perp', 'Interest Rate Derivatives': 'perp', 'OTC Marketplace': 'perp',
    'Prediction Market': 'predict', Chain: 'chain',
    'Staking Pool': 'stake', Restaking: 'stake', 'Collateral Markets': 'stake',
    Insurance: 'cover', Payments: 'pay', 'Crypto Card Issuer': 'pay', 'Cross Chain Bridge': 'bridge',
  };

  const PLAYBOOK = {
    vault: {
      asset: 'USDC', coreTx: 2, weeklyTx: 1, weeklyMin: 10,
      core: (n, c, C) => `Deposit ${usd(C)} of USDC into the largest USDC vault ${n} runs on ${c} (sort its vault list by deposits) and keep the vault shares in this wallet.`,
      fee: 'vault fees come out of yield, so read the fee line first',
      weekly: (n) => `Once a week, open your ${n} vault position, claim or compound any rewards it shows and check that the share price has not dropped.`,
    },
    lend: {
      asset: 'USDC', coreTx: 3, weeklyTx: 1, weeklyMin: 10,
      core: (n, c, C) => `Supply ${usd(C)} of USDC to ${n} on ${c}, then borrow 25% of it (${usd(C / 4)}) in another stablecoin, keeping the health factor above 2; lenders and borrowers are often rewarded separately.`,
      fee: 'plus interest at the posted borrow rate on the borrowed quarter',
      weekly: (n) => `Once a week, repay part of the ${n} loan and borrow it again, or add $25 of supply, so the account shows steady use; recheck the health factor each time.`,
    },
    cdp: {
      asset: 'collateral', coreTx: 3, weeklyTx: 1, weeklyMin: 10,
      core: (n, c, C) => `Open a ${n} vault on ${c} with ${usd(C)} of collateral it accepts and mint its stablecoin at no more than 40% of the collateral value (a collateral ratio of 250% or higher).`,
      fee: 'plus the stability fee on what you mint',
      weekly: (n) => `Once a week, check the ${n} collateral ratio, add collateral if it nears 200%, and put the minted stablecoin into ${own(n)} own savings or pool option if it has one.`,
    },
    mint: {
      asset: 'USDC', coreTx: 3, weeklyTx: 1, weeklyMin: 10,
      core: (n, c, C) => `Mint ${usd(C)} of ${own(n)} yield-bearing dollar token on ${c} from USDC, then stake it in ${own(n)} own staking or savings contract if one is offered.`,
      fee: 'plus the mint and redeem fee shown in the app',
      weekly: (n) => `Once a week, confirm the ${n} token still redeems or trades near $1, and claim or restake any rewards the app shows.`,
    },
    rwa: {
      asset: 'USDC', coreTx: 2, weeklyTx: 0, weeklyMin: 5, coreTime: '1 to 3 days for onboarding, then 15 minutes',
      core: (n, c, C) => `Complete ${own(n)} investor onboarding (identity checks are common for tokenised real-world assets), then subscribe ${usd(C)} of USDC into its main product on ${c}.`,
      fee: 'onboarding is usually free, but some products set a higher minimum',
      weekly: (n) => `Once a week, check the ${n} product's latest net asset value and redemption window, and note any distribution paid to the wallet.`,
    },
    dex: {
      asset: 'USDC and the pair token', coreTx: 3, weeklyTx: 4, weeklyMin: 10,
      core: (n, c, C) => `Add ${usd(C)} of liquidity to the deepest stable or major pair ${n} lists on ${c}; if it uses concentrated liquidity, set a wide range so the position stays in range.`,
      fee: 'plus swap fees of about $0.45 a week at a 0.3% pool fee',
      weekly: (n) => `Each week, make 3 swaps of about $50 through ${n} and collect the fees your liquidity position has earned.`,
    },
    perp: {
      asset: 'USDC', coreTx: 3, weeklyTx: 4, weeklyMin: 20,
      core: (n, c, C) => `Deposit ${usd(C)} of USDC as margin on ${n} (${c}) and open one position of about ${usd(C)} notional at 2x leverage or less, closing it the same day.`,
      fee: 'plus trading fees of roughly 0.02% to 0.06% of notional (see the fee page)',
      weekly: (n, C) => `Twice a week, trade about ${usd(C)} of notional on ${n} with limit (maker) orders at 2x leverage or less, with a stop-loss on every position.`,
    },
    predict: {
      asset: 'USDC', coreTx: 4, weeklyTx: 3, weeklyMin: 15,
      core: (n, c, C) => `Deposit ${usd(C)} of USDC to ${n} on ${c} and take positions of $25 to $50 in three liquid markets you can judge.`,
      fee: 'plus the spread you cross on each position',
      weekly: (n) => `Each week, open 2 new $25 positions on ${n} and redeem any markets that have settled.`,
    },
    chain: {
      asset: 'USDC', coreTx: 2, weeklyTx: 3, weeklyMin: 15,
      core: (n, c, C) => `Bridge ${usd(C)} of USDC to ${n} (${c} on DefiLlama) through its official bridge, keeping a little of its gas token for fees.`,
      fee: 'plus the bridge fee shown before you confirm',
      weekly: (n) => `Each week, make 3 transactions on 3 different apps on ${n}: a swap, a lending deposit and a liquidity add.`,
    },
    stake: {
      asset: 'the staking asset', coreTx: 2, weeklyTx: 1, weeklyMin: 10,
      core: (n, c, C) => `Stake ${usd(C)} of an asset ${n} accepts on ${c} through its own app and delegate to the operator or pool with the longest track record; keep the receipt token.`,
      fee: 'no fee to stake, but unbonding can take days, so check the withdrawal delay',
      weekly: (n) => `Once a week, claim staking rewards on ${n} and check that your operator has not been slashed or paused.`,
    },
    cover: {
      asset: 'USDC', coreTx: 2, weeklyTx: 1, weeklyMin: 10,
      core: (n, c, C) => `Deposit ${usd(C)} of USDC into ${own(n)} underwriting or cover pool on ${c}, after reading which events it pays claims on.`,
      fee: 'pooled capital can pay out claims, so check the lock-up period',
      weekly: (n) => `Once a week, check ${own(n)} open claims and your share of premiums, and claim premiums when offered.`,
    },
    pay: {
      // Payments settle off-chain or in batches: weekly payments cost cents, not a chain transaction each.
      asset: 'BTC or USDC', coreTx: 2, weeklyTx: 0, weeklyMin: 10, weeklyCost: 'network fees, usually cents per payment',
      core: (n, c, C) => `Load ${usd(C)} into a wallet that pays through ${n} on ${c} and send one $5 test payment to yourself.`,
      fee: 'plus network fees on each payment',
      weekly: (n) => `Each week, make 3 payments of about $10 through ${n}, to yourself or for real purchases.`,
    },
    bridge: {
      asset: 'USDC', coreTx: 2, weeklyTx: 1, weeklyMin: 10,
      core: (n, c, C) => `Bridge ${usd(C)} of USDC through ${n} from ${c} to a second chain it supports, then back again.`,
      fee: 'plus the bridge fee shown before you confirm',
      weekly: (n) => `Once a week, move about $100 through ${n} between two different chains.`,
    },
  };

  /**
   * A protocol's farm plan: 5 to 7 steps, each with what it costs and how long it takes. The capital is
   * sized so the whole plan's gas stays near 2% of it (never under $250), from the main chain's gas tier.
   */
  function farmPlan(p, v) {
    const kind = KIND_OF[p.category] ?? 'vault';
    const play = PLAYBOOK[kind];
    const n = p.name;
    const chain = p.chains[0] ?? 'its main chain';
    const gas = gasPerTx(chain);
    const window = launchWindow(v.age);
    const hold = HOLD_DAYS[window];
    const weeks = Math.ceil(hold / 7);
    const txs = play.coreTx + weeks * play.weeklyTx + 2;
    const capital = Math.max(250, Math.ceil((txs * gas) / 0.02 / 250) * 250);
    // The second position goes on the first other chain with cheap gas, so it costs cents, not dollars.
    const others = p.chains.slice(1);
    const second = others.find((c) => gasPerTx(c) < 1) ?? others[0] ?? null;
    const secondCapital = second ? Math.max(100, Math.ceil((play.coreTx * gasPerTx(second)) / 0.02 / 50) * 50, Math.round(capital / 4 / 50) * 50) : 0;
    const gasTotal = txs * gas + (second ? play.coreTx * gasPerTx(second) : 0);
    const steps = [];
    steps.push({
      do: `Fund a fresh wallet with ${usd(capital)} of ${play.asset} on ${chain} plus about ${gasText(gasTotal * 1.25)} of gas token, and open ${n} only from the link on its DefiLlama page, never from ads or direct messages.`,
      cost: `${usd(capital)} of capital (yours, but at risk) and ${gasText(gasTotal * 1.25)} of gas token`,
      time: '15 minutes',
    });
    if (v.family) {
      steps.push({
        do: `Read how ${v.family.name} rewards ${n} users before you deposit: that sibling already records the ${v.family.symbol} token, so rewards may arrive in ${v.family.symbol} rather than in a new token.`,
        cost: 'no cost',
        time: '10 minutes',
      });
    } else if (v.parent) {
      steps.push({
        do: `Before you deposit, open ${own(n)} DefiLlama page and note its parent protocol: DefiLlama files ${n} under one, so a token may come from the parent rather than from ${n} itself.`,
        cost: 'no cost',
        time: '10 minutes',
      });
    }
    steps.push({
      do: play.core(n, chain, capital),
      cost: `about ${gasText(play.coreTx * gas)} of gas (${play.coreTx} transactions, estimate); ${play.fee}`,
      time: play.coreTime ?? '15 minutes',
    });
    if (second) {
      steps.push({
        do: `Repeat a smaller position of ${usd(secondCapital)} the same way on ${second}, one of the ${p.chains.length} chains ${n} runs on, so your activity is not tied to a single deployment.`,
        cost: `${usd(secondCapital)} more capital and about ${gasText(play.coreTx * gasPerTx(second))} of gas`,
        time: '15 minutes',
      });
    }
    steps.push({
      do: play.weekly(n, capital),
      cost: play.weeklyTx ? `about ${gasText(play.weeklyTx * gas)} of gas a week, ${gasText(weeks * play.weeklyTx * gas)} over ${weeks} weeks` : play.weeklyCost ?? 'no gas: a read-only check',
      time: `${play.weeklyMin} minutes a week for ${weeks} weeks`,
    });
    steps.push({
      do: `Every 14 days, check ${own(n)} app for a points or rewards balance and log it with the date and your transaction hashes, so you can show eligibility if a claim opens.`,
      cost: 'no cost',
      time: `5 minutes every 2 weeks (${Math.ceil(hold / 14)} checks)`,
    });
    steps.push({
      do: `Hold for at least ${hold} days (${window === 'Undated' ? 'no listing date on record' : `${window.toLowerCase()} window`}). Exit early if ${own(n)} 7-day TVL change falls below -20% or it announces a points end date, then withdraw and revoke the token approvals you gave it.`,
      cost: `about ${gasText(2 * gas)} of gas (2 transactions)`,
      time: `${hold} days held, 15 minutes to exit`,
    });
    const minutes = 15 + (v.family || v.parent ? 10 : 0) + 15 + (second ? 15 : 0) + weeks * play.weeklyMin + Math.ceil(hold / 14) * 5 + 15;
    return {
      kind,
      chain,
      hold_days: hold,
      capital_usd: capital + (second ? secondCapital : 0),
      gas_usd: Math.round(gasTotal * 100) / 100,
      hands_on_minutes: minutes,
      steps,
    };
  }

  /** One step as a single board.json string: the action, then its cost and its time. */
  const stepText = (s) => `${s.do} Cost: ${s.cost}. Time: ${s.time}.`;

  // ---------------------------------------------------------------- the radar

  /** Everything the board and the page show, from the snapshot alone. */
  function buildRadar(snapshot, model = MODEL) {
    const asOf = snapshot.as_of;
    const watch = new Set(snapshot.watchlist);
    const multiples = peerMultiples(snapshot.protocols, model);
    const familyTokens = new Map();
    const tokened = snapshot.protocols.filter(recordsToken).sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || bySlug(a, b));
    for (const p of tokened) {
      const brand = brandOf(p.name);
      if (brand.length >= 3 && !familyTokens.has(brand)) familyTokens.set(brand, { name: p.name, symbol: p.symbol ?? p.gecko_id });
    }

    const candidates = [];
    const setAside = [];
    for (const p of snapshot.protocols) {
      if (recordsToken(p)) continue;
      const reason = watch.has(p.slug) ? null : setAsideReason(p);
      if (reason === null) candidates.push(p);
      else setAside.push({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason });
    }
    const dated = candidates.map((p) => ageDays(asOf, p.listed_at)).filter((a) => a !== null);
    const ctx = { model, asOf, multiples, familyTokens, watch, floor: snapshot.floor_usd, medianAge: Math.round(median(dated)) };

    const rows = candidates
      .map((p) => ({ p, v: impliedValue(p, ctx) }))
      .sort((a, b) => b.v.implied - a.v.implied || bySlug(a.p, b.p))
      .map(({ p, v }, i) => {
        const plan = farmPlan(p, v);
        return {
          rank: i + 1,
          slug: p.slug,
          name: p.name,
          category: p.category,
          chains: p.chains,
          tvl_usd: p.tvl_usd,
          change_7d: p.change_7d,
          listed_at: p.listed_at,
          age_days: v.age,
          on_watchlist: watch.has(p.slug),
          token_status: 'pre-token',
          launch_window: launchWindow(v.age),
          implied_value_usd: v.implied,
          model: {
            peer_multiple: v.multiple,
            traded_peers: v.peerCount,
            momentum: v.momentum,
            track_record: v.track,
            age_assumed_days: v.ageAssumed ? ctx.medianAge : null,
            family_factor: v.familyFactor,
            family_token: v.family,
            parent_on_record: v.parent,
          },
          farm: plan,
          farm_steps: plan.steps.map(stepText),
        };
      });

    const trading = tokened
      .filter((p) => p.category !== 'CEX')
      .map((p) => ({ slug: p.slug, name: p.name, symbol: p.symbol, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));

    return {
      as_of: asOf,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      model,
      median_age_days: ctx.medianAge,
      multiples,
      rows,
      trading,
      set_aside: setAside.sort((a, b) => b.tvl_usd - a.tvl_usd || bySlug(a, b)),
      counts: { protocols: snapshot.protocols.length, watchlist: snapshot.watchlist.length, board: rows.length, trading: trading.length, set_aside: setAside.length },
    };
  }

  return { MODEL, buildRadar, peerMultiples, impliedValue, farmPlan, launchWindow, ageDays, stepText, gasPerTx };
});
