/**
 * In-play interface frost (#810, the owner: "disable it on all layers below high"). What must stay true:
 *  - While playing, glass has no blur below High (0, 1, 2) and keeps it at High and above (3, 4, 5),
 *    whichever renderer draws it: the stylesheets or the WebGPU glass a phone uses.
 *  - The lobby keeps its frost at every level the budget allows.
 *  - Nothing turns frost back on where the level budget or the quality ladder shed it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { presetFor, type QualityLevel } from '../../src/core/quality'
import { GlassPost } from '../../src/fx/post/GlassPost'
import { BlurFade, glassBlur, uiFrostState } from '../../src/ui/hudFrost'

const blurAt = (level: number, profile: 'mobile' | 'desktop') => presetFor(level as QualityLevel, profile)[glassBlur.def.id] as boolean
afterEach(() => { params.set(glassBlur.def.id, glassBlur.def.default) })

describe.each(['mobile', 'desktop'] as const)('in-play HUD frost on the %s profile (#810)', profile => {
  it.each([0, 1, 2])('is off in play at level %i', level => {
    expect(uiFrostState({ budgetFrost: true, ladderStep: 0, blurInPlay: blurAt(level, profile), playing: true })).toBe('off')
  })
  it.each([3, 4, 5])('stays on in play at level %i', level => {
    expect(uiFrostState({ budgetFrost: true, ladderStep: 0, blurInPlay: blurAt(level, profile), playing: true })).toBe('on')
  })
  it.each([1, 2, 3, 4, 5])('stays on in the lobby at level %i', level => {
    expect(uiFrostState({ budgetFrost: true, ladderStep: 0, blurInPlay: blurAt(level, profile), playing: false })).toBe('on')
  })
  it('never overrides the budget or the ladder', () => {
    expect(uiFrostState({ budgetFrost: false, ladderStep: 0, blurInPlay: true, playing: false })).toBe('off')
    expect(uiFrostState({ budgetFrost: true, ladderStep: 2, blurInPlay: true, playing: true })).toBe('off')
  })
})

describe('the shader glass (#810)', () => {
  // Bug: the level set data-ui-frost, but a phone draws its glass in the WebGPU frame, where both blur
  // passes ran at every level.
  it('draws its blur passes in play only where the level asks for blur, and always under cover', () => {
    const glass = Object.create(GlassPost.prototype) as GlassPost
    const fade = new BlurFade()
    Object.assign(glass, {
      renderer: { getDrawingBufferSize: (v: THREE.Vector2) => v.set(780, 1688) },
      buffer: new THREE.Vector2(), lastPerPoint: NaN, sourcePerPoint: { value: 1 }, blurMipLevel: { value: 0 },
      graphReady: true, driving: true, driveBlock: '', drawPlain: false, showing: false,
      blurFade: fade, blurAmount: { value: 1 }, updateTuning: () => {}, wake: () => {}, record: () => {}, clearRail: () => {},
      timing: { draw: () => {} },
      controls: {
        flatMode: true, hasSurface: true, available: true, animating: false, pairSlots: undefined,
        bounds: { value: new THREE.Vector4(0, 0, 100, 100) }, viewport: { value: new THREE.Vector4(390, 844, 1, 0) },
        nativeCards: new Set(), invalidate: () => {}, update: () => {}, present: () => {},
      },
    })
    const update = vi.fn()
    const graph = { pipeline: { render: () => {} }, blur: { update, passes: [] }, flatMode: true } as unknown as ReturnType<GlassPost['build']>
    const plain = { render: () => {} } as unknown as THREE.RenderPipeline
    const blurs = (covered = false) => { update.mockClear(); glass.render(graph, plain, covered); return update.mock.calls[0][2] as boolean }

    params.set(glassBlur.def.id, blurAt(2, 'mobile')); fade.settle(glassBlur.value)
    glass.render(graph, plain, false)
    expect(blurs()).toBe(false)
    expect(blurs(true)).toBe(true)
    params.set(glassBlur.def.id, blurAt(3, 'mobile')); fade.settle(glassBlur.value)
    ;(glass as unknown as { blurAmount: { value: number } }).blurAmount.value = fade.amount
    expect(blurs()).toBe(true)
  })

  it('fades between the two rather than popping, and ends exactly on or off', () => {
    const fade = new BlurFade()
    fade.step(true, 0)
    fade.step(false, 1000)
    expect(fade.amount).toBe(1)
    let last = 1
    for (let t = 1016; t < 2000; t += 16) {
      fade.step(false, t)
      expect(fade.amount).toBeLessThanOrEqual(last)
      expect(last - fade.amount).toBeLessThan(0.2)
      last = fade.amount
    }
    expect(fade.amount).toBe(0)
    expect(fade.fading).toBe(false)
    fade.step(true, 3000); fade.step(true, 4000)
    expect(fade.amount).toBe(1)
  })
})
