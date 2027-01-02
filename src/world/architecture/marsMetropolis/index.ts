/**
 * Mars Metropolis Grand Synthesis Orchestrator (#2086).
 *
 * Integrates all five completed #2086 Mars Metropolis lanes behind a single modular mount:
 *  - Lane 1: Shared procedural TSL materials, hard roadway clearance shield, ~550 m Grand Synthesis
 *    masterplan, and Calatrava over-road gateway arches & canyon tunnel vaults (`mountArchesAndPortals`)
 *  - Lane 2 + 3 (`mountCoreAndArcologies`): Drive-through Grand Conservatory & Forest Light-Vortex,
 *    Vincent Callebaut Helical Bio-Towers & ~140 m Solar Ring Spire, and Nüwa canyon arcologies
 *  - Lane 4a (`mountGreenBelt`): Elevated circular Maglev transit loop, turquoise water-reclamation
 *    canals, hydroponic agro-domes, MIT redwood arboretums & sintered-regolith neighborhoods
 *  - Lane 4b (`mountOuterCrescents`): Monumental Solar Supertree canopy towers, outer heliostat
 *    mirror crescents & solar-petal boulevard lamps
 *  - Lane 5 (`mountSpaceportLink`): Sweeping Citadel-to-Spaceport viaduct causeway & Launch-Viewing
 *    Terraces linking down to the grounded Starbase complex + Mechazilla/HLS elevators
 */
