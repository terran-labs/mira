/**
 * Long sweeps: the same check repeated over more worlds, seeds or gravities than a beta needs (#1103).
 *
 * A blocking run holds the cases that name a fault or cover a kind. With MIRA_LONG_SWEEPS=1 the
 * rest run too: `npm run test:sweeps`, at promotion and by hand after a change to their subject.
 * A case held back shows as skipped in the result line, never as passed.
 */
export const LONG_SWEEPS = process.env.MIRA_LONG_SWEEPS === '1'

/** The name of a case that belongs to the long sweeps. A skipped line with this prefix was held on purpose. */
export const sweepName = (inSweep: boolean, name: string): string => inSweep ? `long sweep: ${name}` : name
