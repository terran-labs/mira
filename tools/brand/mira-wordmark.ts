/**
 * Generates the Mira wordmark and its icon into src/ui/brand/wordmarkPath.ts.
 *   npx tsx tools/brand/mira-wordmark.ts
 *
 * The wordmark is "Wide Horizon Slim" (Round 28 variant 2, derived from Round 26 #10 Cradle
 * Monolith and Round 27 #1 Monolith Matched Bell), approved by the owner on 30 November 2026:
 *
 *   - M: monumental 90-degree square top-left corner, uniform 38-39u stroke widths matched to R
 *     and A, upper-right 24.66-degree cut mirroring R's back top edge at symmetric offsets around
 *     I, and a sweeping lower-left concave bell flare balanced with A's right flare.
 *   - I: crisp square-edged pillar (39u) centered symmetrically beneath the four-pointed Mira star.
 *   - R: open-visor silhouette (W=164, r=46 outer bowl, 32u top bar, 24.66-degree back-top cut).
 *   - A: wraparound triangle with lower-left gap, shifted onto R's trailing tail across a crisp
 *     22u parallel channel so its lower-left corner comes to a razor point on the baseline.
 *   - Horizon underline: slim 21u curved keel bar (16u gap) tuned to align visually with the
 *     flared outer tips of M and A above it.
 *
 * The icon is Mira as a bold star with three swept orbits (see ICON below), chosen 23-24 November.
 *
 * Change a number here and run the tool; do not edit src/ui/brand/wordmarkPath.ts by hand.
 * Everything flattens to straight segments because wordmarkMesh.ts reads only M, L and Z.
 */
import { writeFileSync } from 'node:fs'
import { type Contour, crossings, meet, offsetLine, type P, shape, signedDistanceTo, sparkle, toPath } from '../../src/ui/brand/mira/geom'
import { Field } from '../../src/ui/brand/mira/field'

/** Path units. Cap height 178 matches the lobby's historic sizing baseline. */
const CAP = 178
/** Uniform main stroke weight across M, I, R, and A. */
const SW = 39
/** Exact geometry of R's back top cut (recess 38, hBar 32 -> 24.66 deg), mirrored onto M's upper right. */
const R_CUT_TOP = 33.41
const R_CUT_KNEE_Y = 72.76
/** High-resolution distance field sampling for the canonical shipped wordmark. */
const CELL = 0.32
const TOLERANCE = 0.05
const { PI } = Math

// ---- geometry helpers ----------------------------------------------------------------------
const rect = (x0: number, y0: number, x1: number, y1: number): Contour => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
const add = (f: Field, ...cs: Contour[]): void => { for (const c of cs) f.polygon([c]) }
function cutPoly(f: Field, c: Contour): void {
  const xs = c.map(p => p[0]), ys = c.map(p => p[1])
  f.cut([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], (x, y) => signedDistanceTo([x, y], [c]))
}
const cutHalf = (f: Field, p: P, n: P): Field => {
  const l = Math.hypot(n[0], n[1]) || 1
  return f.cut([-1e4, -1e4, 1e4, 1e4], (x, y) => -((x - p[0]) * n[0] + (y - p[1]) * n[1]) / l)
}
const capClip = (f: Field, cap = CAP): void => { cutHalf(f, [0, 0], [0, -1]); cutHalf(f, [0, cap], [0, 1]) }
const letter = (f: Field, build: (g: Field) => void): void => { const g = f.blank(); build(g); f.merge(g) }

function quadPts(p0: P, p1: P, p2: P, steps = 40): P[] {
  const pts: P[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t
    pts.push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]])
  }
  return pts
}

function rrect(x0: number, y0: number, x1: number, y1: number, r: [number, number, number, number]): Contour {
  return shape([[x0, y0, r[0]], [x1, y0, r[1]], [x1, y1, r[2]], [x0, y1, r[3]]])
}

function trace(extent: [number, number, number, number], build: (f: Field) => void): Contour[] {
  const f = new Field(...extent, CELL)
  build(f)
  return f.trace(TOLERANCE)
}

// ---- approved wordmark: Wide Horizon Slim --------------------------------------------------
function curvedHorizonBar(x0: number, x1: number, y0: number, maxH: number, power: number): Contour {
  const cx = (x0 + x1) / 2, hw = (x1 - x0) / 2
  const under: P[] = []
  for (let i = 0; i <= 84; i++) {
    const u = 1 - 2 * i / 84
    const h = maxH * Math.pow(Math.max(0, Math.cos(u * PI / 2)), power)
    under.push([cx + u * hw, y0 + h])
  }
  return [[x0, y0], [x1, y0], ...under]
}

