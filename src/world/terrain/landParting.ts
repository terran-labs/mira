/**
 * Wide, low land foliage parts round a hull (issue 710, slice 3): giant ferns' fronds and the Mire
 * rosettes' leaves.
 *
 * A fern rosette metres across or a succulent rosette's ring of long leaves cannot clear a hull by
 * bending as one stalk (plantChain.ts): its leaves reach under and into the bodywork from every
 * side. So their vertex stages push any leaf vertex that a hull's footprint covers, within the hull's
 * height band, out past the hull's edge, the way grass is laid over. The push is along the line from
 * the hull's nearest edge to the plant's root: a plant beside a hull is parted sideways, one ahead of
 * its nose forward. It depends on the vertex's place alone and grows smoothly from nothing at the
 * hull's edge, so leaves stay whole and none crosses the hull. A leaf long enough to cross the
 * whole hull is not pulled back from beyond its far side, and stretches at that face.
 *
 * Uniforms only (slice 1 review: no further read of the instance matrix, no vertex input): up to 8
 * oriented hull boxes near the camera, and up to 48 plants near a hull with their roots, keyed by their
 * mesh's patch and instance. A plant changing its level of detail may be in two meshes and take two
 * slots. A plant without a slot is drawn as placed.
 *
 * A grove's large ferns (#1044, #1334) take the third mode, 'lean': a metre tall, they tore into
 * ribbons when only the vertices a hull covered were pressed down, so each leans or lies down as
 * one plant. Each active fern keeps persistent smoothed lean/lay state keyed by its stable plant ID
 * (fernLean.ts), and `syncLandPartPlants` refreshes the instance-slot uniform arrays right after
 * `GroveFerns.update()` repacks its meshes so GPU `instanceIndex` keys never drift out of sync.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, Loop, abs, atan, clamp, cos, float, instanceIndex, length, max, min, modelPosition, positionLocal, positionPrevious, renderGroup, sign, sin, smoothstep, uniform, uniformArray, vec2, vec3, vec4 } from 'three/tsl'
import type RAPIER from '@dimforge/rapier3d-compat'
import { nearestImage } from '../../../shared/wrap'
import { defineParam } from '../../../shared/params'
import { hullOf } from './seaShaft'
import {
  FERN_LEAN,
  combinePlantLeans,
  isFernLeanActive,
  newFernLeanState,
  standing,
  stepFernLean,
  type FernLeanState,
  type LeanHull,
} from './fernLean'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Clearance outside the hull and tyres. Zero disables parting. */
export const landPartGap = defineParam({
  id: 'world.landPartGap', label: 'Ferns and rosettes: room kept round a hull (metres)', group: 'World', scope: 'client',
  default: 0.05, min: 0, max: 1.5, step: 0.05,
})

export const LAND_HULLS = 8
export const LAND_PART_PLANTS = 48
/** (x, y, z world metres, half height; -1 when free). */
const hullA = Array.from({ length: LAND_HULLS }, () => new THREE.Vector4(0, 0, 0, -1))
/** (heading x, heading z, half length, half width). */
const hullB = Array.from({ length: LAND_HULLS }, () => new THREE.Vector4(0, 1, 0, 0))
/** Horizontal velocity (m/s) per hull for travel-aligned fern laying. */
const hullVel = Array.from({ length: LAND_HULLS }, () => ({ vx: 0, vz: 0 }))
/** Scratch LeanHull objects passed to `combinePlantLeans` without per-frame allocation. */
const hullScratch: LeanHull[] = Array.from({ length: LAND_HULLS }, () => ({
  x: 0, y: 0, z: 0, halfHeight: 0, fx: 0, fz: 1, halfLength: 0, halfWidth: 0, vx: 0, vz: 0,
}))
/** (root x, root z world metres, key, root y); key -1 when free. */
const plants = Array.from({ length: LAND_PART_PLANTS }, () => new THREE.Vector4(0, 0, -1, 0))
/**
 * What the plant in the same slot does as a whole, for 'lean' (fernLean.ts): the level direction away
 * from the hull, as long as its lean in radians, then the lay direction, as long as the share of
 * its angle from that direction that it gives up lying down. All zero standing as placed.
 */
