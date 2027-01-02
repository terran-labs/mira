import * as THREE from 'three/webgpu'
import type { Game } from '../../../core/Game'
import type { RAPIER } from '../../../core/physics'
import type { GroundPatch } from '../../terrain/groundPatch'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { drain, LateJob, type SliceStep } from '../../../core/sliced'
import { worldSeed } from '../../../../shared/params'
import { markStaticCurveTree } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import { dayNow } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { planCreatureSteps, type CreatureMember, type CreaturePlan, type CreatureWorld, type GroupSpec } from '../plan'
import { creaturePose, creatureStanding, newCreaturePose, type CreaturePose } from '../pose'
import { VISIT_FAR, VISIT_NEAR, planStepAside, planVisit, visitSteps, advanceVisit, visitPlay, visitPose, type CreatureVisit } from '../visit'
import { deflectVehicle, worldPeople, worldVehicles, type WorldPerson } from '../../people'
import { creatureRoom, followCreatureTrip, proposeCreatureTrip, sendChosenTrip, type CreatureTripState } from '../events'
import { ASIDE_NEAR, ASIDE_SPEED, CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_VISIT } from '../../../../shared/creatureEvents'
import { PoseFade } from '../fade'
import { applyCreatureLegs, applyCreaturePose, trunkHeight, type CreatureRig } from '../rig'
import {
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState, createShieldBounce, stepCreatureShield,
  type CreatureShieldState, type ShieldActor,
} from '../shield'
import { createTinyEvadeState, stepTinyGroundEvade, type TinyEvadeState } from '../tinyYield'
import { CreatureShieldVisual } from '../shieldVisual'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import type { TerrainData } from '../../terrain/generate'
import type { Grottos, GrottoSite } from '../../terrain/Grottos'
import type { MireCup } from '../../terrain/mireFlora/MireFlora'
import type { TerrainMaterial } from '../../terrain/material'
import type { HeightSampler } from '../../terrain/sampler'
import type { Circle } from '../../terrain/mireFlora/geckoSites'
import type { MirePlants } from '../../terrain/mireFlora/planting'
import type { LavaBankField } from '../../terrain/lavaBanks'
import type { LeadPlan } from '../../terrain/seaLeads'
import type { WorldPlant } from '../plantClearance'
import { footShade, shadeGeometry } from '../groundShade'
import { sierraBasinFrame } from '../../terrain/glacialBasinFrame'
import { madeWorld, type WaterIn } from '../../terrain/madeGround'
import { alpineRevision } from '../../terrain/settings'
import { hasAlpineFaunaHabitat, hasGlacialBasin, usesGlacialBasinPasses } from '../../terrain/worldTraits'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { CREATURE_SOUND_HOOVES, CREATURE_SOUND_LOON, LOON_SLOT_SECONDS, emitCreatureSound, loonCalls } from '../../creatureSounds'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { joint, randomStream, scenery, type Ground } from './sculpt'
import { alpineMaterials } from './lakeSkins'
import { FaunaBatch } from './batch'
import { thinParts } from '../thinParts'
import { keepsake } from '../keepsakes'
import { faunaDetail, faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { muleDeerSteps, type DeerLook } from './deer'
import { SIERRA_DEER_FAMILY, homeIn, identityFaunaFrame, multiLakeFaunaFrame, padKeepOut, type FaunaFrame } from './species'
import { worldFaunaCover } from './cover'
import type { Arrival } from '../arrival'
import { memberOf, type Whereabouts } from '../meet'
import { planAhead, planned } from '../ahead'
import { roundsOf, roundThePieces, waysOf, type Way } from '../ways'
import { GLACIAL_RESIDENTS_RECIPE } from '../glacialFauna'
export { worldFaunaCover } from './cover'
import { ValleyPassage, parkedHulls, type Parked } from './valleyTraffic'
import { beaverBody, chipmunkSteps, cottontailSteps, type SmallAnimal, type SmallLook } from './small'
import { beaverSteps, besideDeer, besideOtters } from './lakeTraffic'
import { BEAVER_RISE, lookout, smallGroupsIn, swimHome, swimmingBeaverGroup } from './speciesSmall'
import {
  evaluateBeaverLodgePose, evaluateDivingLoonPose, evaluatePondTurtlePose, evaluateRiverOtterPose,
  newAquaticPose, OTTERS, otterLoop, resolveFreshwaterHabitat,
  type BeaverLodgeAnchor, type FreshwaterHabitatAnchors,
  type ResolvedFreshwaterHabitat, type SunkenLogAnchor, type Vec2XZ, type Vec3XYZ,
} from './lakeHabitat'
import { divingLoonSteps, pondTurtleSteps, riverOtterSteps, type FreshwaterLook } from './freshwater'

export {
  resolveFreshwaterHabitat,
  type BeaverLodgeAnchor, type FreshwaterHabitatAnchors, type ResolvedFreshwaterHabitat,
  type SunkenLogAnchor, type Vec2XZ, type Vec3XYZ,
} from './lakeHabitat'

// The deer family and the small residents (cottontails, a chipmunk, the beaver on the bank)
// walk planned rounds (species.ts, speciesSmall.ts, world/creatures). The swimming beaver's
// round is planned on the lake and rides its surface.

/** Maximum rise or fall from the waterline during the surface stroke, in metres. */
export const BEAVER_SWIM_BOB = .007

function wake(root: THREE.Group, mobile: boolean, whose: string) {
  const points: number[] = [], indices: number[] = [], colors: number[] = []
  for (const side of [-1,1]) {
    for (let ridge = 0; ridge < 3; ridge++) {
      for (let i = 0; i <= 24; i++) {
        const t = i/24
        const x = .43 - t*1.55 - ridge*.18
        const width = .037 + .49*Math.sqrt(t) + ridge*.06
        const alpha = .27*(1-t)**1.4 * (1-ridge*.23)
        for (const k of [-1,0,1]) {
          points.push(x,.009 + ridge*.002,side*(width + k*(.012+.022*t)))
          colors.push(.88,.98,1,k===0 ? alpha : 0)
        }
        const j = points.length/3 - 3
        if (i) for (const k of [j,j+1]) indices.push(k-3,k-2,k,k,k-2,k+1)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(points,3))
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,4))
  geometry.setIndex(indices)
  const ripple = new THREE.Mesh(geometry,keepsake(`wake of the ${whose}`, () => scenery(new THREE.MeshBasicNodeMaterial({
    transparent:true, depthWrite:false, vertexColors:true, side:THREE.DoubleSide,
  }),mobile)))
  ripple.name = 'Water wake'
  ripple.material.forceSinglePass = true
  ripple.renderOrder = 3
  // Swimmer roots are already distance-culled every frame; keeping frustumCulled false
  // lets covered entry and quality precompiles warm the wake material off-camera (#408).
  ripple.frustumCulled = false
  registerAcrossWater(ripple, 'above')
  root.add(ripple)
  return ripple
}

type Pose = (phase: number, curiosity: number, turn: number, seconds: number, depth: number, people?: readonly WorldPerson[]) => number | void
interface Watcher {
  /** How far it looks up, eats and rests, and which way its head is turned, as shown. None while it is out of sight. */
  heed?: number; meal?: number; ease?: number; way?: number; leave?: number
  quietSince?: number
  visit?: number
  dive?: number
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
interface Deer extends Watcher, Shielded, CreatureTripState {
  member: CreatureMember
  root: THREE.Group
  rig: CreatureRig
  animate(t: number, look: DeerLook): void
  pose: CreaturePose
  shade: THREE.Mesh
  /** A small dark patch under each planted hoof, where shadows are drawn at all. */
  hooves: THREE.Mesh[]
  phase: number
  /** A walk over to a patient person and back, and the time before which it will not try another. */
  trip?: CreatureVisit
  visitor?: number
  settled?: number
  /** The time before which it will not consider stepping aside again. */
  aside?: number
  /** The trip whose first steps have been heard (creatureSounds.ts). */
  stepped?: CreatureVisit
}
// In family order: the doe leads, her fawn follows, the buck brings up the rear.
const DEER = [['Mule deer doe','doe',0x5eb82], ['Spotted fawn','fawn',0x31de4], ['Mule deer buck','buck',0xd5089]] as const

// Use the wider of the two profile fits, rounded out in metres. Fur density
// changes the contact ellipsoid but must never choose a different path.
interface Traveller extends Watcher, Shielded {
  clearance: number
  passage: ValleyPassage
}

interface Small extends Traveller {
  model(): SmallAnimal
  member: CreatureMember
  group: number
  index: number
  root: THREE.Group
  pose: CreaturePose
  fade?: PoseFade
  shade: THREE.Mesh
  phase: number
  range: number
  /** Curious hop or scurry over to a quiet nearby player and back. */
  trip?: CreatureVisit
  visitor?: number
  settled?: number
  /** Tiny ground critters (chipmunk, cottontails) scatter aside instead of bouncing vehicles. */
  yields: boolean
  evade?: TinyEvadeState
}
// Names, kinds, sculpt seeds, body lengths and clearances for the small groups, in SIERRA_SMALL_GROUPS order.
const SMALL = [
  [['Cottontail','rabbit',0x2c71b,.2,.5], ['Young cottontail','kit',0x6e0d5,.15,.4]],
  [['Chipmunk','chipmunk',0x4b8a3,.125,.45]],
  [['Beaver on the bank','beaver',0x19f27,.59,.95]],
] as const

/** How near a small animal of this group has to have a quiet visitor to walk over to them, metres: the cottontails, then the rest. */
const smallFar = (group: number) => group === 0 ? 9.5 : 7.5

/** Current look weight without mutating watcher state (used while paused / capturing, #796). */
function attentionAt(actor: Watcher, seconds: number): number {
  const age = seconds - (actor.visit ?? -Infinity)
  return THREE.MathUtils.smoothstep(age, 0, 1.4) * (1 - THREE.MathUtils.smoothstep(age, 2.6, 4.8))
}

/** A patient visitor at a respectful distance earns a look. Passing at speed or closing right
 * in earns nothing, and each look is followed by a long stretch of ordinary life. */
function attention(actor: Watcher, seconds: number, gentle: boolean, distance: number, radius: number, phase: number): number {
  if (!gentle || distance >= radius*radius || distance < 2.5*2.5) actor.quietSince = undefined
  else {
    actor.quietSince ??= seconds
    if (seconds-actor.quietSince > 2.5+.65*Math.sin(phase) &&
        seconds-(actor.visit ?? -Infinity)>18 && actor.dive == null) actor.visit = seconds
  }
  return attentionAt(actor, seconds)
}

/** How much of the way a head goes up or down in a second, large and small. What its plan eases is slower than that, and passes as it is. */
const MIND = 1.1, QUICK = 1.8
/** How fast a head turns at most, radians a second. */
const TURN = 1.6
/** From `was` toward `to`: a visitor who slows down, a trip that begins and a walk that starts are all there in one frame, and a head is not. */
const calmly = (was: number | undefined, to: number, most: number) => was === undefined ? to : Math.max(was - most, Math.min(was + most, to))

/** How long an otter takes to join a diver, or to go back to its own round, seconds. */
const ALONG = 4
/** How fast it swims (m/s) and turns (radians a second) for a diver at most: about what its own round takes. */
const SWIM = 1.7, VEER = 1.4
const angle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

/** Out of sight it forgets who was near, and has no way to go back to its plan when it is next seen. */
function unwatch(animal: Watcher): void { animal.quietSince = animal.heed = animal.meal = animal.ease = animal.way = animal.leave = undefined }

interface Actor extends Traveller {
  root: THREE.Group
  animate: Pose
  patrol?: {
    member: CreatureMember
    tunnelStep: number
    finish(depth:number): number
    inside(): boolean
  }
  perch?: Vec2XZ
  /** The turtles and loon watch a visitor in the room, independent of the viewer. */
  roomVisit?: boolean
  /** Poses the shield survey can miss on an ordinary swimming round. */
  furthest?: readonly (() => void)[]
  /** Tiny aquatic critters (pond turtles) yield instead of bouncing vehicles. */
  yields?: boolean
  phase: number
  range: number
  radius: number
  swimmer?: boolean
  resume?: number
  crowdedSince?: number
  /** Until when it stays under because shots have been landing beside it. */
  shotUntil?: number
  /** Neutral wildlife registry identity for bot etiquette (#795). */
  wildlifeId: string
  wildlifeLabel: string
  wildlifeBuffer: number
  /** Zero-allocation fallback anchor when the camera is outside visual range. */
  fallbackPos?: { x: number; y: number; z: number }
  /** True once `animate` has placed this actor at a live `shown` pose (#796). */
  posed?: boolean
}

export interface WorldFaunaHandle {
  update(seconds: number): void
  dispose(): void
  /** The shared plans the deer and the small animals follow, for tools and the lab. */
  creatures: CreaturePlan
  smallCreatures: CreaturePlan
  /** For the cast (`cast.ts` CastMember): the ground they walk and rest on, whether they go round a piece already, and what they do. */
  ways(): Iterable<Way>
  readonly displaced: boolean
  round(): unknown
  /** Where one of its animals is at room time `t`, for a visit that starts beside it (`meet.ts`). */
  whereabouts?(animal: string, t: number): Whereabouts | undefined
  /** Resolved freshwater lake habitat anchors (lodge, sunken logs, otter/turtle/loon zones). */
  freshwater?: ResolvedFreshwaterHabitat
  /** Fixed structures in a settlement follow the same world image as vehicles. */
  syncColliders?(player: RAPIER.RigidBody, movers: readonly RAPIER.RigidBody[]): void
}

export interface WorldFaunaContext {
  groveAtlas?: () => THREE.Texture
  /** Read only. A return to the same terrain must find the same free ground. */
  desertPlants?: import('../../terrain/plantSpace').PlantSpace
  desertPlantReach?: () => number
  desertSprings?: (sites: readonly import('../../terrain/astraFloraPhysics').SpringPlantSite[]) => () => void
  interiorVisible?: (placement: import('../../terrain/caves/cavernShape').CavernPlacement) => boolean
  /** Whether a cave was built on in this frame. What can wait leaves the frame to it. */
  cavesAtWork?: () => boolean
  data: TerrainData
  game: Game
  sampler: HeightSampler
  liquidHeightAt: Ground
  /** Reflected light only. Homes and paths use Fire's fixed base level. */
  lavaBanks?: Pick<LavaBankField, 'current'>
  clear?: (x: number, z: number, radius: number) => boolean
  /**
   * `clear`, `open` and `bare` as if nobody had built anything, where somebody has. A family plans on these first, and round the
   * pieces only once one stands in its way (ways.ts `roundThePieces`): the world is not made again for any other piece, so whoever
   * was there and whoever comes later would live by different plans.
   */
  unbuilt?: Pick<WorldFaunaContext, 'clear' | 'open' | 'bare'>
  /** The ground other families live on, which this one keeps off: `clear` has it already, and `asMade.clear`. `createCast` sets it. */
  beside?: readonly { x: number; z: number; radius: number }[]
  /** Keep the whole band clear of cliff faces along the ledge. */
  open?: (x: number, z: number, radius: number) => boolean
  /** `clear`, and outside the whole of every crag and fallen stone, not only its solid middle: where a bird can sit. */
  bare?: (x: number, z: number, radius: number) => boolean
  /** Where the ground is meadow: long grass a small bird would vanish in. */
  grassy?: (x: number, z: number) => boolean
  /** Surveyed waterline including ice. A flight must clear it even when waves are disabled. */
  stillWater?: Ground
  /** Optional beaver lodge, dam, and sunken-log anchors placed by lake-floor scenery. */
  lakeHabitat?: FreshwaterHabitatAnchors
  /** The first view of the world, for a family that could live in it (#863). `createCast` sets it. */
  arrival?: Arrival
  /**
   * The marsh grove, for animals that live on its plants or plan round it. `grottos`: where they were laid (Grottos.laid).
   * `plants`, `lobes`: the giants as they stand; without them they are planted afresh by `waterAt`.
   * `geckos`: where the bands play now, once the grove has found them.
   */
  grove?: {
    grottos: readonly GrottoSite[]; waterAt: WaterIn
    plants?: MirePlants['plants']; lobes?: MirePlants['lobes']
    geckos?: () => readonly Circle[] | undefined
    cups?(): readonly MireCup[] | undefined
    tiltAt?(x: number, z: number): THREE.Quaternion | undefined
    clearShore?: (x: number, z: number, radius: number) => () => void
  }
  /** The Waft need individual caps, changes of layout and a way to light the ones they tend. */
  garden?: Pick<Grottos, 'layout' | 'tend' | 'lantern'> & Partial<Pick<Grottos, 'plantGarden' | 'laid'>>
  /** All planned plants before any client chooses what to draw. */
  plants?: readonly WorldPlant[]
  /** The same plants, and the ground free of them, as the world was made, where somebody may shape it: homes are chosen among these (home.ts). */
  asMade?: Pick<WorldFaunaContext, 'grove' | 'plants' | 'clear' | 'open' | 'bare' | 'stillWater'>
  /** The open leads in a frozen sea (#892), planned before the animals. */
  leads?: LeadPlan | null
  /** The terrain's own look, for what an animal builds out of the ground. Labs and tests have none. */
  look?: TerrainMaterial
  /** Small ground effects can follow the visible triangles instead of the collider. */
  drawnGround?: {
    heightAt: Ground
    patchAt(x: number, z: number, radius: number, out: GroundPatch): boolean
  }
}

export interface WorldFaunaRecipe {
  readonly id: string
  matches(data: Pick<TerrainData, 'settings'>): boolean
  /** The long part of `create`, done while those it takes the place of still live there (cast.ts). */
  ahead?(ctx: WorldFaunaContext): Generator<SliceStep, void>
  create(ctx: WorldFaunaContext): Generator<SliceStep, WorldFaunaHandle>
}

type Room = (x: number, z: number, radius: number) => boolean

/** Where a group looks for another home when a player has built over its own: metres away, eight ways round. */
const NEXT_DOOR = [8, 16, 28, 44]
const WAYS_ROUND = [[1, 0], [.7, .7], [0, 1], [-.7, .7], [-1, 0], [-.7, -.7], [0, -1], [.7, -.7]] as const

/** `spec` with a home it can walk about in. That is its own, unless a piece leaves no room there (#542): then the nearest beside it that has. */
function* housedSteps(world: CreatureWorld, spec: GroupSpec, built?: Room): Generator<SliceStep, { spec: GroupSpec; plan: CreaturePlan }> {
  const walks = (plan: CreaturePlan) => plan.groups[0].members.some(m => m.legs.length)
  const own = { spec, plan: yield* planCreatureSteps(world, [spec]) }, { x, z, radius } = spec.home
  if (!built?.(x, z, radius) || walks(own.plan)) return own
  for (const far of NEXT_DOOR) for (const [dx, dz] of WAYS_ROUND) {
    const home = { x: x + dx * far, z: z + dz * far, radius }
    if (built(home.x, home.z, Math.min(3, radius))) continue
    const at = { ...spec, home }, plan = yield* planCreatureSteps(world, [at])
    if (walks(plan)) return { spec: at, plan }
  }
  return own
}

/**
 * Local scenery only. No bodies, interaction targets, or separate animation loop.
 * `clear` is false where a trunk or a solid rock fills the disc; it is asked once, while the
 * deer plan their round, never per frame.
 * `frame` is the basin's frame (sierraBasinFrame.ts): every home, the pad and the swimmer's lake
 * lane are placed through it. It defaults to the identity, today's fixed coordinates.
 * `cover` is the meadow's plant cover, 0 bare to 1 dense (cover.ts); the small animals favour
 * stops in short grass when it is given. Both are asked only while planning.
 */
export function createAlpineFauna(...args: AlpineFaunaArgs): WorldFaunaHandle {
  return drain(alpineFaunaSteps(...args))
}

type AlpineFaunaArgs = [game: Game, ground: Ground, water?: Ground, glacialContacts?: boolean,
  clear?: (x: number, z: number, radius: number) => boolean, frame?: FaunaFrame,
  cover?: (x: number, z: number) => number, lakeHabitat?: FreshwaterHabitatAnchors, wrapSize?: number, pieces?: Pieces]
/** What a player has built, and the ground without it. A family that was planned ahead is known by it too. */
type Pieces = Pick<WorldFaunaContext, 'data' | 'unbuilt'> & Partial<Pick<WorldFaunaContext, 'sampler'>>

/** The settled lake's level, so that every plan stays relative to it on worlds with raised lakes, and 0 on the older basin worlds. */
function lakeLevel(frame: FaunaFrame, lakeHabitat?: FreshwaterHabitatAnchors): number {
  const level = frame.waterY ?? (frame.lake as { waterY?: number }).waterY
  return lakeHabitat?.waterY !== undefined && Number.isFinite(lakeHabitat.waterY) ? lakeHabitat.waterY
    : level !== undefined && Number.isFinite(level) ? level : 0
}

/** Where all of them live and walk, before any body is made. */
function* valleySteps(land: Ground, clear: Room | undefined, frame: FaunaFrame, cover: ((x: number, z: number) => number) | undefined,
  lakeHabitat: FreshwaterHabitatAnchors | undefined, wrapSize: number, pieces?: Pieces) {
  const seed = worldSeed.value, water = lakeLevel(frame, lakeHabitat), pad = padKeepOut(frame), lane = swimHome(land, frame, water)
  const freshwater = resolveFreshwaterHabitat(land, frame, lane, lakeHabitat, wrapSize), wraps = wrapSize > 0 && Number.isFinite(wrapSize)
  const from = (a: number, b: number) => wraps ? wrapDelta(a, b, wrapSize) : b - a
  return { lane, freshwater, ...yield* roundThePieces({
    data: pieces?.data ?? { size: wrapSize }, clear, unbuilt: pieces?.unbuilt,
  }, function* ({ clear }, built) {
    const offPad: Room = (x,z,r) => Math.hypot(from(x,pad.x),from(z,pad.z)) > pad.radius+r && (clear?.(x,z,r) ?? true)
    const { plan } = yield* housedSteps({ seed, ground: land, water, clear: offPad }, homeIn(frame,SIERRA_DEER_FAMILY), built)
    yield
    // The small residents: their own plan, on the same clock and the same rules as the deer.
    // Each group keeps within a few metres of home, so a group out of range skips its pose work.
    const smallSpecs = smallGroupsIn(frame), smallPlan: CreaturePlan = { groups: [] }
    const smallWorld = { seed, ground: land, water, cover, clear: offPad }
    for (const g of [0, 1]) {
      const { spec, plan: { groups: [home] } } = yield* housedSteps(smallWorld, smallSpecs[g], built)
      smallSpecs[g] = spec
      smallPlan.groups.push(home)
    }
    const bankSpace = yield* besideDeer(plan.groups[0], smallSpecs[2], wrapSize)
    const bank = yield* beaverSteps(smallWorld, smallSpecs[2], bankSpace)
    smallSpecs[2].home = bank.home
    smallPlan.groups.push(bank.group)
    plan.groups[0].tripNeighbours = bank.group
    // The swimmer's plan: open water round its cove and beaver lodge, on the room clock like everything else.
    const cove = lane ? yield* beaverSteps({ seed, ground: land, water, clear },
      swimmingBeaverGroup(lane), besideOtters(freshwater, wrapSize)) : undefined
    return { plan, smallSpecs, smallPlan, bank, swimPlan: cove && { groups: [cove.group] } }
  }, ({ plan, smallPlan, swimPlan }) => waysOf(plan, smallPlan, swimPlan)) }
}

/** `createAlpineFauna`, a piece at a time. Closed early, it takes back the animals it had made. */
function* alpineFaunaSteps(...args: AlpineFaunaArgs): Generator<SliceStep, WorldFaunaHandle> {
  const partial = { drop: () => {} }
  let whole = false
  try {
    const fauna = yield* buildAlpineFauna(partial, ...args)
    whole = true
    return fauna
  } finally {
    if (!whole) partial.drop()
  }
}

function* buildAlpineFauna(partial: { drop: () => void }, game: Game, ground: Ground, water?: Ground, glacialContacts = false,
  clear?: (x: number, z: number, radius: number) => boolean, frame: FaunaFrame = identityFaunaFrame(),
  cover?: (x: number, z: number) => number, lakeHabitat?: FreshwaterHabitatAnchors, wrapSize = 0, pieces?: Pieces): Generator<SliceStep, WorldFaunaHandle> {
  const { scene, camera } = game
  const land = ground
  const hasWrap = wrapSize > 0 && Number.isFinite(wrapSize)
  const dxW = (from: number, to: number) => (hasWrap ? wrapDelta(from, to, wrapSize) : to - from)
  const distW = (ax: number, az: number, bx: number, bz: number) => Math.hypot(dxW(ax, bx), dxW(az, bz))
  const dist2W = (ax: number, az: number, bx: number, bz: number) => {
    const dx = dxW(ax, bx), dz = dxW(az, bz)
    return dx * dx + dz * dz
  }
  const mobile = resolvedQualityProfile() === 'mobile'
  const seed = worldSeed.value
  const group = joint(scene,'Sierra wildlife')
  freezeMatrix(group)
  const palette = keepsake('coat', () => alpineMaterials(mobile))
  // Apply the vertex paint after the turtle's shell seams, before the first draw.
  if (mobile) thinParts(palette.fur, 'stroke')
  partial.drop = () => { group.removeFromParent(); palette.dispose() }
  yield
  // Every sculpted part of every animal goes into one shared draw per material.
  const batch = new FaunaBatch()
  // Keep the plans and registry available during entry. Only construction
  // and fitting wait for the covered shader work, or for play if it timed out.
  const sculpts: Generator<SliceStep,void>[] = []
  const shapes: string[] = []
  function later<T>(shape: string, steps: () => Generator<SliceStep,T>) {
    let result: T
    shapes.push(shape)
    sculpts.push((function* () { result = yield* batch.alikeSteps(shape, steps) })())
    return () => result
  }
  const ctx = { mobile, palette, batch, random:randomStream(seed ^ 0x72beaf) }
  const actors: Actor[] = []
  const poses = randomStream(seed ^ 0x7139)
  const lakeWaterY = lakeLevel(frame, lakeHabitat)
  // The deer family: one plan for the world, the same in every client, sampled on the room clock.
  const pad = padKeepOut(frame)
  const shadeMaterial = keepsake('shade', () => footShade(mobile))
  // Fit shields on a level bank. At play time the muzzle and hooves follow the lake terrain.
  let fitting: number | undefined
  const deerGround: Ground = (x, z) => fitting ?? ground(x, z)
  const herd: Deer[] = [], small: Small[] = [], ripples: THREE.Mesh[] = []
  partial.drop = () => {
    group.removeFromParent()
    batch.dispose()
    group.traverse(node => { if (node instanceof THREE.Mesh) { unregisterAcrossWater(node); node.geometry.dispose() } })
    for (const ripple of ripples) (ripple.material as THREE.Material).dispose()
    palette.dispose()
    shadeMaterial.dispose()
    group.clear()
  }
  const find = () => valleySteps(land, clear, frame, cover, lakeHabitat, wrapSize, pieces)
  const { lane, freshwater, plan: { plan, smallSpecs, smallPlan, bank, swimPlan }, displaced } = yield* pieces ? planned(pieces, VALLEY, find) : find()
  yield
  const shade = shadeGeometry()
  for (const [i,member] of plan.groups[0].members.entries()) {
    const [name,kind,salt] = DEER[i]
    const root = joint(group,name)
    root.position.set(member.x, land(member.x, member.z), member.z)
    root.scale.setScalar(member.spec.scale)
    const {rig,animate} = yield* batch.alikeSteps(`${name} ${seed}`, () => muleDeerSteps({...ctx,random:randomStream(seed ^ salt)},root,kind,
      member.spec.species.legs,trunkHeight(member),deerGround))
    const patch = new THREE.Mesh(shade,shadeMaterial)
    patch.name = 'Deer shade'
    patch.position.y = .012
    patch.scale.set(.86,1,.36)
    root.add(patch)
    registerAcrossWater(patch,'above')
    const hooves = mobile ? [] : member.spec.species.legs.map(() => {
      const contact = new THREE.Mesh(shade,shadeMaterial)
      contact.name = 'Hoof shade'
      contact.scale.set(.14*member.spec.scale,1,.1*member.spec.scale)
      contact.visible = false
      group.add(contact)
      registerAcrossWater(contact,'above')
      return contact
    })
    const isBuck = kind === 'buck', isFawn = kind === 'fawn'
    herd.push({
      member,root,rig,animate,pose:newCreaturePose(member.spec.species.legs.length),shade:patch,hooves,phase:poses()*36,
      shieldState: createCreatureShieldState(),
      // Tight silhouette-hugging ellipsoid just beyond the animal's physical body and antlers.
      shieldRadius: isBuck ? .86 : isFawn ? .54 : .78,
      shieldRx: isBuck ? .96 : isFawn ? .58 : .86,
      shieldRy: isBuck ? .88 : isFawn ? .50 : .74,
      shieldRz: isBuck ? .58 : isFawn ? .36 : .52,
      shieldOffsetX: 0,
      shieldOffsetY: (isBuck ? .82 : .74) * member.spec.scale,
    })
    yield
  }
  const deerRange = mobile ? 60 : 110
  // Each animal is drawn whole at one of three levels by distance: full detail close up,
  // a plainer coat through the middle distance, a few hundred to a couple of thousand
  // triangles beyond. Metres, before the quality level's scale.
  const deerNear = mobile ? 6 : 9, deerMid = mobile ? 18 : 30
  const smallNear = mobile ? 1.8 : 2.6, smallMid = mobile ? 5 : 9
  for (const [g,planned] of smallPlan.groups.entries()) {
    for (const [m,member] of planned.members.entries()) {
      const [name,kind,salt,length,clearance] = SMALL[g][m]
      const root = joint(group,name)
      root.position.set(member.x, land(member.x, member.z), member.z)
      root.scale.setScalar(member.spec.scale)
      const shaped = {...ctx,random:randomStream(seed ^ salt)}
      const legs = member.spec.species.legs, hips = trunkHeight(member)
      const model = later(`${name} ${seed}`, function* () {
        if (kind === 'beaver') return yield* beaverBody(shaped,root,false)
        return kind === 'chipmunk' ? yield* chipmunkSteps(shaped,root,legs,hips)
          : yield* cottontailSteps(shaped,root,kind === 'kit',legs,hips)
      })
      const patch = new THREE.Mesh(shade,shadeMaterial)
      patch.name = `${name} shade`
      patch.position.y = .006
      // The shade is a unit disc: stretch it to the body.
      patch.scale.set(member.spec.species.radius*.9,1,member.spec.species.radius*.42)
      root.add(patch)
      registerAcrossWater(patch,'above')
      const s = member.spec.scale
      const [sRad, sRx, sRy, sRz, sOffY] = kind === 'beaver'
        ? [.48, .54, .32, .34, .24]
        : kind === 'chipmunk'
          ? [.20, .22, .18, .16, .11]
          : [.27 * s, .30 * s, .25 * s, .22 * s, .16 * s]
      small.push({
        clearance,
        passage:new ValleyPassage(dxW),model,member,group:g,index:m,root,pose:newCreaturePose(legs.length),shade:patch,
        phase:poses()*36,range:Math.max(24,(mobile ? 86 : 156)*length),
        shieldState: createCreatureShieldState(),
        shieldRadius: sRad, shieldRx: sRx, shieldRy: sRy, shieldRz: sRz, shieldOffsetX: 0, shieldOffsetY: sOffY,
        yields: kind !== 'beaver',
        evade: kind !== 'beaver' ? createTinyEvadeState(g * 4 + m) : undefined,
      })
      yield
    }
  }
  // The room clock can step when the network first syncs. Follow it without a jump unless the
  // gap is too large to walk off.
  let shown = Number.NaN
  /** The loon's last call slot considered (creatureSounds.ts); NaN until the first frame in view. */
  let loonSlot = Number.NaN
  const surface: Ground = (x, z) => {
    const y = water?.(x, z)
    return y !== undefined && Number.isFinite(y) && y > lakeWaterY - 2 ? y : lakeWaterY
  }
  if (lane && swimPlan) {
    const name = 'Swimming beaver'
    const root = joint(group,name,lane.x,lakeWaterY,lane.z)
    const swimmer = joint(root,'Swimming pose',0,-.293-BEAVER_RISE,0)
    swimmer.rotation.z = .19
    const model = later(`${name} ${seed}`, () => beaverBody(ctx,swimmer,true))
    const swim = (t: number, alert: number, turn: number, pace: number) => {
      const beaver = model()
      beaver.animate(t,{ alert,turn,pace,feed:0,rest:0,stride:0 })
      beaver.paddle(t,pace,1)
    }
    const trail = wake(root,mobile,name)
    ripples.push(trail)
    const pose = newCreaturePose(0), member = swimPlan.groups[0].members[0]
    const cruise = member.spec.species.walk.speed*member.spec.scale
    const lodgePose = newAquaticPose(), prior = newAquaticPose()
    const crossing = { x: 0, z: 0, yaw: 0, leaving: false }
    let previousDepth=0
    const lodge = freshwater.beaverLodge, interior = freshwater.lodgeInterior
    const patrol = {
      member, tunnelStep:0,
      inside: () => !swimmer.visible,
      finish(depth:number) {
        // A car can hold the swimmer outside long after the dive animation
        // reaches the lodge. Keep the animal, its wake and shield together.
        const {x,y,z}=root.position
        const below=surface(x,z)-y
        const submerged=THREE.MathUtils.smoothstep(below,.02,.27)
        const inside=lodge && interior
          ? !lodgePose.visible && Math.hypot(dxW(x,interior.x),y-interior.y,dxW(z,interior.z))<member.spec.species.radius
          : depth>=1 && below>.24
        // The detached skins follow the actor root, not this inner group.
        swimmer.visible=!inside
        root.visible &&= !inside
        trail.visible=!inside && submerged<1
        trail.position.y=below
        trail.material.opacity=(1-submerged)*(.3+.7*Math.min(1,pose.speed/cruise))
        return submerged
      },
    }
    const animate: Pose = (t,curiosity,turn,_seconds,depth) => {
      creaturePose(swimPlan,0,0,shown,surface,pose)
      if (surface(pose.x,pose.z) <= land(pose.x,pose.z)) {
        root.visible = false
        return 0
      }
      const pace = Math.min(1,pose.speed/cruise)
      patrol.tunnelStep=0
      if (lodge && interior) {
        if (depth > 0 && (previousDepth === 0 || (previousDepth === 1 && depth < 1))) {
          // Turn around only inside the lodge. A car may have held her outside.
          crossing.leaving = patrol.inside()
          crossing.x = pose.x
          crossing.z = pose.z
          crossing.yaw = pose.yaw
        }
        evaluateBeaverLodgePose(lodge, interior, pose.x, pose.z, pose.yaw, pace, land, pose.y, shown, depth, lodgePose, crossing)
        // Sample the two phases at the same patrol point. A changing route
        // or a suddenly clear way home cannot add to the timed dive.
        if (previousDepth!==depth) {
          evaluateBeaverLodgePose(lodge, interior, pose.x, pose.z, pose.yaw, pace, land, pose.y, shown, previousDepth, prior, crossing)
          patrol.tunnelStep=Math.hypot(prior.x-lodgePose.x,prior.y-lodgePose.y,prior.z-lodgePose.z)
        }
        previousDepth=depth
        root.position.set(lodgePose.x, lodgePose.y, lodgePose.z)
        root.rotation.y = lodgePose.yaw
        const glance = curiosity * (1 - pace) * (1 - lodgePose.submerged)
        // A glance belongs to the neck. Only the shared clock lifts the body.
        root.position.y += BEAVER_SWIM_BOB * Math.sin(3.17 * t)
        swimmer.rotation.z = .19 + lodgePose.pitch
        swimmer.rotation.x = .05 * Math.sin(t * 3.68) * (.4 + .6 * lodgePose.pace)
        trail.scale.z = .97 + .075 * Math.sin(t * 3.17)
        swim(t, glance, turn, pace)
        return lodgePose.submerged
      }
      root.position.set(pose.x,pose.y,pose.z)
      root.rotation.y = pose.yaw
      const glance = curiosity*(1-pace)
      root.position.y += BEAVER_SWIM_BOB * Math.sin(3.17 * t) - .27*depth
      swimmer.rotation.z = .19 - .14*Math.sin(depth*Math.PI)
      swimmer.rotation.x = .05*Math.sin(t*3.68)*(.4+.6*pace)
      trail.scale.z = .97 + .075*Math.sin(t*3.17)
      swim(t,glance,turn,pace)
      return depth
    }
    actors.push({
      passage:new ValleyPassage(dxW,cruise), clearance:1.2,
      root,animate,patrol,phase:0,range:mobile ? 42 : 75,swimmer:true,radius:10,
      wildlifeId: 'sierra-beaver-swim', wildlifeLabel: 'a swimming beaver', wildlifeBuffer: 3.8,
      shieldState: createCreatureShieldState(),
      shieldRadius: .50, shieldRx: .56, shieldRy: .30, shieldRz: .34, shieldOffsetX: 0, shieldOffsetY: .10,
    })
  }
  // River otters (pair): sinuous underwater corkscrew swimming around sunken logs, playful
  // belly-up back-floating on the surface, and curious underwater curves past diving vehicles.
  if (freshwater.otterHome) {
    const otterHome = freshwater.otterHome
    const otterLog = freshwater.otterLog
    const otterSpecs = [
      ['River otter', OTTERS[0].scale, OTTERS[0].phase, 0x710a3],
      ['Young river otter', OTTERS[1].scale, OTTERS[1].phase, 0x710b9],
    ] as const
    for (const [name, scale, phaseOffset, salt] of otterSpecs) {
      const root = joint(group, name, otterHome.x, lakeWaterY - 1.0, otterHome.z)
      const body = joint(root, `${name} pose`)
      yield
      const drive = later(`${name} ${seed}`, () => riverOtterSteps({ ...ctx, random: randomStream(seed ^ salt) }, body, scale))
      const aPose = newAquaticPose()
      const look: FreshwaterLook = { pace: 0.7, submerged: 1, rest: 0, play: 0, curiosity: 0, turn: 0 }
      const passage = new ValleyPassage(dxW,SWIM)
      const clearance = 1.15*scale
      const course = otterLoop(otterHome,otterLog,scale)
      const guest = { x: 0, y: 0, z: 0, share: 0 }
      // Where it is shown, where its own round had it, and whether it is off that round.
      const round = newAquaticPose(), at = { x: 0, y: 0, z: 0, yaw: 0 }, was = { x: 0, y: 0, z: 0, yaw: 0 }
      let away = false, bend = 0, lastShown = NaN
      // Whom it goes along with, how far it has got with that, and when it was last asked.
      let friend: number | undefined, along = 0, asked = NaN
      const animate: Pose = (t, curiosity, turn, seconds, _depth, curPeople) => {
        let met = false, best = 14
        if (curPeople) for (const p of curPeople) {
          const dx = dxW(otterHome.x, p.x), dz = dxW(otterHome.z, p.z), far = Math.hypot(dx, dz)
          if (!(far < 14) || !Number.isFinite(p.y)) continue
          const diver = p.y <= lakeWaterY - 0.35 && (calm.get(p.id)?.speed ?? 0) <= 3.8
          // One at a time: whoever else is near waits until it has parted from the one it has. One who drives off is let go.
          if (!diver || p.id !== friend && (along || far >= best)) continue
          best = far; friend = p.id; met = true
          guest.x = otterHome.x + dx; guest.y = p.y; guest.z = otterHome.z + dz
        }
        // A diver may slow down in one frame. The otter swims over to them, and back to its round, in a few seconds.
        const dt = seconds > asked ? seconds - asked : 0
        along = Math.max(0, Math.min(1, along + (met ? 1 : -1) * dt / ALONG))
        asked = seconds
        if (!met && !along) friend = undefined
        guest.share = along * along * (3 - 2 * along)
        const loop = passage.otterCourse(course,parked,lakeWaterY,clearance,otterWater)
        evaluateRiverOtterPose(otterHome, otterLog, land, surface, shown, phaseOffset, scale, along ? guest : undefined, aPose, loop)
        const own = along ? evaluateRiverOtterPose(otterHome, otterLog, land, surface, shown, phaseOffset, scale, undefined, round, loop) : aPose
        const { x, y, z, yaw } = own
        if (along || away) {
          // A departing diver can move the target behind the otter. Paddle round before
          // advancing, even inside the last metre or when the target is a single step away.
          const travel = Math.hypot(dxW(was.x,x), y - was.y, dxW(was.z,z))
          const most = Math.max(SWIM * dt, Math.min(2*dt,travel))
          const turns = Math.max(VEER * dt, Math.abs(angle(yaw - was.yaw)))
          const dx = dxW(at.x,aPose.x), dy = aPose.y - at.y, dz = dxW(at.z,aPose.z)
          const far = Math.hypot(dx, dy, dz), flat = Math.hypot(dx, dz)
          const bearing = flat > 1e-6 ? angle(Math.atan2(-dz, dx) - at.yaw) : 0
          const steer = far > most || Math.abs(bearing) > Math.PI / 4
          const veer = steer && flat > 1e-6 ? bearing : angle(aPose.yaw - at.yaw)
          const turned = Math.max(-turns, Math.min(turns, veer))
          away = steer || Math.abs(veer) > turns
          aPose.yaw = at.yaw + turned
          if (steer) {
            const share = Math.min(1, most / far), remaining = bearing - turned
            // Allow a small sideways correction near the target, fading it out
            // through a tight turn. The horizontal and vertical steps share one budget.
            const forward = Math.max(0, Math.cos(remaining))
            const slip = remaining * forward * THREE.MathUtils.smoothstep(1.4 - far, 0, 1.1)
            const run = flat * share * forward, course = aPose.yaw + slip
            aPose.x = at.x + Math.cos(course) * run; aPose.y = at.y + dy * share; aPose.z = at.z - Math.sin(course) * run
          }
        }
        // Only the visit has steering history. Ignore a seek, a pause or a return from culling.
        const elapsed = shown - lastShown
        if (dt > 0 && dt < .25 && elapsed > 0 && elapsed < .25) {
          const steering = along || away ? THREE.MathUtils.clamp(angle(aPose.yaw - at.yaw) / (VEER * dt), -1, 1) : 0
          bend = calmly(bend, steering, 3 * dt)
        } else bend = 0
        lastShown = shown
        look.bend = bend
        was.x = x; was.y = y; was.z = z; was.yaw = yaw
        at.x = aPose.x; at.y = aPose.y; at.z = aPose.z; at.yaw = aPose.yaw
        root.position.set(aPose.x, aPose.y, aPose.z)
        root.rotation.y = aPose.yaw
        body.rotation.z = aPose.pitch
        body.rotation.x = aPose.roll
        look.pace = aPose.pace
        look.submerged = aPose.submerged
        look.rest = aPose.rest
        look.play = aPose.play
        look.curiosity = Math.max(curiosity, 0.85 * guest.share)
        look.turn = turn
        drive()(shown + phaseOffset, look)
        return aPose.submerged
      }
      // Its body rolls right over as it swims up or down, and its long tail beats all the while.
      const furthest = Array.from({ length: 16 }, (_, k) => () => {
        body.rotation.set(k * Math.PI / 4, 0, k < 8 ? -.36 : .36)
        drive()(k * .4, { ...look, pace: 1, submerged: 1, rest: 0, play: 1, curiosity: .85, turn: k % 2 ? .64 : -.64, bend: k % 2 ? 1 : -1 })
      })
      actors.push({
        passage, clearance,
        root, animate, furthest, phase: phaseOffset, range: mobile ? 46 : 82, swimmer: false, radius: 12,
        wildlifeId: 'alpine-river-otter', wildlifeLabel: 'river otters', wildlifeBuffer: 3.6,
        fallbackPos: { x: otterHome.x, y: lakeWaterY, z: otterHome.z },
        shieldState: createCreatureShieldState(),
        shieldRadius: 0.36 * scale, shieldRx: 0.44 * scale, shieldRy: 0.20 * scale, shieldRz: 0.22 * scale, shieldOffsetX: 0, shieldOffsetY: 0.04,
      })
    }
  }
  // Freshwater western painted pond turtles (pair): calm basking on half-sunken logs or shore
  // stones and quiet four-flipper gliding just above the cobble lake bed.
  if (freshwater.turtleGlide) {
    const glide = freshwater.turtleGlide
    const bask = freshwater.turtleBask
    const log = bask && freshwater.sunkenLogs.find(l => l.baskSpot?.x === bask.x && l.baskSpot.z === bask.z)
    const slope = log ? Math.atan2(log.end.y - log.start.y, Math.hypot(log.end.x - log.start.x, log.end.z - log.start.z)) : 0
    const turtleSpecs = [
      ['Painted pond turtle', 1.0, 4.0, 0x821c1, true],
      ['Pond turtle', 0.86, 30.0, 0x821d7, false],
    ] as const
    for (const [name, scale, phaseOffset, salt, usesPrimaryBask] of turtleSpecs) {
      const root = joint(group, name, glide.x, lakeWaterY - 0.8, glide.z)
      const body = joint(root, `${name} pose`)
      yield
      const drive = later(`${name} ${seed}`, () => pondTurtleSteps({ ...ctx, random: randomStream(seed ^ salt) }, body, scale))
      const aPose = newAquaticPose()
      const look: FreshwaterLook = { pace: 0.5, submerged: 1, rest: 0, play: 0, curiosity: 0, turn: 0 }
      // The turns on the log are half a round apart. Both fit on its
      // crest in turn, while a broad bank has room for a second spot.
      const myBask = usesPrimaryBask || log ? bask : (bask ? {
        ...bask,
        x: bask.x - bask.waterDirZ * 0.48,
        z: bask.z + bask.waterDirX * 0.48,
      } : undefined)
      const animate: Pose = (t, curiosity, turn, _seconds, depth) => {
        evaluatePondTurtlePose(myBask, glide, land, surface, shown, phaseOffset, depth, aPose)
        root.position.set(aPose.x, aPose.y, aPose.z)
        root.rotation.y = aPose.yaw
        body.rotation.z = log ? THREE.MathUtils.lerp(aPose.pitch, slope, aPose.rest) : aPose.pitch
        body.rotation.x = aPose.roll
        // Its pace stays as it is: the stroke is the clock times the pace, and that clock is a big number (#1148).
        look.submerged = aPose.submerged
        look.rest = aPose.rest
        look.play = aPose.play
        look.curiosity = curiosity
        look.turn = turn
        drive()(t, look)
        return aPose.submerged
      }
      actors.push({
        passage:new ValleyPassage(dxW), clearance:.51*scale, perch:myBask,
        root, animate, phase: phaseOffset, roomVisit: true, range: mobile ? 36 : 68, swimmer: true, radius: 8,
        wildlifeId: 'alpine-pond-turtle', wildlifeLabel: 'pond turtles', wildlifeBuffer: 3.4,
        fallbackPos: { x: glide.x, y: lakeWaterY, z: glide.z },
        shieldState: createCreatureShieldState(),
        shieldRadius: 0.24 * scale, shieldRx: 0.26 * scale, shieldRy: 0.14 * scale, shieldRz: 0.20 * scale, shieldOffsetX: 0, shieldOffsetY: 0.05,
        yields: true,
      })
    }
  }
  // Common diving loon: serene open-water Alpine icon with checkered plumage, surface peering,
  // and smooth head-first deep dives across the lake floor.
  if (freshwater.loonHome) {
    const loonHome = freshwater.loonHome
    const root = joint(group, 'Common loon', loonHome.x, lakeWaterY, loonHome.z)
    const body = joint(root, 'Common loon pose')
    yield
    const drive = later(`Common loon ${seed}`, () => divingLoonSteps({ ...ctx, random: randomStream(seed ^ 0x931f5) }, body))
    const loonTrail = wake(root, mobile, 'common loon')
    ripples.push(loonTrail)
    const aPose = newAquaticPose()
    const look: FreshwaterLook = { pace: 0.5, submerged: 0, rest: 0, play: 0, curiosity: 0, turn: 0 }
    const animate: Pose = (t, curiosity, turn, _seconds, depth) => {
      evaluateDivingLoonPose(loonHome, land, surface, shown, 7.5, depth, aPose)
      root.position.set(aPose.x, aPose.y, aPose.z)
      root.rotation.y = aPose.yaw
      body.rotation.z = aPose.pitch
      body.rotation.x = aPose.roll
      loonTrail.scale.z = 0.85 + 0.06 * Math.sin(t * 2.6)
      loonTrail.material.opacity = (1 - aPose.submerged) * (0.24 + 0.55 * aPose.pace)
      look.pace = aPose.pace
      look.submerged = aPose.submerged
      look.rest = aPose.rest
      look.play = aPose.play
      look.curiosity = curiosity
      look.turn = turn
      drive()(t, look)
      return aPose.submerged
    }
    actors.push({
      passage:new ValleyPassage(dxW), clearance:1.05,
      root, animate, phase: 7.5, roomVisit: true, range: mobile ? 55 : 95, swimmer: true, radius: 12,
      // Survey both ends of the wingbeat as well as the longest underwater reach.
      furthest: [46.52, 46.98, 28].map(t => () => {
        shown = t - 7.5
        animate(t, 0, 0, shown, 0)
      }),
      wildlifeId: 'alpine-common-loon', wildlifeLabel: 'a common loon', wildlifeBuffer: 3.8,
      fallbackPos: { x: loonHome.x, y: lakeWaterY, z: loonHome.z },
      shieldState: createCreatureShieldState(),
      shieldRadius: 0.42, shieldRx: 0.48, shieldRy: 0.26, shieldRz: 0.24, shieldOffsetX: 0, shieldOffsetY: 0.10,
    })
  }
  yield
  // The buck sets the shared skeleton size for every coat, as it does in the completed batch.
  const warming = typeof game.add === 'function'
  if (warming) batch.standIn(group,palette.fur,palette.polished,!mobile,32)
  group.visible = false
  let ready = false
  const bodies = new LateJob((function* (): Generator<SliceStep,void> {
    for (const sculpt of sculpts) { yield; yield* sculpt }
    sculpts.length = 0
    yield* batch.buildSteps(group,palette.fur,palette.polished,!mobile)
    yield* fitShields()
    markStaticCurveTree(group)
    ready = true
  })())
  // Made again after a brush stroke (#542), it wears the shapes it had: nobody is to see the valley without its animals.
  const worn = batch.expect(shapes)
  // Pre-seed a small pool of real CreatureShieldVisual meshes (up to 2 idle) and warm the primary
  // one behind entry cover so bumping any animal never triggers a live NodeBuilder build (#408).
  const MAX_POOLED_CREATURE_SHIELDS = 2
  const shieldPool: CreatureShieldVisual[] = [new CreatureShieldVisual(scene)]
  shieldPool[0].resetForPool()
  let disposed = false
  let shieldWarmPending = false
  const acquireCreatureShield = (): CreatureShieldVisual => {
    const recycled = shieldPool.pop()
    if (recycled) {
      recycled.activateFromPool()
      return recycled
    }
    return new CreatureShieldVisual(scene)
  }
  const releaseCreatureShield = (visual: CreatureShieldVisual): void => {
    if (shieldPool.length < MAX_POOLED_CREATURE_SHIELDS) {
      visual.resetForPool()
      shieldPool.push(visual)
      return
    }
    visual.dispose()
  }
  // The animals' pipelines are built under the loading cover, not when one walks into view.
  const warmWildlifeMeshes = function* (): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    if (herd.length > 0) yield herd[0].shade
    for (const ripple of ripples) yield ripple
    const warmShield = shieldPool[0]
    if (warmShield) {
      warmShield.prepareForWarm(camera)
      shieldWarmPending = true
      yield warmShield.mesh
    }
  }
  const lakeRadius = Math.max(150, Math.min(260, frame.lake.radius + 110))
  const inletRadius = frame.waterY !== undefined ? lakeRadius : 150
  const nearValley = (margin = 0): boolean => {
    const inRange = (x: number, y: number, z: number) => {
      const dy = y - lakeWaterY
      return dist2W(x, z, frame.origin.x, frame.origin.z) + dy * dy < (inletRadius + margin) ** 2
        || dist2W(x, z, frame.lake.centre.x, frame.lake.centre.z) + dy * dy < (lakeRadius + margin) ** 2
    }
    const eye = camera.position
    if (Number.isFinite(eye.x + eye.y + eye.z) && inRange(eye.x, eye.y, eye.z)) return true
    const driver = worldPeople()[0]
    if (driver && inRange(driver.x, driver.y, driver.z)) return true
    for (const { p } of game.pendingResumes?.() ?? []) {
      if (inRange(p[0], p[1], p[2])) return true
    }
    return false
  }
  const warmUp = {
    precompileMeshes: warmWildlifeMeshes, precompileQualityMeshes: warmWildlifeMeshes,
    async warmCpuDuringBatch(yieldFrame: (label:string)=>Promise<void>) {
      const eye = camera.position
      const eyePlaced = Number.isFinite(eye.x + eye.y + eye.z) && (eye.x !== 0 || eye.y !== 0 || eye.z !== 0)
      if (bodies.done || (eyePlaced && !nearValley(0))) return
      await bodies.covered(yieldFrame,'Building valley wildlife',2)
      update(last)
    },
    prepareWorldCapture() {
      if (bodies.done) return
      bodies.now()
      update(last)
    },
    dispose() {},
  }
  if (warming) game.add(warmUp,'Wildlife warm-up')
  markStaticCurveTree(group)
  const previous = camera.position.clone()
  let last = 0
  // How fast each vehicle is going and how long it has been unhurried, by id. Any vehicle
  // passing close and fast is made room for; only a person can be a patient visitor.
  const calm = new Map<number, { x: number; z: number; ax: number; az: number; since: number; speed: number; seen: number }>()
  const self: WorldPerson = { id: 0, x: 0, y: 0, z: 0 }
  const alone = [self]
  const standing = { x: 0, z: 0, hx: 1, hz: 0 }
  let thinking: {
    began: number; since: number; offer: number; until: number; who: number
    room: ReturnType<typeof creatureRoom>
    search: ReturnType<typeof visitSteps>
    answer?: ReturnType<typeof advanceVisit>
  } | undefined
  const shieldActor: ShieldActor = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false }
  const bounceOut = createShieldBounce()
  // Shared per-vehicle bounce cooldown across every animal so two adjacent creatures (such as
  // a doe and fawn walking side by side) can never ping-pong a vehicle on consecutive frames.
  const shieldVehicleCooldowns = new Map<number, number>()
  const parked: Parked[] = []
  const passing: Parked[] = []
  const dry = (x:number,z:number) => land(x,z) > lakeWaterY && distW(x,z,pad.x,pad.z) > pad.radius+.24 && (clear?.(x,z,.24) ?? true)
  const waterLane = (depth:number,belly:number,radius:number) => (x:number,z:number,y:number) => {
    const floor=land(x,z)
    return floor <= Math.min(surface(x,z)-depth,y-belly) && (clear?.(x,z,radius) ?? true)
  }
  const patrolWater = waterLane(.5,.28,.45)
  const otterWater = waterLane(.42,.38,.22)
  const shallow = waterLane(.1,.06,.16)
  // The turtle can step off its log before it has swimming depth. Only
  // allow this on the perch, above the bed and clear of obstructions.
  const bask=freshwater.turtleBask
  const byLog = (x:number,z:number,y:number) => shallow(x,z,y) ||
    (!!bask && dist2W(x,z,bask.x,bask.z)<1 && y>=surface(x,z)-.04 &&
      land(x,z)<=y-.02 && (clear?.(x,z,.16) ?? true))
  const fallbackSpeed = (id: number) => calm.get(id)?.speed ?? 0
  const hideShield = (s: Shielded) => {
    if (!s.shieldVisual) return
    releaseCreatureShield(s.shieldVisual)
    s.shieldVisual = undefined
  }
  const placeShieldActor = (
    target: Shielded, x: number, y: number, z: number, yaw: number, naturalEscape: boolean,
  ) => {
    const cy = Math.cos(yaw), sy = Math.sin(yaw)
    shieldActor.x = x + target.shieldOffsetX * cy
    shieldActor.y = y + target.shieldOffsetY
    shieldActor.z = z - target.shieldOffsetX * sy
    shieldActor.radius = target.shieldRadius
    shieldActor.naturalEscape = naturalEscape
  }
  let tileOffsetX = 0
  let tileOffsetZ = 0
  const syncShield = (
    target: Shielded, x: number, y: number, z: number, yaw: number, naturalEscape: boolean,
    dt: number, seconds: number, vehicles: readonly WorldPerson[], cheap: boolean,
  ) => {
    if (!(faunaShield.value > 0)) { hideShield(target); return }
    placeShieldActor(target, x, y, z, yaw, naturalEscape)
    if (stepCreatureShield(target.shieldState, shieldActor, vehicles, seconds, faunaShieldBounce.value, bounceOut, fallbackSpeed, shieldVehicleCooldowns, wrapSize)) {
      // The animal steps off a parked hull. Its shield can still light up,
      // but only a moving vehicle should receive a deflection.
      if (!('passage' in target) || !parked.some(h=>h.id===bounceOut.vehicleId && !h.drifting))
        deflectVehicle(bounceOut.vehicleId, bounceOut.vx, bounceOut.vy, bounceOut.vz, bounceOut.wx, bounceOut.wy, bounceOut.wz)
    }
    const newPulse = target.shieldState.pulseSeq > (target.lastShieldPulseSeq ?? 0)
    if (newPulse || target.shieldVisual) {
      if (newPulse) target.lastShieldPulseSeq = target.shieldState.pulseSeq
      const visual = target.shieldVisual ??= acquireCreatureShield()
      visual.update(dt, seconds, target.shieldState, shieldActor.x + tileOffsetX, shieldActor.y, shieldActor.z + tileOffsetZ,
        target.shieldRx, target.shieldRy, target.shieldRz, yaw, cheap)
      if (!visual.mesh.visible) {
        releaseCreatureShield(visual)
        target.shieldVisual = undefined
      }
    }
  }
  // The swimming beaver uses its natural defensive state (a calm dive) when shots land nearby
  // (owner, 17 December 2026: "If I shoot a beaver with a laser, it should simply dive and
  // disappear. Not afraid of me, just disappointed."). Vulnerable land animals stay completely
  // calm inside an automatic temporary planetary Zorb force field that absorbs the shot.
  const SHOT_GONE = 18, SHOT_NEAR = 3
  const unhear = onDisturbance((x,y,z,radius,_source,kind) => {
    if (disposed || kind !== DISTURBANCE_LASER || game.isPaused) return
    for (const actor of actors) {
      // A second splash above the tunnel can extend an existing dive.
      if (!actor.swimmer || (!actor.root.visible && !actor.patrol?.inside())) continue
      const p = actor.root.position
      if (dist2W(p.x, p.z, x, z) < (SHOT_NEAR+radius)**2) actor.shotUntil = last+SHOT_GONE
    }
    if (!(faunaShield.value > 0)) return
    for (const deer of herd) {
      if (!deer.root.visible) continue
      placeShieldActor(deer, deer.pose.x, deer.pose.y, deer.pose.z, deer.pose.yaw, false)
      absorbCreatureShieldLaser(deer.shieldState, shieldActor, x, y, z, radius, last, wrapSize)
    }
    for (const animal of small) {
      if (!animal.root.visible) continue
      placeShieldActor(animal, animal.pose.x, animal.pose.y, animal.pose.z, animal.pose.yaw, false)
      absorbCreatureShieldLaser(animal.shieldState, shieldActor, x, y, z, radius, last, wrapSize)
    }
  })
  // Intercept live in-flight laser bolts passing directly through a protected animal's tight shell,
  // lighting up the exact entry spot facing the shooter even when the bolt doesn't hit nearby ground.
  let shotDt = 1 / 60, shotNow = 0
  const scanActiveShot = (x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
    for (const deer of herd) {
      if (!deer.root.visible) continue
      placeShieldActor(deer, deer.pose.x, deer.pose.y, deer.pose.z, deer.pose.yaw, false)
      absorbCreatureShieldShot(deer.shieldState, shieldActor, x, y, z, vx, vy, vz, shotDt, shotNow, wrapSize)
    }
    for (const animal of small) {
      if (!animal.root.visible) continue
      placeShieldActor(animal, animal.pose.x, animal.pose.y, animal.pose.z, animal.pose.yaw, false)
      absorbCreatureShieldShot(animal.shieldState, shieldActor, x, y, z, vx, vy, vz, shotDt, shotNow, wrapSize)
    }
  }
  let selfReady = false
  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    // Precompile can finish before the animals do. Active shields have left the pool.
    if (shieldWarmPending) {
      shieldWarmPending = false
      for (const pooled of shieldPool) pooled.resetForPool()
    }
    if (!ready) {
      if (game.worldInView !== false) {
        if (nearValley(60)) bodies.now()
        else if (game.worldInView && game.landingSettled !== false) {
          void bodies.queued(2, () => !disposed && game.worldInView && game.landingSettled !== false)
        }
      }
      if (!ready) return
    }
    const eye = camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const initialized = Number.isFinite(shown)
    const rawDt = seconds - last
    const paused = Boolean(game.isPaused)
    // Pause and Ultra Shot capture redraws call afterCamera() with game.time frozen (dt === 0) or
    // game.isPaused true. Never snap `shown` to live wall-clock dayNow() or advance behavior state
    // while paused; keep poses, gaits, and head turns completely frozen while still syncing LOD (#796).
    const frozen = initialized && (paused || !(rawDt > 0))
    const dt = frozen ? 0 : rawDt
    const simTime = frozen ? last : seconds
    if (!frozen) last = seconds
    const eyeMove2 = dist2W(eye.x, eye.z, previous.x, previous.z) + (eye.y - previous.y) ** 2
    const gentle = !frozen && dt>0 && dt<.6 && eyeMove2<(1.4*dt)**2
    const gazeEye = frozen ? previous : eye
    if (!frozen) previous.copy(eye)
    // Classic lakes omit waterY, but their far shore can still be hundreds of metres from the inlet.
    const eyeDy = eye.y - lakeWaterY
    const dOrig2 = dist2W(eye.x, eye.z, frame.origin.x, frame.origin.z) + eyeDy * eyeDy
    const dLake2 = dist2W(eye.x, eye.z, frame.lake.centre.x, frame.lake.centre.z) + eyeDy * eyeDy
    const returning = !group.visible
    group.visible = dOrig2 < inletRadius * inletRadius || dLake2 < lakeRadius * lakeRadius
    // The quality level scales how far off animals are drawn; at zero none are.
    const reach = faunaRange.value
    if (!(reach > 0)) group.visible = false
    if (!group.visible) {
      // Coming back counts as arriving: the loon's first slot in view is skipped again.
      loonSlot = Number.NaN
      if (frozen) {
        // Shields live under the scene, outside the culled family.
        for (const actor of actors) if (actor.shieldVisual) actor.shieldVisual.mesh.visible=false
      } else {
        for (const actor of actors) { actor.quietSince = undefined; hideShield(actor) }
        for (const deer of herd) hideShield(deer)
        for (const animal of small) hideShield(animal)
      }
      return
    }
    if (hasWrap) {
      const nextTileX = nearestImage(frame.origin.x, eye.x, wrapSize) - frame.origin.x
      const nextTileZ = nearestImage(frame.origin.z, eye.z, wrapSize) - frame.origin.z
      if (nextTileX !== tileOffsetX || nextTileZ !== tileOffsetZ) {
        tileOffsetX = nextTileX
        tileOffsetZ = nextTileZ
        group.position.set(tileOffsetX, 0, tileOffsetZ)
        group.updateMatrix()
        group.updateMatrixWorld(true)
      }
    }
    const close = faunaDetail.value >= 1
    if (!frozen) {
      const room = dayNow()
      // Match WhaleSharkClock.SNAP_GAP (20 s) so resuming after a pause or Ultra Shot catches up
      // smoothly instead of teleporting wildlife forward on the first unpaused frame (#796).
      if (returning || !initialized || !(Math.abs(room-shown) < 20) || !(dt > 0 && dt < .6)) shown = room
      else shown += dt*(1+Math.max(-.5,Math.min(.5,(room-shown-dt)*.5)))
      // The loon wails now and then at dusk and dawn, from its home water, by the sun over that water (not over the
      // camera, #863). The first slot seen is skipped, so arriving at the lake never sets one off.
      if (freshwater.loonHome) {
        const slot = Math.floor(shown / LOON_SLOT_SECONDS)
        if (slot !== loonSlot) {
          if (Number.isFinite(loonSlot) && loonCalls(slot, seed, hourWhere(freshwater.loonHome.x, wrapSize, shown))) {
            emitCreatureSound(CREATURE_SOUND_LOON, freshwater.loonHome.x, lakeWaterY, freshwater.loonHome.z)
          }
          loonSlot = slot
        }
      }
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
        if (!was) { calm.set(person.id,{x:person.x,z:person.z,ax:person.x,az:person.z,since:simTime,speed:0,seen:simTime}); continue }
        was.seen = simTime
        // Speed is averaged over a quarter second: physics steps make single frames lumpy.
        if (dt > 0 && dt < .6) was.speed += (distW(was.x,was.z,person.x,person.z)/dt-was.speed)*Math.min(1,dt*4)
        was.x = person.x; was.z = person.z
        // Settled means staying within a metre of where it stopped; a parked vehicle rocking
        // on its springs is still settled.
        if (distW(was.ax,was.az,person.x,person.z) > 1) { was.ax = person.x; was.az = person.z; was.since = simTime }
      }
      if (calm.size > vehicles.length + 16) {
        for (const [id, entry] of calm) {
          if (simTime - entry.seen > 30) calm.delete(id)
        }
      }
      if (shieldVehicleCooldowns.size > 32) {
        for (const [id, ts] of shieldVehicleCooldowns) {
          if (simTime - ts > 10) shieldVehicleCooldowns.delete(id)
        }
      }
    }
    // In a room, a trip is the room's word (world/creatures/events.ts): this client proposes one
    // only for the person or bots it speaks for, and every client plays the record that comes back.
    const agreeing = creatureRoom()
    if (!frozen && dt > 0 && faunaShield.value > 0) {
      shotDt = dt; shotNow = simTime
      forEachActiveShot(scanActiveShot)
    }
    for (const deer of herd) {
      const { member, root, pose, phase } = deer
      const index = herd.indexOf(deer)
      creaturePose(plan,0,index,shown,land,pose)
      if (!frozen) followCreatureTrip(plan,CREATURE_PLANS.sierraDeer,0,index,shown,deer)
      // The fawn is the curious one: it walks over to a person who has waited quietly nearby,
      // looks, and comes back to its place before the family moves on.
      if (!frozen && index === 1 && (deer.trip || pose.moving)) thinking = undefined
      let visiting = -1
      if (deer.trip) {
        visiting = visitPose(plan.groups[0],deer.trip,shown,land,pose)
        // Hooves as it steps off, once per trip, and not for a trip joined part way through.
        const firstStep = deer.trip.start + (deer.trip.delay ?? 0)
        if (!frozen && deer.trip !== deer.stepped && shown >= firstStep) {
          deer.stepped = deer.trip
          if (shown < firstStep + 1.5) emitCreatureSound(CREATURE_SOUND_HOOVES, pose.x, pose.y, pose.z)
        }
        if (!frozen && shown >= deer.trip.end) { deer.tripEnd = deer.trip.end; deer.trip = undefined }
      } else if (!frozen && index === 1 && !pose.moving && pose.since > .5 && shown + 1.5 > (deer.settled ?? 0)) {
        // Use the last part of the visitor's quiet wait to consider the
        // routes. Freeze the start, target and hoof prints across frames.
        let guest: WorldPerson | undefined, best = VISIT_FAR
        for (const person of people) {
          if (!Number.isFinite(person.x + person.z)) continue
          const d = distW(pose.x,pose.z,person.x,person.z)
          if (agreeing && !agreeing.speaksFor(person.id)) continue
          if (d > VISIT_NEAR && d < best && simTime-(calm.get(person.id)?.since ?? simTime) > 1.5) { best = d; guest = person }
        }
        if (!guest) thinking = undefined
        else {
          const since = calm.get(guest.id)!.since
          if (thinking && (guest.id !== thinking.who || since !== thinking.since || thinking.room !== agreeing
            || shown < thinking.began || shown > thinking.offer + .5)) thinking = undefined
          if (!thinking) {
            const offer = Math.ceil((shown + 1.5)*2)/2
            const start = offer + (agreeing ? CREATURE_EVENT_LEAD : 0)
            const spare = creatureStanding(plan,0,index,start,standing) - 3
            if (spare > 9) {
              const gx = standing.x + dxW(standing.x, guest.x), gz = standing.z + dxW(standing.z, guest.z)
              thinking = { began: shown, since, offer, who: guest.id, room: agreeing, until: start + spare,
                search: visitSteps(plan.groups[0], index, { ...standing }, start, gx, gz, spare) }
            }
          }
          if (thinking) {
            if (!thinking.answer?.done) thinking.answer = advanceVisit(thinking.search)
            if (thinking.answer.done && shown >= thinking.offer && simTime - since > 3 && pose.since > 2) {
              const trip = thinking.answer.value
              if (trip && agreeing) sendChosenTrip(agreeing, CREATURE_PLANS.sierraDeer, 0, CREATURE_VISIT, guest.id, trip)
              else if (trip) { deer.trip = trip; deer.visitor = guest.id }
              deer.settled = trip ? thinking.until : thinking.offer + 4
              thinking = undefined
            }
          }
        }
      }
      // Any deer makes room for a vehicle passing close and fast, at a walk, and takes no
      // further notice of it.
      if (!frozen && !deer.trip && !pose.moving && shown > (deer.aside ?? 0)) for (const person of vehicles) {
        if (!Number.isFinite(person.x + person.z)) continue
        if ((calm.get(person.id)?.speed ?? 0) < ASIDE_SPEED || distW(pose.x,pose.z,person.x,person.z) > ASIDE_NEAR) continue
        if (agreeing && !agreeing.speaksFor(person.id)) continue
        deer.aside = shown+6
        const spare = creatureStanding(plan,0,index,shown,standing)-3
        if (spare > 5) {
          const vx = standing.x + dxW(standing.x, person.x), vz = standing.z + dxW(standing.z, person.z)
          // Start locally only if the room has not answered by the first step.
          if (agreeing) deer.pending = proposeCreatureTrip(plan,CREATURE_PLANS.sierraDeer,0,index,CREATURE_ASIDE,shown,vx,vz,person.id)
          else deer.trip = planStepAside(plan.groups[0],index,standing,Math.ceil(shown*2)/2,vx,vz,spare)
        }
        deer.visitor = undefined
        break
      }
      const distance = dist2W(eye.x, eye.z, pose.x, pose.z) + (eye.y - pose.y) ** 2
      root.visible = distance < (deerRange*reach)**2
      // Far enough off, the plain version of the animal is indistinguishable and far cheaper.
      root.userData.level = distance > (deerMid*reach)**2 ? 2 : distance > (deerNear*reach)**2 ? 1 : 0
      if (!root.visible) {
        if (!frozen) unwatch(deer)
        for (const patch of deer.hooves) patch.visible = false
        hideShield(deer)
        continue
      }
      if (!paused) syncShield(deer,pose.x,pose.y,pose.z,pose.yaw,false,dt,simTime,vehicles,mobile || distance > 55*55)
      applyCreaturePose(deer.rig,member,pose)
      // Thin legs drop out of the shadow map, so a planted hoof gets its own contact shade.
      for (let i = 0; i < deer.hooves.length; i++) {
        const patch = deer.hooves[i], foot = pose.feet[i]
        patch.visible = close && foot.stance === 1 && distance < 45*45
        if (patch.visible) patch.position.set(foot.x,foot.y+.014,foot.z)
      }
      // The soft shade under an animal is lost in the grass by the far level: one draw fewer.
      deer.shade.visible = root.userData.level < 2
      deer.shade.rotation.set(pose.roll,0,pose.pitch)
      // A deer looks up only while it is standing; one on the move keeps its own counsel.
      let curiosity = pose.moving ? 0 : (frozen ? attentionAt(deer,simTime) : attention(deer,simTime,gentle,distance,13,phase))
      if (!frozen && pose.moving) deer.quietSince = undefined
      let lookX = gazeEye.x, lookZ = gazeEye.z
      let play = 0
      if (visiting >= 0 && deer.trip) {
        const guest = people.find(person => person.id === deer.visitor)
        if (guest) { lookX = guest.x; lookZ = guest.z }
        curiosity = visiting
        play = visitPlay(deer.trip, shown)
      } else if (!pose.moving) {
        // The doe watches warmly when her fawn is visiting a patient person, and any standing
        // deer turns curiously toward a slow, gentle vehicle cruising quietly nearby.
        const fawnTrip = index === 0 ? herd[1]?.trip : undefined
        if (fawnTrip?.gaze) {
          const guest = people.find(person => person.id === herd[1].visitor)
          if (guest) { lookX = guest.x; lookZ = guest.z; curiosity = Math.max(curiosity, .72) }
        } else {
          let slowGuest: WorldPerson | undefined, bestSlow = 15
          for (const person of people) {
            if (!Number.isFinite(person.x + person.z)) continue
            const sp = calm.get(person.id)?.speed ?? 0
            if (sp > 2.8) continue
            const d = distW(pose.x, pose.z, person.x, person.z)
            if (d > 2.8 && d < bestSlow) { bestSlow = d; slowGuest = person }
          }
          if (slowGuest) {
            lookX = slowGuest.x; lookZ = slowGuest.z
            const warmth = THREE.MathUtils.smoothstep(15 - bestSlow, 0, 10) * .55
            curiosity = Math.max(curiosity, warmth)
          }
        }
      }
      const direction = Math.atan2(-dxW(pose.z,lookZ),dxW(pose.x,lookX))-pose.yaw
      const toward = THREE.MathUtils.clamp(Math.atan2(Math.sin(direction),Math.cos(direction)),-.64,.64)
      const scan = .55*Math.sin(shown*.37+phase)
      const cruise = member.spec.species.walk.speed*member.spec.scale
      const feed = deer.meal = calmly(deer.meal,Math.max(pose.graze,pose.drink),MIND*dt)
      const alert = deer.heed = calmly(deer.heed,Math.max(.75*pose.look,curiosity),MIND*dt)
      const rest = deer.ease = calmly(deer.ease,pose.rest,MIND*dt)
      const turn = deer.way = calmly(deer.way,curiosity > .02 ? toward : scan,TURN*dt)
      // While she walks there is nothing left until she steps off, and as she arrives it is the whole stop at once.
      const leaving = deer.leave = calmly(deer.leave,1-THREE.MathUtils.smoothstep(pose.until,1,3),MIND*dt)
      deer.animate(shown%3600+phase,{
        feed, alert, turn, rest,
        drink: Math.min(feed, pose.drink), waterY: lakeWaterY,
        gait: pose.gait, since: pose.since, until: pose.until, leaving,
        pace: Math.min(1,pose.speed/cruise), stride: pose.stride, play,
      })
      applyCreatureLegs(deer.rig, member, pose)
    }
    if (!frozen) parkedHulls(parked,vehicles,fallbackSpeed,passing)
    for (const animal of small) {
      const { member, root, pose, phase, range } = animal
      const model = animal.model()
      const following = initialized && !returning && root.visible && dt<.6
      // A whole group stays inside its home range: skip the pose for one far out of sight.
      const home = smallSpecs[animal.group].home
      if (dist2W(eye.x, eye.z, home.x, home.z) > (range+home.radius)**2) {
        root.visible = false
        if (!frozen) unwatch(animal)
        hideShield(animal)
        continue
      }
      creaturePose(smallPlan,animal.group,animal.index,shown,land,pose)
      // Curious cottontails (group 0) and chipmunk (group 1) hop or scurry closer to a quiet,
      // patient player to sit up and inspect them, then return cleanly to their shared round.
      let smallVisiting = -1
      if (animal.trip) {
        smallVisiting = visitPose(smallPlan.groups[animal.group], animal.trip, shown, land, pose)
        if (!frozen && shown >= animal.trip.end) animal.trip = undefined
      } else if (!frozen && !animal.passage.waiting && (animal.group === 0 || animal.group === 1) && !pose.moving && pose.since > (animal.group === 1 ? .5 : 1.8) && shown > (animal.settled ?? 0)) {
        const groupBusy = small.some(other => other.group === animal.group && other.trip)
        const minSpare = animal.group === 0 ? 7.5 : 3.2
        const margin = animal.group === 0 ? 2.2 : .5
        const spare = groupBusy ? 0 : creatureStanding(smallPlan, animal.group, animal.index, shown, standing) - margin
        if (spare > minSpare) {
          const near = animal.group === 0 ? 2.6 : 1.8, far = smallFar(animal.group)
          let guest: WorldPerson | undefined, best = far
          for (const person of people) {
            if (!Number.isFinite(person.x + person.z)) continue
            const info = calm.get(person.id)
            if ((info?.speed ?? 0) > 1.5 || simTime - (info?.since ?? simTime) < 2.0) continue
            const d = distW(standing.x, standing.z, person.x, person.z)
            if (d > near && d < best) { best = d; guest = person }
          }
          if (guest) {
            const gx = standing.x + dxW(standing.x, guest.x), gz = standing.z + dxW(standing.z, guest.z)
            animal.trip = planVisit(
              smallPlan.groups[animal.group], animal.index, standing, Math.ceil(shown * 2) / 2,
              gx, gz, spare,
              animal.group === 0
                ? { near: 2.6, far, keeps: 2.2, maxWalk: 2.6, rest: 6.5, least: 2.2 }
                : { near: 1.8, far, keeps: 1.4, maxWalk: .9, rest: 2.2, least: .8 },
              guest.heading === undefined ? undefined : {heading:guest.heading,hull:guest.hull},
            )
            animal.settled = animal.trip ? shown + spare : shown + 3
            animal.visitor = guest.id
          }
        }
      }
      const family = smallPlan.groups[animal.group]
      if (!animal.passage.walk(shown,parked,animal.clearance,pose,
        family,animal.index,land,dry,family === bank.group ? passing : undefined)) {
        root.visible=false
        hideShield(animal)
        continue
      }
      if (animal.passage.waiting) { animal.trip = undefined; smallVisiting = -1 }
      const distance = dist2W(eye.x, eye.z, pose.x, pose.z) + (eye.y - pose.y) ** 2
      root.visible = distance < (range*reach)**2
      root.userData.level = distance > (smallMid*reach)**2 ? 2 : distance > (smallNear*reach)**2 ? 1 : 0
      if (!root.visible) { if (!frozen) unwatch(animal); hideShield(animal); continue }
      // Like the deer, a small animal looks up at a quiet visitor or slow explorer while standing.
      let curiosity = pose.moving ? 0 : (frozen ? attentionAt(animal,simTime) : attention(animal,simTime,gentle,distance,8,phase))
      if (!frozen && pose.moving) animal.quietSince = undefined
      let lookX = gazeEye.x, lookZ = gazeEye.z
      let play = 0
      if (smallVisiting >= 0 && animal.trip) {
        const guest = people.find(person => person.id === animal.visitor)
        if (guest) { lookX = guest.x; lookZ = guest.z }
        curiosity = smallVisiting
        play = visitPlay(animal.trip, shown)
      } else if (!pose.moving) {
        let slowGuest: WorldPerson | undefined, bestSlow = 10
        for (const person of people) {
          if (!Number.isFinite(person.x + person.z)) continue
          if ((calm.get(person.id)?.speed ?? 0) > 2.8) continue
          const d = distW(pose.x, pose.z, person.x, person.z)
          if (d > 2.0 && d < bestSlow) { bestSlow = d; slowGuest = person }
        }
        if (slowGuest) {
          lookX = slowGuest.x; lookZ = slowGuest.z
          curiosity = Math.max(curiosity, THREE.MathUtils.smoothstep(10 - bestSlow, 0, 7) * .65)
        }
      }
      const direction = Math.atan2(-dxW(pose.z,lookZ),dxW(pose.x,lookX))-pose.yaw
      const toward = THREE.MathUtils.clamp(Math.atan2(Math.sin(direction),Math.cos(direction)),-.64,.64)
      const cruise = member.spec.species.walk.speed*member.spec.scale
      const feed = animal.meal = calmly(animal.meal,Math.max(pose.graze,pose.drink),QUICK*dt)
      const alert = animal.heed = calmly(animal.heed,Math.max(.75*pose.look,curiosity,model.lookout ? lookout(shown,member.seed,pose.since,pose.until) : 0),QUICK*dt)
      const rest = animal.ease = calmly(animal.ease,pose.rest,QUICK*dt)
      const turn = animal.way = calmly(animal.way,curiosity > .02 ? toward : .5*Math.sin(shown*.43+phase),TURN*dt)
      const look: SmallLook = {
        feed, alert, turn, rest,
        pace: Math.min(1,pose.speed/cruise), stride: pose.stride, play,
      }
      // A car stops it in the middle of a hop, or drives off while it is on its way back: it lands before it stands.
      const fade = animal.fade ??= new PoseFade(model.turns ?? [model.rig.trunk],[],pose.feet)
      fade.begin(shown,animal.passage.course)
      model.posture(pose,member,look)
      if (following) animal.passage.limitStep(root.position,pose,member.spec.species.fast.speed*member.spec.scale*dt)
      if (animal.yields && animal.evade) {
        if (!paused) {
          stepTinyGroundEvade(animal.evade, pose.x, pose.y, pose.z, vehicles, dt, wrapSize, 'dart')
          if (Math.abs(animal.evade.ox) + Math.abs(animal.evade.oz) > 1e-4) {
            const tx = pose.x + animal.evade.ox, tz = pose.z + animal.evade.oz
            if (land(tx, tz) > lakeWaterY) {
              const dy = land(tx, tz) - land(pose.x, pose.z)
              pose.x = tx; pose.z = tz; pose.y += dy
              for (const foot of pose.feet) {
                foot.y += land(foot.x + animal.evade.ox, foot.z + animal.evade.oz) - land(foot.x, foot.z)
                foot.x += animal.evade.ox
                foot.z += animal.evade.oz
              }
            }
          }
        }
        hideShield(animal)
      } else if (!paused) syncShield(animal,pose.x,pose.y,pose.z,pose.yaw,false,dt,simTime,vehicles,mobile || distance > 40*40)
      applyCreaturePose(model.rig,member,pose)
      animal.shade.visible = root.userData.level < 2
      animal.shade.rotation.set(pose.roll,0,pose.pitch)
      const t = shown+phase
      model.animate(t,look)
      fade.carry()
      applyCreatureLegs(model.rig,member,pose)
      if (model.paddle) {
        const depth = surface(pose.x,pose.z) - pose.y
        model.paddle(t,look.pace,THREE.MathUtils.smoothstep(depth,.045,.26))
      }
    }
    for (const actor of actors) {
      const { root, radius, range, phase, animate } = actor
      const distance = dist2W(eye.x, eye.z, root.position.x, root.position.z) + (eye.y - root.position.y) ** 2
      const inRange = distance < (range*reach)**2
      // While frozen (paused / Ultra Shot), never pop an unposed culled actor into frame at a
      // stale anchor and never re-run animate(), which samples live wall-clock waterTime() waves
      // through surface(x, z) and would bob aquatic wildlife between capture frames (#796).
      if (frozen) {
        root.visible = Boolean(actor.posed) && inRange && !actor.patrol?.inside()
        if (actor.shieldVisual) actor.shieldVisual.mesh.visible=root.visible
        root.userData.level = distance > 4*(smallMid*reach)**2 ? 2 : distance > 4*(smallNear*reach)**2 ? 1 : 0
        continue
      }
      root.visible = inRange
      root.userData.level = distance > 4*(smallMid*reach)**2 ? 2 : distance > 4*(smallNear*reach)**2 ? 1 : 0
      if (!root.visible) {
        if (!actor.roomVisit) unwatch(actor)
        if (!actor.swimmer) continue
      }
      // Stay a respectful distance. Passing at speed or closing right in
      // earns no attention. Each visit ends in a long stretch of ordinary life.
      let guest: WorldPerson | undefined
      let guestDistance = distance, watching = gentle
      if (actor.roomVisit) {
        // The same parked driver gets the same look on both screens. In a
        // camera-only scene the natural bask and dive schedules run undisturbed.
        guestDistance = Infinity
        if (vehicles !== alone) for (const v of vehicles) {
          const d = dist2W(v.x, v.z, root.position.x, root.position.z) + (v.y - root.position.y) ** 2
          if (d < guestDistance || d === guestDistance && guest && v.id < guest.id) {
            guest = v
            guestDistance = d
          }
        }
        watching = !!guest && fallbackSpeed(guest.id) < 1.4
      }
      const crowded = guestDistance < 2.5*2.5
      const curiosity = attention(actor,simTime,watching,guestDistance,radius,phase)
      let depth = 0
      if (actor.swimmer) {
        if (crowded) {
          actor.crowdedSince ??= simTime
          if (simTime-actor.crowdedSince > .75) actor.dive ??= simTime
        } else actor.crowdedSince = undefined
        // A shot landed beside it: it goes under as calmly as it does when crowded, and stays
        // under while the shots keep coming.
        if (actor.shotUntil != null) {
          if (simTime < actor.shotUntil) actor.dive ??= simTime
          else actor.shotUntil = undefined
        }
        if (actor.dive != null) {
          if (guestDistance < radius*radius && actor.shotUntil == null) actor.resume = undefined
          else if (actor.shotUntil != null) actor.resume = undefined
          else actor.resume ??= Math.max(actor.dive+12,simTime+3)
        }
        if (actor.dive != null) {
          // Not afraid, just disappointed: it sinks out of sight over a few calm seconds and
          // surfaces as slowly wherever its round has carried it.
          depth = THREE.MathUtils.smoothstep(simTime-actor.dive,0,3.5)
          if (actor.resume != null) {
            depth *= 1-THREE.MathUtils.smoothstep(simTime-actor.resume,0,4)
            if (simTime>=actor.resume+4) actor.resume = actor.dive = undefined
          }
        }
      }
      const target = guest ?? gazeEye
      const direction = actor.roomVisit && (!guest || guestDistance >= radius*radius) ? 0
        : Math.atan2(-dxW(root.position.z,target.z),dxW(root.position.x,target.x))-root.rotation.y
      const turn = actor.way = calmly(actor.way,THREE.MathUtils.clamp(Math.atan2(Math.sin(direction),Math.cos(direction)),-.64,.64),TURN*dt)
      let submerged = animate(shown+phase,curiosity,turn,simTime,depth,people) ?? depth
      const wet = actor.patrol ? patrolWater : actor.perch ? byLog : actor.swimmer ? shallow : otterWater
      if (!actor.passage.swim(shown,parked,actor.clearance,root.position,
          lakeWaterY,wet,root.rotation,depth>0 ? undefined : actor.patrol?.member,dt,actor.patrol?.tunnelStep)) {
        root.visible=false
        actor.posed=false
        hideShield(actor)
        continue
      }
      if (actor.patrol) submerged=actor.patrol.finish(depth)
      actor.posed = true
      // Aquatic animals use diving/underwater agility as their natural defensive state; once
      // submerged (>= 0.65) they stay clear without a force field, while a fast vehicle
      // contacting them on the surface or a basking log still gets bounced off a tight shield.
      if (!paused) {
        if (root.visible && !actor.yields) syncShield(actor,root.position.x,root.position.y,root.position.z,root.rotation.y,submerged >= .65,dt,simTime,vehicles,mobile || distance > 45*45)
        else hideShield(actor)
      }
    }
    batch.sync()
  }
  const markPose = newCreaturePose(plan.groups[0]?.members[0]?.spec.species.legs.length ?? 4)
  const flatGround: Ground = () => 0
  const wildlifeMark: WildlifeMark = { x: 0, z: 0, heading: 0, kind: 'deer', groupId: SIERRA_DEER_FAMILY.id }
  const unregisterMarks = registerWildlifeMarkSource(emit => {
    const t = group.visible ? shown : dayNow()
    for (let i = 0; i < herd.length; i++) {
      const p = group.visible ? herd[i].pose : (creaturePose(plan, 0, i, t, flatGround, markPose), markPose)
      wildlifeMark.x = p.x; wildlifeMark.z = p.z; wildlifeMark.heading = p.yaw
      emit(wildlifeMark)
    }
  })
  // Register every Sierra resident with the neutral wildlife registry so bots always keep a
  // respectful buffer and can admire them peacefully, even when the human camera is far away (#795).
  const wildlifeScratch = newCreaturePose(4)
  const SMALL_LABELS = ['cottontails', 'a chipmunk', 'a beaver'] as const
  const SMALL_BUFFERS = [3.4, 3.4, 3.8] as const
  const DEER_BUFFER = 5.4
  const unregisterWildlife = registerWildlifeSource((visit, refX, refZ, queryRadius, wrapSize) => {
    if (!(faunaRange.value > 0)) return
    const bounded = refX != null && refZ != null && queryRadius != null
    if (bounded) {
      const ox = wrapSize ? nearestImage(frame.origin.x, refX, wrapSize) : frame.origin.x
      const oz = wrapSize ? nearestImage(frame.origin.z, refZ, wrapSize) : frame.origin.z
      const lakeRadius = Math.max(150, Math.min(260, frame.lake.radius + 110))
      const inletReach = (frame.waterY !== undefined ? lakeRadius : 150) + queryRadius
      const bdx = ox - refX, bdz = oz - refZ
      if (bdx * bdx + bdz * bdz > inletReach * inletReach) {
        const lake = frame.lake.centre
        const dx = wrapSize ? wrapDelta(refX, lake.x, wrapSize) : lake.x - refX
        const dz = wrapSize ? wrapDelta(refZ, lake.z, wrapSize) : lake.z - refZ
        if (dx * dx + dz * dz > (lakeRadius + queryRadius) ** 2) return
      }
    }
    const live = group.visible && Number.isFinite(shown)
    const t = ready && Number.isFinite(shown) ? shown : dayNow()
    for (let i = 0; i < herd.length; i++) {
      const deer = herd[i]
      let px: number, py: number, pz: number
      if (live && deer.root.visible) {
        px = deer.pose.x; py = deer.pose.y; pz = deer.pose.z
      } else {
        creaturePose(plan, 0, i, t, land, wildlifeScratch)
        px = wildlifeScratch.x; py = wildlifeScratch.y; pz = wildlifeScratch.z
      }
      if (bounded) {
        const wx = wrapSize ? nearestImage(px, refX, wrapSize) : px
        const wz = wrapSize ? nearestImage(pz, refZ, wrapSize) : pz
        const maxR = queryRadius + DEER_BUFFER
        const dx = wx - refX, dz = wz - refZ
        if (dx * dx + dz * dz > maxR * maxR) continue
      }
      visit(px, py, pz, deer.shieldRadius, DEER_BUFFER, 'sierra-deer', 'mule deer', !deer.trip, VISIT_FAR)
    }
    for (let i = 0; i < small.length; i++) {
      const animal = small[i]
      if (bounded) {
        const home = smallSpecs[animal.group].home
        const hx = wrapSize ? nearestImage(home.x, refX, wrapSize) : home.x
        const hz = wrapSize ? nearestImage(home.z, refZ, wrapSize) : home.z
        const homeReach = queryRadius + home.radius + 16
        if ((hx - refX) ** 2 + (hz - refZ) ** 2 > homeReach * homeReach) continue
      }
      let px: number, py: number, pz: number
      if (live && animal.root.visible) {
        px = animal.pose.x; py = animal.pose.y; pz = animal.pose.z
      } else {
        creaturePose(smallPlan, animal.group, animal.index, t, land, wildlifeScratch)
        px = wildlifeScratch.x; py = wildlifeScratch.y; pz = wildlifeScratch.z
      }
      const buf = SMALL_BUFFERS[animal.group] ?? 3.4
      if (bounded) {
        const wx = wrapSize ? nearestImage(px, refX, wrapSize) : px
        const wz = wrapSize ? nearestImage(pz, refZ, wrapSize) : pz
        const maxR = queryRadius + buf
        const dx = wx - refX, dz = wz - refZ
        if (dx * dx + dz * dz > maxR * maxR) continue
      }
      visit(px, py, pz, animal.shieldRadius, buf, `sierra-small:${animal.group}`, SMALL_LABELS[animal.group] ?? 'wildlife', !animal.trip, smallFar(animal.group))
    }
    for (let i = 0; i < actors.length; i++) {
      const actor = actors[i]
      if (actor.patrol ? actor.patrol.inside() : actor.dive != null) continue
      let px: number, py: number, pz: number
      if (live && actor.root.visible) {
        px = actor.root.position.x; py = actor.root.position.y; pz = actor.root.position.z
      } else if (actor.wildlifeId === 'sierra-beaver-swim' && swimPlan) {
        creaturePose(swimPlan, 0, 0, t, surface, wildlifeScratch)
        if (surface(wildlifeScratch.x, wildlifeScratch.z) <= land(wildlifeScratch.x, wildlifeScratch.z)) continue
        px = wildlifeScratch.x; py = wildlifeScratch.y; pz = wildlifeScratch.z
      } else if (actor.fallbackPos) {
        px = actor.fallbackPos.x; py = actor.fallbackPos.y; pz = actor.fallbackPos.z
      } else {
        continue
      }
      const buf = actor.wildlifeBuffer
      if (bounded) {
        const wx = wrapSize ? nearestImage(px, refX, wrapSize) : px
        const wz = wrapSize ? nearestImage(pz, refZ, wrapSize) : pz
        const maxR = queryRadius + buf
        const dx = wx - refX, dz = wz - refZ
        if (dx * dx + dz * dz > maxR * maxR) continue
      }
      visit(px, py, pz, actor.shieldRadius, buf, actor.wildlifeId, actor.wildlifeLabel, true, actor.radius)
    }
  })
  function dispose() {
    if (disposed) return
    disposed = true
    bodies.drop()
    shieldWarmPending = false
    unregisterMarks()
    unregisterWildlife()
    group.removeFromParent()
    if (warming) game.remove(warmUp)
    batch.dispose()
    unhear()
    calm.clear()
    shieldVehicleCooldowns.clear()
    for (const r of ripples) unregisterAcrossWater(r)
    for (const deer of herd) {
      unregisterAcrossWater(deer.shade)
      for (const patch of deer.hooves) unregisterAcrossWater(patch)
      deer.shieldVisual?.dispose()
      deer.shieldVisual = undefined
    }
    for (const animal of small) {
      unregisterAcrossWater(animal.shade)
      animal.shieldVisual?.dispose()
      animal.shieldVisual = undefined
    }
    for (const actor of actors) {
      actor.shieldVisual?.dispose()
      actor.shieldVisual = undefined
    }
    for (const pooled of shieldPool) pooled.dispose()
    shieldPool.length = 0
    retire(group)
    group.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose() })
    palette.dispose()
    shadeMaterial.dispose()
    herd.length = 0
    small.length = 0
    for (const r of ripples) (r.material as THREE.Material).dispose()
    ripples.length = 0
    actors.length = 0
    group.clear()
  }
  partial.drop = dispose
  yield
  // Fit each land and freshwater animal's protective Zorb ellipsoid to its full posed
  // near-detail silhouette (including buck antlers, raised heads, turned necks, sitting-up
  // ears, tails, fins, and hooves) plus a comfortable visible margin, independent of where
  // the camera starts (#797).
  const applyFittedShieldSteps = function* (target: Shielded, root: THREE.Object3D, poses?: readonly (() => void)[]): Generator<SliceStep, void> {
    const fitted = yield* batch.fitEllipsoidSteps(root, poses)
    if (!fitted) return
    target.shieldOffsetX = fitted.offsetX
    target.shieldOffsetY = fitted.offsetY
    target.shieldRx = fitted.rx
    target.shieldRy = fitted.ry
    target.shieldRz = fitted.rz
    target.shieldRadius = fitted.radius
    root.userData.shieldBounds = fitted
  }
  function* fitShields(): Generator<SliceStep,void> {
    shown = 0
    const savedPos = new THREE.Vector3()
    for (let i = 0; i < herd.length; i++) {
      const deer = herd[i]
      savedPos.copy(deer.root.position)
      creaturePose(plan, 0, i, 0, flatGround, deer.pose)
      // Keep the level survey out of the hoof cache used on the real bank.
      deer.rig.tread = flatGround
      applyCreaturePose(deer.rig, deer.member, deer.pose)
      const still = { feed: 0, alert: 0, turn: 0, rest: 0, pace: 0, stride: 0, play: 0 }
      const samples: [Partial<DeerLook>, number?][] = [
        [{ alert: 1 }], [{ alert: 1, turn: .64 }], [{ alert: 1, turn: -.64 }],
        // The antlers reach furthest partway down, before the muzzle gets to the water.
        [{ feed: .5 }], [{ feed: .5 }, 5.7], [{ feed: .5 }, 11.5], [{ feed: 1 }],
        [{ feed: 1, drink: 1, waterY: -.15 }],
      ]
      yield* applyFittedShieldSteps(deer, deer.root, samples.map(([look, time = 0]) => () => {
        fitting = look.waterY ?? 0
        deer.animate(time, { ...still, ...look })
        applyCreatureLegs(deer.rig, deer.member, deer.pose)
        fitting = undefined
      }))
      deer.rig.tread = deerGround
      deer.root.position.copy(savedPos)
      yield
    }
    for (const animal of small) {
      const model = animal.model()
      savedPos.copy(animal.root.position)
      if (model.paddle) model.rig.tread = flatGround
      const poseFor = (look: SmallLook) => {
        creaturePose(smallPlan, animal.group, animal.index, 0, flatGround, animal.pose)
        model.posture(animal.pose, animal.member, look)
        applyCreaturePose(model.rig, animal.member, animal.pose)
        model.animate(0, look)
        applyCreatureLegs(model.rig, animal.member, animal.pose)
      }
      yield* applyFittedShieldSteps(animal, animal.root, [
        () => poseFor({ feed: 0, alert: 1, turn: 0, rest: 0, pace: 0, stride: 0, play: 0 }),
        () => poseFor({ feed: 0, alert: 1, turn: .64, rest: 0, pace: 0, stride: 0, play: 0 }),
        () => poseFor({ feed: 0, alert: 1, turn: -.64, rest: 0, pace: 0, stride: 0, play: 0 }),
        () => poseFor({ feed: 1, alert: 0, turn: 0, rest: 0, pace: 0, stride: 0, play: 0 }),
        () => poseFor({ feed: 0, alert: 0, turn: 0, rest: 0, pace: 1, stride: .25, play: 0 }),
        () => poseFor({ feed: 0, alert: 0, turn: 0, rest: 1, pace: 0, stride: 0, play: 0 }),
      ])
      if (model.paddle) model.rig.tread = land
      animal.root.position.copy(savedPos)
      yield
    }
    for (const actor of actors) {
      const samples: Array<() => void> = []
      for (let i = 0; i < 8; i++) {
        const t = i * 6
        const turn = i % 3 === 1 ? .64 : i % 3 === 2 ? -.64 : 0
        const cur = i === 0 ? 1 : 0
        samples.push(() => { shown = t; actor.animate(t, cur, turn, t, 0) })
      }
      if (actor.furthest) samples.push(...actor.furthest)
      yield* applyFittedShieldSteps(actor, actor.root, samples)
      yield
    }
    shown = Number.NaN
  }
  // Tools without a loading cover expect to leave with fully posed animals.
  if (!warming || worn) yield* bodies.steps()
  update(0)
  /** `otter`, the grown one, and `otter:1`, the young one, on their own round of the lake: a link's lens swims along with one (#1065). */
  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    const { otterHome: home, otterLog: log } = freshwater, which = memberOf(animal, 'otter')
    if (!home || which === undefined || which > 1) return undefined
    const at = OTTERS.map(({ phase, scale }) => {
      const { x, y, z, yaw } = evaluateRiverOtterPose(home, log, land, () => lakeWaterY, t, phase, scale, undefined, newAquaticPose())
      return { x, y, z, hx: Math.cos(yaw), hz: -Math.sin(yaw), tall: .22 * scale }
    }), { scale } = OTTERS[which]
    return {
      ...at[which], long: 1.28 * scale, herd: [at[1 - which]],
      // Side on all the way round: a lens that kept looking one way saw the grown one from her nose or her tail a second at a time.
      film: { back: () => 4.1, sides: [1.2, -1.2, 1.8, -1.8, .7, -.7, 2.5, -2.5], up: .2, shore: home, ...(log ? { wood: [log] } : {}) },
      about: () => ({ home: home.x, hour: 12, way: [] }), ...(group.visible && Number.isFinite(shown) ? { drawnAt: shown } : {}),
    }
  }
  return { update, dispose, creatures: plan, smallCreatures: smallPlan, freshwater, whereabouts, displaced, ways: () => waysOf(plan, smallPlan, swimPlan), round: () => roundsOf(plan, smallPlan, swimPlan) }
}

