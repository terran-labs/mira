import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { buildNarwhal } from '../../src/world/creatures/iceFauna/models/narwhal'
import { iceSkin } from '../../src/world/creatures/iceFauna/skin'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { shaderScopeErrors } from '../lib/shaderScope'

// Switching from a seal to a whale must not require a second program in play.
// Check the actual skinned batch with and without the optional markings.
function stages(mesh: T.Mesh, Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder, half: boolean) {
  const renderer = new T.WebGPURenderer({ canvas:{} as HTMLCanvasElement })
  Object.assign(renderer,{ _bindings:undefined })
  Object.assign(renderer.backend,{ renderer })
  renderer.hasFeature = (name: string) => half && name === 'shader-f16'
  Object.assign(renderer,{ hasCompatibility:()=>false })
  const scene = new T.Scene(), sky = new T.HemisphereLight()
  const root = mesh.parent!
  scene.add(root,sky)
  try {
    const b = new Builder(mesh,renderer) as unknown as {
      scene:T.Scene, camera:T.Camera, lightsNode:T.LightsNode, build():void, vertexShader:string, fragmentShader:string
    }
    // The offline builder has no GPU device to query for the skinning limit.
    Object.assign(b,{ getUniformBufferLimit:()=>65536 })
    b.scene = scene
    b.camera = new T.PerspectiveCamera()
    b.lightsNode = new T.LightsNode().setLights([sky])
    b.build()
    return { vs:b.vertexShader, fs:b.fragmentShader }
  } finally { scene.remove(root) }
}

it.each([false,true])('keeps ice markings on the near and middle narwhal only (mobile %s)', mobile => {
  const palette = iceSkin(mobile), plain = iceSkin(mobile,false)
  const top = new T.Group(), batch = new FaunaBatch()
  const { root } = buildNarwhal({ batch, mobile, palette, random:randomStream(1) })
  top.add(root)
  batch.build(top,palette.fur,palette.polished,false)
  try {
    const coats = top.children.filter((m): m is T.SkinnedMesh =>
      m instanceof T.SkinnedMesh && m.material === palette.fur && m.name !== 'Wildlife warm-up')
    expect(coats).toHaveLength(3)
    // Pigment changes colour only. A distant whale uses the very same
    // warmed surface, with no coordinates in any of the painted bands.
    const warm = new Set(Array.from(batch.warmMeshes(new T.PerspectiveCamera()), m => m.material))
    expect(warm.has(palette.fur)).toBe(true)
    expect(palette.fur.colorNode).toBeTruthy()
    expect(palette.fur.roughness).toBe(plain.fur.roughness)
    expect(palette.fur.roughnessNode).toBe(plain.fur.roughnessNode)
    expect(palette.fur.normalNode).toBe(plain.fur.normalNode)
    expect(palette.fur.bumpMap).toBe(plain.fur.bumpMap)
    for (const mesh of coats) {
      const uv = mesh.geometry.attributes.uv
      let marked = false, other = false
      for (let i=0;i<uv.count;i++) {
        if (uv.getX(i)<-2) marked = true
        if (uv.getY(i)<-1.4) other = true
      }
      expect(marked).toBe(!mesh.name.includes('far'))
      expect(other, 'a narwhal must never wear seal flecks or penguin rings').toBe(false)
    }
    const mesh = coats[0]
    for (const [label,Builder,half,lang] of [
      ['WGSL f16',T.WGSLNodeBuilder,true,'wgsl'],
      ['WGSL f32',T.WGSLNodeBuilder,false,'wgsl'],
      ['GLSL',T.GLSLNodeBuilder,false,'glsl'],
    ] as const) {
      mesh.material = plain.fur
      const old = stages(mesh,Builder,half)
      mesh.material = palette.fur
      const next = stages(mesh,Builder,half)
      expect(shaderScopeErrors(next.vs,next.fs,lang)).toEqual([])
      expect(shaderScopeErrors(old.vs,old.fs,lang)).toEqual([])
      const bytes = (s:string)=>new TextEncoder().encode(s).length
      console.info(label,'vertex, fragment bytes',bytes(old.vs),bytes(old.fs),'to',bytes(next.vs),bytes(next.fs))
    }
  } finally {
    batch.dispose()
    palette.dispose()
    plain.dispose()
  }
})
