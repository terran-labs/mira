import * as THREE from 'three/webgpu'

/**
 * A small mesh kit for the buggy's mechanical parts: lens sections lofted along a span, round
 * bars, helices, lathes and fans. Everything is built as indexed triangles in a working frame
 * and converted to the part's frame once at the end (see `toGame` and `toOwn`).
 *
 * The working frame is the one tools/buggy-bodies/build.py used when the parts were first
 * designed in Blender: X right (or chord), Y back (or up, for a strut), Z up (or span).
 */
export type V3 = [number, number, number]

export class Mesh {
  readonly p: number[] = []
  readonly i: number[] = []
  /** Start of the current closed piece, for winding repair. */
  private start = 0
  vert(x: number, y: number, z: number): number { this.p.push(x, y, z); return this.p.length / 3 - 1 }
  vec(v: V3): number { return this.vert(v[0], v[1], v[2]) }
  tri(a: number, b: number, c: number): void { this.i.push(a, b, c) }
  quad(a: number, b: number, c: number, d: number): void { this.i.push(a, b, c, a, c, d) }
  /** A convex polygon as a fan. */
  poly(ring: number[], reverse = false): void {
    const len = ring.length
    if (reverse) {
      const last = len - 1
      for (let k = 1; k < last; k++) this.tri(ring[last], ring[last - k], ring[last - k - 1])
    } else {
      for (let k = 1; k < len - 1; k++) this.tri(ring[0], ring[k], ring[k + 1])
    }
  }
  /** Quads between two rings of equal length, closed round. */
  skin(a: number[], b: number[], closed = true): void {
    const n = a.length
    const limit = closed ? n : n - 1
    for (let k = 0; k < limit; k++) {
      const next = k + 1 < n ? k + 1 : 0
      this.quad(a[k], a[next], b[next], b[k])
    }
  }
  /**
   * Mark the end of a closed solid begun at the last `begin`: if its signed volume is negative
   * the faces point in, so turn them all over. Open shells must not use this.
   */
  begin(): void { this.start = this.i.length }
  closeSolid(): void {
    let vol = 0
    const p = this.p, idx = this.i
    for (let t = this.start; t < idx.length; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
      vol += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
    }
    if (vol < 0) this.flip(this.start)
  }
  /** For an open shell: turn faces over so that, on balance, they face away from `c`. */
  orientAway(c: V3, from = this.start): void {
    let s = 0
    const p = this.p, idx = this.i, cx = c[0], cy = c[1], cz = c[2]
    for (let t = from; t < idx.length; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, d = idx[t + 2] * 3
      const ax = p[a], ay = p[a + 1], az = p[a + 2]
      const ux = p[b] - ax, uy = p[b + 1] - ay, uz = p[b + 2] - az
      const vx = p[d] - ax, vy = p[d + 1] - ay, vz = p[d + 2] - az
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
      s += nx * (ax - cx) + ny * (ay - cy) + nz * (az - cz)
    }
    if (s < 0) this.flip(from)
  }
  flip(from = 0, to = this.i.length): void {
    for (let t = from; t < to; t += 3) { const s = this.i[t + 1]; this.i[t + 1] = this.i[t + 2]; this.i[t + 2] = s }
  }
  get triangles(): number { return this.i.length / 3 }
  /** Positions mapped through `f`, as a three.js geometry with smooth normals. */
  geometry(f?: (x: number, y: number, z: number) => V3, flip = false): THREE.BufferGeometry {
    const p = this.p
    const out = new Float32Array(p.length)
    if (!f) {
      for (let k = 0; k < p.length; k++) out[k] = p[k]
    } else if (f === toGame) {
      for (let k = 0; k < p.length; k += 3) { out[k] = -p[k]; out[k + 1] = p[k + 2]; out[k + 2] = p[k + 1] }
    } else if (f === toOwn) {
      for (let k = 0; k < p.length; k += 3) { out[k] = p[k]; out[k + 1] = p[k + 2]; out[k + 2] = -p[k + 1] }
    } else {
      for (let k = 0; k < p.length; k += 3) {
        const mapped = f(p[k], p[k + 1], p[k + 2])
        out[k] = mapped[0]; out[k + 1] = mapped[1]; out[k + 2] = mapped[2]
      }
    }
    const idx = this.i.slice()
    if (flip) for (let t = 0; t < idx.length; t += 3) { const s = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = s }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(out, 3))
    g.setIndex(idx)
    g.computeVertexNormals()
    return g
  }
}

/** Blender's frame (Z up, nose at -Y) to the game's, after build.py's export half turn. */
export const toGame = (x: number, y: number, z: number): V3 => [-x, z, y]
/** A part kept in its own frame (strut, shock): Blender to glTF's Y up, no turn. */
export const toOwn = (x: number, y: number, z: number): V3 => [x, z, -y]

