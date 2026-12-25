/**
 * Tropic lagoon cast (issue #863): the family, mounted.
 *
 * `TROPIC_SEA_FAMILY` is what the cast list mounts on a Tropic world: spinner dolphins and
 * green sea turtles and three reef schools, planned on the swim core (`world.ts`) and drawn
 * here. The octopus, the garden eels and the pufferfish join it next.
 *
 * Draws: the dolphins and turtles are one skinned draw each (two within a few metres, for wet eyes) through
 * the batch the land animals use, with its two shared materials. The schools are one
 * instanced draw per species at each detail level in view, on one material. Everything is
 * added to the scene at creation, empty or hidden, so the loading cover builds it.
 *
 * Time: every pose is read at `shown`, a clock that follows the room's (`dayNow()`) and stops
 * with the game. While the game is paused or an Ultra Shot is capturing, nothing here moves
 * (#796).
 *
 * Contact: each dolphin and turtle wears the same tight invisible force field as the land
 * animals (`creatures/shield.ts`). A hull that reaches one at speed is turned aside and the
 * field lights only where it was touched; the animal carries on as it was.
 *
 * People: a pod slides onto the bow of a hull going steadily along the surface and peels away
 * again; one dolphin, and any turtle, makes a slow close pass round someone who has stopped and
 * waited;
 * schools part round a hull and close behind it. No animal here has a way to show fear: the
 * only things a person can cause are an approach and a look.
 */
