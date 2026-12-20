/** Matches DB private.warning_counts(): 10 green = 1 yellow, 5 yellow = 1 red. */
export function redEquivalentCount(rows: readonly { level: string }[]): number {
  const green = rows.filter((w) => w.level === "green").length;
  const yellow = rows.filter((w) => w.level === "yellow").length + Math.floor(green / 10);
  const red = rows.filter((w) => w.level === "red").length + Math.floor(yellow / 5);
  return red;
}
