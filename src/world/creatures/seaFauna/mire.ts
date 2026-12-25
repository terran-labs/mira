/**
 * The Mire sea's residents (issue #863): mire walkers, mud hoppers and glowing fry.
 *
 * - A mire walker is a small soft animal with feathery gills. It walks the bed on four legs,
 *   opposite corners together, floats up now and then for a gulp of air, and drifts back down
 *   with its legs spread like a parachute.
 * - Mud hoppers sit in a hand's depth of water with only their eyes out, hop in short arcs
 *   from perch to perch, and after some landings hold the back fin up like a little flag, as
 *   one greets another. The flag follows the plan, never the player.
 * - Glowing fry hang in slow clouds low in the shallows. They give off a faint light of their
 *   own that comes up at dusk, each twinkling on its own beat, and open round a hull.
 *
 * Real behaviour used: axolotls rise to gulp air and sink back; mudskippers skip between
 * perches and raise the dorsal fin to one another.
 *
 * Everything here is opaque, the hoppers at the waterline included: each writes depth and
 * needs no place in the water's draw order.
 */
import * as THREE from 'three/webgpu'
import { hourWhere } from '../../sky/hourWhere'
import type { TerrainData } from '../../terrain/generate'
import type { Dweller, Hopper } from '../swim/plan'
import { dwellerPose, gulpAt, hopperPose, newSwimPose, nightShare, SURFACE_CLEAR, type SwimPose } from '../swim/pose'
import {
  fryGeometry, mireWalkerJoints, mireWalkerSkin, mudHopperJoints, mudHopperSkin,
  type MireWalkerJoints, type MudHopperJoints,
} from './models'
import { MEET_SMALL, swimWhereabouts } from '../meet'
import { fromEye2, levelAt, mountSeaFamily, nearX, nearZ, type SeaCast, type SeaFamilyContext, type SeaFamilyHandle, type SeaFrame, type SeaStage } from './family'
import { smooth } from '../worldFauna/sculpt'
import { placeRoot } from './rigs'
import { ReefSchools, createReefFishMaterial, type ReefFishModel } from './schools'
import { MIRE_WALKERS, MUD_HOPPERS, WALKER_GULP, isMireSea, planMireSea, type MireSeaPlan } from './worlds'

/** Distances (metres, before fauna.range) each is drawn near, middle, and at all. */
const WALKER_NEAR = 3.5, WALKER_MID = 11, WALKER_FAR = 55
const HOPPER_NEAR = 3, HOPPER_MID = 9, HOPPER_FAR = 45
const FRY_NEAR = 6, FRY_MID = 16, FRY_FAR = 50
/** A fry's length, and its glow by day and by night. */
const FRY_LENGTH = 0.03
const FRY_GLOW_DAY = 0.25, FRY_GLOW_NIGHT = 2.2
/** How far off the bed a walker carries itself. */
const WALKER_HOVER = 0.03

interface Walker { root: THREE.Group; joints: MireWalkerJoints; pose: SwimPose; x: number; z: number }
interface HopperBody { root: THREE.Group; joints: MudHopperJoints; pose: SwimPose; x: number; z: number }

/**
 * A mire walker for one frame. `rise` is 0 on the bed and 1 at the surface; `sinking` peaks
 * in the middle of the drift back down, when the legs are spread widest.
 */
export function poseWalker(root: THREE.Object3D, j: MireWalkerJoints, pose: SwimPose, d: Dweller, t: number, x: number, z: number, rise: number, sinking: number): void {
  // Nose up on the way to the surface, level and a little tail-heavy on the way down.
  const climbing = rise * (1 - rise) * 4 * (sinking > 0 ? 0 : 1)
  placeRoot(root, pose, x, z, 0.9 * climbing - 0.15 * sinking, 0.12 * sinking * Math.sin(t * 1.3 + (d.seed & 255)))
  root.scale.setScalar(d.scale)
  const walking = Math.min(1, pose.speed / 0.12) * (1 - Math.min(1, rise * 4))
  const w = t * 4.2 + (d.seed & 1023)
  const step = 0.55 * walking * Math.sin(w)
  const spread = 0.7 * sinking + 0.25 * climbing
  // Opposite corners step together. A left leg runs to -Z: it swings forward on a negative
  // turn about Y and lifts on a positive turn about X.
  j.legFL.rotation.set(spread, -step, 0)
  j.legHR.rotation.set(-spread, -step, 0)
  j.legFR.rotation.set(-spread, step, 0)
  j.legHL.rotation.set(spread, step, 0)
  // The body bends with the stride, the tail trailing it; swimming up, the tail does the work.
  const swim = climbing * Math.sin(t * 7)
  j.body.rotation.y = 0.12 * walking * Math.sin(w)
  j.tail1.rotation.y = -0.2 * walking * Math.sin(w - 0.8) + 0.35 * swim
  j.tail2.rotation.y = -0.3 * walking * Math.sin(w - 1.6) + 0.5 * Math.sin(t * 7 - 0.9) * climbing
  j.head.rotation.set(0, -0.1 * walking * Math.sin(w), 0.25 * smooth(rise, 0.9, 1) + 0.05 * Math.sin(t * 0.9))
  // The gills always wave, slowly, and stream back on the way down.
  const wave = 0.18 * Math.sin(t * 1.7 + (d.seed & 63))
  j.gillsL.rotation.set(wave + 0.3 * sinking, 0.2 * sinking, 0)
  j.gillsR.rotation.set(-wave - 0.3 * sinking, -0.2 * sinking, 0)
}

