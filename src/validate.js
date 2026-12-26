import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readCsv } from './csv.js';
import { addDays, ukDay } from './days.js';
import { endpointsOf, MAPS } from './families.js';
import { expand } from './site/lib/runs.js';
import { vat, vatPeriodsBetween } from './vat.js';

/** The series modules that exist, read from src/series/: adding a series means adding its module there. */
export const KNOWN_SERIES = readdirSync(join(dirname(fileURLToPath(import.meta.url)), 'series'))
  .filter((n) => n.endsWith('.js'))
  .map((n) => n.slice(0, -'.js'.length))
  .sort();

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FORBIDDEN_KEYS = ['links', 'tariffs_active_at'];

/** Pushes failure messages for an invalid family config, plus the compiled matchers of the valid ones. */
function checkConfig(config, failures) {
  const matchers = [];
  const ids = new Set();
  for (const f of config.families ?? []) {
    if (ids.has(f.id)) failures.push(`family id ${JSON.stringify(f.id)} is repeated`);
    ids.add(f.id);
    if (typeof f.match !== 'string') {
      failures.push(`family ${f.id}: match ${f.match} is not a string`);
      continue;
    }
    // Listed verbatim so coverage is checkable: collect logs only log.match, so a family outside it would never fill.
    if (!config.log?.match?.includes(f.match)) {
      failures.push(`family ${f.id}: match ${JSON.stringify(f.match)} is not in log.match`);
    }
    if (!KNOWN_SERIES.includes(f.series)) {
      failures.push(`family ${f.id}: unknown series ${JSON.stringify(f.series)} (known: ${KNOWN_SERIES.join(', ')})`);
    }
    if (!KEBAB.test(f.id ?? '')) failures.push(`family id ${JSON.stringify(f.id)} is not kebab-case`);
    try {
      matchers.push({ id: f.id, re: new RegExp(f.match) });
    } catch {
      failures.push(`family ${f.id}: match ${JSON.stringify(f.match)} is not a valid regex`);
    }
  }
  return matchers;
}

/** The first path (dotted) at which an object or array holds a forbidden key, else null. */
function forbiddenKey(value, path = '') {
  if (value === null || typeof value !== 'object') return null;
  for (const [k, v] of Object.entries(value)) {
    const here = path ? `${path}.${k}` : k;
    if (!Array.isArray(value) && FORBIDDEN_KEYS.includes(k)) return here;
    const found = forbiddenKey(v, here);
    if (found) return found;
  }
  return null;
}

/** Failure messages for one CSV's rows (key uniqueness, order, open rows) and whether it is empty. */
function checkRows(rows, label, failures) {
  const seen = new Set();
  const byMethod = new Map(); // payment_method -> {last: ms of previous valid_from, count, open}
  for (const r of rows) {
    const key = JSON.stringify([r.valid_from, r.payment_method]);
    if (seen.has(key)) failures.push(`${label}: duplicate key ${key}`);
    seen.add(key);
    const s = byMethod.get(r.payment_method) ?? { last: null, count: 0, open: 0 };
    byMethod.set(r.payment_method, s);
    if (r.valid_from == null) {
      if (s.count > 0)
        failures.push(`${label}: empty valid_from after the first row of payment method ${r.payment_method}`);
    } else {
      const ms = Date.parse(r.valid_from);
      if (s.last !== null && ms < s.last)
        failures.push(`${label}: rows not oldest first at ${r.valid_from} (${r.payment_method})`);
      s.last = ms;
    }
    if (r.valid_to == null && ++s.open === 2) {
      failures.push(`${label}: more than one open row (empty valid_to) for payment method ${r.payment_method}`);
    }
    s.count++;
  }
}

