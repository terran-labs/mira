/**
 * Ares residents (issue #863): the Rust tumblers and Dust skimmers, drawn.
 *
 * plan.ts picks their playground and timetable from the world's seed; pose.ts says where each
 * one is at a moment of the room clock. The five tumblers and three skimmers share two shapes
 * and have eight separate skeletons. It follows the other families' rules:
 * nothing moves while the game is paused or an Ultra Shot is being taken, each animal is
 * switched whole between three levels of detail by distance, the quality level scales how far
 * off they are drawn. Only animals on the ground need the standard force field.
 *
 * Tumblers roll around parked hulls. Anyone passing in a vehicle
 * gets a look: standing tumblers turn their heads, and balls at rest in the pile open enough to
 * peer out. A skimmer may fly a short arc beside a passing car, following
 * the dust trail the room agreed on.
 */
import { buildResident, nearArrival } from '../residentBuild'
import { FarGroup } from '../../../core/farGroup'
import * as THREE from 'three/webgpu'
import { drain, LateJob, type SliceStep } from '../../../core/sliced'
import { Arrival } from '../arrival'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { faunaDetail, faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { CREATURE_EVENT_LEAD, ESCORT_SECONDS } from '../../../../shared/creatureEvents'
import { nearestImage, wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { markStaticCurveTree } from '../../curve'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { deflectVehicle, worldPeople, worldVehicles, type WorldPerson } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { freezeMatrix } from '../../staticMatrix'
import type { TerrainData } from '../../terrain/generate'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { memberOf, type Whereabouts } from '../meet'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { creatureRoomEpoch } from '../events'
import { flockEscort } from './escort'
import {
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState, createShieldBounce, stepCreatureShield,
  type CreatureShieldState, type ShieldActor,
} from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import { keepsake } from '../keepsakes'
import { FaunaBatch } from '../worldFauna/batch'
import type { WorldFaunaContext } from '../worldFauna'
import { joint, materials, randomStream } from '../worldFauna/sculpt'
import { aresColour, dustSkimmer } from './models/dustSkimmer'
import { rustTumbler } from './models/rustTumbler'
import type { SkimmerModel, SkimmerPose, TumblerModel, TumblerPose } from './models/types'
import { ARES, planAresSteps, SKIMMERS, TUMBLERS, type AresPlan, type AresWorld } from './plan'
import { joinRoll, overfly, parking, roundWay, type Driver, type Escort, type Park } from './traffic'
import { roundThePieces, type Way } from '../ways'
import { newSkimmerState, newTumblerState, nightShare, skimmerPose, tumblerPose, tumblerSlope, turnAtMost, type SkimmerState, type TumblerState } from './pose'

/** How far from a pad, a road's edge, a base and a monolith the animals' ground must lie, metres. */
export const ARES_KEEP = { pad: 34, road: 9, base: 8, monolith: 6 } as const
const NOTICE = 50
const TUMBLER_NAMES = ['Rust tumbler leader', 'Rust tumbler second', 'Rust tumbler third', 'Rust tumbler fourth', 'Rust tumbler last'] as const
const SKIMMER_NAMES = ['Dust skimmer', 'Dust skimmer second', 'Dust skimmer third'] as const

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
interface Skimmer extends Shielded { root: THREE.Group; model: SkimmerModel; state: SkimmerState; drawn: SkimmerPose }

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
  /** Triangles of one animal of each kind in its near, middle and far levels. */
  triangles: { tumbler: readonly number[]; skimmer: readonly number[] }
}

function aresCoat(mobile: boolean) {
  const palette = materials(mobile)
  palette.fur.name = 'Ares wildlife coat'
  palette.fur.colorNode = aresColour()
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
  if (!found) return { update() {}, dispose() {}, displaced, round: () => undefined, triangles: { tumbler: [0, 0, 0], skimmer: [0, 0, 0] } }
  const plan = found, site = plan.site

  let ready = false
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = joint(scene, 'Ares wildlife')
  freezeMatrix(top)
  const palette = keepsake('coat', () => aresCoat(mobile))
  const batch = new FaunaBatch()
  const tumblers: Tumbler[] = [], skimmers: Skimmer[] = []
  const triangles: AresFaunaHandle['triangles'] = { tumbler: [], skimmer: [] }
  const guarded: { shield: Shielded; root: THREE.Object3D; at: TumblerState | SkimmerState }[] = []
  // Eight saddle bones, three per leg, neck, face, eyes and tail. The skimmer uses 22.
  batch.standIn(top, palette.fur, palette.polished, !mobile, 24, land)
  top.visible = false
  const bodies = new LateJob((function* (): Generator<SliceStep, void> {
    for (let i = 0; i < TUMBLERS; i++) {
      const root = joint(top, TUMBLER_NAMES[i])
      const model = yield* batch.alikeSteps('tumbler', () => rustTumbler({ mobile, palette, batch, random: randomStream(data.seed ^ (0x7ab1 + i * 0x9e3)) }, root))
      yield
      tumblers.push({ root, model, state: newTumblerState(), drawn: { curl: 0, roll: 0, stride: 0, trot: 0, stand: 0, yaw: 0, pitch: 0, blink: 0 }, eased: false, peek: 0, ...newShield(.42) })
    }
    for (let j = 0; j < SKIMMERS; j++) {
      const root = joint(top, SKIMMER_NAMES[j])
      const model = yield* batch.alikeSteps('skimmer', () => dustSkimmer({ mobile, palette, batch, random: randomStream(data.seed ^ (0x51c3 + j * 0x9e3)) }, root))
      yield
      skimmers.push({ root, model, state: newSkimmerState(), drawn: { ripple: 0, amplitude: 0, bank: 0, settle: 0, look: 0, blink: 0 }, ...newShield(.9) })
    }
    yield* batch.buildSteps(top, palette.fur, palette.polished, !mobile, land)
    const levelTriangles = (name: string) => ['near', 'middle', 'far'].map(level => top.children
      .filter(mesh => (mesh as THREE.SkinnedMesh).isSkinnedMesh && mesh.name.startsWith(name + ',') && mesh.name.includes(`, ${level} `))
      .reduce((sum, mesh) => sum + (mesh as THREE.SkinnedMesh).geometry.index!.count / 3, 0))
    triangles.tumbler = levelTriangles(TUMBLER_NAMES[0])
    triangles.skimmer = levelTriangles(SKIMMER_NAMES[0])
    guarded.push(
      ...tumblers.map(one => ({ shield: one, root: one.root, at: one.state })),
      ...skimmers.map(one => ({ shield: one, root: one.root, at: one.state })),
    )

    // Fit each force field to the animal's own silhouette: a tumbler as a ball, on four feet and
    // stood up; a skimmer level, banked each way and settled.
    // The fitted geometry and extreme poses are identical within each species.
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
    const levelSkimmer: SkimmerPose = { ripple: 0, amplitude: .5, bank: 0, settle: 0, look: 0, blink: 0 }
    for (const animal of skimmers) {
      yield
      fit(dustSkimmer, animal, animal.root, [
        () => animal.model.pose(levelSkimmer), () => animal.model.pose({ ...levelSkimmer, bank: .5 }),
        () => animal.model.pose({ ...levelSkimmer, bank: -.5 }), () => animal.model.pose({ ...levelSkimmer, settle: 1 }),
      ])
    }
    // Everyone is in its place from the start, drawn or not: tools, tests and the first frame
    // after the player arrives find the animals where the clock has them.
    {
      const t = dayNow(), hour = hourWhere(site.x, wrapSize, t)
      for (let i = 0; i < tumblers.length; i++) {
        const state = tumblerPose(plan, i, t, land, tumblers[i].state)
        tumblers[i].root.position.set(state.x, state.y, state.z)
        tumblers[i].root.rotation.set(0, state.yaw, state.slope, 'YZX')
      }
      for (let j = 0; j < skimmers.length; j++) {
        const state = skimmerPose(plan, j, t, hour, land, skimmers[j].state)
        skimmers[j].root.position.set(state.x, state.y, state.z)
        skimmers[j].root.rotation.set(0, state.yaw, state.slope, 'YZX')
      }
    }
    markStaticCurveTree(top)
    ready = true
  })())
  // Made again after a brush stroke (#542), they wear the shapes they had, and nobody sees them go and come.
  const worn = batch.expect(['tumbler', 'skimmer'])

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
    if (residents.ready) yield* batch.warmMeshes(camera)
    const warmShield = shieldPool[0]
    if (warmShield) {
      warmShield.prepareForWarm(camera)
      shieldWarmPending = true
      yield warmShield.mesh
    }
  }
  const range = mobile ? 90 : 160, near = mobile ? 5 : 8, mid = mobile ? 16 : 26
  const reachOut = site.radius + 12
  const away = (p: { x: number; z: number }) => Math.sqrt(dist2W(p.x, p.z, site.x, site.z))
  const sight = () => reachOut + range * 1.5 * faunaRange.value
  const nearSite = () => nearArrival(game, away, sight())
  // Keep the shared shield in discovery. Only the residents wear these
  // skins, and no part of the playground draws outside the sight radius.
  const residents = new FarGroup('Ares wildlife', () => batch.warmMeshes(camera),
    eye => Math.max(0, away(eye) - sight()), eye => away(eye) <= sight() || nearSite(), 'hidden', 0)
  const warmUp = {
    farGroups: () => [residents],
    precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes,
    async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>) {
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
      if (!one.root.visible || ('settle' in one.at && one.at.settle < 1)) continue
      placeShieldActor(one.shield, one.at)
      absorbCreatureShieldLaser(one.shield.shieldState, shieldActor, x, y, z, radius, last, wrapSize)
    }
  })
  let shotDt = 1 / 60, shotNow = 0
  const scanShot = (x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
    for (const one of guarded) {
      if (!one.root.visible || ('settle' in one.at && one.at.settle < 1)) continue
      placeShieldActor(one.shield, one.at)
      absorbCreatureShieldShot(one.shield.shieldState, shieldActor, x, y, z, vx, vy, vz, shotDt, shotNow, wrapSize)
    }
  }

  const gaze = { x: 0, z: 0 }
  // The room clock can step when the network first syncs: follow it without a jump unless the
  // gap is too large to walk off.
  let shown = Number.NaN
  let selfReady = false, gazing = false
  const alongside = flockEscort(plan, wrapSize)
  let escort: Escort | undefined, epoch = -1

  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    if (!ready) {
      last = seconds
      if (game.worldInView) {
        buildResident(bodies, game, away, camera.position, sight())
      }
      if (!ready) return
    }
    const eye = camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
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
    const reach = faunaRange.value
    const inReach = reach > 0 && dist2W(eye.x, eye.z, site.x, site.z) < sight() ** 2 && residents.mayDraw(eye)
    top.visible = inReach
    if (!inReach) {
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
    const hour = hourWhere(site.x, wrapSize, shown)
    // Offline, in the lab and in tests there is nobody but the camera.
    let people = worldPeople()
    if (!people.length) {
      if (!frozen || !selfReady) { self.x = eye.x; self.y = eye.y; self.z = eye.z; selfReady = true }
      people = alone
    }
    // A free camera may attract a glance. It has no hull or dust to follow.
    const vehicles = worldVehicles()
    if (!frozen) {
      moving.length = 0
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
        if (was.speed > .45) moving.push(person)
      }
      parks = parked(shown, vehicles, tumblers, seen)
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

      // Leave time to get back before the sunset glide, even on a shortened day.
      const daylight = initialized && nightShare(hour) === 0 &&
        nightShare(hourWhere(site.x, wrapSize, shown + CREATURE_EVENT_LEAD + ESCORT_SECONDS)) === 0
      escort = alongside.update(shown, simTime, seen, skimmers, daylight)
    }
    // Low close detail shortens the nearest range. Keep the middle skin with the
    // eyes and the pale wing rings until the animal really is in the distance.
    const close = near * reach * (faunaDetail.value >= 1 ? 1 : .75)
    const ease = snapped ? 1 : 1 - Math.exp(-9 * dt)
    for (let i = 0; i < tumblers.length; i++) {
      const animal = tumblers[i], { root, state, drawn } = animal
      if (!frozen) {
        tumblerPose(plan, i, shown, land, state, gazing ? gaze : undefined, parks)
        if (!snapped) {
          joinRoll(state, root.position, parks, dt, land)
          const yaw = turnAtMost(root.rotation.y, state.yaw, dt * ARES.tumbleTurn)
          if (yaw !== state.yaw) { state.yaw = yaw; state.slope = tumblerSlope(state, land) }
        }
      }
      const distance = dist2W(eye.x, eye.z, state.x, state.z) + (eye.y - state.y) ** 2
      root.visible = distance < (range * reach) ** 2
      root.userData.level = distance > (mid * reach) ** 2 ? 2 : distance > close ** 2 ? 1 : 0
      // Placed whether or not it is drawn, so it is in the same place for every player and tool.
      root.position.set(state.x, state.y, state.z)
      root.rotation.set(0, state.yaw, state.slope, 'YZX')
      if (!root.visible) { hideShield(animal); animal.eased = false; continue }
      if (!frozen) syncShield(animal, state, dt, simTime, moving, mobile || distance > 40 * 40)
      // The body's own numbers are exact; only the glance and the peek are eased, so a look
      // that begins or ends never snaps.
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
    for (let j = 0; j < skimmers.length; j++) {
      const animal = skimmers[j], { root, state, drawn } = animal
      if (!frozen) {
        const ride = escort?.by === j ? escort : undefined
        const landed = !snapped && state.settle === 1
        skimmerPose(plan, j, shown, hour, land, state, ride, snapped ? undefined : root.rotation.y, dt * ARES.flightTurn)
        if (!landed || state.settle < 1) overfly(state, vehicles, wrapSize, dt, land, snapped ? undefined : root.position)
      }
      const distance = dist2W(eye.x, eye.z, state.x, state.z) + (eye.y - state.y) ** 2
      root.visible = distance < (range * 1.5 * reach) ** 2
      root.userData.level = distance > (mid * 1.6 * reach) ** 2 ? 2 : distance > (close * 1.5) ** 2 ? 1 : 0
      root.position.set(state.x, state.y, state.z)
      root.rotation.set(0, state.yaw, state.slope * (1 - .5 * Math.abs(state.bank)), 'YZX')
      if (!root.visible) { hideShield(animal); continue }
      if (state.settle < 1) hideShield(animal)
      else if (!frozen) syncShield(animal, state, dt, simTime, moving, mobile || distance > 50 * 50)
      drawn.ripple = state.ripple; drawn.amplitude = state.amplitude; drawn.bank = state.bank
      // The eyes may also notice someone passing outside the arc.
      let look = state.look, best = NOTICE * NOTICE
      for (const person of people) {
        const dx = dxW(state.x, person.x), dz = dxW(state.z, person.z), d = dx * dx + dz * dz
        if (d >= best || d < 1) continue
        best = d
        const side = (dx * Math.sin(state.yaw) + dz * Math.cos(state.yaw)) / Math.sqrt(d)
        look = state.look + (side - state.look) * (1 - Math.sqrt(d) / NOTICE)
      }
      if (!frozen) drawn.look += (look - drawn.look) * ease
      drawn.settle = state.settle; drawn.blink = state.blink
      animal.model.pose(drawn)
    }
    top.userData.escort = escort
    batch.sync()
  }

  const scratchTumbler = newTumblerState(), scratchSkimmer = newSkimmerState()
  // Read the room on demand without sending a proposal. A welcome can
  // arrive before the camera or even the first skeleton reaches the site.
  function readTraffic() {
    const now = dayNow()
    parks = parked(now, worldVehicles())
    escort = alongside.current(now)
  }

  // The map and Search keep tracking everyone while the batch is out of sight.
  const mark: WildlifeMark = { x: 0, z: 0, kind: 'rust-tumbler' }
  const unmark = registerWildlifeMarkSource(emit => {
    if (!(faunaRange.value > 0)) return
    const live = ready && top.visible && Number.isFinite(shown) && epoch === creatureRoomEpoch
    if (!live) readTraffic()
    const t = live ? shown : dayNow(), hour = hourWhere(site.x, wrapSize, t)
    for (let i = 0; i < TUMBLERS + SKIMMERS; i++) {
      const j = i - TUMBLERS
      const at = j < 0
        ? live ? tumblers[i].state : tumblerPose(plan, i, t, land, scratchTumbler, undefined, parks)
        : live ? skimmers[j].state : skimmerPose(plan, j, t, hour, land, scratchSkimmer, escort?.by === j ? escort : undefined)
      mark.x = at.x
      mark.z = at.z
      mark.kind = j < 0 ? 'rust-tumbler' : 'dust-skimmer'
      emit(mark)
    }
  })

  let way: ReturnType<typeof roundWay> | undefined
  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    const wing = memberOf(animal, 'dust-skimmer'), gliding = wing !== undefined
    const which = wing ?? memberOf(animal, 'rust-tumbler')
    if (which === undefined || which >= (gliding ? SKIMMERS : TUMBLERS)) return
    if (!ready || !top.visible || epoch !== creatureRoomEpoch) readTraffic()
    const hour = hourWhere(site.x, wrapSize, t)
    // A neighbour may take the picture in the leader's place, but only one of the same kind.
    const herd = Array.from({ length: gliding ? SKIMMERS : TUMBLERS }, (_, i) => {
      const p = gliding ? skimmerPose(plan, i, t, hour, land, scratchSkimmer, escort?.by === i ? escort : undefined)
        : tumblerPose(plan, i, t, land, scratchTumbler, undefined, parks)
      return { x: p.x, y: p.y, z: p.z, hx: Math.cos(p.yaw), hz: -Math.sin(p.yaw) }
    })
    const [one] = herd.splice(which, 1)
    return {
      ...one, herd, keep: 7, roaming: true, tall: gliding ? .36 : .52, long: gliding ? 2.02 : 1.08,
      about: () => ({ home: site.x, hour: 13, way: way ??= roundWay(plan) }),
    }
  }

  const unregisterWildlife = registerWildlifeSource((visit, refX, refZ, queryRadius, wrap) => {
    if (!(faunaRange.value > 0)) return
    if (refX != null && refZ != null && queryRadius != null) {
      const hx = wrap ? nearestImage(site.x, refX, wrap) : site.x, hz = wrap ? nearestImage(site.z, refZ, wrap) : site.z
      if ((hx - refX) ** 2 + (hz - refZ) ** 2 > (reachOut + queryRadius + 6) ** 2) return
    }
    const live = ready && top.visible && Number.isFinite(shown) && epoch === creatureRoomEpoch
    if (!live) readTraffic()
    const t = live ? shown : dayNow()
    for (let i = 0; i < TUMBLERS; i++) {
      const animal = tumblers[i]
      const p = live ? animal.state : tumblerPose(plan, i, t, land, scratchTumbler, undefined, parks)
      visit(p.x, p.y + (animal?.shieldOffsetY ?? .25), p.z, animal?.shieldRadius ?? .6, 3.4, 'rust-tumbler', 'Rust tumblers', true, NOTICE)
    }
    for (let j = 0; j < SKIMMERS; j++) {
      const animal = skimmers[j]
      const p = live ? animal.state : skimmerPose(plan, j, t, hourWhere(site.x, wrapSize, t), land, scratchSkimmer, escort?.by === j ? escort : undefined)
      const escorting = live && escort?.by === j
      visit(p.x, p.y + (animal?.shieldOffsetY ?? .1), p.z, animal?.shieldRadius ?? 1, escorting ? 0 : 3.4, 'dust-skimmer', 'Dust skimmers', !escorting, NOTICE)
    }
  })

  function dispose() {
    if (disposed) return
    disposed = true
    shieldWarmPending = false
    bodies.drop()
    unmark()
    unregisterWildlife()
    unhear()
    top.removeFromParent()
    if (warming) game.remove(warmUp)
    residents.dispose()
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
    skimmers.length = 0
    top.clear()
  }

  if (warming) game.add(warmUp, 'Ares wildlife warm-up')
  if (!warming || worn) bodies.now()
  update(0)
  const handle: AresFaunaHandle = { update, dispose, plan, triangles, whereabouts, displaced, ways: () => playground(plan), round: () => plan }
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
