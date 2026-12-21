import * as THREE from 'three/webgpu'
import type { Game } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { worldSeed } from '../../../../shared/params'
import { markStaticCurveTree } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import { dayNow } from '../../sky/dayCycle'
import { planCreatures, type CreatureMember, type CreaturePlan } from '../plan'
import { creaturePose, creatureStanding, newCreaturePose, type CreaturePose } from '../pose'
import { VISIT_FAR, VISIT_NEAR, planStepAside, planVisit, visitPlay, visitPose, type CreatureVisit } from '../visit'
import { deflectVehicle, worldPeople, worldVehicles, type WorldPerson } from '../../people'
import { creatureRoom, followCreatureTrip, proposeCreatureTrip, type CreatureTripState } from '../events'
import { ASIDE_NEAR, ASIDE_SPEED, CREATURE_ASIDE, CREATURE_PLANS, CREATURE_VISIT } from '../../../../shared/creatureEvents'
import { applyCreaturePose, trunkHeight, type CreatureRig } from '../rig'
import {
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState, createShieldBounce, stepCreatureShield,
  type CreatureShieldState, type ShieldActor,
} from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import type { TerrainData } from '../../terrain/generate'
import type { HeightSampler } from '../../terrain/sampler'
import { sierraBasinFrame } from '../../terrain/glacialBasinFrame'
import { hasAlpineFaunaHabitat, hasGlacialBasin } from '../../terrain/worldTraits'
import { joint, materials, randomStream, scenery, type Ground } from './sculpt'
import { FaunaBatch } from './batch'
import { faunaDetail, faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { muleDeer, type DeerLook } from './deer'
import { SIERRA_DEER_FAMILY, homeIn, identityFaunaFrame, padKeepOut, type FaunaFrame } from './species'
import { worldFaunaCover } from './cover'
export { worldFaunaCover } from './cover'
import { bankBeaver, beaver, chipmunk, cottontail, type SmallAnimal, type SmallLook } from './small'
import { lookout, smallGroupsIn, swimHome, swimmingBeaverGroup } from './speciesSmall'
import {
  evaluateBeaverLodgePose, evaluateDivingLoonPose, evaluatePondTurtlePose, evaluateRiverOtterPose,
  newAquaticPose, resolveFreshwaterHabitat,
  type AquaticPose, type BeaverLodgeAnchor, type CuriousUnderwaterGuest, type FreshwaterHabitatAnchors,
  type ResolvedFreshwaterHabitat, type SunkenLogAnchor, type Vec2XZ, type Vec3XYZ,
} from './lakeHabitat'
import { divingLoon, pondTurtle, riverOtter, type FreshwaterLook } from './freshwater'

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
  ripple.material.forceSinglePass = true
  ripple.renderOrder = 3
  registerAcrossWater(ripple, 'above')
  root.add(ripple)
  return ripple
}

type Pose = (phase: number, curiosity: number, turn: number, seconds: number, depth: number, people?: readonly WorldPerson[]) => number | void
interface Watcher {
  quietSince?: number
  visit?: number
  dive?: number
}
interface Shielded {
  shieldState: CreatureShieldState
  shieldVisual?: CreatureShieldVisual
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
}
// In family order: the doe leads, her fawn follows, the buck brings up the rear.
const DEER = [['Mule deer doe','doe',0x5eb82], ['Spotted fawn','fawn',0x31de4], ['Mule deer buck','buck',0xd5089]] as const

interface Small extends Watcher, Shielded, SmallAnimal {
  member: CreatureMember
  group: number
  index: number
  root: THREE.Group
  pose: CreaturePose
  shade: THREE.Mesh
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

// A soft patch of shade that travels under a walking animal.
function shadeGeometry() {
  const points: number[] = [], colors: number[] = [], indices: number[] = []
  const rings = 4, segments = 16
  for (let i = 0; i <= rings; i++) {
    const r = i/rings
    for (let j = 0; j < segments; j++) {
      const a = j*Math.PI*2/segments
      points.push(r*Math.cos(a),0,r*Math.sin(a))
      colors.push(.037,.023,.013,.3*(1-r*r)**2)
      if (i) {
        const n = segments*i+j, next = segments*i+(j+1)%segments
        indices.push(n-segments,next,n,next,n-segments,next-segments)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(points,3))
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,4))
  geometry.setIndex(indices)
  return geometry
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
  const age = seconds-(actor.visit ?? -Infinity)
  return THREE.MathUtils.smoothstep(age,0,1.4)*(1-THREE.MathUtils.smoothstep(age,2.6,4.8))
}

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
}

export interface WorldFaunaHandle {
  update(seconds: number): void
  dispose(): void
  /** The shared plans the deer and the small animals follow, for tools and the lab. */
  creatures: CreaturePlan
  smallCreatures: CreaturePlan
  /** Resolved freshwater lake habitat anchors (lodge, sunken logs, otter/turtle/loon zones). */
  freshwater?: ResolvedFreshwaterHabitat
}

