// Matches private.appeal_window_end() in the database:
//   p_from + make_interval(months => …)
// The hub's database runs in UTC, so this does the same calendar-month
// addition in UTC (including month-end clamping) and keeps the UTC time of day.
// The member page uses this so the date it shows is the date the database enforces.

export function monthsLater(iso: string, months: number): string {
  const from = new Date(iso);
  if (Number.isNaN(from.getTime()) || !Number.isFinite(months)) return "";
  const lastDay = new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + months + 1, 0),
  ).getUTCDate();
  return new Date(
    Date.UTC(
      from.getUTCFullYear(),
      from.getUTCMonth() + months,
      Math.min(from.getUTCDate(), lastDay),
      from.getUTCHours(),
      from.getUTCMinutes(),
      from.getUTCSeconds(),
      from.getUTCMilliseconds(),
    ),
  ).toISOString();
}
