/**
 * How a large fern gives way to a hull (#1044; the Alpine lead, 24 December 2026; #1334).
 *
 * A grove's ferns stand a metre tall and nearly three across. Pressing each vertex a hull covers
 * straight down (landParting.ts, 'press', made for the low cascade ferns) cut such a fern in two at
 * the hull's edge: the covered half on the ground, the rest standing, and the fronds between pulled
 * into vertical ribbons. So a large fern moves as a plant, and what it does is decided once a plant
 * from its root and the hulls, not vertex by vertex:
 *
 * - Beside a hull it leans away: every vertex turns about the root, in the upright plane that points
 *   away from the hull, so the push grows with height along a frond and is capped at `most`.
 * - Under a hull it lies down along the hull's travel direction (or heading when slow), until the
 *   whole plant clears the hull's floor.
 * - Across frames (`stepFernLean`), each active fern keeps a persistent smoothed lean and lay state:
 *   once flattened under a hull its lay direction is rate-limited so turning or reversing never spins
 *   or flips it 180 degrees, rear-bumper departure never whips it backward, and it holds briefly in
 *   the vehicle's wake before rising smoothly upright.
 *
 * Both lean and lay are one kind of move (`comb`): seen from the root, in the upright plane of one
 * level direction, a vertex's angle from that direction along the ground shrinks, and nothing else
 * about it changes. So every vertex stays exactly as far from its root as it started, no two points
 * of the plant ever end further apart than they began (nothing stretches or tears, whatever the
 * mesh), and nothing is turned below the root's level.
 *
 * Plain arithmetic, no three.js: landParting.ts steps and publishes `PlantLean` each frame and its
 * vertex stage does what `leanVertex` does here.
 */
export const FERN_LEAN = {
  /** The most a plant leans, radians. */
  most: 1.1,
  /** Only the inner arch bears on the whole plant. Long, low tips can brush past independently. */
  contactShare: 0.65,
  /** The denser frond bases fold under a bumper as it reaches the root. */
  baseShare: 0.35,
  /** A plant's height above its root as a share of its reach, at most. */
  height: 0.85,
  /** How far any point of a plant is from its root as a share of its reach, at most. */
  far: 1.2,
  /** Share of the angle to the ground that a frond lying the plant's way keeps when it leans. */
  ground: 0.15,
  /** The least height above its root that a plant under a hull is laid down to, metres. */
  low: 0.06,
  /** A plant whose root is this far under a hull's edge (past the room kept round it) lies down fully, metres. */
  under: 0.3,
  /** Margin before `from == 0` where `deep` reaches 1 so side-lean drops smoothly to zero across the center. */
  centerPad: 0.15,
  /** Most lay share per second a fern folds down under an approaching hull (smooth 60 Hz motion without snapping). */
  layPressRate: 7.5,
  /** Seconds a laid-down fern stays pressed in a vehicle's wake before rising smoothly upright. */
  hold: 0.65,
  /** Exponential recovery rate (1/s) for a laid-down fern rising back upright after `hold`. */
  riseRate: 1.8,
  /** Exponential approach rate (1/s) when a hull pushes a standing fern further aside. */
  leanPushRate: 14,
  /** Exponential relaxation rate (1/s) when a side-leaning fern sways back upright. */
  leanReleaseRate: 3.2,
  /** Most radians/s an already laid-down fern may rotate its lay direction (prevents spin/reverse flips). */
  layTurnRate: 0.75,
  /** Lay share below which a fern is upright enough to adopt a new pass's travel direction freely. */
  layFreeTurn: 0.2,
  /** Most radians/s a side-leaning fern's lean vector may swing as a hull turns around it. */
  leanTurnRate: 5.5,
} as const

/** A hull on the level: centre, half height, heading, half length, half width, and optional horizontal velocity. */
export interface LeanHull {
  x: number; y: number; z: number; halfHeight: number
  fx: number; fz: number; halfLength: number; halfWidth: number
  vx?: number; vz?: number
}

/**
 * What one plant does. (x, z) is the level direction away from the hull and `angle` the lean that way
 * in radians. (fx, fz) is the lay direction and `keep` the share of its angle from that direction
 * that every vertex keeps: 1 standing as placed, near 0 lying flat along (fx, fz).
 */
export interface PlantLean { x: number; z: number; angle: number; fx: number; fz: number; keep: number }
export const standing = (): PlantLean => ({ x: 0, z: 1, angle: 0, fx: 0, fz: 1, keep: 1 })

/** Persistent per-fern state stepped across frames by `stepFernLean`. */
export interface FernLeanState {
  /** Current smoothed side-lean vector (unit direction * angle in radians). */
  lx: number; lz: number
  /** Current smoothed lay amount in [0, 1] (0 = upright, ~0.97 = flat under hull). */
  lay: number
  /** Unit level direction along which the fern is laid down. */
  layDirX: number; layDirZ: number
  /** Seconds remaining before a laid-down fern begins rising back upright. */
  hold: number
}

