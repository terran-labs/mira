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
    for (const mesh of coats) {
      const uv = mesh.geometry.attributes.uv
      let marked = false
      for (let i=0;i<uv.count;i++) if (uv.getX(i)<-2) marked = true
      expect(marked).toBe(!mesh.name.includes('far'))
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
      // A plain coat still goes straight to the original lighting. The
      // extra varying and temporaries can renumber the generated locals.
      const lighting = (s: string) => s.slice(s.indexOf('Roughness ='))
        .replace(/node(Var|Uniform|Varying)\d+/g,'node$1')
      expect(old.fs).toContain('Roughness =')
      expect(lighting(next.fs)).toEqual(lighting(old.fs))
      expect(next.fs).toMatch(/if\s*\([^\n]*<\s*\(?\s*-2(?:\.0)?/)
      const bytes = (s:string)=>new TextEncoder().encode(s).length
      console.info(label,'vertex, fragment bytes',bytes(old.vs),bytes(old.fs),'to',bytes(next.vs),bytes(next.fs))
    }
  } finally {
    batch.dispose()
    palette.dispose()
    plain.dispose()
  }
})
