/**
 * Pure procedural mesh builder for the Tropic & Mire vegetation study (#802).
 *
 * Follows the exact typed-array pattern of `coniferTree.ts` (`MeshOut`), adding:
 *  - `leaf`: 0 bark/wood, 1 translucent foliage/petal, 0.5 semi-translucent rim/calyx
 *  - `sway`: vertex wind-sway amplitude weight (0 at roots/ground, rising to tips)
 *  - `glow`: bioluminescent emissive weight (0 non-emissive, 1 luminous veins/pollen/corolla)
 *
 * Optional `animA` / `animB` attributes are only attached for animated botanical sculptures
 * (such as the Mire Alien Star-Bloom) so static foliage stays within mobile vertex-buffer budgets.
 */
import * as THREE from 'three/webgpu'

export interface Vec3 {
  x: number
  y: number
  z: number
}

export type RGB = readonly [number, number, number]
export const WHITE: RGB = [1, 1, 1]

export const v3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z })
export const add = (a: Vec3, b: Vec3, s = 1): Vec3 => v3(a.x + b.x * s, a.y + b.y * s, a.z + b.z * s)
export const sub = (a: Vec3, b: Vec3): Vec3 => v3(a.x - b.x, a.y - b.y, a.z - b.z)
export const scale3 = (a: Vec3, s: number): Vec3 => v3(a.x * s, a.y * s, a.z * s)
export const len3 = (a: Vec3): number => Math.hypot(a.x, a.y, a.z)
export const norm3 = (a: Vec3): Vec3 => {
  const l = len3(a) || 1
  return v3(a.x / l, a.y / l, a.z / l)
}
export const cross3 = (a: Vec3, b: Vec3): Vec3 =>
  v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x)
export const dot3 = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
export const clamp01 = (x: number): number => Math.max(0, Math.min(1, x))
export const smooth01 = (e0: number, e1: number, x: number): number => {
  const t = clamp01((x - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}
export const mixRGB = (a: RGB, b: RGB, t: number): RGB => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
]

export class VegMeshOut {
  readonly position: number[] = []
  readonly normal: number[] = []
  readonly color: number[] = []
  readonly uv: number[] = []
  readonly leaf: number[] = []
  readonly sway: number[] = []
  readonly glow: number[] = []
  readonly animA: number[] = []
  readonly animB: number[] = []
  readonly index: number[] = []

  constructor(private readonly animated = false) {}

  vertex(
    p: Vec3,
    n: Vec3,
    shade: number,
    tint: RGB,
    texUV: readonly [number, number],
    leafWeight: number,
    swayWeight = 0,
    glowWeight = 0,
    animAVal: readonly [number, number, number, number] = [0, 0, 0, 0],
    animBVal: readonly [number, number, number, number] = [0, 0, 0, 0],
  ): number {
    const id = this.position.length / 3
    const nn = norm3(n)
    this.position.push(p.x, p.y, p.z)
    this.normal.push(nn.x, nn.y, nn.z)
    this.color.push(tint[0] * shade, tint[1] * shade, tint[2] * shade)
    this.uv.push(texUV[0], texUV[1])
    this.leaf.push(leafWeight)
    this.sway.push(swayWeight)
    this.glow.push(glowWeight)
    if (this.animated) {
      this.animA.push(animAVal[0], animAVal[1], animAVal[2], animAVal[3])
      this.animB.push(animBVal[0], animBVal[1], animBVal[2], animBVal[3])
    }
    return id
  }

  tri(a: number, b: number, c: number): void {
    this.index.push(a, b, c)
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.index.push(a, b, c, a, c, d)
  }

  build(name: string): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.name = name
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('leaf', new THREE.Float32BufferAttribute(this.leaf, 1))
    g.setAttribute('sway', new THREE.Float32BufferAttribute(this.sway, 1))
    g.setAttribute('glow', new THREE.Float32BufferAttribute(this.glow, 1))
    if (this.animated) {
      g.setAttribute('animA', new THREE.Float32BufferAttribute(this.animA, 4))
      g.setAttribute('animB', new THREE.Float32BufferAttribute(this.animB, 4))
    }
    g.setIndex(this.index)
    g.computeBoundingBox()
    g.computeBoundingSphere()
    return g
  }
}

