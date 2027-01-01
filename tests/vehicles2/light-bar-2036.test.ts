import { describe, expect, it, onTestFinished } from 'vitest'
import * as T from 'three/webgpu'
import { lampShare } from '../../src/fx/post/froxelGrid'
import { beginFroxelLamps, froxelLampsNow } from '../../src/fx/post/froxelLamps'
import { createConeBatch, createConeHaze, hasCone, writeVehicleCones, writeVehicleFroxelLamps } from '../../src/vehicles/effects/cones'
import { caveLampPose, lampPoseFor } from '../../src/vehicles/effects/lamps'
import { clearActivePoolLight, evalPoolLightAt } from '../../src/vehicles/effects/poolLight'
import { GroundPools } from '../../src/vehicles/effects/pools'

describe('continuous truck beams', () => {
  for (const kind of ['cyber', 'omega'] as const) {
    it.each([0, 1, 2, 3])(`${kind} build %i fills the full strip in air, water and fallback light`, config => {
      const pose = lampPoseFor(kind, config), width = pose.barHalfWidth!
      expect(pose.x).toBe(0)
      expect(width).toBeGreaterThan(.8) // must span the former outboard projectors
      expect(caveLampPose(pose, 1).barHalfWidth).toBe(width)
      const truck = new T.Group(), points = Array.from({ length: 4 }, () => new T.Object3D())
      truck.add(...points)
      truck.position.y = pose.restHeight - pose.y
      truck.rotation.y = Math.PI / 2
      for (const p of points) p.position.set(0, pose.y, pose.z)
      truck.updateMatrixWorld(true)
      const mesh = createConeBatch(createConeHaze()), pools = new GroundPools(1)
      onTestFinished(() => {
        mesh.geometry.dispose()
        ;(mesh.material as T.Material).dispose()
        pools.dispose()
        clearActivePoolLight()
      })
      const color = new T.Color(1, 1, 1)
      for (const depth of [-1, 5]) {
        beginFroxelLamps(0, 0, 0)
        const n = writeVehicleCones(mesh, 0, truck, points, color, 1, new T.Matrix4(), undefined, pose, [8], [depth > 0 ? 1 : 0, 1], [depth])
        expect(n).toBe(1)
        expect(mesh.geometry.attributes.lampBar.getZ(0)).toBeCloseTo(-width)
        expect(froxelLampsNow().count).toBe(depth > 0 ? 0 : 1)
      }
      beginFroxelLamps(0, 0, 0)
      writeVehicleFroxelLamps(truck, points, color, 1, pose, [-1])
      const { count, lamps } = froxelLampsNow()
      expect(count).toBe(1)
      const l = lamps[0]
      const mist = (z: number) => lampShare(l, l.x + l.dx * .2, l.y + l.dy * .2, l.z + z)
      expect(mist(0)).toBeGreaterThan(0)
      expect(mist(width)).toBeCloseTo(mist(0))
      expect(mist(-width)).toBeCloseTo(mist(0))
      expect(mist(width * 2)).toBe(0)

      pools.update([{ object: truck, pose, size: 1, strength: 1, local: true }], truck.position, () => 0, () => {})
      expect(pools.drawn).toBe(1)
      expect(pools.mesh.geometry.attributes.poolBar.getZ(0)).toBeCloseTo(-width)
      const road = (z: number) => evalPoolLightAt(pose.z - 3, 0, z).irradiance
      expect(road(0)).toBeGreaterThan(0)
      expect(road(width)).toBeCloseTo(road(0))
      expect(road(-width)).toBeCloseTo(road(0))
    })
  }

  it('keeps the other vehicles on their own optics after a truck enters a cave', () => {
    for (const kind of ['buggy', 'hovercraft', 'jet', 'rey']) {
      caveLampPose(lampPoseFor('cyber'), 1)
      expect(caveLampPose(lampPoseFor(kind), 1).barHalfWidth).toBeFalsy()
    }
    expect(hasCone('rey')).toBe(false)
    expect(lampPoseFor('rey').z).toBeGreaterThan(-.32)
  })
})
