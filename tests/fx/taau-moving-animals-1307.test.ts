import { describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { texture } from 'three/tsl'
import { taau } from '../../src/fx/post/TAAUNode'
import { ANIMAL_MARK, animalAlpha, animalOutput } from '../../src/fx/post/animalHistory'
import { WATER_MARK } from '../../src/world/water/refraction'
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
    ['WebGL2', T.GLSLNodeBuilder, false, false],
    ['WebGL2 fallback', T.GLSLNodeBuilder, false, true],
    ['WebGPU', T.WGSLNodeBuilder, false, false],
    ['WebGPU f16', T.WGSLNodeBuilder, true, false],
    ['Desktop HDR', T.WGSLNodeBuilder, false, true],
    ['Desktop HDR f16', T.WGSLNodeBuilder, true, true],
  ] as const)('%s uses only the existing five colour samples and keeps the original blend outside wildlife', (_, Builder, half, hdr) => {
    const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined, hasCompatibility: () => false })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = name => half && name === 'shader-f16'
    const camera = new T.PerspectiveCamera()
    const color = texture(new T.Texture()), depth = texture(new T.DepthTexture(1, 1))
    const temporal = taau(color, depth, null, camera, 0.75, hdr)
    // The producer passes normally build in the parent graph. Compile just the actual resolve.
    const inputs = [color, depth].map(node => vi.spyOn(node, 'build').mockReturnValue(''))
    try { temporal.setup({ renderer }) } finally { inputs.forEach(spy => spy.mockRestore()) }
    const quad = new T.QuadMesh(temporal['_resolveMaterial'])
    const builder = new Builder(quad, renderer) as unknown as { build(): void; fragmentShader: string }
    Object.assign(builder, { scene: new T.Scene(), camera })
    builder.build()
    const shader = builder.fragmentShader
    if (half) expect(shader).toContain('enable f16')
    // The desktop history store must round before conversion to a half
    // attachment. The legacy shaders must still compile without that WGSL.
    expect(shader.includes('quantizeToF16')).toBe(hdr && Builder === T.WGSLNodeBuilder)
    // Colour, depth and history. No wildlife sampler or extra neighbour fetch.
    expect(shader.match(/:\s*texture_|uniform\s+(?:\w+\s+)?sampler2D\b/g)).toHaveLength(3)
    expect(shader.match(/:\s*sampler\b/g)?.length ?? 0).toBeLessThanOrEqual(2)
    expect(shader.match(/\b(?:textureLoad|texelFetch)\(/g)).toHaveLength(5)
    // The override must be conditional. All ordinary coverage, including zero,
    // must retain exactly the preceding temporal result.
    const reads = (condition: string) => [...new Set(condition.match(/\w+\.[wa]\b/g))]
    const guard = [...shader.replace(/\s/g, '').matchAll(/if\(([^{};]+)\)\{([^{}]+)\}/g)].find(m => reads(m[1]).length === 5)
    expect(guard, shader.slice(-900)).toBeDefined()
    expect(guard![2]).toMatch(/(\w+)=mix\(\1,/)

    // The shader's own condition, worked out for five alphas: the pixel and its neighbours.
    const names = reads(guard![1])
    const source = names.reduce((text, name, i) => text.replaceAll(name, `alpha[${i}]`), guard![1])
    const skipsHistory = new Function('alpha', `return ${source}`) as (alpha: number[]) => boolean
    const around = (here: number, elsewhere: number, at: number) => names.map((_, i) => i === at ? here : elsewhere)
    // A crack's ice shelf under so much water: its mark, covered by that share.
    const shelf = (cover: number) => WATER_MARK * (1 - cover) + cover
    for (let at = 0; at < 5; at++) {
      for (const plain of [0, 0.5, 1]) {
        expect(skipsHistory(around(plain, 1, at))).toBe(false)
        expect(skipsHistory(around(ANIMAL_MARK, plain, at))).toBe(true)
      }
      // The shelf is ground: smoothed bare, under water and beside open water (#1019).
      for (const cover of [0, 0.5, 0.9, 0.96, 0.997, 1]) {
        expect(skipsHistory(around(shelf(cover), shelf(cover), at)), `shelf under ${cover}`).toBe(false)
        expect(skipsHistory(around(shelf(cover), 1, at)), `edge of a shelf under ${cover}`).toBe(false)
        // An animal in front of it still leaves no trail, also half behind glass.
        expect(skipsHistory(around(ANIMAL_MARK, shelf(cover), at)), `animal over a shelf under ${cover}`).toBe(true)
        expect(skipsHistory(around(ANIMAL_MARK * 0.5 + 0.5, shelf(cover), at))).toBe(true)
      }
    }
    temporal.dispose()
  })
})
