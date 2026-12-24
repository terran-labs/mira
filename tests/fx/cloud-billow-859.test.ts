// Bugs this catches: the settings at 0 changing any cloud pixel, detail painting cloud into clear sky or
// holes into solid cloud, far detail left on to sparkle, and a non-finite number reaching the shader.
import { expect, it } from 'vitest'
import { BILLOW_FADE_FROM, BILLOW_FADE_TO, billowCellMetres, billowFade, billowOpacity, cloudBillowUniforms, cloudBillowWanted, updateCloudBillow } from '../../src/fx/post/cloudBillow'
import { postCloudBillowBody, postCloudBillowDomes, postCloudBillowEdge, postCloudBillowLumps } from '../../src/fx/post/params'
import { presetFor } from '../../src/core/quality'

const frame = { base: 300, thickness: 160, worldSize: 2048, cells: 40, driftX: 3, driftZ: -2, speed: 1 }

it('is off by default at every level, on desktop and phone, and then asks for nothing', () => {
  expect(postCloudBillowEdge.def.default).toBe(0)
  expect(postCloudBillowBody.def.default).toBe(0)
  expect(postCloudBillowDomes.def.default).toBe(0)
  expect(postCloudBillowLumps.def.default).toBe(0)
  for (const profile of ['desktop', 'mobile'] as const) for (let level = 0; level <= 5; level++) {
    const preset = presetFor(level as 0, profile) as Record<string, unknown>
    expect(preset['post.cloudBillowEdge'] ?? 0).toBe(0)
    expect(preset['post.cloudBillowBody'] ?? 0).toBe(0)
    expect(preset['post.cloudBillowDomes'] ?? 0).toBe(0)
    expect(preset['post.cloudBillowLumps'] ?? 0).toBe(0)
  }
  expect(cloudBillowWanted()).toBe(false)
  updateCloudBillow(frame)
  expect(cloudBillowUniforms.edge.value).toBe(0)
  expect(cloudBillowUniforms.body.value).toBe(0)
})

it('never puts cloud in clear sky or a hole in solid cloud', () => {
  for (const noise of [0, 0.25, 0.5, 0.75, 1]) {
    expect(billowOpacity(0, noise, 1)).toBe(0)
    expect(billowOpacity(1, noise, 1)).toBe(1)
    for (let a = 0; a <= 1.0001; a += 0.05) {
      const out = billowOpacity(a, noise, 1)
      expect(out).toBeGreaterThanOrEqual(0)
      expect(out).toBeLessThanOrEqual(1)
    }
  }
  expect(billowOpacity(0.5, 0.5, 1)).toBe(0.5)
  expect(billowOpacity(0.5, 1, 0)).toBe(0.5)
  expect(billowOpacity(0.5, 1, 1)).toBeLessThan(0.5)
  expect(billowOpacity(0.5, 0, 1)).toBeGreaterThan(0.5)
  expect(billowOpacity(Number.NaN, 0.3, 1)).toBe(0)
  expect(billowOpacity(0.4, Number.NaN, 1)).toBe(0.4)
})

it('fades the detail out with distance, to nothing before it is finer than the screen', () => {
  const cell = billowCellMetres(frame.worldSize, frame.cells)
  expect(cell).toBeGreaterThan(1)
  expect(billowFade(0, cell)).toBe(1)
  expect(billowFade(BILLOW_FADE_FROM * cell, cell)).toBe(1)
  expect(billowFade(BILLOW_FADE_TO * cell, cell)).toBe(0)
  expect(billowFade(1e9, cell)).toBe(0)
  expect(billowFade(Number.NaN, cell)).toBe(0)
  let last = 1
  for (let d = 0; d < BILLOW_FADE_TO * cell * 1.2; d += cell * 5) { const f = billowFade(d, cell); expect(f).toBeLessThanOrEqual(last); last = f }
})

it('feeds the shader finite numbers, whatever the frame holds', () => {
  postCloudBillowEdge.value = 1; postCloudBillowBody.value = 1
  try {
    expect(cloudBillowWanted()).toBe(true)
    for (const f of [frame, { base: Number.NaN, thickness: -1, worldSize: 0, cells: 0, driftX: Number.NaN, driftZ: Infinity, speed: Number.NaN }]) {
      updateCloudBillow(f)
      const u = cloudBillowUniforms
      for (const v of [u.edge.value, u.body.value, u.tileScale.value, u.drift.value.x, u.drift.value.y, u.height.value, u.slice.value, u.rate.value, u.fadeFrom.value, u.invFadeSpan.value]) expect(Number.isFinite(v)).toBe(true)
      expect(u.tileScale.value).toBeGreaterThan(0)
    }
  } finally { postCloudBillowEdge.value = 0; postCloudBillowBody.value = 0 }
})
