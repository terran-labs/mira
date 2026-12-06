/**
 * Shapes for the hover to submarine study (issue #295): the fittings the schemes add to the
 * shipped hovercraft. Vehicle lab only.
 *
 * Everything is a loft of smooth sections, made with the shape kit the shipped craft is made
 * with (src/vehicles/jetgen/shapes.ts), so the added parts carry the same curved, welded
 * surfaces as the body and no flat facets (docs/ART-STYLE.md).
 */
import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { bodyRings, cr, loft, surfRings, type Builder } from '../../../vehicles/jetgen/shapes'

const V = THREE.Vector3

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
/** How far through one stage a morph is: 0 before `a`, 1 after `b`, eased at both ends like a driven mechanism. */
export const stage = (f: number, a: number, b: number) => { const t = clamp01((f - a) / (b - a)); return t * t * t * (t * (t * 6 - 15) + 10) }

/** One superellipse section in the plane of constant z: half sizes `w` and `h` about (x, y). */
export function ovalRing(z: number, w: number, h: number, e: number, around: number, x = 0, y = 0): THREE.Vector3[] {
  const p = 2 / Math.max(e, 1.2)
  return Array.from({ length: around }, (_, i) => {
    const a = i / around * Math.PI * 2, c = Math.cos(a), s = Math.sin(a)
    return new V(x + Math.max(w, .002) * Math.sign(c) * Math.abs(c) ** p, y + Math.max(h, .002) * Math.sign(s) * Math.abs(s) ** p, z)
  })
}

/** A smooth closed body: rows of [z, halfWidth, top, bottom, centreY, exponent]. */
export const pod = (rows: number[][], seg = 8, around = 24) => loft(bodyRings(rows, 0, seg, around))

/** A fin or plane: rows of [x, y, zLeadingEdge, chord, thickness] from root to tip. */
export const foil = (rows: number[][], n = 18, around = 18) => loft(surfRings(rows, n, around).rings)

/**
 * A hollow duct along z, from 0 to `length`: one closed skin with an aerofoil wall, rounded at
 * the lip and fine at the exit. `hw` and `hh` are the outer half sizes and `e` the section's
 * squareness (2 is round). `exit` below 1 draws it in toward its exit, as a boat tail.
 */
export function duct(hw: number, hh: number, length: number, wall: number, e = 2, around = 32, exit = 1): THREE.BufferGeometry {
  const steps = 16, rings: THREE.Vector3[][] = []
  // Start and end amidships on the outer skin, where the seam in the normals cannot show.
  for (let k = 0; k <= steps; k++) {
    const a = (Math.PI / 2 + k / steps * Math.PI * 2) % (Math.PI * 2), u = (1 - Math.cos(a)) / 2
    const inset = a <= Math.PI ? -wall * .3 * Math.sin(a) : wall * Math.sin(a - Math.PI) ** .7
    const draw = 1 - (1 - exit) * u * u
    rings.push(ovalRing(length * u, hw * draw - inset, hh * draw - inset, e, around))
  }
  return loft(rings, false, false)
}

/** A rotor about the z axis: a hub and pitched blades, as one piece. */
export function rotor(radius: number, hub: number, blades: number, pitch: number): THREE.BufferGeometry {
  const chord = radius * .5
  const parts = [pod([[-hub * 2.4, .004, .004, .004, 0, 2], [-hub * .9, hub, hub, hub, 0, 2], [hub * .9, hub, hub, hub, 0, 2], [hub * 2.6, .004, .004, .004, 0, 2]], 5, 14)]
  for (let i = 0; i < blades; i++) {
    const blade = foil([[0, hub * .6, -chord / 2, chord, .18], [0, (hub + radius) / 2, -chord * .46, chord * .92, .15], [0, radius, -chord * .3, chord * .6, .12]], 6, 10)
    blade.rotateY(pitch).rotateZ(i * Math.PI * 2 / blades)
    parts.push(blade)
  }
  const merged = mergeGeometries(parts)
  for (const g of parts) g.dispose()
  return merged
}

/**
 * A tube swept along a path. `radius(u)` is its size along the way and `squash` flattens it
 * against the surface whose normals are given. Without caps it can be drawn progressively
 * along its length (its v coordinate runs 0 to 1 along the path).
 */
export function sweep(points: THREE.Vector3[], radius: (u: number) => number, o: { around?: number; squash?: number; normals?: THREE.Vector3[]; caps?: boolean } = {}): THREE.BufferGeometry {
  const around = o.around ?? 8, last = points.length - 1, up = new V(0, 1, 0)
  const rings = points.map((p, j) => {
    const tangent = points[Math.min(last, j + 1)].clone().sub(points[Math.max(0, j - 1)]).normalize()
    const n = o.normals?.[j] ?? up
    const across = new V().crossVectors(tangent, n).normalize(), out = new V().crossVectors(across, tangent), r = Math.max(.0015, radius(j / last))
    return Array.from({ length: around }, (_, i) => { const a = i / around * Math.PI * 2; return p.clone().addScaledVector(across, r * Math.cos(a)).addScaledVector(out, r * (o.squash ?? 1) * Math.sin(a)) })
  })
  return loft(rings, o.caps !== false, o.caps !== false)
}

