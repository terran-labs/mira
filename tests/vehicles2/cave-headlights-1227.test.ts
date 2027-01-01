/**
 * Headlights in a cave (#1227). Bugs these catch:
 *   - a cave's floor stays black under your own lamps, because the light was laid on the hill over it;
 *   - the beam in the air vanishes there, because its lamp is "under the ground";
 *   - the light on the road ahead jumps as you drive through a mouth;
 *   - a car on the hill over a cave, or driving away from one, lights the cave's floor through the rock.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { FLOOR_LIFT, centreline, floorAt, toLocal, toWorld, type CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { applyRealHoleOpenings, surfaceField, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'
import { LampCaves } from '../../src/world/terrain/caves/lampCave'
import { LAMP_POSES, groundHit } from '../../src/vehicles/effects/lamps'
import { GroundPools } from '../../src/vehicles/effects/pools'

const pose = LAMP_POSES.buggy, w = { x: 0, z: 0 }, local = { s: 0, t: 0 }
let data: TerrainData, tunnel: CavernPlacement, lamps: LampCaves
const hill = (x: number, z: number) => terrainSurfaceAt(data, x, z)

beforeAll(() => {
  applyPlanet('archipelago', 8526, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  data = generateTerrain(8526, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  tunnel = data.caverns!.find((c) => c.through && c.realHole)!
  lamps = new LampCaves({ data })
})
afterAll(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

/** A place on the passage's middle line, `along` metres from the entry mouth, on the floor. */
const spot = (along: number) => {
  toWorld(tunnel, along, centreline(tunnel, along), w)
  return new T.Vector3(w.x, floorAt(tunnel, along) + FLOOR_LIFT, w.z)
}
const lampAt = (along: number, dir = 1) => {
  const p = spot(along)
  return lamps.find(p.x, p.y + pose.restHeight, p.z, tunnel.dirX * dir, tunnel.dirZ * dir, pose.reach)
}

describe('headlights in a cave', () => {
  it('are laid on the floor of a tunnel, both ways through, and not on the hill over it', () => {
    const pools = new GroundPools(2), object = new T.Object3D(), exit = tunnel.exitPortal!
    for (const dir of [1, -1]) for (const along of [tunnel.portal + 6, (tunnel.portal + exit) / 2, exit - 6]) {
      const p = spot(along)
      object.position.set(p.x, p.y + pose.restHeight - pose.y, p.z)
      object.rotation.y = Math.atan2(-tunnel.dirX * dir, -tunnel.dirZ * dir)
      pools.update([{ object, pose, size: 1, strength: 1 }], object.position, hill, (_x, _z, out) => { out.r = out.g = out.b = 0.3 }, data.cell, -data.size / 2, hill,
        (x, y, z, dx, dz, reach) => lamps.find(x, y, z, dx, dz, reach))
      // The nearest lit corner lying on the floor to the road the lamps are aimed at, if that is still in the passage.
      const aim = along + dir * (2.4 + pose.landing)
      if (aim < tunnel.portal || aim > exit) continue
      const ahead = spot(aim), at = pools.mesh.geometry.getAttribute('position'), light = pools.mesh.geometry.getAttribute('poolStrength')
      let near = Infinity, strength = 0
      for (let k = 0; k < pools.mesh.geometry.drawRange.count; k++) {
        const i = pools.mesh.geometry.index!.getX(k), away = Math.hypot(at.getX(i) - ahead.x, at.getZ(i) - ahead.z)
        if (!(light.getX(i) > 0) || away >= near) continue
        // Over the floor under this very corner: the passage slopes. Under it, the rock would hide the light.
        const over = at.getY(i) - floorAt(tunnel, toLocal(tunnel, at.getX(i), at.getZ(i), local).s) - FLOOR_LIFT
        if (over > 0 && over < 0.2) { near = away; strength = light.getX(i) }
      }
      expect(near, `lit floor ahead, ${along.toFixed(0)} m in, way ${dir}`).toBeLessThan(data.cell)
      expect(strength).toBe(1)
    }
    pools.dispose()
  })

  it('keep their beam in the air, down to the floor', () => {
    const middle = (tunnel.portal + tunnel.exitPortal!) / 2, p = spot(middle), cave = lampAt(middle)!
    const lamp = p.clone().setY(p.y + pose.restHeight), axis = new T.Vector3(tunnel.dirX * pose.landing, -pose.restHeight, tunnel.dirZ * pose.landing).normalize()
    expect(cave.sealed || cave.floorShare(p.x, p.z) === 1).toBe(true)
    expect(groundHit(lamp, axis, pose.reach, hill), 'the hill alone').toBe(0)
    expect(groundHit(lamp, axis, pose.reach, (x, z) => cave.beamGround(x, z, hill(x, z)))).toBeGreaterThan(pose.landing / 2)
  })

  it('change smoothly on every stretch of ground at a mouth, driving in and out, on the middle line and beside it', () => {
    for (const heading of [1, -1]) for (const side of [0, 2.5]) for (const from of [-10, -4, 0, 5, 12, 25]) {
      const along = tunnel.portal + from
      toWorld(tunnel, along, centreline(tunnel, along), w)
      const x = w.x, z = w.z, floor = floorAt(tunnel, along) + FLOOR_LIFT
      // What is there to be lit: the floor under the hill or where the mouth cuts it, else the hill's own ground.
      const onFloor = floor < hill(x, z) && (from > 0 || surfaceField(data, tunnel, x, z) < 0)
      let last = NaN
      for (let k = 0; k <= 200; k++) {
        const lampAlong = tunnel.portal + heading * (k * 0.25 - 30), ahead = (along - lampAlong) * heading
        if (ahead < 3 || ahead > pose.reach - 5) { last = NaN; continue }
        toWorld(tunnel, lampAlong, centreline(tunnel, lampAlong) + side, w)
        const y = Math.min(hill(w.x, w.z), floorAt(tunnel, lampAlong) + FLOOR_LIFT) + pose.restHeight
        const cave = lamps.find(w.x, y, w.z, tunnel.dirX * heading, tunnel.dirZ * heading, pose.reach)
        const share = cave ? (onFloor ? cave.floorShare(x, z) : cave.groundShare(x, z)) : onFloor ? 0 : 1
        const where = `${from} m from the mouth, lamp ${(lampAlong - tunnel.portal).toFixed(2)} m, heading ${heading}, ${side} m aside`
        if (Number.isFinite(last)) expect(Math.abs(share - last), where).toBeLessThan(0.25)
        if (lampAlong > tunnel.portal) expect(share, where).toBe(1)
        last = share
      }
    }
  })

  it('find no cave from the hill over it, facing away from it, or far from it', () => {
    const middle = spot((tunnel.portal + tunnel.exitPortal!) / 2), above = hill(middle.x, middle.z) + 1
    expect(lamps.find(middle.x, above, middle.z, tunnel.dirX, tunnel.dirZ, pose.reach)).toBeNull()
    const before = -tunnel.apron - tunnel.tunnelHalf - 2
    expect(lampAt(before, -1)).toBeNull()
    expect(lampAt(before)).not.toBeNull()
    expect(lampAt(tunnel.portal - pose.reach - 5)).toBeNull()
  })
})
