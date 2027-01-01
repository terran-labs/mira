import { expect, it } from 'vitest'
import { Color, Scene, Vector3, type Mesh } from 'three/webgpu'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import type { TerrainData } from '../../src/world/terrain/generate'
import { LOOK_MARS } from '../../src/world/terrain/marsRegolith'
import { featherLight, mountMurmur } from '../../src/world/murmur/mount'
import { usesAirVolume } from '../../src/world/weather/fog'
import {
  AIR_FLOOR, Errand, Flight, MAX_ACCELERATION, MAX_SPEED, MIMIC_INTERVAL, RADIUS, STEP_SECONDS,
  habitat, perches, PERCH_HEIGHT, relativeVisitor,
} from '../../src/world/murmur/flight'

const home = { x: 2028, y: 50, z: -124, seed: 295906 }
const height = (x: number, z: number) => 7 * Math.sin(x * .1) + 4 * Math.cos(z * .2)
const visitor = { id: 5, x: 54, y: -40, z: 33 }
const model = { points: new Float32Array([1, 1, 1, -1, 0, .5, .25, .5, -.5]) }
const terrain = (seed: number) => ({
  seed, size: 4096, cell: 4, settings: { look: LOOK_MARS },
  layout: { spawns: [{ x: 2030, z: 432, dirX: 0, dirZ: 1 }, { x: -1800, z: -550 }] },
  riftStart: { x: 935.2, z: -999, heading: seed * .01 },
}) as TerrainData

it('keeps the entire flight volume clear of pads and off the actual Rift approach, across seams too', () => {
  for (let i = 0; i < 60; i++) {
    const data = terrain(home.seed + i), start = data.riftStart!
    if (i % 2) start.x = 2040
    const a = habitat(data, height, 0)
    expect(habitat(data, height, 0)).toEqual(a)
    for (const pad of [start, ...data.layout.spawns]) {
      expect(wrapDistance(a.x, a.z, pad.x, pad.z, data.size) - RADIUS).toBeGreaterThan(150)
    }
    const dx = wrapDelta(start.x, a.x, data.size), dz = wrapDelta(start.z, a.z, data.size)
    const forward = -Math.sin(start.heading) * dx - Math.cos(start.heading) * dz
    expect(forward + RADIUS).toBeLessThan(Math.hypot(dx, dz) * .5)
    expect(a.y + AIR_FLOOR).toBeGreaterThan(height(a.x, a.z))
  }
  expect(relativeVisitor(home, 4096, 4, { ...home, x: -2040 })?.x).toBe(28)
})

it('keeps the actual draw buffers fixed when the camera whips around and a distant vehicle crosses the map', () => {
  const data = terrain(home.seed), scene = new Scene(), camera = { position: new Vector3() }
  const at = new Vector3()
  const flock = mountMurmur({ scene, camera } as Game, {
    light: { sunColor: new Color(), hemiSky: new Color(), lightDirection: new Vector3(0, 1, 0) },
    data: () => data, heightAt: height, others: () => [],
    self: () => ({ id: 0, vehicle: { object: scene, body: { translation: () => at } } }),
  })
  try {
    const [mesh] = [...flock.precompileMeshes!()] as Mesh[]
    expect(mesh.material).toMatchObject({ fog: true, depthTest: true, forceSinglePass: true })
    expect(usesAirVolume(mesh.material)).toBe(false)
    const a = mesh.userData.home
    const points = () => Array.from({ length: 4 }, (_, i) => mesh.geometry.getAttribute('murmur' + i).array.slice())
    const first = points()
    for (let i = 0; i < 80; i++) {
      camera.position.set(8000 * Math.sin(i), 60, 8000 * Math.cos(i))
      at.set(a.x + 600 * Math.sin(i), a.y, a.z + 600 * Math.cos(i))
      flock.renderUpdate!(.025, 0)
    }
    expect(points().every((p, i) => p.every((v, j) => v === first[i][j]))).toBe(true)
    expect(mesh.userData.home).toEqual(habitat(data, height, 0))
  } finally { flock.dispose!() }
})