function leftBell(f: Field, footX: number, joinY = 82, reach = 62, innerX = footX + 38): void {
  const pts: P[] = [[innerX, CAP], ...quadPts([footX - reach, CAP], [footX, CAP], [footX, joinY], 40), [innerX, joinY]]
  add(f, pts)
}

function rightBell(f: Field, footX: number, wallXAtJoin: number, joinY = 132, reach = 30, innerX = footX - 42): void {
  const pts: P[] = [[innerX, CAP], ...quadPts([footX + reach, CAP], [footX, CAP], [wallXAtJoin, joinY], 40), [innerX, joinY]]
  add(f, pts)
}

function addMirroredRightPillar(g: Field, mEnd: number, sw: number): { peakOuter: P; peakInner: P } {
  const pTopOut: P = [mEnd - R_CUT_TOP, 0]
  const pKneeOut: P = [mEnd, R_CUT_KNEE_Y]
  const [inTop1, inTop2] = offsetLine(pTopOut, pKneeOut, sw)
  const pTopIn = meet(inTop1, inTop2, [0, 0], [100, 0])
  const pKneeIn = meet(inTop1, inTop2, [mEnd - sw, 0], [mEnd - sw, CAP])
  add(g, [pTopIn, pTopOut, pKneeOut, [mEnd, CAP], [mEnd - sw, CAP], pKneeIn])
  return { peakOuter: pTopOut, peakInner: pTopIn }
}

function monolithM(f: Field, x: number, W = 258): { width: number } {
  const sw = SW, diagW = 37.5, mEnd = x + W, vCx = x + W * 0.486
  letter(f, g => {
    const rp = addMirroredRightPillar(g, mEnd, sw)
    add(g, rect(x, 0, x + sw, CAP))
    const lTopOut: P = [x + 44, 0], lBotOut: P = [vCx + 14, CAP]
    const [li0, li1] = offsetLine(lTopOut, lBotOut, diagW)
    add(g, [meet(li0, li1, [0, 0], [100, 0]), lTopOut, lBotOut, meet(li0, li1, [0, CAP], [100, CAP])])
    const rTopIn: P = [rp.peakInner[0], 0], rBotOut: P = [vCx - 14, CAP]
    const [ro0, ro1] = offsetLine(rTopIn, rBotOut, -diagW)
    add(g, [rTopIn, meet(ro0, ro1, [0, 0], [100, 0]), meet(ro0, ro1, [0, CAP], [100, CAP]), rBotOut])
    cutHalf(g, [x, 0], [-1, 0])
    cutHalf(g, [mEnd - R_CUT_TOP, 0], [R_CUT_KNEE_Y, -R_CUT_TOP])
    cutHalf(g, [mEnd, 0], [1, 0])
    capClip(g)
  })
  return { width: W }
}

function squareStarI(f: Field, x: number): { width: number; cx: number } {
  const W = 44, stemW = SW, stemTop = 76, starY = 16, starR = 46, waist = 0.23
  const cx = x + W / 2
  letter(f, g => { add(g, rect(cx - stemW / 2, stemTop, cx + stemW / 2, CAP)); capClip(g) })
  add(f, sparkle(cx, starY, starR, waist))
  return { width: W, cx }
}

function cradleR(f: Field, x: number): { width: number; tailT0: P; tailT1: P } {
  const W = 164, sw = SW, hBar = 32, bowlY = 104, rBowl = 46, recess = 38
  const legTopL = x + W * 0.36, legTopR = legTopL + sw * 1.14
  const legBotR = x + W, legBotL = legBotR - sw * 1.14
  letter(f, g => {
    const midTop = bowlY - hBar, rOut = Math.min(rBowl, bowlY / 2)
    add(g, rrect(x, 0, x + W - 4, bowlY, [0, rOut, rOut, 0]))
    const cRight = x + W - 4 - sw * 1.02, cR = Math.max(8, (midTop - hBar) / 2)
    cutPoly(g, rrect(x - 10, hBar, cRight, midTop, [0, cR, cR, 0]))
    add(g, rrect(x, midTop, x + sw, CAP, [14, 0, 0, 0]))
    cutPoly(g, rect(x - 10, hBar, x + sw * 0.9, midTop))
    cutPoly(g, [[x - 10, -10], [x + recess, -10], [x + recess * 0.42, hBar + 6], [x - 10, hBar + 6]])
    add(g, [[legTopL, bowlY - 6], [legTopR, bowlY - 6], [legBotR, CAP], [legBotL, CAP]])
    capClip(g)
  })
  return { width: W, tailT0: [legTopR, bowlY - 6], tailT1: [legBotR, CAP] }
}