/** A mud hopper for one frame: the tail kicks through a hop, the fins brace on a perch, the flag goes up. */
export function poseHopper(root: THREE.Object3D, j: MudHopperJoints, pose: SwimPose, h: Hopper, t: number, x: number, z: number): void {
  placeRoot(root, pose, x, z, pose.pitch + 0.22 * (1 - pose.air), 0)
  root.scale.setScalar(h.scale)
  j.tail.rotation.set(0, 0.9 * pose.air * Math.sin(t * 30) + 0.12 * (1 - pose.air) * Math.sin(t * 1.1 + (h.seed & 63)), -0.3 * pose.air)
  // Propped on its fins on a perch, fins swept back in the air.
  j.finL.rotation.set(0.35 * (1 - pose.air), 0.8 * pose.air, 0)
  j.finR.rotation.set(-0.35 * (1 - pose.air), -0.8 * pose.air, 0)
  // The flag lies flat along the back and stands up about its front edge.
  j.finBack.rotation.set(0, 0, -1.25 + 1.25 * pose.upright)
  // It looks about: a small quick turn of the head now and then, in a fifth of a second.
  const turns = t / 2.3 + (h.seed & 15), slot = Math.floor(turns), way = (n: number) => 0.125 * (((n * 7 + (h.seed & 7)) % 5) - 2)
  const look = way(slot - 1) + (way(slot) - way(slot - 1)) * smooth(turns - slot, 0, 0.09)
  j.head.rotation.set(0, look * (1 - pose.air), 0.08)
}