/**
 * Where a world's herds and small residents are at home. On the world as it was made (#542): the shore is
 * found by walking the ground, and a hollow dug on the way moved every one of them.
 */
export function faunaFrameOf(data: TerrainData, sampler: HeightSampler): FaunaFrame {
  return usesGlacialBasinPasses(data) ? sierraBasinFrame(data) : multiLakeFaunaFrame(data.made ?? data, madeWorld(sampler))
}

/** The name their plan is found ahead by. */
const VALLEY = 'valley'

/** The ground they plan on, the same for the search ahead and for the making. */
const valleyOf = ({ data, sampler, clear }: WorldFaunaContext) => ({
  ground: (x: number, z: number) => sampler.heightAt(x, z), clear, frame: faunaFrameOf(data, sampler),
  cover: usesGlacialBasinPasses(data) ? worldFaunaCover(sampler) : undefined,
})

/** Alpine valley deer herd & lakeside residents recipe for `createWorldFauna`. */
export const ALPINE_FAUNA_RECIPE: WorldFaunaRecipe = {
  id: 'alpine-valley-fauna',
  matches: (data) =>
    isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:alpine-valley-fauna') &&
    (hasAlpineFaunaHabitat(data) || (hasGlacialBasin(data) && alpineRevision(data.settings) >= 2)),
  *ahead(ctx) {
    const { ground, clear, frame, cover } = valleyOf(ctx)
    yield* planAhead(ctx, VALLEY, () => valleySteps(ground, clear, frame, cover, ctx.lakeHabitat, ctx.data.size, ctx))
  },
  create(ctx) {
    const { ground, clear, frame, cover } = valleyOf(ctx)
    return alpineFaunaSteps(ctx.game, ground, ctx.liquidHeightAt, hasGlacialBasin(ctx.data), clear, frame, cover, ctx.lakeHabitat, ctx.data.size, ctx)
  },
}