import * as THREE from 'three/webgpu'
import { nearestImage, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { roomSeconds } from '../../../core/clock'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../core/physics'
import { nextTask } from '../../../core/sliced'
import { markStaticCurveTree } from '../../curve'
import type { ColonyPart, ColonySite } from '../../riftTraffic/colony'
import type { AlienSkyMesh } from '../../sky/AlienSkyMesh'
import { PAD_Y } from '../../spaceport/shuttle'
import { BLAST_APRON_RADIUS, groundedPortSite } from '../../spaceport/site'
import { mountArchesAndPortals } from './archesAndPortals'
import { createArcologyMaterials } from './arcologyShaders'
import { buildCanalsAndAgroDomes } from './canalsAndAgroDomes'
import { buildCanyonArcologies } from './canyonArcologies'
import { buildGrandConservatory, CONSERVATORY_METRICS } from './grandConservatory'
import { buildHelicalSkyline } from './helicalTowers'
import { buildMaglevLoop } from './maglevLoop'
import { buildMarsMetropolisPlan, verifyMetropolisPlanClearance } from './masterplan'
import {
  createMetropolisMaterials,
  MARS_METROPOLIS_PALETTE,
  metropolisNightFromDaylight,
} from './palette'
import { createRoadClearanceChecker, MIN_BRIDGE_HEADROOM_M } from './roadClearance'
import { buildSolarSupertrees } from './solarSupertrees'
import {
  buildSpaceportCausewayGeometry,
  CAUSEWAY_HALF_WIDTH,
  planSpaceportCauseway,
} from './spaceportCauseway'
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

/**
 * Outer exclusion radius around `plan.center` kept clear for the 110 m diameter Grand Conservatory
 * and its four 14 m x 9.5 m cardinal drive-through portals (62 m outer portal apron + 4 m margin).
 */
const CONSERVATORY_EXCLUSION_RADIUS_M = 66

/** Default clearance fallback if a hook is invoked directly outside `mountMarsMetropolis`. */
function resolveSiteClear(ctx: MetropolisLaneContext): (x: number, z: number, radius: number) => boolean {
  if (ctx.isSiteClear) return ctx.isSiteClear
  const { plan, clearance } = ctx
  return (x: number, z: number, radius: number): boolean => {
    if (wrapDistance(plan.center.x, plan.center.z, x, z, plan.worldSize) < CONSERVATORY_EXCLUSION_RADIUS_M + radius) {
      return false
    }
    return clearance.isFootprintClear(x, z, radius)
  }
}

/** Cardinal approach azimuths aligned with the Grand Conservatory's four drive-through portals. */
function approachAnglesOf(plan: MetropolisPlan): readonly number[] {
  return [
    plan.yaw,
    plan.yaw + Math.PI * 0.5,
    plan.yaw + Math.PI,
    plan.yaw + Math.PI * 1.5,
  ]
}

/**
 * Plug-in Hook 1 (Lanes 2 + 3): Grand Conservatory Heart & Indoor Forest Light-Vortex,
 * Vincent Callebaut Helical Bio-Towers & ~140 m Solar Ring Spire, and Nüwa Canyon Arcologies.
 */
export function mountCoreAndArcologies(ctx: MetropolisLaneContext): MetropolisDistrictMount {
  const { site, plan } = ctx
  const isSiteClear = resolveSiteClear(ctx)
  const reserve = ctx.reserveFootprint ?? (() => {})
  const cosYaw = Math.cos(plan.yaw)
  const sinYaw = Math.sin(plan.yaw)

  // Lane 2: Drive-Through Grand Conservatory & Indoor Forest Light-Vortex at the citadel heart.
  const conservatory = buildGrandConservatory({
    origin: plan.center,
    world: site.world ?? undefined,
    seed: plan.seed,
    wrapSize: plan.worldSize,
    yaw: plan.yaw,
    localGroundY: (lx, lz) => {
      const wx = plan.center.x + lx * cosYaw + lz * sinYaw
      const wz = plan.center.z - lx * sinYaw + lz * cosYaw
      return site.ground.heightAt(wx, wz) - plan.center.y
    },
  })

  // Lane 3: Shared procedural arcology shaders + Helical Bio-Towers + Solar Ring Spire + Canyon Arcologies.
  const arcologyMaterials = createArcologyMaterials({ applyPlanetCurve: true })

  // Anchor the ~140 m Solar Ring Spire on a landmark shoulder outside the Conservatory dome (`r ~ 108 m`)
  // so it frames the Conservatory dramatically without ever encroaching on its portals or any roadway.
  const spireAngle = plan.yaw + Math.PI * 0.25
  const spireTargetX = plan.center.x + Math.cos(spireAngle) * 108
  const spireTargetZ = plan.center.z + Math.sin(spireAngle) * 108

  const skyline = buildHelicalSkyline({
    center: plan.center,
    ground: site.ground,
    world: site.world ?? undefined,
    worldSize: plan.worldSize,
    isSiteClear,
    solarSpireSite: { x: spireTargetX, z: spireTargetZ },
    seed: plan.seed,
    materials: arcologyMaterials,
    applyPlanetCurve: true,
  })

  if (skyline.solarSpire) {
    reserve(skyline.solarSpire.x, skyline.solarSpire.z, skyline.solarSpire.footRadius + 4)
  }
  for (const t of skyline.towers) {
    reserve(t.x, t.z, t.footRadius + 2)
  }

  const arcologies = buildCanyonArcologies({
    center: plan.center,
    ground: site.ground,
    world: site.world ?? undefined,
    worldSize: plan.worldSize,
    isSiteClear,
    seed: plan.seed,
    materials: arcologyMaterials,
    applyPlanetCurve: true,
  })

  for (const a of arcologies.arcologies) {
    reserve(a.x, a.z, a.clearanceRadius)
  }

  const group = new THREE.Group()
  group.name = 'Spoketown Conservatory and Arcologies'
  group.add(conservatory.group, skyline.group, arcologies.group)

  const colliders: RAPIER.Collider[] = [
    ...conservatory.colliders,
    ...skyline.colliders,
    ...arcologies.colliders,
  ]
  if (site.staged) {
    for (const c of colliders) c.setEnabled(false)
  }

  let disposed = false
  const size = plan.worldSize

  const occupied = (p: { x: number; y: number; z: number; radius?: number }): boolean => {
    const pr = Math.max(0.5, p.radius ?? 0)
    // Conservatory envelope (excluding high air well above dome crown).
    if (
      p.y - pr < plan.center.y + CONSERVATORY_METRICS.domeHeight + 8 &&
      wrapDistance(plan.center.x, plan.center.z, p.x, p.z, size) < CONSERVATORY_METRICS.domeRadius + pr + 7
    ) {
      return true
    }
    if (skyline.solarSpire) {
      const s = skyline.solarSpire
      if (
        p.y - pr < s.crownTopY &&
        wrapDistance(s.x, s.z, p.x, p.z, size) < s.footRadius + pr + 2
      ) {
        return true
      }
    }
    for (let i = 0; i < skyline.towers.length; i++) {
      const t = skyline.towers[i]
      if (
        p.y - pr < t.crownTopY &&
        wrapDistance(t.x, t.z, p.x, p.z, size) < t.footRadius + pr + 2
      ) {
        return true
      }
    }
    for (let i = 0; i < arcologies.arcologies.length; i++) {
      const a = arcologies.arcologies[i]
      if (
        p.y - pr < a.topTerraceY + 12 &&
        wrapDistance(a.x, a.z, p.x, p.z, size) < a.clearanceRadius + pr
      ) {
        return true
      }
    }
    return false
  }

  return {
    group,
    colliders,
    draw(dt, camPos, night, roomTimeSec) {
      if (disposed) return
      conservatory.draw(dt, camPos, night, roomTimeSec)
      skyline.draw(dt, camPos, night, roomTimeSec)
      arcologies.draw(dt, camPos, night, roomTimeSec)
    },
    fixedUpdate(playerPos) {
      if (disposed) return
      conservatory.fixedUpdate(playerPos)
      skyline.fixedUpdate(playerPos)
      arcologies.fixedUpdate(playerPos)
    },
    occupied,
    dispose() {
      if (disposed) return
      disposed = true
      arcologies.dispose()
      skyline.dispose()
      conservatory.dispose()
      arcologyMaterials.dispose()
      group.removeFromParent()
      colliders.length = 0
    },
  }
}

/**
 * Plug-in Hook 2 (Lane 4a): Elevated Circular Maglev Transit Loop, Turquoise Water-Reclamation
 * Canals, Vaulted Hydroponic Agro-Domes, MIT Redwood Arbiturems & Sintered-Regolith Pods.
 */
export function mountGreenBelt(ctx: MetropolisLaneContext): MetropolisDistrictMount {
  const { site, plan } = ctx
  const isSiteClear = resolveSiteClear(ctx)
  const reserve = ctx.reserveFootprint ?? (() => {})
  const heightAt = (x: number, z: number) => site.ground.heightAt(x, z)
  const approachAngles = approachAnglesOf(plan)

  const maglev = buildMaglevLoop({
    center: plan.center,
    seed: plan.seed,
    heightAt,
    isSiteClear,
    world: site.world ?? null,
    wrapSize: plan.worldSize,
    approachAngles,
    maglevRadius: 122,
  })
  for (const pier of maglev.placements.piers) {
    reserve(pier.x, pier.z, pier.radius + 1.5)
  }

  const canals = buildCanalsAndAgroDomes({
    center: plan.center,
    seed: plan.seed,
    heightAt,
    isSiteClear,
    world: site.world ?? null,
    wrapSize: plan.worldSize,
    approachAngles,
  })
  for (const dome of canals.placements.agroDomes) {
    reserve(dome.x, dome.z, dome.radius + 2)
  }

  const group = new THREE.Group()
  group.name = 'Spoketown Green Belt and Transit'
  group.add(maglev.group, canals.group)

  const colliders: RAPIER.Collider[] = [...maglev.colliders, ...canals.colliders]
  if (site.staged) {
    for (const c of colliders) c.setEnabled(false)
  }

  let disposed = false
  const size = plan.worldSize

  const occupied = (p: { x: number; y: number; z: number; radius?: number }): boolean => {
    const pr = Math.max(0.5, p.radius ?? 0)
    for (let i = 0; i < maglev.placements.piers.length; i++) {
      const pier = maglev.placements.piers[i]
      if (
        p.y - pr < maglev.placements.deckY + 4 &&
        wrapDistance(pier.x, pier.z, p.x, p.z, size) < pier.radius + pr + 1
      ) {
        return true
      }
    }
    for (let i = 0; i < canals.placements.agroDomes.length; i++) {
      const dome = canals.placements.agroDomes[i]
      if (
        p.y - pr < dome.y + dome.radius + 6 &&
        wrapDistance(dome.x, dome.z, p.x, p.z, size) < dome.radius + pr + 1
      ) {
        return true
      }
    }
    return false
  }

  return {
    group,
    colliders,
    draw(dt, camPos, night, roomTimeSec) {
      if (disposed) return
      maglev.draw(dt, camPos, night, roomTimeSec)
      canals.draw(dt, camPos, night, roomTimeSec)
    },
    fixedUpdate(playerPos) {
      if (disposed) return
      maglev.fixedUpdate(playerPos)
      canals.fixedUpdate(playerPos)
    },
    occupied,
    dispose() {
      if (disposed) return
      disposed = true
      canals.dispose()
      maglev.dispose()
      group.removeFromParent()
      colliders.length = 0
    },
  }
}

/**
 * Plug-in Hook 3 (Lane 4b): Monumental Solar Supertree Canopy Towers, Curved Outer Heliostat
 * Mirror Crescents & Luminous Solar-Petal Boulevard Lamps.
 */
export function mountOuterCrescents(ctx: MetropolisLaneContext): MetropolisDistrictMount {
  const { site, plan } = ctx
  const isSiteClear = resolveSiteClear(ctx)
  const heightAt = (x: number, z: number) => site.ground.heightAt(x, z)

  const solar = buildSolarSupertrees({
    center: plan.center,
    seed: plan.seed,
    heightAt,
    isSiteClear,
    world: site.world ?? null,
    wrapSize: plan.worldSize,
    approachAngles: approachAnglesOf(plan),
  })

  const group = new THREE.Group()
  group.name = 'Spoketown Solar Crescents'
  group.add(solar.group)

  const colliders: RAPIER.Collider[] = [...solar.colliders]
  if (site.staged) {
    for (const c of colliders) c.setEnabled(false)
  }

  let disposed = false
  const size = plan.worldSize

  const occupied = (p: { x: number; y: number; z: number; radius?: number }): boolean => {
    const pr = Math.max(0.5, p.radius ?? 0)
    for (let i = 0; i < solar.placements.supertrees.length; i++) {
      const t = solar.placements.supertrees[i]
      if (
        p.y - pr < t.y + t.height + 2 &&
        wrapDistance(t.x, t.z, p.x, p.z, size) < t.trunkBaseRadius + pr + 1
      ) {
        return true
      }
    }
    return false
  }

  return {
    group,
    colliders,
    draw(dt, camPos, night, roomTimeSec) {
      if (disposed) return
      solar.draw(dt, camPos, night, roomTimeSec)
    },
    fixedUpdate(playerPos) {
      if (disposed) return
      solar.fixedUpdate(playerPos)
    },
    occupied,
    dispose() {
      if (disposed) return
      disposed = true
      solar.dispose()
      group.removeFromParent()
      colliders.length = 0
    },
  }
}

/**
 * Plug-in Hook 4 (Lane 5): Sweeping Citadel-to-Spaceport Viaduct Causeway & Scenic
 * Launch-Viewing Terraces connecting the Metropolis perimeter to the grounded Starbase apron.
 */
export function mountSpaceportLink(ctx: MetropolisLaneContext): MetropolisDistrictMount | null {
  const { site, plan } = ctx
  const traffic = site.ground.data.riftTraffic
  if (!traffic?.port) return null

  const size = plan.worldSize
  const portY = site.ground.heightAt(traffic.port.x, traffic.port.z)
  const portAnchor = { x: traffic.port.x, y: portY, z: traffic.port.z }
  const solar = traffic.solar ?? plan.center
  const yaw = Math.atan2(wrapDelta(solar.x, portAnchor.x, size), wrapDelta(solar.z, portAnchor.z, size))
  const townPad = traffic.townPad ?? plan.center
  const landing = { x: townPad.x, y: (townPad.y ?? plan.center.y) + PAD_Y, z: townPad.z }
  const portSite = groundedPortSite(
    portAnchor,
    yaw,
    size,
    landing,
    Math.max(portY, landing.y) + 115,
    site.ground,
  )

  const causewayPlan = planSpaceportCauseway(plan.center, portSite, site.ground)
  if (!causewayPlan) return null

  const built = buildSpaceportCausewayGeometry(causewayPlan, site.ground)
  const { mesh, deckVertices, deckIndices, guardIndices } = built
  const { anchor } = causewayPlan
  mesh.position.set(anchor.x, anchor.y, anchor.z)

  const group = new THREE.Group()
  group.name = 'Spoketown Spaceport Causeway'
  group.add(mesh)

  const colliders: RAPIER.Collider[] = []
  if (site.world) {
    const deckCollider = site.world.createCollider(
      RAPIER.ColliderDesc.trimesh(deckVertices, deckIndices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setTranslation(anchor.x, anchor.y, anchor.z)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.95)
        .setRestitution(0)
        .setEnabled(!site.staged),
    )
    const guardCollider = site.world.createCollider(
      RAPIER.ColliderDesc.trimesh(deckVertices, guardIndices)
        .setTranslation(anchor.x, anchor.y, anchor.z)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.12)
        .setRestitution(0)
        .setEnabled(!site.staged),
    )
    colliders.push(deckCollider, guardCollider)
  }

  let colliderX = anchor.x
  let colliderZ = anchor.z
  let disposed = false

  return {
    group,
    colliders,
    draw(_dt, camPos) {
      if (disposed) return
      const qx = nearestImage(anchor.x, camPos.x, size)
      const qz = nearestImage(anchor.z, camPos.z, size)
      mesh.position.set(qx, anchor.y, qz)
    },
    fixedUpdate(playerPos) {
      if (disposed || colliders.length === 0) return
      const qx = nearestImage(anchor.x, playerPos.x, size)
      const qz = nearestImage(anchor.z, playerPos.z, size)
      if (qx === colliderX && qz === colliderZ) return
      colliderX = qx
      colliderZ = qz
      const t = { x: qx, y: anchor.y, z: qz }
      for (const c of colliders) {
        if (c.isValid()) c.setTranslation(t)
      }
    },
    occupied(p) {
      const r = p.radius ?? 0
      const limSq = (CAUSEWAY_HALF_WIDTH + r + 3) ** 2
      for (let i = 0; i < causewayPlan.stations.length; i += 3) {
        const s = causewayPlan.stations[i]
        const dx = wrapDelta(s.x, p.x, size)
        const dz = wrapDelta(s.z, p.z, size)
        if (dx * dx + dz * dz <= limSq && Math.abs(p.y - s.y) < 6) return true
      }
      return false
    },
    dispose() {
      if (disposed) return
      disposed = true
      mesh.removeFromParent()
      mesh.geometry.dispose()
      group.removeFromParent()
      if (site.world) {
        for (const c of colliders) {
          if (c.isValid()) site.world.removeCollider(c, true)
        }
      }
      colliders.length = 0
    },
  }
}

