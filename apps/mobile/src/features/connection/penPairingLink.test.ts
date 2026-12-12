import { describe, expect, it } from "vite-plus/test";

import { resolvePenPairingDeepLink } from "./penPairingLink";

const SAMPLE_PEN_TOKEN = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8w";

describe("resolvePenPairingDeepLink", () => {
  it("treats an absent pen parameter as no deep link", () => {
    expect(resolvePenPairingDeepLink(undefined, "release")).toBeNull();
  });

  it.each(["", "   "])("rejects a present but empty pen parameter", (pen) => {
    expect(resolvePenPairingDeepLink(pen, "release")).toEqual({ valid: false });
  });

  it("accepts a valid bare payload on the build channel scheme", () => {
    expect(resolvePenPairingDeepLink(SAMPLE_PEN_TOKEN, "release")).toEqual({
      valid: true,
      payload: `goat2://pair?pen=${SAMPLE_PEN_TOKEN}`,
    });
    expect(resolvePenPairingDeepLink(SAMPLE_PEN_TOKEN, "dev")).toEqual({
      valid: true,
      payload: `goat2-dev://pair?pen=${SAMPLE_PEN_TOKEN}`,
    });
  });

  it("accepts an already valid full pairing URL and rejects malformed payloads", () => {
    const full = `goat2://pair?pen=${SAMPLE_PEN_TOKEN}`;
    expect(resolvePenPairingDeepLink(full, "release")).toEqual({ valid: true, payload: full });
    expect(resolvePenPairingDeepLink("!!!!", "release")).toEqual({ valid: false });
  });
});
