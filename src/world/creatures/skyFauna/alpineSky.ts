/**
 * The Alpine sky (issue #863): a golden eagle pair, a red-tailed hawk, a peregrine and three ravens.
 *
 * Owner, 23 December 2026: "hawks, falcons, and eagles flying in the alpine skies", with "funny
 * personalities, clever movement patterns, delightful quirks", and for every animal "curiosity,
 * beauty, gentleness, absolutely no violence or threatening or malevolent energy".
 *
 * Where every bird is comes from `../flight`: a plan made once from the world's seed and terrain,
 * and the room clock. This module only builds the birds, shows each at its place, and picks its
 * level of detail. Nothing here hunts, and nothing a player does is fed back into the plan.
 *
 *  - The eagles circle the thermals off the granite together, one a little below and behind the
 *    other, then cross the valley in a row of long swoops (the sky-dance) and sit side by side.
 *  - The hawk works low over the open ground and stops to hang motionless on the wind.
 *  - The peregrine climbs high and dives through empty air for the speed of it.
 *  - The ravens go about in a gang between seats, and roll over in the air for no reason.
 */
import * as THREE from 'three/webgpu'
import type { Game } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { drain, LateJob, orTakenBack, type SliceStep } from '../../../core/sliced'
import { faunaRange } from '../../../../shared/faunaParams'
import { worldLavaAltitude, worldSeed } from '../../../../shared/params'
import { nearestImage, wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { markStaticCurveTree } from '../../curve'
import { dayNow } from '../../sky/dayCycle'
import { freezeMatrix } from '../../staticMatrix'
import type { TerrainData } from '../../terrain/generate'
import { faunaGround } from '../../terrain/faunaGround'
import { sierraBasinFrame } from '../../terrain/glacialBasinFrame'
import { alpineRevision } from '../../terrain/settings'
import { hasAlpineFaunaHabitat, hasGlacialBasin, usesGlacialBasinPasses } from '../../terrain/worldTraits'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import type { CastFamily, CastMember } from '../cast'
import { memberOf, type Whereabouts } from '../meet'
import { planFlightSteps, type FlightPlan, type FlightSpec, type FlightWorld } from '../flight/plan'
import { flightPose, newFlightPose, type FlightPose } from '../flight/pose'
import { keepsake } from '../keepsakes'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, materials, randomStream, smooth } from '../worldFauna/sculpt'
import { multiLakeFaunaFrame } from '../worldFauna/species'
import type { WorldFaunaContext } from '../worldFauna'
import { roundThePieces, type Way } from '../ways'
import { alpineAirSteps } from './ridge'
import { RAPTOR_BONES } from './birds/raptor'
import { goldenEagle } from './birds/goldenEagle'
import { peregrine } from './birds/peregrine'
import { raven } from './birds/raven'
import { redTailedHawk } from './birds/redTailedHawk'
import type { BirdBuilder, BirdModel, BirdPose } from './birds/types'

/** Tallest Alpine canopy plus a margin: the clear air a bird keeps under it in cruise. */
export const ALPINE_CANOPY = 38
/** How tall a link takes an eagle for, metres: the body, sitting or on open wings. */
const EAGLE_TALL = .8
/** An eagle as she is drawn, metres, and how high over her a link's lens looks from, radians. */
const EAGLE_SIZE = { span: 2.7, length: 1.1 }, EAGLE_OVER = .73
/** How far from the lake the birds range, metres. */
export const ALPINE_SKY_RANGE = 460

interface Kind {
  name: string
  build: BirdBuilder
  spec: FlightSpec
  /** Wingbeats a second. */
  beat: number
  /** Drawn a little larger than life so a bird reads at soaring height. */
  scale: number
  dihedral: number
  /** Fraction of the way the bird turns its head toward a visitor. */
  interest: number
}

const EAGLE: FlightSpec = { style: 'eagle', speed: 14, climb: 1.5, glide: 13, circle: 46 }
const RAVEN: FlightSpec = { style: 'raven', speed: 11, climb: 1, glide: 8, circle: 24 }