const plantsLean = Array.from({ length: LAND_PART_PLANTS }, () => new THREE.Vector4(0, 0, 0, 0))
const hullAU = (uniformArray(hullA, 'vec4') as N).setGroup(renderGroup)
const hullBU = (uniformArray(hullB, 'vec4') as N).setGroup(renderGroup)
const plantsU = (uniformArray(plants, 'vec4') as N).setGroup(renderGroup)
const plantsLeanU = (uniformArray(plantsLean, 'vec4') as N).setGroup(renderGroup)
const gapU = uniform(landPartGap.value).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, landPartGap.value))
let hullCount = 0
let lastWorldSize = 0
let activePlantCount = 0

/** One plant: its root (world metres) and its key (single mesh) or keys (multi-LOD meshes, -1 when absent). */
export interface PartingPlant {
  x: number; y: number; z: number; reach: number
  key?: number
  keys?: number[]
  /** Stable per-plant ID shared across LOD meshes (e.g. near/mid GroveFerns) for persistent smoothed 'lean'. */
  id?: number
  /** True for plants using 'lean' mode (persistent smoothed bend/lay + skipping upright plants). */
  lean?: boolean
}
const sources = new Set<() => readonly PartingPlant[]>()
let nextPatch = 0
/** A number for one mesh's instances. Up to 4096 instances a mesh. */
export const landPartPatch = (): number => nextPatch++
export const landPartKey = (patch: number, slot: number): number => patch * 4096 + slot
/**
 * Let `plants`, drawn by `meshes` (one a level of detail), part: gives each mesh its patch. The
 * returned function says where in a mesh a plant is drawn now (`LodSlots`), -1 when it is not.
 */
export function partInMeshes(meshes: readonly THREE.InstancedMesh[], plants: readonly PartingPlant[]): (level: number, slot: number, place: number) => void {
  const patches = meshes.map(mesh => mesh.userData.partPatch = landPartPatch())
  for (const plant of plants) plant.keys = meshes.map(() => -1)
  return (level, slot, place) => { plants[slot].keys![level] = place < 0 ? -1 : landPartKey(patches[level], place) }
}
/** A system's plants that may part; call the returned function to stop. */
export function addPartingPlants(list: () => readonly PartingPlant[]): () => void {
  sources.add(list)
  return () => sources.delete(list)
}

interface TrackedLean extends FernLeanState { seen: boolean }
const leanStates = new Map<number, TrackedLean>()
const steppedThisTick = new Set<number>()
const STANDING_TARGET = standing()
const leanTarget = standing()
const leanOut = standing()
const turn = { x: 0, y: 0, z: 0, w: 1 }

interface PartCandidate {
  x: number; y: number; z: number; key: number
  lx: number; lz: number; fx: number; fz: number
  priority: number
}
const candidates: PartCandidate[] = []
let candidateCount = 0
function pushCandidate(
  x: number, y: number, z: number, key: number,
  lx: number, lz: number, fx: number, fz: number,
  priority: number,
): void {
  let c = candidates[candidateCount]
  if (!c) {
    c = { x: 0, y: 0, z: 0, key: -1, lx: 0, lz: 0, fx: 0, fz: 0, priority: 0 }
    candidates.push(c)
  }
  c.x = x; c.y = y; c.z = z; c.key = key
  c.lx = lx; c.lz = lz; c.fx = fx; c.fz = fz
  c.priority = priority
  candidateCount++
}

function pushPlantKeys(
  plant: PartingPlant, x: number, y: number, z: number,
  lx: number, lz: number, fx: number, fz: number,
  priority: number,
): void {
  if (plant.keys) {
    for (let k = 0; k < plant.keys.length; k++) {
      const key = plant.keys[k]
      if (key >= 0) pushCandidate(x, y, z, key, lx, lz, fx, fz, priority)
    }
  } else if (plant.key !== undefined && plant.key >= 0) {
    pushCandidate(x, y, z, plant.key, lx, lz, fx, fz, priority)
  }
}

/**
 * Take up the keys of the plants near a hull after a system changes where plants are drawn in its
 * LOD meshes (#1015). Delegates to `syncLandPartPlants` so both multi-LOD keys and smoothed leans stay synced.
 */
export function refreshPartingKeys(): void {
  syncLandPartPlants()
}

/**
 * Refresh the GPU `plants` / `plantsLean` uniform arrays from the current `sources` and active
 * persistent lean states. Called both by `publishLandHulls` and immediately after dynamic instanced
 * systems (`GroveFerns.update`) repack their instance slots, so `instanceIndex` keys never drift
 * out of sync with the published root/lean slots (#1334).
 */