/** A point on the hull's skin at station z and superellipse angle (radians; 0 the right flank, 90 degrees the top). */
export function skinPoint(b: Builder, z: number, angle: number): THREE.Vector3 {
  const [w, t, bt, y, ex] = b.at(z), p = 2 / Math.max(ex, 1.2), c = Math.cos(angle), s = Math.sin(angle)
  return new V(w * Math.sign(c) * Math.abs(c) ** p, y + (s >= 0 ? t : bt) * Math.sign(s) * Math.abs(s) ** p, z)
}

/** The skin's outward direction there, in the plane of the section. */
export function skinNormal(b: Builder, z: number, angle: number): THREE.Vector3 {
  const side = skinPoint(b, z, angle + .03).sub(skinPoint(b, z, angle - .03)); side.z = 0; side.normalize()
  const out = new V(side.y, -side.x, 0), p = skinPoint(b, z, angle)
  if (out.x * p.x + out.y * (p.y - b.at(z)[3]) < 0) out.negate()
  return out
}

/**
 * Sections of a part that stands on the hull's skin at one angle around it, square to the
 * surface, as the shape kit's intakes do. Rows are [z, halfWidth, height, exponent]; `sink`
 * sets it into the skin and `depth` is how far it reaches under it.
 */
export function onSkin(b: Builder, angle: number, rows: number[][], sink: number, depth: number, count: number, around = 20): THREE.Vector3[][] {
  return Array.from({ length: count + 1 }, (_, j) => {
    const [z, hw, h, e] = cr(rows, j / count)
    const skin = skinPoint(b, z, angle), out = skinNormal(b, z, angle), side = new V(-out.y, out.x, 0), q = 2 / e
    return Array.from({ length: around }, (_, i) => {
      const a = i / around * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a)
      const u = Math.max(hw, .002) * Math.sign(ca) * Math.abs(ca) ** q, v = Math.max(sa >= 0 ? h : depth, .002) * Math.sign(sa) * Math.abs(sa) ** q - sink
      return skin.clone().addScaledVector(side, u).addScaledVector(out, v)
    })
  })
}

/** The canopy's section at station z, as the shape kit's cockpit draws it: half width, foot height and crown above the foot. */
export function canopySection(b: Builder, c: { z0: number; z1: number; width: number; bulge: number }, z: number): { cw: number; yEdge: number; crown: number } {
  const s = clamp01((z - c.z0) / (c.z1 - c.z0)), [w, t, , y, e] = b.at(z), env = Math.max(.004, Math.sin(Math.PI * s)) ** .45
  const ff = Math.min(.97, c.width * env), under = t * (1 - (1 - ff ** e) ** (1 / e))
  return { cw: w * ff, yEdge: y + t - under, crown: under + c.bulge * env }
}

/** A point `out` metres off the canopy's glass at station z; `phi` runs from the right foot (0) over the crown (90 degrees). */
export function canopyPoint(b: Builder, c: { z0: number; z1: number; width: number; bulge: number }, z: number, phi: number, out = 0): THREE.Vector3 {
  const { cw, yEdge, crown } = canopySection(b, c, z), p = 2 / 2.6, co = Math.cos(phi), si = Math.sin(phi)
  const x = cw * Math.sign(co) * Math.abs(co) ** p, y = crown * Math.abs(si) ** p
  // The superellipse's own gradient is its outward direction.
  const n = new V(Math.sign(co) * Math.abs(x / cw) ** 1.6 / cw, Math.abs(y / crown) ** 1.6 / crown, 0).normalize()
  return new V(x, yEdge + y, z).addScaledVector(n, out)
}

/**
 * A sheet whose points are rewritten as it moves: an iris closing, a fin undulating. A grid of
 * `along` by `across` cells, written through `write` with u along and v across, both 0 to 1.
 * Its texture coordinate's x is v, so a material can tell the root from the free edge.
 */
export class Sheet {
  readonly geometry = new THREE.BufferGeometry()
  private readonly position: THREE.BufferAttribute
  private readonly point = new V()

  constructor(private readonly along: number, private readonly across: number) {
    const count = (along + 1) * (across + 1), uv = new Float32Array(count * 2), index: number[] = []
    for (let j = 0; j <= along; j++) for (let i = 0; i <= across; i++) { const k = j * (across + 1) + i; uv[k * 2] = i / across; uv[k * 2 + 1] = j / along }
    for (let j = 0; j < along; j++) for (let i = 0; i < across; i++) { const a = j * (across + 1) + i, b = a + 1, c = a + across + 1, d = c + 1; index.push(a, c, b, b, c, d) }
    this.position = new THREE.BufferAttribute(new Float32Array(count * 3), 3)
    this.position.setUsage(THREE.DynamicDrawUsage)
    this.geometry.setAttribute('position', this.position)
    this.geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(count * 3), 3))
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    this.geometry.setIndex(index)
  }

  /** Rewrites every point. `at` fills `out` for (u, v); it must not allocate. */
  write(at: (u: number, v: number, out: THREE.Vector3) => void): void {
    const p = this.point
    for (let j = 0; j <= this.along; j++) for (let i = 0; i <= this.across; i++) {
      at(j / this.along, i / this.across, p)
      this.position.setXYZ(j * (this.across + 1) + i, p.x, p.y, p.z)
    }
    this.position.needsUpdate = true
    this.geometry.computeVertexNormals()
  }
}
