/**
 * The star-bloom and its pond companions, grown as geometry (issue 802 study).
 *
 * A bloom is one mesh and one draw. Its pedestal, collar and heart are fixed geometry. Its
 * petals and stamens are not stored as shapes at all: each vertex carries where it sits on
 * its petal (how far along, how far across) and which petal it belongs to, and the material
 * (starBloomMaterial.ts) bends every petal from its closed pose to its open one on the GPU.
 * A petal's pose is a centreline whose tilt from vertical is a quadratic in the distance
 * along it, plus a twist about the plant's axis; the table built here holds one closed and
 * one open pose per petal and stamen.
 *
 * The closed poses are solved so the eight outer petals meet at the tip and seal edge to
 * edge as a ribbed teardrop bud; a petal's outline is whatever width seals the bud at that
 * height, which is also what makes it a pointed lance when it opens.
 */
import { BufferAttribute, BufferGeometry, Color, Sphere, Vector3, Vector4 } from 'three/webgpu'
import { rng, perlin } from '../noise'
import { bloomUV, type BloomTile } from './starBloomAtlasPaint'

export type BloomLevel = 'hero' | 'mid' | 'far'

/** Tilt from vertical along a centreline: phi(t) = phi0 + a t + b t^2, t from 0 to 1. */
export interface BloomPose { phi0: number; a: number; b: number; twist: number; length: number }

interface Element {
  closed: BloomPose; open: BloomPose
  az: number; baseR: number; baseY: number; seed: number
  /** Share of the opening this element waits before it starts (0..0.25). */
  delay: number
  /** Sway in radians at the tip. */
  sway: number
}

/** Each lobe of the bud curves on this share of the bud's own radius: the depth of the grooves. */
const LOBE = 0.62
const TAU = Math.PI * 2
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
const linear = (hex: number): [number, number, number] => { const c = new Color(hex); return [c.r, c.g, c.b] }
type Stops = [number, number][]
function ramp(stops: Stops, t: number): [number, number, number] {
  let i = 0
  while (i < stops.length - 2 && t > stops[i + 1][0]) i++
  const [t0, c0] = stops[i], [t1, c1] = stops[i + 1]
  const k = smooth(t0, t1, t), a = linear(c0), b = linear(c1)
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]
}

/** A point of a pose's centreline, by fine midpoint integration (the shader uses four Gauss points). */
function centreline(pose: BloomPose, az: number, baseR: number, baseY: number, t: number): Vector3 {
  const steps = 32
  let x = baseR * Math.cos(az), y = baseY, z = baseR * Math.sin(az)
  for (let i = 0; i < steps; i++) {
    const q = (i + 0.5) / steps * t
    const phi = pose.phi0 + pose.a * q + pose.b * q * q, turn = az + pose.twist * q
    const step = pose.length * t / steps
    x += Math.sin(phi) * Math.cos(turn) * step
    y += Math.cos(phi) * step
    z += Math.sin(phi) * Math.sin(turn) * step
  }
  return new Vector3(x, y, z)
}

/** The closed pose whose tip comes in to `tipR` from the axis: the bud's teardrop. */
function closedPose(phi0: number, b: number, twist: number, length: number, baseR: number, tipR: number): BloomPose {
  let best = 0, bestGap = Infinity
  // Shallow slopes curl the petal over on itself before it reaches the axis, so the search
  // starts where the tilt already falls along the petal and takes the first pose that closes.
  for (let a = -2.5; a > -9; a -= 0.004) {
    // Solved flat, without the twist: wound round the axis the tip would pass beside it and
    // never arrive. The twist then only winds the finished bud.
    const gap = centreline({ phi0, a, b, twist: 0, length }, 0, baseR, 0, 1).x
    if (Math.abs(gap) < bestGap) { bestGap = Math.abs(gap); best = a }
    if (gap <= tipR) break
  }
  return { phi0, a: best, b, twist, length }
}

/** Half width, as an arc angle on a lobe, that seals `count` petals edge to edge round the bud. */
function sealAngle(count: number): number {
  const edge = Math.PI / count * 1.03
  let lo = 0, hi = 2.2
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    if (Math.atan2(LOBE * Math.sin(mid), 1 - LOBE * (1 - Math.cos(mid))) < edge) lo = mid; else hi = mid
  }
  return (lo + hi) / 2
}

