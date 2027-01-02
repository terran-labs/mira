/**
 * Draws a world's caverns (`data.caverns`) and gives them colliders (issue #288).
 *
 * Each cavern is two meshes built by cavernVolume.ts from the same rock field:
 *
 *  - the hill's surface over the carved pit, drawn with the terrain's own material, so it is
 *    the ground: same colour, same grain, same response to every ground setting, and no
 *    pipeline of its own;
 *  - the rock of the tunnel, chamber and mouth, in the world's cave rock material
 *    (rockMaterial.ts): the ground's colour at the lip, the reef's stone inside.
 *
 * Two discrete levels of detail, switched per cavern by distance (docs/PERFORMANCE-STANDARDS.md,
 * section 4): the field meshed at 1 m, and at 2 m with a quarter of the triangles. Both use the
 * same two materials, so the switch builds nothing.
 *
 * The collider is one triangle mesh of roof, walls and mouth at full detail. The floor is the
 * terrain's heightfield (cavernLayout.ts carved it), so wheels, the camera and the nets for
 * broken states all stand on the ground they already know.
 */
import * as THREE from 'three/webgpu'
import { seaFrozen } from '../seaIce'
import type { System } from '../../../core/Game'
import { longFrames } from '../../../core/longFrames'
import { drain, type SliceStep } from '../../../core/sliced'
import type { RAPIER } from '../../../core/physics'
import { registerPrePassSkip } from '../../../core/prePassSkip'
import { qualityLevel, resolvedQualityProfile, useLateShaders } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { horizonState, markStaticCurveTree } from '../../curve'
import { wrapDelta } from '../../../../shared/wrap'
import type { TerrainMaterial } from '../material'
import type { GroundTiles } from '../groundTiles'
import { cavernStands } from './cavernStands'
import { nearOneCavern } from './cavernLayout'
import { type MovedGround, groundMovesBy, movedGroundSteps } from './deep/movedGround'
import { RockPart, cutRockSteps, openingsOf, showParts } from './deep/rockParts'
import { DeepFalls } from './deep/deepFalls'
import type { HeightSampler } from '../sampler'
import { worldSpringCaveGlow } from '../springCaveLayout'
import { perlin, smoothstep } from '../noise'
import { shapeYetiVault } from './yetiVault'
import { type CavernPlacement, floorAt, isVolcanoChamber, keepSpringSurface, samplePatch, toLocal } from './cavernShape'
import { terrainNormalAt } from './realHoles'
import { isSubmergedCavern } from './seaCaveLayout'
import { type CavernVolume, type CavernVolumeStepper, buildCavernVolume, cavernVolumeSteps, createCavernVolumeStepper, nearestCavern, nearVoxel } from './cavernVolume'
import type { WorkerCaves } from './caveWorkerClient'
import { LOOK_GLACIAL } from '../glacialFields'
import { LOOK_ARCHIPELAGO } from '../routeSurface'
import { caveFindsSteps, createCaveFindMaterial, type CaveFind } from './caveFinds'
import { raiseCrystalBeds } from './crystalBeds'
import { COARSE_TILE, CaveSurface } from './caveSurface'
import { overlapsColumn, waitForHalls } from './formations/hallArrival'
import type { HallVolume } from './formations/hallStone'
import { type CavernWondersPlan, type CavernWondersObject, caveDripstoneDensity, cavernWondersSteps, planCavernWonders } from './formations'
import { springStandIn } from './mineralSpring'
import { terrainCavityAO, terrainClipmap } from '../../../../shared/previewParams'
import { LAND_LIP, LIP_FADE, type CaveRock, caveRockGeometry, OUTER_ROCK_ISO, reflectSpring } from './rockMaterial'
import { cavernSunShare } from './sunReach'
import { horizonSky, horizonToward } from '../../sky/horizonSky'
import { caveBounce } from './caveBounce'

/** The cave fill's sun share (#602) is measured only for caverns this near the camera (m). */
const SUN_NEAR = 600
/** ...and again only once the sun has moved this far from where it was measured: cos(1 degree). */
const SUN_STEP_COS = Math.cos(Math.PI / 180)
/** How fast the drawn share eases to a new measurement, per second. */
const SUN_EASE = 2
import { freezeMatrix } from '../../staticMatrix'

/** Beyond this distance from a cavern the 2 m mesh is drawn. */
const LOD_DISTANCE = 240
/** Beyond `clearRadius` (m), where the page begins a cave's full detail for the player: its ring. */
const PLAYER_RING = LOD_DISTANCE + 40

/**
 * The planet bends toward the camera, so Three's flat frustum test is disabled (curve.ts).
 * The bend preserves azimuth. Project all four view rays into XZ, including roll and pitch,
 * and keep the whole view open when looking steeply up or down.
 */
class CavernView {
  private readonly forward = new THREE.Vector3()
  private readonly ray = new THREE.Vector3()
  private readonly front = new THREE.Vector2()
  private readonly left = new THREE.Vector2()
  private readonly right = new THREE.Vector2()

  set(camera: THREE.Camera): void {
    this.front.set(0, 0)
    this.left.set(0, 0)
    this.right.set(0, 0)
    if (!(camera as THREE.PerspectiveCamera).isPerspectiveCamera) return
    const f = this.forward.set(0, 0, -1).applyQuaternion(camera.quaternion)
    let slope = 0
    for (let x = -1; x <= 1; x += 2) for (let y = -1; y <= 1; y += 2) {
      const r = this.ray.set(x, y, 0.5).applyMatrix4(camera.projectionMatrixInverse).applyQuaternion(camera.quaternion)
      const depth = r.x * f.x + r.z * f.z
      if (!(depth > 0)) return
      slope = Math.max(slope, Math.abs(r.x * f.z - r.z * f.x) / depth)
    }
    this.front.set(f.x, f.z).normalize()
    this.left.set(f.x * slope + f.z, f.z * slope - f.x).normalize()
    this.right.set(f.x * slope - f.z, f.z * slope + f.x).normalize()
  }

  seesRock(level: CavernLevel, dx: number, dz: number): boolean {
    if (!this.sees(level.rock.geometry.boundingBox!, dx, dz)) return false
    const bounds = level.rockProfile
    return !bounds || (profileReaches(this.front, bounds, dx, dz) &&
      profileReaches(this.left, bounds, dx, dz) && profileReaches(this.right, bounds, dx, dz))
  }

  sees(box: THREE.Box3, dx: number, dz: number): boolean {
    return reaches(this.front, box, dx, dz) && reaches(this.left, box, dx, dz) && reaches(this.right, box, dx, dz)
  }
}

// Keep a 12 m margin for camera motion, like the far terrain. Reject only if the
// corner farthest into the view is still outside. An eye in the box always passes.
function reaches(normal: THREE.Vector2, box: THREE.Box3, dx: number, dz: number): boolean {
  const x = dx + (normal.x < 0 ? box.min.x : box.max.x)
  const z = dz + (normal.y < 0 ? box.min.z : box.max.z)
  return normal.x * x + normal.y * z >= -12
}

const middleOf = (c: CavernPlacement): string => `${c.centreX},${c.centreZ}`
function hasMinerals(c: CavernPlacement): boolean {
  return Boolean(c.hasCrystals && !c.yetiSanctuary && !c.volcanicGlow && !c.magmaPool)
}

/** Maximum simultaneously built 1 m near-meshes and Rapier trimesh colliders in lazy mode (#705). */
export const NEAR_LRU_CAP = 4

export { nearVoxel }
/** An eye or a vehicle this near a great cave's walls (m), and under the land, counts as in it: a chase camera stands back. */
const UNDER_ROOF = 12
/** From a vehicle's middle to its farthest wheel or bumper (m): 3.6 for the longest, and a step at full speed. */
const FOOTPRINT = 4.5
/** Materialize near mesh + trimesh when any bot or remote vehicle is within clearRadius + this distance (m). */
const MOVER_BUILD_MARGIN = 160
/**
 * Beyond `clearRadius` (m), where the terrain worker is asked for a cave at full detail (#904). The page
 * takes it up PLAYER_RING out, so a jet at 100 m/s gives the worker two seconds, and still has
 * nearly three left when the page begins.
 */
const WORKER_ASK_MARGIN = 500
/**
 * Seconds of driving before a shader the entry left out is asked for, and beyond `clearRadius` (m) where it
 * is asked for at once (#1130). That is 80 m before full detail can be drawn: two seconds for a fast car.
 * Four landings in five lie within 500 m of a cave, so a wider ring would give nearly everybody
 * the work in their first moment of driving.
 */
const LATE_SHADER_WAIT = 6, LATE_SHADER_RING = PLAYER_RING + 80
/** Metres from the eye within which a cave's pool is drawn, and from a landing within which the entry prepares it: the camera stands behind the vehicle. */
const POOL_SEEN = 110, POOL_BY_LANDING = POOL_SEEN + 30
/**
 * Beyond `clearRadius` (m), where a cave's switched-off tiles are let go of (#1130). Further out than
 * they are begun, so that driving along that edge does not make the same tiles again and again.
 */
const HELD_MARGIN = WORKER_ASK_MARGIN + 100
/** And how far past its ring (m) a cave under way there stays under way. */
const RING_KEEP = 60
/** A cave about to be entered takes a finished one's place when it is this much nearer (m). */
const ENTRY_LEAD = 20
/** Caves with switched-off full tiles besides the one under way in the ring: each is megabytes. */
export const HELD_CAP = 2
/** With all places taken, a cave gets that of another this much further off (m). */
const HELD_SWAP = 150
/**
 * Distance beyond `clearRadius` (m) within which a player or active mover requires an immediate,
 * synchronous cavern collider so no vehicle can ever clip or fall through an unbuilt cavern (#408).
 * Outside this urgent band, distant pre-warm builds are sliced incrementally across frames.
 */
export const URGENT_COLLIDER_MARGIN = 55
/** Per-frame CPU budget (ms) for distant volumes, mesh preparation and collider tiles. */
export const NON_URGENT_SLICE_BUDGET_MS = 2
/**
 * Metres to a cave's edge beyond which its full detail waits until the landing has settled (#1477). The game holds it for
 * 1.5 seconds at most and never above 50 m/s, so the urgent ring is still ahead of whoever sets off at once.
 */
export const SETTLE_MARGIN = 130
/** Check the clock between batches of vertices or triangles, including on the clipmap path. */
const MESH_BATCH = 2048
/**
 * Per-frame CPU budget (ms) for upgrading an urgent-approach cavern already protected by its
 * temporary 2 m surface (`coarse`) so large #805 multi-branch networks
 * finish upgrading to 1 m detail promptly without stalling a 60 fps frame (#408, #805).
 */
export const URGENT_UPGRADE_SLICE_BUDGET_MS = 8.0
/**
 * Main-thread time (ms) the covered entry gives the caves still to build before each pause (#904).
 * Under the 50 ms of a long task, and long enough that the timer between turns costs little.
 */
export const FAR_WARM_BUDGET_MS = 24
/** How often (ms) the warm-up looks for a cave from the worker when there is nothing else to build. */
const WORKER_LOOK_MS = 8

interface PreparedNearMeshes {
  near: CavernLevel
  wonders: CavernWondersObject | null
  wx: number
  wz: number
}

interface PendingNearBuild {
  entry: CavernEntry
  /** Null once `volume` is there, and while the terrain worker is at work on it. */
  stepper: CavernVolumeStepper | null
  volume: CavernVolume | null
  wondersPlan: CavernWondersPlan | null
  preparing: Generator<void, PreparedNearMeshes> | null
  prepared: PreparedNearMeshes | null
  /** The 1 m collider's tiles as they are made, still switched off (#1130). */
  surface: CaveSurface | null
  /** Of a great cave: where the ground moves when this takes the place of the 2 m rock, or the comparison under way (#1999). */
  moving?: MovedGround | Generator<undefined, MovedGround>
  wx: number
  wz: number
}

// The enlarged vault and the opposite portal make a very wide box. Its
// empty corners can enter a phone view when the entire rock is offscreen.
// Keep the Z extents of each metre of X, including the outer cliff mesh.
function rockProfile(geometry: THREE.BufferGeometry, outer: THREE.BufferGeometry | null) {
  const strips = new Map<number, { x: number; low: number; high: number }>()
  for (const geo of [geometry, outer]) {
    if (!geo) continue
    const p = geo.getAttribute('position')
    for (let i = 0; i < p.count; i++) {
      const x = Math.floor(p.getX(i)), z = p.getZ(i)
      const strip = strips.get(x)
      if (!strip) strips.set(x, { x, low: z, high: z })
      else if (z < strip.low) strip.low = z
      else if (z > strip.high) strip.high = z
    }
  }
  return [...strips.values()]
}

// Test one plane at a time so triangles spanning two strips cannot disappear.
// Camera placement runs on every turn. Half a metre brings rock back early.
function profileReaches(n: THREE.Vector2, strips: ReturnType<typeof rockProfile>, dx: number, dz: number) {
  const base = n.x * dx + n.y * dz + Math.max(0, n.x) + .5
  for (const strip of strips) {
    if (base + n.x * strip.x + n.y * (n.y < 0 ? strip.low : strip.high) >= 0) return true
  }
  return false
}

/** A cave ahead whose full tiles are being made, or lie ready, before its ring (#1130). */
interface HeldSurface {
  volume: CavernVolume
  surface: CaveSurface
  /** Metres from the vehicle to the cave's edge, and the same along its way (`WORKER_ASK_MARGIN` or more: not on it). */
  out: number
  by: number
}

interface CavernLevel {
  rockProfile?: ReturnType<typeof rockProfile>
  ground: THREE.Mesh
  rock: THREE.Mesh
  /** A great cave's rock in parts, each drawn where it can be seen (#1999). Children of `rock`, which is then not drawn itself. */
  parts?: RockPart[]
}

interface CavernEntry {
  placement: CavernPlacement
  portalApproach?: boolean
  /** Full-detail (1 m) level, built lazily on approach when `lazyNear` is true. */
  near: CavernLevel | null
  /** Far (2 m) level, always built at `rebuild()` so covered warmup warms both materials. */
  far: CavernLevel
  /** The 2 m triangles `coarse` is made from (#408). */
  farCollider: { vertices: Float32Array; indices: Uint32Array } | null
  wonders: CavernWondersObject | null
  unregisterWondersSkip: (() => void) | null
  /**
   * The 2 m surface that carries a vehicle until `surface` is whole (#408). Made in tiles, switched off, from
   * `nearBuildDSq` on, and switched on in the urgent ring (#1130). Never on together with `surface`.
   */
  coarse: CaveSurface | null
  /** The 1 m collider, in tiles (#1130). */
  surface: CaveSurface | null
  farTris: number
  nearTris: number
  colliderTris: number
  lastUsedTick: number
  colX: number
  colZ: number
  top: number
  lodDSq: number
  nearBuildD: number
  nearBuildDSq: number
  horizBase: number
  topAngleInvR: number
  /** The cave fill's sun share (#602): the sun it was last measured for, and the share drawn and aimed at. */
  sun: { x: number; y: number; z: number; target: number; share: number; measured: boolean }
  /** The horizon colour this cavern's mouth(s) look at (#644, #662). */
  mouthSky: [number, number, number]
}

const _mouthSkyB: [number, number, number] = [0, 0, 0]

export interface CavernStats {
  count: number
  /** Triangles at full detail and at the far level, and in the collider. */
  near: number
  far: number
  collider: number
  /** Milliseconds building the volumes, both levels. */
  ms: number
  /** Great caves begun on the page, which has them only where no worker answers (#1999). */
  onPage?: number
}