export function syncLandPartPlants(): void {
  candidateCount = 0
  const hasHulls = hullCount > 0
  const hasLean = leanStates.size > 0
  if (!hasHulls && !hasLean) {
    if (activePlantCount > 0) {
      for (let i = 0; i < activePlantCount; i++) plants[i].z = -1
      activePlantCount = 0
    }
    return
  }
  const size = lastWorldSize
  const p0x = hasHulls ? hullA[0].x : 0
  const p0z = hasHulls ? hullA[0].z : 0
  for (const source of sources) {
    const list = source()
    for (let idx = 0; idx < list.length; idx++) {
      const plant = list[idx]
      if (plant.lean && plant.id !== undefined) {
        const state = leanStates.get(plant.id)
        if (!state) continue
        const mag = Math.hypot(state.lx, state.lz)
        const strength = state.lay + mag
        if (strength <= 1e-4) continue
        const dx = hasHulls ? (size > 0 ? nearestImage(plant.x, p0x, size) : plant.x) - p0x : 0
        const dz = hasHulls ? (size > 0 ? nearestImage(plant.z, p0z, size) : plant.z) - p0z : 0
        const d2 = dx * dx + dz * dz
        // Prioritize ferns closest to the player's hull (hull 0) and most strongly bent so nearby
        // ferns are never evicted by distant bots or fading wake ferns.
        const priority = 1000 / (1 + d2) + 8 * strength
        pushPlantKeys(
          plant, plant.x, plant.y, plant.z,
          state.lx, state.lz, state.layDirX * state.lay, state.layDirZ * state.lay,
          priority,
        )
        continue
      }
      if (!hasHulls) continue
      for (let h = 0; h < hullCount; h++) {
        const a = hullA[h], b = hullB[h]
        const x = size > 0 ? nearestImage(plant.x, a.x, size) : plant.x
        const z = size > 0 ? nearestImage(plant.z, a.z, size) : plant.z
        const near = plant.reach + Math.max(b.z, b.w) + 1
        const dx = x - a.x, dz = z - a.z
        if (dx * dx + dz * dz > near * near) continue
        const d0x = (size > 0 ? nearestImage(x, p0x, size) : x) - p0x
        const d0z = (size > 0 ? nearestImage(z, p0z, size) : z) - p0z
        const priority = 1000 / (1 + d0x * d0x + d0z * d0z)
        pushPlantKeys(plant, x, plant.y, z, 0, 0, 0, 0, priority)
        break
      }
    }
  }
  let n = candidateCount
  if (n > LAND_PART_PLANTS) {
    // Keep the highest-priority plants (closest to player / strongest active bend).
    candidates.length = n
    candidates.sort((a, b) => b.priority - a.priority)
    n = LAND_PART_PLANTS
  }
  for (let i = 0; i < n; i++) {
    const c = candidates[i]
    plants[i].set(c.x, c.z, c.key, c.y)
    plantsLean[i].set(c.lx, c.lz, c.fx, c.fz)
  }
  for (let i = n; i < LAND_PART_PLANTS; i++) {
    plants[i].z = -1
    plantsLean[i].set(0, 0, 0, 0)
  }
  activePlantCount = n
}

export interface PartingVehicle {
  body: RAPIER.RigidBody
  standingPlan?(): Readonly<{ nose: number; tail: number; beam: number }>
}

/**
 * Publish the vehicles' hulls (the player's first), advance persistent smoothed fern-lean states
 * by `dt` seconds, and refresh the uniform arrays for this frame. `size` is the world's, for its wrap.
 */
