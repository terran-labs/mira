/**
 * The parts of a plant that look solid, recorded by the generator that draws them (issue 1011).
 *
 * The owner, 24 December 2026: "Many of the other new types of vegetation we've recently added have
 * colliders much smaller than their actual hard surface area. The mangrove trees, for example, allow
 * me to drive straight through their root systems." Every trunk collided as one capsule whose radius
 * was typed by hand beside the generator, so a trunk redrawn thicker, or given roots, kept its old
 * collider. Here the generator's own tube call records the path and radius it draws, and the
 * colliders are cut from that record (vegetationContact.ts): a plant redrawn collides to match with
 * no second edit.
 *
 * Plain numbers only, in the unit shape's frame (root at the origin, metres at scale 1), so this
 * module is free of three.js and Rapier and a test can read it without a renderer.
 */

/**
 * What a strut is to a vehicle:
 *  - `trunk`: the plant's one main axis. It carries the bend.
 *  - `stem`: a further upright (a side spine, a second trunk of a clump). It bends with the trunk.
 *  - `root`: a prop root, buttress root or surface root. It stays where it is planted.
 */
export type HardRole = 'trunk' | 'stem' | 'root'

export interface HardStrut {
  role: HardRole
  /** Samples along its centre line, root end first: x, y, z and the drawn radius, four floats each. */
  points: Float32Array
}

export interface HardShape {
  struts: readonly HardStrut[]
  /** Metres from the root to the top of the tallest trunk or stem, at unit scale. */
  height: number
}

/** Samples kept along a strut: enough for a wandering trunk's capsules to follow it. */
export const HARD_SAMPLES = 7

/** Collects a generator's hard parts while it grows. */
export class HardParts {
  readonly struts: HardStrut[] = []

  /**
   * Record a strut drawn along `path(t)`, t from 0 to 1, with radius `radius(t)`. `widen` is the
   * most a surface pattern (flutes, ribs) adds to the radius, as a share: the collider covers the
   * ridges' crests, since a hull stops on those.
   */
  record(
    role: HardRole,
    path: (t: number) => { x: number; y: number; z: number },
    radius: (t: number) => number,
    widen = 0,
    samples = HARD_SAMPLES,
  ): void {
    const points = new Float32Array(samples * 4)
    for (let i = 0; i < samples; i++) {
      const t = i / (samples - 1)
      const p = path(t)
      points[i * 4] = p.x; points[i * 4 + 1] = p.y; points[i * 4 + 2] = p.z
      points[i * 4 + 3] = Math.max(0, radius(t)) * (1 + widen)
    }
    // A strut drawn from its tip to the ground (a hanging prop root) is stored root end first.
    if (points[1] > points[(samples - 1) * 4 + 1]) {
      for (let a = 0, b = samples - 1; a < b; a++, b--) for (let k = 0; k < 4; k++) {
        const swap = points[a * 4 + k]; points[a * 4 + k] = points[b * 4 + k]; points[b * 4 + k] = swap
      }
    }
    if (points.every(Number.isFinite)) this.struts.push({ role, points })
  }

  shape(): HardShape {
    let height = 0
    for (const s of this.struts) {
      if (s.role === 'root') continue
      for (let i = 1; i < s.points.length; i += 4) height = Math.max(height, s.points[i])
    }
    return { struts: this.struts, height }
  }
}

/** The strut that carries the bend: the first trunk, else the tallest stem, else none. */
export function mainTrunk(shape: HardShape): HardStrut | undefined {
  let best: HardStrut | undefined, top = -Infinity
  for (const s of shape.struts) {
    if (s.role === 'trunk') return s
    if (s.role !== 'stem') continue
    const y = s.points[s.points.length - 3]
    if (y > top) { top = y; best = s }
  }
  return best
}

/**
 * A strut's drawn radius at height `y` above the root (unit frame), by its samples; its end's
 * radius beyond either end. 0 for a strut that does not reach within `slack` of that height.
 */
export function strutRadiusAt(strut: HardStrut, y: number, slack = 0): number {
  const p = strut.points, n = p.length / 4
  if (y < p[1] - slack || y > p[(n - 1) * 4 + 1] + slack) return 0
  for (let i = 1; i < n; i++) {
    const y0 = p[(i - 1) * 4 + 1], y1 = p[i * 4 + 1]
    if (y > y1) continue
    const t = y1 > y0 ? Math.min(1, Math.max(0, (y - y0) / (y1 - y0))) : 0
    return p[(i - 1) * 4 + 3] + (p[i * 4 + 3] - p[(i - 1) * 4 + 3]) * t
  }
  return p[(n - 1) * 4 + 3]
}

/**
 * The widest the hard parts stand from the plant's axis within a band of heights, unit frame:
 * each sample's distance from the axis plus its radius. What a vehicle at that height must not
 * pass inside of.
 */
export function hardReach(shape: HardShape, fromY: number, toY: number, roles?: readonly HardRole[]): number {
  let reach = 0
  for (const s of shape.struts) {
    if (roles && !roles.includes(s.role)) continue
    const p = s.points
    for (let i = 0; i < p.length; i += 4) {
      if (p[i + 1] < fromY || p[i + 1] > toY) continue
      reach = Math.max(reach, Math.hypot(p[i], p[i + 2]) + p[i + 3])
    }
  }
  return reach
}