import * as THREE from 'three/webgpu'
import { worldLavaAltitude } from '../../../../shared/params'
import { faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { resolvedQualityProfile } from '../../../core/quality'
import type { Game } from '../../../core/Game'
import { deflectVehicle, worldPeople, worldVehicles, type WorldPerson } from '../../people'
import { markStaticCurveTree } from '../../curve'
import { dayNow } from '../../sky/dayCycle'
import { bodySplash } from '../../water/splash'
import type { TerrainData } from '../../terrain/generate'
import { seaFrozen } from '../../terrain/seaIce'
import { worldSeaKind } from '../../terrain/settings'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { createCreatureShieldState, createShieldBounce, stepCreatureShield, type CreatureShieldState, type ShieldActor } from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import { BowRide, Facing, Visit, lookBearing } from '../swim/behave'
import { newSwimPose, podCentreAt, podPassAt, podPose, type SwimBody, type SwimPose } from '../swim/pose'
import { FaunaBatch } from '../worldFauna/batch'
import { Sculpt, color, mix, randomStream, type Coat } from '../worldFauna/sculpt'
import { seaSkin } from './skin'
import { REEF_FISH_LENGTH, dolphinJoints, dolphinSkin, reefFishGeometry, turtleJoints, turtleSkin, type DolphinJoints, type TurtleJoints } from './models'
import { STRAND_HOLD, poseDolphin, poseTurtle } from './rigs'
import { MEET_BIG, MEET_LATER, MEET_NEAREST, MEET_SHOW, MEET_SHOW_BY, MEET_SHOW_FROM, MEET_SHOW_REACH, MEET_SHOW_SOON, swimWhereabouts, type Whereabouts } from '../meet'
import { nextPodShow } from '../swim/show'
import { ReefSchools, createReefFishMaterial, type ReefFishModel } from './schools'
import { ReefDwellers } from './dwellers'
import { DOLPHIN_POD, TURTLES, isTropicSea, planTropicSea, type TropicSeaPlan } from './world'

/** What the cast list hands a family (the Alpine family's context has the same fields). */
export interface SeaFaunaContext {
  data: TerrainData
  game: Game
}

export interface SeaFaunaHandle {
  update(seconds: number): void
  dispose(): void
  /** The lagoon's plan as it stands, for tools, the lab and tests. */
  plan(): TropicSeaPlan
  /** Where the pod's lead dolphin, or the first turtle, is at room time `t`, for a visit that starts beside it (`meet.ts`). */
  whereabouts?(animal: string, t: number): Whereabouts | undefined
  /** Triangles in the skinned animals at the near, middle and far levels, and per fish per level. */
  triangles(): { animals: readonly number[]; fish: number[][]; eel: number[] }
}

/** Distances (metres, before fauna.range) a dolphin is drawn near, middle, and at all. */
export const DOLPHIN_NEAR = 14
export const DOLPHIN_MID = 46
export const DOLPHIN_FAR = 230
/** A dolphin's length, for the room other things keep round it. */
const DOLPHIN_LENGTH = 1.9
/** Most dolphins drawn at the near level at once, and how much closer one already near counts as (squared distance). */
const NEAR_DOLPHINS = 3, NEAR_KEEP = 0.72
/** A spinner's half width and weight, for the splash it makes crossing the surface. */
/** A spy-hopping dolphin shows its side to a hull within this many metres, and turns its belly this far from it, radians. */
const SPYHOP_NOTICE = 80, SPYHOP_TURN = 1.9
/** How fast a dolphin standing up turns to something new to look at, radians a second: a brisk roll, never a snap. */
const SPYHOP_ROLL = 2.2
const DOLPHIN_BEAM = 0.2, DOLPHIN_MASS = 75
/** Distances a turtle is drawn near, middle, and at all; and its shell's half length. */
export const TURTLE_NEAR = 10
export const TURTLE_MID = 34
export const TURTLE_FAR = 170
const TURTLE_HALF = 0.55
const SEAWEED = color(0x4f7a2c), SEAWEED_TIP = color(0x9fb648)

/** The force field's fit round each animal: contact radius, then the lit ellipsoid's half axes. */
const DOLPHIN_FIELD = { radius: 0.7, rx: 1.05, ry: 0.34, rz: 0.32 } as const
const TURTLE_FIELD = { radius: 0.55, rx: 0.62, ry: 0.27, rz: 0.52 } as const
/** Idle force field meshes kept ready, as the land animals keep theirs. */
const MAX_POOLED_FIELDS = 2

interface Shielded {
  shield: CreatureShieldState
  field?: CreatureShieldVisual
  pulse: number
}

interface Dolphin extends Shielded {
  root: THREE.Group
  joints: DolphinJoints
  pose: SwimPose
  /** Drawn at the near level on the frame before: it keeps that place unless another is clearly closer. */
  near: boolean
  /** Squared distance from the eye this frame. */
  d2: number
  /** Which way it faces while standing up to look, kept so a new hull turns it and does not snap it. */
  facing: Facing
  /** Height of the body centre above the surface on the frame before, for the splash as it crosses; NaN when unknown. */
  above: number
  /** On the first submerged frame of re-entry, air has already fallen to zero. */
  leaping?: boolean
  /** Where it was last drawn (the image nearest the camera). */
  x: number
  z: number
}

interface Turtle extends Shielded {
  root: THREE.Group
  joints: TurtleJoints
  pose: SwimPose
  visit: Visit
  x: number
  z: number
}

export function createTropicSeaFauna(ctx: SeaFaunaContext): SeaFaunaHandle {
  const { game, data } = ctx
  const { scene, camera } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const group = new THREE.Group()
  group.name = 'Tropic sea fauna'
  scene.add(group)

  // The plan follows the settled sea: a rising sea replans once, not every frame.
  let plan!: TropicSeaPlan
  let key = ''
  const current = (): TropicSeaPlan => {
    const s = { sea: worldLavaAltitude.value, seaKind: worldSeaKind.value, frozen: seaFrozen() }
    const k = `${s.sea}|${s.seaKind}|${s.frozen}`
    if (k !== key) { key = k; plan = planTropicSea(data, s) }
    return plan
  }
  current()

  const palette = seaSkin(mobile)
  const batch = new FaunaBatch()
  const coat: Coat = { mobile, batch, palette, random: randomStream(data.seed ^ 0x863) }
  // The pod's size is the plan's whatever the sea, so the draw is built once.
  const dolphins: Dolphin[] = []
  for (let m = 0; m < DOLPHIN_POD.members; m++) {
    const root = new THREE.Group()
    root.name = `Spinner dolphin ${m}`
    root.visible = false
    group.add(root)
    const joints = dolphinJoints(root, plan.dolphins.members[m]?.scale ?? 1)
    dolphinSkin(coat, joints)
    dolphins.push({ root, joints, pose: newSwimPose(), near: false, d2: 0, facing: new Facing(), above: NaN, x: 0, z: 0, shield: createCreatureShieldState(), pulse: 0 })
  }
  const turtles: Turtle[] = []
  for (let i = 0; i < TURTLES; i++) {
    const root = new THREE.Group()
    root.name = `Green sea turtle ${i}`
    root.visible = false
    group.add(root)
    const joints = turtleJoints(root, plan.turtles[i]?.members[0]?.scale ?? 1)
    turtleSkin(coat, joints)
    turtles.push({ root, joints, pose: newSwimPose(), visit: new Visit(data.seed ^ (0x3863 + i), TURTLE_HALF), x: 0, z: 0, shield: createCreatureShieldState(), pulse: 0 })
  }
  // The strand of seaweed the pod hands round: one soft ribbon, its own small animal in the batch.
  const strand = new THREE.Group()
  strand.name = 'Seaweed strand'
  strand.visible = false
  group.add(strand)
  const ribbon = new Sculpt(coat, strand, 'Seaweed ribbon')
  ribbon.tube([
    [0.02, 0, 0, 0.012], [-0.1, -0.03, 0.01, 0.022], [-0.26, -0.07, -0.015, 0.026],
    [-0.44, -0.1, 0.02, 0.022], [-0.6, -0.12, -0.01, 0.014], [-0.72, -0.13, 0.005, 0.005],
  ], (_p, _top, _side, along) => mix(SEAWEED, SEAWEED_TIP, along), 6, 2)
  ribbon.finish()
  // The animals of the bed are sculpted into the same batch, so they share its two pipelines.
  const dwellers = new ReefDwellers(group, coat, mobile)
  batch.build(group, palette.fur, palette.polished, !mobile)
  // Only a near coat casts a shadow. Eyes, the middle and far levels and the strand do not: no
  // mesh here is culled by the view, so each one that casts is drawn again in every shadow
  // cascade, and a close pod came to 45 draws, two thirds of them shadows of things too small
  // or too far to shade anything. Set once here, before anything is drawn. A small local cap,
  // to be deleted when the shared life budget (#886) takes this over.
  for (const child of group.children) if (child.name !== 'Wildlife warm-up' && !child.name.endsWith(', near coat')) child.castShadow = false
  dwellers.built()

  const fishMaterial = createReefFishMaterial(mobile)
  const models: ReefFishModel[] = ([0, 1, 2] as const).map(s => ({
    levels: [reefFishGeometry(s, 0), reefFishGeometry(s, 1), reefFishGeometry(s, 2)],
    length: REEF_FISH_LENGTH[s],
  }))
  let schools = new ReefSchools(group, plan.schools, models, fishMaterial)
  markStaticCurveTree(group)
  let schoolsOf = plan

  // Force fields: a small pool of the shared visual, the first one built under the loading cover.
  const fieldPool: CreatureShieldVisual[] = [new CreatureShieldVisual(scene)]
  fieldPool[0].resetForPool()
  let fieldWarming = false
  let disposed = false
  const releaseField = (s: Shielded): void => {
    if (!s.field) return
    if (fieldPool.length < MAX_POOLED_FIELDS) { s.field.resetForPool(); fieldPool.push(s.field) }
    else s.field.dispose()
    s.field = undefined
  }
  const actor: ShieldActor = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false }
  const bounce = createShieldBounce()
  // One cooldown per vehicle across the whole family, so two animals side by side cannot pass a hull between them.
  const cooldowns = new Map<number, number>()
  const syncField = (
    s: Shielded, fit: { radius: number; rx: number; ry: number; rz: number }, x: number, y: number, z: number, yaw: number,
    dt: number, now: number, vehicles: readonly WorldPerson[], cheap: boolean,
  ): void => {
    if (!(faunaShield.value > 0)) { releaseField(s); return }
    actor.x = x; actor.y = y; actor.z = z; actor.radius = fit.radius
    if (stepCreatureShield(s.shield, actor, vehicles, now, faunaShieldBounce.value, bounce, undefined, cooldowns, data.size)) {
      deflectVehicle(bounce.vehicleId, bounce.vx, bounce.vy, bounce.vz, bounce.wx, bounce.wy, bounce.wz)
    }
    const fresh = s.shield.pulseSeq > s.pulse
    if (!fresh && !s.field) return
    if (fresh) s.pulse = s.shield.pulseSeq
    if (!s.field) {
      const pooled = fieldPool.pop()
      if (pooled) pooled.activateFromPool()
      s.field = pooled ?? new CreatureShieldVisual(scene)
    }
    s.field.update(dt, now, s.shield, x, y, z, fit.rx, fit.ry, fit.rz, yaw, cheap)
    if (!s.field.mesh.visible) releaseField(s)
  }
  // Everything this family draws is built under the loading cover, not when it swims into view.
  const warmMeshes = function* (): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield* schools.meshes
    yield* dwellers.meshes
    const field = fieldPool[0]
    if (field) { field.prepareForWarm(camera); fieldWarming = true; yield field.mesh }
  }
  if (typeof game.add === 'function') game.add({ precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes, dispose() {} }, 'Tropic sea warm-up')

  const ride = new BowRide(data.seed ^ 0x1863)
  const visit = new Visit(data.seed ^ 0x2863, DOLPHIN_LENGTH * 0.5)
  const centre = { x: 0, z: 0 }
  const bodies: SwimBody[] = []
  const passing: SwimBody[] = []
  const company: WorldPerson[] = []
  const passers: SwimBody[] = []
  let passerCount = 0
  /** A pooled body for this frame's list, so the list costs no allocation in play. */
  const passer = (x: number, y: number, z: number, radius: number): SwimBody => {
    const b = passers[passerCount] ?? (passers[passerCount] = { x: 0, y: 0, z: 0, radius: 0 })
    passerCount++
    b.x = x; b.y = y; b.z = z; b.radius = radius
    return b
  }
  const view = { x: 0, y: 0, z: 0, size: data.size, reach: 1 }
  const eye = new THREE.Vector3()
  let shown = Number.NaN
  let last = Number.NaN

  const hideAll = (): void => {
    for (const d of dolphins) { d.root.visible = false; releaseField(d) }
    for (const turtle of turtles) { turtle.root.visible = false; releaseField(turtle) }
    strand.visible = false
    schools.update(0, { ...view, reach: 0 }, bodies)
    dwellers.hide()
    batch.sync()
  }

  const update = (seconds: number): void => {
    const p = current()
    if (p !== schoolsOf) {
      // A new sea: the schools' numbers may differ, so their draws are rebuilt (under the cover
      // of the sea's own change; the material and its pipeline are kept).
      schools.dispose()
      schools = new ReefSchools(group, p.schools, models, fishMaterial)
      markStaticCurveTree(group)
      schoolsOf = p
    }
    camera.getWorldPosition(eye)
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    // The field staged in front of the camera for the covered build goes back to its pool.
    if (fieldWarming) { fieldWarming = false; for (const field of fieldPool) field.resetForPool() }
    const initialized = Number.isFinite(shown)
    const rawDt = seconds - last
    const paused = Boolean(game.isPaused)
    // Pause and Ultra Shot redraws come with no time passing: hold every pose (#796).
    const frozen = initialized && (paused || !(rawDt > 0))
    const dt = frozen ? 0 : Number.isFinite(rawDt) ? rawDt : 0
    if (!frozen) {
      last = seconds
      const room = dayNow()
      // Follow the room's clock; after a long gap take it at once, otherwise close on it gently
      // so a resumed game does not jump its animals forward (matches the land animals).
      if (!initialized || !(Math.abs(room - shown) < 20) || !(dt > 0 && dt < 0.6)) shown = room
      else shown += dt * (1 + Math.max(-0.5, Math.min(0.5, (room - shown - dt) * 0.5)))
    }
    const reach = faunaRange.value
    view.x = eye.x; view.y = eye.y; view.z = eye.z; view.reach = reach
    if (!(reach > 0)) { hideAll(); return }
    const sea = p.sea, size = data.size
    const vehicles = worldVehicles()
    bodies.length = 0
    for (const v of vehicles) bodies.push({ x: v.x, y: v.y, z: v.z, radius: v.radius ?? 2 })

    const pod = p.dolphins
    if (pod.members.length) {
      podCentreAt(pod, shown, centre)
      ride.update(dt, sea, centre.x, centre.z, vehicles)
      const first = podPose(pod, sea, 0, shown, dolphins[0].pose)
      visit.update(dt, sea, first.x, first.z, worldPeople(), first.air > 0 || first.upright > 0 || ride.weight > 0)
      const pass = podPassAt(pod, shown)
      for (let m = 0; m < dolphins.length; m++) {
        const d = dolphins[m], member = pod.members[m]
        if (!member) { d.root.visible = false; releaseField(d); continue }
        const pose = m === 0 ? first : podPose(pod, sea, m, shown, d.pose)
        ride.apply(pose, sea, m, pod.members.length)
        if (m === 0) visit.apply(pose, sea, shown)
        // The image nearest the camera across the world's seam.
        d.x = pose.x + Math.round((eye.x - pose.x) / size) * size
        d.z = pose.z + Math.round((eye.z - pose.z) / size) * size
        // Placed even when out of range, so anything that follows it (a camera, a mark) can find it.
        d.root.position.set(d.x, pose.y, d.z); d.root.rotation.y = pose.yaw
        const dx = d.x - eye.x, dy = pose.y - eye.y, dz = d.z - eye.z
        const d2 = dx * dx + dy * dy + dz * dz
        d.root.visible = d2 < (DOLPHIN_FAR * reach) ** 2
        // A leap throws water as the body leaves the sea and again as it goes back in: the
        // game's own splash for a body of this size (crown, mist and a ring on the surface),
        // the one a whale shark's breach uses. Never on a held frame or after a jump in time.
        const above = pose.y - sea.sea
        if (d.root.visible && dt > 0 && dt < 0.2 && (pose.air > 0 || d.leaping) && Number.isFinite(d.above) && (above > 0) !== (d.above > 0)) {
          const rate = (above - d.above) / dt
          splashAt.set(d.x, sea.sea, d.z)
          const horizontal = Math.sqrt(Math.max(0, pose.speed ** 2 - rate ** 2))
          splashVelocity.set(pose.hx * horizontal, rate, pose.hz * horizontal)
          // A flat landing presents the broad flank, a dive only the head.
          const beam = rate < 0 ? DOLPHIN_BEAM * (1 + Math.cos(pose.pitch) ** 4) : DOLPHIN_BEAM
          bodySplash(game, splashAt, splashVelocity, beam, DOLPHIN_MASS)
        }
        if (d.root.visible && dt > 0) {
          d.above = above
          d.leaping = pose.air > 0
        }
        if (!d.root.visible) { d.above = NaN; d.facing.reset(); releaseField(d); continue }
        if (!paused) syncField(d, DOLPHIN_FIELD, d.x, pose.y, d.z, pose.yaw, dt, last, vehicles, mobile || d2 > 55 * 55)
        d.root.userData.level = d2 > (DOLPHIN_MID * reach) ** 2 ? 2 : d2 > (DOLPHIN_NEAR * reach) ** 2 ? 1 : 0
        d.d2 = d2
        const carry = pass ? (pass.from === m ? 1 - smoothStep((pass.u - 0.4) / 0.2) : pass.to === m ? smoothStep((pass.u - 0.4) / 0.2) : 0) : 0
        // A glance at whoever is being visited, by the one doing the visiting.
        const glance = m === 0 ? 0.3 * visit.weight : 0
        // Standing up to look, it turns side on and a little past to the nearest hull (or the eye,
        // with none about), so its eye, beak and grey cape are what is seen and not a white belly.
        let face = 0
        if (pose.upright > 0) {
          // The bearing to it in the sense of `rotation.y`, turned to and not jumped to when what
          // is nearest changes (a second hull arriving used to spin a standing dolphin in a frame),
          // and the belly turned well away from it.
          const bearing = lookBearing(pose.x, pose.z, size, vehicles, SPYHOP_NOTICE, eye.x - d.x, eye.z - d.z)
          face = d.facing.toward(bearing, SPYHOP_ROLL, dt) + SPYHOP_TURN - pose.yaw
          face -= Math.round(face / (2 * Math.PI)) * 2 * Math.PI
        } else d.facing.reset()
        poseDolphin(d.root, d.joints, pose, member, shown, d.x, d.z, { carry, glance, face })
      }
      // At most `NEAR_DOLPHINS` of the pod are drawn at the near level at once, the nearest ones;
      // the rest of a close pod are at the middle level, which is one draw and a third of the
      // triangles. One already near counts as a little closer than it is, so two at much the same
      // distance do not swap back and forth.
      let nearCount = 0
      for (const d of dolphins) { if (!(d.root.visible && d.root.userData.level === 0)) d.near = false; else nearCount++ }
      while (nearCount > NEAR_DOLPHINS) {
        let far: Dolphin | undefined, farthest = -1
        for (const d of dolphins) {
          if (!(d.root.visible && d.root.userData.level === 0)) continue
          const counted = d.d2 * (d.near ? NEAR_KEEP : 1)
          if (counted > farthest) { farthest = counted; far = d }
        }
        if (!far) break
        far.root.userData.level = 1; far.near = false; nearCount--
      }
      for (const d of dolphins) if (d.root.visible && d.root.userData.level === 0) d.near = true
      // The strand rides under its holder's flipper and crosses to the next in the middle of the hand-over.
      const from = pass ? dolphins[pass.from] : undefined, to = pass ? dolphins[pass.to] : undefined
      strand.visible = Boolean(pass && from?.root.visible && to?.root.visible)
      if (pass && from && to && strand.visible) {
        const u = smoothStep((pass.u - 0.4) / 0.2)
        holdPoint(from, hold0); holdPoint(to, hold1)
        strand.position.set(hold0.x + (hold1.x - hold0.x) * u, hold0.y + (hold1.y - hold0.y) * u, hold0.z + (hold1.z - hold0.z) * u)
        const yaw0 = from.pose.yaw, turn = Math.atan2(Math.sin(to.pose.yaw - yaw0), Math.cos(to.pose.yaw - yaw0))
        strand.rotation.set(0, yaw0 + turn * u, 0.25 * Math.sin(shown * 1.3))
        // Picked up small and let go small: it never pops into a flipper.
        strand.scale.setScalar(Math.max(0.001, smoothStep(pass.u / 0.12) * smoothStep((1 - pass.u) / 0.12)))
        strand.userData.level = Math.max(from.root.userData.level ?? 0, to.root.userData.level ?? 0)
      }
    } else {
      for (const d of dolphins) { d.root.visible = false; releaseField(d) }
      strand.visible = false
    }
    const people = worldPeople()
    for (let i = 0; i < turtles.length; i++) {
      const turtle = turtles[i], round = p.turtles[i], member = round?.members[0]
      if (!round || !member) { turtle.root.visible = false; releaseField(turtle); continue }
      const pose = podPose(round, sea, 0, shown, turtle.pose)
      turtle.visit.update(dt, sea, pose.x, pose.z, people, pose.breath > 0)
      turtle.visit.apply(pose, sea, shown)
      turtle.x = pose.x + Math.round((eye.x - pose.x) / size) * size
      turtle.z = pose.z + Math.round((eye.z - pose.z) / size) * size
      turtle.root.position.set(turtle.x, pose.y, turtle.z); turtle.root.rotation.y = pose.yaw
      const dx = turtle.x - eye.x, dy = pose.y - eye.y, dz = turtle.z - eye.z
      const d2 = dx * dx + dy * dy + dz * dz
      turtle.root.visible = d2 < (TURTLE_FAR * reach) ** 2
      if (!turtle.root.visible) { releaseField(turtle); continue }
      if (!paused) syncField(turtle, TURTLE_FIELD, turtle.x, pose.y, turtle.z, pose.yaw, dt, last, vehicles, mobile || d2 > 45 * 45)
      turtle.root.userData.level = d2 > (TURTLE_MID * reach) ** 2 ? 2 : d2 > (TURTLE_NEAR * reach) ** 2 ? 1 : 0
      poseTurtle(turtle.root, turtle.joints, pose, member, shown, turtle.x, turtle.z, { glance: 0.5 * turtle.visit.weight })
    }
    schools.update(shown, view, bodies)
    // The eels dip for anything large that passes: hulls, and the pod and the turtles too.
    passing.length = 0; passerCount = 0
    for (const b of bodies) passing.push(b)
    for (const d of dolphins) if (d.root.visible) passing.push(passer(d.x, d.pose.y, d.z, 0.4))
    for (const turtle of turtles) if (turtle.root.visible) passing.push(passer(turtle.x, turtle.pose.y, turtle.z, 0.45))
    company.length = 0
    for (const person of people) company.push(person)
    for (const v of vehicles) company.push(v)
    dwellers.update(shown, dt, p, view, passing, company)
    batch.sync()
  }

  // Bots and gear keep clear of each dolphin where it was last drawn.
  const unregisterWildlife = registerWildlifeSource(visitAnimal => {
    if (!(faunaRange.value > 0)) return
    for (const d of dolphins) {
      if (d.root.visible) visitAnimal(d.x, d.pose.y, d.z, DOLPHIN_LENGTH * 0.5, 4, 'spinner-dolphins', 'spinner dolphins', true)
    }
    for (const turtle of turtles) {
      if (turtle.root.visible) visitAnimal(turtle.x, turtle.pose.y, turtle.z, TURTLE_HALF, 3.4, 'green-turtles', 'a green sea turtle', true)
    }
    dwellers.each((x, y, z, radius, kind) => {
      if (kind === 'octopus') visitAnimal(x, y, z, radius, 2.4, 'day-octopus', 'a day octopus', true)
      else visitAnimal(x, y, z, radius, 2, 'pufferfish', 'a pufferfish at its sand circle', true)
    })
  })

  // The pod on the minimap: one mark a dolphin, grouped, so the map draws a pod as one icon.
  // Out of the camera's range the marks follow the plan, which is where the pod is.
  const markPose = newSwimPose()
  const mark: WildlifeMark = { x: 0, z: 0, heading: 0, kind: 'dolphin', groupId: 0x863 }
  const unregisterMarks = registerWildlifeMarkSource(emit => {
    if (!(faunaRange.value > 0)) return
    const p = current()
    if (!(p.dolphins.path.period > 0)) return
    const t = Number.isFinite(shown) ? shown : dayNow()
    for (let m = 0; m < dolphins.length && m < p.dolphins.members.length; m++) {
      const d = dolphins[m]
      if (d.root.visible) { mark.x = d.x; mark.z = d.z; mark.heading = d.pose.yaw }
      else {
        podPose(p.dolphins, p.sea, m, t, markPose)
        mark.x = markPose.x; mark.z = markPose.z; mark.heading = markPose.yaw
      }
      emit(mark)
    }
  })

  const handle: SeaFaunaHandle = {
    update,
    plan: current,
    // The pod's lead, and the first of the turtles, each on the round it is drawn on.
    whereabouts(animal, t) {
      const p = current()
      const round = animal === 'dolphin' ? p.dolphins : animal === 'turtle' ? p.turtles[0] : undefined
      if (!round?.members.length) return undefined
      // Under way they are metres down and there is nothing to see from the surface. So the visit
      // starts beside the place one of them next leaps, looks out or breathes, a little before it
      // does: the plan's own place and moment, nothing moved (swim/show.ts).
      const show = nextPodShow(round, p.sea, t, MEET_SHOW_FROM, MEET_SHOW_BY)
      const wait = show ? Math.round(show.t - t) : Infinity
      const does = show?.kind === 'leap' ? 'leaps' : show?.kind === 'look' ? 'puts its head out' : 'comes up to breathe'
      const next = show ? `one next ${does} in ${wait} s at ${show.x.toFixed(0)}, ${show.z.toFixed(0)}` : undefined
      // For a vehicle that dives: beside where it will be when it is first seen, near to, as an animal of the land is met.
      const then = swimWhereabouts(podPose(round, p.sea, 0, t + MEET_LATER, newSwimPose()), animal === 'turtle' ? MEET_NEAREST : MEET_BIG)
      const below = then && { ...then, ...(next ? { note: next } : {}) }
      if (show && wait <= MEET_SHOW_BY) {
        const here = { x: show.x, y: show.y, z: show.z }
        // Side on to the way it swims: the start is looked for first along the way an animal faces.
        // A turtle is small and is met from close by; a dolphin's leap wants a little room.
        const band = animal === 'turtle' ? { keep: MEET_NEAREST } : { keep: MEET_SHOW, reach: MEET_SHOW_REACH }
        const up = { ...here, hx: -show.hz, hz: show.hx, afloat: true, ...band, later: here, note: `one ${does} here in ${wait} s` }
        // Due within a few seconds of the first sight of the sea: the surface it is. Later than that the surface is
        // open water till then, and a vehicle that dives is started beside the animal below (the lane lead, 24 December 2026).
        return wait > MEET_SHOW_SOON && below ? { ...up, below } : up
      }
      // Nothing shows soon (a pod at rest, a turtle between its long dives): beside where it is, and the console says when it will.
      const at = swimWhereabouts(podPose(round, p.sea, 0, t, newSwimPose()), animal === 'turtle' ? MEET_NEAREST : undefined)
      if (!at) return undefined
      return { ...at, ...(next ? { note: `it is under the water here; ${next}` } : {}), ...(below ? { below } : {}) }
    },
    triangles: () => ({ animals: batch.triangles, fish: schools.triangles(), eel: dwellers.eelTriangles() }),
    dispose(): void {
      if (active === handle) active = null
      disposed = true
      unregisterWildlife()
      unregisterMarks()
      for (const d of dolphins) { d.field?.dispose(); d.field = undefined }
      for (const turtle of turtles) { turtle.field?.dispose(); turtle.field = undefined }
      for (const field of fieldPool) field.dispose()
      fieldPool.length = 0
      schools.dispose()
      dwellers.dispose()
      for (const model of models) for (const g of model.levels) g.dispose()
      fishMaterial.dispose()
      batch.dispose()
      palette.dispose()
      scene.remove(group)
    },
  }
  active = handle
  return handle
}

