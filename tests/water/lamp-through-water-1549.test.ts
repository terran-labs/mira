/**
 * The headlights' patch on a lake or sea bed is added to the picture after the water's haze, so it takes the water's
 * loss itself (#1549). Without it the bed under phone lamps is a flat yellow sheet at any distance.
 */
import { afterEach, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { LAMP_POSES } from '../../src/vehicles/effects/lamps'
import { GroundPools } from '../../src/vehicles/effects/pools'
import { cameraInPocket, cameraInWater } from '../../src/world/water/daylight'
import { lampLightThroughWater, resetWaterSight, waterSight } from '../../src/world/water/sight'

afterEach(() => { cameraInWater.value = cameraInPocket.value = 0; resetWaterSight() })
const teal = () => { waterSight.extinction = .06; waterSight.hue = [.2, .9, 1] }

it('leaves light at the eye whole, and takes red first and then all of it with distance', () => {
  teal()
  const at = (metres: number) => { const out: [number, number, number] = [0, 0, 0]; lampLightThroughWater(metres, 0, out); return out }
  for (const c of at(0)) expect(c).toBeCloseTo(1, 6)
  let before = at(0)
  for (const metres of [5, 10, 20, 40]) {
    const now = at(metres)
    now.forEach((c, k) => expect(c).toBeLessThan(before[k]!))
    expect(now[0] / now[2]).toBeLessThan(before[0] / before[2])
    before = now
  }
  for (const c of at(200)) expect(c).toBeLessThan(1e-4)
})

it('colours the lit bed only for a camera in that water', () => {
  teal()
  const object = new T.Object3D(); object.position.set(0, 1, 0); object.updateMatrixWorld(true)
  const camera = new T.Vector3(0, 4, 8)
  const lit = (inWater: number, inPocket: number) => {
    cameraInWater.value = inWater; cameraInPocket.value = inPocket
    const pools = new GroundPools(1)
    pools.update([{ object, pose: LAMP_POSES.buggy, size: 1, strength: .125, local: true }], camera, () => 20, (_x, _z, out) => { out.r = out.g = out.b = .2 }, 4, 0, () => 0)
    const g = pools.mesh.geometry, tint = g.getAttribute('poolTint'), at = g.getAttribute('position'), index = g.getIndex()!
    const corners = Array.from({ length: g.drawRange.count }, (_, k) => index.getX(k)).map(i => ({ far: Math.hypot(at.getX(i) - camera.x, at.getZ(i) - camera.z), r: tint.getX(i), b: tint.getZ(i) }))
    pools.dispose()
    return corners
  }
  const above = lit(0, 0), inside = lit(1, 0)
  expect(above.length).toBeGreaterThan(0)
  expect(lit(1, 1)).toEqual(above) // a seabed dome's air: the water outside is drawn over the bed
  expect(above.every(c => c.r === c.b)).toBe(true)
  const changed = inside.filter((c, k) => c.b < above[k]!.b)
  expect(changed.length).toBeGreaterThan(0)
  expect(changed.every(c => c.r < c.b)).toBe(true)
})