export function publishLandHulls(vehicles: readonly (PartingVehicle | RAPIER.RigidBody)[], size: number, dt = 1 / 60): void {
  hullCount = 0
  lastWorldSize = size
  for (const vehicle of vehicles) {
    if (hullCount >= LAND_HULLS) break
    const b = 'body' in vehicle ? vehicle.body : vehicle
    if (!b.isValid()) continue
    const p = b.translation(), r = b.rotation()
    if (!Number.isFinite(p.x + p.y + p.z)) continue
    const hull = hullOf(b)
    // The nose: the body's -z, turned by its rotation, on the level.
    Object.assign(turn, r)
    const fx = -(2 * (turn.x * turn.z + turn.w * turn.y)), fz = -(1 - 2 * (turn.x * turn.x + turn.y * turn.y))
    const f = Math.hypot(fx, fz)
    const forwardX = f > 1e-4 ? fx / f : 0, forwardZ = f > 1e-4 ? fz / f : 1
    // The longer end of a vehicle must not extend the opposite bumper. Recenter the
    // existing box on the solid hull, tyres and track pods without changing its uniforms.
    const plan = 'body' in vehicle ? vehicle.standingPlan?.() : undefined
    const nose = plan?.nose ?? hull.halfLength, tail = plan?.tail ?? hull.halfLength
    const offset = (nose - tail) / 2
    hullA[hullCount].set(p.x + forwardX * offset, p.y, p.z + forwardZ * offset, hull.halfHeight)
    hullB[hullCount].set(forwardX, forwardZ, (nose + tail) / 2, plan?.beam ?? hull.halfWidth)
    let vx = 0, vz = 0
    try {
      const v = b.linvel()
      if (Number.isFinite(v.x + v.z)) { vx = v.x; vz = v.z }
    } catch { vx = 0; vz = 0 }
    hullVel[hullCount].vx = vx
    hullVel[hullCount].vz = vz
    hullCount++
  }
  for (let i = hullCount; i < LAND_HULLS; i++) hullA[i].w = -1
  const gap = Math.max(0, landPartGap.value)
  for (const state of leanStates.values()) state.seen = false

  // Step persistent smoothed lean/lay state once per unique `lean` plant ID (near + mid LOD share one state).
  steppedThisTick.clear()
  for (const source of sources) {
    const list = source()
    for (let idx = 0; idx < list.length; idx++) {
      const plant = list[idx]
      if (!plant.lean || plant.id === undefined) continue
      if (steppedThisTick.has(plant.id)) continue
      const existing = leanStates.get(plant.id)
      let nearAny = false
      for (let h = 0; h < hullCount; h++) {
        const a = hullA[h], b = hullB[h]
        const hx = size > 0 ? nearestImage(a.x, plant.x, size) : a.x
        const hz = size > 0 ? nearestImage(a.z, plant.z, size) : a.z
        const near = plant.reach + Math.max(b.z, b.w) + gap + 0.5
        const dx = plant.x - hx, dz = plant.z - hz
        if (dx * dx + dz * dz <= near * near) { nearAny = true; break }
      }
      if (!nearAny && !existing) continue
      steppedThisTick.add(plant.id)
      if (nearAny && hullCount > 0) {
        for (let g = 0; g < hullCount; g++) {
          const ga = hullA[g], gb = hullB[g], gv = hullVel[g]
          const lh = hullScratch[g]
          lh.x = size > 0 ? nearestImage(ga.x, plant.x, size) : ga.x
          lh.y = ga.y
          lh.z = size > 0 ? nearestImage(ga.z, plant.z, size) : ga.z
          lh.halfHeight = ga.w
          lh.fx = gb.x; lh.fz = gb.y
          lh.halfLength = gb.z; lh.halfWidth = gb.w
          lh.vx = gv.vx; lh.vz = gv.vz
        }
        combinePlantLeans(hullScratch, hullCount, plant.x, plant.y, plant.z, plant.reach, gap, leanTarget)
      } else {
        leanTarget.x = 0; leanTarget.z = 1; leanTarget.angle = 0; leanTarget.fx = 0; leanTarget.fz = 1; leanTarget.keep = 1
      }
      const wantsState = existing !== undefined || leanTarget.angle > 1e-4 || leanTarget.keep < 0.9999
      if (!wantsState) continue
      let state = existing
      if (!state) {
        state = Object.assign(newFernLeanState(), { seen: true })
        leanStates.set(plant.id, state)
      } else {
        state.seen = true
      }
      stepFernLean(state, leanTarget, dt, leanOut)
      if (!isFernLeanActive(state)) leanStates.delete(plant.id)
    }
  }
  // Continue relaxing any active fern temporarily outside the camera frustum so it finishes rising smoothly.
  for (const [id, state] of leanStates) {
    if (state.seen) continue
    stepFernLean(state, STANDING_TARGET, dt, leanOut)
    if (!isFernLeanActive(state)) leanStates.delete(id)
  }

  syncLandPartPlants()
}

