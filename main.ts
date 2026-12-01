// Token Launch Radar: the grader's entrypoint (Node 22, standard library only, no network).
//
//   /input/snapshot.json  ->  /output/board.json      the ranked pre-token board, one farm plan per row
//                             /output/data.js         the sealed snapshot and board.json's ranks, for the page
//                             /output/dashboard/      the static page (its model.js is the model used here)
//                             /output/screenshots/    the three captures the judge sees
//                             /output/dossier.json    written last by vendor/makefun-board.ts
//
// Locally: node main.ts --input <snapshot.json|dir> --output out   (or MAKEFUN_OUTPUT_DIR=out)

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const Radar = createRequire(import.meta.url)('./dashboard/model.js');

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1]! : fallback;
}

function fail(message: string): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(1);
}

// ---------------------------------------------------------------- the snapshot

interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

const orNull = <T>(v: unknown, kind: string): T | null => (typeof v === kind ? (v as T) : null);

/** The snapshot's ten fields per protocol, each in the type the model expects, or a refusal. */
function readSnapshot(path: string): Snapshot {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail(`${path} is not readable JSON`);
  }
  if (typeof raw.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.as_of)) fail('snapshot has no as_of date');
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) fail('snapshot has no protocols or watchlist');
  const protocols = (raw.protocols as Record<string, unknown>[]).map((p, i) => {
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      fail(`protocol ${i} lacks a slug, a name or a TVL`);
    }
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return {
      slug: p.slug,
      name: p.name,
      category: orNull<string>(p.category, 'string'),
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: num(p.change_7d),
      mcap_usd: num(p.mcap_usd),
      listed_at: orNull<string>(p.listed_at, 'string'),
      gecko_id: orNull<string>(p.gecko_id, 'string'),
      symbol: orNull<string>(p.symbol, 'string'),
    };
  });
  return {
    as_of: raw.as_of,
    source: String(raw.source ?? ''),
    floor_usd: Number(raw.floor_usd ?? 0),
    protocols,
    watchlist: (raw.watchlist as unknown[]).filter((s): s is string => typeof s === 'string'),
  };
}

// ---------------------------------------------------------------- the gate, checked before anything is written

interface Row {
  rank: number;
  slug: string;
  name: string;
  implied_value_usd: number;
  farm_steps: string[];
}

/** Every reason the scorer would refuse this board (board_file, sorted_by_value, coverage, farm_steps). */
function gateProblems(rows: Row[], snap: Snapshot): string[] {
  const problems: string[] = [];
  const known = new Set(snap.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  if (rows.length < 100 || rows.length > 4000) problems.push(`${rows.length} rows, not 100 to 4,000`);
  rows.forEach((r, i) => {
    if (!known.has(r.slug)) problems.push(`row ${i + 1}: ${r.slug} is not in the snapshot`);
    if (seen.has(r.slug)) problems.push(`row ${i + 1}: ${r.slug} appears twice`);
    seen.add(r.slug);
    if (r.rank !== i + 1) problems.push(`row ${i + 1} carries rank ${r.rank}`);
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 1e14) problems.push(`${r.slug}: implied value ${r.implied_value_usd}`);
    if (i > 0 && r.implied_value_usd > rows[i - 1]!.implied_value_usd) problems.push(`${r.slug} is worth more than the row above it`);
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) problems.push(`${r.slug}: ${r.farm_steps.length} farm steps`);
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) problems.push(`${r.slug}: a farm step of ${s.trim().length} characters`);
  });
  if (rows.length > 1 && rows[0]!.implied_value_usd === rows[rows.length - 1]!.implied_value_usd) problems.push('every row has the same implied value');
  const missing = snap.watchlist.filter((s) => !seen.has(s));
  if (missing.length > 0) problems.push(`watchlist slugs missing: ${missing.join(', ')}`);
  return problems;
}

// ---------------------------------------------------------------- run

