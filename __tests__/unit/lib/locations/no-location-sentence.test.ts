/**
 * @jest-environment node
 *
 * Facelift F1-9 — `noLocationSentence`, the ladder the rows and the workbench
 * grid share. Moved here with the function by facelift F3 S1 (plan M1-2, from
 * `workbench-wc-order-selector.test.tsx`), unchanged; the selector's re-export
 * is pinned to be the same function until M3 deletes the selector.
 */

import { noLocationSentence } from "@/lib/locations/no-location-sentence";

describe("F1-9 — `noLocationSentence`, the ladder the rows and the workbench grid share", () => {
  it("first match wins: loading, failed with nothing loaded, zero, then the caller's sentence", () => {
    const unselected = "Choose a location to see products.";
    expect(noLocationSentence({ isLoading: true, loadFailed: true, count: 0 }, unselected)).toBe("Loading locations…");
    expect(noLocationSentence({ isLoading: false, loadFailed: true, count: 0 }, unselected)).toBe(
      "Couldn't load locations."
    );
    expect(noLocationSentence({ isLoading: false, loadFailed: false, count: 0 }, unselected)).toBe(
      "No locations configured."
    );
    expect(noLocationSentence({ isLoading: false, loadFailed: false, count: 3 }, unselected)).toBe(unselected);
    expect(noLocationSentence({ isLoading: false, loadFailed: true, count: 3 }, unselected)).toBe(unselected);
  });

  it("the selector's re-export is the same function, until M3 deletes the selector", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const selector = require("@/components/workbench/wc-order-selector");
    expect(selector.noLocationSentence).toBe(noLocationSentence);
  });
});