export const DEFAULT_METROPOLIS_HOOKS: Required<MetropolisLaneHooks> = {
  mountCoreAndArcologies,
  mountGreenBelt,
  mountOuterCrescents,
  mountSpaceportLink,
}

export interface MountedMarsMetropolis extends MetropolisDistrictMount {
  readonly plan: MetropolisPlan
  readonly clearance: RoadClearanceChecker
  readonly materials: MetropolisSharedMaterials
  /** Reveal staged meshes and enable all Rapier colliders after covered shader warming. */
  stand(): void
  /** Collect every Three.js mesh across all mounted districts for covered shader precompilation. */
  meshes(): THREE.Mesh[]
}

/**
 * Mount the integrated 5-lane Protopian Solarpunk Mars Metropolis.
 * All four plug-in hooks default to the live Lane 2–5 builders and can be selectively overridden
 * or omitted (`{ mountSpaceportLink: undefined }`) when another system owns a link.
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

  const reservedFootprints: Array<{ x: number; z: number; radius: number }> = []
  const isSiteClear = (x: number, z: number, radius: number): boolean => {
    if (wrapDistance(plan.center.x, plan.center.z, x, z, plan.worldSize) < CONSERVATORY_EXCLUSION_RADIUS_M + radius) {
      return false
    }
    if (!clearance.isFootprintClear(x, z, radius)) return false
    for (let i = 0; i < reservedFootprints.length; i++) {
      const fp = reservedFootprints[i]
      if (wrapDistance(fp.x, fp.z, x, z, plan.worldSize) < fp.radius + radius + 4) return false
    }
    return true
  }
  const reserveFootprint = (x: number, z: number, radius: number): void => {
    if (Number.isFinite(x) && Number.isFinite(z) && Number.isFinite(radius) && radius > 0) {
      reservedFootprints.push({ x, z, radius })
    }
  }

  const ctx: MetropolisLaneContext = {
    site,
    plan,
    clearance,
    materials,
    isSiteClear,
    reserveFootprint,
  }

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

  const coreHook = 'mountCoreAndArcologies' in hooks
    ? hooks.mountCoreAndArcologies
    : DEFAULT_METROPOLIS_HOOKS.mountCoreAndArcologies
  const greenHook = 'mountGreenBelt' in hooks
    ? hooks.mountGreenBelt
    : DEFAULT_METROPOLIS_HOOKS.mountGreenBelt
  const outerHook = 'mountOuterCrescents' in hooks
    ? hooks.mountOuterCrescents
    : DEFAULT_METROPOLIS_HOOKS.mountOuterCrescents
  const spaceportHook = 'mountSpaceportLink' in hooks
    ? hooks.mountSpaceportLink
    : DEFAULT_METROPOLIS_HOOKS.mountSpaceportLink

  let disposed = false
  let revealed = !site.staged
  try {
    // Lane 1: Santiago Calatrava Over-Road Gateway Arches & Sculpted Canyon Tunnel Vaults.
    attachMount(mountArchesAndPortals(ctx))
    // Lanes 2–5 modular plug-in hooks.
    if (coreHook) attachMount(coreHook(ctx))
    if (greenHook) attachMount(greenHook(ctx))
    if (outerHook) attachMount(outerHook(ctx))
    if (spaceportHook) attachMount(spaceportHook(ctx))
  } catch (err) {
    for (let i = subMounts.length - 1; i >= 0; i--) subMounts[i].dispose()
    materials.dispose()
    throw err
  }

  if (site.staged) {
    group.visible = false
    for (const c of colliders) {
      if (c.isValid()) c.setEnabled(false)
    }
  }

  markStaticCurveTree(group)
  if (site.scene) site.scene.add(group)

  const stand = (): void => {
    if (disposed || revealed) return
    revealed = true
    group.visible = true
    for (const c of colliders) {
      if (c.isValid()) c.setEnabled(true)
    }
  }

  const meshes = (): THREE.Mesh[] => {
    const out: THREE.Mesh[] = []
    group.traverse(obj => {
      if ((obj as THREE.Mesh).isMesh) out.push(obj as THREE.Mesh)
    })
    return out
  }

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
    stand,
    meshes,
    draw,
    fixedUpdate,
    occupied,
    dispose,
  }
}

/**
 * Rift/Mars world-mount entry point (`ColonyBuilder` for `src/world/riftTraffic/colony.ts`).
 * Replaces the legacy Rift colony structures with the integrated 5-lane Mars Metropolis while
 * pairing seamlessly with the grounded Starbase complex (`makeSpaceport`, which owns the causeway).
 */
