/**
 * Why there is no location to work at (facelift F1-9; moved here from
 * `components/workbench/wc-order-selector.tsx` by facelift F3 S1, plan M1-2,
 * G1-13 / OC-19, so that the selector can be deleted without taking the
 * sentence with it). The workbench, the journal, the stocker page and the two
 * dialogs read the same ladder.
 *
 * Pure: no React, no Next, no Prisma.
 */

/** The location list as the location chip reads it (`useLocation`). */
export interface LocationListState {
  isLoading: boolean;
  loadFailed: boolean;
  count: number;
}

/**
 * Facelift F1-9 (F0 FD2-3): why there is no location to work at, first match
 * wins. The states are the location chip's own (`LocationSwitcher`), so the
 * two never disagree: a failure is said only when nothing loaded, and a failed
 * refresh over a loaded list is still a list to choose from. `unselected` is
 * the caller's sentence for a loaded list with nothing chosen.
 */
export function noLocationSentence(list: LocationListState, unselected: string): string {
  if (list.isLoading) return "Loading locations…";
  if (list.loadFailed && list.count === 0) return "Couldn't load locations.";
  if (list.count === 0) return "No locations configured.";
  return unselected;
}
