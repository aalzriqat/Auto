/** Platform modules a website door may call or read without the extractor entering them. */

/**
 * Platform primitives a door may call without the extractor entering them, keyed
 * "<module path under convex/>#<exported name>". Anything else imported from a relative
 * module OUTSIDE the website family is either followed or reported in `unresolved`, so
 * a handler moved to a new module, a namespace import or a default import cannot hide a
 * condition. Each entry is owned and tested elsewhere; the reason says why.
 */
export const PLATFORM_PRIMITIVES: Record<string, string> = {
  "utils/tenancy#requireTenantAuth": "the permission and membership gate; its conditions are the door's permission fact",
  "utils/tenancy#requireOwnedRow": "the caller-supplied row-id ownership gate; named in the door's ownedRows fact",
  "subscriptions#requireFeature": "the plan gate; named in the door's planGates fact",
  "subscriptions#requirePlanFeature": "the plan gate; named in the door's planGates fact",
  "subscriptions#hasPlanFeature": "the plan check; named in the door's planGates fact",
  "utils/subscriptionFeatures#requirePlanFeature": "the plan gate; named in the door's planGates fact",
  "utils/subscriptionFeatures#hasPlanFeature": "the plan check; named in the door's planGates fact",
  "rateLimit#rateLimiter": "the rate limiter component; named in the door's rateLimits fact",
  "rateLimit#checkTenantWriteLimit": "the per-dealership write limiter",
  "domainRegistrar#domainRegistrarService": "the paid registrar boundary; named in the door's registrar fact",
  "utils/auditLog#writeAuditLog": "append-only audit row; asserted per cell by the permission tests",
  "utils/env#getValidatedEnv": "reads process env; the Turnstile secret branch is a door fact",
  "utils/notifications#notifyUser": "notification side effect after the lead is stored, no access decision",
  "utils/leadActivity#recordLeadCreated": "activity-log side effect after the lead is stored, no access decision",
  "utils/leadAssignment#resolveGeneratedLeadAssignee": "picks the assignee of a lead already accepted; tested in its own suite",
  "websiteConfig#normalizedCustomDomain": "pure string normaliser; its outcome is read through the door's validation facts",
  "websiteConfig#normalizedWebsiteHost": "pure string normaliser",
  "websiteConfig#platformDomainForSlug": "pure string builder",
  "websiteConfig#sectionKeyForWebsiteForm": "pure mapping from form type to section key",
  "websiteConfig#validateCustomDomain": "pure validator; the door branches on its `.ok`",
  "websiteConfig#validateSubdomainSlug": "pure validator; the door branches on its `.ok`",
  "websiteConfig#DEFAULT_ENABLED_WEBSITE_SECTIONS": "a constant of the website config module",
  "websiteConfig#DEFAULT_WEBSITE_SECTION_KEYS": "a constant of the website config module",
  "websiteConfig#WEBSITE_FORM_TYPES": "a constant of the website config module",
  "websiteConfig#WEBSITE_DOMAIN_TARGET": "a constant of the website config module (the DNS target)",
  "utils/permissions#PERMISSIONS": "the permission name constants; the door's permission fact reads them",
  "_generated/api#internal": "generated function references, only ever passed to ctx.run*; the door's internalCalls fact names them",
  "_generated/api#api": "generated function references, only ever passed to ctx.run*",
  ...Object.fromEntries(
    ["_generated/server", "functions"].flatMap((module) =>
      ["query", "mutation", "action", "internalQuery", "internalMutation", "internalAction"].map((name) => [
        `${module}#${name}`,
        "the Convex registration wrapper",
      ]),
    ),
  ),
};

/** Constants of the platform modules: reading one as a value hides no code. */
export const PLATFORM_DATA = new Set([
  "utils/permissions#PERMISSIONS",
  "_generated/api#internal",
  "_generated/api#api",
  "websiteConfig#DEFAULT_ENABLED_WEBSITE_SECTIONS",
  "websiteConfig#DEFAULT_WEBSITE_SECTION_KEYS",
  "websiteConfig#WEBSITE_FORM_TYPES",
  "websiteConfig#WEBSITE_DOMAIN_TARGET",
]);
