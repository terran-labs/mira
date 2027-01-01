import * as T from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { DEFAULT_SKIN, DEFAULT_TRIM } from '../../shared/protocol'
import { vehicleShading } from '../../src/core/quality'
import { createLiquidState } from '../../src/vehicles/lava'
import { OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { applySharedPlainShowroom } from '../../src/vehicles/skins/sharedPlain'
import { showroomSourcesOf } from '../../src/vehicles/skins/showroom'
import { SIGNATURE_TINTS } from '../../src/vehicles/tints'

// Run the shared colour uniforms for this draw, as in showroom.test.ts. The
// head reads the palette in the vertex stage and the suit in the fragment stage.
function packedColours(mesh: T.Mesh): number[] {
  const material = mesh.material as T.MeshStandardNodeMaterial
  expect(material.userData.ownNightLook).toBe(true)
  expect(material.emissiveNode).toBeTruthy()
  const matrices = new Set<T.Matrix4>()
  const frame = Object.assign(new T.NodeFrame(), { object: mesh })
  material.colorNode!.traverse(node => {
    if (node.updateType === 'object') node.update(frame)
    if ('value' in node && node.value instanceof T.Matrix4) matrices.add(node.value)
  })
  const colours: number[] = []
  for (const matrix of matrices) {
    for (let i = 0; i < 16; i += 4) colours.push(new T.Color().fromArray(matrix.elements, i).getHex())
  }
  return colours
}

describe('Omega driver palette (#1370)', () => {
  it.each([2, 3])('keeps stock Rey and live custom skin colours in night shading tier %i', tier => {
    const prior = vehicleShading.value
    const truck = new OmegaBody(), walker = new ReyRig()
    const stock = SIGNATURE_TINTS.omega
    let restore: (() => void) | undefined
    try {
      // The paint can arrive while the loading proxy is still in the seat.
      truck.setColors(stock.body, stock.accent, DEFAULT_TRIM)
      truck.mountDriver()
      walker.setColors('#1768b4', '#49e6ff', DEFAULT_TRIM)
      params.set(vehicleShading.def.id, tier)
      const root = new T.Group()
      root.userData.vehicleHeat = createLiquidState()
      root.add(truck.object, walker.object)
      restore = applySharedPlainShowroom(root, { metallicPaint: true })
      const colours = (mesh: T.Mesh) => showroomSourcesOf(mesh)!.map(s => s.color.getHex())
      for (const name of ['rey-sculpt-head', 'rey-sculpt-body']) {
        const seated = truck.driver.object.getObjectByName(name) as T.Mesh
        const standing = walker.object.getObjectByName(name) as T.Mesh
        const original = colours(standing)
        expect(colours(seated)).toEqual(original)

        // Locate skin by a chosen tint so a palette reorder never invalidates this check.
        expect(original).toContain(0xef7719)
        truck.setColors('#1f4b8e', '#bb2211', '#000000')
        expect(colours(seated)).toContain(0xef7719)
        truck.setColors('#1f4b8e', '#bb2211', '#000000', '#49e6ff')
        const skin = colours(seated).indexOf(0x49e6ff)
        expect(skin).toBeGreaterThanOrEqual(0)
        expect(packedColours(seated)).toContain(0x49e6ff)
        expect(packedColours(standing)).toContain(original[skin])

        truck.setColors('#1f4b8e', stock.accent)
        expect(colours(seated)[skin]).toBe(0x49e6ff)
        walker.setColors('#1f4b8e', stock.accent, '#777777', '#49e6ff')
        expect(colours(standing)[skin]).toBe(0x49e6ff)
        walker.setColors('#1768b4', '#49e6ff', DEFAULT_TRIM, DEFAULT_SKIN)
        truck.setColors(stock.body, stock.accent, DEFAULT_TRIM, DEFAULT_SKIN)
        expect(colours(seated)).toEqual(original)
        expect(packedColours(seated)).toContain(original[skin])
        expect(packedColours(seated)).not.toContain(0x49e6ff)
      }
    } finally {
      restore?.()
      params.set(vehicleShading.def.id, prior)
      walker.dispose()
      truck.dispose()
    }
  })
})