function exactNestedAX(rTail: { tailT0: P; tailT1: P }, aW = 240, nestGap = 22): number {
  const sw = SW, topFlat = 28
  const [c0, c1] = offsetLine(rTail.tailT0, rTail.tailT1, -nestGap)
  const tipX = meet(c0, c1, [0, CAP], [100, CAP])[0]
  const dxA = (aW - topFlat) / 2
  const cosA = CAP / Math.hypot(dxA, CAP)
  return tipX - sw / cosA
}

function nestedWrapA(f: Field, x: number, rTail: { tailT0: P; tailT1: P }, W = 240, nestGap = 22): { width: number; rightWall: (y: number) => number } {
  const sw = SW, hBar = sw * 0.84, gap = 24, topFlat = 28, rPeak = 4
  const cx = x + W / 2
  const l0: P = [x, CAP], l1: P = [cx - topFlat / 2, 0]
  const r1: P = [cx + topFlat / 2, 0], r0: P = [x + W, CAP]
  letter(f, g => {
    const [il0, il1] = offsetLine(l0, l1, sw)
    const [ir1, ir0] = offsetLine(r1, r0, sw)
    const apexIn = meet(il0, il1, ir0, ir1)
    const botInY = CAP - hBar
    const inBotL = meet(il0, il1, [0, botInY], [100, botInY])
    const inBotR = meet(ir1, ir0, [0, botInY], [100, botInY])
    add(g, shape([[l0[0], l0[1], 0], [l1[0], l1[1], rPeak], [r1[0], r1[1], rPeak], [r0[0], r0[1], 0]]))
    cutPoly(g, [inBotL, apexIn, inBotR])
    const [g0, g1] = offsetLine(il0, il1, gap)
    cutPoly(g, [
      meet(il0, il1, [0, botInY - 2], [100, botInY - 2]),
      meet(g0, g1, [0, botInY - 2], [100, botInY - 2]),
      meet(g0, g1, [0, CAP + 8], [100, CAP + 8]),
      meet(il0, il1, [0, CAP + 8], [100, CAP + 8]),
    ])
    const [c0, c1] = offsetLine(rTail.tailT0, rTail.tailT1, -nestGap)
    const dx = c1[0] - c0[0], dy = c1[1] - c0[1]
    cutHalf(g, c0, [-dy, dx])
    capClip(g)
  })
  return { width: W, rightWall: y => r0[0] + (r1[0] - r0[0]) * (1 - y / CAP) }
}

/** Approved Wide Horizon Slim parameters (horizon trimmed from +9u to +2u so ends visually lock with M & A tips). */
const APPROVED = {
  mWidth: 258,
  symGap: 28,
  leftBellReach: 62,
  leftBellJoinY: 82,
  rightBellReach: 30,
  rightBellJoinY: 132,
  aWidth: 240,
  nestGap: 22,
  barHeight: 21,
  barGap: 16,
  barExtend: 2,
  keelPower: 0.90,
}

function buildApprovedWordmark(f: Field): void {
  let x = 0
  const m = monolithM(f, x, APPROVED.mWidth)
  letter(f, g => { leftBell(g, 0, APPROVED.leftBellJoinY, APPROVED.leftBellReach, 38); capClip(g) })
  x += m.width + APPROVED.symGap

  const st = squareStarI(f, x)
  x += st.width + APPROVED.symGap

  const r = cradleR(f, x)
  const ax = exactNestedAX(r, APPROVED.aWidth, APPROVED.nestGap)
  const a = nestedWrapA(f, ax, r, APPROVED.aWidth, APPROVED.nestGap)
  const aEnd = ax + a.width
  letter(f, g => { rightBell(g, aEnd, a.rightWall(APPROVED.rightBellJoinY), APPROVED.rightBellJoinY, APPROVED.rightBellReach, aEnd - 44); capClip(g) })

  const barL = -APPROVED.leftBellReach - APPROVED.barExtend
  const barR = aEnd + APPROVED.rightBellReach + APPROVED.barExtend
  add(f, curvedHorizonBar(barL, barR, CAP + APPROVED.barGap, APPROVED.barHeight, APPROVED.keelPower))
}

