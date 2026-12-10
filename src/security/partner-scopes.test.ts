import { describe, expect, it } from "vitest";
import {
  DEFAULT_PARTNER_SCOPES,
  FORBIDDEN_PARTNER_ACTIONS,
  OPTIONAL_SCOPES,
  getDefaultScopes,
  hasScope,
  validateScopes,
  type PartnerScope,
} from "./partner-scopes.js";

describe("security/partner-scopes", () => {
  it("returns fresh read-only default scopes", () => {
    const scopes = getDefaultScopes();
    expect(scopes).toEqual(["tracks:read", "posts:read"]);
    expect(scopes).toEqual([...DEFAULT_PARTNER_SCOPES]);

    scopes.push("tracks:write");
    expect(getDefaultScopes()).toEqual(["tracks:read", "posts:read"]);
  });

  it("checks granted scopes accurately", () => {
    const granted = ["tracks:read", "posts:write"];
    expect(hasScope(granted, "tracks:read")).toBe(true);
    expect(hasScope(granted, "posts:write")).toBe(true);
    expect(hasScope(granted, "posts:read")).toBe(false);
    expect(hasScope(granted, "tracks:write")).toBe(false);
  });

  it("always denies forbidden partner actions even if present in granted list", () => {
    const poisonedGrants = [...DEFAULT_PARTNER_SCOPES, ...FORBIDDEN_PARTNER_ACTIONS];
    for (const forbidden of FORBIDDEN_PARTNER_ACTIONS) {
      expect(hasScope(poisonedGrants, forbidden as unknown as PartnerScope)).toBe(false);
    }
  });

  it("validates allowed scopes and rejects any scope list containing forbidden actions", () => {
    expect(validateScopes(DEFAULT_PARTNER_SCOPES)).toBe(true);
    expect(validateScopes([...DEFAULT_PARTNER_SCOPES, ...OPTIONAL_SCOPES])).toBe(true);
    expect(validateScopes([])).toBe(true);

    for (const forbidden of FORBIDDEN_PARTNER_ACTIONS) {
      expect(validateScopes(["tracks:read", forbidden])).toBe(false);
    }
  });
});