/** Collects one mesh: fixed parts, sheets (petals) and rods (stamens) share every attribute. */
class BloomMesh {
  position: number[] = []; normal: number[] = []; uv: number[] = []; color: number[] = []
  /** Along (0..1), across in metres, the closed and the open cross curvature. Fixed parts: height share, own light. */
  local: number[] = []
  /** Offset from the centreline in its frame (out, along, round), then the kind: 0 fixed, 1 sheet, 2 rod. */
  off: number[] = []
  /** Element row in the pose table, and how strongly this vertex takes part in the plant's light. */
  elem: number[] = []
  index: number[] = []
  elements: Element[] = []

  get count(): number { return this.position.length / 3 }

  vertex(p: [number, number, number], n: [number, number, number], uv: [number, number], c: [number, number, number],
    local: [number, number, number, number], off: [number, number, number, number], elem: [number, number]): number {
    this.position.push(...p); this.normal.push(...n); this.uv.push(...uv); this.color.push(...c)
    this.local.push(...local); this.off.push(...off); this.elem.push(...elem)
    return this.count - 1
  }

  /**
   * A fixed surface from a grid of points. Normals come from the triangles themselves, so they
   * agree with the winding; `wrap` closes the grid round the axis.
   */
  grid(rows: number, cols: number, wrap: boolean, at: (row: number, col: number) => { p: [number, number, number]; uv: [number, number]; c: [number, number, number]; height: number; light: number; glow: number }): void {
    const first = this.count
    for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) {
      const v = at(r, c)
      this.vertex(v.p, [0, 0, 0], v.uv, v.c, [v.height, v.light, 0, 0], [0, 0, 0, 0], [0, v.glow])
    }
    const id = (r: number, c: number) => first + r * (cols + 1) + c
    const start = this.index.length
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) this.index.push(id(r, c), id(r + 1, c), id(r, c + 1), id(r + 1, c), id(r + 1, c + 1), id(r, c + 1))
    // Area-weighted normals, with the seam's two columns sharing theirs.
    const P = this.position, N = this.normal
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3()
    for (let i = start; i < this.index.length; i += 3) {
      const [i0, i1, i2] = [this.index[i], this.index[i + 1], this.index[i + 2]]
      a.fromArray(P, i0 * 3); b.fromArray(P, i1 * 3); c.fromArray(P, i2 * 3)
      n.subVectors(b, a).cross(c.sub(a))
      for (const k of [i0, i1, i2]) { N[k * 3] += n.x; N[k * 3 + 1] += n.y; N[k * 3 + 2] += n.z }
    }
    for (let r = 0; r <= rows; r++) {
      if (wrap) for (let k = 0; k < 3; k++) { const s = N[id(r, 0) * 3 + k] + N[id(r, cols) * 3 + k]; N[id(r, 0) * 3 + k] = s; N[id(r, cols) * 3 + k] = s }
      for (let col = 0; col <= cols; col++) {
        const k = id(r, col) * 3, l = Math.hypot(N[k], N[k + 1], N[k + 2]) || 1
        N[k] /= l; N[k + 1] /= l; N[k + 2] /= l
      }
    }
  }

  element(e: Element): number { this.elements.push(e); return this.elements.length - 1 }

  /** A petal: a sheet `tSeg` by `uSeg`, its outline the width that seals `sealCount` of them into a bud. */
  sheet(id: number, sealCount: number, widthScale: number, cupOpen: number, tSeg: number, uSeg: number, colour: Stops, glow: number): void {
    const e = this.elements[id], beta = sealAngle(sealCount), first = this.count
    for (let it = 0; it <= tSeg; it++) {
      // Rows gather a little towards the tip, where the bud's curve is tightest.
      const t = 1 - Math.pow(1 - it / tSeg, 1.25)
      const onBud = centreline(e.closed, 0, e.baseR, 0, t)
      const budR = Math.max(0.012, Math.hypot(onBud.x, onBud.z))
      // The outline draws in to a point over the last of the petal, whatever the bud's tip leaves open.
      const half = widthScale * beta * LOBE * budR * Math.pow(1 - Math.pow(t, 10), 0.6)
      const rest = centreline(e.open, e.az, e.baseR, e.baseY, t)
      const shade = 0.5 + 0.5 * smooth(0, 0.32, t)
      const c = ramp(colour, t)
      for (let iu = 0; iu <= uSeg; iu++) {
        const u = iu / uSeg * 2 - 1
        this.vertex([rest.x - Math.sin(e.az) * u * half, rest.y, rest.z + Math.cos(e.az) * u * half], [0, 1, 0],
          bloomUV(0, (u + 1) / 2, t), [c[0] * shade, c[1] * shade, c[2] * shade],
          [t, u * half, 1 / (LOBE * budR), cupOpen], [0, 0, 0, 1], [id, glow])
      }
    }
    const at = (it: number, iu: number) => first + it * (uSeg + 1) + iu
    for (let it = 0; it < tSeg; it++) for (let iu = 0; iu < uSeg; iu++) this.index.push(at(it, iu), at(it + 1, iu), at(it, iu + 1), at(it + 1, iu), at(it + 1, iu + 1), at(it, iu + 1))
  }

  /** A stamen: a tapering tube along the centreline with a pollen orb at its tip. */
  rod(id: number, r0: number, r1: number, orb: number, seg: number, sides: number, orbRings: number, stalk: Stops, orbColour: number): void {
    const e = this.elements[id]
    let first = this.count
    for (let it = 0; it <= seg; it++) {
      const t = it / seg, r = r0 + (r1 - r0) * t, c = ramp(stalk, t)
      const rest = centreline(e.open, e.az, e.baseR, e.baseY, t)
      for (let k = 0; k <= sides; k++) {
        const b = k / sides * TAU
        this.vertex([rest.x, rest.y, rest.z], [Math.cos(b), 0, Math.sin(b)], [0, 0], c, [t, 0, 0, 0], [r * Math.cos(b), 0, r * Math.sin(b), 2], [id, 0.3])
      }
    }
    let at = (i: number, k: number) => first + i * (sides + 1) + k
    for (let it = 0; it < seg; it++) for (let k = 0; k < sides; k++) this.index.push(at(it, k), at(it + 1, k), at(it, k + 1), at(it + 1, k), at(it + 1, k + 1), at(it, k + 1))
    if (orbRings < 2) return
    first = this.count
    const tip = centreline(e.open, e.az, e.baseR, e.baseY, 1), c = linear(orbColour), around = Math.max(4, orbRings * 2)
    for (let i = 0; i <= orbRings; i++) {
      const th = i / orbRings * Math.PI
      for (let k = 0; k <= around; k++) {
        const b = k / around * TAU
        const n: [number, number, number] = [Math.sin(th) * Math.cos(b), Math.cos(th), Math.sin(th) * Math.sin(b)]
        // A drop, not a ball: a little longer along the stalk.
        this.vertex([tip.x, tip.y, tip.z], n, [0, 0], c, [1, 0, 0, 0], [n[0] * orb, n[1] * orb * 1.25 + orb * 0.8, n[2] * orb, 2], [id, 1])
      }
    }
    at = (i: number, k: number) => first + i * (around + 1) + k
    for (let i = 0; i < orbRings; i++) for (let k = 0; k < around; k++) this.index.push(at(i, k), at(i, k + 1), at(i + 1, k), at(i + 1, k), at(i, k + 1), at(i + 1, k + 1))
  }

  /** The pose table the material reads: four rows per element. */
  table(): Vector4[] {
    const rows: Vector4[] = []
    for (const e of this.elements) {
      rows.push(new Vector4(e.closed.phi0, e.closed.a, e.closed.b, e.closed.length), new Vector4(e.open.phi0, e.open.a, e.open.b, e.open.length),
        new Vector4(e.az, e.baseR, e.baseY, e.seed), new Vector4(e.delay, e.closed.twist, e.open.twist, e.sway))
    }
    if (!rows.length) for (let i = 0; i < 4; i++) rows.push(new Vector4())
    return rows
  }

  geometry(centre: Vector3, radius: number): BufferGeometry {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.position), 3))
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.normal), 3))
    g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uv), 2))
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.color), 3))
    g.setAttribute('bloomLocal', new BufferAttribute(new Float32Array(this.local), 4))
    g.setAttribute('bloomOff', new BufferAttribute(new Float32Array(this.off), 4))
    g.setAttribute('bloomElem', new BufferAttribute(new Float32Array(this.elem), 2))
    g.setIndex(new BufferAttribute(this.count > 65535 ? new Uint32Array(this.index) : new Uint16Array(this.index), 1))
    // The petals move in the shader, so the bounds are the plant's whole reach, not the rest pose.
    g.boundingSphere = new Sphere(centre, radius)
    return g
  }
}

