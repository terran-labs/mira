import { describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { texture } from 'three/tsl'
import { taau } from '../../src/fx/post/TAAUNode'
import { animalAlpha, animalOutput } from '../../src/fx/post/animalHistory'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { joint, materials, randomStream, scenery, Sculpt } from '../../src/world/creatures/worldFauna/sculpt'

describe('Thin moving wildlife beside a stationary camera (#1307)', () => {
  it.each([true, false])('marks both opaque animal batches but leaves scenery alone (mobile %s)', mobile => {
    const palette = materials(mobile, true)
    for (const coat of [palette.fur, palette.polished]) {
      expect(coat.transparent).toBe(false)
      expect(coat.outputNode).toBe(animalOutput)
    }
    const plant = scenery(new T.MeshStandardNodeMaterial(), mobile)
    expect(plant.outputNode).toBeNull()
    plant.dispose()
    palette.dispose()
  })

  it('keeps rigid scenery unmarked even when the batch pads its skeleton to match an animal', () => {
    const top = new T.Group(), batch = new FaunaBatch(), palette = materials(true)
    const coat = { batch, palette, mobile: true, random: randomStream(1307) }
    const animal = joint(top, 'Bird'), den = joint(top, 'Stones')
    for (const parent of [den, joint(animal, 'Body'), joint(animal, 'Wing')]) {
      const part = new Sculpt(coat, parent, parent.name)
      part.oval([0, 0, 0], [1, 1, 1], 0xffffff)
      part.finish()
    }
    batch.build(top, palette.fur, palette.polished, false)
    const marked = (root: T.Group) => top.children.filter(mesh => mesh.name.startsWith(root.name + ','))
      .map(mesh => mesh.userData.articulatedFauna)
    expect(new Set(marked(den))).toEqual(new Set([false]))
    expect(new Set(marked(animal))).toEqual(new Set([true]))
    batch.dispose()
    palette.dispose()
  })

  it('reserves negative alpha only during the lifetime of a floating point depth-only scene', () => {
    const scene = new T.RenderTarget(1, 1, { type: T.HalfFloatType })
    const color = texture(scene.texture), depth = texture(new T.DepthTexture(1, 1))
    const camera = new T.PerspectiveCamera()
    const mrt = taau(color, depth, texture(new T.Texture()), camera)
    expect(animalAlpha(scene.texture)).toBe(1)
    mrt.dispose()
    const temporal = taau(color, depth, null, camera)
    const mark = animalAlpha(scene.texture)
    expect(0.25 * mark + 0.75).toBeLessThan(0)
    expect(0.5 + 0.5 * mark).toBeLessThan(0) // half-covered by glass
    expect(animalAlpha()).toBe(1)
    expect(animalAlpha(scene.texture.clone())).toBe(1)
    scene.texture.type = T.UnsignedByteType
    expect(animalAlpha(scene.texture)).toBe(1)
    scene.texture.type = T.FloatType
    expect(animalAlpha(scene.texture)).toBeLessThan(0)
    temporal.dispose()
    expect(animalAlpha(scene.texture)).toBe(1)
    scene.dispose()
  })

  it.each([
    ['WebGL2', T.GLSLNodeBuilder, false],
    ['WebGPU', T.WGSLNodeBuilder, false],
    ['WebGPU f16', T.WGSLNodeBuilder, true],
  ] as const)('%s uses only the existing five colour samples and keeps the original blend outside wildlife', (_, Builder, half) => {
    const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined, hasCompatibility: () => false })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = name => half && name === 'shader-f16'
    const camera = new T.PerspectiveCamera()
    const color = texture(new T.Texture()), depth = texture(new T.DepthTexture(1, 1))
    const temporal = taau(color, depth, null, camera, 0.75)
    // The producer passes normally build in the parent graph. Compile just the actual resolve.
    const inputs = [color, depth].map(node => vi.spyOn(node, 'build').mockReturnValue(''))
    try { temporal.setup({ renderer }) } finally { inputs.forEach(spy => spy.mockRestore()) }
    const quad = new T.QuadMesh(temporal['_resolveMaterial'])
    const builder = new Builder(quad, renderer) as unknown as { build(): void; fragmentShader: string }
    Object.assign(builder, { scene: new T.Scene(), camera })
    builder.build()
    const shader = builder.fragmentShader
    if (half) expect(shader).toContain('enable f16')
    // Colour, depth and history. No wildlife sampler or extra neighbour fetch.
    expect(shader.match(/:\s*texture_|uniform\s+(?:\w+\s+)?sampler2D\b/g)).toHaveLength(3)
    expect(shader.match(/:\s*sampler\b/g)?.length ?? 0).toBeLessThanOrEqual(2)
    expect(shader.match(/\b(?:textureLoad|texelFetch)\(/g)).toHaveLength(5)
    // The override must be conditional. All ordinary coverage, including zero,
    // must retain exactly the preceding temporal result.
    const guard = shader.replace(/\s/g, '').match(/if\(([^{};]+<0\.0\)+)\{([^{}]+)\}/)
    expect(guard?.[1], shader.slice(-900)).toBeDefined()
    expect(new Set(guard![1].match(/\w+\.[wa]\b/g)).size).toBe(5)
    expect(guard![2]).toMatch(/(\w+)=mix\(\1,/)
    temporal.dispose()
  })
})
