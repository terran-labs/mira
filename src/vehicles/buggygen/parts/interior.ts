import type * as THREE from 'three/webgpu'
import { Mesh, toGame, type V3 } from './kit'

/**
 * The cockpit tub under the force field canopy: the buggy's own interior, one smooth matte
 * bowl that falls in a gentle continuous curve from the deck to a flat bottom, with a slim
 * rounded rim where it meets the deck. No seat, no dash, no lenses and nothing that glows.
 *
 * The owner, 4 December 2026 (#213): no hexagon shapes or patches of different coloured
 * materials inside a cockpit; and smooth "the actual vehicle body geometry", never a stand-in
 * bowl round the camera. So this is the real tub, and what makes it quiet is in here: the
 * outline and the wall are sampled finely at close detail and welded, so neither the opening
 * nor the wall shows a facet from the seat, and it is one surface in one material.
 *
 * Faces point into the cabin. The opening follows tools/buggy-bodies/build.py `make_tub`,
 * except that the deck height there came from casting rays onto the body; here it is a plane
 * that rises toward the tail, which is what those rays found to within about 2 cm.
 *
 * Built in build.py's frame (X right, Y back, Z up) and turned into the game frame by `toGame`.
 */
export const TUB = {
  /** Opening in plan: centre along the body, half length, half width, squareness (1 an ellipse). */
  y: .02, halfLen: .66, halfWid: .4, square: .6,
  /** Deck height at the opening's centre, and its rise per metre toward the tail. */
  deck: .739, deckRise: .123,
  /** Bowl bottom height; the wall falls to it as the fourth power of the way out. */
  floor: .42,
  /**
   * The rim, a rolled edge along the opening: its crown this far above the deck plane, the
   * radius it rolls into the cabin with, and how far out and down its outer side runs to sink
   * under the body's deck. The real deck lies between 30 mm under the plane and 11 mm over it
   * round the opening (measured by ray on the cage body), so the outer side reaches under it
   * everywhere and no seam shows.
   */
  rimLift: .014, rimRoll: .011, rimOut: .028, rimDown: .05,
}

/**
 * Sides round the opening, rings down the wall, and steps over each side of the rim, per
 * detail level. Levels are discrete (docs/PERFORMANCE-STANDARDS.md): only the close model is
 * dense.
 */
// With its wings out the close buggy has about 750 triangles to spare for its tub inside the
// 12,000 the close model may cost (tests/vehicles2/buggyDetail.test.ts); this takes 684.
const RESOLUTION = [{ around: 36, rings: 6, roll: 2 }, { around: 16, rings: 4, roll: 1 }, { around: 10, rings: 2, roll: 1 }] as const

export function buildInterior(detail: 0 | 1 | 2): { part: 'interior'; role: string; geometry: THREE.BufferGeometry }[] {
  const T = TUB, { around: n, rings: m, roll } = RESOLUTION[detail]
  const sp = (c: number, e: number) => Math.sign(c) * Math.abs(c) ** e
  /** The opening's edge in plan at outline position k (0..n round it), measured from the tub's centre. */
  const edge = (k: number): [number, number] => {
    const a = 2 * Math.PI * k / n
    return [T.halfWid * sp(Math.cos(a), T.square), T.halfLen * sp(Math.sin(a), T.square)]
  }
  const deckAt = (y: number) => T.deck + T.deckRise * y
  /** The edge at k with the way out from it in plan: square to the edge's direction, away from the centre. */
  const frame = (k: number) => {
    const [ox, oy] = edge(k), [ax, ay] = edge(k + .01), [bx, by] = edge(k - .01)
    let nx = ay - by, ny = bx - ax
    const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l
    if (nx * ox + ny * oy < 0) { nx = -nx; ny = -ny }
    return { ox, oy, nx, ny, crown: deckAt(T.y + oy) + T.rimLift }
  }
  /** The bowl at outline position k and g of the way out from its centre (0) to the rim's inner foot (1). */
  const surface = (k: number, g: number): V3 => {
    const f = frame(k), x = f.ox - f.nx * T.rimRoll, y = f.oy - f.ny * T.rimRoll, top = f.crown - T.rimRoll
    return [x * g, T.y + y * g, T.floor + (top - T.floor) * g ** 4]
  }
  // One welded surface from the rim's outer side, over its crown and down the wall to the
  // floor, so the normals run on without a break and nothing reads as a separate part.
  const tub = new Mesh(), rows: number[][] = []
  // The rim's outer side: a quarter turn from under the deck up to the crown.
  for (let i = 0; i < roll; i++) {
    const t = Math.PI / 2 * (1 - i / roll)
    rows.push(Array.from({ length: n }, (_, k) => { const f = frame(k), out = T.rimOut * Math.sin(t); return tub.vert(f.ox + f.nx * out, T.y + f.oy + f.ny * out, f.crown - T.rimDown * (1 - Math.cos(t))) }))
  }
  // Its inner side: from the crown a quarter turn into the cabin, ending upright at the wall's top.
  for (let i = 0; i < roll; i++) {
    const t = Math.PI / 2 * i / roll
    rows.push(Array.from({ length: n }, (_, k) => { const f = frame(k), out = -T.rimRoll * Math.sin(t); return tub.vert(f.ox + f.nx * out, T.y + f.oy + f.ny * out, f.crown - T.rimRoll * (1 - Math.cos(t))) }))
  }
  // The wall, from the rim's inner foot inward. It turns fastest near its top, so the rings crowd there.
  for (let j = 0; j < m; j++) { const g = (1 - j / m) ** .45; rows.push(Array.from({ length: n }, (_, k) => tub.vec(surface(k, g)))) }
  for (let j = 0; j + 1 < rows.length; j++) tub.skin(rows[j], rows[j + 1])
  const last = rows[rows.length - 1], centre = tub.vec(surface(0, 0))
  for (let k = 0; k < n; k++) tub.tri(last[k], last[(k + 1) % n], centre)
  return [{ part: 'interior', role: 'trim', geometry: tub.geometry(toGame) }]
}

export const INTERIOR_NUMBERS = Object.keys(TUB).length
