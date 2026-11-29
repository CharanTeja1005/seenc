const FIRST_MS = 4000;
const LONGEST_MS = 5 * 60 * 1000;

/**
 * How long to wait before trying again after a failed sync. Soon at first, for a
 * short drop or a file that changed; rarely if the same failure keeps happening.
 */
export function retryDelay(failuresBefore: number): number {
  return Math.min(FIRST_MS * 2 ** failuresBefore, LONGEST_MS);
}
