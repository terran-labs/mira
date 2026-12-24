import { expect, it } from 'vitest'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { isGlacialLandform, sierraBasinPass } from '../../src/world/terrain/glacialBasin'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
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

// The far-shore buttress (#762): a sheer granite face in the opening view, with a foot a player
// can reach, on every revision 1 world.
it.each([1, 373048, 4242, 90210])('stands a reachable sheer buttress in the opening view on seed %i', seed => {
  const data = generateTerrain(seed, { ...settings, alpineRevision: 1 }, { passes })
  const frame = sierraBasinFrame(data), b = frame.buttress!
  expect(b).not.toBeNull()
  const ground = new HeightSampler(data), normal = { x: 0, y: 1, z: 0 }
  const pad = frame.pad
  const distance = Math.hypot(b.foot.x - pad.x, b.foot.z - pad.z)
  expect(distance).toBeGreaterThanOrEqual(180)
  expect(distance).toBeLessThanOrEqual(340)
  const lx = frame.lake.centre.x - pad.x, lz = frame.lake.centre.z - pad.z, fx = b.foot.x - pad.x, fz = b.foot.z - pad.z
  expect((lx * fx + lz * fz) / (Math.hypot(lx, lz) * Math.hypot(fx, fz))).toBeGreaterThan(Math.cos(25 * Math.PI / 180))
  // Dry ground in front of the foot, 4 to 25 m above the water.
  const front = ground.heightAt(b.foot.x + b.facing.x * 30, b.foot.z + b.facing.z * 30)
  expect(front).toBeGreaterThan(0)
  expect(b.foot.y).toBeGreaterThanOrEqual(4)
  expect(b.foot.y).toBeLessThanOrEqual(25)
  // A face of at least 55 degrees rising at least 60 m above the foot.
  let steepest = 0, top = -Infinity
  for (let t = -40; t <= 200; t += 4) {
    const x = b.foot.x - b.facing.x * t, z = b.foot.z - b.facing.z * t
    top = Math.max(top, ground.heightAndNormalAt(x, z, normal))
    steepest = Math.max(steepest, Math.acos(Math.min(1, normal.y)) * 180 / Math.PI)
  }
  expect(steepest).toBeGreaterThanOrEqual(55)
  expect(top - b.foot.y).toBeGreaterThanOrEqual(60)
})

it('has no buttress at revision 0', () => {
  expect(sierraBasinFrame({ seed: 373048, size: 2048, settings: { ...settings, alpineRevision: 0 } }).buttress).toBeNull()
})