function groundGeometry(v: CavernVolume, useCaveRock: boolean, useCavityAO: boolean): THREE.BufferGeometry {
  if (useCaveRock) {
    const n = v.ground.volcanic.length
    const ones = new Float32Array(n).fill(1)
    const zeros = new Float32Array(n)
    return caveRockGeometry('cavern-ground', {
      positions: v.ground.positions,
      normals: v.ground.normals,
      volcanic: v.ground.volcanic,
      skin: ones,
      light: useCavityAO ? v.ground.ao : ones,
      glow: zeros,
      indices: v.ground.indices,
    })
  }
  const g = new THREE.BufferGeometry()
  g.name = 'cavern-ground'
  // The terrain chunks' own attributes, so the terrain's material draws it as it draws them.
  g.setAttribute('position', new THREE.BufferAttribute(v.ground.positions, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(v.ground.normals, 3))
  g.setAttribute('volcanic', new THREE.BufferAttribute(v.ground.volcanic, 1))
  g.setAttribute('road', new THREE.BufferAttribute(v.ground.road, 1))
  g.setIndex(new THREE.BufferAttribute(v.ground.indices, 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

function rockGeometry(v: CavernVolume, useCavityAO: boolean, submerged = false): THREE.BufferGeometry {
  let light = v.rock.occlusion
  if (useCavityAO) {
    const n = v.rock.skin.length
    light = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const s = v.rock.skin[i]
      const ao = v.rock.ao[i]
      const mouthExt = (1 - v.rock.fill[i]) * (1 - s)
      const base = v.rock.occlusion[i] * (1 - s) + ao * s
      light[i] = base * (1 - (1 - ao) * 0.5 * mouthExt)
    }
  }
  return caveRockGeometry('cavern-rock', {
    ...v.rock,
    light,
    glow: v.rock.glow,
    fill: submerged ? undefined : v.rock.fill,
    mouth: submerged ? undefined : v.rock.mouth,
  })
}

/** Let `mesh` cast `extra` triangles of its own vertices as well: a second index range, drawn into shadows only. */
function castAlso(mesh: THREE.Mesh, extra: number[]): void {
  const g = mesh.geometry, drawn = g.getIndex()!.array, count = drawn.length
  const all = new Uint32Array(count + extra.length)
  all.set(drawn); all.set(extra, count)
  g.setIndex(new THREE.BufferAttribute(all, 1))
  g.setDrawRange(0, count)
  mesh.onBeforeShadow = () => g.setDrawRange(0, all.length)
  mesh.onAfterShadow = () => g.setDrawRange(0, count)
}

/** Dispose a child mesh's geometry (the outer rock of a level). */
function disposeChild(o: THREE.Object3D): void {
  if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose()
}

// Only the player's fallback beam needs the two pieces as one CPU mesh. Keep
// the render buffers separate so the hill and its paint still share a pipeline.
const litLips = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>()

function lampSurface(outer: THREE.BufferGeometry, paint: THREE.BufferGeometry): THREE.BufferGeometry {
  const found = litLips.get(outer)
  if (found) return found
  const surface = new THREE.BufferGeometry()
  for (const name of ['position', 'insetFrame']) {
    const a = outer.getAttribute(name), b = paint.getAttribute(name)
    const values = new Float32Array(a.array.length + b.array.length)
    values.set(a.array)
    values.set(b.array, a.array.length)
    surface.setAttribute(name, new THREE.BufferAttribute(values, a.itemSize))
  }
  const count = outer.getAttribute('position').count, a = outer.index!, b = paint.index!
  const indices = new Uint32Array(a.count + b.count)
  indices.set(a.array)
  for (let i = 0; i < b.count; i++) indices[a.count + i] = count + b.getX(i)
  surface.setIndex(new THREE.BufferAttribute(indices, 1))
  const share = new Float32Array(count + paint.getAttribute('position').count)
  share.fill(1, 0, count)
  share.set(paint.userData.lampShare, count)
  surface.setAttribute('lampShare', new THREE.BufferAttribute(share, 1))
  litLips.set(outer, surface)
  return surface
}

/** A level's outer rock mesh, if it has one. */
function* outerOf(rock: THREE.Mesh): Iterable<THREE.Mesh> {
  for (const c of rock.children) if ((c as THREE.Mesh).isMesh && !(c instanceof RockPart)) yield c as THREE.Mesh
}

/** The mesh that draws a level's rock: of a great cave, one part. */
const drawnRock = (level: CavernLevel): THREE.Mesh => level.parts?.[0] ?? level.rock

/** A cave's cell at full detail, on this page. */
const cellOf = (c: CavernPlacement): number => nearVoxel(c, resolvedQualityProfile() === 'mobile')

/**
 * A mesh as a clipmap inset (clipmapField.ts): its positions, and `insetFrame` = its geometric
 * normal and the share of the atlas's volcanic, cavity and road to take (1 within 1.5 m of the carved
 * ground the atlas holds, 0 from 3 m over the carved pit, whose values describe the pit, not this
 * surface). Positions are metres from (wx, 0, wz). `cover` is how far each vertex lies under a cave's
 * roof or toward the cave's own stone, 0 to 1; there the atlas gives way to `edgeLight`, which both
 * materials hold where they meet. `whole`: the atlas holds the hill itself here, over a land cave, so
 * only the light gives way; ash, cavity and road stay the hill's. Without that the floor in a mouth lay
 * as a slab of bare dust on Fire's ash (#1383).
 */
function* insetGeometry(name: string, positions: Float32Array, normals: Float32Array, indices: ArrayLike<number>,
  sampler: HeightSampler, wx: number, wz: number, ao?: Float32Array, cover?: Float32Array, edgeLight?: Float32Array, whole = false, volcanic?: Float32Array, turned?: Float32Array): Generator<void, THREE.BufferGeometry> {
  const count = positions.length / 3
  const frame = new Float32Array(count * 4)
  for (let i = 0; i < count; i++) {
    if (i % MESH_BATCH === 0) yield
    // Only over the pit itself: the carve also sinks a broad ring round it by up to 1.2 m
    // (cavernLayout.ts RING_DEPTH), where the atlas still describes this surface well enough; taking
    // nothing there drew the whole ring pale (a smooth dome round the first shelter, #762).
    const over = positions[i * 3 + 1] - sampler.heightAt(wx + positions[i * 3], wz + positions[i * 3 + 2])
    const t = Math.min(1, Math.max(0, (over - 1.5) / 1.5))
    frame[i * 4] = normals[i * 3]; frame[i * 4 + 1] = normals[i * 3 + 1]; frame[i * 4 + 2] = normals[i * 3 + 2]
    // The rest of the light is the vertex's own: the edge's as far as it is near the edge, the hill's light from
    // before the carve as far as the atlas knows only the pit. A lip over a pit, at a grotto, a cave under water
    // or a magma chamber, once took the throat's shade out in the open and stood dark in its hill (#1383).
    const near = cover?.[i] ?? 0, pit = t * t * (3 - 2 * t) * (1 - near), rest = near + pit, hill = ao?.[i] ?? 1
    const light = rest > 0 ? (near * (edgeLight?.[i] ?? hill) + pit * hill) / rest : hill
    // w = share of the atlas + 2 * the vertex's own occlusion in 255ths + 512 * its own volcanic share in 15ths
    // + 8192 * how far it has turned from its hill in 7ths, below zero for `whole` (clipmapField.ts), which has the hill's.
    const own = Math.round(Math.min(1, Math.max(0, light)) * 255)
    const hot = whole ? 0 : Math.round(Math.min(1, Math.max(0, volcanic?.[i] ?? 0)) * 15) + 16 * Math.round((turned?.[i] ?? 0) * 7)
    frame[i * 4 + 3] = (1 - rest + 2 * own + 512 * hot) * (whole ? -1 : 1)
  }
  const g = new THREE.BufferGeometry()
  g.name = name
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  g.setAttribute('insetFrame', new THREE.BufferAttribute(frame, 4))
  g.setIndex(new THREE.BufferAttribute(indices instanceof Uint32Array ? indices : new Uint32Array(indices), 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

/**
 * Fade the material only after the clipmap split. Using this distance as
 * the split score would turn the entire threshold into outdoor grass.
 * Share cavernData.x with the collar and leave the collision mesh alone.
 */
function shadeEntrance(geo: THREE.BufferGeometry, c: CavernPlacement): void {
  const pos = geo.getAttribute('position')
  const attr = geo.getAttribute('cavernData')
  const local = { s: 0, t: 0 }
  for (let i = 0; i < pos.count; i++) {
    toLocal(c, pos.getX(i) + c.centreX, pos.getZ(i) + c.centreZ, local)
    // The outer mesh already supplies the snow. Keep the upper flue on
    // the ice shader instead of painting a narrow band of cliff across it.
    const home = c.yetiSanctuary
    if (home && pos.getY(i) > home.chimneyRimY - 5 &&
        Math.hypot(local.s - home.hearthS, local.t - home.hearthT) < home.chimneyRadius + 5) {
      attr.setX(i, 0)
      continue
    }
    // The measured portal is the first fully covered section. The
    // driveable threshold begins out on the exposed apron at s = 0.
    const distance = c.through ? Math.min(local.s, c.length - local.s) : local.s
    if (distance >= 14) continue
    // The floor in front of the mouth lies in the open: none of the cave's baked darkness there.
    if (home && distance < 6 && geo.getAttribute('normal').getY(i) > 0.7) attr.setY(i, attr.getY(i) + (1 - attr.getY(i)) * (1 - Math.max(0, distance) / 6))
    const ground = 1 - Math.max(0, distance) / 14
    attr.setX(i, Math.max(attr.getX(i), ground * OUTER_ROCK_ISO))
  }
}

export { OUTER_ROCK_ISO }

/** Rock this close to a cave's floor line is its floor, metres. */
const MOUTH_FLOOR = 1.5
/**
 * The slope a mouth's floor is painted with just behind the hill's edge, rise over run, and how far in it is level. The way
 * in is reckoned from the hill's height over the floor, the root of twice that: a hill rises over its mouth ever steeper.
 */
const BANK_TILT = 0.6, BANK_REACH = 5
/**
 * How far from the cave's own stone a lip of sand turns down to it, metres, and by how much that wanders. The ground is
 * painted by its slope and Tropic's lies just under the slope at which sand turns to rock, so the mesh's own first lean,
 * one terrain cell at a time, drew a row of white teeth over its flooded cave (#1383).
 */
const LIP_TURN = 4, LIP_WANDER = 0.45
/**
 * How far the border between the hill's ground and the cave's stone wanders on its way in, as a share of the throat, and over
 * how many metres. By the depth alone it ran dead straight across the floor of every mouth and round its arch (#1364). In a
 * wide throat it wanders over longer waves (`FRONT_EVEN` throats), never faster than the way in: with 5 m everywhere it
 * turned back on itself, which left loose pieces of dark hill rock on Glacial's cave walls and a spur of snow on the floor.
 */
const FRONT_WANDER = 0.8, FRONT_SPAN = 5, FRONT_EVEN = 1.5
/** The least way behind that border over which the stone still takes on the hill's colour, metres. On a steep wall it changed within one triangle (#1364). */
const FRONT_BLEND = 4
/** The same on a cave's floor, where dark grass gives way to pale rock. */
const FRONT_FLOOR = 6
/** How far behind that border a cave's floor has all of the light its walls throw back, metres. */
const FLOOR_FILL = 14
/**
 * Over the brow of any other mouth the light turns as over a worn edge: how often each corner's slope is mixed with its
 * neighbours', a metre away, and how far under the hill, metres. The mesh leaves the hill along a staircase of its own
 * cells, and every step of it caught the sun by itself, a row of glints on the brow of Fire's magma cave (#1383).
 */
const BROW_ROUNDS = 4, BROW_DEEP = 3

/**
 * Split the rock mesh along a smooth per-vertex iso-contour (`outerScore == OUTER_ROCK_ISO`)
 * into exterior hill faces (for the clipmap's `terrain` material) and interior cave rock faces.
 * Straddling triangles are clipped exactly along the contour with shared edge-split vertices so
 * the rim follows the rock's geology cleanly with zero jagged saw-tooth voxel triangles and zero
 * cracks (#762). Keeps base typed arrays unboxed and builds `rockGeometry` once (#408).
 */
function* buildSplitRockGeometries(
  v: CavernVolume,
  placement: CavernPlacement,
  sampler: HeightSampler,
  wx: number,
  wz: number,
  useCavityAO: boolean,
  submerged: boolean,
): Generator<void, { rockGeo: THREE.BufferGeometry; outerGeo: THREE.BufferGeometry | null; lipShadow?: number[]; paint?: THREE.BufferGeometry }> {
  const rk = v.rock
  const idx = rk.indices
  const baseCount = rk.skin.length
  const outerScore = new Float32Array(baseCount)
  // Every mouth carries its hill round the lip, not only the land caves' (#1364). The tide grottos, the caves under
  // water and the magma chambers went without while a band of rock hid their edge; with the band gone (#1383) their
  // stone met the hill in a straight cut. The Yeti's home dresses its own mouth in snow.
  const wrap = !placement.yetiSanctuary
  // Under water, on Glacial and on Tropic the hill's ground is silt, snow or sand, with no face of its own to show on
  // an upright cut: it hung there like wet clay. There it lies over the brow, and the wall below shows the cave's
  // beds or its banded ice (#1383).
  const look = sampler.data.settings.look
  const stoneWall = wrap && !placement.realHole && (submerged || look === LOOK_GLACIAL || look === LOOK_ARCHIPELAGO)
  // Keep a stone interior even in short shelters. In a broad through
  // tunnel daylight reaches farther past the crown than in a tight bore.
  const covered = (placement.exitPortal ?? placement.length) - placement.portal
  const throat = Math.min(placement.tunnelHalf * 1.25, Math.max(1, covered * 0.22))
  const local = { s: 0, t: 0 }, wayIn = new Float32Array(baseCount), wave = Math.max(FRONT_SPAN, FRONT_EVEN * throat)
  let anyOuter = false
  for (let i = 0; i < baseCount; i++) {
    if (i % MESH_BATCH === 0) yield
    let s = rk.skin[i]
    if (wrap) {
      // A vertical or inverted face can still see daylight. Carry the same
      // terrain material around the whole arch until the roof covers it.
      toLocal(placement, rk.positions[i * 3] + wx, rk.positions[i * 3 + 2] + wz, local)
      let depth = placement.through && placement.exitPortal !== undefined
        ? Math.min(local.s - placement.portal, placement.exitPortal - local.s)
        : local.s - placement.portal
      wayIn[i] = depth
      if (depth > 0) {
        const x = rk.positions[i * 3] + wx, y = rk.positions[i * 3 + 1], z = rk.positions[i * 3 + 2] + wz
        depth += throat * FRONT_WANDER * smoothstep(0, 0.6 * throat, depth) * perlin((x + 0.7 * y) / wave, (z - 0.6 * y) / wave, 1364)
      }
      const open = OUTER_ROCK_ISO * (2 - Math.max(0, depth) / throat)
      s = Math.max(s, stoneWall ? Math.min(open, 2 * OUTER_ROCK_ISO * smoothstep(0.25, 0.7, rk.normals[i * 3 + 1])) : open)
    } else s *= smoothstep(-0.28, 0.08, rk.normals[i * 3 + 1])
    outerScore[i] = s
    if (s >= OUTER_ROCK_ISO) anyOuter = true
  }
  if (!anyOuter) {
    return { rockGeo: rockGeometry(v, useCavityAO, submerged), outerGeo: null }
  }

  const bPos = rk.positions
  const bNor = rk.normals
  const bVol = rk.volcanic
  const bSkin = rk.skin
  const bOcc = rk.occlusion
  const bAo = rk.ao
  const bFill = rk.fill
  const bMouth = rk.mouth
  const bGlow = rk.glow

  const ePos: number[] = []
  const eNor: number[] = []
  const eVol: number[] = []
  const eSkin: number[] = []
  const eOcc: number[] = []
  const eAo: number[] = []
  const eFill: number[] = []
  const eMouth: number[] = []
  const eGlow: number[] = []

  const edgeVerts = new Map<number, number>()
  let nextVert = baseCount
  const splitEdge = (u: number, w: number): number => {
    const lo = u < w ? u : w
    const hi = u < w ? w : u
    const key = lo * 0x100000 + hi
    const cached = edgeVerts.get(key)
    if (cached !== undefined) return cached
    const su = outerScore[u], sw = outerScore[w]
    const denom = sw - su
    const t = Math.abs(denom) > 1e-6 ? Math.min(0.999, Math.max(0.001, (OUTER_ROCK_ISO - su) / denom)) : 0.5
    const it = 1 - t
    const u3 = u * 3, w3 = w * 3
    ePos.push(bPos[u3] * it + bPos[w3] * t, bPos[u3 + 1] * it + bPos[w3 + 1] * t, bPos[u3 + 2] * it + bPos[w3 + 2] * t)
    const nx = bNor[u3] * it + bNor[w3] * t
    const ny = bNor[u3 + 1] * it + bNor[w3 + 1] * t
    const nz = bNor[u3 + 2] * it + bNor[w3 + 2] * t
    const nl = Math.hypot(nx, ny, nz) || 1
    eNor.push(nx / nl, ny / nl, nz / nl)
    eVol.push(bVol[u] * it + bVol[w] * t)
    eSkin.push(wrap ? OUTER_ROCK_ISO : bSkin[u] * it + bSkin[w] * t)
    eOcc.push(bOcc[u] * it + bOcc[w] * t)
    eAo.push(bAo[u] * it + bAo[w] * t)
    eFill.push(wrap ? 0 : bFill[u] * it + bFill[w] * t)
    eMouth.push(wrap ? 0 : bMouth[u] * it + bMouth[w] * t)
    eGlow.push(bGlow[u] * it + bGlow[w] * t)
    const id = nextVert++
    edgeVerts.set(key, id)
    return id
  }

  const inner: number[] = [], outer: number[] = []
  for (let t = 0; t < idx.length; t += 3) {
    if (t % (3 * MESH_BATCH) === 0) yield
    const a = idx[t], b = idx[t + 1], c = idx[t + 2]
    const oa = outerScore[a] >= OUTER_ROCK_ISO
    const ob = outerScore[b] >= OUTER_ROCK_ISO
    const oc = outerScore[c] >= OUTER_ROCK_ISO
    if (oa && ob && oc) { outer.push(a, b, c); continue }
    if (!oa && !ob && !oc) { inner.push(a, b, c); continue }
    // Rotate (p0, p1, p2) keeping winding so p0 is the lone vertex on its side of the iso-contour.
    let p0: number, p1: number, p2: number, loneOuter: boolean
    if (oa !== ob && oa !== oc) { p0 = a; p1 = b; p2 = c; loneOuter = oa }
    else if (ob !== oa && ob !== oc) { p0 = b; p1 = c; p2 = a; loneOuter = ob }
    else { p0 = c; p1 = a; p2 = b; loneOuter = oc }
    const m01 = splitEdge(p0, p1)
    const m02 = splitEdge(p0, p2)
    if (loneOuter) {
      outer.push(p0, m01, m02)
      inner.push(m01, p1, p2, m01, p2, m02)
    } else {
      inner.push(p0, m01, m02)
      outer.push(m01, p1, p2, m01, p2, m02)
    }
  }
  if (!outer.length) {
    return { rockGeo: rockGeometry(v, useCavityAO, submerged), outerGeo: null }
  }

  yield
  const total = nextVert
  const positions = new Float32Array(total * 3)
  positions.set(bPos, 0); positions.set(ePos, baseCount * 3)
  const normals = new Float32Array(total * 3)
  normals.set(bNor, 0); normals.set(eNor, baseCount * 3)
  const volcanicF = new Float32Array(total)
  volcanicF.set(bVol, 0); volcanicF.set(eVol, baseCount)
  const skinF = new Float32Array(total)
  skinF.set(bSkin, 0); skinF.set(eSkin, baseCount)
  const occF = new Float32Array(total)
  occF.set(bOcc, 0); occF.set(eOcc, baseCount)
  const aoF = new Float32Array(total)
  aoF.set(bAo, 0); aoF.set(eAo, baseCount)
  const fillF = new Float32Array(total)
  fillF.set(bFill, 0); fillF.set(eFill, baseCount)
  const mouthF = new Float32Array(total)
  mouthF.set(bMouth, 0); mouthF.set(eMouth, baseCount)
  const glowF = new Float32Array(total)
  glowF.set(bGlow, 0); glowF.set(eGlow, baseCount)
  if (wrap) {
    // The inset has no bounce. Ramp both sources of cave light up from
    // zero on that exact shared edge, with no new fragment instructions.
    // The way to that edge along the stone, so that colour and light take their time on a steep wall as well.
    const toFront = new Float32Array(total).fill(FRONT_FLOOR)
    toFront.fill(0, baseCount)
    for (let turn = 0, moved = true; moved && turn < 8; turn++) {
      moved = false
      yield
      for (let k = 0; k < inner.length; k += 3) for (let e = 0; e < 3; e++) {
        const a = inner[k + e], b = inner[k + (e + 1) % 3]
        if (toFront[a] >= FRONT_FLOOR && toFront[b] >= FRONT_FLOOR) continue
        const way = Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2])
        if (toFront[a] + way < toFront[b]) { toFront[b] = toFront[a] + way; moved = true }
        else if (toFront[b] + way < toFront[a]) { toFront[a] = toFront[b] + way; moved = true }
      }
    }
    for (let i = 0; i < baseCount; i++) {
      const level = smoothstep(0.5, 0.85, normals[i * 3 + 1]), span = FRONT_BLEND + (FRONT_FLOOR - FRONT_BLEND) * level
      // Distance follows the wavy cut itself. outerScore falls over a whole throat
      // and would carry the ground much farther down a broad tunnel.
      skinF[i] = OUTER_ROCK_ISO * Math.max(0, 1 - toFront[i] / span)
      const inside = 1 - smoothstep(0, OUTER_ROCK_ISO, skinF[i])
      // Slower than the daylight goes, and slowest on the floor, which the bounce lights most: it grew lighter by half on the
      // way in. Counted from the stone's own edge, a throat behind the portal.
      fillF[i] *= inside * inside * (1 - level * (1 - smoothstep(throat, throat + FLOOR_FILL, wayIn[i])))
      mouthF[i] *= inside * inside
    }
  }

  const clippedVol: CavernVolume = {
    ...v,
    rock: {
      positions, normals, volcanic: volcanicF, skin: skinF, occlusion: occF,
      ao: aoF, fill: fillF, mouth: mouthF, glow: glowF, indices: new Uint32Array(inner),
    },
  }
  yield
  const rockGeo = rockGeometry(clippedVol, useCavityAO, submerged)
  yield
  // The stone's own light, which falls with the depth, is the light on the edge for both. A darker value of its own there
  // drew a ring round every mouth, with the cave lighter again behind it (#1364).
  const stoneLight = rockGeo.getAttribute('cavernData')
  if (wrap && placement.realHole) for (let i = 0; i < total; i++) stoneLight.setW(i, stoneLight.getW(i) + LAND_LIP)

  // Compact outer vertices so cavern-outer-rock carries only its own exterior rim geometry.
  const remap = new Int32Array(total).fill(-1)
  const order: number[] = []
  const outerIdx = new Uint32Array(outer.length)
  for (let i = 0; i < outer.length; i++) {
    if (i % (3 * MESH_BATCH) === 0) yield
    const vi = outer[i]
    let r = remap[vi]
    if (r < 0) { r = order.length; remap[vi] = r; order.push(vi) }
    outerIdx[i] = r
  }
  const oCount = order.length
  const oPos = new Float32Array(oCount * 3)
  const oNor = new Float32Array(oCount * 3)
  const oAo = new Float32Array(oCount)
  const cover = wrap ? new Float32Array(oCount) : undefined
  const oLight = wrap ? new Float32Array(oCount) : undefined, oVol = placement.realHole ? undefined : new Float32Array(oCount)
  // How far a lip over a pit has turned from its hill, by its depth across the slope, 0 at the cut: there the atlas knows only
  // the pit, so the shader cannot tell.
  const oTurn = oVol ? new Float32Array(oCount) : undefined
  const hillNormal = [0, 1, 0]
  // The lip's two edges: `rim`, where the cave's stone begins, and `hem`, the cells' outline where the hill goes on.
  const rim: number[] = [], hem: number[] = []
  const ground = placement.ground, step = sampler.data.cell, half = sampler.data.size / 2
  const hillAt = (x: number, z: number): number => samplePatch(ground, ground.heights, step, half, x, z, false)
  if (stoneWall && look === LOOK_ARCHIPELAGO) {
    const used = new Map<number, number>()
    for (let t = 0; t < outer.length; t += 3) for (let k = 0; k < 3; k++) {
      const a = outer[t + k], b = outer[t + (k + 1) % 3], key = Math.min(a, b) * 0x100000 + Math.max(a, b)
      used.set(key, (used.get(key) ?? 0) + 1)
    }
    yield
    const seen = new Set<number>()
    for (const [key, n] of used) if (n === 1) for (const vi of [Math.floor(key / 0x100000), key % 0x100000]) {
      if (seen.has(vi)) continue
      seen.add(vi)
      if (vi >= baseCount) rim.push(vi * 3)
      else if (Math.abs(hillAt(positions[vi * 3] + wx, positions[vi * 3 + 2] + wz) - positions[vi * 3 + 1]) < 0.5) hem.push(vi * 3)
    }
    yield
  }
  for (let i = 0; i < oCount; i++) {
    if (i % MESH_BATCH === 0) yield
    const vi = order[i], vi3 = vi * 3, i3 = i * 3
    oPos[i3] = positions[vi3]; oPos[i3 + 1] = positions[vi3 + 1]; oPos[i3 + 2] = positions[vi3 + 2]
    oNor[i3] = normals[vi3]; oNor[i3 + 1] = normals[vi3 + 1]; oNor[i3 + 2] = normals[vi3 + 2]
    // The atlas sees the top of the hill. Fade out its daylight under
    // the roof. Interior rock already receives its own cave occlusion.
    oAo[i] = aoF[vi]
    if (cover) cover[i] = vi >= baseCount ? 1 : 1 - smoothstep(OUTER_ROCK_ISO, 2 * OUTER_ROCK_ISO, outerScore[vi])
    if (oLight) oLight[i] = stoneLight.getY(vi)
    if (oVol) oVol[i] = volcanicF[vi]
    if (oTurn || cover) {
      const x = oPos[i3] + wx, z = oPos[i3 + 2] + wz
      const sx = (hillAt(x - step, z) - hillAt(x + step, z)) / (2 * step), sz = (hillAt(x, z - step) - hillAt(x, z + step)) / (2 * step)
      const turn = smoothstep(0.2, 1.2, (hillAt(x, z) - oPos[i3 + 1]) / Math.hypot(sx, 1, sz))
      // A land cave's lip has the hill's light on its outline too, and the stone's only as it goes under.
      if (oTurn) oTurn[i] = turn
      else if (cover && vi < baseCount) cover[i] *= turn
    }
    if (rim.length && vi < baseCount) {
      const x = oPos[i3], y = oPos[i3 + 1], z = oPos[i3 + 2]
      let toRim = Infinity, toHem = Infinity, nx = 0, ny = 0, nz = 0
      for (const e of rim) {
        const d = Math.hypot(x - positions[e], y - positions[e + 1], z - positions[e + 2]), w = 1 / (d * d * d + 0.05)
        toRim = Math.min(toRim, d); nx += normals[e] * w; ny += normals[e + 1] * w; nz += normals[e + 2] * w
      }
      for (const e of hem) toHem = Math.min(toHem, Math.hypot(x - positions[e], y - positions[e + 1], z - positions[e + 2]))
      // From the hill's slope to the rim's by the distance from the rim, never by the mesh's own corners, and all of the
      // hill's where the hill goes on. The border of sand and rock then lies where the noise puts it, as on the open hill.
      const reach = Math.min(toRim + toHem, LIP_TURN * (1 + LIP_WANDER * perlin((x + wx) * 0.19, (z + wz) * 0.19, 1383)))
      const turn = reach > 0 ? Math.max(0, 1 - toRim / reach) ** 2 : 1, hillY = hillAt(x + wx, z + wz)
      const sx = (hillAt(x + wx - step, z + wz) - hillAt(x + wx + step, z + wz)) / (2 * step)
      const sz = (hillAt(x + wx, z + wz - step) - hillAt(x + wx, z + wz + step)) / (2 * step)
      // Further under the hill, on a mouth's floor or a cheek, the surface is its own.
      const own = smoothstep(0.75, 2.5, hillY - y), up = Math.hypot(sx, 1, sz), rl = Math.hypot(nx, ny, nz) || 1
      for (const [k, h, r] of [[0, sx, nx], [1, 1, ny], [2, sz, nz]]) oNor[i3 + k] = (h / up * (1 - turn) + r / rl * turn) * (1 - own) + oNor[i3 + k] * own
      const l = Math.hypot(oNor[i3], oNor[i3 + 1], oNor[i3 + 2]) || 1
      oNor[i3] /= l; oNor[i3 + 1] /= l; oNor[i3 + 2] /= l
    }
    // Any other mouth's lip starts with the hill's slope and light as well, and turns to its own within a metre under the
    // hill: cut off with its own, it stood as a saw of cells round Obsidian's magma cave (#1364).
    if (cover && !placement.realHole && !rim.length && vi < baseCount) {
      const x = oPos[i3] + wx, y = oPos[i3 + 1], z = oPos[i3 + 2] + wz, turned = oTurn ? oTurn[i] : 1
      if (turned < 1 && y > floorAt(placement, toLocal(placement, x, z, local).s) + MOUTH_FLOOR) {
        const sx = (hillAt(x - step, z) - hillAt(x + step, z)) / (2 * step), sz = (hillAt(x, z - step) - hillAt(x, z + step)) / (2 * step)
        const up = Math.hypot(sx, 1, sz)
        cover[i] *= turned
        for (const [k, h] of [[0, sx], [1, 1], [2, sz]]) oNor[i3 + k] = (h / up) * (1 - turned) + oNor[i3 + k] * turned
        const l = Math.hypot(oNor[i3], oNor[i3 + 1], oNor[i3 + 2]) || 1
        for (const k of [0, 1, 2]) oNor[i3 + k] /= l
      }
    }
    // The floor of a land cave's mouth crosses the hill's own ground in front of it. In the open the two are one
    // surface and take one light: the hill's daylight, down to 1.5 m under the hill, and the hill's slope. The ground is
    // painted by its slope, so the floor's own comes in slowly behind the crossing: half a metre down it is a gentle
    // bank's, and level some metres further in. In one step it drew a red line across the grey of Fire's mouths.
    if (!cover || !placement.realHole || oNor[i3 + 1] <= 0.3) continue
    const x = oPos[i3] + wx, y = oPos[i3 + 1], z = oPos[i3 + 2] + wz
    if (y > floorAt(placement, toLocal(placement, x, z, local).s) + MOUTH_FLOOR) continue
    const under = Math.max(0, sampler.heightAt(x, z) - y), inward = Math.sqrt(2 * under)
    if (inward >= BANK_REACH) continue
    const level = smoothstep(0.3, 0.8, oNor[i3 + 1]), clear = 1 - cover[i]
    cover[i] *= 1 - level * (1 - smoothstep(0, 1.5, under))
    terrainNormalAt(sampler.data, x, z, hillNormal, 0)
    const steep = Math.max(1e-6, Math.hypot(hillNormal[0], hillNormal[2]) / hillNormal[1])
    // Snow lies the same on any gentle slope: there the lean only drew a dark band before the sill.
    const bank = look === LOOK_GLACIAL ? 0 : clear * Math.min(1, BANK_TILT * Math.sqrt(1 - inward / BANK_REACH) / steep)
    const lean = level * (1 + (bank - 1) * smoothstep(0, 0.5, under)), up = oNor[i3 + 1]
    for (const k of [0, 2]) oNor[i3 + k] = (oNor[i3 + k] / up) * (1 - lean) + (hillNormal[k] / hillNormal[1]) * lean
    const l = Math.hypot(oNor[i3], 1, oNor[i3 + 2])
    oNor[i3] /= l; oNor[i3 + 1] = 1 / l; oNor[i3 + 2] /= l
  }
  if (cover && !rim.length) {
    const used = new Map<number, number>(), near: number[][] = Array.from({ length: oCount }, () => []), free = new Uint8Array(oCount)
    for (let t = 0; t < outerIdx.length; t += 3) for (let k = 0; k < 3; k++) {
      const a = outerIdx[t + k], b = outerIdx[t + (k + 1) % 3], key = Math.min(a, b) * 0x100000 + Math.max(a, b)
      used.set(key, (used.get(key) ?? 0) + 1)
    }
    yield
    for (let i = 0; i < oCount; i++) {
      const x = oPos[i * 3] + wx, y = oPos[i * 3 + 1], z = oPos[i * 3 + 2] + wz
      if (hillAt(x, z) - y < BROW_DEEP && y > floorAt(placement, toLocal(placement, x, z, local).s) + MOUTH_FLOOR) free[i] = 1
    }
    // The edges against the hill and against the cave's own stone keep the slope both sides share.
    for (const [key, n] of used) {
      const a = Math.floor(key / 0x100000), b = key % 0x100000
      if (n === 1) free[a] = free[b] = 0
      else { near[a].push(b); near[b].push(a) }
    }
    yield
    for (let round = 0; round < BROW_ROUNDS; round++) {
      const was = oNor.slice()
      for (let i = 0; i < oCount; i++) if (free[i]) {
        const sum = [was[i * 3], was[i * 3 + 1], was[i * 3 + 2]]
        for (const j of near[i]) for (const k of [0, 1, 2]) sum[k] += was[j * 3 + k]
        const l = Math.hypot(sum[0], sum[1], sum[2]) || 1
        for (const k of [0, 1, 2]) oNor[i * 3 + k] = sum[k] / l
      }
      yield
    }
  }
  const outerGeo = yield* insetGeometry('cavern-outer-rock', oPos, oNor, outerIdx, sampler, wx, wz, oAo, cover, oLight, wrap && Boolean(placement.realHole), oVol, oTurn)
  if (!wrap) return { rockGeo, outerGeo }
  // The hill's insets cast no shadow, so the arch lost its own when the hill's ground took it over (#1364). Its
  // walls and roof, all of the lip that is not the hill's old surface, stay in the rock's shadow.
  const casts = (v: number) => v >= baseCount || bSkin[v] * smoothstep(-0.28, 0.08, bNor[v * 3 + 1]) < OUTER_ROCK_ISO
  const lipShadow: number[] = []
  for (let i = 0; i < outer.length; i += 3) {
    if (i % (3 * MESH_BATCH) === 0) yield
    if (casts(outer[i]) && casts(outer[i + 1]) && casts(outer[i + 2])) lipShadow.push(outer[i], outer[i + 1], outer[i + 2])
  }
  // Use the hill shader itself on the stone side too. Only triangles touching
  // the fade need its paint. Copy the shared edge's complete inset frame,
  // including the slope corrections above, and use stone light farther in.
  const paintIndex: number[] = [], corners: number[] = []
  const compact = new Int32Array(total).fill(-1)
  for (let k = 0; k < inner.length; k += 3) {
    if (k % (3 * MESH_BATCH) === 0) yield
    if (!(skinF[inner[k]] || skinF[inner[k + 1]] || skinF[inner[k + 2]])) continue
    for (let j = k; j < k + 3; j++) {
      const v = inner[j]
      if (compact[v] < 0) { compact[v] = corners.length; corners.push(v) }
      paintIndex.push(compact[v])
    }
  }
  if (!paintIndex.length) return { rockGeo, outerGeo, lipShadow }
  const xyz = new Float32Array(corners.length * 3), frames = new Float32Array(corners.length * 4)
  const edgeFrame = outerGeo.getAttribute('insetFrame')
  const lampShare = new Float32Array(corners.length)
  const snow = placement.realHole && look === LOOK_GLACIAL
  const start = snow ? OUTER_ROCK_ISO * LIP_FADE.startSnow : 0
  const end = OUTER_ROCK_ISO * (LIP_FADE.end + (snow ? LIP_FADE.extraSnow : 0))
  for (let i = 0; i < corners.length; i++) {
    if (i % MESH_BATCH === 0) yield
    const v = corners[i], edge = remap[v]
    // Match rockMaterial's hill alpha. The stone supplies the rest of the beam.
    lampShare[i] = smoothstep(start, end, skinF[v])
    for (let j = 0; j < 3; j++) {
      xyz[3 * i + j] = positions[3 * v + j]
      frames[4 * i + j] = edge >= 0 ? edgeFrame.array[4 * edge + j] : normals[3 * v + j]
    }
    const light = 2 * Math.round(stoneLight.getY(v) * 255)
    frames[4 * i + 3] = edge >= 0 ? edgeFrame.getW(edge) : placement.realHole ? -light
      : light + 512 * Math.round(volcanicF[v] * 15) + 8192 * 7
  }
  const paint = new THREE.BufferGeometry()
  paint.name = 'cavern-paint'
  paint.userData.lampShare = lampShare
  paint.setAttribute('position', new THREE.BufferAttribute(xyz, 3))
  paint.setAttribute('insetFrame', new THREE.BufferAttribute(frames, 4))
  paint.setIndex(new THREE.BufferAttribute(new Uint32Array(paintIndex), 1))
  paint.computeBoundingSphere()
  return { rockGeo, outerGeo, lipShadow, paint }
}

/** A lip further than this from its hill's cut edge is not that edge's, metres. The far level's corners are 2 m apart. */
const EDGE_REACH = 1.5

/**
 * Give the hill's cut edge the slope of the lip that goes on from it (#1364). The two are different meshes, and the lip's
 * corners lie anywhere but on the cut: between them it had turned 12 to 19 degrees from the hill already, and a low sun
 * drew that step as a bright line round the arch. Now the hill turns down over its last metre, and the light runs on.
 */
function* bendToLip(hill: THREE.BufferGeometry, rim: Uint32Array, lip: THREE.BufferGeometry): Generator<void> {
  const at = hill.getAttribute('position').array, frame = hill.getAttribute('insetFrame').array as Float32Array
  const p = lip.getAttribute('position').array, n = lip.getAttribute('insetFrame').array, ix = lip.getIndex()!.array
  const q = new THREE.Vector3(), near = new THREE.Vector3(), hit = new THREE.Vector3(), w = new THREE.Vector3(), t = new THREE.Triangle()
  let done = 0
  for (const v of new Set(rim)) {
    if (++done % 16 === 0) yield
    q.fromArray(at, v * 3)
    let best = EDGE_REACH * EDGE_REACH, face = -1
    for (let i = 0; i < ix.length; i += 3) {
      const a = ix[i] * 3
      if (Math.abs(p[a] - q.x) > 5 || Math.abs(p[a + 1] - q.y) > 5 || Math.abs(p[a + 2] - q.z) > 5) continue
      t.a.fromArray(p, a); t.b.fromArray(p, ix[i + 1] * 3); t.c.fromArray(p, ix[i + 2] * 3)
      const far = t.closestPointToPoint(q, near).distanceToSquared(q)
      if (far < best) { best = far; face = i; hit.copy(near) }
    }
    if (face < 0) continue
    t.a.fromArray(p, ix[face] * 3); t.b.fromArray(p, ix[face + 1] * 3); t.c.fromArray(p, ix[face + 2] * 3)
    if (!t.getBarycoord(hit, w)) continue
    q.set(0, 0, 0)
    for (const [k, share] of [w.x, w.y, w.z].entries()) for (const [d, axis] of (['x', 'y', 'z'] as const).entries()) q[axis] += n[ix[face + k] * 4 + d] * share
    if (q.lengthSq() < 1e-6) continue
    q.normalize().toArray(frame, v * 4)
  }
}

export class Caverns implements System {
  private readonly group = new THREE.Group()
  private readonly entries: CavernEntry[] = []
  private readonly view = new CavernView()
  private cameraLed = false
  private readonly placedRotation = new THREE.Quaternion()
  private readonly placedProjection = new THREE.Matrix4()
  /** Caves of this world still to build. A cave leaves when its entry is made. */
  private pendingFar: CavernPlacement[] = []
  /** The build of `pendingFar`, stopped between two pieces, and the cave it is in the middle of. */
  private farWork: Generator<SliceStep, void> | null = null
  private farNow: CavernPlacement | null = null
  private warmRevision = 0
  /** The cave finds' material (#724). */
  private findMat: THREE.MeshStandardNodeMaterial | null = null
  private drawDistance = 1600
  private hasVolcanoChamber = false
  private nearTouchSeq = 0
  /** What the last rebuild made, for diagnostics and the capture tool. */
  stats: CavernStats = { count: 0, near: 0, far: 0, collider: 0, ms: 0 }

  /** Number of caverns whose 1 m near-mesh and Rapier trimesh collider are currently resident. */
  get nearBuiltCount(): number {
    let n = 0
    for (let i = 0; i < this.entries.length; i++) {
      if (this.entries[i].near !== null) n++
    }
    return n
  }

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera | undefined,
    private readonly look: TerrainMaterial,
    /** The world's cave rock (rockMaterial.ts). Not owned here. */
    private readonly caveRock: CaveRock,
    private readonly lazyNear: boolean = Boolean(camera),
    /** Defer non-nearest cavern far volumes from synchronous boot into warmCpuDuringBatch() (#151). */
    private readonly deferFar: boolean = false,
    /**
     * The clipmap's own ground material, or null. On Sierra worlds a cavern's hill surface and the
     * outer faces of its rock wear it as insets (clipmapField.ts, `clipmapInset`): the granite, snow
     * and fog round a cave mouth are the slope's own, from the one terrain pipeline, with nothing
     * more to compile (#762). Other worlds keep the shipped look.
     */
    private readonly groundMaterial: () => THREE.Material | null = () => null,
    /** The caller runs `rebuildSteps()` itself, a piece at a time. */
    deferBuild = false,
  ) {
    this.group.name = 'caverns'
    // Placed once and re-seated across the seam in update(): kept out of the per-render matrix walk (staticMatrix.ts).
    freezeMatrix(this.group)
    scene.add(this.group)
    if (!deferBuild) this.rebuild()
  }

  /** The terrain made its materials anew (a clipmap rebuild): every mesh wearing the ground takes the new one. */
  refreshGroundMaterial(): void {
    const material = this.groundMaterial()
    if (!material) return
    this.group.traverse(o => { if (o.userData.clipmapInset) (o as THREE.Mesh).material = material })
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = metres
  }

  /** After camera placement, share rock visibility at either detail level with interior props.
   * Pending caverns stay visible. Use the original placement from data.caverns. */
  interiorVisible(placement: CavernPlacement): boolean {
    for (const e of this.entries) {
      if (e.placement === placement || (e.placement.centreX === placement.centreX && e.placement.centreZ === placement.centreZ)) return e.far.rock.visible || !!e.near?.rock.visible
    }
    return true
  }

  /**
   * The rock at a cave's mouth that wears the outdoor ground, at the level on screen, for the headlights that light
   * it (#1028). Metres from the placement's centre, heights of the world; `insetFrame` holds the normals.
   */
  mouthRock(c: CavernPlacement): THREE.BufferGeometry | null {
    for (const e of this.entries) {
      // By the cave's middle: a stroke hands over the same caves as new objects (#542).
      if (e.placement.centreX !== c.centreX || e.placement.centreZ !== c.centreZ) continue
      const rock = e.near?.rock.visible ? e.near.rock : e.far.rock.visible ? e.far.rock : null
      if (rock) {
        const [outer, paint] = outerOf(rock)
        if (outer) return paint ? lampSurface(outer.geometry, paint.geometry) : outer.geometry
      }
      return null
    }
    return null
  }

  /** By the cave's middle: a stroke hands over the same caves as new objects (#542). */
  private readonly interiorFits = new Map<string, (rock: THREE.Mesh) => void>()

  /** Fit small residents when rock is prepared, before it enters the scene. */
  watchInterior(placement: CavernPlacement, fit: (rock: THREE.Mesh) => void) {
    const cave = middleOf(placement)
    this.interiorFits.set(cave, fit)
    const entry = this.entries.find(e => middleOf(e.placement) === cave)
    if (entry) fit(entry.near?.rock ?? entry.far.rock)
    return () => { if (this.interiorFits.get(cave) === fit) this.interiorFits.delete(cave) }
  }

  private disposePrepared(prepared: PreparedNearMeshes | null): void {
    if (!prepared) return
    prepared.near.ground.geometry.dispose()
    prepared.near.rock.geometry.dispose()
    prepared.near.rock.children.forEach(disposeChild)
    retire(prepared.near.ground, prepared.near.rock)
    if (prepared.wonders) {
      prepared.wonders.dispose()
      retire(prepared.wonders)
    }
  }

  /** The meshes of a build that is given up, whole or half made. */
  private disposeMeshes(pending: Pick<PendingNearBuild, 'preparing' | 'prepared'>): void {
    pending.preparing?.return?.(undefined as never)
    this.disposePrepared(pending.prepared)
  }

  /** Give up the 1 m build under way, with whatever it has made. */
  private dropPendingBuild(): void {
    const pending = this.pendingBuild
    if (!pending) return
    this.disposeMeshes(pending)
    pending.surface?.remove()
    this.pendingBuild = null
  }

  /** The same for a cave that is still close: its tiles are kept for when the vehicle comes back. */
  private setPendingAside(out: number, by: number): void {
    const { entry, volume, surface, wx, wz } = this.pendingBuild!
    if (volume && entry.near === null && out <= HELD_MARGIN && this.placeFor(out)) {
      this.held.set(entry, { volume, surface: surface ?? new CaveSurface(this.world, volume.collider, wx, wz), out, by })
      this.pendingBuild!.surface = null
    }
    this.dropPendingBuild()
  }

  /** True when a cave `out` m away can have a place among the held ones, which may take that of one much further off. */
  private placeFor(out: number): boolean {
    if (this.held.size < HELD_CAP) return true
    let last: CavernEntry | null = null, lastOut = out + HELD_SWAP
    for (const [e, h] of this.held) if (h.out > lastOut) { last = e; lastOut = h.out }
    if (last) this.letGo(last)
    return last !== null
  }

  private letGo(entry: CavernEntry): void {
    this.held.get(entry)?.surface.remove()
    this.held.delete(entry)
  }

  /** Take over what was made of this cave ahead of its ring. */
  private takeHeld(entry: CavernEntry): HeldSurface | undefined {
    const held = this.held.get(entry)
    this.held.delete(entry)
    return held
  }

  private removeColliders(entry: CavernEntry): void {
    entry.coarse?.remove()
    entry.coarse = null
    entry.surface?.remove()
    entry.surface = null
  }

  private clear(): void {
    this.warmRevision++
    this.cancelLate?.()
    this.cancelLate = null
    this.lateOwed = true
    this.findsEntered = NaN
    this.lateWait = 0
    this.pendingFar.length = 0
    this.cancelRedo()
    this.farWork = this.farNow = null
    this.dropPendingBuild()
    for (const entry of this.held.keys()) this.letGo(entry)
    this.heldUnderWay = false
    this.hasDeferredNear = false
    this.nonUrgentRanThisFrame = false
    for (const entry of this.entries) this.removeEntry(entry)
    if (this.findWarm?.parent === this.group) this.group.remove(this.findWarm)
    this.shadowWarm?.removeFromParent()
    this.deepFalls?.clear()
    this.fallsEntered = NaN
    this.entries.length = 0
    this.hasVolcanoChamber = false
    this.placedInvR = NaN
  }

  /** Take one cavern out of the world, both levels, its finds and its collider. */
  private removeEntry(entry: CavernEntry): void {
    this.evictNear(entry)
    this.letGo(entry)
    this.group.remove(entry.far.ground, entry.far.rock)
    entry.far.ground.geometry.dispose()
    entry.far.rock.geometry.dispose()
    entry.far.rock.children.forEach(disposeChild)
    retire(entry.far.ground, entry.far.rock)
    this.stats.far -= entry.farTris
    this.stats.count--
  }

  /** Procedural interior wonders currently built for nearby caverns (#805, diagnostics and tests). */
  wonderMeshes(): readonly CavernWondersObject[] {
    const out: CavernWondersObject[] = []
    for (let i = 0; i < this.entries.length; i++) {
      const m = this.entries[i].wonders
      if (m) out.push(m)
    }
    return out
  }

  /** The colony can use a bare roof immediately. An unbuilt roof is still unknown. */
  hangingRoots(c: CavernPlacement): CavernWondersObject['hangingRoots'] | undefined {
    // By its middle: a cave that stands through a stroke of a brush keeps the placement it was built from (#542).
    const cave = middleOf(c), entry = this.entries.find(e => middleOf(e.placement) === cave)
    return entry?.near ? entry.wonders?.hangingRoots ?? [] : undefined
  }

  private *buildLevelMeshes(
    volume: CavernVolume,
    placement: CavernPlacement,
    voxel: number,
    wx: number,
    wz: number,
    visible = true,
    submerged = false,
    addToGroup = true,
    finds?: readonly CaveFind[],
  ): Generator<void, CavernLevel> {
    const isMobile = resolvedQualityProfile() === 'mobile'
    // With terrain.clipmap active on both Desktop and Mobile, reuse caveRock.material with skin=1
    // and pre-carve #428 cavity AO so cold entry avoids compiling a redundant 144 KB non-clipmap
    // fragment_terrain pipeline (#151, #662) while matching surrounding cliff shading seamlessly.
    const useCaveRock = terrainClipmap.value > 0
    const useCavityAO = terrainCavityAO.value > 0.5
    const receiveShadow = !isMobile
    // Every world's carved caverns wear the terrain's own ground graph on their floor and outer rock
    // (the clipmap's material, as insets: one shared pipeline), so a cave's rim matches its hill's
    // texture, shadow and fog on every planet (#762).
    const meshGround = this.groundMaterial()
    const ground = meshGround
      ? new THREE.Mesh(yield* insetGeometry('cavern-ground', volume.ground.positions, volume.ground.normals, volume.ground.indices, this.sampler, wx, wz, volume.ground.ao), meshGround)
      : new THREE.Mesh(groundGeometry(volume, useCaveRock, useCavityAO), useCaveRock ? this.caveRock.material : this.look.material)
    if (meshGround) ground.userData.clipmapInset = 1
    let rockGeo: THREE.BufferGeometry
    let outerGeo: THREE.BufferGeometry | null = null
    let paint: THREE.BufferGeometry | undefined
    let lipShadow: number[] | undefined
    if (meshGround) {
      const split = yield* buildSplitRockGeometries(volume, placement, this.sampler, wx, wz, useCavityAO, submerged)
      rockGeo = split.rockGeo
      outerGeo = split.outerGeo
      paint = split.paint
      if (outerGeo && volume.rim) yield* bendToLip(ground.geometry, volume.rim, outerGeo)
      lipShadow = split.lipShadow
    } else {
      rockGeo = rockGeometry(volume, useCavityAO, submerged)
    }
    if (placement.realHole && !submerged && (!meshGround || placement.yetiSanctuary)) {
      shadeEntrance(rockGeo, placement)
    }
    if (placement.yetiSanctuary) {
      shapeYetiVault(rockGeo, placement)
      // Marks the hall's stone, whose floor is open ground in front of the mouth (rockMaterial.ts, #1844).
      const light = rockGeo.getAttribute('cavernData')
      if (placement.realHole && !submerged) for (let i = 0; i < light.count; i++) light.setW(i, light.getW(i) + 2 * LAND_LIP)
    }
    if (finds?.length) raiseCrystalBeds(rockGeo, finds)
    const rock = new THREE.Mesh(rockGeo, this.caveRock.material)
    if (outerGeo && meshGround) {
      const child = new THREE.Mesh(outerGeo, meshGround)
      child.name = `cavern-outer-rock-${voxel}m`
      child.userData.clipmapInset = 3
      // Match clipmap & RTIN shadow flags so cavern insets share the single compiled terrain
      // pipeline instead of compiling a duplicate ~225 KB fragment_terrain + 16 KB shadow pass.
      child.castShadow = false
      child.receiveShadow = true
      freezeMatrix(child)
      rock.add(child)
      if (paint) {
        // Same transform and depth as the rock. Draw the hill first in the
        // opaque pass so even the light, fog and lamps blend at this surface.
        const coat = new THREE.Mesh(paint, meshGround)
        coat.name = `cavern-paint-${voxel}m`
        coat.userData.clipmapInset = 3
        coat.receiveShadow = true
        coat.renderOrder = rock.renderOrder - 1
        freezeMatrix(coat)
        rock.add(coat)
        rock.userData.mouthPaint = true
      }
    }
    let parts: RockPart[] | undefined
    for (const mesh of [ground, rock]) {
      const usesClipmap = mesh === ground && Boolean(meshGround)
      // The hill casts through terrainShade. Keep local rock shadows for the desktop interior.
      mesh.castShadow = mesh === rock ? receiveShadow && voxel === cellOf(placement) : !usesClipmap
      if (mesh === rock && mesh.castShadow && lipShadow?.length) castAlso(rock, lipShadow)
      mesh.receiveShadow = usesClipmap ? true : receiveShadow
      if (mesh === rock && placement.deep) {
        parts = yield* cutRockSteps(rock, openingsOf(placement).filter(o => o.outX || o.outZ).map(o => ({ x: o.x - placement.centreX, z: o.z - placement.centreZ })))
        for (const part of parts) { freezeMatrix(part); rock.add(part) }
      }
      mesh.visible = visible
      mesh.position.set(wx, 0, wz)
      mesh.updateMatrix()
      mesh.updateMatrixWorld(true)
      freezeMatrix(mesh)
      if (addToGroup) this.group.add(mesh)
    }
    ground.name = `cavern-ground-${voxel}m`
    rock.name = `cavern-rock-${voxel}m`
    return { ground, rock, parts, rockProfile: placement.yetiSanctuary ? rockProfile(rockGeo, outerGeo) : undefined }
  }

  private evictNear(entry: CavernEntry): void {
    if (this.pendingBuild?.entry === entry) this.dropPendingBuild()
    if (entry.near) {
      this.group.remove(entry.near.ground, entry.near.rock)
      entry.near.ground.geometry.dispose()
      entry.near.rock.geometry.dispose()
      entry.near.rock.children.forEach(disposeChild)
      retire(entry.near.ground, entry.near.rock)
      entry.near = null
    }
    if (entry.wonders) {
      entry.unregisterWondersSkip?.()
      entry.unregisterWondersSkip = null
      this.group.remove(entry.wonders)
      entry.wonders.dispose()
      retire(entry.wonders)
      entry.wonders = null
    }
    this.removeColliders(entry)
    this.stats.near = Math.max(0, this.stats.near - entry.nearTris)
    this.stats.collider = Math.max(0, this.stats.collider - entry.colliderTris)
    entry.nearTris = 0
    entry.colliderTris = 0
    this.placedCamX = NaN
  }

  private hasActiveMoverInside(entry: CavernEntry, movers?: readonly RAPIER.RigidBody[]): boolean {
    if (!movers || movers.length === 0) return false
    const size = this.sampler.data.size, half = size * 0.5, invSize = 1 / size
    const c = entry.placement
    const occR = c.clearRadius + URGENT_COLLIDER_MARGIN
    const occRSq = occR * occR
    for (let j = 0; j < movers.length; j++) {
      const body = movers[j]
      if (!body.isValid()) continue
      const t = body.translation()
      if (!Number.isFinite(t.x + t.z)) continue
      const relX = c.centreX - t.x, relZ = c.centreZ - t.z
      const wx = relX >= -half && relX < half ? c.centreX : c.centreX - size * Math.floor(relX * invSize + 0.5)
      const wz = relZ >= -half && relZ < half ? c.centreZ : c.centreZ - size * Math.floor(relZ * invSize + 0.5)
      const dx = wx - t.x, dz = wz - t.z
      if (dx * dx + dz * dz <= occRSq) return true
    }
    return false
  }

  private occupied(entry: CavernEntry, px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): boolean {
    const c = entry.placement, size = this.sampler.data.size
    const dx = wrapDelta(px, c.centreX, size), dz = wrapDelta(pz, c.centreZ, size)
    return dx * dx + dz * dz <= (c.clearRadius + URGENT_COLLIDER_MARGIN) ** 2 || this.hasActiveMoverInside(entry, movers)
  }

  /**
   * Metres from a finished cave's edge to the player, or to a bot or guest who needs it more. Their ring is
   * narrower than the player's, so theirs count as that much further.
   */
  private useOf(entry: CavernEntry, px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): number {
    const c = entry.placement, size = this.sampler.data.size
    let use = Math.hypot(wrapDelta(px, c.centreX, size), wrapDelta(pz, c.centreZ, size))
    for (let j = 0; movers && j < movers.length; j++) {
      if (!movers[j].isValid()) continue
      const t = movers[j].translation(), d = Math.hypot(wrapDelta(t.x, c.centreX, size), wrapDelta(t.z, c.centreZ, size)) + PLAYER_RING - MOVER_BUILD_MARGIN
      if (d < use) use = d
    }
    return use - c.clearRadius
  }

  /**
   * True when a cave whose edge is `out` metres from the vehicle may be finished under NEAR_LRU_CAP (#1130): while
   * there is a place, or another cave is well past its ring. Otherwise it waits, unless the vehicle is about to
   * enter it; then the one farthest from its edge goes. Distances are to the edge, not the centre: by the centre
   * a large cave lost to a small one no nearer, and the two took turns.
   */
  private canEvictFor(out: number, px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): boolean {
    if (!this.lazyNear || this.nearBuiltCount < NEAR_LRU_CAP) return true
    let farthest = -Infinity
    for (const e of this.entries) if (e.near && !this.occupied(e, px, pz, movers)) farthest = Math.max(farthest, this.useOf(e, px, pz, movers))
    if (farthest > PLAYER_RING + RING_KEEP) return true
    // Two caves close together do not take turns either, but one the vehicle is in never waits for that.
    return out <= URGENT_COLLIDER_MARGIN && farthest > out + (out > 0 ? ENTRY_LEAD : 0)
  }

  /**
   * Keep to NEAR_LRU_CAP finished caves (#705): of those well past their ring the one longest out of use goes, else
   * the one farthest from its edge. Never `keep`, nor one with a vehicle in it.
   */
  private enforceNearLru(keep: CavernEntry, px: number, pz: number, movers?: readonly RAPIER.RigidBody[], cap = NEAR_LRU_CAP): void {
    if (!this.lazyNear) return
    while (this.nearBuiltCount > cap) {
      let past: CavernEntry | null = null, farthest: CavernEntry | null = null, use = -Infinity
      for (const e of this.entries) {
        if (e === keep || !e.near || this.occupied(e, px, pz, movers)) continue
        const u = this.useOf(e, px, pz, movers)
        if (u > use) { use = u; farthest = e }
        if (u > PLAYER_RING + RING_KEEP && (!past || e.lastUsedTick < past.lastUsedTick)) past = e
      }
      const chosen = past ?? farthest
      if (!chosen) break
      this.evictNear(chosen)
    }
  }

  private ensureNear(
    entry: CavernEntry,
    wx: number,
    wz: number,
    markCurve = true,
    movers?: readonly RAPIER.RigidBody[],
  ): void {
    if (entry.near !== null) {
      entry.lastUsedTick = ++this.nearTouchSeq
      return
    }
    if (this.pendingBuild?.entry === entry) {
      this.finishPendingBuild(wx, wz, markCurve, movers)
      return
    }
    const held = this.takeHeld(entry)
    const c = entry.placement
    const volume = held?.volume ?? this.fromWorker?.takeFull(this.sampler.data, c)
      ?? (c.yetiSanctuary ? drain(cavernVolumeSteps(this.sampler.data, c, nearVoxel(c), 1.5)) : buildCavernVolume(this.sampler.data, c, cellOf(c)))
    const wondersPlan = planCavernWonders(this.sampler.data, c, volume)
    this.attachNear(entry, volume, wondersPlan, wx, wz, markCurve, movers, null, held?.surface)
  }

  private finishPendingBuild(
    wx: number,
    wz: number,
    markCurve: boolean,
    movers?: readonly RAPIER.RigidBody[],
  ): void {
    const pending = this.pendingBuild
    if (!pending) return
    this.pendingBuild = null
    if (pending.entry.near !== null) {
      this.disposeMeshes(pending)
      pending.surface?.remove()
      pending.entry.lastUsedTick = ++this.nearTouchSeq
      return
    }
    const c = pending.entry.placement
    const volume = pending.volume ?? this.fromWorker?.takeFull(this.sampler.data, c)
      ?? pending.stepper?.finish()
      ?? (c.yetiSanctuary ? drain(cavernVolumeSteps(this.sampler.data, c, nearVoxel(c), 1.5)) : buildCavernVolume(this.sampler.data, c, cellOf(c)))
    const wondersPlan = pending.wondersPlan ?? planCavernWonders(this.sampler.data, pending.entry.placement, volume)
    const prepared = pending.preparing ? drain(pending.preparing) : pending.prepared
    this.attachNear(pending.entry, volume, wondersPlan, wx, wz, markCurve, movers, prepared, pending.surface)
  }

  /**
   * Build the 1 m near visual meshes and dripstone off-scene so
   * mesh/split work runs on its own frame separate from Rapier trimesh BVH construction (#408).
   */
  private *prepareNearMeshes(
    entry: CavernEntry,
    volume: CavernVolume,
    wondersPlan: CavernWondersPlan | null,
    wx: number,
    wz: number,
  ): Generator<void, PreparedNearMeshes> {
    const submerged = isSubmergedCavern(entry.placement), c = entry.placement
    // Before any mesh is made: given up between two of them, nothing is left behind.
    const finds = hasMinerals(c) ? yield* caveFindsSteps(this.sampler.data, c, volume) : []
    const near = yield* this.buildLevelMeshes(volume, entry.placement, cellOf(entry.placement), wx, wz, !this.lazyNear, submerged, false, finds)
    this.interiorFits.get(middleOf(entry.placement))?.(near.rock)
    const sunShare = entry.far.ground.userData.caveSunShare
    if (sunShare !== undefined) {
      near.ground.userData.caveSunShare = sunShare
      near.rock.userData.caveSunShare = sunShare
    }
    const mouthSky = entry.far.ground.userData.caveMouthSky
    if (mouthSky !== undefined) {
      near.ground.userData.caveMouthSky = mouthSky
      near.rock.userData.caveMouthSky = mouthSky
    }
    let whole = false
    try {
      let wonders: CavernWondersObject | null = null
      if (wondersPlan && (wondersPlan.ready || (this.fromWorker && wondersPlan.waiting) || wondersPlan.speleothems.length || finds.length || c.mineralPool)) {
        if (!this.findMat) this.findMat = createCaveFindMaterial(this.caveRock.sunOnGround)
        const builtWonders = yield* cavernWondersSteps(wondersPlan, this.findMat, wx, wz, !this.lazyNear, finds, volume, near.rock, this.fromWorker)
        if (builtWonders.drawCalls > 0) {
          wonders = builtWonders
        } else {
          builtWonders.dispose()
        }
      }
      whole = true
      return { near, wonders, wx, wz }
    } finally {
      // The stone is made in pieces, and the cave can be given up between two of them.
      if (!whole) this.disposePrepared({ near, wonders: null, wx, wz })
    }
  }

  /**
   * Switch the 2 m surface on as a vehicle comes into the urgent ring, so that roof and walls are solid
   * from that step on (#408). Its tiles were made on the way; for a vehicle that has just appeared here
   * the rest of them are made now. True when this call switched it on.
   */
  private showCoarse(
    entry: CavernEntry,
    wx: number,
    wz: number,
    px: number,
    pz: number,
    movers?: readonly RAPIER.RigidBody[],
  ): boolean {
    if (entry.coarse?.solid) {
      entry.colX = wx
      entry.colZ = wz
      entry.coarse.place(wx, wz)
      return false
    }
    if (!entry.farCollider) return false
    // If every full-detail place is occupied, the extra vehicle still gets solid ground.
    if (this.lazyNear && this.solidCaves >= NEAR_LRU_CAP) this.enforceNearLru(entry, px, pz, movers, NEAR_LRU_CAP - 1)
    entry.coarse ??= new CaveSurface(this.world, entry.farCollider, wx, wz, COARSE_TILE)
    entry.coarse.show(wx, wz)
    entry.colX = wx
    entry.colZ = wz
    return true
  }

  private attachNear(
    entry: CavernEntry,
    volume: CavernVolume,
    wondersPlan: CavernWondersPlan | null,
    wx: number,
    wz: number,
    markCurve = true,
    movers?: readonly RAPIER.RigidBody[],
    prepared: PreparedNearMeshes | null = null,
    surface: CaveSurface | null = null,
  ): void {
    if (entry.near !== null) {
      this.disposePrepared(prepared)
      surface?.remove()
      entry.lastUsedTick = ++this.nearTouchSeq
      return
    }
    const stone = wondersPlan?.ready
    if (stone && this.fromWorker && overlapsColumn(stone, this.driverX - wx, this.driverZ - wz)) {
      this.disposePrepared(prepared)
      prepared = null
      wondersPlan = planCavernWonders(this.sampler.data, entry.placement, { ...volume, hall: undefined })
      wondersPlan.deferred = stone
    }
    const pack = prepared ?? drain(this.prepareNearMeshes(entry, volume, wondersPlan, wx, wz))
    const { near, wonders } = pack
    if (pack.wx !== wx || pack.wz !== wz) {
      for (const mesh of [near.ground, near.rock]) {
        mesh.position.set(wx, 0, wz)
        mesh.updateMatrix()
        mesh.updateMatrixWorld(true)
      }
      if (wonders) {
        wonders.position.set(wx, 0, wz)
        wonders.updateMatrix()
        wonders.updateMatrixWorld(true)
      }
    }
    this.group.add(near.ground, near.rock)
    entry.near = near
    entry.portalApproach = false
    entry.lastUsedTick = ++this.nearTouchSeq
    // Lazily materialize procedural interior wonders sharing the precompiled cave-finds pipeline (#805).
    if (wonders) {
      this.group.add(wonders)
      entry.wonders = wonders
      const spring = wonders.spring, pool = entry.placement.mineralPool
      // The sun moves even when the camera and its visibility list stand still.
      if (spring && pool && spring.userData.reflection) {
        spring.onBeforeRender = () => reflectSpring(this.caveRock, pool, spring.userData.reflection)
      }
      const unregister = wonders.levelMeshes.map(m => registerPrePassSkip(this.scene, m))
      entry.unregisterWondersSkip = () => { for (const u of unregister) u() }
    }
    entry.top = near.ground.geometry.boundingBox!.max.y
    entry.topAngleInvR = -1
    // The coarse surface goes and every tile comes on before the next physics step.
    this.removeColliders(entry)
    entry.surface = surface ?? new CaveSurface(this.world, volume.collider, wx, wz)
    entry.surface.show(wx, wz)
    wonders?.attachStone(this.world, wx, wz)
    entry.colX = wx
    entry.colZ = wz
    const nearTris = (volume.ground.indices.length + volume.rock.indices.length) / 3
    const colliderTris = volume.collider.indices.length / 3
    entry.nearTris = nearTris
    entry.colliderTris = colliderTris
    this.stats.near += nearTris
    this.stats.collider += colliderTris
    this.stats.ms += volume.ms
    const refX = Number.isFinite(this.lastSyncX) ? this.lastSyncX : wx
    const refZ = Number.isFinite(this.lastSyncZ) ? this.lastSyncZ : wz
    this.enforceNearLru(entry, refX, refZ, movers)
    if (markCurve) markStaticCurveTree(this.group)
  }

  private buildFarEntry(c: CavernPlacement): CavernEntry {
    return this.addFarEntry(c, this.fromWorker?.take(this.sampler.data, c) ?? buildCavernVolume(this.sampler.data, this.onPage(c), 2))
  }

  /** Count a great cave the page is about to mesh itself. */
  private onPage(c: CavernPlacement): CavernPlacement {
    if (c.deep) this.stats.onPage = (this.stats.onPage ?? 0) + 1
    return c
  }

  private *farEntrySteps(c: CavernPlacement, eagerNear = false): Generator<SliceStep, void> {
    const data = this.sampler.data
    const volume = yield* this.farVolumeSteps(c)
    yield
    const entry = yield* this.addFarSteps(c, volume)
    yield
    // Finish both distances under cover only when the player starts near this hall (#1424).
    if (eagerNear && c.yetiSanctuary && this.lazyNear) {
      const near = yield* cavernVolumeSteps(data, c, nearVoxel(c), 1.5)
      yield
      const plan = planCavernWonders(data, c, near)
      yield
      const prepared = yield* this.prepareNearMeshes(entry, near, plan, c.centreX, c.centreZ)
      let attached = false
      try {
        yield
        this.attachNear(entry, near, plan, c.centreX, c.centreZ, false, undefined, prepared)
        attached = true
      } finally {
        if (!attached) this.disposePrepared(prepared)
      }
      yield
    }
  }

  /** The caves the terrain worker meshes for this ground (#904), or null: then all are built here. */
  fromWorker: WorkerCaves | null = null

  private *farVolumeSteps(c: CavernPlacement): Generator<SliceStep, CavernVolume> {
    return this.fromWorker?.take(this.sampler.data, c) ?? (yield* cavernVolumeSteps(this.sampler.data, this.onPage(c), 2, c.yetiSanctuary ? 1.5 : undefined))
  }

  /** True while the worker is still at work on this cave. */
  private isComing(c: CavernPlacement): boolean { return this.fromWorker?.expects(this.sampler.data, c) === true }

  private addFarEntry(c: CavernPlacement, farVol: CavernVolume): CavernEntry {
    return drain(this.addFarSteps(c, farVol))
  }

  private *addFarSteps(c: CavernPlacement, farVol: CavernVolume): Generator<void, CavernEntry> {
    this.stats.ms += farVol.ms
    const far = yield* this.buildLevelMeshes(farVol, c, 2, c.centreX, c.centreZ, true, isSubmergedCavern(c))
    this.interiorFits.get(middleOf(c))?.(far.rock)
    const farTris = (farVol.ground.indices.length + farVol.rock.indices.length) / 3
    this.stats.far += farTris
    const top = far.ground.geometry.boundingBox!.max.y
    const lodD = LOD_DISTANCE + c.clearRadius
    const nearBuildD = c.clearRadius + PLAYER_RING
    const entry: CavernEntry = {
      placement: c,
      near: null,
      far,
      farCollider: this.lazyNear ? farVol.collider : null,
      wonders: null,
      unregisterWondersSkip: null,
      coarse: null,
      surface: null,
      farTris,
      nearTris: 0,
      colliderTris: 0,
      lastUsedTick: 0,
      colX: c.centreX,
      colZ: c.centreZ,
      top,
      lodDSq: lodD * lodD,
      nearBuildD,
      nearBuildDSq: nearBuildD * nearBuildD,
      horizBase: 0,
      topAngleInvR: -1,
      sun: { x: 0, y: -2, z: 0, target: 0, share: 0, measured: false },
      mouthSky: [0, 0, 0],
    }
    if (!this.lazyNear) {
      this.ensureNear(entry, c.centreX, c.centreZ, false)
    }
    this.entries.push(entry)
    this.stats.count++
    return entry
  }

  /** Build every far volume still deferred, now. For the terrain, as an entry's cover is about to lift (#904). */
  flushDeferredFar(): void {
    this.flushPendingFar()
  }

  private flushPendingFar(): void {
    this.buildPendingFar(Infinity)
  }

  private *pendingFarSteps(): Generator<SliceStep, void> {
    while (this.pendingFar.length > 0) {
      // What has come from the worker first, and what it will not send; what is still coming last.
      // A great cave comes after the others even so: nothing makes the page do its work in one go (#1999).
      const next = this.farNow = this.pendingFar.find(c => !c.deep && !this.isComing(c)) ?? this.pendingFar.find(c => !c.deep || !this.isComing(c)) ?? this.pendingFar[0]
      try {
        const volume = yield* this.farVolumeSteps(next)
        yield
        if (next.deep) yield* this.addFarSteps(next, volume); else this.addFarEntry(next, volume)
      } finally {
        // Also when it threw: one bad cave is not tried again, and does not keep the rest.
        this.pendingFar.splice(this.pendingFar.indexOf(next), 1)
        this.farNow = null
      }
      yield
    }
    this.settlePendingFar()
  }

  /**
   * The caves still to build, a piece at a time, before an entry needs them (ProceduralTerrain.aheadSteps).
   * Those the worker is still at work on are left to the entry.
   */
  *aheadSteps(): Generator<SliceStep, void> {
    while (!this.buildPendingFar(0) && !this.onlyWaiting()) yield
  }

  /**
   * Go on with the caves still to build for about `budgetMs`. True once every cave stands. With a
   * limit it leaves those the worker is still at work on; without one it builds them here. A great cave is
   * ten of them: it waits for the worker either way, and without one it is made a few milliseconds a call (#1999).
   */
  private buildPendingFar(budgetMs: number): boolean {
    if (!this.pendingFar.length && !this.farWork) return true
    this.farWork ??= this.pendingFarSteps()
    let until = performance.now() + budgetMs
    do {
      const great = this.farNow ? Boolean(this.farNow.deep) : this.pendingFar.every(c => c.deep)
      if (great) until = Math.min(until, performance.now() + NON_URGENT_SLICE_BUDGET_MS)
      if ((great || budgetMs < Infinity) && this.onlyWaiting()) return false
      if (this.stepPendingFar()) return true
    } while (performance.now() < until)
    return false
  }

  /** Continue the same far volumes as a covered entry, including work already taken from the worker. */
  *slowSteps(budgetMs = NON_URGENT_SLICE_BUDGET_MS): Generator<Promise<void> | undefined> {
    const rev = this.warmRevision
    while (this.pendingFar.length || this.farWork) {
      yield this.onlyWaiting() ? new Promise<void>(resolve => setTimeout(resolve, WORKER_LOOK_MS)) : undefined
      if (rev !== this.warmRevision || this.buildPendingFar(budgetMs)) return
    }
  }

  private onlyWaiting(): boolean {
    return this.farNow === null && this.pendingFar.length > 0 && this.pendingFar.every(c => this.isComing(c))
  }

  private stepPendingFar(): boolean {
    let done: boolean | undefined = true
    try { return (done = this.farWork!.next().done) === true } finally { if (done) this.farWork = null }
  }

  /**
   * While this returns true, update() leaves the deferred far volumes for warmCpuDuringBatch(),
   * which builds them a piece at a time while the entry's pipelines compile (#904). The terrain sets it
   * for the time the world is under an entry's cover. Once it is false update() builds whatever is
   * left, so a warm-up that was skipped or gave up costs a long frame and never a missing cavern.
   * A cavern a vehicle is near never waits: syncColliders() builds it before the physics step.
   */
  holdFarFlush: (() => boolean) | null = null

  /** After caverns were built or made again (#542): seat them and take up the colliders where they were. */
  private settlePendingFar(): void {
    markStaticCurveTree(this.group)
    this.placedInvR = NaN
    this.place()
    if (Number.isFinite(this.lastSyncX) && Number.isFinite(this.lastSyncZ)) {
      const px = this.lastSyncX, pz = this.lastSyncZ
      this.lastSyncX = NaN
      this.lastSyncZ = NaN
      this.syncColliders(px, pz, undefined, this.driverY)
    }
  }

  /**
   * Build, now, any deferred cavern within reach of the player or another vehicle, so its collider
   * can be attached before the step that needs it. The reach is the widest at which syncColliders()
   * attaches one; beyond it a built cavern and a deferred one collide the same (not at all), and the
   * warm-up can build it in pieces.
   */
  private buildPendingFarNear(px: number, pz: number, movers?: readonly RAPIER.RigidBody[], py?: number): void {
    const size = this.sampler.data.size
    let built = false
    for (let i = this.pendingFar.length - 1; i >= 0; i--) {
      const c = this.pendingFar[i]
      const reach = c.clearRadius + URGENT_COLLIDER_MARGIN
      const reachSq = reach * reach
      let dx = wrapDelta(px, c.centreX, size), dz = wrapDelta(pz, c.centreZ, size)
      let near = dx * dx + dz * dz <= reachSq && (!c.deep || this.canEnter(c, px, pz, py))
      for (let j = 0; !near && movers && j < movers.length; j++) {
        const body = movers[j]
        if (!body.isValid()) continue
        const t = body.translation()
        if (!Number.isFinite(t.x + t.z)) continue
        dx = wrapDelta(t.x, c.centreX, size)
        dz = wrapDelta(t.z, c.centreZ, size)
        near = dx * dx + dz * dz <= reachSq && (!c.deep || this.canEnter(c, t.x, t.z, t.y))
      }
      if (!near) continue
      if (c === this.farNow) while (this.farNow === c) this.stepPendingFar()
      else {
        this.pendingFar.splice(i, 1)
        this.buildFarEntry(c)
      }
      built = true
    }
    if (!built) return
    markStaticCurveTree(this.group)
    this.placedInvR = NaN
    // No place() here: this runs inside a fixed step, and update() places every frame before the
    // draw; the reset above makes its next call seat the new meshes.
    // Make this call walk the entries even if the player has not moved since the last one.
    this.hasDeferredNear = true
  }

  /**
   * True where a vehicle could be on the rock of a great cave within a second or two: by an opening, or under its roof already
   * (#1999). Whoever drives over it stands on the land, and can wait for the worker. An unknown height counts as under the roof.
   */
  private canEnter(c: CavernPlacement, x: number, z: number, y = -1e4): boolean {
    const size = this.sampler.data.size
    return openingsOf(c).some(o => Math.hypot(wrapDelta(x, o.x, size), wrapDelta(z, o.z, size)) < o.radius + URGENT_COLLIDER_MARGIN)
      || nearOneCavern(this.sampler.data, c, x, z, UNDER_ROOF, y)
  }

  /** True when this cave's coarse surface is to be solid now, for a vehicle at (x, y, z) in its urgent ring. Of a great cave all
   * tiles in one go are 40 ms: for a vehicle over it they are made a few a frame, as for one still on its way (#1999). */
  private mustStand(entry: CavernEntry, x: number, z: number, y?: number): boolean {
    return !entry.placement.deep || entry.coarse?.whole === true || this.canEnter(entry.placement, x, z, y)
  }

  /** Go on comparing the 2 m ground with the finer one for a few milliseconds. True once it is known where they differ. */
  private groundCompared(pending: PendingNearBuild): boolean {
    const rough = pending.entry.farCollider, begun = pending.moving
    if (!rough || (begun && 'moved' in begun)) return true
    const work = begun ?? movedGroundSteps(rough, pending.volume!.collider), until = performance.now() + NON_URGENT_SLICE_BUDGET_MS
    pending.moving = work
    do {
      const turn = work.next()
      if (turn.done) pending.moving = turn.value
    } while (pending.moving === work && performance.now() < until)
    return false
  }

  /**
   * True while a vehicle in this cave stands where the ground would move under it: nothing but physics moves a player, and ground
   * that gives way is not physics. The finer rock waits, ready, until the vehicle has gone on a few metres (#1999).
   */
  private movesUnderWheels({ entry, moving }: PendingNearBuild, px: number, pz: number, movers?: readonly RAPIER.RigidBody[], py?: number): boolean {
    if (!moving || !('moved' in moving) || !entry.coarse?.solid) return false
    const c = entry.placement, { data } = this.sampler
    const stands = (x: number, z: number, y = -1e4) => groundMovesBy(moving, wrapDelta(c.centreX, x, data.size), wrapDelta(c.centreZ, z, data.size), FOOTPRINT)
      && nearOneCavern(data, c, x, z, UNDER_ROOF, y)
    if (stands(px, pz, py)) return true
    for (const body of movers ?? []) if (body.isValid()) { const t = body.translation(); if (stands(t.x, t.z, t.y)) return true }
    return false
  }

  /** Build the caves still to come while the entry's shaders compile, a piece at a time (#151, #904). */
  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    for (const waiting of this.slowSteps(FAR_WARM_BUDGET_MS)) {
      if (waiting) await waiting
      await yieldFrame('Building caverns')
    }
  }

  /**
   * Make the caverns of the world as it now is. `changed`: the ground that moved since they were last
   * made, where only a stroke of a brush did (#542): a cavern on other ground stays as it stands, and
   * one whose ground moved stays until its successor has been made, a few milliseconds a frame.
   */
  rebuild(changed: GroundTiles | null = null): void {
    if (changed && this.keepUnchanged(changed)) return
    drain(this.rebuildSteps())
  }

  *rebuildSteps(): Generator<SliceStep, void> {
    this.clear()
    const data = this.sampler.data
    const stats: CavernStats = { count: 0, near: 0, far: 0, collider: 0, ms: 0 }
    this.stats = stats
    const caverns = data.caverns ?? []
    this.hasVolcanoChamber = caverns.some(c => isVolcanoChamber(c) || (c.volcanicGlow ?? 0) > 0)
    if (this.deferFar && caverns.length > 1) {
      // Prepare the nearest cavern (and Yeti sanctuary only when within near range of spawn)
      // before deferring distant caves to warmCpuDuringBatch (#1424).
      const pad = data.layout.spawns[0]
      const nearSpawn = (c: CavernPlacement): boolean => {
        if (!pad) return false
        const dx = wrapDelta(pad.x, c.centreX, data.size), dz = wrapDelta(pad.z, c.centreZ, data.size)
        const r = c.clearRadius + PLAYER_RING
        return dx * dx + dz * dz <= r * r
      }
      const nearestIdx = nearestCavern(data)
      // A great cave is left to the worker, even the nearest (#1999).
      if (caverns[nearestIdx].deep) this.pendingFar.push(caverns[nearestIdx])
      else yield* this.farEntrySteps(caverns[nearestIdx], Boolean(caverns[nearestIdx].yetiSanctuary && nearSpawn(caverns[nearestIdx])))
      for (let i = 0; i < caverns.length; i++) {
        if (i === nearestIdx) continue
        const yetiNear = Boolean(caverns[i].yetiSanctuary && nearSpawn(caverns[i]))
        if (yetiNear) yield* this.farEntrySteps(caverns[i], yetiNear)
        else this.pendingFar.push(caverns[i])
      }
    } else {
      for (const c of caverns) if (this.deferFar && c.deep) this.pendingFar.push(c); else yield* this.farEntrySteps(c, Boolean(c.yetiSanctuary))
    }
    this.sunCursor = 0
    this.lastSyncX = NaN
    this.lastSyncZ = NaN
    markStaticCurveTree(this.group)
    this.place()
  }

  /** Caverns to make again since a stroke moved their ground, with what stands there until then. */
  private redo: {
    entry: CavernEntry | null
    placement: CavernPlacement
    stepper?: CavernVolumeStepper
    release?: () => void
    replacement?: { volume: HallVolume; surface: CaveSurface }
  }[] = []

  private cancelRedo(): void {
    for (const job of this.redo) {
      job.release?.()
      job.replacement?.surface.remove()
    }
    this.redo.length = 0
  }

  /** True while a cavern whose ground moved is still being made again. */
  get remaking(): boolean { return this.redo.length > 0 }

  /** False: make all of them. */
  private keepUnchanged(changed: GroundTiles): boolean {
    if (this.pendingFar.length || this.farWork || !this.sawUpdate) return false
    const data = this.sampler.data
    const waiting = new Set(this.redo.map(r => r.entry))
    const old = new Set(this.entries), redo: typeof this.redo = []
    for (const c of data.caverns ?? []) {
      const entry = [...old].find(e => e.placement.centreX === c.centreX && e.placement.centreZ === c.centreZ) ?? null
      if (entry) old.delete(entry)
      const still = entry && !waiting.has(entry) && cavernStands(entry.placement, c, data, changed)
      if (!still) redo.push({ entry, placement: c })
      else if (c.mineralPool) keepSpringSurface(entry.placement, c)
    }
    for (const entry of old) { this.entries.splice(this.entries.indexOf(entry), 1); this.removeEntry(entry) }
    this.cancelRedo()
    this.redo = redo
    this.hasVolcanoChamber = (data.caverns ?? []).some(c => isVolcanoChamber(c) || (c.volcanicGlow ?? 0) > 0)
    return true
  }

  /** The next few milliseconds of the caverns to make again; each takes the old one's place on the frame it is done. */
  private stepRedo(): void {
    if (!this.redo.length) return
    const data = this.sampler.data, worker = this.fromWorker
    // The distant reply has no columns. While waiting for their replacement,
    // keep the old hall intact and let other caves take their turns.
    const index = this.redo.findIndex(job => {
      const { entry, placement } = job
      if (this.isComing(placement)) return false
      if (!this.lazyNear || !entry?.wonders?.hasColumns) {
        job.replacement?.surface.remove()
        job.replacement = undefined
        return true
      }
      const staged = job.replacement?.volume.hall
      if (staged && !worker?.matches(placement, staged)) {
        job.replacement!.surface.remove()
        job.replacement = undefined
        job.release?.()
        job.release = undefined
      }
      job.release ??= worker?.holdForEdit(data, placement)
      if (!job.replacement) {
        const full = job.release && worker?.takeFull(data, placement)
        if (!full) {
          if (worker?.expectsFull(data, placement)) return false
          // A failed worker leaves only the ordinary rock. Never remove
          // the player's solid hall underneath them to install that fallback.
          return !entry.wonders.visible && !this.occupied(entry, this.driverX, this.driverZ)
        }
        job.replacement = { volume: full, surface: new CaveSurface(this.world, full.collider, entry.colX, entry.colZ) }
      }
      const stone = job.replacement.volume.hall
      return !stone || !overlapsColumn(stone, this.driverX - entry.colX, this.driverZ - entry.colZ)
    })
    if (index < 0) return
    const redo = this.redo[index], { entry, placement } = redo
    if (redo.replacement && !redo.replacement.surface.step(NON_URGENT_SLICE_BUDGET_MS)) return
    const volume = worker?.take(data, placement) ?? (redo.stepper ??= createCavernVolumeStepper(data, placement, 2)).step(NON_URGENT_SLICE_BUDGET_MS)
    if (!volume) return
    redo.release?.()
    this.redo.splice(index, 1)
    const made = this.addFarEntry(placement, volume)
    const at = entry ? this.entries.indexOf(entry) : -1
    if (entry && at >= 0) {
      this.entries.pop()
      this.entries[at] = made
      made.sun = entry.sun
      this.removeEntry(entry)
      if (redo.replacement) {
        const { volume, surface } = redo.replacement
        this.attachNear(made, volume, planCavernWonders(data, placement, volume), entry.colX, entry.colZ, false, undefined, null, surface)
      }
    }
    this.settlePendingFar()
  }

  private lastSyncX = NaN
  private lastSyncZ = NaN
  // Collider streaming can skip six metres. A pending column needs the actual position.
  private driverX = NaN
  private driverY: number | undefined
  private driverZ = NaN
  /** Where the vehicle is heading, as a unit vector: 0, 0 until it has moved. */
  private wayX = 0
  private wayZ = 0
  private pendingBuild: PendingNearBuild | null = null
  /** Caves whose switched-off tiles are made or kept outside their ring (#1130), at most HELD_CAP. */
  private readonly held = new Map<CavernEntry, HeldSurface>()
  /** True while one of those on the vehicle's way still has tiles to make. */
  private heldUnderWay = false
  private hasDeferredNear = false
  private sawUpdate = false
  private nonUrgentRanThisFrame = false
  private stageRan = false
  private stageJustRan = false
  /** Whether a cave was worked on in this frame, asked before or after `update`. What can wait takes another frame. */
  get atWork(): boolean { return this.stageRan || this.stageJustRan }
  private placedCamX = NaN
  private placedCamY = NaN
  private placedCamZ = NaN
  private placedHsX = NaN
  private placedHsZ = NaN
  private placedInvR = NaN
  private placedEyeMargin = NaN
  private placedSeaAngle = NaN
  private placedDrawDist = NaN

  /** Caves that can be driven into now, by their coarse collider or their full one (tests). */
  get solidCaves(): number {
    let n = 0
    for (const e of this.entries) if (e.coarse?.solid || e.surface?.solid) n++
    return n
  }

  /** True while a cave in range is still to be made, in pieces: its coarse surface, or its full detail (#408). */
  get hasPendingNearBuild(): boolean {
    return this.pendingBuild !== null || this.hasDeferredNear
  }

  settleHalls(px: number, pz: number): Promise<void> | undefined {
    return waitForHalls(this.sampler.data, this.fromWorker, this.entries, px, pz, 2000)
  }

  /** A linked exit is a possible approach even when the car is on the far side of the planet.
   * Use the normal sliced build and its worker request. Never move the driver's collision ring. */
  preparePortalCave(x: number, y: number, z: number): void {
    if (!this.fromWorker) return
    for (const e of this.entries) {
      if (e.near || !nearOneCavern(this.sampler.data, e.placement, x, z, 0, y)) continue
      e.portalApproach = true
      this.hasDeferredNear = true
      break
    }
  }

  /** Prepare solid arrival colliders and finish a nearby Yeti sanctuary before cover lifts (#1424). */
  prepareArrival(px: number, pz: number, py?: number): void {
    if (!Number.isFinite(px + pz)) return
    const size = this.sampler.data.size, half = size * 0.5, invSize = 1 / size
    // Build any deferred Yeti sanctuary within near range before syncing colliders.
    for (let i = this.pendingFar.length - 1; i >= 0; i--) {
      const c = this.pendingFar[i]
      if (!c.yetiSanctuary) continue
      const dx = wrapDelta(px, c.centreX, size), dz = wrapDelta(pz, c.centreZ, size)
      const r = c.clearRadius + PLAYER_RING
      if (dx * dx + dz * dz > r * r) continue
      if (c === this.farNow) while (this.farNow === c) this.stepPendingFar()
      else {
        this.pendingFar.splice(i, 1)
        this.buildFarEntry(c)
      }
      markStaticCurveTree(this.group)
    }
    this.syncColliders(px, pz, undefined, py)
    let builtYeti = false
    for (const entry of this.entries) {
      const c = entry.placement
      if (!c.yetiSanctuary || entry.near !== null) continue
      const relX = c.centreX - px, relZ = c.centreZ - pz
      const wx = relX >= -half && relX < half ? c.centreX : c.centreX - size * Math.floor(relX * invSize + 0.5)
      const wz = relZ >= -half && relZ < half ? c.centreZ : c.centreZ - size * Math.floor(relZ * invSize + 0.5)
      const dx = wx - px, dz = wz - pz
      if (dx * dx + dz * dz <= entry.nearBuildDSq) {
        this.ensureNear(entry, wx, wz, true)
        builtYeti = true
      }
    }
    if (builtYeti) {
      this.placedCamX = NaN
      this.place()
    }
  }

  /** Shift each collider to the tile image nearest the player (`keepSeam()`), materializing lazy caverns for approaching players or movers. */
  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[], py?: number): void {
    this.driverX = px
    this.driverY = py
    this.driverZ = pz
    if (!this.entries.length || !Number.isFinite(px + pz)) return
    if (this.pendingFar.length > 0) this.buildPendingFarNear(px, pz, movers, py)
    const sdx = px - this.lastSyncX, sdz = pz - this.lastSyncZ
    const moved = !(sdx * sdx + sdz * sdz < 36)
    const moverCount = movers?.length ?? 0
    // A bot can reach a new cave between steps even if the player hasn't moved.
    if (!moved && !this.pendingBuild && !this.hasDeferredNear && !this.heldUnderWay &&
        (!moverCount || this.nearBuiltCount === this.entries.length)) return
    if (moved) {
      // The way it is going. A jump across the map is no way.
      const went = Math.hypot(sdx, sdz)
      this.wayX = went < 100 ? sdx / went : 0
      this.wayZ = went < 100 ? sdz / went : 0
      this.lastSyncX = px
      this.lastSyncZ = pz
    }
    const size = this.sampler.data.size, half = size * 0.5, invSize = 1 / size
    let didUrgentBuild = false
    let pendingStillEligible = false
    let pendingWx = 0, pendingWz = 0, pendingOut = Infinity, pendingBy = Infinity, pendingMetres = Infinity
    let bestNonUrgent: { entry: CavernEntry; wx: number; wz: number; dSq: number; by: number; playerRange: boolean; urgentApproach: boolean } | null = null
    let nonUrgentCount = 0
    let ahead: CavernEntry | null = null, aheadBy = Infinity, aheadOut = 0, aheadWx = 0, aheadWz = 0
    // The nearest cave in range whose coarse surface is not whole.
    let toCoarse: CavernEntry | null = null, coarseWx = 0, coarseWz = 0, coarseDSq = Infinity
    let spanStart = 0

    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]
      const c = entry.placement
      const relX = c.centreX - px, relZ = c.centreZ - pz
      const wx = relX >= -half && relX < half ? c.centreX : c.centreX - size * Math.floor(relX * invSize + 0.5)
      const wz = relZ >= -half && relZ < half ? c.centreZ : c.centreZ - size * Math.floor(relZ * invSize + 0.5)
      if (!entry.near) {
        const dx = wx - px, dz = wz - pz
        const dSq = dx * dx + dz * dz
        const out = Math.sqrt(dSq) - c.clearRadius
        const insideR = c.clearRadius * 0.85
        const insideRSq = insideR * insideR
        const urgentR = c.clearRadius + URGENT_COLLIDER_MARGIN
        const urgentRSq = urgentR * urgentR
        // Player already inside the cavern cavity (reload-in-cave or direct teleport inside):
        // finish 1 m geometry and collider synchronously on this frame. A great cave never: that is a second's work, and
        // the circle is mostly land over it. Its 2 m rock carries a vehicle until the finer one has come (#1999).
        if (!c.deep && dSq <= insideRSq && this.canEvictFor(out, px, pz, movers)) {
          if (!spanStart) spanStart = longFrames.start()
          this.ensureNear(entry, wx, wz, true, movers)
          this.placedCamX = NaN
          didUrgentBuild = true
          continue
        }
        // Caves on its way first, by the metres to their edge: the ones beside it may be nearer, but
        // it is not coming to them. Any other counts as further off than all of those.
        const along = dx * this.wayX + dz * this.wayZ, chordSq = c.clearRadius * c.clearRadius - dSq + along * along
        const by = along > 0 && chordSq > 0 ? along - Math.sqrt(chordSq) : WORKER_ASK_MARGIN + Math.sqrt(dSq)
        const held = this.held.get(entry), inHand = this.pendingBuild?.entry === entry ? this.pendingBuild : null
        if (held) {
          if (out > HELD_MARGIN) this.letGo(entry)
          else {
            held.out = out
            held.by = by
            held.surface.place(wx, wz)
          }
        } else if (inHand) {
          pendingOut = out
          pendingBy = by
        }
        if (this.fromWorker && !held && !inHand?.volume && !inHand?.stepper && out <= WORKER_ASK_MARGIN
          && by < aheadBy && (by < WORKER_ASK_MARGIN || this.canEvictFor(out, px, pz, movers))) {
          ahead = entry
          aheadBy = by
          aheadOut = out
          aheadWx = wx
          aheadWz = wz
        }
        // What has been begun in the ring stays under way a little past it.
        const keep = inHand || entry.coarse ? RING_KEEP : 0
        let nonUrgentWx = wx, nonUrgentWz = wz, nonUrgentDSq = dSq, playerRange = false, urgentApproach = false, eligible = false
        // Player in the urgent approach ring outside the cavity: the 2 m surface is switched on, so
        // roof and walls are solid at once, and the 1 m one goes on in slices (#408).
        if (dSq <= urgentRSq && this.mustStand(entry, px, pz, py)) {
          if (!spanStart) spanStart = longFrames.start()
          if (this.showCoarse(entry, wx, wz, px, pz, movers)) {
            didUrgentBuild = true
          }
          eligible = this.canEvictFor(out, px, pz, movers)
          playerRange = true
          urgentApproach = true
        } else if (dSq <= (entry.nearBuildD + keep) ** 2 && this.canEvictFor(out, px, pz, movers)) {
          eligible = true
          playerRange = true
        } else if (entry.portalApproach && this.fromWorker) {
          eligible = this.canEvictFor(out, px, pz, movers)
        }
        if (movers && moverCount > 0) {
          const moverR = c.clearRadius + MOVER_BUILD_MARGIN + keep
          const moverRSq = moverR * moverR
          let triggeredInside = false
          for (let j = 0; j < moverCount; j++) {
            const body = movers[j]
            if (!body.isValid()) continue
            const t = body.translation()
            if (!Number.isFinite(t.x + t.z)) continue
            const mRelX = c.centreX - t.x, mRelZ = c.centreZ - t.z
            const mwx = mRelX >= -half && mRelX < half ? c.centreX : c.centreX - size * Math.floor(mRelX * invSize + 0.5)
            const mwz = mRelZ >= -half && mRelZ < half ? c.centreZ : c.centreZ - size * Math.floor(mRelZ * invSize + 0.5)
            const mdx = mwx - t.x, mdz = mwz - t.z
            const mdSq = mdx * mdx + mdz * mdz
            if (!c.deep && mdSq <= insideRSq && this.canEvictFor(Math.sqrt(mdSq) - c.clearRadius, px, pz, movers)) {
              if (!spanStart) spanStart = longFrames.start()
              this.ensureNear(entry, mwx, mwz, true, movers)
              this.placedCamX = NaN
              didUrgentBuild = true
              triggeredInside = true
              break
            }
            if (!urgentApproach && mdSq <= urgentRSq && this.mustStand(entry, t.x, t.z, t.y)) {
              if (!spanStart) spanStart = longFrames.start()
              if (this.showCoarse(entry, mwx, mwz, px, pz, movers)) {
                didUrgentBuild = true
              }
              eligible = this.canEvictFor(Math.sqrt(mdSq) - c.clearRadius, px, pz, movers)
              urgentApproach = true
              nonUrgentWx = mwx
              nonUrgentWz = mwz
              nonUrgentDSq = mdSq
              continue
            }
            if (!playerRange && !urgentApproach && mdSq <= moverRSq && this.canEvictFor(Math.sqrt(mdSq) - c.clearRadius, px, pz, movers)) {
              if (!eligible || mdSq < nonUrgentDSq) {
                eligible = true
                nonUrgentWx = mwx
                nonUrgentWz = mwz
                nonUrgentDSq = mdSq
              }
            }
          }
          if (triggeredInside) continue
        }
        // One that waits for a place gets its coarse surface all the same once the vehicle is on its way there.
        const waiting = !eligible && (entry.coarse !== null || by < WORKER_ASK_MARGIN) && out <= PLAYER_RING + keep
        if (eligible || waiting) {
          if (eligible) nonUrgentCount++
          if (entry.farCollider && !entry.coarse?.whole && nonUrgentDSq < coarseDSq) {
            toCoarse = entry
            coarseWx = nonUrgentWx
            coarseWz = nonUrgentWz
            coarseDSq = nonUrgentDSq
          }
          if (eligible && this.pendingBuild?.entry === entry) {
            pendingStillEligible = true
            pendingWx = nonUrgentWx
            pendingWz = nonUrgentWz
            pendingMetres = Math.sqrt(nonUrgentDSq) - c.clearRadius
          }
          if (eligible && (
            !bestNonUrgent
            || (urgentApproach && !bestNonUrgent.urgentApproach)
            || (urgentApproach === bestNonUrgent.urgentApproach && playerRange && !bestNonUrgent.playerRange)
            || (urgentApproach === bestNonUrgent.urgentApproach && playerRange === bestNonUrgent.playerRange && nonUrgentDSq < bestNonUrgent.dSq)
          )) {
            bestNonUrgent = { entry, wx: nonUrgentWx, wz: nonUrgentWz, dSq: nonUrgentDSq, by, playerRange, urgentApproach }
          }
        } else if (!urgentApproach) this.removeColliders(entry)
        if (!entry.coarse?.solid) {
          entry.colX = wx
          entry.colZ = wz
        }
        continue
      }
      if (entry.near) {
        const dx = wx - px, dz = wz - pz
        if (dx * dx + dz * dz <= entry.nearBuildDSq || this.hasActiveMoverInside(entry, movers)) {
          entry.lastUsedTick = ++this.nearTouchSeq
        }
      }
      if (!moved || (wx === entry.colX && wz === entry.colZ)) continue
      entry.colX = wx
      entry.colZ = wz
      entry.surface?.place(wx, wz)
      entry.wonders?.placeStone(wx, wz)
    }

    // Drop stale pending non-urgent build if its cavern left range or is already materialized,
    // or preempt a distant build when an urgent-approach cavern needs the 1 m upgrade first.
    if (
      this.pendingBuild
      && (
        !pendingStillEligible
        || this.pendingBuild.entry.near !== null
        || (bestNonUrgent?.urgentApproach && this.pendingBuild.entry !== bestNonUrgent.entry && !this.pendingBuild.entry.coarse?.solid)
      )
    ) {
      this.setPendingAside(pendingOut, pendingBy)
    }
    if (this.fromWorker) {
      // The tiles of a cave on the way are begun as soon as it is here (#1130), not in its ring: a jet
      // crosses that sooner than they can be made.
      const data = this.sampler.data
      if (ahead && aheadBy < WORKER_ASK_MARGIN && this.pendingBuild?.entry !== ahead && this.fromWorker.hasFull(data, ahead.placement) && this.placeFor(aheadOut)) {
        const volume = this.fromWorker.takeFull(data, ahead.placement)!
        this.held.set(ahead, { volume, surface: new CaveSurface(this.world, volume.collider, aheadWx, aheadWz), out: aheadOut, by: aheadBy })
        ahead = null
      }
      // Not the ones that are here, or being built on the page.
      const inHand = this.pendingBuild, next = (inHand ?? bestNonUrgent)?.entry
      const wanted = next && !inHand?.volume && !inHand?.stepper && !this.held.has(next) ? next.placement : null
      this.fromWorker.wantFull(data, ahead?.placement ?? null, wanted)
    }
    // Of the tiles still to make, those of the cave the vehicle reaches first.
    let early: HeldSurface | null = null
    for (const h of this.held.values()) if (!h.surface.whole && h.by < (early?.by ?? WORKER_ASK_MARGIN)) early = h
    this.heldUnderWay = early !== null
    // The cave in the ring goes first if it is reached first, unless it waits for the worker.
    if (early && (this.pendingBuild || bestNonUrgent)) {
      const p = this.pendingBuild, data = this.sampler.data
      const waits = p && !p.volume && !p.stepper && this.fromWorker?.expectsFull(data, p.entry.placement) && !this.fromWorker.hasFull(data, p.entry.placement)
      if (bestNonUrgent?.urgentApproach || (!waits && (p ? pendingBy : bestNonUrgent!.by) <= early.by)) early = null
    }
    // The cave being entered goes before another's coarse surface when its tiles lie ready: it is a few turns from done.
    if (toCoarse && bestNonUrgent?.urgentApproach && bestNonUrgent.entry !== toCoarse) {
      const { entry } = bestNonUrgent, inHand = this.pendingBuild?.entry === entry ? this.pendingBuild.surface : null
      if ((inHand ?? this.held.get(entry)?.surface)?.whole) toCoarse = null
    }
    // Advance at most one time-sliced cavern build stage per visual frame when no urgent build ran (#408).
    if (didUrgentBuild) this.nonUrgentRanThisFrame = this.stageRan = true
    const allowNonUrgent = !didUrgentBuild && (!this.sawUpdate || !this.nonUrgentRanThisFrame)
    // Nobody can be at a distant cave before the first second of play is over, which has enough to do without it.
    const metres = this.pendingBuild ? pendingMetres : bestNonUrgent ? Math.sqrt(bestNonUrgent.dSq) - bestNonUrgent.entry.placement.clearRadius : 0
    const waitsForLanding = !toCoarse && !early && metres > SETTLE_MARGIN && this.settled?.() === false
    if (allowNonUrgent && toCoarse) {
      // Ahead of any full detail: this is what the vehicle stands on if it gets there first.
      this.nonUrgentRanThisFrame = this.stageRan = true
      if (!spanStart) spanStart = longFrames.start()
      const coarse = toCoarse.coarse ??= new CaveSurface(this.world, toCoarse.farCollider!, coarseWx, coarseWz, COARSE_TILE)
      coarse.place(coarseWx, coarseWz)
      coarse.step(NON_URGENT_SLICE_BUDGET_MS)
    } else if (allowNonUrgent && early) {
      this.nonUrgentRanThisFrame = this.stageRan = true
      if (!spanStart) spanStart = longFrames.start()
      early.surface.step(NON_URGENT_SLICE_BUDGET_MS)
    } else if (allowNonUrgent && !waitsForLanding) {
      if (!this.pendingBuild && bestNonUrgent) {
        const held = this.takeHeld(bestNonUrgent.entry)
        this.pendingBuild = {
          entry: bestNonUrgent.entry,
          stepper: null,
          volume: held?.volume ?? null,
          wondersPlan: null,
          preparing: null,
          prepared: null,
          surface: held?.surface ?? null,
          wx: bestNonUrgent.wx,
          wz: bestNonUrgent.wz,
        }
      } else if (this.pendingBuild && pendingStillEligible) {
        this.pendingBuild.wx = pendingWx
        this.pendingBuild.wz = pendingWz
      }
      const pending = this.pendingBuild
      if (pending) {
        this.nonUrgentRanThisFrame = true
        if (!spanStart) spanStart = longFrames.start()
        if (!pending.volume && !pending.stepper) {
          const c = pending.entry.placement, data = this.sampler.data
          pending.volume = this.fromWorker?.takeFull(data, c) ?? null
          if (!pending.volume && !this.fromWorker?.expectsFull(data, c)) pending.stepper = createCavernVolumeStepper(data, this.onPage(c), cellOf(c))
        }
        if (pending.stepper || pending.volume) this.stageRan = true
        if (pending.stepper) {
          const sliceBudget = pending.entry.coarse?.solid ? URGENT_UPGRADE_SLICE_BUDGET_MS : NON_URGENT_SLICE_BUDGET_MS
          const volume = pending.stepper.step(sliceBudget)
          if (volume) {
            pending.volume = volume
            pending.stepper = null
          }
        } else if (!pending.volume) {
          // The worker is at work on it.
        } else if (pending.wondersPlan === null) {
          pending.wondersPlan = planCavernWonders(this.sampler.data, pending.entry.placement, pending.volume)
        } else if (pending.prepared === null) {
          // The clipmap split runs inside this same physics span. On Glacial it could
          // take longer than all the tiles made in any single turn (#1413).
          const work = pending.preparing ??= this.prepareNearMeshes(pending.entry, pending.volume, pending.wondersPlan, pending.wx, pending.wz)
          const until = performance.now() + NON_URGENT_SLICE_BUDGET_MS
          do {
            const turn = work.next()
            if (turn.done) {
              pending.prepared = turn.value
              pending.preparing = null
              break
            }
          } while (performance.now() < until)
        } else if (pending.entry.placement.deep && !this.groundCompared(pending)) {
          // The next few milliseconds of it.
        } else if ((pending.surface ??= new CaveSurface(this.world, pending.volume!.collider, pending.wx, pending.wz)).step(NON_URGENT_SLICE_BUDGET_MS)
          && !this.movesUnderWheels(pending, px, pz, movers, py)) {
          this.pendingBuild = null
          this.attachNear(pending.entry, pending.volume!, pending.wondersPlan, pending.wx, pending.wz, true, movers, pending.prepared, pending.surface)
          this.placedCamX = NaN
        }
      }
    }
    this.hasDeferredNear = this.pendingBuild !== null || toCoarse !== null || nonUrgentCount > (allowNonUrgent && !early && !waitsForLanding ? 1 : 0)
    if (spanStart) longFrames.end('caverns.syncColliders', spanStart)
  }

  private place(): void {
    if (!this.entries.length || !this.camera) return
    const cam = this.camera.position
    if (!Number.isFinite(cam.x + cam.y + cam.z)) return
    const size = this.sampler.data.size
    const hs = horizonState()
    const hsInvR = hs.invR
    if (
      cam.x === this.placedCamX && cam.y === this.placedCamY && cam.z === this.placedCamZ &&
      this.placedRotation.equals(this.camera.quaternion) && this.placedProjection.equals(this.camera.projectionMatrix) &&
      hs.x === this.placedHsX && hs.z === this.placedHsZ &&
      hsInvR === this.placedInvR && hs.eyeAngleMargin === this.placedEyeMargin &&
      hs.seaHorizonAngle === this.placedSeaAngle && this.drawDistance === this.placedDrawDist
    ) return
    this.placedCamX = cam.x; this.placedCamY = cam.y; this.placedCamZ = cam.z
    this.placedRotation.copy(this.camera.quaternion)
    this.placedProjection.copy(this.camera.projectionMatrix)
    this.view.set(this.camera)
    this.placedHsX = hs.x; this.placedHsZ = hs.z
    this.placedInvR = hsInvR; this.placedEyeMargin = hs.eyeAngleMargin
    this.placedSeaAngle = hs.seaHorizonAngle; this.placedDrawDist = this.drawDistance
    const camX = cam.x, camZ = cam.z
    const hsX = hs.x, hsZ = hs.z, hsR = hs.R
    const drawDist = this.drawDistance
    const half = size * 0.5, invSize = 1 / size
    const eyeDist = hsInvR > 0 ? hs.eyeAngleMargin * hsR : 0
    const seaDist = hsInvR > 0 ? hs.seaHorizonAngle * hsR + 30 : 0
    for (let ei = 0; ei < this.entries.length; ei++) {
      const entry = this.entries[ei]
      const c = entry.placement
      const relX = c.centreX - camX, relZ = c.centreZ - camZ
      const wx = relX >= -half && relX < half ? c.centreX : c.centreX - size * Math.floor(relX * invSize + 0.5)
      const wz = relZ >= -half && relZ < half ? c.centreZ : c.centreZ - size * Math.floor(relZ * invSize + 0.5)
      const dx = wx - camX, dz = wz - camZ
      const distSq = dx * dx + dz * dz
      // The hill's surface over the pit is ground: it is drawn as far as the ground is.
      let visible = true
      if (hsInvR > 0) {
        const top = entry.top + 12
        let maxDist: number
        if (top > 0) {
          if (entry.topAngleInvR !== hsInvR) {
            entry.topAngleInvR = hsInvR
            entry.horizBase = Math.acos(hsR / (hsR + top + 2)) * hsR + c.clearRadius + 30
          }
          maxDist = eyeDist + entry.horizBase
        } else {
          maxDist = seaDist + c.clearRadius
        }
        const hdx = wx - hsX, hdz = wz - hsZ
        visible = hdx * hdx + hdz * hdz <= maxDist * maxDist
      }
      if (!visible) {
        if (entry.near) {
          if (entry.near.ground.visible) entry.near.ground.visible = false
          if (entry.near.rock.visible) entry.near.rock.visible = false
        }
        if (entry.wonders && entry.wonders.visible) entry.wonders.visible = false
        if (entry.far.ground.visible) entry.far.ground.visible = false
        if (entry.far.rock.visible) entry.far.rock.visible = false
        if (c.deep) this.deepFalls?.place(false, wx, wz)
        continue
      }
      const drawD = drawDist + c.clearRadius
      const useNear = distSq <= entry.lodDSq && entry.near !== null
      const rockInRange = distSq <= drawD * drawD
      if (entry.near) {
        const level = entry.near
        if (useNear) {
          entry.lastUsedTick = ++this.nearTouchSeq
          if (level.ground.position.x !== wx || level.ground.position.z !== wz) {
            level.ground.position.set(wx, 0, wz)
            level.ground.updateMatrix()
            level.ground.updateMatrixWorld(true)
          }
          if (level.rock.position.x !== wx || level.rock.position.z !== wz) {
            level.rock.position.set(wx, 0, wz)
            level.rock.updateMatrix()
            level.rock.updateMatrixWorld(true)
          }
        }
        // Ground can extend past the collar. Cull it separately, leaving LRU and physics alone.
        level.ground.visible = useNear && this.view.sees(level.ground.geometry.boundingBox!, dx, dz)
        const rockOn = useNear && rockInRange && this.view.seesRock(level, dx, dz) && this.showsParts(c, level, wx, wz)
        if (level.rock.visible !== rockOn) level.rock.visible = rockOn
        if (entry.wonders) {
          if (rockOn && (entry.wonders.position.x !== wx || entry.wonders.position.z !== wz)) {
            entry.wonders.position.set(wx, 0, wz)
            entry.wonders.updateMatrix()
            entry.wonders.updateMatrixWorld(true)
          }
          const pool = c.mineralPool
          if (entry.wonders.spring && pool) {
            const px = dx + pool.x - c.centreX, pz = dz + pool.z - c.centreZ
            entry.wonders.spring.visible = rockOn && !seaFrozen() && px * px + pz * pz < POOL_SEEN * POOL_SEEN
          }
          if (entry.wonders.visible !== rockOn) entry.wonders.visible = rockOn
        }
      }
      const farOn = !useNear
      if (farOn) {
        if (entry.far.ground.position.x !== wx || entry.far.ground.position.z !== wz) {
          entry.far.ground.position.set(wx, 0, wz)
          entry.far.ground.updateMatrix()
          entry.far.ground.updateMatrixWorld(true)
        }
        if (entry.far.rock.position.x !== wx || entry.far.rock.position.z !== wz) {
          entry.far.rock.position.set(wx, 0, wz)
          entry.far.rock.updateMatrix()
          entry.far.rock.updateMatrixWorld(true)
        }
      }
      entry.far.ground.visible = farOn && this.view.sees(entry.far.ground.geometry.boundingBox!, dx, dz)
      const farRockOn = farOn && rockInRange && this.view.seesRock(entry.far, dx, dz) && this.showsParts(c, entry.far, wx, wz)
      if (entry.far.rock.visible !== farRockOn) entry.far.rock.visible = farRockOn
      if (c.deep) this.deepFalls?.place(farRockOn || Boolean(entry.near?.rock.visible), wx, wz)
    }
  }

  private readonly openingBox = new THREE.Box3()
  /** Of a great cave, choose the parts of this level to draw. False when nothing of it can be seen from here (#1999). */
  private showsParts(c: CavernPlacement, level: CavernLevel, wx: number, wz: number): boolean {
    if (!level.parts) return true
    const eye = this.camera!.position, inside = nearOneCavern(this.sampler.data, c, eye.x, eye.z, UNDER_ROOF, eye.y)
    return showParts(level.parts, openingsOf(c), eye, inside, wx, wz, wx - c.centreX, wz - c.centreZ, o => {
      const { min, max } = this.openingBox
      min.setScalar(-o.radius); max.setScalar(o.radius)
      return this.view.sees(this.openingBox, o.x + wx - c.centreX - eye.x, o.z + wz - c.centreZ - eye.z)
    })
  }

  /**
   * One cave's rock, for the first covered draw: its shader is among the longest to build, and every cave shares it.
   * Asked for with the rest of the world it finished alone, last of all (#1477). Nothing while no cave is built yet.
   */
  *precompileLongestMeshes(): Iterable<THREE.Mesh> {
    const entry = this.entries.find(e => (e.far.rock.geometry.index?.count ?? 0) > 0)
    if (entry) yield drawnRock(entry.far)
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    for (const entry of this.entries) {
      if (entry.near) { yield entry.near.ground; yield drawnRock(entry.near); yield* outerOf(entry.near.rock) }
      yield entry.far.ground
      yield drawnRock(entry.far)
      yield* outerOf(entry.far.rock)
    }
    // The near rock casts, including the coarser Yeti vault (#1857). A distant
    // landing has only the far rock, so prepare the near depth draws under cover.
    if (resolvedQualityProfile() === 'desktop' && this.sampler.data.caverns?.length
      && !this.entries.some(e => e.near?.rock.castShadow)) yield this.shadowWarmMesh()
    // The caller has new targets to draw on: what it is not given here has to be asked for again.
    this.lateOwed = true
    const leave = this.findsLeftOut() && !this.caveByLanding()
    this.findsEntered = leave ? NaN : qualityLevel.value
    if (!leave && this.hasFinds()) yield this.findWarmMesh()
    // A pool beside the landing is in the first picture: left for later, its shader was built in sight (#1477).
    const pool = this.poolByLanding() || (!useLateShaders() && this.sampler.data.caverns?.some(c => c.mineralPool))
    this.poolEntered = pool ? qualityLevel.value : NaN
    if (pool) yield this.springWarmMesh()
    // The fall of a great cave, like a pool: under cover beside the landing, else before a driver can reach it.
    const falls = this.caveByLanding() || !useLateShaders()
    this.fallsEntered = falls ? qualityLevel.value : NaN
    if (falls) yield* this.fallMeshes()
  }

  /** Whether any cave of this world can show finds or dripstone. */
  private hasFinds(): boolean {
    const planned = this.sampler.data.caverns ?? []
    const dripstone = caveDripstoneDensity.value > 0 && this.sampler.data.settings.look !== 0
    return planned.length > 0 && (dripstone || planned.some(hasMinerals))
  }

  /** The lower phone levels enter without the finds' shader, unless the landing is beside a cave
   * (`caveByLanding`). Glacial can expose finds as its deferred caves finish under cover, so there it
   * is prepared with the rest. */
  private findsLeftOut(): boolean {
    return this.sampler.data.settings.look !== LOOK_GLACIAL && resolvedQualityProfile() === 'mobile' && qualityLevel.value <= 2
  }

  /** Where the player may land, or stands while a new level is prepared. Set by the owner of the game (#1130). */
  landings?: () => readonly { readonly x: number; readonly z: number }[]
  /** Whether the first second or so of play is over (`Game.landingSettled`). Unset: nothing waits. */
  settled?: () => boolean
  /** The landing is inside a cave's ring: its full detail, with the finds, is built for the fall and seen in it. */
  private caveByLanding(): boolean {
    return (this.landings?.() ?? []).some(at => this.caveWithin(at.x, at.z, PLAYER_RING))
  }
  private poolByLanding(): boolean {
    const { caverns, size } = this.sampler.data
    return !seaFrozen() && (this.landings?.() ?? []).some(at => (caverns ?? []).some(({ mineralPool: p }) => !!p
      && wrapDelta(at.x, p.x, size) ** 2 + wrapDelta(at.z, p.z, size) ** 2 < POOL_BY_LANDING ** 2))
  }
  private caveWithin(x: number, z: number, ring: number): boolean {
    const { caverns, size } = this.sampler.data
    return (caverns ?? []).some(c => {
      const r = c.clearRadius + ring
      return wrapDelta(x, c.centreX, size) ** 2 + wrapDelta(z, c.centreZ, size) ** 2 <= r * r
    })
  }

  /**
   * Prepares hidden meshes' shaders in the background (Game.warmHiddenMeshes). Null while the player has
   * not landed in a world they can see. Set by the owner of the game (#1130).
   */
  warmBehind?: () => ((meshes: THREE.Mesh[]) => () => void) | null
  /** Shaders left out of the covered preparation are still to be asked for. */
  private lateOwed = false
  /** The graphics level they were last asked for at: the governor can change it without a covered preparation. */
  private lateLevel = NaN
  /** The level whose covered preparation included the finds. */
  private findsEntered = NaN
  /** The same for a pool. */
  private poolEntered = NaN
  /** And for the water that falls in a great cave. */
  private fallsEntered = NaN
  private deepFalls: DeepFalls | null = null
  private fallMeshes(): THREE.Mesh[] {
    const c = this.sampler.data.caverns?.find(c => c.deep?.falls.some(f => f.liquid === 'water'))
    if (!c) return []
    this.deepFalls ??= new DeepFalls(this.group)
    return this.deepFalls.set(c, this.sampler.data.size)
  }
  private lateWait = 0
  private cancelLate: (() => void) | null = null

  /**
   * Ask for what the entry left out, before a cave needs it: at once beside a cave, else when the first
   * seconds of driving are over. The first finds in view otherwise stop the picture while they compile (#1130).
   */
  private warmLate(dt: number): void {
    const warm = this.warmBehind?.()
    if (!warm) { this.lateWait = 0; return }
    if (Number.isFinite(dt) && dt > 0) this.lateWait += dt
    // Beside a cave: the player is about to reach its full detail.
    if (this.lateWait < LATE_SHADER_WAIT && !this.caveWithin(this.lastSyncX, this.lastSyncZ, LATE_SHADER_RING)) return
    this.queueLateShaders(warm)
  }

  /** What this level's entry leaves out. Called by the entry itself, for the end of its covered preparation, where gfx.lateShaders is on (#1477). */
  queueLateShaders(warm: (meshes: THREE.Mesh[], ready?: () => void, reach?: (eye: THREE.Vector3, mesh: THREE.Mesh) => number) => () => void): void {
    this.lateOwed = false
    this.lateLevel = qualityLevel.value
    this.lateWait = 0
    const meshes: THREE.Mesh[] = []
    if (this.findsLeftOut() && this.findsEntered !== qualityLevel.value && this.hasFinds()) meshes.push(this.findWarmMesh())
    // A deferred entry prepares only pools beside the landing.
    if (this.poolEntered !== qualityLevel.value && this.sampler.data.caverns?.some(c => c.mineralPool)) meshes.push(this.springWarmMesh())
    const falls = this.fallsEntered !== qualityLevel.value ? this.fallMeshes() : []
    meshes.push(...falls)
    this.cancelLate?.()
    // With them goes how far a driver is from seeing the first find or pool: what is reached soonest is prepared first (#1477).
    const { caverns = [], size } = this.sampler.data
    const metres = (eye: THREE.Vector3, x: number, z: number) => Math.hypot(wrapDelta(eye.x, x, size), wrapDelta(eye.z, z, size))
    this.cancelLate = meshes.length ? warm(meshes, undefined, (eye, mesh) => caverns.reduce((least, c) => {
      const p = c.mineralPool
      if (falls.includes(mesh) && !c.deep) return least
      if (mesh !== this.springWarm) return Math.min(least, metres(eye, c.centreX, c.centreZ) - c.clearRadius - PLAYER_RING)
      return p ? Math.min(least, metres(eye, p.x, p.z) - POOL_SEEN) : least
    }, Infinity)) : null
  }

  private shadowWarm: THREE.Mesh | null = null
  private shadowWarmMesh(): THREE.Mesh {
    if (!this.shadowWarm) {
      const zeros = new Float32Array(3)
      const geometry = caveRockGeometry('cave-shadow-warm', {
        // Coincident vertices cannot leave a pixel in either shadow map.
        positions: new Float32Array(9), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        skin: zeros, light: zeros, glow: zeros, volcanic: zeros, indices: new Uint32Array([0, 1, 2]),
      })
      this.shadowWarm = new THREE.Mesh(geometry, this.caveRock.material)
      this.shadowWarm.name = geometry.name
      this.shadowWarm.castShadow = this.shadowWarm.receiveShadow = true
      this.shadowWarm.visible = this.shadowWarm.frustumCulled = false
    }
    if (!this.shadowWarm.parent) this.group.add(this.shadowWarm)
    return this.shadowWarm
  }

  private springWarm: THREE.Mesh | null = null
  private springWarmMesh(): THREE.Mesh {
    this.springWarm ??= springStandIn()
    if (this.springWarm.parent !== this.group) this.group.add(this.springWarm)
    return this.springWarm
  }
  private findWarm: THREE.Mesh | null = null
  /** A one-triangle mesh carrying the finds' material and attributes, for precompilation only. */
  private findWarmMesh(): THREE.Mesh {
    if (!this.findMat) this.findMat = createCaveFindMaterial(this.caveRock.sunOnGround)
    if (!this.findWarm) {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3))
      g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3))
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(9).fill(0.5), 3))
      g.setAttribute('findAttr', new THREE.BufferAttribute(new Float32Array(12), 4))
      // Indexed like the real finds' geometry, so the warmed pipeline is the one they draw with.
      g.setIndex(new THREE.BufferAttribute(new Uint32Array([0, 1, 2]), 1))
      this.findWarm = new THREE.Mesh(g, this.findMat)
      this.findWarm.name = 'cave-finds-warm'
      // The covered warm-up draws the scene with each yielded mesh made visible: a mesh outside the
      // scene is never drawn and warms nothing (#724: the finds were built in view on phone wherever
      // the first cavern loaded in play). Kept in the caves' group, hidden, never culled.
      this.findWarm.visible = false
      this.findWarm.frustumCulled = false
    }
    if (this.findWarm.parent !== this.group) this.group.add(this.findWarm)
    this.findWarm.receiveShadow = resolvedQualityProfile() !== 'mobile'
    return this.findWarm
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  /** A camera cut must restore the new view in the same frame, before fauna update. */
  afterCamera(): void {
    this.cameraLed = true
    this.place()
    if (this.camera) for (const e of this.entries) {
      e.wonders?.hall?.afterCamera(this.view, this.camera.position, this.sampler.data.size, this.driverX, this.driverZ)
    }
  }

  update(dt = 0): void {
    this.sawUpdate = true
    this.nonUrgentRanThisFrame = false
    this.stageJustRan = this.stageRan
    this.stageRan = false
    if ((this.pendingFar.length > 0 || this.farWork) && !this.holdFarFlush?.()) this.flushPendingFar()
    this.stepRedo()
    if (this.hasVolcanoChamber) {
      if (Number.isFinite(dt) && dt > 0) this.caveRock.clock.value += dt
      this.caveRock.lavaGlow.value = Math.max(0, Math.min(2, worldSpringCaveGlow.value))
    }
    if (!this.cameraLed) this.place()
    if (this.deepFalls && this.camera) this.deepFalls.update(dt, this.camera.position)
    if (this.lateOwed || this.lateLevel !== qualityLevel.value) this.warmLate(dt)
  }

  /** Round-robin cursor: at most one cavern's sun share is worked out a frame. */
  private sunCursor = 0
  private lastSunMs = NaN

  /**
   * The sun's direction (#602, the cave fill): how much of each cavern's floor it lights, put on
   * that cavern's meshes for rockMaterial.ts. Bounded so it never costs a frame:
   *  - nothing at all while the fill is off (light.caveBounce 0, the production default);
   *  - only caverns within SUN_NEAR of the camera (a world has at most one today, cavernLayout.ts);
   *  - at most one cavern's rays a frame (about 1 ms), taking turns;
   *  - a cavern's share is worked out again only once the sun has moved SUN_STEP from where it was
   *    last measured (at the shortest 240 s day, about 1.5 times a second), and the share drawn
   *    eases toward it, so a step never shows.
   */
  setSun(dir: { x: number; y: number; z: number }): void {
    if (caveBounce.value <= 0 || !this.entries.length || !Number.isFinite(dir.x + dir.y + dir.z)) return
    const dirLen = Math.hypot(dir.x, dir.y, dir.z)
    if (!(dirLen > 1e-6)) return
    const dxSun = dir.x / dirLen, dySun = dir.y / dirLen, dzSun = dir.z / dirLen
    const now = performance.now()
    const dt = Number.isFinite(this.lastSunMs) ? Math.max(0, Math.min(0.25, (now - this.lastSunMs) / 1000)) : 0
    this.lastSunMs = now
    const cam = this.camera?.position
    const camValid = Boolean(cam && Number.isFinite(cam.x + cam.z))
    const size = this.sampler.data.size
    const n = this.entries.length
    for (let k = 0; k < n; k++) {
      const entry = this.entries[(this.sunCursor + k) % n]
      if (isSubmergedCavern(entry.placement)) continue
      const sun = entry.sun
      let near = true
      if (camValid) {
        const dx = size > 0 ? wrapDelta(cam!.x, entry.placement.centreX, size) : entry.placement.centreX - cam!.x
        const dz = size > 0 ? wrapDelta(cam!.z, entry.placement.centreZ, size) : entry.placement.centreZ - cam!.z
        near = dx * dx + dz * dz < SUN_NEAR * SUN_NEAR
      }
      if (!near || dxSun * sun.x + dySun * sun.y + dzSun * sun.z > SUN_STEP_COS) continue
      sun.x = dxSun; sun.y = dySun; sun.z = dzSun
      sun.target = cavernSunShare(this.sampler.data, entry.placement, sun)
      // A first measurement is shown at once; later ones ease in.
      if (!sun.measured) { sun.share = sun.target; sun.measured = true }
      this.sunCursor = (this.sunCursor + k + 1) % n
      break
    }
    const ease = Math.min(1, dt * SUN_EASE)
    for (const entry of this.entries) {
      const sun = entry.sun
      sun.share += (sun.target - sun.share) * ease
      if (entry.near) { entry.near.ground.userData.caveSunShare = sun.share; entry.near.rock.userData.caveSunShare = sun.share }
      entry.far.ground.userData.caveSunShare = sun.share
      entry.far.rock.userData.caveSunShare = sun.share
    }
  }

  /**
   * The sky each cavern's mouth(s) look at (#644, #662): the horizon colour in the outward portal
   * direction(s) this frame, put on its meshes for rockMaterial.ts. Through-tunnels blend both
   * valley horizons so dual portals tint the rock smoothly from either end.
   */
  setMouthSky(): void {
    if (!horizonSky.valid) return
    for (const entry of this.entries) {
      const c = entry.placement
      let colour: [number, number, number]
      if (isSubmergedCavern(c)) {
        // Underwater sea caves keep pure submarine ambient without dry sky horizon tint (#705).
        entry.mouthSky[0] = 0
        entry.mouthSky[1] = 0
        entry.mouthSky[2] = 0
        colour = entry.mouthSky
      } else {
        colour = horizonToward(-c.dirX, -c.dirZ, entry.mouthSky)
        if (c.through) {
          const b = horizonToward(c.dirX, c.dirZ, _mouthSkyB)
          colour[0] = (colour[0] + b[0]) * 0.5
          colour[1] = (colour[1] + b[1]) * 0.5
          colour[2] = (colour[2] + b[2]) * 0.5
        }
      }
      if (entry.near) { entry.near.ground.userData.caveMouthSky = colour; entry.near.rock.userData.caveMouthSky = colour }
      entry.far.ground.userData.caveMouthSky = colour
      entry.far.rock.userData.caveMouthSky = colour
    }
  }

  dispose(): void {
    this.clear()
    this.deepFalls?.dispose()
    this.deepFalls = null
    retire(this.findWarm, this.springWarm)
    this.springWarm?.geometry.dispose()
    this.shadowWarm?.geometry.dispose()
    this.springWarm = null
    this.findMat?.dispose()
    this.findWarm?.geometry.dispose()
    this.findMat = null
    this.findWarm = null
    this.scene.remove(this.group)
  }
}
