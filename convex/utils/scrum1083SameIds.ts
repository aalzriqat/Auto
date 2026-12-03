/** SCRUM-1083 (ONE-TIME, removable): true when both id lists hold the same ids in the same quantities. Sorts copies with an explicit code-unit comparator (ids are opaque strings), never the caller's arrays. */
export const sameIds = (a: readonly string[], b: readonly string[]): boolean => {
  const byCodeUnit = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
  return [...a].sort(byCodeUnit).join() === [...b].sort(byCodeUnit).join();
};
