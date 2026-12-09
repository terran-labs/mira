// The fireflies' place and size (their wander, the six vehicle scares and the blink) are vertex
// work (terrain/fireflies.ts). Bugs it catches: the fragment shader building that whole chain
// again, unread, because the planet curve's sprite hook (curve.ts) rebuilds the sprite's view
// position while the fog resolves positionView there (about 16 KB of dead WGSL a cold entry), or
// the vertex shader losing any of it.
import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { positionWorld, uniform, vec3 } from 'three/tsl'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { fireflyMaterial } from '../../src/world/terrain/fireflies'

type Built = { camera: T.Camera; scene: T.Scene; fogNode: unknown; build(): void; fragmentShader: string; vertexShader: string }

function shaders(Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder) {
  const material = fireflyMaterial(60, uniform(1))
  const sprite = new T.Sprite(material)
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  renderer.hasFeature = () => false
  const b = new Builder(sprite, renderer) as unknown as Built
  b.camera = new T.PerspectiveCamera(); b.scene = new T.Scene()
  // The world's own height fog (weather/fog.ts), which reads the view and world positions.
  b.fogNode = weatherFog(heightFog(vec3(0.6, 0.7, 0.8).mul(positionWorld.y.mul(0).add(1)), uniform(0.002)))
  b.build()
  return { vertex: b.vertexShader, fragment: b.fragmentShader }
}

it('builds the flies\' wander, scares and blink in the vertex shader only', () => {
  for (const Builder of [T.WGSLNodeBuilder, T.GLSLNodeBuilder]) {
    const { vertex, fragment } = shaders(Builder)
    // The per-fly hashes and the scare's inverse square root: in the vertex shader...
    for (const mark of [/7\.13/, /3\.71/, /inversesqrt/i]) expect(vertex).toMatch(mark)
    // ...and none of the flies' own hashes in the fragment shader, which keeps only the dot's look
    // and the fog (the fog has an inverse square root of its own).
    for (const mark of [/7\.13/, /3\.71/, /1\.37/, /11\.9/, /5\.39/]) expect(fragment).not.toMatch(mark)
    expect(fragment).toMatch(/v_positionView/)
  }
})
