/**
 * #904: a lit material has one shader text, whichever material was built first.
 *
 * The bug this catches: the first lit shader built after a start laid out the uniforms the shaders
 * share in another order than every later one, so Badlands and the Moon had two texts for the same
 * ground. The browser and the game's own pipeline cache then compiled the ground a second time.
 */
import { afterAll, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { canonicalizeWgsl } from '../../src/core/shaderModuleCache'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'

const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved) })

interface Uniforms { isNodeUniformsGroup?: boolean; uniforms: { nodeUniform: { node: { id: number } } }[] }
/** three's own ordering of the shared uniforms (Bindings.getSharedBindGroup), which needs a live device. */
const bindings = {
  getSharedBindGroup<G extends { bindings: Uniforms[] }>(group: G): G {
    for (const b of group.bindings) if (b.isNodeUniformsGroup) b.uniforms.sort((x, y) => x.nodeUniform.node.id - y.nodeUniform.node.id)
    return group
  },
}

function texts(order: readonly ('plain' | 'glossy')[]): Record<string, string> {
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game,
    { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: bindings })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  const out: Record<string, string> = {}
  try {
    const lights = scene.children.filter(o => (o as T.Light).isLight) as T.Light[]
    for (const kind of order) {
      const mesh = new T.Mesh(new T.BoxGeometry(), kind === 'plain' ? new T.MeshStandardNodeMaterial() : new T.MeshPhysicalNodeMaterial({ clearcoat: 1 }))
      mesh.receiveShadow = true
      scene.add(mesh)
      const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; fragmentShader: string }
      b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(lights)
      b.build()
      out[kind] = b.fragmentShader
      scene.remove(mesh)
    }
  } finally { env.dispose?.() }
  return out
}

it('writes the same text for a lit material whether it is built first or second', () => {
  const first = texts(['plain', 'glossy']), second = texts(['glossy', 'plain'])
  expect(first.plain).toContain('shadowFar')
  for (const kind of ['plain', 'glossy']) expect(canonicalizeWgsl(second[kind]) === canonicalizeWgsl(first[kind]), `${kind} has two texts`).toBe(true)
})
