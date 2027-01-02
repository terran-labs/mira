import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../core/physics'
import { PAD_BURY, PAD_DECK, PAD_EDGE, PAD_Y } from './shuttle'
import { CATCH, STAND } from './flight'
import { parkedHeight, parkedPad, type SitePoint } from './schedule'
import { BLAST_APRON_EDGE, BLAST_APRON_RADIUS, canonical, towers, type PortSite } from './site'
import { wrapDistance } from '../../../shared/wrap'
import type { WorldPerson } from '../people'
import { createSpaceportElevators, type SpaceportElevators } from './elevator'
import { hlsCargoCollision } from './hlsCargoShip'
import {
  CAA_DECK_Y,
  CAA_HINGE_X,
  CAA_WIDTH,
  ELEVATOR_CROWN_Y,
  ELEVATOR_SHAFT_HALF_L,
  ELEVATOR_SHAFT_HALF_W,
  ELEVATOR_X,
  ELEVATOR_Z,
  VESTIBULE_DEPTH,
  VESTIBULE_MAX_Z,
  VESTIBULE_Z,
} from './tower'

/** Fixed shapes plus kinematic elevator / access-arm controllers on grounded spaceports.
 * Never sweep an arriving hull through a vehicle. */
export function portCollision(world: RAPIER.World, site: PortSite, staged = false) {
  const all: RAPIER.Collider[] = []
  const permanent: RAPIER.Collider[] = []
  const berths: { shapes: RAPIER.Collider[]; occupied(clock: number): boolean }[] = []
  const yaw = { x: 0, y: Math.sin(site.yaw / 2), z: 0, w: Math.cos(site.yaw / 2) }
  function place(p: SitePoint, desc: RAPIER.ColliderDesc, x: number, y: number, z: number, fixed = false) {
    const q = canonical(site, { x: p.x + x, y: p.y + y, z: p.z + z })
    const shape = world.createCollider(
      desc
        .setTranslation(q.x, q.y, q.z)
        .setRotation(yaw)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setEnabled(fixed && !staged),
    )
    if (fixed && staged) permanent.push(shape)
    all.push(shape)
    return shape
  }
  const D = RAPIER.ColliderDesc
  for (const i of towers) {
    const p = site.mounts[i]
    for (const s of [-1, 1]) place(p, D.cuboid(1.8, 5, 17), s * 6.85, 3, -9, true)
    place(p, D.cylinder(1.2, 6.9), 0, 8.8, 0, true)
    place(p, D.cuboid(6.3, 34, 4.7), 0, 42, -19.5, true)
    for (const h of [CATCH, STAND]) {
      berths.push({
        occupied: clock => parkedHeight(clock, i) === h,
        shapes: [
          place(p, D.cylinder(18, 4.5), 0, h + 19, 0),
          place(p, D.cone(6.5, 4.45), 0, h + 43.5, 0),
        ],
      })
    }
    if (site.grounded) {
      // Grounded elevator shaft frame columns & upper Crew/Cargo transfer vestibule floor.
      const padSide = i === 0 ? -1 : 1
      const inboardSign = -padSide
      const cx = inboardSign * ELEVATOR_X
      const cz = ELEVATOR_Z
      const hw = ELEVATOR_SHAFT_HALF_W
      const hl = ELEVATOR_SHAFT_HALF_L
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          place(p, D.cuboid(0.35, ELEVATOR_CROWN_Y * 0.5, 0.35), cx + sx * hw, ELEVATOR_CROWN_Y * 0.5, cz + sz * hl, true)
        }
      }
      const vestMinX = inboardSign > 0 ? CAA_HINGE_X - CAA_WIDTH * 0.5 : cx - hw - 0.2
      const vestMaxX = inboardSign > 0 ? cx + hw + 0.2 : -(CAA_HINGE_X - CAA_WIDTH * 0.5)
      const vestMidX = (vestMinX + vestMaxX) * 0.5
      const vestW = vestMaxX - vestMinX
      place(p, D.cuboid(vestW * 0.5, 0.45, VESTIBULE_DEPTH * 0.5), vestMidX, CAA_DECK_Y - 0.45, VESTIBULE_Z, true)
      // Physical overlook guardrail matching the visual rail along the outer +Z edge (leaving the CAA boarding entry open).
      const railMinX = inboardSign > 0 ? CAA_HINGE_X + CAA_WIDTH * 0.5 + 0.2 : vestMinX
      const railMaxX = inboardSign > 0 ? vestMaxX : -(CAA_HINGE_X + CAA_WIDTH * 0.5 + 0.2)
      const railW = railMaxX - railMinX
      if (railW > 0.4) {
        const railMidX = (railMinX + railMaxX) * 0.5
        place(p, D.cuboid(railW * 0.5, 0.58, 0.14), railMidX, CAA_DECK_Y + 0.58, VESTIBULE_MAX_Z - 0.07, true)
      }
    }
  }

  // Grounded concrete blast apron with buried zero-lip perimeter bevel & propellant sphere farms.
  if (site.grounded) {
    const rInner = site.apronRadius ?? BLAST_APRON_RADIUS
    const rOuter = BLAST_APRON_EDGE
    const buryDepth = Math.max(3.5, -(site.skirtBottom ?? -6))
    const apronPts = new Float32Array(32 * 6)
    for (let i = 0; i < 32; i++) {
      const a = (Math.PI * i) / 16
      const x = Math.sin(a), z = Math.cos(a)
      apronPts.set([x * rInner, 0, z * rInner, x * rOuter, -buryDepth, z * rOuter], i * 6)
    }
    const apronHull = D.convexHull(apronPts)
    if (apronHull) place({ x: 0, y: 0, z: 0 }, apronHull.setFriction(0.95), 0, 0, 0, true)

    for (const farm of site.propellantFarms ?? []) {
      place({ x: farm.x, y: farm.y, z: farm.z }, D.cuboid(12.2, 5.2, 8.2), 0, 5.2, 0, true)
    }
  }

  // The graded disk is level. One continuous convex surface carries wheels
  // across the bevel without a lip or cracks between ramp panels.
  const rim = new Float32Array(32 * 6)
  for (let i = 0; i < 32; i++) {
    const a = (Math.PI * i) / 16
    const x = Math.sin(a), z = Math.cos(a)
    rim.set([x * PAD_DECK, 0, z * PAD_DECK, x * PAD_EDGE, -PAD_Y - PAD_BURY, z * PAD_EDGE], i * 6)
  }
  for (const p of [...site.pads, site.town]) {
    place(p, D.convexHull(rim)!, 0, 0, 0, true)
    berths.push({
      occupied: clock => parkedPad(clock, site) === p,
      shapes: [place(p, D.cylinder(3, 2.55), 0, 3.85, 0)],
    })
  }

  const hlsSolid = site.grounded && site.hls ? hlsCargoCollision(world, site, staged) : null
  const elevators: SpaceportElevators | null = site.grounded ? createSpaceportElevators(world, site, staged) : null

  let last = -1
  const decks = [...site.pads, site.town].map(p => canonical(site, p))
  const mounts = site.mounts.map(p => canonical(site, p))
  const hlsWorld = site.hls ? canonical(site, site.hls) : null
  const farmWorlds = (site.propellantFarms ?? []).map(f => canonical(site, f))

  return {
    elevators,
    occupied(v: WorldPerson) {
      const r = v.radius ?? 0
      // The catch arms reach 36.5 m behind the mount. Include both
      // fixed tower feet, the shuttle deck on the town side, HLS ship, and cryo farms.
      if (mounts.some(p => v.y - r <= p.y + 80 && wrapDistance(v.x, v.z, p.x, p.z, site.size) <= 39 + r)) return true
      if (decks.some(p => v.y - r <= p.y + 1 && wrapDistance(v.x, v.z, p.x, p.z, site.size) <= PAD_EDGE + r)) return true
      if (hlsWorld && v.y - r <= hlsWorld.y + 52 && wrapDistance(v.x, v.z, hlsWorld.x, hlsWorld.z, site.size) <= (site.hls!.apronRadius + 2) + r) {
        return true
      }
      if (farmWorlds.some(f => v.y - r <= f.y + 12 && wrapDistance(v.x, v.z, f.x, f.z, site.size) <= 15 + r)) {
        return true
      }
      return false
    },
    stand() {
      for (const c of permanent) c.setEnabled(true)
      hlsSolid?.stand()
      elevators?.stand()
    },
    // Call before physics, independent of camera visibility. Every hold
    // starts and ends at a whole second, including across a corrected clock.
    update(clock: number, dt = FIXED_DT, riders?: readonly WorldPerson[]) {
      elevators?.update(clock, dt, riders)
      const second = Math.floor(clock)
      if (last === second) return
      last = second
      for (const { shapes, occupied } of berths) {
        const on = occupied(second)
        if (shapes[0].isEnabled() === on) continue
        // A late join or a jet already inside the hull must be able to leave.
        // Try again next second after the entire space is clear.
        if (
          on &&
          shapes.some(c =>
            world.intersectionWithShape(
              c.translation(),
              c.rotation(),
              c.shape,
              RAPIER.QueryFilterFlags.EXCLUDE_FIXED | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
            ),
          )
        ) {
          continue
        }
        for (const c of shapes) c.setEnabled(on)
      }
    },
    dispose() {
      elevators?.dispose()
      hlsSolid?.dispose()
      for (const c of all) world.removeCollider(c, true)
      all.length = 0
      permanent.length = 0
    },
  }
}
