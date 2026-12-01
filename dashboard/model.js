// Token Launch Radar model: value, launch odds and farm plans, run by main.ts and by the page.
// No protocol is scored by name; every coefficient is fitted on the snapshot.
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
  // 'noise' is a control: a random number per protocol the selection must reject.
  const TERMS = ['size', 'category', 'growth', 'age', 'chains', 'noise'];

  // The house's watchlist product rule, applied at every TVL.
  const PRODUCT = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
  const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
  const WRAPPED = /\b(wrapped|staked|staking)\b/i;
  const EXCHANGE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/;
  function setAsideReason(p) {
    if (PRODUCT.has(p.category)) return `${p.category} category`;
    if (VERSIONED.test(p.name)) return 'Versioned name (a release)';
    if (WRAPPED.test(p.name)) return 'Wrapped or staked product';
    if (EXCHANGE.test(p.name)) return 'Exchange-branded product';
    return null;
  }

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  const bySlug = (a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
  const byListed = (a, b) => (a.p.listed_at < b.p.listed_at ? -1 : a.p.listed_at > b.p.listed_at ? 1 : bySlug(a.p, b.p));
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

  /** Inputs: log TVL vs $100M, capped 7-day growth, log years listed, log chain count. */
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

  /** Least squares of log(cap / TVL) on the terms `spec` names; category, if kept, as a shrunk residual mean. */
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

  /** Order-free choice: of every subset, the lowest mean held-out error that noise cannot improve on both (else the lowest). */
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
    return { cols: best.c, clean: ok(best.c), s: at(best.c), base: at([]), rows: [...terms.map((t) => ({ term: t, kept: best.c.includes(t), ok: ok(flip(t)), s: at(flip(t)) })), { term: 'noise', kept: false, ok: true, s: at([...best.c, 'noise']) }] };
  }

  function selectValueModel(comps, dated) {
    const pick = bestSubset(TERMS.filter((t) => t !== 'noise'), (c) => heldOut(comps, dated, Object.fromEntries(c.map((t) => [t, true]))), (h) => [h.looMiss, h.wfMiss]);
    const spec = Object.fromEntries(pick.cols.map((t) => [t, true])), best = pick.s;
    const tests = [{ term: 'flat', loo: pick.base.looMiss, wf: pick.base.wfMiss, kept: true }, ...pick.rows.map((r) => ({ term: r.term, loo: r.s.looMiss, wf: r.s.wfMiss, kept: r.kept, ok: r.ok }))];
    const q = [0.1, 0.25, 0.75, 0.9].map((x) => quantile(best.loo, x));
    const inside = (lo, hi) => best.wf.filter((r) => r >= lo && r <= hi).length / best.wf.length;
    return { spec, tests, clean: pick.clean, fit: fitValue(comps, spec), q, flat: tests[0], held: best, cover50: inside(q[1], q[2]), cover80: inside(q[0], q[3]) };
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

  /** Odds: "records a token" on years listed + kept terms; as a launch curve F, (F(late) - F(now)) / (1 - F(now)), late = P95 age. */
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
    const mean = (P) => P.reduce((s, r) => s + r.y, 0) / P.length;
    const scoreOn = (P) => (cols) => {
      const d = design(cols), cv = [], older = [...P].sort(byListed), half = older.length >> 1, newer = older.slice(half);
      for (let fold = 0; fold < 5; fold++) {
        const w = logistic(fitRate(P.filter((_, i) => i % 5 !== fold)).map((r) => ({ x: d(r), y: r.y })));
        P.forEach((r, i) => { if (i % 5 === fold) cv[i] = sigmoid(dot(d(r), w)); });
      }
      const wt = logistic(fitRate(older.slice(0, half)).map((r) => ({ x: d(r), y: r.y })));
      return { cv, brier: P.reduce((s, r, i) => s + (cv[i] - r.y) ** 2, 0) / P.length, time: newer.reduce((s, r) => s + (sigmoid(dot(d(r), wt)) - r.y) ** 2, 0) / newer.length, base: newer.reduce((s, r) => s + (r.y - mean(older.slice(0, half))) ** 2, 0) / newer.length };
    };
    const base = mean(pop), baseBrier = pop.reduce((s, r) => s + (r.y - base) ** 2, 0) / pop.length;
    const T = ['size', 'category', 'growth', 'chains'], errs = (s) => [s.brier, s.time], pick = bestSubset(T, scoreOn(pop), errs), cols = pick.cols, best = pick.s;
    // Nested: terms picked on the older half alone, scored on the newer half they never saw.
    const blind = bestSubset(T, scoreOn([...pop].sort(byListed).slice(0, pop.length >> 1)), errs).cols, nested = scoreOn(pop)(blind).time;
    const tests = [{ term: 'age', brier: pick.base.brier, time: pick.base.time, kept: true }, ...pick.rows.map((r) => ({ term: r.term, brier: r.s.brier, time: r.s.time, kept: r.kept, ok: r.ok }))];
    // Calibration: held-out predictions by fifth against what the peers record.
    const byP = pop.map((r, i) => [best.cv[i], r.y]).sort((a, b) => a[0] - b[0]);
    const calib = [0, 1, 2, 3, 4].map((k) => {
      const b = byP.slice(Math.floor((k * byP.length) / 5), Math.floor(((k + 1) * byP.length) / 5));
      return { n: b.length, said: b.reduce((s, x) => s + x[0], 0) / b.length, saw: b.reduce((s, x) => s + x[1], 0) / b.length };
    });
    const d = design(cols), w = logistic(fitRate(pop).map((r) => ({ x: d(r), y: r.y })));
    const next = rng(MODEL.seed + 1), ws = Array.from({ length: MODEL.boot }, () => [logistic(fitRate(pop.map(() => pop[Math.floor(next() * pop.length)])).map((r) => ({ x: d(r), y: r.y }))), rate]);
    fitRate(pop);
    const R0 = rate, sd = w.map((_, j) => { const m = ws.reduce((s, x) => s + x[0][j], 0) / ws.length; return Math.sqrt(ws.reduce((s, x) => s + (x[0][j] - m) ** 2, 0) / (ws.length - 1)); });
    const late = quantile(pop.map((r) => r.f.age), 0.95);
    const F = (f, c, W, rt) => { rate = rt; return sigmoid(dot(d({ f, c }), W)); };
    // Each draw keeps its own weights and category rates: rank ranges carry the odds' uncertainty.
    const odds = (f, c, W = w, rt = R0) => {
      const now = F(f, c, W, rt), end = F({ ...f, age: Math.max(late, f.age) }, c, W, rt);
      return clamp((end - now) / (1 - now), MODEL.odds_floor, MODEL.odds_cap);
    };
    return { w, sd, cols, tests, clean: pick.clean, odds, draw: (b, f, c) => odds(f, c, ...ws[b]), calib, brier: best.brier, time: best.time, baseBrier, baseTime: best.base, nested, blind, n: pop.length };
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

  /** Refit value and odds on resamples: coefficient spread, each row's P10-P90 rank. */
  function bootstrap(comps, spec, scored, odds) {
    const next = rng(MODEL.seed), ws = [], ranks = scored.map(() => []);
    for (let b = 0; b < MODEL.boot; b++) {
      const fit = fitValue(comps.map(() => comps[Math.floor(next() * comps.length)]), spec);
      ws.push(fit.w);
      scored.map((s, i) => [s.p.tvl_usd * Math.exp(fit.price(s.f, s.p.category)) * odds.draw(b, s.f, s.p.category), i])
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

  // Plan wording comes from the playbook; every number from here.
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
    // Minutes: setup to fund 50, enter, spread, 15 a week, exit and record 40.
    const minutes = 90 + (kind === 'rwa' ? 30 : 15) + (second ? 15 : 0) + weeks * 15;
    const net = drop - gas - opp, hours = minutes / 60, perHour = net / hours;
    // A week past the stop line would end the plan on day one: no FARM until TVL steadies.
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
    // Family: a same-brand token sets a row aside (flagged on the watchlist); a parent is flagged.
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
    const compsDated = comps.filter((c) => c.p.listed_at).sort(byListed);
    const value = selectValueModel(comps, compsDated);
    // Nested: terms chosen on the older half price the newer half.
    const hv = compsDated.length >> 1, nv = selectValueModel(compsDated.slice(0, hv), compsDated.slice(0, hv));
    value.blind = Object.keys(nv.spec);
    value.nested = Math.exp(median(compsDated.slice(hv).map((c) => Math.abs(c.z - nv.fit.price(c.f, c.p.category)))));
    const pop = all.filter((p) => p.listed_at && !setAsideReason(p)).sort(bySlug).map(withF)
      .map((r) => ({ ...r, c: r.p.category, y: recordsToken(r.p) ? 1 : 0 }));
    const odds = oddsModel(pop);

    const candidates = [], setAside = [], aside = (p, reason, radar) => setAside.push({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason, radar });
    // Past the house rule: the brand's token trades, or the name holds a traded ticker (stHYPE).
    const syms = new Set(all.map((p) => p.symbol)), held = (p) => p.name.split(' ').find((w) => /^[a-z]{1,3}[A-Z]/.test(w) && syms.has(w.replace(/^[a-z]+/, '')));
    for (const p of all) {
      if (recordsToken(p)) continue;
      const s = sibling(p), house = setAsideReason(p), own = s ? `Brand token trades: ${s.symbol ?? s.gecko_id} (${s.name})` : held(p) && `Receipt of a traded token: ${held(p)}`;
      if (!watch.has(p.slug) && (house || own)) aside(p, house || own, !house);
      else candidates.push(p);
    }
    const firsts = [];
    const scored = candidates.map((p) => {
      const f = features(p, ctx), age = ageDays(asOf, p.listed_at);
      const logMult = value.fit.price(f, p.category);
      const ifLaunch = Math.round(p.tvl_usd * Math.exp(logMult));
      const sib = sibling(p), family = sib ? { name: sib.name, symbol: sib.symbol ?? sib.gecko_id } : null;
      const launchOdds = r4(odds.odds(f, p.category));
      const implied = Math.max(1, Math.round(ifLaunch * launchOdds));
      return { p, f, age, logMult, ifLaunch, family, parent: parent(p), launchOdds, implied, window: launchWindow(age), module: p.category === 'Chain' ? null : p.chains.find((c) => brandOf(c).length > 3 && brandOf(c) === brandOf(p.name)) ?? null };
    }).sort((a, b) => b.implied - a.implied || bySlug(a.p, b.p)).filter((v) => {
      // One launch per team: a brand's later listing on a shared chain is set aside.
      const l = firsts.find((x) => brandOf(x.p.name).length > 2 && brandOf(x.p.name) === brandOf(v.p.name) && x.p.chains.some((c) => v.p.chains.includes(c)));
      return !l || watch.has(v.p.slug) ? firsts.push(v) : aside(v.p, `Another listing of ${l.p.name}: one launch, ranked once`, true) && false;
    });
    // Stop rule and calendar from the snapshot.
    const stop = clamp(quantile(scored.map((v) => v.p.change_7d).filter((x) => x !== null), MODEL.stop_q) / 100, -0.5, -0.05);
    const d0 = new Date(`${asOf}T00:00:00Z`);
    d0.setUTCDate(d0.getUTCDate() + ((8 - d0.getUTCDay()) % 7 || 7));
    const start = d0.toISOString().slice(0, 10);
    const boot = bootstrap(comps, value.spec, scored, odds);
    value.sd = boot.sd;
    const band = (x) => { const [p10, p25, p75, p90] = value.q.map((q) => Math.max(1, Math.round(x * Math.exp(q)))); return { p10, p25, p75, p90 }; };
    const c2 = (x) => Math.round(x * 100) / 100;
    const rows = scored.map((v, i) => {
      const p = v.p, plan = farmPlan(p, Object.assign(v, { stop, start }));
      return {
        rank: i + 1, rank_range: boot.range[i], slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, change_7d: p.change_7d,
        listed_at: p.listed_at, age_days: v.age, on_watchlist: watch.has(p.slug), token_status: 'pre-token', launch_window: v.window,
        value_if_launch_usd: v.ifLaunch, launch_odds: v.launchOdds, implied_value_usd: v.implied,
        band_usd: band(v.implied),
        model: {
          log_multiple: r4(v.logMult), family_token: v.family, parent_on_record: v.parent, chain_module: v.module,
          parts: [['base', r4(value.fit.w[0])], ...value.fit.cols.map((t, j) => [t, r4(value.fit.w[j + 1] * v.f[t])]), ...(value.spec.category ? [['category', r4(value.fit.effect[p.category] ?? 0)]] : [])],
        },
        farm: { kind: plan.kind, ticket_usd: plan.ticket, drop_share: plan.share, weeks: plan.weeks, modelled_drop_usd: c2(plan.drop), gas_usd: c2(plan.gas), tbill_usd: c2(plan.opp), net_usd: c2(plan.net), hours: Math.round(plan.hours * 10) / 10, net_per_hour_usd: c2(plan.perHour), verdict: plan.verdict, reason: plan.reason, break_even_ticket_usd: plan.breakEven, stop_pct: r4(stop * 100), start_date: start, end_date: plan.end },
        farm_steps: plan.steps.map(stepText),
      };
    });
    const priced = all.filter((p) => recordsToken(p) && p.mcap_usd > 0).length;
    const compSet = new Set(comps.map((c) => c.p.slug));
    const trading = all.filter(recordsToken).map((p) => ({ slug: p.slug, name: p.name, symbol: p.symbol, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, comp: compSet.has(p.slug) }));
    return {
      as_of: asOf, source: snapshot.source, floor_usd: snapshot.floor_usd, model: MODEL, stop, start,
      // Reprice an edited record for the what-if rows: same fit and odds, no refit.
      priceOf: (p) => { const f = features(p, ctx), ifLaunch = p.tvl_usd * Math.exp(value.fit.price(f, p.category)), o = odds.odds(f, p.category); return { odds: o, implied: ifLaunch * o }; },
      value, odds, comps, rows, trading, set_aside: setAside.sort((a, b) => b.tvl_usd - a.tvl_usd || bySlug(a, b)),
      ledger: { protocols: all.length, board: rows.length, comps: comps.length, priced_other: priced - comps.length, token_no_cap: all.filter(recordsToken).length - priced, set_aside: setAside.length },
    };
  }

  return { MODEL, buildRadar, farmPlan, launchWindow };
});