/** Registered biome fauna recipes; future planets register their own species sets here. */
export const DEFAULT_FAUNA_RECIPES: readonly WorldFaunaRecipe[] = [ALPINE_FAUNA_RECIPE, GLACIAL_RESIDENTS_RECIPE]

/** True when any registered biome fauna recipe matches this world's terrain settings. */
export function hasWorldFaunaRecipe(
  data: Pick<TerrainData, 'settings'>,
  recipes: readonly WorldFaunaRecipe[] = DEFAULT_FAUNA_RECIPES,
): boolean {
  for (let i = 0; i < recipes.length; i++) {
    if (recipes[i].matches(data)) return true
  }
  return false
}

/** Instantiate the active biome's deterministic world fauna, or undefined when none matches. */
export function createWorldFauna(
  ctx: WorldFaunaContext,
  recipes: readonly WorldFaunaRecipe[] = DEFAULT_FAUNA_RECIPES,
): WorldFaunaHandle | undefined {
  return drain(worldFaunaSteps(ctx, recipes))
}

/** `createWorldFauna`, a piece at a time. */
export function* worldFaunaSteps(
  ctx: WorldFaunaContext,
  recipes: readonly WorldFaunaRecipe[] = DEFAULT_FAUNA_RECIPES,
): Generator<SliceStep, WorldFaunaHandle | undefined> {
  for (let i = 0; i < recipes.length; i++) {
    if (recipes[i].matches(ctx.data)) return yield* recipes[i].create(ctx)
  }
  return undefined
}