/** The cast, in plan order. A follower comes straight after the bird it flies beside. */
export const ALPINE_SKY_CAST: readonly Kind[] = [
  { name: 'Golden eagle', build: goldenEagle, spec: EAGLE, beat: 2.2, scale: 1.3, dihedral: .1, interest: .49 },
  // Keep the original sight line to the ground under the opening wing.
  // The mate stands farther across the approach, clear of the first stroke.
  { name: 'Golden eagle mate', build: goldenEagle, spec: { ...EAGLE, follows: {
    side: 11, below: 4, behind: 2.6, seat: { ahead: .25, side: 1.1, yaw: 0 }, wingRoom: 2.25,
  } }, beat: 2.3, scale: 1.2, dihedral: .1, interest: .36 },
  { name: 'Red-tailed hawk', build: redTailedHawk, spec: { style: 'hawk', speed: 12, climb: 1.3, glide: 10, circle: 30 }, beat: 3.2, scale: 1.3, dihedral: .06, interest: .58 },
  { name: 'Peregrine', build: peregrine, spec: { style: 'falcon', speed: 17, climb: 1.8, glide: 9, circle: 34 }, beat: 4.6, scale: 1.35, dihedral: .02, interest: .42 },
  { name: 'Raven', build: raven, spec: RAVEN, beat: 3.4, scale: 1.25, dihedral: .04, interest: 1 },
  { name: 'Raven second', build: raven, spec: { ...RAVEN, follows: { side: 6, below: -2, behind: 1.7, seat: { ahead: 1.08, side: 1.2, yaw: .86 } } }, beat: 3.5, scale: 1.2, dihedral: .04, interest: .71 },
  { name: 'Raven third', build: raven, spec: { ...RAVEN, follows: { side: -7, below: 1.5, behind: 3.1, seat: { ahead: .91, side: -1.25, yaw: -.65 } } }, beat: 3.3, scale: 1.15, dihedral: .04, interest: .62 },
]

/** The plan for a world, for the family, tools and tests alike. */
export function planAlpineSky(world: FlightWorld, home: { x: number; z: number }, terrain: TerrainData): FlightPlan {
  return drain(planAlpineSkySteps(world, home, terrain))
}

export function* planAlpineSkySteps(world: FlightWorld, home: { x: number; z: number }, terrain: TerrainData): Generator<void, FlightPlan> {
  const area = { x: home.x, z: home.z, range: ALPINE_SKY_RANGE }
  const specs = ALPINE_SKY_CAST.map(kind => kind.spec)
  const air = yield* alpineAirSteps(world, area, terrain, specs)
  return yield* planFlightSteps(world, area, specs, air)
}

/** Turn where a bird is in its circuit into how its model holds itself. */
export function birdPoseFrom(flight: FlightPose, seconds: number, beat: number, dihedral: number, seed: number, out: BirdPose): BirdPose {
  const phase = (seconds + seed) * beat * Math.PI * 2
  const stroke = Math.sin(phase)
  out.spread = flight.spread
  out.flex = flight.flex
  out.tuck = flight.tuck
  out.flap = stroke * flight.flapping
  out.strokeSpeed = Math.cos(phase) * flight.flapping
  out.dihedral = dihedral * (1 - flight.flapping)
  out.tail = flight.tail
  // During a roll, steer by the tilt of the wings. The head and tail then
  // return to the same bank as the body finishes a full turn.
  const bank = flight.roll > Math.PI / 2 ? Math.asin(Math.sin(flight.roll)) : flight.roll
  out.tailTwist = Math.max(-.5, Math.min(.5, -bank * .35))
  out.tailPitch = flight.legs * (1 - flight.perched) * .5
  // On a perch it looks about, slowly and at its own times; in the air it looks where it is going.
  const idle = flight.perched
  out.headYaw = idle * (Math.sin(seconds * .31 + seed * 5) * .9 + Math.sin(seconds * .83 + seed * 11) * .35) + (1 - idle) * Math.max(-.5, Math.min(.5, bank * .4))
  out.headPitch = idle * Math.sin(seconds * .23 + seed * 3) * .2 - (1 - idle) * Math.max(-.6, Math.min(.6, flight.pitch * .7))
  out.legs = flight.legs
  out.grip = flight.perched
  out.level = flight.level
  out.crouch = 0
  const { launch, landing } = flight
  if (launch !== undefined && launch > -.65 && launch < 1.4) {
    // Lean, load the legs and raise the wings. The push ends during the
    // first downstroke. Keep that stroke high until the tips clear the rock.
    const lift = smooth(launch, -.65, -.2)
    const free = smooth(launch, .25, 1.4)
    out.crouch = lift * (1 - smooth(launch, -.16, 0))
    out.level += .56 * lift * (1 - free) * (1 - out.level)
    out.tail += .4 * out.spread * (1 - free)
    // Match the ordinary beat by easing the phase through the shorter arc.
    const first = Math.max(0, launch + .055) * beat * 2 * Math.PI
    const delta = (seconds + seed) * beat * 2 * Math.PI - Math.PI / 2 - first
    const swing = Math.cos(first + free * Math.atan2(Math.sin(delta), Math.cos(delta)))
    const power = .56 + .44 * free
    out.flap = (1 - power + power * swing) * (1 - free * (1 - flight.flapping)) * out.spread
    out.strokeSpeed *= free
    out.dihedral *= free
  } else if (landing !== undefined && landing > -.65 && landing < .65) {
    // Brake with raised wings, bend the legs on contact, then settle.
    const brake = smooth(landing, -.65, -.06) * (1 - smooth(landing, .12, .6))
    out.strokeSpeed *= 1 - brake
    out.flap += (.78 - out.flap) * brake
    out.level += .32 * (1 - out.level) * brake
    out.tail += .58 * (1 - out.tail) * brake
    out.crouch = .74 * smooth(landing, 0, .14) * (1 - smooth(landing, .14, .53))
  }
  out.stride = 0
  out.beak = 0
  return out
}

