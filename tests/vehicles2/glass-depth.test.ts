import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { loadCyberShape } from '../../src/vehicles/cyber/stockBase'
import { RideVehicleLook } from '../../src/vehicles/effects/rideVisibility'
import { OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { applySharedPlainShowroom } from '../../src/vehicles/skins/sharedPlain'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { isWaterHalfMaterial, resetWaterSplitSurface, setWaterSplitSurface, syncWaterHalves } from '../../src/world/water/sideOfSurface'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

type TruckGlass = T.Mesh<T.BufferGeometry, T.Material>

const trucks = [
  ['Omega', async () => {
    const [base, delta] = await loadOmegaShape(0)
    const body = new OmegaBody()
    body.attachGlb(base, delta)
    return body
  }],
  ['Cyber', async () => {
    const [base, delta, wheels] = await loadCyberShape(0)
    if (!wheels) throw new Error('Cyber running gear is missing')
    const skin = new CyberSkin(CYBER_WHEELS)
    skin.attachGlbAssets(base, wheels, delta)
    return skin
  }],
] as const

function expectSplit(pane: TruckGlass, far: TruckGlass, label: string) {
  expect(pane.material.transparent, label).toBe(true)
  expect(pane.material.depthWrite, label).toBe(false)
  expect(pane.material.userData.cloudedTransparency, label).toBe(true)
  expect(isWaterHalfMaterial(pane.material), label).toBe(true)
  expect(far.material, label).toBe(pane.material)
  expect(far.renderOrder, label).toBeLessThan(WATER_RENDER_ORDER)
  expect(pane.renderOrder, label).toBeGreaterThan(WATER_RENDER_ORDER)
}

it.each(trucks)('%s mounted glass retains water and cloud depth through showroom tiers and Ride fading', async (name, mount) => {
  const truck = await mount()
  const previousTier = vehicleShading.value
  const panes: TruckGlass[] = []
  truck.object.traverse(object => {
    if (object instanceof T.Mesh && object.material instanceof T.Material && object.material.userData.glass) {
      panes.push(object as TruckGlass)
    }
  })
  setWaterSplitSurface(true, 0, false)
  const detach = applySharedPlainShowroom(truck.object)
  // Ride selects the vehicle root above the mounted body. OmegaBody's own cockpit
  // flag belongs to the stand-alone model viewer and must not select the Ride mode.
  const vehicleRoot = new T.Group()
  vehicleRoot.add(truck.object)
  const ride = new RideVehicleLook()
  try {
    expect(panes.length, name).toBeGreaterThan(0)
    const pairs = panes.map(pane => {
      const far = pane.children.find(child => child instanceof T.Mesh && child.userData.waterFarHalf)
      if (!far) throw new Error(`Missing water half for ${name} ${pane.name}`)
      return { pane, far: far as TruckGlass }
    })

    for (const tier of [0, 1, 2, 3, 0]) {
      params.set(vehicleShading.def.id, tier)
      syncWaterHalves()
      for (const { pane, far } of pairs) expectSplit(pane, far, `${name} ${pane.name} tier ${tier}`)
    }

    // With the exterior Ride view, both halves of the ride-hidden cabin must leave the scene.
    const hidden = pairs.find(({ pane }) => pane.userData.hideInRide)
    if (!hidden) throw new Error(`Missing Ride-hidden glass for ${name}`)
    ride.select({ object: vehicleRoot })
    ride.apply(80)
    expect(hidden.pane.layers.mask).toBe(0)
    expect(hidden.far.layers.mask).toBe(0)
    ride.restore()

    // The cockpit flag keeps the cabin in the normal scene and exercises its transparent fade.
    vehicleRoot.userData.cockpit = true
    ride.apply(80)
    syncWaterHalves()
    expectSplit(hidden.pane, hidden.far, `${name} Ride tier zero`)
    if (hidden.pane.material instanceof T.NodeMaterial) {
      for (const [backend, builder] of [['wgsl', T.WGSLNodeBuilder], ['glsl', T.GLSLNodeBuilder]] as const) {
        const shader = buildStages(hidden.pane, builder)
        expect(shaderScopeErrors(shader.vertex, shader.fragment, backend), `${name} Ride ${backend}`).toEqual([])
      }
    } else {
      throw new Error(`Missing node material on ${name} Ride glass`)
    }
  } finally {
    ride.dispose()
    detach()
    truck.dispose()
    params.set(vehicleShading.def.id, previousTier)
    resetWaterSplitSurface()
  }
})
