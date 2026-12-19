import { expect, it } from 'vitest'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { isGlacialLandform, sierraBasinPass } from '../../src/world/terrain/sierraBasin'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'

const settings = { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4 }
const passes = [sierraBasinPass]

// A saved world keeps its ground: a vehicle parked on revision 0 must not be buried or left hanging.
// These checksums are the heights of revision 0 Alpine worlds before the glacial landform (#762).
it.each([[1, 2227894310], [373048, 4200248396]])('keeps revision 0 heights bit for bit on seed %i', (seed, checksum) => {
  expect(terrainChecksum(generateTerrain(seed, settings, { passes }))).toBe(checksum)
  expect(terrainChecksum(generateTerrain(seed, { ...settings, alpineRevision: 0 }, { passes }))).toBe(checksum)
})

it.each([1, 373048, 4242])('keeps the lake, its arrival shelf and a seamless tile in revision 1 on seed %i', seed => {
  const old = generateTerrain(seed, settings, { passes })
  const data = generateTerrain(seed, { ...settings, alpineRevision: 1 }, { passes })
  expect(isGlacialLandform(data)).toBe(true)
  const ground = new HeightSampler(data), before = new HeightSampler(old)
  const { heights, resolution: n } = data
  for (const h of heights) expect(Number.isFinite(h)).toBe(true)
  // The lake still holds water and the pad still stands dry on the same ground.
  expect(ground.heightAt(0, -150)).toBeLessThan(0)
  const pad = data.layout.spawns[0]
  expect(ground.heightAt(pad.x, pad.z)).toBe(before.heightAt(pad.x, pad.z))
  // The wrapped tile meets itself: first and last rows and columns are the same samples.
  for (let i = 0; i < n; i++) {
    expect(heights[i]).toBe(heights[(n - 1) * n + i])
    expect(heights[i * n]).toBe(heights[i * n + n - 1])
  }
  // Ground outside the lake stays above the water plane, so no stray pools appear.
  let dryBelow = 0
  for (let row = 0; row < n; row++) for (let col = 0; col < n; col++) {
    const x = col * data.cell - data.size / 2, z = row * data.cell - data.size / 2
    if (Math.hypot(x, (z + 160) * .75) > 360 && heights[row * n + col] < 0) dryBelow++
  }
  expect(dryBelow).toBe(0)
})
