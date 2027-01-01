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

/** Pixels a redrawn picture is given for each one it covers on screen, and between how few and how many it is left as it is; never under so many. */
const FIT = 1.25, FIT_LEAST = 1.1, FIT_MOST = 1.5, FIT_FLOOR = 32

/**
 * How many pixels, across and down, a redrawn picture needs so that none of the opening's pixels on
 * screen goes without its own, and few are drawn that nobody sees: an opening 100 m off is a tenth of
 * the screen. Written into `size`, which holds the size it had. That is kept while it still serves, so an
 * eye that sways does not change the picture's grain.
 *
 * `points`: nine of the opening, three by three, each as its two tangents from straight through it and
 * its two places on screen in pixels. `wide`, `high`: the picture's window, in tangents.
 */
export function farPictureFit(points: ArrayLike<number>, wide: number, high: number, most: readonly [number, number], size: [number, number]): void {
  let across = 0, down = 0
  // Pixels for each unit of tangent, where they stand closest: the near side of an opening seen aslant.
  const dense = (i: number, j: number, tangent: number): number =>
    Math.hypot(points[j * 4 + 2] - points[i * 4 + 2], points[j * 4 + 3] - points[i * 4 + 3]) / Math.max(Math.abs(points[j * 4 + tangent] - points[i * 4 + tangent]), 1e-6)
  for (let i = 0; i < 9; i++) {
    if (i % 3 < 2) across = Math.max(across, dense(i, i + 1, 0))
    if (i < 6) down = Math.max(down, dense(i, i + 3, 1))
  }
  const need = [across * wide, down * high]
  for (let k = 0; k < 2; k++) {
    if (size[k] <= most[k] && size[k] >= Math.min(most[k], need[k] * FIT_LEAST) && size[k] <= Math.max(FIT_FLOOR, need[k] * FIT_MOST)) continue
    size[k] = Math.min(most[k], Math.max(FIT_FLOOR, Math.ceil(need[k] * FIT)))
  }
}

/** How steeply down the horizon of level ground at height `y` lies, seen from `over` metres above it. 0 on a flat world. */
export function horizonFall(over: number, radius: number, y: number): number {
  if (!Number.isFinite(radius) || !(radius > 0) || !(over > 0)) return 0
  return Math.sqrt((2 * over) / ((1 + y / radius) * radius))
}
