import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { countStats } from '../../src/dev/vehicleLab/logic'
import { Cyber, cyberBuildFor } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { loadCyberShape } from '../../src/vehicles/cyber/stockBase'
import { lampPoseFor } from '../../src/vehicles/effects/lamps'
import { loadTrackPod } from '../../src/vehicles/trackPod'

const { knobby, tracks, leviathan } = CYBER_CONFIG

it.each([knobby, tracks, leviathan])('keeps the cables and road beams on the actual fittings of Cyber %i', async config => {
  const spec = cyberBuildFor(config)
  const [base, delta, wheels] = await loadCyberShape(config)
  const skin = new CyberSkin(spec.wheels, spec.shape, config)
  try {
    skin.attachGlbAssets(base, wheels ?? (await loadTrackPod()), delta)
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
    expect(hit(front.x, front.y, -1)).toBeCloseTo(front.z, 3)
    expect(hit(rear.x, rear.y, 1)).toBeCloseTo(rear.z, 3)
    const pose = lampPoseFor('cyber', config)
    for (const side of [-1, 1]) {
      const gap = hit(side * pose.x, pose.y, -1) - pose.z
      expect(gap).toBeGreaterThanOrEqual(0)
      expect(gap).toBeLessThan(0.015)
    }
    expect(skin.mapGlbMaterial('CyberGlass').side).toBe(T.FrontSide)
    expect(base.getObjectByName('Shared_Thruster')).toBeUndefined()
    expect(spec.hasThrusters).toBe(false)

    // Count the mounted body, glass passes, all moving instances and closed cover.
    const gear = skin.object.getObjectByName('cyber-wheels')!
    for (const [level, triangles, draws] of [
      [0, 35000, 10],
      [1, 2500, 3],
      [2, 500, 1],
    ]) {
      gear.visible = level === 0
      for (let i = 0; i < 3; i++) skin.object.getObjectByName('cyber-lod' + i)!.visible = i === level
      const stats = countStats(skin.object)
      console.info(`Cyber ${config} LOD${level} draws ${stats.drawCalls}, triangles ${stats.triangles}`)
      expect(stats.triangles).toBeGreaterThan(0)
      expect(stats.triangles).toBeLessThanOrEqual(triangles)
      expect(stats.drawCalls).toBeLessThanOrEqual(draws)
    }
  } finally {
    skin.dispose()
  }
})
