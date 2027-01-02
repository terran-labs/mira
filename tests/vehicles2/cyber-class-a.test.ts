/** Exercise the same decoder, source bake and draw cache as browser entry. */
import { countStats } from '../../src/dev/vehicleLab/logic'
import { cyberSource } from '../../src/vehicles/cyber/cyberAsset'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { lampPoseFor } from '../../src/vehicles/effects/lamps'
import { CYBER_SHAPE, CYBER_HALF_LENGTH, CYBER_THRUSTER_SPEC } from '../../src/vehicles/cyber/shape'
import { roleOf, tyreBumpScale } from '../../src/vehicles/skins/showroom'
import { parseMeshoptGlb } from '../../src/vehicles/skins/meshoptGlb'

it('decodes the shipped Cyber Rocketman with micro-AO and fits each assembled LOD', async () => {
  const path = resolve(import.meta.dirname, '../../src/vehicles/cyber/meshes/cyber-base.glb')
  const { scene } = await parseMeshoptGlb(readFileSync(path))
  expect(scene.getObjectByName('Studio_Tread')).toBeUndefined()
  const source = await cyberSource(scene)
  for (const name of ['LOD0_Steel', 'LOD0_Cladding', 'LOD1', 'LOD2', 'Shared_Window', 'Wheel_Spin', 'Wheel_Caliper']) {
    expect(source.getObjectByName(name)?.children.length, name).toBeGreaterThan(0)
  }
  const box = (name: string) => new T.Box3().setFromObject(source.getObjectByName(name)!)
  // The complete cladding must stay between the fender edges, including
  // any hardware near the quarter lights.
  const shell = box('LOD0_Cladding')
  const halfWidth = Math.max(...CYBER_SHAPE.stations.map(s => s.belt[0]))
  expect(Math.max(-shell.min.x, shell.max.x)).toBeLessThanOrEqual(halfWidth + 0.001)
  expect(box('Shared_FrontLight').max.z).toBeLessThan(-2)
  expect(box('Shared_RearLight').min.z).toBeGreaterThan(2)
  // Cast into the decoded faces in drawing coordinates. A winch behind
  // the fascia or a hitch floating behind the bumper would detach the cord.
  const faceZ = (part: string, x: number, y: number, side: number) => {
    const ray = new T.Raycaster(new T.Vector3(x, y, 4 * side), new T.Vector3(0, 0, -side))
    const [hit] = ray.intersectObject(source.getObjectByName(part)!, true)
    expect(hit, part).toBeDefined()
    return hit.point.z
  }
  expect(faceZ('LOD0_Cladding', 0, 0.535, -1)).toBeCloseTo(-CYBER_HALF_LENGTH, 3)
  expect(faceZ('LOD0_Cladding', 0, 0.4125, 1)).toBeCloseTo(CYBER_HALF_LENGTH - 0.012, 3)
  // Cast along the actual exhaust axes. The center must see down into a
  // throat, with the exit ring on the emitter plane in all four quadrants.
  const { rear, retro, yaw } = CYBER_THRUSTER_SPEC
  const bumper = source.getObjectByName('LOD0_Cladding')!
  for (const port of [...rear, ...retro, ...yaw]) {
    const inward = new T.Vector3(...port.dir)
    const center = new T.Vector3(port.x, port.y + CYBER_SHAPE.ground, port.z)
    const up = new T.Vector3(0, 1, 0), across = inward.clone().cross(up)
    const depth = (offset: T.Vector3) => {
      const origin = center.clone().add(offset).addScaledVector(inward, -1)
      const [hit] = new T.Raycaster(origin, inward).intersectObject(bumper, true)
      expect(hit, `No bumper at ${center.toArray()}`).toBeDefined()
      return hit.distance - 1
    }
    expect(depth(new T.Vector3())).toBeGreaterThan(port.r)
    for (const axis of [up, across]) for (const sign of [-1, 1]) {
      expect(Math.abs(depth(axis.clone().multiplyScalar(sign * port.r)))).toBeLessThan(0.001)
    }
  }
  const lamp = lampPoseFor('cyber')
  for (const sign of [-1, 1]) {
    const lens = faceZ('Shared_FrontLight', sign * lamp.x, lamp.y + CYBER_SHAPE.ground, -1)
    expect(lens - lamp.z).toBeGreaterThanOrEqual(0)
    expect(lens - lamp.z).toBeLessThan(0.015)
  }
  // The studio blocks must never be part of the spinning shader carcass.
  // Look at the decoded crown in axle space, including both edges of the tire.
  const crown = (node: string) => {
    const radii: number[] = []
    let outerEdge = 0
    source.getObjectByName(node)!.traverse(part => {
      if (!(part instanceof T.Mesh) || part.material.name !== 'CyberTyre') return
      const p = part.geometry.attributes.position
      for (let i = 0; i < p.count; i++) {
        const r = Math.hypot(p.getY(i), p.getZ(i))
        if (r > 0.4 && Math.abs(p.getX(i)) < 0.11) radii.push(r)
        if (r >= CYBER_SHAPE.wheelRadius - 0.002) outerEdge = Math.max(outerEdge, Math.abs(p.getX(i)))
      }
    })
    expect(radii.length).toBeGreaterThan(0)
    return { outerEdge, inner: Math.min(...radii), outer: Math.max(...radii) }
  }
  const casing = crown('Wheel_Spin')
  // The rounded sidewall bulges beyond the flare. The actual contact patch
  // must stay under the arch, even after the packed tire is mounted.
  expect(casing.outerEdge).toBeGreaterThan(0)
  expect(CYBER_SHAPE.hub.x + casing.outerEdge).toBeLessThanOrEqual(box('LOD0_Cladding').max.x)
  // Allow one tenth of a millimetre for the packed position grid.
  expect(Math.abs(casing.outer - CYBER_SHAPE.wheelRadius)).toBeLessThan(0.0001)
  expect(casing.outer - casing.inner).toBeLessThan(0.002)
  // A detached CPU fixture exercises the real batching, including four instances
  // near and the four procedural cylinders at both distance switches.
  const skin = new CyberSkin(CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.standard)
  try {
    expect(roleOf(skin.mapGlbMaterial('CyberTyre'))).toBe('tyre')
    expect(tyreBumpScale.value).toBe(1)
    skin.attachGlbAssets(source, source)
    const spin = skin.object.getObjectByName('cyber-wheel:spin') as T.InstancedMesh
    expect(spin.isInstancedMesh).toBe(true)
    expect(spin.geometry.attributes.color.count).toBe(spin.geometry.attributes.position.count)
    const assertShading = (truck: CyberSkin) => {
      for (const level of [0, 1, 2]) {
        const body = truck.object.getObjectByName('cyber-lod' + level)!
        const packed = body.children.find(o => o instanceof T.Mesh && mergedSurfaces.has(o.material)) as T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>
        const { color, position } = packed.geometry.attributes
        expect(color.count).toBe(position.count)
        expect(packed.material.vertexColors).toBe(true)
        let min = 1
        for (let i = 0; i < color.count; i++) min = Math.min(min, color.getX(i))
        expect(min).toBeGreaterThan(0)
        if (!level) expect(min).toBeLessThan(1)
      }
    }
    assertShading(skin)
    const other = new CyberSkin(CYBER_WHEELS)
    try {
      other.attachGlbAssets(source, source)
      assertShading(other)
      const strip = other.mapGlbMaterial('CyberRunningLamp')
      const stops = other.mapGlbMaterial('CyberTailLamp')
      for (const night of [0, 1]) {
        other.setLights(false, true, night)
        const idle = stops.emissive.r
        expect(strip.emissive.r).toBeGreaterThan(idle)
        other.setLights(true, true, night)
        expect(stops.emissive.r).toBeGreaterThan(strip.emissive.r)
        expect(stops.emissive.r).toBeGreaterThan(idle)
      }
      other.setLights(true, true)
      expect(other.tailGlow.r).toBeGreaterThan(skin.tailGlow.r)
    } finally {
      other.dispose()
    }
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
      // Include the glass back pass if the closed panes ever become double sided.
      const body = skin.object.getObjectByName('cyber-lod' + level)!
      body.visible = true
      const stats = countStats(body)
      if (level === 0) {
        const wheels = skin.object.getObjectByName('cyber-wheels')!
        wheels.visible = true
        const runningGear = countStats(wheels)
        stats.triangles += runningGear.triangles
        stats.drawCalls += runningGear.drawCalls
      }
      console.info(`Cyber LOD${level}: ${stats.triangles} triangles, ${stats.drawCalls} draws`)
      expect(stats.triangles).toBeGreaterThan(0)
      expect(stats.triangles).toBeLessThanOrEqual(maxTris)
      expect(stats.drawCalls).toBeLessThanOrEqual(maxDraws)
    }
  } finally {
    skin.dispose()
  }
})