/** Clear persistent smoothed fern-lean states (when disposing a grove fern system on world switch). */
export function clearLandLeanStates(): void {
  leanStates.clear()
  syncLandPartPlants()
}

/** Forget every hull, plant slot, and persistent lean state (a new world). */
export function clearLandHulls(): void {
  for (const v of hullA) v.w = -1
  for (const v of plants) v.z = -1
  for (const v of plantsLean) v.set(0, 0, 0, 0)
  leanStates.clear()
  hullCount = 0
  activePlantCount = 0
}

/**
 * fernLean.ts's comb as nodes: `d` metres from the root, turned toward the level direction `u`.
 */
function comb(d: N, u: N, keep: N, turn: N, least: N): N {
  const a: N = d.xz.dot(u), up: N = max(d.y, 0)
  const r: N = length(vec2(a, up))
  // atan(0, 0) is not defined on every GPU.
  const angle: N = atan(up, r.greaterThan(1e-6).select(a, 1))
  const to: N = max(angle.mul(keep).sub(turn), angle.mul(min(keep, least)))
  const out: N = r.mul(cos(to)).sub(a)
  const y: N = r.mul(sin(to)).add(min(d.y, 0))
  return vec3(d.x.add(u.x.mul(out)), y, d.z.add(u.y.mul(out)))
}

/** For tests: how many hulls are published, and the plants that part round them. */
export const landHullCount = (): number => hullCount
export const partingRows = (): { x: number; y: number; z: number; key: number }[] =>
  plants.filter(v => v.z >= 0).map(v => ({ x: v.x, y: v.w, z: v.y, key: v.z }))
/** For tests: how many plant slots are currently published to the GPU uniforms. */
export const landPartActiveCount = (): number => activePlantCount
/** For tests: read the published (rootX, rootZ, key, rootY) and lean vec4 at uniform slot `i`. */
export const landPartSlotAt = (i: number): { plant: THREE.Vector4; lean: THREE.Vector4 } => ({
  plant: plants[i],
  lean: plantsLean[i],
})

/**
 * The parted position of a leaf vertex of a material whose meshes carry `userData.partPatch`. Pair
 * with `stationaryPositionHistory` as chainSlots.ts's `stationaryHistory`.
 */
