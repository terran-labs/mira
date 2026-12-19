import { expect, it } from 'vitest'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { isGlacialLandform, sierraBasinPass } from '../../src/world/terrain/sierraBasin'
import { sierraBasinFrame } from '../../src/world/terrain/sierraBasinFrame'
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
  const data = generateTerrain(seed, { ...settings, alpineRevision: 1 }, { passes })
  expect(isGlacialLandform(data)).toBe(true)
  const frame = sierraBasinFrame(data)
  const ground = new HeightSampler(data)
  const { heights, resolution: n } = data
  for (const h of heights) expect(Number.isFinite(h)).toBe(true)
  // The lake holds water at its centre and the inlet; the arrival pad stands dry and level.
  expect(ground.heightAt(frame.lake.centre.x, frame.lake.centre.z)).toBeLessThan(0)
  expect(ground.heightAt(frame.inlet.x, frame.inlet.z)).toBeLessThan(0)
  const pad = data.layout.spawns[0]
  expect(pad.x).toBe(frame.pad.x)
  expect(pad.z).toBe(frame.pad.z)
  const padHeight = ground.heightAt(pad.x, pad.z)
  expect(padHeight).toBeGreaterThan(0)
  for (const [dx, dz] of [[8, 0], [-8, 0], [0, 8], [0, -8]]) expect(Math.abs(ground.heightAt(pad.x + dx, pad.z + dz) - padHeight)).toBeLessThan(1)
  // Islets stand above the water.
  for (const islet of frame.islets) expect(ground.heightAt(islet.x, islet.z)).toBeGreaterThan(0)
  // The waterline outline is the y = 0 crossing: wet just inside it, dry just outside.
  let agree = 0
  for (const p of frame.lake.outline) {
    const dx = p.x - frame.lake.centre.x, dz = p.z - frame.lake.centre.z, l = Math.hypot(dx, dz)
    if (ground.heightAt(p.x - dx / l * 6, p.z - dz / l * 6) < 0 && ground.heightAt(p.x + dx / l * 8, p.z + dz / l * 8) > 0) agree++
  }
  expect(agree).toBeGreaterThanOrEqual(frame.lake.outline.length * .85)
  // The wrapped tile meets itself: first and last rows and columns are the same samples.
  for (let i = 0; i < n; i++) {
    expect(heights[i]).toBe(heights[(n - 1) * n + i])
    expect(heights[i * n]).toBe(heights[i * n + n - 1])
  }
})

it('turns and places the basin by seed at revision 1 and keeps it fixed at revision 0', () => {
  const headings = [1, 373048, 4242, 90210].map(seed => sierraBasinFrame({ seed, size: 2048, settings: { ...settings, alpineRevision: 1 } }).heading)
  for (let a = 0; a < headings.length; a++) for (let b = a + 1; b < headings.length; b++) {
    expect(Math.hypot(headings[a].x - headings[b].x, headings[a].z - headings[b].z)).toBeGreaterThan(.05)
  }
  const fixed = sierraBasinFrame({ seed: 373048, size: 2048, settings: { ...settings, alpineRevision: 0 } })
  expect(fixed.origin).toEqual({ x: 0, z: 0 })
  expect(fixed.toWorld({ x: 37, z: -211 })).toEqual({ x: 37, z: -211 })
  expect(fixed.pad).toMatchObject({ x: 0, z: 24, dirX: 0, dirZ: 1 })
})