export const newFernLeanState = (): FernLeanState => ({ lx: 0, lz: 0, lay: 0, layDirX: 0, layDirZ: 1, hold: 0 })

/** True while a fern is bent, laid down, or still holding before rising back upright. */
export const isFernLeanActive = (s: Readonly<FernLeanState>): boolean =>
  s.lay > 1e-3 || s.hold > 0 || (s.lx * s.lx + s.lz * s.lz) > 1e-6

const smooth = (e0: number, e1: number, v: number) => {
  const span = e1 - e0
  if (!(span > 0)) return v >= e1 ? 1 : 0
  const t = Math.max(0, Math.min(1, (v - e0) / span))
  return t * t * (3 - 2 * t)
}

const wrapAngle = (a: number): number => {
  if (a > Math.PI) return a - Math.PI * 2
  if (a < -Math.PI) return a + Math.PI * 2
  return a
}

/** Rotate unit level vector (cx, cz) toward (tx, tz) by at most `maxTurn` radians. */
function turnToward(cx: number, cz: number, tx: number, tz: number, maxTurn: number, out: { x: number; z: number }): void {
  const from = Math.atan2(cz, cx)
  const delta = wrapAngle(Math.atan2(tz, tx) - from)
  const step = Math.max(-maxTurn, Math.min(maxTurn, delta))
  const next = from + step
  out.x = Math.cos(next)
  out.z = Math.sin(next)
}

const turnScratch = { x: 0, z: 1 }

/**
 * What a plant rooted at (rx, ry, rz) with fronds `reach` metres long does beside or under one hull,
 * with `gap` metres kept round the hull. Written to `out`; standing as placed (angle 0, keep 1) when
 * the hull is out of reach.
 */
export function plantLean(h: LeanHull, rx: number, ry: number, rz: number, reach: number, gap: number, out: PlantLean = standing()): PlantLean {
  out.x = 0; out.z = 1; out.angle = 0; out.fx = h.fx; out.fz = h.fz; out.keep = 1
  if (!(gap > 0) || !(h.halfHeight > 0) || !(reach > 0)) return out
  if (!Number.isFinite(h.x + h.y + h.z + h.fx + h.fz + rx + ry + rz + reach + gap)) return out
  // A hull's wheels hang about a metre below its box. One wholly above the plant leaves it alone.
  const top = ry + FERN_LEAN.height * reach
  const low = 1 - smooth(top, top + 0.6, h.y - h.halfHeight - 1)
  if (low <= 0) return out
  const fx = h.fx, fz = h.fz, sx = fz, sz = -fx
  // When moving, lay ferns along actual ground travel (so reversing lays backward instead of
  // flipping 180 degrees against motion); when slow or stationary, fall back to hull heading.
  let layX = fx, layZ = fz
  if (h.vx !== undefined && h.vz !== undefined && Number.isFinite(h.vx + h.vz)) {
    const speed = Math.hypot(h.vx, h.vz)
    if (speed > 0.35) { layX = h.vx / speed; layZ = h.vz / speed }
  }
  out.fx = layX; out.fz = layZ
  // Measured from the hull's footprint drawn in by `under`: the room kept round the hull is then
  // a band `round` wide with rounded corners, and the way from that inner box to the root, which
  // is the way the plant leans, turns smoothly as a corner passes. Over the inner box (and a small
  // `centerPad` around it) the plant lies flat and leans no way at all.
  const round = gap + FERN_LEAN.under
  const halfL = Math.max(h.halfLength - FERN_LEAN.under, 0), halfW = Math.max(h.halfWidth - FERN_LEAN.under, 0)
  const qx = rx - h.x, qz = rz - h.z
  const ra = qx * fx + qz * fz, rs = qx * sx + qz * sz
  let da = ra - Math.max(-halfL, Math.min(halfL, ra)), ds = rs - Math.max(-halfW, Math.min(halfW, rs))
  const from = Math.hypot(da, ds)
  const outside = from - round
  const contact = reach * FERN_LEAN.contactShare
  if (outside >= contact) return out
  if (from > 1e-4) { da /= from; ds /= from } else { da = 0; ds = 1 }
  // Start folding at the frond bases. Keep the full reach for height and floor clearance.
  // Fade out the side lean before the direction becomes undefined inside the hull.
  const base = reach * FERN_LEAN.baseShare
  const deep = smooth(0, base + round - FERN_LEAN.centerPad, base - outside)
  out.x = fx * da + sx * ds
  out.z = fz * da + sz * ds
  // A plant deep under a hull stops leaning, so it does not swing as the hull's middle passes over.
  out.angle = FERN_LEAN.most * smooth(0, contact, contact - outside) * low * (1 - deep)
  // Lying down: a point r from the root, turned to within `flat` of the lay direction along the
  // ground, is at most r sin(flat) high. The furthest point of the plant sets the angle that clears
  // the floor.
  const floor = Math.max(FERN_LEAN.low, h.y - h.halfHeight - 0.05 - ry)
  const flat = Math.asin(Math.min(1, floor / (FERN_LEAN.far * reach))) / Math.PI
  out.keep = 1 + (flat - 1) * deep * low
  return out
}

