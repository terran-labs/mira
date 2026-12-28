import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { BVHComputeData } from 'three-mesh-bvh/webgpu'
import { collectGeometry } from '../../src/fx/gi/ddgiGeometry'
import { ProbeTracer } from '../../src/fx/gi/ddgiCompute'

function snapshot() {
  const scene = new THREE.Scene()
  const group = new THREE.Group()
  group.name = 'space-bases'
  scene.add(group)
  const deck = new THREE.Mesh(new THREE.BoxGeometry(4, 1, 4))
  deck.name = 'space-base-solid-lod0'
  deck.position.set(-1022, 4, 0)
  group.add(deck)
  const hidden = deck.clone()
  hidden.visible = false
  group.add(hidden)
  const glass = deck.clone()
  glass.name = 'space-base-glass-lod0'
  group.add(glass)
  const trees = new THREE.Group()
  trees.name = 'trees'
  scene.add(trees)
  const tree = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2)
  tree.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-1020, 3, 0))
  tree.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 2, 0))
  trees.add(tree)
  scene.updateMatrixWorld()
  const source = collectGeometry(scene, 1022, 0, 2048, () => 0)
  let result = source.next()
  while (!result.done) result = source.next()
  return result.value
}

it('wraps the visible deck and nearby tree once without occluding through glass or distant instances', () => {
  const local = snapshot()
  expect(local.bases.map(v => v.x)).toEqual([1026])
  expect(local.counts['space-bases']).toBe(12)
  expect(local.counts.trees).toBe(12)
  const p = local.geometry.getAttribute('position')
  for (let i = local.foliageStart; i < p.count; i++) expect(Math.abs(p.getX(i) - 1028)).toBeLessThan(1)
  local.geometry.dispose()
})

it('builds triangle queries within the storage budget without sampling textures', async () => {
  const local = snapshot()
  const data = new BVHComputeData(local.geometry)
  await data.update()
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  const tracer = new ProbeTracer(renderer, data, local, 1022, 0, performance.now())
  try {
    const builder = new THREE.WGSLNodeBuilder(null as unknown as THREE.Object3D, renderer) as unknown as {
      compute: THREE.ComputeNode
      build(): void
      computeShader: string
    }
    builder.compute = tracer['compute']
    builder.build()
    expect(builder.computeShader).toContain('bvh_RaycastFirstHit')
    expect(builder.computeShader).not.toMatch(/\b(?:sampler|texture_\w+)\b/)
    expect(tracer.stats.bytes).toBeLessThanOrEqual(10 * 1024 * 1024)
  } finally {
    tracer.dispose()
  }
})