// Evaluate the same four buffers and weights that the vertex shader reads.
function sample(f: Flight, i: number, w: number[], out: Vector3) {
  const p = f.controls
  function axis(j: number) {
    return p[0][j] * w[0] + p[1][j] * w[1] + p[2][j] * w[2] + p[3][j] * w[3]
  }
  return out.set(axis(i * 4), axis(i * 4 + 1), axis(i * 4 + 2))
}

it('finds usable rock beside a peak too steep to land on', () => {
  const data = terrain(522585)
  const peak = habitat(data, () => 10, 0)
  const rock = (x: number, z: number) => Math.max(10, 100 - 4 * Math.hypot(x - peak.x, z - peak.z))
  const a = habitat(data, rock, 0)
  expect(perches(a, 128, rock, 0).some(n => n !== 0)).toBe(true)
})

it('lands each bird on dry terrain and holds still through the spline', () => {
  const ground = (x: number, z: number) => x < 0 ? -12 : 8 + .12 * x + .07 * z
  for (const seed of [805110, 102488, 238933]) {
    const a = { x: 0, y: 32, z: 0, seed }
    const f = new Flight(a, 256, 0, ground, 0)
    const p = new Vector3(), velocity = new Vector3()
    let landed = 0, gap = 0, speed = 0, clearance = Infinity
    for (let tick = 0; tick < 36 * 4; tick++) {
      f.advance(STEP_SECONDS / 4, (tick + 1) * STEP_SECONDS / 4, () => undefined, () => null, 34)
      for (let i = 0; i < f.count; i++) {
        sample(f, i, f.weights, p)
        const y = ground(p.x, p.z)
        clearance = Math.min(clearance, a.y + p.y - y)
        if (!f.controls.every(b => b[i * 4 + 3] === -1)) continue
        landed++
        if (y <= 0) throw Error('landed in water')
        gap = Math.max(gap, Math.abs(a.y + p.y - y - PERCH_HEIGHT))
        speed = Math.max(speed, sample(f, i, f.velocity, velocity).length())
      }
    }
    expect(landed).toBeGreaterThan(0)
    expect(clearance).toBeGreaterThan(0)
    expect(gap).toBeLessThan(1e-4)
    expect(speed).toBeLessThan(1e-5)
  }
})

it('breaks up rows and equal clumps even on a perfectly level shelf', () => {
  const a = { x: 0, y: 18, z: 0, seed: 805110 }
  const seats = perches(a, 1024, () => 0, -1)
  expect(perches(a, 128, () => 0, -1)).toEqual(seats.slice(0, 128 * 3))
  const remaining = new Set<number>()
  for (let i = 0; i < seats.length; i += 3) if (seats[i + 1]) remaining.add(i)
  // Recover clumps from adjacent birds, independently of the planner.
  const sizes: number[] = [], centres: number[] = []
  for (const first of remaining) {
    const group = [first]
    remaining.delete(first)
    let x = 0
    for (const i of group) {
      x += seats[i]
      for (const j of remaining) {
        if ((seats[i] - seats[j]) ** 2 + (seats[i + 2] - seats[j + 2]) ** 2 < 1) {
          group.push(j)
          remaining.delete(j)
        }
      }
    }
    sizes.push(group.length)
    centres.push(x / group.length)
  }
  expect(new Set(sizes).size).toBeGreaterThan(1)
  centres.sort((a, b) => a - b)
  const gaps = centres.slice(1).map((x, i) => Math.round(x - centres[i]))
  expect(new Set(gaps).size).toBeGreaterThan(1)
  expect(perches(a, 128, () => -5, 0).every(n => n === 0)).toBe(true)
})

it('reflects the live key and sky with no self illumination at night', () => {
  const light = { sunColor: new Color(3, 2, 1), hemiSky: new Color(.2, .3, .4), lightDirection: new Vector3(0, 1, 0) }
  const out = new Color(), day = featherLight(out, light).r
  light.sunColor.setRGB(.03, .04, .05)
  light.hemiSky.setRGB(.01, .02, .03)
  featherLight(out, light)
  expect(out.r).toBeLessThan(day)
  expect(out.b).toBeGreaterThan(out.r)
  light.hemiSky.setRGB(0, 0, 0)
  light.lightDirection.y = -1
  expect(featherLight(out, light).toArray()).toEqual([0, 0, 0])
})

