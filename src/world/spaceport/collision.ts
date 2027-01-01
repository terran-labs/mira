import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../core/physics'
import { PAD_BURY, PAD_DECK, PAD_EDGE, PAD_Y } from './shuttle'
import { CATCH, STAND } from './flight'
import { parkedHeight, parkedPad, type SitePoint } from './schedule'
import { canonical, towers, type PortSite } from './site'
import { wrapDistance } from '../../../shared/wrap'
import type { WorldPerson } from '../people'

/** Fixed shapes only. Never sweep an arriving hull through a vehicle. */
export function portCollision(world: RAPIER.World, site: PortSite, staged = false) {
  const all: RAPIER.Collider[] = []
  const permanent: RAPIER.Collider[] = []
  const berths: { shapes: RAPIER.Collider[]; occupied(clock: number): boolean }[] = []
  const axis=site.axis
  const yaw={x:0,y:(axis.x<0?-1:1)*Math.sqrt(Math.max(0,(1-axis.z)/2)),
    z:0,w:Math.sqrt(Math.max(0,(1+axis.z)/2))}
  function place(p: SitePoint, desc: RAPIER.ColliderDesc, x: number, y: number, z: number, fixed = false) {
    const q = canonical(site, { x: p.x + x, y: p.y + y, z: p.z + z })
    const shape = world.createCollider(desc.setTranslation(q.x, q.y, q.z).setRotation(yaw)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setEnabled(fixed && !staged))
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
  }
  // The graded disk is level. One continuous convex surface carries wheels
  // across the bevel without a lip or cracks between ramp panels.
  const rim = new Float32Array(32 * 6)
  for (let i = 0; i < 32; i++) {
    const a = Math.PI * i / 16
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
  let last = -1
  const decks = [...site.pads, site.town].map(p => canonical(site, p))
  const mounts = site.mounts.map(p => canonical(site, p))
  return {
    occupied(v: WorldPerson) {
      const r = v.radius ?? 0
      // The catch arms reach 36.5 m behind the mount. Include both
      // fixed tower feet and the shuttle deck on the town side.
      return mounts.some(p => v.y-r <= p.y+80 && wrapDistance(v.x,v.z,p.x,p.z,site.size) <= 39+r)
        || decks.some(p => v.y-r <= p.y+1 && wrapDistance(v.x,v.z,p.x,p.z,site.size) <= PAD_EDGE+r)
    },
    stand() { for (const c of permanent) c.setEnabled(true) },
    // Call before physics, independent of camera visibility. Every hold
    // starts and ends at a whole second, including across a corrected clock.
    update(clock: number) {
      const second = Math.floor(clock)
      if (last === second) return
      last = second
      for (const { shapes, occupied } of berths) {
        const on = occupied(second)
        if (shapes[0].isEnabled() === on) continue
        // A late join or a jet already inside the hull must be able to leave.
        // Try again next second after the entire space is clear.
        if (on && shapes.some(c => world.intersectionWithShape(c.translation(), c.rotation(),
          c.shape, RAPIER.QueryFilterFlags.EXCLUDE_FIXED | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS))) continue
        for (const c of shapes) c.setEnabled(on)
      }
    },
    dispose() {
      for (const c of all) world.removeCollider(c, true)
      all.length = 0
    },
  }
}