export interface WorldFaunaContext {
  data: TerrainData
  game: Game
  sampler: HeightSampler
  liquidHeightAt: Ground
  clear?: (x: number, z: number, radius: number) => boolean
  /** Optional beaver lodge, dam, and sunken-log anchors placed by lake-floor scenery. */
  lakeHabitat?: FreshwaterHabitatAnchors
}

export interface WorldFaunaRecipe {
  readonly id: string
  matches(data: Pick<TerrainData, 'settings'>): boolean
  create(ctx: WorldFaunaContext): WorldFaunaHandle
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
export function createAlpineFauna(game: Game, ground: Ground, water?: Ground, glacialContacts = false,
  clear?: (x: number, z: number, radius: number) => boolean, frame: FaunaFrame = identityFaunaFrame(),
  cover?: (x: number, z: number) => number, lakeHabitat?: FreshwaterHabitatAnchors): WorldFaunaHandle {
  const { scene, camera } = game
  const land = ground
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
  // The deer family: one plan for the world, the same in every client, sampled on the room clock.
  const pad = padKeepOut(frame)
  const plan = planCreatures({
    seed, ground: land, water: 0,
    clear: (x,z,r) => Math.hypot(x-pad.x,z-pad.z) > pad.radius+r && (clear?.(x,z,r) ?? true),
  }, [homeIn(frame,SIERRA_DEER_FAMILY)])
  const shade = shadeGeometry()
  const shadeMaterial = scenery(new THREE.MeshBasicNodeMaterial({
    vertexColors:true, transparent:true, depthWrite:false, polygonOffset:true, polygonOffsetFactor:-2,
  }),mobile)
  const herd: Deer[] = plan.groups[0].members.map((member,i) => {
    const [name,kind,salt] = DEER[i]
    const root = joint(group,name)
    root.scale.setScalar(member.spec.scale)
    const {rig,animate} = muleDeer({...ctx,random:randomStream(seed ^ salt)},root,kind,
      member.spec.species.legs,trunkHeight(member),land)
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
    return {
      member,root,rig,animate,pose:newCreaturePose(member.spec.species.legs.length),shade:patch,hooves,phase:poses()*36,
      shieldState: createCreatureShieldState(),
      // Tight silhouette-hugging ellipsoid just beyond the animal's physical body and antlers.
      shieldRadius: isBuck ? .86 : isFawn ? .54 : .78,
      shieldRx: isBuck ? .96 : isFawn ? .58 : .86,
      shieldRy: isBuck ? .88 : isFawn ? .50 : .74,
      shieldRz: isBuck ? .58 : isFawn ? .36 : .52,
      shieldOffsetX: 0,
      shieldOffsetY: (isBuck ? .82 : .74) * member.spec.scale,
    }
  })
  const deerRange = mobile ? 60 : 110
  // Each animal is drawn whole at one of three levels by distance: full detail close up,
  // a plainer coat through the middle distance, a few hundred to a couple of thousand
  // triangles beyond. Metres, before the quality level's scale.
  const deerNear = mobile ? 6 : 9, deerMid = mobile ? 18 : 30
  const smallNear = mobile ? 1.8 : 2.6, smallMid = mobile ? 5 : 9
  // The small residents: their own plan, on the same clock and the same rules as the deer.
  // Each group keeps within a few metres of home, so a group out of range skips its pose work.
  const smallSpecs = smallGroupsIn(frame)
  const smallPlan = planCreatures({
    seed, ground: land, water: 0, cover,
    clear: (x,z,r) => Math.hypot(x-pad.x,z-pad.z) > pad.radius+r && (clear?.(x,z,r) ?? true),
  }, smallSpecs)
  const small: Small[] = []
  for (const [g,planned] of smallPlan.groups.entries()) {
    for (const [m,member] of planned.members.entries()) {
      const [name,kind,salt,length] = SMALL[g][m]
      const root = joint(group,name)
      root.scale.setScalar(member.spec.scale)
      const shaped = {...ctx,random:randomStream(seed ^ salt)}
      const legs = member.spec.species.legs, hips = trunkHeight(member)
      const animal = kind === 'beaver' ? bankBeaver(shaped,root,legs,hips)
        : kind === 'chipmunk' ? chipmunk(shaped,root,legs,hips)
          : cottontail(shaped,root,kind === 'kit',legs,hips)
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
        ...animal,member,group:g,index:m,root,pose:newCreaturePose(legs.length),shade:patch,
        phase:poses()*36,range:Math.max(24,(mobile ? 86 : 156)*length),
        shieldState: createCreatureShieldState(),
        shieldRadius: sRad, shieldRx: sRx, shieldRy: sRy, shieldRz: sRz, shieldOffsetX: 0, shieldOffsetY: sOffY,
      })
    }
  }
  // The room clock can step when the network first syncs. Follow it without a jump unless the
  // gap is too large to walk off.
  let shown = Number.NaN
  const lane = swimHome(land,frame)
  const ripples: THREE.Mesh[] = []
  const freshwater = resolveFreshwaterHabitat(land, frame, lane, lakeHabitat)
  const lakeWaterY = freshwater.waterY
  const surface: Ground = (x, z) => {
    const y = water?.(x, z)
    return y !== undefined && Number.isFinite(y) ? y : lakeWaterY
  }
  // The swimmer's plan: open water round its cove and beaver lodge, on the room clock like everything else.
  const swimPlan = lane ? planCreatures({ seed, ground: land, water: 0, clear }, [swimmingBeaverGroup(lane)]) : undefined
  if (lane && swimPlan) {
    const name = 'Swimming beaver'
    const root = joint(group,name,lane.x,0,lane.z)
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
      const root = joint(group, name, otterHome.x, -1.0, otterHome.z)
      const body = joint(root, `${name} pose`)
      const drive = riverOtter({ ...ctx, random: randomStream(seed ^ salt) }, body, scale)
      const aPose = newAquaticPose()
      const look: FreshwaterLook = { pace: 0.7, submerged: 1, rest: 0, play: 0, curiosity: 0, turn: 0 }
      const guestScratch: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 }
      const animate: Pose = (t, curiosity, turn, _seconds, _depth, curPeople) => {
        let guest: CuriousUnderwaterGuest | undefined
        if (curPeople) {
          let best = 14
          for (let i = 0; i < curPeople.length; i++) {
            const p = curPeople[i]
            if (p.y > lakeWaterY - 0.35) continue
            if ((calm.get(p.id)?.speed ?? 0) > 3.8) continue
            const d = Math.hypot(p.x - otterHome.x, p.z - otterHome.z)
            if (d < best) { best = d; guestScratch.x = p.x; guestScratch.y = p.y; guestScratch.z = p.z; guest = guestScratch }
          }
        }
        evaluateRiverOtterPose(otterHome, otterLog, land, surface, shown, phaseOffset, scale, guest, aPose)
        root.position.set(aPose.x, aPose.y, aPose.z)
        root.rotation.y = aPose.yaw
        body.rotation.z = aPose.pitch
        body.rotation.x = aPose.roll
        look.pace = aPose.pace
        look.submerged = aPose.submerged
        look.rest = aPose.rest
        look.play = aPose.play
        look.curiosity = Math.max(curiosity, guest ? 0.85 : 0)
        look.turn = turn
        drive(t, look)
        return aPose.submerged
      }
      actors.push({
        root, animate, phase: phaseOffset, range: mobile ? 46 : 82, swimmer: false, radius: 12,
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
      const root = joint(group, name, glide.x, -0.8, glide.z)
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
        shieldState: createCreatureShieldState(),
        shieldRadius: 0.24 * scale, shieldRx: 0.26 * scale, shieldRy: 0.14 * scale, shieldRz: 0.20 * scale, shieldOffsetX: 0, shieldOffsetY: 0.05,
      })
    }
  }
  // Common diving loon: serene open-water Alpine icon with checkered plumage, surface peering,
  // and smooth head-first deep dives across the lake floor.
  if (freshwater.loonHome) {
    const loonHome = freshwater.loonHome
    const root = joint(group, 'Common loon', loonHome.x, 0, loonHome.z)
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
      shieldState: createCreatureShieldState(),
      shieldRadius: 0.42, shieldRx: 0.48, shieldRy: 0.26, shieldRz: 0.24, shieldOffsetX: 0, shieldOffsetY: 0.10,
    })
  }
  batch.build(group,palette.fur,palette.polished,!mobile)
  // The animals' pipelines are built under the loading cover, not when one walks into view.
  const warmUp = { precompileMeshes: () => batch.warmMeshes(camera), precompileQualityMeshes: () => batch.warmMeshes(camera), dispose() {} }
  const warming = typeof game.add === 'function'
  if (warming) game.add(warmUp,'Wildlife warm-up')
  markStaticCurveTree(group)
  const previous = camera.position.clone()
  let last = 0, animSeconds = 0
  // How fast each vehicle is going and how long it has been unhurried, by id. Any vehicle
  // passing close and fast is made room for; only a person can be a patient visitor.
  const calm = new Map<number, { x: number; z: number; ax: number; az: number; since: number; speed: number }>()
  const self: WorldPerson = { id: 0, x: 0, y: 0, z: 0 }
  const alone = [self]
  const standing = { x: 0, z: 0, hx: 1, hz: 0 }
  const shieldActor: ShieldActor = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false }
  const bounceOut = createShieldBounce()
  // Shared per-vehicle bounce cooldown across every animal so two adjacent creatures (such as
  // a doe and fawn walking side by side) can never ping-pong a vehicle on consecutive frames.
  const shieldVehicleCooldowns = new Map<number, number>()
  const fallbackSpeed = (id: number) => calm.get(id)?.speed ?? 0
  const hideShield = (s: Shielded) => {
    if (s.shieldVisual) s.shieldVisual.mesh.visible = false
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
  const syncShield = (
    target: Shielded, x: number, y: number, z: number, yaw: number, naturalEscape: boolean,
    dt: number, seconds: number, vehicles: readonly WorldPerson[], cheap: boolean,
  ) => {
    if (!(faunaShield.value > 0)) { hideShield(target); return }
    placeShieldActor(target, x, y, z, yaw, naturalEscape)
    if (stepCreatureShield(target.shieldState, shieldActor, vehicles, seconds, faunaShieldBounce.value, bounceOut, fallbackSpeed, shieldVehicleCooldowns)) {
      deflectVehicle(bounceOut.vehicleId, bounceOut.vx, bounceOut.vy, bounceOut.vz, bounceOut.wx, bounceOut.wy, bounceOut.wz)
    }
    if (target.shieldState.pulseSeq > 0 && (seconds < target.shieldState.activeUntil + 1.0 || target.shieldVisual?.mesh.visible)) {
      const visual = target.shieldVisual ??= new CreatureShieldVisual(scene)
      visual.update(dt, seconds, target.shieldState, shieldActor.x, shieldActor.y, shieldActor.z,
        target.shieldRx, target.shieldRy, target.shieldRz, yaw, cheap)
    }
  }
  // The swimming beaver uses its natural defensive state (a calm dive) when shots land nearby
  // (owner, 17 December 2026: "If I shoot a beaver with a laser, it should simply dive and
  // disappear. Not afraid of me, just disappointed."). Vulnerable land animals stay completely
  // calm inside an automatic temporary planetary Zorb force field that absorbs the shot.
  const SHOT_GONE = 18, SHOT_NEAR = 3
  const unhear = onDisturbance((x,y,z,radius,_source,kind) => {
    if (kind !== DISTURBANCE_LASER) return
    for (const actor of actors) {
      if (!actor.swimmer || !actor.root.visible) continue
      const p = actor.root.position
      if ((x-p.x)**2+(z-p.z)**2 < (SHOT_NEAR+radius)**2) actor.shotUntil = last+SHOT_GONE
    }
    if (!(faunaShield.value > 0)) return
    for (const deer of herd) {
      if (!deer.root.visible) continue
      placeShieldActor(deer, deer.pose.x, deer.pose.y, deer.pose.z, deer.pose.yaw, false)
      absorbCreatureShieldLaser(deer.shieldState, shieldActor, x, y, z, radius, last)
    }
    for (const animal of small) {
      if (!animal.root.visible) continue
      placeShieldActor(animal, animal.pose.x, animal.pose.y, animal.pose.z, animal.pose.yaw, false)
      absorbCreatureShieldLaser(animal.shieldState, shieldActor, x, y, z, radius, last)
    }
  })
  // Intercept live in-flight laser bolts passing directly through a protected animal's tight shell,
  // lighting up the exact entry spot facing the shooter even when the bolt doesn't hit nearby ground.
  let shotDt = 1 / 60, shotNow = 0
  const scanActiveShot = (x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
    for (const deer of herd) {
      if (!deer.root.visible) continue
      placeShieldActor(deer, deer.pose.x, deer.pose.y, deer.pose.z, deer.pose.yaw, false)
      absorbCreatureShieldShot(deer.shieldState, shieldActor, x, y, z, vx, vy, vz, shotDt, shotNow)
    }
    for (const animal of small) {
      if (!animal.root.visible) continue
      placeShieldActor(animal, animal.pose.x, animal.pose.y, animal.pose.z, animal.pose.yaw, false)
      absorbCreatureShieldShot(animal.shieldState, shieldActor, x, y, z, vx, vy, vz, shotDt, shotNow)
    }
  }
  function update(seconds: number) {
    const dt = seconds-last
    last = seconds
    // Freeze wildlife completely while the game is paused or capturing an Ultra Shot
    // (game.isPaused or dt <= 0), never snapping back to live wall-clock dayNow() during
    // paused redraws while still updating LOD/visibility and batch.sync() (#796).
    const paused = Number.isFinite(shown) && (Boolean(game.isPaused) || !(dt > 0))
    const stepDt = paused ? 0 : dt
    if (!paused) animSeconds = seconds
    const eye = camera.position
    const gentle = stepDt>0 && stepDt<.6 && eye.distanceToSquared(previous)<(1.4*stepDt)**2
    previous.copy(eye)
    // Every animal lives within a few tens of metres of the inlet mouth, the frame's origin.
    group.visible = (eye.x-frame.origin.x)**2+eye.y**2+(eye.z-frame.origin.z)**2 < 150*150
    // The quality level scales how far off animals are drawn; at zero none are.
    const reach = faunaRange.value
    if (!(reach > 0)) group.visible = false
    if (!group.visible) {
      for (const actor of actors) { actor.quietSince = undefined; hideShield(actor) }
      for (const deer of herd) hideShield(deer)
      for (const animal of small) hideShield(animal)
      return
    }
    const close = faunaDetail.value >= 1
    if (!paused) {
      const room = dayNow()
      if (!(Math.abs(room-shown) < 6) || !(stepDt > 0 && stepDt < .6)) shown = room
      else shown += stepDt*(1+Math.max(-.5,Math.min(.5,(room-shown-stepDt)*.5)))
    }
    // Offline, in the lab and in tests there is nobody but the camera.
    let people = worldPeople()
    if (!people.length) { self.x = eye.x; self.y = eye.y; self.z = eye.z; people = alone }
    let vehicles = worldVehicles()
    if (!vehicles.length) vehicles = people
    if (!paused) {
      for (const person of vehicles) {
        const was = calm.get(person.id)
        if (!was) { calm.set(person.id,{x:person.x,z:person.z,ax:person.x,az:person.z,since:animSeconds,speed:0}); continue }
        // Speed is averaged over a quarter second: physics steps make single frames lumpy.
        if (stepDt > 0 && stepDt < .6) was.speed += (Math.hypot(person.x-was.x,person.z-was.z)/stepDt-was.speed)*Math.min(1,stepDt*4)
        was.x = person.x; was.z = person.z
        // Settled means staying within a metre of where it stopped; a parked vehicle rocking
        // on its springs is still settled.
        if (Math.hypot(person.x-was.ax,person.z-was.az) > 1) { was.ax = person.x; was.az = person.z; was.since = animSeconds }
      }
    }
    // In a room, a trip is the room's word (world/creatures/events.ts): this client proposes one
    // only for the person or bots it speaks for, and every client plays the record that comes back.
    const agreeing = creatureRoom()
    if (!paused && stepDt > 0 && faunaShield.value > 0) {
      shotDt = stepDt; shotNow = animSeconds
      forEachActiveShot(scanActiveShot)
    }
    for (const deer of herd) {
      const { member, root, pose, phase } = deer
      const index = herd.indexOf(deer)
      creaturePose(plan,0,index,shown,land,pose)
      followCreatureTrip(plan,CREATURE_PLANS.sierraDeer,0,index,shown,deer)
      // The fawn is the curious one: it walks over to a person who has waited quietly nearby,
      // looks, and comes back to its place before the family moves on.
      let visiting = -1
      if (deer.trip) {
        visiting = visitPose(plan.groups[0],deer.trip,shown,land,pose)
        if (!paused && shown >= deer.trip.end) { deer.tripEnd = deer.trip.end; deer.trip = undefined }
      } else if (!paused && index === 1 && !pose.moving && pose.since > 2 && shown > (deer.settled ?? 0)) {
        const spare = creatureStanding(plan,0,index,shown,standing)-3
        let guest: WorldPerson | undefined, best = VISIT_FAR
        if (spare > 9) for (const person of people) {
          const d = Math.hypot(person.x-standing.x,person.z-standing.z)
          if (agreeing && !agreeing.speaksFor(person.id)) continue
          if (d > VISIT_NEAR && d < best && animSeconds-(calm.get(person.id)?.since ?? animSeconds) > 3) { best = d; guest = person }
        }
        if (guest) {
          // Planning searches the ground, so it is not repeated every frame: one visit per stop,
          // and a few seconds before trying again when the ground would not allow one. In a room
          // the visit is proposed instead, and plays only once the room's record comes back.
          let planned: boolean
          if (agreeing) planned = Boolean(proposeCreatureTrip(plan,CREATURE_PLANS.sierraDeer,0,index,CREATURE_VISIT,shown,guest.x,guest.z,guest.id))
          else {
            deer.trip = planVisit(plan.groups[0],index,standing,Math.ceil(shown*2)/2,guest.x,guest.z,spare)
            deer.visitor = guest.id
            planned = Boolean(deer.trip)
          }
          deer.settled = planned ? shown+spare : shown+4
        }
      }
      // Any deer makes room for a vehicle passing close and fast, at a walk, and takes no
      // further notice of it.
      if (!paused && !deer.trip && !pose.moving && shown > (deer.aside ?? 0)) for (const person of vehicles) {
        if ((calm.get(person.id)?.speed ?? 0) < ASIDE_SPEED || Math.hypot(person.x-pose.x,person.z-pose.z) > ASIDE_NEAR) continue
        if (agreeing && !agreeing.speaksFor(person.id)) continue
        deer.aside = shown+6
        const spare = creatureStanding(plan,0,index,shown,standing)-3
        if (spare > 5) {
          // Played here even if the room refuses it, so the animal still makes room for this vehicle.
          if (agreeing) deer.pending = proposeCreatureTrip(plan,CREATURE_PLANS.sierraDeer,0,index,CREATURE_ASIDE,shown,person.x,person.z,person.id)
          else deer.trip = planStepAside(plan.groups[0],index,standing,Math.ceil(shown*2)/2,person.x,person.z,spare)
        }
        deer.visitor = undefined
        break
      }
      const distance = (eye.x-pose.x)**2+(eye.y-pose.y)**2+(eye.z-pose.z)**2
      root.visible = distance < (deerRange*reach)**2
      // Far enough off, the plain version of the animal is indistinguishable and far cheaper.
      root.userData.level = distance > (deerMid*reach)**2 ? 2 : distance > (deerNear*reach)**2 ? 1 : 0
      if (!root.visible) {
        deer.quietSince = undefined
        for (const patch of deer.hooves) patch.visible = false
        hideShield(deer)
        continue
      }
      syncShield(deer,pose.x,pose.y,pose.z,pose.yaw,false,stepDt,animSeconds,vehicles,mobile || distance > 55*55)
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
      let curiosity = pose.moving ? 0 : attention(deer,animSeconds,gentle,distance,13,phase)
      if (pose.moving) deer.quietSince = undefined
      let lookX = eye.x, lookZ = eye.z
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
            const sp = calm.get(person.id)?.speed ?? 0
            if (sp > 2.8) continue
            const d = Math.hypot(person.x - pose.x, person.z - pose.z)
            if (d > 2.8 && d < bestSlow) { bestSlow = d; slowGuest = person }
          }
          if (slowGuest) {
            lookX = slowGuest.x; lookZ = slowGuest.z
            const warmth = THREE.MathUtils.smoothstep(15 - bestSlow, 0, 10) * .55
            curiosity = Math.max(curiosity, warmth)
          }
        }
      }
      const direction = Math.atan2(pose.z-lookZ,lookX-pose.x)-pose.yaw
      const toward = THREE.MathUtils.clamp(Math.atan2(Math.sin(direction),Math.cos(direction)),-.64,.64)
      const scan = .55*Math.sin(shown*.37+phase)
      const cruise = member.spec.species.walk.speed*member.spec.scale
      deer.animate(shown%3600+phase,{
        feed: Math.max(pose.graze,pose.drink), alert: Math.max(.75*pose.look,curiosity),
        turn: curiosity > .02 ? toward : scan, rest: pose.rest,
        pace: Math.min(1,pose.speed/cruise), stride: pose.stride, play,
      })
    }
    for (const animal of small) {
      const { member, root, pose, phase, range } = animal
      // A whole group stays inside its home range: skip the pose for one far out of sight.
      const home = smallSpecs[animal.group].home
      if ((eye.x-home.x)**2+(eye.z-home.z)**2 > (range+home.radius)**2) {
        root.visible = false
        animal.quietSince = undefined
        hideShield(animal)
        continue
      }
      creaturePose(smallPlan,animal.group,animal.index,shown,land,pose)
      // Curious cottontails (group 0) and chipmunk (group 1) hop or scurry closer to a quiet,
      // patient player to sit up and inspect them, then return cleanly to their shared round.
      let smallVisiting = -1
      if (animal.trip) {
        smallVisiting = visitPose(smallPlan.groups[animal.group], animal.trip, shown, land, pose)
        if (!paused && shown >= animal.trip.end) animal.trip = undefined
      } else if (!paused && (animal.group === 0 || animal.group === 1) && !pose.moving && pose.since > (animal.group === 1 ? .5 : 1.8) && shown > (animal.settled ?? 0)) {
        const groupBusy = small.some(other => other.group === animal.group && other.trip)
        const minSpare = animal.group === 0 ? 7.5 : 3.2
        const margin = animal.group === 0 ? 2.2 : .5
        const spare = groupBusy ? 0 : creatureStanding(smallPlan, animal.group, animal.index, shown, standing) - margin
        if (spare > minSpare) {
          const near = animal.group === 0 ? 2.6 : 1.8, far = animal.group === 0 ? 9.5 : 7.5
          let guest: WorldPerson | undefined, best = far
          for (const person of people) {
            const info = calm.get(person.id)
            if ((info?.speed ?? 0) > 1.5 || animSeconds - (info?.since ?? animSeconds) < 2.0) continue
            const d = Math.hypot(person.x - standing.x, person.z - standing.z)
            if (d > near && d < best) { best = d; guest = person }
          }
          if (guest) {
            animal.trip = planVisit(
              smallPlan.groups[animal.group], animal.index, standing, Math.ceil(shown * 2) / 2,
              guest.x, guest.z, spare,
              animal.group === 0
                ? { near: 2.6, far: 9.5, keeps: 2.2, maxWalk: 2.6, rest: 6.5, least: 2.2 }
                : { near: 1.8, far: 7.5, keeps: 1.4, maxWalk: .9, rest: 2.2, least: .8 },
            )
            animal.settled = animal.trip ? shown + spare : shown + 3
            animal.visitor = guest.id
          }
        }
      }
      const distance = (eye.x-pose.x)**2+(eye.y-pose.y)**2+(eye.z-pose.z)**2
      root.visible = distance < (range*reach)**2
      root.userData.level = distance > (smallMid*reach)**2 ? 2 : distance > (smallNear*reach)**2 ? 1 : 0
      if (!root.visible) { animal.quietSince = undefined; hideShield(animal); continue }
      syncShield(animal,pose.x,pose.y,pose.z,pose.yaw,false,stepDt,animSeconds,vehicles,mobile || distance > 40*40)
      // Like the deer, a small animal looks up at a quiet visitor or slow explorer while standing.
      let curiosity = pose.moving ? 0 : attention(animal,animSeconds,gentle,distance,8,phase)
      if (pose.moving) animal.quietSince = undefined
      let lookX = eye.x, lookZ = eye.z
      let play = 0
      if (smallVisiting >= 0 && animal.trip) {
        const guest = people.find(person => person.id === animal.visitor)
        if (guest) { lookX = guest.x; lookZ = guest.z }
        curiosity = smallVisiting
        play = visitPlay(animal.trip, shown)
      } else if (!pose.moving) {
        let slowGuest: WorldPerson | undefined, bestSlow = 10
        for (const person of people) {
          if ((calm.get(person.id)?.speed ?? 0) > 2.8) continue
          const d = Math.hypot(person.x - pose.x, person.z - pose.z)
          if (d > 2.0 && d < bestSlow) { bestSlow = d; slowGuest = person }
        }
        if (slowGuest) {
          lookX = slowGuest.x; lookZ = slowGuest.z
          curiosity = Math.max(curiosity, THREE.MathUtils.smoothstep(10 - bestSlow, 0, 7) * .65)
        }
      }
      const direction = Math.atan2(pose.z-lookZ,lookX-pose.x)-pose.yaw
      const toward = THREE.MathUtils.clamp(Math.atan2(Math.sin(direction),Math.cos(direction)),-.64,.64)
      const cruise = member.spec.species.walk.speed*member.spec.scale
      const look: SmallLook = {
        feed: Math.max(pose.graze,pose.drink),
        alert: Math.max(.75*pose.look,curiosity,animal.lookout ? lookout(shown,member.seed,pose.since,pose.until) : 0),
        turn: curiosity > .02 ? toward : .5*Math.sin(shown*.43+phase), rest: pose.rest,
        pace: Math.min(1,pose.speed/cruise), stride: pose.stride, play,
      }
      animal.posture(pose,member,look)
      applyCreaturePose(animal.rig,member,pose)
      animal.shade.visible = root.userData.level < 2
      animal.shade.rotation.set(pose.roll,0,pose.pitch)
      animal.animate(shown%3600+phase,look)
    }
    for (const actor of actors) {
      const { root, radius, range, phase, animate } = actor
      const distance = eye.distanceToSquared(root.position)
      root.visible = distance < (range*reach)**2
      root.userData.level = distance > 4*(smallMid*reach)**2 ? 2 : distance > 4*(smallNear*reach)**2 ? 1 : 0
      if (!root.visible) {
        actor.quietSince = undefined
        if (!actor.swimmer) continue
      }
      // Stay a respectful distance. Passing at speed or closing right in
      // earns no attention. Each visit ends in a long stretch of ordinary life.
      const crowded = distance < 2.5*2.5
      const curiosity = attention(actor,animSeconds,gentle,distance,radius,phase)
      let depth = 0
      if (actor.swimmer) {
        if (!paused) {
          if (crowded) {
            actor.crowdedSince ??= animSeconds
            if (animSeconds-actor.crowdedSince > .75) actor.dive ??= animSeconds
          } else actor.crowdedSince = undefined
          // A shot landed beside it: it goes under as calmly as it does when crowded, and stays
          // under while the shots keep coming.
          if (actor.shotUntil != null) {
            if (animSeconds < actor.shotUntil) actor.dive ??= animSeconds
            else actor.shotUntil = undefined
          }
          if (actor.dive != null) {
            if (distance < radius*radius && actor.shotUntil == null) actor.resume = undefined
            else if (actor.shotUntil != null) actor.resume = undefined
            else actor.resume ??= Math.max(actor.dive+12,animSeconds+3)
          }
        }
        if (actor.dive != null) {
          // Not afraid, just disappointed: it sinks out of sight over a few calm seconds and
          // surfaces as slowly wherever its round has carried it.
          depth = THREE.MathUtils.smoothstep(animSeconds-actor.dive,0,3.5)
          if (actor.resume != null) {
            depth *= 1-THREE.MathUtils.smoothstep(animSeconds-actor.resume,0,4)
            if (!paused && animSeconds>=actor.resume+4) actor.resume = actor.dive = undefined
          }
        }
      }
      const direction = Math.atan2(root.position.z-eye.z,eye.x-root.position.x)-root.rotation.y
      const turn = THREE.MathUtils.clamp(Math.atan2(Math.sin(direction),Math.cos(direction)),-.64,.64)
      const submerged = animate(animSeconds+phase,curiosity,turn,animSeconds,depth,people) ?? depth
      // Aquatic animals use diving/underwater agility as their natural defensive state; once
      // submerged (>= 0.65) they stay clear without a force field, while a fast vehicle
      // contacting them on the surface or a basking log still gets bounced off a tight shield.
      if (root.visible) syncShield(actor,root.position.x,root.position.y,root.position.z,root.rotation.y,submerged >= .65,stepDt,animSeconds,vehicles,mobile || distance > 45*45)
      else hideShield(actor)
    }
    batch.sync()
  }
  function dispose() {
    group.removeFromParent()
    if (warming) game.remove(warmUp)
    batch.dispose()
    unhear()
    for (const r of ripples) unregisterAcrossWater(r)
    for (const deer of herd) {
      unregisterAcrossWater(deer.shade)
      for (const patch of deer.hooves) unregisterAcrossWater(patch)
      deer.shieldVisual?.dispose()
    }
    for (const animal of small) {
      unregisterAcrossWater(animal.shade)
      animal.shieldVisual?.dispose()
    }
    for (const actor of actors) actor.shieldVisual?.dispose()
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
  // Fit each land and freshwater animal's protective Zorb ellipsoid to its full posed
  // near-detail silhouette (including buck antlers, raised heads, turned necks, sitting-up
  // ears, tails, fins, and hooves) plus a comfortable visible margin (#797).
  const applyFittedShield = (target: Shielded, root: THREE.Object3D, poses?: readonly (() => void)[]) => {
    const fitted = batch.fitEllipsoid(root, poses)
    if (!fitted) return
    target.shieldOffsetX = fitted.offsetX
    target.shieldOffsetY = fitted.offsetY
    target.shieldRx = fitted.rx
    target.shieldRy = fitted.ry
    target.shieldRz = fitted.rz
    target.shieldRadius = fitted.radius
    root.userData.shieldBounds = fitted
  }
  const flatGround: Ground = () => 0
  shown = 0
  for (let i = 0; i < herd.length; i++) {
    const deer = herd[i]
    creaturePose(plan, 0, i, 0, flatGround, deer.pose)
    applyCreaturePose(deer.rig, deer.member, deer.pose)
    applyFittedShield(deer, deer.root, [
      () => deer.animate(0, { feed: 0, alert: 1, turn: 0, rest: 0, pace: 0, stride: 0, play: 0 }),
      () => deer.animate(0, { feed: 0, alert: 1, turn: .64, rest: 0, pace: 0, stride: 0, play: 0 }),
      () => deer.animate(0, { feed: 0, alert: 1, turn: -.64, rest: 0, pace: 0, stride: 0, play: 0 }),
      () => deer.animate(0, { feed: 1, alert: 0, turn: 0, rest: 0, pace: 0, stride: 0, play: 0 }),
    ])
  }
  for (const animal of small) {
    const poseFor = (look: SmallLook) => {
      creaturePose(smallPlan, animal.group, animal.index, 0, flatGround, animal.pose)
      animal.posture(animal.pose, animal.member, look)
      applyCreaturePose(animal.rig, animal.member, animal.pose)
      animal.animate(0, look)
    }
    applyFittedShield(animal, animal.root, [
      () => poseFor({ feed: 0, alert: 1, turn: 0, rest: 0, pace: 0, stride: 0, play: 0 }),
      () => poseFor({ feed: 0, alert: 1, turn: .64, rest: 0, pace: 0, stride: 0, play: 0 }),
      () => poseFor({ feed: 0, alert: 1, turn: -.64, rest: 0, pace: 0, stride: 0, play: 0 }),
      () => poseFor({ feed: 1, alert: 0, turn: 0, rest: 0, pace: 0, stride: 0, play: 0 }),
      () => poseFor({ feed: 0, alert: 0, turn: 0, rest: 0, pace: 1, stride: .25, play: 0 }),
    ])
  }
  for (const actor of actors) {
    const samples: Array<() => void> = []
    for (let i = 0; i < 8; i++) {
      const t = i * 6
      const turn = i % 3 === 1 ? .64 : i % 3 === 2 ? -.64 : 0
      const cur = i === 0 ? 1 : 0
      samples.push(() => { shown = t; actor.animate(t, cur, turn, t, 0) })
    }
    applyFittedShield(actor, actor.root, samples)
  }
  shown = Number.NaN
  update(0)
  return { update, dispose, creatures: plan, smallCreatures: smallPlan, freshwater }
}

/** Alpine valley deer herd & lakeside residents recipe for `createWorldFauna`. */
export const ALPINE_FAUNA_RECIPE: WorldFaunaRecipe = {
  id: 'alpine-valley-fauna',
  matches: (data) => hasAlpineFaunaHabitat(data),
  create(ctx) {
    return createAlpineFauna(
      ctx.game,
      (x, z) => ctx.sampler.heightAt(x, z),
      ctx.liquidHeightAt,
      hasGlacialBasin(ctx.data),
      ctx.clear,
      sierraBasinFrame(ctx.data),
      worldFaunaCover(ctx.sampler),
      ctx.lakeHabitat,
    )
  },
}

/** Registered biome fauna recipes; future planets register their own species sets here. */
export const DEFAULT_FAUNA_RECIPES: readonly WorldFaunaRecipe[] = [ALPINE_FAUNA_RECIPE]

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
