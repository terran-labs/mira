/**
 * Glacial's residents, drawn (#1012): an adorable family of Yeti and the polar bears of the shore.
 * Who they are and where each one is comes from residents.ts; this file gives each a body
 * (yeti.ts, polarBear.ts) and decides what its face, arms and posture are doing.
 *
 * Cost. Every resident is always drawn at every graphics level, because the family is the same
 * for everyone in a room and a file with the young missing would be a different scene. A level
 * decides only how near one must be for its full coat (`fauna.residentNear`), where its plain
 * distant form begins (`fauna.residentMid`) and how far off it is drawn at all (`fauna.range`).
 * An animal is switched whole between its three forms, never thinned (batch.ts). All of them share
 * one coat material and one gloss material, built and warmed under the loading cover.
 *
 * What a behaviour is here: a pure function of the place on the round, the member and the room
 * clock, so every player sees the same Yeti sit down at the same moment. Only where a head turns
 * and whether an arm waves depend on who is watching, as a deer's glance does.
 */
import { GreetingReply, greetingProfiles } from '../greeting'
import * as THREE from 'three/webgpu'
import type { Game } from '../../../core/Game'
import { FarGroup } from '../../../core/farGroup'
import { qualityBudget, resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { drain, type SliceStep } from '../../../core/sliced'
import { params, worldSeed } from '../../../../shared/params'
import { bearLook, faunaRange, faunaShield, faunaShieldBounce, residentLinger, residentMid, residentNear, residentsOn, yetiDetail, yetiLockWidth, yetiLook } from '../../../../shared/faunaParams'
import { nearestImage } from '../../../../shared/wrap'
import { markStaticCurveTree } from '../../curve'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { clearCampViews } from '../../flora/campViews'
import { deflectVehicle, worldPeople, worldVehicles, type WorldPerson } from '../../people'
import { yetiCampAhead, yetiCampSteps, type Camp } from '../../yetiCamp'
import { campSolids } from '../../yetiCamp/solids'
import { interiorVillageSolids } from '../../yetiCamp/cave/solids'
import { findYetiHomeCavern } from '../../terrain/caves/yetiHomeCave'
import { onWildlifeHorn } from '../../creatureSounds'
import { planCaveVillagers, type CaveVillagerSpec } from './caveVillagers'
import { dayNow } from '../../sky/dayCycle'
import { daylightWhere, hourWhere } from '../../sky/hourWhere'
import { createYetiSpeechCue, yetiSpeechAt, type YetiSpeechCue } from '../../yetiCamp/language/timing'
import { createSingingPose } from '../../yetiCamp/life/singing'
import { freezeMatrix } from '../../staticMatrix'
import { footShade } from '../../footShade'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { isGlacialWorld } from '../../terrain/glacialFlora/glacialPlacement'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { followGaze, type Gaze } from '../gaze'
import { shadeGeometry as groundDisc } from '../groundShade'
import { legOn, type CreatureLeg, type CreatureMember, type GaitSpec } from '../plan'
import { creaturePose, newCreaturePose, settlePose, standPose, walkPose, type CreatureGround, type CreaturePose } from '../pose'
import { MEET_BIG, MEET_LATER, memberOf, planWay, planWhereabouts, type MeetAbout, type Whereabouts } from '../meet'
import { applyCreatureLegs, applyCreaturePose, trunkHeight, type CreatureRig } from '../rig'
import {
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState, createShieldBounce, stepCreatureShield,
  type CreatureShieldState, type ShieldActor,
} from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import { keepsake } from '../keepsakes'
import { planAhead, planned as plannedAhead } from '../ahead'
import { FaunaBatch } from '../worldFauna/batch'
import { joint, materials, randomStream, scenery } from '../worldFauna/sculpt'
import type { WorldFaunaContext, WorldFaunaHandle, WorldFaunaRecipe } from '../worldFauna'
import { SEA_LEVEL, type TerrainData } from '../../terrain/generate'
import { sameValue } from '../../terrain/groundTiles'
import type { LeadPlan } from '../../terrain/seaLeads'
import { waterSeaFrozen } from '../../water/params'
import { BEAR_FAMILIES, bearSlide } from './bearFamily'
import { iceOrLand, leadsMoveBears, type EarlierRounds } from './habitat'
import { bearLookAtRest, polarBear, type BearLook } from './polarBear'
import { CAMP, livesBy, Residents, residentWays, samePlans, settledPlanSteps, walkBy, type Resident, type ResidentPlans } from './residents'
import { yetiLookAtRest, yetiSteps, type Yeti, type YetiLook } from './yeti'
import { carryPose, ride, transferTime } from './yetiCarry'
import { coatRadius } from './yetiCrowd'
import { CAMP_COOLDOWN, campContact, cushionCampBounce } from './yetiPassage'
import { coatSlots, yetiCoats } from './yetiCoats'
import { greetingClearance } from '../../npcContact'
import { greetingHands } from './highFive'
import { registerInteraction } from '../../../core/interaction'
import type { Rey } from '../../../vehicles/rey/Rey'
import { campHands, foldKnees, restHands } from './yetiHands'
import { PoseFade } from '../fade'
import { DrumPlay } from './yetiDrumPlay'
import { DRUM } from '../../yetiCamp/drumSite'
import { harpBody, harpGaze, HarpHeld } from './yetiHarpPlay'
import { FROST_AHEAD, harpPoint } from './yetiHarpWalk'
import { atFire, cueFor, gatheringWeight, newYetiCue, type YetiContext } from './yetiLife'
import { welcomeCue } from './yetiGreeting'
import { CampHello } from './reunion'
import { CushionWalk } from './cushionWalk'
import { YETI_FAMILY, YETI_RIDER, type YetiAge } from './yetiSpecies'
import { keystoneCelebrationFor } from '../celebrations'
import { createYetiCelebrationWardrobe, type YetiWardrobeTarget } from './yetiCelebration'

/** How far off a resident is drawn, metres, before the quality level's scale. They are large and pale on a pale world. */
const DRAWN = 230, DRAWN_MOBILE = 150
/** A parked vehicle this near earns a wave, after this many seconds. */
const WAVE_NEAR = greetingProfiles.yeti[0], WAVE_AFTER = 4
/** A bear looks round at a vehicle this near, metres. */
const BEAR_LOOKS = 32
const YETI_BUFFER = 6.5, BEAR_BUFFER = 7

interface Body {
  one?: Resident
  name: string
  root: THREE.Group
  rig: CreatureRig
  pose: CreaturePose
  member: CreatureMember
  shade: THREE.Mesh
  phase: number
  home: number
  shieldState: CreatureShieldState
  shieldVisual?: CreatureShieldVisual
  lastPulse?: number
  shield: { offsetX: number; offsetY: number; rx: number; ry: number; rz: number; radius: number }
  /** Share of the greeting carried from the previous frame. */
  warmth: number
  noticeAt?: number
  tiltWeight: number
  reply: GreetingReply
  campWeight?: number
  caveVillager?: CaveVillagerSpec
  yeti?: Yeti & { look: YetiLook; age: YetiAge | 'baby'; carries: boolean }
  bear?: ReturnType<typeof polarBear> & { look: BearLook & { gazeAt?: number }; kind: string; slideAt: (time: number) => number }
}

export interface GlacialResidentsHandle extends WorldFaunaHandle {
  /** After somebody shaped the world (cast.ts). They plan again on it, and live on where that comes out the same. */
  stays(ctx: WorldFaunaContext, spared: () => boolean, untouched?: EarlierRounds['untouched']): Generator<SliceStep, boolean>
  campObstacles?: () => readonly import('../../Terrain').TerrainStaticObstacle[] | undefined
  /** The plans and every resident's live pose, for tools, the lab and tests. */
  residents: Residents
  plans: ResidentPlans
  readonly group: THREE.Group
  readonly shownSeconds: number
  /** The fire can still be in range after the walkers stop updating. */
  readonly gatheringState: 'hidden' | 'present'
  /** Metres until the family stops updating on this device. */
  readonly gatheringMargin: number
  /** The same turn and vowel that the visible family is acting out. */
  readonly speech?: Readonly<YetiSpeechCue>
  /** The turn at the ice harp, for the camp that draws the harp, its frost and its sound (#1437). */
  readonly harp?: Readonly<HarpHeld>
  readonly drum?: DrumPlay
  /** Write the visible mouth in the same world image as the resident. */
  mouth(index: number, out: THREE.Vector3): boolean
  /** Final rig poses, including the child only while out of the sling. */
  visitYetiFeet?(visit: (pose: CreaturePose, scale: number, slot: number) => void, outdoors?: boolean): void
  /** Triangles in the near, middle and far forms of every resident together. */
  triangles: readonly number[]
}

const smooth = THREE.MathUtils.smoothstep

// A soft patch of shade that travels under a resident: thin legs and pale fur lose the shadow map.
function shadeGeometry() {
  const points: number[] = [], colors: number[] = [], indices: number[] = []
  const rings = 4, segments = 16
  for (let i = 0; i <= rings; i++) {
    const r = i / rings
    for (let j = 0; j < segments; j++) {
      const a = j * Math.PI * 2 / segments
      points.push(r * Math.cos(a), 0, r * Math.sin(a))
      // Snow shade is blue and plain to see. At a third of this the first frames showed animals floating.
      colors.push(.05, .1, .2, .58 * (1 - r * r) ** 1.5)
      if (i) {
        const n = segments * i + j, next = segments * i + (j + 1) % segments
        indices.push(n - segments, next, n, next, n - segments, next - segments)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4))
  geometry.setIndex(indices)
  return geometry
}

/**
 * Lay a shade patch on the ground under an animal. The patch hangs from the animal's root, which
 * stands upright, so on a slope a flat patch is half buried uphill and in the air downhill.
 */
function layShade(patch: THREE.Mesh, pose: CreaturePose, ground: CreatureGround): void {
  const d = .7, { x, z, hx, hz } = pose
  const ahead = ground(x + hx * d, z + hz * d) - ground(x - hx * d, z - hz * d)
  // The animal's right is (-hz, hx).
  const right = ground(x - hz * d, z + hx * d) - ground(x + hz * d, z - hx * d)
  patch.rotation.set(Math.atan2(-right, 2 * d), 0, Math.atan2(ahead, 2 * d))
}

/** A straight and level walk at a gait's own pace, fourteen strides of it. */
function onTheFlat({ spec: { scale } }: CreatureMember, gait: GaitSpec): CreatureLeg {
  const n = 225, length = 14 * gait.stride * scale, ds = length / (n - 1)
  return legOn({
    n, ds, length, x: Float64Array.from({ length: n }, (_, i) => i * ds), z: new Float64Array(n),
    hx: new Float64Array(n).fill(1), hz: new Float64Array(n), u: new Float64Array(n),
  }, gait, scale, gait.speed * scale, 0)
}

/** Plans made to learn whether a family stays, for the family that is made next when it does not. */
const planned = new WeakMap<TerrainData, {
  leads: LeadPlan | null | undefined; plans: ResidentPlans; waiting: ReturnType<Residents['crossing']>
}>()

/** The heights that were read once, as the family was built: under its camp and its fishing holes, and along the bears' ways, where they slide. */
function footings(plans: ResidentPlans, ground: CreatureGround): number[] {
  const out: number[] = [], camp = plans.gathering?.hearth
  if (camp) for (let x = -CAMP; x <= CAMP; x += 2) for (let z = -CAMP; z <= CAMP; z += 2) if (Math.hypot(x, z) <= CAMP + 2) out.push(ground(camp.x + x, camp.z + z))
  for (const hole of plans.holes) if (hole) out.push(ground(hole.x, hole.z))
  for (const { members } of plans.bearPlan.groups) for (const { legs } of members) for (const { path } of legs) {
    for (let i = 0; i < path.n; i += Math.max(1, Math.round(1 / path.ds))) out.push(ground(path.x[i], path.z[i]))
  }
  return out
}

export function createGlacialResidents(ctx: WorldFaunaContext): GlacialResidentsHandle {
  return drain(glacialResidentSteps(ctx))
}

/** `createGlacialResidents`, a piece at a time (#866). Closed early, it takes back the residents it had made. */
export function* glacialResidentSteps(ctx: WorldFaunaContext): Generator<SliceStep, GlacialResidentsHandle> {
  const partial = { drop: () => {} }
  let whole = false
  try {
    const family = yield* buildResidents(partial, ctx)
    whole = true
    return family
  } finally {
    if (!whole) partial.drop()
  }
}

function* buildResidents(partial: { drop: () => void }, ctx: WorldFaunaContext): Generator<SliceStep, GlacialResidentsHandle> {
  const { game, sampler, data } = ctx, { scene, camera } = game as Game
  const wrapSize = data.size > 0 && Number.isFinite(data.size) ? data.size : 0
  const profile = resolvedQualityProfile()
  const mobile = profile === 'mobile'
  const seed = worldSeed.value
  const land = (x: number, z: number) => sampler.heightAt(x, z)
  const known = planned.get(data)
  planned.delete(data)
  const same = known && known.leads === ctx.leads ? known : undefined
  const plans = same?.plans ?? (yield* plannedAhead(ctx, 'residents', () => settledPlanSteps(ctx, residentLinger.value)))
  const standing = footings(plans, land)
  let leads = ctx.leads
  const residents = new Residents(plans, sampler, wrapSize, same?.waiting)
  const gathering = plans.gathering
  const exchange = gathering ? createYetiSpeechCue() : undefined
  const singing = gathering && createSingingPose(gathering)
  const harp = residents.harp
  const drum = gathering && new DrumPlay(gathering, land)
  let arms: PoseFade | undefined
  const mallet = harp && new HarpHeld(harp)
  const context: YetiContext = { gathering, hour: 0, settled: 0 }
  const group = joint(scene, 'Glacial residents')
  freezeMatrix(group)
  const palette = keepsake('coat', () => materials(mobile, true))
  const batch = new FaunaBatch()
  const coat = { mobile, palette, batch, random: randomStream(seed ^ 0x1012a) }
  const poses = randomStream(seed ^ 0x1012b)
  const shade = shadeGeometry()
  const haunches = groundDisc(r => .43 * (1 - r * r) ** 2)
  const shadeMaterial = keepsake('shade', () => footShade(mobile))
  const homes = [plans.yeti, ...plans.bears].map(home => home ? { x: home.x, z: home.z, radius: home.spec.home.radius } : undefined)
  const cavern = findYetiHomeCavern(data)
  const cavePlan = gathering && planCaveVillagers(cavern)
  const caveHomeIdx = homes.length
  if (cavePlan) homes.push({ x: cavePlan.hearthX, z: cavePlan.hearthZ, radius: cavePlan.radius })
  const bodies: Body[] = []
  // Until `dispose` can take it all back.
  partial.drop = () => {
    group.removeFromParent()
    for (const b of bodies) { unregisterAcrossWater(b.shade); b.yeti?.pack?.dispose() }
    batch.dispose()
    shade.dispose(); shadeMaterial.dispose(); palette.dispose()
    residents.dispose()
    group.clear()
  }
  const body = (name: string, member: CreatureMember, home: number, width: number, length: number): Body => {
    const root = joint(group, name)
    root.visible = false
    root.scale.setScalar(member.spec.scale)
    const patch = new THREE.Mesh(home === 0 ? haunches : shade, shadeMaterial)
    patch.name = `${name} shade`
    patch.position.y = .014
    patch.scale.set(length, 1, width)
    root.add(patch)
    registerAcrossWater(patch, 'above')
    const made: Body = {
      name, root, member, home, warmth: 0, tiltWeight: 0, shade: patch, phase: poses() * 36, pose: newCreaturePose(member.spec.species.legs.length),
      reply: new GreetingReply('yeti', bodies.length),
      rig: undefined as unknown as CreatureRig, shieldState: createCreatureShieldState(),
      shield: { offsetX: 0, offsetY: 1.2 * member.spec.scale, rx: 1, ry: 1.4, rz: 1, radius: 1 },
    }
    bodies.push(made)
    return made
  }
  const yetiVariant = yetiLook.value, bearVariant = bearLook.value
  // The Yeti wears long hair at the budget the setting names. The bears keep their short coat, built lean.
  const shaggy = { ...coat, detail: yetiDetail.value, lockWidth: yetiLockWidth.value }
  const cut = [yetiVariant, shaggy.detail, shaggy.lockWidth, seed].join()
  for (const one of residents.yeti) {
    const info = YETI_FAMILY[one.index], made = body(info.name, one.member, 0, .62, .5)
    made.one = one
    const dress = () => yetiSteps({ ...shaggy, carries: info.carries, random: randomStream(seed ^ info.salt) }, made.root, info.age, yetiVariant, one.member.spec.species.legs, trunkHeight(one.member))
    // Walkers of one age wear one body and one combed coat (#1113): size is on the root, and each keeps its own joints.
    // The carrier's coat is cut for the sling, so it is made by itself.
    const built = yield* batch.alikeSteps(`yeti ${info.carries ? 'with a sling' : info.age} ${cut}`, dress)
    made.rig = built.rig
    const look = yetiLookAtRest()
    if (gathering) look.cue = newYetiCue()
    made.yeti = { ...built, look, age: info.age, carries: Boolean(info.carries) }
    yield
  }
  // The smallest rides. It has a body and a pose of its own, and no round: it goes where its carrier does.
  const carrier = bodies.find(b => b.yeti?.carries)
  const fullCoats = yetiCoats(bodies, carrier)
  let rider: Body | undefined
  if (carrier) {
    const member: CreatureMember = { spec: { species: YETI_RIDER.species, scale: YETI_RIDER.scale, lag: 0, side: 0 }, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: YETI_RIDER.salt }
    rider = body(YETI_RIDER.name, member, 0, .62, .5)
    const { root } = rider
    const built = yield* batch.alikeSteps(`yeti baby ${cut}`, () => yetiSteps({ ...shaggy, random: randomStream(seed ^ YETI_RIDER.salt) }, root, 'baby', yetiVariant, member.spec.species.legs, trunkHeight(member)))
    rider.rig = built.rig
    rider.yeti = { ...built, look: yetiLookAtRest(), age: 'baby', carries: false }
    yield
  }
  // Active indoor Yeti cavern villagers (#1272), reusing the exact same batched wardrobe & coat materials.
  const caveVillagerBodies: Body[] = []
  if (cavePlan) {
    for (const v of cavePlan.villagers) {
      const made = body(v.name, v.member, caveHomeIdx, .62, .5)
      made.caveVillager = v
      const dress = () => yetiSteps({ ...shaggy, random: randomStream(seed ^ v.salt) }, made.root, v.age, yetiVariant, v.member.spec.species.legs, trunkHeight(v.member))
      const built = yield* batch.alikeSteps(`yeti ${v.age} ${cut}`, dress)
      made.rig = built.rig
      made.yeti = { ...built, look: yetiLookAtRest(), age: v.age, carries: false }
      caveVillagerBodies.push(made)
      yield
    }
  }
  for (const one of residents.bears) {
    const info = BEAR_FAMILIES[one.group][one.index], made = body(info.name, one.member, 1 + one.group, .7, 1.25)
    made.one = one
    // A patch five centimetres above the ice tints the whole far heel blue.
    // Keep the shade under the cream fur, at the level of the black pads.
    made.shade.position.y = .01
    const built = batch.alike(`bear ${[info.salt, bearVariant, seed].join()}`,
      () => polarBear({ ...coat, random: randomStream(seed ^ info.salt) }, made.root, info.kind, bearVariant, one.member.spec.species.legs, trunkHeight(one.member)))
    made.rig = built.rig
    const solidIce = (x: number, z: number) => land(x, z) < SEA_LEVEL && ctx.liquidHeightAt(x, z) === -Infinity
    const slideAt = bearSlide(one.plan.groups[one.group], one.index, one.ground, solidIce)
    made.bear = { ...built, kind: info.kind, look: bearLookAtRest(), slideAt }
    yield
  }
  // The hole each bear group fishes at: still dark water in a ring of slush, smaller than a wheel.
  const holeMaterial = keepsake('fishing hole', () => scenery(new THREE.MeshStandardNodeMaterial({
    vertexColors: true, roughness: .18, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3,
  }), mobile))
  const holes: THREE.Mesh[] = []
  for (const [g, hole] of plans.holes.entries()) {
    if (!hole) continue
    const mesh = new THREE.Mesh(holeGeometry(randomStream(seed ^ (0x401e + g))), holeMaterial)
    mesh.name = 'Fishing hole'
    mesh.position.set(hole.x, iceOrLand(land(hole.x, hole.z)) + .015, hole.z)
    mesh.userData.home = 1 + g
    group.add(mesh)
    registerAcrossWater(mesh, 'above')
    holes.push(mesh)
  }
  const drawnTo = () => (mobile ? DRAWN_MOBILE : DRAWN) * faunaRange.value
  const from = (at: { x: number; z: number }, eye: { x: number; z: number }) => wrapSize
    ? Math.hypot(nearestImage(at.x, eye.x, wrapSize) - eye.x, nearestImage(at.z, eye.z, wrapSize) - eye.z) : Math.hypot(at.x - eye.x, at.z - eye.z)
  const farHoles = new FarGroup('Fishing holes', () => holes, eye => Math.min(Infinity, ...holes.map(hole => from(hole.position, eye))),
    eye => holes.some(hole => { const home = homes[hole.userData.home as number]!; return from(home, eye) < drawnTo() + home.radius + 12 }), 'there')
  batch.build(group, palette.fur, palette.polished, !mobile)

  // Keystone species global holiday wardrobe (#1264): built while skeletons stand in rest pose.
  const wardrobeTargets: YetiWardrobeTarget[] = []
  let yetiOrd = 0
  for (const b of bodies) {
    if (!b.yeti) continue
    wardrobeTargets.push({
      index: b.one ? b.one.index : yetiOrd,
      name: b.name,
      root: b.root,
      bones: b.yeti.bones,
      look: b.yeti.look,
      age: b.yeti.age,
      carries: b.yeti.carries,
      seed: b.member.seed,
    })
    yetiOrd++
  }
  const celebrationWardrobe = createYetiCelebrationWardrobe(
    group,
    wardrobeTargets,
    keystoneCelebrationFor('glacial-yeti'),
    mobile,
    true,
  )

  // Shields, as every protected animal has (creatures/shield.ts): one pooled visual, warmed under cover.
  const shieldPool: CreatureShieldVisual[] = [new CreatureShieldVisual(scene)]
  shieldPool[0].resetForPool()
  let disposed = false, shieldWarmPending = false
  const acquireShield = () => { const pooled = shieldPool.pop(); if (pooled) { pooled.activateFromPool(); return pooled } return new CreatureShieldVisual(scene) }
  const releaseShield = (visual: CreatureShieldVisual) => { if (shieldPool.length < 2) { visual.resetForPool(); shieldPool.push(visual) } else visual.dispose() }
  const hideShield = (b: Body) => { if (b.shieldVisual) { releaseShield(b.shieldVisual); b.shieldVisual = undefined } }
  const shieldActor: ShieldActor = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false }
  const bounce = createShieldBounce()
  const cooldowns = new Map<number, number>()
  const placeShield = (b: Body) => {
    const p = b.pose, cy = Math.cos(p.yaw), sy = Math.sin(p.yaw)
    shieldActor.x = p.x + b.shield.offsetX * cy
    shieldActor.y = p.y + b.shield.offsetY
    shieldActor.z = p.z - b.shield.offsetX * sy
    shieldActor.radius = b.shield.radius
    const player = scene.userData.playerVehicleCache?.active
    // Include the whole greeting party, even when the carrier is still
    // crossing the aisle. Other wildlife keeps its ordinary impact effects.
    shieldActor.suppressPulse = !!(b.yeti && player?.inYetiReunion &&
      (b.one?.greeting || b.root.position.distanceToSquared(player.object.position) < WAVE_NEAR * WAVE_NEAR))
  }
  const fallbackSpeed = (id: number) => residents.speedOf(id)

  const delivery = gathering ? new CushionWalk(scene, group, gathering, residents.yeti, plans.harp?.player.index) : undefined
  const warmSkins = function* (): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    yield greetings.sparks
    if (delivery) {
      yield delivery.mesh
      yield delivery.gift
    }
    const festiveWarm = celebrationWardrobe.warmMesh()
    if (festiveWarm) yield festiveWarm
    // The middle pack shares the near cloth. The far pack uses plain wool.
    if (carrier?.yeti?.pack) yield* carrier.yeti.pack.meshes.slice(1)
  }
  const warmMeshes = function* (): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* warmSkins()
    if (carrier?.yeti?.pack) yield carrier.yeti.pack.meshes[0]
    if (bodies.length) yield bodies[0].shade
    yield* holes
    const warm = shieldPool[0]
    if (warm) { warm.prepareForWarm(camera); shieldWarmPending = true; yield warm.mesh }
  }
  const warmUp = { precompileLongestMeshes: warmSkins, precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes, farGroups: () => holes.length ? [farHoles] : [], dispose() {} }
  const warming = typeof (game as Game).add === 'function'
  if (warming) (game as Game).add(warmUp, 'Glacial residents warm-up')
  markStaticCurveTree(group)

  const unhear = onDisturbance((x, y, z, radius, _source, kind) => {
    if (disposed || kind !== DISTURBANCE_LASER || game.isPaused || !(faunaShield.value > 0)) return
    for (const b of bodies) {
      if (!b.root.visible) continue
      placeShield(b)
      absorbCreatureShieldLaser(b.shieldState, shieldActor, x, y, z, radius, last, wrapSize)
    }
  })
  let shotDt = 1 / 60, shotNow = 0
  const scanShot = (x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
    for (const b of bodies) {
      if (!b.root.visible) continue
      placeShield(b)
      absorbCreatureShieldShot(b.shieldState, shieldActor, x, y, z, vx, vy, vz, shotDt, shotNow, wrapSize)
    }
  }

  const stormy = params.get('weather.storminess')
  const self: WorldPerson = { id: 0, x: 0, y: 0, z: 0 }, alone = [self]
  const previous = camera.position.clone()
  const offset = homes.map(() => ({ x: 0, z: 0, near: false }))
  let gatheringMargin = 0
  let shown = Number.NaN, last = 0, selfReady = false, waver = -1, waveSince = -Infinity
  // Walking eases through clock corrections. The mixer and mouths must take
  // the correction together, but a paused redraw keeps the last vowel.
  let voiceTime = Number.NaN
  /** How far down from the woven seat the smallest is, 0 riding to 1 on the snow. */
  let down = 0

  /** Whom a resident looks at: the nearest slow or parked person in `reach`, and how warmly, 0 to 1. */
  const guestOf = (b: Body, people: readonly WorldPerson[], reach: number, out: { x: number; z: number; id: number }) => {
    let best = reach
    for (const person of people) {
      if (!Number.isFinite(person.x + person.z) || residents.speedOf(person.id) > 3.2) continue
      const x = wrapSize ? nearestImage(person.x, b.pose.x, wrapSize) : person.x, z = wrapSize ? nearestImage(person.z, b.pose.z, wrapSize) : person.z
      const d = Math.hypot(x - b.pose.x, z - b.pose.z)
      if (d > 2.5 && d < best) { best = d; out.x = x; out.z = z; out.id = person.id }
    }
    return best < reach ? smooth(reach - best, 0, reach * .6) : 0
  }
  const guest = { x: 0, z: 0, id: 0 }
  const hello = new CampHello()

  // Eligibility changes in a single frame when a driver brakes or a resident
  // starts walking. Let the body take one stride to lift or lower its head.
  // Only the weight lingers. The shared guest coordinates belong to this frame.
  const greet = (b: Body, target: number, dt: number) => {
    const walk = b.member.spec.species.walk
    const step = dt * walk.speed / walk.stride
    b.warmth += THREE.MathUtils.clamp(target - b.warmth, -step, step)
    return b.warmth
  }
  const turnTo = (b: Body, x: number, z: number) => {
    if (wrapSize) {
      x = nearestImage(x, b.pose.x, wrapSize)
      z = nearestImage(z, b.pose.z, wrapSize)
    }
    return Math.atan2(-(z - b.pose.z), x - b.pose.x) - b.pose.yaw
  }

  // Choose the visitor before easing. Advancing twice in one frame would make a visiting
  // cub follow two targets and turn twice as fast. Frozen redraws have no elapsed time.
  const attend = (look: { turn: number; gaze?: Gaze; gazeAt?: number }, target: number, limit: number) => {
    const elapsed = look.gazeAt === undefined ? 0 : shown - look.gazeAt
    look.gaze = followGaze(look.gaze, target, limit, elapsed < 0 ? Infinity : elapsed)
    look.gazeAt = shown
    look.turn = look.gaze.head
  }

  function driveYeti(b: Body, t: number, people: readonly WorldPerson[], now: number, huddle: number, dt: number) {
    const one = b.one!, y = b.yeti!, pose = b.pose, look = y.look, age = y.age
    const seated = !pose.moving && atFire(gathering, one.index, pose.x, pose.z, one.spareSeat)
    const at = Math.max(pose.graze, pose.look, pose.rest, pose.drink)
    const bit = (one.member.seed >>> 3) & 1
    // What it does at a place. The old ones sit whenever the family stops. Grown ones sit to rest
    // and some of them wherever the others forage. The young never sit unless everybody is resting.
    let sit = age === 'elder' ? Math.max(pose.rest, pose.graze, bit ? pose.look : 0)
      : age === 'adult' ? Math.max(pose.rest, bit ? pose.graze : 0)
        : pose.rest
    let play = age === 'young' ? Math.max(pose.graze, pose.look) : age === 'adolescent' ? .6 * pose.graze : 0
    // When the weather closes in everyone settles together, heads down, wherever they have stopped.
    sit = Math.max(sit, huddle * at)
    play *= 1 - huddle
    const cruise = one.member.spec.species.walk.speed * one.member.spec.scale
    // By day even a family staying at its seats greets a parked driver.
    // During the evening lesson only a closer visitor interrupts the sign.
    const tune = harp?.player === one.index ? mallet!.prepare(harp.scheduled ? voiceTime : shown) : undefined, busy = tune?.arm ?? 0
    const lesson = seated && gatheringWeight(context.hour, context.sunset) > 0
    let target = pose.moving ? 0 : guestOf(b, people, lesson ? 8 : 40, guest)
    // Give each sitter a beat of its own before looking up from the fire.
    if (target && seated && !lesson) {
      b.noticeAt ??= now + (one.member.seed >>> 0) % 101 / 80
      if (now < b.noticeAt) target = 0
    } else b.noticeAt = undefined
    const warmth = greet(b, target, dt)
    let alert = Math.max(.6 * pose.look * (1 - sit), warmth * (1 - .5 * huddle)), turn = target > .02 ? turnTo(b, guest.x, guest.z) : 0, tilt = 0, wave = 0
    let tiltAtVisitor = false
    if (one.visiting >= 0 && one.trip) {
      const person = people.find(p => p.id === one.visitor)
      if (person) turn = turnTo(b, person.x, person.z)
      alert = Math.max(alert, one.visiting); tilt = one.play * Math.sin(t * .9); play = Math.max(play * (1 - one.visiting), .5 * one.play)
    } else if (target > .3 && !pose.moving && !one.greeting) {
      // A grown one, the nearest to a vehicle that has stopped a while, raises an arm to it.
      // The young tip their heads at it instead.
      const parked = residents.parkedFor(guest.id, now) > WAVE_AFTER && Math.hypot(guest.x - pose.x, guest.z - pose.z) < WAVE_NEAR
      if (age === 'young' || age === 'adolescent') tiltAtVisitor = parked
      else if (!y.carries && !busy && parked && dt > 0 && waver < 0 && now > waveSince + 14) { waver = bodies.indexOf(b); waveSince = now }
    }
    // A driver can start or stop in one frame. Let the youngster finish
    // the tilt on the same slow rhythm as it began.
    b.tiltWeight += THREE.MathUtils.clamp(Number(tiltAtVisitor) - b.tiltWeight, -dt, dt)
    tilt += b.tiltWeight * (1 - one.play) * .8 * Math.sin(t * .55 + b.phase)
    if (waver === bodies.indexOf(b)) {
      const into = now - waveSince
      wave = smooth(into, 0, 1.2) * (1 - smooth(into, 5, 6.4))
      // The first step starts at rest. Let the pose lower the hand as pace rises.
      if (into > 6.4) waver = -1
    }
    if (tune) {
      // Both hands and the eyes belong to the harp until the mallet lies in its rest again.
      turn = THREE.MathUtils.lerp(turn, harpGaze(tune), busy)
      sit *= 1 - busy; huddle *= 1 - busy
      alert = THREE.MathUtils.lerp(alert, 1, busy); tilt *= 1 - busy; wave *= 1 - busy
    }
    const answer = b.reply.sample(now, pose, wrapSize, !!one.greeting || one.visiting >= 0 ||
      !!busy || !!huddle || !!wave || !!greetings.partners[one.index]?.contact || hello.attention(one.index) > 0)
    look.replyBeat = undefined
    if (answer) {
      const bearing = turnTo(b, b.reply.x, b.reply.z) - turn
      turn += answer * Math.atan2(Math.sin(bearing), Math.cos(bearing))
      alert = Math.max(alert, answer)
      if (y.carries || age === 'young') tilt += .35 * answer
      else {
        wave = answer
        look.replyBeat = t * 3.6
      }
    }
    look.alert = alert; look.tilt = tilt; look.wave = wave
    look.pace = Math.min(1, pose.speed / cruise); look.stride = pose.stride
    // A youngster flings both arms out at play. Ease them down as a
    // neighbour approaches, sharing the extra reach between two youngsters.
    if (play > 0) {
      let room = 1
      for (const other of residents.yeti) {
        if (other === one) continue
        const gap = Math.hypot(pose.x - other.pose.x, pose.z - other.pose.z)
          - coatRadius(one.index) - coatRadius(other.index)
        room = Math.min(room, smooth(gap, .1, one.member.spec.scale + other.member.spec.scale))
      }
      play *= room
    }
    look.sit = sit; look.play = play; look.huddle = huddle * at
    // A child that gets up to make room still sits in the first frames of its walk. Take up the pat, or
    // leave it, only while the sit is too shallow for `restHands` to place a palm, or the hand snaps to the snow.
    if (look.pat === undefined || sit <= .45) look.pat = age === 'young' && !seated
    if (y.carries) {
      down = carryPose(look, pose, Boolean(one.trip), dt)
      one.free = down === 0
      look.huddle *= smooth(down, .94, 1)
    }
    if (look.cue) {
      context.carrying = y.carries && down < 1
      const time = y.carries ? transferTime(pose) : Math.min(pose.since, pose.until)
      const ready = y.carries ? 9.34 : 1.6
      // A detour can be booked while both hands are still at the fire.
      // Ease the whole gesture from its current weight, including the lean
      // and gaze, so a change of plan also works halfway through the rise.
      const settled = seated && !one.trip && !one.greeting && one.visiting < 0 ? smooth(time, ready, ready + 2.8)
        * (1 - look.wave) * (1 - warmth) * (1 - look.huddle) : 0
      const weight = b.campWeight ?? settled
      const step = dt / .75
      b.campWeight = weight + THREE.MathUtils.clamp(settled - weight, -step, step)
      context.settled = b.campWeight
      const cue = cueFor(one.index, shown, look.cue, context)
      // Turning to greet a driver lowers the hands, but the singer still has a part.
      singing?.apply(one.index, cue, dt)
      if (cue.sit > 0) {
        look.sit = Math.max(look.sit, cue.sit)
        turn = turn * warmth - cue.turn
        look.alert = Math.max(look.alert, cue.sit)
        // Whoever has the harp before them or at their side looks over to it. Those with their backs to it only listen.
        const heard = harp ? harp.heard(shown, (one.member.seed >>> 5) % 97 / 40) * cue.sit * (1 - warmth) : 0
        if (heard > 0) {
          const way = THREE.MathUtils.euclideanModulo(turnTo(b, harp!.harp.x, harp!.harp.z) + Math.PI, Math.PI * 2) - Math.PI
          turn = THREE.MathUtils.lerp(turn, way, heard * (1 - smooth(Math.abs(way), 1.7, 2.1)))
        }
      }
    }
    if (one.greeting && !one.greeting.delivering && look.cue) {
      const g = one.greeting, attention = welcomeCue(g, look.cue, shown)
      look.wave *= 1 - attention
      look.alert = Math.max(look.alert, attention)
      const glance = shown - g.since
      const aside = g.stage === 'welcome' ? smooth(glance, 2.4, 3) * (1 - smooth(glance, 3.33, 4)) : 0
      if (attention > 0) turn = turnTo(b, g.guest.x, g.guest.z) - .52 * g.side * aside
    }
    const partner = greetings.partners[one.index]
    const walking = one.greeting
    partner.welcome = walking?.lead && walking.leaving === Infinity
      ? walking.stage === 'welcome' ? 'ready' : 'walking' : undefined
    partner.seated = look.sit > .3
    const welcome = gathering && Math.hypot(pose.x - gathering.hearth.x, pose.z - gathering.hearth.z) < 17
      ? hello.attention(one.index) : 0
    look.welcome = welcome
    if (welcome) {
      const way = hello.face(one.index, look, turnTo(b, hello.x, hello.z))
      turn = THREE.MathUtils.lerp(turn, way, welcome)
    }
    // The gift bearer cradles the parcel. A small glance toward Rey
    // keeps the chin above the bow as he walks round to sit down.
    attend(look, turn, walking?.presenting && walking.stage === 'welcome' ? .18 : .7 + welcome * 1.6)
    // A piece cut short, as by somebody who moves the sun, leaves the arms in the air. They come down from there.
    const eased = harp?.harp.player.index === one.index ? arms ??= new PoseFade(y.bones.arms.flatMap(a => [a.upper, a.lower, a.foot, a.fingers, a.thumb])) : undefined
    eased?.begin(now, tune && harp!.playing ? 'harp' : 'camp')
    if (one.index === DRUM.player && drum && (drum.scheduled || (seated && !one.trip))) {
      // Film frames sample the exact room clock, independent of the family's eased walk clock.
      drum.prepare(drum.scheduled ? voiceTime : shown, pose, look, one.member.legs.length > 0,
        harp?.playing && !harp.scheduled ? harp.drums : undefined)
    }
    y.posture(pose, one.member, look, one.ground)
    if (tune && look.cue) {
      if (look.gaze) look.gaze.chest *= 1 - busy
      harpBody(tune, look.cue, pose, one.member.spec.scale)
    }
    b.shade.position.y = .014 + (one.ground(pose.x, pose.z) - pose.y) / one.member.spec.scale
    applyCreaturePose(b.rig, one.member, pose)
    y.animate(t, look)
    delivery?.bend(one, y.bones)
    const hug = partner.contact?.hug ?? 0
    if (hug) {
      // Bend the legs before the sole solve, then straighten into the lift.
      y.bones.pelvis.position.y -= .34 * hug - .65 * partner.contact!.lift
      y.bones.lumbar.rotation.z -= .16 * hug
    }
    applyCreatureLegs(b.rig, one.member, pose)
    foldKnees(y.bones, one.member.spec.species.legs, look.sit)
    restHands(y.bones, look, pose, t, one.ground)
    if (look.cue) campHands(y.bones, look.cue)
    eased?.carry()
    hello.wave(one.index, y.bones, welcome * (1 - (partner.contact?.weight ?? 0)) * (1 - hug))
    delivery?.hands(one, y.bones, offset[0].x, offset[0].z)
  }

  const glancePose = newCreaturePose(4)
  const approach = (value: number, target: number, step: number) => THREE.MathUtils.clamp(target, value - step, value + step)
  function driveBear(b: Body, t: number, people: readonly WorldPerson[], previousTime = Number.NaN, frozen = false) {
    const one = b.one!, bear = b.bear!, pose = b.pose, look = bear.look, cub = bear.kind === 'cub'
    const hole = plans.holes[one.group]
    // At the place furthest out on the ice the grown bear fishes, flat at the hole, and the cubs play.
    const stop = hole && plans.bearPlan.groups[one.group].stops[hole.stop]
    const fishing = stop && !pose.moving && Math.hypot(pose.x - stop.x, pose.z - stop.z) < 9 ? Math.max(pose.graze, pose.look, pose.rest, pose.drink) : 0
    const bit = (one.member.seed >>> 3) & 1
    const target = pose.moving ? 0 : guestOf(b, people, BEAR_LOOKS, guest)
    // A step aside can interrupt any part of a stop, including a roll or a fishing dip.
    // Only blend consecutive poses. The shield fit, a clock seek and a bear coming
    // back into view all need the current pose immediately. A paused redraw holds it.
    const walk = one.member.spec.species.walk
    const elapsed = look.gazeAt === previousTime ? shown - previousTime : Infinity
    const step = frozen && look.gazeAt !== undefined ? 0 : elapsed >= 0 && elapsed <= .6 ? elapsed * walk.speed / walk.stride : 1
    b.warmth = approach(b.warmth, target, step)
    const warmth = b.warmth
    const fish = cub ? 0 : fishing
    const copy = cub && one.index === 2 ? smooth(pose.since, 2, 3.6) * smooth(pose.until, 1, 3) * pose.graze : 0
    const play = cub ? Math.max(pose.graze * (1 - copy), fishing, one.play) : 0
    const delay = (one.member.seed & 7) * .23, since = pose.since - delay
    const pause = smooth(since, 3, 4.6) * (1 - smooth(since, 8, 10)) * smooth(pose.until, 1, 3)
    const inspect = bear.kind === 'lone' ? pause * (1 - fishing) * (1 - warmth) : 0
    const free = (1 - fishing) * (1 - inspect)
    // Smell the snow before settling into it. The straggler copies the first part a little late.
    const settle = smooth(pose.since, 4, 6)
    const sit = free * (cub ? pose.look : Math.max(pose.look, bit ? 0 : pose.graze * settle))
    const roll = free * (cub || !bit ? 0 : pose.graze * settle * smooth(Math.sin(t * .11 + b.phase), .2, .7))
    const feed = free * (cub ? copy : pose.graze * (1 - roll) * (1 - sit))
    look.slide = pose.moving && !one.trip && waterSeaFrozen.value ? bear.slideAt(shown) : 0
    let alert = Math.max(one.visiting, warmth * (1 - fish) * (1 - roll))
    let turn = target > .02 ? turnTo(b, guest.x, guest.z) : 0
    if (one.visiting >= 0) { const person = people.find(p => p.id === one.visitor); if (person) turn = turnTo(b, person.x, person.z) }
    if (bear.kind === 'mother' && pause > 0 && !one.trip && !fishing) {
      // Keep her head up when she turns from the straggler to the driver.
      alert = Math.max(alert, pause)
      const cub = target <= .02 && residents.bears.find(other => other.group === one.group && other.index === 2)
      if (cub) {
        // The mother is advanced first. Sample her straggler at this same room time.
        creaturePose(cub.plan, cub.group, cub.index, shown, cub.ground, glancePose)
        turn = turnTo(b, glancePose.x, glancePose.z)
      }
    }
    look.fish = approach(look.fish, fish, step)
    look.play = approach(look.play, play, step)
    look.inspect = approach(look.inspect ?? 0, inspect, step)
    look.sit = approach(look.sit, sit, step)
    look.roll = approach(look.roll, roll, step)
    look.rest = approach(look.rest, free * pose.rest, step)
    look.feed = approach(look.feed, feed, step)
    look.alert = approach(look.alert, alert, step)
    attend(look, turn, 2.1)
    const cruise = walk.speed * one.member.spec.scale
    look.pace = Math.min(1, pose.speed / cruise); look.stride = pose.stride
    bear.posture(pose, one.member, look, t, one.ground, hole)
    applyCreaturePose(b.rig, one.member, pose)
    bear.animate(t, look)
    applyCreatureLegs(b.rig, one.member, pose)
    bear.paws(pose, one.member)
  }

  // Copy positions at the horn edge. The emitter can move away before
  // a child or an elder answers. Repeated taps never restart a raised arm.
  const horn = { x: 0, z: 0, at: -Infinity }
  const stopHorn = cavePlan && onWildlifeHorn(at => {
    if (!Number.isFinite(shown) || last - horn.at < 4.6) return
    const x = wrapSize ? nearestImage(at.x, cavePlan.hearthX, wrapSize) : at.x
    const z = wrapSize ? nearestImage(at.z, cavePlan.hearthZ, wrapSize) : at.z
    if (Math.abs(at.y - cavePlan.hearthY) > 7 || Math.hypot(x - cavePlan.hearthX, z - cavePlan.hearthZ) > 29) return
    horn.x = x
    horn.z = z
    horn.at = last
  })

  /** Drive one active indoor Yeti villager inside the grand Glacial home cave (#1272). */
  function driveCaveVillager(b: Body, t: number, people: readonly WorldPerson[], dt: number, sample?: number) {
    const v = b.caveVillager!, y = b.yeti!, pose = b.pose, look = y.look
    // Shield fitting samples poses before the room clock starts. A hidden
    // village keeps that last sample until the first view through the mouth.
    const live = Number.isFinite(shown)
    const state = v.poseAt(live ? shown : t, pose)
    const target = pose.moving ? 0 : guestOf(b, people, 28, guest)
    const warmth = greet(b, target, dt)
    const cruise = v.member.spec.species.walk.speed * v.scale
    const child = v.age === 'young'
    const variation = (v.salt * 37 % 101) / 101
    const delay = (child ? .09 : v.age === 'elder' ? .52 : .24) + .57 * variation
    const elapsed = sample ?? (live ? last - horn.at - delay : -Infinity)
    const response = smooth(elapsed, 0, child ? .42 : .65) * (1 - smooth(elapsed, 2.42 + variation * .43, 3.48))
    const turn = response ? turnTo(b, horn.x, horn.z) : target > .02 ? turnTo(b, guest.x, guest.z) : 0
    look.alert = Math.max(.35, warmth, response)
    look.tilt = state.play * .45 * Math.sin(t * .7 + b.phase)
    const idleWave = child || sample !== undefined ? 0 : .46 * smooth(warmth, .4, .7) * smooth(Math.sin(t * .8 + b.phase), .2, .9)
    look.wave = Math.max(response, idleWave)
    // A continuous local beat keeps a half-raised greeting smooth when a horn interrupts it.
    const beat = (sample ?? last) * (child ? 8.8 : 5.4 + 1.45 * variation) + 6 * variation
    look.replyBeat = beat
    const cue = look.cue ??= newYetiCue()
    cue.lean = look.wave * (.105 + .024 * Math.cos(beat))
    cue.tilt = look.wave * (.16 + .055 * Math.sin(beat - .85))
    look.pace = Math.min(1, pose.speed / Math.max(.1, cruise))
    look.stride = pose.stride
    look.sit = state.sit
    look.play = state.play
    look.huddle = 0
    look.pat = false
    if (live) attend(look, turn, .75)
    y.posture(pose, v.member, look, v.ground)
    b.shade.position.y = .05 + (v.ground(pose.x, pose.z) - pose.y) / v.scale
    applyCreaturePose(b.rig, v.member, pose)
    y.animate(t, look)
    applyCreatureLegs(b.rig, v.member, pose)
    foldKnees(y.bones, v.member.spec.species.legs, look.sit)
    restHands(y.bones, look, pose, t, v.ground)
  }

  /** The smallest: in the woven pack while the family walks, set down beside it at each place. */
  function driveRider(t: number, people: readonly WorldPerson[], dt: number) {
    if (!rider || !carrier?.one) return
    const y = rider.yeti!
    // Let the baby notice a parked visitor even while the adult watches the path.
    const target = guestOf(carrier, people, 40, guest)
    const warmth = greet(rider, target, dt)
    const turn = target > .02 ? turnTo(carrier, guest.x, guest.z) : .56 * Math.sin(t * .4)
    const baby = residents.yeti.length
    const welcome = hello.attention(baby)
    const way = hello.face(baby, y.look, turnTo(carrier, hello.x, hello.z))
    attend(y.look, THREE.MathUtils.lerp(turn, way, welcome), .82 + welcome * 1.4)
    ride(carrier.yeti!, carrier.pose, y, rider.member, rider.pose, y.look, down, land, t, Math.max(warmth, welcome))
    hello.wave(baby, y.bones, welcome)
  }

  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    const eye = camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    if (shieldWarmPending) { shieldWarmPending = false; for (const pooled of shieldPool) pooled.resetForPool() }
    const initialized = Number.isFinite(shown), rawDt = seconds - last, paused = Boolean(game.isPaused)
    // Paused and while an Ultra Shot redraws, everyone holds exactly the pose they had (#796).
    const frozen = initialized && (paused || !(rawDt > 0))
    const dt = frozen ? 0 : rawDt, now = frozen ? last : seconds
    if (!frozen) { last = seconds; previous.copy(eye) }
    const reach = faunaRange.value
    const drawn = drawnTo()
    group.visible = residentsOn.value > 0 && reach > 0
    let anyNear = false
    for (const [h, home] of homes.entries()) {
      const o = offset[h]
      if (!home) { o.near = false; continue }
      // The world wraps: draw each home's residents on the copy of it nearest the eye.
      o.x = wrapSize ? nearestImage(home.x, eye.x, wrapSize) - home.x : 0
      o.z = wrapSize ? nearestImage(home.z, eye.z, wrapSize) - home.z : 0
      const margin = drawn + home.radius + 12 - Math.hypot(home.x + o.x - eye.x, home.z + o.z - eye.z)
      o.near = group.visible && margin > 0 &&
        (h !== caveHomeIdx || !cavern || ctx.interiorVisible?.(cavern) !== false)
      if (h === 0) gatheringMargin = o.near ? margin : 0
      anyNear ||= o.near
    }
    for (const hole of holes) hole.visible = offset[hole.userData.home as number].near && farHoles.mayDraw(eye)
    // The clock goes on with nobody near: whoever pauses and flies up sees them where they are now.
    let previousTime = shown
    if (!frozen) {
      const room = dayNow()
      voiceTime = room
      if (!initialized || !(Math.abs(room - shown) < 20) || !(dt > 0 && dt < .6)) {
        previousTime = Number.NaN
        shown = room
      } else shown += dt * (1 + Math.max(-.5, Math.min(.5, (room - shown - dt) * .5)))
    }
    if (!offset[0].near) residents.waiting?.clear()
    if (!anyNear) {
      context.speech = undefined
      if (!frozen) for (const b of bodies) { b.root.visible = false; hideShield(b) }
      else for (const b of bodies) b.root.visible = false
      batch.sync()
      celebrationWardrobe.sync(keystoneCelebrationFor('glacial-yeti'))
      return
    }
    let people = worldPeople()
    if (!people.length) {
      if (!frozen || !selfReady) { self.x = eye.x; self.y = eye.y; self.z = eye.z; selfReady = true }
      people = alone
    }
    let vehicles = worldVehicles()
    if (!vehicles.length) vehicles = people
    if (!frozen) {
      residents.watch(vehicles, now, dt)
      if (cooldowns.size > 32) for (const [id, at] of cooldowns) if (now - at > 10) cooldowns.delete(id)
      if (dt > 0 && faunaShield.value > 0) { shotDt = dt; shotNow = now; forEachActiveShot(scanShot) }
    }
    const storm = typeof stormy?.value === 'number' ? stormy.value : 0
    const huddle = smooth(storm, .55, .8)
    const near2 = residentNear.value ** 2, mid2 = residentMid.value ** 2
    const t = shown % 3600
    if (!frozen && offset[0].near) plans.syncCamp?.()
    if (offset[0].near && gathering && exchange && plans.yeti) {
      context.hour = hourWhere(plans.yeti.x, data.size, shown)
      context.sunset = daylightWhere(plans.yeti.z, data.size, shown).sunset
      context.speech = yetiSpeechAt(gathering.seed, voiceTime + gathering.phase, exchange)
    } else {
      context.speech = undefined
    }
    if (gathering && !frozen) {
      const player = scene.userData.playerVehicleCache?.active
      const p = player?.kind === 'rey' && !player.zorbed && !player.isHoverboarding ? player.object.position : undefined
      const x = p ? p.x - offset[0].x : 0, z = p ? p.z - offset[0].z : 0
      hello.update(Math.min(.1, dt), !!p && Math.hypot(x - gathering.hearth.x, z - gathering.hearth.z) < 16 &&
        Math.abs(p.y - gathering.hearth.y) < 4, x, z)
    }
    if (offset[0].near) for (const b of bodies) {
      if (!b.yeti || !b.one) continue
      b.pose = b.one.pose
      residents.advance(b.one, shown, now, people, vehicles, frozen)
    }
    if (!frozen && offset[0].near) delivery?.update(shown, offset[0].x, offset[0].z)
    // Nobody talks over the harp. Asked once its player has been placed, or a paused redraw would shut a mouth that was open.
    if (harp?.hush(shown)) context.speech = undefined
    if (offset[0].near) singing?.sample(voiceTime, residents.yeti, gatheringWeight(context.hour, context.sunset) > 0 && !harp?.hush(shown))
    drum?.reset()
    mallet?.reset()
    const selected = offset[0].near ? fullCoats(camera, offset[0], near2, coatSlots(profile, qualityBudget(profile))) : undefined
    for (const b of bodies) {
      const o = offset[b.home], one = b.one
      if (!one || !o.near) { if (one) { b.root.visible = false; if (!frozen) hideShield(b) } continue }
      b.pose = one.pose
      if (!b.yeti) residents.advance(one, shown, now, people, vehicles, frozen)
      const pose = one.pose
      // The director owns the drummer's mark for the take, even during a planned walk.
      const drummer = b.yeti && one.index === DRUM.player ? drum : undefined
      if (drummer?.scheduled && drummer.part.notes.length && gathering) {
        standPose(one.member, gathering.seats[DRUM.player], one.ground, pose)
        settlePose(one.member, one.ground, pose)
      }
      const harpist = b.yeti && harp?.player === one.index ? mallet : undefined
      if (harpist?.turn.scheduled) {
        standPose(one.member, harpist.mark, one.ground, pose)
        settlePose(one.member, one.ground, pose)
      }
      const distance = (pose.x + o.x - eye.x) ** 2 + (pose.y - eye.y) ** 2 + (pose.z + o.z - eye.z) ** 2
      b.root.visible = distance < drawn * drawn
      b.root.userData.dist2 = distance
      b.root.userData.level = distance > mid2 ? 2 : distance > near2 ? 1 : 0
      if (b.yeti && b.root.userData.level === 0 && !selected?.includes(b)) b.root.userData.level = 1
      if (!b.root.visible) { if (!frozen) hideShield(b); continue }
      if (b.yeti) {
        driveYeti(b, t + b.phase, people, now, huddle, dt)
        // A greeting must not pull a hand off its shaft. Solve before world wrapping.
        drummer?.grip(b.yeti.bones)
        harpist?.grip(b.yeti.bones)
      } else driveBear(b, t + b.phase, people, previousTime, frozen)
      b.root.position.x += o.x; b.root.position.z += o.z
      b.shade.visible = b.root.userData.level < 2
      if (b.shade.visible) layShade(b.shade, pose, one.ground)
      if (!paused) syncShield(b, o, dt, now, vehicles, mobile || distance > 60 * 60)
    }
    if (rider && carrier) {
      rider.root.visible = carrier.root.visible
      rider.root.userData.dist2 = carrier.root.userData.dist2
      rider.root.userData.level = carrier.root.userData.level
      if (rider.root.visible) {
        driveRider(t, people, dt)
        rider.root.position.x += offset[0].x; rider.root.position.z += offset[0].z
        rider.shade.visible = down > .83 && rider.root.userData.level < 2
        if (rider.shade.visible) layShade(rider.shade, rider.pose, land)
        // Protect the baby independently as soon as it leaves the pack.
        if (!paused && down > .24) syncShield(rider, offset[0], dt, now, vehicles, true)
        else hideShield(rider)
      } else hideShield(rider)
    }
    if (caveVillagerBodies.length) {
      const co = offset[caveHomeIdx]
      for (const b of caveVillagerBodies) {
        if (!co?.near) { b.root.visible = false; if (!frozen) hideShield(b); continue }
        driveCaveVillager(b, t + b.phase, people, dt)
        const pose = b.pose
        const distance = (pose.x + co.x - eye.x) ** 2 + (pose.y - eye.y) ** 2 + (pose.z + co.z - eye.z) ** 2
        b.root.visible = distance < drawn * drawn
        b.root.userData.dist2 = distance
        b.root.userData.level = distance > mid2 ? 2 : distance > near2 ? 1 : 0
        if (!b.root.visible) { if (!frozen) hideShield(b); continue }
        b.root.position.x += co.x
        b.root.position.z += co.z
        b.shade.visible = b.root.userData.level < 2
        if (b.shade.visible) layShade(b.shade, pose, b.caveVillager!.ground)
        if (!paused) syncShield(b, co, dt, now, vehicles, mobile || distance > 60 * 60)
      }
    }
    greetings.update()
    batch.sync()
    celebrationWardrobe.sync(keystoneCelebrationFor('glacial-yeti'))
  }

  const touching: WorldPerson[] = []
  function syncShield(b: Body, o: { x: number; z: number }, dt: number, now: number, vehicles: readonly WorldPerson[], cheap: boolean) {
    if (!(faunaShield.value > 0)) { hideShield(b); return }
    placeShield(b)
    // A welcome at arm's length needs the same hull check as the aisle.
    // The broad wildlife shield alone can knock a stationary guest away.
    const camp = gathering && (b.one?.greeting ||
      (b.pose.x - gathering.hearth.x) ** 2 + (b.pose.z - gathering.hearth.z) ** 2 < 36)
    const player = scene.userData.playerVehicleCache?.active
    const pedestrian = player?.kind === 'rey' && !player.zorbed && !player.isHoverboarding
    if (b.yeti && (camp || pedestrian)) {
      const { species, scale } = b.member.spec
      touching.length = 0
      const height = b.shield.offsetY + b.shield.ry
      for (const car of vehicles) {
        if (pedestrian && car.chassis === player.body && greetingClearance(b.root, player.rig.object,
          (car.vx ?? 0) ** 2 + (car.vz ?? 0) ** 2, (car.x - b.root.position.x) ** 2 + (car.z - b.root.position.z) ** 2,
          species.radius * scale)) continue
        if (!camp || campContact(car, b.pose, species.radius * scale, height, gathering, wrapSize, b.one?.crossingMouth)) touching.push(car)
      }
      vehicles = touching
    }
    const bounced = stepCreatureShield(b.shieldState, shieldActor, vehicles, now, faunaShieldBounce.value, bounce,
      fallbackSpeed, cooldowns, wrapSize, camp && vehicles === touching ? CAMP_COOLDOWN : undefined)
    if (bounced) {
      if (camp && vehicles === touching) cushionCampBounce(bounce, touching)
      deflectVehicle(bounce.vehicleId, bounce.vx, bounce.vy, bounce.vz, bounce.wx, bounce.wy, bounce.wz)
    }
    if (shieldActor.suppressPulse) {
      // Retire a flash already on screen and consume any pending hit so
      // it cannot replay when Rey leaves the fire.
      b.lastPulse = b.shieldState.pulseSeq
      hideShield(b)
      return
    }
    const pulsed = b.shieldState.pulseSeq > (b.lastPulse ?? 0)
    if (!pulsed && !b.shieldVisual) return
    if (pulsed) b.lastPulse = b.shieldState.pulseSeq
    const visual = b.shieldVisual ??= acquireShield()
    visual.update(dt, now, b.shieldState, shieldActor.x + o.x, shieldActor.y, shieldActor.z + o.z, b.shield.rx, b.shield.ry, b.shield.rz, b.pose.yaw, cheap)
    if (!visual.mesh.visible) { releaseShield(visual); b.shieldVisual = undefined }
  }

  // Minimap marks for the large wildlife (#799): the family clusters into one Yeti mark, each bear group into one bear.
  const mark: WildlifeMark = { x: 0, z: 0, heading: 0, kind: 'yeti', groupId: 60 }
  const scratch = newCreaturePose(4)
  const flat = () => 0
  // Four feet in the scratch pose are enough for anybody: a Yeti fills the first two.
  const whereabouts = (one: Resident, live: boolean, t: number, ground: (x: number, z: number) => number) => {
    if (live) return one.pose
    creaturePose(one.plan, one.group, one.index, t, ground, scratch)
    return scratch
  }
  const unregisterMarks = registerWildlifeMarkSource(emit => {
    if (!(residentsOn.value > 0)) return
    const t = Number.isFinite(shown) ? shown : dayNow()
    for (const b of bodies) {
      if (!b.one) continue
      const p = whereabouts(b.one, b.root.visible, t, flat)
      mark.x = p.x; mark.z = p.z; mark.heading = p.yaw
      mark.kind = b.yeti ? 'yeti' : 'bear'; mark.groupId = b.yeti ? 60 : 70 + b.one.group
      emit(mark)
    }
  })
  // Everyone is in the neutral wildlife registry (#795), so bots keep a respectful distance and the
  // field guide (#885) finds a page for each by its id.
  const family = bodies.filter(b => b.yeti && b.one)
  const greetings = greetingHands(scene, group, family.map(b => b.yeti!.bones))
  const stopGreetings = greetings.partners.map((partner, i) => registerInteraction(scene, {
    root: partner.root, range: 2.1,
    prompt(driver) {
      if (partner.contact || partner.welcome === 'walking' || family[i].yeti!.carries) return
      if (driver.kind === 'rey') return (driver as Rey).canHighFive ? 'High-five Yeti' : undefined
      if (waver < 0) return 'Greet Yeti'
    },
    use(driver) {
      if (driver.kind === 'rey') (driver as Rey).greetYeti({ partner })
      else { waver = bodies.indexOf(family[i]); waveSince = last }
    },
  }))
  const unregisterWildlife = registerWildlifeSource((visit, refX, refZ, queryRadius, wrap) => {
    if (!(residentsOn.value > 0) || !(faunaRange.value > 0)) return
    const bounded = refX != null && refZ != null && queryRadius != null
    const t = Number.isFinite(shown) ? shown : dayNow()
    for (const b of bodies) {
      const one = b.one
      if (!one) continue
      const home = homes[b.home]!
      if (bounded) {
        const hx = wrap ? nearestImage(home.x, refX, wrap) : home.x, hz = wrap ? nearestImage(home.z, refZ, wrap) : home.z
        if ((hx - refX) ** 2 + (hz - refZ) ** 2 > (queryRadius + home.radius + 16) ** 2) continue
      }
      const p = whereabouts(one, b.root.visible, t, one.ground)
      const buffer = b.yeti ? YETI_BUFFER : BEAR_BUFFER
      if (bounded) {
        const wx = wrap ? nearestImage(p.x, refX, wrap) : p.x, wz = wrap ? nearestImage(p.z, refZ, wrap) : p.z
        if ((wx - refX) ** 2 + (wz - refZ) ** 2 > (queryRadius + buffer) ** 2) continue
      }
      visit(p.x, p.y, p.z, b.shield.radius, buffer, b.yeti ? 'glacial-yeti' : 'glacial-polar-bear', b.yeti ? 'a Yeti family' : 'polar bears', !one.trip, b.yeti ? WAVE_NEAR : BEAR_LOOKS)
    }
  })

  function dispose() {
    if (disposed) return
    disposed = true
    greetings.dispose()
    for (const stop of stopGreetings) stop()
    delivery?.dispose()
    unregisterMarks(); unregisterWildlife(); unhear()
    group.removeFromParent()
    if (warming) (game as Game).remove(warmUp)
    carrier?.yeti?.pack?.dispose()
    celebrationWardrobe.dispose()
    batch.dispose()
    for (const b of bodies) { unregisterAcrossWater(b.shade); b.shieldVisual?.dispose(); b.shieldVisual = undefined }
    farHoles.dispose()
    for (const hole of holes) unregisterAcrossWater(hole)
    for (const pooled of shieldPool) pooled.dispose()
    shieldPool.length = 0
    cooldowns.clear()
    retire(group)
    group.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose() })
    palette.dispose(); shadeMaterial.dispose(); holeMaterial.dispose()
    stopHorn?.()
    residents.dispose()
    bodies.length = 0
    group.clear()
  }

  partial.drop = dispose
  yield
  // Finish the first set in small pieces before the camp lights the family.
  // A change of celebration after entry uses the same pieces in play.
  yield* celebrationWardrobe.preparation.steps()
  yield

  // Fit each one's shield to its whole posed outline: standing, turned, seated and arm raised, at every part of its
  // stride, a bear at every place of its round, and the young with their arms flung up at play.
  // A family made again after a brush stroke keeps the shields that would come out the same (#1504).
  const { fits } = keepsake('shields', () => ({ fits: new Map<string, { of: readonly unknown[]; shield: Body['shield'] }>(), dispose() {} }))
  for (const b of bodies) {
    const one = b.one
    if (b.caveVillager) {
      const samples = [0, .35, .86, 1.28, 1.65, 3].map(t => () => driveCaveVillager(b, t, [], 0, t))
      const fitted = batch.fitEllipsoid(b.root, samples)
      if (fitted) b.root.userData.shieldBounds = b.shield = fitted
      continue
    }
    if (!one) continue
    const stand = (t = 0, on: CreatureGround = flat) => { creaturePose(one.plan, one.group, one.index, t, on, one.pose); b.pose = one.pose }
    const herd = one.plan.groups[one.group], { cycle } = herd, hole = b.bear && plans.holes[one.group]
    // A Yeti's shield hangs on its body alone. A bear's hangs on its round too: a round nothing touched keeps its very legs (habitat.ts).
    const of = b.yeti ? [cut, one.member.spec.scale]
      : [bearVariant, seed, cycle, herd.phase, b.phase, ...herd.stops, ...herd.members.flatMap(m => m.legs), ...hole ? [hole.stop, hole.x, hole.z] : []]
    const who = `${one.kind} ${one.group} ${one.index}`, had = fits.get(who)
    if (had && had.of.length === of.length && had.of.every((v, i) => Object.is(v, of[i]))) {
      stand()
      b.root.userData.shieldBounds = b.shield = { ...had.shield }
      continue
    }
    const samples: (() => void)[] = [], { walk, fast } = one.member.spec.species
    if (b.yeti) {
      const y = b.yeti, play = y.age === 'young' ? 1 : y.age === 'adolescent' ? .6 : 0
      // Half way down it leans furthest over its feet, and an arm on its way up to a wave points straight out.
      const sets: Partial<YetiLook>[] = [{}, { alert: 1, turn: .7 }, { alert: 1, turn: -.7 }, { wave: .6 }, { wave: 1 }, { sit: .5 }, { sit: 1 }]
      if (y.pack) sets.push({ pace: 1, stride: .25 }, { pace: 1, stride: .75 }, { sit: 1, down: .65, lower: 1 })
      const looks: [set: Partial<YetiLook>, t: number, step?: number, leg?: CreatureLeg][] = sets.map(set => [set, 0])
      // Eight parts of a stride at each pace it has.
      for (const gait of walk === fast ? [walk] : [walk, fast]) {
        const leg = onTheFlat(one.member, gait)
        for (let k = 0; k < 8; k++) looks.push([{ pace: 1 }, 0, leg.pre + leg.ramp + (2 + k / 8) * gait.stride / gait.speed, leg])
      }
      // Seconds at which one arm or the other is right up, with the body turned most to either side.
      if (play) for (const t of [.476, 1.428, 3.332, 4.284, 6.188]) looks.push([{ play, alert: .6 * play }, t])
      // On level snow, straight ahead. Fitted by its round, a shield kept through a stroke would not be the one that whoever joins later sees.
      const at = newCreaturePose(one.member.spec.species.legs.length), from = { x: 0, z: 0, hx: 1, hz: 0 }
      for (const [set, t, step, leg] of looks) {
        samples.push(() => {
          if (leg) walkPose(one.member, leg, step!, from, flat, at)
          else standPose(one.member, from, flat, at)
          settlePose(one.member, flat, at)
          const v = { ...yetiLookAtRest(), ...(leg ? { stride: at.stride } : {}), ...set }
          y.posture(at, one.member, v, flat)
          applyCreaturePose(b.rig, one.member, at)
          y.animate(t, v)
          applyCreatureLegs(b.rig, one.member, at)
          foldKnees(y.bones, one.member.spec.species.legs, v.sit)
          restHands(y.bones, v, at, t, flat)
        })
      }
    } else if (b.bear) {
      const bear = b.bear
      /** The first second of its round at which that is so, if there is one. */
      const first = (is: (t: number) => boolean) => { for (let t = 0; t < cycle; t += .5) if (is(t)) return t; return undefined }
      const under = (t: number) => { stand(t); return one.pose.moving && one.pose.speed > .97 * walk.speed * one.member.spec.scale }
      // Eight parts of a stride, from the first moment at which it is well under way.
      const going = first(t => under(t) && under(t + walk.stride / walk.speed))
      const strides = going === undefined ? [] : [0, 1, 2, 3, 4, 5, 6, 7].map(k => going + k / 8 * walk.stride / walk.speed)
      const take = (set: Partial<BearLook>, t = 0) => samples.push(() => {
        stand(t)
        const v = { ...bearLookAtRest(), ...set, stride: one.pose.stride }
        bear.posture(one.pose, one.member, v, 0, flat, hole)
        applyCreaturePose(b.rig, one.member, one.pose)
        bear.animate(0, v)
        applyCreatureLegs(b.rig, one.member, one.pose)
        bear.paws(one.pose, one.member)
      })
      for (const set of [{}, { alert: 1, turn: 2.1 }, { alert: 1, turn: -2.1 }, { sit: 1 }, { feed: 1 },
        { rest: 1 }, { roll: .5 }, { roll: 1 }, { slide: 1 }, { inspect: 1 }] as Partial<BearLook>[]) take(set)
      for (const t of strides) take({ pace: 1 }, t)
      // At every place of its round as it is there in play, on that ground and at the moment it is busiest: lying down its paws
      // follow a slope, and at the hole the leader's goes right down in the water. Then half way there.
      const { stops } = herd, busiest = stops.map(() => ({ t: NaN, most: 0 }))
      for (let t = 0; t < cycle; t += .5) {
        stand(t)
        const { x, z, moving, graze, look, rest, drink } = one.pose, busy = Math.max(graze, look, rest, drink)
        if (moving || !busy) continue
        const off = (s: number) => Math.hypot(x - stops[s].x, z - stops[s].z)
        const here = busiest[stops.reduce((near, _, s) => off(s) < off(near) ? s : near, 0)]
        if (busy > here.most) { here.most = busy; here.t = t }
      }
      for (const [s, { t, most }] of busiest.entries()) if (most) for (const later of hole?.stop === s ? [0, 1.6] : [0]) {
        samples.push(() => { stand(t, one.ground); bear.look.gaze = undefined; driveBear(b, bear.dipsAt + later, []) })
      }
    }
    const fitted = batch.fitEllipsoid(b.root, samples)
    if (fitted) {
      b.yeti?.pack?.protect(fitted, samples)
      b.root.userData.shieldBounds = b.shield = fitted
      fits.set(who, { of, shield: { ...fitted } })
    }
    stand()
    // Nobody has looked at anything yet.
    if (b.bear) Object.assign(b.bear.look, { gaze: undefined, gazeAt: undefined })
    yield
  }
  if (rider) rider.shield = { offsetX: 0, offsetY: .32, rx: .45, ry: .5, rz: .42, radius: .45 }
  update(0)
  // The elder at the head of the family's file, and the first bear there is: the mother, where she has a home.
  //
  // Where the family has a camp (#1087) its round is rewritten to the day's clock: when it walks in at dusk, how long
  // the day's round is. The camp does that as a near frame is drawn. A link asks before any frame, straight after it has
  // set the hour, so the round is brought to the clock here first: without it the link read yesterday's walk, said 8 m,
  // and the family was drawn 31 m off on a desktop and 46 m on a phone (preview round 20, 24 December 2026). The camp's
  // own check costs nothing when the clock has not moved. Asked for by name, since the camp is not in every build.
  const toClock = (plans as { syncCamp?: () => void }).syncCamp
  // The harp is met at any hour. By day it answers whoever drives past, so the visit starts beside that line (#1437).
  // Its two ends answer as its neighbours do, so that a lens holds the whole of it.
  const atHarp = (t: number, which: number): Whereabouts | undefined => {
    const { harp: site, yetiPlan } = plans, home = plans.yeti, across = [0, -1.1, 1.1][which]
    if (!site || !home || across === undefined) return undefined
    const { ground } = residents.yeti[site.player.index]
    const about = (): MeetAbout => {
      const { visit } = site, eye = harpPoint(site, 1.6 * (visit?.side ?? 1), -5.4)
      return {
        home: home.x, way: [...planWay(yetiPlan, 0, t, ground), site, harpPoint(site, 0, -FROST_AHEAD)],
        ...(visit ? { view: { entry: visit, eye: { ...eye, y: ground(eye.x, eye.z) + 1.5 }, aim: { x: site.x, y: site.y + 1.15, z: site.z } } } : {}),
      }
    }
    // Its show side counts as its face, and both of its ends are to be in the picture.
    const { y, hx, hz } = site, at = harpPoint(site, across, 0)
    return { ...at, y, hx, hz, tall: 2.2, ...(which ? {} : { herd: [-1.1, 1.1].map(end => harpPoint(site, end, 0)) }), keep: MEET_BIG, about }
  }
  const meet = (animal: string, t: number): Whereabouts | undefined => {
    toClock?.()
    const end = memberOf(animal, 'yeti-harp')
    if (end !== undefined) return atHarp(t, end)
    const yeti = memberOf(animal, 'yeti'), which = yeti ?? memberOf(animal, 'polar-bear')
    const all = which === undefined ? [] : yeti !== undefined ? residents.yeti : residents.bears
    const one = which ? all.find(other => other.group === all[0].group && other.index === which) : all[0]
    const at = one && planWhereabouts(one.plan, one.group, one.index, t, one.ground)
    if (!one || !at) return undefined
    const { plan, group: g, ground } = one, fire = one.kind === 'yeti' ? plans.gathering : undefined
    // Asked only when a start is looked for: the way the family walks, and whether the one asked for sits at the fire as the
    // visitor first sees it. By day some of the family is always out (#1286), and the elder among its neighbours has no picture of its own.
    const about = (): MeetAbout => {
      creaturePose(plan, g, one.index, t + MEET_LATER, ground, scratch)
      // Turning at its own seat it is still at the fire, though its pose counts that as moving.
      const seated = atFire(fire, one.index, scratch.x, scratch.z)
      const way = planWay(plan, g, t, ground)
      if (fire && plans.hall) plans.hall.trip.reserveBank(way, plans.hall.access, fire.hearth)
      return {
        home: (one.kind === 'yeti' ? plans.yeti : plans.bears[g])?.x ?? at.x, way,
        // Leave half an hour for the arrival while the family is already seated.
        ...(fire ? { hour: daylightWhere(plans.yeti!.z, data.size, t).sunset - .5, camp: { hearth: fire.hearth, approach: fire.approach, parking: fire.parking, seated } } : {}),
      }
    }
    return { ...at, keep: MEET_BIG, about }
  }
  function* stays(now: WorldFaunaContext, spared: () => boolean, untouched?: EarlierRounds['untouched']): Generator<SliceStep, boolean> {
    if (leadsMoveBears(plans.shores, leads, now.leads) || !spared()) {
      const next = yield* settledPlanSteps(now, residentLinger.value, untouched && { plans, untouched })
      if (!samePlans(plans, next) || !sameValue(standing, footings(plans, land))) {
        const waiting = offset[0].near && Number.isFinite(shown) ? residents.crossing(next) : undefined
        planned.set(now.data, { leads: now.leads, plans: next, waiting })
        return false
      }
      walkBy(plans, next)
    // Nobody planned afresh, so nobody has moved the trees out of the camp's view on this ground yet.
    } else if (plans.gathering && now.plants) drain(clearCampViews(plans.gathering, now.sampler, now.plants))
    leads = now.leads
    return true
  }
  return {
    update, dispose, stays, ways: () => residentWays(plans), round: () => livesBy(plans), get displaced() { return !!plans.displaced }, residents, plans, group, harp: mallet, drum,
    get shownSeconds() { return shown },
    get gatheringMargin() { return gatheringMargin },
    get gatheringState(): GlacialResidentsHandle['gatheringState'] {
      if (disposed || !gathering || !offset[0].near) return 'hidden'
      return 'present'
    },
    get speech() {
      if (disposed || !context.speech || !exchange) return
      if (exchange.speaker < 0) return exchange
      const speaker = bodies[exchange.speaker]
      return speaker?.root.visible && speaker.yeti?.look.cue?.sit ? exchange : undefined
    },
    visitYetiFeet(visit, outdoors) {
      if (disposed || !group.visible) return
      // Stable slots keep each sole's last plant independent of visibility and LOD.
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i]
        if (b.yeti && b.root.visible && b.shade.visible && !(outdoors && b.caveVillager)) visit(b.pose, b.member.spec.scale, i)
      }
    },
    mouth(index, out) {
      const b = bodies[index]
      if (disposed || !group.visible || !b?.root.visible || !b.yeti || b.one?.index !== index) return false
      b.yeti.bones.jaw.localToWorld(out.set(.17, -.097, 0))
      return true
    },
    triangles: batch.triangles.map((n, level) => n + (carrier?.yeti?.pack?.triangles[level] ?? 0)), whereabouts: meet,
    creatures: plans.yetiPlan, smallCreatures: plans.bearPlan,
  }
}

