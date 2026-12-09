/**
 * Invariants for the Omega's sculpted meshes (#451), public/models/vehicles/omega-*.glb, as the
 * game mounts them (src/vehicles/omega/omegaGlb.ts, OmegaBody.attachGlb, Omega.mountSculpted).
 * Headless Node keeps the box build, so each file is read from disk and mounted by hand here.
 * Each assertion names the bug it would catch.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { initPhysics } from '../../src/core/physics'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { DROP_GLASS, OMEGA_GLBS, OMEGA_GLB_MATERIALS, omegaGlbRoofPose } from '../../src/vehicles/omega/omegaGlb'
import { OMEGA_BUILDS } from '../../src/vehicles/omega/omegaChassis'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { harness } from './harness'

beforeAll(initPhysics)

const PUBLIC_ROOT = path.resolve(__dirname, '../../public')
const NODES = ['omega-body', 'omega-drop-glass', 'omega-roof', 'omega-steering', 'omega-wheel', 'omega-lod1', 'omega-lod2']
const FILES = OMEGA_BUILDS.map(b => [b.name, b.id, OMEGA_GLBS[b.id]] as const)

function fileOf(url: string): string { return path.join(PUBLIC_ROOT, url.replace(/^\//, '')) }
function glbJson(url: string): { images?: unknown[]; textures?: unknown[]; extensionsRequired?: string[]; nodes: { name: string; rotation?: number[]; scale?: number[] }[] } {
  const buf = fs.readFileSync(fileOf(url))
  expect(buf.readUInt32LE(0)).toBe(0x46546c67)
  return JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8'))
}
function parse(url: string): Promise<GLTF> {
  const buf = fs.readFileSync(fileOf(url))
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  return new Promise((resolve, reject) => new GLTFLoader().parse(ab, '', resolve, reject))
}
function triangles(root: THREE.Object3D): number {
  let n = 0
  root.traverse(o => { if (o instanceof THREE.Mesh) n += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3 })
  return n
}
/** The mean z, in the truck's frame, of every vertex drawn in source material `material`, wherever it was merged to. */
function meanZ(root: THREE.Object3D, material: THREE.Material): number {
  root.updateWorldMatrix(true, true)
  let sum = 0, count = 0
  const v = new THREE.Vector3(), inverse = root.matrixWorld.clone().invert()
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh) || !o.visible) return
    const sources = mergedSurfaces.get(o.material as THREE.Material)
    const index = sources ? sources.indexOf(material as THREE.MeshStandardMaterial) : (o.material === material ? 0 : -1)
    if (index < 0) return
    const p = o.geometry.attributes.position, id = sources ? o.geometry.attributes.surfaceId : null
    for (let i = 0; i < p.count; i++) {
      if (id && Math.round(id.getX(i)) !== index) continue
      v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).applyMatrix4(inverse)
      sum += v.z; count++
    }
  })
  expect(count).toBeGreaterThan(0)
  return sum / count
}

describe('Omega sculpted meshes on disk', () => {
  it.each(FILES)('%s: no images, textures or Draco', (_name, _id, url) => {
    // Bug caught: a re-export embeds a bitmap or needs the Draco decoder, an extra request on every phone.
    const json = glbJson(url)
    expect(json.images ?? []).toHaveLength(0)
    expect(json.textures ?? []).toHaveLength(0)
    expect(json.extensionsRequired ?? []).not.toContain('KHR_draco_mesh_compression')
  })

  it.each(FILES)('%s: every node the game mounts is there, unrotated and unscaled', (_name, id, url) => {
    // Bug caught: an export leaves Blender's axis turn or a scale on a node, and the truck mounts on its side or the wrong size.
    const json = glbJson(url)
    const names = json.nodes.map(n => n.name)
    for (const name of [...NODES, ...(OMEGA_BUILDS[id].gear === 'tracks' ? ['omega-pod'] : [])]) expect(names, name).toContain(name)
    for (const node of json.nodes) {
      if (node.rotation) expect(node.rotation, node.name).toEqual([0, 0, 0, 1])
      if (node.scale) expect(node.scale, node.name).toEqual([1, 1, 1])
    }
  })

  it.each(FILES)('%s: distant levels within budget, every material mapped', async (_name, _id, url) => {
    const scene = (await parse(url)).scene
    // Bug caught: a distant level exported at full detail, paid for by every far-off truck (PERFORMANCE-STANDARDS).
    expect(triangles(scene.getObjectByName('omega-lod1')!)).toBeLessThanOrEqual(3000)
    expect(triangles(scene.getObjectByName('omega-lod2')!)).toBeLessThanOrEqual(750)
    // Bug caught: a new material name in a re-export silently falls back to black trim (or vanishes from the map).
    const body = new OmegaBody()
    scene.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return
      const name = (o.material as THREE.Material).name
      expect(OMEGA_GLB_MATERIALS as readonly string[], `unlisted material ${name}`).toContain(name)
      expect(body.glbMaterial(name), `unmapped material ${name}`).toBeDefined()
    })
    body.dispose()
  })
})

