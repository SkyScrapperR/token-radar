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
    version: 'fitted-v5',
    ratio_clamp: [0.002, 50], // a comp's cap / TVL is clamped here before it is fitted
    cat_shrink: 8, // a category effect is shrunk as if 8 more comps sat at zero
    growth_cap: 30, // 7-day change counted within +-30%
    odds_floor: 0.05, odds_cap: 0.95,
    boot: 200, seed: 20261114, // bootstrap refits and their fixed seed
    stop_q: 0.05, // the stop rule: a week worse than 95% of this board's weekly TVL changes
    ticket: 'pool', tickets: [1000, 5000, 25000], // 'pool': 0.02% of the protocol's TVL, kept within $1,000-$50,000
    pool_share: 0.0002,
    share: 0.05, shares: [0.025, 0.05, 0.1], // part of the implied value assumed to go to depositors
    tbill: 0.04, // what the ticket would earn risk-free instead
    farm_per_hour: 25, // FARM needs a positive net and at least this much an hour
  };
  // 'noise' is a control: a random number per protocol that the tests must reject, or the tests mean nothing.
  const TERMS = ['size', 'category', 'growth', 'age', 'chains', 'noise'];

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
      noise: rng([...p.slug].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619), 2166136261))() - 0.5,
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
   * years listed; size, 7-day growth and chain count stay only if they lower the Brier score both 5-fold and by
   * time (the older half predicting the newer). As a launch curve
   * F, a tokenless protocol's odds are (F(late) - F(now)) / (1 - F(now)), late = the 95th-percentile age.
   */
  function oddsModel(pop) {
    const design = (cols) => (r) => [1, r.f.age, ...cols.map((t) => r.f[t])];
    const dot = (x, w) => x.reduce((t, v, i) => t + v * w[i], 0);
    const older = [...pop].sort((a, b) => (a.p.listed_at < b.p.listed_at ? -1 : a.p.listed_at > b.p.listed_at ? 1 : bySlug(a.p, b.p)));
    const half = older.length >> 1, newer = older.slice(half);
    const score = (cols) => {
      const d = design(cols), cv = [];
      for (let fold = 0; fold < 5; fold++) {
        const w = logistic(pop.filter((_, i) => i % 5 !== fold).map((r) => ({ x: d(r), y: r.y })));
        pop.forEach((r, i) => { if (i % 5 === fold) cv[i] = sigmoid(dot(d(r), w)); });
      }
      const wt = logistic(older.slice(0, half).map((r) => ({ x: d(r), y: r.y })));
      return { cv, brier: pop.reduce((s, r, i) => s + (cv[i] - r.y) ** 2, 0) / pop.length, time: newer.reduce((s, r) => s + (sigmoid(dot(d(r), wt)) - r.y) ** 2, 0) / newer.length };
    };
    const base = pop.reduce((s, r) => s + r.y, 0) / pop.length;
    const baseBrier = pop.reduce((s, r) => s + (r.y - base) ** 2, 0) / pop.length;
    let cols = [], best = score(cols);
    const tests = [{ term: 'age', brier: best.brier, time: best.time, kept: true }];
    for (const term of ['size', 'growth', 'chains', 'noise']) {
      const s = score([...cols, term]), kept = s.brier < best.brier && s.time < best.time;
      tests.push({ term, brier: s.brier, time: s.time, kept });
      if (kept) { cols = [...cols, term]; best = s; }
    }
    // Calibration: the held-out predictions in five equal bins against what the peers actually record.
    const byP = pop.map((r, i) => [best.cv[i], r.y]).sort((a, b) => a[0] - b[0]);
    const calib = [0, 1, 2, 3, 4].map((k) => {
      const b = byP.slice(Math.floor((k * byP.length) / 5), Math.floor(((k + 1) * byP.length) / 5));
      return { n: b.length, said: b.reduce((s, x) => s + x[0], 0) / b.length, saw: b.reduce((s, x) => s + x[1], 0) / b.length };
    });
    const d = design(cols), w = logistic(pop.map((r) => ({ x: d(r), y: r.y })));
    // Bootstrap the kept odds terms as the value's are: refit on resampled peers, report each weight's spread.
    const next = rng(MODEL.seed + 1), ws = Array.from({ length: MODEL.boot }, () => logistic(pop.map(() => pop[Math.floor(next() * pop.length)]).map((r) => ({ x: d(r), y: r.y }))));
    const sd = w.map((_, j) => { const m = ws.reduce((s, x) => s + x[j], 0) / ws.length; return Math.sqrt(ws.reduce((s, x) => s + (x[j] - m) ** 2, 0) / (ws.length - 1)); });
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
    return { w, sd, cols, tests, odds, F, bins, calib, brier: best.brier, time: best.time, baseBrier, base, n: pop.length };
  }

  /** Seeded generator (mulberry32), so Node and the browser draw the same resamples. */
  function rng(seed) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Refit the kept value terms on resampled comps: each coefficient's spread and each row's P10-P90 rank. */
  function bootstrap(comps, spec, scored) {
    const next = rng(MODEL.seed), ws = [], ranks = scored.map(() => []);
    for (let b = 0; b < MODEL.boot; b++) {
      const fit = fitValue(comps.map(() => comps[Math.floor(next() * comps.length)]), spec);
      ws.push(fit.w);
      scored.map((s, i) => [s.p.tvl_usd * Math.exp(fit.price(s.f, s.p.category)) * s.launchOdds, i])
        .sort((a, c) => c[0] - a[0] || a[1] - c[1]).forEach(([, i], k) => ranks[i].push(k + 1));
    }
    const sd = ws[0].map((_, j) => {
      const m = ws.reduce((s, w) => s + w[j], 0) / ws.length;
      return Math.sqrt(ws.reduce((s, w) => s + (w[j] - m) ** 2, 0) / (ws.length - 1));
    });
    return { sd, range: ranks.map((r) => [Math.round(quantile(r, 0.1)), Math.round(quantile(r, 0.9))]) };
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

  // The plan's wording (one entry per kind of product, and a funding route per chain class) is data: main.ts
  // reads lib/playbook.json and writes it into data.js beside the snapshot. The numbers below are all model.
  let BOOK = null;
  const fill = (s, o) => s.replace(/\{(\w+)\}/g, (_, k) => o[k]);

  /** Tagged, costed steps for a ticket and drop share; drop = implied x share x ticket / (TVL + ticket), net = drop - gas - T-bill forgone. */
  function farmPlan(p, v, size = MODEL.ticket, share = MODEL.share) {
    // A pool-sized ticket buys the same slice of every pool; a fixed ticket buys a thinner slice of a big one.
    const ticket = size === 'pool' ? clamp(Math.round((p.tvl_usd * MODEL.pool_share) / 100) * 100, 1000, 50000) : size;
    const kind = BOOK.kinds[p.category] ?? 'vault', play = BOOK.plays[kind], coreTx = play.tx, weekTx = play.weekTx;
    const n = p.name, c = p.chains[0] ?? 'its main chain', g = gasPerTx(c), D = usd(ticket);
    const words = (s) => fill(s, { n, own: own(n), c, D, gas: cents(gas * 1.25), tvl: short(p.tvl_usd) });
    const weeks = WEEKS[v.window];
    const second = p.chains.slice(1).find((x) => gasPerTx(x) < 1) ?? null;
    const gas = (coreTx + weeks * weekTx + 3) * g + (second ? coreTx * gasPerTx(second) : 0) + 2;
    // A yield-bearing deposit is taken to match the T-bill; idle margin, bets, bridges and payments forgo it.
    const earns = !play.idle;
    const opp = earns ? 0 : (ticket * MODEL.tbill * weeks * 7) / 365;
    const drop = (v.implied * share * ticket) / (p.tvl_usd + ticket);
    const minutes = 10 + 15 + 10 + 15 + (kind === 'rwa' ? 30 : 15) + (second ? 15 : 0) + weeks * 10 + weeks * 5 + 15 + 15 + 10;
    const net = drop - gas - opp, hours = minutes / 60, perHour = net / hours;
    const verdict = net <= 0 ? 'SKIP' : perHour < MODEL.farm_per_hour ? 'MARGINAL' : 'FARM';
    const reason = verdict === 'FARM' ? `clears ${usd(MODEL.farm_per_hour)} an hour` : verdict === 'MARGINAL' ? `pays, but under ${usd(MODEL.farm_per_hour)} an hour` : gas >= drop ? 'gas eats the drop' : 'the T-bill forgone beats the drop';
    const netAt = (T) => (v.implied * share * T) / (p.tvl_usd + T) - gas - (earns ? 0 : (T * MODEL.tbill * weeks * 7) / 365);
    const breakEven = [250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000].find((T) => netAt(T) > 0) ?? null;
    const day = (n) => new Date(Date.parse(`${v.start}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
    const end = day(weeks * 7);
    const why = v.family ? ` ${v.family.name} already records ${v.family.symbol}, so rewards may come in ${v.family.symbol}.` : v.parent ? ` DefiLlama files ${n} under a parent: note which, since a token may come from it.` : '';
    const steps = [
      { tag: 'Setup', do: `Make a fresh ${chainClass(c) === 'sol' ? 'Solana' : chainClass(c) === 'btc' ? 'Bitcoin' : chainClass(c) === 'alt' ? c : 'EVM'} wallet used only for this farm and keep its seed offline.`, cost: '$0', time: '10 min' },
      { tag: 'Verify', do: `Open ${n} only from its DefiLlama listing, match its contract addresses against its docs and look for a points page.${why}`, cost: '$0', time: '15 min' },
      { tag: 'Check', do: words(BOOK.steps.check), cost: '$0', time: '10 min' },
      { tag: 'Fund', do: words(BOOK.fund[chainClass(c)]), cost: `about $1 to $3 withdrawal fee`, time: '15 min' },
      { tag: 'Enter', do: `${words(play.enter)} Send a $100 test first.`, cost: `${cents(coreTx * g)} gas (${coreTx} tx); ${play.fee}`, time: kind === 'rwa' ? '1 to 3 days, then 30 min' : '15 min' },
    ];
    if (second) steps.push({ tag: 'Spread', do: `Move $500 of the ticket to ${own(n)} deployment on ${second}, one of its ${p.chains.length} chains, so the wallet is active on more than one.`, cost: `${cents(coreTx * gasPerTx(second))} gas`, time: '15 min' });
    steps.push(
      { tag: 'Cadence', do: `${words(play.weekly)} Mondays from ${v.start} to ${end} (${weeks} weeks, ${v.window.toLowerCase()} window).`, cost: weekTx ? `${cents(weekTx * g)} a week, ${cents(weeks * weekTx * g)} in all` : 'no gas', time: `10 min a week for ${weeks} weeks` },
      { tag: 'Watch', do: `Each Monday, leave if TVL prints below ${short(p.tvl_usd * (1 + v.stop))} (${Math.round(v.stop * 100)}% in a week from today's ${short(p.tvl_usd)}, worse than 95% of this board's weeks), if withdrawals pause, or once ${n} names a snapshot date.`, cost: '$0', time: '5 min a week' },
      { tag: 'Exit', do: `On ${end}, or when a claim opens: claim only on ${own(n)} own site and never pay to claim; withdraw, revoke the approvals and log every transaction hash.`, cost: `${cents(3 * g)} gas`, time: '25 min' },
      { tag: 'Record', do: words(BOOK.steps.record), cost: '$0', time: '15 min in all' },
      { tag: 'Budget', do: `At ${D} for ${weeks} weeks: modelled drop ${cents(drop)} (${(share * 100).toFixed(1)}% of the implied value, pro rata to your slice of TVL, launch odds counted) minus gas ${cents(gas)}${earns ? ' (its own yield is taken to match a T-bill)' : ` and a ${MODEL.tbill * 100}% T-bill's ${cents(opp)}`} = ${net < 0 ? '-' : ''}${cents(Math.abs(net))} for ${hours.toFixed(1)} h of work: ${verdict}, ${reason}. ${breakEven ? `Pays from a ${usd(breakEven)} ticket.` : 'No ticket up to $100,000 pays at this share.'}`, cost: `${cents(gas + opp)} in all`, time: `${hours.toFixed(1)} h over ${weeks} weeks` },
    );
    return { kind, chain: c, second, ticket, share, weeks, drop, gas, opp, net, hours, perHour, verdict, reason, breakEven, end, steps };
  }
  const stepText = (s) => `${s.tag}: ${s.do} Cost: ${s.cost}. Time: ${s.time}.`;

  // ---------------------------------------------------------------- the radar

  function buildRadar(snapshot, playbook) {
    BOOK = playbook;
    const asOf = snapshot.as_of, watch = new Set(snapshot.watchlist), all = snapshot.protocols;
    const dated = all.map((p) => ageDays(asOf, p.listed_at)).filter((a) => a !== null);
    // Family, flagged but not priced: a same-brand protocol records a token, or (above the floor, clear of every
    // visible rule, yet off the watchlist) DefiLlama files it under a parent. DefiLlama tends to give such children
    // the family's token, so "records a token" would not mean a new launch: the snapshot cannot price it either way.
    const brands = new Map();
    for (const p of all.filter(recordsToken).sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || bySlug(a, b))) {
      const b = brandOf(p.name);
      if (b.length >= 3) brands.set(b, [...(brands.get(b) ?? []), p]);
    }
    const sibling = (p) => (brands.get(brandOf(p.name)) ?? []).find((t) => t.slug !== p.slug) ?? null;
    const parent = (p) => !recordsToken(p) && !watch.has(p.slug) && p.tvl_usd >= snapshot.floor_usd && !setAsideReason(p);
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

    const candidates = [], setAside = [];
    for (const p of all) {
      if (recordsToken(p)) continue;
      const reason = watch.has(p.slug) ? null : setAsideReason(p);
      if (reason) setAside.push({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason });
      else candidates.push(p);
    }
    // The stop rule and the calendar come from the snapshot: its board's weekly changes and its date.
    const stop = clamp(quantile(candidates.map((p) => p.change_7d).filter((x) => x !== null), MODEL.stop_q) / 100, -0.5, -0.05);
    const d0 = new Date(`${asOf}T00:00:00Z`);
    d0.setUTCDate(d0.getUTCDate() + ((8 - d0.getUTCDay()) % 7 || 7));
    const start = d0.toISOString().slice(0, 10);
    const scored = candidates.map((p) => {
      const f = features(p, ctx), age = ageDays(asOf, p.listed_at);
      const logMult = value.fit.price(f, p.category);
      const ifLaunch = Math.round(p.tvl_usd * Math.exp(logMult));
      const sib = sibling(p), family = sib ? { name: sib.name, symbol: sib.symbol ?? sib.gecko_id } : null;
      const launchOdds = r4(odds.odds(f));
      const implied = Math.max(1, Math.round(ifLaunch * launchOdds));
      return { p, f, age, logMult, ifLaunch, family, parent: parent(p), launchOdds, implied, window: launchWindow(age), stop, start };
    }).sort((a, b) => b.implied - a.implied || bySlug(a.p, b.p));
    const boot = bootstrap(comps, value.spec, scored);
    value.sd = boot.sd;
    const band = (x) => value.q.map((q) => Math.max(1, Math.round(x * Math.exp(q))));
    const rows = scored.map((v, i) => {
      const p = v.p, plan = farmPlan(p, v);
      return {
        rank: i + 1, rank_range: boot.range[i], slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, change_7d: p.change_7d,
        listed_at: p.listed_at, age_days: v.age, on_watchlist: watch.has(p.slug), token_status: 'pre-token', launch_window: v.window,
        value_if_launch_usd: v.ifLaunch, launch_odds: v.launchOdds, implied_value_usd: v.implied,
        band_usd: { p10: band(v.implied)[0], p25: band(v.implied)[1], p75: band(v.implied)[2], p90: band(v.implied)[3] },
        model: {
          log_multiple: r4(v.logMult), family_token: v.family, parent_on_record: v.parent,
          parts: [['base', r4(value.fit.w[0])], ...value.fit.cols.map((t, j) => [t, r4(value.fit.w[j + 1] * v.f[t])]), ...(value.spec.category ? [['category', r4(value.fit.effect[p.category] ?? 0)]] : [])],
        },
        farm: { kind: plan.kind, ticket_usd: plan.ticket, drop_share: plan.share, weeks: plan.weeks, modelled_drop_usd: Math.round(plan.drop * 100) / 100, gas_usd: Math.round(plan.gas * 100) / 100, tbill_usd: Math.round(plan.opp * 100) / 100, net_usd: Math.round(plan.net * 100) / 100, hours: Math.round(plan.hours * 10) / 10, net_per_hour_usd: Math.round(plan.perHour * 100) / 100, verdict: plan.verdict, reason: plan.reason, break_even_ticket_usd: plan.breakEven, stop_pct: r4(stop * 100), start_date: start, end_date: plan.end },
        farm_steps: plan.steps.map(stepText),
      };
    });
    const priced = all.filter((p) => recordsToken(p) && p.mcap_usd > 0).length;
    const compSet = new Set(comps.map((c) => c.p.slug));
    const trading = all.filter(recordsToken).map((p) => ({ slug: p.slug, name: p.name, symbol: p.symbol, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, comp: compSet.has(p.slug) }));
    return {
      as_of: asOf, source: snapshot.source, floor_usd: snapshot.floor_usd, model: MODEL, median_age_days: ctx.medianAge, stop, start,
      // Reprice any protocol record (the detail view's what-if rows): the same fit and odds, no refit.
      priceOf: (p) => { const f = features(p, ctx), ifLaunch = p.tvl_usd * Math.exp(value.fit.price(f, p.category)), o = odds.odds(f); return { odds: o, implied: ifLaunch * o }; },
      value, odds, comps, rows, trading, set_aside: setAside.sort((a, b) => b.tvl_usd - a.tvl_usd || bySlug(a, b)),
      ledger: { protocols: all.length, board: rows.length, comps: comps.length, priced_other: priced - comps.length, token_no_cap: all.filter(recordsToken).length - priced, set_aside: setAside.length },
    };
  }

  return { MODEL, TERMS, buildRadar, farmPlan, stepText, launchWindow, gasPerTx };
});
