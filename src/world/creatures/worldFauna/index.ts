import * as THREE from 'three/webgpu'
import type { Game } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { worldSeed } from '../../../../shared/params'
import { markStaticCurveTree } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import { dayNow } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { planCreatures, type CreatureMember, type CreaturePlan } from '../plan'
import { creaturePose, creatureStanding, newCreaturePose, type CreatureGround, type CreaturePose } from '../pose'
import { VISIT_FAR, VISIT_NEAR, planStepAside, planVisit, visitPlay, visitPose, type CreatureVisit } from '../visit'
import { heedVehicle } from '../makeWay'
import { followGaze, type Gaze } from '../gaze'
import { applyBubbleRide, FURTHEST, newBubbleRide, stepBubbleRide, turnRate, type BubbleRide, type Companion, type Heading, type Place, type Rammer, wayAhead } from '../bubbleRide'
import { deflectVehicle, worldPeople, worldVehicles, type WorldPerson } from '../../people'
import { creatureRoom, followCreatureTrip, planHold, proposeCreatureTrip, type CreatureTripState } from '../events'
import { ASIDE_NEAR, ASIDE_SPEED, CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_VISIT, GOATS_PER_BAND, GOAT_ASIDE_FAR } from '../../../../shared/creatureEvents'
import { applyCreatureLegs, applyCreaturePose, trunkHeight, type CreatureRig } from '../rig'
import {
  SHIELD_DEFAULT_VEHICLE_RADIUS, absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState, createShieldBounce, stepCreatureShield,
  type CreatureShieldState, type ShieldActor,
} from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import { shadeGeometry } from '../groundShade'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import type { TerrainData } from '../../terrain/generate'
import type { Grottos } from '../../terrain/Grottos'
import type { HeightSampler } from '../../terrain/sampler'
import { sierraBasinFrame } from '../../terrain/glacialBasinFrame'
import { alpineRevision } from '../../terrain/settings'
import { hasAlpineFaunaHabitat, hasGlacialBasin, usesGlacialBasinPasses } from '../../terrain/worldTraits'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { CREATURE_SOUND_HOOVES, CREATURE_SOUND_LOON, LOON_SLOT_SECONDS, emitCreatureSound, loonCalls } from '../../creatureSounds'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { joint, materials, randomStream, scenery, type Ground } from './sculpt'
import { FaunaBatch, type ShieldEllipsoid } from './batch'
import {
  faunaDetail, faunaRange, faunaShield, faunaShieldBounce, goatAhead, goatBands, goatHeed, goatLinger, goatPace, goatScurry, goatsDrawn,
} from '../../../../shared/faunaParams'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { muleDeer, type DeerLook } from './deer'
import { mountainGoat } from './mountainGoat'
import { GOAT_MEMBERS, planGoats, type GoatBands, type GoatTuning } from './goatHabitat'
import { SIERRA_DEER_FAMILY, identityFaunaFrame, multiLakeFaunaFrame, padKeepOut, planDeerFamily, type FaunaFrame } from './species'
import { worldFaunaCover } from './cover'
export { worldFaunaCover } from './cover'
import { bankBeaver, beaver, chipmunk, cottontail, type SmallAnimal, type SmallLook } from './small'
import { lookout, smallGroupsIn, swimHome, swimmingBeaverGroup } from './speciesSmall'
import {
  evaluateBeaverLodgePose, evaluateDivingLoonPose, evaluatePondTurtlePose, evaluateRiverOtterPose,
  newAquaticPose, resolveFreshwaterHabitat,
  type AquaticPose, type BeaverLodgeAnchor, type FreshwaterHabitatAnchors,
  type ResolvedFreshwaterHabitat, type SunkenLogAnchor, type Vec2XZ, type Vec3XYZ,
} from './lakeHabitat'
import { divingLoon, pondTurtle, riverOtter, type FreshwaterLook } from './freshwater'
import { GLACIAL_RESIDENTS_RECIPE } from '../glacialFauna'
import { MEET_SMALL, planWhereabouts, swimWhereabouts, type Whereabouts } from '../meet'

export {
  resolveFreshwaterHabitat,
  type BeaverLodgeAnchor, type FreshwaterHabitatAnchors, type ResolvedFreshwaterHabitat,
  type SunkenLogAnchor, type Vec2XZ, type Vec3XYZ,
} from './lakeHabitat'

// The deer family and the small residents (cottontails, a chipmunk, the beaver on the bank)
// walk planned rounds (species.ts, speciesSmall.ts, world/creatures). The swimming beaver's
// round is planned on the lake and rides its surface.

function wake(root: THREE.Group, mobile: boolean) {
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
  const ripple = new THREE.Mesh(geometry,scenery(new THREE.MeshBasicNodeMaterial({
    transparent:true, depthWrite:false, vertexColors:true, side:THREE.DoubleSide,
  }),mobile))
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
  /** How far it looks up, eats and rests, as shown. None while it is out of sight. */
  heed?: number; meal?: number; ease?: number
  quietSince?: number
  visit?: number
  dive?: number
  /** Where its eyes, head, neck and chest have got to on the way to what it looks at. */
  gaze?: Gaze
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
  /** A goat's visible shell follows its hooves. Contact stays at the fitted body radius. */
  shell?: ShieldEllipsoid
  /**
   * For one whose field takes shots but never moves a vehicle: the vehicles touching it now, each of
   * which lit the field once, when it arrived.
   */
  touching?: Set<number>
}
/** Which plan an animal follows, and how its kind takes to people and vehicles. */
interface Herd {
  plan: CreaturePlan
  /** The plan's name in a room record. */
  key: number
  /** Its group in the plan. For the goats, the band nearest the camera. */
  group: number
  /** Added to every drawn position: the image of the world this herd is seen in. */
  offsetX: number; offsetZ: number
  animals: Deer[]
  /** Drawn within this, whole detail within `near` and plain beyond `mid`, metres. */
  range: number; near: number; mid: number
  /** The furthest one is ever drawn, whatever the quality level asks. */
  most: number
  /** Which member walks over to patient people. */
  curious: number
  /** How near a vehicle at this speed comes before it is made room for. */
  heeds(speed: number): number
  /** Stays put while a vehicle is near and steps off its line at the last (bubbleRide.ts), rather than walking away from it. */
  sidesteps: boolean
}
interface Deer extends Watcher, Shielded, CreatureTripState {
  member: CreatureMember
  root: THREE.Group
  rig: CreatureRig
  animate(t: number, look: DeerLook): void
  /** Set by a body with a way of drinking of its own, one that reads `drink` and `waterY`: its shield is then fitted to that as well. */
  drinks?: boolean
  pose: CreaturePose
  /** A small dark patch under each planted hoof, where shadows are drawn at all. */
  hooves: THREE.Mesh[]
  phase: number
  /** A walk over to a patient person and back, and the time before which it will not try another. */
  trip?: CreatureVisit
  visitor?: number
  settled?: number
  /** The time before which it will not consider stepping aside again. */
  aside?: number
  /** Where its field has carried it out of the way of a vehicle, for one that never pushes. */
  ride?: BubbleRide
  /** Where it will be over the next few seconds, with a vehicle parked near, and when it last looked. */
  way?: Place[]
  looked?: number
  /** How far down its head is, eased, for one that may be asked to move in the middle of a mouthful. */
  feed?: number
  /** 0 to 1: how far a goat making way has turned its mind from whoever is near. */
  aloof?: number
  /** The trip whose first steps have been heard (creatureSounds.ts). */
  stepped?: CreatureVisit
}
/** The static fit covers the horns and muzzle. On a slope a hind hoof can
 * trail both below and behind it. Test the four soles in that same frame,
 * including the tip and half width of the cloven hoof. Keep the largest
 * reach for the rest of a flash so the glass never pumps with the stride. */
function coverHooves(goat: Deer): void {
  const { shell, pose, shieldRx: rx, shieldRy: ry, shieldRz: rz } = goat
  if (!shell) return
  const scale = goat.member.spec.scale
  let q = goat.shieldVisual ? (shell.rx / rx) ** 2 : 1
  for (const foot of pose.feet) {
    const dx = foot.x - pose.x, dz = foot.z - pose.z
    const x = Math.abs(dx * pose.hx + dz * pose.hz - shell.offsetX) + .08 * scale
    const y = Math.abs(foot.y - pose.y - shell.offsetY) + .06 * scale
    const z = Math.abs(dz * pose.hx - dx * pose.hz) + .05 * scale
    q = Math.max(q, (x / rx) ** 2 + (y / ry) ** 2 + (z / rz) ** 2)
  }
  const k = Math.sqrt(q)
  shell.rx = k * rx
  shell.ry = k * ry
  shell.rz = k * rz
}

// In family order: the doe leads, her fawn follows, the buck brings up the rear.
const DEER = [['Mule deer doe','doe',0x5eb82], ['Spotted fawn','fawn',0x31de4], ['Mule deer buck','buck',0xd5089]] as const
// In GOAT_MEMBERS order: how soon each makes up its mind about a vehicle. They do not all move at once.
const PROMPT = [.85, 1, .7, .92]
// In GOAT_MEMBERS order: name, sculpt and sculpt seed.
const GOATS = [
  ['Mountain goat nanny','nanny',0x6a701], ['Mountain goat kid','kid',0x6a71f],
  ['Mountain goat yearling','yearling',0x6a733], ['Mountain goat billy','billy',0x6a755],
] as const

