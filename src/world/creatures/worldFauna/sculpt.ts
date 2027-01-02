import * as THREE from 'three/webgpu'
import { drain, type SliceStep } from '../../../core/sliced'
import { animalOutput } from '../../../fx/post/animalHistory'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { lampsAsPainted } from '../../../vehicles/effects/lampDarkGround'
import { applyCurve } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import { useRoughEnvironment } from '../../terrain/vegBlend'
import { thinParts, thinRed } from '../thinParts'
import type { FaunaBatch } from './batch'
import { useAnimalLight, useHeadlightsOnly } from './coatLight'
import { grip, restOf, type Hold, type Shares } from './skin'

export type Paint = (p: THREE.Vector3, top: number, side: number, along: number) => THREE.Color
export type Ground = (x: number, z: number) => number
/**
 * Where a limb grows out of a body: an ellipse of the body's skin, seen along the way the limb leaves it, in the
 * part's frame. The loft that is given it leaves that skin out, and `Sculpt.limb` grows from the rim.
 */
export interface Socket {
  at: THREE.Vector3
  /** The way the limb leaves the body. Any length. */
  way: THREE.Vector3
  /** Half its size along the body (+X, square to `way`) and across that, metres. */
  along: number
  across: number
}
export interface Coat {
  mobile: boolean
  /** When set, every sculpted part joins this shared draw instead of becoming its own mesh. */
  batch?: FaunaBatch
  palette: ReturnType<typeof materials>
  random: () => number
}
interface LoftOptions {
  /** Mark a whole thin limb or only selected rings of a larger phone mesh. */
  thin?: true | 'whisker' | ((center: THREE.Vector3) => boolean)
  rings?: number
  /** Sides at the near level only, where a large round part shows its outline; the other levels keep `rings`. */
  nearRings?: number
  /**
   * Sides at the far level only, for a head that still shows its outline there. They stand half a side round, so that it has
   * a forehead and a chin where the plain far section comes to an edge.
   */
  farRings?: number
  /** Keep even a slender part and its bends when it carries the silhouette at a distance. */
  keepFar?: boolean
  /** Alternate sections for a bare part at middle distance. Only loft() reads these. Avoid sockets and shag,
   *  since moving a rim changes its join and changing the locks shifts the random stream for later parts. */
  middlePoints?: number[][]
  /** Alternate limb sections for the far shape. The first ring still joins the body socket. */
  farPoints?: number[][]
  steps?: number
  coat?: number
  grain?: number
  axis?: [number, number, number]
  /**
   * Hold every section upright: its height runs this way and its width square to it, however the line turns. For a
   * deep body on a line that rises, where sections square to the line would cross each other on the inside of the
   * bend. Without it each section stands square to the line.
   */
  fixedUp?: [number, number, number]
  direction?: number
  /** Left out at the far level: too small to see from there. With 'only', at the middle level as well. */
  near?: boolean | 'only'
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
  /** Openings for the limbs that grow from this loft. */
  sockets?: readonly Socket[]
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
// `lit` asks for an animal's own light (coatLight.ts), and for the headlights to leave it as dark as it is painted: its
// pupils, its nose and its mouth. The older animals do not ask, and are lit as they always were, but for the headlights
// that are a pool on the ground (#1233): those light every animal, as painted.
export function materials(mobile: boolean, lit = false) {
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
  fur.outputNode = polished.outputNode = animalOutput
  for (const material of [fur, polished]) {
    if (lit) useAnimalLight(lampsAsPainted(material))
    else useHeadlightsOnly(material)
  }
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
/** Works on a level's finished surface, at once or in pieces. */
type Groom = (geometry: THREE.BufferGeometry, level: number) => void | Generator<SliceStep, void>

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
    // A palette with one material keeps the eye tint but shares the coat draw.
    this.glossy = this.material !== ctx.palette.fur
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
    if (this.mobile && options.thin) thinParts(this.material, 'stroke')
    if (this.worn) return
    this.loftAt(0, points, paint, options)
    if (this.batch) {
      this.loftAt(1, options.middlePoints ?? points, paint, options)
      this.loftAt(2, points, paint, options)
    }
    this.b = this.builds[0]
  }

