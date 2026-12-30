import { afterEach, expect, it } from 'vitest'
import { Object3D, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { params, vehicleGroundShade } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { presetCell } from '../../src/core/quality'
import { postContact } from '../../src/fx/post/params'
import { activeVehicles, type Vehicle } from '../../src/vehicles/Vehicle'
import { shadowQuality } from '../../src/world/sky/skyParams'
import type { Terrain } from '../../src/world/Terrain'
import { setSkyAccessGrids } from '../../src/world/terrain/caves/skyAccessNodes'
import { PAD_RIM_HEIGHT } from '../../src/world/terrain/roadConstants'
import { VehicleShade, type ShadeSource } from '../../src/world/vehicleShade'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'

const saved = params.snapshot('all')
const sun = new Vector3()
let shade: VehicleShade
const live: Vehicle[] = []
afterEach(() => {
  shade?.dispose()
  for (const v of live.splice(0)) activeVehicles.delete(v)
  params.applySnapshot(saved)
  setSkyAccessGrids([], 0)
})

function car(x = 0): ShadeSource {
  const object = new Object3D()
  object.position.set(x, 1, 0)
  return { object, restHeight: () => 1, standingPlan: () => ({ beam: 1, nose: 2, tail: 2, top: 1 }), isLocal: true }
}

function setup(cars: ShadeSource[], ground: Partial<Terrain> = {}) {
  const camera = new PerspectiveCamera(60, 2, .1, 500)
  camera.position.set(0, 4, 9)
  const game = { scene: new Scene(), camera, renderer: { domElement: { height: 800 } }, quality: { governor: { level: 2 } } }
  params.set(vehicleGroundShade.def.id, presetCell(vehicleGroundShade.def.id, 2, 'mobile')!)
  params.set(shadowQuality.def.id, 0)
  params.set(postContact.def.id, 0)
  sun.set(0, 1, 0)
  const terrain = { heightAt: () => 0, vehicleShadeSources: () => cars, ...ground }
  shade = new VehicleShade(game as unknown as Game, terrain as Terrain, sun)
  return Object.assign(game, { terrain })
}

it('uses the same covered draw for player, bots, remote vehicles and traffic', () => {
  const traffic: ShadeSource[] = []
  const game = setup(traffic)
  const { mesh } = shade
  expect([...shade.precompileMeshes()]).toEqual([mesh])
  expect(trackedAcrossWater().has(mesh)).toBe(true)
  expect(mesh.material.depthWrite).toBe(false)
  expect(mesh.material.depthTest).toBe(true)
  function add(x: number) {
    const v = car(x) as Vehicle
    game.scene.add(v.object)
    live.push(v)
    activeVehicles.add(v)
  }
  add(-3)
  shade.renderUpdate()
  const count = mesh.geometry.drawRange.count
  expect(mesh.visible).toBe(true)
  expect(count).toBeGreaterThan(0)
  add(-6); add(-9)
  for (let i = 0; i < 5; i++) traffic.push(car(i * 3))
  shade.renderUpdate()
  const g = shade.mesh.geometry
  expect(g.drawRange.count).toBe(8 * count)
  expect(g.groups).toHaveLength(0)
  const p = g.getAttribute('position')
  for (let i = g.drawRange.start; i < g.drawRange.start + g.drawRange.count; i += 3) {
    const a = g.index!.getX(i), b = g.index!.getX(i + 1), c = g.index!.getX(i + 2)
    const up = (p.getZ(b) - p.getZ(a)) * (p.getX(c) - p.getX(a)) - (p.getX(b) - p.getX(a)) * (p.getZ(c) - p.getZ(a))
    expect(up).toBeGreaterThan(0)
  }
  shade.dispose()
  expect(trackedAcrossWater().has(mesh)).toBe(false)
  expect(mesh.parent).toBeNull()
})

it('does not double a real shadow or draw outside phone Medium', () => {
  const game = setup([car()])
  for (const level of [0, 1, 2, 3, 4, 5] as const) {
    expect(presetCell(vehicleGroundShade.def.id, level, 'desktop')).toBe(0)
    game.quality.governor.level = level
    shade.renderUpdate()
    expect(shade.mesh.visible).toBe(level === 2)
  }
  game.quality.governor.level = 2
  for (const p of [shadowQuality, postContact]) {
    params.set(p.def.id, 1)
    shade.renderUpdate()
    expect(shade.mesh.visible).toBe(false)
    params.set(p.def.id, 0)
  }
})

it('keeps wheel contacts over a sloped deck above water, and clears the patch at takeoff', () => {
  const v = car()
  v.object.position.y += 10
  const wheels = [-1, 1].map(x => ({ point: new Vector3(x, 10 + x / 4, 0), normal: new Vector3(-.25, 1, 0).normalize(), grounded: true, slip: 0 }))
  v.getWheelEffects = () => wheels
  setup([v], { liquidCrestAt: () => 1 })
  shade.renderUpdate()
  expect(shade.mesh.visible).toBe(true)
  const p = shade.mesh.geometry.getAttribute('position')
  for (let i = 0; i < shade.mesh.geometry.drawRange.count; i++) {
    const start = shade.mesh.geometry.drawRange.start
    const j = shade.mesh.geometry.index!.getX(start + i)
    expect(p.getY(j) - p.getX(j) / 4).toBeCloseTo(p.getY(shade.mesh.geometry.index!.getX(start)))
  }
  for (const w of wheels) w.grounded = false
  shade.renderUpdate()
  expect(shade.mesh.visible).toBe(false)
})

it('keeps every stretched spoke parallel to a tilted road at low sun', () => {
  const v = car()
  v.object.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), .3)
  const road = (x: number, z: number) => .22 * x - .13 * z
  v.getWheelEffects = () => [-1, 1].map(x => ({
    point: new Vector3(x, road(x, 0), 0), normal: new Vector3(-.22, 1, .13).normalize(), grounded: true, slip: 0,
  }))
  setup([v], { renderHeightAt: road })
  sun.set(-.95, .31, .1).normalize()
  shade.renderUpdate()
  const g = shade.mesh.geometry, p = g.getAttribute('position')
  expect(shade.mesh.visible).toBe(true)
  const clearance = p.getY(g.index!.getX(g.drawRange.start))
  for (let i = 0; i < g.drawRange.count; i++) {
    const j = g.index!.getX(g.drawRange.start + i)
    expect(p.getY(j) - road(p.getX(j), p.getZ(j))).toBeCloseTo(clearance, 5)
  }
})

