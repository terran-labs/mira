/**
 * The Alpine sky (issue #863): a golden eagle pair, a red-tailed hawk, a peregrine and three ravens.
 *
 * Owner, 23 December 2026: "hawks, falcons, and eagles flying in the alpine skies", with "funny
 * personalities, clever movement patterns, delightful quirks", and for every animal "curiosity,
 * beauty, gentleness, absolutely no violence or threatening or malevolent energy".
 *
 * Where every bird is comes from `../flight`, the world's original lookouts and the room clock.
 * A stroke can take a lookout away. Only birds using that rock need another circuit.
 *
 *  - The eagles circle the thermals off the granite together, one a little below and behind the
 *    other, then cross the valley in a row of long swoops (the sky-dance) and sit side by side.
 *  - The hawk works low over the open ground and stops to hang motionless on the wind. It comes along with
 *    somebody on foot who waits below it or waves (`hawkCompany.ts`, #2050).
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
import { curveDrop, markStaticCurveTree } from '../../curve'
import { dayNow } from '../../sky/dayCycle'
import { freezeMatrix } from '../../staticMatrix'
import type { TerrainData } from '../../terrain/generate'
import { faunaGround } from '../../terrain/faunaGround'
import { GroundTiles } from '../../terrain/groundTiles'
import { alpineRevision } from '../../terrain/settings'
import { hasAlpineFaunaHabitat, hasGlacialBasin } from '../../terrain/worldTraits'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { builtHeight } from '../builtHeight'
import type { CastFamily, CastMember } from '../cast'
import { memberOf, type Whereabouts } from '../meet'
import { planFlightSteps, SEAT, type FlightPath, type FlightPlan, type FlightSpec, type FlightWorld, type Perch } from '../flight/plan'
import { flightPose, newFlightPose, type FlightPose } from '../flight/pose'
import { asItWasMade, laidHomes, REACH, untouchedIn, type HomeRecipe, type Untouched } from '../home'
import { keepsake } from '../keepsakes'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, materials, randomStream, smooth } from '../worldFauna/sculpt'
import { faunaFrameOf, type WorldFaunaContext } from '../worldFauna'
import { worldVehicles } from '../../people'
import { activeCompany, showCompany } from '../iceFauna/activeCompany'
import type { Way } from '../ways'
import { HAWK_COMPANY, HawkCompany, type HawkLand } from './hawkCompany'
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
/** The hawk's place in the cast, and how tall and long a link takes it for, metres. */
const HAWK = 2, HAWK_TALL = .6, HAWK_LONG = .75
/** Its visitors wait this far behind it, metres: near enough to walk up or to wave, and out of the first picture. */
const HAWK_ROOM = 18
/** A stop a link may send somebody to lasts this long, seconds. */
const HAWK_STAYS = 8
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

function skyWorld(ctx: WorldFaunaContext): FlightWorld {
  const { sampler, clear, bare } = ctx
  const survey = ctx.stillWater && ctx.grassy ? ctx : faunaGround(sampler, worldLavaAltitude.value)
  return {
    seed: worldSeed.value, canopy: ALPINE_CANOPY, ground: (x, z) => sampler.heightAt(x, z),
    water: survey.stillWater, grassy: survey.grassy, clear, bare,
  }
}

// The same disc the lookout survey clears for the pair and their opening wings.
const seatRoom = (p: Perch) => p.watch ? 6 : SEAT + 1

function stands(p: Perch, untouched: Untouched, ctx: WorldFaunaContext) {
  const r = seatRoom(p)
  return untouched(p.x, p.z, r) && ctx.clear?.(p.x, p.z, r) !== false && ctx.bare?.(p.x, p.z, r) !== false
}

interface SkyHome { home: { x: number; z: number }; plan: FlightPlan }

