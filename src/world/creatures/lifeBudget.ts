/**
 * One shared life budget for a world (issue #886).
 *
 * Every family of animals used to decide alone how finely to draw each of its animals. A view that
 * held several families paid for all of them together and nothing weighed one against another.
 * Here each animal files what its family would like (`ask`: how far off it is and which of its
 * three discrete levels the family chose), and once every family has reported, `resolve` hands the
 * levels out so the nearest and most visible animals keep theirs, whatever family they belong to.
 *
 * What it may and may not do:
 *   - It only chooses among levels that are already built and warmed, or hides an animal. It never
 *     builds anything and never gives a level better than the family asked for.
 *   - While everyone's asks fit the budget, everyone gets exactly what they asked.
 *   - Over budget, it steps the least visible animals down first: one level each from the far end
 *     inwards, again if that was not enough, and only then hides from the far end.
 *   - The ring is drawn round every hull this screen simulates as well as round the camera.
 *   - (The ring's edge holds too: once protected, an animal stays so until a quarter further out.)
 *   - An animal inside the protected ring (`life.keepNear` body radii, `life.keepNearMetres`) and
 *     the single nearest animal are never touched. If those alone cost more than the budget, the
 *     budget is exceeded by exactly them: a player parked beside a herd never sees it degrade.
 *
 * No flip-flop: each frame the levels are worked out twice, once against the budget and once
 * against a tighter one (`life.budgetSlack`). An animal is stepped down when the full budget
 * demands it and stepped back up only when even the tight one would allow it; in between it keeps
 * the level it had. Two animals trading places across the line therefore move nothing.
 *
 * Priority is apparent size, distance over body radius, so a bear at forty metres outranks a
 * chipmunk at forty metres. An animal outside the camera's view ranks below every animal in it.
 * Whether an animal is under the water seen from above is not weighed: the budget does not know
 * the water's height, and the family's own ask already covers it.
 *
 * `resolve` is a function of this frame's asks, each animal's last grant, the camera and the
 * preset totals. It allocates nothing: animals are dropped into buckets by priority (a counting
 * pass, then a few swaps inside each bucket to make the order exact) and every array is sized when an animal is enrolled, at build time.
 */
import * as THREE from 'three/webgpu'
import {
  lifeBudgetDraws, lifeBudgetOn, lifeBudgetSlack, lifeBudgetTriangles, lifeKeepNear, lifeKeepNearMetres,
} from '../../../shared/faunaParams'

/** The level a hidden animal is given: one past the far level. */
export const LIFE_HIDDEN = 3
const BUCKETS = 48
const OFFSCREEN = BUCKETS - 1
/** How much further out (squared distance) an animal already protected stays protected: a quarter further. */
const KEEP_HOLD = 1.25 * 1.25
/** Added to the priority of an animal outside the camera's view, so it ranks after every animal in it. */
const OUT_OF_VIEW = 1e9

export interface LifeBudgetLimits {
  triangles: number
  draws: number
  /** Share of the budget the asks must fit inside before detail is given back, 0..1. */
  slack: number
  /** Untouched within this many body radii. */
  keepNear: number
  /** Untouched within this many metres. */
  keepNearMetres: number
}

/** What the last `resolve` did, for tools and tests. One object, rewritten each frame. */
export interface LifeBudgetStats {
  /** Animals that asked. */
  animals: number
  /** What the families asked for in total. */
  askedTriangles: number
  askedDraws: number
  /** What was granted. */
  triangles: number
  draws: number
  /** Animals drawn at a plainer level than asked, and animals hidden. */
  stepped: number
  hidden: number
  /** What the protected animals alone cost at their asks. */
  protectedTriangles: number
  protectedDraws: number
}

/** A hull the ring is drawn round: its place, and its radius in metres (2 when not given). */
export interface LifeHull { x: number; y: number; z: number; radius?: number }