  /** `loft`, yielding across heavy near-LOD rows and between levels of detail (#1512). */
  *loftSteps(points: number[][], paint: THREE.ColorRepresentation | Paint, options: LoftOptions = {}): Generator<SliceStep, void> {
    if (this.mobile && options.thin) thinParts(this.material, 'stroke')
    if (this.worn) return
    yield* this.loftAtSteps(0, points, paint, options)
    if (this.batch) {
      yield
      this.loftAt(1, options.middlePoints ?? points, paint, options)
      yield
      this.loftAt(2, points, paint, options)
    }
    this.b = this.builds[0]
  }

  /**
   * A loft that grows out of a socket left open by an earlier loft of this same part. Its first ring is joined to
   * the socket's rim by skin: the rim's points and normals are the body's own, so nothing shows where the limb
   * begins and nothing opens when it moves. Shape the fold with the first few stations. With `over(hold)` before
   * it, the limb follows its own bones; the rim keeps the body's.
   */
  limb(socket: Socket, points: number[][], paint: THREE.ColorRepresentation | Paint, options: LoftOptions = {}) {
    if (this.mobile && options.thin) thinParts(this.material, 'stroke')
    if (this.worn) return
    this.loftAt(0, points, paint, options, socket)
    if (this.batch) {
      this.loftAt(1, points, paint, options, socket)
      this.loftAt(2, options.farPoints ?? points, paint, options, socket)
    }
    this.b = this.builds[0]
  }

  /** `limb`, yielding across heavy near-LOD rows and between levels of detail (#1512). */
  *limbSteps(socket: Socket, points: number[][], paint: THREE.ColorRepresentation | Paint, options: LoftOptions = {}): Generator<SliceStep, void> {
    if (this.mobile && options.thin) thinParts(this.material, 'stroke')
    if (this.worn) return
    yield* this.loftAtSteps(0, points, paint, options, socket)
    if (this.batch) {
      yield
      this.loftAt(1, points, paint, options, socket)
      yield
      this.loftAt(2, options.farPoints ?? points, paint, options, socket)
    }
    this.b = this.builds[0]
  }

  private prepareLoft(level: number, points: number[][], paint: THREE.ColorRepresentation | Paint, options: LoftOptions) {
    const { rings = 12, nearRings = rings, farRings, steps = 2, coat: fur = 0, grain = 1, axis, near = false, thin } = options
    const mid = level === 1, far = level === 2
    this.b = this.builds[level]
    // Phone strokes keep a screen width even when their model radius is
    // tiny. Dropping them here would make the whole fringe blink off.
    const widest = Math.max(...points.map(p => Math.max(p[3], p[4] ?? p[3])))
    const tiny = far ? near || (!options.keepFar && widest < .011) : mid && (near === 'only' || widest < .0035)
    if (tiny && !(this.mobile && thin)) return undefined
    // A distant fennec or otter only needs a triangular sleeve from the
    // original root to the original tip. Six triangles per whisker.
    const whisker = this.mobile && thin === 'whisker'
    let useFarRings = farRings
    if (whisker && far) {
      points = [points[0], points[points.length - 1]]
      useFarRings = 3
    }
    const turn = far && useFarRings ? .5 : 0
    const count = far ? useFarRings ?? Math.max(4, Math.round(rings * .34)) : mid ? Math.max(5, Math.round(rings * .6))
      : this.mobile ? Math.max(5, Math.round(nearRings * .7)) : nearRings
    const subdivisions = far ? 1 : mid ? Math.max(1, Math.floor(steps * .5)) : this.mobile ? Math.max(1, Math.floor(steps * .68)) : steps
    const coat = level ? 0 : fur
    let profile = points.map(([x,y,z,h,w=h]) => [x,y,z,h,w])
    // At the far level the rows either side of a pink joint keep its
    // colour from interpolating down the entire length of a slate shin.
    if (far && !options.keepFar && !(this.mobile && thin === true) && profile.length > 5) profile = profile.filter((_, i) => i % 2 === 0 || i === profile.length - 1)
    const rows: number[][] = []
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
    if (axis) sSide.set(axis[0], axis[1], axis[2]); else sSide.set(0, 0, 1)
    const faces: number[][] = []
    let loopSize = .025
    for (let i = 0; i < rows.length; i++) {
      const sz = (rows[i][3] + rows[i][4]) * Math.PI
      if (sz > loopSize) loopSize = sz
    }
    const wraps = Math.max(1, Math.round(loopSize * grain * 4))
    return {
      far, whisker, turn, count, coat, rows, centers, shadeAt, first, faces, wraps,
      invRows: 1 / (rows.length - 1), invCount: 1 / count,
      travel: 0, previousRing: first,
    }
  }

