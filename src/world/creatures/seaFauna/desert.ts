/**
 * The Desert sea's residents (issue #863): a sand grazer and her calf, sand rays, silver schools.
 *
 * - The sand grazer is this world's own animal: a broad, slow, dune-coloured grazer with a
 *   paddle tail and a short trunk of a lip. She and her calf travel between feeding grounds,
 *   settle nose down on the bed to graze, the lip working, and come up together for one slow
 *   breath. The calf keeps at her flipper and, being a calf, rolls over now and then.
 * - A sand ray lies in open sand with a dusting over its back. It lifts off, glides a slow
 *   round with a wave running along its wing edges, settles and shimmies itself back under.
 *   Crowded, it lifts off early and glides its round; it never bolts.
 * - Silver schools: a dense ball high in the water that turns as one and opens round a hull.
 *
 * Real behaviour used: sirenian cow and calf pairs with the calf at the mother's flipper;
 * rays burying themselves by fanning their wings; the turn that crosses a school faster than
 * its fish swim (the swim core's turn wave).
 */
import * as THREE from 'three/webgpu'
import type { TerrainData } from '../../terrain/generate'
import type { WildlifeVisitor } from '../../wildlifeRegistry'
import { crowding } from '../swim/behave'
import type { Dweller, DwellerPlan, PodMember, SchoolPlan, SwimSea } from '../swim/plan'
import { dwellerPose, newSwimPose, podPose, type SwimPose } from '../swim/pose'
import {
  SILVER_FISH_LENGTH, sandGrazerJoints, sandGrazerSkin, sandRayJoints, sandRaySkin, silverFishGeometry,
  type SandGrazerJoints, type SandRayJoints,
} from './models'
import { swimWhereabouts } from '../meet'
import { fromEye2, levelAt, mountSeaFamily, nearX, nearZ, newShielded, type SeaCast, type SeaFamilyContext, type SeaFamilyHandle, type SeaFrame, type SeaStage, type Shielded } from './family'
import { placeRoot } from './rigs'
import { ReefSchools, createReefFishMaterial, type ReefFishModel } from './schools'
import { CALF_SCALE, SAND_RAYS, isDesertSea, planDesertSea, type DesertSeaPlan } from './worlds'

const TAU = Math.PI * 2
const smooth = (u: number): number => { const c = u < 0 ? 0 : u > 1 ? 1 : u; return c * c * (3 - 2 * c) }

/** Distances (metres, before fauna.range) each is drawn near, middle, and at all. */
const GRAZER_NEAR = 16, GRAZER_MID = 50, GRAZER_FAR = 240
const RAY_NEAR = 8, RAY_MID = 26, RAY_FAR = 120
/** The grazer's half length, and the force field's fit round the mother. */
const GRAZER_HALF = 1.3
const GRAZER_FIELD = { radius: 0.9, rx: 1.45, ry: 0.5, rz: 0.5 } as const
/** How far off the bed a ray glides, and how deep it lies when buried (a share of its thickness). */
export const RAY_HOVER = 0.55
/**
 * How far below the sand a buried ray's middle lies, metres at scale 1. Its back is 0.074 thick
 * there and its eyes stand at 0.071: at this depth the sand closes over the disc and the wings
 * and leaves the eyes and the spiracles behind them showing, which is how a ray hides.
 */
export const RAY_BURIED = 0.07
/** Half the span over which a lying ray reads the slope of the bed, metres at scale 1. */
const RAY_LIE_SPAN = 0.35
/** People or hulls inside the first distance make a ray lift off; outside the second it lies still. */
const RAY_NEAR_COMPANY = 3, RAY_FAR_COMPANY = 7

interface Grazer extends Shielded {
  root: THREE.Group
  joints: SandGrazerJoints
  pose: SwimPose
  x: number
  z: number
}

interface Ray {
  root: THREE.Group
  joints: SandRayJoints
  pose: SwimPose
  /** 0 to 1: lifted off because of company, eased on this client. */
  up: number
  x: number
  z: number
}

/** A part of a family that the Desert and the Badlands both have. */
export interface SeaTroupe<P> {
  update(frame: SeaFrame, plan: P, sea: SwimSea): void
  hide(): void
  visit(visit: WildlifeVisitor): void
  dispose(): void
}

