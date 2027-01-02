/**
 * Alpine's mountain goats (#820), a family of their own in the cast. Where the bands live and what they do all day is
 * planned in goatHabitat.ts, the body is mountainGoat.ts, how one stays put for a vehicle is makeWay.ts, and how its field lifts it over one fieldLift.ts.
 * This file puts them in the world: one set of four bodies, worn by whichever band is nearest the eye.
 *
 * Local scenery only, like every family: no bodies in the physics, and nothing here ever moves a vehicle.
 */
import * as THREE from 'three/webgpu'
import { CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_VISIT, GOATS_PER_BAND, GOAT_ASIDE_FAR, toQuarters } from '../../../../shared/creatureEvents'
import {
  faunaDetail, faunaRange, faunaShield, goatAhead, goatBands, goatHeed, goatLinger, goatPace, goatScurry, goatsDrawn,
} from '../../../../shared/faunaParams'
import { worldSeed } from '../../../../shared/params'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { drain, LateJob, orTakenBack, type SliceStep } from '../../../core/sliced'
import { CREATURE_SOUND_HOOVES, emitCreatureSound } from '../../creatureSounds'
import { markStaticCurveTree } from '../../curve'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { EXIT_ROOM, comingOut } from '../../comingOut'
import { worldPeople, worldVehicles, type WorldPerson } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { freezeMatrix } from '../../staticMatrix'
import { mineralMesh } from '../../terrain/goatTrails/mineral'
import { blockedSalt, goatCircuit, saltPlaces, saltPose, saltTime, type SaltVisit } from './goatSalt'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import type { CastFamily, CastMember } from '../cast'
import { creatureKept, creatureRoom, followCreatureTrip, planHold, retellCreatureEvents, sendChosenTrip, type CreatureTripState } from '../events'
import { applyFieldLift, buggyDeckSteps, comerOf, hangs, newFieldLift, stayPut, stepFieldLift, type Comer, type FieldLift } from '../fieldLift'
import { followGaze, type Gaze } from '../gaze'
import { footShade, shadeGeometry } from '../groundShade'
import { asideUntil, heedVehicle } from '../makeWay'
import { MEET_HERD, memberOf, planWhereabouts, type Whereabouts } from '../meet'
import type { CreatureGroup, CreatureMember, CreaturePlan } from '../plan'
import { creaturePose, creatureStanding, newCreaturePose, type CreaturePose, type CreatureSeat } from '../pose'
import { applyCreatureLegs, applyCreaturePose, trunkHeight, type CreatureRig } from '../rig'
import {
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState,
  type CreatureShieldState, type ShieldActor,
} from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import { VISIT_FAR, VISIT_KEEPS, VISIT_NEAR, VISIT_TRIP, clearsHerd, planTrip, planVisit, visitPlay, visitPose, type CreatureVisit } from '../visit'
import { FaunaBatch, type ShieldEllipsoid } from './batch'
import type { DeerLook } from './deer'
import { GOAT_MEMBERS, goatLedgesOf, goatPlanSteps, highLedgesOf, type GoatBands, type GoatTuning } from './goatHabitat'
import { rankedHome } from '../returnHome'
import { allOf, asItWasMade, laidHomes, type Grounds, type HomeRecipe } from '../home'
import { ALPINE_FAUNA_RECIPE, type WorldFaunaContext } from './index'
import { sculptGoat } from './mountainGoat'
import { joint, materials, randomStream, type Ground } from './sculpt'

// In GOAT_MEMBERS order: name, sculpt and sculpt seed.
const GOATS = [
  ['Mountain goat nanny', 'nanny', 0x6a701], ['Mountain goat kid', 'kid', 0x6a71f],
  ['Mountain goat yearling', 'yearling', 0x6a733], ['Mountain goat billy', 'billy', 0x6a755],
] as const
/** How long its field shows as it takes one up, seconds. */
const SHOWS = 1
/** The kid is the curious one: it walks over to a person who has waited quietly nearby. */
const CURIOUS = 1

/** On short pauses the kid can still take a few steps and look. Judge the gain after
 * rounding to the stop the room will send, and leave time to walk back and turn. */
