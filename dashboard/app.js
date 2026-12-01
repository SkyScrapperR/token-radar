// Token Launch Radar, the page: refits the radar from data.js with model.js, checks every row against board.json,
// and renders the board, a detail view per protocol, the token and set-aside lists and the method.
(function () {
  'use strict';
  const M = window.RadarModel, snap = window.RADAR_SNAPSHOT, main = document.getElementById('main');
  if (!M || !snap || !window.RADAR_PLAYBOOK) { main.textContent = 'No data: run node main.ts first.'; return; }
  const R = M.buildRadar(snap, window.RADAR_PLAYBOOK), rows = R.rows, md = R.model, val = R.value, odd = R.odds;
  const bySlug = new Map(rows.map((r) => [r.slug, r]));
  const written = window.RADAR_BOARD || [];
  const matching = written.filter(([s, k, v]) => bySlug.get(s)?.rank === k && bySlug.get(s).implied_value_usd === v).length;
  const ordered = rows.every((r, i) => r.rank === i + 1 && (i === 0 || r.implied_value_usd <= rows[i - 1].implied_value_usd));
  const onList = rows.filter((r) => r.on_watchlist).length, L = R.ledger;
  const ledgerSum = L.board + L.comps + L.priced_other + L.token_no_cap + L.set_aside;

  // formatting
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const money = (x) => (x >= 1e9 ? `$${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `$${(x / 1e6).toFixed(1)}M` : x >= 1e4 ? `$${Math.round(x / 1e3)}K` : `$${Math.round(x).toLocaleString('en-US')}`);
  const signed = (x) => `${x < 0 ? '−' : '+'}$${Math.abs(x) < 100 ? Math.abs(x).toFixed(2) : Math.round(Math.abs(x)).toLocaleString('en-US')}`;
  const pct = (x) => (x === null ? '—' : `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(1)}%`);
  const trend = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : '');
  const share = (x) => `${Math.round(x * 100)}%`;
  const times = (x) => `×${x < 10 ? x.toFixed(2) : x.toFixed(1)}`;
  const span = (d) => (d === null ? 'undated' : d < 60 ? `${d} d` : d < 730 ? `${Math.round(d / 30.44)} mo` : `${(d / 365.25).toFixed(1)} y`);
  const table = (cls, head, body) => `<table class="${cls}"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const chip = (t, cls) => `<span class="chip ${cls}">${t}</span>`;
  const verdictChip = (v) => chip(v, v.toLowerCase());
  const tier = (r) => (r.on_watchlist ? chip('Watchlist', 'watch') : r.tvl_usd < R.floor_usd ? chip('Early', 'early') : '');
  const warns = (r) => [r.model.family_token && `Sibling ${esc(r.model.family_token.symbol)}`, r.model.parent_on_record && 'Has parent', r.model.chain_module && 'Chain app'].filter(Boolean);
  const flags = (r) => tier(r) + warns(r).map((w) => chip(w, 'warn')).join('');
  const vOf = (r) => ({ implied: r.implied_value_usd, window: r.launch_window, family: r.model.family_token, parent: r.model.parent_on_record, module: r.model.chain_module, stop: R.stop, start: R.start });

  // state and shell
  const S = { ticket: md.ticket, share: md.share };
  const tl = (t) => (t === 'pool' ? 'pool-sized tickets' : money(t));
  let plans = new Map();
  const replan = () => { plans = new Map(rows.map((r) => [r.slug, M.farmPlan(r, vOf(r), S.ticket, S.share)])); };
  replan();
  const TABS = [['', 'Board', rows.length], ['tokens', 'Token on record', R.trading.length], ['aside', 'Set aside', R.set_aside.length], ['method', 'Method', '']];
  const tabs = (on) => { document.getElementById('tabs').innerHTML = TABS.map(([k, t, n]) => `<a href="#/${k}" class="tab${k === on ? ' on' : ''}">${t} <span>${n}</span></a>`).join(''); };
  document.getElementById('meta').innerHTML = `DefiLlama snapshot <b>${R.as_of}</b> · model ${md.version}, refitted in this page`;
  // Fixed prose lives in the playbook (data.js); every figure in it is filled from here.
  const copy = (k, o) => esc(window.RADAR_PLAYBOOK.copy[k].replace(/\{(\w+)\}/g, (_, x) => o[x]));
  document.getElementById('foot').innerHTML = copy('foot', { source: R.source });

  const checks = [
    [matching === rows.length && written.length === rows.length, `this table = board.json: ${matching}/${rows.length} rows refitted here`],
    [ordered, `ranks 1–${rows.length}, values never rise`],
    [onList === snap.watchlist.length, `watchlist ${onList}/${snap.watchlist.length}`],
    [ledgerSum === L.protocols, `ledger ${ledgerSum}/${L.protocols} protocols`],
    [((n) => n.loo >= val.held.looMiss || n.wf >= val.held.wfMiss)(val.tests.at(-1)) && ((n) => n.brier >= odd.brier || n.time >= odd.time)(odd.tests.at(-1)), `${L.comps} comps, ${val.tests.filter((t) => t.kept).length - 1}/${val.tests.length - 2} terms kept, noise rejected`],
  ];
  const strip = () => `<p class="checks">${checks.map(([ok, t]) => `<span class="${ok ? 'ok' : 'bad'}">${ok ? '✓' : '✗'} ${t}</span>`).join('')}</p>`;

  // board
  const SORTS = {
    rank: [(r) => r.rank, 1], name: [(r) => r.name.toLowerCase(), 1], tvl: [(r) => r.tvl_usd, -1], d7: [(r) => r.change_7d ?? -999, -1],
    age: [(r) => r.age_days ?? -1, -1], odds: [(r) => r.launch_odds, -1], ifl: [(r) => r.value_if_launch_usd, -1], value: [(r) => r.implied_value_usd, -1],
    net: [(r) => plans.get(r.slug).net, -1], hour: [(r) => plans.get(r.slug).perHour, -1],
  };
  const COLS = [['rank', '#'], ['name', 'Protocol'], ['tvl', 'TVL'], ['d7', '7d'], ['age', 'No token for'], ['odds', 'Launch odds'], ['ifl', 'If it launches'], ['value', 'Implied value · P25–P75'], ['net', 'Verdict · net'], ['hour', 'Net / hour']];
  const tally = (key) => { const m = new Map(); for (const r of rows) for (const k of key(r)) m.set(k, (m.get(k) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)); };
  const CATS = tally((r) => [r.category || 'Uncategorised']), CHAINS = tally((r) => r.chains).slice(0, 40);
  const TIERS = { '': 'All', watch: 'Watchlist', early: 'Early', off: 'Off-list' };
  const tierOf = (r) => (r.on_watchlist ? 'watch' : r.tvl_usd < R.floor_usd ? 'early' : 'off');

  function readQ(q) {
    const sort = SORTS[q.get('sort')] ? q.get('sort') : 'rank';
    return { q: q.get('q') || '', cat: q.get('cat') || '', chain: q.get('chain') || '', tier: q.get('tier') || '', verdict: q.get('verdict') || '', sort, dir: q.get('dir') === 'asc' ? 1 : q.get('dir') === 'desc' ? -1 : SORTS[sort][1] };
  }
  function writeQ(f) {
    const q = new URLSearchParams();
    for (const k of ['q', 'cat', 'chain', 'tier', 'verdict']) if (f[k]) q.set(k, f[k]);
    if (f.sort !== 'rank' || f.dir !== 1) { q.set('sort', f.sort); q.set('dir', f.dir === 1 ? 'asc' : 'desc'); }
    if (S.ticket !== md.ticket) q.set('ticket', S.ticket);
    if (S.share !== md.share) q.set('share', S.share);
    history.replaceState(null, '', `#/${q.toString() ? `?${q}` : ''}`);
  }
  const seg = (name, items, on) => `<fieldset class="seg"><legend>${items.legend}</legend>${items.list.map(([v, t]) => `<label><input type="radio" name="${name}" value="${v}"${String(v) === String(on) ? ' checked' : ''}><span>${t}</span></label>`).join('')}</fieldset>`;

  function board(q) {
    tabs('');
    S.ticket = q.get('ticket') === 'pool' ? 'pool' : md.tickets.includes(+q.get('ticket')) ? +q.get('ticket') : md.ticket;
    S.share = md.shares.includes(+q.get('share')) ? +q.get('share') : md.share;
    replan();
    const f = readQ(q), flat = val.flat, last = val.held;
    const counts = () => ['FARM', 'MARGINAL', 'SKIP'].map((v) => rows.filter((r) => plans.get(r.slug).verdict === v).length);
    const opt = (v, t2, on) => `<option value="${esc(v)}"${on ? ' selected' : ''}>${esc(t2)}</option>`;
    const parts = [['Ranked', L.board, 'c1'], ['Traded comps', L.comps, 'c2'], ['Other priced tokens', L.priced_other, 'c3'], ['Token, no market cap', L.token_no_cap, 'c4'], ['Set aside by rule', L.set_aside, 'c5']];
    main.innerHTML = `
      <section class="head"><h1>${rows.length} protocols record no token. Here is what each launch could be worth.</h1>
      <p class="lede"><b>Implied value = value if it launches × launch odds.</b> ${copy('board', { comps: L.comps, odds: odd.cols.reduce((s, t) => `${s}, ${TERM[t].toLowerCase()}`, 'years listed') })}</p></section>
      ${strip()}
      <dl class="kpis">
        <div><dt>Ranked, no token yet</dt><dd>${rows.length}</dd><small>${onList} watchlist · ${rows.filter((r) => tierOf(r) === 'early').length} early · ${rows.filter((r) => tierOf(r) === 'off').length} off-list</small></div>
        <div><dt>Does the price hold on newer tokens?</dt><dd>${times(last.wfMiss)}</dd><small>vs ${times(flat.wf)} for a flat cap/TVL multiple</small></div>
        <div><dt>Is the printed range honest?</dt><dd>${share(val.cover50)} · ${share(val.cover80)}</dd><small>newer tokens inside P25–P75 · P10–P90</small></div>
        <div><dt>Do the odds beat the base rate?</dt><dd>${odd.brier.toFixed(3)} · ${odd.time.toFixed(3)}</dd><small>Brier 5-fold · by time, vs ${odd.baseBrier.toFixed(3)} base rate</small></div>
        <div><dt>Worth farming at ${tl(S.ticket)}?</dt><dd id="kfarm">${counts()[0]}</dd><small id="kmix">${counts()[1]} marginal · ${counts()[2]} skip</small></div>
      </dl>
      <div class="ledger">${parts.map(([, k, c]) => `<i class="${c}" style="flex:${k}"></i>`).join('')}</div>
      <p class="legend">${parts.map(([n, k, c]) => `<span><i class="${c}"></i>${n} ${k}</span>`).join('')}<a href="#/method">How it is fitted →</a></p>
      <form class="filters" id="filters" onsubmit="return false">
        <label class="wide">Search<input type="search" name="q" value="${esc(f.q)}" placeholder="Protocol or chain"></label>
        <label>Category<select name="cat">${opt('', 'All categories', !f.cat)}${CATS.map(([c, n]) => opt(c, `${c} (${n})`, f.cat === c)).join('')}</select></label>
        <label>Chain<select name="chain">${opt('', 'All chains', !f.chain)}${CHAINS.map(([c, n]) => opt(c, `${c} (${n})`, f.chain === c)).join('')}</select></label>
        ${seg('tier', { legend: 'Tier', list: Object.entries(TIERS) }, f.tier)}
        ${seg('verdict', { legend: 'Verdict', list: [['', 'Any'], ['FARM', 'Farm'], ['MARGINAL', 'Marginal'], ['SKIP', 'Skip']] }, f.verdict)}
        ${seg('ticket', { legend: 'Ticket', list: [['pool', 'Pool'], ...md.tickets.map((x) => [x, money(x)])] }, S.ticket)}
        ${seg('share', { legend: 'Drop share', list: md.shares.map((x) => [x, `${x * 100}%`]) }, S.share)}
      </form>
      <div id="results"></div>`;
    const form = document.getElementById('filters');
    const update = () => {
      const d = new FormData(form);
      Object.assign(f, { q: d.get('q') || '', cat: d.get('cat') || '', chain: d.get('chain') || '', tier: d.get('tier') || '', verdict: d.get('verdict') || '' });
      const tk = d.get('ticket') === 'pool' ? 'pool' : +d.get('ticket'), sh = +d.get('share');
      if (tk !== S.ticket || sh !== S.share) {
        Object.assign(S, { ticket: tk, share: sh }); replan();
        const c = counts();
        document.getElementById('kfarm').textContent = c[0];
        document.getElementById('kmix').textContent = `${c[1]} marginal · ${c[2]} skip`;
        document.querySelector('.kpis div:last-child dt').textContent = `Worth farming at ${tl(S.ticket)}?`;
      }
      writeQ(f); results(f);
    };
    form.addEventListener('input', update);
    form.addEventListener('change', update);
    results(f);
  }

  function results(f) {
    const needle = f.q.trim().toLowerCase(), [key] = SORTS[f.sort];
    const list = rows.filter((r) => (!needle || `${r.name} ${r.category} ${r.chains.join(' ')}`.toLowerCase().includes(needle)) &&
      (!f.cat || (r.category || 'Uncategorised') === f.cat) && (!f.chain || r.chains.includes(f.chain)) &&
      (!f.tier || tierOf(r) === f.tier) && (!f.verdict || plans.get(r.slug).verdict === f.verdict))
      .sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * f.dir || a.rank - b.rank; });
    const top = rows[0].band_usd.p75;
    const head = COLS.map(([k, t]) => `<th class="c-${k}"${f.sort === k ? ` aria-sort="${f.dir === 1 ? 'ascending' : 'descending'}"` : ''}><button type="button" data-sort="${k}">${t}<i>${f.sort === k ? (f.dir === 1 ? '▲' : '▼') : '↕'}</i></button></th>`).join('');
    const body = list.map((r) => {
      const p = plans.get(r.slug), b = r.band_usd, w = (x) => Math.min(100, (100 * Math.sqrt(x / top))).toFixed(1);
      return `<tr data-slug="${esc(r.slug)}"${p.verdict === 'FARM' ? ' class="f"' : ''}>
        <td class="c-rank">${r.rank}<small>${r.rank_range.join('–')}</small></td>
        <td class="c-name"><a href="#/p/${encodeURIComponent(r.slug)}">${esc(r.name)}</a>${tier(r)}<small>${esc(r.category || 'Uncategorised')} · ${esc(r.chains[0] || '—')}${r.chains.length > 1 ? ` +${r.chains.length - 1}` : ''}${warns(r).slice(0, 1).map((w) => ` · <em>${w}</em>`).join('')}</small></td>
        <td class="num">${money(r.tvl_usd)}</td><td class="num ${trend(r.change_7d)}">${pct(r.change_7d)}</td><td class="num">${span(r.age_days)}</td>
        <td class="c-odds"><b>${share(r.launch_odds)}</b><span class="meter"><i style="width:${share(r.launch_odds)}"></i></span></td>
        <td class="num">${money(r.value_if_launch_usd)}</td>
        <td class="c-value"><b>${money(r.implied_value_usd)}</b><span class="band"><i style="left:${w(b.p25)}%;width:${(w(b.p75) - w(b.p25)).toFixed(1)}%"></i><em style="left:${w(r.implied_value_usd)}%"></em></span><small>${money(b.p25)} – ${money(b.p75)}</small></td>
        <td class="c-net">${verdictChip(p.verdict)} <b class="${trend(p.net)}">${signed(p.net)}</b><small>${money(p.ticket)} in: drop ${signed(p.drop)} · costs ${money(p.gas + p.opp)}</small></td>
        <td class="num ${trend(p.perHour)}">${signed(p.perHour)}<small>${HOW[p.kind]} · ${p.weeks} wk · ${p.hours.toFixed(1)} h</small></td></tr>`;
    }).join('');
    const box = document.getElementById('results');
    const active = [f.q && `“${esc(f.q)}”`, f.cat, f.chain && `on ${f.chain}`, f.tier && TIERS[f.tier], f.verdict && `${f.verdict.toLowerCase()} at ${tl(S.ticket)}`].filter(Boolean);
    box.innerHTML = `<p class="count"><span><b>${list.length}</b> of ${rows.length}${active.length ? ` · ${active.join(' · ')}` : ''} · sorted by ${COLS.find((c) => c[0] === f.sort)[1].toLowerCase()} · ${money(list.reduce((s, r) => s + r.implied_value_usd, 0))} implied</span>
      <span>Plan at ${tl(S.ticket)}, ${S.share * 100}% drop share · <button type="button" data-x="csv">CSV</button> <button type="button" data-x="json">JSON</button>${active.length || f.sort !== 'rank' ? ' · <a href="#/">Reset</a>' : ''}</span></p>
      ${book(1e5, list)}
      <div class="wrap"><table class="board"><thead><tr>${head}</tr></thead><tbody>${body || '<tr><td colspan="10" class="empty">No protocol matches.</td></tr>'}</tbody></table></div>`;
    box.querySelectorAll('th button').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.sort;
      f.dir = f.sort === k ? -f.dir : SORTS[k][1]; f.sort = k; writeQ(f); results(f);
    }));
    box.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', () => {
      // Export exactly the rows on screen, from memory: a local file, no network.
      const out = list.map((r) => { const p = plans.get(r.slug); return { rank: r.rank, slug: r.slug, name: r.name, tvl_usd: r.tvl_usd, launch_odds: r.launch_odds, value_if_launch_usd: r.value_if_launch_usd, implied_value_usd: r.implied_value_usd, verdict: p.verdict, ticket_usd: p.ticket, net_usd: +p.net.toFixed(2) }; });
      if (!out.length) return;
      const csv = b.dataset.x === 'csv';
      const text = csv ? [Object.keys(out[0]), ...out.map(Object.values)].map((r) => r.map((v) => JSON.stringify(v)).join(',')).join('\n') : JSON.stringify(out, null, 1);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: csv ? 'text/csv' : 'application/json' }));
      a.download = `token-radar.${b.dataset.x}`;
      a.click();
    }));
    box.querySelectorAll('tr[data-slug]').forEach((tr) => tr.addEventListener('click', (e) => { if (!e.target.closest('a')) location.hash = `#/p/${encodeURIComponent(tr.dataset.slug)}`; }));
  }

  // detail
  const TERM = window.RADAR_PLAYBOOK.terms, HOW = window.RADAR_PLAYBOOK.how;
  const kc = (t) => (t.kept ? chip('kept', 'farm') : t.ok ? chip('not kept', 'skip') : chip('noise beats it', 'warn'));
  // A farm book from the rows on screen: FARM by net per dollar, each at its own ticket, until the budget is spent.
  function book(B, from) {
    let left = B;
    const pick = from.map((r) => [r, plans.get(r.slug)]).filter(([, p]) => p.verdict === 'FARM').sort((a, b) => b[1].net / b[1].ticket - a[1].net / a[1].ticket).filter(([, p]) => p.ticket <= left && (left -= p.ticket) >= 0);
    if (!pick.length) return `<p class="best">No FARM verdict among these rows at ${tl(S.ticket)}.</p>`;
    const net = pick.reduce((s, [, p]) => s + p.net, 0), h = pick.reduce((s, [, p]) => s + p.hours, 0);
    return `<p class="best" title="${copy('book', { budget: money(B) })}">A ${money(B)} book at ${tl(S.ticket)}: ${pick.slice(0, 4).map(([r, p]) => `<a href="#/p/${encodeURIComponent(r.slug)}">${esc(r.name)}</a> ${money(p.ticket)}`).join(' · ')}${pick.length > 4 ? ` +${pick.length - 4} more` : ''} → <b class="up">${signed(net)}</b> net for ${h.toFixed(0)} h hands-on (${signed(net / h)}/h), ${money(B - left)} deployed</p>`;
  }
  function detail(r) {
    tabs('');
    const p = plans.get(r.slug), b = r.band_usd, m = r.model;
    let run = r.tvl_usd;
    const fall = [['TVL', '', money(run), `DefiLlama, ${R.as_of}`]];
    for (const [t, x] of m.parts) { run *= Math.exp(x); fall.push([`× ${TERM[t]}`, times(Math.exp(x)), money(run), t === 'base' ? `fitted intercept over ${L.comps} traded tokens` : t === 'size' ? `TVL ${money(r.tvl_usd)} against $100M` : t === 'age' ? `${span(r.age_days)} listed${r.age_days === null ? ' (median assumed)' : ''}` : t === 'chains' ? `${r.chains.length} chain${r.chains.length > 1 ? 's' : ''}` : '']); }
    if (!val.fit.cols.includes('growth')) fall.push([`× ${TERM.growth}`, '×1.00', money(run), `${pct(r.change_7d)}; moves the odds and pool, not the value`]);
    fall.push(['= Value if it launches', '', `<b>${money(r.value_if_launch_usd)}</b>`, 'what the fit says a token would trade at']);
    fall.push(['× Launch odds', share(r.launch_odds), money(r.implied_value_usd), `by ${odd.cols.reduce((s, t) => `${s}, ${TERM[t].toLowerCase()}`, 'years listed')}${m.family_token || m.parent_on_record || m.chain_module ? '; family flagged, not priced' : ''}`]);
    fall.push(['= Implied value', '', `<b class="hi">${money(r.implied_value_usd)}</b>`, `exactly ${r.implied_value_usd.toLocaleString('en-US')} in board.json`]);
    const x = Math.log(r.tvl_usd);
    const near = [...R.comps].sort((a, c) => (c.p.category === r.category) - (a.p.category === r.category) || Math.abs(Math.log(a.p.tvl_usd) - x) - Math.abs(Math.log(c.p.tvl_usd) - x)).slice(0, 5);
    // What moves it: the same fit, odds and farm budget re-run on an edited record.
    const shift = (d) => d && new Date(Date.parse(`${d}T00:00:00Z`) - 182 * 864e5).toISOString().slice(0, 10);
    const what = [['As it is', {}], ['TVL −30%', { tvl_usd: r.tvl_usd * 0.7 }], ['7-day growth +20 pts', { change_7d: (r.change_7d ?? 0) + 20 }], ['Six more months, no token', { listed_at: shift(r.listed_at) }], ['One more chain', { chains: [...r.chains, '+'] }]].map(([t, d]) => {
      const q = { ...r, ...d }, v = R.priceOf(q), age = r.age_days === null ? null : r.age_days + (d.listed_at ? 182 : 0);
      const g = M.farmPlan(q, { ...vOf(r), implied: v.implied, window: M.launchWindow(age) }, S.ticket, S.share);
      return [t, share(v.odds), money(v.implied), `${verdictChip(g.verdict)} ${signed(g.perHour)}/h`];
    });
    const tks = [...new Set([...md.tickets, p.ticket])].sort((a, c) => a - c);
    const grid = md.shares.map((s) => [`${s * 100}%`, ...tks.map((t) => { const g = M.farmPlan(r, vOf(r), t, s); return `<span class="${g.verdict.toLowerCase()}">${signed(g.net)}</span>`; })]);
    const prev = rows[r.rank - 2], next = rows[r.rank];
    main.innerHTML = `
      <nav class="crumbs"><a href="#/">← Board</a><span>${prev ? `<a href="#/p/${encodeURIComponent(prev.slug)}">‹ #${prev.rank} ${esc(prev.name)}</a>` : ''}${next ? `<a href="#/p/${encodeURIComponent(next.slug)}">#${next.rank} ${esc(next.name)} ›</a>` : ''}</span></nav>
      <section class="dhead"><div><p class="sub">#${r.rank} of ${rows.length} by implied value (rank ${r.rank_range.join('–')} across ${md.boot} refits) · ${esc(r.category || 'Uncategorised')} · ${r.chains.map(esc).join(', ')}</p>
        <h1>${esc(r.name)} ${flags(r)}</h1>
        <p class="facts"><span>TVL <b>${money(r.tvl_usd)}</b></span><span>7d <b class="${trend(r.change_7d)}">${pct(r.change_7d)}</b></span><span>Listed <b>${r.listed_at || 'no date'}</b></span><span>No token for <b>${span(r.age_days)}</b></span><span>Window <b>${r.launch_window}</b></span></p></div>
        <div class="big"><span>Implied value · estimate</span><b>${money(r.implied_value_usd)}</b><small>P25–P75 ${money(b.p25)} – ${money(b.p75)} · P10–P90 ${money(b.p10)} – ${money(b.p90)}<br>${share(val.cover50)} of newer tokens landed in P25–P75 when held out</small></div></section>
      <div class="grid2"><div>
        <section class="card"><h2>How the figure is made</h2>${table('fall', ['Step', 'Factor', 'Running', 'From the snapshot'], fall)}</section>
        <section class="card"><h2>Farm plan <small>${p.steps.length} steps · ${p.weeks} weeks · ${esc(p.chain)} first</small></h2>
          <ol class="plan">${p.steps.map((s) => `<li><b class="tag">${s.tag}</b><div><p>${esc(s.do)}</p><span><b>Cost</b> ${esc(s.cost)}</span><span><b>Time</b> ${esc(s.time)}</span></div></li>`).join('')}</ol></section>
      </div><div>
        <section class="card"><h2>Farm verdict ${verdictChip(p.verdict)} <span class="${trend(p.net)}">${signed(p.net)}</span><small>${p.reason}; pays from ${p.breakEven ? money(p.breakEven) : 'no ticket to $100K'}</small></h2>
          <dl class="tiles"><div><dt>Ticket</dt><dd>${money(p.ticket)}</dd></div><div><dt>Modelled drop</dt><dd>${signed(p.drop)}</dd></div><div><dt>Gas</dt><dd>${money(p.gas)}</dd></div><div><dt>T-bill forgone</dt><dd>${money(p.opp)}</dd></div><div><dt>Hands-on</dt><dd>${p.hours.toFixed(1)} h</dd></div><div><dt>Net / hour</dt><dd class="${trend(p.perHour)}">${signed(p.perHour)}</dd></div></dl>
          <h3>Net by drop share × ticket</h3>${table('mini', ['Share', ...tks.map(money)], grid)}
          <h3>What moves it</h3>${table('mini', ['Re-run with', 'Odds', 'Implied', 'Verdict · net/h'], what)}
          <p class="note">${copy('drop', { hour: money(md.farm_per_hour), tbill: md.tbill * 100 })}</p></section>
        <section class="card"><h2>Nearest traded comps <small>same category first, then TVL</small></h2>${table('mini', ['Token', 'Category', 'TVL', 'Market cap', 'Cap ÷ TVL'], near.map((c) => [`${esc(c.p.name)} <small>${esc(c.p.symbol || '')}</small>`, esc(c.p.category || '—'), money(c.p.tvl_usd), money(c.p.mcap_usd), times(c.p.mcap_usd / c.p.tvl_usd)]))}${scatter(r)}</section>
      </div></div>`;
    window.scrollTo(0, 0);
  }

  // lists and method
  function tokens() {
    tabs('tokens');
    const list = [...R.trading].sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd);
    main.innerHTML = `<section class="head"><h1>${list.length} protocols already record a token</h1><p class="lede">${copy('tokens', { comps: L.comps })}</p></section>
      <div class="wrap">${table('board plain', ['Protocol', 'Token', 'Category', 'TVL', 'Market cap', 'Cap ÷ TVL', 'Fit'], list.map((t) => [esc(t.name), esc(t.symbol || '—'), esc(t.category || '—'), money(t.tvl_usd), t.mcap_usd ? money(t.mcap_usd) : '—', t.mcap_usd ? times(t.mcap_usd / t.tvl_usd) : '—', t.comp ? chip('comp', 'farm') : '']))}</div>`;
  }
  function aside() {
    tabs('aside');
    main.innerHTML = `<section class="head"><h1>${R.set_aside.length} tokenless records set aside</h1><p class="lede">${copy('aside', {})}</p></section>
      <div class="wrap">${table('board plain', ['Record', 'Category', 'TVL', 'Why'], R.set_aside.map((s) => [esc(s.name), esc(s.category || '—'), money(s.tvl_usd), esc(s.reason)]))}</div>`;
  }
  function scatter(me) {
    const W = 560, H = me ? 230 : 250, xs = R.comps.map((c) => Math.log10(c.p.tvl_usd)), ys = R.comps.map((c) => Math.log10(c.p.mcap_usd));
    const [x0, x1, y0, y1] = [Math.min(...xs) - 0.1, Math.max(...xs) + 0.1, Math.min(...ys) - 0.2, Math.max(...ys) + 0.2];
    const px = (v) => (40 + ((v - x0) / (x1 - x0)) * (W - 50)).toFixed(1), py = (v) => (H - 30 - ((v - y0) / (y1 - y0)) * (H - 40)).toFixed(1);
    const mean = (t) => R.comps.reduce((s, c) => s + c.f[t], 0) / R.comps.length;
    const line = (lt) => { const f = { size: lt * Math.LN10 - Math.log(1e8) }; for (const t of val.fit.cols) if (t !== 'size') f[t] = mean(t); return lt + val.fit.numeric(f) / Math.LN10; };
    const tick = (v) => (v >= 9 ? `$${10 ** (v - 9)}B` : `$${10 ** (v - 6)}M`);
    const ticks = [6, 7, 8, 9, 10].filter((v) => v > x0 && v < x1);
    return `<svg viewBox="0 0 ${W} ${H}" class="scatter" role="img" aria-label="Market cap against TVL for the traded comps, with the fitted curve">
      ${ticks.map((v) => `<line x1="${px(v)}" x2="${px(v)}" y1="10" y2="${H - 30}"/><text x="${px(v)}" y="${H - 12}">${tick(v)} TVL</text>`).join('')}
      ${[5, 6, 7, 8, 9].filter((v) => v > y0 && v < y1).map((v) => `<text x="4" y="${py(v)}" class="l">${tick(v)}</text>`).join('')}
      ${R.comps.map((c, i) => `<circle cx="${px(xs[i])}" cy="${py(ys[i])}" r="3.5"><title>${esc(c.p.name)}: ${money(c.p.tvl_usd)} TVL, ${money(c.p.mcap_usd)} cap</title></circle>`).join('')}
      <path d="M${px(x0 + 0.1)} ${py(line(x0 + 0.1))} L${px(x1 - 0.1)} ${py(line(x1 - 0.1))}"/>
      ${me ? ((X, Y) => `<circle class="me" cx="${X}" cy="${Y}" r="7"/><text class="me" x="${X > 330 ? X - 12 : X + 12}" y="${Y - 10}" style="text-anchor:${X > 330 ? 'end' : 'start'}">${esc(me.name)}: ${money(me.value_if_launch_usd)} if it launches</text>`)(+px(Math.log10(me.tvl_usd)), +py(Math.log10(me.value_if_launch_usd))) : ''}</svg>`;
  }
  function method() {
    tabs('method');
    const w = val.fit.w, slope = 1 + (val.fit.cols.includes('size') ? w[1 + val.fit.cols.indexOf('size')] : 0);
    main.innerHTML = `<section class="head"><h1>${copy('mhead', {})}</h1>
      <p class="lede">${copy('method', {})}</p></section>
      <div class="grid2"><div>
        <section class="card"><h2>Value if it launches</h2>
          <p class="note">${copy('value', { comps: L.comps, clamp: md.ratio_clamp.join('–') })}</p>
          ${table('mini', [`Toggled on the kept set, ${times(val.held.looMiss)} · ${times(val.held.wfMiss)}`, 'Leave-one-out', 'By time', ''], val.tests.map((t) => [t.term === 'flat' ? 'flat cap ÷ TVL multiple' : `${t.kept ? '−' : '+'} ${TERM[t.term].toLowerCase()}`, times(t.loo), times(t.wf), t.term === 'flat' ? 'baseline' : kc(t)]))}
          <p class="note">Kept fit: cap ∝ TVL<sup>${slope.toFixed(2)}</sup>${val.fit.cols.filter((c) => c !== 'size').map((c) => `, ${TERM[c].toLowerCase()} ${w[1 + val.fit.cols.indexOf(c)].toFixed(2)} per log unit`).join('')}; bootstrap s.e. over ${md.boot} refits: ${val.fit.cols.map((c, i) => `${TERM[c].toLowerCase()} ±${val.sd[i + 1].toFixed(2)}`).join(', ')}. ${copy('ranges', { c50: share(val.cover50), c80: share(val.cover80) })}</p>
          ${scatter()}</section>
        <section class="card"><h2>Farm economics</h2>
          ${table('mini', [`Verdicts at a ${md.share * 100}% share`, 'FARM', 'MARGINAL', 'SKIP'], ['pool', ...md.tickets].map((t) => { const c = { FARM: 0, MARGINAL: 0, SKIP: 0 }; for (const r of rows) c[M.farmPlan(r, vOf(r), t, md.share).verdict]++; return [tl(t), c.FARM, c.MARGINAL, c.SKIP]; }))}
          <p class="note">${copy('farm', { shares: md.shares.map((s) => `${s * 100}%`).join(', '), tbill: md.tbill * 100, hour: money(md.farm_per_hour) })}</p></section></div>
        <section class="card"><h2>Launch odds</h2>
          <p class="note">${copy('odds', { n: odd.n, floor: share(md.odds_floor), cap: share(md.odds_cap) })}</p>
          ${table('mini', [`Toggled on the kept set, ${odd.brier.toFixed(4)} · ${odd.time.toFixed(4)}`, '5-fold Brier', 'By time', ''], [['base rate', odd.baseBrier.toFixed(4), '—', 'baseline'], ...odd.tests.map((t) => [t.term === 'age' ? 'years listed alone' : `${t.kept ? '−' : '+'} ${TERM[t.term].toLowerCase()}`, t.brier.toFixed(4), t.time.toFixed(4), kc(t)])])}
          <p class="note">Kept log-odds weights, bootstrap s.e. over ${md.boot} refits: ${['age', ...odd.cols].map((t, i) => `${TERM[t].toLowerCase()} ${odd.w[i + 1].toFixed(2)} ±${odd.sd[i + 1].toFixed(2)}`).join(', ')}.</p>
          ${table('mini', ['Held-out odds, by fifth', 'Said', 'Recorded'], odd.calib.map((c, i) => [`${i + 1} (${c.n} protocols)`, share(c.said), share(c.saw)]))}
          ${table('mini', ['Years listed', 'Protocols', 'Record a token'], odd.bins.map((b) => [b.hi > 50 ? `${b.lo}+` : `${b.lo}–${b.hi}`, b.n, share(b.share)]))}</section>
      </div>`;
  }

  // routing
  function route() {
    const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
    const parts = path.split('/'), slug = parts[0] === 'p' ? decodeURIComponent(parts[1] || '') : '';
    if (bySlug.has(slug)) detail(bySlug.get(slug));
    else if (parts[0] === 'tokens') tokens();
    else if (parts[0] === 'aside') aside();
    else if (parts[0] === 'method') method();
    else board(new URLSearchParams(query || ''));
  }
  window.addEventListener('hashchange', route);
  route();
})();
