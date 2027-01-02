/**
 * Mars Metropolis Grand Synthesis Orchestrator (#2086).
 *
 * Mounts Lane 1 (shared procedural TSL materials, hard roadway clearance shield, deterministic
 * ~550 m Grand Synthesis masterplan, and Calatrava gateway arches & canyon tunnel vaults) plus
 * optional modular plug-in hooks for Lanes 2, 3, 4, and 5 so full integration is a 5-line plug-in.
 */
import * as THREE from 'three/webgpu'
import type { RAPIER } from '../../../core/physics'
import { markStaticCurveTree } from '../../curve'
import { mountArchesAndPortals } from './archesAndPortals'
import { buildMarsMetropolisPlan, verifyMetropolisPlanClearance } from './masterplan'
import { createMetropolisMaterials, MARS_METROPOLIS_PALETTE } from './palette'
import { createRoadClearanceChecker, MIN_BRIDGE_HEADROOM_M } from './roadClearance'
import type {
  MetropolisDistrictMount,
  MetropolisLaneContext,
  MetropolisLaneHooks,
  MetropolisPlan,
  MetropolisSharedMaterials,
  MetropolisSite,
  RoadClearanceChecker,
} from './types'

export type * from './types'
export {
  MARS_METROPOLIS_PALETTE,
  METROPOLIS_ROLE,
  createMetropolisMaterials,
  hexToLinearRgb,
  metropolisNightFromDaylight,
  nightLevel,
  packMetropolisSurface,
} from './palette'
export {
  DEFAULT_ROAD_MARGIN_M,
  MIN_BRIDGE_HEADROOM_M,
  MIN_ROAD_DIST_CLEARANCE_M,
  RIFT_TRAFFIC_HALF_WIDTH_M,
  createRoadClearanceChecker,
} from './roadClearance'
export {
  ARCH_MIN_HEADROOM_M,
  DEFAULT_METROPOLIS_RADIUS_M,
  buildMarsMetropolisPlan,
  verifyMetropolisPlanClearance,
} from './masterplan'
export { buildArchesAndPortalsGeometry, mountArchesAndPortals } from './archesAndPortals'

export interface MountedMarsMetropolis extends MetropolisDistrictMount {
  readonly plan: MetropolisPlan
  readonly clearance: RoadClearanceChecker
  readonly materials: MetropolisSharedMaterials
}

/**
 * Mount the Protopian Solarpunk Mars Metropolis (Lane 1 core + any plugged-in Lanes 2–5).
 */
export function mountMarsMetropolis(
  site: MetropolisSite,
  hooks: MetropolisLaneHooks = {},
): MountedMarsMetropolis {
  const materials = createMetropolisMaterials(site.palette ?? MARS_METROPOLIS_PALETTE)
  const clearance = createRoadClearanceChecker(site.ground, {
    reservedPads: site.reservedPads,
    extraRoads: site.extraRoads,
  })
  const plan = buildMarsMetropolisPlan(site, clearance)
  const ctx: MetropolisLaneContext = { site, plan, clearance, materials }

  const group = new THREE.Group()
  group.name = 'Spoketown Citadel Metropolis'

  const subMounts: MetropolisDistrictMount[] = []
  const colliders: RAPIER.Collider[] = []

  const attachMount = (mount: MetropolisDistrictMount | null | undefined): void => {
    if (!mount) return
    subMounts.push(mount)
    group.add(mount.group)
    for (const c of mount.colliders) colliders.push(c)
  }

  let disposed = false
  try {
    // Lane 1: Santiago Calatrava Over-Road Gateway Arches & Sculpted Canyon Tunnel Vaults.
    attachMount(mountArchesAndPortals(ctx))
    // Optional modular plug-ins for Lanes 2, 3, 4, and 5.
    if (hooks.mountCoreAndArcologies) attachMount(hooks.mountCoreAndArcologies(ctx))
    if (hooks.mountGreenBelt) attachMount(hooks.mountGreenBelt(ctx))
    if (hooks.mountOuterCrescents) attachMount(hooks.mountOuterCrescents(ctx))
    if (hooks.mountSpaceportLink) attachMount(hooks.mountSpaceportLink(ctx))
  } catch (err) {
    for (let i = subMounts.length - 1; i >= 0; i--) subMounts[i].dispose()
    materials.dispose()
    throw err
  }

  markStaticCurveTree(group)
  if (site.scene) site.scene.add(group)

  const draw = (dt: number, camPos: THREE.Vector3, night: number, roomTimeSec: number): void => {
    if (disposed) return
    materials.update(dt, night, roomTimeSec)
    for (let i = 0; i < subMounts.length; i++) {
      subMounts[i].draw(dt, camPos, night, roomTimeSec)
    }
  }

  const fixedUpdate = (playerPos: THREE.Vector3): void => {
    if (disposed) return
    for (let i = 0; i < subMounts.length; i++) {
      subMounts[i].fixedUpdate(playerPos)
    }
  }

  const occupied = (p: { x: number; y: number; z: number; radius?: number }): boolean => {
    for (let i = 0; i < subMounts.length; i++) {
      if (subMounts[i].occupied?.(p)) return true
    }
    return false
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    for (let i = subMounts.length - 1; i >= 0; i--) {
      subMounts[i].dispose()
    }
    subMounts.length = 0
    colliders.length = 0
    group.removeFromParent()
    materials.dispose()
  }

  return {
    group,
    colliders,
    plan,
    clearance,
    materials,
    draw,
    fixedUpdate,
    occupied,
    dispose,
  }
}

export { MIN_BRIDGE_HEADROOM_M as METROPOLIS_MIN_BRIDGE_HEADROOM_M }
export { verifyMetropolisPlanClearance as auditMetropolisPlan }
