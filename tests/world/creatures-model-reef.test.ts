import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { octopusJoints, octopusSkin } from '../../src/world/creatures/seaFauna/models/octopus'
import { gardenEelGeometry } from '../../src/world/creatures/seaFauna/models/gardenEel'

type Parts = Record<string, THREE.Object3D>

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

it.each([false, true])('keeps all eight arms joined and the same reach through a colour change (mobile %s)', mobile => {
  const palette = materials(mobile)
  const build = (coat: 0 | 1) => {
    const batch = new FaunaBatch(), group = new THREE.Group(), root = new THREE.Group()
    group.add(root)
    const joints = octopusJoints(root)
    octopusSkin({ mobile, palette, random: randomStream(1), batch }, joints, coat)
    batch.build(group, palette.fur, palette.polished, false)
    const meshes = group.children.filter(c => c.name.endsWith(' coat')) as THREE.SkinnedMesh[]
    expect(meshes).toHaveLength(3)
    return { batch, group, joints, meshes }
  }
  const rust = build(0), sand = build(1)
  // An arm that stops following the curl, or a gap through the web, shows up when it reaches.
  const tips: THREE.Vector3[] = []
  for (let k = 0; k < 8; k++) {
    const joints: Parts = rust.joints
    const arm = 'arm' + k
    joints[arm+'a'].rotation.z = .45*Math.cos(k)
    for (const link of ['b','c','d','e']) joints[arm+link].rotation.y = (k%2 ? 1 : -1) * .8
    tips.push(joints[arm+'e'].localToWorld(new THREE.Vector3(.049,0,0)))
  }
  rust.group.updateMatrixWorld(true)
  rust.meshes.forEach((mesh, level) => {
    const a = mesh.geometry, b = sand.meshes[level].geometry
    inspect(a)
    inspect(b)
    // Recolouring updates a prefix of the draw. The glossy eyes sit at the end at a distance.
    for (const attr of ['position','normal','uv','skinIndex','skinWeight']) {
      expect(a.attributes[attr].array.slice(0,b.attributes[attr].array.length)).toEqual(b.attributes[attr].array)
    }
    expect(a.index!.array.slice(0,b.index!.count)).toEqual(b.index!.array)
    expect(a.attributes.color.array.slice(0,b.attributes.color.array.length)).not.toEqual(b.attributes.color.array)
    const at = skinPlacer(mesh, new THREE.Matrix4()), p = new THREE.Vector3()
    const edges: number[][] = Array.from({length:b.attributes.position.count}, () => [])
    const index = b.index!.array
    for (let i = 0; i < index.length; i += 3) {
      const u = index[i], v = index[i+1], w = index[i+2]
      edges[u].push(v)
      edges[v].push(w)
      edges[w].push(u)
    }
    // A reversed face or an open seam leaves a one-way edge on the continuous skin.
    const skin = new Set([0])
    for (const i of skin) for (const n of edges[i]) {
      if (!edges[n].includes(i)) throw Error('Open web or inside-out arm')
      skin.add(n)
    }
    const found = new Set<number>()
    for (const i of skin) {
      at(i,p)
      for (let k = 0; k < 8; k++) if (p.distanceToSquared(tips[k]) < 1e-10) found.add(k)
    }
    expect(found.size).toBe(8)
    expect(rust.batch.triangles[level]).toBeLessThanOrEqual([10000,4500,1000][level])
  })
  console.info('Octopus', rust.batch.triangles)
  rust.batch.dispose()
  sand.batch.dispose()
  palette.dispose()
})

it('keeps every garden eel bend anchored at the burrow', () => {
  const totals = []
  for (const level of [0,1,2] as const) {
    const mesh = gardenEelGeometry(level)
    const n = inspect(mesh)
    totals.push(n)
    expect(n).toBeLessThanOrEqual([200,80,24][level])
    const { position, uv } = mesh.attributes
    expect(uv.getY(0)).toBe(0)
    expect(uv.getY(position.count-1)).toBe(1)
    for (let i = 0; i < position.count; i++) {
      expect(uv.getY(i)).toBeCloseTo(position.getY(i) / .4, 6)
    }
    mesh.dispose()
  }
  console.info('Garden eel', totals)
})