export function landPartingPosition(mode: 'part' | 'press' | 'lean' = 'part'): N {
  const patch = (uniform(-1) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.partPatch as number | undefined) ?? -1)
  return Fn((_: unknown[], builder: N) => {
    const p = positionLocal.toVar()
    If(patch.greaterThanEqual(0).and(gapU.greaterThan(0)), () => {
      const key = patch.mul(4096).add(float(instanceIndex)).toVar()
      const root = vec2(0).toVar(), rootY = float(0).toVar(), found = float(0).toVar()
      const lean = vec4(0).toVar()
      Loop(LAND_PART_PLANTS, ({ i }: { i: N }) => {
        const s = plantsU.element(i)
        If(s.z.equal(key), () => {
          root.assign(s.xy); rootY.assign(s.w); found.assign(1)
          if (mode === 'lean') lean.assign(plantsLeanU.element(i))
        })
      })
      If(found.greaterThan(0.5), () => {
        const wp = p.add(modelPosition).toVar()
        if (mode === 'lean') {
          // A large fern moves as one plant: every vertex turns about the root, by what
          // publishLandHulls / syncLandPartPlants worked out for the plant (fernLean.ts's leanVertex).
          const from = vec3(wp.x.sub(root.x), wp.y.sub(rootY), wp.z.sub(root.y)).toVar()
          const d = from.toVar()
          // A root published across the world's seam from where its fern is drawn is no guide.
          If(from.xz.length().lessThan(4.5), () => {
            // Lying down along the smoothed lay direction, then leaning away: fernLean.ts's comb, twice.
            const lay: N = length(lean.zw), angle: N = length(lean.xy)
            If(lay.greaterThan(1e-4), () => { d.assign(comb(d, lean.zw.div(lay), float(1).sub(lay), float(0), float(1))) })
            If(angle.greaterThan(1e-4), () => { d.assign(comb(d, lean.xy.div(angle), float(1), angle, float(FERN_LEAN.ground))) })
            p.assign(p.add(d.sub(from)))
          })
          return
        }
        Loop(LAND_HULLS, ({ i }: { i: N }) => {
          const a = hullAU.element(i), b = hullBU.element(i)
          If(a.w.greaterThan(0), () => {
            const f = b.xy, side = vec2(f.y, f.x.negate())
            const halfL = b.z.add(gapU), halfW = b.w.add(gapU)
            // Within the hull's height band: from its wheels (which hang below the chassis box on their
            // suspension) to a little over its roof.
            const band = smoothstep(a.y.sub(a.w).sub(1.2), a.y.sub(a.w).sub(0.8), wp.y).mul(float(1).sub(smoothstep(a.y.add(a.w), a.y.add(a.w).add(0.5), wp.y)))
            const rel = wp.xz.sub(a.xz).toVar()
            const along = rel.dot(f).toVar(), across = rel.dot(side).toVar()
            // Away from the hull toward the plant's root: its along and across shares.
            const rr = root.sub(a.xz).toVar()
            const ra = rr.dot(f), rs = rr.dot(side)
            const ca = clamp(ra, halfL.negate(), halfL), cs = clamp(rs, halfW.negate(), halfW)
            const away = vec2(ra.sub(ca), rs.sub(cs)).toVar()
            // A root inside the footprint: out through the nearer side.
            If(away.dot(away).lessThan(1e-6), () => { away.assign(vec2(0, sign(rs).add(rs.equal(0).select(1, 0)))) })
            const dir = away.normalize().toVar()
            // How far along `dir` the vertex must go to leave the footprint through the nearer face.
            const sa = sign(dir.x), ss = sign(dir.y)
            const tA = abs(dir.x).greaterThan(1e-4).select(max(halfL.sub(along.mul(sa)), 0).div(max(abs(dir.x), 1e-4)), 1e9)
            const tS = abs(dir.y).greaterThan(1e-4).select(max(halfW.sub(across.mul(ss)), 0).div(max(abs(dir.y), 1e-4)), 1e9)
            const t = tA.min(tS)
            // Finish pressing at the tyre line. A rosette still needs the full
            // sideways push at the edge to clear the bodywork.
            const coverEdge = (solid: N, half: N, distance: N) => float(1).sub(mode === 'press'
              ? smoothstep(solid, half, abs(distance))
              : smoothstep(half, half.add(0.3), abs(distance)))
            const inA = coverEdge(b.z, halfL, along)
            const inS = coverEdge(b.w, halfW, across)
            // Nothing past the far face moves: dragging it back across the hull would put it inside.
            const nearA = abs(dir.x).greaterThan(1e-4).select(along.mul(sa).greaterThanEqual(halfL.negate()).select(1, 0), 1)
            const nearS = abs(dir.y).greaterThan(1e-4).select(across.mul(ss).greaterThanEqual(halfW.negate()).select(1, 0), 1)
            // The plant's own core (its trunk and the bases of its leaves) never moves: a hull resting
            // against a rosette's trunk would otherwise shove the trunk.
            const core = smoothstep(0.5, 1.0, wp.xz.sub(root).length())
            const w = band.mul(inA).mul(inS).mul(nearA).mul(nearS).mul(core).toVar()
            if (mode === 'press') {
              // Soft fronds (a fern) are laid down under the hull, as grass is: pressed below its
              // floor where it covers them, easing out past its sides. Nothing moves sideways, so a
              // frond crossing the whole hull lies under it whole.
              // A frond under a hull is under it all the way up: no roof to the press, or a tip just
              // over the roof would be pressed halfway, into the bodywork.
              const cover = smoothstep(a.y.sub(a.w).sub(1.2), a.y.sub(a.w).sub(0.8), wp.y).mul(inA).mul(inS)
              const floor = a.y.sub(a.w).sub(0.05)
              p.assign(vec3(p.x, p.y.sub(max(wp.y.sub(floor), 0).mul(cover)), p.z))
              wp.assign(p.add(modelPosition))
              return
            }
            const pa = dir.x.mul(t).mul(w), ps = dir.y.mul(t).mul(w)
            const shift = f.mul(pa).add(side.mul(ps)).toVar()
            // A leaf pushed in toward its root folds up rather than being crushed into a wall: it rises
            // so it keeps its distance from the root, as a leaf bent up against a bumper does.
            const before = wp.xz.sub(root).toVar(), after = before.add(shift).toVar()
            const reach = before.dot(before).add(wp.y.sub(rootY).mul(wp.y.sub(rootY)))
            const lift = max(reach.sub(after.dot(after)), 0).sqrt().sub(max(wp.y.sub(rootY), 0)).max(0)
            p.assign(p.add(vec3(shift.x, lift.mul(w.min(1)), shift.y)))
            wp.assign(p.add(modelPosition))
          })
        })
      })
    })
    if (builder.needsPreviousData()) positionPrevious.addAssign(p.sub(positionLocal))
    return p
  })()
}

