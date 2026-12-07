import { refuse } from "./scrum1019Inspection";

/** SCRUM-1083 (ONE-TIME, removable): every row set the door reads is small and pinned; a set larger than this is not the reviewed set. */
export const DOOR_READ_LIMIT = 2000;

/** Reads at most DOOR_READ_LIMIT rows of a query (`take`, never an unbounded read) and refuses when there are more. */
export async function boundedRows<Row>(query: { take(count: number): Promise<Row[]> }, what: string): Promise<Row[]> {
  const rows = await query.take(DOOR_READ_LIMIT + 1);
  return rows.length > DOOR_READ_LIMIT ? refuse(`SCRUM-1083: ${what} holds more than ${DOOR_READ_LIMIT} rows; it is not the reviewed set.`) : rows;
}