import * as THREE from 'three/webgpu'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { applyCurve } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import { useRoughEnvironment } from '../../terrain/vegBlend'
import type { FaunaBatch } from './batch'
import { grip, restOf, type Hold, type Shares } from './skin'

export type Paint = (p: THREE.Vector3, top: number, side: number, along: number) => THREE.Color
export type Ground = (x: number, z: number) => number
export interface Coat {
  mobile: boolean
  /** When set, every sculpted part joins this shared draw instead of becoming its own mesh. */
  batch?: FaunaBatch
  palette: ReturnType<typeof materials>
  random: () => number
}
interface LoftOptions {
  rings?: number
  /** Sides at the near level only, where a large round part shows its outline; the other levels keep `rings`. */
  nearRings?: number
  steps?: number
  coat?: number
  grain?: number
  axis?: [number, number, number]
  direction?: number
  /** Left out at the far level: too small to see from there. */
  near?: boolean
  /**
   * Long hair: locks of this length, metres, hung over the part, and how many to a square metre
   * of its skin. A lock is a tapered ribbon that leaves the coat, falls and curls back to it,
   * dark at the root and light at the tip, shaded as part of the body under it. Counted by area,
   * so the same coat comes out whatever the rings and steps of the skin under it. Locks stay
   * narrow however few there are: broad ones read as paper, not hair. Off by default.
   */
  shag?: number
  shagDensity?: number
  /** A lock's width against the modelled one. Narrow locks read as hair, broad ones as scales. */
  shagWidth?: number
}

export function scenery<T extends THREE.Material>(material: T, mobile: boolean): T {
  if (mobile) material.userData.leanFog = 'fx'
  applyCurve(material)
  return material
}

const V = THREE.Vector3
const tau = Math.PI * 2
export const sides = [-1, 1]
export const mix = (a: THREE.Color, b: THREE.Color, t: number) => a.clone().lerp(b, THREE.MathUtils.clamp(t, 0, 1))
export const smooth = (x: number, a: number, b: number) => THREE.MathUtils.smoothstep(x, a, b)
export const color = (value: THREE.ColorRepresentation) => new THREE.Color(value)

