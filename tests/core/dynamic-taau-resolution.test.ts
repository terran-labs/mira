/**
 * Thermal-safe mobile pixelRatio climbing and live dynamic TAAU render scaling:
 *
 *  - A cool phone can climb canvas pixelRatio from 1.0 up to defaultMaxPixelRatio('phone') (1.5)
 *    on sustained headroom.
 *  - A warm phone (thermal >= thermalHoldAt) never boosts pixelRatio above 1.0, yet still
 *    recovers shed rungs back up to 1.0; hitting thermalDropAt releases any > 1.0 boost.
 *  - With TAAU active (taauAuto), the governor slides taauScale down to TAAU_SCALE_FLOOR (0.65)
 *    while holding canvas pixelRatio crisp, and only sheds pixelRatio if still slow below 0.65.
 *  - TAAUNode updates its render scale live without resetting history or rebuilding shaders.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { texture } from 'three/tsl'
import { params } from '../../shared/params'
import {
  GOVERNOR, QualityGovernor, TAAU_HIGH_DPR_FLOOR, TAAU_SCALE_FLOOR, buildLadder, defaultMaxPixelRatio,
  presetTaauScale, qualityProfile,
} from '../../src/core/quality'
import { TAAUNode } from '../../src/fx/post/TAAUNode'

const VSYNC = 1000 / 60
const mobile = () => params.set(qualityProfile.def.id, 1)
afterEach(() => params.set(qualityProfile.def.id, qualityProfile.def.default))

function run(g: QualityGovernor, ms: number, frameMs: number) {
  const log = []
  for (let t = 0; t < ms; t += frameMs) {
    const c = g.sample(frameMs)
    if (c) log.push(c)
  }
  return log
}

describe('thermal-safe mobile maxPixelRatio and dynamic TAAU scaling', () => {
  it('lets a cool phone climb up to defaultMaxPixelRatio(1.5), and blocks boosts above base while warm', () => {
    mobile()
    expect(defaultMaxPixelRatio('phone')).toBe(1.5)

    // Cool phone (thermal 0): Mobile High starts at crisp 1.25 (#445) and climbs to 1.5 with sustained headroom.
    const cool = new QualityGovernor({ level: 3, ceiling: 3, devicePixelRatio: 3, maxRatio: defaultMaxPixelRatio('phone'), taauAuto: true })
    expect(cool.settings.pixelRatio).toBe(1.25)
    run(cool, 120_000, VSYNC / 2)
    expect(cool.settings.pixelRatio).toBe(1.5)
    expect(cool.boosted).toBe(true)

    // Reaching severe thermal drops a level and releases the > 1.0 boost immediately.
    const drop = cool.noteThermal(GOVERNOR.thermalDropAt)
    expect(drop?.reason).toBe('thermal')
    expect(cool.settings.pixelRatio).toBeLessThanOrEqual(1)

    // Warm phone (thermalHoldAt): holds at High base (1.25) and refuses to boost above base even with abundant headroom.
    const warm = new QualityGovernor({ level: 3, ceiling: 3, devicePixelRatio: 3, maxRatio: defaultMaxPixelRatio('phone'), taauAuto: true })
    warm.noteThermal(GOVERNOR.thermalHoldAt)
    run(warm, 120_000, VSYNC / 2)
    expect(warm.settings.pixelRatio).toBe(1.25)
    expect(warm.boosted).toBe(false)

    // Warm phone that shed below 1.25 inside level 3 still recovers back up to base (1.25 @ base taauScale), then stops.
    const recovering = new QualityGovernor({ level: 3, ceiling: 3, levelPinned: true, devicePixelRatio: 3, maxRatio: defaultMaxPixelRatio('phone'), taauAuto: true })
    run(recovering, 40_000, 35)
    expect(recovering.settings.pixelRatio).toBeLessThan(1.25)
    recovering.noteThermal(GOVERNOR.thermalHoldAt)
    run(recovering, 180_000, VSYNC / 2)
    expect(recovering.settings.pixelRatio).toBe(1.25)
    expect(recovering.settings.taauScale).toBe(presetTaauScale(3, 'mobile'))
    expect(recovering.boosted).toBe(false)
  })

  it('slides taauScale down to TAAU_SCALE_FLOOR at crisp pixelRatio before shedding pixelRatio', () => {
    mobile()
    const ladder = buildLadder(3, 3, true, null, 1.5, false, 'mobile', true)
    const base = ladder.findIndex(r => r.kind === 'base')
    const baseScale = presetTaauScale(3, 'mobile')
    expect(ladder[base].pixelRatio).toBe(1.25)
    expect(ladder[base].taauScale).toBe(baseScale)
    expect(ladder[base + 1].kind).toBe('post')
    expect(ladder[base + 1].pixelRatio).toBe(1.25)
    expect(ladder[base + 1].taauScale).toBe(baseScale)

    // Immediately after post shed, taauScale steps down while output pixelRatio stays at 1.25.
    const taauRungs = ladder.slice(base + 2).filter(r => r.pixelRatio === 1.25 && (r.taauScale ?? 1) < baseScale)
    expect(taauRungs.length).toBeGreaterThanOrEqual(2)
    expect(taauRungs.at(-1)!.taauScale).toBe(TAAU_SCALE_FLOOR)

    // Only after reaching TAAU_SCALE_FLOOR does pixelRatio shed below 1.25 (1.0 -> 0.85 -> 0.8).
    const resRungs = ladder.slice(base + 2).filter(r => r.pixelRatio < 1.25)
    expect(resRungs.length).toBeGreaterThanOrEqual(3)
    for (const r of resRungs) expect(r.taauScale).toBe(TAAU_SCALE_FLOOR)
  })

  it('keeps dynamic TAAU active down to TAAU_HIGH_DPR_FLOOR on manual high-DPR native resolution', () => {
    mobile()
    const ladder = buildLadder(4, 2.625, true, 1.0, 1.5, false, 'mobile', true)
    // Every rung holds the chosen 100% native output pixelRatio (2.63).
    for (const rung of ladder) expect(rung.pixelRatio).toBe(2.63)
    // Internal TAAU steps down from 0.85 -> 0.75 -> 0.65 -> 0.55 before shedding post effects.
    expect(ladder[0]).toMatchObject({ kind: 'base', pixelRatio: 2.63, post: 1, taauScale: 0.85 })
    const taauSteps = ladder.filter(r => r.post === 1).map(r => r.taauScale)
    expect(taauSteps).toEqual([0.85, 0.75, 0.65, TAAU_HIGH_DPR_FLOOR])
    expect(ladder.at(-1)).toMatchObject({ kind: 'post', pixelRatio: 2.63, post: 0, taauScale: TAAU_HIGH_DPR_FLOOR })

    // Under sustained slow frames on a manual 100% native selection, the governor sheds TAAU
    // down to 0.55 while preserving the 2.63 output canvas ratio.
    const g = new QualityGovernor({ level: 4, ceiling: 4, levelPinned: true, devicePixelRatio: 2.625, resolution: 1.0, taauAuto: true })
    g.setPostActive(true)
    run(g, 30_000, 38)
    expect(g.settings.pixelRatio).toBe(2.63)
    expect(g.settings.taauScale).toBe(TAAU_HIGH_DPR_FLOOR)
  })

  it('updates TAAUNode renderScale live without resetting valid history', () => {
    const colorTex = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    const depthTex = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    const camera = new THREE.PerspectiveCamera()
    const node = new TAAUNode(texture(colorTex), texture(depthTex), null, camera, 0.85)
    try {
      expect(node.getRenderScale()).toBe(0.85)
      // Simulate established temporal history.
      ;(node as unknown as { _validHistory: boolean })._validHistory = true
      node.setRenderScale(0.75)
      expect(node.getRenderScale()).toBe(0.75)
      expect((node as unknown as { _validHistory: boolean })._validHistory).toBe(true)
      node.setRenderScale(1)
      expect(node.getRenderScale()).toBe(1)
      node.setRenderScale(0.2)
      expect(node.getRenderScale()).toBe(0.5)
    } finally {
      node.dispose()
      colorTex.dispose()
      depthTex.dispose()
    }
  })
})
