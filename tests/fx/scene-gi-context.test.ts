import { expect, it } from 'vitest'
import { screenUV, texture, vec4 } from 'three/tsl'
import { DataTexture, Mesh, NodeMaterial, PerspectiveCamera, PlaneGeometry, QuadMesh, Scene, WebGPURenderer, WGSLNodeBuilder, type Node } from 'three/webgpu'
import { sceneGIContext } from '../../src/fx/post/sceneGIContext'

it('keeps filtered scene lighting out of the fullscreen pass that produces it', () => {
  const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  renderer.hasFeature = () => false
  const sample = texture(new DataTexture()).sample(screenUV)
  const lighting = sceneGIContext(sample.a, sample.rgb).value as { ao: Node<'float'>; indirectDiffuse: Node<'vec4'> }
  const material = new NodeMaterial()
  material.fragmentNode = vec4(lighting.indirectDiffuse.rgb, lighting.ao)
  const compile = (mesh: Mesh) => {
    const builder = new WGSLNodeBuilder(mesh, renderer) as WGSLNodeBuilder & { build(): void; fragmentShader: string }
    Object.assign(builder, { scene: new Scene(), camera: new PerspectiveCamera() })
    builder.build()
    return builder.fragmentShader
  }
  expect(compile(new QuadMesh(material))).not.toMatch(/\btexture(?:Sample|Load)\w*\(/)
  expect(compile(new Mesh(new PlaneGeometry(), material))).toMatch(/\btexture(?:Sample|Load)\w*\(/)
})
