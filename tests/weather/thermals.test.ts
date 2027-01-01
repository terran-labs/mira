import { localizedThermals, thermalClimb, thermalRadius, worldGravity, worldSeed } from '../../shared/params'
import { PerspectiveCamera, Scene, Vector3, type Mesh } from 'three/webgpu'
import { expect, it } from 'vitest'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { ThermalPlumes } from '../../src/world/weather/ThermalPlumes'
import { SPARKLE, addThermalWind, buildThermals, plumePosition, sparkleLight, sparkleSize, thermalAcceleration, thermalColumns } from '../../src/world/weather/thermals'

it('keeps the same updraft on either side of the world seam', () => {
  const terrain = { size: 500, wrapSize: 500, heightAt: () => 0,
    vents: () => [{ x: 248, y: 0, z: 0, size: 3 }] } as unknown as Terrain
  const columns = buildThermals(terrain, 42)
  expect(buildThermals(terrain, 42)).toEqual(columns)
  function sample(x: number, y: number) {
    const out = { x: 0, y: 0, z: 0 }
    addThermalWind(columns, terrain.size, { x, y, z: 0 }, 1, out)
    return out
  }
  expect(sample(-249, 35)).toEqual(sample(251, 35))
  expect(sample(-249, 35).y).toBeGreaterThan(0)
  expect(sample(248, 0).y).toBe(0)
  expect(sample(248, columns[0]!.height).y).toBe(0)
})

// Issue 184: columns rooted on a deep sea bed drew their strands through the water, where
// they swept across a submerged camera as giant pale bands, and lifted vehicles under water.
it('starts a thermal at the liquid surface, never on a sunken bed', () => {
  const level = 0
  // A sea floor of steep ridges 40 to 80 m down, and one vent on it.
  const heightAt = (x: number, z: number) => -60 + 20 * Math.sin(x * 0.03) * Math.cos(z * 0.03)
  const terrain = { size: 2000, wrapSize: 2000, heightAt, liquidLevelAt: () => level,
    vents: () => [{ x: 10, y: heightAt(10, 10), z: 10, size: 4 }] } as unknown as Terrain
  const columns = buildThermals(terrain, 4)
  expect(columns).toHaveLength(1)
  for (const c of columns) {
    expect(c.y).toBe(level)
    const below = { x: 0, y: 0, z: 0 }, above = { x: 0, y: 0, z: 0 }
    addThermalWind(columns, terrain.size, { x: c.x, y: level - 5, z: c.z }, 1, below)
    addThermalWind(columns, terrain.size, { x: c.x, y: level + c.height / 2, z: c.z }, 1, above)
    expect(below).toEqual({ x: 0, y: 0, z: 0 })
    expect(above.y).toBeGreaterThan(0)
  }
})

it('leaves a thermal over dry ground on the ground', () => {
  const terrain = { size: 500, wrapSize: 500, heightAt: () => 30, liquidLevelAt: () => 0,
    vents: () => [{ x: 0, y: 30, z: 0, size: 3 }] } as unknown as Terrain
  expect(buildThermals(terrain, 4)[0]!.y).toBe(30)
})


it('keeps the visible pocket inside the lift field as host and guest retune its radius', () => {
  const terrain = () => ({ vents: () => [{ x: 0, y: 0, z: 0, size: 12 }] }) as unknown as Terrain
  const host = terrain(), guest = terrain()
  const previous = localizedThermals.value, radius = thermalRadius.value
  try {
    localizedThermals.value = 0
    expect(thermalColumns(host, 1)[0].radius).toBe(60)
    localizedThermals.value = localizedThermals.def.default
    const initial = thermalColumns(host, 1)[0]
    expect(initial.radius).toBeLessThan(60)
    thermalRadius.value = 2 * radius
    const column = thermalColumns(host, 1)[0]
    expect(column.radius).toBeCloseTo(2 * initial.radius)
    expect(thermalColumns(guest, 1)[0]).toEqual(column)
    const point = { x: 0, y: 0, z: 0 }
    plumePosition(column, 15, 16, 0, 0.95, true, point)
    expect(point.y).toBeCloseTo(column.height * 0.95)
    expect(Math.hypot(point.x, point.z)).toBeGreaterThan(column.radius * 0.9)
    const wind = { x: 0, y: 0, z: 0 }
    addThermalWind([column], undefined, point, 1, wind)
    expect(wind.y).toBeGreaterThan(0)
    wind.y = 0
    addThermalWind([column], undefined, { ...point, x: column.radius + 1 }, 1, wind)
    expect(wind.y).toBe(0)
  } finally {
    localizedThermals.value = previous
    thermalRadius.value = radius
  }
})


it('stops adding upward acceleration when the vehicle reaches the tuned climb limit', () => {
  const cap = thermalClimb.value
  for (const strength of [0.1, 0.6, 1]) {
    let speed = 0
    for (let i = 0; i < 600; i++) {
      speed += thermalAcceleration(strength, cap, speed, worldGravity.value) / 60
      expect(speed).toBeLessThanOrEqual(cap)
    }
    expect(speed).toBeGreaterThan(0)
    expect(thermalAcceleration(strength, cap, cap + 1, worldGravity.value)).toBe(0)
  }
})