export class LifeBudget {
  private size = 0
  /** Per animal, four slots: this frame's cost at near, middle, far, and hidden (always 0), shadow passes included. */
  private tri = new Float64Array(0)
  private drw = new Float64Array(0)
  /** The same four slots as enrolled: the cost in the view, and the cost of one shadow pass. */
  private viewTri = new Float64Array(0)
  private viewDrw = new Float64Array(0)
  private shadeTri = new Float64Array(0)
  private shadeDrw = new Float64Array(0)
  /**
   * How many times a shadow caster is drawn again each frame: the sun's cascades. No animal is
   * culled by the view, so each casting mesh costs one more draw per cascade (measured on the sea
   * family, 23 December 2026: 14 draws at night, 45 in daylight for the same animals). The cast
   * sets this from the shadow level; it is the most the frame can cost, since the sun's shadows
   * rest at night.
   */
  shadowPasses = 0
  /** Where the camera is, in the world: what distance is measured from. The cast sets it before the families update. */
  eye?: THREE.Vector3
  /**
   * Every hull this screen simulates (the player's, the bots'), set by the cast each frame. The
   * protected ring is drawn round each of them as well as round the camera: an animal the budget
   * hides raises no force field, so no hull may come within reach of a hidden one. The camera is
   * not always with the vehicle (the stationary and roam cameras, a long orbit), and bots never are.
   */
  hulls?: readonly LifeHull[]
  /** The world's size where it wraps, so a hull across the map's edge is measured the short way; 0 for none. */
  wrap = 0
  private radius = new Float32Array(0)
  private dist2 = new Float64Array(0)
  private want = new Uint8Array(0)
  private grant = new Uint8Array(0)
  private loose = new Uint8Array(0)
  private tight = new Uint8Array(0)
  private kept = new Uint8Array(0)
  private px = new Float64Array(0)
  private py = new Float64Array(0)
  private pz = new Float64Array(0)
  /** The frame an animal last asked in, and the frame its grant belongs to. */
  private askedIn = new Int32Array(0)
  private grantedIn = new Int32Array(0)
  private asked = new Uint32Array(0)
  private sorted = new Uint32Array(0)
  private bucket = new Uint8Array(0)
  /** Priority this frame: distance over body radius, smaller first; out of view ranks after everything in view. */
  private key = new Float64Array(0)
  private readonly counts = new Uint32Array(BUCKETS + 1)
  private count = 0
  private frame = 1
  private nearest = -1
  private readonly appliers: (() => void)[] = []
  private readonly frustum = new THREE.Frustum()
  private readonly viewProjection = new THREE.Matrix4()
  private readonly inverse = new THREE.Matrix4()
  private readonly sphere = new THREE.Sphere()
  private readonly limits: LifeBudgetLimits = { triangles: 0, draws: 0, slack: 1, keepNear: 0, keepNearMetres: 0 }
  private tris = 0
  private draws = 0
  readonly stats: LifeBudgetStats = {
    animals: 0, askedTriangles: 0, askedDraws: 0, triangles: 0, draws: 0, stepped: 0, hidden: 0,
    protectedTriangles: 0, protectedDraws: 0,
  }

  /** True while the registry setting is on. Off, nobody files an ask and every family decides alone. */
  get active(): boolean { return lifeBudgetOn.value === true }

  /**
   * Enrol one animal, at build time. `triangles` and `draws` are its cost in the view at the near,
   * middle and far levels; `shadowTriangles` and `shadowDraws` are what each level costs again in
   * one shadow pass (zero where it casts none); `radius` is its body radius in metres. Returns the
   * id to ask with.
   */
  enrol(
    triangles: ArrayLike<number>, draws: ArrayLike<number>, radius: number,
    shadowTriangles?: ArrayLike<number>, shadowDraws?: ArrayLike<number>,
  ): number {
    const id = this.size++
    if (id >= this.want.length) this.grow(Math.max(64, this.want.length * 2))
    const cost = (v: number | undefined) => v !== undefined && v > 0 && Number.isFinite(v) ? v : 0
    for (let level = 0; level < 3; level++) {
      this.viewTri[id * 4 + level] = cost(triangles[level])
      this.viewDrw[id * 4 + level] = cost(draws[level])
      this.shadeTri[id * 4 + level] = cost(shadowTriangles?.[level])
      this.shadeDrw[id * 4 + level] = cost(shadowDraws?.[level])
    }
    this.radius[id] = radius > 0.05 && Number.isFinite(radius) ? Math.min(radius, 40) : 0.5
    return id
  }

