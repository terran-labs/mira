// A remote vehicle far away wears its plain set with double-sided opaque parts faced forward
// (skins/showroom.ts faceForward). Bugs it catches: the player's own vehicle at shading 0, or a
// near remote one, losing a nozzle's inner faces; glass or glow faced forward; a faced copy left
// undecorated (so it would neither glow in lava nor share the plain shader).
import { afterEach, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { createLiquidState } from '../../src/vehicles/lava'
import { vehicleDecoration } from '../../src/vehicles/skins/decoration'
import type { VehicleDetail } from '../../src/vehicles/skins/mergeStatic'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'

afterEach(() => { params.set(vehicleShading.def.id, vehicleShading.def.default) })

function craft() {
  const owner = new T.Group(), root = new T.Group()
  owner.userData.vehicleHeat = createLiquidState()
  const callbacks = new Set<VehicleDetail>()
  owner.userData.registerVehicleDetail = (fn: VehicleDetail) => { callbacks.add(fn); return () => callbacks.delete(fn) }
  const petal = new T.Mesh(new T.BoxGeometry(), setRole(new T.MeshStandardMaterial({ color: 0xc0c8d0, metalness: 1, roughness: .14, side: T.DoubleSide }), 'chrome'))
  const hull = new T.Mesh(new T.BoxGeometry(), setRole(new T.MeshStandardMaterial({ color: 0x3355aa }), 'paint'))
  const glass = new T.Mesh(new T.BoxGeometry(), setRole(new T.MeshStandardMaterial({ transparent: true, opacity: .4, side: T.DoubleSide }), 'glass'))
  root.add(petal, hull, glass); owner.add(root)
  const dispose = applyShowroom(root, vehicleDecoration)
  const at = (distance: number, remote: boolean) => callbacks.forEach(fn => fn(distance, remote, 2))
  return { petal, hull, glass, at, dispose }
}

it('faces a remote vehicle\'s double-sided parts forward only far away, decorated as the plain set is', () => {
  params.set(vehicleShading.def.id, 0)
  const { petal, hull, glass, at, dispose } = craft()
  try {
    at(5, false)
    expect((petal.material as T.Material).side).toBe(T.DoubleSide)
    const plainHull = hull.material
    at(200, true)
    const faced = petal.material as unknown as T.MeshStandardNodeMaterial
    expect(faced.side).toBe(T.FrontSide)
    // Dressed as the plain set: lava glow (emission) and the wet film (colour) are on it.
    expect(faced.emissiveNode).toBeTruthy()
    expect(faced.colorNode).toBeTruthy()
    expect(hull.material).toBe(plainHull)
    expect((glass.material as T.Material).side).toBe(T.DoubleSide)
    // Back near: the double-sided plain material again; far again: the same faced copy.
    at(5, true)
    expect((petal.material as T.Material).side).toBe(T.DoubleSide)
    at(200, true)
    expect(petal.material).toBe(faced)
  } finally { dispose() }
})
