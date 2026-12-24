import * as T from 'three/webgpu'
import { frontPatch } from './sculptGeometry'
import type { ReySkeleton } from './skeleton'

export interface EyePose {
  blink: number
  gaze: number
  elevation?: number
}

type Face = (x: number, y: number) => number
type Eye = { start: number; iris: number; end: number }

/** The near head is a single skinned draw. Animate only its two eye spans, using
 * the same curved surface as the rest of the face. No per-frame mesh rebuild. */
export class ReyEyes {
  // Only the lid and its seat need the finer arc. Keep the iris bands coarse.
  readonly lidSides: number
  private readonly spans: Eye[] = []
  private neutral!: Float32Array
  private blink = -1
  private gaze = 0
  private elevation = 0
  private depth = 1
  private joints!: ReySkeleton['eyes']

  constructor(private readonly face: Face, private readonly sides: number, private readonly offset: () => number) {
    this.lidSides = sides * 2
  }

  /** Opposite halves of each ring form the two lids. Sculpt the closed pose
   * first so even the disappearing fold has good normals when it reopens. */
  lids(center: readonly [number, number]): T.BufferGeometry {
    const rows = [0, .33, .66, .94, 1]
    const lift = [.004, .011, .013, .013, .010]
    const g = frontPatch(center, rows.map((_, i) => [.042, .044, lift[i]] as const), this.face, this.lidSides)
    const p = g.attributes.position
    for (let i = this.lidSides; i < p.count; i++) {
      const j = i % this.lidSides
      const row = Math.floor(i / this.lidSides)
      const x = p.getX(j), y = p.getY(j)
      const height = (y - center[1]) / .044
      const seam = center[1] - .009 * height * height
      const v = T.MathUtils.lerp(y, seam, rows[row])
      p.setXYZ(i, x, v, this.face(x, v) - lift[row])
    }
    g.computeVertexNormals()
    // Leave the outer edge of the sclera fixed. Its inner edge travels with the iris.
    const start = this.offset()
    this.spans.push({ start, iris: start + p.count + this.sides, end: 0 })
    return g
  }

  endEye(): void {
    this.spans[this.spans.length - 1].end = this.offset()
  }

  /** A sliding lid has no travel at its corners. Measure the influence from
   * the sculpted closed edge, then bind that edge back to the open socket. */
  bind(geometry: T.BufferGeometry, rig: ReySkeleton): void {
    const { position: p, skinIndex, skinWeight } = geometry.attributes
    this.joints = rig.eyes
    const start = this.spans[0].start, end = this.spans[1].end
    this.neutral = new Float32Array(p.array.subarray(start * 3, end * 3))
    for (const [side, eye] of this.spans.entries()) {
      const { iris, upper, lower } = this.joints[side]
      for (let i = eye.start + this.lidSides; i < eye.iris - this.sides; i++) {
        const y = p.getY(eye.start + (i - eye.start) % this.lidSides)
        const travel = p.getY(i) - y
        const weight = Math.min(1, Math.abs(travel) / (travel < 0 ? .053 : .035))
        skinIndex.setY(i, rig.skeleton.bones.indexOf(travel < 0 ? upper : lower))
        skinWeight.setXY(i, 1 - weight, weight)
        p.setY(i, y)
      }
      for (let i = eye.iris; i < eye.end; i++) skinIndex.setX(i, rig.skeleton.bones.indexOf(iris))
    }
  }

  update(geometry: T.BufferGeometry, pose: EyePose | undefined, depth: number): void {
    const blink = pose && Number.isFinite(pose.blink) ? T.MathUtils.clamp(pose.blink, 0, 1) : 0
    const gaze = pose && Number.isFinite(pose.gaze) ? T.MathUtils.clamp(pose.gaze, -1, 1) : 0
    const elevation = pose && Number.isFinite(pose.elevation) ? T.MathUtils.clamp(pose.elevation!, -1, 1) : 0
    if (blink === this.blink && gaze === this.gaze && elevation === this.elevation && depth === this.depth) return
    const p = geometry.attributes.position
    const first = this.spans[0].start
    const rest = this.neutral
    for (const [side, eye] of this.spans.entries()) {
      const { upper, lower, iris } = this.joints[side]
      upper.position.y = .308 - blink * .053
      lower.position.y = .220 + blink * .035
      iris.position.x = (side ? .083 : -.083) + .008 * gaze
      iris.position.y = .264 + .004 * elevation
      // The bones own X and Y. Only the depth correction for the curved
      // cornea remains, evaluated on this small span of the head buffer.
      if (blink !== this.blink || depth !== this.depth) {
        for (let i = eye.start + this.lidSides; i < eye.iris - this.sides; i++) {
          const k = (i - first) * 3
          const edge = (eye.start - first + (i - eye.start) % this.lidSides) * 3
          const x = rest[k]
          const y = T.MathUtils.lerp(rest[edge + 1], rest[k + 1], blink)
          const lift = this.face(x, rest[k + 1]) - rest[k + 2]
          // Roll forward over the cornea as the upper lid descends.
          const z = this.face(x, y) - T.MathUtils.lerp(.004, lift, Math.min(1, blink * 8))
          p.setZ(i, z * depth)
        }
      }
      if (gaze !== this.gaze || elevation !== this.elevation || depth !== this.depth) {
        for (let i = eye.iris; i < eye.end; i++) {
          const k = (i - first) * 3
          const x = rest[k] + .008 * gaze, y = rest[k + 1] + .004 * elevation
          const z = rest[k + 2] + this.face(x, y) - this.face(rest[k], rest[k + 1])
          p.setZ(i, z * depth)
        }
      }
    }
    p.needsUpdate = true
    this.blink = blink
    this.gaze = gaze
    this.elevation = elevation
    this.depth = depth
  }
}