  private grow(capacity: number): void {
    const f64 = (old: Float64Array, per = 1) => { const next = new Float64Array(capacity * per); next.set(old); return next }
    const u8 = (old: Uint8Array) => { const next = new Uint8Array(capacity); next.set(old); return next }
    const i32 = (old: Int32Array) => { const next = new Int32Array(capacity); next.set(old); return next }
    this.tri = f64(this.tri, 4); this.drw = f64(this.drw, 4)
    this.viewTri = f64(this.viewTri, 4); this.viewDrw = f64(this.viewDrw, 4)
    this.shadeTri = f64(this.shadeTri, 4); this.shadeDrw = f64(this.shadeDrw, 4)
    this.dist2 = f64(this.dist2); this.key = f64(this.key); this.px = f64(this.px); this.py = f64(this.py); this.pz = f64(this.pz)
    const radius = new Float32Array(capacity); radius.set(this.radius); this.radius = radius
    this.want = u8(this.want); this.grant = u8(this.grant); this.loose = u8(this.loose); this.tight = u8(this.tight)
    this.kept = u8(this.kept); this.bucket = u8(this.bucket)
    this.askedIn = i32(this.askedIn); this.grantedIn = i32(this.grantedIn)
    const asked = new Uint32Array(capacity); asked.set(this.asked); this.asked = asked
    this.sorted = new Uint32Array(capacity)
  }

  /**
   * One animal's ask for this frame: where it is, how far from the camera (squared metres) and the
   * level its family chose (0 near, 1 middle, 2 far). An animal that is not shown does not ask.
   */
  ask(id: number, x: number, y: number, z: number, distance2: number, level: number): void {
    if (!(id >= 0 && id < this.size)) return
    if (this.askedIn[id] !== this.frame) { this.askedIn[id] = this.frame; this.asked[this.count++] = id }
    const d2 = distance2 >= 0 && Number.isFinite(distance2) ? distance2 : Infinity
    this.dist2[id] = d2
    this.px[id] = x; this.py[id] = y; this.pz[id] = z
    this.want[id] = level >= 2 ? 2 : level >= 1 ? 1 : 0
  }

  /**
   * The level an animal was given by the last `resolve` (0, 1, 2, or `LIFE_HIDDEN`), or -1 when it
   * did not ask in that frame. A system that draws before the cast resolves reads last frame's here.
   */
  granted(id: number): number {
    return id >= 0 && id < this.size && this.grantedIn[id] === this.frame - 1 ? this.grant[id] : -1
  }

  /** A batch registers how it applies its grants; called at the end of every `resolve`. */
  onResolve(apply: () => void): () => void {
    this.appliers.push(apply)
    return () => { const at = this.appliers.indexOf(apply); if (at >= 0) this.appliers.splice(at, 1) }
  }

  /** The preset's totals and the hold band, from the registry. */
  private readLimits(): LifeBudgetLimits {
    const l = this.limits
    l.triangles = lifeBudgetTriangles.value
    l.draws = lifeBudgetDraws.value
    l.slack = lifeBudgetSlack.value
    l.keepNear = lifeKeepNear.value
    l.keepNearMetres = lifeKeepNearMetres.value
    return l
  }

  /** True when the animal is within the ring (squared metres) of any hull's surface. */
  private byHull(id: number, ring2: number): boolean {
    const hulls = this.hulls
    if (!hulls || !(ring2 > 0)) return false
    const x = this.px[id], y = this.py[id], z = this.pz[id], wrap = this.wrap > 0 ? this.wrap : 0
    for (let i = 0; i < hulls.length; i++) {
      const hull = hulls[i]
      let dx = hull.x - x, dz = hull.z - z
      if (wrap) { dx -= Math.round(dx / wrap) * wrap; dz -= Math.round(dz / wrap) * wrap }
      const dy = hull.y - y, centre = Math.sqrt(dx * dx + dy * dy + dz * dz)
      const gap = Math.max(0, centre - (hull.radius !== undefined && hull.radius > 0 ? hull.radius : 2))
      if (gap * gap < ring2) return true
    }
    return false
  }

