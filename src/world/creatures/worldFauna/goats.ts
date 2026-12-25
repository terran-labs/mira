/**
 * Alpine's mountain goats (#820), a family of their own in the cast. Where the bands live and what they do all day is
 * planned in goatHabitat.ts, the body is mountainGoat.ts, and how one makes way is makeWay.ts and bubbleRide.ts.
 * This file puts them in the world: one set of four bodies, worn by whichever band is nearest the eye.
 *
 * Local scenery only, like every family: no bodies in the physics, and nothing here ever moves a vehicle.
 */
import * as THREE from 'three/webgpu'
import { CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_VISIT, GOATS_PER_BAND, GOAT_ASIDE_FAR } from '../../../../shared/creatureEvents'
import {
  faunaDetail, faunaRange, faunaShield, faunaShieldBounce, goatAhead, goatBands, goatHeed, goatLinger, goatPace, goatScurry, goatsDrawn,
} from '../../../../shared/faunaParams'
import { worldSeed } from '../../../../shared/params'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { CREATURE_SOUND_HOOVES, emitCreatureSound } from '../../creatureSounds'
import { markStaticCurveTree } from '../../curve'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { onVehicleState, worldPeople, worldVehicles, type VehicleState, type WorldPerson } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { freezeMatrix } from '../../staticMatrix'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { applyBubbleRide, FURTHEST, hullOver, newBubbleRide, stayPut, stepBubbleRide, turnRate, wayAhead, type BubbleRide, type Companion, type Heading, type Place, type Rammer, type Rider } from '../bubbleRide'
import type { CastFamily, CastMember } from '../cast'
import { creatureKept, creatureRoom, followCreatureTrip, planHold, proposeCreatureTrip, retellCreatureEvents, type CreatureTripState } from '../events'
import { followGaze, type Gaze } from '../gaze'
import { footShade, shadeGeometry } from '../groundShade'
import { heedVehicle } from '../makeWay'
import { memberOf, planWay, planWhereabouts, type Whereabouts } from '../meet'
import type { CreatureMember } from '../plan'
import { creaturePose, creatureStanding, newCreaturePose, type CreaturePose } from '../pose'
import { applyCreatureLegs, applyCreaturePose, trunkHeight, type CreatureRig } from '../rig'
import {
  SHIELD_DEFAULT_VEHICLE_RADIUS, absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState, createShieldBounce, stepCreatureShield,
  type CreatureShieldState, type ShieldActor,
} from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import { VISIT_FAR, VISIT_NEAR, planVisit, visitPlay, visitPose, type CreatureVisit } from '../visit'
import { FaunaBatch, type ShieldEllipsoid } from './batch'
import type { DeerLook } from './deer'
import { GOAT_MEMBERS, goatLedgesOf, highLedgesOf, planGoats, type GoatBands, type GoatTuning } from './goatHabitat'
import { ALPINE_FAUNA_RECIPE, type WorldFaunaContext } from './index'
import { mountainGoat } from './mountainGoat'
import { joint, materials, randomStream, type Ground } from './sculpt'

// In GOAT_MEMBERS order: name, sculpt and sculpt seed.
const GOATS = [
  ['Mountain goat nanny', 'nanny', 0x6a701], ['Mountain goat kid', 'kid', 0x6a71f],
  ['Mountain goat yearling', 'yearling', 0x6a733], ['Mountain goat billy', 'billy', 0x6a755],
] as const
/** In the same order: how soon each makes up its mind about a vehicle. They do not all move at once. */
const PROMPT = [.85, 1, .7, .92]
/** What a vehicle said of itself longer ago than this says nothing of where it is, seconds: its tab is asleep, or it has gone. */
const STALE = 2
/** Two reports further apart than this leave out too much to go on from the first, seconds. They come twenty times a second. */
const BREAK = .5
/** The kid is the curious one: it walks over to a person who has waited quietly nearby. */
const CURIOUS = 1
/** How far bots keep from one, as from the deer, metres. */
const BUFFER = 5.4
/** Shield meshes kept for the next flash. The first is built behind the entry cover. */
const SPARE_SHIELDS = 2

interface Goat extends CreatureTripState {
  member: CreatureMember
  root: THREE.Group
  rig: CreatureRig
  animate(t: number, look: DeerLook): void
  pose: CreaturePose
  /** A small dark patch under each planted hoof, where shadows are drawn at all. */
  hooves: THREE.Mesh[]
  phase: number
  /** A walk over to a patient person and back, or a wait for a vehicle, and the time before which it will not try another visit. */
  trip?: CreatureVisit
  visitor?: number
  settled?: number
  /** The trip whose first steps have been heard (creatureSounds.ts). */
  stepped?: CreatureVisit
  /** The time before which it will not think about vehicles again. */
  aside?: number
  /** Where its field has carried it out of the way of a vehicle. */
  ride: BubbleRide
  /** Where it will be over the next few seconds, with a vehicle parked near, and when it last looked. */
  way?: Place[]
  looked?: number
  /** The same as every screen has it, looked for at every quarter of a second of the room's clock. */
  shares?: { at: number; way: Place[] }
  /** How far down its head is, eased, since it may be asked to move in the middle of a mouthful. */
  feed?: number
  /** 0 to 1: how far one making way has turned its mind from whoever is near. */
  aloof: number
  /** Where its eyes, head, neck and chest have got to on the way to what it looks at. */
  gaze?: Gaze
  quietSince?: number
  visit?: number
  shield: ShieldEllipsoid
  shieldState: CreatureShieldState
  shieldVisual?: CreatureShieldVisual
  lastPulse: number
  /** The vehicles touching it now, each of which lit its field once, when it arrived. The field never moves a vehicle. */
  touching: Set<number>
}