export const ALPINE_SKY_HOME: HomeRecipe<SkyHome> = {
  family: 'alpine-sky',
  *plan(ctx) {
    const home = faunaFrameOf(ctx.data, ctx.sampler).lake.centre
    return { home, plan: yield* planAlpineSkySteps(skyWorld(ctx), home, ctx.data) }
  },
  stands: ({ plan }, untouched, ctx) => plan.perches.every(p => stands(p, untouched, ctx)),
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

/** Every seat of the original survey and all the ground `stands` looks at there: a piece on it takes the seat away, and gone again it gives it back. */
function* seatsOf({ perches }: FlightPlan): Generator<Way> {
  for (const p of perches) yield { x: p.x, z: p.z, radius: seatRoom(p) + REACH }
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
  const { scene } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const seed = worldSeed.value
  const size = ctx.data.size
  const { home, plan: laid } = (yield* laidHomes(ctx, ALPINE_SKY_HOME))!
  const sites = new GroundTiles(size)
  for (const { x, z, radius } of seatsOf(laid)) sites.cover(x, z, radius)
  const ground = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  let water = skyWorld(ctx).water
  const surface = (x: number, z: number) => Math.max(ground(x, z), water?.(x, z) ?? -Infinity)
  // A late joiner's original survey uses the unedited ground. The companions need the live surface.
  const live = (path: FlightPath) => path.follow ? { ...path, follow: { ...path.follow, surface } } : path
  const original = { ...laid, paths: laid.paths.map(live) }
  let plan = original

  // Keep the ranked seats of the original survey. Refit only the affected circuit, never resurvey the
  // whole valley during a stroke. The mate and the other ravens always follow their own lead.
  function* settle() {
    const untouched = untouchedIn(ctx)
    const perches = ctx.data.made ? laid.perches.filter(p => stands(p, untouched, ctx)) : laid.perches
    if (perches.length === plan.perches.length && perches.every((p, i) => p === plan.perches[i])) return
    const paths = plan.paths.slice()
    for (const [i, { spec }] of ALPINE_SKY_CAST.entries()) {
      if (spec.follows) continue
      const seats = laid.paths[i].perches
      const left = seats.filter(p => perches.includes(p))
      if (seats.every(p => perches.includes(p) === plan.perches.includes(p))) continue
      const specs = ALPINE_SKY_CAST.filter(k => k.spec.style === spec.style).map(k => k.spec)
      if (left.length === seats.length) {
        paths.splice(i, specs.length, ...original.paths.slice(i, i + specs.length))
      } else {
        const air = { thermals: laid.thermals, perches: left, reserved: { [spec.style]: left } }
        // The same remaining seats give the same curve, whatever the order of the edits.
        const circuit = yield* planFlightSteps(skyWorld(asItWasMade(ctx)), { ...home, range: ALPINE_SKY_RANGE }, specs, air)
        paths.splice(i, specs.length, ...circuit.paths.map(live))
      }
    }
    plan = perches.length === laid.perches.length ? original : { ...laid, paths, perches }
  }
  if (ctx.data.made) yield* settle()
  // The hawk in company. Its legs are laid on the land as it was made; only whoever it goes with looks at the land as it is.
  const company = new HawkCompany()
  let asMade: HawkLand, asItIs: HawkLand | undefined
  const landOf = (world: FlightWorld, data: TerrainData): HawkLand => {
    const built = builtHeight(data, HAWK_COMPANY.berth)
    return {
      size: size > 0 && Number.isFinite(size) ? size : 0, canopy: world.canopy, clear: world.clear, built,
      surface: (x, z) => Math.max(world.ground(x, z), world.water?.(x, z) ?? -Infinity, built(x, z)),
    }
  }
  function lands() {
    const first = asItWasMade(ctx)
    asMade = landOf(skyWorld(first), first.data)
    asItIs = first === ctx && !ctx.unbuilt ? undefined : landOf(skyWorld(ctx), ctx.data)
  }
  lands()
  // A world with no lookout to begin with has soaring birds. A pair displaced from its last rock stays away.
  const present = (i: number) => !laid.paths[i].perches.length || !!plan.paths[i].perches.length
  const flying: (FlightPath | undefined)[] = plan.paths.map((path, i) => present(i) ? path : undefined)
  const offset = flying.map(() => 0)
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
  const worn = batch.expect(shapes)

  const warmMeshes = function* (): Iterable<THREE.Mesh> { yield* batch.warmMeshes(ctx.game.camera) }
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
      if (!present(i)) continue
      if (i !== HAWK || !company.sample(dayNow(), asked)) flightPose(plan.paths[i], dayNow(), asked)
      const { x, y, z } = asked
      visit(x + group.position.x, y, z + group.position.z, 1, undefined, speciesId(kind.name), kind.name, true, 0)
    }
    for (const [i, bird] of birds.entries()) {
      if (!flying[i]) continue
      visit(bird.root.position.x + group.position.x, bird.root.position.y, bird.root.position.z + group.position.z,
        bird.model.span * bird.kind.scale * .5, undefined, speciesId(bird.kind.name), bird.kind.name, true, bird.glance.notices)
    }
  })

  const pose = newBirdPose(), asked = newFlightPose()
  const eye = new THREE.Vector3(), gazeEye = new THREE.Vector3()
  let shown = Number.NaN, last = 0, disposed = false

  const clip = new THREE.Matrix4(), view = new THREE.Frustum(), wings = new THREE.Sphere()
  function inView({ x, y, z }: FlightPose) {
    x += group.position.x
    z += group.position.z
    wings.center.set(x, y - curveDrop(x, z), z)
    wings.radius = 3
    return view.intersectsSphere(wings)
  }

  // The camera can delay a change of circuit, never choose the new rock. Finish a visible pass,
  // or leave a lost seat with the bird's usual slow opening of the wings, then rejoin the room clock.
  function changeFlight(i: number, next: FlightPath | undefined) {
    const old = flying[i]
    if (ctx.game.worldInView) {
      const { camera } = ctx.game
      clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      view.setFromProjectionMatrix(clip, camera.coordinateSystem, camera.reversedDepth)
      if (old && birds[i].root.visible && inView(flightPose(old, shown + offset[i], asked))) {
        const lost = asked.perched === 1 && !next?.perches.some(p => Math.hypot(p.x - asked.x, p.z - asked.z) < .01)
        if (lost && asked.launch !== undefined && asked.launch < -.65) offset[i] += -.65 - asked.launch
        return
      }
      if (next && inView(flightPose(next, shown, asked))) next = undefined
    }
    offset[i] = 0
    flying[i] = next
  }

  /** The circuit the hawk may leave with somebody: its own, whole, with a seat to come home to. */
  const settled = () => flying[HAWK] && flying[HAWK] === plan.paths[HAWK] && !offset[HAWK] ? flying[HAWK] : undefined

  function update(seconds: number): void {
    if (disposed) return
    ctx.game.camera.getWorldPosition(eye)
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const initialized = Number.isFinite(shown)
    const rawDt = seconds - last
    // Paused, or an Ultra Shot redrawing a still frame: nothing moves (#796).
    const frozen = initialized && (Boolean(ctx.game.isPaused) || !(rawDt > 0))
    const dt = frozen ? 0 : rawDt
    if (!frozen) {
      last = seconds
      gazeEye.copy(eye)
      const room = dayNow()
      if (!initialized || !(Math.abs(room - shown) < 20) || !(dt > 0 && dt < .6)) shown = room
      else shown += dt * (1 + Math.max(-.5, Math.min(.5, (room - shown - dt) * .5)))
    } else if (!initialized) {
      gazeEye.copy(eye)
    }
    // Play that opened without them, after an entry that ran out of time.
    if (!bodies.done && ctx.game.worldInView) void bodies.sliced()
    const reach = faunaRange.value
    group.visible = reach > 0
    if (!group.visible) { company.inviting = false; return }
    // The world wraps: draw the birds in the copy of it nearest the eye.
    if (size > 0 && Number.isFinite(size)) {
      const ox = nearestImage(home.x, eye.x, size) - home.x, oz = nearestImage(home.z, eye.z, size) - home.z
      if (ox !== group.position.x || oz !== group.position.z) {
        group.position.set(ox, 0, oz)
        group.updateMatrix()
        group.updateMatrixWorld(true)
      }
    }
    const far = 1400 * reach, circuit = flying[HAWK]
    if (!circuit) company.inviting = false
    else if (!frozen) company.update(circuit, asMade, shown, dt, worldVehicles()[0], asItIs, !!settled()?.perches.length)
    for (let i = 0; i < birds.length; i++) {
      const bird = birds[i]
      const next = present(i) ? plan.paths[i] : undefined
      // In company it comes home to the circuit it left, and only then changes to another.
      if (!ctx.game.isPaused && (next !== flying[i] || offset[i]) && !(i === HAWK && company.away)) changeFlight(i, next)
      const path = flying[i]
      if (!path) { bird.root.visible = false; continue }
      const f = bird.flight, together = i === HAWK && company.sample(shown, f)
      if (!together) flightPose(path, shown + offset[i], f)
      const d = Math.hypot(f.x + group.position.x - eye.x, f.y - eye.y, f.z + group.position.z - eye.z)
      bird.root.visible = d < far
      bird.root.position.set(f.x, f.y, f.z)
      // Sitting, the feet are on the perch point; flying, the body is on the path.
      if (f.perched > 0) bird.root.position.y -= bird.model.perch.y * bird.kind.scale * f.perched
      birdPoseFrom(f, shown, bird.kind.beat, bird.kind.dihedral, bird.seed, pose)
      const gx = size > 0 && Number.isFinite(size) ? nearestImage(f.x, gazeEye.x, size) : f.x + group.position.x
      const gz = size > 0 && Number.isFinite(size) ? nearestImage(f.z, gazeEye.z, size) : f.z + group.position.z
      const gd = Math.hypot(gx - gazeEye.x, f.y - gazeEye.y, gz - gazeEye.z)
      const angle = f.perched && gd < bird.glance.notices
        ? f.yaw + Math.atan2(gazeEye.z - gz, gazeEye.x - gx) : 0
      const keep = together ? company.glance(shown) : 1
      if (keep > 0) {
        const own = pose.headYaw
        bird.glance.look(pose, shown, gd, angle)
        pose.headYaw = own + (pose.headYaw - own) * keep
      }
      // Somebody it travels with has its eye. That look is the same on every screen, so the camera's fades as it sets off.
      if (together) {
        const { yaw, weight } = company.gaze(shown, f)
        pose.headYaw += (yaw - pose.headYaw) * weight
      }
      if (!bird.root.visible) continue
      bird.root.rotation.set(f.roll, f.yaw, f.pitch * f.level)
      bird.root.userData.level = d < 16 ? 0 : d < 110 ? 1 : 2
      bird.model.pose(pose, shown)
    }
    batch.sync()
  }

  const stays: NonNullable<CastMember['stays']> = (after, _spared, untouched) => {
    ctx = after
    water = skyWorld(ctx).water
    lands()
    return untouched(sites)
  }

  function reseat(after: WorldFaunaContext) {
    ctx = after
    water = skyWorld(ctx).water
    lands()
    const previous = plan
    drain(settle())
    if (plan === previous) return
    // A companion clears the ground on every frame. On the way out keep the clearance of the old
    // circuit, or raising the rock pushes the mate the full height of the stroke in one frame.
    if (ctx.game.worldInView) for (const [i, path] of flying.entries()) {
      if (!path?.follow || plan.paths[i] === previous.paths[i]) continue
      const air = skyWorld(asItWasMade(ctx))
      const under = (x: number, z: number) => Math.max(air.ground(x, z), air.water?.(x, z) ?? -Infinity)
      flying[i] = { ...path, follow: { ...path.follow, surface: under } }
    }
    update(last)
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    if (activeCompany === company) showCompany()
    bodies.drop()
    unregisterWildlife()
    if (warming) game.remove(warmUp)
    batch.dispose()
    palette.dispose()
    group.removeFromParent()
  }

  /** The hawk, for a link: with whoever it travels with, or where it sits or hangs next. Nobody is put below a bird that is on its way past. */
  function hawkAbouts(t: number): Whereabouts | undefined {
    const path = plan.paths[HAWK], f = newFlightPose()
    if (disposed || !present(HAWK) || !path.perches.length || !Number.isFinite(t)) return undefined
    if (!company.sample(t, f)) {
      const within = (((t + path.phase) % path.period) + path.period) % path.period
      let wait = Infinity
      for (const [i, a] of path.knots.entries()) {
        const b = path.knots[i + 1]
        // Long enough still to walk up to it.
        if (!b?.still || !a.still || b.t - a.t < HAWK_STAYS) continue
        const from = a.t + 1 - within, to = b.t - HAWK_STAYS / 2 - within
        wait = Math.min(wait, from <= 0 && to >= 0 ? 0 : from > 0 ? from : from + path.period)
      }
      if (wait === Infinity) return undefined
      flightPose(path, t + wait, f)
    }
    if (!Number.isFinite(f.x + f.y + f.z)) return undefined
    const x = size > 0 ? wrapCoord(f.x, size) : f.x, z = size > 0 ? wrapCoord(f.z, size) : f.z, { perched } = f
    const hx = Math.cos(f.yaw), hz = -Math.sin(f.yaw)
    const from = (aspect: number) => aspect > 1 ? perched ? 3.4 : 4 : perched ? 4.4 : 7, over = .5
    return {
      x, y: f.y - HAWK_TALL / 2 * (1 - perched), z, hx, hz, tall: HAWK_TALL, long: HAWK_LONG,
      film: { back: aspect => from(aspect) * Math.cos(over), sides: [.45, .7, .25, 1.15, -.45, -.7, -1.15], up: aspect => from(aspect) * Math.sin(over), shore: { x: x - hx * HAWK_ROOM, z: z - hz * HAWK_ROOM } },
      about: () => ({ home: x, hour: 11, way: [] }),
    }
  }

  /** The eagles, for a link (`golden-eagle`, and `golden-eagle:1` the mate): by their plan, high over the valley or on their crag. */
  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    if (animal === 'red-tailed-hawk') return hawkAbouts(t)
    const which = memberOf(animal, 'golden-eagle')
    if (which === undefined || which > 1 || disposed || !present(which) || !Number.isFinite(t)) return undefined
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
  showCompany(company)
  return { update, stays, reseat, dispose, whereabouts, get plan() { return plan }, birds, ways: () => seatsOf(laid), round: () => plan }
}

/** The Alpine sky lives wherever the Alpine valley animals do. */
export const ALPINE_SKY_FAMILY: CastFamily = {
  id: 'alpine-sky',
  matches: data => hasAlpineFaunaHabitat(data) || (hasGlacialBasin(data) && alpineRevision(data.settings) >= 2),
  create: skySteps,
}