let active: SeaFaunaHandle | null = null
/** The lagoon family of the world in play, or null: for tools and capture scripts, which read its plan. */
export function activeTropicSea(): SeaFaunaHandle | null { return active }

const hold0 = { x: 0, y: 0, z: 0 }, hold1 = { x: 0, y: 0, z: 0 }
const splashAt = new THREE.Vector3(), splashVelocity = new THREE.Vector3()
const smoothStep = (u: number): number => { const c = u < 0 ? 0 : u > 1 ? 1 : u; return c * c * (3 - 2 * c) }

/** The world point a dolphin holds the strand at: under its left flipper, turned by its heading. */
function holdPoint(d: Dolphin, out: { x: number; y: number; z: number }): void {
  const s = d.root.scale.x, hx = d.pose.hx, hz = d.pose.hz
  out.x = d.x + (hx * STRAND_HOLD.x - hz * STRAND_HOLD.z) * s
  out.y = d.pose.y + STRAND_HOLD.y * s
  out.z = d.z + (hz * STRAND_HOLD.x + hx * STRAND_HOLD.z) * s
}

/** The Tropic lagoon's family, for the cast list (`creatures/cast.ts`). */
export const TROPIC_SEA_FAMILY = {
  id: 'tropic-sea',
  matches: (data: Pick<TerrainData, 'settings'>): boolean => isTropicSea(data),
  create: (ctx: SeaFaunaContext): SeaFaunaHandle => createTropicSeaFauna(ctx),
} as const