  private loftRow(state: NonNullable<ReturnType<Sculpt['prepareLoft']>>, i: number, options: LoftOptions) {
    const { grain = 1, direction = -1, sockets, fixedUp, thin } = options
    const { turn, count, coat, rows, centers, shadeAt, faces, wraps, invRows, invCount } = state
    const center = centers[i]
    const mark = this.mobile && (typeof thin === 'function' ? thin(center) : thin)
    const prev = centers[i - 1] ?? center, next = centers[i + 1] ?? center
    sTangent.subVectors(next, prev).normalize()
    if (Math.abs(sSide.dot(sTangent)) > .995) sSide.set(0, 1, 0)
    stand(fixedUp)
    state.travel += center.distanceTo(prev)
    const rh = Math.max(.00005, rows[i][3]), rw = Math.max(.00005, rows[i][4])
    const start = this.b.positions.length / 3
    this.b.seams.push([start, start + count, mark ? center : undefined])
    const along = i * invRows
    const u = state.travel * grain * 3
    for (let k = 0; k <= count; k++) {
      const angle = tau * (k + turn) * invCount
      const top = Math.cos(angle), flank = Math.sin(angle)
      sPt.copy(center).addScaledVector(sUp, rh * top).addScaledVector(sSide, rw * flank)
      const shade = shadeAt(sPt, top, flank, along)
      this.vertex(sPt, shade, u, k * wraps * invCount)
      if (mark) {
        const red = this.b.colors.length - 3
        this.b.colors[red] = thinRed(this.b.colors[red], Math.min(rh, rw))
      }
      if (i && k) {
        const end = start + k
        const base = state.previousRing + k - 1
        if (sockets) faces.push([base, base + 1, end, end - 1])
        else this.b.indices.push(base, base + 1, end, base, end, end - 1)
      }
    }
    state.previousRing = start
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

  private finishLoft(level: number, state: NonNullable<ReturnType<Sculpt['prepareLoft']>>, options: LoftOptions, from?: Socket) {
    const { grain = 1, axis, direction = -1, shag = 0, shagDensity = 300, shagWidth = 1, sockets, fixedUp } = options
    const { far, whisker, count, rows, centers, shadeAt, first, faces, wraps, previousRing } = state
    // The middle distance keeps a quarter of the locks, so a shaggy outline does not turn smooth
    // at the step from the near level. The far level is too small on screen to show any.
    if (shag && level < 2) this.shag(centers, rows, shadeAt, shag, shagDensity * (level ? .25 : this.mobile ? .35 : 1), axis, direction, grain, shagWidth, fixedUp)
    if (sockets) this.b.open(faces, sockets, count)
    if (from) this.graft(from, first, count, wraps, grain)
    if (whisker && far) return
    // A rigid part with long hair closes its far end over its last hairs and not over its last ring. That is how the
    // Yeti looks today, so it stays until they are rebuilt. A skin closes over its ring, and so does a limb, held or
    // rigid: the points laid last for it are its copy of the socket's rim, back at the shoulder.
    const last = this.hold || from ? previousRing : this.b.positions.length / 3 - count - 1
    for (let i = 1; i < count - 1; i++) {
      if (!from) this.b.indices.push(first, first+i+1, first+i)
      this.b.indices.push(last, last+i, last+i+1)
    }
  }

  private loftAt(level: number, points: number[][], paint: THREE.ColorRepresentation | Paint, options: LoftOptions, from?: Socket) {
    const state = this.prepareLoft(level, points, paint, options)
    if (!state) return
    for (let i = 0; i < state.rows.length; i++) this.loftRow(state, i, options)
    this.finishLoft(level, state, options, from)
  }

  private *loftAtSteps(level: number, points: number[][], paint: THREE.ColorRepresentation | Paint, options: LoftOptions, from?: Socket): Generator<SliceStep, void> {
    const state = this.prepareLoft(level, points, paint, options)
    if (!state) return
    const every = state.coat > 0 ? 8 : 16
    for (let i = 0; i < state.rows.length; i++) {
      if (i > 0 && i % every === 0) {
        const sx = sSide.x, sy = sSide.y, sz = sSide.z
        yield
        this.b = this.builds[level]
        sSide.set(sx, sy, sz)
      }
      this.loftRow(state, i, options)
    }
    this.finishLoft(level, state, options, from)
  }

  /** Join a limb's first ring to the rim of its socket with a strip of skin, round both at once. */
  private graft(socket: Socket, ring: number, count: number, wraps: number, grain: number) {
    const b = this.b, rim = b.rims.get(socket)
    if (!rim) throw new Error(`${this.name} has no open socket for this limb: give it to an earlier loft of the same part`)
    b.rims.delete(socket)
    const { along, across } = facing(socket), p = new V(), middle = new V()
    const at = (i: number) => p.fromArray(b.positions, i * 3)
    for (let k = 0; k < count; k++) middle.addScaledVector(at(ring + k), 1 / count)
    // Both loops run the same way round. Start the rim beside the ring's own seam, then measure each round from there.
    const angle = (i: number, from: THREE.Vector3) => { at(i).sub(from); return Math.atan2(p.dot(across), p.dot(along)) }
    const near = (a: number) => Math.atan2(Math.sin(a), Math.cos(a)), start = angle(ring, middle)
    let begin = 0
    for (let j = 1; j < rim.length; j++) if (Math.abs(near(angle(rim[j], socket.at) - start)) < Math.abs(near(angle(rim[begin], socket.at) - start))) begin = j
    const unroll = (loop: number[], from: THREE.Vector3) => {
      let turn = near(angle(loop[0], from) - start), last = angle(loop[0], from)
      return loop.map(i => { const now = angle(i, from); turn += near(now - last); last = now; return turn })
    }
    const loop = [...rim.slice(begin), ...rim.slice(0, begin + 1)]
    const rimTurn = unroll(loop, socket.at), ringTurn = Array.from({ length: count + 1 }, (_, k) => tau * k / count)
    // The rim's points again, for the limb: the same place, colour, bones and normal, and the limb's own run of hair,
    // which starts at its first ring and here goes back from it by the skin between the two.
    const edge = b.positions.length / 3, seat = new V(), beside = new V()
    const gap = (i: number, turn: number) => {
      const t = Math.min(count - 1e-6, Math.max(0, turn / tau * count)), k = Math.floor(t)
      seat.copy(at(ring + k)); beside.copy(at(ring + k + 1))
      return at(i).distanceTo(seat.lerp(beside, t - k))
    }
    loop.forEach((i, j) => {
      at(i)
      b.positions.push(p.x, p.y, p.z)
      b.colors.push(b.colors[i * 3], b.colors[i * 3 + 1], b.colors[i * 3 + 2])
      b.uv.push(-gap(i, rimTurn[j]) * grain * 3, rimTurn[j] / tau * wraps)
      if (this.hold) for (let k = 0; k < 4; k++) { b.slots.push(b.slots[i * 4 + k]); b.weights.push(b.weights[i * 4 + k]) }
      b.welds.push([i, edge + j])
    })
    for (let j = 0, k = 0; j < loop.length - 1 || k < count;) {
      if (k === count || (j < loop.length - 1 && rimTurn[j + 1] <= ringTurn[k + 1])) { b.indices.push(edge + j, edge + j + 1, ring + k); j++ }
      else { b.indices.push(edge + j, ring + k + 1, ring + k); k++ }
    }
  }

  oval(at: number[], radii: number[], shade: THREE.ColorRepresentation, tilt = 0, detail = 10, near: LoftOptions['near'] = false) {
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
  private shag(centers: THREE.Vector3[], rows: number[][], shadeAt: Paint, length: number, density: number, axis: LoftOptions['axis'], direction: number, grain: number, width: number, fixedUp: LoftOptions['fixedUp']) {
    const n = new V(), flow = new V(), across = new V(), root = new V(), p = new V(), shade = new THREE.Color()
    if (axis) sSide.set(axis[0], axis[1], axis[2]); else sSide.set(0, 0, 1)
    for (let i = 1; i < rows.length - 1; i++) {
      const center = centers[i], prev = centers[i - 1], next = centers[i + 1]
      sTangent.subVectors(next, prev).normalize()
      if (Math.abs(sSide.dot(sTangent)) > .995) sSide.set(0, 1, 0)
      stand(fixedUp)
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
    // A limb too small for this level left its socket open.
    for (const rim of build.rims.values()) for (let j = 1; j < rim.length - 1; j++) build.indices.push(rim[0], rim[j], rim[j + 1])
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
    for (const [left, right, center] of build.seams) {
      // The shader expands along the normal. Faces beside a cap or a
      // sharp bend can pull an averaged normal along the shaft instead.
      if (center) {
        for (let i = left; i <= right; i++) {
          sNormA.fromBufferAttribute(geometry.attributes.position, i).sub(center).normalize()
          normals.setXYZ(i, sNormA.x, sNormA.y, sNormA.z)
        }
        continue
      }
      sNormA.fromBufferAttribute(normals, left).add(sNormB.fromBufferAttribute(normals, right)).normalize()
      normals.setXYZ(left, sNormA.x, sNormA.y, sNormA.z)
      normals.setXYZ(right, sNormA.x, sNormA.y, sNormA.z)
    }
    // Points of a rim are met by both skins, and a rim that closes on itself meets one of them twice.
    const joined = new Map<number, number[]>()
    for (const [body, limb] of build.welds) joined.set(body, [...(joined.get(body) ?? [body]), limb])
    for (const group of joined.values()) {
      sNormA.set(0, 0, 0)
      for (const i of group) sNormA.add(sNormB.fromBufferAttribute(normals, i))
      sNormA.normalize()
      for (const i of group) normals.setXYZ(i, sNormA.x, sNormA.y, sNormA.z)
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
  finish(animated = false, groom?: Groom): THREE.Object3D {
    return drain(this.finishSteps(animated, groom))
  }

  /** `finish`, one level of detail at a time (#866). */
  *finishSteps(animated = false, groom?: Groom): Generator<SliceStep, THREE.Object3D> {
    const finishLevel = function* (this: void, geometry: (build: Build) => THREE.BufferGeometry, build: Build, level: number): Generator<SliceStep, THREE.BufferGeometry> {
      const surface = geometry(build)
      // A comb follows the finished normals, including the welded seam of each loft.
      const more = groom?.(surface, level)
      if (more) yield* more
      return trim(surface)
    }
    const shape = (build: Build) => this.geometry(build)
    const everyLevel = function* (builds: readonly Build[]): Generator<SliceStep, (THREE.BufferGeometry | undefined)[]> {
      const made: (THREE.BufferGeometry | undefined)[] = []
      for (const [level, build] of builds.entries()) {
        if (level) yield
        made.push(build.indices.length ? yield* finishLevel(shape, build, level) : undefined)
      }
      return made
    }
    if (this.batch && this.hold) {
      const { root } = this.hold
      this.batch.add(this.parent, this.glossy, yield* everyLevel(this.builds),
        { root, frame: this.rest!, bones: this.bones, rests: this.bones.map(bone => restOf(bone, root)) })
      return this.parent
    }
    if (this.batch) {
      const anchor = new THREE.Object3D()
      anchor.name = this.name
      this.parent.add(anchor)
      this.batch.add(anchor, this.glossy, yield* everyLevel(this.builds))
      return anchor
    }
    const mesh = new THREE.Mesh(yield* finishLevel(shape, this.builds[0], 0), this.material)
    mesh.name = this.name
    mesh.castShadow = mesh.receiveShadow = !this.mobile
    if (!animated) freezeMatrix(mesh)
    this.parent.add(mesh)
    return mesh
  }
}

/** Leave out the points that no face uses: the skin a socket took away. Bones would move them in every frame, and nobody sees them. */
function trim(geometry: THREE.BufferGeometry) {
  const faces = geometry.index!.array, count = geometry.attributes.position.count, to = new Int32Array(count).fill(-1)
  let kept = 0
  for (let i = 0; i < faces.length; i++) to[faces[i]] = 0
  for (let i = 0; i < count; i++) if (!to[i]) to[i] = kept++
  if (kept === count) return geometry
  // The points left out lie together, so what stays moves in a few long runs.
  const runs: number[] = []
  for (let i = 0; i < count; i++) if (to[i] >= 0) {
    const first = i
    while (i < count && to[i] >= 0) i++
    runs.push(first, i)
  }
  for (const [name, { array, itemSize }] of Object.entries(geometry.attributes)) {
    let end = 0
    for (let r = 0; r < runs.length; r += 2) {
      array.copyWithin(end * itemSize, runs[r] * itemSize, runs[r + 1] * itemSize)
      end += runs[r + 1] - runs[r]
    }
    geometry.setAttribute(name, new THREE.BufferAttribute(array.slice(0, kept * itemSize), itemSize))
  }
  for (let i = 0; i < faces.length; i++) faces[i] = to[faces[i]]
  return geometry
}

class Build {
  readonly positions: number[] = []
  readonly colors: number[] = []
  readonly uv: number[] = []
  readonly indices: number[] = []
  readonly seams: [number, number, THREE.Vector3?][] = []
  readonly fringe: [number, THREE.Vector3][] = []
  /** Four bones a vertex and their weights, for a part with a hold. */
  readonly slots: number[] = []
  readonly weights: number[] = []
  /** Openings still waiting for a limb: the points round each, in the order a face over it would have. */
  readonly rims = new Map<Socket, number[]>()
  /** A body's point and the limb's copy of it. */
  readonly welds: [number, number][] = []

  /** Lay a loft's four sided faces, `count` to a ring, all but those inside a socket. */
  open(faces: readonly number[][], sockets: readonly Socket[], count: number) {
    const p = new V(), rel = new V(), first = faces[0][0]
    const middle = (face: readonly number[]) => {
      p.set(0, 0, 0)
      for (const i of face) p.addScaledVector(rel.fromArray(this.positions, i * 3), .25)
      return p
    }
    // The first and last points of a ring are one place.
    const id = (i: number) => (i - first) % (count + 1) === count ? i - count : i
    const taken = new Set<readonly number[]>()
    for (const socket of sockets) {
      const { way, along, across } = facing(socket)
      const off = (face: readonly number[]) => {
        rel.subVectors(middle(face), socket.at)
        // Only this side of the body: the skin beyond the other flank lies in the same ellipse.
        return rel.dot(way) < -Math.max(socket.along, socket.across) ? Infinity : Math.hypot(rel.dot(along) / socket.along, rel.dot(across) / socket.across)
      }
      const free = faces.filter(face => !taken.has(face)), nearest = free.reduce((a, b) => off(b) < off(a) ? b : a)
      let inside = free.filter(face => off(face) < 1), rim = around(inside, id)
      // Too coarse a level for the ellipse: one face, the nearest, is always a clean opening.
      if (!rim) rim = around(inside = [nearest], id)!
      for (const face of inside) taken.add(face)
      this.rims.set(socket, rim)
    }
    for (const face of faces) if (!taken.has(face)) this.indices.push(face[0], face[1], face[2], face[0], face[2], face[3])
  }
}

/** A section's height and width directions, from the line's way through it and the width before it. */
function stand(fixedUp?: LoftOptions['fixedUp']) {
  if (fixedUp) {
    sUp.fromArray(fixedUp).normalize()
    // Where the line runs straight up, the width before it still stands.
    if (Math.abs(sUp.dot(sTangent)) > .995) sSide.addScaledVector(sUp, -sSide.dot(sUp)).normalize()
    else sSide.crossVectors(sTangent, sUp).normalize()
    return
  }
  sUp.crossVectors(sSide, sTangent).normalize()
  sSide.crossVectors(sTangent, sUp).normalize()
}

/** A socket's own directions: the way out, along the body, and across it, right handed. */
function facing({ way: out }: Socket) {
  const way = out.clone().normalize(), along = new V(1, 0, 0).addScaledVector(way, -way.x)
  if (along.lengthSq() < 1e-4) along.set(0, 1, 0).addScaledVector(way, -way.y)
  along.normalize()
  return { way, along, across: new V().crossVectors(way, along) }
}

/** The points round a patch of faces, in the faces' own order, or nothing when it is not one patch without a hole. */
function around(faces: readonly (readonly number[])[], id: (i: number) => number): number[] | undefined {
  const edges = new Map<string, [number, number]>()
  for (const face of faces) face.forEach((a, k) => { const b = face[(k + 1) % face.length]; if (id(a) !== id(b)) edges.set(`${id(a)} ${id(b)}`, [a, b]) })
  const next = new Map<number, number>()
  for (const [a, b] of edges.values()) if (!edges.has(`${id(b)} ${id(a)}`)) {
    if (next.has(id(a))) return
    next.set(id(a), b)
  }
  if (!next.size) return
  const rim: number[] = [], start = next.keys().next().value!
  for (let at = start; ;) {
    const to = next.get(at)!
    rim.push(to)
    at = id(to)
    if (at === start) break
  }
  return rim.length === next.size ? rim : undefined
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
