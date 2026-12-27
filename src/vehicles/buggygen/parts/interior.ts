import type * as THREE from 'three/webgpu'
import { Mesh, toGame } from './kit'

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
  /** Leave 30 mm above the bottom of the collision hull. The wall turns up beyond the heels. */
  floor: .202,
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
  const stepAngle = 2 * Math.PI / n
  /** Precompute outline positions, outward normals, crowns and bowl inner-foot points once for all rings. */
  const ox = new Float64Array(n), oy = new Float64Array(n)
  const nx = new Float64Array(n), ny = new Float64Array(n)
  const crown = new Float64Array(n)
  const inX = new Float64Array(n), inY = new Float64Array(n), inTop = new Float64Array(n)
  for (let k = 0; k < n; k++) {
    const a = stepAngle * k
    const ex = T.halfWid * sp(Math.cos(a), T.square), ey = T.halfLen * sp(Math.sin(a), T.square)
    const aPlus = stepAngle * (k + .01), aMinus = stepAngle * (k - .01)
    const ax = T.halfWid * sp(Math.cos(aPlus), T.square), ay = T.halfLen * sp(Math.sin(aPlus), T.square)
    const bx = T.halfWid * sp(Math.cos(aMinus), T.square), by = T.halfLen * sp(Math.sin(aMinus), T.square)
    let dnx = ay - by, dny = bx - ax
    const l = Math.hypot(dnx, dny) || 1; dnx /= l; dny /= l
    if (dnx * ex + dny * ey < 0) { dnx = -dnx; dny = -dny }
    const cr = T.deck + T.deckRise * (T.y + ey) + T.rimLift
    ox[k] = ex; oy[k] = ey; nx[k] = dnx; ny[k] = dny; crown[k] = cr
    inX[k] = ex - dnx * T.rimRoll; inY[k] = ey - dny * T.rimRoll; inTop[k] = cr - T.rimRoll
  }
  // One welded surface from the rim's outer side, over its crown and down the wall to the
  // floor, so the normals run on without a break and nothing reads as a separate part.
  const tub = new Mesh(), rows: number[][] = []
  const halfPi = Math.PI / 2, invRoll = 1 / roll, invM = 1 / m
  // The rim's outer side: a quarter turn from under the deck up to the crown.
  for (let i = 0; i < roll; i++) {
    const t = halfPi * (1 - i * invRoll)
    const out = T.rimOut * Math.sin(t), dz = T.rimDown * (1 - Math.cos(t))
    const row = new Array<number>(n)
    for (let k = 0; k < n; k++) row[k] = tub.vert(ox[k] + nx[k] * out, T.y + oy[k] + ny[k] * out, crown[k] - dz)
    rows.push(row)
  }
  // Its inner side: from the crown a quarter turn into the cabin, ending upright at the wall's top.
  for (let i = 0; i < roll; i++) {
    const t = halfPi * i * invRoll
    const out = -T.rimRoll * Math.sin(t), dz = T.rimRoll * (1 - Math.cos(t))
    const row = new Array<number>(n)
    for (let k = 0; k < n; k++) row[k] = tub.vert(ox[k] + nx[k] * out, T.y + oy[k] + ny[k] * out, crown[k] - dz)
    rows.push(row)
  }
  // The wall, from the rim's inner foot inward. It turns fastest near its top, so the rings crowd there.
  for (let j = 0; j < m; j++) {
    const g = (1 - j * invM) ** .45, rise = g ** 10.8
    const row = new Array<number>(n)
    for (let k = 0; k < n; k++) row[k] = tub.vert(inX[k] * g, T.y + inY[k] * g, T.floor + (inTop[k] - T.floor) * rise)
    rows.push(row)
  }
  for (let j = 0; j + 1 < rows.length; j++) tub.skin(rows[j], rows[j + 1])
  const last = rows[rows.length - 1], centre = tub.vert(0, T.y, T.floor)
  for (let k = 0; k < n; k++) tub.tri(last[k], last[(k + 1) % n], centre)
  return [{ part: 'interior', role: 'trim', geometry: tub.geometry(toGame) }]
}

export const INTERIOR_NUMBERS = Object.keys(TUB).length
