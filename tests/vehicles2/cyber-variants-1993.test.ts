import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { countStats } from '../../src/dev/vehicleLab/logic'
import { Cyber, cyberBuildFor } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { loadCyberShape } from '../../src/vehicles/cyber/stockBase'
import { lampPoseFor } from '../../src/vehicles/effects/lamps'
import { detailDistances, mergedSurfaces, type VehicleDetail } from '../../src/vehicles/skins/mergeStatic'
import { loadTrackPod } from '../../src/vehicles/trackPod'

const { knobby, tracks, leviathan } = CYBER_CONFIG

it.each([knobby, tracks, leviathan])('keeps the cables and road beams on the actual fittings of Cyber %i', async config => {
  const spec = cyberBuildFor(config)
  const [base, delta, wheels] = await loadCyberShape(config)
  const skin = new CyberSkin(spec.wheels, spec.shape, config)
  let detail!: VehicleDetail
  skin.object.userData.registerVehicleDetail = (set: VehicleDetail) => {
    detail = set
    return () => {}
  }
  try {
    skin.attachGlbAssets(base, wheels ?? (await loadTrackPod()), delta)
    skin.setTyreScale(spec.tyreMul, 1)
    expect(skin.restHubY() - spec.shape.ground).toBeCloseTo(spec.restHubY, 5)
    const near = skin.object.getObjectByName('cyber-lod0')!
    near.updateWorldMatrix(true, true)
    function hit(x: number, y: number, end: number) {
      const ray = new T.Raycaster(new T.Vector3(x, y, 5 * end), new T.Vector3(0, 0, -end))
      const [contact] = ray.intersectObject(near, true)
      expect(contact).toBeDefined()
      return contact.point.z
    }
    const truck = { config } as Cyber
    const front = Cyber.prototype.noseLocal.call(truck, new T.Vector3())
    const rear = Cyber.prototype.towHitchLocal.call(truck, new T.Vector3())
    const face = new T.Raycaster(new T.Vector3(0, front.y, -5), new T.Vector3(0, 0, 1))
    const [nose] = face.intersectObject(near, true)
    expect(nose.point.z).toBeCloseTo(front.z, 3)
    // The grapple exits through flush steel, with no projecting plate.
    const panel = nose.object as T.Mesh<T.BufferGeometry, T.Material>
    const slot = panel.geometry.attributes.surfaceId.getX(nose.face!.a)
    expect(mergedSurfaces.get(panel.material)?.[slot]).toBe(skin.mapGlbMaterial('CyberSteel'))
    expect(hit(rear.x, rear.y, 1)).toBeCloseTo(rear.z, 3)
    const pose = lampPoseFor('cyber', config)
    expect(pose.restHeight).toBeCloseTo(spec.baseRest + pose.y, 5)
    for (const side of [-1, 1]) {
      const gap = hit(side * pose.x, pose.y, -1) - pose.z
      expect(gap).toBeGreaterThanOrEqual(0)
      expect(gap).toBeLessThan(0.015)
    }
    expect(skin.mapGlbMaterial('CyberGlass').side).toBe(T.FrontSide)
    expect(base.getObjectByName('Shared_Thruster')).toBeUndefined()
    expect(spec.hasThrusters).toBe(false)

    // Exercise the actual distance switches, including the array at full span.
    const distances = detailDistances()
    for (const open of config === leviathan ? [false, true, false] : [false]) {
      if (config === leviathan) {
        for (let i = 0; i < 32; i++) skin.setSolar(open, 0.5)
        expect(skin.solarFold).toBe(open ? 1 : 0)
      }
      for (const [level, distance, triangles, draws] of [
        [0, 0, 35000, 10],
        [1, distances.near * 2, 2500, 3],
        [2, distances.far * 2, 500, 1],
      ]) {
        detail(distance, true, 3)
        const model = skin.object.getObjectByName('cyber-lod' + level)!
        expect(model.visible).toBe(true)
        const stats = countStats(skin.object)
        console.info(
          `Cyber ${config} LOD${level} solar ${skin.solarFold}, draws ${stats.drawCalls}, triangles ${stats.triangles}`
        )
        expect(stats.triangles).toBeGreaterThan(0)
        expect(stats.triangles).toBeLessThanOrEqual(triangles)
        expect(stats.drawCalls).toBeLessThanOrEqual(draws)
        if (config !== leviathan) continue
        const bounds = new T.Box3(),
          point = new T.Vector3()
        model.traverseVisible(m => {
          if (!(m instanceof T.Mesh)) return
          const p = m.geometry.attributes.position
          const end = Math.min(m.geometry.drawRange.count, p.count)
          for (let i = 0; i < end; i++) bounds.expandByPoint(point.fromBufferAttribute(p, i))
        })
        expect(bounds.max.z > skin.solar.cover.z1 + 1).toBe(open)
        expect(bounds.max.x > skin.solar.cover.half1 * 2).toBe(open)
      }
    }
  } finally {
    skin.dispose()
  }
})