// Issue 376. The owner, 6 December 2026: thermals looked like "giant squiggles" and "giant blobs
// in the sky"; they are to be subtle sparkles. So what marks a thermal stays a speck: a hand
// wide up close, a pixel or two from far off, and never a patch of sky at any distance.
it('draws a thermal as specks, never as blobs, at every distance and size setting', () => {
  for (const scale of [0.3, 1, 3]) for (let i = 0; i < SPARKLE.count; i++) {
    for (const distance of [0.5, 5, 40, 120, 280]) {
      const size = sparkleSize(i, distance, scale)
      expect(size).toBeGreaterThan(0)
      expect(Number.isFinite(size)).toBe(true)
      // Never wider than its own small self or a few pixels, whichever is more, and never wider than a fleck close to.
      expect(size).toBeLessThanOrEqual(Math.max((SPARKLE.size + SPARKLE.vary) * scale, distance * SPARKLE.pixel) + 1e-9)
      expect(size / distance).toBeLessThanOrEqual(Math.max(SPARKLE.near * scale, SPARKLE.pixel) + 1e-9)
    }
  }
})

it('fades every sparkle in from nothing and out to nothing, and keeps it finite', () => {
  for (let i = 0; i < SPARKLE.count; i++) {
    expect(sparkleLight(i, 3.7, 0)).toBeCloseTo(0, 9)
    expect(sparkleLight(i, 3.7, 1)).toBeCloseTo(0, 9)
    for (let t = 0; t < 30; t += 0.37) {
      const light = sparkleLight(i, t, (t * 0.03 + i * 0.618) % 1)
      expect(light).toBeGreaterThanOrEqual(0)
      expect(light).toBeLessThanOrEqual(1)
    }
  }
})

it('keeps every sparkle inside the column a vehicle catches lift in', () => {
  const column = { x: 10, y: 5, z: -20, radius: 24, height: 160 }
  const point = { x: 0, y: 0, z: 0 }
  for (let i = 0; i < SPARKLE.count; i++) for (const phase of [0.02, 0.3, 0.6, 0.98]) {
    plumePosition(column, i, SPARKLE.count, i * 2.39996 + column.x, phase, true, point)
    expect(Math.hypot(point.x - column.x, point.z - column.z)).toBeLessThan(column.radius)
    expect(point.y).toBeGreaterThan(column.y)
    expect(point.y).toBeLessThan(column.y + column.height)
  }
})

// Issue 1449. Seen from 200 metres, a thermal was a curved line of white dots with nothing in the middle, which players
// took for a fault in the sky: each mote's height followed from its bearing. A pilot is to see a loose column of shimmer.
// It is read from what is drawn, from the moment a world is entered to ten minutes later.
it('fills a column with sparkles, never strung along one line', () => {
  const terrain = { size: 2000, wrapSize: 2000, heightAt: () => 0, vents: () => [{ x: 0, y: 0, z: 0, size: 12 }] } as unknown as Terrain
  const scene = new Scene(), camera = new PerspectiveCamera()
  const column = thermalColumns(terrain, worldSeed.value)[0]!
  camera.position.set(column.x + 150, column.y + column.height / 2, column.z)
  const plumes = new ThermalPlumes({ scene, camera } as unknown as Game, terrain, new Vector3(0, 1, 0))
  try {
    const { geometry } = scene.getObjectByName('thermal-plumes') as Mesh & { geometry: { instanceCount: number } }
    for (let minute = 0; minute <= 10; minute++) {
      if (minute) plumes.update(60)
      expect(geometry.instanceCount).toBe(SPARKLE.count)
      const at = geometry.getAttribute('plumeCentre')
      const motes = Array.from({ length: SPARKLE.count }, (_, i) => ({
        bearing: Math.atan2(at.getZ(i) - column.z, at.getX(i) - column.x) / (2 * Math.PI) + 0.5, height: (at.getY(i) - column.y) / column.height,
      })).sort((p, q) => p.bearing - q.bearing)
      // Neighbours in bearing stand at heights of their own: a quarter of the column apart on average if height is
      // free of bearing, next to nothing on a line.
      const apart = motes.reduce((sum, m, i) => { const d = Math.abs(m.height - motes[(i + 1) % motes.length]!.height); return sum + Math.min(d, 1 - d) }, 0) / motes.length
      expect(apart, `minute ${minute}`).toBeGreaterThan(0.15)
      // And no side of the column is empty for most of its height.
      for (let side = 0; side < 6; side++) {
        const heights = [0, ...motes.filter(m => Math.min(5, Math.floor(m.bearing * 6)) === side).map(m => m.height).sort((p, q) => p - q), 1]
        expect(Math.max(...heights.slice(1).map((h, i) => h - heights[i]!)), `minute ${minute}, side ${side}`).toBeLessThan(0.75)
      }
    }
  } finally { plumes.dispose() }
})
