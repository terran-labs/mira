import { expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { pass, vec4 } from 'three/tsl'
import { FALL_OVER_RIVER, WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { CloudBackdrop } from '../../src/fx/post/CloudBackdrop'
import { coverAlpha, seenThroughWater, withoutWater } from '../../src/fx/post/behindWater'
import { ANIMAL_MARK } from '../../src/fx/post/animalHistory'
import { WATER_MARK } from '../../src/world/water/refraction'
import { SEA_SHIELD_NONE, seaShieldDistance, standingWaveDistance } from '../../src/world/water/seaShield'

it('lets a cloud show behind water only by the light the sheets before it let through', () => {
  for (const covers of [[], [1], [0.3], [0.3, 0.5], [0.9, 0.2, 0.4]]) {
    const left = covers.reduce((share, cover) => share * (1 - cover), 1)
    const alpha = covers.reduce(coverAlpha, 1)
    expect(seenThroughWater(alpha)).toBeCloseTo(left, 12)
    expect(withoutWater(alpha, false)).toBe(1)
  }
})

it('keeps the marks that openings, wildlife and ice leave in the same alpha', () => {
  for (const mark of [ANIMAL_MARK, WATER_MARK]) {
    expect(seenThroughWater(mark)).toBe(1)
    expect(withoutWater(mark, true)).toBe(mark)
  }
  for (const share of [0, 0.4, 1]) expect(withoutWater(share, true)).toBe(share)
  // Water over an opening covers its mark, as it did when it blended the ordinary way.
  expect(withoutWater(coverAlpha(0.4, 1), true)).toBe(1)
})

it('marks the cover of water alone, in the scene pass alone, and gives every material back as it was', () => {
  const renderer = new T.WebGPURenderer({ canvas: { width: 64, height: 64 } as HTMLCanvasElement })
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), other = new T.PerspectiveCamera()
  const mesh = (name: string, order: number, blending: T.Blending = T.NormalBlending, transparent = true) => {
    const made = new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial({ transparent, blending }))
    made.name = name; made.renderOrder = order
    return made
  }
  const things = [
    mesh('aurora', WATER_RENDER_ORDER - 8), mesh('rock', 0, T.NormalBlending, false), mesh('sea', WATER_RENDER_ORDER),
    mesh('fall', WATER_RENDER_ORDER + FALL_OVER_RIVER), mesh('beam', WATER_RENDER_ORDER, T.AdditiveBlending), mesh('glass', 3),
  ]
  const look = (m: T.Material) => [m.blending, m.blendSrc, m.blendDst, m.blendEquation, m.blendSrcAlpha, m.blendDstAlpha, m.blendEquationAlpha]
  const before = things.map(thing => look(thing.material))
  const marked: string[] = []
  renderer.setRenderObjectFunction(((object: T.Mesh<T.BufferGeometry, T.Material>, _: unknown, seenBy: T.Camera) => {
    const m = object.material
    if (m.blendEquationAlpha === T.ReverseSubtractEquation) {
      // Only the alpha may differ from NormalBlending.
      expect([m.blending, m.blendSrc, m.blendDst, m.blendEquation]).toEqual([T.CustomBlending, T.SrcAlphaFactor, T.OneMinusSrcAlphaFactor, T.AddEquation])
      marked.push(`${object.name}${seenBy === camera ? '' : ' in a mirror'}`)
    }
  }) as never)
  const beauty = pass(scene, camera, { samples: 0 })
  new CloudBackdrop(beauty, null, true, vec4(0))
  vi.spyOn(renderer, 'render').mockImplementation(() => {
    for (const seenBy of [camera, other]) for (const thing of things)
      renderer.getRenderObjectFunction()!(thing, scene, seenBy, thing.geometry, thing.material, null, null!, null!)
  })
  const frame = new T.NodeFrame()
  frame.renderer = renderer
  try {
    beauty.updateBefore(frame)
    expect(marked).toEqual(['sea', 'fall'])
    expect(things.map(thing => look(thing.material))).toEqual(before)
  } finally {
    beauty.dispose()
    for (const thing of things) { thing.geometry.dispose(); thing.material.dispose() }
  }
})

it('carries the distance to the sea on over the limb without a step, nearer the higher a wave stands', () => {
  const level = 0, invR = 1 / 2000
  for (const camY of [1, 3, 12]) {
    const dip = -Math.sqrt(camY * (2 * 2000 + camY)) / (2000 + camY)
    const ball = seaShieldDistance(camY, dip - 1e-7, level, invR), wave = standingWaveDistance(camY, dip, level, invR)
    expect(Math.abs(wave - ball) / ball).toBeLessThan(0.03)
    let last = wave
    for (const up of [0.02, 0.1, 0.4]) {
      const next = standingWaveDistance(camY, up, level, invR)
      expect(next).toBeLessThanOrEqual(last)
      last = next
    }
  }
  expect(standingWaveDistance(3, 0.1, null, invR)).toBe(SEA_SHIELD_NONE)
  expect(standingWaveDistance(-2, 0.1, level, invR)).toBe(SEA_SHIELD_NONE)
})