/**
 * A sand grazer for one frame. The paddle tail strokes slowly up and down; grazing, the body
 * tips nose down with the tail a little raised and the lip works at the bed.
 */
export function poseGrazer(root: THREE.Object3D, j: SandGrazerJoints, pose: SwimPose, member: PodMember, t: number, x: number, z: number, calf: boolean): void {
  const graze = pose.rest - pose.afloat
  // A calf at play rolls right over, slowly, once in a while and never while feeding or breathing.
  const slot = Math.floor(t / 37), into = (t - slot * 37) / 6
  const roll = calf && into < 1 && (slot + (member.seed & 3)) % 3 === 0 ? TAU * smooth(into) * (1 - graze) * (1 - pose.breath) : 0
  placeRoot(root, pose, x, z, pose.pitch * 0.7 * (1 - graze) - 0.28 * graze + 0.12 * pose.breath, pose.roll * 0.5 * (1 - graze) + roll)
  const effort = Math.min(1, 0.25 + pose.speed / 1.4) * (1 - 0.8 * graze)
  const w = TAU * (member.sway + member.beat * 0.32 * t)
  j.chest.rotation.z = effort * 0.05 * Math.sin(w)
  j.tail1.rotation.z = effort * 0.16 * Math.sin(w - 0.9) + 0.12 * graze
  j.tail2.rotation.z = effort * 0.24 * Math.sin(w - 1.8) + 0.1 * graze
  j.fluke.rotation.z = effort * 0.36 * Math.sin(w - 2.7)
  // Grazing: the head swings a little from side to side and the lip nibbles.
  const nibble = graze * Math.sin(t * 5.2 + member.sway * TAU)
  j.head.rotation.set(0, graze * 0.16 * Math.sin(t * 0.7 + member.sway * TAU), 0.14 * pose.breath - 0.1 * graze - effort * 0.04 * Math.sin(w))
  j.lip.rotation.set(0, 0, -0.18 * graze + 0.14 * nibble)
  // Flippers: paddling gently under way, propped on the bed while grazing.
  const paddle = effort * 0.3 * Math.sin(w * 0.5)
  j.flipperL.rotation.set(-0.25 - paddle + 0.5 * graze, 0.25, 0)
  j.flipperR.rotation.set(0.25 + paddle - 0.5 * graze, -0.25, 0)
}

/**
 * A sand ray for one frame. `lift` is 0 buried and 1 gliding. A wave runs along each wing from
 * front to back; settling, the wings shimmy quickly as it works itself under the sand.
 */
export function poseRay(root: THREE.Object3D, j: SandRayJoints, pose: SwimPose, d: Dweller, t: number, x: number, z: number, lift: number, liePitch = 0, lieRoll = 0): void {
  // Buried, it lies along the slope of the bed (`liePitch`, `lieRoll`); gliding, it flies its own attitude.
  placeRoot(root, pose, x, z, pose.pitch * 0.6 * lift + liePitch * (1 - lift), pose.roll * 0.8 * lift + lieRoll * (1 - lift))
  root.scale.setScalar(d.scale)
  const w = t * (1.6 + 1.2 * Math.min(1, pose.speed / 0.7)) + (d.seed & 1023)
  // Half way down, it shimmies: a quick small flutter that dies away as it lies still.
  const shimmy = lift * (1 - lift) * 4 * Math.sin(t * 17)
  const inner = lift * 0.2 * Math.sin(w) + 0.08 * shimmy
  const outer = lift * 0.38 * Math.sin(w - 1.1) + 0.14 * shimmy - 0.06 * (1 - lift)
  // The left wing runs to -Z: its tip rises on a positive turn about X, the right on a negative.
  j.wingL1.rotation.x = inner; j.wingL2.rotation.x = outer
  j.wingR1.rotation.x = -inner; j.wingR2.rotation.x = -outer
  j.tail1.rotation.y = lift * 0.12 * Math.sin(w * 0.5)
  j.tail2.rotation.y = lift * 0.2 * Math.sin(w * 0.5 - 0.8)
}