it('keeps the shadow on fixed sea ice over a shallow bank and clear of open leads', () => {
  const v = car()
  v.getWheelEffects = () => [-1, 1].map(x => ({
    point: new Vector3(x, 0, 0), normal: new Vector3(0, 1, 0), grounded: true, slip: 0,
  }))
  let open = false
  setup([v], {
    iceSurfaceLevel: 0, renderHeightAt: x => x > 0 ? -.36 : -3,
    liquidCrestAt: x => open && x > 1 ? .05 : -Infinity,
  })
  sun.set(.8, .2, 0).normalize()
  shade.renderUpdate()
  expect(shade.mesh.visible).toBe(true)
  const g = shade.mesh.geometry, p = g.getAttribute('position')
  for (let i = 0; i < g.drawRange.count; i++)
    expect(p.getY(g.index!.getX(g.drawRange.start + i))).toBeGreaterThan(0)
  open = true
  shade.renderUpdate()
  expect(shade.mesh.visible).toBe(false)
})

it('clears a rounded road crown between contacts with the existing rim samples', () => {
  const v = car()
  const road = (x: number) => .1 * (.9 * .9 - x * x)
  v.getWheelEffects = () => [-.9, .9].map(x => ({
    point: new Vector3(x, road(x), 0), normal: new Vector3(.2 * x, 1, 0).normalize(), grounded: true, slip: 0,
  }))
  let probes = 0
  setup([v], { renderHeightAt: x => { probes++; return road(x) } })
  shade.renderUpdate()
  expect(probes).toBeLessThanOrEqual(6)
  expect(shade.mesh.visible).toBe(true)
  const g = shade.mesh.geometry
  expect(g.getAttribute('position').getY(g.index!.getX(g.drawRange.start))).toBeGreaterThan(road(0))
})

it('clears the top of the pad bevel when a tyre crosses the rim', () => {
  const v = car(5)
  v.getWheelEffects = () => [4, 6].map(x => ({ point: new Vector3(x, 0, 0), normal: new Vector3(0, 1, 0), grounded: true, slip: 0 }))
  setup([v], { materializationPoint: () => ({ position: new Vector3(0, 2, 0), heading: 0 }) })
  shade.renderUpdate()
  const g = shade.mesh.geometry
  expect(shade.mesh.visible).toBe(true)
  for (let i = 0; i < g.drawRange.count; i++)
    expect(g.getAttribute('position').getY(g.index!.getX(g.drawRange.start + i))).toBeGreaterThan(PAD_RIM_HEIGHT)
})