it('bounds every bird through rapid visitor motion, clock changes, gathering and release', () => {
  const count = 1024, f = new Flight(home, count, 0, height)
  const p = new Vector3(), v = new Vector3(), last = new Float64Array(count * 6)
  let speed = 0, acceleration = 0, radius = 0, clock = 0
  const dt = STEP_SECONDS / 8
  let mirrored = false
  for (let tick = 0; tick <= (MIMIC_INTERVAL + 20) * 8; tick++) {
    if (tick === 32) clock += 1800000000
    const guest = { ...visitor, x: 96 * Math.sin(tick), z: 96 * Math.cos(tick) }
    f.advance(tick ? dt : 0, clock, () => guest, () => model, 80)
    mirrored ||= f.subject >= 0
    for (let i = 0; i < count; i++) {
      sample(f, i, f.weights, p)
      sample(f, i, f.velocity, v)
      radius = Math.max(radius, p.length())
      speed = Math.max(speed, v.length())
      const j = i * 6
      if (tick) {
        const diff = (a: number, b: number, c: number, k: number) =>
          Math.sqrt((a - last[k]) ** 2 + (b - last[k + 1]) ** 2 + (c - last[k + 2]) ** 2) / dt
        speed = Math.max(speed, diff(p.x, p.y, p.z, j))
        acceleration = Math.max(acceleration, diff(v.x, v.y, v.z, j + 3))
      }
      p.toArray(last, j)
      v.toArray(last, j + 3)
    }
    clock += dt
  }
  expect(mirrored).toBe(true)
  expect(radius).toBeLessThanOrEqual(RADIUS)
  expect(speed).toBeLessThanOrEqual(MAX_SPEED)
  expect(acceleration).toBeLessThanOrEqual(MAX_ACCELERATION)
})

it('shares autonomous routes with a late phone client and lets individuals change errands', () => {
  const start = 1800000000, early = new Flight(home, 1024, start, height)
  const jobs = early.errand.slice()
  let variety = 0, waves = 0, switched = 0
  for (let leg = 1; leg <= 72; leg++) {
    const clock = start + leg * STEP_SECONDS
    early.advance(STEP_SECONDS, clock, () => undefined, () => null, 34)
    if (leg === 37) {
      const late = new Flight(home, 128, clock, height)
      expect(early.controls.map(p => p.slice(0, 128 * 4))).toEqual(late.controls)
      late.weights.forEach((w, i) => expect(w).toBeCloseTo(early.weights[i], 5))
    }
    if (early.errand.filter(e => e === Errand.Wave).length > early.count / 2) waves++
    else {
      variety = Math.max(variety, new Set(early.errand).size)
      switched = Math.max(switched, early.errand.filter((e, i) => e !== jobs[i]).length)
    }
  }
  expect(variety).toBeGreaterThanOrEqual(4)
  expect(switched).toBeGreaterThan(early.count / 3)
  expect(waves).toBeGreaterThan(0)
  expect(waves).toBeLessThan(18)
})

it('allows small visits, requires a lingering guest and finishes a rare portrait after departure', () => {
  const f = new Flight(home, 128, 0, height), passer = new Flight(home, 16, 0, height)
  const starts: number[] = []
  let drawing = 0, visits = 0, away = 0
  for (let leg = 1; leg <= MIMIC_INTERVAL * 4; leg++) {
    const time = leg * STEP_SECONDS, previous = f.subject
    f.advance(STEP_SECONDS, time, () => away > 0 ? undefined : visitor, () => model, 34)
    passer.advance(STEP_SECONDS, time, () => leg % 2 ? visitor : undefined, () => model, 34)
    expect(passer.subject).toBe(-1)
    if (away > 0) away--
    if (f.subject >= 0) {
      if (previous < 0) { starts.push(leg); away = 6 }
      drawing++
    }
    const scouts = f.errand.filter(e => e === Errand.Visit).length
    if (scouts) { visits++; expect(scouts).toBeLessThan(f.count / 2) }
  }
  expect(visits).toBeGreaterThan(0)
  expect(starts.length).toBeGreaterThan(1)
  for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(MIMIC_INTERVAL)
  expect(drawing).toBeGreaterThan(starts.length)
  expect(drawing / (4 * MIMIC_INTERVAL)).toBeLessThan(.05)
})
