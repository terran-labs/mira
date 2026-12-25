/**
 * World arch (#993): where the far world's ground meets the near arch's sill. Pure numbers.
 *
 * Both worlds are drawn on round planets (curve.ts): a point a flat distance d from the eye is
 * drawn (R + y) sin(d / R) along the ground and (R + y)(1 - cos(d / R)) under its height. At the
 * usual 770 m that lowers the near arch 4 cm at 8 m, 0.4 m at 25 m and 2.3 m at 60 m. The far
 * scene is lowered the same way from the far eye. So the two sills fall on one line only if the
 * far eye stands at the height that sees the far sill as steeply as the near eye sees the near one.
 */

/** A point's drawn place from the eye: metres along the ground, and metres it is drawn under its true height. */
export interface Drawn { run: number; drop: number }

/** Where a point `flat` metres off along the ground and `y` metres high in its world is drawn, on a planet of `radius` (Infinity: flat). */
export function drawnAt(radius: number, y: number, flat: number): Drawn {
  if (!Number.isFinite(radius) || !(radius > 0)) return { run: flat, drop: 0 }
  const t = Math.min(flat / radius, Math.PI / 2), r = radius + y
  return { run: r * Math.sin(t), drop: r * (1 - Math.cos(t)) }
}

/**
 * How high over the far sill the far eye must stand so that it sees that sill, `flat` metres off,
 * `fall` metres down for each metre along: as steeply as the near eye sees the near sill. With both
 * planets the same size and both sills at one height this is the near eye's own height over its sill.
 */
export function farEyeOverSill(fall: number, flat: number, farRadius: number, farSill: number): number {
  const at = drawnAt(farRadius, farSill, flat)
  return fall * at.run - at.drop
}

/** What the far eye sees, each as metres down for a metre along: its own sill, the far edge of the level deck, and level ground's horizon. */
export interface FarLines { sill: number; deck: number; horizon: number }

/** The lines an eye `over` metres above the far sill sees, `flat` metres back from it, with a deck running `deck` metres on beyond the sill. */
export function farLines(over: number, flat: number, deck: number, farRadius: number, farSill: number): FarLines {
  const near = drawnAt(farRadius, farSill, flat), edge = drawnAt(farRadius, farSill, flat + deck)
  return {
    sill: (over + near.drop) / Math.max(near.run, 1e-3),
    deck: (over + edge.drop) / Math.max(edge.run, 1e-3),
    horizon: horizonFall(over, farRadius, farSill),
  }
}

/** How steeply down the horizon of level ground at height `y` lies, seen from `over` metres above it. 0 on a flat world. */
export function horizonFall(over: number, radius: number, y: number): number {
  if (!Number.isFinite(radius) || !(radius > 0) || !(over > 0)) return 0
  return Math.sqrt((2 * over) / ((1 + y / radius) * radius))
}
