// The format of the series files in docs/data/<region>/: a daily series is stored as {runs, end}, one run per change of
// rate or version, so a day on which nothing changed adds nothing to a file that is committed daily. Everything else
// works on the expanded {days}, one entry per day.
const DAY_MS = 86400000;
const toMs = (day) => Date.parse(`${day}T00:00:00Z`);
const toDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** {runs: [{from, ...values}], end} of consecutive [{day, ...values}]; `end` is the day after the last, null when empty. */
function toRuns(days) {
  const runs = [];
  let end = null;
  let last = null;
  for (const { day, ...values } of days) {
    if (end !== null && day !== end) throw new Error(`day ${day} does not follow on: want ${end}`);
    const key = JSON.stringify(values);
    if (key !== last) runs.push({ from: day, ...values });
    last = key;
    end = toDay(toMs(day) + DAY_MS);
  }
  return { runs, end };
}

/** [{day, ...values}] for every day from the first run to before `end`. */
function toDays(runs, end) {
  return runs.flatMap(({ from, ...values }, i) => {
    const days = [];
    for (let t = toMs(from); t < toMs(runs[i + 1]?.from ?? end); t += DAY_MS) days.push({ day: toDay(t), ...values });
    return days;
  });
}

/** A family or cap file with `series` applied to each fuel's line and to each of its versions. */
function mapSeries(file, series) {
  const fuel = ({ versions, ...line }) => ({
    ...series(line),
    versions: Object.fromEntries(Object.entries(versions).map(([code, v]) => [code, series(v)])),
  });
  return { ...file, electricity: fuel(file.electricity), gas: fuel(file.gas) };
}

/** The stored form of a family or cap file: every {days} as {runs, end}. */
export const collapse = (file) => mapSeries(file, ({ days, ...rest }) => ({ ...rest, ...toRuns(days) }));

/** The inverse of collapse: every {runs, end} as {days}. */
export const expand = (file) => mapSeries(file, ({ runs, end, ...rest }) => ({ ...rest, days: toDays(runs, end) }));
