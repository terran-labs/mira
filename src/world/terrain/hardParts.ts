export const BUMPER = 0.5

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
  /** Highest drawn vertex when a tree continues above the measured wood. */
  crownTop?: number
}

/** Samples kept along a strut: shared by contact and plant profiles. */
export const HARD_SAMPLES = 7

/** Collects a generator's hard parts while it grows. */
export class HardParts {
  readonly struts: HardStrut[] = []

  /**
   * Record a strut drawn along `path(t)`, t from 0 to 1, with radius `radius(t)`. `widen` is the
   * most a surface pattern (flutes, ribs) adds to the radius, as a share of the radius.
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
