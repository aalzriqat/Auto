/**
 * SCRUM-178 v2, D-24 CS-1(e): the census result shape shared by the census test files.
 */
export type Candidate = {
  siteId: string;
  file: string;
  line: number;
  roles: string[];
  disposition: "TRANSMISSION" | "NON_TRANSMISSION" | "UNRESOLVED" | "UNACCOUNTED";
  reason: string;
};
export type Census = {
  candidates: Candidate[];
  totals: Record<string, number>;
  unresolved: Candidate[];
  unaccounted: Candidate[];
  orphans: { siteId: string; kind: string }[];
  incomplete: boolean;
};
