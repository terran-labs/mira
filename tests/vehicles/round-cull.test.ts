// The vehicle visibility arbiter (Vehicle.setHidden) and the round-world cull (roundCull.ts).
// Bugs they catch: the cull revealing a concealed arrival or a concealment ending reveal a
// culled vehicle; a vehicle drawn behind the camera on a round world; a nearby vehicle behind
// the camera vanishing while its shadow could still fall into view.
import { afterEach, describe, expect, it } from 'vitest'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { curveParam, updateCurve } from '../../src/world/curve'
import { RoundCull } from '../../src/vehicles/roundCull'
import { Vehicle, VehicleHidden } from '../../src/vehicles/Vehicle'
import { vehicleShadowFar } from '../../src/vehicles/skins/mergeStatic'

const SIZE = 4096
/** The arbiter's own methods on a bare stand-in: Vehicle itself needs a physics world. */
function standIn() {
  // The matrix walk records whether the parts' matrices are skipped (matrixWalk.ts): only for the cull.
  const culled: boolean[] = []
  const v = { hiddenReasons: 0, object: { visible: true }, matrixWalk: { setCulled: (c: boolean) => culled.push(c) } } as unknown as Vehicle
  return {
    v, culled,
    hide: (reason: VehicleHidden, hidden: boolean) => Vehicle.prototype.setHidden.call(v, reason, hidden),
    clear: () => Vehicle.prototype.clearHidden.call(v),
    by: () => Object.getOwnPropertyDescriptor(Vehicle.prototype, 'hiddenBy')!.get!.call(v) as number,
  }
}
/** A camera at the origin, 20 m up, looking along -z, with the round world's state updated for it. */
function roundCamera(curve = 1): PerspectiveCamera {
  curveParam.value = curve
  const camera = new PerspectiveCamera(60, 1, 0.1, 20000)
  camera.position.set(0, 20, 0)
  camera.lookAt(0, 20, -1)
  camera.updateMatrixWorld()
  updateCurve(camera.position, SIZE)
  return camera
}

afterEach(() => {
  curveParam.value = curveParam.def.default
  params.set(vehicleShadowFar.def.id, vehicleShadowFar.def.default)
  params.set('gfx.shadowQuality', params.get('gfx.shadowQuality')!.def.default)
})

describe('vehicle visibility arbiter', () => {
  it('shows a vehicle only when no reason hides it, whatever order reasons come and go', () => {
    const { v, hide, by, culled } = standIn()
    hide(VehicleHidden.conceal, true)
    expect(culled.at(-1)).toBe(false) // a concealed arrival keeps its matrices: its ghost copies them
    hide(VehicleHidden.cull, true)
    expect(culled.at(-1)).toBe(true)
    hide(VehicleHidden.cull, false)
    expect(culled.at(-1)).toBe(false)
    expect(v.object.visible).toBe(false) // the cull ending does not reveal a concealed arrival
    hide(VehicleHidden.conceal, false)
    expect(v.object.visible).toBe(true)
    hide(VehicleHidden.cull, true)
    hide(VehicleHidden.conceal, true)
    hide(VehicleHidden.conceal, false)
    expect(v.object.visible).toBe(false) // the concealment ending does not reveal a culled vehicle
    expect(by()).toBe(VehicleHidden.cull)
  })

  it('clears every reason for a model given out again', () => {
    const { v, hide, clear, by } = standIn()
    hide(VehicleHidden.cull, true); hide(VehicleHidden.conceal, true)
    clear()
    expect(v.object.visible).toBe(true)
    expect(by()).toBe(0)
  })
})

describe('round-world cull', () => {
  it('hides nothing on a flat world', () => {
    const camera = roundCamera(0), cull = new RoundCull()
    cull.begin(camera)
    expect(cull.hidden({ x: 0, y: 20, z: 500 })).toBe(false)
  })

  it('hides a vehicle behind the camera beyond the slack and shadow reach, and keeps one in front', () => {
    const camera = roundCamera(), cull = new RoundCull()
    cull.begin(camera)
    expect(cull.hidden({ x: 0, y: 20, z: -30 })).toBe(false)
    expect(cull.hidden({ x: 0, y: 20, z: 5 })).toBe(false)
    expect(cull.hidden({ x: 0, y: 20, z: vehicleShadowFar.value + 20 })).toBe(true)
  })

  it('keeps a vehicle just behind the camera while its shadow could reach the view, not without shadows', () => {
    const camera = roundCamera(), cull = new RoundCull()
    const behind = { x: 0, y: 20, z: Math.min(30, vehicleShadowFar.value - 5) }
    cull.begin(camera)
    expect(cull.hidden(behind)).toBe(false)
    params.set('gfx.shadowQuality', 0)
    cull.begin(camera)
    expect(cull.hidden(behind)).toBe(true)
  })

  it('hides a vehicle far off to the side of the view but not one ahead at the same distance', () => {
    const camera = roundCamera(), cull = new RoundCull()
    cull.begin(camera)
    expect(cull.hidden({ x: 300, y: 20, z: -20 })).toBe(true)
    expect(cull.hidden({ x: 20, y: 20, z: -300 })).toBe(false)
  })
})
