// The vehicle visibility arbiter (Vehicle.setHidden) and the round-world cull (roundCull.ts).
// Bugs they catch: the cull revealing a concealed arrival or a concealment ending reveal a
// culled vehicle; a vehicle drawn behind the camera on a round world; a nearby vehicle behind
// the camera vanishing while its shadow could still fall into view.
import { afterEach, describe, expect, it } from 'vitest'
import { DirectionalLight, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { curveParam, updateCurve } from '../../src/world/curve'
import { BEHIND_SLACK, RoundCull } from '../../src/vehicles/roundCull'
import { Vehicle, VehicleHidden } from '../../src/vehicles/Vehicle'
import { vehicleShadowFar } from '../../src/vehicles/skins/mergeStatic'

const SIZE = 4096
/** The arbiter's own methods on a bare stand-in: Vehicle itself needs a physics world. */
function standIn() {
  // The matrix walk records whether the parts' matrices are skipped (matrixWalk.ts): only for the cull.
  const culled: boolean[] = []
  // Made from the prototype so the arbiter's own helpers are there, as they are on a real vehicle;
  // no body mount is held (unseenWork is empty), so a change of visibility has nothing to release.
  const v = Object.assign(Object.create(Vehicle.prototype), {
    hiddenReasons: 0, object: { visible: true }, matrixWalk: { setCulled: (c: boolean) => culled.push(c) }, unseenWork: [],
  }) as unknown as Vehicle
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

describe('round-world cull and the shadow light', () => {
  /** A scene whose shadow light travels along `d` (from its position toward its target). */
  function lit(d: [number, number, number]) {
    const scene = new Scene(), light = new DirectionalLight()
    light.castShadow = true
    light.position.set(-d[0] * 500, -d[1] * 500, -d[2] * 500)
    scene.add(light, light.target)
    scene.updateMatrixWorld()
    return scene
  }
  // Just behind the camera (which looks along -z), well within shadow reach.
  const behind = { x: 3, y: 20, z: Math.min(25, vehicleShadowFar.value - 5) }

  it('skips a vehicle behind the camera within shadow reach when the light travels against the view', () => {
    const camera = roundCamera(), cull = new RoundCull()
    cull.begin(camera, lit([0, -0.5, 0.87]))
    expect(cull.hidden(behind)).toBe(true)
    // Still drawn ahead, whatever the light.
    expect(cull.hidden({ x: 0, y: 20, z: -30 })).toBe(false)
  })

  it('keeps it when its shadow could be thrown forward, overhead included, and without a scene', () => {
    const camera = roundCamera(), cull = new RoundCull()
    cull.begin(camera, lit([0, -0.5, -0.87]))
    expect(cull.hidden(behind)).toBe(false)
    // Straight down, with the camera pitched down: going down the ray goes forward.
    camera.lookAt(0, 10, -40); camera.updateMatrixWorld()
    cull.begin(camera, lit([0, -1, 0]))
    expect(cull.hidden(behind)).toBe(false)
    camera.lookAt(0, 20, -1); camera.updateMatrixWorld()
    cull.begin(camera)
    expect(cull.hidden(behind)).toBe(false)
  })

  it('skips only vehicles whose every shadow point lies behind the camera plane', () => {
    const camera = roundCamera(), cull = new RoundCull(), look = new Vector3()
    let seed = 5
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
    let culledNear = 0
    for (let trial = 0; trial < 400; trial++) {
      camera.position.set(0, 20, 0)
      camera.lookAt((rand() - 0.5) * 2, 20 + (rand() - 0.6) * 1.5, -1); camera.updateMatrixWorld()
      updateCurve(camera.position, SIZE)
      const d = new Vector3((rand() - 0.5) * 2, -0.05 - rand(), (rand() - 0.5) * 2).normalize()
      cull.begin(camera, lit([d.x, d.y, d.z]))
      camera.getWorldDirection(look)
      const p = { x: (rand() - 0.5) * 80, y: 20 + (rand() - 0.5) * 30, z: (rand() - 0.5) * 80 }
      if (!cull.hidden(p)) continue
      const near = Math.hypot(p.x, p.y - 20, p.z) <= vehicleShadowFar.value
      if (!near) continue
      culledNear++
      // Any point of a body within BEHIND_SLACK of p, carried any distance along the light.
      for (let k = 0; k < 20; k++) {
        const o = new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).setLength(BEHIND_SLACK * 0.99 * rand())
        const q = new Vector3(p.x, p.y, p.z).add(o).addScaledVector(d, rand() * 500)
        expect(q.sub(camera.position).dot(look)).toBeLessThan(0)
      }
    }
    expect(culledNear).toBeGreaterThan(20)
  })
})
