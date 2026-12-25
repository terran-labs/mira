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
 * hulls near the camera as capsules, and up to 32 plants near a hull with their roots, keyed by their
 * mesh's patch and instance. A plant changing its level of detail is in two meshes and takes two of
 * the 32. A plant without one is drawn as placed.
 *
 * A grove's large ferns (#1044) take the third mode, 'lean': a metre tall, they tore into ribbons
 * when only the vertices a hull covered were pressed down, so each leans or lies down as one plant.
 * What a plant does is worked out here once a frame from its root and the hulls (fernLean.ts) and
 * published beside its root; its vertices only turn about the root.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, Loop, abs, atan, clamp, cos, float, instanceIndex, length, max, min, modelPosition, positionLocal, positionPrevious, renderGroup, sign, sin, smoothstep, uniform, uniformArray, vec2, vec3, vec4 } from 'three/tsl'
import type RAPIER from '@dimforge/rapier3d-compat'
import { nearestImage } from '../../../shared/wrap'
import { defineParam } from '../../../shared/params'
import { hullOf } from './seaShaft'
import { FERN_LEAN, plantLean, standing, type LeanHull } from './fernLean'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/**
 * Metres kept between parted leaves and a hull's solid box. A vehicle's drawn body reaches past its
 * colliders (the Omega's bumper by about half a metre), so this covers that too. 0 turns parting off.
 */
export const landPartGap = defineParam({
  id: 'world.landPartGap', label: 'Ferns and rosettes: room kept round a hull (metres)', group: 'World', scope: 'client',
  default: 0.6, min: 0, max: 1.5, step: 0.05,
})

export const LAND_HULLS = 8
export const LAND_PART_PLANTS = 32
/** (x, y, z world metres, half height; -1 when free). */
const hullA = Array.from({ length: LAND_HULLS }, () => new THREE.Vector4(0, 0, 0, -1))
/** (heading x, heading z, half length, half width). */
const hullB = Array.from({ length: LAND_HULLS }, () => new THREE.Vector4(0, 1, 0, 0))
/** (root x, root z world metres, key, root y); key -1 when free. */
const plants = Array.from({ length: LAND_PART_PLANTS }, () => new THREE.Vector4(0, 0, -1, 0))
/**
 * What the plant in the same slot does as a whole, for 'lean' (fernLean.ts): the level direction away
 * from the hull, as long as its lean in radians, then the hull's heading, as long as the share of
 * its angle from that heading that it gives up lying down. All zero standing as placed.
 */
const plantsLean = Array.from({ length: LAND_PART_PLANTS }, () => new THREE.Vector4(0, 0, 0, 0))
const hullAU = (uniformArray(hullA, 'vec4') as N).setGroup(renderGroup)
const hullBU = (uniformArray(hullB, 'vec4') as N).setGroup(renderGroup)
const plantsU = (uniformArray(plants, 'vec4') as N).setGroup(renderGroup)
const plantsLeanU = (uniformArray(plantsLean, 'vec4') as N).setGroup(renderGroup)
const gapU = uniform(0.6).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, landPartGap.value))
let hullCount = 0

/** One plant: its root (world metres, unwrapped), and its key in each mesh that may draw it, -1 in one that does not. */
export interface PartingPlant { x: number; y: number; z: number; reach: number; keys: number[] }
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
  return (level, slot, place) => { plants[slot].keys[level] = place < 0 ? -1 : landPartKey(patches[level], place) }
}
/** A system's plants that may part; call the returned function to stop. */
export function addPartingPlants(list: () => readonly PartingPlant[]): () => void {
  sources.add(list)
  return () => sources.delete(list)
}

/** The plants within reach of a hull, the image of each root nearest to it and how the plant leans, reused. */
const near: { plant: PartingPlant; x: number; z: number; lean: THREE.Vector4 }[] = []
let nearCount = 0
/**
 * Take up the keys of the plants near a hull. The hulls are published in the physics step; a plant
 * may change its place in a mesh after that and before the frame is drawn, and its system then
 * calls this.
 */
export function refreshPartingKeys(): void {
  let n = 0
  for (let i = 0; i < nearCount; i++) {
    const { plant, x, z, lean } = near[i]
    for (const key of plant.keys) if (key >= 0 && n < LAND_PART_PLANTS) { plantsLean[n].copy(lean); plants[n++].set(x, z, key, plant.y) }
  }
  for (; n < LAND_PART_PLANTS; n++) plants[n].z = -1
}