const combineOne = standing()

/**
 * Smoothly combine the lean and lay targets from multiple hulls without winner-take-all switching.
 * Lean vectors blend additively (capped at `FERN_LEAN.most`); lay takes the deepest clearance so
 * no hull ever gets poked through its floor, with lay direction weighted smoothly by each hull's lay.
 */
export function combinePlantLeans(
  hulls: readonly LeanHull[],
  count: number,
  rx: number,
  ry: number,
  rz: number,
  reach: number,
  gap: number,
  out: PlantLean = standing(),
): PlantLean {
  let sumLx = 0, sumLz = 0, maxLay = 0, sumFx = 0, sumFz = 0
  for (let i = 0; i < count; i++) {
    plantLean(hulls[i], rx, ry, rz, reach, gap, combineOne)
    if (combineOne.angle > 1e-5) {
      sumLx += combineOne.x * combineOne.angle
      sumLz += combineOne.z * combineOne.angle
    }
    const lay = 1 - combineOne.keep
    if (lay > 1e-5) {
      if (lay > maxLay) maxLay = lay
      const w = lay * lay
      sumFx += combineOne.fx * w
      sumFz += combineOne.fz * w
    }
  }
  const leanMag = Math.hypot(sumLx, sumLz)
  if (leanMag > 1e-5) {
    const clamped = Math.min(FERN_LEAN.most, leanMag)
    out.x = sumLx / leanMag
    out.z = sumLz / leanMag
    out.angle = clamped
  } else {
    out.x = 0; out.z = 1; out.angle = 0
  }
  const fMag = Math.hypot(sumFx, sumFz)
  if (maxLay > 1e-5 && fMag > 1e-5) {
    out.fx = sumFx / fMag
    out.fz = sumFz / fMag
    out.keep = 1 - maxLay
  } else {
    out.fx = 0; out.fz = 1; out.keep = 1
  }
  return out
}

/**
 * Advance a fern's persistent smoothed state by `dt` seconds toward instantaneous `target`, writing
 * the resulting smooth `PlantLean` to `out`.
 *
 * Guarantees continuous motion across direct center passes, tight turns, reversals, and multi-hull
 * crossings:
 * - Once laid down (`lay >= layFreeTurn`), `layDir` turns at most `layTurnRate` rad/s.
 * - While laid down or holding in a wake (`lay > 0.05`), opposing rear-bumper lean is suppressed
 *   so passing over a fern never whips it 180 degrees backward.
 * - Pressing down clears the hull floor immediately; recovery holds briefly then eases upright.
 */
