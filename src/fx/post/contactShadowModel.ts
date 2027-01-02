/**
 * Contact shadows (issue 488): the rules of the screen-space march, and a plain number
 * reference of it.
 *
 * Each pixel walks a short ray in view space from its surface toward the sun and asks whether
 * the depth buffer shows something in front of the ray. The shader is ContactShadowNode.ts;
 * this file holds the constants and small functions it is built from, and a CPU copy of the
 * same march that the tests run on analytic scenes. The two are written step for step alike:
 * a change to one is a change to the other.
 *
 * Why not three's stock SSSNode, which shipped until v26.12.900:
 *   - Its noise is interleaved gradient noise of the screen position with the frame term held
 *     at zero (useTemporalFiltering false), so its pattern is fixed to the screen.
 *   - It marches in screen space and takes the ray's depth as a straight mix of the ray's two
 *     ends by screen distance. A ray's depth is not linear in screen space, so on open ground
 *     the ray dips behind the surface it starts from and the ground shadows itself.
 *   - It reads the depth at the nearest texel. On ground seen at a grazing angle the depth
 *     changes by metres from one half resolution texel to the next, far more than its 0.12 m
 *     thickness, so the nearest texel is often in front of a ray that is really above it.
 *     The march here reads the farthest of the four texels around each sample instead.
 *   - Its step count is the ray's length in pixels, truncated. Where that falls under one step
 *     nothing is marched at all, so the speckled ground ends on a hard curve that opens from
 *     the sun's point on the screen: the wedge in the owner's screenshot.
 * On flat ground, driving straight leaves the depth buffer exactly as it was, so any shadow
 * the ground casts on itself is fixed to the screen whatever the noise does. The march here is
 * built so that flat and gently curved ground cannot shadow itself at all.
 */
import { Matrix4, Vector3, Vector4 } from 'three/webgpu'

/** Fixed rules of the march. The tunable lengths are on the registry (params.ts). */
export const CONTACT = {
  /** The surface's facing to the light, N.L, over which the shadow fades in. Below the first,
   * the surface is turned from the light and the ordinary lighting already darkens it. */
  facingStart: 0.04,
  facingEnd: 0.18,
  /** Share of post.contactFar at which the distance fade begins. */
  fadeStartShare: 0.6,
  /** A hit this close to the screen's edge, in screen widths, fades out. */
  edge: 0.05,
  /** How far, per metre of distance, a sample must stand in front of the ray to count. */
  depthBias: 0.0015,
  /** How much an occluder's assumed thickness grows per metre of distance. */
  thicknessGrowth: 0.01,
  /** The normal offset never falls below this many metres (close to the camera). */
  minNormalOffset: 0.01,
  /** Per frame shift of the noise (Jimenez 2014): successive frames sample the ray at
   * well spread offsets, which the temporal filter averages. */
  frameStep: 5.588238,
  /** Frames before the noise sequence repeats. */
  frameCycle: 64,
} as const

/** Live settings of the march (registry values, read each frame). */
export interface ContactSettings {
  /** Ray length toward the light, metres. */
  length: number
  /** Samples along the ray. */
  steps: number
  /** Distance at which the shadow has faded out, metres. */
  far: number
  /** Occluder thickness close to the camera, metres. */
  thickness: number
  /** Start offset along the surface normal, metres per metre of distance. */
  normalBias: number
}

export const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

export const contactNormalOffset = (dist: number, normalBias: number): number =>
  Math.max(CONTACT.minNormalOffset, normalBias * dist)
export const contactDepthBias = (dist: number): number => CONTACT.depthBias * dist
export const contactThickness = (dist: number, thickness: number): number => thickness + CONTACT.thicknessGrowth * dist
export const contactFacing = (nDotL: number): number => smooth(CONTACT.facingStart, CONTACT.facingEnd, nDotL)
export const contactDistanceFade = (dist: number, far: number): number => 1 - smooth(far * CONTACT.fadeStartShare, far, dist)
export const contactEdgeFade = (u: number, v: number): number =>
  smooth(0, CONTACT.edge, Math.min(u, 1 - u)) * smooth(0, CONTACT.edge, Math.min(v, 1 - v))

/** Interleaved gradient noise, as three's interleavedGradientNoise. */
export const ign = (x: number, y: number): number => {
  const f = (a: number) => a - Math.floor(a)
  return f(52.9829189 * f(0.06711056 * x + 0.00583715 * y))
}

/** The offset along the ray of a pixel's first sample, in steps: per pixel noise that moves on
 * every frame when the temporal filter is there to average it, and the middle of each step
 * (no pattern at all) when it is not. */
