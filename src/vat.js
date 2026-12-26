/**
 * Each fuel's VAT schedule: the rate in force from each start day, oldest first; the first applies to all earlier days.
 * Display prices derive from this, never the API's value_inc_vat: the API prices an open row (valid_to null) at today's
 * VAT rather than its period's, and a closed row spanning a VAT change at one of the two rates (seen 2026-10-21).
 */
const SCHEDULE = {
  electricity: [
    { from: '0000-01-01', rate: 0.05 },
    { from: '2026-10-01', rate: 0 }, // temporary zero rate, extended to 30 June 2027 at Budget 2026
    { from: '2027-07-01', rate: 0.05 },
  ],
  gas: [{ from: '0000-01-01', rate: 0.05 }],
};

/** The schedule entries of `fuel`; throws on an unknown fuel. */
function periodsOf(fuel) {
  const periods = SCHEDULE[fuel];
  if (!periods) throw new Error(`unknown fuel ${JSON.stringify(fuel)}`);
  return periods;
}

/** The VAT rate (0.05 or 0) on a UK day (YYYY-MM-DD) for `fuel`. */
export function vat(fuel, day) {
  return periodsOf(fuel).findLast((p) => p.from <= day).rate;
}

/** The start days of the VAT periods that overlap `[fromDay, toDay)`; one entry means the span lies inside one period. */
export function vatPeriodsBetween(fuel, fromDay, toDay) {
  const periods = periodsOf(fuel);
  return periods
    .filter((p, i) => p.from < toDay && (i + 1 === periods.length || periods[i + 1].from > fromDay))
    .map((p) => p.from);
}

/** `exc` with VAT for `fuel` on `day`, rounded to 4 dp; null stays null. */
export function incVat(exc, fuel, day) {
  return exc === null ? null : Math.round(exc * (1 + vat(fuel, day)) * 1e4) / 1e4;
}