function newBirdPose(): BirdPose {
  return { spread: 0, flex: 0, tuck: 0, flap: 0, strokeSpeed: 0, dihedral: 0, tail: 0, tailTwist: 0, tailPitch: 0, headYaw: 0, headPitch: 0, legs: 1, grip: 1, level: 0, stride: 0, beak: 0 }
}

/** A visitor gets one glance per stop. Each bird waits its own fraction
 * of a second, even if the whole group noticed the visitor at once. */
export function perchedGlance(kind: Kind, index: number) {
  const first = kind.spec === RAVEN
  const notices = first ? 35 : 12
  const delay = first ? 0 : .28 * (index + 1)
  const duration = first ? 4.5 : 2.1
  let arrived: number | undefined
  function look(pose: BirdPose, t: number, distance: number, angle: number) {
    if (!pose.grip || distance >= notices) {
      arrived = undefined
      return
    }
    if (arrived === undefined || t < arrived) {
      if (pose.grip < 1) return
      arrived = t
    }
    const age = t - arrived - delay
    if (age <= 0 || age >= duration) return
    const s = Math.min(1, age / .6, (duration - age) / .8, (notices - distance) / (first ? 12 : 4))
    // Lose interest behind the shoulder, before the bearing wraps.
    const facing = Math.min(1, Math.max(0, Math.cos(angle) + .5))
    const weight = s * s * (3 - 2 * s) * kind.interest * facing * pose.grip
    pose.headYaw += (Math.atan2(Math.sin(angle), Math.cos(angle)) - pose.headYaw) * weight
  }
  return { notices, look }
}

/** The bones of each bird, for the shader they share. */
export const SKY_BONES = RAPTOR_BONES

interface Bird {
  glance: ReturnType<typeof perchedGlance>
  root: THREE.Group
  model: BirdModel
  kind: Kind
  flight: FlightPose
  seed: number
}

/** The tops the birds sit on, with room for a mate, and the open ground each is seen from (ridge.ts). */
function* seatsOf({ perches }: FlightPlan): Generator<Way> {
  for (const { x, z, watch } of perches) {
    yield { x, z, radius: 6 }
    if (watch) yield { x: x + watch.fx * 30, z: z + watch.fz * 30, radius: 3 }
  }
}

type Sky = CastMember & { plan: FlightPlan; birds: readonly Bird[] }

export function createAlpineSky(ctx: WorldFaunaContext): Sky {
  return drain(skySteps(ctx))
}

function skySteps(ctx: WorldFaunaContext) {
  return orTakenBack(made => build(made, ctx))
}