/**
 * Parallel-transport frame along a 3D spine curve so tubes and curved fronds never twist or kink.
 */
export function buildSpineFrames(pts: Vec3[]): { tangent: Vec3; right: Vec3; up: Vec3 }[] {
  const frames: { tangent: Vec3; right: Vec3; up: Vec3 }[] = []
  let prevRight: Vec3 | null = null
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)]
    const next = pts[Math.min(pts.length - 1, i + 1)]
    const tangent = norm3(sub(next, prev))
    let right: Vec3
    if (!prevRight) {
      const ref = Math.abs(tangent.y) > 0.92 ? v3(1, 0, 0) : v3(0, 1, 0)
      right = norm3(cross3(ref, tangent))
    } else {
      // Project previous right perpendicular to new tangent
      const proj = dot3(prevRight, tangent)
      right = norm3(add(prevRight, tangent, -proj))
    }
    const up = norm3(cross3(tangent, right))
    prevRight = right
    frames.push({ tangent, right, up })
  }
  return frames
}

/**
 * Loft a tubular stem/trunk/root with optional longitudinal ribs (fluting) and annular rings.
 */
export function addLoftedTube(
  out: VegMeshOut,
  pts: Vec3[],
  sides: number,
  radiusAt: (t: number, angle: number) => number,
  uvFn: (u: number, v: number) => [number, number],
  opts: {
    tintAt?: (t: number, angle: number) => RGB
    shadeAt?: (t: number, angle: number) => number
    swayAt?: (t: number) => number
    glowAt?: (t: number, angle: number) => number
    leaf?: number
    uvVScale?: number
    capTip?: boolean
    animAt?: (t: number, angle: number) => {
      a: readonly [number, number, number, number]
      b: readonly [number, number, number, number]
    }
  } = {},
): void {
  const frames = buildSpineFrames(pts)
  const rings = pts.length
  const vScale = opts.uvVScale ?? 1
  const leaf = opts.leaf ?? 0
  const start = out.position.length / 3

  for (let i = 0; i < rings; i++) {
    const t = i / Math.max(1, rings - 1)
    const p = pts[i]
    const { right, up } = frames[i]
    const swayW = opts.swayAt ? opts.swayAt(t) : 0
    for (let j = 0; j <= sides; j++) {
      const frac = j / sides
      const angle = frac * Math.PI * 2
      const ca = Math.cos(angle)
      const sa = Math.sin(angle)
      const dir = add(scale3(right, ca), up, sa)
      const r = radiusAt(t, angle)
      const pos = add(p, dir, r)
      const tint = opts.tintAt ? opts.tintAt(t, angle) : WHITE
      const shade = opts.shadeAt ? opts.shadeAt(t, angle) : 1
      const glow = opts.glowAt ? opts.glowAt(t, angle) : 0
      const anim = opts.animAt ? opts.animAt(t, angle) : undefined
      out.vertex(pos, dir, shade, tint, uvFn(frac, t * vScale), leaf, swayW, glow, anim?.a, anim?.b)
    }
  }

  const stride = sides + 1
  for (let i = 0; i < rings - 1; i++) {
    for (let j = 0; j < sides; j++) {
      const a = start + i * stride + j
      const b = a + 1
      const c = a + stride + 1
      const d = a + stride
      out.quad(a, d, c, b)
    }
  }

  if (opts.capTip && rings > 0) {
    const tip = pts[rings - 1]
    const tipNormal = frames[rings - 1].tangent
    const anim = opts.animAt ? opts.animAt(1, 0) : undefined
    const tipId = out.vertex(
      tip,
      tipNormal,
      opts.shadeAt ? opts.shadeAt(1, 0) : 1,
      opts.tintAt ? opts.tintAt(1, 0) : WHITE,
      uvFn(0.5, vScale),
      leaf,
      opts.swayAt ? opts.swayAt(1) : 0,
      opts.glowAt ? opts.glowAt(1, 0) : 0,
      anim?.a,
      anim?.b,
    )
    const lastRing = start + (rings - 1) * stride
    for (let j = 0; j < sides; j++) {
      out.tri(lastRing + j, tipId, lastRing + j + 1)
    }
  }
}

