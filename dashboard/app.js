// Token Launch Radar, the page. It rebuilds the whole radar from the sealed snapshot in data.js with
// model.js (the same function main.ts ran to write board.json), checks every rank and implied value
// against board.json, and renders five views from the URL hash: board, detail, trading, set aside, method.
(function () {
  'use strict';
  const M = window.RadarModel;
  const snap = window.RADAR_SNAPSHOT;
  const main = document.getElementById('main');
  if (!M || !snap) {
    main.innerHTML = '<p class="empty">No data: run <code>node main.ts</code>, which writes data.js beside this folder.</p>';
    return;
  }

  const radar = M.buildRadar(snap);
  const rows = radar.rows;
  const bySlug = new Map(rows.map((r) => [r.slug, r]));
  const written = window.RADAR_BOARD || [];
  const matching = written.filter(([slug, rank, value]) => bySlug.has(slug) && bySlug.get(slug).rank === rank && bySlug.get(slug).implied_value_usd === value).length;
  const verified = written.length === rows.length && matching === rows.length;
  const topValue = rows[0].implied_value_usd;

  // ---------------------------------------------------------------- formatting

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function money(x) {
    if (x === null || x === undefined) return '—';
    if (x >= 1e9) return `$${(x / 1e9).toFixed(2)}B`;
    if (x >= 1e6) return `$${(x / 1e6).toFixed(1)}M`;
    if (x >= 1e3) return `$${Math.round(x / 1e3)}K`;
    return `$${Math.round(x)}`;
  }
  const exact = (x) => `$${Math.round(x).toLocaleString('en-US')}`;
  const pct = (x) => (x === null ? '—' : `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)}%`);
  const trend = (x) => (x === null ? 'flat' : x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
  function span(days) {
    if (days === null) return 'undated';
    if (days < 60) return `${days} days`;
    if (days < 730) return `${Math.round(days / 30.44)} months`;
    return `${(days / 365.25).toFixed(1)} years`;
  }
  const hours = (min) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`);
  const gas = (x) => (x < 1 ? `$${x.toFixed(2)}` : `$${Math.round(x)}`);
  const chainLine = (r) => (r.chains.length > 1 ? `${r.chains[0]} +${r.chains.length - 1}` : r.chains[0] || 'no chain listed');
  const windowChip = (w) => `<span class="chip win-${w.toLowerCase()}">${w}</span>`;
  const flags = (r) =>
    (r.on_watchlist ? '<span class="chip watch">Watchlist</span>' : '') +
    (r.model.family_token ? `<span class="chip warn">Sibling token ${esc(r.model.family_token.symbol)}</span>` : '') +
    (r.model.parent_on_record ? '<span class="chip warn">Parent on record</span>' : '');

  // ---------------------------------------------------------------- shell: tabs, meta, theme, footer

  const below = rows.filter((r) => !r.on_watchlist).length;
  const total = rows.reduce((s, r) => s + r.implied_value_usd, 0);
  const TABS = [
    ['', 'Pre-token board', rows.length],
    ['trading', 'Token on record', radar.trading.length],
    ['aside', 'Set aside', radar.set_aside.length],
    ['method', 'Method', null],
  ];
  document.getElementById('meta').innerHTML =
    `Snapshot <b>${radar.as_of}</b> · ` +
    (verified ? `<span class="ok" title="This page rebuilt every row from the snapshot with model.js">✓ ${matching}/${rows.length} rows match board.json</span>` : `<span class="bad">${matching}/${rows.length} rows match board.json</span>`);
  document.getElementById('foot').innerHTML =
    `<p>${esc(radar.source)}. Implied values, multiples and farm costs are this model's estimates from the sealed snapshot, not prices, offers or a forecast that any token will launch. ` +
    '“Records no token” means DefiLlama’s record carries none: a protocol may still have one its record lacks. Gas figures are estimates per transaction by chain.</p>';
  const themeButton = document.getElementById('theme');
  function setTheme(t) {
    document.documentElement.dataset.theme = t;
    themeButton.textContent = t === 'dark' ? 'Light' : 'Dark';
    try { localStorage.setItem('radar-theme', t); } catch (e) { /* private mode: the toggle still works */ }
  }
  let saved = null;
  try { saved = localStorage.getItem('radar-theme'); } catch (e) { /* no storage */ }
  setTheme(saved === 'light' ? 'light' : 'dark');
  themeButton.addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));

  function tabs(active) {
    document.getElementById('tabs').innerHTML = TABS.map(([key, label, n]) =>
      `<a href="#/${key}" class="tab${key === active ? ' on' : ''}"${key === active ? ' aria-current="page"' : ''}>${label}${n === null ? '' : ` <span>${n}</span>`}</a>`).join('');
  }

  // ---------------------------------------------------------------- board

  const SORTS = {
    rank: [(r) => r.rank, 1], name: [(r) => r.name.toLowerCase(), 1], tvl: [(r) => r.tvl_usd, -1],
    d7: [(r) => (r.change_7d === null ? -1e9 : r.change_7d), -1], age: [(r) => (r.age_days === null ? -1 : r.age_days), -1],
    mult: [(r) => r.model.peer_multiple, -1], value: [(r) => r.implied_value_usd, -1], farm: [(r) => r.farm.capital_usd, 1],
  };
  const COLUMNS = [['rank', '#'], ['name', 'Protocol'], ['tvl', 'TVL'], ['d7', '7d TVL'], ['age', 'No token for'], ['mult', 'Peer ×'], ['value', 'Implied value (est.)'], ['farm', 'Farm plan']];
  const count = (list, key) => { const m = new Map(); for (const r of list) for (const k of key(r)) m.set(k, (m.get(k) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)); };
  const CATEGORIES = count(rows, (r) => [r.category || 'Uncategorised']);
  const CHAINS = count(rows, (r) => r.chains).slice(0, 40);
  const WINDOWS = ['Fresh', 'Maturing', 'Overdue', 'Undated'];

  function readFilters(q) {
    const sort = SORTS[q.get('sort')] ? q.get('sort') : 'rank';
    return {
      q: q.get('q') || '', cat: q.get('cat') || '', chain: q.get('chain') || '', win: q.get('win') || '',
      watch: q.get('watch') === '1', grow: q.get('grow') === '1', own: q.get('own') === '1',
      sort, dir: q.get('dir') === 'asc' ? 1 : q.get('dir') === 'desc' ? -1 : SORTS[sort][1],
    };
  }
  function writeFilters(f) {
    const q = new URLSearchParams();
    for (const k of ['q', 'cat', 'chain', 'win']) if (f[k]) q.set(k, f[k]);
    for (const k of ['watch', 'grow', 'own']) if (f[k]) q.set(k, '1');
    if (f.sort !== 'rank' || f.dir !== 1) { q.set('sort', f.sort); q.set('dir', f.dir === 1 ? 'asc' : 'desc'); }
    history.replaceState(null, '', `#/${q.toString() ? `?${q}` : ''}`);
  }
  function applyFilters(f) {
    const needle = f.q.trim().toLowerCase();
    const [key, dflt] = SORTS[f.sort];
    return rows
      .filter((r) => !needle || `${r.name} ${r.category} ${r.chains.join(' ')}`.toLowerCase().includes(needle))
      .filter((r) => !f.cat || (r.category || 'Uncategorised') === f.cat)
      .filter((r) => !f.chain || r.chains.includes(f.chain))
      .filter((r) => !f.win || r.launch_window === f.win)
      .filter((r) => !f.watch || r.on_watchlist)
      .filter((r) => !f.grow || (r.change_7d !== null && r.change_7d > 0))
      .filter((r) => !f.own || (!r.model.family_token && !r.model.parent_on_record))
      .sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * (f.dir || dflt) || a.rank - b.rank; });
  }

  function board(q) {
    tabs('');
    const f = readFilters(q);
    const opt = (value, label, on) => `<option value="${esc(value)}"${on ? ' selected' : ''}>${esc(label)}</option>`;
    main.innerHTML = `
      <section class="hero">
        <div>
          <h1>${rows.length} pre-token protocols ranked by implied value</h1>
          <p class="lede">Every protocol in the snapshot that records no token and is not a wrapped, staked, bridged or exchange product: the ${radar.counts.watchlist}-protocol watchlist plus ${below} more, down to $5M of TVL. Open a row for its value breakdown and a costed farm plan.</p>
        </div>
        <dl class="kpis">
          <div><dt>Watchlist covered</dt><dd>${rows.filter((r) => r.on_watchlist).length}<small> / ${radar.counts.watchlist}</small></dd></div>
          <div><dt>Board implied total</dt><dd>${money(total)}<small> est.</small></dd></div>
          <div><dt>Token on record</dt><dd>${radar.trading.length}<small> set apart</small></dd></div>
          <div><dt>Early: fresh and growing</dt><dd><a href="#/?win=Fresh&amp;grow=1">${rows.filter((r) => r.launch_window === 'Fresh' && r.change_7d > 0).length}<small> view →</small></a></dd></div>
        </dl>
      </section>
      <section class="formula" aria-label="How implied value is computed">
        <p><b>Implied value</b> = <span>TVL</span> × <span>peer multiple</span> × <span>momentum</span> × <span>track record</span> × <span>family</span></p>
        <ul>
          <li><b>Peer multiple</b> market cap ÷ TVL of ${radar.multiples.market.n} traded protocols, by category, shrunk to the ${radar.multiples.market.multiple}× market median</li>
          <li><b>Momentum</b> 7-day TVL change, capped at ±${radar.model.growth_cap_pct}%: ×${(1 - radar.model.growth_cap_pct * radar.model.growth_weight / 100).toFixed(2)} to ×${(1 + radar.model.growth_cap_pct * radar.model.growth_weight / 100).toFixed(2)}</li>
          <li><b>Track record</b> days listed with no token: ×${radar.model.track_floor.toFixed(2)} on day 0 to ×1.00 at ${radar.model.track_full_days / 365} years</li>
          <li><b>Family</b> ×${radar.model.family_factor} if a sibling records a token or a parent is on record</li>
        </ul>
        <a href="#/method">Full method and every multiple →</a>
      </section>
      <form class="filters" id="filters" role="search" onsubmit="return false">
        <label class="grow-2">Search<input type="search" name="q" value="${esc(f.q)}" placeholder="Name, category or chain"></label>
        <label>Category<select name="cat">${opt('', 'All categories', !f.cat)}${CATEGORIES.map(([c, n]) => opt(c, `${c} (${n})`, f.cat === c)).join('')}</select></label>
        <label>Chain<select name="chain">${opt('', 'All chains', !f.chain)}${CHAINS.map(([c, n]) => opt(c, `${c} (${n})`, f.chain === c)).join('')}</select></label>
        <fieldset class="seg"><legend>Launch window</legend>${['', ...WINDOWS].map((w) => `<label><input type="radio" name="win" value="${w}"${f.win === w ? ' checked' : ''}><span>${w || 'All'}</span></label>`).join('')}</fieldset>
        <fieldset class="seg checks"><legend>Only</legend>
          <label><input type="checkbox" name="watch"${f.watch ? ' checked' : ''}><span>Watchlist</span></label>
          <label><input type="checkbox" name="grow"${f.grow ? ' checked' : ''}><span>TVL growing</span></label>
          <label><input type="checkbox" name="own"${f.own ? ' checked' : ''}><span>Own brand</span></label>
        </fieldset>
      </form>
      <div id="results"></div>`;
    const form = document.getElementById('filters');
    const update = () => {
      const data = new FormData(form);
      Object.assign(f, { q: data.get('q') || '', cat: data.get('cat') || '', chain: data.get('chain') || '', win: data.get('win') || '', watch: data.has('watch'), grow: data.has('grow'), own: data.has('own') });
      writeFilters(f);
      results(f);
    };
    form.addEventListener('input', update);
    form.addEventListener('change', update);
    results(f);
  }

  function results(f) {
    const list = applyFilters(f);
    const active = [f.q && `“${f.q}”`, f.cat, f.chain && `on ${f.chain}`, f.win && `${f.win} window`, f.watch && 'watchlist', f.grow && 'TVL growing', f.own && 'own brand (no sibling token or parent)'].filter(Boolean);
    const head = COLUMNS.map(([key, label]) => {
      const on = f.sort === key;
      return `<th scope="col" class="c-${key}"${on ? ` aria-sort="${f.dir === 1 ? 'ascending' : 'descending'}"` : ''}><button type="button" data-sort="${key}">${label}<i>${on ? (f.dir === 1 ? '▲' : '▼') : '↕'}</i></button></th>`;
    }).join('');
    const body = list.map((r) => `
      <tr data-slug="${esc(r.slug)}">
        <td class="c-rank">${r.rank}</td>
        <td class="c-name"><a href="#/p/${encodeURIComponent(r.slug)}">${esc(r.name)}</a>${flags(r)}<span class="sub">${esc(r.category || 'Uncategorised')} · ${esc(chainLine(r))}</span></td>
        <td class="c-tvl num">${money(r.tvl_usd)}</td>
        <td class="c-d7 num ${trend(r.change_7d)}">${pct(r.change_7d)}</td>
        <td class="c-age">${r.age_days === null ? 'no date' : span(r.age_days)}${windowChip(r.launch_window)}</td>
        <td class="c-mult num">${r.model.peer_multiple.toFixed(2)}×</td>
        <td class="c-value"><span class="bar"><i style="width:${Math.max(1.5, (100 * Math.sqrt(r.implied_value_usd / topValue))).toFixed(1)}%"></i></span><b class="num">${money(r.implied_value_usd)}</b></td>
        <td class="c-farm"><b class="num">${exact(r.farm.capital_usd)}</b> · ${r.farm.hold_days} days<span class="sub">${hours(r.farm.hands_on_minutes)} hands-on · gas ≈ ${gas(r.farm.gas_usd)}</span></td>
      </tr>`).join('');
    const box = document.getElementById('results');
    box.innerHTML = `
      <div class="count"><p><b>${list.length}</b> of ${rows.length} protocols${active.length ? ` · ${active.map(esc).join(' · ')}` : ''}${f.sort !== 'rank' ? ` · sorted by ${COLUMNS.find((c) => c[0] === f.sort)[1].toLowerCase()}` : ''}</p>
      ${active.length || f.sort !== 'rank' ? '<a href="#/" class="reset">Reset</a>' : '<span class="hint">Bars scale with the square root of implied value. Click a header to sort, a row to open it.</span>'}</div>
      <div class="table-wrap"><table class="board"><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="8" class="empty">No protocol matches these filters.</td></tr>`}</tbody></table></div>`;
    box.querySelectorAll('th button').forEach((b) => b.addEventListener('click', () => {
      const key = b.dataset.sort;
      f.dir = f.sort === key ? -f.dir : SORTS[key][1];
      f.sort = key;
      writeFilters(f);
      results(f);
    }));
    box.querySelectorAll('tbody tr[data-slug]').forEach((tr) => tr.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      location.hash = `#/p/${encodeURIComponent(tr.dataset.slug)}`;
    }));
  }

  // ---------------------------------------------------------------- detail

  function detail(r) {
    tabs('');
    const m = r.model;
    const cat = radar.multiples.categories[r.category];
    const s1 = r.tvl_usd * m.peer_multiple, s2 = s1 * m.momentum, s3 = s2 * m.track_record;
    const capped = r.change_7d !== null && Math.abs(r.change_7d) > radar.model.growth_cap_pct;
    const familyWhy = m.family_token
      ? `${esc(m.family_token.name)} already records the ${esc(m.family_token.symbol)} token`
      : m.parent_on_record ? `above the $${radar.floor_usd / 1e6}M floor yet off the watchlist, so DefiLlama files it under a parent` : 'no sibling token and no parent on record';
    const steps = [
      ['TVL', '', r.tvl_usd, `DefiLlama TVL on ${radar.as_of}`],
      ['× Peer multiple', `${m.peer_multiple.toFixed(4)}`, s1, cat ? `${esc(r.category)}: ${cat.n} traded peer${cat.n === 1 ? '' : 's'} at ${cat.own.toFixed(2)}× own median, shrunk toward the market ${radar.multiples.market.multiple}×` : `no traded peer in ${esc(r.category)}: the market median`],
      ['× Momentum', m.momentum.toFixed(4), s2, r.change_7d === null ? '7-day change not reported: neutral' : `7-day TVL change ${pct(r.change_7d)}${capped ? `, capped at ±${radar.model.growth_cap_pct}%` : ''}`],
      ['× Track record', m.track_record.toFixed(4), s3, r.age_days === null ? `no listing date: the board's median ${radar.median_age_days} days assumed` : `${r.age_days} days (${span(r.age_days)}) on DefiLlama with no token`],
      ['× Family', m.family_factor.toFixed(2), r.implied_value_usd, familyWhy],
    ];
    const peers = cat ? cat.peers.slice(0, 5) : [];
    const sameCat = rows.filter((x) => x.category === r.category);
    const prev = rows[r.rank - 2], next = rows[r.rank];
    main.innerHTML = `
      <nav class="crumbs"><a href="#/">← Board</a><span>${prev ? `<a href="#/p/${encodeURIComponent(prev.slug)}">‹ #${prev.rank} ${esc(prev.name)}</a>` : ''}${next ? `<a href="#/p/${encodeURIComponent(next.slug)}">#${next.rank} ${esc(next.name)} ›</a>` : ''}</span></nav>
      <section class="d-head">
        <div>
          <p class="d-rank">Rank <b>#${r.rank}</b> of ${rows.length} · ${esc(r.category || 'Uncategorised')} · ${r.chains.length} chain${r.chains.length === 1 ? '' : 's'} ${windowChip(r.launch_window)}${flags(r)}</p>
          <h1>${esc(r.name)}</h1>
          <p class="lede">Records no token on DefiLlama. If its record stayed as it is, the model prices a launch at about <b>${money(r.implied_value_usd)}</b>.</p>
        </div>
        <div class="d-value"><span>Implied value · estimate</span><b class="num">${money(r.implied_value_usd)}</b><small class="num">${exact(r.implied_value_usd)} in board.json</small></div>
      </section>
      <div class="d-grid">
        <div>
          <section class="card">
            <h2>How the implied value is built</h2>
            <table class="fall"><thead><tr><th></th><th class="f">Factor</th><th class="num">Value</th><th></th><th>Why, from the snapshot</th></tr></thead><tbody>${steps.map(([label, factor, sub, why]) => `
              <tr><th scope="row">${label}</th><td class="num f">${factor}</td><td class="num">${money(sub)}</td><td class="w"><span class="bar"><i style="width:${Math.max(0.6, (100 * sub) / r.tvl_usd).toFixed(1)}%"></i></span></td><td class="why">${why}</td></tr>`).join('')}
              <tr class="total"><th scope="row">= Implied value</th><td></td><td class="num">${money(r.implied_value_usd)}</td><td colspan="2" class="why">Whole dollars, rounded once at the end: ${exact(r.implied_value_usd)}</td></tr>
            </tbody></table>
          </section>
          <section class="card">
            <h2>Farm plan <small>${r.farm.steps.length} steps · ${esc(r.farm.chain)} first</small></h2>
            <dl class="totals">
              <div><dt>Capital in play</dt><dd class="num">${exact(r.farm.capital_usd)}</dd><small>returned on exit, at risk</small></div>
              <div><dt>Gas, whole plan</dt><dd class="num">≈ ${gas(r.farm.gas_usd)}</dd><small>estimate, by chain</small></div>
              <div><dt>Hands-on time</dt><dd class="num">${hours(r.farm.hands_on_minutes)}</dd><small>spread over the hold</small></div>
              <div><dt>Hold</dt><dd class="num">${r.farm.hold_days} days</dd><small>${r.launch_window.toLowerCase()} window</small></div>
            </dl>
            <ol class="plan">${r.farm.steps.map((s) => `<li><p>${esc(s.do)}</p><div><span><b>Cost</b> ${esc(s.cost)}</span><span><b>Time</b> ${esc(s.time)}</span></div></li>`).join('')}</ol>
          </section>
        </div>
        <aside>
          <section class="card">
            <h2>Record in the snapshot</h2>
            <dl class="facts">
              <div><dt>TVL</dt><dd class="num">${exact(r.tvl_usd)}</dd></div>
              <div><dt>7-day change</dt><dd class="num ${trend(r.change_7d)}">${pct(r.change_7d)}</dd></div>
              <div><dt>Listed on DefiLlama</dt><dd>${r.listed_at || 'no date recorded'}</dd></div>
              <div><dt>Category</dt><dd>${esc(r.category || 'none')}, #${sameCat.indexOf(r) + 1} of ${sameCat.length} here</dd></div>
              <div><dt>Token fields</dt><dd>gecko_id and symbol both null</dd></div>
              <div><dt>Watchlist</dt><dd>${r.on_watchlist ? 'Yes, on the house list' : `No${r.tvl_usd < radar.floor_usd ? `: under the $${radar.floor_usd / 1e6}M floor` : ''}`}</dd></div>
            </dl>
            <p class="chains">${r.chains.map((c) => `<span>${esc(c)}</span>`).join('')}</p>
          </section>
          <section class="card">
            <h2>Traded peers behind the multiple</h2>
            ${peers.length ? `<table class="mini"><thead><tr><th>Peer</th><th class="num">Mcap</th><th class="num">÷ TVL</th></tr></thead><tbody>${peers.map((p) => `<tr><td>${esc(p.name)} <small>${esc(p.symbol || '')}</small></td><td class="num">${money(p.mcap_usd)}</td><td class="num">${(p.mcap_usd / p.tvl_usd).toFixed(2)}×</td></tr>`).join('')}</tbody></table>
            <p class="note">${cat.n} traded ${esc(r.category)} protocol${cat.n === 1 ? '' : 's'} in the snapshot; the top ${peers.length} by market cap shown.</p>` : `<p class="note">No ${esc(r.category)} protocol in the snapshot has a market cap, so the market-wide median ${radar.multiples.market.multiple}× applies.</p>`}
          </section>
        </aside>
      </div>`;
    window.scrollTo(0, 0);
  }

  // ---------------------------------------------------------------- token trades, set aside, method

  function trading() {
    tabs('trading');
    const priced = radar.trading.filter((t) => t.mcap_usd > 0).sort((a, b) => b.mcap_usd - a.mcap_usd);
    main.innerHTML = `
      <section class="hero slim"><div><h1>${radar.trading.length} protocols already record a token</h1>
      <p class="lede">Kept off the board: their launch has happened. The ${priced.length} with a market cap on record are the peers that set every category's multiple; ${radar.trading.length - priced.length} more record a token with no market cap.</p></div></section>
      <div class="table-wrap"><table class="board plain"><thead><tr><th>Protocol</th><th>Token</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Mcap ÷ TVL</th><th class="num">7d TVL</th></tr></thead><tbody>
      ${priced.map((t) => `<tr><td>${esc(t.name)}</td><td>${esc(t.symbol || '—')}</td><td>${esc(t.category || '—')}</td><td class="num">${money(t.tvl_usd)}</td><td class="num">${money(t.mcap_usd)}</td><td class="num">${(t.mcap_usd / t.tvl_usd).toFixed(2)}×</td><td class="num ${trend(t.change_7d)}">${pct(t.change_7d)}</td></tr>`).join('')}
      </tbody></table></div>`;
  }

  function aside() {
    tabs('aside');
    const reasons = count(radar.set_aside, (s) => [s.reason]);
    main.innerHTML = `
      <section class="hero slim"><div><h1>${radar.set_aside.length} tokenless records set aside</h1>
      <p class="lede">The watchlist's own product rule, applied at every TVL: a wrapped, staked, bridged or exchange product rides a token that already trades, so it is not a launch still to come.</p></div>
      <dl class="kpis">${reasons.slice(0, 4).map(([why, n]) => `<div><dt>${esc(why)}</dt><dd>${n}</dd></div>`).join('')}</dl></section>
      <div class="table-wrap"><table class="board plain"><thead><tr><th>Record</th><th>Category</th><th class="num">TVL</th><th>Why it is set aside</th></tr></thead><tbody>
      ${radar.set_aside.map((s) => `<tr><td>${esc(s.name)}</td><td>${esc(s.category || '—')}</td><td class="num">${money(s.tvl_usd)}</td><td>${esc(s.reason)}</td></tr>`).join('')}
      </tbody></table></div>`;
  }

  function method() {
    tabs('method');
    const md = radar.model;
    const onBoard = new Map(CATEGORIES);
    const cats = Object.entries(radar.multiples.categories).sort((a, b) => (onBoard.get(b[0]) || 0) - (onBoard.get(a[0]) || 0) || b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1));
    main.innerHTML = `
      <section class="hero slim"><div><h1>Method: implied value from the snapshot alone</h1>
      <p class="lede">The question is what a token would be worth if the protocol's record stayed as it is. Nothing here predicts whether or when a token launches, and no protocol is scored by name: one function scores every row.</p></div></section>
      <div class="d-grid even">
        <section class="card prose">
          <h2>The four factors</h2>
          <p><b>Peer multiple.</b> For each of the ${radar.multiples.market.n} protocols whose token has a market cap on record (exchanges excluded), take market cap ÷ TVL, clamped to ${md.ratio_floor}–${md.ratio_cap}×. A category's multiple is the median of its peers in log space, blended with the market-wide median ${radar.multiples.market.multiple}× as if that median were ${md.shrink_peers} extra peers: n peers carry n ÷ (n + ${md.shrink_peers}) of the weight, a fifth for one peer and four fifths for sixteen.</p>
          <p><b>Momentum.</b> 1 + ${md.growth_weight} × the 7-day TVL change, the change capped at ±${md.growth_cap_pct}%. Fresh inflows raise the value a little; a week is too short to move it far.</p>
          <p><b>Track record.</b> ${md.track_floor} + ${(1 - md.track_floor).toFixed(1)} × min(days listed, ${md.track_full_days}) ÷ ${md.track_full_days}. TVL that has stayed without token rewards is stickier than TVL that arrived last month. A row with no listing date takes the board's median, ${radar.median_age_days} days.</p>
          <p><b>Family.</b> ×${md.family_factor} when another protocol with the same first name word records a token (a launch may come as that token), or when a protocol is above the $${radar.floor_usd / 1e6}M floor, clear of every visible rule and still off the watchlist: the only rule left is DefiLlama's parent protocol.</p>
          <h2>What it leaves out</h2>
          <p>No revenue, fees, users or team data are in the snapshot, so none are used. Gas is estimated per transaction: $3 on Ethereum, $2 on Bitcoin, $1 on Tron and $0.05 elsewhere; capital is sized so a plan's gas stays near 2% of it, never under $250. Launch windows come from days listed: Fresh under 180, Maturing under 545, Overdue beyond.</p>
          <h2>Check it yourself</h2>
          <p>main.ts and this page call the same <b>buildRadar</b> in model.js on the same sealed snapshot; the header compares every rank and implied value with board.json (${matching}/${rows.length} match). Scoring is one function, <b>impliedValue</b>; the only names in model.js are the house rule's eight exchange prefixes.</p>
        </section>
        <section class="card">
          <h2>Every category multiple</h2>
          <table class="mini"><thead><tr><th>Category</th><th class="num">Traded peers</th><th class="num">Own median</th><th class="num">Multiple used</th><th class="num">Board rows</th></tr></thead><tbody>
          ${cats.map(([c, v]) => `<tr><td>${esc(c)}</td><td class="num">${v.n}</td><td class="num">${v.own.toFixed(2)}×</td><td class="num"><b>${v.multiple.toFixed(3)}×</b></td><td class="num">${onBoard.get(c) || '—'}</td></tr>`).join('')}
          </tbody></table>
          <p class="note">Categories on the board with no traded peer use the market median ${radar.multiples.market.multiple}×.</p>
        </section>
      </div>`;
  }

  // ---------------------------------------------------------------- routing

  function route() {
    const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
    const parts = path.split('/');
    const slug = parts[0] === 'p' ? decodeURIComponent(parts[1] || '') : '';
    if (bySlug.has(slug)) detail(bySlug.get(slug));
    else if (parts[0] === 'trading') trading();
    else if (parts[0] === 'aside') aside();
    else if (parts[0] === 'method') method();
    else board(new URLSearchParams(query || ''));
    main.setAttribute('aria-busy', 'false');
  }
  window.addEventListener('hashchange', route);
  route();
})();