function* build(made: { drop: () => void }, ctx: WorldFaunaContext): Generator<SliceStep, Sky> {
  const game: Game = ctx.game
  const { scene, camera } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const seed = worldSeed.value
  const size = ctx.data.size
  const frame = usesGlacialBasinPasses(ctx.data) ? sierraBasinFrame(ctx.data) : multiLakeFaunaFrame(ctx.data, ctx.sampler)
  const home = frame.lake.centre
  const survey = ctx.stillWater && ctx.grassy ? ctx : faunaGround(ctx.sampler, worldLavaAltitude.value)
  const { plan, displaced } = yield* roundThePieces(ctx, world => planAlpineSkySteps({
    seed, canopy: ALPINE_CANOPY,
    ground: (x, z) => ctx.sampler.heightAt(x, z),
    water: survey.stillWater,
    clear: world.clear,
    bare: world.bare,
    grassy: survey.grassy,
  }, home, ctx.data), seatsOf)
  yield

  const group = joint(scene, 'Alpine sky')
  group.visible = false
  freezeMatrix(group)
  const palette = keepsake('coat', () => materials(mobile))
  const batch = new FaunaBatch()
  const birds: Bird[] = []
  made.drop = () => {
    batch.dispose()
    palette.dispose()
    group.removeFromParent()
  }
  const ground = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  // Birds are in the open sky: no shadow pass for them on any profile. One that sits has its shade on the rock.
  batch.standIn(group, palette.fur, palette.polished, false, SKY_BONES, ground)
  markStaticCurveTree(group)
  // Sculpted while the entry's shaders compile (#1113), a bird at a time.
  const shapes = ALPINE_SKY_CAST.map((kind, i) => `${kind.name} ${i}`)
  const bodies = new LateJob((function* (): Generator<SliceStep, void> {
    const flock: Bird[] = []
    for (const [i, kind] of ALPINE_SKY_CAST.entries()) {
      yield
      const root = joint(group, kind.name)
      root.visible = false // until `update` has given it its place
      root.rotation.order = 'YZX'
      root.scale.setScalar(kind.scale)
      const model = batch.alike(shapes[i], () => kind.build({ mobile, palette, batch, random: randomStream(seed ^ (0x5c1 + i * 977)) }, root))
      model.pose(newBirdPose(), 0) // sitting: the shade under it is cut to this shape
      flock.push({ root, model, kind, glance: perchedGlance(kind, i), flight: newFlightPose(), seed: ((seed ^ (i * 2654435761)) >>> 0) % 997 / 997 })
    }
    yield
    yield* batch.buildSteps(group, palette.fur, palette.polished, false, ground)
    markStaticCurveTree(group)
    birds.push(...flock)
  })())
  // Made again after a brush stroke (#542), they wear the shapes they had, and nobody sees them go and come.
  const worn = batch.expect(shapes)

  const warmMeshes = function* (): Iterable<THREE.Mesh> { yield* batch.warmMeshes(camera) }
  const warmUp = {
    precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes,
    async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>) {
      await bodies.covered(yieldFrame, 'Building mountain birds')
      // Pose them as they were last, so that one by the arrival is drawn and uploaded under the cover too.
      update(last)
    },
    dispose() {},
  }
  const warming = typeof game.add === 'function'
  if (warming) game.add(warmUp, 'Sky life warm-up')
  // Nobody else will open a cover for them.
  if (!warming || worn) yield* bodies.steps()

  // One registry id per species, so a pair or a flock shares a Field guide page (#885) and a
  // later family's eagle cannot collide with this one: 'Raven third' is 'alpine-raven'.
  const speciesId = (name: string) =>
    'alpine-' + name.replace(/ (mate|second|third)$/, '').toLowerCase().replace(/[^a-z]+/g, '-')
  const unregisterWildlife = registerWildlifeSource(visit => {
    if (!group.visible) return
    // Search may ask before they have bodies. They are where their plan has them, about a metre each way.
    if (!bodies.done) for (const [i, kind] of ALPINE_SKY_CAST.entries()) {
      const { x, y, z } = flightPose(plan.paths[i], dayNow(), asked)
      visit(x + group.position.x, y, z + group.position.z, 1, undefined, speciesId(kind.name), kind.name, true, 0)
    }
    for (const bird of birds) {
      visit(bird.root.position.x + group.position.x, bird.root.position.y, bird.root.position.z + group.position.z,
        bird.model.span * bird.kind.scale * .5, undefined, speciesId(bird.kind.name), bird.kind.name, true, bird.glance.notices)
    }
  })

  const pose = newBirdPose(), asked = newFlightPose()
  const eye = new THREE.Vector3()
  let shown = Number.NaN, last = 0, disposed = false

  function update(seconds: number): void {
    if (disposed) return
    camera.getWorldPosition(eye)
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const initialized = Number.isFinite(shown)
    const rawDt = seconds - last
    // Paused, or an Ultra Shot redrawing a still frame: nothing moves (#796).
    const frozen = initialized && (Boolean(game.isPaused) || !(rawDt > 0))
    const dt = frozen ? 0 : rawDt
    if (!frozen) {
      last = seconds
      const room = dayNow()
      if (!initialized || !(Math.abs(room - shown) < 20) || !(dt > 0 && dt < .6)) shown = room
      else shown += dt * (1 + Math.max(-.5, Math.min(.5, (room - shown - dt) * .5)))
    }
    // Play that opened without them, after an entry that ran out of time.
    if (!bodies.done && game.worldInView) void bodies.sliced()
    const reach = faunaRange.value
    group.visible = reach > 0
    if (!group.visible) return
    // The world wraps: draw the birds in the copy of it nearest the eye.
    if (size > 0 && Number.isFinite(size)) {
      const ox = nearestImage(home.x, eye.x, size) - home.x, oz = nearestImage(home.z, eye.z, size) - home.z
      if (ox !== group.position.x || oz !== group.position.z) {
        group.position.set(ox, 0, oz)
        group.updateMatrix()
        group.updateMatrixWorld(true)
      }
    }
    const far = 1400 * reach
    for (let i = 0; i < birds.length; i++) {
      const bird = birds[i]
      const f = flightPose(plan.paths[i], shown, bird.flight)
      const d = Math.hypot(f.x + group.position.x - eye.x, f.y - eye.y, f.z + group.position.z - eye.z)
      bird.root.visible = d < far
      bird.root.position.set(f.x, f.y, f.z)
      // Sitting, the feet are on the perch point; flying, the body is on the path.
      if (f.perched > 0) bird.root.position.y -= bird.model.perch.y * bird.kind.scale * f.perched
      birdPoseFrom(f, shown, bird.kind.beat, bird.kind.dihedral, bird.seed, pose)
      const angle = f.perched && d < bird.glance.notices
        ? f.yaw + Math.atan2(eye.z - group.position.z - f.z, eye.x - group.position.x - f.x) : 0
      bird.glance.look(pose, shown, d, angle)
      if (!bird.root.visible) continue
      bird.root.rotation.set(f.roll, f.yaw, f.pitch * f.level)
      bird.root.userData.level = d < 16 ? 0 : d < 110 ? 1 : 2
      bird.model.pose(pose, shown)
    }
    batch.sync()
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    bodies.drop()
    unregisterWildlife()
    if (warming) game.remove(warmUp)
    batch.dispose()
    palette.dispose()
    group.removeFromParent()
  }

  /** The eagles, for a link (`golden-eagle`, and `golden-eagle:1` the mate): by their plan, high over the valley or on their crag. */
  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    const which = memberOf(animal, 'golden-eagle')
    if (which === undefined || which > 1 || disposed || !Number.isFinite(t)) return undefined
    const place = (i: number) => {
      const f = flightPose(plan.paths[i], t, newFlightPose()), { perched } = f, hx = Math.cos(f.yaw), hz = -Math.sin(f.yaw)
      // On the crag its feet are at the place, and in the air the middle of it is.
      return { x: size > 0 ? wrapCoord(f.x, size) : f.x, y: f.y - EAGLE_TALL / 2 * (1 - f.perched), z: size > 0 ? wrapCoord(f.z, size) : f.z, hx, hz, perched }
    }
    const { perched, ...at } = place(which), { perched: _, ...mate } = place(1 - which), crag = plan.paths[0].perches[0] ?? home
    if (!Number.isFinite(at.x + at.y + at.z)) return undefined
    // From the side away from the mate, who is then beyond it in the picture and never before it.
    const dx = size > 0 ? wrapDelta(at.x, mate.x, size) : mate.x - at.x, dz = size > 0 ? wrapDelta(at.z, mate.z, size) : mate.z - at.z, side = dx * at.hz - dz * at.hx > 0 ? -1 : 1
    // Her wings, 2.7 m across, take a fifth of a wide screen at 4.6 m and over a third of a phone's at 8.6 m; sitting, she is a third of
    // that and the phone's lens is nearer. From well over her, so that the mountains are behind her: level with her there is only cloud,
    // since she flies over every summit and the land bends away under her.
    const from = (aspect: number) => aspect > 1 ? perched ? 4 : 4.6 : perched ? 5.2 : 8.6, { span, length } = EAGLE_SIZE
    return {
      ...at, tall: EAGLE_TALL, long: length, ...(perched ? {} : { span }), herd: [mate],
      film: { back: aspect => from(aspect) * Math.cos(EAGLE_OVER), sides: [.45, .7, .25, 1.15, -.45, -.7, -1.15].map(a => a * side), up: aspect => from(aspect) * Math.sin(EAGLE_OVER), shore: { x: crag.x, z: crag.z } },
      ...(Number.isFinite(shown) ? { drawnAt: shown } : {}),
      about: () => ({ home: at.x, hour: 11, way: [] }),
    }
  }

  made.drop = dispose
  update(0)
  return { update, dispose, whereabouts, plan, birds, displaced, ways: () => seatsOf(plan), round: () => plan }
}

/** The Alpine sky lives wherever the Alpine valley animals do. */
export const ALPINE_SKY_FAMILY: CastFamily = {
  id: 'alpine-sky',
  matches: data => hasAlpineFaunaHabitat(data) || (hasGlacialBasin(data) && alpineRevision(data.settings) >= 2),
  create: skySteps,
}
