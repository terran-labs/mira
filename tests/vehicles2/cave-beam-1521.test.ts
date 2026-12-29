import { afterEach, expect, it } from 'vitest'
import { caveFloor, caveFalloff } from '../../src/world/terrain/caves/skyAccessParams'
import * as T from 'three/webgpu'
import { CONE_GAIN, createConeBatch, createConeHaze, SHAFT_CAP, writeVehicleCones } from '../../src/vehicles/effects/cones'
import { lampPoseFor } from '../../src/vehicles/effects/lamps'
import { setSkyAccessGrids, skyAccessHere } from '../../src/world/terrain/caves/skyAccessNodes'

afterEach(() => { setSkyAccessGrids([], 0) })

it('keeps the outdoor beam above a hall and the submerged shaft below it, without flooding the hall at night', ({ onTestFinished }) => {
  const mesh = createConeBatch(createConeHaze())
  onTestFinished(() => { mesh.geometry.dispose(); (mesh.material as T.Material).dispose() })
  const lamp = new T.Object3D()
  const colour = new T.Color(1, 1, 1)
  const eye = new T.Vector3(0, 2, 10)
  const beam = (height: number, exposure: number, wet = 0) => {
    lamp.position.set(0, height, 0)
    lamp.updateMatrixWorld(true)
    writeVehicleCones(mesh, 0, lamp, [lamp], colour, 1, new T.Matrix4(), eye, lampPoseFor('buggy'), [6], [wet, 0], [wet], exposure)
    return mesh.geometry.getAttribute('coneColour').getX(0)
  }
  const night = 7
  const open = beam(1, night), submerged = beam(1, night, 1)
  setSkyAccessGrids([{
    x: 0, z: 0, dirX: 1, dirZ: 0, s0: -1, t0: -1, ns: 3, nt: 3,
    baseY: 0, centreX: 0, centreZ: 0, radius: 2,
    d: new Float32Array(9).fill(80), roof: new Float32Array(9).fill(6),
  }], 0)
  expect(beam(8, night)).toBe(open)
  expect(beam(1, night, 1)).toBe(submerged)
  const inside = beam(1, night)
  expect(inside).toBeGreaterThan(0)
  expect(inside).toBeLessThan(beam(1, 1))
  expect(inside * CONE_GAIN * night).toBeLessThanOrEqual(SHAFT_CAP)
  const floor = caveFloor.value, falloff = caveFalloff.value
  onTestFinished(() => { caveFloor.value = floor; caveFalloff.value = falloff })
  caveFloor.value = 0
  caveFalloff.value = 1
  expect(skyAccessHere(0, 1, 0)).toBe(0)
  expect(beam(1, night)).toBeGreaterThan(0)
})