export interface MountainGoatsHandle extends CastMember {
  /** The bands, planned afresh when a goat setting changes. */
  bands(): GoatBands
}

/** How strongly it looks at whoever is there, from when it last took notice. */
function attentionAt(goat: Goat, seconds: number): number {
  const age = seconds - (goat.visit ?? -Infinity)
  return THREE.MathUtils.smoothstep(age, 0, 1.4) * (1 - THREE.MathUtils.smoothstep(age, 2.6, 4.8))
}

/** A patient visitor at a respectful distance earns a look, and each look is followed by a long stretch of ordinary life. */
function attention(goat: Goat, seconds: number, gentle: boolean, distance: number): number {
  if (!gentle || distance >= 13 * 13 || distance < 2.5 * 2.5) goat.quietSince = undefined
  else {
    goat.quietSince ??= seconds
    if (seconds - goat.quietSince > 2.5 + .65 * Math.sin(goat.phase) && seconds - (goat.visit ?? -Infinity) > 18) goat.visit = seconds
  }
  return attentionAt(goat, seconds)
}

export function createMountainGoats(ctx: WorldFaunaContext): MountainGoatsHandle {
  const { game, data, sampler } = ctx, { scene, camera } = game, { size } = data
  const land: Ground = (x, z) => sampler.heightAt(x, z)
  const clear = ctx.open ?? ctx.clear
  /** The ground as a mouth finds it. While a shield is being fitted that is level, wherever in the world the body is. */
  let level: number | undefined
  const grass: Ground = (x, z) => level ?? land(x, z)
  const dx = (from: number, to: number) => wrapDelta(from, to, size)
  const apart = (ax: number, az: number, bx: number, bz: number) => Math.hypot(dx(ax, bx), dx(az, bz))
  const mobile = resolvedQualityProfile() === 'mobile', seed = worldSeed.value

  const tuning: GoatTuning = { bands: goatBands.value, scurry: goatScurry.value, linger: goatLinger.value, pace: goatPace.value }
  let bands = planGoats(data, sampler, tuning, clear)
  /** The band the bodies stand in for, and the image of the world it is seen in. */
  let band = -1, offX = 0, offZ = 0

  const top = joint(scene, 'Mountain goats')
  top.visible = false
  freezeMatrix(top)
  const palette = materials(mobile, true), batch = new FaunaBatch()
  const shade = shadeGeometry()
  const shadeMaterial = footShade(mobile)
  // Built even in a world whose hills hold no band yet: a setting may ask for one in play, and
  // nothing may be sculpted or compiled then.
  const flock: Goat[] = GOAT_MEMBERS.map((spec, i) => {
    const [name, kind, salt] = GOATS[i], { species, scale } = spec
    const member: CreatureMember = bands.plan.groups[0]?.members[i] ?? { spec, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: salt }
    const root = joint(top, name)
    root.position.set(member.x, land(member.x, member.z), member.z)
    root.scale.setScalar(scale)
    const { rig, animate } = mountainGoat({ mobile, palette, batch, random: randomStream(seed ^ salt) }, root, kind, species.legs, trunkHeight(member), grass)
    const hooves = mobile ? [] : species.legs.map(() => {
      const contact = new THREE.Mesh(shade, shadeMaterial)
      contact.name = 'Hoof shade'
      contact.scale.set(.14 * scale, 1, .1 * scale)
      contact.visible = false
      top.add(contact)
      registerAcrossWater(contact, 'above')
      return contact
    })
    return {
      member, root, rig, animate, hooves, pose: root.userData.stance = newCreaturePose(species.legs.length),
      phase: (i * 9.7 + (seed >>> 0) % 36) % 36, ride: newBubbleRide(), aloof: 0, touching: new Set<number>(), lastPulse: 0,
      shieldState: createCreatureShieldState(),
      // Fitted to the sculpt below.
      shield: { offsetX: 0, offsetY: .6 * scale, rx: .9 * scale, ry: .7 * scale, rz: .5 * scale, radius: .8 * scale },
    }
  })
  batch.build(top, palette.fur, palette.polished, !mobile, land)
  markStaticCurveTree(top)

  const shieldPool = [new CreatureShieldVisual(scene)]
  shieldPool[0].resetForPool()
  let disposed = false, shieldWarmPending = false
  const acquireShield = () => {
    const spare = shieldPool.pop()
    spare?.activateFromPool()
    return spare ?? new CreatureShieldVisual(scene)
  }
  const hideShield = (goat: Goat) => {
    const visual = goat.shieldVisual
    if (!visual) return
    goat.shieldVisual = undefined
    if (shieldPool.length < SPARE_SHIELDS) { visual.resetForPool(); shieldPool.push(visual) } else visual.dispose()
  }
  // Their pipelines are built under the loading cover, not when one walks into view.
  const warmMeshes = function* (): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    const contact = flock[0].hooves[0]
    if (contact) yield contact
    if (shieldPool[0]) { shieldPool[0].prepareForWarm(camera); shieldWarmPending = true; yield shieldPool[0].mesh }
  }
  const warmUp = { precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes, dispose() {} }
  const warming = typeof game.add === 'function'
  if (warming) game.add(warmUp, 'Mountain goats warm-up')

  const previous = camera.position.clone()
  /** Room time as drawn, and the game's own clock at the last step. */
  let shown = Number.NaN, last = 0
  // How fast each vehicle is going and how long it has been unhurried, by id.
  const calm = new Map<number, { x: number; z: number; vx: number; vz: number; ax: number; az: number; since: number; speed: number; seen: number }>()
  const self: WorldPerson = { id: 0, x: 0, y: 0, z: 0 }, alone = [self]
  let selfReady = false
  const standing = { x: 0, z: 0, hx: 1, hz: 0 }, passing = { x: 0, z: 0, vx: 0, vz: 0 }, soon = newCreaturePose(4)
  /** The vehicles as a goat's bubble needs them, and where the band stands, as last drawn. */
  let rammers: Rammer[] = [], headings = new Map<number, Heading>(), companions: Companion[] = []
  /** What the vehicles have told the room since the last frame; and for each, by id, the last of it, how the band makes way for that vehicle by it (`agree`), and who does not go by that. */
  const heard: VehicleState[] = [], told = new Map<number, { t: number; heard: number; heading: Heading; rides: BubbleRide[]; alone: boolean[] }>()
  const unheard = onVehicleState(state => { if (top.visible && heard.push(state) > 600) heard.shift() })
  const agreed = GOAT_MEMBERS.map((_, index) => (id: number) => { const said = told.get(id); return said && !said.alone[index] && shown - said.t < STALE ? said.rides[index] : undefined })
  const seats = GOAT_MEMBERS.map(() => newCreaturePose(4))

  const shieldActor: ShieldActor = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false }, bounce = createShieldBounce()
  const placeShield = ({ pose, shield }: Goat, naturalEscape = false) => {
    shieldActor.x = pose.x + shield.offsetX * Math.cos(pose.yaw)
    shieldActor.y = pose.y + shield.offsetY
    shieldActor.z = pose.z - shield.offsetX * Math.sin(pose.yaw)
    shieldActor.radius = shield.radius
    shieldActor.naturalEscape = naturalEscape
  }
  const speedOf = (id: number) => calm.get(id)?.speed ?? 0
  const syncShield = (goat: Goat, steppedAside: boolean, dt: number, now: number, vehicles: readonly WorldPerson[], cheap: boolean) => {
    if (!(faunaShield.value > 0)) { hideShield(goat); return }
    placeShield(goat, steppedAside)
    // Nothing parts a vehicle from an animal that does not push, so it is one flash as they meet and
    // then quiet for as long as they are together.
    const { touching, shieldState } = goat
    for (const vehicle of vehicles) {
      const reach = shieldActor.radius + (vehicle.radius ?? SHIELD_DEFAULT_VEHICLE_RADIUS)
      const met = Math.abs(vehicle.y - shieldActor.y) < shieldActor.radius + 2.2
        && apart(vehicle.x, vehicle.z, shieldActor.x, shieldActor.z) < reach + (touching.has(vehicle.id) ? .5 : 0)
      if (!met) touching.delete(vehicle.id)
      // One that stepped aside was never touched: there is nothing to flash at. One its field had to carry was.
      else if (steppedAside) touching.add(vehicle.id)
      else if (!touching.has(vehicle.id)
        && stepCreatureShield(shieldState, shieldActor, [vehicle], now, faunaShieldBounce.value, bounce, speedOf, undefined, size)) touching.add(vehicle.id)
    }
    const pulsed = shieldState.pulseSeq > goat.lastPulse
    if (!pulsed && !goat.shieldVisual) return
    goat.lastPulse = shieldState.pulseSeq
    const visual = goat.shieldVisual ??= acquireShield(), { rx, ry, rz } = goat.shield
    visual.update(dt, now, shieldState, shieldActor.x + offX, shieldActor.y, shieldActor.z + offZ, rx, ry, rz, goat.pose.yaw, cheap)
    if (!visual.mesh.visible) hideShield(goat)
  }
  // A shot is absorbed by the field, and the goat stays as calm as the deer do.
  const unhear = onDisturbance((x, y, z, radius, _source, kind) => {
    if (disposed || kind !== DISTURBANCE_LASER || game.isPaused || !(faunaShield.value > 0)) return
    for (const goat of flock) if (goat.root.visible) {
      placeShield(goat)
      absorbCreatureShieldLaser(goat.shieldState, shieldActor, x, y, z, radius, last, size)
    }
  })
  let shotDt = 1 / 60, shotNow = 0
  const scanShot = (x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
    for (const goat of flock) if (goat.root.visible) {
      placeShield(goat)
      absorbCreatureShieldShot(goat.shieldState, shieldActor, x, y, z, vx, vy, vz, shotDt, shotNow, size)
    }
  }

  /** Forget every trip it was on or was waiting out, all of them kept in the room's time. One the room still has it on is taken up again. */
  const forgetTrips = (goat: Goat) => {
    retellCreatureEvents(CREATURE_PLANS.alpineGoats, band, flock.indexOf(goat))
    goat.trip = goat.pending = undefined
    goat.visitor = goat.settled = goat.aside = goat.tripEnd = undefined
  }
  /** Where a goat is at a time by its round and the trips agreed, before it makes way for anybody. */
  const planned = (index: number, t: number, out: CreaturePose) => {
    const { trip } = flock[index]
    if (!trip || visitPose(bands.plan.groups[band], trip, t, land, out) < 0) creaturePose(bands.plan, band, index, t, land, out)
    return out
  }
  const riderOf = (index: number, now: number, way: Place[] | undefined, band: readonly Companion[]): Rider => {
    const { species, scale } = flock[index].member.spec
    return {
      way, now, radius: species.radius * scale, scale, legs: species.legs, walk: species.walk, ahead: goatAhead.value * PROMPT[index],
      pace: goatPace.value, least: goatHeed.value, field: faunaShield.value > 0, band, self: index, clear,
    }
  }
  /**
   * Which side of a vehicle a goat goes to (#820). The driver has the vehicle where it is now and a friend has it a tenth of a second
   * ago: with the goat straight ahead of it, one screen sent it left and the other right, metres apart until the vehicle had gone.
   * So every screen reckons the step aside a second time, from what the vehicle told the room and nothing else, each word at its own
   * time and against the goat's planned place then. A friend hears that later, and comes to the same. The goat that is drawn makes
   * way for the vehicle as it is seen, without waiting for any of this, and only takes the side from here.
   *
   * After a break in what a vehicle says the reckoning begins afresh, or catches up all at once, and may come to the other side of it
   * than a goat has already gone to. That goat sees to itself until the vehicle has gone by: better on two sides than under the wheels.
   */
  function agree() {
    for (const { id, t, p: [x, y, z], v: [vx, , vz] } of heard.splice(0)) {
      const vehicle = rammers.find(v => v.id === id), said = told.get(id), dt = said ? t - said.t : 0
      if (!vehicle || (said && dt <= 0 && dt > -STALE)) continue
      const afresh = !said || dt <= 0 || dt > BREAK, broke = afresh || shown - said.heard > BREAK
      const alone = flock.map(({ ride }, i) => ride.id === id && (broke || said!.alone[i]))
      if (afresh) { told.set(id, { t, heard: shown, heading: turnRate(undefined, vx, vz, 0), rides: flock.map(newBubbleRide), alone }); continue }
      const { rides, heading } = said
      said.t = t; said.heard = shown; said.alone = alone; said.heading = turnRate(heading, vx, vz, dt)
      // Too far off to be in anybody's way: whatever they did for it is long over.
      if (!flock.some(({ pose }) => apart(pose.x, pose.z, x, z) < 1.5 * FURTHEST)) { if (rides.some(ride => ride.id !== undefined || ride.x !== 0 || ride.z !== 0)) said.rides = flock.map(newBubbleRide); continue }
      // A trip that has begun here has forgotten what it broke off.
      for (const [i, seat] of seats.entries()) { const { trip } = flock[i]; planned(i, trip && shown >= trip.start ? Math.max(t, trip.start) : t, seat) }
      const band = seats.map((seat, i) => ({ x: seat.x + rides[i].x, z: seat.z + rides[i].z, ownX: seat.x, ownZ: seat.z, radius: flock[i].member.spec.species.radius * flock[i].member.spec.scale }))
      const by = [{ id, x, y, z, vx, vz, turn: said.heading.turn, hull: vehicle.hull, long: vehicle.long }], at = Math.floor(t * 4) / 4
      for (const [i, seat] of seats.entries()) {
        const goat = flock[i]
        // One that is parked may be in the way of where the goat itself is going.
        if (Math.hypot(vx, vz) < goatHeed.value && goat.shares?.at !== at) goat.shares = { at, way: wayAhead(then => planned(i, then, soon), at) }
        stepBubbleRide(rides[i], seat, riderOf(i, t, goat.shares?.at === at ? goat.shares.way : undefined, band), by, dt, dx, (rx, rz) => land(seat.x + rx, seat.z + rz) - land(seat.x, seat.z))
      }
    }
    if (told.size > rammers.length + 16) for (const id of told.keys()) if (!rammers.some(v => v.id === id)) told.delete(id)
  }
  /** Forget what a goat was doing: its body is about to be another band's. */
  const release = (goat: Goat) => {
    forgetTrips(goat)
    goat.quietSince = goat.visit = goat.feed = undefined
    goat.ride = newBubbleRide()
    goat.shares = undefined
    goat.aloof = goat.lastPulse = 0
    goat.touching.clear()
    goat.shieldState = createCreatureShieldState()
    hideShield(goat)
  }
  const hide = () => {
    if (!top.visible) return
    top.visible = false
    heard.length = 0; told.clear()
    for (const goat of flock) { goat.root.visible = false; goat.quietSince = undefined; hideShield(goat) }
  }
  /** Give the bodies to the band nearest the eye, if one is near enough to see. */
  function gather(eye: THREE.Vector3, range: number, frozen: boolean): boolean {
    if (!frozen && (tuning.bands !== goatBands.value || tuning.scurry !== goatScurry.value || tuning.linger !== goatLinger.value || tuning.pace !== goatPace.value)) {
      tuning.bands = goatBands.value; tuning.scurry = goatScurry.value; tuning.linger = goatLinger.value; tuning.pace = goatPace.value
      bands = planGoats(data, sampler, tuning, clear)
      band = -1
    }
    let nearest = -1, best = Infinity
    for (let g = 0; g < bands.homes.length; g++) {
      // Near enough and they make way whether this screen draws them or not: another player's may.
      const home = bands.homes[g], d = apart(eye.x, eye.z, home.x, home.z), most = Math.max(GOAT_ASIDE_FAR, Math.min(bands.sight[g], range)) + home.radius
      if (d < best && d < most) { best = d; nearest = g }
    }
    if (nearest < 0) { hide(); return false }
    if (nearest !== band) {
      band = nearest
      heard.length = 0; told.clear()
      for (const [i, goat] of flock.entries()) { release(goat); goat.member = bands.plan.groups[band].members[i] }
    }
    const home = bands.homes[band]
    offX = nearestImage(home.x, eye.x, size) - home.x
    offZ = nearestImage(home.z, eye.z, size) - home.z
    top.visible = true
    return true
  }

  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    const eye = camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    if (shieldWarmPending) { shieldWarmPending = false; for (const spare of shieldPool) spare.resetForPool() }
    const initialized = Number.isFinite(shown), rawDt = seconds - last, paused = Boolean(game.isPaused)
    // Paused and while an Ultra Shot redraws, everyone holds exactly the pose they had (#796).
    const frozen = initialized && (paused || !(rawDt > 0)), dt = frozen ? 0 : rawDt, now = frozen ? last : seconds
    if (!frozen) last = seconds
    const moved = apart(eye.x, eye.z, previous.x, previous.z) ** 2 + (eye.y - previous.y) ** 2
    const gentle = dt > 0 && dt < .6 && moved < (1.4 * dt) ** 2
    const lookedFrom = frozen ? previous : eye
    if (!frozen) {
      previous.copy(eye)
      // The room clock can step when the network first syncs. Follow it without a jump unless the gap is too
      // large to walk off, and go on with nobody near, so that whoever comes sees them where everybody does.
      const room = dayNow()
      if (!initialized || !(Math.abs(room - shown) < 20) || !(dt > 0 && dt < .6)) {
        // A clock put back leaves every time a goat was waiting for in the future: it would
        // stand in a vehicle's way until the clock had caught up.
        if (room < shown) for (const goat of flock) forgetTrips(goat)
        shown = room
      } else shown += dt * (1 + Math.max(-.5, Math.min(.5, (room - shown - dt) * .5)))
    }
    // Each is drawn whole at one of three levels by distance. Metres, before the quality level's scale. They live
    // high and are seen from the valley: further off than the deer, in the plain version.
    const reach = faunaRange.value, range = (mobile ? 130 : 220) * reach, near = (mobile ? 6 : 9) * reach, mid = (mobile ? 18 : 30) * reach
    if (!gather(eye, range, frozen)) return
    // Offline, in the lab and in tests there is nobody but the camera.
    let people = worldPeople()
    if (!people.length) {
      if (!frozen || !selfReady) { self.x = eye.x; self.y = eye.y; self.z = eye.z; selfReady = true }
      people = alone
    }
    let vehicles = worldVehicles()
    if (!vehicles.length) vehicles = people
    if (!frozen) watch(vehicles, now, dt)
    // In a room, a trip is the room's word (world/creatures/events.ts): this client proposes one
    // only for the person or bots it speaks for, and every client plays the record that comes back.
    const agreeing = creatureRoom()
    if (!frozen && dt > 0 && faunaShield.value > 0) { shotDt = dt; shotNow = now; forEachActiveShot(scanShot) }
    const were = headings
    headings = new Map()
    rammers = vehicles.map(v => {
      const going = calm.get(v.id), vx = v.vx ?? going?.vx ?? 0, vz = v.vz ?? going?.vz ?? 0, heading = turnRate(were.get(v.id), vx, vz, dt)
      headings.set(v.id, heading)
      return { id: v.id, x: v.x, y: v.y, z: v.z, vx, vz, turn: heading.turn, hull: v.hull || Math.max(v.radius ?? SHIELD_DEFAULT_VEHICLE_RADIUS, v.beam ? hullOver(v.beam) : 0), long: v.long }
    })
    companions = flock.map(({ pose, ride, member: { spec } }) => ({ x: pose.x, z: pose.z, ownX: pose.x - ride.x, ownZ: pose.z - ride.z, radius: spec.species.radius * spec.scale }))

    const { plan } = bands, group = plan.groups[band], key = CREATURE_PLANS.alpineGoats
    let planning = false
    if (!frozen) agree()
    for (const [index, goat] of flock.entries()) {
      const { member, root, pose, phase, ride, trip: was } = goat, unseen = index >= goatsDrawn.value
      creaturePose(plan, band, index, shown, land, pose)
      if (!frozen) followCreatureTrip(plan, key, band, index, shown, goat)
      // Word of one that has begun already: with somebody's line stalled it comes seconds late, and the goat has gone on meanwhile.
      if (goat.trip && goat.trip !== was && shown > goat.trip.start && !Number.isNaN(ride.px)) {
        if (!was || visitPose(group, was, shown, land, soon) < 0) creaturePose(plan, band, index, shown, land, soon)
        visitPose(group, goat.trip, shown, land, pose)
        if (apart(soon.x, soon.z, pose.x, pose.z) > .02) for (const its of [ride, ...[...told.values()].map(({ rides }) => rides[index])]) stayPut(its, soon, pose, dx)
      }
      let visiting = -1
      if (goat.trip) {
        visiting = visitPose(group, goat.trip, shown, land, pose)
        // Hooves as it steps off, once per trip, and not for a trip joined part way through. One that only stands
        // still for a vehicle takes no step, and one the graphics level leaves out is not heard either.
        if (!frozen && goat.trip !== goat.stepped && shown >= goat.trip.start) {
          goat.stepped = goat.trip
          if (shown < goat.trip.start + 1.5 && goat.trip.out.path.length > .5 && !unseen) emitCreatureSound(CREATURE_SOUND_HOOVES, pose.x, pose.y, pose.z)
        }
        if (!frozen && shown >= goat.trip.end) { goat.tripEnd = goat.trip.end; goat.trip = undefined }
      } else if (!frozen && !goat.pending && index === CURIOUS && !pose.moving && pose.since > 2 && shown > (goat.settled ?? 0)) {
        // It walks over, looks, and is back at its place before the band moves on.
        const spare = creatureStanding(plan, band, index, shown, standing) - 3
        let guest: WorldPerson | undefined, best = VISIT_FAR
        if (spare > 9) for (const person of people) {
          if (!Number.isFinite(person.x + person.z) || (agreeing && !agreeing.speaksFor(person.id))) continue
          const d = apart(standing.x, standing.z, person.x, person.z)
          if (d > VISIT_NEAR && d < best && now - (calm.get(person.id)?.since ?? now) > 3) { best = d; guest = person }
        }
        if (guest) {
          const gx = standing.x + dx(standing.x, guest.x), gz = standing.z + dx(standing.z, guest.z)
          // Planning searches the ground, so it is not repeated every frame: one visit per stop, and a few seconds
          // before trying again when the ground would not allow one. In a room it plays once the room's record comes back.
          let planned: boolean
          if (agreeing) planned = Boolean(proposeCreatureTrip(plan, key, band, index, CREATURE_VISIT, shown, gx, gz, guest.id))
          else {
            goat.trip = planVisit(group, index, standing, Math.ceil(shown * 2) / 2, gx, gz, spare)
            goat.visitor = guest.id
            planned = Boolean(goat.trip)
          }
          goat.settled = planned ? shown + spare : shown + 4
        }
      }
      // It sets off nowhere with a vehicle near: it stands and grazes until that has gone (makeWay.ts).
      // It thinks about it a few times a second, not every frame.
      if (!frozen && !planning && !goat.pending && !(goat.trip && shown < goat.trip.start) && shown > (goat.aside ?? 0)) {
        goat.aside = shown + .2
        const parked = rammers.filter(v => Math.hypot(v.vx, v.vz) < goatHeed.value && Math.abs(v.y - pose.y) < 2.5 && apart(pose.x, pose.z, v.x, v.z) < FURTHEST)
          .map(v => ({ x: pose.x - dx(v.x, pose.x), z: pose.z - dx(v.z, pose.z), hull: Math.max(v.hull, v.long ?? 0) }))
        for (const person of vehicles) {
          if (!Number.isFinite(person.x + person.y + person.z) || (agreeing && !agreeing.speaksFor(person.id))) continue
          // One on the road below, or in the air, is not coming this way.
          const px = dx(person.x, pose.x), pz = dx(person.z, pose.z), away = Math.hypot(px, pz)
          if (away > GOAT_ASIDE_FAR || Math.abs(person.y - pose.y) > 2.5 + .6 * away) continue
          // What the vehicle's body says it is doing, where there is one to ask.
          const going = calm.get(person.id)
          passing.x = pose.x - px; passing.z = pose.z - pz
          passing.vx = person.vx ?? going?.vx ?? 0; passing.vz = person.vz ?? going?.vz ?? 0
          const gone = heedVehicle(group, index, goat.trip, shown, passing, goatHeed.value, parked)
          if (gone === undefined) continue
          const start = Math.ceil(shown * 2) / 2 + (agreeing ? CREATURE_EVENT_LEAD : 0)
          // One that has been kept as long as the room allows goes on with its round, on every screen alike.
          const since = agreeing ? creatureKept(key, band, index, person.id, shown, start) : start
          if (since === undefined) { goat.aside = shown + 1; continue }
          planning = true
          const trip = planHold(plan, key, band, index, start, gone, person.id, goat.trip, agreeing && (e => agreeing.send(e)), since)
          // In a room it stands once the room's record is here, never on this screen alone; and it is not asked again before.
          if (!agreeing) goat.pending = trip
          else if (trip) goat.aside = start + .25
          // Planning searches the ground: one goat a frame, and one with nowhere to go does not ask again at once.
          if (!trip) goat.aside = shown + 1
          break
        }
      }
      // One in the way takes a few steps aside, or its field lifts it clear when a walk will not do. With a vehicle parked
      // near it knows where its own way leads, and makes room before it sets off. A few times a second will do.
      const { species, scale } = member.spec
      if (!rammers.some(v => Math.hypot(v.vx, v.vz) < goatHeed.value && apart(pose.x, pose.z, v.x, v.z) < FURTHEST)) goat.way = goat.looked = undefined
      else if (!(Math.abs(shown - (goat.looked ?? NaN)) < .25)) {
        goat.looked = shown
        goat.way = wayAhead(t => planned(index, t, soon), shown)
      }
      const dodging = stepBubbleRide(ride, pose, { ...riderOf(index, shown, goat.way, companions), agreed: agreed[index] }, rammers, dt, dx, (x, z) => land(pose.x + x, pose.z + z) - land(pose.x, pose.z))
      if (dodging) applyBubbleRide(ride, member, land, pose)

      const distance = apart(eye.x, eye.z, pose.x, pose.z) ** 2 + (eye.y - pose.y) ** 2
      root.visible = distance < Math.min(bands.sight[band], range) ** 2 && !unseen
      root.userData.level = distance > mid ** 2 ? 2 : distance > near ** 2 ? 1 : 0
      if (!root.visible) {
        if (!frozen) goat.quietSince = undefined
        for (const patch of goat.hooves) patch.visible = false
        hideShield(goat)
        continue
      }
      if (!paused) syncShield(goat, dodging && !ride.carried, dt, now, vehicles, mobile || distance > 55 * 55)
      applyCreaturePose(goat.rig, member, pose)
      root.position.x += offX; root.position.z += offZ
      // Thin legs drop out of the shadow map, so a planted hoof gets its own contact shade.
      for (const [i, patch] of goat.hooves.entries()) {
        const foot = pose.feet[i]
        patch.visible = faunaDetail.value >= 1 && foot.stance === 1 && distance < 45 * 45
        if (patch.visible) patch.position.set(foot.x + offX, foot.y + .014, foot.z + offZ)
      }
      // It looks up only while it is standing; one on the move keeps its own counsel.
      let curiosity = pose.moving ? 0 : frozen ? attentionAt(goat, now) : attention(goat, now, gentle, distance)
      if (!frozen && pose.moving) goat.quietSince = undefined
      let lookX = lookedFrom.x, lookZ = lookedFrom.z, play = 0
      if (visiting >= 0 && goat.trip) {
        const guest = people.find(person => person.id === goat.visitor)
        if (guest) { lookX = guest.x; lookZ = guest.z }
        curiosity = visiting
        play = visitPlay(goat.trip, shown)
      } else if (!pose.moving) {
        // The nanny watches warmly when her kid is visiting a patient person, and any that stands
        // turns curiously toward a slow, gentle vehicle cruising quietly nearby.
        const kid = index === 0 ? flock[CURIOUS] : undefined, visited = kid?.trip?.gaze ? people.find(person => person.id === kid.visitor) : undefined
        if (visited) { lookX = visited.x; lookZ = visited.z; curiosity = Math.max(curiosity, .72) }
        else if (!kid?.trip?.gaze) {
          let slow: WorldPerson | undefined, nearest = 15
          for (const person of people) {
            if (!Number.isFinite(person.x + person.z) || speedOf(person.id) > 2.8) continue
            const d = apart(pose.x, pose.z, person.x, person.z)
            if (d > 2.8 && d < nearest) { nearest = d; slow = person }
          }
          if (slow) { lookX = slow.x; lookZ = slow.z; curiosity = Math.max(curiosity, THREE.MathUtils.smoothstep(15 - nearest, 0, 10) * .55) }
        }
      }
      // Giving way is nothing to look up for: it does not watch what it made room for.
      goat.aloof += ((dodging ? 1 : 0) - goat.aloof) * Math.min(1, dt * 3)
      curiosity *= 1 - goat.aloof
      const direction = Math.atan2(-dx(pose.z, lookZ), dx(pose.x, lookX)) - pose.yaw, scan = .55 * Math.sin(shown * .37 + phase)
      const down = dodging && ride.carried ? 0 : Math.max(pose.graze, pose.drink)
      goat.feed = goat.feed === undefined ? down : goat.feed + (down - goat.feed) * Math.min(1, dt * 2.5)
      goat.gaze = followGaze(goat.gaze, curiosity > .02 ? direction : scan, .64, dt)
      goat.animate(shown % 3600 + phase, {
        feed: goat.feed, alert: Math.max(.75 * pose.look, curiosity), turn: goat.gaze.head, gaze: goat.gaze, rest: pose.rest,
        pace: Math.min(1, pose.speed / (species.walk.speed * scale)), stride: pose.stride, play,
        gait: pose.gait, since: pose.since, until: pose.until,
      })
      applyCreatureLegs(goat.rig, member, pose)
    }
    batch.sync()
  }

  /** Follow what every vehicle is doing: its speed, and since when it has stayed about where it is. */
  function watch(vehicles: readonly WorldPerson[], now: number, dt: number) {
    for (const { id, x, z } of vehicles) {
      if (!Number.isFinite(x + z)) continue
      const was = calm.get(id)
      // One not seen for a while, with no goats near to ask, starts afresh: it did not cross the map in one frame.
      if (!was || now - was.seen > 1) { calm.set(id, { x, z, vx: 0, vz: 0, ax: x, az: z, since: now, speed: 0, seen: now }); continue }
      was.seen = now
      // Speed is averaged over a quarter second: physics steps make single frames lumpy.
      if (dt > 0 && dt < .6) {
        const k = Math.min(1, dt * 4)
        was.speed += (apart(was.x, was.z, x, z) / dt - was.speed) * k
        was.vx += (dx(was.x, x) / dt - was.vx) * k; was.vz += (dx(was.z, z) / dt - was.vz) * k
      }
      was.x = x; was.z = z
      // Settled means staying within a metre of where it stopped; a parked vehicle rocking on its springs is still settled.
      if (apart(was.ax, was.az, x, z) > 1) { was.ax = x; was.az = z; was.since = now }
    }
    if (calm.size > vehicles.length + 16) for (const [id, { seen }] of calm) if (now - seen > 30) calm.delete(id)
  }

  const scratch = newCreaturePose(4), flat: Ground = () => 0
  const clock = () => Number.isFinite(shown) ? shown : dayNow()
  /** Where a goat is: as drawn, or where its round has it. */
  const placeOf = (g: number, i: number, ground: Ground) => {
    if (top.visible && g === band && (ground === flat || flock[i].root.visible)) return flock[i].pose
    creaturePose(bands.plan, g, i, clock(), ground, scratch)
    return scratch
  }
  // One mark on the minimap for each band, where its nanny is.
  const mark: WildlifeMark = { x: 0, z: 0, heading: 0, kind: 'goat', groupId: 0 }
  const unregisterMarks = registerWildlifeMarkSource(emit => {
    for (let g = 0; g < bands.homes.length; g++) {
      const p = placeOf(g, 0, flat)
      mark.x = p.x; mark.z = p.z; mark.heading = p.yaw; mark.groupId = g
      emit(mark)
    }
  })
  // Bots keep a respectful distance and may admire them, wherever the camera is (#795).
  const unregisterWildlife = registerWildlifeSource((visit, refX, refZ, queryRadius, wrap) => {
    if (!(faunaRange.value > 0)) return
    for (let g = 0; g < bands.homes.length; g++) {
      if (refX != null && refZ != null && queryRadius != null) {
        const home = bands.homes[g], hx = wrap ? nearestImage(home.x, refX, wrap) : home.x, hz = wrap ? nearestImage(home.z, refZ, wrap) : home.z
        if (Math.hypot(hx - refX, hz - refZ) > home.radius + queryRadius + BUFFER) continue
      }
      for (let i = 0; i < GOATS_PER_BAND; i++) {
        const p = placeOf(g, i, land), goat = flock[i]
        // Whoever stops this near may be walked over to by the kid.
        visit(p.x, p.y, p.z, goat.shield.radius, BUFFER, `alpine-goats:${g}`, 'mountain goats', !(top.visible && g === band && goat.trip), VISIT_FAR)
      }
    }
  })
  /**
   * For `?meet=goat`: the nanny of the best band on a shelf or ledge carved for them, else of the best band there is. On a narrow ledge
   * the family's own way may leave no room beside her, so others are named to be met in her place (creatures/meet.ts): the grown ones
   * of her band, then the other bands on ledges, then the rest. The kid is met beside one of them, never by itself. A name says the
   * same goat for as long as the bands are these.
   */
  let met: { bands: GoatBands; order: number[]; names: string[] } | undefined
  const whereabouts = (animal: string, t: number): Whereabouts | undefined => {
    const which = disposed ? undefined : memberOf(animal, 'goat')
    if (which === undefined) return undefined
    if (met?.bands !== bands) {
      const carved = [...goatLedgesOf(data), ...highLedgesOf(data)], onOne = bands.homes.map(home => carved.some(at => at.x === home.x && at.z === home.z))
      const all = bands.homes.map((_, g) => g), order = [...all.filter(g => onOne[g]), ...all.filter(g => !onOne[g])], grown = GOAT_MEMBERS.map((_, i) => i).filter(i => i !== CURIOUS)
      met = { bands, order, names: order.flatMap((_, k) => grown.map(i => `goat:${k * GOATS_PER_BAND + i}`)).slice(1) }
    }
    const g = met.order[Math.floor(which / GOATS_PER_BAND)], at = g === undefined ? undefined : planWhereabouts(bands.plan, g, which % GOATS_PER_BAND, t, land)
    return at && { ...at, company: 1, instead: which ? undefined : met.names, about: () => ({ home: at.x, way: planWay(bands.plan, g, t, land) }) }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    unregisterMarks(); unregisterWildlife(); unhear(); unheard()
    top.removeFromParent()
    if (warming) game.remove(warmUp)
    batch.dispose()
    for (const goat of flock) {
      for (const patch of goat.hooves) unregisterAcrossWater(patch)
      goat.shieldVisual?.dispose()
    }
    for (const spare of shieldPool) spare.dispose()
    shieldPool.length = 0
    calm.clear()
    retire(top)
    top.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose() })
    palette.dispose(); shadeMaterial.dispose()
    top.clear()
  }

  // Fit each one's field to its whole posed outline, standing square at the origin: where its band is does not matter here.
  const still: DeerLook = { feed: 0, alert: 0, turn: 0, rest: 0, pace: 0, stride: 0, play: 0 }
  for (const goat of flock) {
    const at = goat.root.position.clone(), member = { ...goat.member, legs: [], x: 0, z: 0, hx: 1, hz: 0 }
    creaturePose({ groups: [{ id: 0, stops: [], cycle: 60, phase: 0, members: [member] }] }, 0, 0, 0, flat, goat.pose)
    applyCreaturePose(goat.rig, goat.member, goat.pose)
    const samples: [look: Partial<DeerLook>, t?: number][] = [
      [{ alert: 1 }], [{ alert: 1, turn: .64 }], [{ alert: 1, turn: -.64 }],
      // On the way down the head is furthest forward, horns and all, and it glances to both sides as it goes.
      [{ feed: .5 }, 0], [{ feed: .5 }, 5.7], [{ feed: .5 }, 11.5], [{ feed: 1 }],
    ]
    const fitted = batch.fitEllipsoid(goat.root, samples.map(([look, t = 0]) => () => {
      level = 0
      goat.animate(t, { ...still, ...look })
      applyCreatureLegs(goat.rig, goat.member, goat.pose)
      level = undefined
    }))
    if (fitted) goat.root.userData.shieldBounds = goat.shield = fitted
    goat.root.position.copy(at)
  }
  update(0)
  return { update, dispose, bands: () => bands, whereabouts }
}

/** Wherever Alpine's valley animals live, its goats live above them. */
export const MOUNTAIN_GOATS_CAST: CastFamily = {
  id: 'alpine-goats',
  matches: data => ALPINE_FAUNA_RECIPE.matches(data),
  create: createMountainGoats,
}
