// Token Launch Radar: value model, launch odds and farm economics. main.ts writes board.json with it and the page
// refits it in the browser: one computation. No protocol is scored by name; every coefficient is fitted on the snapshot.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RadarModel = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** Stated assumptions, not fitted; the page prints each. */
  const MODEL = {
    version: 'fitted-v6',
    ratio_clamp: [0.002, 50], // a comp's cap / TVL is clamped here
    cat_shrink: 8, // category effects shrink as if 8 more rows sat at the base
    growth_cap: 30, // 7-day change counted within +-30%
    odds_floor: 0.05, odds_cap: 0.95,
    boot: 200, seed: 20261114, // bootstrap refits and their fixed seed
    stop_q: 0.05, // stop rule: a week worse than 95% of the board's weeks
    ticket: 'pool', tickets: [1000, 5000, 25000], // 'pool': 0.02% of TVL, kept within $5,000-$50,000
    pool_share: 0.0002,
    share: 0.05, shares: [0.025, 0.05, 0.1], // part of the implied value assumed to go to depositors
    tbill: 0.04, // the ticket's risk-free yield
    farm_per_hour: 25, // FARM's floor per hands-on hour
  };
  // 'noise' is a control: a random number per protocol that the selection must reject.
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

  /** Solve A w = b (Gaussian elimination, partial pivoting). */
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

  /** A protocol's inputs: log TVL vs $100M, capped 7-day growth, log years listed, log chain count. */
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

  /** Held-out misses of a spec: leave-one-out, and by time (the older half prices the newer). */
  function heldOut(comps, dated, spec) {
    const loo = comps.map((c, i) => c.z - fitValue(comps.filter((_, j) => j !== i), spec).price(c.f, c.p.category));
    const half = dated.length >> 1, older = fitValue(dated.slice(0, half), spec);
    const wf = dated.slice(half).map((c) => c.z - older.price(c.f, c.p.category));
    const miss = (r) => Math.exp(median(r.map(Math.abs)));
    return { loo, wf, looMiss: miss(loo), wfMiss: miss(wf) };
  }

  /** Order-free term choice: of every subset, the lowest mean held-out error that a noise twin cannot beat on both (else the lowest). */
  function bestSubset(terms, score, errs) {
    const memo = new Map(), at = (c) => { const k = c.join(); if (!memo.has(k)) memo.set(k, score(c)); return memo.get(k); };
    const ok = (c) => { const [a, b] = errs(at(c)), [na, nb] = errs(at([...c, 'noise'])); return na >= a || nb >= b; };
    let best = null;
    for (let m = 0; m < 1 << terms.length; m++) {
      const c = terms.filter((_, i) => (m >> i) & 1), [a, b] = errs(at(c));
      const e = a + b + (ok(c) ? 0 : 1e9);
      if (!best || e < best.e) best = { c, e };
    }
    const flip = (t) => terms.filter((x) => (x === t) !== best.c.includes(x));
    return { cols: best.c, s: at(best.c), base: at([]), rows: [...terms.map((t) => ({ term: t, kept: best.c.includes(t), ok: ok(flip(t)), s: at(flip(t)) })), { term: 'noise', kept: false, ok: true, s: at([...best.c, 'noise']) }] };
  }

  function selectValueModel(comps, dated) {
    const pick = bestSubset(TERMS.filter((t) => t !== 'noise'), (c) => heldOut(comps, dated, Object.fromEntries(c.map((t) => [t, true]))), (h) => [h.looMiss, h.wfMiss]);
    const spec = Object.fromEntries(pick.cols.map((t) => [t, true])), best = pick.s;
    const tests = [{ term: 'flat', loo: pick.base.looMiss, wf: pick.base.wfMiss, kept: true }, ...pick.rows.map((r) => ({ term: r.term, loo: r.s.looMiss, wf: r.s.wfMiss, kept: r.kept, ok: r.ok }))];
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
      if (step.every((x) => Math.abs(x) < 1e-10)) break;
    }
    return w;
  }

  /**
   * Launch odds: "records a token" on years listed plus the terms bestSubset keeps (Brier, 5-fold and by time).
   * As a launch curve F, a tokenless protocol's odds are (F(late) - F(now)) / (1 - F(now)), late = the P95 age.
   */
  function oddsModel(pop) {
    // Category enters as its shrunk token rate (logit), from training rows only.
    let rate = null;
    const fitRate = (rows) => {
      const base = rows.reduce((s, r) => s + r.y, 0) / rows.length, m = new Map();
      for (const r of rows) { const e = m.get(r.c) ?? [0, 0]; e[0] += r.y; e[1]++; m.set(r.c, e); }
      rate = (c) => { const [k, n] = m.get(c) ?? [0, 0], q = (k + MODEL.cat_shrink * base) / (n + MODEL.cat_shrink); return Math.log(q / (1 - q)); };
      return rows;
    };
    const design = (cols) => (r) => [1, r.f.age, ...cols.map((t) => (t === 'category' ? rate(r.c) : r.f[t]))];
    const dot = (x, w) => x.reduce((t, v, i) => t + v * w[i], 0);
    const older = [...pop].sort((a, b) => (a.p.listed_at < b.p.listed_at ? -1 : a.p.listed_at > b.p.listed_at ? 1 : bySlug(a.p, b.p)));
    const half = older.length >> 1, newer = older.slice(half);
    const score = (cols) => {
      const d = design(cols), cv = [];
      for (let fold = 0; fold < 5; fold++) {
        const w = logistic(fitRate(pop.filter((_, i) => i % 5 !== fold)).map((r) => ({ x: d(r), y: r.y })));
        pop.forEach((r, i) => { if (i % 5 === fold) cv[i] = sigmoid(dot(d(r), w)); });
      }
      const wt = logistic(fitRate(older.slice(0, half)).map((r) => ({ x: d(r), y: r.y })));
      return { cv, brier: pop.reduce((s, r, i) => s + (cv[i] - r.y) ** 2, 0) / pop.length, time: newer.reduce((s, r) => s + (sigmoid(dot(d(r), wt)) - r.y) ** 2, 0) / newer.length };
    };
    const base = pop.reduce((s, r) => s + r.y, 0) / pop.length;
    const baseBrier = pop.reduce((s, r) => s + (r.y - base) ** 2, 0) / pop.length;
    const pick = bestSubset(['size', 'category', 'growth', 'chains'], score, (s) => [s.brier, s.time]), cols = pick.cols, best = pick.s;
    const tests = [{ term: 'age', brier: pick.base.brier, time: pick.base.time, kept: true }, ...pick.rows.map((r) => ({ term: r.term, brier: r.s.brier, time: r.s.time, kept: r.kept, ok: r.ok }))];
    // Calibration: the held-out predictions in five equal bins against what the peers actually record.
    const byP = pop.map((r, i) => [best.cv[i], r.y]).sort((a, b) => a[0] - b[0]);
    const calib = [0, 1, 2, 3, 4].map((k) => {
      const b = byP.slice(Math.floor((k * byP.length) / 5), Math.floor(((k + 1) * byP.length) / 5));
      return { n: b.length, said: b.reduce((s, x) => s + x[0], 0) / b.length, saw: b.reduce((s, x) => s + x[1], 0) / b.length };
    });
    const d = design(cols), w = logistic(fitRate(pop).map((r) => ({ x: d(r), y: r.y })));
    const next = rng(MODEL.seed + 1), ws = Array.from({ length: MODEL.boot }, () => logistic(fitRate(pop.map(() => pop[Math.floor(next() * pop.length)])).map((r) => ({ x: d(r), y: r.y }))));
    fitRate(pop);
    const sd = w.map((_, j) => { const m = ws.reduce((s, x) => s + x[j], 0) / ws.length; return Math.sqrt(ws.reduce((s, x) => s + (x[j] - m) ** 2, 0) / (ws.length - 1)); });
    const late = quantile(pop.map((r) => r.f.age), 0.95);
    const F = (f, c) => sigmoid(d({ f, c }).reduce((t, x, i) => t + x * w[i], 0));
    const odds = (f, c) => {
      const now = F(f, c), end = F({ ...f, age: Math.max(late, f.age) }, c);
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

  /** Refit the kept value terms on resampled comps: coefficient spread and each row's P10-P90 rank. */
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

  // Non-EVM chains are listed in the playbook; others count as EVM.
  const chainClass = (c) => (c === 'Ethereum' ? 'eth' : c === 'Bitcoin' ? 'btc' : c === 'Solana' ? 'sol' : BOOK.non_evm.includes(c) ? 'alt' : 'evm');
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

  // Plan wording is data (lib/playbook.json, via data.js); every number is model.
  let BOOK = null;
  const fill = (s, o) => s.replace(/\{(\w+)\}/g, (_, k) => o[k]), nm = (c) => BOOK.names[c] ?? c;

  /** Tagged, costed steps; net = drop - gas - T-bill forgone. */
  function farmPlan(p, v, size = MODEL.ticket, share = MODEL.share) {
    const ticket = size === 'pool' ? clamp(Math.round((p.tvl_usd * MODEL.pool_share) / 100) * 100, 5000, 50000) : size;
    const kind = BOOK.kinds[p.category] ?? 'vault', play = BOOK.plays[kind], coreTx = play.tx, weekTx = play.weekTx;
    const n = p.name, c = p.chains[0] ?? 'its main chain', g = gasPerTx(c), D = usd(ticket);
    const words = (s) => fill(s, { n, own: own(n), c: nm(c), D, gas: cents(gas * 1.25), tvl: short(p.tvl_usd) });
    const weeks = WEEKS[v.window];
    const second = p.chains.slice(1).find((x) => gasPerTx(x) < 1) ?? null;
    const gas = (coreTx + weeks * weekTx + 3) * g + (second ? coreTx * gasPerTx(second) : 0) + 2;
    // A yield-bearing deposit matches the T-bill; idle ones forgo it.
    const earns = !play.idle;
    const opp = earns ? 0 : (ticket * MODEL.tbill * weeks * 7) / 365;
    // 7-day growth counts here, not in the price: you split the drop with next week's pool.
    const pool = p.tvl_usd * (1 + clamp(p.change_7d ?? 0, -MODEL.growth_cap, MODEL.growth_cap) / 100);
    const drop = (v.implied * share * ticket) / (pool + ticket);
    const minutes = 10 + 15 + 10 + 15 + (kind === 'rwa' ? 30 : 15) + (second ? 15 : 0) + weeks * 10 + weeks * 5 + 15 + 15 + 10;
    const net = drop - gas - opp, hours = minutes / 60, perHour = net / hours;
    // A week already past the stop line would end the plan on day one: never FARM until TVL steadies.
    const tripped = p.change_7d !== null && p.change_7d / 100 <= v.stop;
    const verdict = net <= 0 ? 'SKIP' : perHour < MODEL.farm_per_hour || tripped ? 'MARGINAL' : 'FARM';
    const reason = fill(BOOK.why[verdict === 'FARM' ? 'farm' : net > 0 && tripped ? 'stop' : net > 0 ? 'slow' : gas >= drop ? 'gas' : 'tbill'], { h: usd(MODEL.farm_per_hour) });
    const netAt = (T) => (v.implied * share * T) / (pool + T) - gas - (earns ? 0 : (T * MODEL.tbill * weeks * 7) / 365);
    const breakEven = [250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000].find((T) => netAt(T) > 0) ?? null;
    const day = (n) => new Date(Date.parse(`${v.start}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
    const end = day(weeks * 7);
    const S = BOOK.steps, why = v.family ? fill(S.family, { fam: v.family.name, sym: v.family.symbol }) : v.parent ? words(S.parent) : v.module ? fill(S.module, { n, c: v.module }) : '';
    const steps = [
      { tag: 'Setup', do: fill(S.setup, { w: { sol: 'Solana', btc: 'Bitcoin', alt: nm(c) }[chainClass(c)] ?? 'EVM' }), cost: '$0', time: '10 min' },
      { tag: 'Verify', do: words(S.verify) + why, cost: '$0', time: '15 min' },
      { tag: 'Check', do: words(S.check), cost: '$0', time: '10 min' },
      { tag: 'Fund', do: words(BOOK.fund[chainClass(c)]), cost: `about $1 to $3 withdrawal fee`, time: '15 min' },
      { tag: 'Enter', do: `${words(play.enter)} Send a $100 test first.`, cost: `${cents(coreTx * g)} gas (${coreTx} tx); ${play.fee}`, time: kind === 'rwa' ? '1 to 3 days, then 30 min' : '15 min' },
    ];
    if (second) steps.push({ tag: 'Spread', do: fill(S.spread, { own: own(n), second: nm(second), k: p.chains.length }), cost: `${cents(coreTx * gasPerTx(second))} gas`, time: '15 min' });
    steps.push(
      { tag: 'Cadence', do: `${words(play.weekly)} Mondays from ${v.start} to ${end} (${weeks} weeks, ${v.window.toLowerCase()} window).`, cost: weekTx ? `${cents(weekTx * g)} a week, ${cents(weeks * weekTx * g)} in all` : 'no gas', time: `10 min a week for ${weeks} weeks` },
      { tag: 'Watch', do: fill(S.watch, { n, floor: short(p.tvl_usd * (1 + v.stop)), pct: (v.stop * 100).toFixed(1), tvl: short(p.tvl_usd) }), cost: '$0', time: '5 min a week' },
      { tag: 'Exit', do: fill(S.exit, { own: own(n), end }), cost: `${cents(3 * g)} gas`, time: '25 min' },
      { tag: 'Record', do: words(S.record), cost: '$0', time: '15 min in all' },
      { tag: 'Budget', do: fill(S.budget, { D, weeks, drop: cents(drop), pct: (share * 100).toFixed(1), gas: cents(gas), idle: earns ? S.earns : fill(S.forgo, { rate: MODEL.tbill * 100, opp: cents(opp) }), net: (net < 0 ? '-' : '') + cents(Math.abs(net)), hours: hours.toFixed(1), verdict, reason, pays: breakEven ? fill(S.pays, { t: usd(breakEven) }) : S.nopay }), cost: `${cents(gas + opp)} in all`, time: `${hours.toFixed(1)} h over ${weeks} weeks` },
    );
    return { kind, chain: nm(c), second, ticket, share, weeks, drop, gas, opp, net, hours, perHour, verdict, reason, breakEven, end, steps };
  }
  const stepText = (s) => `${s.tag}: ${s.do} Cost: ${s.cost}. Time: ${s.time}.`;

  // the radar

  function buildRadar(snapshot, playbook) {
    BOOK = playbook;
    const asOf = snapshot.as_of, watch = new Set(snapshot.watchlist), all = [...snapshot.protocols].sort(bySlug);
    const dated = all.map((p) => ageDays(asOf, p.listed_at)).filter((a) => a !== null);
    // Family (a same-brand token, or a parent on record) is flagged, not priced.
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
    // Nested: terms chosen on the older half price the newer half.
    const hv = compsDated.length >> 1, nv = selectValueModel(compsDated.slice(0, hv), compsDated.slice(0, hv));
    value.nested = Math.exp(median(compsDated.slice(hv).map((c) => Math.abs(c.z - nv.fit.price(c.f, c.p.category)))));
    const pop = all.filter((p) => p.listed_at && !setAsideReason(p)).sort(bySlug).map(withF)
      .map((r) => ({ ...r, c: r.p.category, y: recordsToken(r.p) ? 1 : 0, years: ageDays(asOf, r.p.listed_at) / 365.25 }));
    const odds = oddsModel(pop);

    const candidates = [], setAside = [];
    for (const p of all) {
      if (recordsToken(p)) continue;
      const reason = watch.has(p.slug) ? null : setAsideReason(p);
      if (reason) setAside.push({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason });
      else candidates.push(p);
    }
    // Stop rule and calendar from the snapshot: its weekly changes and its date.
    const stop = clamp(quantile(candidates.map((p) => p.change_7d).filter((x) => x !== null), MODEL.stop_q) / 100, -0.5, -0.05);
    const d0 = new Date(`${asOf}T00:00:00Z`);
    d0.setUTCDate(d0.getUTCDate() + ((8 - d0.getUTCDay()) % 7 || 7));
    const start = d0.toISOString().slice(0, 10);
    const scored = candidates.map((p) => {
      const f = features(p, ctx), age = ageDays(asOf, p.listed_at);
      const logMult = value.fit.price(f, p.category);
      const ifLaunch = Math.round(p.tvl_usd * Math.exp(logMult));
      const sib = sibling(p), family = sib ? { name: sib.name, symbol: sib.symbol ?? sib.gecko_id } : null;
      const launchOdds = r4(odds.odds(f, p.category));
      const implied = Math.max(1, Math.round(ifLaunch * launchOdds));
      return { p, f, age, logMult, ifLaunch, family, parent: parent(p), launchOdds, implied, window: launchWindow(age), stop, start, module: p.category === 'Chain' ? null : p.chains.find((c) => brandOf(c).length > 3 && brandOf(c) === brandOf(p.name)) ?? null };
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
          log_multiple: r4(v.logMult), family_token: v.family, parent_on_record: v.parent, chain_module: v.module,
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
      priceOf: (p) => { const f = features(p, ctx), ifLaunch = p.tvl_usd * Math.exp(value.fit.price(f, p.category)), o = odds.odds(f, p.category); return { odds: o, implied: ifLaunch * o }; },
      value, odds, comps, rows, trading, set_aside: setAside.sort((a, b) => b.tvl_usd - a.tvl_usd || bySlug(a, b)),
      ledger: { protocols: all.length, board: rows.length, comps: comps.length, priced_other: priced - comps.length, token_no_cap: all.filter(recordsToken).length - priced, set_aside: setAside.length },
    };
  }

  return { MODEL, TERMS, buildRadar, farmPlan, stepText, launchWindow, gasPerTx };
});