/** Still, dark water in a ring of slush and broken ice, a little proud of the sheet. */
function holeGeometry(random: () => number): THREE.BufferGeometry {
  const points: number[] = [], colors: number[] = [], indices: number[] = []
  const segments = 28, rings = [0, .34, .42, .5, .72, .95]
  // Water, its edge, wet slush, slush, and the scatter fading into the ice.
  const shades = [[.02, .05, .08, .96], [.03, .07, .11, .96], [.5, .62, .7, .92], [.86, .9, .93, .9], [.9, .93, .95, .55], [.92, .95, .97, 0]]
  const wobble = Array.from({ length: segments }, () => .88 + .24 * random())
  for (let i = 0; i < rings.length; i++) for (let j = 0; j < segments; j++) {
    const a = j * Math.PI * 2 / segments, r = rings[i] * (i ? wobble[j] : 1)
    points.push(r * Math.cos(a), i >= 2 && i <= 4 ? .03 * (1 - Math.abs(i - 3) * .5) : 0, r * Math.sin(a))
    colors.push(...shades[i])
    if (i) {
      const n = segments * i + j, next = segments * i + (j + 1) % segments
      indices.push(n - segments, next, n, next, n - segments, next - segments)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

/** Glacial's Yeti family and polar bears, for `createWorldFauna`. */
export const GLACIAL_RESIDENTS_RECIPE: WorldFaunaRecipe = {
  id: 'glacial-residents',
  matches: data => isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:glacial-residents') && isGlacialWorld(data),
  *ahead(ctx) {
    // They have planned already, to learn whether they stay. Those who go though they could stay have not.
    const known = planned.get(ctx.data)
    let plans = known && known.leads === ctx.leads ? known.plans : undefined
    if (!plans) yield* planAhead(ctx, 'residents', function* () { return plans = yield* settledPlanSteps(ctx, residentLinger.value) })
    if (plans) yield* yetiCampAhead(ctx, plans)
  },
  *create(ctx) {
    const family = yield* glacialResidentSteps(ctx)
    if (!family.plans.gathering) return family
    let camp: Camp | undefined
    try {
      yield
      camp = yield* yetiCampSteps(ctx, family)
    } finally {
      if (!camp) family.dispose()
    }
    const made = camp
    // A drawing stand has no physics world. In play, build once under cover.
    const solids = ctx.game.world && campSolids(ctx.game.world, family.plans.gathering, ctx.data.size,
      (x, z) => ctx.sampler.heightAt(x, z), family.plans.harp)
    const caveCavern = findYetiHomeCavern(ctx.data)
    const caveSolids = ctx.game.world && caveCavern
      ? interiorVillageSolids(ctx.game.world, caveCavern, ctx.data.size, (x, z) => ctx.sampler.heightAt(x, z), ctx.data.seed)
      : null
    if (solids || caveSolids) {
      family.syncColliders = (player, movers) => {
        solids?.syncColliders(player, movers)
        caveSolids?.syncColliders(player, movers)
      }
      // Terrain caches its steering grid by array identity. A holiday change
      // can replace the outdoor list without rebuilding the village.
      type Obstacles = readonly import('../../Terrain').TerrainStaticObstacle[]
      let outside: Obstacles | undefined, inside: Obstacles | undefined, joined: Obstacles | undefined
      family.campObstacles = () => {
        const a = solids?.obstacles, b = caveSolids?.obstacles
        if (!a) return b
        if (!b) return a
        if (outside !== a || inside !== b) {
          outside = a
          inside = b
          joined = [...a, ...b]
        }
        return joined
      }
    }
    // Keep the original handle and its live getters. The family poses before
    // the camp reads its mouths, and gets its materials back before disposal.
    const { update, dispose } = family
    family.update = seconds => { update(seconds); made.update(seconds) }
    family.dispose = () => { caveSolids?.dispose(); solids?.dispose(); made.dispose(); dispose() }
    return family
  },
}