export async function makeMarsMetropolis(
  { game, ground, plan, staged = false }: ColonySite,
  cancelled: () => boolean = () => false,
): Promise<ColonyPart | undefined> {
  if (cancelled()) return
  await nextTask()
  if (cancelled()) return

  const { world, scene, camera } = game
  const { town, port, townPad } = plan
  const center = {
    x: town.x,
    y: ground.heightAt(town.x, town.z),
    z: town.z,
  }

  // Keep Metropolis footprints clear of the grounded Spaceport blast apron & shuttle pad.
  const reservedPads = [
    { x: port.x, z: port.z, radius: BLAST_APRON_RADIUS + 20 },
    { x: townPad.x, z: townPad.z, radius: 22 },
  ]

  // `makeSpaceport` already builds the sweeping Citadel-to-Spaceport viaduct causeway & terraces
  // alongside the grounded Starbase towers; skip `mountSpaceportLink` here to prevent a duplicate mesh.
  const mounted = mountMarsMetropolis(
    {
      center,
      yaw: town.yaw,
      axis: town.axis,
      seed: ground.data.seed,
      radius: 275,
      ground,
      world,
      scene,
      staged,
      reservedPads,
    },
    { mountSpaceportLink: undefined },
  )

  if (cancelled()) {
    mounted.dispose()
    return
  }

  // Warm golden terrain ground-spill lights at night (zero extra draw calls via terrain `setGardenLights`).
  const lights: { x: number; z: number; r: number }[] = [
    { x: center.x, z: center.z, r: 62 },
  ]
  const landmarkLots = [
    ...mounted.plan.helicalTowerLots,
    ...mounted.plan.arcologyLots,
    ...mounted.plan.greenBeltLots,
  ]
  for (let i = 0; i < landmarkLots.length && lights.length < 8; i++) {
    const lot = landmarkLots[i]
    lights.push({ x: lot.world.x, z: lot.world.z, r: Math.min(36, lot.radius + 12) })
  }

  const sunDirScratch = new THREE.Vector3()
  let sky: AlienSkyMesh | undefined
  const sampleDaylight = (): number => {
    if (sky?.parent !== scene) {
      sky = scene.children.find(o => 'sunDirection' in o) as AlienSkyMesh | undefined
    }
    const sun = sky?.sunDirection.value
    return sun ? THREE.MathUtils.clamp(sunDirScratch.copy(sun).normalize().y * 5, 0, 1) : 1
  }

  const preparedMeshes = mounted.meshes()
  const activePos = new THREE.Vector3()

  const fixedUpdate = (): void => {
    const active = scene.userData.playerVehicleCache?.active?.object?.position ?? camera.position
    activePos.set(active.x, active.y, active.z)
    mounted.fixedUpdate(activePos)
  }

  const draw = (dt: number): void => {
    const night = metropolisNightFromDaylight(sampleDaylight())
    mounted.draw(dt, camera.position, night, roomSeconds())
  }

  fixedUpdate()
  if (!staged) draw(0)

  return {
    lights,
    occupied: vehicle => mounted.occupied?.(vehicle) ?? false,
    stand: () => {
      mounted.stand()
      draw(0)
    },
    fixedUpdate,
    draw,
    meshes: () => preparedMeshes,
    dispose: () => mounted.dispose(),
  }
}

export { MIN_BRIDGE_HEADROOM_M as METROPOLIS_MIN_BRIDGE_HEADROOM_M }
export { verifyMetropolisPlanClearance as auditMetropolisPlan }