function build(stage: SeaStage, plan: MireSeaPlan): SeaCast<MireSeaPlan> {
  const { group, coat, mobile } = stage
  const walkers: Walker[] = []
  for (let i = 0; i < MIRE_WALKERS.count; i++) {
    const root = new THREE.Group()
    root.name = `Mire walker ${i}`
    root.visible = false
    group.add(root)
    const joints = mireWalkerJoints(root, 1)
    mireWalkerSkin(coat, joints)
    walkers.push({ root, joints, pose: newSwimPose(), x: 0, z: 0 })
  }
  const hoppers: HopperBody[] = []
  for (let i = 0; i < MUD_HOPPERS.groups * MUD_HOPPERS.hoppers; i++) {
    const root = new THREE.Group()
    root.name = `Mud hopper ${i}`
    root.visible = false
    group.add(root)
    const joints = mudHopperJoints(root, 1)
    mudHopperSkin(coat, joints)
    hoppers.push({ root, joints, pose: newSwimPose(), x: 0, z: 0 })
  }
  const fryMaterial = createReefFishMaterial(mobile, 'glowing-fry')
  const near = fryGeometry(0), far = fryGeometry(1)
  const model: ReefFishModel = { levels: [near, far, far], length: FRY_LENGTH }
  let fry = new ReefSchools(group, [plan.fry], [model], fryMaterial, ['Mire fry'])
  let fryOf = plan

  return {
    whereabouts(animal, t, p) {
      if (animal === 'mud-hopper') {
        // At the water's edge with its eyes out: met from the shore beside it, near to, and not from a boat.
        const hopper = p.hoppers.groups[0]?.hoppers[0]
        if (!hopper || hopper.perches.length < 4) return undefined
        const pose = hopperPose(hopper, p.sea.sea, t, newSwimPose())
        return Number.isFinite(pose.x + pose.y + pose.z) ? { x: pose.x, y: pose.y, z: pose.z, hx: pose.hx, hz: pose.hz, keep: MEET_SMALL } : undefined
      }
      const first = p.walkers.dwellers[0]
      return animal === 'mire-walker' && first ? swimWhereabouts(dwellerPose(first, p.bed, WALKER_HOVER, t, newSwimPose())) : undefined
    },
    hide(): void {
      for (const w of walkers) w.root.visible = false
      for (const h of hoppers) h.root.visible = false
      fry.update(0, { x: 0, y: 0, z: 0, size: stage.data.size, reach: 0 }, [])
    },
    update(frame: SeaFrame, p: MireSeaPlan): void {
      if (p !== fryOf) {
        fry.dispose()
        fry = new ReefSchools(group, [p.fry], [model], fryMaterial, ['Mire fry'])
        fryOf = p
      }
      const sea = p.sea, reach = frame.view.reach
      for (let i = 0; i < walkers.length; i++) {
        const w = walkers[i], d = p.walkers.dwellers[i]
        if (!d) { w.root.visible = false; continue }
        const pose = dwellerPose(d, p.bed, WALKER_HOVER, frame.t, w.pose)
        const gulp = gulpAt(d.seed, frame.t, WALKER_GULP.every, WALKER_GULP.up, WALKER_GULP.down)
        const rise = gulp.share, sinking = gulp.sinking
        // Up for air: straight up from where it stands, nose to the surface, and back down.
        pose.y += (sea.sea - SURFACE_CLEAR - 0.02 - pose.y) * rise
        w.x = nearX(frame, pose.x); w.z = nearZ(frame, pose.z)
        w.root.position.set(w.x, pose.y, w.z); w.root.rotation.y = pose.yaw
        const d2 = fromEye2(frame, w.x, pose.y, w.z)
        w.root.visible = d2 < (WALKER_FAR * reach) ** 2
        if (!w.root.visible) continue
        w.root.userData.level = levelAt(frame, d2, WALKER_NEAR, WALKER_MID)
        poseWalker(w.root, w.joints, pose, d, frame.t, w.x, w.z, rise, sinking)
      }
      let n = 0
      for (const g of p.hoppers.groups) for (const h of g.hoppers) {
        const body = hoppers[n++]
        if (!body) break
        const gx = nearX(frame, g.x), gz = nearZ(frame, g.z)
        const d2 = fromEye2(frame, gx, sea.sea, gz)
        body.root.visible = d2 < (HOPPER_FAR * reach) ** 2
        if (!body.root.visible) { body.root.position.set(gx, sea.sea, gz); continue }
        const pose = hopperPose(h, sea.sea, frame.t, body.pose)
        body.x = nearX(frame, pose.x); body.z = nearZ(frame, pose.z)
        body.root.userData.level = levelAt(frame, d2, HOPPER_NEAR, HOPPER_MID)
        poseHopper(body.root, body.joints, pose, h, frame.t, body.x, body.z)
      }
      for (; n < hoppers.length; n++) hoppers[n].root.visible = false
      // The fry's own light comes up with the dusk. It is the hour over their own water, the same for every player.
      if (fryMaterial.glow) fryMaterial.glow.value = FRY_GLOW_DAY + (FRY_GLOW_NIGHT - FRY_GLOW_DAY) * nightShare(hourWhere(p.fry.schools[0]?.path.xz[0] ?? 0, frame.view.size, frame.t))
      fry.update(frame.t, frame.view, frame.bodies, FRY_NEAR, FRY_MID, FRY_FAR)
    },
    visit(visit): void {
      for (const w of walkers) if (w.root.visible) visit(w.x, w.pose.y, w.z, 0.2, 2, 'mire-walkers', 'a mire walker', true)
      for (const h of hoppers) if (h.root.visible) visit(h.x, h.pose.y, h.z, 0.1, 1.6, 'mud-hoppers', 'mud hoppers', true)
    },
    meshes: () => fry.meshes,
    dispose(): void {
      fry.dispose()
      near.dispose(); far.dispose()
      fryMaterial.dispose()
    },
  }
}

export type MireSeaHandle = SeaFamilyHandle<MireSeaPlan>

export function createMireSeaFauna(ctx: SeaFamilyContext): MireSeaHandle {
  return mountSeaFamily(ctx, 'Mire sea fauna', planMireSea, build)
}

/** The Mire sea's family, for the cast list (`creatures/cast.ts`). */
export const MIRE_SEA_FAMILY = {
  id: 'mire-sea',
  matches: (data: Pick<TerrainData, 'settings'>): boolean => isMireSea(data),
  create: (ctx: SeaFamilyContext): MireSeaHandle => createMireSeaFauna(ctx),
} as const
