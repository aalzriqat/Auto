/** Row counts the organisation deletion keeps per table while it drains in batches (moved out of adminOrgs.ts under SCRUM-997; unchanged). */
export type DeletedCounts = Record<string, number>;

export function countDeletedRows(counts: DeletedCounts) {
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
}

export function mergeDeletedCounts(existing: DeletedCounts | undefined, batch: DeletedCounts) {
  const next: DeletedCounts = { ...(existing ?? {}) };
  for (const [table, count] of Object.entries(batch)) {
    next[table] = (next[table] ?? 0) + count;
  }
  return next;
}
