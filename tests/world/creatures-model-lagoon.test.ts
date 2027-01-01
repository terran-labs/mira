import { expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { validateShaderMesh } from '../lib/shaderScope'
import { seaSkin } from '../../src/world/creatures/seaFauna/skin'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { dolphinJoints, dolphinSkin } from '../../src/world/creatures/seaFauna/models/dolphin'
import { turtleJoints, turtleSkin } from '../../src/world/creatures/seaFauna/models/turtle'

type Levels = (THREE.BufferGeometry | undefined)[]

function inspect(g: THREE.BufferGeometry, label = 'mesh') {
  const { position, normal, color } = g.attributes
  for (const attr of [position, normal, color, g.attributes.uv]) {
    expect(attr.count).toBe(position.count)
    expect(attr.array.every(Number.isFinite)).toBe(true)
  }
  const index = g.getIndex()!.array
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  for (let i = 0; i < index.length; i += 3) {
    a.fromBufferAttribute(normal, index[i])
    b.fromBufferAttribute(normal, index[i+1])
    c.fromBufferAttribute(normal, index[i+2])
    if (!(a.lengthSq() > .99 && b.lengthSq() > .99 && c.lengthSq() > .99)) throw Error(`Missing vertex normal on ${label} at index ${i}`)
    if (a.equals(b) && b.equals(c)) throw Error('Flat triangle at index ' + i)
  }
  return index.length / 3
}

it.each([
  ['Spinner', false], ['Spinner', true], ['Green turtle', false], ['Green turtle', true],
] as const)('keeps the %s skinned, smooth and within budget (mobile %s)', (animal, mobile) => {
  const root = new THREE.Group(), top = new THREE.Group()
  top.add(root)
  // The batch merges separate glossy eyes into the coat beyond near range.
  // Inspect the indexed body before that merge, then check the actual draws.
  const mantle: Levels = []
  class SampleSwimmer extends FaunaBatch {
    override add(...args: Parameters<FaunaBatch['add']>) {
      if (!args[1] && args[0] === root) mantle.push(...args[2])
      super.add(...args)
    }
  }
  const palette = seaSkin(mobile), batch = new SampleSwimmer()
  const coat = { mobile, palette, batch, random: randomStream(1) }
  const spinner = animal === 'Spinner'
  if (spinner) dolphinSkin(coat,dolphinJoints(root))
  else turtleSkin(coat, turtleJoints(root))
  batch.build(top, palette.fur, palette.polished, !mobile)
  const limits = [mobile ? 5000 : spinner ? 9000 : 8000, 3000, spinner ? 1200 : 900]
  batch.triangles.forEach((n, i) => {
    expect(n).toBeGreaterThan(0)
    expect(n).toBeLessThanOrEqual(limits[i])
  })
  // The entire mantle, including the fins, is one closed surface. A crack
  // would leave an unpaired edge. A buried sleeve would add another shell.
  const meshes = top.children.filter((m): m is THREE.SkinnedMesh =>
    m instanceof THREE.SkinnedMesh && m.name !== 'Wildlife warm-up')
  expect(meshes.filter(m => m.material === palette.fur)).toHaveLength(3)
  for (const mesh of meshes) {
    const g = mesh.geometry
    inspect(g, mesh.name)
    if (!spinner && mesh.material === palette.fur && mesh.name.includes('near')) {
      // Skinning asks the device for this limit. The offline builder has no device.
      const builder = THREE.NodeBuilder.prototype as THREE.NodeBuilder & { getUniformBufferLimit(): number }
      const limit = vi.spyOn(builder,'getUniformBufferLimit').mockReturnValue(65536)
      try { expect(validateShaderMesh(mesh)).toEqual([]) } finally { limit.mockRestore() }
    }
    if (animal === 'Green turtle' && mesh.material === palette.fur) {
      // On a phone a leading scale can still span four pixels at the
      // switch. Both the shell and the flippers must carry their markings.
      const patterned = !mesh.name.includes('far')
      const uv = g.attributes.uv
      let plates = false, scales = false
      for (let i = 0; i < uv.count; i++) {
        const u = uv.getX(i)
        if (u < -6) scales = true
        else if (u < -4) plates = true
      }
      expect([plates,scales]).toEqual([patterned,patterned])
    }
    const { position, skinIndex, skinWeight } = g.attributes
    for (let i = 0; i < position.count; i++) {
      let sum = 0
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(i,k)
        if (!(w >= 0 && mesh.skeleton.bones[skinIndex.getComponent(i,k)])) throw Error('Invalid skin influence')
        sum += w
      }
      if (!(Math.abs(sum - 1) < 1e-6)) throw Error('Missing skin weight')
    }
  }
  expect(mantle).toHaveLength(3)
  for (const g of mantle) {
    if (!g) throw Error('Missing swimming skin')
    const { position } = g.attributes
    const index = g.index!.array, edges = new Set<number>()
    if (spinner) {
      // A welded brow can still fold inside out where the eyelids draw
      // the rows together. Look outwards from inside the head.
      const face = new THREE.Triangle(), n = new THREE.Vector3()
      for (let i = 0; i < index.length; i += 3) {
        const { a, b, c } = face
        a.fromBufferAttribute(position, index[i])
        if (a.x < .33 || a.x > .59) continue
        b.fromBufferAttribute(position, index[i+1])
        c.fromBufferAttribute(position, index[i+2])
        face.getNormal(n)
        if (n.y * (a.y - .01) + n.z * a.z <= 0) throw Error('Folded spinner face')
      }
    }
    for (let i = 0; i < index.length; i++) {
      const a = index[i], b = index[i%3 === 2 ? i-2 : i+1]
      const edge = a * position.count + b
      if (edges.has(edge)) throw Error('Doubled skin edge')
      edges.add(edge)
    }
    for (const edge of edges) {
      const a = Math.floor(edge / position.count), b = edge % position.count
      if (!edges.has(b * position.count + a)) throw Error('Open skin edge')
    }
    expect(position.count - edges.size/2 + index.length/3).toBe(2)
  }
  batch.dispose()
  palette.dispose()
})