/** Sand rays: sculpted before the batch is built, posed from a dweller plan. */
export function createSandRays(stage: SeaStage, count: number): SeaTroupe<DwellerPlan> {
  const rays: Ray[] = []
  for (let i = 0; i < count; i++) {
    const root = new THREE.Group()
    root.name = `Sand ray ${i}`
    root.visible = false
    stage.group.add(root)
    const joints = sandRayJoints(root, 1)
    sandRaySkin(stage.coat, joints)
    rays.push({ root, joints, pose: newSwimPose(), up: 0, x: 0, z: 0 })
  }
  return {
    hide(): void { for (const r of rays) r.root.visible = false },
    update(frame: SeaFrame, plan: DwellerPlan, sea: SwimSea): void {
      const reach = frame.view.reach
      for (let i = 0; i < rays.length; i++) {
        const r = rays[i], d = plan.dwellers[i]
        if (!d) { r.root.visible = false; continue }
        const pose = dwellerPose(d, sea, RAY_HOVER, frame.t, r.pose)
        r.x = nearX(frame, pose.x); r.z = nearZ(frame, pose.z)
        // Placed even when out of range, so anything that follows it can find it.
        r.root.position.set(r.x, pose.y, r.z); r.root.rotation.y = pose.yaw
        const d2 = fromEye2(frame, r.x, pose.y, r.z)
        r.root.visible = d2 < (RAY_FAR * reach) ** 2
        if (!r.root.visible) { r.up = 0; continue }
        r.root.userData.level = levelAt(frame, d2, RAY_NEAR, RAY_MID)
        if (frame.dt > 0) {
          const want = Math.max(crowding(pose.x, pose.z, sea.size, frame.people, RAY_NEAR_COMPANY, RAY_FAR_COMPANY), crowding(pose.x, pose.z, sea.size, frame.vehicles, RAY_NEAR_COMPANY, RAY_FAR_COMPANY))
          r.up += (want - r.up) * (1 - Math.exp(-frame.dt / 1.8))
        }
        // With company at its hollow it rises a little and hangs there until it has room.
        const lift = Math.max(pose.away, smooth(r.up))
        const depth = sea.oceanDepthAt(pose.x, pose.z)
        // Lying still it is under a skin of sand, not on top of it (desert frame 07, e2fe67d50).
        if (depth > 0) pose.y = Math.min(sea.sea - 0.2, sea.sea - depth + RAY_HOVER * lift - RAY_BURIED * d.scale * (1 - lift))
        // The slope of the sand under it, fore and aft and side to side, so no edge of the disc stands proud.
        let liePitch = 0, lieRoll = 0
        if (lift < 1 && depth > 0) {
          const span = RAY_LIE_SPAN * d.scale
          const fx = Math.cos(pose.yaw), fz = -Math.sin(pose.yaw)
          const fore = sea.oceanDepthAt(pose.x + fx * span, pose.z + fz * span), aft = sea.oceanDepthAt(pose.x - fx * span, pose.z - fz * span)
          // The right side is +Z in the animal's frame: (-fz, fx) in the world's.
          const right = sea.oceanDepthAt(pose.x - fz * span, pose.z + fx * span), left = sea.oceanDepthAt(pose.x + fz * span, pose.z - fx * span)
          if (fore > 0 && aft > 0 && right > 0 && left > 0) {
            // Shallower water ahead is higher ground ahead: nose up. Deeper to the right: right side down.
            liePitch = Math.atan2(aft - fore, 2 * span)
            lieRoll = Math.atan2(right - left, 2 * span)
          }
        }
        poseRay(r.root, r.joints, pose, d, frame.t, r.x, r.z, lift, liePitch, lieRoll)
      }
    },
    visit(visit): void {
      for (const r of rays) if (r.root.visible) visit(r.x, r.pose.y, r.z, 0.45, 2.4, 'sand-rays', 'a sand ray', true)
    },
    dispose(): void {},
  }
}

/** Silver schools: one instanced draw a level on the schools' shared material. */
export function createSilverSchools(stage: SeaStage, plan: SchoolPlan): SeaTroupe<SchoolPlan> & { meshes(): Iterable<THREE.Mesh> } {
  const material = createReefFishMaterial(stage.mobile)
  const model: ReefFishModel = {
    levels: [silverFishGeometry(0), silverFishGeometry(1), silverFishGeometry(2)],
    length: SILVER_FISH_LENGTH,
  }
  let schools = new ReefSchools(stage.group, [plan], [model], material, ['Silver school'])
  let of = plan
  return {
    hide(): void { schools.update(0, { x: 0, y: 0, z: 0, size: stage.data.size, reach: 0 }, []) },
    update(frame: SeaFrame, p: SchoolPlan): void {
      if (p !== of) {
        // A new sea: the schools' numbers may differ, so their draws are rebuilt (the material is kept).
        schools.dispose()
        schools = new ReefSchools(stage.group, [p], [model], material, ['Silver school'])
        of = p
      }
      schools.update(frame.t, frame.view, frame.bodies)
    },
    visit(): void {},
    meshes: () => schools.meshes,
    dispose(): void {
      schools.dispose()
      for (const g of model.levels) g.dispose()
      material.dispose()
    },
  }
}

