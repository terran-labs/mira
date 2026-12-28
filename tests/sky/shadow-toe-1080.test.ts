// Readable shade by day (#1080, post.shadowToe): what must stay true at any strength.
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { PostChain } from '../../src/fx/post/PostChain'
import { BIOME_LOOKS, gradeFor, shadowToeNow } from '../../src/fx/post/looks'
import * as P from '../../src/fx/post/params'
import { DUSK_FLOOR_FROM } from '../../src/world/sky/dimLight'
import { caveFalloff, caveFloor, caveMinimum, caveMinimumShown, cavernDepthCue, gradeDisplay, liveGrade, shownFor, skyAccess, type GreyGrade } from '../../src/world/terrain/caves/skyAccessParams'

const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
const grades = Object.entries(BIOME_LOOKS).map(([name, look]): [string, GreyGrade] => {
  const g = gradeFor(look, 1, { contrast: 0, saturation: 1, warmth: 0 })
  return [name, { gain: lum(g.gain), lift: lum(g.lift), contrast: g.contrast }]
})

describe('readable shade by day (#1080)', () => {
  it('leaves dusk, the night and the deepest caves as the owner set them', () => {
    for (let y = -1; y <= DUSK_FLOOR_FROM; y += 0.01) expect(shadowToeNow(1, y)).toBe(0)
    expect(shadowToeNow(1, DUSK_FLOOR_FROM)).toBe(0)
    expect(shadowToeNow(1, 1)).toBe(1)
    const deep = 1 - cavernDepthCue(skyAccess(1e3, caveFalloff.def.default, caveFloor.def.default))
    // The most the ease can lift any grey, times what is left of it at the back of a cave: under a tenth of an 8 bit step.
    for (const [name, g] of grades) for (let v = 0; v <= 1; v += 1 / 256) {
      expect(gradeDisplay(v, { ...g, toe: shadowToeNow(1, 1, deep) }) - gradeDisplay(v, g), name).toBeLessThan(0.1 / 255)
    }
  })

  it('never darkens a tone, never reverses two, and leaves everything brighter than shade alone', () => {
    for (const [name, g] of grades) {
      let last = -1
      for (let v = 0; v <= 0.95; v += 1 / 512) {
        const shown = gradeDisplay(v, { ...g, toe: 1 }), today = gradeDisplay(v, g)
        expect(shown, name).toBeGreaterThanOrEqual(today - 1e-9)
        expect(shown, name).toBeGreaterThan(last)
        if (v * g.gain >= 0.4) expect(shown, name).toBe(today)
        last = shown
      }
    }
  })

  it("holds the cave walls' minimum at its setting, so a cave seen from its mouth is not brighter for it", () => {
    const target = caveMinimum.def.default, tone = Number(P.postToneMap.def.default)
    for (const [name, g] of grades) for (const toe of [0.35, 0.7, 1]) {
      const eased = { ...g, toe }
      expect(caveMinimumShown(target, eased, tone), name).toBeLessThanOrEqual(Math.max(target, shownFor(0, eased, tone)) + 0.5 / 255)
    }
  })

  it('is not built while off, and builds nothing when the sun sets or a cave is entered', () => {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sun = { sunDirection: new THREE.Vector3(0, 1, 0), openSky: 1 }
    const chain = new PostChain({ quality: { postTier: 'base' } }, sun)
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const saved = [P.postOn.value, P.postShadowToe.value] as const
    try {
      params.set(P.postOn.def.id, true)
      params.set(P.postShadowToe.def.id, 0)
      chain.render(renderer, scene, camera)
      const today = chain['built']!.key
      expect(liveGrade.toe).toBe(0)
      params.set(P.postShadowToe.def.id, 1)
      chain.render(renderer, scene, camera)
      const on = chain['built']!
      expect(on.key).not.toBe(today)
      expect(liveGrade.toe).toBe(1)
      sun.openSky = 0
      chain.render(renderer, scene, camera)
      expect(liveGrade.toe).toBe(0)
      sun.openSky = 1
      sun.sunDirection.set(1, 0, 0)
      chain.render(renderer, scene, camera)
      expect(liveGrade.toe).toBe(0)
      expect(chain['built']).toBe(on)
      params.set(P.postShadowToe.def.id, 0)
      chain.render(renderer, scene, camera)
      expect(chain['built']!.key).toBe(today)
    } finally {
      chain.dispose()
      pipeline.mockRestore()
      params.set(P.postOn.def.id, saved[0])
      params.set(P.postShadowToe.def.id, saved[1])
    }
  })
})