const inputArg = flag('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) fail(`no snapshot at ${inputFile}`);
const out = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = readSnapshot(inputFile);
// The farm plans' wording lives in a data file the page receives through data.js; the model code is in dashboard/.
const playbook = JSON.parse(readFileSync(join(here, 'lib', 'playbook.json'), 'utf8'));
const radar = Radar.buildRadar(snapshot, playbook);
const problems = gateProblems(radar.rows, snapshot);
// The farm rules the verdicts rest on: a pool ticket stays in its band, and no FARM has already broken the stop rule.
for (const r of radar.rows as { slug: string; change_7d: number | null; farm: { verdict: string; ticket_usd: number } }[]) {
  if (radar.model.ticket === 'pool' && (r.farm.ticket_usd < 5000 || r.farm.ticket_usd > 50000)) problems.push(`${r.slug}: pool ticket ${r.farm.ticket_usd}`);
  if (r.farm.verdict === 'FARM' && r.change_7d !== null && r.change_7d / 100 <= radar.stop) problems.push(`${r.slug}: FARM past the stop rule`);
}
if (problems.length > 0) fail(`the board would be refused:\n  ${problems.slice(0, 10).join('\n  ')}`);

mkdirSync(out, { recursive: true });
const board = {
  as_of: radar.as_of,
  source: radar.source,
  model: radar.model,
  ledger: radar.ledger,
  fit: {
    protocols: {
      leave_one_out: 'each comp priced by a fit on all the others; terms picked on all the data',
      five_fold: 'each fifth of the protocols scored by a fit on the other four; the base rate scored on the same folds',
      by_time: 'fitted on the older half by listing date, scored on the newer half; the base rate and the flat multiple on the same split',
      blind: 'terms picked on the older half alone, fitted there, scored on the newer half (the by_time split)',
      note: 'one split of the newer half: Brier gaps of a few thousandths, such as nested_brier_by_time against the years-listed-alone row, may be noise',
    },
    selection: 'every subset of the candidate terms is scored on two held-out errors; the kept set has the lowest mean among sets a random-noise control cannot improve on both. The first row is the baseline; each other row toggles one term on the kept set, and noise_beats_it marks a rejected term whose set the control improves on both.',
    value_kept: { terms: Object.keys(radar.value.spec), loo_miss: +radar.value.held.looMiss.toFixed(4), by_time_miss: +radar.value.held.wfMiss.toFixed(4), nested_by_time_miss: +radar.value.nested.toFixed(4), picked_blind: radar.value.blind },
    value_terms: radar.value.tests.map((t: { term: string; loo: number; wf: number; kept: boolean; ok?: boolean }) => ({ term: t.term, loo_miss: +t.loo.toFixed(4), by_time_miss: +t.wf.toFixed(4), kept: t.kept, noise_beats_it: !t.kept && t.ok === false })),
    odds_kept: { terms: ['age', ...radar.odds.cols], brier_5fold: +radar.odds.brier.toFixed(4), brier_by_time: +radar.odds.time.toFixed(4), nested_brier_by_time: +radar.odds.nested.toFixed(4), picked_blind: ['age', ...radar.odds.blind] },
    odds_terms: radar.odds.tests.map((t: { term: string; brier: number; time: number; kept: boolean; ok?: boolean }) => ({ term: t.term, brier_5fold: +t.brier.toFixed(4), brier_by_time: +t.time.toFixed(4), kept: t.kept, noise_beats_it: !t.kept && t.ok === false })),
    value_bootstrap_se: Object.fromEntries(radar.value.sd.map((x: number, i: number) => [i ? radar.value.fit.cols[i - 1] : 'intercept', +x.toFixed(4)])),
    odds_base_brier_5fold: +radar.odds.baseBrier.toFixed(4),
    odds_base_brier_by_time: +radar.odds.baseTime.toFixed(4),
    rank_range: `P10-P90 rank over 200 seeded refits of the value and the odds together; median width ${radar.value.width} places, so only the top group's order is firm`,
    range_coverage_by_time: { p25_p75: +radar.value.cover50.toFixed(4), p10_p90: +radar.value.cover80.toFixed(4) },
  },
  set_aside_by_radar: radar.set_aside.filter((s: { radar?: boolean }) => s.radar).map((s: { slug: string; reason: string }) => ({ slug: s.slug, reason: s.reason })),
  note: 'implied_value_usd = value_if_launch_usd x launch_odds, both fitted on this snapshot alone, their terms chosen by held-out tests and a noise control; an estimate, not a price or a prediction that a token will launch. farm figures assume the stated ticket and drop share.',
  rows: radar.rows,
};
writeFileSync(join(out, 'board.json'), `${JSON.stringify(board)}\n`);
// The page rebuilds the board from the snapshot with dashboard/model.js and checks it against these ranks.
const ranks = radar.rows.map((r: Row) => [r.slug, r.rank, r.implied_value_usd]);
writeFileSync(join(out, 'data.js'), `window.RADAR_SNAPSHOT=${JSON.stringify(snapshot)};\nwindow.RADAR_PLAYBOOK=${JSON.stringify(playbook)};\nwindow.RADAR_BOARD=${JSON.stringify(ranks)};\n`);

/** Copy a directory's regular files (no dot-files), refusing any network address in the page's source. */
function copyDir(from: string, to: string): string[] {
  mkdirSync(to, { recursive: true });
  const names = readdirSync(from).filter((n) => !n.startsWith('.') && statSync(join(from, n)).isFile()).sort();
  for (const name of names) {
    if (/\.(html|css|js)$/.test(name) && /https?:\/\//.test(readFileSync(join(from, name), 'utf8'))) fail(`${name} names a network address`);
    copyFileSync(join(from, name), join(to, name));
  }
  return names;
}

const pageFiles = copyDir(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyDir(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3 || shots.length > 4) fail(`screenshots/ holds ${shots.length} images: hand in 3 (board, detail, filtered)`);

// Written last: the scorer rebuilds the dossier from this directory and compares the bytes.
const dossier = buildDossier(out, { text_max_bytes: 65_536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } });
writeFileSync(join(out, 'dossier.json'), dossier);
if (Buffer.from(dossier).includes('[Cut at ')) process.stderr.write('token radar: warning: the dossier cut the page source; the judge reads only part of it\n');

const c = radar.ledger;
process.stdout.write(
  `token radar: ${c.protocols} protocols, ${c.board} pre-token rows ranked (${snapshot.watchlist.length} watchlist), value fitted on ${c.comps} traded tokens, ${c.set_aside} products set aside\n` +
    `token radar: wrote board.json, data.js, dashboard/ (${pageFiles.length} files), screenshots/ (${shots.length}) and dossier.json (${dossier.length} bytes) to ${out}\n`,
);