  /** Every animal at its ask, then stepped down from the far end until the totals fit. */
  private allocate(out: Uint8Array, maxTriangles: number, maxDraws: number): void {
    const { sorted, want, tri, drw, kept } = this
    const n = this.count
    let tris = 0, draws = 0
    for (let j = 0; j < n; j++) {
      const id = sorted[j], level = out[id] = want[id]
      tris += tri[id * 4 + level]; draws += drw[id * 4 + level]
    }
    // Two passes that step one level, then one that hides.
    for (let pass = 0; pass < 3 && (tris > maxTriangles || draws > maxDraws); pass++) {
      for (let j = n - 1; j >= 0; j--) {
        const id = sorted[j], level = out[id]
        if (kept[id] || level >= (pass < 2 ? 2 : LIFE_HIDDEN)) continue
        const next = pass < 2 ? level + 1 : LIFE_HIDDEN
        tris += tri[id * 4 + next] - tri[id * 4 + level]
        draws += drw[id * 4 + next] - drw[id * 4 + level]
        out[id] = next
        if (tris <= maxTriangles && draws <= maxDraws) break
      }
    }
    this.tris = tris; this.draws = draws
  }

  /**
   * Hand out this frame's levels. Call once per frame after every family has asked and before the
   * frame is drawn. `limits` is for tests; in play the registry's values are read.
   */
  resolve(camera?: THREE.Camera, limits: LifeBudgetLimits = this.readLimits()): LifeBudgetStats {
    const { asked, sorted, bucket, counts, dist2, radius, kept, want, loose, tight, grant, grantedIn, stats } = this
    const n = this.count, frame = this.frame
    const keepNear = limits.keepNear > 0 ? limits.keepNear : 0
    const keepMetres2 = limits.keepNearMetres > 0 ? limits.keepNearMetres * limits.keepNearMetres : 0
    let frustum: THREE.Frustum | undefined
    if (camera && n) {
      camera.updateMatrixWorld()
      this.inverse.copy(camera.matrixWorld).invert()
      this.viewProjection.multiplyMatrices(camera.projectionMatrix, this.inverse)
      const e = this.viewProjection.elements
      let finite = true
      for (let i = 0; i < 16; i++) if (!Number.isFinite(e[i])) finite = false
      if (finite) frustum = this.frustum.setFromProjectionMatrix(this.viewProjection)
    }
    // The nearest animal, and each animal's bucket by apparent size.
    let nearest = -1, nearestD2 = Infinity
    for (let j = 0; j < n; j++) { const id = asked[j]; if (dist2[id] < nearestD2) { nearestD2 = dist2[id]; nearest = id } }
    this.nearest = nearest
    counts.fill(0)
    let protectedTriangles = 0, protectedDraws = 0
    const passes = this.shadowPasses > 0 && Number.isFinite(this.shadowPasses) ? this.shadowPasses : 0
    for (let j = 0; j < n; j++) {
      const id = asked[j], d2 = dist2[id], r = radius[id]
      for (let k = id * 4, end = k + 3; k < end; k++) {
        this.tri[k] = this.viewTri[k] + passes * this.shadeTri[k]
        this.drw[k] = this.viewDrw[k] + passes * this.shadeDrw[k]
      }
      // The ring has an edge of its own to hold: an animal protected on the frame before stays
      // protected until it is a quarter further out (or a quarter further than the nearest), so
      // one standing on the line is not handed its level and stripped of it on alternate frames.
      const reach = grantedIn[id] === frame - 1 && kept[id] ? KEEP_HOLD : 1
      const ring2 = Math.max(keepMetres2, keepNear * keepNear * r * r) * reach
      const near = id === nearest || d2 < ring2 || (reach > 1 && d2 < nearestD2 * reach) || this.byHull(id, ring2)
      kept[id] = near ? 1 : 0
      if (near) { protectedTriangles += this.tri[id * 4 + want[id]]; protectedDraws += this.drw[id * 4 + want[id]] }
      let b = OFFSCREEN - 1, k = OUT_OF_VIEW - 1
      if (d2 < Infinity) {
        k = Math.min(OUT_OF_VIEW - 1, Math.sqrt(d2) / r)
        b = Math.min(OFFSCREEN - 1, Math.floor(Math.log2(1 + k) * 3))
      }
      // Twice the body radius: an animal at the screen's edge still casts a shadow into it.
      if (frustum && !near) {
        this.sphere.center.set(this.px[id], this.py[id], this.pz[id])
        this.sphere.radius = r * 2
        if (Number.isFinite(this.px[id] + this.py[id] + this.pz[id]) && !frustum.intersectsSphere(this.sphere)) { b = OFFSCREEN; k += OUT_OF_VIEW }
      }
      bucket[id] = b
      this.key[id] = k
      counts[b + 1]++
    }
    for (let b = 0; b < BUCKETS; b++) counts[b + 1] += counts[b]
    for (let j = 0; j < n; j++) { const id = asked[j]; sorted[counts[bucket[id]]++] = id }
    // The buckets put every animal within a few places of its own; this finishes the order exactly.
    // It has to be exact: an animal crossing a bucket's edge would otherwise jump past the whole
    // bucket in one frame, further than the hold band, and flip levels with it.
    const key = this.key
    for (let j = 1; j < n; j++) {
      const id = sorted[j], k = key[id]
      let at = j - 1
      while (at >= 0 && key[sorted[at]] > k) { sorted[at + 1] = sorted[at]; at-- }
      sorted[at + 1] = id
    }

    const slack = limits.slack > 0 && limits.slack <= 1 ? limits.slack : 1
    this.allocate(tight, limits.triangles * slack, limits.draws * slack)
    this.allocate(loose, limits.triangles, limits.draws)
    let triangles = 0, draws = 0, askedTriangles = 0, askedDraws = 0, stepped = 0, hidden = 0
    for (let j = 0; j < n; j++) {
      const id = sorted[j]
      // Down when the budget demands it, up only when the tighter one allows it, else as it was.
      let level = loose[id]
      if (grantedIn[id] === frame - 1) {
        const was = grant[id]
        level = was < loose[id] ? loose[id] : was > tight[id] ? tight[id] : was
      }
      grant[id] = level
      grantedIn[id] = frame
      triangles += this.tri[id * 4 + level]; draws += this.drw[id * 4 + level]
      askedTriangles += this.tri[id * 4 + want[id]]; askedDraws += this.drw[id * 4 + want[id]]
      if (level === LIFE_HIDDEN) hidden++
      else if (level > want[id]) stepped++
    }
    stats.animals = n
    stats.askedTriangles = askedTriangles; stats.askedDraws = askedDraws
    stats.triangles = triangles; stats.draws = draws
    stats.stepped = stepped; stats.hidden = hidden
    stats.protectedTriangles = protectedTriangles; stats.protectedDraws = protectedDraws
    this.count = 0
    this.frame = frame + 1
    for (let i = 0; i < this.appliers.length; i++) this.appliers[i]()
    return stats
  }
}

/**
 * The budget of the world being mounted or played. `createCast` sets it before it builds the
 * families, so a `FaunaBatch` made inside any family's `create` enrols itself with no change to
 * the family, and clears it when the cast is disposed. Every family builds its batches inside
 * `create`, synchronously (checked 23 December 2026: no family defers one).
 */
let current: LifeBudget | undefined
export function setWorldLifeBudget(budget: LifeBudget | undefined): void { current = budget }
export function worldLifeBudget(): LifeBudget | undefined { return current }
/** The world's budget while the setting is on: what a system outside the cast asks through. */
export function activeLifeBudget(): LifeBudget | undefined { return current?.active ? current : undefined }