/**
 * Add an arched, cambered botanical frond strip along a 3D spine curve.
 * Cross-section has 3 or 5 vertices across its width so the central rachis forms a crisp V/arch
 * and the blade never reads as a flat planar card from oblique angles.
 */
export function addArchedFrond(
  out: VegMeshOut,
  spine: Vec3[],
  widthAt: (t: number) => number,
  uvFn: (u: number, v: number) => [number, number],
  opts: {
    camber?: number
    roll?: number
    tintAt?: (t: number, across: number) => RGB
    shadeAt?: (t: number, across: number) => number
    swayBase?: number
    swayTip?: number
    glowAt?: (t: number, across: number) => number
    widthSegs?: 2 | 4
    normalLift?: number
    leaf?: number
  } = {},
): void {
  const frames = buildSpineFrames(spine)
  const camber = opts.camber ?? 0.24
  const roll = opts.roll ?? 0
  const widthSegs = opts.widthSegs ?? 4
  const cols = widthSegs + 1
  const leaf = opts.leaf ?? 1
  const swayBase = opts.swayBase ?? 0.12
  const swayTip = opts.swayTip ?? 1.0
  const normalLift = opts.normalLift ?? 0.45
  const cr = Math.cos(roll)
  const sr = Math.sin(roll)
  const start = out.position.length / 3

  for (let i = 0; i < spine.length; i++) {
    const t = i / Math.max(1, spine.length - 1)
    const p = spine[i]
    const f = frames[i]
    // Keep frond blade oriented mostly upward relative to world Y + optional roll
    let side0 = cross3(v3(0, 1, 0), f.tangent)
    if (len3(side0) < 0.05) side0 = f.right
    side0 = norm3(side0)
    const up0 = norm3(cross3(f.tangent, side0))
    const side = add(scale3(side0, cr), up0, sr)
    const up = add(scale3(up0, cr), side0, -sr)
    const halfW = widthAt(t)
    const swayW = lerp(swayBase, swayTip, t * t)

    for (let j = 0; j < cols; j++) {
      const vFrac = j / widthSegs // 0..1 across blade
      const across = vFrac * 2 - 1 // -1..+1
      const absA = Math.abs(across)
      // Gentle tented V-camber + drooping outer edge for lush 3D botanical volume
      const drop = -camber * halfW * (absA * 0.55 + absA * absA * 0.45)
      const pos = add(add(p, side, across * halfW), up, drop)
      // Smooth rounded normal arching outward and upward so sunlit canopy reads richly volumetric
      const n = norm3(add(add(up, side, across * 0.42), v3(0, 1, 0), normalLift))
      const tint = opts.tintAt ? opts.tintAt(t, across) : WHITE
      const shade = opts.shadeAt ? opts.shadeAt(t, across) : 1
      const glow = opts.glowAt ? opts.glowAt(t, across) : 0
      out.vertex(pos, n, shade, tint, uvFn(t, vFrac), leaf, swayW, glow)
    }
  }

  for (let i = 0; i < spine.length - 1; i++) {
    for (let j = 0; j < widthSegs; j++) {
      const a = start + i * cols + j
      const b = a + 1
      const c = a + cols + 1
      const d = a + cols
      out.quad(a, d, c, b)
    }
  }
}

/** Triangle count helper for telemetry reports. */
export function triangleCount(g: THREE.BufferGeometry): number {
  return g.index ? g.index.count / 3 : g.getAttribute('position').count / 3
}