// ---- the icon (unchanged) ------------------------------------------------------------------
// The owner chose it on 23 November 2026 (the lab's icon 33, "Swept rings", in white and blue),
// and on 24 November asked that nothing be cropped by the edge and the inner ring meet the star cleanly:
// Mira as a bold four-pointed star, with three orbits tilted steeply across the square and a world
// on each. It is kept in three parts (rings, worlds, star) so each can take its own colour, and
// so a platform that restyles icons can be given the parts as layers.
const ICON = {
  /** The square the parts are drawn in, and the margin the icon shows round it. */
  size: 200, margin: 6,
  /** Tilt of the orbits: the system seen from above its own plane, turned a little anticlockwise. */
  tilt: -0.32,
  /** The star's radius and the rings' thickness. */
  star: 52, line: 4,
  orbits: [[78, 30, 2.6, 8], [89, 37, -0.7, 9], [100, 44, 0.62, 11]] as [number, number, number, number][],
  nudge: [[5, -1], [0, 0], [0, 0]] as [number, number][],
}
function iconParts(): { rings: Contour[]; worlds: Contour[]; star: Contour[] } {
  const c = ICON.size / 2, blank = () => new Field(-30, -30, ICON.size + 30, ICON.size + 30, 0.25)
  const on = (rx: number, ry: number, a: number): P => { const x = rx * Math.cos(a), y = ry * Math.sin(a); return [c + x * Math.cos(ICON.tilt) - y * Math.sin(ICON.tilt), c + x * Math.sin(ICON.tilt) + y * Math.cos(ICON.tilt)] }
  const star = blank().polygon([sparkle(c, c, ICON.star, 0.14)]), worlds = blank(), rings = blank()
  const clearing = blank().polygon([sparkle(c, c, ICON.star + 10, 0.3).map(([x, y]): P => [c + (x - c) * 0.7, y])])
  const at = ICON.orbits.map(([rx, ry, a], k): P => { const p = on(rx, ry, a), n = ICON.nudge[k] ?? [0, 0]; return [p[0] + n[0], p[1] + n[1]] })
  at.forEach(([x, y], k) => worlds.circle(x, y, ICON.orbits[k][3]))
  for (const [rx, ry] of ICON.orbits) {
    const g = blank().stroke({ points: Array.from({ length: 201 }, (_, i) => on(rx, ry, 2 * PI * i / 200)), width: ICON.line })
    g.subtract(clearing)
    const line = Array.from({ length: 401 }, (_, i) => on(rx, ry, 2 * PI * i / 400))
    at.forEach(([x, y], k) => { const r = ICON.orbits[k][3]; if (Math.min(...line.map(p => Math.hypot(p[0] - x, p[1] - y))) < r + ICON.line / 2 + 1) g.cutCircle(x, y, r + 5) })
    rings.merge(g)
  }
  return { rings: rings.trace(0.03), worlds: worlds.trace(0.03), star: star.trace(0.03) }
}
const inSquare = (cs: Contour[]): string => cs.map(k => 'M' + k.map(([x, y]) => `${+x.toFixed(1)} ${+y.toFixed(1)}`).join('L') + 'Z').join('')

const cs = trace([-100, -56, 980, 240], buildApprovedWordmark)
const probs = crossings(cs)
if (probs.length) throw new Error(`Approved wordmark has crossing contours: ${probs.join(', ')}`)
const word = toPath(cs), parts = iconParts()
const segs = cs.reduce((n, c) => n + c.length, 0)
console.log(`wordmark ${word.width} by ${word.height} (${(word.width / word.height).toFixed(2)}:1), ${segs} segs, ${word.d.length} chars, crossings=OK; icon parts ${inSquare(parts.rings).length}, ${inSquare(parts.worlds).length} and ${inSquare(parts.star).length} chars`)
writeFileSync(new URL('../../src/ui/brand/wordmarkPath.ts', import.meta.url), `/**
 * The Mira wordmark and its icon, each as one vector path (fill-rule evenodd), generated by
 * tools/brand/mira-wordmark.ts. Generated: edit the tool, not this file.
 */
export const WORDMARK_WIDTH = ${word.width}
export const WORDMARK_HEIGHT = ${word.height}
export const WORDMARK_PATH = '${word.d}'
/**
 * The icon in three parts, in a ${ICON.size} square's coordinates: Mira as a star, three orbits and their
 * worlds. Shown with ICON_MARGIN of sky round the square.
 */
export const ICON_SIZE = ${ICON.size}
export const ICON_MARGIN = ${ICON.margin}
export const ICON_RINGS = '${inSquare(parts.rings)}'
export const ICON_WORLDS = '${inSquare(parts.worlds)}'
export const ICON_STAR = '${inSquare(parts.star)}'
`)
