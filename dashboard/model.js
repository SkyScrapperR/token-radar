// Token Launch Radar v2: the value model, the launch odds and the farm economics, in one plain script.
// main.ts requires it to write board.json; index.html loads it and refits everything in the browser from
// the same sealed snapshot, so the page, the detail view and board.json are one computation.
// No protocol is scored by name: every coefficient is fitted on the snapshot's own traded tokens.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RadarModel = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** Stated assumptions (not fitted): the page prints every one. */
  const MODEL = {
    version: 'fitted-v2',
    ratio_clamp: [0.002, 50], // a comp's cap / TVL is clamped here before it is fitted
    cat_shrink: 8, // a category effect is shrunk as if 8 more comps sat at zero
    growth_cap: 30, // 7-day change counted within +-30%
    odds_floor: 0.05, odds_cap: 0.95,
    family_odds: 0.5, // odds halved when a sibling records a token or a parent is on record
    ticket: 5000, tickets: [1000, 5000, 25000],
    share: 0.05, shares: [0.025, 0.05, 0.1], // part of the implied value assumed to go to depositors
    tbill: 0.04, // what the ticket would earn risk-free instead
    farm_per_hour: 25, // FARM needs a positive net and at least this much an hour
  };
  const TERMS = ['size', 'category', 'growth', 'age', 'chains'];

  // The house's watchlist product rule, applied at every TVL.
  const PRODUCT = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
  const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
  const WRAPPED = /\b(wrapped|staked|staking)\b/i;
  const EXCHANGE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/;
  function setAsideReason(p) {
    if (PRODUCT.has(p.category)) return `${p.category} category`;
    if (VERSIONED.test(p.name)) return 'Versioned name (a release of another protocol)';
    if (WRAPPED.test(p.name)) return 'Wrapped or staked product';
    if (EXCHANGE.test(p.name)) return 'Exchange-branded product';
    return null;
  }

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  const bySlug = (a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
  const recordsToken = (p) => p.gecko_id !== null || p.symbol !== null;
  const brandOf = (name) => name.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/)[0];
  const sigmoid = (t) => 1 / (1 + Math.exp(-t));
  function quantile(xs, q) {
    const a = [...xs].sort((x, y) => x - y);
    const i = (a.length - 1) * q, lo = Math.floor(i);
    return a[lo] + (a[Math.ceil(i)] - a[lo]) * (i - lo);
  }
  const median = (xs) => quantile(xs, 0.5);
  function ageDays(asOf, listedAt) {
    if (!listedAt) return null;
    const d = Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${listedAt}T00:00:00Z`)) / 86400000);
    return Number.isFinite(d) ? Math.max(0, d) : null;
  }

  /** Solve the small symmetric system A w = b (Gaussian elimination with partial pivoting). */
  function solve(A, b) {
    const n = b.length, M = A.map((row, i) => [...row, b[i]]);
    for (let c = 0; c < n; c++) {
      let piv = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      [M[c], M[piv]] = [M[piv], M[c]];
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const k = M[r][c] / M[c][c];
        for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
      }
    }
    return M.map((row, i) => row[n] / row[i]);
  }

  /** One protocol's fitted inputs: log TVL against $100M, capped 7-day growth, log years listed, log chain count. */
  function features(p, ctx) {
    const age = ageDays(ctx.asOf, p.listed_at);
    return {
      size: Math.log(p.tvl_usd / 1e8),
      growth: clamp(p.change_7d ?? 0, -MODEL.growth_cap, MODEL.growth_cap) / 100,
      age: Math.log1p((age ?? ctx.medianAge) / 365.25),
      chains: Math.log(Math.max(1, p.chains.length)),
    };
  }

  /**
   * Fit log(cap / TVL) on comps by least squares over the numeric terms `spec` names, then a shrunk category
   * effect on the residuals when spec.category: the returned function prices any protocol's log multiple.
   */
  function fitValue(comps, spec) {
    const cols = TERMS.filter((t) => t !== 'category' && spec[t]);
    const k = cols.length + 1;
    const A = Array.from({ length: k }, () => new Array(k).fill(0)), b = new Array(k).fill(0);
    for (const c of comps) {
      const v = [1, ...cols.map((t) => c.f[t])];
      for (let i = 0; i < k; i++) {
        b[i] += v[i] * c.z;
        for (let j = 0; j < k; j++) A[i][j] += v[i] * v[j];
      }
    }
    for (let i = 1; i < k; i++) A[i][i] += 1e-9;
    const w = solve(A, b);
    const numeric = (f) => w[0] + cols.reduce((s, t, i) => s + w[i + 1] * f[t], 0);
    const effect = {};
    if (spec.category) {
      const g = {};
      for (const c of comps) (g[c.p.category] = g[c.p.category] || []).push(c.z - numeric(c.f));
      for (const [cat, r] of Object.entries(g)) effect[cat] = r.reduce((s, x) => s + x, 0) / (r.length + MODEL.cat_shrink);
    }
    const price = (f, cat) => numeric(f) + (effect[cat] ?? 0);
    return { w, cols, effect, numeric, price };
  }

  /** Held-out misses of a spec: leave-one-out over every comp, and by time (the older half prices the newer). */
  function heldOut(comps, dated, spec) {
    const loo = comps.map((c, i) => c.z - fitValue(comps.filter((_, j) => j !== i), spec).price(c.f, c.p.category));
    const half = dated.length >> 1, older = fitValue(dated.slice(0, half), spec);
    const wf = dated.slice(half).map((c) => c.z - older.price(c.f, c.p.category));
    const miss = (r) => Math.exp(median(r.map(Math.abs)));
    return { loo, wf, looMiss: miss(loo), wfMiss: miss(wf) };
  }

  /** Forward selection: start from a flat multiple; keep a term only when it lowers both held-out misses. */
  function selectValueModel(comps, dated) {
    let spec = {}, best = heldOut(comps, dated, spec);
    const tests = [{ term: 'flat', loo: best.looMiss, wf: best.wfMiss, kept: true }];
    for (const term of TERMS) {
      const trial = { ...spec, [term]: true }, h = heldOut(comps, dated, trial);
      const kept = h.looMiss < best.looMiss && h.wfMiss < best.wfMiss;
      tests.push({ term, loo: h.looMiss, wf: h.wfMiss, kept });
      if (kept) { spec = trial; best = h; }
    }
    const q = [0.1, 0.25, 0.75, 0.9].map((x) => quantile(best.loo, x));
    const inside = (lo, hi) => best.wf.filter((r) => r >= lo && r <= hi).length / best.wf.length;
    return { spec, tests, fit: fitValue(comps, spec), q, flat: tests[0], held: best, cover50: inside(q[1], q[2]), cover80: inside(q[0], q[3]) };
  }

  /** Logistic fit of "records a token" on [1, ...xs] by Newton's method (a tiny ridge keeps it stable). */
  function logistic(rows) {
    const k = rows[0].x.length;
    let w = new Array(k).fill(0);
    for (let it = 0; it < 30; it++) {
      const H = Array.from({ length: k }, () => new Array(k).fill(0)), g = new Array(k).fill(0);
      for (const r of rows) {
        const p = sigmoid(r.x.reduce((s, x, i) => s + x * w[i], 0)), wt = p * (1 - p);
        for (let i = 0; i < k; i++) {
          g[i] += (r.y - p) * r.x[i];
          for (let j = 0; j < k; j++) H[i][j] += wt * r.x[i] * r.x[j];
        }
      }
      for (let i = 0; i < k; i++) H[i][i] += 1e-6;
      const step = solve(H, g);
      w = w.map((x, i) => x + step[i]);
    }
    return w;
  }

  /**
   * Launch odds from the peers' record: the share of dated, rule-passing protocols that record a token, fitted on
   * years listed (size, 7-day growth, chain count kept only if they lower the 5-fold Brier). As a launch curve F,
   * a tokenless protocol's odds are (F(late) - F(now)) / (1 - F(now)), late = the 95th-percentile age.
   */
  function oddsModel(pop) {
    const design = (cols) => (r) => [1, r.f.age, ...cols.map((t) => r.f[t])];
    const brier = (cols) => {
      const d = design(cols);
      let s = 0;
      for (let fold = 0; fold < 5; fold++) {
        const train = pop.filter((_, i) => i % 5 !== fold).map((r) => ({ x: d(r), y: r.y }));
        const w = logistic(train);
        for (const r of pop.filter((_, i) => i % 5 === fold)) s += (sigmoid(d(r).reduce((t, x, i) => t + x * w[i], 0)) - r.y) ** 2;
      }
      return s / pop.length;
    };
    const base = pop.reduce((s, r) => s + r.y, 0) / pop.length;
    const baseBrier = pop.reduce((s, r) => s + (r.y - base) ** 2, 0) / pop.length;
    // Forward selection after age, as for the value: a term stays only if it lowers the 5-fold Brier score.
    let cols = [], best = brier(cols);
    const tests = [{ term: 'age', brier: best, kept: true }];
    for (const term of ['size', 'growth', 'chains']) {
      const s = brier([...cols, term]), kept = s < best;
      tests.push({ term, brier: s, kept });
      if (kept) { cols = [...cols, term]; best = s; }
    }
    const d = design(cols), w = logistic(pop.map((r) => ({ x: d(r), y: r.y })));
    const late = quantile(pop.map((r) => r.f.age), 0.95);
    const F = (f) => sigmoid(d({ f }).reduce((t, x, i) => t + x * w[i], 0));
    const odds = (f) => {
      const now = F(f), end = F({ ...f, age: Math.max(late, f.age) });
      return clamp((end - now) / (1 - now), MODEL.odds_floor, MODEL.odds_cap);
    };
    const bins = [[0, 0.5], [0.5, 1], [1, 2], [2, 3], [3, 99]].map(([lo, hi]) => {
      const b = pop.filter((r) => r.years >= lo && r.years < hi);
      return { lo, hi, n: b.length, share: b.reduce((s, r) => s + r.y, 0) / b.length };
    });
    return { w, cols, tests, odds, F, bins, brier: best, baseBrier, base, n: pop.length };
  }

  // ---------------------------------------------------------------- farm plans and their economics

  // Chains a board row starts on that need their own wallet; every other is taken to be EVM-compatible.
  const NON_EVM = /^(Stellar|Sui|Aptos|Provenance|Ripple|Algorand|Bittensor|Tron|Noble|Strato|XION|Canton|Qubic|Stacks|Starknet|Bifrost Network|Proton|Near|TON|Cardano)$/;
  const chainClass = (c) => (c === 'Ethereum' ? 'eth' : c === 'Bitcoin' ? 'btc' : c === 'Solana' ? 'sol' : NON_EVM.test(c) ? 'alt' : 'evm');
  const GAS = { eth: 3, btc: 2, sol: 0.01, evm: 0.05, alt: 0.05 };
  const gasPerTx = (c) => (c === 'Tron' ? 1 : GAS[chainClass(c)]);
  const WEEKS = { Fresh: 13, Maturing: 9, Overdue: 6, Undated: 9 };
  function launchWindow(age) {
    if (age === null) return 'Undated';
    return age < 180 ? 'Fresh' : age < 545 ? 'Maturing' : 'Overdue';
  }
  const usd = (x) => `$${Math.round(x).toLocaleString('en-US')}`;
  const short = (x) => (x >= 1e9 ? `$${(x / 1e9).toFixed(2)}B` : `$${(x / 1e6).toFixed(1)}M`);
  const cents = (x) => (x < 10 ? `$${x.toFixed(2)}` : usd(x));
  const own = (n) => (/s$/i.test(n) ? `${n}'` : `${n}'s`);

  /** What a depositor does, per kind of product: entry transactions, weekly transactions, the actions. */
  const KIND_OF = {
    'Risk Curators': 'vault', 'Onchain Capital Allocator': 'vault', 'Yield Aggregator': 'vault', Yield: 'vault', 'Liquidity Manager': 'vault',
    Farm: 'vault', 'Leveraged Farming': 'vault', 'Options Vault': 'vault', Indexes: 'vault', 'Governance Incentives': 'vault',
    Lending: 'lend', 'Uncollateralized Lending': 'lend', 'CDP Manager': 'lend', CDP: 'cdp', 'Anchor BTC': 'cdp', 'Decentralized BTC': 'cdp',
    'Basis Trading': 'mint', 'Stablecoin Wrapper': 'mint', 'Dual-Token Stablecoin': 'mint', CeDeFi: 'mint', RWA: 'rwa', Dexs: 'dex',
    Derivatives: 'perp', 'Interest Rate Derivatives': 'perp', 'OTC Marketplace': 'perp', 'Prediction Market': 'predict', Chain: 'chain',
    'Staking Pool': 'stake', Restaking: 'stake', 'Collateral Markets': 'stake', Insurance: 'cover', Payments: 'pay', 'Crypto Card Issuer': 'pay',
    'Cross Chain Bridge': 'bridge',
  };
  const PLAY = {
    vault: [2, 1, (n, c, D) => `Deposit ${D} of USDC into the largest USDC vault ${n} curates on ${c} (sort its vault list by deposits) and keep the shares in this wallet.`, (n) => `Once a week, claim or compound what the ${n} vault shows and check its share price has not fallen.`, 'performance fees come out of yield'],
    lend: [3, 1, (n, c, D) => `Supply ${D} of USDC to ${n} on ${c}, then borrow a quarter of it in another stablecoin, keeping the health factor above 2.`, (n) => `Once a week, repay and re-borrow a slice of the ${n} loan so both sides stay active; recheck the health factor.`, 'plus borrow interest on the quarter'],
    cdp: [3, 1, (n, c, D) => `Open a ${n} position on ${c} with ${D} of collateral it accepts and mint its stablecoin at no more than 40% of that value.`, (n) => `Once a week, check the ${n} collateral ratio and top it up if it nears 200%.`, 'plus the stability fee on what you mint'],
    mint: [3, 1, (n, c, D) => `Mint ${D} of ${own(n)} yield-bearing dollar on ${c} from USDC and stake it in ${own(n)} own vault if it has one.`, (n) => `Once a week, confirm the ${n} dollar still redeems near $1 and restake what it paid.`, 'plus the mint and redeem fee'],
    rwa: [2, 0, (n, c, D) => `Finish ${own(n)} investor onboarding (identity checks are usual for tokenised assets), then subscribe ${D} into its main product on ${c}.`, (n) => `Once a week, read the ${n} product's net asset value and redemption window (no transaction).`, 'onboarding takes 1 to 3 days and some products set a higher minimum'],
    dex: [3, 4, (n, c, D) => `Add ${D} of liquidity to the deepest stable or major pair ${n} lists on ${c}, in a wide range if it is concentrated liquidity.`, (n) => `Each week, make 3 swaps of about $50 through ${n} and collect the pool fees.`, 'plus about 0.3% on each swap'],
    perp: [3, 4, (n, c, D) => `Deposit ${D} of USDC as margin on ${n} (${c}) and trade it at 2x leverage or less with limit (maker) orders.`, (n) => `Twice a week, open and close one maker-order position on ${n} with a stop-loss.`, 'plus 0.02% to 0.06% of notional in fees'],
    predict: [4, 3, (n, c, D) => `Deposit ${D} of USDC to ${n} on ${c} and spread it over three liquid markets you can judge.`, (n) => `Each week, open 2 small positions on ${n} and redeem settled ones.`, 'plus the spread on each position'],
    chain: [2, 3, (n, c, D) => `Bridge ${D} of USDC to ${n} (${c} on DefiLlama) through its official bridge and keep a little of its gas token.`, (n) => `Each week, use 3 different apps on ${n}: a swap, a lending deposit and a liquidity add.`, 'plus the bridge fee'],
    stake: [2, 1, (n, c, D) => `Stake ${D} of an asset ${n} accepts on ${c} with the operator that has the longest record and a low commission.`, (n) => `Once a week, claim rewards on ${n} and check your operator was not slashed or paused.`, 'unbonding can take days'],
    cover: [2, 1, (n, c, D) => `Deposit ${D} of USDC into ${own(n)} cover pool on ${c} after reading which events it pays claims on.`, (n) => `Once a week, check ${own(n)} open claims and collect premiums.`, 'pooled capital can pay claims'],
    pay: [2, 0, (n, c, D) => `Load ${D} into a wallet that pays through ${n} on ${c} and send one $5 test payment to yourself.`, (n) => `Each week, route 3 small payments through ${n} (fees are cents).`, 'plus network fees per payment'],
    bridge: [2, 1, (n, c, D) => `Bridge ${D} of USDC through ${n} from ${c} to a second chain it supports, then back.`, (n) => `Once a week, move about $100 through ${n} between two chains.`, 'plus the bridge fee'],
  };
  function fundStep(c, D, gasBuf) {
    const k = chainClass(c);
    if (k === 'eth') return `Withdraw ${D} of USDC to Ethereum from an exchange and keep about ${gasBuf} of ETH for gas; mainnet transactions cost dollars, so batch them.`;
    if (k === 'evm') return `Withdraw USDC straight to ${c} if your exchange lists that network; otherwise bridge from Ethereum or Arbitrum with ${c}'s official bridge. Keep about ${gasBuf} of gas token.`;
    if (k === 'sol') return `Withdraw USDC on Solana from an exchange and keep 0.05 SOL for fees.`;
    if (k === 'btc') return `Withdraw BTC to a self-custody wallet; each on-chain transaction costs about $2, so plan the moves.`;
    return `Get ${c}'s native token from an exchange that lists the network (or the bridge the protocol's docs name) and keep a little for fees.`;
  }

  /** Tagged, costed steps for a ticket and drop share; drop = implied x share x ticket / (TVL + ticket), net = drop - gas - T-bill forgone. */
  function farmPlan(p, v, ticket = MODEL.ticket, share = MODEL.share) {
    const kind = KIND_OF[p.category] ?? 'vault';
    const [coreTx, weekTx, core, weekly, fee] = PLAY[kind];
    const n = p.name, c = p.chains[0] ?? 'its main chain', g = gasPerTx(c), D = usd(ticket);
    const weeks = WEEKS[v.window];
    const second = p.chains.slice(1).find((x) => gasPerTx(x) < 1) ?? null;
    const gas = (coreTx + weeks * weekTx + 3) * g + (second ? coreTx * gasPerTx(second) : 0) + 2;
    // A yield-bearing deposit is taken to match the T-bill; idle margin, bets, bridges and payments forgo it.
    const earns = !['cdp', 'perp', 'predict', 'chain', 'pay', 'bridge'].includes(kind);
    const opp = earns ? 0 : (ticket * MODEL.tbill * weeks * 7) / 365;
    const drop = (v.implied * share * ticket) / (p.tvl_usd + ticket);
    const minutes = 10 + 15 + 15 + (kind === 'rwa' ? 30 : 15) + (second ? 15 : 0) + weeks * 10 + weeks * 5 + 15 + 10;
    const net = drop - gas - opp, hours = minutes / 60, perHour = net / hours;
    const verdict = net <= 0 ? 'SKIP' : perHour < MODEL.farm_per_hour ? 'MARGINAL' : 'FARM';
    const why = v.family ? ` ${v.family.name} already records ${v.family.symbol}, so rewards may come in ${v.family.symbol}.` : v.parent ? ` DefiLlama files ${n} under a parent: note which, since a token may come from it.` : '';
    const steps = [
      { tag: 'Setup', do: `Make a fresh ${chainClass(c) === 'sol' ? 'Solana' : chainClass(c) === 'btc' ? 'Bitcoin' : chainClass(c) === 'alt' ? c : 'EVM'} wallet used only for this farm and keep its seed offline.`, cost: '$0', time: '10 min' },
      { tag: 'Verify', do: `Open ${n} only from its DefiLlama listing, match its contract addresses against its docs and look for a points page.${why}`, cost: '$0', time: '15 min' },
      { tag: 'Fund', do: fundStep(c, D, cents(gas * 1.25)), cost: `about $1 to $3 withdrawal fee`, time: '15 min' },
      { tag: 'Enter', do: `${core(n, c, D)} Send a $100 test first.`, cost: `${cents(coreTx * g)} gas (${coreTx} tx); ${fee}`, time: kind === 'rwa' ? '1 to 3 days, then 30 min' : '15 min' },
    ];
    if (second) steps.push({ tag: 'Spread', do: `Move $500 of the ticket to ${own(n)} deployment on ${second}, one of its ${p.chains.length} chains, so the wallet is active on more than one.`, cost: `${cents(coreTx * gasPerTx(second))} gas`, time: '15 min' });
    steps.push(
      { tag: 'Cadence', do: `${weekly(n)} Keep it up for ${weeks} weeks (${v.window.toLowerCase()} window).`, cost: weekTx ? `${cents(weekTx * g)} a week, ${cents(weeks * weekTx * g)} in all` : 'no gas', time: `10 min a week for ${weeks} weeks` },
      { tag: 'Watch', do: `Each week, leave if TVL prints below ${short(p.tvl_usd * 0.75)} (25% under today's ${short(p.tvl_usd)}), if a week's change is worse than -20%, if withdrawals pause, or once ${n} names a snapshot date.`, cost: '$0', time: '5 min a week' },
      { tag: 'Exit', do: `Claim only on ${own(n)} own site and never pay to claim; then withdraw, revoke the approvals and log every transaction hash.`, cost: `${cents(3 * g)} gas`, time: '25 min' },
      { tag: 'Budget', do: `At ${D} for ${weeks} weeks: modelled drop ${cents(drop)} (${(share * 100).toFixed(1)}% of the implied value, pro rata to your slice of TVL, launch odds counted) minus gas ${cents(gas)}${earns ? ' (its own yield is taken to match a T-bill)' : ` and a ${MODEL.tbill * 100}% T-bill's ${cents(opp)}`} = ${net < 0 ? '-' : ''}${cents(Math.abs(net))} for ${hours.toFixed(1)} h of work: ${verdict}.`, cost: `${cents(gas + opp)} in all`, time: `${hours.toFixed(1)} h over ${weeks} weeks` },
    );
    return { kind, chain: c, second, ticket, share, weeks, drop, gas, opp, net, hours, perHour, verdict, steps };
  }
  const stepText = (s) => `${s.tag}: ${s.do} Cost: ${s.cost}. Time: ${s.time}.`;

  // ---------------------------------------------------------------- the radar

  function buildRadar(snapshot) {
    const asOf = snapshot.as_of, watch = new Set(snapshot.watchlist), all = snapshot.protocols;
    const dated = all.map((p) => ageDays(asOf, p.listed_at)).filter((a) => a !== null);
    const ctx = { asOf, medianAge: Math.round(median(dated)) };
    const withF = (p) => ({ p, f: features(p, ctx) });
    const lo = Math.log(MODEL.ratio_clamp[0]), hi = Math.log(MODEL.ratio_clamp[1]);
    const comps = all.filter((p) => recordsToken(p) && p.mcap_usd > 0 && !setAsideReason(p)).map(withF)
      .map((c) => ({ ...c, z: clamp(Math.log(c.p.mcap_usd / c.p.tvl_usd), lo, hi) }));
    const compsDated = comps.filter((c) => c.p.listed_at).sort((a, b) => (a.p.listed_at < b.p.listed_at ? -1 : a.p.listed_at > b.p.listed_at ? 1 : bySlug(a.p, b.p)));
    const value = selectValueModel(comps, compsDated);
    const pop = all.filter((p) => p.listed_at && !setAsideReason(p)).sort(bySlug).map(withF)
      .map((r) => ({ ...r, y: recordsToken(r.p) ? 1 : 0, years: ageDays(asOf, r.p.listed_at) / 365.25 }));
    const odds = oddsModel(pop);

    const familyTokens = new Map();
    for (const p of all.filter(recordsToken).sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || bySlug(a, b))) {
      const b = brandOf(p.name);
      if (b.length >= 3 && !familyTokens.has(b)) familyTokens.set(b, { name: p.name, symbol: p.symbol ?? p.gecko_id });
    }
    const candidates = [], setAside = [];
    for (const p of all) {
      if (recordsToken(p)) continue;
      const reason = watch.has(p.slug) ? null : setAsideReason(p);
      if (reason) setAside.push({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason });
      else candidates.push(p);
    }
    const scored = candidates.map((p) => {
      const f = features(p, ctx), age = ageDays(asOf, p.listed_at);
      const logMult = value.fit.price(f, p.category);
      const ifLaunch = Math.round(p.tvl_usd * Math.exp(logMult));
      const family = familyTokens.get(brandOf(p.name)) ?? null;
      const parent = !watch.has(p.slug) && p.tvl_usd >= snapshot.floor_usd;
      const peerOdds = odds.odds(f), launchOdds = Math.round(peerOdds * (family || parent ? MODEL.family_odds : 1) * 1e4) / 1e4;
      const implied = Math.max(1, Math.round(ifLaunch * launchOdds));
      return { p, f, age, logMult, ifLaunch, family, parent, peerOdds, launchOdds, implied, window: launchWindow(age) };
    }).sort((a, b) => b.implied - a.implied || bySlug(a.p, b.p));
    const band = (x) => value.q.map((q) => Math.max(1, Math.round(x * Math.exp(q))));
    const rows = scored.map((v, i) => {
      const p = v.p, plan = farmPlan(p, v);
      return {
        rank: i + 1, slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, change_7d: p.change_7d,
        listed_at: p.listed_at, age_days: v.age, on_watchlist: watch.has(p.slug), token_status: 'pre-token', launch_window: v.window,
        value_if_launch_usd: v.ifLaunch, launch_odds: v.launchOdds, implied_value_usd: v.implied,
        band_usd: { p10: band(v.implied)[0], p25: band(v.implied)[1], p75: band(v.implied)[2], p90: band(v.implied)[3] },
        model: {
          log_multiple: r4(v.logMult), peer_odds: r4(v.peerOdds), family_token: v.family, parent_on_record: v.parent,
          parts: [['base', r4(value.fit.w[0])], ...value.fit.cols.map((t, j) => [t, r4(value.fit.w[j + 1] * v.f[t])]), ...(value.spec.category ? [['category', r4(value.fit.effect[p.category] ?? 0)]] : [])],
        },
        farm: { kind: plan.kind, ticket_usd: plan.ticket, drop_share: plan.share, weeks: plan.weeks, modelled_drop_usd: Math.round(plan.drop * 100) / 100, gas_usd: Math.round(plan.gas * 100) / 100, tbill_usd: Math.round(plan.opp * 100) / 100, net_usd: Math.round(plan.net * 100) / 100, hours: Math.round(plan.hours * 10) / 10, net_per_hour_usd: Math.round(plan.perHour * 100) / 100, verdict: plan.verdict },
        farm_steps: plan.steps.map(stepText),
      };
    });
    const priced = all.filter((p) => recordsToken(p) && p.mcap_usd > 0).length;
    const compSet = new Set(comps.map((c) => c.p.slug));
    const trading = all.filter(recordsToken).map((p) => ({ slug: p.slug, name: p.name, symbol: p.symbol, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, comp: compSet.has(p.slug) }));
    return {
      as_of: asOf, source: snapshot.source, floor_usd: snapshot.floor_usd, model: MODEL, median_age_days: ctx.medianAge,
      value, odds, comps, rows, trading, set_aside: setAside.sort((a, b) => b.tvl_usd - a.tvl_usd || bySlug(a, b)),
      ledger: { protocols: all.length, board: rows.length, comps: comps.length, priced_other: priced - comps.length, token_no_cap: all.filter(recordsToken).length - priced, set_aside: setAside.length },
    };
  }

  return { MODEL, TERMS, buildRadar, farmPlan, stepText, launchWindow, gasPerTx };
});