function build(stage: SeaStage, plan: DesertSeaPlan): SeaCast<DesertSeaPlan> {
  const { group, coat, fields } = stage
  const grazers: Grazer[] = []
  for (let m = 0; m < 2; m++) {
    const root = new THREE.Group()
    root.name = m ? 'Sand grazer calf' : 'Sand grazer'
    root.visible = false
    group.add(root)
    const joints = sandGrazerJoints(root, m ? CALF_SCALE : 1)
    sandGrazerSkin(coat, joints)
    grazers.push({ root, joints, pose: newSwimPose(), x: 0, z: 0, ...newShielded() })
  }
  const rays = createSandRays(stage, SAND_RAYS.count)
  const silver = createSilverSchools(stage, plan.silver)

  return {
    whereabouts(animal, t, p) {
      if (animal === 'sand-grazer' && p.grazers.members[0]) return swimWhereabouts(podPose(p.grazers, p.sea, 0, t, newSwimPose()))
      if (animal === 'sand-ray' && p.rays.dwellers[0]) return swimWhereabouts(dwellerPose(p.rays.dwellers[0], p.bed, RAY_HOVER, t, newSwimPose()))
      return undefined
    },
    hide(): void {
      for (const g of grazers) { g.root.visible = false; fields.release(g) }
      rays.hide(); silver.hide()
    },
    update(frame: SeaFrame, p: DesertSeaPlan): void {
      const sea = p.sea, reach = frame.view.reach
      for (let m = 0; m < grazers.length; m++) {
        const g = grazers[m], member = p.grazers.members[m]
        if (!member) { g.root.visible = false; fields.release(g); continue }
        const pose = podPose(p.grazers, sea, m, frame.t, g.pose)
        g.x = nearX(frame, pose.x); g.z = nearZ(frame, pose.z)
        g.root.position.set(g.x, pose.y, g.z); g.root.rotation.y = pose.yaw
        const d2 = fromEye2(frame, g.x, pose.y, g.z)
        g.root.visible = d2 < (GRAZER_FAR * reach) ** 2
        if (!g.root.visible) { fields.release(g); continue }
        g.root.userData.level = levelAt(frame, d2, GRAZER_NEAR, GRAZER_MID)
        // The mother carries the field; the calf at her flipper is inside its reach.
        if (m === 0) fields.sync(g, GRAZER_FIELD, g.x, pose.y, g.z, pose.yaw, frame, d2 > 55 * 55)
        poseGrazer(g.root, g.joints, pose, member, frame.t, g.x, g.z, m === 1)
      }
      rays.update(frame, p.rays, p.bed)
      silver.update(frame, p.silver, sea)
    },
    visit(visit): void {
      for (const g of grazers) if (g.root.visible) visit(g.x, g.pose.y, g.z, GRAZER_HALF * g.root.scale.x, 4.5, 'sand-grazers', 'a sand grazer and her calf', true)
      rays.visit(visit)
    },
    meshes: () => silver.meshes(),
    dispose(): void {
      for (const g of grazers) { g.field?.dispose(); g.field = undefined }
      rays.dispose(); silver.dispose()
    },
  }
}

export type DesertSeaHandle = SeaFamilyHandle<DesertSeaPlan>

export function createDesertSeaFauna(ctx: SeaFamilyContext): DesertSeaHandle {
  return mountSeaFamily(ctx, 'Desert sea fauna', planDesertSea, build)
}

/** The Desert sea's family, for the cast list (`creatures/cast.ts`). */
export const DESERT_SEA_FAMILY = {
  id: 'desert-sea',
  matches: (data: Pick<TerrainData, 'settings'>): boolean => isDesertSea(data),
  create: (ctx: SeaFamilyContext): DesertSeaHandle => createDesertSeaFauna(ctx),
} as const