export interface GrownBloom {
  geometry: BufferGeometry
  /** Pose rows for starBloomMaterial; the same for every level of one species. */
  table: Vector4[]
  triangles: number
  height: number
}

/** The lab's ground colour at a plant's foot: roots are painted into it. */
export const MIRE_GROUND = 0x2c3a1c

const SEGMENTS = {
  hero: { around: 96, up: 40, collar: 7, petal: [18, 6], inner: [14, 4], rod: [22, 6, 7], heart: 6 },
  mid: { around: 48, up: 18, collar: 3, petal: [9, 2], inner: [7, 2], rod: [9, 3, 2], heart: 2 },
  far: { around: 16, up: 7, collar: 1, petal: [4, 2], inner: [3, 2], rod: [0, 0, 0], heart: 1 },
} as const

/**
 * The star-bloom: a fluted pedestal on eight splayed root buttresses, a scalloped collar, an
 * eight-lobed bud that opens into a star, two inner whorls that spiral, and thirteen stamens.
 * About 3.5 m as a bud and 4 m to the tallest pollen orb in flower.
 */
export function growStarBloom(level: BloomLevel = 'hero', seed = 1): GrownBloom {
  const S = SEGMENTS[level], random = rng(seed * 7919 + 13), mesh = new BloomMesh()
  /** Where the bud sits. */
  const H = 1.8
  const BUTTRESSES = 8
  const reach = Array.from({ length: BUTTRESSES }, () => 0.72 + 0.5 * random())
  const lean = Array.from({ length: BUTTRESSES }, () => (random() - 0.5) * 0.28)
  const ground = linear(MIRE_GROUND)

  // Pedestal: a lathe whose radius carries the buttresses low down and fine flutes above.
  const Y0 = -0.35
  const yAt = (row: number) => { const s = row / S.up; return Y0 + (H - 0.02 - Y0) * (0.35 * s + 0.65 * s * s) }
  mesh.grid(S.up, S.around, true, (row, col) => {
    const y = yAt(row), up = Math.max(y, 0)
    const theta0 = col / S.around * TAU
    // The flutes turn a little as they climb, the way the bud above them is wound.
    const theta = theta0 - 0.42 * smooth(0, H, y)
    const sector = ((Math.round(theta / TAU * BUTTRESSES) % BUTTRESSES) + BUTTRESSES) % BUTTRESSES
    const wave = 0.5 + 0.5 * Math.cos((theta - lean[sector] * Math.exp(-up / 0.5)) * BUTTRESSES)
    const fin = Math.pow(wave, 2.4 - 1.4 * smooth(0, 1.2, y))
    const core = 0.24 + 0.2 * Math.exp(-up / 0.35) + 0.12 * smooth(H - 0.75, H, y)
    const r = core + 1.2 * Math.exp(-up / 0.4) * reach[sector] * fin + 0.035 * wave + 0.012 * perlin(theta0 * 3, y * 2.2, seed)
    const bark = ramp([[0, 0x46583a], [0.45, 0x5f7c66], [0.8, 0x8494a0], [1, 0xb0a6cc]], y / H)
    const moss = smooth(0.9, 0.05, y) * smooth(-0.25, 0.35, perlin(theta0 * 2.2 + 4, y * 3, seed + 3)) * 0.75
    const shade = (0.5 + 0.5 * Math.pow(wave, 0.7)) * (0.8 + 0.2 * smooth(H, H - 0.5, y))
    const root = smooth(0.14, -0.02, y)
    const mossy = linear(0x6f9432)
    const c: [number, number, number] = [0, 1, 2].map(k => {
      const body = (bark[k] + (mossy[k] - bark[k]) * moss) * shade
      return body + (ground[k] - body) * root
    }) as [number, number, number]
    return { p: [r * Math.cos(theta0), y, r * Math.sin(theta0)], uv: bloomUV(2, wave, (y - Y0) / (H - Y0)), c, height: y / H, light: 0, glow: 0.5 * smooth(0.25, 1.1, y) }
  })

  // Collar: a shallow scalloped saucer the bud sits in, two scallops to a petal.
  mesh.grid(S.collar, S.around, true, (row, col) => {
    const s = row / S.collar, theta = col / S.around * TAU
    const scallop = Math.cos(theta * BUTTRESSES * 2), ridge = Math.cos(theta * BUTTRESSES * 6)
    const r = (0.33 + 0.46 * s) * (1 + 0.085 * s * s * scallop)
    const y = H - 0.07 + 0.17 * Math.pow(s, 1.5) - 0.11 * s * s * s + 0.05 * s * s * scallop + 0.011 * s * ridge
    const c = ramp([[0, 0x4f6a52], [0.6, 0x7fa58c], [1, 0xcfeedd]], s)
    const shade = 0.55 + 0.45 * s
    return { p: [r * Math.cos(theta), y, r * Math.sin(theta)], uv: bloomUV(2, 0.5 + 0.5 * ridge, 0.55 + 0.4 * s), c: [c[0] * shade, c[1] * shade, c[2] * shade], height: 1, light: 0.07 * s * s * (0.6 + 0.4 * ridge), glow: 0.5 }
  })

  // Heart: the low dome the whorls and stamens stand on, lit from inside.
  mesh.grid(S.heart, Math.max(8, S.around / 4), true, (row, col) => {
    const s = row / S.heart, theta = col / Math.max(8, S.around / 4) * TAU
    const r = 0.34 * Math.cos(s * Math.PI / 2), y = H - 0.05 + 0.1 * Math.sin(s * Math.PI / 2)
    const c = ramp([[0, 0x56703c], [1, 0xd9c36a]], s)
    return { p: [r * Math.cos(theta), y, r * Math.sin(theta)], uv: bloomUV(2, 0.5, 0.95), c, height: 1, light: 0.08 + 0.1 * s, glow: 0 }
  })

  // Outer whorl: the eight petals that make the bud and then the star.
  const outerClosed = closedPose(1.25, 3.4, 0.14, 2.3, 0.3, 0.012)
  for (let i = 0; i < 8; i++) {
    const id = mesh.element({
      closed: outerClosed, open: { phi0: 1.15 + (random() - 0.5) * 0.06, a: 1.9, b: -1.75 + (random() - 0.5) * 0.2, twist: 0.1, length: 2.3 },
      az: (i + 0.5) / 8 * TAU, baseR: 0.3, baseY: H, seed: random() * TAU, delay: random() * 0.04, sway: 0.022,
    })
    mesh.sheet(id, 8, 1.3, 0.6, S.petal[0], S.petal[1], [[0, 0x3a1552], [0.28, 0xb23a8c], [0.62, 0xf2a6cc], [0.9, 0xfff0ea], [1, 0xd8ffe8]], 1)
  }
  // Second whorl: eight shorter petals between the first, raised into a cup.
  const midClosed = closedPose(1.25, 3.4, 0.5, 1.5, 0.21, 0.01)
  for (let i = 0; i < 8; i++) {
    const id = mesh.element({
      closed: midClosed, open: { phi0: 0.62 + (random() - 0.5) * 0.08, a: 1.25, b: -0.72, twist: 0.42, length: 1.5 },
      az: i / 8 * TAU, baseR: 0.21, baseY: H + 0.012, seed: random() * TAU, delay: 0.07 + random() * 0.05, sway: 0.03,
    })
    mesh.sheet(id, 8, 1.3, 1.2, S.inner[0], S.inner[1], [[0, 0x6a1a4a], [0.3, 0xe2507a], [0.7, 0xffb59a], [1, 0xfff3c8]], 1)
  }
  // Inner whorl: thirteen small petals wound into a spiral round the stamens.
  if (level !== 'far') {
    const innerClosed = closedPose(1.2, 3.2, 1.1, 0.92, 0.13, 0.008)
    for (let i = 0; i < 13; i++) {
      const id = mesh.element({
        closed: innerClosed, open: { phi0: 0.28 + (random() - 0.5) * 0.1, a: 1.05, b: -0.25, twist: 1.0, length: 0.92 * (0.9 + 0.2 * random()) },
        az: i / 13 * TAU + 0.2, baseR: 0.13, baseY: H + 0.022, seed: random() * TAU, delay: 0.14 + random() * 0.06, sway: 0.045,
      })
      mesh.sheet(id, 13, 1.6, 2.2, S.inner[0], S.inner[1], [[0, 0x8a3a2a], [0.35, 0xf2a03c], [0.75, 0xffe08a], [1, 0xfffbe0]], 1)
    }
    // Stamens: eight that arch out between the petals and five taller ones that stand and lean.
    for (let i = 0; i < 13; i++) {
      const tall = i >= 8
      const length = tall ? 2.0 + 0.3 * random() : 1.5 + 0.3 * random()
      const hand = i % 2 ? 1 : -1
      const id = mesh.element({
        closed: { phi0: 0.1, a: -0.12, b: 0, twist: 0, length: Math.min(1.0, length * 0.5) },
        open: tall ? { phi0: 0.05, a: 1.5, b: -1.85, twist: hand * 0.9, length } : { phi0: 0.12, a: 2.7 + 0.5 * random(), b: -3.1, twist: hand * 0.55, length },
        az: tall ? (i - 8) / 5 * TAU + 0.4 : (i + 0.25) / 8 * TAU, baseR: tall ? 0.035 : 0.085, baseY: H + 0.04, seed: random() * TAU, delay: 0.19 + random() * 0.06, sway: tall ? 0.2 : 0.26,
      })
      mesh.rod(id, 0.027, 0.011, 0.07, S.rod[0], S.rod[1], S.rod[2], [[0, 0xe8c86a], [0.5, 0xf6f0c8], [1, 0xd8fff0]], 0xffd27a)
    }
  }
  return { geometry: mesh.geometry(new Vector3(0, 2.1, 0), 3.8), table: mesh.table(), triangles: mesh.index.length / 3, height: 4.3 }
}