interface Small extends Watcher, Shielded, SmallAnimal {
  member: CreatureMember
  group: number
  index: number
  root: THREE.Group
  pose: CreaturePose
  phase: number
  range: number
  /** Curious hop or scurry over to a quiet nearby player and back. */
  trip?: CreatureVisit
  visitor?: number
  settled?: number
}
// Names, kinds, sculpt seeds and body lengths for the small groups, in SIERRA_SMALL_GROUPS order.
const SMALL = [
  [['Cottontail','rabbit',0x2c71b,.2], ['Young cottontail','kit',0x6e0d5,.15]],
  [['Chipmunk','chipmunk',0x4b8a3,.125]],
  [['Beaver on the bank','beaver',0x19f27,.59]],
] as const

/** The small animals a link can ask for (`?meet=`), by their group in `SMALL`. */
const SMALL_MEET: Readonly<Record<string, number>> = { cottontail: 0, chipmunk: 1, beaver: 2 }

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
/** From `was` toward `to`: a visitor who slows down, a trip that begins and a walk that starts are all there in one frame, and a head is not. */
const calmly = (was: number | undefined, to: number, most: number) => was === undefined ? to : Math.max(was - most, Math.min(was + most, to))

/** How long an otter takes to join a diver, or to go back to its own round, seconds. */
const ALONG = 4
/** How fast it swims (m/s) and turns (radians a second) for a diver at most: about what its own round takes. */
const SWIM = 1.7, VEER = 1.4
const angle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))

/** Out of sight it forgets who was near, and has no way to go back to its plan when it is next seen. */
function unwatch(animal: Watcher): void { animal.quietSince = animal.heed = animal.meal = animal.ease = undefined }

interface Actor extends Watcher, Shielded {
  root: THREE.Group
  animate: Pose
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
  /** Its furthest poses, for its shield, where the first minute of its round does not have them. */
  furthest?: readonly (() => void)[]
}

export interface WorldFaunaHandle {
  update(seconds: number): void
  dispose(): void
  /** The shared plans the deer and the small animals follow, for tools and the lab. */
  creatures: CreaturePlan
  smallCreatures: CreaturePlan
  /** The mountain goats' bands (#820), planned afresh when a goat setting changes. */
  goats(): GoatBands | undefined
  /** Where one of its animals is at room time `t`, for a visit that starts beside it (`meet.ts`). */
  whereabouts?(animal: string, t: number): Whereabouts | undefined
  /** Resolved freshwater lake habitat anchors (lodge, sunken logs, otter/turtle/loon zones). */
  freshwater?: ResolvedFreshwaterHabitat
}

export interface WorldFaunaContext {
  data: TerrainData
  game: Game
  sampler: HeightSampler
  liquidHeightAt: Ground
  clear?: (x: number, z: number, radius: number) => boolean
  /** `clear`, and outside the whole of every crag and fallen stone, not only its solid middle: where a bird can sit. */
  bare?: (x: number, z: number, radius: number) => boolean
  /** Where the ground is meadow: long grass a small bird would vanish in. */
  grassy?: (x: number, z: number) => boolean
  /** Optional beaver lodge, dam, and sunken-log anchors placed by lake-floor scenery. */
  lakeHabitat?: FreshwaterHabitatAnchors
  /** What the marsh grove is planted by, for animals that live on its plants (mireFauna). */
  grove?: { waterAt: Ground; grottos: readonly { x: number; z: number }[] }
  garden?: Pick<Grottos, 'layout' | 'tend' | 'lantern'>
}

export interface WorldFaunaRecipe {
  readonly id: string
  matches(data: Pick<TerrainData, 'settings'>): boolean
  create(ctx: WorldFaunaContext): WorldFaunaHandle
}

/**
 * Local scenery only. No bodies, interaction targets, or separate animation loop.
 * `clear` is false where a trunk or a solid rock fills the disc; it is asked once, while the
 * deer plan their round, and by a goat that steps aside from a vehicle.
 * `frame` is the basin's frame (sierraBasinFrame.ts): every home, the pad and the swimmer's lake
 * lane are placed through it. It defaults to the identity, today's fixed coordinates.
 * `cover` is the meadow's plant cover, 0 bare to 1 dense (cover.ts); the small animals favour
 * stops in short grass when it is given. Both are asked only while planning.
 * `goatCountry` plans the mountain goats' bands over the whole world (goatHabitat.ts); without it
 * there are none.
 */
