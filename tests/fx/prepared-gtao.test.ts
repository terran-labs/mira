import { describe, expect, it } from 'vitest'
import { DepthTexture, GLSLNodeBuilder, NodeMaterial, PerspectiveCamera, QuadMesh, Scene, Texture, WebGPURenderer, WGSLNodeBuilder, type NodeBuilder } from 'three/webgpu'
import { float, texture } from 'three/tsl'
import { PreparedGTAONode } from '../../src/fx/post/PreparedGTAONode'

describe.each([['WGSL', WGSLNodeBuilder], ['GLSL', GLSLNodeBuilder]] as const)('prepared GTAO in %s', (_name, Builder) => {
  it('keeps the covered shader when another material consumes the same pass', () => {
    const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = () => false
    renderer.hasCompatibility = () => false
    const camera = new PerspectiveCamera()
    const pass = new PreparedGTAONode(texture(new DepthTexture(16, 16)), texture(new Texture()), camera)
    const { _material: material } = pass as unknown as { _material: NodeMaterial }
    const consumer = (shared: object, device = renderer) => {
      const builder = new Builder(new QuadMesh(new NodeMaterial()), device)
      Object.assign(builder, { camera, scene: new Scene() })
      Object.assign(builder.context as object, {
        setupNormal: () => {}, setupPositionView: () => {}, setupModelViewProjection: () => {},
        clipSpace: float(1), position: float(2), ...shared,
      })
      return builder as unknown as NodeBuilder
    }
    const shader = () => {
      const builder = new Builder(new QuadMesh(material), renderer)
      Object.assign(builder, { camera, scene: new Scene() })
      const native = builder as unknown as { build(): void; fragmentShader: string }
      native.build()
      return native.fragmentShader
    }

    try {
      pass.samples.value = 8
      const lighting = { ambientOcclusion: float(1) }
      const coveredOutput = pass.setup(consumer(lighting))
      shader() // First compile populates Three's renderer-local function cache.
      const coveredVersion = material.version, coveredShader = shader()
      expect(coveredShader).toMatch(/fn\d+\(/)
      expect(pass.setup(consumer(lighting))).toBe(coveredOutput)
      expect(material.version).toBe(coveredVersion)
      expect(shader()).toBe(coveredShader)

      // A genuine change to the inherited lighting context still reaches the quad.
      const occlusion = float(0.75)
      pass.setup(consumer({ ambientOcclusion: occlusion }))
      expect(material.version).toBeGreaterThan(coveredVersion)
      expect((material.contextNode as unknown as { value: { ambientOcclusion: object } }).value.ambientOcclusion).toBe(occlusion)
      const litVersion = material.version
      pass.setup(consumer({ ambientOcclusion: occlusion }))
      expect(material.version).toBe(litVersion)

      // Independent renderers, sample counts and depth conventions need fresh setup.
      pass.setup(consumer({ ambientOcclusion: occlusion }, new WebGPURenderer({ canvas: {} as HTMLCanvasElement })))
      expect(material.version).toBeGreaterThan(litVersion)
      pass.setup(consumer({}))
      const deviceVersion = material.version
      pass.samples.value = 32
      pass.setup(consumer({}))
      expect(material.version).toBeGreaterThan(deviceVersion)
      const sampleVersion = material.version
      Object.assign(renderer, { reversedDepthBuffer: !renderer.reversedDepthBuffer })
      pass.setup(consumer({}))
      expect(material.version).toBeGreaterThan(sampleVersion)
    } finally { pass.dispose() }
  })
})
