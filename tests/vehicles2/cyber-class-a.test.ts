/** Offline only. No application import or request for the review model. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { CYBER_SHAPE } from '../../src/vehicles/cyber/shape'
import { roleOf, tyreBumpScale } from '../../src/vehicles/skins/showroom'
import { bakeMeshoptGeometry, parseMeshoptGlb } from '../../src/vehicles/skins/meshoptGlb'

it('decodes the staged Standard Cyber with micro-AO and fits each assembled LOD', async () => {
  const path = resolve(import.meta.dirname, '../../tools/models/class-a/cyber-base.glb')
  const { scene } = await parseMeshoptGlb(readFileSync(path))
  scene.updateMatrixWorld(true)
  // Bake quantized attributes before applying a skin's transforms, as Omega does.
  const source = new T.Group()
  let minAO = 1
  for (const node of scene.children) {
    const group = new T.Group()
    group.name = node.name
    source.add(group)
    node.traverse(part => {
      if (!(part instanceof T.Mesh)) return
      const geometry = bakeMeshoptGeometry(part)
      const { position, color } = geometry.attributes
      expect(color?.count, part.name).toBe(position.count)
      for (let i = 0; i < color.count; i++) minAO = Math.min(minAO, color.getX(i))
      group.add(new T.Mesh(geometry, part.material))
    })
  }
  expect(minAO).toBeLessThan(1)
  expect(minAO).toBeGreaterThan(0)
  for (const name of ['LOD0_Steel', 'LOD0_Cladding', 'LOD1', 'LOD2', 'Shared_Window', 'Wheel_Spin', 'Wheel_Caliper', 'Studio_Tread']) {
    expect(source.getObjectByName(name)?.children.length, name).toBeGreaterThan(0)
  }
  const box = (name: string) => new T.Box3().setFromObject(source.getObjectByName(name)!)
  expect(box('Shared_FrontLight').max.z).toBeLessThan(-2)
  expect(box('Shared_RearLight').min.z).toBeGreaterThan(2)
  // The studio blocks must never be part of the spinning shader carcass.
  // Look at the decoded crown in axle space, including both edges of the tire.
  const crown = (node: string) => {
    const radii: number[] = []
    source.getObjectByName(node)!.traverse(part => {
      if (!(part instanceof T.Mesh) || part.material.name !== 'CyberTyre') return
      const p = part.geometry.attributes.position
      for (let i = 0; i < p.count; i++) {
        const r = Math.hypot(p.getY(i), p.getZ(i))
        if (r > 0.4 && Math.abs(p.getX(i)) < 0.11) radii.push(r)
      }
    })
    expect(radii.length).toBeGreaterThan(0)
    return { inner: Math.min(...radii), outer: Math.max(...radii) }
  }
  const casing = crown('Wheel_Spin')
  const blocks = crown('Studio_Tread')
  expect(casing.outer - casing.inner).toBeLessThan(0.002)
  expect(blocks.inner).toBeLessThan(casing.outer)
  expect(blocks.outer).toBeGreaterThan(casing.outer)
  // A detached CPU fixture exercises the real batching, including four instances
  // near and the four procedural cylinders at both distance switches.
  const skin = new CyberSkin(CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.standard)
  try {
    expect(roleOf(skin.mapGlbMaterial('CyberTyre'))).toBe('tyre')
    expect(tyreBumpScale.value).toBe(1)
    skin.attachGlbAssets(source, source)
    const spin = skin.object.getObjectByName('cyber-wheel:spin') as T.InstancedMesh
    expect(spin.isInstancedMesh).toBe(true)
    const elements = (g: T.BufferGeometry) => g.index?.count ?? g.attributes.position.count
    let expected = 0
    source.getObjectByName('Wheel_Spin')!.traverse(part => {
      if (part instanceof T.Mesh) expected += elements(part.geometry)
    })
    // Batching strips mesh names. Count actual indices to catch an accidental
    // second layer even after Wheel_Spin and Studio_Tread would have merged.
    expect(elements(spin.geometry)).toBe(expected)
    // The articulated truck gets ten draws (PATTERN rule 4). Four are its
    // independent arm, spring, shaft and shock batches.
    for (const [level, maxTris, maxDraws] of [[0, 35000, 10], [1, 2500, 3], [2, 500, 1]]) {
      let triangles = 0, draws = 0
      const count = (o: T.Object3D) => {
        if (!(o instanceof T.Mesh)) return
        const g = o.geometry
        triangles += (g.index?.count ?? g.attributes.position.count) / 3 * (o instanceof T.InstancedMesh ? o.count : 1)
        draws += Array.isArray(o.material) ? g.groups.length : 1
      }
      skin.object.getObjectByName('cyber-lod' + level)!.traverse(count)
      if (level === 0) skin.object.getObjectByName('cyber-wheels')!.traverse(count)
      console.info(`Cyber LOD${level}: ${triangles} triangles, ${draws} mesh draws`)
      expect(triangles).toBeGreaterThan(0)
      expect(triangles).toBeLessThanOrEqual(maxTris)
      expect(draws).toBeLessThanOrEqual(maxDraws)
    }
  } finally {
    skin.dispose()
  }
})