/** Failure messages for closed rows whose derived inc VAT differs from the API's, skipping rows that span a VAT change. */
function checkVat(rows, label, fuel, availableFrom, failures) {
  for (const r of rows) {
    if (r.valid_to == null) continue;
    const from = r.valid_from ?? availableFrom;
    if (!from) continue;
    const fromDay = ukDay(from);
    const toDay = addDays(ukDay(new Date(Date.parse(r.valid_to) - 1).toISOString()), 1);
    if (vatPeriodsBetween(fuel, fromDay, toDay).length !== 1) continue;
    const rate = vat(fuel, fromDay);
    const want = r.value_exc_vat * (1 + rate);
    if (!(Math.abs(want - r.value_inc_vat) <= 1e-4)) {
      failures.push(
        `${label}: row ${r.valid_from ?? '(null)'}..${r.valid_to} value_inc_vat ${r.value_inc_vat} is not value_exc_vat ${r.value_exc_vat} x (1 + ${rate}) = ${want}: VAT schedule in vat.js may be stale`,
      );
    }
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Round-trips through Date so an impossible day such as 2026-02-30 (which Date.parse rolls into March) fails.
const isDay = (v) =>
  typeof v === 'string' && DAY.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Pushes failures for a cap.json row of the wrong shape; returns whether the row is well formed. */
function checkCapRow(r, i, regionKeys, failures) {
  const at = `cap.json[${i}]`;
  const before = failures.length;
  if (r === null || typeof r !== 'object') {
    failures.push(`${at}: not an object`);
    return false;
  }
  if (!isDay(r.from)) failures.push(`${at}: from ${JSON.stringify(r.from)} is not a YYYY-MM-DD day`);
  if (!isDay(r.to)) failures.push(`${at}: to ${JSON.stringify(r.to)} is not a YYYY-MM-DD day`);
  if (isDay(r.from) && isDay(r.to) && r.from > r.to) failures.push(`${at}: from ${r.from} is after to ${r.to}`);
  if (!regionKeys.includes(r.region))
    failures.push(`${at}: region ${JSON.stringify(r.region)} is not in families.json`);
  for (const fuel of ['electricity', 'gas']) {
    for (const k of ['unit', 'standing']) {
      if (!isNum(r[fuel]?.[k])) failures.push(`${at}: ${fuel}.${k} is not a number`);
      else if (r[fuel][k] <= 0) failures.push(`${at}: ${fuel}.${k} ${r[fuel][k]} is not above zero`);
    }
  }
  if (!isNum(r.typicalBill)) failures.push(`${at}: typicalBill is not a number`);
  if (typeof r.source !== 'string' || r.source === '') failures.push(`${at}: source is not a non-empty string`);
  return failures.length === before;
}

/** Validates the cap.json rows (schema, no overlap within a region; a gap only warns); returns the latest `to` or null. */
export function checkCap(rows, regionKeys, failures, warnings) {
  if (!Array.isArray(rows)) {
    failures.push('cap.json: not an array');
    return null;
  }
  const good = rows.filter((r, i) => checkCapRow(r, i, regionKeys, failures));
  const latest = good.reduce((l, r) => (l === null || r.to > l ? r.to : l), null);
  for (const region of regionKeys) {
    const mine = good.filter((r) => r.region === region).sort((a, b) => a.from.localeCompare(b.from));
    if (!mine.length) warnings.push(`cap.json: region ${region} has no cap rows`);
    else if (mine.at(-1).to < latest) {
      warnings.push(`cap.json: region ${region} has no cap after ${mine.at(-1).to} (others run to ${latest})`);
    }
    for (let i = 1; i < mine.length; i++) {
      const prev = mine[i - 1];
      const cur = mine[i];
      if (cur.from <= prev.to) {
        failures.push(`cap.json: region ${region} periods ${prev.from}..${prev.to} and ${cur.from}..${cur.to} overlap`);
      } else if (cur.from !== addDays(prev.to, 1)) {
        warnings.push(`cap.json: region ${region} has no cap between ${prev.to} and ${cur.from}`);
      }
    }
  }
  return latest;
}

/** Failures for one built series file: runs in day order from `first` (when known) to the day after `last`, every version null or in `codes`. */
function checkSeries(file, label, fuels, codes, first, last, failures) {
  for (const fuel of fuels) {
    const { runs, end } = file[fuel] ?? {};
    if (!Array.isArray(runs) || runs.length === 0) {
      failures.push(`${label}: ${fuel}.runs is missing or empty`);
      continue;
    }
    if (first && runs[0].from !== first) failures.push(`${label}: ${fuel} runs start ${runs[0].from}, want ${first}`);
    const i = runs.findIndex((r, n) => !isDay(r.from) || (n > 0 && r.from <= runs[n - 1].from));
    if (i >= 0) failures.push(`${label}: ${fuel} run ${i} from ${runs[i].from} is not a day after the run before it`);
    const want = addDays(last, 1);
    if (end !== want) failures.push(`${label}: ${fuel} runs end ${end}, want ${want} (the day after generatedAt)`);
    const unknown = runs.find((r) => r.version !== null && !codes.has(r.version));
    if (unknown)
      failures.push(`${label}: ${fuel} run from ${unknown.from} has version ${unknown.version}, not a listed version`);
  }
}

/** The day the Energy Price Guarantee ended: site/lib/compare.js's MIN_START, restated so this file needs no more of the site than its file format. */
const GUARANTEE_END = '2023-07-01';

/** A built series' days for a fuel; none when the file is malformed, which checkSeries reports. */
const daysOf = (file, fuel) => (Array.isArray(file?.[fuel]?.days) ? file[fuel].days : []);

/**
 * Warnings where a built cap series starts a period far from the variable tariff's rate that day. Since the Energy
 * Price Guarantee ended (July 2023) the variable tariff has charged the cap's unit rate and a little under its standing
 * charge, so a wider gap is most likely a mistyped cap.json row. A warning, not a failure: Octopus may one day price
 * away from the cap, and that must not stop the daily routine.
 */
export function capDrift(cap, variable, label) {
  const out = [];
  for (const fuel of ['electricity', 'gas']) {
    const theirs = new Map(daysOf(variable, fuel).map((d) => [d.day, d]));
    let prev = null;
    for (const d of daysOf(cap, fuel)) {
      const starts = d.unit !== prev?.unit || d.standingCharge !== prev?.standingCharge;
      prev = d;
      const v = theirs.get(d.day);
      if (!starts || d.day < GUARANTEE_END || !v) continue;
      for (const [k, limit] of [
        ['unit', 0.02],
        ['standingCharge', 0.25],
      ]) {
        if (d[k] == null || v[k] == null) continue;
        const gap = Math.abs(d[k] - v[k]) / v[k];
        if (gap > limit)
          out.push(
            `${label}: ${fuel} ${k} ${d[k]} from ${d.day} is ${Math.round(gap * 100)}% from the variable tariff (${v[k]})`,
          );
      }
    }
  }
  return out;
}

/** Failures for the build output under docsRoot when docs/data/families.json exists; `capFrom` is the first cap period's start, or null. */
function checkBuild(docsRoot, config, capFrom, failures, warnings) {
  const path = join(docsRoot, 'data', 'families.json');
  if (!existsSync(path)) return;
  const built = JSON.parse(readFileSync(path, 'utf8'));
  const last = ukDay(built.generatedAt);
  const targets = [];
  for (const f of config.families ?? []) {
    const b = built.families.find((x) => x.id === f.id);
    if (!b) {
      failures.push(`docs/data/families.json: family ${f.id} is missing`);
      continue;
    }
    if (JSON.stringify(b.fuels) !== JSON.stringify(f.fuels)) {
      failures.push(
        `docs/data/families.json: family ${f.id}: fuels ${JSON.stringify(b.fuels)} differ from families.json ${JSON.stringify(f.fuels)}`,
      );
    }
    targets.push({ id: f.id, fuels: f.fuels, versions: b.versions, first: b.versions[0]?.availableFrom ?? null });
  }
  targets.push({ id: 'cap', fuels: ['electricity', 'gas'], versions: [], first: capFrom });
  for (const region of Object.keys(config.regions)) {
    if (!(region in built.regions)) failures.push(`docs/data/families.json: region ${region} is missing`);
    const files = {};
    for (const family of targets) {
      const label = `docs/data/${region}/${family.id}.json`;
      let file;
      try {
        file = JSON.parse(readFileSync(join(docsRoot, 'data', region, `${family.id}.json`), 'utf8'));
      } catch (e) {
        failures.push(e.code === 'ENOENT' ? `${label}: missing` : `${label}: unreadable: ${e.message}`);
        continue;
      }
      const before = failures.length;
      checkSeries(file, label, family.fuels, new Set(family.versions.map((v) => v.code)), family.first, last, failures);
      if (failures.length > before) continue;
      try {
        files[family.id] = expand(file);
      } catch (e) {
        failures.push(`${label}: does not expand to days: ${e.message}`);
      }
    }
    const variable = (config.families ?? []).find((f) => f.kind === 'variable');
    if (files.cap && files[variable?.id])
      warnings.push(...capDrift(files.cap, files[variable.id], `docs/data/${region}/cap.json`));
  }
}

/** Validates families.json, cap.json and the data tree, and the build output when present; returns {failures, warnings, capThrough} (capThrough: the latest cap period's last day, for the build to compare with generatedAt). */
export function validate({ root, dataRoot = join(root, 'data'), docsRoot = join(root, 'docs') }) {
  const failures = [];
  const warnings = [];
  const config = JSON.parse(readFileSync(join(root, 'families.json'), 'utf8'));
  const matchers = checkConfig(config, failures);
  const regionKeys = Object.keys(config.regions);
  let capThrough = null;
  let capFrom = null;
  try {
    const caps = JSON.parse(readFileSync(join(root, 'cap.json'), 'utf8'));
    capThrough = checkCap(caps, regionKeys, failures, warnings);
    capFrom = Array.isArray(caps)
      ? (caps
          .map((r) => r?.from)
          .filter(isDay)
          .sort()[0] ?? null)
      : null;
  } catch (e) {
    failures.push(`cap.json: unreadable: ${e.message}`);
  }
  const productsDir = join(dataRoot, 'products');
  if (!existsSync(productsDir)) {
    failures.push(`${productsDir} is missing: run npm run collect to backfill data/ first`);
    return { failures, warnings, capThrough };
  }
  const loggedTariffs = new Set();
  const sold = new Set(); // the ids of the families with a stored tariff in some region

  for (const file of readdirSync(productsDir).filter((n) => n.endsWith('.json'))) {
    const code = file.slice(0, -'.json'.length);
    let detail;
    try {
      detail = JSON.parse(readFileSync(join(productsDir, file), 'utf8'));
    } catch (e) {
      failures.push(`products/${file}: unreadable: ${e.message}`);
      continue;
    }
    const bad = forbiddenKey(detail);
    if (bad) failures.push(`products/${file}: forbidden key ${bad}`);

    if (!config.log.match.some((p) => new RegExp(p).test(code))) {
      failures.push(`products/${file}: code matches no log.match pattern`);
      continue;
    }
    const owners = matchers.filter((m) => m.re.test(code)).map((m) => m.id);
    if (owners.length > 1) failures.push(`product ${code} is matched by more than one family: ${owners.join(', ')}`);

    const endpoints = endpointsOf(detail, regionKeys);
    if (endpoints.length) for (const id of owners) sold.add(id);

    for (const ep of endpoints) {
      loggedTariffs.add(ep.tariffCode);
      const label = `rates/${ep.tariffCode}/${ep.rel}.csv`;
      let rows;
      try {
        rows = readCsv(join(dataRoot, label));
      } catch (e) {
        failures.push(e.code === 'ENOENT' ? `${label}: missing (product ${code})` : e.message);
        continue;
      }
      if (owners.length && rows.length === 0) warnings.push(`${label}: no rows`); // products in no family are only logged
      checkRows(rows, label, failures);
      if (owners.length) checkVat(rows, label, MAPS[ep.map], detail.available_from, failures);
    }
  }

  // Judged from the directory names, so a tariff that has since left its product's detail is an orphan too.
  const ratesDir = join(dataRoot, 'rates');
  for (const tariff of existsSync(ratesDir) ? readdirSync(ratesDir) : []) {
    if (!loggedTariffs.has(tariff)) failures.push(`rates/${tariff} belongs to no stored product`);
  }

  for (const f of config.families ?? []) {
    if (!sold.has(f.id)) warnings.push(`family ${f.id} has no stored tariff in any region`);
  }
  checkBuild(docsRoot, config, capFrom, failures, warnings);
  return { failures, warnings, capThrough };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const { failures, warnings } = validate({ root });
  for (const w of warnings) console.log(`warn: ${w}`);
  for (const f of failures) console.log(`fail: ${f}`);
  console.log(`check:data: ${failures.length} failures, ${warnings.length} warnings`);
  process.exitCode = failures.length ? 1 : 0;
}