it('widens and softens in flight, fades at the edge, and stretches away from the sun', () => {
  const v = car()
  setup([v])
  function read() {
    shade.renderUpdate()
    const g = shade.mesh.geometry, p = g.getAttribute('position'), a = g.getAttribute('color')
    let left = 0, right = 0
    for (let i = 0; i < g.drawRange.count; i++) {
      const j = g.index!.getX(g.drawRange.start + i)
      left = Math.min(left, p.getX(j))
      right = Math.max(right, p.getX(j))
    }
    return { alpha: a.getW(g.index!.getX(g.drawRange.start)), left, right }
  }
  const down = read()
  expect(down.alpha).toBeGreaterThan(0)
  expect(down.alpha).toBeLessThan(1)
  v.object.position.y++
  const up = read()
  expect(up.alpha).toBeLessThan(down.alpha)
  expect(up.left).toBeLessThan(down.left)
  v.object.position.y--
  sun.set(1, .2, 0).normalize()
  const low = read()
  expect(low.left).toBeLessThan(down.left)
  expect(low.right).toBeCloseTo(down.right)
})

it('draws each contact independently, including six wheels, no wheels and a rolling shell', () => {
  const v = car()
  const wheels = Array.from({ length: 6 }, (_, i) => ({
    x: i % 2 ? .9 : -.9, z: Math.floor(i / 2) - 1, y: -.6, radius: .4, width: .3, rimSpeed: 0,
  }))
  let anchors = wheels.slice(0, 0)
  v.getWaterWheels = () => anchors
  setup([v])
  const g = shade.mesh.geometry
  function count() { shade.renderUpdate(); return g.drawRange.count }
  const body = count()
  anchors = wheels.slice(0, 2)
  const spot = (count() - body) / 2
  expect(spot).toBeGreaterThan(0)
  anchors = wheels
  expect(count()).toBe(body + 6 * spot)
  const colors = g.getAttribute('color')
  const first = g.index!.getX(g.drawRange.start + body)
  const full = colors.getW(first)
  expect(full).toBeGreaterThan(0)
  wheels[0].y += .075
  expect(count()).toBe(body + 6 * spot)
  expect(colors.getW(first)).toBeLessThan(full)
  wheels[0].y += .1
  expect(count()).toBe(body + 5 * spot)
  v.zorb = { radius: 2, offset: new Vector3(0, 1, 0) }
  expect(count()).toBe(body + spot)
  const shell = colors.getW(g.index!.getX(g.drawRange.start))
  expect(shell + (1 - shell) * colors.getW(first)).toBeCloseTo(vehicleGroundShade.value)
  v.object.position.x = 44
  expect(count()).toBe(body)
})

it('uses each tyre normal without extra height probes and supplies only the missing darkness', () => {
  const v = car()
  const wheels = [-1, 1].map(x => ({ x, z: 0, y: -.6, radius: .4, width: .3, rimSpeed: 0 }))
  const hits = wheels.map(w => ({ point: new Vector3(w.x, 0, 0), normal: new Vector3(-w.x / 4, 1, 0).normalize(), grounded: true, slip: 0 }))
  v.getWheelEffects = () => hits
  let probes = 0
  setup([v], { renderHeightAt: () => { probes++; return 0 } })
  shade.renderUpdate()
  const g = shade.mesh.geometry, n = g.drawRange.count, baseProbes = probes
  v.getWaterWheels = () => wheels
  probes = 0
  shade.renderUpdate()
  expect(probes).toBe(baseProbes)
  const index = g.index!, p = g.getAttribute('position'), c = g.getAttribute('color')
  const first = g.drawRange.start + n
  const step = (g.drawRange.count - n) / wheels.length
  expect(step).toBeGreaterThan(0)
  for (const [i, w] of wheels.entries()) {
    const center = index.getX(first + i * step)
    for (let j = 0; j < step; j++) {
      const point = index.getX(first + i * step + j)
      expect(p.getY(point) - p.getY(center)).toBeCloseTo((p.getX(point) - w.x) * w.x / 4)
      if (point !== center) expect(c.getW(point)).toBe(0)
    }
    // Along the side spoke, read body opacity from the surrounding ring vertices.
    const sides = new Set<number>()
    for (let j = 0; j < n; j++) {
      const k = index.getX(g.drawRange.start + j)
      if (Math.abs(p.getZ(k)) < .001 && p.getX(k) * w.x > 0) sides.add(k)
    }
    const sorted = [...sides].sort((a, b) => Math.abs(p.getX(a)) - Math.abs(p.getX(b)))
    const end = sorted.findIndex(j => Math.abs(p.getX(j)) >= Math.abs(w.x))
    const a = sorted[end - 1], b = sorted[end]
    const t = (w.x - p.getX(a)) / (p.getX(b) - p.getX(a))
    const under = c.getW(a) * (1 - t) + c.getW(b) * t
    expect(under + (1 - under) * c.getW(center)).toBeCloseTo(vehicleGroundShade.value)
  }
})

