/**
 * The Badlands sea's residents (issue #863): shell drifters, with the Desert's sand rays and
 * silver schools.
 *
 * A shell drifter is a striped coiled shell with a hood and a fringe of short tentacles. It
 * lives in loose groups of four that keep to one slow loop. By day the group hangs deep, just
 * off the bed; at dusk it rises to hang under the surface for the night, and sinks again at
 * dawn. It moves shell first in small puffs and rocks a little with each, as a nautilus does.
 *
 * Real behaviour used: the nautilus's daily climb and descent, and its rocking jet.
 */
import * as THREE from 'three/webgpu'
import { hourWhere } from '../../sky/hourWhere'
import type { TerrainData } from '../../terrain/generate'
import type { School } from '../swim/plan'
import { newSwimPose, nightShare, schoolCentreAt, schoolFishPose, type SwimPose } from '../swim/pose'
import { createSandRays, createSilverSchools } from './desert'
import { swimWhereabouts } from '../meet'
import { fromEye2, levelAt, mountSeaFamily, nearX, nearZ, type SeaCast, type SeaFamilyContext, type SeaFamilyHandle, type SeaFrame, type SeaStage } from './family'
import { shellDrifterJoints, shellDrifterSkin, type ShellDrifterJoints } from './models'
import { placeRoot } from './rigs'
import { DRIFTER_UNDER, SHELL_DRIFTERS, isBadlandsSea, planBadlandsSea, type BadlandsSeaPlan } from './worlds'

const TAU = Math.PI * 2
/** Distances (metres, before fauna.range) a drifter is drawn near, middle, and at all. */
const DRIFTER_NEAR = 4, DRIFTER_MID = 13, DRIFTER_FAR = 70
/** Rays built for this world (the plan may place fewer). */
const RAYS = 2

interface Drifter { root: THREE.Group; joints: ShellDrifterJoints; pose: SwimPose; x: number; z: number }

/**
 * How high a drifter of a school hangs at sun hour `hour`: just off the bed by day, under the
 * surface by night, each a little apart from the others. Pure in the plan and the hour.
 */
export function drifterHeight(school: School, sea: number, up: number, hour: number): number {
  const deep = school.floor + 1.2 + up
  const shallow = sea - DRIFTER_UNDER + up
  const y = deep + (Math.max(deep, shallow) - deep) * nightShare(hour)
  return Math.min(sea - 0.5, y)
}

/** A shell drifter for one frame: shell first, a puff and a rock, tentacles trailing and curling. */
export function poseDrifter(root: THREE.Object3D, j: ShellDrifterJoints, pose: SwimPose, phase: number, scale: number, t: number, x: number, z: number): void {
  const w = t * 1.4 + phase * TAU
  // A puff: a quick push and a long glide, about once every four seconds.
  const puff = Math.max(0, Math.sin(w)) ** 3
  placeRoot(root, pose, x, z, 0.16 * Math.sin(w - 0.6), 0.05 * Math.sin(w * 0.5))
  // It travels shell first: the animal looks back the way it came.
  root.rotation.y += Math.PI
  root.position.y += 0.03 * Math.sin(w - 1.2)
  root.scale.setScalar(scale)
  j.hood.rotation.z = 0.1 * puff
  j.tentacles.rotation.set(0.08 * Math.sin(w * 0.7), 0.1 * Math.sin(w * 0.9 + 1), -0.25 * puff + 0.12 * Math.sin(w * 0.5))
  j.tentacles.scale.setScalar(1 - 0.12 * puff)
}

const centre = { x: 0, z: 0 }

function build(stage: SeaStage, plan: BadlandsSeaPlan): SeaCast<BadlandsSeaPlan> {
  const { group, coat } = stage
  const drifters: Drifter[] = []
  for (let i = 0; i < SHELL_DRIFTERS.schools * SHELL_DRIFTERS.fish; i++) {
    const root = new THREE.Group()
    root.name = `Shell drifter ${i}`
    root.visible = false
    group.add(root)
    const joints = shellDrifterJoints(root, 1)
    shellDrifterSkin(coat, joints)
    drifters.push({ root, joints, pose: newSwimPose(), x: 0, z: 0 })
  }
  const rays = createSandRays(stage, RAYS)
  const silver = createSilverSchools(stage, plan.silver)

  return {
    whereabouts(animal, t, p) {
      const school = p.drifters.schools[0]
      if (animal !== 'shell-drifter' || !school) return undefined
      const at = { x: 0, z: 0 }
      schoolCentreAt(school, t, at)
      return swimWhereabouts({ x: at.x, y: p.sea.sea, z: at.z, hx: 1, hz: 0 })
    },
    hide(): void {
      for (const d of drifters) d.root.visible = false
      rays.hide(); silver.hide()
    },
    update(frame: SeaFrame, p: BadlandsSeaPlan): void {
      const sea = p.sea, reach = frame.view.reach
      let n = 0
      for (const school of p.drifters.schools) {
        schoolCentreAt(school, frame.t, centre)
        const cx = nearX(frame, centre.x), cz = nearZ(frame, centre.z)
        const hour = hourWhere(centre.x, frame.view.size, frame.t)
        const cy = drifterHeight(school, sea.sea, 0, hour)
        const d2 = fromEye2(frame, cx, cy, cz)
        const shown = d2 < (DRIFTER_FAR * reach) ** 2
        const level = levelAt(frame, d2, DRIFTER_NEAR, DRIFTER_MID)
        for (let f = 0; f < school.fish.length; f++) {
          const d = drifters[n++]
          if (!d) break
          d.root.visible = shown
          if (!shown) d.root.position.set(cx, cy, cz)
          if (!shown) continue
          const fish = school.fish[f]
          const pose = schoolFishPose(school, sea.sea, f, frame.t, d.pose)
          pose.y = drifterHeight(school, sea.sea, fish.up, hour)
          // Never into the bed under it, whatever the loop passes over.
          const depth = sea.oceanDepthAt(pose.x, pose.z)
          if (depth > 0 && pose.y < sea.sea - depth + 0.4) pose.y = Math.min(sea.sea - 0.5, sea.sea - depth + 0.4)
          pose.pitch = 0; pose.roll = 0
          d.x = nearX(frame, pose.x); d.z = nearZ(frame, pose.z)
          d.root.userData.level = level
          poseDrifter(d.root, d.joints, pose, fish.phase, fish.scale, frame.t, d.x, d.z)
        }
      }
      for (; n < drifters.length; n++) drifters[n].root.visible = false
      rays.update(frame, p.rays, p.bed)
      silver.update(frame, p.silver, sea)
    },
    visit(visit): void {
      for (const d of drifters) if (d.root.visible) visit(d.x, d.pose.y, d.z, 0.15, 1.8, 'shell-drifters', 'shell drifters', true)
      rays.visit(visit)
    },
    meshes: () => silver.meshes(),
    dispose(): void { rays.dispose(); silver.dispose() },
  }
}

export type BadlandsSeaHandle = SeaFamilyHandle<BadlandsSeaPlan>

export function createBadlandsSeaFauna(ctx: SeaFamilyContext): BadlandsSeaHandle {
  return mountSeaFamily(ctx, 'Badlands sea fauna', planBadlandsSea, build)
}

/** The Badlands sea's family, for the cast list (`creatures/cast.ts`). */
export const BADLANDS_SEA_FAMILY = {
  id: 'badlands-sea',
  matches: (data: Pick<TerrainData, 'settings'>): boolean => isBadlandsSea(data),
  create: (ctx: SeaFamilyContext): BadlandsSeaHandle => createBadlandsSeaFauna(ctx),
} as const