/** A hull as `publishLandHulls` lays it out: centre, half height, level heading, half length and width. */
export interface PartHull { x: number; y: number; z: number; halfHeight: number; fx: number; fz: number; halfLength: number; halfWidth: number }

/**
 * Where `landPartingPosition` draws a leaf vertex at world (x, y, z) of a plant rooted at (rx, rz),
 * beside one hull, with `gap` metres kept: the same arithmetic, on the CPU, for tests. Written to `out`.
 */
export function partVertex(h: PartHull, rx: number, rz: number, x: number, y: number, z: number, gap: number, out = { x: 0, y: 0, z: 0 }, ry = 0, mode: 'part' | 'press' = 'part'): { x: number; y: number; z: number } {
  out.x = x; out.y = y; out.z = z
  if (!(gap > 0) || !(h.halfHeight > 0)) return out
  const smooth = (e0: number, e1: number, v: number) => { const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }
  const fx = h.fx, fz = h.fz, sx = fz, sz = -fx
  const halfL = h.halfLength + gap, halfW = h.halfWidth + gap
  const band = smooth(h.y - h.halfHeight - 1.2, h.y - h.halfHeight - 0.8, y) * (1 - smooth(h.y + h.halfHeight, h.y + h.halfHeight + 0.5, y))
  const ax = x - h.x, az = z - h.z
  const along = ax * fx + az * fz, across = ax * sx + az * sz
  const qx = rx - h.x, qz = rz - h.z
  const ra = qx * fx + qz * fz, rs = qx * sx + qz * sz
  let da = ra - Math.max(-halfL, Math.min(halfL, ra)), ds = rs - Math.max(-halfW, Math.min(halfW, rs))
  if (da * da + ds * ds < 1e-6) { da = 0; ds = Math.sign(rs) + (rs === 0 ? 1 : 0) }
  const len = Math.hypot(da, ds), dirA = da / len, dirS = ds / len
  const sa = Math.sign(dirA), ss = Math.sign(dirS)
  const tA = Math.abs(dirA) > 1e-4 ? Math.max(halfL - along * sa, 0) / Math.abs(dirA) : 1e9
  const tS = Math.abs(dirS) > 1e-4 ? Math.max(halfW - across * ss, 0) / Math.abs(dirS) : 1e9
  const t = Math.min(tA, tS)
  const edge = (solid: number, half: number, d: number) => 1 - (mode === 'press'
    ? smooth(solid, half, Math.abs(d))
    : smooth(half, half + 0.3, Math.abs(d)))
  const inA = edge(h.halfLength, halfL, along), inS = edge(h.halfWidth, halfW, across)
  const nearA = Math.abs(dirA) > 1e-4 ? (along * sa >= -halfL ? 1 : 0) : 1
  const nearS = Math.abs(dirS) > 1e-4 ? (across * ss >= -halfW ? 1 : 0) : 1
  if (mode === 'press') {
    out.y = y - Math.max(y - (h.y - h.halfHeight - 0.05), 0) * smooth(h.y - h.halfHeight - 1.2, h.y - h.halfHeight - 0.8, y) * inA * inS
    return out
  }
  const core = smooth(0.5, 1.0, Math.hypot(x - rx, z - rz))
  const w = band * inA * inS * nearA * nearS * core
  const pa = dirA * t * w, ps = dirS * t * w
  const shiftX = fx * pa + sx * ps, shiftZ = fz * pa + sz * ps
  out.x = x + shiftX; out.z = z + shiftZ
  if (shiftX || shiftZ) {
    const bx = x - rx, bz = z - rz, ax = bx + shiftX, az = bz + shiftZ, up = Math.max(y - ry, 0)
    const reach = bx * bx + bz * bz + (y - ry) * (y - ry)
    out.y = y + Math.max(Math.sqrt(Math.max(reach - ax * ax - az * az, 0)) - up, 0) * Math.min(1, w)
  }
  return out
}
