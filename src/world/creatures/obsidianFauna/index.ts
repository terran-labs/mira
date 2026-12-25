/**
 * Obsidian residents (issue #863): the Emberling pack and the Glasswings, drawn.
 *
 * glasswings.ts places three gliders on the shared flight core; this file draws them in the same
 * batch and coat as the pack, so the whole family is one draw per material per animal.
 *
 * pack.ts decides what every Emberling is doing from the world seed and the room clock; this
 * file builds the five animals, puts them in one shared draw per material (FaunaBatch) and
 * plays that plan each frame. It follows the Alpine family's rules (worldFauna/index.ts):
 * nothing moves while the game is paused or an Ultra Shot is being taken, each animal is
 * switched whole between three levels of detail by distance, the quality level scales how far
 * off they are drawn, and each has the standard tight force field.
 *
 * The one thing a player changes is where the pack looks and, offline, whether it walks over:
 * a visitor who has parked and waited quietly gets the whole pack coming over in file, the
 * late one last. In a room the walk is not played, because a room agrees on trips through its
 * own record (events.ts) and the pack has no plan id there yet; heads still turn.
 */
import * as THREE from 'three/webgpu'
import { attribute, max, min, smoothstep, userData, uv, vec3 } from 'three/tsl'
import type { Game } from '../../../core/Game'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { faunaDetail, faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { markStaticCurveTree } from '../../curve'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { deflectVehicle, worldPeople, worldVehicles, type WorldPerson } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { freezeMatrix } from '../../staticMatrix'
import { nightVisNode } from '../../terrain/bioGlow'
import type { TerrainData } from '../../terrain/generate'
import { lavaSurfaceAt } from '../../terrain/lava'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { creatureRoom } from '../events'
import type { CreatureMember } from '../plan'
import { creatureStanding, newCreaturePose, type CreaturePose } from '../pose'
import { applyCreaturePose, trunkHeight } from '../rig'
import {
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState, createShieldBounce, stepCreatureShield,
  type CreatureShieldState, type ShieldActor,
} from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import { planVisit, type CreatureVisit } from '../visit'
import { FaunaBatch } from '../worldFauna/batch'
import type { WorldFaunaContext } from '../worldFauna'
import { joint, materials, randomStream, scenery } from '../worldFauna/sculpt'
import { emberling } from './models/emberling'
import { buildGlasswings, flyerAmong, newGlasswingPose, roostAt, GLASSWING_CLEARANCE, type Flyer, type GlasswingFlock, type Roost } from './glasswings'
import { birdWhereabouts } from '../flight/seat'
import { glasswingOrder } from './models/glasswing'
import type { EmberlingLook, EmberlingModel } from './models/types'
import { emberlingPose, newEmberlingFrame, planEmberlings, type EmberlingFrame, type EmberlingPackPlan } from './pack'
import { EMBERLING_LATE, emberWorld, emberlingHome, emberlingPack } from './species'
import { poseWhereabouts, type Whereabouts } from '../meet'

/** The lava sea's resting level on an Obsidian world (planetRecipes.ts). */
const SEA = 0
/** How far the arrival pad's own ground reaches: the pack plans nothing inside it. */
const PAD_KEEP_OUT = 26
/** How bright the accents glow after dark, against their daylight colour. Restrained on purpose. */
const GLOW = .6
const NAMES = ['Emberling leader', 'Emberling second', 'Emberling third', 'Emberling fourth', 'Late Emberling'] as const
// The look's slow fields, eased a little each frame so the hand-over between a stop, a nap
// walk and a visit never shows as a snap. Fast signals (head thrust, tail swing) pass through.
const EASED: readonly (keyof EmberlingLook)[] = [
  'headYaw', 'headPitch', 'tilt', 'neck', 'dip', 'crest', 'tailPitch', 'tailWrap', 'curl', 'fluff', 'arms', 'sleep',
]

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
/** Anything with a force field: where it is and which way it faces. */
interface Guarded { shield: Shielded; root: THREE.Object3D; at: { x: number; y: number; z: number; yaw: number } }

interface Emberling extends Shielded {
  member: CreatureMember
  root: THREE.Group
  model: EmberlingModel
  pose: CreaturePose
  frame: EmberlingFrame
  /** What is drawn: the frame's look, eased. */
  look: EmberlingLook
  eased: boolean
  phase: number
  meshes: THREE.Object3D[]
  trip?: CreatureVisit
}

export interface ObsidianFaunaHandle {
  update(seconds: number): void
  dispose(): void
  /** The pack's plan, for tools and tests; absent on a world with no dry glass to live on. */
  emberlings?: EmberlingPackPlan
  /** Where the pack's first emberling is at room time `t`, for a visit that starts beside it (`meet.ts`). */
  whereabouts?(animal: string, t: number): Whereabouts | undefined
  /** The gliders and their circuits. */
  glasswings?: GlasswingFlock
  /** Triangles of one animal of each kind in its near, middle and far levels. */
  triangles: { emberling: readonly number[]; glasswing: readonly number[] }
}

/** True on worlds of black glass and lava. */
export function isObsidianWorld(data: Pick<TerrainData, 'settings'>): boolean {
  return data.settings.look === 5
}

/**
 * The light every Obsidian animal shares. Feathers and membranes
 * are painted in near-greys and a few saturated accents, and the accents alone are the lamps:
 * a vertex glows by how saturated its paint is, through the world's shared night gate
 * (bioGlow.ts), times the animal's own slow pulse (`userData.glow` on each of its meshes).
 */
function glowingCoat(mobile: boolean) {
  const palette = materials(mobile)
  palette.fur.name = 'Obsidian wildlife coat'
  palette.polished.name = 'Obsidian wildlife gloss'
  // TSL nodes are untyped here, as in the rest of the world's shaders.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const paint: any = attribute('color', 'vec3'), pulse: any = userData('glow', 'float')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const high: any = max(max(paint.x, paint.y), paint.z), low: any = min(min(paint.x, paint.y), paint.z)
  // Vertex paint is linear: charcoal and iris plumage sit near 0.35, ember and magenta above 0.9.
  const accent = smoothstep(.62, .86, high.sub(low).div(high.max(.001)))
  palette.fur.emissiveNode = skipInNormalsPrePass(paint.mul(accent).mul(nightVisNode).mul(pulse).mul(GLOW), vec3(0))
  return palette
}

export function createObsidianFauna(ctx: WorldFaunaContext): ObsidianFaunaHandle {
  const { data, game, sampler } = ctx
  const { scene, camera } = game as Game
  const wrapSize = data.size
  const hasWrap = wrapSize > 0 && Number.isFinite(wrapSize)
  const dxW = (from: number, to: number) => (hasWrap ? wrapDelta(from, to, wrapSize) : to - from)
  const dist2W = (ax: number, az: number, bx: number, bz: number) => {
    const dx = dxW(ax, bx), dz = dxW(az, bz)
    return dx * dx + dz * dz
  }
  const land = (x: number, z: number) => sampler.heightAt(x, z)
  const liquid = (x: number, z: number) => {
    const sea = ctx.liquidHeightAt(x, z)
    return Math.max(Number.isFinite(sea) ? sea : -Infinity, lavaSurfaceAt(data.lava, x, z, -Infinity))
  }
  const seed = data.seed
  const pad = data.layout.spawns[0]
  const keepOut = (x: number, z: number, r: number) =>
    (!pad || dist2W(x, z, pad.x, pad.z) > (PAD_KEEP_OUT + r) ** 2) && (ctx.clear?.(x, z, r) ?? true)
  const world = emberWorld(seed, land, liquid, SEA, keepOut)
  const home = pad ? emberlingHome(seed, pad, world) : undefined
  if (!home) return { update() {}, dispose() {}, triangles: { emberling: [0, 0, 0], glasswing: [0, 0, 0] } }

  const mobile = resolvedQualityProfile() === 'mobile'
  const pack = planEmberlings(world, home)
  const group = pack.plan.groups[0]
  const top = joint(scene, 'Obsidian wildlife')
  freezeMatrix(top)
  const palette = glowingCoat(mobile)
  const batch = new FaunaBatch()
  const phases = randomStream(seed ^ 0x0b51d)
  const animals: Emberling[] = group.members.map((member, i) => {
    const root = joint(top, NAMES[i] ?? `Emberling ${i + 1}`)
    root.position.set(member.x, land(member.x, member.z), member.z)
    root.scale.setScalar(member.spec.scale)
    const model = emberling({ mobile, palette, batch, random: randomStream(seed ^ (0x3e61 + i * 0x9e3)) },
      root, member.spec.species.legs, trunkHeight(member), i)
    model.rig.tread = land
    const pose = root.userData.stance = newCreaturePose(member.spec.species.legs.length)
    return {
      member, root, model, pose, frame: newEmberlingFrame(),
      look: newEmberlingFrame().look, eased: false, phase: phases() * 36, meshes: [],
      shieldState: createCreatureShieldState(),
      shieldRadius: .5 * member.spec.scale, shieldRx: .62 * member.spec.scale, shieldRy: .4 * member.spec.scale,
      shieldRz: .3 * member.spec.scale, shieldOffsetX: 0, shieldOffsetY: .34 * member.spec.scale,
    }
  })
  const flock = buildGlasswings({ mobile, palette, batch, random: randomStream(seed ^ 0x61a55) }, top,
    { seed, ground: land, water: liquid, clear: ctx.clear, canopy: GLASSWING_CLEARANCE }, home, seed)
  const wingShields: Shielded[] = flock.wings.map(() => ({
    shieldState: createCreatureShieldState(), shieldRadius: 1.6, shieldRx: 1.2, shieldRy: .7, shieldRz: 2.2, shieldOffsetX: 0, shieldOffsetY: 0,
  }))
  const wingMeshes: THREE.Object3D[][] = flock.wings.map(() => [])
  batch.build(top, palette.fur, palette.polished, !mobile, land)
  // Each glider draws the solid body first, writing depth, then its
  // membranes from far to near. Only membranes have negative V.
  const glass = scenery(new THREE.MeshStandardNodeMaterial({
    name: 'Smoky glass wings', vertexColors: true, roughness: .49,
    transparent: true, depthWrite: true,
  }), mobile)
  glass.opacityNode = uv().y.add(1).min(1)
  glass.emissiveNode = palette.fur.emissiveNode
  const films = flock.wings.map(() => new Map<THREE.SkinnedMesh, ReturnType<typeof glasswingOrder>>())
  const right = new THREE.Vector3(), toEye = new THREE.Vector3()
  // Each animal's meshes carry its own pulse of light; the warm-up copies carry none.
  const levelTriangles = (meshes: readonly THREE.Object3D[]) => ['near', 'middle', 'far'].map(level => meshes
    .filter(mesh => mesh.name.includes(`, ${level} `))
    .reduce((sum, mesh) => sum + (mesh as THREE.SkinnedMesh).geometry.index!.count / 3, 0))
  for (const node of top.children) {
    if (!(node as THREE.SkinnedMesh).isSkinnedMesh) continue
    node.userData.glow = 0
    const owner = animals.find(animal => node.name.startsWith(animal.root.name + ','))
    if (owner) owner.meshes.push(node)
    const wing = flock.wings.findIndex(w => node.name.startsWith(w.root.name + ','))
    if (wing >= 0) {
      wingMeshes[wing].push(node)
      const mesh = node as THREE.SkinnedMesh
      if (mesh.material === palette.fur) {
        mesh.material = glass
        films[wing].set(mesh, glasswingOrder(mesh.geometry))
        // The flight plan keeps the gliders above the surface. A detached
        // skinned mesh itself stays at the origin even when its glider flies.
        registerAcrossWater(mesh, 'above')
      }
    }
  }
  const triangles = { emberling: levelTriangles(animals[0].meshes), glasswing: levelTriangles(wingMeshes[0]) }
  const guarded: Guarded[] = [
    ...animals.map(animal => ({ shield: animal as Shielded, root: animal.root as THREE.Object3D, at: animal.pose })),
    ...flock.wings.map((wing, i) => ({ shield: wingShields[i], root: wing.root as THREE.Object3D, at: wing })),
  ]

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
    yield* batch.warmMeshes(camera)
    const glider = films[0]?.keys().next().value
    if (glider) yield glider
    const warmShield = shieldPool[0]
    if (warmShield) {
      warmShield.prepareForWarm(camera)
      shieldWarmPending = true
      yield warmShield.mesh
    }
  }
  const warmUp = { precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes, dispose() {} }
  const warming = typeof (game as Game).add === 'function'
  if (warming) (game as Game).add(warmUp, 'Obsidian wildlife warm-up')
  markStaticCurveTree(top)

  const calm = new Map<number, { x: number; z: number; ax: number; az: number; since: number; speed: number; seen: number }>()
  const self: WorldPerson = { id: 0, x: 0, y: 0, z: 0 }
  const alone = [self]
  const shieldActor: ShieldActor = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false }
  const bounceOut = createShieldBounce()
  const cooldowns = new Map<number, number>()
  const fallbackSpeed = (id: number) => calm.get(id)?.speed ?? 0
  const hideShield = (animal: Shielded) => {
    if (!animal.shieldVisual) return
    releaseShield(animal.shieldVisual)
    animal.shieldVisual = undefined
  }
  const placeShieldActor = (animal: Shielded, pose: Guarded['at']) => {
    shieldActor.x = pose.x + animal.shieldOffsetX * Math.cos(pose.yaw)
    shieldActor.y = pose.y + animal.shieldOffsetY
    shieldActor.z = pose.z - animal.shieldOffsetX * Math.sin(pose.yaw)
    shieldActor.radius = animal.shieldRadius
    shieldActor.naturalEscape = false
  }
  let tileX = 0, tileZ = 0
  const syncShield = (animal: Shielded, pose: Guarded['at'], dt: number, seconds: number, vehicles: readonly WorldPerson[], cheap: boolean) => {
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
    if (disposed || kind !== DISTURBANCE_LASER || (game as Game).isPaused || !(faunaShield.value > 0)) return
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

  const range = mobile ? 70 : 120, near = mobile ? 4 : 6, mid = mobile ? 12 : 20
  const homeReach = emberlingPack(home).home.radius + 12
  const wingRange = mobile ? 500 : 900
  const flyerScratch: Flyer = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }
  const gaze = { x: 0, z: 0 }
  const standing = { x: 0, z: 0, hx: 1, hz: 0 }
  // The room clock can step when the network first syncs: follow it without a jump unless the
  // gap is too large to walk off.
  let shown = Number.NaN
  let selfReady = false, gazing = false, nextVisit = 0, visitor: number | undefined

  /** The whole pack walks over to a patient visitor, in file, the late one last. */
  function planWalkOver(guest: WorldPerson, simTime: number) {
    const leader = animals[0].pose
    const gx = leader.x + dxW(leader.x, guest.x), gz = leader.z + dxW(leader.z, guest.z)
    // Everyone is home before the first of them has to step off, so the file leaves as one.
    let common = Infinity
    for (let i = 0; i < animals.length; i++) common = Math.min(common, creatureStanding(pack.plan, 0, i, shown, standing))
    const trips: (CreatureVisit | undefined)[] = []
    let why = ''
    for (let i = 0; i < animals.length && !why; i++) {
      // Each sets off a beat after the one in front and stops a little further back, so they
      // arrive as a line; the smallest notices last.
      const delay = .6 * i + (i === EMBERLING_LATE ? 1.2 : 0)
      creatureStanding(pack.plan, 0, i, shown, standing)
      const spare = common - 2.5 - delay
      const trip = spare > 6 ? planVisit(group, i, standing, Math.ceil(shown * 2) / 2 + delay, gx, gz, spare,
        { near: 3, far: 18, keeps: 2.4 + .6 * i, maxWalk: 9, rest: 9, least: 2 }) : undefined
      if (!trip) why = `member ${i} could not plan a walk with ${spare.toFixed(1)} s in hand`
      trips.push(trip)
    }
    // It is the pack that comes over or nobody: one Emberling left behind would look worried.
    if (!why) {
      for (let i = 0; i < animals.length; i++) animals[i].trip = trips[i]
      visitor = guest.id
      nextVisit = Math.max(...trips.map(trip => trip!.end)) + 25
    } else nextVisit = simTime + 5
    // For tools and tests: why the last walk-over did or did not happen.
    top.userData.walkOver = why || 'came'
  }

  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    const eye = camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    if (shieldWarmPending) {
      shieldWarmPending = false
      for (const pooled of shieldPool) pooled.resetForPool()
    }
    const initialized = Number.isFinite(shown)
    const rawDt = seconds - last
    const paused = Boolean((game as Game).isPaused)
    // Paused, or an Ultra Shot redraw with the clock stopped (#796): nothing here advances.
    const frozen = initialized && (paused || !(rawDt > 0))
    const dt = frozen ? 0 : rawDt
    const simTime = frozen ? last : seconds
    if (!frozen) last = seconds
    const reach = faunaRange.value
    top.visible = reach > 0
    if (!top.visible) {
      if (!frozen) for (const one of guarded) hideShield(one.shield)
      return
    }
    // The pack keeps to its home ground: far from it, only the gliders are worth a look.
    const packNear = dist2W(eye.x, eye.z, home!.x, home!.z) < (homeReach + range * reach) ** 2
    if (hasWrap) {
      const nextX = nearestImage(home!.x, eye.x, wrapSize) - home!.x, nextZ = nearestImage(home!.z, eye.z, wrapSize) - home!.z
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
    let vehicles = worldVehicles()
    if (!vehicles.length) vehicles = people
    if (!frozen) {
      for (const person of vehicles) {
        if (!Number.isFinite(person.x + person.z)) continue
        const was = calm.get(person.id)
        if (!was) { calm.set(person.id, { x: person.x, z: person.z, ax: person.x, az: person.z, since: simTime, speed: 0, seen: simTime }); continue }
        was.seen = simTime
        if (dt > 0 && dt < .6) was.speed += (Math.sqrt(dist2W(was.x, was.z, person.x, person.z)) / dt - was.speed) * Math.min(1, dt * 4)
        was.x = person.x; was.z = person.z
        if (dist2W(was.ax, was.az, person.x, person.z) > 1) { was.ax = person.x; was.az = person.z; was.since = simTime }
      }
      if (calm.size > vehicles.length + 16) for (const [id, entry] of calm) if (simTime - entry.seen > 30) calm.delete(id)
      if (cooldowns.size > 32) for (const [id, at] of cooldowns) if (simTime - at > 10) cooldowns.delete(id)
      if (dt > 0 && faunaShield.value > 0) { shotDt = dt; shotNow = simTime; forEachActiveShot(scanShot) }

      // Who the pack is looking at: whoever it walked over to, else the nearest slow or parked
      // person within a stone's throw of the leader. A fast pass is not worth a glance.
      const leader = animals[0].pose
      let guest: WorldPerson | undefined, best = 26 * 26, patient: WorldPerson | undefined
      if (initialized && packNear) for (const person of people) {
        if (!Number.isFinite(person.x + person.z)) continue
        const info = calm.get(person.id)
        if ((info?.speed ?? 0) > 1.5) continue
        const d = dist2W(leader.x, leader.z, person.x, person.z)
        if (animals[0].trip && person.id === visitor) { guest = person; break }
        if (d > 4 && d < best) { best = d; guest = person; patient = simTime - (info?.since ?? simTime) > 4 ? person : undefined }
      }
      gazing = Boolean(guest)
      if (guest) { gaze.x = leader.x + dxW(leader.x, guest.x); gaze.z = leader.z + dxW(leader.z, guest.z) }
      for (const animal of animals) if (animal.trip && shown >= animal.trip.end) animal.trip = undefined
      // The walk over starts only from a lookout with all five standing, and only where trips
      // are this client's to decide.
      if (patient && !creatureRoom() && simTime > nextVisit && !animals.some(animal => animal.trip) &&
          animals.every(animal => !animal.pose.moving && animal.pose.look > .99 && animal.frame.hop === 0 && animal.pose.until > 15)) {
        planWalkOver(patient, simTime)
      }
    }
    const close = faunaDetail.value >= 1
    const ease = snapped ? 1 : 1 - Math.exp(-9 * dt)
    for (let i = 0; i < animals.length; i++) {
      const animal = animals[i], { member, root, pose, frame, look } = animal
      if (!packNear) { root.visible = false; hideShield(animal); animal.eased = false; continue }
      // The late one has not noticed the visitor yet: until its own walk begins it is still
      // looking at whatever it was looking at, while the other four are already on their way.
      const oblivious = i === EMBERLING_LATE && animal.trip !== undefined && shown < animal.trip.start
      emberlingPose(pack, i, shown, land, pose, frame, gazing && !oblivious ? gaze : undefined, animal.trip)
      const distance = dist2W(eye.x, eye.z, pose.x, pose.z) + (eye.y - pose.y) ** 2
      root.visible = distance < (range * reach) ** 2
      root.userData.level = distance > (mid * reach) ** 2 || !close && distance > (near * reach) ** 2 ? 2
        : distance > (near * reach) ** 2 ? 1 : 0
      if (!root.visible) { hideShield(animal); animal.eased = false; continue }
      if (!paused) syncShield(animal, pose, dt, simTime, vehicles, mobile || distance > 40 * 40)
      if (!animal.eased) { Object.assign(look, frame.look); animal.eased = true }
      else if (!frozen) for (const key of EASED) look[key] += (frame.look[key] - look[key]) * ease
      if (!frozen) { look.pace = frame.look.pace; look.thrust = frame.look.thrust; look.tailYaw = frame.look.tailYaw; look.armFlap = frame.look.armFlap; look.jaw = frame.look.jaw }
      applyCreaturePose(animal.model.rig, member, pose)
      animal.model.pose(look, shown % 3600 + animal.phase)
      // Each animal's light breathes on its own slow beat, lifts a little when its crest does and
      // sinks to an ember while it sleeps: no two are ever in step.
      const breath = .5 + .5 * Math.sin(shown * (.46 + .05 * i) + animal.phase)
      const glow = (.45 + .4 * breath + .3 * look.crest) * (1 - .6 * look.sleep)
      for (const mesh of animal.meshes) mesh.userData.glow = glow
    }
    // The gliders. A flyer on a steady course gets company, where that is this client's to decide.
    const flyer = frozen || creatureRoom() ? undefined : flyerAmong(vehicles, land, flyerScratch)
    flock.update(shown, dt, frozen, flyer)
    for (let i = 0; i < flock.wings.length; i++) {
      const wing = flock.wings[i], shield = wingShields[i]
      const distance = dist2W(eye.x, eye.z, wing.x, wing.z) + (eye.y - wing.y) ** 2
      wing.root.visible = distance < (wingRange * reach) ** 2
      wing.root.userData.level = distance > (90 * reach) ** 2 || !close && distance > (14 * reach) ** 2 ? 2 : distance > (14 * reach) ** 2 ? 1 : 0
      if (!wing.root.visible) { hideShield(shield); continue }
      if (!paused) syncShield(shield, wing, dt, simTime, vehicles, mobile || distance > 60 * 60)
      // Only the crest and eyes glow. Keep the veins dark against the sky.
      const breath = .5 + .5 * Math.sin(shown * (.37 + .06 * i) + wing.seed * 40)
      const glow = (.5 + .5 * breath) * (1 - .65 * wing.sleep)
      for (const mesh of wingMeshes[i]) mesh.userData.glow = glow
    }
    batch.sync()
    for (let i = 0; i < flock.wings.length; i++) {
      const { root } = flock.wings[i]
      if (!root.visible) continue
      right.set(0, 0, 1).applyQuaternion(root.quaternion)
      toEye.copy(eye).sub(top.position).sub(root.position)
      const left = right.dot(toEye) < 0
      for (const [mesh, order] of films[i]) if (mesh.visible) order(left)
    }
  }

  const scratch = newCreaturePose(2), scratchFrame = newEmberlingFrame()
  const unregisterWildlife = registerWildlifeSource((visit, refX, refZ, queryRadius, wrap) => {
    if (!(faunaRange.value > 0)) return
    const bounded = refX != null && refZ != null && queryRadius != null
    let packIn = true
    if (bounded) {
      const hx = wrap ? nearestImage(home!.x, refX, wrap) : home!.x, hz = wrap ? nearestImage(home!.z, refZ, wrap) : home!.z
      packIn = (hx - refX) ** 2 + (hz - refZ) ** 2 <= (homeReach + queryRadius + 6) ** 2
    }
    const live = top.visible && Number.isFinite(shown)
    const t = Number.isFinite(shown) ? shown : dayNow()
    if (packIn) for (let i = 0; i < animals.length; i++) {
      const animal = animals[i]
      let p = animal.pose
      if (!live || !animal.root.visible) { emberlingPose(pack, i, t, land, scratch, scratchFrame); p = scratch }
      visit(p.x, p.y + animal.shieldOffsetY, p.z, animal.shieldRadius, 3.4, 'obsidian-emberling', 'Emberlings', true)
    }
    if (live) for (let i = 0; i < flock.wings.length; i++) {
      const wing = flock.wings[i]
      visit(wing.x, wing.y, wing.z, wingShields[i].shieldRadius, 5.4, 'obsidian-glasswing', 'Glasswings', true)
    }
  })

  function dispose() {
    if (disposed) return
    disposed = true
    shieldWarmPending = false
    unregisterWildlife()
    unhear()
    top.removeFromParent()
    if (warming) (game as Game).remove(warmUp)
    for (const group of films) {
      for (const mesh of group.keys()) unregisterAcrossWater(mesh)
      group.clear()
    }
    batch.dispose()
    glass.dispose()
    calm.clear()
    cooldowns.clear()
    for (const one of guarded) {
      one.shield.shieldVisual?.dispose()
      one.shield.shieldVisual = undefined
    }
    for (const animal of animals) animal.meshes.length = 0
    for (const meshes of wingMeshes) meshes.length = 0
    guarded.length = 0
    flock.wings.length = 0
    for (const pooled of shieldPool) pooled.dispose()
    shieldPool.length = 0
    top.userData.fauna = undefined
    retire(top)
    palette.dispose()
    animals.length = 0
    top.clear()
  }

  // Fit each force field to the animal's own posed silhouette: head up, head turned each way,
  // tail swung, and curled asleep.
  const flat = () => 0
  const fitLook = newEmberlingFrame().look
  for (let i = 0; i < animals.length; i++) {
    const animal = animals[i]
    const saved = animal.root.position.clone()
    emberlingPose(pack, i, 0, flat, animal.pose, animal.frame)
    applyCreaturePose(animal.model.rig, animal.member, animal.pose)
    const posed = (change: Partial<EmberlingLook>) => () => animal.model.pose({ ...fitLook, ...change }, 0)
    const fitted = batch.fitEllipsoid(animal.root, [
      posed({ neck: 1, crest: 1 }), posed({ neck: 1, headYaw: 1.9 }), posed({ neck: 1, headYaw: -1.9 }),
      posed({ tailYaw: .9, pace: 1 }), posed({ tailYaw: -.9, tailPitch: .9 }), posed({ arms: 1 }),
    ])
    if (fitted) {
      animal.shieldOffsetX = fitted.offsetX; animal.shieldOffsetY = fitted.offsetY
      animal.shieldRx = fitted.rx; animal.shieldRy = fitted.ry; animal.shieldRz = fitted.rz
      animal.shieldRadius = fitted.radius
      animal.root.userData.shieldBounds = fitted
    }
    animal.root.position.copy(saved)
  }
  // A Glasswing's field is fitted to it soaring, wings out, and hanging in its cloak.
  const wingPose = newGlasswingPose()
  for (let i = 0; i < flock.wings.length; i++) {
    const wing = flock.wings[i], shield = wingShields[i]
    wing.root.position.set(0, 0, 0)
    wing.root.quaternion.identity()
    const posed = (change: Partial<typeof wingPose>) => () => wing.model.pose({ ...wingPose, ...change }, 0)
    const fitted = batch.fitEllipsoid(wing.root, [
      posed({ spread: 1, dihedral: .12 }), posed({ spread: 1, flap: 1 }), posed({ spread: 1, flap: -1 }), posed({ hang: 1, legs: 1, grip: 1 }),
    ])
    if (fitted) {
      shield.shieldOffsetX = fitted.offsetX; shield.shieldOffsetY = fitted.offsetY
      shield.shieldRx = fitted.rx; shield.shieldRy = fitted.ry; shield.shieldRz = fitted.rz
      shield.shieldRadius = fitted.radius
      wing.root.userData.shieldBounds = fitted
    }
  }
  update(0)
  const roost: Roost = { x: 0, y: 0, z: 0, outX: 1, outZ: 0, steep: 0, hang: 0 }
  const whereabouts = (animal: string, t: number) => {
    // The first Glasswing, at the glass it hangs from when it is there or nearly (`flight/seat.ts`).
    if (animal === 'glasswing') return birdWhereabouts(flock.plan.paths[0], t, seat => roostAt(land, seat.x, seat.z, roost))
    if (animal !== 'emberling' || !pack.plan.groups[0]?.members.length) return undefined
    emberlingPose(pack, 0, t, land, scratch, scratchFrame)
    return poseWhereabouts(scratch)
  }
  const handle: ObsidianFaunaHandle = { update, dispose, emberlings: pack, glasswings: flock, triangles, whereabouts }
  // Capture tools and the lab find the family's plans here; the cast keeps only update and dispose.
  top.userData.fauna = handle
  return handle
}

/** The Obsidian cast for the lead's mount (creatures/cast.ts): id, matches, create. */
export const OBSIDIAN_CAST = {
  id: 'obsidian-cast',
  matches: isObsidianWorld,
  create: createObsidianFauna,
} as const