describe('Omega sculpted meshes mounted', () => {
  it.each(FILES)('%s: faces forward, takes the roof off and puts it back, turns its wheel', async (_name, id, url) => {
    const scene = (await parse(url)).scene
    const h = harness()
    const v = new Omega(h.game, h.terrain, new THREE.Vector3(0, 2, 0), 0, id)
    v.mountSculpted(scene)
    const craft = v.craft
    expect(craft.sculpted).toBe(true)
    const parts = craft.sculptedParts!

    // Bug caught: the mesh mounted back to front (-Z is forward): headlamps must lead and tail lamps trail.
    const head = craft.glbMaterial('head')!, tail = craft.glbMaterial('tail')!
    expect(meanZ(craft.object, head)).toBeLessThan(-2)
    expect(meanZ(craft.object, tail)).toBeGreaterThan(2)

    // Bug caught: the player's colours miss the sculpted body (paint and the cladding's accent).
    v.setColors(0x22aa44, 0xaa2244)
    expect(craft.glbMaterial('paint')!.color.getHex()).toBe(0x22aa44)
    expect(craft.glbMaterial('accent')!.color.getHex()).toBe(0xaa2244)

    // Bug caught: with the roof off the roof panels stay overhead or the door glass sticks up out of the doors; closing does not restore them.
    craft.setRoofOpen(0)
    expect(parts.roof.visible).toBe(true)
    expect(parts.drop.position.y).toBe(0)
    const home = parts.roof.position.clone()
    craft.setRoofOpen(0.4)
    expect(parts.roof.position.y).toBeGreaterThan(home.y)
    craft.setRoofOpen(1)
    expect(parts.roof.visible).toBe(false)
    expect(parts.drop.position.y).toBeCloseTo(-DROP_GLASS, 6)
    craft.setRoofOpen(0)
    expect(parts.roof.visible).toBe(true)
    expect(parts.roof.position.distanceTo(home)).toBeLessThan(1e-9)
    expect(parts.roof.scale.x).toBe(1)
    expect(parts.drop.position.y).toBe(0)

    // Bug caught: a covered warm-up with the roof off never draws (so never builds) the roof.
    craft.setRoofOpen(1)
    let roofShown = false
    v.drawCoveredGear(() => { roofShown = parts.roof.visible })
    expect(roofShown).toBe(true)
    expect(parts.roof.visible).toBe(false)
    craft.setRoofOpen(0)

    // Bug caught: the sculpted steering wheel does not turn with the driver's hands.
    for (let i = 0; i < 30; i++) craft.update(1, 0, 1 / 60)
    const turned = parts.steer.quaternion.angleTo(new THREE.Quaternion())
    expect(turned).toBeGreaterThan(0.05)
    expect(turned).toBeCloseTo(Math.abs(craft.driver.pose.wheel), 5)

    // Bug caught: from the seat the windows block the view out (ChaseCamera hides `hideInRide`), or the body itself is hidden.
    const hidden: THREE.Mesh[] = []
    craft.object.traverse(o => { if (o instanceof THREE.Mesh && o.userData.hideInRide === true) hidden.push(o) })
    expect(hidden.length).toBeGreaterThan(0)
    for (const mesh of hidden) expect(mesh.material).toBe(craft.glbMaterial('glass'))
    expect(craft.driver.object.userData.hideInRide).toBe(true)

    // Bug caught: the road wheels are not the sculpted ones, or a right-hand wheel shows its back face out.
    if (OMEGA_BUILDS[id].gear !== 'tracks') {
      expect(v.gear.meshes.map(m => m.name).some(n => n.includes(':wheel'))).toBe(true)
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3()
      v.gear.set(0, 1, 0, 0, 0, 0, 1, 1); v.gear.set(1, -1, 0, 0, 0, 0, 1, 1)
      v.gear.meshes[0].getMatrixAt(0, m); m.decompose(p, q, s)
      expect(new THREE.Vector3(-1, 0, 0).applyQuaternion(q).x).toBeCloseTo(1, 6)
      v.gear.meshes[0].getMatrixAt(1, m); m.decompose(p, q, s)
      expect(new THREE.Vector3(-1, 0, 0).applyQuaternion(q).x).toBeCloseTo(-1, 6)
    }

    // Bug caught: other players see the box build (or nothing) at distance once the sculpted meshes mount.
    craft.setLevel(1)
    const lod1 = craft.object.getObjectByName(`${craft.object.name}-lod1`)!
    expect(lod1.visible).toBe(true)
    expect(triangles(lod1)).toBeLessThanOrEqual(3000)
    craft.setLevel(0)
    expect(lod1.visible).toBe(false)
    v.dispose()
  })

  it('the roof pose is closed at 0, off at 1, and finite for any input', () => {
    // Bug caught: a NaN opening from the network throws the roof to infinity.
    for (const open of [NaN, -1, 0, 0.3, 0.7, 1, 2]) {
      const pose = omegaGlbRoofPose(open)
      expect([pose.lift, pose.scale, pose.drop].every(Number.isFinite)).toBe(true)
    }
    expect(omegaGlbRoofPose(0)).toEqual({ lift: 0, scale: 1, drop: 0, shown: true })
    expect(omegaGlbRoofPose(1).shown).toBe(false)
  })
})