export function planKidVisit(group: CreatureGroup, home: CreatureSeat, start: number, x: number, z: number, spare: number): CreatureVisit | undefined {
  const usual = planVisit(group, CURIOUS, home, start, x, z, spare)
  if (usual) return usual
  const dx = x - home.x, dz = z - home.z, distance = Math.hypot(dx, dz)
  if (!(distance > VISIT_NEAR && distance < VISIT_FAR)) return
  for (const step of [.75, .4]) {
    const tx = toQuarters(home.x + dx / distance * step) / 4, tz = toQuarters(home.z + dz / distance * step) / 4
    const left = Math.hypot(x - tx, z - tz)
    if (distance - left < .3 || left < VISIT_KEEPS) continue
    const trip = planTrip(group, CURIOUS, home, start, tx, tz, VISIT_TRIP.rest, VISIT_TRIP.least, spare, VISIT_TRIP.gaze)
    if (trip && clearsHerd(group, trip)) return trip
  }
}

/** How far bots keep from one, as from the deer, metres. */
const BUFFER = 5.4
/** Level ground, for whoever only asks where on the map one is to be. */
const FLAT = () => 0
/** Shield meshes kept for the next flash. The first is built behind the entry cover. */
const SPARE_SHIELDS = 2

interface Goat extends CreatureTripState {
  member: CreatureMember
  root: THREE.Group
  rig: CreatureRig
  animate(t: number, look: DeerLook, lick?: number): void
  taking?: boolean
  pose: CreaturePose
  /** A small dark patch under each planted hoof, where shadows are drawn at all. */
  hooves: THREE.Mesh[]
  phase: number
  /** A walk over to a patient person and back, or a wait for a vehicle, and the time before which it will not try another visit. */
  trip?: CreatureVisit
  localVisit?: CreatureVisit
  visitor?: number
  settled?: number
  /** The trip whose first steps have been heard (creatureSounds.ts). */
  stepped?: CreatureVisit
  /** The time before which it will not think about vehicles again. */
  aside?: number
  /** How high its field holds it over a vehicle, and whether it has shown for that. */
  ride: FieldLift
  held?: boolean
  /** How far down its head is, and how taken up it is with whoever is there: eased, since either may change in the middle of a mouthful. */
  feed?: Eased
  alert?: Eased
  /** Where its eyes, head, neck and chest have got to on the way to what it looks at. */
  gaze?: Gaze
  quietSince?: number
  visit?: number
  shield: ShieldEllipsoid
  shieldState: CreatureShieldState
  shieldVisual?: CreatureShieldVisual
  lastPulse: number
}

const ranges = (bands: GoatBands): Grounds => bands.homes.map(({ x, z, radius }) => [x, z, radius])

export function goatHome(tuning: GoatTuning): HomeRecipe<GoatBands> {
  return {
    family: `mountain goats ${tuning.bands} ${tuning.scurry} ${tuning.linger} ${tuning.pace}`,
    plan: ({ data, sampler, open, clear }) => goatPlanSteps(data, sampler, tuning, open ?? clear),
    stands: (bands, untouched) => allOf(ranges(bands), untouched),
  }
}

export interface MountainGoatsHandle extends CastMember {
  /** The bands, planned afresh when a goat setting changes. */
  bands(): GoatBands
  mineral(group: CreatureGroup): SaltVisit | undefined
  readonly seams: ReadonlyMap<CreatureGroup, SaltVisit>
  prepareSeam(x: number, z: number): void
  /** The same in pieces, for a crossing's exit. */
  seamSteps(x: number, z: number): Generator<SliceStep, void>
}

/** What its head is asked to do, on its way there: `at` goes after `on`, which goes after what is asked. */
interface Eased { on: number; at: number }
/** How fast each of the two goes, a second: a head is up from the grass in about a second. */
const ANSWER = 5

/** Go some way towards what is asked, starting and stopping gently though it was asked all at once. */
function answer(was: Eased | undefined, to: number, dt: number): Eased {
  if (!was) return { on: to, at: to }
  const k = 1 - Math.exp(-ANSWER * dt)
  was.on += (to - was.on) * k
  was.at += (was.on - was.at) * k
  return was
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
  return drain(mountainGoatSteps(ctx))
}

/** `createMountainGoats`, a piece at a time (#866). Closed early, it takes back the goats it had made. */
export function mountainGoatSteps(ctx: WorldFaunaContext): Generator<SliceStep, MountainGoatsHandle> {
  return orTakenBack(made => buildMountainGoats(made, ctx))
}

