import { FarGroup } from '../../../core/farGroup'
/**
 * Ares residents (issue #863, #1745): the Rust tumblers, drawn.
 *
 * plan.ts picks their playground and timetable from the world's seed; pose.ts says where each
 * one is at a moment of the room clock. The five tumblers share one shape and have five
 * separate skeletons. It follows the other families' rules: nothing moves while the game is
 * paused or an Ultra Shot is being taken, each animal is switched whole between three levels
 * of detail by distance, and the quality level scales how far off they are drawn.
 *
 * Tumblers roll around parked hulls. Anyone passing in a vehicle
 * gets a look: standing tumblers turn their heads, and balls at rest in the pile open enough to
 * peer out. Dust skimmers were removed from Rift/Mars spawning in #1745.
 */
import { buildResident, nearArrival } from '../residentBuild'
import * as THREE from 'three/webgpu'
import { drain, LateJob, type SliceStep } from '../../../core/sliced'
import { Arrival } from '../arrival'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { faunaDetail, faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { nearestImage, wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { markStaticCurveTree } from '../../curve'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { deflectVehicle, worldPeople, worldVehicles, type WorldPerson } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { freezeMatrix } from '../../staticMatrix'
import type { TerrainData } from '../../terrain/generate'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { memberOf, type Whereabouts } from '../meet'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { creatureRoomEpoch } from '../events'
import {
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState, createShieldBounce, stepCreatureShield,
  type CreatureShieldState, type ShieldActor,
} from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import { keepsake } from '../keepsakes'
import { FaunaBatch } from '../worldFauna/batch'
import type { WorldFaunaContext } from '../worldFauna'
import { joint, materials, randomStream } from '../worldFauna/sculpt'
import { rustTumbler } from './models/rustTumbler'
import type { TumblerModel, TumblerPose } from './models/types'
import { planAresSteps, TUMBLERS, type AresPlan } from './plan'
import { parking, reach as vehicleReach, roundWay, type Driver, type Park } from './traffic'
import { piecesStanding, roundThePieces, type Way } from '../ways'
import { followRoll, newTumblerState, tumblerPose, type TumblerState } from './pose'
import { newScoutState, SCOUT, ScoutCompany, worthATrip, type Parked, type ScoutWorld } from './scoutCompany'
import { activeCompany, showCompany } from '../iceFauna/activeCompany'
import { madeWorld } from '../../terrain/madeGround'
import { pieceGap, type KeepOut } from '../../terrain/scatter'

/** The biggest thing somebody can build that the scout just rolls round, metres from its middle. Before a bigger one it waits. */
const ROUNDS = 7
/** How far from a pad, a road's edge, a base and a monolith the animals' ground must lie, metres. */
export const ARES_KEEP = { pad: 34, road: 9, base: 8, monolith: 6 } as const
const NOTICE = 50
const NO_PARKS: readonly Park[] = []
const TUMBLER_NAMES = ['Rust tumbler leader', 'Rust tumbler second', 'Rust tumbler third', 'Rust tumbler fourth', 'Rust tumbler last'] as const

/** True on the red desert. */
export function isAresWorld(data: Pick<TerrainData, 'settings'>): boolean {
  return data.settings.look === 9
}

/**
 * Whether a disc is clear of everything built: arrival pads, roads, bases and monoliths, plus
 * whatever the terrain itself reports (`extra`). Pure in the world's data.
 */
export function aresKeepOut(data: TerrainData, extra?: (x: number, z: number, radius: number) => boolean) {
  const size = data.size, wraps = size > 0 && Number.isFinite(size)
  const d2 = (ax: number, az: number, bx: number, bz: number) => {
    const dx = wraps ? wrapDelta(ax, bx, size) : bx - ax, dz = wraps ? wrapDelta(az, bz, size) : bz - az
    return dx * dx + dz * dz
  }
  const half = size * .5, last = data.resolution - 1
  const roadAt = (x: number, z: number) => {
    const wx = wraps ? wrapCoord(x, size) : x, wz = wraps ? wrapCoord(z, size) : z
    const ix = Math.max(0, Math.min(last, Math.round((wx + half) / data.cell)))
    const iz = Math.max(0, Math.min(last, Math.round((wz + half) / data.cell)))
    return data.roadDist[iz * data.resolution + ix]
  }
  return (x: number, z: number, radius: number): boolean => {
    // The Cyber invitation parks a room in five rows about this point (meet.ts).
    if (d2(x, z, -160, 100) < (60 + radius) ** 2) return false
    for (const pad of data.layout.spawns) if (d2(x, z, pad.x, pad.z) < (ARES_KEEP.pad + radius) ** 2) return false
    if (roadAt(x, z) < ARES_KEEP.road + radius + data.cell) return false
    for (const base of data.spaceBases ?? []) if (d2(x, z, base.x, base.z) < (Math.max(base.gradeRadius ?? 0, base.footprintRadius, base.plinthRadius) + ARES_KEEP.base + radius) ** 2) return false
    for (const built of data.architectures ?? []) if (d2(x, z, built.x, built.z) < (built.radius * built.scale + ARES_KEEP.monolith + radius) ** 2) return false
    return extra ? extra(x, z, radius) : true
  }
}

/**
 * Everything solid that the game itself builds on Mars, as circles: bases, monoliths, arches, and what the canyon landing brings
 * (riftTraffic/plan.ts): the town with its homes, its three raised avenues and its mast, the landing pad beside it, and the port
 * with its lifts and tanks. Roads on the ground are not in it. Natural rock answers for itself.
 */
export function builtInto(data: Pick<TerrainData, 'spaceBases' | 'architectures' | 'arches' | 'monument' | 'riftTraffic'>) {
  const list: { x: number; z: number; radius: number }[] = []
  const add = ({ x, z }: { x: number; z: number }, radius: number) => list.push({ x, z, radius })
  for (const base of data.spaceBases ?? []) add(base, Math.max(base.footprintRadius, base.plinthRadius))
  for (const built of data.architectures ?? []) add(built, built.radius * built.scale)
  for (const arch of data.arches ?? []) add(arch, arch.halfSpan + 2 * arch.pierRadius)
  if (data.monument) add(data.monument, data.monument.radius)
  const rift = data.riftTraffic
  if (!rift) return list
  const { town, beacon } = rift, c = Math.cos(town.yaw), s = Math.sin(town.yaw)
  const inTown = (x: number, z: number, radius: number) => add({ x: town.x + c * x + s * z, z: town.z + c * z - s * x }, radius)
  // The outermost homes end 109 m from the hub and the longest avenue at 160 (riftColony/lots.ts, roads.ts).
  inTown(0, 0, 110)
  for (const [x, z] of [[0, 1], [-1, 0], [1, 0]]) for (let d = 112; d < 160; d += 10) inTown(d * x, d * z, 12)
  if (beacon) inTown(beacon.x, beacon.z, 7)
  add(rift.townPad, 11)
  // The blast apron ends at 78 m (spaceport/site.ts); the towers, both lifts, the cargo ship and the tanks stand on it.
  add(rift.port, 80)
  return list
}

interface Shielded {
  shieldState: CreatureShieldState
  shieldVisual?: CreatureShieldVisual
  lastShieldPulseSeq?: number
  shieldRadius: number
  shieldRx: number
  shieldRy: number
  shieldRz: number
  shieldOffsetX: number
  shieldOffsetY: number
}
interface Tumbler extends Shielded { root: THREE.Group; model: TumblerModel; state: TumblerState; drawn: TumblerPose; eased: boolean; peek: number }

export interface AresFaunaHandle {
  update(seconds: number): void
  dispose(): void
  /** The playground and timetable, for tools and tests; absent where no open desert lies near the pad. */
  plan?: AresPlan
  /** The ground they play on, moved away from a piece or not, and what every page has to agree on (creatures/cast.ts). */
  displaced?: boolean
  ways?(): Iterable<Way>
  round(): unknown
  whereabouts?(animal: string, t: number): Whereabouts | undefined
  /** Triangles of one tumbler in its near, middle and far levels. */
  triangles: { tumbler: readonly number[] }
}

function aresCoat(mobile: boolean) {
  const palette = materials(mobile)
  palette.fur.name = 'Ares wildlife coat'
  palette.polished.name = 'Ares wildlife gloss'
  return palette
}

const newShield = (radius: number): Shielded => ({
  shieldState: createCreatureShieldState(), shieldRadius: radius, shieldRx: radius, shieldRy: radius * .7, shieldRz: radius, shieldOffsetX: 0, shieldOffsetY: radius * .6,
})

export function createAresFauna(ctx: WorldFaunaContext): AresFaunaHandle {
  return drain(aresSteps(ctx))
}

export function* aresSteps(ctx: WorldFaunaContext): Generator<SliceStep, AresFaunaHandle> {
  const { data, game, sampler } = ctx
  const { scene, camera } = game
  const wrapSize = data.size
  const hasWrap = wrapSize > 0 && Number.isFinite(wrapSize)
  const dxW = (from: number, to: number) => (hasWrap ? wrapDelta(from, to, wrapSize) : to - from)
  const dist2W = (ax: number, az: number, bx: number, bz: number) => {
    const dx = dxW(ax, bx), dz = dxW(az, bz)
    return dx * dx + dz * dz
  }
  const land = (x: number, z: number) => sampler.heightAt(x, z)
  const arrival = ctx.arrival ?? new Arrival(data, sampler, ctx.clear)
  const playground = (plan: AresPlan | undefined): Way[] => plan ? [plan.site] : []
  const { plan: found, displaced } = yield* roundThePieces({ ...ctx, arrival }, ({ clear }) => planAresSteps({
    seed: data.seed, ground: land,
    liquid: ctx.stillWater ?? ctx.liquidHeightAt,
    clear: aresKeepOut(data, (x, z, r) => arrival.open(x, z, r) && (clear?.(x, z, r) ?? true)),
    windX: data.layout.windX, windZ: data.layout.windZ,
  }, arrival), playground)
  if (!found) return { update() {}, dispose() {}, displaced, round: () => undefined, triangles: { tumbler: [0, 0, 0] } }
  const plan = found, site = plan.site

  const sizeOf = (k: KeepOut) => Math.hypot(wrapCoord(k.x2 - k.x, wrapSize), wrapCoord(k.z2 - k.z, wrapSize)) / 2 + k.r
  // The scout can leave all this with Rey (#2050), over the world as it was made: on roads and pads too, but round every
  // stone, base and monolith. What players have built since is asked by the one who proposes the way.
  const made = madeWorld(sampler), solid = ctx.asMade?.bare ?? (data.made && ctx.asMade?.clear) ?? ctx.unbuilt?.bare ?? ctx.bare ?? ctx.unbuilt?.clear ?? ctx.clear
  const stands = builtInto(data)
  const scoutWorld: ScoutWorld = {
    size: wrapSize, now: land,
    ground: (x, z) => made.heightAt(x, z),
    liquid: ctx.asMade?.stillWater ?? ctx.stillWater ?? ctx.liquidHeightAt,
    clear(x, z, radius) {
      for (const b of stands) if (dist2W(x, z, b.x, b.z) < (b.radius + radius) ** 2) return false
      return solid?.(x, z, radius) ?? true
    },
    unbuilt(x, z, radius) {
      for (const piece of piecesStanding().pieces) if (pieceGap(piece, x, z, wrapSize) < piece.r + radius) return false
      return true
    },
    built: () => piecesStanding().pieces,
    hall: (x, z, radius) => piecesStanding().pieces.some(piece => sizeOf(piece) > ROUNDS && pieceGap(piece, x, z, wrapSize) < piece.r + radius),
  }
  yield
  const travels = yield* worthATrip(plan, scoutWorld), company = new ScoutCompany(plan, scoutWorld, travels)
  /** Where the scout was last seen on its way with somebody, or not. */
  const abroad = newScoutState()
  let out = false

  let ready = false
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = joint(scene, 'Ares wildlife')
  freezeMatrix(top)
  const palette = keepsake('coat', () => aresCoat(mobile))
  const batch = new FaunaBatch()
  const tumblers: Tumbler[] = []
  const triangles: AresFaunaHandle['triangles'] = { tumbler: [] }
  const guarded: { shield: Shielded; root: THREE.Object3D; at: TumblerState }[] = []
  // Eight saddle bones, three per leg, neck, face, eyes and tail.
  batch.standIn(top, palette.fur, palette.polished, !mobile, 24, land)
  top.visible = false
  const bodies = new LateJob((function* (): Generator<SliceStep, void> {
    for (let i = 0; i < TUMBLERS; i++) {
      const root = joint(top, TUMBLER_NAMES[i])
      const model = yield* batch.alikeSteps('tumbler', () => rustTumbler({ mobile, palette, batch, random: randomStream(data.seed ^ (0x7ab1 + i * 0x9e3)) }, root))
      yield
      tumblers.push({ root, model, state: newTumblerState(), drawn: { curl: 0, roll: 0, stride: 0, trot: 0, stand: 0, yaw: 0, pitch: 0, blink: 0 }, eased: false, peek: 0, ...newShield(.42) })
    }
    yield* batch.buildSteps(top, palette.fur, palette.polished, !mobile, land)
    const levelTriangles = (name: string) => ['near', 'middle', 'far'].map(level => top.children
      .filter(mesh => (mesh as THREE.SkinnedMesh).isSkinnedMesh && mesh.name.startsWith(name + ',') && mesh.name.includes(`, ${level} `))
      .reduce((sum, mesh) => sum + (mesh as THREE.SkinnedMesh).geometry.index!.count / 3, 0))
    triangles.tumbler = levelTriangles(TUMBLER_NAMES[0])
    guarded.push(
      ...tumblers.map(one => ({ shield: one, root: one.root, at: one.state })),
    )

    // Fit each force field to the tumbler's own silhouette as a ball, on four feet and stood up.
    const fits = new Map<object, ReturnType<typeof batch.fitEllipsoid>>()
    const fit = (shape: object, animal: Shielded, root: THREE.Group, poses: (() => void)[]) => {
      root.position.set(0, 0, 0)
      root.rotation.set(0, 0, 0)
      const fitted = fits.get(shape) ?? batch.fitEllipsoid(root, poses)
      fits.set(shape, fitted)
      if (!fitted) return
      animal.shieldOffsetX = fitted.offsetX; animal.shieldOffsetY = fitted.offsetY
      animal.shieldRx = fitted.rx; animal.shieldRy = fitted.ry; animal.shieldRz = fitted.rz
      animal.shieldRadius = fitted.radius
      root.userData.shieldBounds = fitted
    }
    const openTumbler: TumblerPose = { curl: 0, roll: 0, stride: 0, trot: 0, stand: 0, yaw: 0, pitch: 0, blink: 0 }
    for (const animal of tumblers) {
      yield
      fit(rustTumbler, animal, animal.root, [
        () => animal.model.pose({ ...openTumbler, curl: 1 }), () => animal.model.pose(openTumbler),
        () => animal.model.pose({ ...openTumbler, stand: 1 }), () => animal.model.pose({ ...openTumbler, stand: 1, yaw: .75 }),
      ])
    }
    // Everyone is in its place from the start, drawn or not: tools, tests and the first frame
    // after the player arrives find the animals where the clock has them.
    {
      const t = dayNow()
      for (let i = 0; i < tumblers.length; i++) {
        const state = tumblerPose(plan, i, t, land, tumblers[i].state)
        tumblers[i].root.position.set(state.x, state.y, state.z)
        tumblers[i].root.rotation.set(0, state.yaw, state.slope, 'YZX')
      }
    }
    markStaticCurveTree(top)
    ready = true
  })())
  // Made again after a brush stroke (#542), they wear the shapes they had, and nobody sees them go and come.
  const worn = batch.expect(['tumbler'])

  // One pooled force field, warmed under the loading cover with the coats.
  const MAX_POOLED_SHIELDS = 2
  const shieldPool: CreatureShieldVisual[] = [new CreatureShieldVisual(scene)]
  shieldPool[0].resetForPool()
  let disposed = false, shieldWarmPending = false
  const acquireShield = (): CreatureShieldVisual => {
    const recycled = shieldPool.pop()
    if (recycled) { recycled.activateFromPool(); return recycled }
    return new CreatureShieldVisual(scene)
  }
  const releaseShield = (visual: CreatureShieldVisual): void => {
    if (shieldPool.length < MAX_POOLED_SHIELDS) { visual.resetForPool(); shieldPool.push(visual) }
    else visual.dispose()
  }
  const warmMeshes = function* (): Iterable<THREE.Mesh> {
    if (disposed) return
    for (const mesh of batch.warmMeshes(camera)) {
      // Discover both skin graphs in one covered draw. The shade and shield can wait (#1130).
      if (mesh.material === palette.fur || mesh.material === palette.polished) mesh.userData.coveredGraphGroup = top.uuid
      yield mesh
    }
    const warmShield = shieldPool[0]
    if (warmShield) {
      warmShield.prepareForWarm(camera)
      shieldWarmPending = true
      yield warmShield.mesh
    }
  }
  const range = mobile ? 90 : 160, near = mobile ? 5 : 8, mid = mobile ? 16 : 26
  const reachOut = site.radius + 12
  // To the nearer of their ground and the scout, when it is out with somebody.
  const away = (p: { x: number; z: number }) => Math.sqrt(Math.min(dist2W(p.x, p.z, site.x, site.z), out ? dist2W(p.x, p.z, abroad.x, abroad.z) : Infinity))
  const sight = () => reachOut + range * 1.5 * faunaRange.value
  const nearSite = () => nearArrival(game, away, sight())
  const far = new FarGroup('Mars wildlife', warmMeshes, away, eye => away(eye) < sight(), 'there', undefined,
    { inSight: nearSite, sight })
  const warmUp = {
    farGroups: () => [far],
    precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes,
    async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>) {
      // A distant coat compiles asynchronously after landing, but Three builds the
      // mipmap pipeline synchronously on first upload. Do that under cover (#1130).
      if (game.backend === 'webgpu' && palette.fur.map) game.renderer.initTexture(palette.fur.map)
      const placed = camera.position.x !== 0 || camera.position.z !== 0 || worldPeople().length > 0 || [...game.pendingResumes?.() ?? []].length > 0
      if (!ready && (!placed || nearSite())) await bodies.covered(yieldFrame, 'Building Mars animals', 2)
      if (ready) update(last)
    },
    prepareWorldCapture() {
      if (!ready && nearSite()) bodies.now()
    },
    dispose() {},
  }
  const warming = typeof game.add === 'function'

  const seen = new Map<number, Driver & { speed: number; seen: number; steady: number; braking: number }>()
  const parked = parking(site, wrapSize, land)
  let parks: Park[] = []
  const moving: WorldPerson[] = []
  const standing: Parked[] = [], spare: Parked[] = [], driving: Parked[] = [], drivers: Parked[] = []
  const self: WorldPerson = { id: 0, x: 0, y: 0, z: 0 }
  const alone = [self]
  const shieldActor: ShieldActor = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false }
  const bounceOut = createShieldBounce()
  const cooldowns = new Map<number, number>()
  const fallbackSpeed = (id: number) => seen.get(id)?.speed ?? 0
  const hideShield = (animal: Shielded) => {
    if (!animal.shieldVisual) return
    releaseShield(animal.shieldVisual)
    animal.shieldVisual = undefined
  }
  const placeShieldActor = (animal: Shielded, pose: { x: number; y: number; z: number; yaw: number }) => {
    shieldActor.x = pose.x + animal.shieldOffsetX * Math.cos(pose.yaw)
    shieldActor.y = pose.y + animal.shieldOffsetY
    shieldActor.z = pose.z - animal.shieldOffsetX * Math.sin(pose.yaw)
    shieldActor.radius = animal.shieldRadius
    shieldActor.naturalEscape = false
  }
  let tileX = 0, tileZ = 0
  const syncShield = (animal: Shielded, pose: { x: number; y: number; z: number; yaw: number }, dt: number, seconds: number, vehicles: readonly WorldPerson[], cheap: boolean) => {
    if (!(faunaShield.value > 0)) { hideShield(animal); return }
    placeShieldActor(animal, pose)
    if (stepCreatureShield(animal.shieldState, shieldActor, vehicles, seconds, faunaShieldBounce.value, bounceOut, fallbackSpeed, cooldowns, wrapSize)) {
      deflectVehicle(bounceOut.vehicleId, bounceOut.vx, bounceOut.vy, bounceOut.vz, bounceOut.wx, bounceOut.wy, bounceOut.wz)
    }
    const newPulse = animal.shieldState.pulseSeq > (animal.lastShieldPulseSeq ?? 0)
    if (!newPulse && !animal.shieldVisual) return
    if (newPulse) animal.lastShieldPulseSeq = animal.shieldState.pulseSeq
    const visual = animal.shieldVisual ??= acquireShield()
    visual.update(dt, seconds, animal.shieldState, shieldActor.x + tileX, shieldActor.y, shieldActor.z + tileZ,
      animal.shieldRx, animal.shieldRy, animal.shieldRz, pose.yaw, cheap)
    if (!visual.mesh.visible) { releaseShield(visual); animal.shieldVisual = undefined }
  }
  let last = 0
  // A shot is absorbed by the field. The animal inside takes no notice of it at all.
  const unhear = onDisturbance((x, y, z, radius, _source, kind) => {
    if (disposed || kind !== DISTURBANCE_LASER || game.isPaused || !(faunaShield.value > 0)) return
    for (const one of guarded) {
      if (!one.root.visible) continue
      placeShieldActor(one.shield, one.at)
      absorbCreatureShieldLaser(one.shield.shieldState, shieldActor, x, y, z, radius, last, wrapSize)
    }
  })
  let shotDt = 1 / 60, shotNow = 0
  const scanShot = (x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
    for (const one of guarded) {
      if (!one.root.visible) continue
      placeShieldActor(one.shield, one.at)
      absorbCreatureShieldShot(one.shield.shieldState, shieldActor, x, y, z, vx, vy, vz, shotDt, shotNow, wrapSize)
    }
  }

  const gaze = { x: 0, z: 0 }
  // The room clock can step when the network first syncs: follow it without a jump unless the
  // gap is too large to walk off.
  let shown = Number.NaN
  let selfReady = false, gazing = false
  let epoch = -1

  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    const eye = camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const reach = faunaRange.value
    const canDraw = reach > 0 && (ready || game.worldInView) && far.mayDraw(eye)
    if (!ready) {
      last = seconds
      if (game.worldInView) {
        buildResident(bodies, game, away, eye, sight(), { canDraw })
      }
      if (!ready) return
    }
    if (shieldWarmPending) {
      shieldWarmPending = false
      for (const pooled of shieldPool) pooled.resetForPool()
    }
    if (epoch !== creatureRoomEpoch) {
      epoch = creatureRoomEpoch
      seen.clear()
      shown = NaN
    }
    const initialized = Number.isFinite(shown)
    const rawDt = seconds - last
    const paused = Boolean(game.isPaused)
    // Paused, or an Ultra Shot redraw with the clock stopped (#796): nothing here advances.
    const frozen = initialized && (paused || !(rawDt > 0))
    const dt = frozen ? 0 : rawDt
    const simTime = frozen ? last : seconds
    if (!frozen) last = seconds
    if (!frozen) look(dayNow())
    const inReach = canDraw && away(eye) < sight()
    top.visible = inReach
    if (!inReach) {
      company.inviting = false
      if (!frozen) shown = NaN
      if (!frozen) for (const one of guarded) hideShield(one.shield)
      return
    }
    if (hasWrap) {
      const nextX = nearestImage(site.x, eye.x, wrapSize) - site.x, nextZ = nearestImage(site.z, eye.z, wrapSize) - site.z
      if (nextX !== tileX || nextZ !== tileZ) {
        tileX = nextX; tileZ = nextZ
        top.position.set(tileX, 0, tileZ)
        top.updateMatrix()
        top.updateMatrixWorld(true)
      }
    }
    let snapped = false
    if (!frozen) {
      const room = dayNow()
      if (!initialized || !(Math.abs(room - shown) < 20) || !(dt > 0 && dt < .6)) { shown = room; snapped = true }
      else shown += dt * (1 + Math.max(-.5, Math.min(.5, (room - shown - dt) * .5)))
    }
    // Offline, in the lab and in tests there is nobody but the camera.
    let people = worldPeople()
    if (!people.length) {
      if (!frozen || !selfReady) { self.x = eye.x; self.y = eye.y; self.z = eye.z; selfReady = true }
      people = alone
    }
    // A free camera may attract a glance. It has no hull or dust to follow.
    const vehicles = worldVehicles()
    if (!frozen) {
      moving.length = standing.length = driving.length = 0
      for (const person of vehicles) {
        if (!Number.isFinite(person.x + person.z)) continue
        const x = nearestImage(person.x, site.x, wrapSize), z = nearestImage(person.z, site.z, wrapSize)
        let was = seen.get(person.id)
        if (!was) {
          was = { x, z, vx: 0, vz: 0, speed: 0, seen: simTime, steady: 0, braking: 0 }
          seen.set(person.id, was)
        }
        const track = dt > 0 && dt < .6 && !snapped
        const vx = person.vx ?? (track ? (x - was.x) / dt : 0)
        const vz = person.vz ?? (track ? (z - was.z) / dt : 0)
        was.braking = track ? (was.speed - Math.hypot(vx, vz)) / dt : 0
        was.steady = track && Math.hypot(vx - was.vx, vz - was.vz) < 3 * dt ? was.steady + dt : 0
        was.vx = vx; was.vz = vz; was.speed = Math.hypot(vx, vz)
        was.x = x; was.z = z; was.seen = simTime
        // A parked car is an obstacle for the route, never a body for a shield to move.
        if (was.speed > .45) {
          moving.push(person)
          const at = out ? abroad : site, car = drivers[driving.length] ??= { x: 0, z: 0, radius: 0 }
          car.x = nearestImage(person.x, at.x, wrapSize); car.z = nearestImage(person.z, at.z, wrapSize)
          car.radius = vehicleReach(person); car.id = person.id; car.vx = was.vx; car.vz = was.vz
          driving.push(car)
        } else {
          const car = spare[standing.length] ??= { x: 0, z: 0, radius: 0, id: -1 }
          car.x = person.x; car.z = person.z; car.radius = vehicleReach(person); car.id = person.id
          standing.push(car)
        }
      }
      parks = parked(shown, vehicles, tumblers, seen)
      // Beside the scout, on whichever side of the world's edge that is.
      for (const car of standing) { const at = out ? abroad : site; car.x = nearestImage(car.x, at.x, wrapSize); car.z = nearestImage(car.z, at.z, wrapSize) }
      // What somebody has built since it rolls round like a car, for everybody alike. Before a
      // hall it waits, when nobody asks for a way past it.
      const at = out ? abroad : site
      for (const k of piecesStanding().pieces) {
        const hx = wrapCoord(k.x2 - k.x, wrapSize) / 2, hz = wrapCoord(k.z2 - k.z, wrapSize) / 2, radius = sizeOf(k)
        const x = nearestImage(k.x + hx, at.x, wrapSize), z = nearestImage(k.z + hz, at.z, wrapSize)
        if (radius > ROUNDS || (x - at.x) ** 2 + (z - at.z) ** 2 > 100 ** 2) continue
        const piece = spare[standing.length] ??= { x: 0, z: 0, radius: 0, id: -1 }
        piece.x = x; piece.z = z; piece.radius = radius; piece.id = -1
        standing.push(piece)
      }
      company.update(shown, dt, vehicles[0], standing, driving)
      if (seen.size > vehicles.length + 16) for (const [id, entry] of seen) if (simTime - entry.seen > 30) seen.delete(id)
      if (cooldowns.size > 32) for (const [id, at] of cooldowns) if (simTime - at > 10) cooldowns.delete(id)
      if (dt > 0 && faunaShield.value > 0) { shotDt = dt; shotNow = simTime; forEachActiveShot(scanShot) }

      // Who is worth a look: the nearest person within fifty metres of the middle of the line.
      const lead = tumblers[2].state
      let guest: WorldPerson | undefined, best = NOTICE * NOTICE
      if (initialized) for (const person of people) {
        if (!Number.isFinite(person.x + person.z)) continue
        const d = dist2W(lead.x, lead.z, person.x, person.z)
        if (d > 9 && d < best) { best = d; guest = person }
      }
      gazing = Boolean(guest)
      if (guest) { gaze.x = lead.x + dxW(lead.x, guest.x); gaze.z = lead.z + dxW(lead.z, guest.z) }
    }
    // Low close detail shortens the nearest range. Keep the middle skin with the
    // eyes and the pale wing rings until the animal really is in the distance.
    const close = near * reach * (faunaDetail.value >= 1 ? 1 : .75)
    const ease = snapped ? 1 : 1 - Math.exp(-9 * dt)
    for (let i = 0; i < tumblers.length; i++) {
      const animal = tumblers[i], { root, state, drawn } = animal
      if (!frozen) {
        const together = !i && company.sample(shown, abroad, standing, driving)
        if (together) Object.assign(state, abroad)
        else tumblerPose(plan, i, shown, land, state, gazing ? gaze : undefined, parks)
        // Home from before a hall, or on again when that is gone: it does not roll through whatever lies between.
        if (!snapped && (i || dist2W(root.position.x, root.position.z, state.x, state.z) < 15 ** 2)) followRoll(state, root.position, root.rotation.y, together ? NO_PARKS : parks, dt, land, together ? 1.3 * SCOUT.sprint : undefined)
      }
      const distance = dist2W(eye.x, eye.z, state.x, state.z) + (eye.y - state.y) ** 2
      root.visible = distance < (range * reach) ** 2
      // The shell plates and the feet need the full skin within 25 m, even on Medium.
      root.userData.level = distance <= 25 ** 2 ? 0 : distance <= Math.max(28, mid * reach) ** 2 ? 1 : 2
      // Placed whether or not it is drawn, so it is in the same place for every player and tool.
      root.position.set(state.x, state.y, state.z)
      root.rotation.set(0, state.yaw, state.slope, 'YZX')
      if (!root.visible) { hideShield(animal); animal.eased = false; continue }
      if (!frozen) syncShield(animal, state, dt, simTime, moving, mobile || distance > 40 * 40)
      // The body's own numbers are exact; only the glance and the peek are eased, so a look
      // that begins or ends never snaps.
      drawn.lounge = state.lounge
      drawn.roll = state.roll; drawn.stride = state.stride; drawn.trot = state.trot; drawn.stand = state.stand; drawn.blink = state.blink
      if (!animal.eased) { animal.peek = state.peek; drawn.yaw = state.lookYaw; drawn.pitch = state.lookPitch; animal.eased = true }
      else if (!frozen) {
        animal.peek += (state.peek - animal.peek) * (snapped ? 1 : 1 - Math.exp(-3 * dt))
        drawn.yaw += (state.lookYaw - drawn.yaw) * ease
        drawn.pitch += (state.lookPitch - drawn.pitch) * ease
      }
      // The timetable's curl is exact, so a ball is whole before it spins; the peek only opens one lying still.
      drawn.curl = Math.min(state.curl, 1 - .45 * animal.peek * state.piled)
      animal.model.pose(drawn)
    }
    batch.sync()
  }

  const scratchTumbler = newTumblerState()
  /** Where somebody has led the scout by now, drawn or not. */
  function look(now: number) {
    company.read(now)
    out = company.sample(now, abroad)
  }
  /** Tumbler `i` at `t` by the plan and the room's records alone. */
  function placed(i: number, t: number): TumblerState {
    return !i && company.sample(t, abroad) ? abroad : tumblerPose(plan, i, t, land, scratchTumbler, undefined, parks)
  }
  // Read the room on demand without sending a proposal. A welcome can
  // arrive before the camera or even the first skeleton reaches the site.
  function readTraffic() {
    const now = dayNow()
    parks = parked(now, worldVehicles())
    look(now)
  }

  // The map and Search keep tracking everyone while the batch is out of sight.
  const mark: WildlifeMark = { x: 0, z: 0, kind: 'rust-tumbler' }
  const unmark = registerWildlifeMarkSource(emit => {
    if (!(faunaRange.value > 0)) return
    const live = ready && top.visible && Number.isFinite(shown) && epoch === creatureRoomEpoch
    if (!live) readTraffic()
    const t = live ? shown : dayNow()
    for (let i = 0; i < TUMBLERS; i++) {
      const at = live ? tumblers[i].state : placed(i, t)
      mark.x = at.x
      mark.z = at.z
      mark.kind = 'rust-tumbler'
      emit(mark)
    }
  })

  let way: ReturnType<typeof roundWay> | undefined
  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    const which = memberOf(animal, 'rust-tumbler')
    if (which === undefined || which >= TUMBLERS) return
    if (!ready || !top.visible || epoch !== creatureRoomEpoch) readTraffic()
    // A neighbour may take the picture in the leader's place.
    const herd = Array.from({ length: TUMBLERS }, (_, i) => {
      const p = placed(i, t)
      return { x: p.x, y: p.y, z: p.z, hx: Math.cos(p.yaw), hz: -Math.sin(p.yaw) }
    })
    const [one] = herd.splice(which, 1)
    return {
      ...one, herd, keep: 7, roaming: true, tall: .52, long: 1.08,
      about: () => ({ home: site.x, hour: 13, way: way ??= roundWay(plan) }),
    }
  }

  const unregisterWildlife = registerWildlifeSource((visit, refX, refZ, queryRadius, wrap) => {
    if (!(faunaRange.value > 0)) return
    if (refX != null && refZ != null && queryRadius != null) {
      look(dayNow())
      const far = (p: { x: number; z: number }, radius: number) => {
        const hx = wrap ? nearestImage(p.x, refX, wrap) : p.x, hz = wrap ? nearestImage(p.z, refZ, wrap) : p.z
        return (hx - refX) ** 2 + (hz - refZ) ** 2 > (radius + queryRadius + 6) ** 2
      }
      if (far(site, reachOut) && !(out && !far(abroad, 2))) return
    }
    const live = ready && top.visible && Number.isFinite(shown) && epoch === creatureRoomEpoch
    if (!live) readTraffic()
    const t = live ? shown : dayNow()
    for (let i = 0; i < TUMBLERS; i++) {
      const animal = tumblers[i]
      const p = live ? animal.state : placed(i, t), friend = !i && travels
      visit(p.x, p.y + (animal?.shieldOffsetY ?? .25), p.z, animal?.shieldRadius ?? .6, 3.4,
        friend ? 'rust-tumbler-scout' : 'rust-tumbler', friend ? 'Rust tumbler scout' : 'Rust tumblers', true, NOTICE)
    }
  })

  function dispose() {
    if (disposed) return
    disposed = true
    if (activeCompany === company) showCompany()
    shieldWarmPending = false
    bodies.drop()
    unmark()
    unregisterWildlife()
    unhear()
    top.removeFromParent()
    far.dispose()
    if (warming) game.remove(warmUp)
    batch.dispose()
    seen.clear()
    cooldowns.clear()
    for (const one of guarded) {
      one.shield.shieldVisual?.dispose()
      one.shield.shieldVisual = undefined
    }
    guarded.length = 0
    for (const pooled of shieldPool) pooled.dispose()
    shieldPool.length = 0
    top.userData.fauna = undefined
    retire(top)
    palette.dispose()
    tumblers.length = 0
    top.clear()
  }

  if (warming) game.add(warmUp, 'Ares wildlife warm-up')
  if (!warming || worn) bodies.now()
  update(0)
  const handle: AresFaunaHandle = { update, dispose, plan, triangles, whereabouts, displaced, ways: () => playground(plan), round: () => plan }
  showCompany(company)
  // Capture tools and the lab find the plan here; the cast keeps only update and dispose.
  top.userData.fauna = handle
  return handle
}

/** The Ares cast for the lead's mount (creatures/cast.ts): id, matches, create. */
export const ARES_CAST = {
  id: 'ares-cast',
  matches: isAresWorld,
  create: aresSteps,
} as const