const sgnpow = (v: number, e: number) => Math.sign(v) * Math.abs(v) ** e

/** One section station: span position, chord, thickness, chord offset, up offset. */
export type Station = [number, number, number, number, number]

/**
 * A lens shaped section (`n` points, flattened top and bottom by |sin|^0.8) lofted through
 * stations along +Z, capped at both ends: the box arm, its rib and the hub boss.
 */
export function lensLoft(m: Mesh, stations: Station[], n = 8, cap = true): void {
  m.begin()
  const cosT = new Float64Array(n), sinT = new Float64Array(n)
  const step = (2 * Math.PI) / n
  for (let k = 0; k < n; k++) {
    const a = step * k
    cosT[k] = Math.cos(a)
    sinT[k] = sgnpow(Math.sin(a), .8)
  }
  const sLen = stations.length
  const rings = new Array<number[]>(sLen)
  for (let j = 0; j < sLen; j++) {
    const [z, c, th, ox, oy] = stations[j]
    const hc = c * 0.5, ht = th * 0.5
    const ring = new Array<number>(n)
    for (let k = 0; k < n; k++) ring[k] = m.vert(ox + hc * cosT[k], oy + ht * sinT[k], z)
    rings[j] = ring
  }
  for (let j = 0; j + 1 < sLen; j++) m.skin(rings[j], rings[j + 1])
  if (cap) { m.poly(rings[0], true); m.poly(rings[sLen - 1]) }
  m.closeSolid()
}

export const lerp3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

/** A capped round bar from p0 to p1 with `n` sides. */
export function tube(m: Mesh, p0: V3, p1: V3, r0: number, r1: number, n = 6): void {
  m.begin()
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2]
  const al = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1
  const ax = dx / al, ay = dy / al, az = dz / al
  // cross(axis, [1, 0, 0]) = [0, az, -ay]
  let sx = 0, sy = az, sz = -ay
  const sl = Math.sqrt(sy * sy + sz * sz)
  if (sl > 1e-3) { sy /= sl; sz /= sl } else { sy = 1; sz = 0 }
  const ox = ay * sz - az * sy, oy = az * sx - ax * sz, oz = ax * sy - ay * sx
  const a = new Array<number>(n), b = new Array<number>(n)
  const step = (2 * Math.PI) / n
  for (let k = 0; k < n; k++) {
    const ang = step * k
    const ca = Math.cos(ang), sa = Math.sin(ang)
    const dirX = sx * ca + ox * sa, dirY = sy * ca + oy * sa, dirZ = sz * ca + oz * sa
    a[k] = m.vert(p0[0] + dirX * r0, p0[1] + dirY * r0, p0[2] + dirZ * r0)
    b[k] = m.vert(p1[0] + dirX * r1, p1[1] + dirY * r1, p1[2] + dirZ * r1)
  }
  m.skin(a, b); m.poly(a, true); m.poly(b)
  m.closeSolid()
}

/**
 * A coil spring along +Z about the origin: `turns` turns of radius `R`, from z0 to z1, made of
 * a triangular wire (half size `r`) with its flat face outward, `per` stations a turn.
 */
export function helix(m: Mesh, turns: number, per: number, R: number, r: number, z0: number, z1: number): void {
  m.begin()
  const count = Math.floor(turns * per)
  const st = new Array<number[]>(count + 1)
  const aStep = (2 * Math.PI) / per
  const zSpan = (z1 - z0) / count
  const r6 = r * .6
  for (let k = 0; k <= count; k++) {
    const a = aStep * k, c = Math.cos(a), s = Math.sin(a), z = z0 + zSpan * k
    const x = R * c, y = R * s
    st[k] = [m.vert(x + c * r6, y + s * r6, z + r), m.vert(x + c * r6, y + s * r6, z - r), m.vert(x - c * r, y - s * r, z)]
  }
  for (let k = 0; k < count; k++) m.skin(st[k], st[k + 1])
  m.poly(st[0], true); m.poly(st[count])
  m.closeSolid()
}

/** Points of an ellipse-ish superellipse outline: half sizes a and b, exponent e (1 ellipse, below 1 squarer). */
export function superellipse(n: number, a: number, b: number, e = 1, phase = 0): [number, number][] {
  const out = new Array<[number, number]>(n)
  const step = (2 * Math.PI) / n
  for (let k = 0; k < n; k++) {
    const t = step * k + phase
    out[k] = [a * sgnpow(Math.cos(t), e), b * sgnpow(Math.sin(t), e)]
  }
  return out
}