export const contactJitter = (px: number, py: number, frame: number, temporal: boolean): number => {
  if (!temporal) return 0.5
  const k = CONTACT.frameStep * (frame % CONTACT.frameCycle)
  return ign(px + k, py + k)
}

/** A depth buffer for the reference march: standard (not reversed) 0 to 1 depth, top row first. */
export interface DepthBuffer {
  width: number
  height: number
  /** Raw depth per texel, row major, 1 is background. */
  raw: Float32Array
  near: number
  far: number
  /** The camera's projection and its inverse. */
  proj: Matrix4
  projInv: Matrix4
}

/** Raw depth to view z (negative in front of the camera), as three's perspectiveDepthToViewZ. */
export const viewZ = (d: number, near: number, far: number): number => (near * far) / ((far - near) * d - far)

/** View position at a screen point (u right, v down) with raw depth d, as three's getViewPosition. */
export function viewPosition(buf: DepthBuffer, u: number, v: number, d: number, out = new Vector3()): Vector3 {
  const clip = new Vector4(u * 2 - 1, 1 - v * 2, d, 1).applyMatrix4(buf.projInv)
  return out.set(clip.x / clip.w, clip.y / clip.w, clip.z / clip.w)
}

const texel = (buf: DepthBuffer, x: number, y: number): number => buf.raw[y * buf.width + x]

/**
 * The scene's distance at a screen point: the farthest of the four texels around it.
 *
 * The nearest texel alone is wrong by up to half a texel's change in depth, and on ground seen at
 * a grazing angle tens of metres away that is metres; half the time it puts the ground in front
 * of a ray that is really above it, and the ground shadows itself. Mixing the four in raw depth
 * is exact on a plane but invents a depth between two surfaces at a silhouette, which leaves a one
 * texel halo of shadow on the ground behind a rock. The farthest of the four is never in front of
 * the surface there on a plane, and never invents an occluder at an edge: it can only shadow less
 * than the truth, never more. A rock that covers the four is still a rock.
 */
export function sceneDistance(buf: DepthBuffer, u: number, v: number): number {
  const w = buf.width, h = buf.height
  const x0 = Math.min(w - 1, Math.max(0, Math.floor(u * w - 0.5))), y0 = Math.min(h - 1, Math.max(0, Math.floor(v * h - 0.5)))
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1)
  // Standard depth grows with distance, so the farthest is the largest raw depth.
  const d = Math.max(texel(buf, x0, y0), texel(buf, x1, y0), texel(buf, x0, y1), texel(buf, x1, y1))
  return -viewZ(d, buf.near, buf.far)
}

/**
 * Contact occlusion of one texel of the march's target, before the effect's strength: 0 lit,
 * 1 fully in contact shadow. `normal` and `light` are unit view space vectors (the light's is
 * toward the light). `jitter` is contactJitter's offset for this pixel and frame.
 */
export function contactOcclusion(buf: DepthBuffer, x: number, y: number, normal: Vector3, light: Vector3, s: ContactSettings, jitter: number): number {
  const u = (x + 0.5) / buf.width, v = (y + 0.5) / buf.height
  const d = texel(buf, x, y)
  if (d >= 1) return 0
  const p = viewPosition(buf, u, v, d)
  const dist = -p.z
  const nDotL = normal.dot(light)
  const weight = contactFacing(nDotL) * contactDistanceFade(dist, s.far)
  if (weight <= 0) return 0
  const start = p.clone().addScaledVector(normal, contactNormalOffset(dist, s.normalBias))
  const q = new Vector3(), clip = new Vector4()
  for (let i = 0; i < s.steps; i++) {
    const t = (i + jitter) / s.steps
    q.copy(start).addScaledVector(light, s.length * t)
    const rayDist = -q.z
    if (rayDist <= buf.near) break
    clip.set(q.x, q.y, q.z, 1).applyMatrix4(buf.proj)
    const su = clip.x / clip.w * 0.5 + 0.5, sv = 0.5 - clip.y / clip.w * 0.5
    if (su < 0 || su > 1 || sv < 0 || sv > 1) break
    const thick = contactThickness(rayDist, s.thickness)
    const delta = rayDist - sceneDistance(buf, su, sv)
    if (delta > contactDepthBias(rayDist) && delta < thick) {
      const rayFade = 1 - i / Math.max(s.steps, 1)
      return weight * contactEdgeFade(su, sv) * rayFade
    }
  }
  return 0
}