function* buildMountainGoats(made: { drop: () => void }, ctx: WorldFaunaContext): Generator<SliceStep, MountainGoatsHandle> {
  const { game } = ctx, { scene, camera } = game, { size } = ctx.data
  const land: Ground = (x, z) => ctx.sampler.heightAt(x, z)
  /** The ground as a mouth finds it. While a shield is being fitted that is level, wherever in the world the body is. */
  let level: number | undefined
  let tread: Ground | undefined
  const grass: Ground = (x, z) => level ?? (tread ? tread(x - offX, z - offZ) : land(x, z))
  const dx = (from: number, to: number) => wrapDelta(from, to, size)
  const apart = (ax: number, az: number, bx: number, bz: number) => Math.hypot(dx(ax, bx), dx(az, bz))
  const mobile = resolvedQualityProfile() === 'mobile', seed = worldSeed.value

  const tuning: GoatTuning = { bands: goatBands.value, scurry: goatScurry.value, linger: goatLinger.value, pace: goatPace.value }
  // A cliff circuit belongs to one band. Another ledge needs a whole new route.
  function homesFor(laid: GoatBands) {
    const homes = laid.homes.map((home, i) => rankedHome(ctx, [i], () => [[home.x, home.z, home.radius]]))
    function here(): GoatBands {
      const indices = homes.flatMap(row => row.here === undefined ? [] : [row.here])
      if (indices.length === homes.length) return laid
      return {
        homes: indices.map(i => laid.homes[i]), sight: indices.map(i => laid.sight[i]),
        plan: { groups: indices.map(i => laid.plan.groups[i]) },
      }
    }
    return { homes, here, groups: laid.plan.groups, slot: (g: number) => laid.homes.indexOf(bands.homes[g]) }
  }
  let places = homesFor((yield* laidHomes(ctx, goatHome(tuning)))!)
  let bands: GoatBands = places.here()
  yield
  /** The band the bodies stand in for, and the image of the world it is seen in. */
  let band = -1, offX = 0, offZ = 0

  const top = joint(scene, 'Mountain goats')
  top.visible = false
  freezeMatrix(top)
  const palette = materials(mobile, true), batch = new FaunaBatch()
  const shade = shadeGeometry()
  const shadeMaterial = footShade(mobile)
  const flock: Goat[] = []
  const sites = new Map<CreatureGroup, SaltVisit>()
  // A player can join while a ledge is dug away, then see it restored. Prepare
  // the seam against the same original surface as the circuit in laidHomes.
  function laySeams(groups: CreatureGroup[], target = sites) {
    const made = asItWasMade(ctx)
    return saltPlaces(made === ctx ? ctx : {
      ...made, unbuilt: undefined, liquidHeightAt: made.stillWater ?? made.liquidHeightAt,
    }, groups, target)
  }
  const standalone = !('worldInView' in game)
  let background: LateJob | undefined
  const ready = new Map<CreatureGroup, SaltVisit>()
  const prepareSeam = (x: number, z: number): void => drain(seamSteps(x, z))
  function* seamSteps(x: number, z: number): Generator<SliceStep, void> {
    if (background || standalone) return
    // Each viewpoint can see one band. The final vehicle and the warm-up
    // camera can be on different shelves after a resume or a meet link.
    // Out of a ring it is every band in sight from there, or from where a driver let go early may have got to.
    const covered = new Set<CreatureGroup>()
    const range = (mobile ? 130 : 220) * faunaRange.value
    const exit = comingOut()
    function include(px: number, pz: number) {
      if (exit) {
        for (const [g, home] of bands.homes.entries()) {
          if (apart(px, pz, home.x, home.z) < Math.min(range, bands.sight[g]) + home.radius + EXIT_ROOM) covered.add(bands.plan.groups[g])
        }
        return
      }
      let closest = -1, best = Infinity
      for (const [g, home] of bands.homes.entries()) {
        const d = apart(px, pz, home.x, home.z)
        if (d < best && d < Math.min(range, bands.sight[g]) + home.radius) { closest = g; best = d }
      }
      if (closest >= 0) covered.add(bands.plan.groups[closest])
    }
    include(x, z)
    const eye = camera.position
    if (!exit) {
      if (eye.x || eye.y || eye.z) include(eye.x, eye.z)
      for (const { p } of game.pendingResumes?.() ?? []) include(p[0], p[2])
    }
    if (covered.size) {
      yield* bodies.steps()
      yield* laySeams([...covered])
    }
    const others = places.groups.filter(group => !covered.has(group))
    background = new LateJob((function* () {
      for (const group of others) {
        // A partly searched site is never offered to the renderer.
        const found = new Map<CreatureGroup, SaltVisit>()
        yield* laySeams([group], found)
        const site = found.get(group)
        if (site) ready.set(group, site)
        yield
      }
    })())
  }
  const stone = mineralMesh()
  top.add(stone)
  let seated: SaltVisit | undefined
  made.drop = () => {
    top.removeFromParent()
    batch.dispose()
    top.traverse(node => { if (node instanceof THREE.Mesh) { unregisterAcrossWater(node); node.geometry.dispose() } })
    stone.material.dispose()
    shade.dispose(); palette.dispose(); shadeMaterial.dispose()
    top.clear()
  }
  // Compile the two coat materials and ground shade while the family is still being sculpted.
  // The route, link and minimap need only the plan. Never draw a half-built band.
  batch.standIn(top, palette.fur, palette.polished, !mobile, 32, land)
  const contactSample = mobile ? undefined : new THREE.Mesh(shade, shadeMaterial)
  const bodies = new LateJob((function* (): Generator<SliceStep, void> {
    // Built even in a world whose hills hold no band yet: a setting may ask for one in play, and
    // nothing may be sculpted or compiled then.
    for (const [i, spec] of GOAT_MEMBERS.entries()) {
      const [name, kind, salt] = GOATS[i], { species, scale } = spec
      const member: CreatureMember = bands.plan.groups[0]?.members[i] ?? { spec, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: salt }
      const root = joint(top, name)
      root.position.set(member.x, land(member.x, member.z), member.z)
      root.scale.setScalar(scale)
      const { rig, animate } = yield* sculptGoat({ mobile, palette, batch, random: randomStream(seed ^ salt) }, root, kind, species.legs, trunkHeight(member), grass)
      const hooves = mobile ? [] : species.legs.map(() => {
        const contact = new THREE.Mesh(shade, shadeMaterial)
        contact.name = 'Hoof shade'
        contact.scale.set(.14 * scale, 1, .1 * scale)
        contact.visible = false
        top.add(contact)
        registerAcrossWater(contact, 'above')
        return contact
      })
      flock.push({
        member, root, rig, animate, hooves, pose: root.userData.stance = newCreaturePose(species.legs.length),
        phase: (i * 9.7 + (seed >>> 0) % 36) % 36, ride: newFieldLift(), lastPulse: 0,
        shieldState: createCreatureShieldState(),
        // Fitted to the sculpt below.
        shield: { offsetX: 0, offsetY: .6 * scale, rx: .9 * scale, ry: .7 * scale, rz: .5 * scale, radius: .8 * scale },
      })
      yield
    }
    yield* batch.buildSteps(top, palette.fur, palette.polished, !mobile, land)
    markStaticCurveTree(top)
    yield

    if (standalone) yield* laySeams(places.groups)
    yield* buggyDeckSteps()
    yield

    // Fit each one's field to its whole posed outline, standing square at the origin: where its band is does not matter here.
    const still: DeerLook = { feed: 0, alert: 0, turn: 0, rest: 0, pace: 0, stride: 0, play: 0 }
    for (const goat of flock) {
      const at = goat.root.position.clone(), member = { ...goat.member, legs: [], x: 0, z: 0, hx: 1, hz: 0 }
      creaturePose({ groups: [{ id: 0, stops: [], cycle: 60, phase: 0, members: [member] }] }, 0, 0, 0, FLAT, goat.pose)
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
      yield
    }
  })())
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
    yield stone
    if (contactSample) yield contactSample
    if (shieldPool[0]) { shieldPool[0].prepareForWarm(camera); shieldWarmPending = true; yield shieldPool[0].mesh }
  }
  const warmUp = {
    precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes,
    async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>) {
      await bodies.covered(yieldFrame, 'Building mountain goats')
      update(last)
    },
    dispose() {},
  }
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
  /** The vehicles as a goat's field reckons with them. */
  let comers: Comer[] = []

  const shieldActor: ShieldActor = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false }
  const placeShield = ({ pose, shield }: Goat) => {
    shieldActor.x = pose.x + shield.offsetX * Math.cos(pose.yaw)
    shieldActor.y = pose.y + shield.offsetY
    shieldActor.z = pose.z - shield.offsetX * Math.sin(pose.yaw)
    shieldActor.radius = shield.radius
  }
  const speedOf = (id: number) => calm.get(id)?.speed ?? 0
  /** Its field shows as it takes it up, from below. It never moves a vehicle. */
  const syncShield = (goat: Goat, dt: number, now: number, cheap: boolean) => {
    if (!(faunaShield.value > 0)) { hideShield(goat); return }
    const { ride: { lift, to }, shieldState } = goat, held = to > 1
    if (held && !goat.held) {
      Object.assign(shieldState, { activeUntil: now + SHOWS, impactTime: now, impactX: 0, impactY: -1, impactZ: 0, impactStrength: .8, pulseSeq: shieldState.pulseSeq + 1, pulseSound: true })
    }
    goat.held = held || (goat.held && lift > 0)
    const pulsed = shieldState.pulseSeq > goat.lastPulse
    if (!pulsed && !goat.shieldVisual) return
    goat.lastPulse = shieldState.pulseSeq
    placeShield(goat)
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
    goat.trip = goat.pending = goat.localVisit = undefined
    goat.visitor = goat.settled = goat.aside = goat.tripEnd = undefined
  }
  /** Forget what a goat was doing: its body is about to be another band's. */
  const release = (goat: Goat) => {
    forgetTrips(goat)
    goat.quietSince = goat.visit = goat.feed = goat.alert = undefined
    goat.taking = undefined
    goat.ride = newFieldLift()
    goat.held = false
    goat.lastPulse = 0
    goat.shieldState = createCreatureShieldState()
    hideShield(goat)
  }
  const hide = () => {
    if (!top.visible) return
    top.visible = false
    for (const goat of flock) { goat.root.visible = false; goat.quietSince = undefined; hideShield(goat) }
  }
  /** Give the bodies to the band nearest the eye, if one is near enough to see. */
  function gather(eye: THREE.Vector3, range: number, frozen: boolean): boolean {
    if (!frozen && (tuning.bands !== goatBands.value || tuning.scurry !== goatScurry.value || tuning.linger !== goatLinger.value || tuning.pace !== goatPace.value)) {
      tuning.bands = goatBands.value; tuning.scurry = goatScurry.value; tuning.linger = goatLinger.value; tuning.pace = goatPace.value
      places = homesFor(drain(laidHomes(ctx, goatHome(tuning)))!)
      bands = places.here()
      sites.clear()
      ready.clear()
      background?.drop()
      background = undefined
      if (standalone) drain(laySeams(places.groups))
      band = -1
    }
    let returned = false
    for (const place of places.homes) if (place.arrive()) returned = true
    if (returned) syncBands()
    let nearest = -1, best = Infinity
    for (let g = 0; g < bands.homes.length; g++) {
      // Near enough and they make way whether this screen draws them or not: another player's may.
      const home = bands.homes[g], d = apart(eye.x, eye.z, home.x, home.z), most = Math.max(GOAT_ASIDE_FAR, Math.min(bands.sight[g], range)) + home.radius
      if (d < best && d < most) { best = d; nearest = g }
    }
    if (nearest < 0) { hide(); return false }
    if (nearest !== band) {
      band = nearest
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
    if (!bodies.done) {
      if (game.worldInView) void bodies.sliced()
      return
    }
    const eye = ctx.game.camera.position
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
    const gathered = gather(eye, range, frozen)
    if (!standalone && !frozen && game.worldInView && !game.isPreEntry?.()) {
      // Behind a crossing's picture the terrain asks, for the exit: this eye may still be in the other world.
      if (!background && !comingOut()) prepareSeam(eye.x, eye.z)
      if (background && !background.done && game.landingSettled !== false) {
        void background.queued(1, () => !disposed && game.worldInView && game.landingSettled !== false)
      }
      for (const [group, site] of ready) {
        // A fast flight can overtake the job. Keep the family on its ordinary
        // circuit until neither the rib nor the worn ground could pop into view.
        if (apart(eye.x, eye.z, site.x, site.z) <= Math.max(range, 210)) continue
        sites.set(group, site)
        ready.delete(group)
      }
    }
    if (!gathered) return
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
    const were = comers
    comers = worldVehicles().map(v => comerOf(v, were.find(({ id }) => id === v.id), dt))

    const { plan } = bands, group = plan.groups[band], key = CREATURE_PLANS.alpineGoats
    const site = sites.get(group)
    if (seated !== site) {
      seated = site
      site?.rock.seat(stone)
    }
    stone.visible = !!site && apart(eye.x, eye.z, site.x, site.z) < Math.min(range, bands.sight[band])
    if (site) stone.position.set(site.x + offX, site.rock.y, site.z + offZ)
    const at = site ? saltTime(group, site, shown) : 0
    const blocked = site && blockedSalt(site, vehicles, size)
    let planning = false
    for (const [index, goat] of flock.entries()) {
      const { member, root, pose, phase, ride, trip: was } = goat, unseen = index >= goatsDrawn.value
      creaturePose(plan, band, index, shown, land, pose)
      // A visit begun offline cannot outrank the welcome, even if its start is later.
      const recalled = !frozen && agreeing && was && was === goat.localVisit
      if (recalled) { goat.trip = goat.pending = goat.localVisit = undefined; goat.visitor = undefined }
      if (!frozen) followCreatureTrip(plan, key, band, index, shown, goat)
      if (recalled && !goat.trip && shown >= was.start && shown < was.end) {
        // Finish the step under way and walk back without waiting. Keep the existing return
        // when already there, or if the shelf is too narrow to turn around sooner.
        const remaining = asideUntil(was) - shown
        const back = remaining > was.hold ? planHold(plan, key, band, index, shown, shown, 0, was) : undefined
        const trip = back ?? was, skip = back ? back.hold : Math.max(0, Math.min(remaining, was.hold))
        trip.hold -= skip; trip.end -= skip; trip.gaze = false
        goat.trip = trip
      }
      // Word of one that has begun already: with somebody's line stalled it comes seconds late, and the goat has gone on meanwhile.
      if (goat.trip && goat.trip !== was && (recalled || shown > goat.trip.start) && !Number.isNaN(ride.px)) {
        if (!was || visitPose(group, was, shown, land, soon) < 0) creaturePose(plan, band, index, shown, land, soon)
        visitPose(group, goat.trip, shown, land, pose)
        if (apart(soon.x, soon.z, pose.x, pose.z) > .02) stayPut(ride, soon, pose, dx)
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
        if (!frozen && shown >= goat.trip.end) { goat.tripEnd = goat.trip.end; goat.trip = goat.localVisit = undefined }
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
          const start = Math.ceil(shown * 2) / 2 + (agreeing ? CREATURE_EVENT_LEAD : 0)
          const time = agreeing ? creatureStanding(plan, band, index, start, standing) - 3 : spare
          const trip = time > 0 ? planKidVisit(group, standing, start, gx, gz, time) : undefined
          const planned = trip && agreeing ? sendChosenTrip(agreeing, key, band, CREATURE_VISIT, guest.id, trip) : trip
          if (!agreeing) {
            goat.localVisit = goat.trip = planned
            goat.visitor = guest.id
          }
          goat.settled = planned ? shown + spare : shown + 4
        }
      }
      // It sets off nowhere with a vehicle near: it stands and grazes until that has gone (makeWay.ts).
      // It thinks about it a few times a second, not every frame.
      if (!frozen && !planning && !goat.pending && !(goat.trip && shown < goat.trip.start) && shown > (goat.aside ?? 0)) {
        goat.aside = shown + .2
        for (const person of vehicles) {
          if (!Number.isFinite(person.x + person.y + person.z) || (agreeing && !agreeing.speaksFor(person.id))) continue
          // One on the road below, or in the air, is not coming this way.
          const px = dx(person.x, pose.x), pz = dx(person.z, pose.z), away = Math.hypot(px, pz)
          if (away > GOAT_ASIDE_FAR || Math.abs(person.y - pose.y) > 2.5 + .6 * away) continue
          // What the vehicle's body says it is doing, where there is one to ask.
          const going = calm.get(person.id)
          passing.x = pose.x - px; passing.z = pose.z - pz
          passing.vx = person.vx ?? going?.vx ?? 0; passing.vz = person.vz ?? going?.vz ?? 0
          const gone = heedVehicle(group, index, goat.trip, shown, passing, goatHeed.value)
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
      // A recorded visit or wait owns the animal. Its slot stays empty, even if it
      // returns early. A car on the rib can also cancel the excursion in mid-step.
      const walk = site?.walks[index]
      const free = frozen ? goat.taking : !blocked && !goat.trip && !goat.pending
        && (goat.tripEnd ?? -Infinity) <= shown - at + (walk?.start ?? 0)
      const salt = site && walk && free ? saltPose(member, walk, at, site.rock.height, pose) : undefined
      if (site && walk && !frozen && goat.taking !== undefined && goat.taking !== !!salt && dt < .6) {
        // Keep the same handover used for a room message that reached us late.
        if (goat.taking && saltPose(member, walk, at, site.rock.height, soon)) stayPut(ride, soon, pose, dx)
        else if (salt && at > walk.start + dt * 2) {
          creaturePose(plan, band, index, shown, land, soon)
          stayPut(ride, soon, pose, dx)
        }
      }
      goat.taking = !!salt
      // One that a vehicle is about to drive over is lifted out of its way, and set down where it stood.
      const { species, scale } = member.spec
      const later = (t: number) => {
        if (!goat.trip || visitPose(group, goat.trip, shown + t, FLAT, soon) < 0) creaturePose(plan, band, index, shown + t, FLAT, soon)
        if (site && walk && free) saltPose(member, walk, at + t, FLAT, soon)
        return soon
      }
      // Only asked when a parked vehicle would cover the trunk. Reserve
      // earlier landings in band order, so a late joiner makes the same choice.
      const neighbours = () => flock.flatMap((other, j) => {
        if (j === index) return []
        if (!other.trip || visitPose(group, other.trip, shown, FLAT, soon) < 0) creaturePose(plan, band, j, shown, FLAT, soon)
        const x = dx(pose.x, soon.x), z = dx(pose.z, soon.z)
        const radius = other.member.spec.species.radius * other.member.spec.scale
        const step = j < index ? other.ride.roof?.aside : undefined
        return step ? [{ x: x + step.x / 2, z: z + step.z / 2, radius: radius + Math.hypot(step.x, step.z) / 2 }] : [{ x, z, radius }]
      })
      const up = stepFieldLift(ride, pose, scale, goatAhead.value, comers, dt, dx, land, later, neighbours)
      if (up) applyFieldLift(ride, member, land, pose, shown % 3600 + phase)

      const distance = apart(eye.x, eye.z, pose.x, pose.z) ** 2 + (eye.y - pose.y) ** 2
      root.visible = distance < Math.min(bands.sight[band], range) ** 2 && !unseen
      root.userData.level = distance > mid ** 2 ? 2 : distance > near ** 2 ? 1 : 0
      if (!root.visible) {
        if (!frozen) goat.quietSince = undefined
        for (const patch of goat.hooves) patch.visible = false
        hideShield(goat)
        continue
      }
      if (!paused) syncShield(goat, dt, now, mobile || distance > 55 * 55)
      // The tread below a parked roof belongs to the hillside, not to the soles on the roof.
      tread = salt ? site?.rock.height : undefined
      goat.rig.tread = ride.planted > 0 ? FLAT : grass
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
      // Whoever it is lifted over it looks at as they come, then down at them under its hooves, and after them as they go.
      const over = ride.id === undefined ? undefined : vehicles.find(({ id }) => id === ride.id), hang = hangs(ride.lift)
      let below = 0
      if (over) {
        lookX = over.x; lookZ = over.z
        below = THREE.MathUtils.clamp(Math.atan2(pose.y + scale - over.y, apart(pose.x, pose.z, lookX, lookZ)) / (Math.PI / 2), 0, 1) * hang
        curiosity = Math.max(curiosity, .9 * (1 - below))
      }
      const direction = Math.atan2(-dx(pose.z, lookZ), dx(pose.x, lookX)) - pose.yaw, scan = .55 * Math.sin(shown * .37 + phase)
      const down = over ? .62 * below : Math.max(pose.graze, pose.drink)
      goat.feed = answer(goat.feed, down, dt)
      goat.alert = answer(goat.alert, Math.max(.75 * pose.look, curiosity), dt)
      goat.gaze = followGaze(goat.gaze, curiosity > .02 || over ? direction : scan, .64, dt)
      const hold = salt && !up ? salt.hold : 0
      const feed = goat.feed.at * (1 - hold) + (salt?.feed ?? 0) * hold
      const gaze = hold ? { ...goat.gaze } : goat.gaze
      if (hold && site && walk) {
        // While the billy takes his turn, the kid follows his nose, then tries the lower lip.
        const male = site.walks[3].at
        const watch = index === CURIOUS && at < walk.down
          ? 1 - THREE.MathUtils.smoothstep(at, walk.down - .65, walk.down) : 0
        const angle = Math.atan2(pose.hz * (male.x - pose.x) - pose.hx * (male.z - pose.z),
          pose.hx * (male.x - pose.x) + pose.hz * (male.z - pose.z))
        const toward = watch * THREE.MathUtils.clamp(angle, -.64, .64)
        for (const key of ['eyes', 'head', 'neck', 'chest'] as const) gaze[key] += hold * (toward - gaze[key])
      }
      goat.animate(shown % 3600 + phase, {
        feed, alert: goat.alert.at * (1 - hold), turn: gaze.head, gaze, rest: pose.rest,
        pace: (1 - hang) * Math.min(1, pose.speed / (species.walk.speed * scale)), stride: pose.stride, play,
        gait: hang < .5 ? pose.gait : undefined, since: pose.since, until: pose.until,
      }, hold ? salt?.lick : undefined)
      applyCreatureLegs(goat.rig, member, pose)
      tread = undefined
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

  const scratch = newCreaturePose(4)
  const clock = () => Number.isFinite(shown) ? shown : dayNow()
  /** Where a goat is: as drawn, or where its round has it. */
  const placeOf = (g: number, i: number, ground: Ground) => {
    if (top.visible && g === band && (ground === FLAT || flock[i].root.visible)) return flock[i].pose
    creaturePose(bands.plan, g, i, clock(), ground, scratch)
    return scratch
  }
  // One mark on the minimap for each band, where its nanny is.
  const mark: WildlifeMark = { x: 0, z: 0, heading: 0, kind: 'goat', groupId: 0 }
  const unregisterMarks = registerWildlifeMarkSource(emit => {
    for (let g = 0; g < bands.homes.length; g++) {
      const p = placeOf(g, 0, FLAT)
      mark.x = p.x; mark.z = p.z; mark.heading = p.yaw; mark.groupId = places.slot(g)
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
        visit(p.x, p.y, p.z, goat?.shield.radius ?? GOAT_MEMBERS[i].species.radius * GOAT_MEMBERS[i].scale, BUFFER, `alpine-goats:${places.slot(g)}`, 'mountain goats', !(top.visible && g === band && goat.trip), VISIT_FAR)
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
      const carved = [...goatLedgesOf(ctx.data), ...highLedgesOf(ctx.data)], onOne = bands.homes.map(home => carved.some(at => at.x === home.x && at.z === home.z))
      const all = bands.homes.map((_, g) => g), order = [...all.filter(g => onOne[g]), ...all.filter(g => !onOne[g])], grown = GOAT_MEMBERS.map((_, i) => i).filter(i => i !== CURIOUS)
      met = { bands, order, names: order.flatMap((_, k) => grown.map(i => `goat:${k * GOATS_PER_BAND + i}`)).slice(1) }
    }
    const g = met.order[Math.floor(which / GOATS_PER_BAND)], at = g === undefined ? undefined : planWhereabouts(bands.plan, g, which % GOATS_PER_BAND, t, land)
    return at && {
      ...at, company: 1, lives: bands.homes[g], instead: which ? undefined : met.names,
      about: () => ({ home: at.x, way: goatCircuit(bands.plan.groups[g]), wayRoom: MEET_HERD }),
    }
  }

  function syncBands() {
    const current = bands.homes[band]
    bands = places.here()
    band = current ? bands.homes.indexOf(current) : -1
    if (band < 0) { hide(); if (bodies.done) batch.sync() }
  }
  const stays: NonNullable<CastMember['stays']> = (after, _spared, untouched) => {
    ctx = { ...after, arrival: undefined }
    let left = false
    for (const place of places.homes) if (place.check(ctx, untouched)) left = true
    if (left) syncBands()
    return true
  }
  function reseat(after: WorldFaunaContext) { stays(after, () => false, () => false) }
  function dispose() {
    if (disposed) return
    disposed = true
    background?.drop()
    bodies.drop()
    unregisterMarks(); unregisterWildlife(); unhear()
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
    shade.dispose()
    top.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose() })
    stone.material.dispose()
    palette.dispose(); shadeMaterial.dispose()
    top.clear()
  }

  made.drop = dispose
  // Standalone drawings and simulations have no game entry to run the covered job.
  if (!warming || !('worldInView' in game)) yield* bodies.steps()
  update(0)
  return {
    update, dispose, stays, reseat, bands: () => bands, mineral: group => sites.get(group), seams: sites, prepareSeam, seamSteps, whereabouts,
    *grounds() { for (const home of places.homes) yield* home.grounds() },
    round: () => places.homes.map(home => home.reserved),
  }
}

/** Wherever Alpine's valley animals live, its goats live above them. */
export const MOUNTAIN_GOATS_CAST: CastFamily = {
  id: 'alpine-goats',
  matches: data => ALPINE_FAUNA_RECIPE.matches(data),
  create: mountainGoatSteps,
}