/**
 * A pond lotus with its floating pads: three whorls of broad petals on a short stalk, a seed
 * dome and a ring of short stamens, with `pads` leaves scattered round it. One mesh.
 */
export function growLotus(level: BloomLevel = 'hero', seed = 1, pads = 5): GrownBloom {
  const hero = level === 'hero', random = rng(seed * 3571 + 5), mesh = new BloomMesh()
  const H = 0.3
  const around = hero ? 20 : 8
  // Stalk, from under the water to the flower.
  mesh.grid(hero ? 4 : 1, around, true, (row, col) => {
    const s = row / (hero ? 4 : 1), theta = col / around * TAU, r = 0.035 + 0.03 * s * s
    return { p: [r * Math.cos(theta), -0.5 + (H + 0.5) * s, r * Math.sin(theta)], uv: bloomUV(2, 0.5, 0.2 + 0.3 * s), c: linear(0x5a7a3a), height: s, light: 0, glow: 0 }
  })
  // Seed dome.
  mesh.grid(hero ? 4 : 2, around, true, (row, col) => {
    const s = row / (hero ? 4 : 2), theta = col / around * TAU
    const r = 0.1 * Math.cos(s * Math.PI / 2), y = H + 0.02 + 0.07 * Math.sin(s * Math.PI / 2)
    return { p: [r * Math.cos(theta), y, r * Math.sin(theta)], uv: bloomUV(2, 0.5, 0.95), c: ramp([[0, 0x8a9a3a], [1, 0xf2d76a]], s), height: 1, light: 0.5 + 0.4 * s, glow: 0 }
  })
  const whorls = [
    { count: 9, length: 0.78, baseR: 0.1, open: { phi0: 1.18, a: 0.9, b: -1.0 }, width: 1.75, cup: 2.0, delay: 0 },
    { count: 9, length: 0.66, baseR: 0.08, open: { phi0: 0.78, a: 0.9, b: -0.8 }, width: 1.75, cup: 2.6, delay: 0.08 },
    { count: 7, length: 0.5, baseR: 0.06, open: { phi0: 0.36, a: 0.8, b: -0.5 }, width: 1.6, cup: 3.4, delay: 0.16 },
  ]
  whorls.forEach((w, ring) => {
    const closed = closedPose(1.15, 3.0, 0.15, w.length, w.baseR, 0.008)
    for (let i = 0; i < w.count; i++) {
      const id = mesh.element({
        closed, open: { phi0: w.open.phi0 + (random() - 0.5) * 0.12, a: w.open.a, b: w.open.b, twist: 0.12, length: w.length },
        az: (i + ring * 0.5) / w.count * TAU, baseR: w.baseR, baseY: H + ring * 0.008, seed: random() * TAU, delay: w.delay + random() * 0.04, sway: 0.03,
      })
      mesh.sheet(id, w.count, w.width, w.cup, hero ? 10 : 5, hero ? 4 : 2, [[0, 0xf6e2a8], [0.25, 0xfff6ee], [0.7, 0xffd0e2], [1, 0xf07ab0]], 0.8)
    }
  })
  if (hero) for (let i = 0; i < 9; i++) {
    const id = mesh.element({
      closed: { phi0: 0.1, a: 0, b: 0, twist: 0, length: 0.12 }, open: { phi0: 0.35, a: 0.9, b: -1.1, twist: 0.3, length: 0.2 + 0.06 * random() },
      az: i / 9 * TAU, baseR: 0.09, baseY: H + 0.04, seed: random() * TAU, delay: 0.2, sway: 0.2,
    })
    mesh.rod(id, 0.007, 0.004, 0.017, 5, 4, 2, [[0, 0xf2d76a], [1, 0xfff6d0]], 0xffe08a)
  }
  // Pads: notched discs with a wavy, slightly lifted rim, lying on the water round the flower.
  const SECTORS = 14
  for (let k = 0; k < pads; k++) {
    const size = 0.5 + 0.55 * random(), bearing = (k + random() * 0.6) / pads * TAU, away = 0.75 + size + 0.9 * random()
    const cx = Math.cos(bearing) * away, cz = Math.sin(bearing) * away, turn = random() * TAU
    const tint = 0.8 + 0.3 * random()
    const rings = hero ? 5 : 2, cols = hero ? 42 : 14
    mesh.grid(rings, cols, false, (row, col) => {
      const s = row / rings
      // The notch: the disc stops short of a full turn.
      const frac = col / cols, theta = turn + 0.16 + frac * (TAU - 0.32)
      const ripple = Math.sin(frac * TAU * 7 + k) * 0.035 + perlin(frac * 9, k * 3.1, seed) * 0.03
      const r = size * s * (1 + ripple * s)
      const y = 0.012 + 0.05 * s * s * s * (0.6 + Math.sin(frac * TAU * 5 + k * 2)) + 0.02 * s
      const sector = frac * SECTORS, across = Math.abs(sector - Math.round(sector)) * 2
      const c = ramp([[0, 0x9ab85a], [0.5, 0x4f8a42], [1, 0x3a6a3c]], s)
      // Grid rows run outward and columns go round, so the pad's upper face is the front one.
      return { p: [cx + r * Math.sin(theta), y, cz + r * Math.cos(theta)], uv: bloomUV(3, across, s), c: [c[0] * tint, c[1] * tint, c[2] * tint], height: s, light: 0, glow: 0.14 }
    })
  }
  return { geometry: mesh.geometry(new Vector3(0, 0.3, 0), 4), table: mesh.table(), triangles: mesh.index.length / 3, height: 1 }
}

export type { BloomTile }
