/** One charge–bill pair that could belong together. */
export type Edge = { row: string; mail: string; score: number };

/** Two answers this close in total score are not told apart: the user decides. */
const TIE_MARGIN = 3;

/**
 * Gives each charge at most one bill and each bill at most one charge so that the total score of the statement is the
 * highest (Hungarian method). `contested`: bills that two charges could swap for almost the same total.
 */
export function assignBills(edges: Edge[]): { assigned: Map<string, string>; contested: Map<string, Set<string>> } {
  const rows = [...new Set(edges.map((e) => e.row))].sort();
  const mails = [...new Set(edges.map((e) => e.mail))].sort();
  const score = new Map(edges.map((e) => [`${e.row}\n${e.mail}`, e.score]));
  const of = (row: string, mail: string) => score.get(`${row}\n${mail}`);
  const n = rows.length;
  // One extra column per row stands for "no bill" and costs nothing.
  const m = mails.length + n;
  const cost = (i: number, j: number) => (j <= mails.length ? -(of(rows[i - 1], mails[j - 1]) ?? 0) : 0);
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(m + 1).fill(0);
  const rowOf = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    const way = new Array<number>(m + 1).fill(0);
    const least = new Array<number>(m + 1).fill(Infinity);
    const used = new Array<boolean>(m + 1).fill(false);
    rowOf[0] = i;
    let j0 = 0;
    do {
      used[j0] = true;
      const i0 = rowOf[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const reduced = cost(i0, j) - u[i0] - v[j];
        if (reduced < least[j]) { least[j] = reduced; way[j] = j0; }
        if (least[j] < delta) { delta = least[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[rowOf[j]] += delta; v[j] -= delta; } else least[j] -= delta;
      }
      j0 = j1;
    } while (rowOf[j0] !== 0);
    do { rowOf[j0] = rowOf[way[j0]]; j0 = way[j0]; } while (j0);
  }

  const assigned = new Map<string, string>();
  for (let j = 1; j <= mails.length; j++) {
    const row = rows[rowOf[j] - 1];
    if (row !== undefined && of(row, mails[j - 1]) !== undefined) assigned.set(row, mails[j - 1]);
  }
  const contested = new Map<string, Set<string>>();
  const pairs = [...assigned];
  for (const [i, [r1, m1]] of pairs.entries()) {
    for (const [r2, m2] of pairs.slice(i + 1)) {
      const [a, b] = [of(r1, m2), of(r2, m1)];
      if (a === undefined || b === undefined || a + b < of(r1, m1)! + of(r2, m2)! - TIE_MARGIN) continue;
      for (const r of [r1, r2]) contested.set(r, new Set([...contested.get(r) ?? [], m1, m2]));
    }
  }
  return { assigned, contested };
}