const turn = { x: 0, y: 0, z: 0, w: 1 }
const leanHull: LeanHull = { x: 0, y: 0, z: 0, halfHeight: 0, fx: 0, fz: 1, halfLength: 0, halfWidth: 0 }
const leanOne = standing()
/**
 * Publish the hulls of `bodies` (the player's first) and the plants within reach of them, for this
 * frame. `size` is the world's, for its wrap.
 */
export function publishLandHulls(bodies: readonly RAPIER.RigidBody[], size: number): void {
  hullCount = 0
  for (const b of bodies) {
    if (hullCount >= LAND_HULLS) break
    if (!b.isValid()) continue
    const p = b.translation(), r = b.rotation()
    if (!Number.isFinite(p.x + p.y + p.z)) continue
    const hull = hullOf(b)
    // The nose: the body's -z, turned by its rotation, on the level.
    Object.assign(turn, r)
    const fx = -(2 * (turn.x * turn.z + turn.w * turn.y)), fz = -(1 - 2 * (turn.x * turn.x + turn.y * turn.y))
    const f = Math.hypot(fx, fz)
    hullA[hullCount].set(p.x, p.y, p.z, hull.halfHeight)
    hullB[hullCount].set(f > 1e-4 ? fx / f : 0, f > 1e-4 ? fz / f : 1, hull.halfLength, hull.halfWidth)
    hullCount++
  }
  for (let i = hullCount; i < LAND_HULLS; i++) hullA[i].w = -1
  nearCount = 0
  const gap = Math.max(0, landPartGap.value)
  for (const source of sources) {
    for (const plant of source()) {
      for (let h = 0; h < hullCount; h++) {
        const a = hullA[h], b = hullB[h]
        const x = size > 0 ? nearestImage(plant.x, a.x, size) : plant.x
        const z = size > 0 ? nearestImage(plant.z, a.z, size) : plant.z
        const within = plant.reach + Math.max(b.z, b.w) + 1
        if ((x - a.x) ** 2 + (z - a.z) ** 2 > within * within) continue
        const row = near[nearCount++] ??= { plant, x, z, lean: new THREE.Vector4() }
        row.plant = plant; row.x = x; row.z = z
        // What the plant does as a whole: the most that any one hull asks of it. Lying under one
        // counts for more than leaning from another.
        const lean = row.lean.set(0, 0, 0, 0)
        let most = 0
        for (let g = 0; g < hullCount; g++) {
          const ga = hullA[g], gb = hullB[g]
          // Each hull as it stands nearest the root published above.
          leanHull.x = size > 0 ? nearestImage(ga.x, x, size) : ga.x; leanHull.y = ga.y
          leanHull.z = size > 0 ? nearestImage(ga.z, z, size) : ga.z; leanHull.halfHeight = ga.w
          leanHull.fx = gb.x; leanHull.fz = gb.y; leanHull.halfLength = gb.z; leanHull.halfWidth = gb.w
          plantLean(leanHull, x, plant.y, z, plant.reach, gap, leanOne)
          const asked = leanOne.angle + 4 * (1 - leanOne.keep)
          if (asked > most) { most = asked; lean.set(leanOne.x * leanOne.angle, leanOne.z * leanOne.angle, leanOne.fx * (1 - leanOne.keep), leanOne.fz * (1 - leanOne.keep)) }
        }
        break
      }
    }
  }
  refreshPartingKeys()
}

/** Forget every hull and plant (a new world). */
export function clearLandHulls(): void {
  for (const v of hullA) v.w = -1
  near.length = nearCount = 0
  refreshPartingKeys()
  hullCount = 0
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
          // publishLandHulls worked out for the plant. This is fernLean.ts's leanVertex.
          const from = vec3(wp.x.sub(root.x), wp.y.sub(rootY), wp.z.sub(root.y)).toVar()
          const d = from.toVar()
          // A root published across the world's seam from where its fern is drawn is no guide.
          If(from.xz.length().lessThan(8), () => {
            // Lying down the way the hull points, then leaning away from it: fernLean.ts's comb, twice.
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
            // Only a vertex the footprint covers (with the gap) moves; the push fades in over its last 0.3 m.
            const inA = float(1).sub(smoothstep(halfL, halfL.add(0.3), abs(along)))
            const inS = float(1).sub(smoothstep(halfW, halfW.add(0.3), abs(across)))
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
  const inA = 1 - smooth(halfL, halfL + 0.3, Math.abs(along)), inS = 1 - smooth(halfW, halfW + 0.3, Math.abs(across))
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