it('reuses parked dry samples but follows the deck, steering, terrain edits and moving ice', () => {
  const v = car()
  const hits = [-1, 1].map(x => ({ point: new Vector3(x, 0, 0), normal: new Vector3(0, 1, 0), grounded: true, slip: 0 }))
  v.getWheelEffects = () => hits
  let probes = 0, wet = false
  const { terrain } = setup([v], { version: 1, renderHeightAt: () => { probes++; return 0 }, liquidCrestAt: () => wet ? 3 : -Infinity })
  const draw = () => { probes = 0; shade.renderUpdate(); return probes }
  expect(draw()).toBeGreaterThan(0)
  for (const hit of hits) hit.point.y = 2
  expect(draw()).toBe(0)
  const g = shade.mesh.geometry
  expect(g.getAttribute('position').getY(g.index!.getX(g.drawRange.start))).toBeGreaterThan(2)
  v.object.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), .1)
  expect(draw()).toBeGreaterThan(0)
  expect(draw()).toBe(0)
  v.object.position.x += .04
  expect(draw()).toBeGreaterThan(0)
  Object.assign(terrain, { version: 2 })
  expect(draw()).toBeGreaterThan(0)
  Object.assign(terrain, { iceSurfaceLevel: 0 })
  expect(draw()).toBeGreaterThan(0)
  expect(draw()).toBeGreaterThan(0)
  Object.assign(terrain, { iceSurfaceLevel: -Infinity })
  draw()
  wet = true
  draw()
  expect(shade.mesh.visible).toBe(false)
})

it('checks the rim before the centre reaches a pool after a dry drive or an edit', () => {
  const v = car()
  v.isLocal = false
  v.object.position.set(0, 15, -12)
  const hits = [-1, 1].map(x => ({
    point: new Vector3(x, 14, -12), normal: new Vector3(0, 1, 0), grounded: true, slip: 0,
  }))
  v.getWheelEffects = () => hits
  const pool = { x: 0, z: -32, radius: 1 }
  const data = {
    size: 128, cell: 4,
    lava: { pools: [pool], rivers: [] },
  }
  const land = {
    updateGroundPatch: (_x: number, _z: number, _r: number, patch: { spacing: number; finest?: number }) => {
      patch.spacing = patch.finest = 2
      return false
    },
    data, version: 1, heightAt: () => 14,
    liquidCrestAt: (x: number, z: number) => Math.hypot(x - pool.x, z - pool.z) < pool.radius ? 14.2 : -Infinity,
  }
  const { terrain } = setup([v], land)
  const draw = (z: number) => {
    v.object.position.z = z
    for (const hit of hits) hit.point.z = z
    shade.renderUpdate()
    return shade.mesh.visible
  }
  expect(draw(-12)).toBe(true)
  expect(draw(-13)).toBe(true)
  expect(draw(-29)).toBe(false)
  expect(draw(-12)).toBe(true)
  pool.z = -15
  Object.assign(terrain, { version: 2 })
  expect(draw(-12)).toBe(false)
})

it('reuses high remote flight probes and resamples on landing at a new place', () => {
  const v = car()
  v.isLocal = false
  v.object.position.y = 7
  let samples = 0
  setup([v], { renderHeightAt: () => { samples++; return 0 } })
  shade.renderUpdate()
  shade.renderUpdate()
  expect(samples).toBe(1)
  v.object.position.set(4, 1, 0)
  shade.renderUpdate()
  expect(shade.mesh.visible).toBe(true)
  expect(samples).toBeGreaterThan(1)
})

it('leaves night, enclosed ground, water, distant cars and high jumps clear', () => {
  const v = car()
  let water = -Infinity
  setup([v], { liquidCrestAt: () => water })
  function draws() { shade.renderUpdate(); return shade.mesh.visible }
  expect(draws()).toBe(true)
  sun.y = -1
  expect(draws()).toBe(false)
  sun.y = 1
  v.object.position.x = 100
  expect(draws()).toBe(false)
  v.object.position.set(0, 7, 0)
  expect(draws()).toBe(false)
  v.object.position.set(0, 1, 0)
  water = 1
  expect(draws()).toBe(false)
  water = -Infinity
  expect(draws()).toBe(true)
  setSkyAccessGrids([{ x: 0, z: 0, dirX: 1, dirZ: 0, ns: 2, nt: 2, baseY: 0, centreX: 0, centreZ: 0,
    s0: 0, t0: 0, radius: 10, roof: new Float32Array(4).fill(10), d: new Float32Array(4).fill(100) }], 0)
  expect(draws()).toBe(false)
})