export function stepFernLean(
  state: FernLeanState,
  target: Readonly<PlantLean>,
  dt: number,
  out: PlantLean = standing(),
): PlantLean {
  const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
  const targetLay = Math.max(0, Math.min(1, 1 - target.keep))

  // 1. Lay direction: adopt freely only while nearly upright; rate-limit once laid down so steering
  // or reversing over a flattened fern never helicopter-spins or flips it 180 degrees.
  if (targetLay > 0.02 && Number.isFinite(target.fx + target.fz)) {
    const tLen = Math.hypot(target.fx, target.fz)
    if (tLen > 1e-4) {
      const tfx = target.fx / tLen, tfz = target.fz / tLen
      if (state.lay < FERN_LEAN.layFreeTurn) {
        state.layDirX = tfx
        state.layDirZ = tfz
      } else if (safeDt > 0) {
        turnToward(state.layDirX, state.layDirZ, tfx, tfz, FERN_LEAN.layTurnRate * safeDt, turnScratch)
        state.layDirX = turnScratch.x
        state.layDirZ = turnScratch.z
      }
    }
  }

  // 2. Lay amount and wake hold: fold down smoothly at up to `layPressRate` (clearing the floor
  // before the chassis reaches the root), hold gently in the tire wake, then rise smoothly upright.
  if (targetLay > 0.02) {
    state.hold = Math.max(state.hold, FERN_LEAN.hold * Math.min(1, targetLay * 1.5))
    if (targetLay > state.lay) {
      state.lay = safeDt > 0 ? Math.min(targetLay, state.lay + FERN_LEAN.layPressRate * safeDt) : targetLay
    }
  } else if (safeDt > 0) {
    if (state.hold > 0) {
      state.hold = Math.max(0, state.hold - safeDt)
    } else if (state.lay > 0) {
      state.lay *= Math.exp(-FERN_LEAN.riseRate * safeDt)
      if (state.lay < 1e-3) state.lay = 0
    }
  }

  // 3. Side lean: suppress opposing rear-bumper lean while laid down so clearing a fern never
  // whips it backward, and bound angular swing speed around turning hulls.
  let tx = Number.isFinite(target.x * target.angle) ? target.x * target.angle : 0
  let tz = Number.isFinite(target.z * target.angle) ? target.z * target.angle : 0
  if (state.lay > 0.05) {
    const opp = tx * state.layDirX + tz * state.layDirZ
    if (opp < 0) {
      tx -= state.layDirX * opp
      tz -= state.layDirZ * opp
    }
    const allow = Math.max(0, 1 - state.lay * 1.25)
    tx *= allow
    tz *= allow
  }

  if (safeDt > 0) {
    // Never leave an opposing residual lean fighting a laid-down fern (which would lift flat fronds
    // back up into the hull floor via the second comb).
    if (state.lay > 0.2) {
      const curOpp = state.lx * state.layDirX + state.lz * state.layDirZ
      if (curOpp < 0) {
        const trim = 1 - Math.exp(-FERN_LEAN.leanPushRate * safeDt)
        state.lx -= state.layDirX * curOpp * trim
        state.lz -= state.layDirZ * curOpp * trim
      }
    }
    const curMag = Math.hypot(state.lx, state.lz)
    const tgtMag = Math.hypot(tx, tz)
    if (curMag > 0.05 && tgtMag > 0.05) {
      // Limit angular turn of the target vector relative to the current lean vector.
      turnToward(state.lx / curMag, state.lz / curMag, tx / tgtMag, tz / tgtMag, FERN_LEAN.leanTurnRate * safeDt, turnScratch)
      tx = turnScratch.x * tgtMag
      tz = turnScratch.z * tgtMag
    }
    const rate = tgtMag > curMag || state.lay > 0.4 ? FERN_LEAN.leanPushRate : FERN_LEAN.leanReleaseRate
    const alpha = 1 - Math.exp(-rate * safeDt)
    state.lx += (tx - state.lx) * alpha
    state.lz += (tz - state.lz) * alpha
    const nextMag = Math.hypot(state.lx, state.lz)
    if (nextMag > FERN_LEAN.most) {
      const s = FERN_LEAN.most / nextMag
      state.lx *= s
      state.lz *= s
    } else if (nextMag < 1e-4) {
      state.lx = 0
      state.lz = 0
    }
  }

  // 4. Emit smoothed PlantLean.
  const mag = Math.hypot(state.lx, state.lz)
  if (mag > 1e-4) {
    out.x = state.lx / mag
    out.z = state.lz / mag
    out.angle = mag
  } else {
    out.x = 0
    out.z = 1
    out.angle = 0
  }
  out.fx = state.layDirX
  out.fz = state.layDirZ
  out.keep = 1 - state.lay
  return out
}

/**
 * Turn (x, y, z), metres from the root, toward the level direction (ux, uz): its angle from that
 * direction, in the upright plane through it, becomes `keep` of what it was less `turn`, and no less
 * than `least` of what it was. Never more than the angle was, so nothing is stretched. What of it
 * hangs below the root's level (a frond tip down a bank) stays below by as much.
 */
function comb(p: { x: number; y: number; z: number }, ux: number, uz: number, keep: number, turn: number, least: number): void {
  const a = p.x * ux + p.z * uz, up = Math.max(p.y, 0)
  const r = Math.hypot(a, up)
  if (r < 1e-6) return
  const angle = Math.atan2(up, a)
  const to = Math.max(angle * keep - turn, angle * Math.min(keep, least))
  const a2 = r * Math.cos(to)
  p.x += ux * (a2 - a)
  p.z += uz * (a2 - a)
  p.y = r * Math.sin(to) + Math.min(p.y, 0)
}

/**
 * Where a vertex (dx, dy, dz) metres from its plant's root is drawn under `lean`, also from the
 * root. Written to `out`.
 */
export function leanVertex(lean: PlantLean, dx: number, dy: number, dz: number, out = { x: 0, y: 0, z: 0 }): { x: number; y: number; z: number } {
  out.x = dx; out.y = dy; out.z = dz
  if (lean.keep < 0.9999) comb(out, lean.fx, lean.fz, lean.keep, 0, 1)
  if (lean.angle > 1e-4) comb(out, lean.x, lean.z, 1, lean.angle, FERN_LEAN.ground)
  return out
}