export function randomStream(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

// Cached deterministic 256x256 hair pixel buffer: depends only on fixed seed 38472, so world
// rebuilds and repeated entries reuse it without recomputing 418k hair samples.
let cachedFurPixels: Uint8Array | null = null
function furPixels(): Uint8Array {
  if (cachedFurPixels) return cachedFurPixels
  const random = randomStream(38472)
  const size = 256
  const data = new Uint8Array(size * size * 4)
  const rows = new Float32Array(size * size)
  // Precompute exact Math.sin(Math.PI * j / length) tables for every hair length (6..38).
  const sinTables: Float32Array[] = new Array(39)
  for (let len = 6; len <= 38; len++) {
    const tbl = new Float32Array(len)
    const inv = Math.PI / len
    for (let j = 0; j < len; j++) tbl[j] = Math.sin(j * inv)
    sinTables[len] = tbl
  }
  for (let i = 0; i < 19000; i++) {
    const x = random() * size
    const y = random() * size
    const sweep = random() * 3 - 1.5
    const length = 6 + Math.floor(random() * 33)
    const value = (random() - .5) * 118
    const invLen = sweep / length
    const sinTbl = sinTables[length]
    for (let j = 0; j < length; j++) {
      const row = Math.floor(y + invLen * j) & 255
      rows[row * size + ((x + j) & 255)] += value * sinTbl[j]
    }
  }
  const step = tau / size
  const cos6x = new Float32Array(size), sin6x = new Float32Array(size)
  const cos3x = new Float32Array(size), sin3x = new Float32Array(size)
  for (let ix = 0; ix < size; ix++) {
    const x = ix * step
    cos6x[ix] = Math.cos(6 * x); sin6x[ix] = Math.sin(6 * x)
    cos3x[ix] = Math.cos(3 * x); sin3x[ix] = Math.sin(3 * x)
  }
  for (let iy = 0; iy < size; iy++) {
    const y = iy * step
    const a = 14 * y + Math.sin(7 * y) * 2
    const sinA = Math.sin(a), cosA = Math.cos(a)
    const cos7y = Math.cos(7 * y), sin7y = Math.sin(7 * y)
    const rowOff = iy * size
    for (let ix = 0; ix < size; ix++) {
      const i = rowOff + ix
      // Larger clumps survive mip filtering on the flank. Cooler guard hairs
      // break up the warm undercoat at portrait distance.
      const tufts = (sin6x[ix] * cosA + cos6x[ix] * sinA) * (cos3x[ix] * cos7y + sin3x[ix] * sin7y)
      const grey = Math.min(249, Math.max(45, Math.round(173 + rows[i] + 43 * tufts + 23 * (random() - .5))))
      const p4 = 4 * i
      data[p4] = grey
      data[p4 + 1] = Math.min(255, grey * 1.015)
      data[p4 + 2] = Math.min(255, grey * 1.055)
      data[p4 + 3] = 255
    }
  }
  cachedFurPixels = data
  return data
}

// Hair follows each loft's longitudinal coordinate. Mipmaps average out individual
// hairs at a distance, leaving the larger-scale coat pattern in the vertex colours.
export function materials(mobile: boolean) {
  const size = 256
  const map = new THREE.DataTexture(furPixels(), size, size)
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  const fur = scenery(new THREE.MeshStandardNodeMaterial({
    name: 'Sierra wildlife coat',
    vertexColors: true, roughness: .9, map,
    bumpMap: mobile ? null : map, bumpScale: .00043,
  }), mobile)
  useRoughEnvironment(fur)
  const polished = scenery(new THREE.MeshStandardNodeMaterial({
    name: 'Sierra wildlife gloss',
    vertexColors: true, roughness: .23,
  }), mobile)
  return { fur, polished, dispose() { deferTextureDispose(map); fur.dispose(); polished.dispose() } }
}

function section(a: number[], b: number[], c: number[], d: number[], t: number) {
  const point = []
  for (let k = 0; k < 5; k++) {
    const m = (c[k] - a[k]) / 2
    const n = (d[k] - b[k]) / 2
    const v = c[k] - b[k]
    point.push(b[k] + t * (m + t * (3*v - 2*m - n + t * (m + n - 2*v))))
  }
  return point
}

const sTangent = new V(), sUp = new V(), sSide = new V(), sPt = new V()
const sAcross = new V(), sTip = new V(), sV0 = new V(), sV1 = new V(), sNormA = new V(), sNormB = new V()
const sShade = new THREE.Color(), sRest = new V()

/** Locks to a square metre at which they are drawn at their modelled width. More are drawn finer, fewer a little broader. */
const SHAG_FULL = 180

/**
 * One part of an animal. Each loft uses a moving elliptical section with parallel transport, so a shoulder can
 * flow into a foreleg without twisting. The part is rigid and follows its own node, unless it is given a hold:
 * then it is a skin over the hold's bones, sculpted in `parent`'s frame as before (skin.ts).
 */
export class Sculpt {
  /** Locks of long hair laid so far, for the triangle report (`tools/glacial-residents-triangles.ts`). Three triangles each. */
  static locks = 0
  readonly random: () => number
  readonly mobile: boolean
  private readonly material: THREE.MeshStandardNodeMaterial
  private readonly gain: number
  // Three versions of every part are sculpted side by side: the full one for close up, one
  // without tufts and with fewer rings for the middle distance, and a plain one of a few
  // rings for when the animal is too far off to tell the difference.
  private readonly builds = [new Build(), new Build(), new Build()]
  private b = this.builds[0]
  private readonly batch?: FaunaBatch
  private readonly glossy: boolean
  /** Another animal of this shape is already sculpted, and its meshes will be worn (`FaunaBatch.alike`). */
  private readonly worn: boolean
  /** From this part's frame to its animal's, at rest, and every bone its lofts have been given to. */
  private readonly rest?: THREE.Matrix4
  private readonly bones: THREE.Object3D[] = []
  private readonly shares: Shares = new Map()

  constructor(ctx: Coat, private readonly parent: THREE.Group, private readonly name: string, glossy = false, private hold?: Hold) {
    this.random = ctx.random
    this.mobile = ctx.mobile
    this.material = glossy ? ctx.palette.polished : ctx.palette.fur
    this.gain = glossy ? 1 : 1.34
    this.batch = ctx.batch
    this.glossy = glossy
    this.worn = ctx.batch?.worn ?? false
    if (!hold) return
    if (!ctx.batch) throw new Error(`${name} bends, and only a batch draws a part that bends`)
    this.rest = restOf(parent, hold.root)
    this.over(hold)
  }

  /** Give the lofts that follow to other bones: the horns on a skull whose nape belongs to the neck. */
  over(hold: Hold): this {
    if (!this.hold) throw new Error(`${this.name} is a rigid part: give it a hold from the start`)
    this.hold = hold
    for (const bone of hold.bones) if (!this.bones.includes(bone)) this.bones.push(bone)
    return this
  }

  /** `from` is the point of the skin this vertex belongs to, when it stands off it: a hair's root. */
  private vertex(p: THREE.Vector3, shade: THREE.Color, u: number, v: number, from = p) {
    this.b.positions.push(p.x, p.y, p.z)
    if (this.hold) {
      this.shares.clear()
      this.hold.weigh(sRest.copy(from).applyMatrix4(this.rest!), 1, this.shares)
      grip(this.shares, this.bones, this.b.slots, this.b.weights)
    }
    this.b.colors.push(shade.r * this.gain, shade.g * this.gain, shade.b * this.gain)
    this.b.uv.push(u, v)
  }

  // Section entries are [x, y, z, height radius, width radius]. Local +X is forward.
  loft(points: number[][], paint: THREE.ColorRepresentation | Paint, options: LoftOptions = {}) {
    if (this.worn) return
    this.loftAt(0, points, paint, options)
    if (this.batch) { this.loftAt(1, points, paint, options); this.loftAt(2, points, paint, options) }
    this.b = this.builds[0]
  }

  private loftAt(level: number, points: number[][], paint: THREE.ColorRepresentation | Paint, { rings = 12, nearRings = rings, steps = 2, coat: fur = 0, grain = 1, axis, direction = -1, near = false, shag = 0, shagDensity = 300, shagWidth = 1 }: LoftOptions) {
    const mid = level === 1, far = level === 2
    this.b = this.builds[level]
    // From a distance whiskers, lashes and toes are below a pixel: leave them out.
    const widest = Math.max(...points.map(p => Math.max(p[3], p[4] ?? p[3])))
    if ((far && (near || widest < .011)) || (mid && widest < .0035)) return
    const count = far ? Math.max(4, Math.round(rings * .34)) : mid ? Math.max(5, Math.round(rings * .6))
      : this.mobile ? Math.max(5, Math.round(nearRings * .7)) : nearRings
    const subdivisions = far ? 1 : mid ? Math.max(1, Math.floor(steps * .5)) : this.mobile ? Math.max(1, Math.floor(steps * .68)) : steps
    const coat = level ? 0 : fur
    let profile = points.map(([x,y,z,h,w=h]) => [x,y,z,h,w])
    if (far && profile.length > 5) profile = profile.filter((_, i) => i % 2 === 0 || i === profile.length - 1)
    const rows = []
    for (let j = 0; j < profile.length - 1; j++) {
      const a = profile[j-1] ?? profile[j]
      const b = profile[j], c = profile[j+1], d = profile[j+2] ?? c
      for (let k = 0; k < subdivisions; k++) rows.push(section(a,b,c,d,k / subdivisions))
    }
    const lastSection = profile.at(-1)
    if (!lastSection || !rows.length) throw new Error('A wildlife loft needs at least two sections')
    rows.push(lastSection)
    const centers = rows.map(row => new V().fromArray(row))
    const shadeAt: Paint = typeof paint === 'function' ? paint : solid(paint)
    const first = this.b.positions.length / 3
    let previousRing = first
    if (axis) sSide.set(axis[0], axis[1], axis[2]); else sSide.set(0, 0, 1)
    let travel = 0
    let loopSize = .025
    for (let i = 0; i < rows.length; i++) {
      const sz = (rows[i][3] + rows[i][4]) * Math.PI
      if (sz > loopSize) loopSize = sz
    }
    const wraps = Math.max(1, Math.round(loopSize * grain * 4))
    const invRows = 1 / (rows.length - 1)
    const invCount = 1 / count
    for (let i = 0; i < rows.length; i++) {
      const center = centers[i]
      const prev = centers[i - 1] ?? center, next = centers[i + 1] ?? center
      sTangent.subVectors(next, prev).normalize()
      if (Math.abs(sSide.dot(sTangent)) > .995) sSide.set(0, 1, 0)
      sUp.crossVectors(sSide, sTangent).normalize()
      sSide.crossVectors(sTangent, sUp).normalize()
      travel += center.distanceTo(prev)
      const rh = Math.max(.00005, rows[i][3]), rw = Math.max(.00005, rows[i][4])
      const start = this.b.positions.length / 3
      this.b.seams.push([start, start + count])
      const along = i * invRows
      const u = travel * grain * 3
      for (let k = 0; k <= count; k++) {
        const angle = tau * k * invCount
        const top = Math.cos(angle), flank = Math.sin(angle)
        sPt.copy(center).addScaledVector(sUp, rh * top).addScaledVector(sSide, rw * flank)
        const shade = shadeAt(sPt, top, flank, along)
        this.vertex(sPt, shade, u, k * wraps * invCount)
        if (i && k) {
          const end = start + k
          const base = previousRing + k - 1
          this.b.indices.push(base, base + 1, end, base, end, end - 1)
        }
      }
      previousRing = start
      if (coat && i && i < rows.length - 1) {
        const amount = (this.mobile ? .12 : 1) * count * 2.6
        const spanHalf = next.distanceTo(prev) * .55
        for (let k = 0; k < amount; k++) {
          const t = this.random() * tau
          const top = Math.cos(t), flank = Math.sin(t)
          const n = new V().copy(sUp).multiplyScalar(top / rh).addScaledVector(sSide, flank / rw).normalize()
          sAcross.crossVectors(n, sTangent).normalize()
          const length = coat * (.35 + this.random() * .9)
          const w = length * (.065 + .09 * this.random())
          sPt.copy(center).addScaledVector(sUp, top * rh).addScaledVector(sSide, flank * rw)
          sPt.addScaledVector(sTangent, (this.random() - .5) * Math.min(length, spanHalf))
          sShade.copy(shadeAt(sPt, top, flank, along)).multiplyScalar(.54 + this.random() * 1.08)
          const idx = this.b.positions.length / 3
          this.b.fringe.push([idx, n])
          sTip.copy(sPt).addScaledVector(n, length * .38).addScaledVector(sTangent, direction * length)
          sTip.y -= length * .24
          sPt.addScaledVector(n, -.14 * length)
          sV0.copy(sPt).addScaledVector(sAcross, -w)
          sV1.copy(sPt).addScaledVector(sAcross, w)
          this.vertex(sV0, sShade, .2, .3, sPt)
          this.vertex(sV1, sShade, .2, .3, sPt)
          this.vertex(sTip, sShade, .28, .3, sPt)
          // Back-facing tufts are naturally culled by the solid coat material.
          if (direction > 0) this.b.indices.push(idx, idx + 2, idx + 1)
          else this.b.indices.push(idx, idx + 1, idx + 2)
        }
      }
    }
    // The middle distance keeps a quarter of the locks, so a shaggy outline does not turn smooth
    // at the step from the near level. The far level is too small on screen to show any.
    if (shag && level < 2) this.shag(centers, rows, shadeAt, shag, shagDensity * (level ? .25 : this.mobile ? .35 : 1), axis, direction, grain, shagWidth)
    const last = this.b.positions.length / 3 - count - 1
    for (let i = 1; i < count - 1; i++) {
      this.b.indices.push(first, first+i+1, first+i, last, last+i, last+i+1)
    }
  }

  oval(at: number[], radii: number[], shade: THREE.ColorRepresentation, tilt = 0, detail = 10, near = false) {
    const [x,y,z] = at, [length,h,w] = radii
    const rows = []
    const slices = Math.max(4, Math.round(detail * (this.mobile ? .45 : .65)))
    for (let i = 0; i <= slices; i++) {
      const a = Math.PI * i / slices
      const dx = -Math.cos(a) * length
      rows.push([x+dx*Math.cos(tilt), y+dx*Math.sin(tilt), z, h*Math.sin(a), w*Math.sin(a)])
    }
    this.loft(rows, shade, { steps:1, rings:detail, near })
  }

  tube(points: number[][], shade: THREE.ColorRepresentation | Paint, rings = 7, steps = 2) {
    this.loft(points, shade, { rings, steps })
  }

  // Locks are laid after the skin so its rings stay contiguous. Each falls the way hair does:
  // down, where the surface lets it, and along the part where the surface faces the sky or the ground.
  private shag(centers: THREE.Vector3[], rows: number[][], shadeAt: Paint, length: number, density: number, axis: LoftOptions['axis'], direction: number, grain: number, width: number) {
    const n = new V(), flow = new V(), across = new V(), root = new V(), p = new V(), shade = new THREE.Color()
    if (axis) sSide.set(axis[0], axis[1], axis[2]); else sSide.set(0, 0, 1)
    for (let i = 1; i < rows.length - 1; i++) {
      const center = centers[i], prev = centers[i - 1], next = centers[i + 1]
      sTangent.subVectors(next, prev).normalize()
      if (Math.abs(sSide.dot(sTangent)) > .995) sSide.set(0, 1, 0)
      sUp.crossVectors(sSide, sTangent).normalize()
      sSide.crossVectors(sTangent, sUp).normalize()
      const rh = Math.max(.00005, rows[i][3]), rw = Math.max(.00005, rows[i][4])
      const span = next.distanceTo(prev) * .5, along = i / (rows.length - 1)
      // This row's band of skin, and the locks it is owed; the fraction left over is a chance of one more.
      const owed = density * Math.PI * (rh + rw) * span
      const perRow = Math.floor(owed) + (this.random() < owed % 1 ? 1 : 0)
      const broad = Math.min(1.2, Math.max(.75, Math.sqrt(SHAG_FULL / density)))
      // A part thinner than its hair is long would vanish inside it: shorten the hair there.
      const reach = Math.min(length, 2.4 * Math.min(rh, rw) + .25 * length)
      for (let k = 0; k < perRow; k++) {
        const t = this.random() * tau, top = Math.cos(t), flank = Math.sin(t)
        n.copy(sUp).multiplyScalar(top / rh).addScaledVector(sSide, flank / rw).normalize()
        // Skin that faces the sky wears none: there a lock's shadow falls straight under it, and the
        // shadow map draws it as blocks. The modelled coat shows there instead.
        if (n.y > .8) continue
        flow.set(0, -1, 0).addScaledVector(n, n.y)
        const steep = flow.length()
        // On skin that faces the sky a lock lies close: one standing off it throws a shadow the
        // shadow map can only draw as blocks, and the sun is on exactly that skin.
        const stand = .25 + .75 * steep
        flow.addScaledVector(sTangent, direction * (1.15 - steep) * .8).addScaledVector(n, -flow.dot(n))
        if (flow.lengthSq() < 1e-6) continue
        flow.normalize()
        across.crossVectors(n, flow).normalize()
        const l = reach * (.55 + this.random() * .8), w = l * (.17 + .1 * this.random()) * broad * width, curl = (this.random() - .5) * .5 * l
        root.copy(center).addScaledVector(sUp, top * rh).addScaledVector(sSide, flank * rw).addScaledVector(sTangent, (this.random() - .5) * 2 * span)
        shade.copy(shadeAt(root, top, flank, along))
        const tone = .95 + this.random() * .12
        // The coat's hair streaks run along the lock at the scale they have on the skin.
        const u0 = this.random(), v0 = this.random()
        const idx = this.b.positions.length / 3
        // Root sunk in the coat and shaded by the locks above it; tip lifted a little and lit.
        const station = (f: number, lift: number, half: number, light: number, side: number) => {
          p.copy(root).addScaledVector(flow, f * l).addScaledVector(n, lift * l * stand).addScaledVector(across, side * half + curl * f * f)
          sShade.copy(shade).multiplyScalar(light * tone)
          this.vertex(p, sShade, u0 + f * l * grain * 3, v0 + side * half * grain * 4, root)
        }
        station(-.06, -.1, w, .78, -1); station(-.06, -.1, w, .78, 1)
        station(.5, .2, w * .8, .96, -1); station(.5, .2, w * .8, .96, 1)
        station(1.05, .06, 0, 1.1, 0)
        this.b.indices.push(idx, idx + 2, idx + 1, idx + 1, idx + 2, idx + 3, idx + 2, idx + 4, idx + 3)
        const normal = n.clone()
        this.b.fringe.push([idx, normal], [idx + 2, normal])
        if (this.b === this.builds[0]) Sculpt.locks++
      }
    }
  }

  private geometry(build: Build): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(build.positions, 3))
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(build.colors, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(build.uv, 2))
    if (this.hold) {
      geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(build.slots, 4))
      geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(build.weights, 4))
    }
    geometry.setIndex(build.indices)
    geometry.computeVertexNormals()
    const normals = geometry.attributes.normal
    for (const [left, right] of build.seams) {
      sNormA.fromBufferAttribute(normals, left).add(sNormB.fromBufferAttribute(normals, right)).normalize()
      normals.setXYZ(left, sNormA.x, sNormA.y, sNormA.z)
      normals.setXYZ(right, sNormA.x, sNormA.y, sNormA.z)
    }
    for (const [idx,n] of build.fringe) {
      for (let k = idx; k < idx+3; k++) normals.setXYZ(k,n.x,n.y,n.z)
    }
    return geometry
  }

  /**
   * Close the part. With a batch it becomes one entry in the shared draw and what comes back
   * is the node that carries it: move, turn, scale or hide that node as you would the mesh.
   * A part that bends has no node of its own. Its frame comes back, and only its bones move it.
   */
  finish(animated = false, groom?: (geometry: THREE.BufferGeometry, level: number) => void): THREE.Object3D {
    const finishLevel = (build: Build, level: number) => {
      const surface = this.geometry(build)
      // A comb follows the finished normals, including the welded seam of each loft.
      groom?.(surface, level)
      return surface
    }
    if (this.batch && this.hold) {
      const { root } = this.hold
      this.batch.add(this.parent, this.glossy, this.builds.map((build, level) => build.indices.length ? finishLevel(build, level) : undefined),
        { root, frame: this.rest!, bones: this.bones, rests: this.bones.map(bone => restOf(bone, root)) })
      return this.parent
    }
    if (this.batch) {
      const anchor = new THREE.Object3D()
      anchor.name = this.name
      this.parent.add(anchor)
      this.batch.add(anchor, this.glossy, this.builds.map((build, level) => build.indices.length ? finishLevel(build, level) : undefined))
      return anchor
    }
    const mesh = new THREE.Mesh(finishLevel(this.builds[0], 0), this.material)
    mesh.name = this.name
    mesh.castShadow = mesh.receiveShadow = !this.mobile
    if (!animated) freezeMatrix(mesh)
    this.parent.add(mesh)
    return mesh
  }
}

class Build {
  readonly positions: number[] = []
  readonly colors: number[] = []
  readonly uv: number[] = []
  readonly indices: number[] = []
  readonly seams: [number, number][] = []
  readonly fringe: [number, THREE.Vector3][] = []
  /** Four bones a vertex and their weights, for a part with a hold. */
  readonly slots: number[] = []
  readonly weights: number[] = []
}

function solid(value: THREE.ColorRepresentation): Paint {
  const tint = color(value)
  return () => tint
}

export function joint(parent: THREE.Object3D, name: string, x = 0, y = 0, z = 0) {
  const group = new THREE.Group()
  group.name = name
  group.position.set(x,y,z)
  parent.add(group)
  return group
}