export function createAlpineFauna(game: Game, ground: Ground, water?: Ground, glacialContacts = false,
  clear?: (x: number, z: number, radius: number) => boolean, frame: FaunaFrame = identityFaunaFrame(),
  cover?: (x: number, z: number) => number, lakeHabitat?: FreshwaterHabitatAnchors, wrapSize = 0,
  goatCountry?: (tuning: GoatTuning) => GoatBands,
  bare?: WorldFaunaContext['bare'], grassy?: WorldFaunaContext['grassy']): WorldFaunaHandle {
  const { scene, camera } = game
  const land = ground
  /** The ground as a mouth finds it. While a shield is being fitted that is level, wherever in the world the body is. */
  let level: number | undefined
  const grass: Ground = (x, z) => level ?? land(x, z)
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
  const palette = materials(mobile)
  // Every sculpted part of every animal goes into one shared draw per material.
  const batch = new FaunaBatch()
  const ctx = { mobile, palette, batch, random:randomStream(seed ^ 0x72beaf) }
  const actors: Actor[] = []
  const poses = randomStream(seed ^ 0x7139)
  // Resolve settled lake elevation first so every land & aquatic creature plan stays surface-relative
  // on elevated multi-lake worlds (rev >= 2) while keeping 0 on rev 0-1 basin worlds.
  const frameWaterY = frame.waterY ?? (frame.lake as { waterY?: number }).waterY
  const lakeWaterY = lakeHabitat?.waterY !== undefined && Number.isFinite(lakeHabitat.waterY)
    ? lakeHabitat.waterY
    : (frameWaterY !== undefined && Number.isFinite(frameWaterY) ? frameWaterY : 0)
  // The deer family: one plan for the world, the same in every client, sampled on the room clock.
  const pad = padKeepOut(frame)
  const plan = planDeerFamily(seed, frame, land, lakeWaterY, clear, wrapSize)
  const shade = shadeGeometry()
  const shadeMaterial = scenery(new THREE.MeshBasicNodeMaterial({
    vertexColors:true, transparent:true, depthWrite:false, polygonOffset:true, polygonOffsetFactor:-2,
  }),mobile)
  /** Everything about a hoofed animal but its sculpt: root, hoof shades, shield and state. */
  const grazer = (top: THREE.Group, member: CreatureMember, name: string, wander: number,
    sculpt: (root: THREE.Group) => Pick<Deer,'rig'|'animate'|'drinks'>, shield: Omit<Shielded,'shieldState'|'shieldOffsetX'>): Deer => {
    const root = joint(top,name)
    root.position.set(member.x, land(member.x, member.z), member.z)
    root.scale.setScalar(member.spec.scale)
    const {rig,animate,drinks} = sculpt(root)
    const pose = root.userData.stance = newCreaturePose(member.spec.species.legs.length)
    const hooves = mobile ? [] : member.spec.species.legs.map(() => {
      const contact = new THREE.Mesh(shade,shadeMaterial)
      contact.name = 'Hoof shade'
      contact.scale.set(.14*member.spec.scale,1,.1*member.spec.scale)
      contact.visible = false
      top.add(contact)
      registerAcrossWater(contact,'above')
      return contact
    })
    return {
      member,root,rig,animate,drinks,pose,hooves,phase:wander,
      shieldState: createCreatureShieldState(), shieldOffsetX: 0, ...shield,
    }
  }
  const herd: Deer[] = plan.groups[0].members.map((member,i) => {
    const [name,kind,salt] = DEER[i], isBuck = kind === 'buck', isFawn = kind === 'fawn'
    return grazer(group,member,name,poses()*36,
      root => muleDeer({...ctx,random:randomStream(seed ^ salt)},root,kind,member.spec.species.legs,trunkHeight(member),grass), {
        // Tight silhouette-hugging ellipsoid just beyond the animal's physical body and antlers.
        shieldRadius: isBuck ? .86 : isFawn ? .54 : .78,
        shieldRx: isBuck ? .96 : isFawn ? .58 : .86,
        shieldRy: isBuck ? .88 : isFawn ? .50 : .74,
        shieldRz: isBuck ? .58 : isFawn ? .36 : .52,
        shieldOffsetY: (isBuck ? .82 : .74) * member.spec.scale,
      })
  })
  // Each animal is drawn whole at one of three levels by distance: full detail close up,
  // a plainer coat through the middle distance, a few hundred to a couple of thousand
  // triangles beyond. Metres, before the quality level's scale.
  const deerHerd: Herd = {
    plan, key: CREATURE_PLANS.sierraDeer, group: 0, offsetX: 0, offsetZ: 0, animals: herd,
    range: mobile ? 60 : 110, near: mobile ? 6 : 9, mid: mobile ? 18 : 30,
    most: Infinity, curious: 1, heeds: speed => speed < ASIDE_SPEED ? 0 : ASIDE_NEAR, sidesteps: false,
  }
  // The mountain goats (#820): bands all over the world, one set of bodies. No band is drawn from
  // where another is nearer, so the bodies stand in for whichever band is nearest, and a world
  // costs the same to draw however many it holds. They keep their own group because the valley's
  // is hidden and shifted as one with the lake.
  const goatTuning: GoatTuning = { bands: goatBands.value, scurry: goatScurry.value, linger: goatLinger.value, pace: goatPace.value }
  let bands = goatCountry?.(goatTuning)
  const goatTop = joint(scene,'Mountain goats')
  goatTop.visible = false
  freezeMatrix(goatTop)
  const goatBatch = new FaunaBatch()
  const flock: Deer[] = []
  const goatHerd: Herd = {
    plan: bands?.plan ?? { groups: [] }, key: CREATURE_PLANS.alpineGoats, group: -1, offsetX: 0, offsetZ: 0, animals: flock,
    // They live high, and are seen from the valley: further off than the deer, in the plain version.
    range: mobile ? 130 : 220, near: mobile ? 6 : 9, mid: mobile ? 18 : 30,
    most: Infinity, curious: 1, sidesteps: true,
    heeds: () => 0,
  }
  const smallNear = mobile ? 1.8 : 2.6, smallMid = mobile ? 5 : 9
  // The small residents: their own plan, on the same clock and the same rules as the deer.
  // Each group keeps within a few metres of home, so a group out of range skips its pose work.
  const smallSpecs = smallGroupsIn(frame)
  const smallPlan = planCreatures({
    seed, ground: land, water: lakeWaterY, cover,
    clear: (x,z,r) => distW(x,z,pad.x,pad.z) > pad.radius+r && (clear?.(x,z,r) ?? true),
  }, smallSpecs)
  const small: Small[] = []
  for (const [g,planned] of smallPlan.groups.entries()) {
    for (const [m,member] of planned.members.entries()) {
      const [name,kind,salt,length] = SMALL[g][m]
      const root = joint(group,name)
      root.position.set(member.x, land(member.x, member.z), member.z)
      root.scale.setScalar(member.spec.scale)
      const shaped = {...ctx,random:randomStream(seed ^ salt)}
      const legs = member.spec.species.legs, hips = trunkHeight(member)
      const animal = kind === 'beaver' ? bankBeaver(shaped,root,legs,hips)
        : kind === 'chipmunk' ? chipmunk(shaped,root,legs,hips)
          : cottontail(shaped,root,kind === 'kit',legs,hips)
      const pose = root.userData.stance = newCreaturePose(legs.length), s = member.spec.scale
      const [sRad, sRx, sRy, sRz, sOffY] = kind === 'beaver'
        ? [.48, .54, .32, .34, .24]
        : kind === 'chipmunk'
          ? [.20, .22, .18, .16, .11]
          : [.27 * s, .30 * s, .25 * s, .22 * s, .16 * s]
      small.push({
        ...animal,member,group:g,index:m,root,pose,
        phase:poses()*36,range:Math.max(24,(mobile ? 86 : 156)*length),
        shieldState: createCreatureShieldState(),
        shieldRadius: sRad, shieldRx: sRx, shieldRy: sRy, shieldRz: sRz, shieldOffsetX: 0, shieldOffsetY: sOffY,
      })
    }
  }
  // The room clock can step when the network first syncs. Follow it without a jump unless the
  // gap is too large to walk off.
  let shown = Number.NaN
  /** The loon's last call slot considered (creatureSounds.ts); NaN until the first frame in view. */
  let loonSlot = Number.NaN
  const lane = swimHome(land, frame, lakeWaterY)
  const ripples: THREE.Mesh[] = []
  const freshwater = resolveFreshwaterHabitat(land, frame, lane, lakeHabitat, bare && grassy ? {
    seed, bare, grassy,
    clear: (x,z,r) => distW(x,z,pad.x,pad.z) > pad.radius+r && (clear?.(x,z,r) ?? true),
  } : undefined)
  const surface: Ground = (x, z) => {
    const y = water?.(x, z)
    return y !== undefined && Number.isFinite(y) && y > lakeWaterY - 2 ? y : lakeWaterY
  }
  // The swimmer's plan: open water round its cove and beaver lodge, on the room clock like everything else.
  const swimPlan = lane ? planCreatures({ seed, ground: land, water: lakeWaterY, clear }, [swimmingBeaverGroup(lane)]) : undefined
  if (lane && swimPlan) {
    const name = 'Swimming beaver'
    const root = joint(group,name,lane.x,lakeWaterY,lane.z)
    const swimmer = joint(root,'Swimming pose',0,-.293,0)
    swimmer.rotation.z = .19
    const swim = beaver(ctx,swimmer)
    const trail = wake(root,mobile)
    ripples.push(trail)
    const pose = newCreaturePose(0), member = swimPlan.groups[0].members[0]
    const cruise = member.spec.species.walk.speed*member.spec.scale
    const lodgePose: AquaticPose = newAquaticPose()
    const lodge = freshwater.beaverLodge, interior = freshwater.lodgeInterior
    const animate: Pose = (t,curiosity,turn,_seconds,depth) => {
      creaturePose(swimPlan,0,0,shown,surface,pose)
      if (surface(pose.x,pose.z) <= land(pose.x,pose.z)) {
        root.visible = false
        return 0
      }
      const pace = Math.min(1,pose.speed/cruise)
      if (lodge && interior) {
        evaluateBeaverLodgePose(lodge, interior, pose.x, pose.z, pose.yaw, pace, land, pose.y, shown, depth, lodgePose)
        root.position.set(lodgePose.x, lodgePose.y, lodgePose.z)
        root.rotation.y = lodgePose.yaw
        const glance = curiosity * (1 - pace) * (1 - lodgePose.submerged)
        swimmer.position.y = -.293 + .007 * Math.sin(3.17 * t) + glance * .018
        swimmer.rotation.z = .19 + lodgePose.pitch
        swimmer.visible = lodgePose.visible && depth < 1
        swimmer.rotation.x = .05 * Math.sin(t * 3.68) * (.4 + .6 * lodgePose.pace)
        trail.scale.z = .97 + .075 * Math.sin(t * 3.17)
        trail.material.opacity = (1 - lodgePose.submerged) * (1 - depth) * (.3 + .7 * pace)
        swim(t, glance, turn)
        return lodgePose.submerged
      }
      root.position.set(pose.x,pose.y,pose.z)
      root.rotation.y = pose.yaw
      const glance = curiosity*(1-pace)
      swimmer.position.y = -.293 + .007*Math.sin(3.17*t) + glance*.018 - .27*depth
      swimmer.rotation.z = .19 - .14*Math.sin(depth*Math.PI)
      swimmer.visible = depth < 1
      swimmer.rotation.x = .05*Math.sin(t*3.68)*(.4+.6*pace)
      trail.scale.z = .97 + .075*Math.sin(t*3.17)
      trail.material.opacity = (1-depth)*(.3+.7*pace)
      swim(t,glance,turn)
      return depth
    }
    actors.push({
      root,animate,phase:0,range:mobile ? 42 : 75,swimmer:true,radius:10,
      wildlifeId: 'sierra-beaver-swim', wildlifeLabel: 'a swimming beaver', wildlifeBuffer: 3.8,
      shieldState: createCreatureShieldState(),
      shieldRadius: .50, shieldRx: .56, shieldRy: .30, shieldRz: .34, shieldOffsetX: 0, shieldOffsetY: .10,
    })
  }
  // River otters (pair): sinuous underwater corkscrew swimming around sunken logs, playful
  // belly-up back-floating on the surface, and curious underwater curves past diving vehicles.
  if (freshwater.otterHome) {
    const otterHome = freshwater.otterHome
    const otterLog = freshwater.sunkenLogs[0]
    const otterSpecs = [
      ['River otter', 1.0, 0, 0x710a3],
      ['Young river otter', 0.84, 15.5, 0x710b9],
    ] as const
    for (const [name, scale, phaseOffset, salt] of otterSpecs) {
      const root = joint(group, name, otterHome.x, lakeWaterY - 1.0, otterHome.z)
      const body = joint(root, `${name} pose`)
      const drive = riverOtter({ ...ctx, random: randomStream(seed ^ salt) }, body, scale)
      const aPose = newAquaticPose()
      const look: FreshwaterLook = { pace: 0.7, submerged: 1, rest: 0, play: 0, curiosity: 0, turn: 0 }
      const guest = { x: 0, y: 0, z: 0, share: 0 }
      // Where it is shown, where its own round had it, and whether it is off that round.
      const round = newAquaticPose(), at = { x: 0, y: 0, z: 0, yaw: 0 }, was = { x: 0, y: 0, z: 0, yaw: 0 }
      let away = false, bend = 0, lastShown = NaN
      // Whom it goes along with, how far it has got with that, and when it was last asked.
      let friend: number | undefined, along = 0, asked = NaN
      const animate: Pose = (_t, curiosity, turn, seconds, _depth, curPeople) => {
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
        evaluateRiverOtterPose(otterHome, otterLog, land, surface, shown, phaseOffset, scale, along ? guest : undefined, aPose)
        const own = along ? evaluateRiverOtterPose(otterHome, otterLog, land, surface, shown, phaseOffset, scale, undefined, round) : aPose
        const { x, y, z, yaw } = own
        if (along || away) {
          // A departing diver can move the target behind the otter. Paddle round before
          // advancing, even inside the last metre or when the target is a single step away.
          const most = Math.max(SWIM * dt, Math.hypot(x - was.x, y - was.y, z - was.z)), turns = Math.max(VEER * dt, Math.abs(angle(yaw - was.yaw)))
          const dx = aPose.x - at.x, dy = aPose.y - at.y, dz = aPose.z - at.z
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
        look.slideTime = aPose.slideTime
        look.curiosity = Math.max(curiosity, 0.85 * guest.share)
        look.turn = turn
        drive(shown + phaseOffset, look)
        return aPose.submerged
      }
      // Its body rolls right over as it swims up or down, and its long tail beats all the while.
      const furthest = Array.from({ length: 16 }, (_, k) => () => {
        body.rotation.set(k * Math.PI / 4, 0, k < 8 ? -.36 : .36)
        drive(k * .4, { ...look, pace: 1, submerged: 1, rest: 0, play: 1, curiosity: .85, turn: k % 2 ? .64 : -.64, bend: k % 2 ? 1 : -1 })
      })
      actors.push({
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
    const turtleSpecs = [
      ['Painted pond turtle', 1.0, 4.0, 0x821c1, true],
      ['Pond turtle', 0.86, 30.0, 0x821d7, false],
    ] as const
    for (const [name, scale, phaseOffset, salt, usesPrimaryBask] of turtleSpecs) {
      const root = joint(group, name, glide.x, lakeWaterY - 0.8, glide.z)
      const body = joint(root, `${name} pose`)
      const drive = pondTurtle({ ...ctx, random: randomStream(seed ^ salt) }, body, scale)
      const aPose = newAquaticPose()
      const look: FreshwaterLook = { pace: 0.5, submerged: 1, rest: 0, play: 0, curiosity: 0, turn: 0 }
      const myBask = usesPrimaryBask ? bask : (bask ? {
        ...bask,
        x: bask.x - bask.waterDirZ * 0.48,
        z: bask.z + bask.waterDirX * 0.48,
      } : undefined)
      const animate: Pose = (t, curiosity, turn, _seconds, depth) => {
        evaluatePondTurtlePose(myBask, glide, land, surface, shown, phaseOffset, depth, aPose)
        root.position.set(aPose.x, aPose.y, aPose.z)
        root.rotation.y = aPose.yaw
        body.rotation.z = aPose.pitch
        body.rotation.x = aPose.roll
        look.pace = aPose.pace
        look.submerged = aPose.submerged
        look.rest = aPose.rest
        look.play = aPose.play
        look.curiosity = curiosity
        look.turn = turn
        drive(t, look)
        return aPose.submerged
      }
      actors.push({
        root, animate, phase: phaseOffset, range: mobile ? 36 : 68, swimmer: true, radius: 8,
        wildlifeId: 'alpine-pond-turtle', wildlifeLabel: 'pond turtles', wildlifeBuffer: 3.4,
        fallbackPos: { x: glide.x, y: lakeWaterY, z: glide.z },
        shieldState: createCreatureShieldState(),
        shieldRadius: 0.24 * scale, shieldRx: 0.26 * scale, shieldRy: 0.14 * scale, shieldRz: 0.20 * scale, shieldOffsetX: 0, shieldOffsetY: 0.05,
      })
    }
  }
  // Common diving loon: serene open-water Alpine icon with checkered plumage, surface peering,
  // and smooth head-first deep dives across the lake floor.
  if (freshwater.loonHome) {
    const loonHome = freshwater.loonHome
    const root = joint(group, 'Common loon', loonHome.x, lakeWaterY, loonHome.z)
    const body = joint(root, 'Common loon pose')
    const drive = divingLoon({ ...ctx, random: randomStream(seed ^ 0x931f5) }, body)
    const loonTrail = wake(root, mobile)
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
      drive(t, look)
      return aPose.submerged
    }
    actors.push({
      root, animate, phase: 7.5, range: mobile ? 55 : 95, swimmer: true, radius: 12,
      wildlifeId: 'alpine-common-loon', wildlifeLabel: 'a common loon', wildlifeBuffer: 3.8,
      fallbackPos: { x: loonHome.x, y: lakeWaterY, z: loonHome.z },
      shieldState: createCreatureShieldState(),
      shieldRadius: 0.42, shieldRx: 0.48, shieldRy: 0.26, shieldRz: 0.24, shieldOffsetX: 0, shieldOffsetY: 0.10,
    })
  }
  // What lies under a swimmer is the lake's bed: it keeps no shade there.
  for (const { root } of actors) root.userData.afloat = true
  batch.build(group,palette.fur,palette.polished,!mobile,land)
  if (goatCountry) {
    // Built even in a world whose hills hold no band yet: a setting may ask for one in play, and
    // nothing may be sculpted or compiled then.
    for (const [i,spec] of GOAT_MEMBERS.entries()) {
      const [name,kind,salt] = GOATS[i]
      const member: CreatureMember = goatHerd.plan.groups[0]?.members[i] ?? { spec, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: salt }
      flock.push(grazer(goatTop,member,name,(i*9.7+(seed>>>0)%36)%36,
        root => mountainGoat({...ctx,batch:goatBatch,random:randomStream(seed ^ salt)},root,kind,spec.species.legs,trunkHeight(member),grass),
        // Fitted to the sculpt below, like the deer's.
        { shieldRadius: .8*spec.scale, shieldRx: .9*spec.scale, shieldRy: .7*spec.scale, shieldRz: .5*spec.scale, shieldOffsetY: .6*spec.scale, touching: new Set() }))
    }
    goatBatch.build(goatTop,palette.fur,palette.polished,!mobile,land,batch.bones)
  }
  const hoofed = [...herd,...flock]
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
    if (flock.length) yield* goatBatch.warmMeshes(camera)
    const contact = hoofed[0]?.hooves[0]
    if (contact) yield contact
    for (const ripple of ripples) yield ripple
    const warmShield = shieldPool[0]
    if (warmShield) {
      warmShield.prepareForWarm(camera)
      shieldWarmPending = true
      yield warmShield.mesh
    }
  }
  const warmUp = { precompileMeshes: warmWildlifeMeshes, precompileQualityMeshes: warmWildlifeMeshes, dispose() {} }
  const warming = typeof game.add === 'function'
  if (warming) game.add(warmUp,'Wildlife warm-up')
  markStaticCurveTree(group)
  markStaticCurveTree(goatTop)
  const previous = camera.position.clone()
  let last = 0
  // How fast each vehicle is going and how long it has been unhurried, by id. Any vehicle
  // passing close and fast is made room for; only a person can be a patient visitor.
  const calm = new Map<number, { x: number; z: number; vx: number; vz: number; ax: number; az: number; since: number; speed: number; seen: number }>()
  const self: WorldPerson = { id: 0, x: 0, y: 0, z: 0 }
  const alone = [self]
  const standing = { x: 0, z: 0, hx: 1, hz: 0 }
  const passing = { x: 0, z: 0, vx: 0, vz: 0 }
  const soon = newCreaturePose(4)
  /** The vehicles as a goat's bubble needs them, gathered once a frame while goats are near. */
  let rammers: Rammer[] = [], headings = new Map<number, Heading>()
  /** And where the band stands, as last drawn. */
  let companions: Companion[] = []
  const shieldActor: ShieldActor = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false }
  const bounceOut = createShieldBounce()
  // Shared per-vehicle bounce cooldown across every animal so two adjacent creatures (such as
  // a doe and fawn walking side by side) can never ping-pong a vehicle on consecutive frames.
  const shieldVehicleCooldowns = new Map<number, number>()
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
  /** The image offset of the animal whose shield is being drawn. */
  let shieldOffX = 0, shieldOffZ = 0
  const syncShield = (
    target: Shielded, x: number, y: number, z: number, yaw: number, naturalEscape: boolean,
    dt: number, seconds: number, vehicles: readonly WorldPerson[], cheap: boolean,
  ) => {
    if (!(faunaShield.value > 0)) { hideShield(target); return }
    placeShieldActor(target, x, y, z, yaw, naturalEscape)
    if (target.touching) {
      // Nothing parts a vehicle from an animal that does not push, so it is one flash as they meet and
      // then quiet for as long as they are together.
      for (const vehicle of vehicles) {
        const reach = shieldActor.radius+(vehicle.radius ?? SHIELD_DEFAULT_VEHICLE_RADIUS)
        const met = Math.abs(vehicle.y-shieldActor.y) < shieldActor.radius+2.2 && distW(vehicle.x,vehicle.z,shieldActor.x,shieldActor.z) < reach+(target.touching.has(vehicle.id) ? .5 : 0)
        if (!met) target.touching.delete(vehicle.id)
        // One that stepped aside was never touched: there is nothing to flash at. One its field had to carry was.
        else if (naturalEscape) target.touching.add(vehicle.id)
        else if (!target.touching.has(vehicle.id)
          && stepCreatureShield(target.shieldState, shieldActor, [vehicle], seconds, faunaShieldBounce.value, bounceOut, fallbackSpeed, undefined, wrapSize)) target.touching.add(vehicle.id)
      }
    } else if (stepCreatureShield(target.shieldState, shieldActor, vehicles, seconds, faunaShieldBounce.value, bounceOut, fallbackSpeed, shieldVehicleCooldowns, wrapSize)) {
      deflectVehicle(bounceOut.vehicleId, bounceOut.vx, bounceOut.vy, bounceOut.vz, bounceOut.wx, bounceOut.wy, bounceOut.wz)
    }
    const newPulse = target.shieldState.pulseSeq > (target.lastShieldPulseSeq ?? 0)
    if (newPulse || target.shieldVisual) {
      if (newPulse) target.lastShieldPulseSeq = target.shieldState.pulseSeq
      const visual = target.shieldVisual ??= acquireCreatureShield()
      visual.update(dt, seconds, target.shieldState, shieldActor.x + shieldOffX, shieldActor.y, shieldActor.z + shieldOffZ,
        target.shell?.rx ?? target.shieldRx, target.shell?.ry ?? target.shieldRy, target.shell?.rz ?? target.shieldRz, yaw, cheap)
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
      if (!actor.swimmer || !actor.root.visible) continue
      const p = actor.root.position
      if (dist2W(p.x, p.z, x, z) < (SHOT_NEAR+radius)**2) actor.shotUntil = last+SHOT_GONE
    }
    if (!(faunaShield.value > 0)) return
    for (const deer of hoofed) {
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
    for (const deer of hoofed) {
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
  /** Forget every trip an animal was on or was waiting out, all of them kept in the room's time. */
  const forgetTrips = (animal: CreatureTripState & Pick<Deer, 'settled' | 'aside'>) => {
    animal.trip = animal.pending = undefined
    animal.visitor = animal.settled = animal.aside = animal.tripEnd = undefined
  }
  /** Forget what a goat was doing: its body is about to be another band's. */
  const release = (goat: Deer) => {
    forgetTrips(goat)
    goat.quietSince = goat.visit = goat.ride = goat.aloof = undefined
    goat.feed = undefined
    goat.touching?.clear()
    goat.shieldState = createCreatureShieldState()
    goat.lastShieldPulseSeq = undefined
    hideShield(goat)
  }
  const hideGoats = () => {
    if (!goatTop.visible) return
    goatTop.visible = false
    for (const goat of flock) { goat.root.visible = false; unwatch(goat); hideShield(goat) }
  }
  /** Give the goats' bodies to the band nearest the eye, if one is near enough to see. */
  function gatherGoats(eye: THREE.Vector3, reach: number, frozen: boolean): boolean {
    if (!goatCountry || !bands) return false
    if (!frozen && (goatTuning.bands !== goatBands.value || goatTuning.scurry !== goatScurry.value
      || goatTuning.linger !== goatLinger.value || goatTuning.pace !== goatPace.value)) {
      goatTuning.bands = goatBands.value; goatTuning.scurry = goatScurry.value
      goatTuning.linger = goatLinger.value; goatTuning.pace = goatPace.value
      bands = goatCountry(goatTuning)
      goatHerd.plan = bands.plan
      goatHerd.group = -1
    }
    let nearest = -1, best = Infinity
    for (let g = 0; g < bands.homes.length; g++) {
      const home = bands.homes[g], d = dist2W(eye.x,eye.z,home.x,home.z), most = Math.max(GOAT_ASIDE_FAR,Math.min(bands.sight[g],goatHerd.range*reach))+home.radius
      if (d < best && d < most*most) { best = d; nearest = g }
    }
    // Within that they make way whether this screen draws them or not: another player's may.
    if (nearest < 0) { hideGoats(); return false }
    if (nearest !== goatHerd.group) {
      goatHerd.group = nearest
      for (const [i,goat] of flock.entries()) { release(goat); goat.member = goatHerd.plan.groups[nearest].members[i] }
    }
    const home = bands.homes[nearest]
    goatHerd.most = bands.sight[nearest]
    goatHerd.offsetX = hasWrap ? nearestImage(home.x,eye.x,wrapSize)-home.x : 0
    goatHerd.offsetZ = hasWrap ? nearestImage(home.z,eye.z,wrapSize)-home.z : 0
    goatTop.visible = true
    return true
  }
  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    const eye = camera.position
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    // Park any pooled shield staged on `scene` by `warmWildlifeMeshes()` once covered precompile ends.
    if (shieldWarmPending) {
      shieldWarmPending = false
      for (const pooled of shieldPool) pooled.resetForPool()
    }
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
    // Every animal lives around the primary lake shore/water (`frame.origin` .. `frame.lake.centre`).
    const visRadius = frame.waterY !== undefined ? Math.max(150, Math.min(260, frame.lake.radius + 110)) : 150
    const visR2 = visRadius * visRadius
    const eyeDy = eye.y - lakeWaterY
    const dOrig2 = dist2W(eye.x, eye.z, frame.origin.x, frame.origin.z) + eyeDy * eyeDy
    const dLake2 = frame.waterY !== undefined
      ? dist2W(eye.x, eye.z, frame.lake.centre.x, frame.lake.centre.z) + eyeDy * eyeDy
      : Infinity
    group.visible = dOrig2 < visR2 || dLake2 < visR2
    // The quality level scales how far off animals are drawn; at zero none are.
    const reach = faunaRange.value
    if (!(reach > 0)) group.visible = false
    const goatsNear = gatherGoats(eye,reach,frozen)
    if (!group.visible) {
      // Coming back counts as arriving: the loon's first slot in view is skipped again.
      loonSlot = Number.NaN
      if (!frozen) {
        for (const actor of actors) { actor.quietSince = undefined; actor.posed = false; hideShield(actor) }
        for (const deer of herd) hideShield(deer)
        for (const animal of small) hideShield(animal)
      }
    }
    // The clock goes on with nobody near: whoever pauses and flies up sees them where they are now.
    if (!frozen) {
      const room = dayNow()
      // Match WhaleSharkClock.SNAP_GAP (20 s) so resuming after a pause or Ultra Shot catches up
      // smoothly instead of teleporting wildlife forward on the first unpaused frame (#796).
      if (!initialized || !(Math.abs(room-shown) < 20) || !(dt > 0 && dt < .6)) {
        // A clock put back leaves every time an animal was waiting for in the future: a goat would
        // stand in a vehicle's way until the clock had caught up.
        if (room < shown) for (const animal of [...hoofed,...small]) forgetTrips(animal)
        shown = room
      }
      else shown += dt*(1+Math.max(-.5,Math.min(.5,(room-shown-dt)*.5)))
    }
    if (!group.visible && !goatsNear) return
    if (hasWrap && group.visible) {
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
        if (!was) { calm.set(person.id,{x:person.x,z:person.z,vx:0,vz:0,ax:person.x,az:person.z,since:simTime,speed:0,seen:simTime}); continue }
        was.seen = simTime
        // Speed is averaged over a quarter second: physics steps make single frames lumpy.
        if (dt > 0 && dt < .6) {
          const k = Math.min(1,dt*4)
          was.speed += (distW(was.x,was.z,person.x,person.z)/dt-was.speed)*k
          was.vx += (dxW(was.x,person.x)/dt-was.vx)*k; was.vz += (dxW(was.z,person.z)/dt-was.vz)*k
        }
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
    let planning = false
    const stepHerd = (of: Herd) => { for (const [index,deer] of of.animals.entries()) {
      const { member, root, pose, phase } = deer
      const { plan, key, group } = of, unseen = of === goatHerd && index >= goatsDrawn.value
      creaturePose(plan,group,index,shown,land,pose)
      if (!frozen) followCreatureTrip(plan,key,group,index,shown,deer)
      // The fawn is the curious one: it walks over to a person who has waited quietly nearby,
      // looks, and comes back to its place before the family moves on.
      let visiting = -1
      if (deer.trip) {
        visiting = visitPose(plan.groups[group],deer.trip,shown,land,pose)
        // Hooves as it steps off, once per trip, and not for a trip joined part way through. A goat that only
        // stands still for a vehicle takes no step, and one the graphics level leaves out is not heard either.
        if (!frozen && deer.trip !== deer.stepped && shown >= deer.trip.start) {
          deer.stepped = deer.trip
          if (shown < deer.trip.start + 1.5 && deer.trip.out.path.length > .5 && !unseen) emitCreatureSound(CREATURE_SOUND_HOOVES, pose.x, pose.y, pose.z)
        }
        if (!frozen && shown >= deer.trip.end) { deer.tripEnd = deer.trip.end; deer.trip = undefined }
      } else if (!frozen && !deer.pending && index === of.curious && !pose.moving && pose.since > 2 && shown > (deer.settled ?? 0)) {
        const spare = creatureStanding(plan,group,index,shown,standing)-3
        let guest: WorldPerson | undefined, best = VISIT_FAR
        if (spare > 9) for (const person of people) {
          if (!Number.isFinite(person.x + person.z)) continue
          const d = distW(standing.x,standing.z,person.x,person.z)
          if (agreeing && !agreeing.speaksFor(person.id)) continue
          if (d > VISIT_NEAR && d < best && simTime-(calm.get(person.id)?.since ?? simTime) > 3) { best = d; guest = person }
        }
        if (guest) {
          const gx = standing.x + dxW(standing.x, guest.x), gz = standing.z + dxW(standing.z, guest.z)
          // Planning searches the ground, so it is not repeated every frame: one visit per stop,
          // and a few seconds before trying again when the ground would not allow one. In a room
          // the visit is proposed instead, and plays only once the room's record comes back.
          let planned: boolean
          // It stops wide of a parked vehicle's nose, where the driver can see it (visit.ts).
          const parked = guest.heading === undefined ? undefined : { heading: guest.heading, hull: guest.hull }
          if (agreeing) planned = Boolean(proposeCreatureTrip(plan,key,group,index,CREATURE_VISIT,shown,gx,gz,guest.id,parked))
          else {
            deer.trip = planVisit(plan.groups[group],index,standing,Math.ceil(shown*2)/2,gx,gz,spare,undefined,parked)
            deer.visitor = guest.id
            planned = Boolean(deer.trip)
          }
          deer.settled = planned ? shown+spare : shown+4
        }
      }
      // A goat sets off nowhere with a vehicle near: it stands and grazes until that has gone (makeWay.ts).
      // It thinks about it a few times a second, not every frame.
      if (of.sidesteps && !frozen && !planning && !deer.pending && !(deer.trip && shown < deer.trip.start) && shown > (deer.aside ?? 0)) {
        deer.aside = shown+.2
        const parked = rammers.filter(v => Math.hypot(v.vx,v.vz) < goatHeed.value && Math.abs(v.y-pose.y) < 2.5 && distW(pose.x,pose.z,v.x,v.z) < FURTHEST)
          .map(v => ({ x: pose.x-dxW(v.x,pose.x), z: pose.z-dxW(v.z,pose.z), hull: v.hull }))
        for (const person of vehicles) {
          if (!Number.isFinite(person.x + person.y + person.z) || (agreeing && !agreeing.speaksFor(person.id))) continue
          // One on the road below, or in the air, is not coming this way.
          const dx = dxW(person.x,pose.x), dz = dxW(person.z,pose.z), away = Math.hypot(dx,dz)
          if (away > GOAT_ASIDE_FAR || Math.abs(person.y-pose.y) > 2.5+.6*away) continue
          // What the vehicle's body says it is doing, where there is one to ask.
          const going = calm.get(person.id)
          passing.x = pose.x-dx; passing.z = pose.z-dz
          passing.vx = person.vx ?? going?.vx ?? 0; passing.vz = person.vz ?? going?.vz ?? 0
          const gone = heedVehicle(plan.groups[group],index,deer.trip,shown,passing,goatHeed.value,parked)
          if (gone === undefined) continue
          const start = Math.ceil(shown*2)/2+(agreeing ? CREATURE_EVENT_LEAD : 0)
          planning = true
          const trip = planHold(plan,key,group,index,start,gone,person.id,deer.trip,agreeing && (e => agreeing.send(e)))
          // Played here even if the room refuses it, so the goat still stands still for this vehicle.
          deer.pending = trip
          // Planning searches the ground: one goat a frame, and one with nowhere to go does not ask again at once.
          if (!trip) deer.aside = shown+1
          break
        }
      }
      // Any deer makes room for a vehicle passing close and fast, at a walk, and takes no
      // further notice of it.
      if (!of.sidesteps && !frozen && !deer.trip && !pose.moving && shown > (deer.aside ?? 0)) for (const person of vehicles) {
        if (!Number.isFinite(person.x + person.z)) continue
        if (!(distW(pose.x,pose.z,person.x,person.z) <= of.heeds(calm.get(person.id)?.speed ?? 0))) continue
        if (agreeing && !agreeing.speaksFor(person.id)) continue
        deer.aside = shown+6
        const spare = creatureStanding(plan,group,index,shown,standing)-3
        if (spare > 5) {
          const vx = standing.x + dxW(standing.x, person.x), vz = standing.z + dxW(standing.z, person.z)
          // Played here even if the room refuses it, so the animal still makes room for this vehicle.
          if (agreeing) deer.pending = proposeCreatureTrip(plan,key,group,index,CREATURE_ASIDE,shown,vx,vz,person.id)
          else deer.trip = planStepAside(plan.groups[group],index,standing,Math.ceil(shown*2)/2,vx,vz,spare)
        }
        deer.visitor = undefined
        break
      }
      // One in the way takes a few steps aside, or its field lifts it clear when a walk will not do.
      let dodging = false
      if (of.sidesteps) {
        const ride = deer.ride ??= newBubbleRide(), { species, scale } = member.spec
        // With one parked near it knows where its own way leads, and makes room before it sets off. A few times a second will do.
        if (!rammers.some(v => Math.hypot(v.vx,v.vz) < goatHeed.value && distW(pose.x,pose.z,v.x,v.z) < FURTHEST)) deer.way = deer.looked = undefined
        else if (!(Math.abs(shown-(deer.looked ?? NaN)) < .25)) {
          deer.looked = shown
          deer.way = wayAhead(t => {
            if (!deer.trip || visitPose(plan.groups[group],deer.trip,t,land,soon) < 0) creaturePose(plan,group,index,t,land,soon)
            return soon
          },shown)
        }
        dodging = stepBubbleRide(ride,pose,{
          way: deer.way, now: shown,
          radius: species.radius*scale, scale, ahead: goatAhead.value*PROMPT[index], pace: goatPace.value, least: goatHeed.value, field: faunaShield.value > 0, band: companions, self: index, clear,
        },rammers,paused || frozen ? 0 : dt,dxW,(dx,dz) => land(pose.x+dx,pose.z+dz)-land(pose.x,pose.z))
        if (dodging) applyBubbleRide(ride,member,land,pose)
      }
      const distance = dist2W(eye.x, eye.z, pose.x, pose.z) + (eye.y - pose.y) ** 2
      root.visible = distance < Math.min(of.most,of.range*reach)**2 && !unseen
      // Far enough off, the plain version of the animal is indistinguishable and far cheaper.
      root.userData.level = distance > (of.mid*reach)**2 ? 2 : distance > (of.near*reach)**2 ? 1 : 0
      if (!root.visible) {
        if (!frozen) unwatch(deer)
        for (const patch of deer.hooves) patch.visible = false
        hideShield(deer)
        continue
      }
      shieldOffX = of === goatHerd ? of.offsetX : tileOffsetX; shieldOffZ = of === goatHerd ? of.offsetZ : tileOffsetZ
      if (of === goatHerd) coverHooves(deer)
      if (!paused) syncShield(deer,pose.x,pose.y,pose.z,pose.yaw,dodging && !deer.ride!.carried,dt,simTime,vehicles,mobile || distance > 55*55)
      applyCreaturePose(deer.rig,member,pose)
      root.position.x += of.offsetX; root.position.z += of.offsetZ
      // Thin legs drop out of the shadow map, so a planted hoof gets its own contact shade.
      for (let i = 0; i < deer.hooves.length; i++) {
        const patch = deer.hooves[i], foot = pose.feet[i]
        patch.visible = close && foot.stance === 1 && distance < 45*45
        if (patch.visible) patch.position.set(foot.x+of.offsetX,foot.y+.014,foot.z+of.offsetZ)
      }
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
        // The doe (or the nanny) watches warmly when her young one is visiting a patient person, and any standing
        // deer turns curiously toward a slow, gentle vehicle cruising quietly nearby.
        const fawn = index === 0 ? of.animals[of.curious] : undefined, fawnTrip = fawn?.trip
        if (fawn && fawnTrip?.gaze) {
          const guest = people.find(person => person.id === fawn.visitor)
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
      // Giving way is nothing to look up for: it does not watch what it made room for.
      if (of.sidesteps) {
        const aloof = deer.aloof ?? 0
        deer.aloof = aloof+((dodging ? 1 : 0)-aloof)*Math.min(1,dt*3)
        curiosity *= 1-deer.aloof
      }
      const direction = Math.atan2(-dxW(pose.z,lookZ),dxW(pose.x,lookX))-pose.yaw
      const scan = .55*Math.sin(shown*.37+phase)
      const cruise = member.spec.species.walk.speed*member.spec.scale
      let feed = dodging && deer.ride!.carried ? 0 : Math.max(pose.graze,pose.drink)
      if (of.sidesteps) feed = deer.feed = deer.feed === undefined ? feed : deer.feed+(feed-deer.feed)*Math.min(1,dt*2.5)
      else feed = deer.meal = calmly(deer.meal,feed,MIND*dt)
      const alert = deer.heed = calmly(deer.heed,Math.max(.75*pose.look,curiosity),MIND*dt)
      const rest = deer.ease = calmly(deer.ease,pose.rest,MIND*dt)
      deer.gaze = followGaze(deer.gaze,curiosity > .02 ? direction : scan,.64,dt)
      deer.animate(shown%3600+phase,{
        feed, alert,
        turn: deer.gaze.head, gaze: deer.gaze, rest,
        pace: Math.min(1,pose.speed/cruise), stride: pose.stride, play,
        drink: Math.min(feed,pose.drink), waterY: lakeWaterY, gait: pose.gait, since: pose.since, until: pose.until,
      })
      applyCreatureLegs(deer.rig,member,pose)
    } }
    if (goatsNear) {
      const were = headings
      headings = new Map()
      rammers = vehicles.map(v => {
        const going = calm.get(v.id), vx = v.vx ?? going?.vx ?? 0, vz = v.vz ?? going?.vz ?? 0, heading = turnRate(were.get(v.id),vx,vz,paused || frozen ? 0 : dt)
        headings.set(v.id,heading)
        return { id: v.id, x: v.x, y: v.y, z: v.z, vx, vz, turn: heading.turn, hull: v.hull || (v.radius ?? SHIELD_DEFAULT_VEHICLE_RADIUS) }
      })
      companions = flock.map(({ pose, ride, member: { spec } }) => ({ x: pose.x, z: pose.z, ownX: pose.x-(ride?.x ?? 0), ownZ: pose.z-(ride?.z ?? 0), radius: spec.species.radius*spec.scale }))
      stepHerd(goatHerd); goatBatch.sync()
    }
    if (!group.visible) return
    stepHerd(deerHerd)
    shieldOffX = tileOffsetX; shieldOffZ = tileOffsetZ
    for (const animal of small) {
      const { member, root, pose, phase, range } = animal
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
      } else if (!frozen && (animal.group === 0 || animal.group === 1) && !pose.moving && pose.since > (animal.group === 1 ? .5 : 1.8) && shown > (animal.settled ?? 0)) {
        const groupBusy = small.some(other => other.group === animal.group && other.trip)
        const minSpare = animal.group === 0 ? 7.5 : 3.2
        const margin = animal.group === 0 ? 2.2 : .5
        const spare = groupBusy ? 0 : creatureStanding(smallPlan, animal.group, animal.index, shown, standing) - margin
        if (spare > minSpare) {
          const near = animal.group === 0 ? 2.6 : 1.8, far = animal.group === 0 ? 9.5 : 7.5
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
                ? { near: 2.6, far: 9.5, keeps: 2.2, maxWalk: 2.6, rest: 6.5, least: 2.2 }
                : { near: 1.8, far: 7.5, keeps: 1.4, maxWalk: .9, rest: 2.2, least: .8 },
            )
            animal.settled = animal.trip ? shown + spare : shown + 3
            animal.visitor = guest.id
          }
        }
      }
      const distance = dist2W(eye.x, eye.z, pose.x, pose.z) + (eye.y - pose.y) ** 2
      root.visible = distance < (range*reach)**2
      root.userData.level = distance > (smallMid*reach)**2 ? 2 : distance > (smallNear*reach)**2 ? 1 : 0
      if (!root.visible) { if (!frozen) unwatch(animal); hideShield(animal); continue }
      if (!paused) syncShield(animal,pose.x,pose.y,pose.z,pose.yaw,false,dt,simTime,vehicles,mobile || distance > 40*40)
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
      animal.gaze = followGaze(animal.gaze,curiosity > .02 ? direction : .5*Math.sin(shown*.43+phase),.64,dt)
      const cruise = member.spec.species.walk.speed*member.spec.scale
      const feed = animal.meal = calmly(animal.meal,Math.max(pose.graze,pose.drink),QUICK*dt)
      const alert = animal.heed = calmly(animal.heed,Math.max(.75*pose.look,curiosity,animal.lookout ? lookout(shown,member.seed,pose.since,pose.until) : 0),QUICK*dt)
      const rest = animal.ease = calmly(animal.ease,pose.rest,QUICK*dt)
      const look: SmallLook = {
        feed, alert,
        turn: animal.gaze.head, gaze: animal.gaze, rest,
        pace: Math.min(1,pose.speed/cruise), stride: pose.stride, play,
      }
      animal.posture(pose,member,look)
      applyCreaturePose(animal.rig,member,pose)
      animal.animate(shown%3600+phase,look)
      applyCreatureLegs(animal.rig,member,pose)
    }
    for (const actor of actors) {
      const { root, radius, range, phase, animate } = actor
      const distance = dist2W(eye.x, eye.z, root.position.x, root.position.z) + (eye.y - root.position.y) ** 2
      const inRange = distance < (range*reach)**2
      // While frozen (paused / Ultra Shot), never pop an unposed culled actor into frame at a
      // stale anchor: it is posed once, by the clock as it stands. Never again after that: animate()
      // samples live wall-clock waterTime() waves through surface(x, z), which would bob aquatic
      // wildlife between capture frames (#796).
      if (frozen) {
        root.visible = inRange
        if (inRange && !actor.posed) {
          animate(shown%3600+phase,0,actor.gaze?.head ?? 0,simTime,0,people)
          actor.posed = true
        }
        root.userData.level = distance > 4*(smallMid*reach)**2 ? 2 : distance > 4*(smallNear*reach)**2 ? 1 : 0
        continue
      }
      root.visible = inRange
      root.userData.level = distance > 4*(smallMid*reach)**2 ? 2 : distance > 4*(smallNear*reach)**2 ? 1 : 0
      if (!root.visible) {
        actor.quietSince = undefined
        if (!actor.swimmer) { actor.posed = false; continue }
      }
      // Stay a respectful distance. Passing at speed or closing right in
      // earns no attention. Each visit ends in a long stretch of ordinary life.
      const crowded = distance < 2.5*2.5
      const curiosity = attention(actor,simTime,gentle,distance,radius,phase)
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
          if (distance < radius*radius && actor.shotUntil == null) actor.resume = undefined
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
      const direction = Math.atan2(-dxW(root.position.z,gazeEye.z),dxW(root.position.x,gazeEye.x))-root.rotation.y
      actor.gaze = followGaze(actor.gaze,direction,.64,dt)
      const submerged = animate(shown%3600+phase,curiosity,actor.gaze.head,simTime,depth,people) ?? depth
      actor.posed = true
      // Aquatic animals use diving/underwater agility as their natural defensive state; once
      // submerged (>= 0.65) they stay clear without a force field, while a fast vehicle
      // contacting them on the surface or a basking log still gets bounced off a tight shield.
      if (!paused) {
        if (root.visible) syncShield(actor,root.position.x,root.position.y,root.position.z,root.rotation.y,submerged >= .65,dt,simTime,vehicles,mobile || distance > 45*45)
        else hideShield(actor)
      }
    }
    batch.sync()
  }
  const markPose = newCreaturePose(plan.groups[0]?.members[0]?.spec.species.legs.length ?? 4)
  const flatGround: Ground = () => 0
  const wildlifeMark: WildlifeMark = { x: 0, z: 0, heading: 0, kind: 'deer', groupId: SIERRA_DEER_FAMILY.id }
  const goatMark: WildlifeMark = { x: 0, z: 0, heading: 0, kind: 'goat', groupId: 0 }
  const unregisterMarks = registerWildlifeMarkSource(emit => {
    const t = group.visible ? shown : dayNow()
    for (let i = 0; i < herd.length; i++) {
      const p = group.visible ? herd[i].pose : (creaturePose(plan, 0, i, t, flatGround, markPose), markPose)
      wildlifeMark.x = p.x; wildlifeMark.z = p.z; wildlifeMark.heading = p.yaw
      emit(wildlifeMark)
    }
    // One mark for each band of goats, where its nanny is.
    if (bands) for (let g = 0; g < bands.plan.groups.length; g++) {
      const live = goatTop.visible && g === goatHerd.group
      const p = live ? flock[0].pose : (creaturePose(bands.plan, g, 0, goatTop.visible ? shown : t, flatGround, markPose), markPose)
      goatMark.x = p.x; goatMark.z = p.z; goatMark.heading = p.yaw; goatMark.groupId = g
      emit(goatMark)
    }
  })
  // Register every Sierra resident with the neutral wildlife registry so bots always keep a
  // respectful buffer and can admire them peacefully, even when the human camera is far away (#795).
  const wildlifeScratch = newCreaturePose(4)
  const SMALL_LABELS = ['cottontails', 'a chipmunk', 'a beaver'] as const
  const SMALL_BUFFERS = [3.4, 3.4, 3.8] as const
  const DEER_BUFFER = 5.4
  // Goats live all over the world, not round the lake, so they are their own source.
  const unregisterGoats = goatCountry && registerWildlifeSource((visit, refX, refZ, queryRadius, wrapSize) => {
    if (!bands || !(faunaRange.value > 0)) return
    const bounded = refX != null && refZ != null && queryRadius != null
    const t = Number.isFinite(shown) && goatTop.visible ? shown : dayNow()
    for (let g = 0; g < bands.homes.length; g++) {
      const home = bands.homes[g]
      if (bounded) {
        const dx = (wrapSize ? nearestImage(home.x, refX, wrapSize) : home.x) - refX
        const dz = (wrapSize ? nearestImage(home.z, refZ, wrapSize) : home.z) - refZ
        if (dx * dx + dz * dz > (home.radius + queryRadius + DEER_BUFFER) ** 2) continue
      }
      const live = goatTop.visible && g === goatHerd.group
      for (let i = 0; i < GOATS_PER_BAND; i++) {
        const goat = flock[i]
        let p = goat.pose
        if (!live || !goat.root.visible) { creaturePose(bands.plan, g, i, t, land, wildlifeScratch); p = wildlifeScratch }
        visit(p.x, p.y, p.z, goat.shieldRadius, DEER_BUFFER, `alpine-goats:${g}`, 'mountain goats', !(live && goat.trip))
      }
    }
  })
  const unregisterWildlife = registerWildlifeSource((visit, refX, refZ, queryRadius, wrapSize) => {
    if (!(faunaRange.value > 0)) return
    const bounded = refX != null && refZ != null && queryRadius != null
    if (bounded) {
      const ox = wrapSize ? nearestImage(frame.origin.x, refX, wrapSize) : frame.origin.x
      const oz = wrapSize ? nearestImage(frame.origin.z, refZ, wrapSize) : frame.origin.z
      const basinReach = (frame.waterY !== undefined ? Math.max(150, Math.min(260, frame.lake.radius + 110)) : 150) + queryRadius
      const bdx = ox - refX, bdz = oz - refZ
      if (bdx * bdx + bdz * bdz > basinReach * basinReach) return
    }
    const live = group.visible && Number.isFinite(shown)
    const t = Number.isFinite(shown) ? shown : dayNow()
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
      visit(px, py, pz, deer.shieldRadius, DEER_BUFFER, 'sierra-deer', 'mule deer', !deer.trip)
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
      visit(px, py, pz, animal.shieldRadius, buf, `sierra-small:${animal.group}`, SMALL_LABELS[animal.group] ?? 'wildlife', !animal.trip)
    }
    for (let i = 0; i < actors.length; i++) {
      const actor = actors[i]
      if (actor.dive != null) continue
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
      visit(px, py, pz, actor.shieldRadius, buf, actor.wildlifeId, actor.wildlifeLabel, true)
    }
  })
  function dispose() {
    if (disposed) return
    disposed = true
    shieldWarmPending = false
    unregisterMarks()
    unregisterWildlife()
    unregisterGoats?.()
    group.removeFromParent()
    goatTop.removeFromParent()
    if (warming) game.remove(warmUp)
    batch.dispose()
    goatBatch.dispose()
    unhear()
    calm.clear()
    shieldVehicleCooldowns.clear()
    for (const r of ripples) unregisterAcrossWater(r)
    for (const deer of hoofed) {
      for (const patch of deer.hooves) unregisterAcrossWater(patch)
      deer.shieldVisual?.dispose()
      deer.shieldVisual = undefined
    }
    for (const animal of small) {
      animal.shieldVisual?.dispose()
      animal.shieldVisual = undefined
    }
    for (const actor of actors) {
      actor.shieldVisual?.dispose()
      actor.shieldVisual = undefined
    }
    for (const pooled of shieldPool) pooled.dispose()
    shieldPool.length = 0
    for (const top of [group,goatTop]) {
      retire(top)
      top.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose() })
    }
    palette.dispose()
    shadeMaterial.dispose()
    herd.length = flock.length = hoofed.length = 0
    bands = undefined
    small.length = 0
    for (const r of ripples) (r.material as THREE.Material).dispose()
    ripples.length = 0
    actors.length = 0
    group.clear()
    goatTop.clear()
  }
  // Fit each land and freshwater animal's protective Zorb ellipsoid to its full posed
  // near-detail silhouette (including buck antlers, raised heads, turned necks, sitting-up
  // ears, tails, fins, and hooves) plus a comfortable visible margin, independent of where
  // the camera starts (#797).
  const applyFittedShield = (target: Shielded, root: THREE.Object3D, poses?: readonly (() => void)[], from = batch) => {
    const fitted = from.fitEllipsoid(root, poses)
    if (!fitted) return
    target.shieldOffsetX = fitted.offsetX
    target.shieldOffsetY = fitted.offsetY
    target.shieldRx = fitted.rx
    target.shieldRy = fitted.ry
    target.shieldRz = fitted.rz
    target.shieldRadius = fitted.radius
    if (from === goatBatch) target.shell = fitted
    root.userData.shieldBounds = fitted
  }
  shown = 0
  const savedPos = new THREE.Vector3()
  for (const deer of hoofed) {
    savedPos.copy(deer.root.position)
    const goat = flock.includes(deer)
    // Fitted standing square at the origin; where a goat's band is does not matter here.
    if (goat) creaturePose({ groups: [{ id: 0, stops: [], cycle: 60, phase: 0, members: [{ ...deer.member, legs: [], x: 0, z: 0, hx: 1, hz: 0 }] }] }, 0, 0, 0, flatGround, deer.pose)
    else creaturePose(plan, 0, herd.indexOf(deer), 0, flatGround, deer.pose)
    applyCreaturePose(deer.rig, deer.member, deer.pose)
    const still = { feed: 0, alert: 0, turn: 0, rest: 0, pace: 0, stride: 0, play: 0 }, samples: [look: Partial<DeerLook>, t?: number, ground?: number][] = [
      [{ alert: 1 }], [{ alert: 1, turn: .64 }], [{ alert: 1, turn: -.64 }],
      // On the way down the head is furthest forward, antlers and all, and it glances to both sides as it goes.
      [{ feed: .5 }, 0], [{ feed: .5 }, 5.7], [{ feed: .5 }, 11.5], [{ feed: 1 }],
    ]
    // Drinking, off a bank: the water is lower than the hooves, and the chest goes down with the neck.
    if (deer.drinks) samples.push([{ feed: 1, drink: 1, waterY: -.15 }, 0, -.15])
    applyFittedShield(deer, deer.root, samples.map(([look, t = 0, ground = 0]) => () => {
      level = ground
      deer.animate(t, { ...still, ...look })
      applyCreatureLegs(deer.rig, deer.member, deer.pose)
      level = undefined
    }), goat ? goatBatch : batch)
    deer.root.position.copy(savedPos)
  }
  for (const animal of small) {
    savedPos.copy(animal.root.position)
    const poseFor = (look: SmallLook) => {
      creaturePose(smallPlan, animal.group, animal.index, 0, flatGround, animal.pose)
      animal.posture(animal.pose, animal.member, look)
      applyCreaturePose(animal.rig, animal.member, animal.pose)
      animal.animate(0, look)
      applyCreatureLegs(animal.rig, animal.member, animal.pose)
    }
    applyFittedShield(animal, animal.root, [
      () => poseFor({ feed: 0, alert: 1, turn: 0, rest: 0, pace: 0, stride: 0, play: 0 }),
      () => poseFor({ feed: 0, alert: 1, turn: .64, rest: 0, pace: 0, stride: 0, play: 0 }),
      () => poseFor({ feed: 0, alert: 1, turn: -.64, rest: 0, pace: 0, stride: 0, play: 0 }),
      () => poseFor({ feed: 1, alert: 0, turn: 0, rest: 0, pace: 0, stride: 0, play: 0 }),
      () => poseFor({ feed: 0, alert: 0, turn: 0, rest: 0, pace: 1, stride: .25, play: 0 }),
    ])
    animal.root.position.copy(savedPos)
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
    applyFittedShield(actor, actor.root, samples)
  }
  shown = Number.NaN
  update(0)
  // The lead goat of the first band (every band is planned the same way, and the first is as good
  // as any) and the doe that leads the valley's herd.
  // A goat stands where it is while a parked vehicle is near; only one that is moving has it step
  // aside. So it is met as near as a deer is.
  const whereabouts = (animal: string, t: number, nth = 0): Whereabouts | undefined => {
    // The leader of each herd and of each band in turn: where the first stands behind a bank or among trunks, the next may not.
    if (animal === 'deer') return planWhereabouts(plan, nth, 0, t, land)
    if (animal === 'goat') return planWhereabouts(bands?.plan, nth, 0, t, land)
    if (nth > 0) return undefined
    // The first of each small group, on the same plan and near to: a cottontail, the chipmunk, the beaver on the bank.
    const group = SMALL_MEET[animal]
    if (group !== undefined) {
      const at = planWhereabouts(smallPlan, group, 0, t, land)
      return at && { ...at, keep: MEET_SMALL }
    }
    // The lake's own, each from the function that draws it, at the asked time and with nobody near:
    // the grown otter, the painted turtle and the loon, met from the water beside them.
    const lake = newAquaticPose()
    if (animal === 'otter' && freshwater.otterHome) evaluateRiverOtterPose(freshwater.otterHome, freshwater.sunkenLogs[0], land, surface, t, 0, 1, undefined, lake)
    else if (animal === 'pond-turtle' && freshwater.turtleGlide) evaluatePondTurtlePose(freshwater.turtleBask, freshwater.turtleGlide, land, surface, t, 4, 0, lake)
    else if (animal === 'loon' && freshwater.loonHome) evaluateDivingLoonPose(freshwater.loonHome, land, surface, t, 7.5, 0, lake)
    else return undefined
    // rotation.y turns local +X onto the heading, as for every animal here.
    return swimWhereabouts({ x: lake.x, y: lake.y, z: lake.z, hx: Math.cos(lake.yaw), hz: -Math.sin(lake.yaw) }, MEET_SMALL)
  }
  return { update, dispose, creatures: plan, smallCreatures: smallPlan, goats: () => bands, whereabouts, freshwater }
}

/** Alpine valley deer herd & lakeside residents recipe for `createWorldFauna`. */
export const ALPINE_FAUNA_RECIPE: WorldFaunaRecipe = {
  id: 'alpine-valley-fauna',
  matches: (data) => hasAlpineFaunaHabitat(data) || (hasGlacialBasin(data) && alpineRevision(data.settings) >= 2),
  create(ctx) {
    const basin = usesGlacialBasinPasses(ctx.data)
    return createAlpineFauna(
      ctx.game,
      (x, z) => ctx.sampler.heightAt(x, z),
      ctx.liquidHeightAt,
      hasGlacialBasin(ctx.data),
      ctx.clear,
      basin ? sierraBasinFrame(ctx.data) : multiLakeFaunaFrame(ctx.data, ctx.sampler),
      basin ? worldFaunaCover(ctx.sampler) : undefined,
      ctx.lakeHabitat,
      ctx.data.size,
      tuning => planGoats(ctx.data, ctx.sampler, tuning, ctx.clear),
      ctx.bare, ctx.grassy,
    )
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
  for (let i = 0; i < recipes.length; i++) {
    if (recipes[i].matches(ctx.data)) return recipes[i].create(ctx)
  }
  return undefined
}
