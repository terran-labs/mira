import { expect, it } from 'vitest'
import { Color } from 'three/webgpu'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { gardenDesign } from '../../src/world/architecture/spaceBaseGardens'
import { auditStructureClearance, isClearOfDrivables, LEVIATHAN_MIN_HALF_WIDTH } from '../../src/world/architecture/grammar'
import { applySpaceBaseHolidayPalette, createSpaceBaseHolidayUniforms } from '../../src/world/architecture/baseHolidayLamps'
import { celebrationById } from '../../src/world/creatures/celebrations'

it.each([910692, 1, 17])('leaves driving room between lunar landmarks and a clear arrival on seed %i', seed => {
  applyPlanet('moon', seed, { nameSeed: 456746464 })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  const site = data.spaceBases?.[0]
  if (!site?.plan?.arrivalDisc) throw Error('Missing lunar landing')
  const { plan } = site
  const pad = site.plan.arrivalDisc
  const sampler = new HeightSampler(data)
  const c = Math.cos(site.yaw), s = Math.sin(site.yaw)
  const ground = (x: number, z: number) =>
    sampler.heightAt(site.x + c * x + s * z, site.z - s * x + c * z) - site.y
  const avenues = plan.primitives.filter(p => p.kind === 'avenue')
  const buildings = plan.primitives.flatMap(p => {
    switch (p.kind) {
      case 'room': return [{ x: p.x, z: p.z, r: Math.hypot(p.halfWidth + p.wallThickness, p.length / 2) }]
      case 'spire': return [{ x: p.x, z: p.z, r: p.orreryRadius ?? p.baseRadius * 1.5 }]
      case 'dome': return [{ x: p.x, z: p.z, r: p.radius }]
      default: return []
    }
  })
  expect(buildings.length).toBeGreaterThanOrEqual(4)
  for (const [i, a] of buildings.entries()) {
    for (const b of buildings.slice(i + 1)) {
      expect(Math.hypot(a.x - b.x, a.z - b.z) - a.r - b.r).toBeGreaterThanOrEqual(2 * LEVIATHAN_MIN_HALF_WIDTH)
    }
    expect(isClearOfDrivables(a.x, a.z, a.r, avenues)).toBe(true)
    expect(Math.hypot(a.x - pad.x, a.z - pad.z)).toBeGreaterThan(a.r + pad.radius)
  }
  for (const p of plan.primitives) {
    if (p.kind === 'spire') {
      expect(isClearOfDrivables(p.x, p.z, p.orreryRadius ?? p.baseRadius * 1.5, plan.primitives)).toBe(true)
      expect(Math.abs(ground(p.x, p.z) - p.y)).toBeLessThan(0.5)
    }
    if (p.kind !== 'arch') continue
    // An arch spans the lane. Only its two piers must clear the pavement.
    for (const side of [-1, 1]) {
      const d = side * (p.halfSpan + p.thickness / 2)
      const x = p.x + Math.cos(p.yaw) * d, z = p.z - Math.sin(p.yaw) * d
      expect(isClearOfDrivables(x, z, p.thickness, avenues)).toBe(true)
      expect(Math.hypot(x - pad.x, z - pad.z)).toBeGreaterThan(p.thickness + pad.radius)
    }
  }
  expect(auditStructureClearance(plan)).toEqual([])
})

it('keeps Moon paint, glass, lamps and beacon cool even on a holiday night', () => {
  const { plan } = gardenDesign('moon', generateWorldSpaceBase('pavilion-hangar', 7, 910692))
  const cool = (color: Color) => {
    const { r, g, b } = color.clone().convertLinearToSRGB()
    expect(r).toBeLessThanOrEqual(g)
    expect(g).toBeLessThanOrEqual(b)
    expect(b - r).toBeLessThanOrEqual(0.5)
    expect(g - r).toBeLessThanOrEqual((b - r) * 0.7)
  }
  for (const hex of Object.values(plan.palette)) if (hex.startsWith('#')) cool(new Color(hex))
  const lamps = createSpaceBaseHolidayUniforms()
  const festival = celebrationById('winter-solstice')!
  applySpaceBaseHolidayPalette(lamps, festival, 1)
  const original = lamps.primary.value.clone()
  applySpaceBaseHolidayPalette(lamps, festival, 1, true)
  for (const lamp of [lamps.primary, lamps.secondary, lamps.accent, lamps.glow, lamps.beacon, lamps.window]) cool(lamp.value)
  applySpaceBaseHolidayPalette(lamps, null, 1, true)
  cool(lamps.window.value)
  cool(lamps.beacon.value)
  applySpaceBaseHolidayPalette(lamps, festival, 1)
  expect(lamps.primary.value.equals(original)).toBe(true)
})
