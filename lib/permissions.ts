// Client-safe entry point for the permission constants. Components import the
// constants from here instead of reaching into convex/utils (guardrail
// components-no-convex-utils); the single source of truth stays in convex/utils.
export { PERMISSIONS } from "@/convex/utils/permissions";
