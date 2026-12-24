// A particle batch's motion (origin, launch velocity, drag, lift, wander, streak turn) is vertex
// work (effects/ParticleBatch.ts, effects/vertexStage.ts). Bugs it catches: the fragment shader
// building that graph again, unread, when the planet curve's sprite hook (world/curve.ts)
// rebuilds the view position for the fog (about 6 KB of dead WGSL in each particle shader on a cold entry).
import { beforeAll, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { positionWorld, uniform, vec3 } from 'three/tsl'
import { initPhysics } from '../../src/core/physics'
import { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { dustSprite } from '../../src/vehicles/effects/sprites'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { applyCurve } from '../../src/world/curve'

beforeAll(async () => { await initPhysics() })

type Built = { camera: T.Camera; scene: T.Scene; fogNode: unknown; build(): void; fragmentShader: string; vertexShader: string }

it('keeps a particle\'s motion out of the fragment shader under the world\'s fog', () => {
  const batch = new ParticleBatch(64, dustSprite, false, 2, { drag: 1.5, lift: 0.4, wander: 0.3 })
  // Bent by the planet curve, as the world's curve walk bends every drawn material.
  applyCurve(batch.mesh.material)
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  for (const Builder of [T.WGSLNodeBuilder]) {
    const b = new Builder(batch.mesh, renderer) as unknown as Built
    b.camera = new T.PerspectiveCamera(); b.scene = new T.Scene()
    b.fogNode = weatherFog(heightFog(vec3(0.6, 0.7, 0.8).mul(positionWorld.y.mul(0).add(1)), uniform(0.002)))
    b.build()
    // The motion is read in the vertex shader...
    expect(b.vertexShader).toMatch(/fxOrigin/)
    // ...and none of its inputs is handed on to the fragment shader for a copy of it.
    for (const name of ['fxOrigin', 'fxVelocity', 'fxSettings']) expect(b.vertexShader).not.toMatch(new RegExp(`= ${name};`))
  }
})
