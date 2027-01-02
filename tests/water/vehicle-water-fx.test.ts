/**
 * Every vehicle meets water as itself (issue 498; AGENTS.md, vehicle liquid interactions are generic).
 * The owner, 9 December 2026: "The Hummer should make a massive splash when it enters the water.
 * Its tires should splinter, fling water everywhere. Why isn't this happening right now?"
 *
 * Every registered vehicle kind and every configuration it registers (configs.ts), read from the
 * registry itself, so a new vehicle is held here without anyone listing it. Bugs each test catches:
 *   (a) a vehicle that drives or drops into the sea with no entry splash (the Omega's tall hull at
 *       a beach, or at a higher frame rate);
 *   (b) a four ton truck splashing no bigger than a buggy;
 *   (c) tyres the effects do not know about (a third axle, a tracked build) or that never spray;
 *   (d) a vehicle that never reads wet after the water;
 *   (e) an effect that pushes a vehicle, or a non-finite drop.
 * The effects are driven through the same modules WaterEffects uses (vehicleWaterFx.ts and the spray
 * simulation), with the vehicles' own physics.
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, FIXED_DT } from '../../src/core/physics'
import { params, waterSplashSheets } from '../../shared/params'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { vehicleWetBounce } from '../../src/vehicles/wetBounce'
import { VehicleLiquidFx, tyreFootprint, type LiquidFxSink } from '../../src/world/water/vehicleWaterFx'
import { attachVehicleEffects, lavaHullFootprint } from '../../src/vehicles/effects'
import type { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { SpraySim, entryShape, sprayCapacity } from '../../src/world/water/spraySim'
import { waterTyreSpray } from '../../src/world/water/spray'
import { entryLevel } from '../../src/audio'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

/** Every build in the registry: each kind, and each configuration it offers (lab-only ones too). */
const BUILDS: { kind: VehicleKind; config: number; name: string }[] = VEHICLE_KINDS.flatMap(({ kind }) => {
  const configs = vehicleConfigs(kind, { includeLabOnly: true })
  return (configs.length ? configs : [{ id: 0, name: 'standard' }]).map(c => ({ kind, config: c.id, name: `${kind} ${c.name}` }))
})

/** Land at z >= 0, sea beyond (z < 0, forward from heading 0), surface `level` metres over a flat bed at 0. */
function world(level: number, seaFrom = 0) {
  const h = harness()
  const kindAt = (_x: number, z: number) => (z < seaFrom ? 'water' : null)
  h.terrain.liquidKindAt = kindAt as never
  h.terrain.liquidHeightAt = ((x: number, z: number) => (kindAt(x, z) ? level : undefined)) as never
  return h
}

/** A recorder for what the tyres throw and strike. */
function recorder() {
  const out = { drops: 0, nonFinite: 0, strikes: 0 }
  const sink: LiquidFxSink = {
    tyreDrop(at, vx, vy, vz, size) { out.drops++; if (![at.x, at.y, at.z, vx, vy, vz, size].every(Number.isFinite)) out.nonFinite++ },
    tyreFoam() {},
    wheelSkip(at, dx, dz, into, along) { out.strikes++; if (![at.x, at.y, at.z, dx, dz, into, along].every(Number.isFinite)) out.nonFinite++ },
  }
  return { out, sink }
}

/**
 * Drives one vehicle and runs its liquid effects `fxHz` times a second, as WaterEffects does each
 * rendered frame. Returns the effects, the spray simulation and the body's path.
 */
function drive(build: (typeof BUILDS)[number], o: {
  level: number; seaFrom?: number; start: THREE.Vector3; vel: THREE.Vector3; seconds: number; fxHz: number; throttle?: number; keepPace?: boolean; effects?: boolean
}) {
  const h = world(o.level, o.seaFrom)
  const v = createVehicle(h.game, h.terrain, build.kind, o.start.clone(), 0, build.config)
  v.body.setLinvel(o.vel, true)
  const rec = recorder()
  const fx = new VehicleLiquidFx(h.terrain, rec.sink)
  const sim = new SpraySim(sprayCapacity(2), { liquidHeightAt: (x: number, z: number) => h.terrain.liquidHeightAt?.(x, z) ?? -Infinity } as never)
  const perWheel = new Float64Array(16)
  const path: number[] = []
  const fxDt = 1 / o.fxHz
  let fxClock = 0, t = 0
  const steps = Math.round(o.seconds / FIXED_DT)
  for (let i = 0; i < steps; i++) {
    v.input.y = o.throttle ?? 0
    if (o.keepPace) { const l = v.body.linvel(); v.body.setLinvel({ x: o.vel.x, y: l.y, z: o.vel.z }, true) }
    h.step(v)
    t += FIXED_DT
    const p = v.body.translation()
    path.push(p.x, p.y, p.z)
    if (o.effects === false) continue
    // The effects run at their own rate against the latest physics state, as a display does.
    while (fxClock + fxDt <= t + 1e-9) {
      fxClock += fxDt
      fx.time = fxClock
      sim.step(fxDt)
      const vel = v.body.linvel(), kind = h.terrain.liquidKindAt?.(p.x, p.z)
      if (!kind) { fx.markClear(v); continue }
      const surface = h.terrain.liquidHeightAt!(p.x, p.z)!
      const n = fx.place(v, p, 0, 0)
      const lowest = fx.lowestPoint(v, p, n)
      const crossing = fx.entryCrossing(v, lowest, surface, vel)
      const sub = Math.max(0, Math.min(1, (surface - lowest) / 2))
      sim.vehicle('v', p.x, surface, p.z, vel.x, vel.y, vel.z, sub, fxDt, 1, { ball: 0, beam: fx.halfBeam(v), mass: v.mass, under: surface - (p.y + 1), height: p.y + 1 - lowest }, false, crossing)
      fx.wheelStrikes(v, fxDt, n, vel)
      fx.tyreSpray(v, fxDt, n, surface, p, vel, waterTyreSpray.value)
      for (let w = 0; w < n; w++) perWheel[w] += fx.stats.tyreDropsByWheel[w]
    }
  }
  return { v, fx, sim, rec: rec.out, perWheel, path }
}

const finiteDrops = (sim: SpraySim) => sim.droplets.subarray(0, sim.dropletCount * 13).every(Number.isFinite)

describe('every vehicle meets water as itself (issue 498)', () => {
  it('flicks water once from each tread that clears the surface, even between shallow samples', () => {
    waterSplashSheets.value = true
    const rec = recorder()
    const fx = new VehicleLiquidFx({ liquidKindAt: () => 'water', liquidHeightAt: () => 0 }, rec.sink)
    const wheels = [-1, 0, 1].map(x => ({ x, y: 0, z: 0, radius: .5, width: .3, rimSpeed: 7 }))
    const v = { getWaterWheels: () => wheels, body: { rotation: () => new THREE.Quaternion() } } as unknown as Vehicle
    const frame = (y: number) => {
      fx.time += 1/120
      const count = fx.place(v, { x: 0, y, z: 0 }, 0, 0)
      fx.wheelStrikes(v, 1/120, count, { x: 0, y: 1.2, z: -7 })
    }
    frame(.495)
    expect(rec.out.drops).toBe(0)
    frame(.505)
    const burst = rec.out.drops
    expect(burst).toBeGreaterThanOrEqual(wheels.length)
    frame(.515)
    expect(rec.out.drops).toBe(burst)
    expect(rec.out.nonFinite).toBe(0)
  })

  it('flings both up-and-backward rooster tails and forward/outward bow spray across floating, deep, shallow, and reverse water drives (#2118)', () => {
    // Heading 0 has forward = (0, 0, -1), up = (0, 1, 0), right = (1, 0, 0).
    const sampleSpray = (opts: { dy: number; forwardSpeed: number; rimSpeed: number; radius?: number; width?: number }) => {
      const R = opts.radius ?? 0.5
      const W = opts.width ?? 0.42
      const surface = 2.0
      const hubY = surface - opts.dy
      const drops: { px: number; py: number; pz: number; vx: number; vy: number; vz: number }[] = []
      let nonFinite = 0
      const sink: LiquidFxSink = {
        tyreDrop(at, vx, vy, vz, size) {
          if (![at.x, at.y, at.z, vx, vy, vz, size].every(Number.isFinite)) nonFinite++
          drops.push({ px: at.x, py: at.y, pz: at.z, vx, vy, vz })
        },
        tyreFoam() {},
        wheelSkip() {},
      }
      const wheels = [
        { x: -1.0, y: 0, z: -1.8, radius: R, width: W, rimSpeed: opts.rimSpeed },
        { x: 1.0, y: 0, z: -1.8, radius: R, width: W, rimSpeed: opts.rimSpeed },
        { x: -1.0, y: 0, z: 1.8, radius: R, width: W, rimSpeed: opts.rimSpeed },
        { x: 1.0, y: 0, z: 1.8, radius: R, width: W, rimSpeed: opts.rimSpeed },
      ]
      const vehicle = {
        zorbed: false,
        mass: 62,
        restHeight: () => 0.85,
        getWaterWheels: () => wheels,
        body: { rotation: () => new THREE.Quaternion(), numColliders: () => 0 },
      } as unknown as Vehicle
      const fx = new VehicleLiquidFx(
        { liquidKindAt: () => 'water', liquidHeightAt: () => surface },
        sink,
      )
      const p = { x: 0, y: hubY, z: 0 }
      // Forward axis is -Z, so forwardSpeed > 0 moves along -Z and reverse (forwardSpeed < 0) along +Z.
      const lin = { x: 0, y: 0, z: -opts.forwardSpeed }
      for (let i = 0; i < 45; i++) {
        fx.time += FIXED_DT
        const n = fx.place(vehicle, p, 0, 0)
        fx.tyreSpray(vehicle, FIXED_DT, n, surface, p, lin, waterTyreSpray.value)
      }
      const dir = Math.sign(opts.rimSpeed) || Math.sign(opts.forwardSpeed) || 1
      // Forward travel vector along wheel spin is (0, 0, -dir); backward (behind the spinning wheel) is (0, 0, +dir).
      let relRearUp = 0, worldRearUp = 0, fwdOutUp = 0
      for (const d of drops) {
        const relAlongBack = (d.vz - lin.z) * dir
        const worldAlongBack = d.vz * dir
        const worldAlongFwd = -d.vz * dir
        if (relAlongBack > 1.0 && d.vy > 0.8) relRearUp++
        if (worldAlongBack > 0.5 && d.vy > 0.8) worldRearUp++
        if (worldAlongFwd > 0.5 && d.vy > 0.5 && Math.abs(d.vx) > 0.2) fwdOutUp++
      }
      return { total: drops.length, nonFinite, relRearUp, worldRearUp, fwdOutUp }
    }

    const cases = [
      // Floating/paddling hub-submerged (owner's Cyber 5.5 m/s Mire scenario)
      { label: 'floating 5.5 m/s hub submerged (dy=+0.28)', dy: 0.28, forwardSpeed: 5.5, rimSpeed: 15.0 },
      // Deeply floating past the old 0.95*R rim cutoff (top of tire under waterline)
      { label: 'deep floating 5.5 m/s past 0.95R (dy=+0.58)', dy: 0.58, forwardSpeed: 5.5, rimSpeed: 15.0 },
      // Floating/paddling at higher speed 10 m/s
      { label: 'floating 10 m/s hub submerged (dy=+0.30)', dy: 0.30, forwardSpeed: 10.0, rimSpeed: 14.0 },
      // Rolling at 10 m/s without extra wheelspin
      { label: 'floating 10 m/s rolling (dy=+0.25)', dy: 0.25, forwardSpeed: 10.0, rimSpeed: 10.0 },
      // Shallow water (hub above waterline, dy < 0)
      { label: 'shallow 5.5 m/s (dy=-0.22)', dy: -0.22, forwardSpeed: 5.5, rimSpeed: 8.5 },
      // Reverse driving (dir = -1): rooster tail mirrors cleanly behind reversing wheels (+forward)
      { label: 'reverse floating -5.5 m/s (dy=+0.28)', dy: 0.28, forwardSpeed: -5.5, rimSpeed: -15.0 },
    ]
    for (const c of cases) {
      const r = sampleSpray(c)
      expect(r.nonFinite, c.label).toBe(0)
      expect(r.total, c.label).toBeGreaterThan(40)
      expect(r.relRearUp, `${c.label}: relative up-and-backward rooster tail`).toBeGreaterThan(r.total * 0.25)
      expect(r.worldRearUp, `${c.label}: world-space up-and-backward rooster tail`).toBeGreaterThan(r.total * 0.25)
      expect(r.fwdOutUp, `${c.label}: forward/outward bow & over-top spray`).toBeGreaterThan(r.total * 0.1)
    }
  })

  it.each(BUILDS.map(b => [b.name, b] as const))('(a) %s splashes on a steep and an oblique entry at 60 and 120 frames a second', (_name, build) => {
    for (const fxHz of [60, 120]) {
      // Steep: dropped from four metres over a deep sea, moving on.
      const steep = drive(build, { level: 3, seaFrom: 1000, start: new THREE.Vector3(0, 8, 0), vel: new THREE.Vector3(0, -6, -4), seconds: 1.5, fxHz })
      expect(steep.sim.entries, `${build.name} steep at ${fxHz} Hz`).toBeGreaterThanOrEqual(1)
      expect(finiteDrops(steep.sim)).toBe(true)
      // Oblique: off dry land and down into a sea 0.8 m deep at road speed, at about 22 degrees (a
      // jet holding its height over land comes down into it the same way).
      const start = new THREE.Vector3(0, 4.5, 6)
      const oblique = drive(build, { level: 0.8, start, vel: new THREE.Vector3(0, -4, -10), seconds: 2, fxHz })
      expect(oblique.sim.entries, `${build.name} oblique at ${fxHz} Hz`).toBeGreaterThanOrEqual(1)
      expect(finiteDrops(oblique.sim)).toBe(true)
      // Bobbing afterwards repeats nothing: one entry per crossing.
      expect(oblique.sim.entries).toBeLessThanOrEqual(2)
    }
  }, 60_000)

  it('(b) a heavier, wider vehicle splashes bigger than the buggy', () => {
    const size = (b: (typeof BUILDS)[number]) => {
      const r = drive(b, { level: 3, seaFrom: 1000, start: new THREE.Vector3(0, 8, 0), vel: new THREE.Vector3(0, -6, -4), seconds: 1.5, fxHz: 60 })
      return { scale: r.sim.lastEntryScale, mass: r.v.mass, beam: r.fx.halfBeam(r.v) }
    }
    const buggy = size(BUILDS.find(b => b.kind === 'buggy' && b.config === 0)!)
    let compared = 0
    for (const b of BUILDS) {
      const s = size(b)
      if (s.mass > buggy.mass * 1.5 && s.beam >= buggy.beam) { expect(s.scale, b.name).toBeGreaterThan(buggy.scale); compared++ }
    }
    expect(compared).toBeGreaterThan(0)
    // And it is heard bigger: the entry cue's level by mass and speed.
    expect(entryLevel(buggy.mass * 40, { x: 0, y: -6, z: -4 })).toBeGreaterThan(entryLevel(buggy.mass, { x: 0, y: -6, z: -4 }))
  }, 60_000)

  it.each(BUILDS.map(b => [b.name, b] as const))('(c) %s: its wheel contract is its real wheels, and every one sprays through shallows', (_name, build) => {
    const h = world(0.4)
    const probe = createVehicle(h.game, h.terrain, build.kind, new THREE.Vector3(0, 2, 0), 0, build.config) as Vehicle & { wheelCount?: number }
    const wheels = probe.getWaterWheels()
    if (probe.wheelCount !== undefined) expect(wheels.length, build.name).toBe(probe.wheelCount)
    if (!wheels.length) return // a vehicle with no wheels (a jet, a hovercraft) throws no tyre spray
    for (const w of wheels) expect([w.x, w.y, w.z, w.radius, w.width, w.rimSpeed].every(Number.isFinite)).toBe(true)
    // Through half a metre of water at a run, wholly in the sea.
    const r = drive(build, { level: 0.4, seaFrom: 1e6, start: new THREE.Vector3(0, 1.5, 0), vel: new THREE.Vector3(0, 0, -6), seconds: 2.5, fxHz: 60, throttle: 1, keepPace: true })
    for (let i = 0; i < wheels.length; i++) expect(r.perWheel[i], `${build.name} wheel ${i}`).toBeGreaterThan(0)
    expect(r.rec.nonFinite).toBe(0)
  }, 60_000)

  it('(f) tyre spray does not fall as the tyres get bigger, and a truck\'s tyres throw no less than a buggy\'s', () => {
    // The first smoke on 9 December: the Omega's four tyres threw 72 drops to the buggy's 102.
    for (let r = .3; r <= 1.2; r += .05) for (let w = .2; w <= 1; w += .05) {
      expect(tyreFootprint(r + .05, w)).toBeGreaterThanOrEqual(tyreFootprint(r, w))
      expect(tyreFootprint(r, w + .05)).toBeGreaterThanOrEqual(tyreFootprint(r, w))
    }
    const perWheel = (b: (typeof BUILDS)[number]) => {
      const r = drive(b, { level: 0.4, seaFrom: 1e6, start: new THREE.Vector3(0, 1.5, 0), vel: new THREE.Vector3(0, 0, -8), seconds: 2.5, fxHz: 60, throttle: 1, keepPace: true })
      const n = r.v.getWaterWheels().length
      return { mean: Array.from(r.perWheel.subarray(0, n)).reduce((a, x) => a + x, 0) / n, radius: r.v.getWaterWheels()[0].radius, width: r.v.getWaterWheels()[0].width, wheels: n }
    }
    const buggy = perWheel(BUILDS.find(b => b.kind === 'buggy' && b.config === 0)!)
    for (const kind of ['omega', 'cyber'] as const) {
      const builds = BUILDS.filter(b => b.kind === kind).map(b => ({ b, ...perWheel(b) }))
      for (const x of builds) expect(x.mean, `${x.b.name} against the buggy`).toBeGreaterThanOrEqual(buggy.mean * .95)
      // At the same speed in the same depth, a heavier vehicle's stock tyres throw more than the buggy's.
      const stock = builds.find(x => x.b.config === 0)!
      expect(stock.mean, `${stock.b.name} against the buggy`).toBeGreaterThan(buggy.mean)
      // Within a kind and a wheel count (a six-wheeler spreads its weight over more tyres), a build
      // with bigger tyres throws at least as much per tyre.
      for (const a of builds) for (const c of builds) {
        if (c.wheels === a.wheels && c.radius > a.radius * 1.05 && c.width >= a.width) expect(c.mean, `${c.b.name} against ${a.b.name}`).toBeGreaterThanOrEqual(a.mean * .95)
      }
    }
  }, 60_000)

  it('(g) a six-wheeler splashes no smaller than its four-wheeled sibling', () => {
    const entry = (b: (typeof BUILDS)[number]) => drive(b, { level: 3, seaFrom: 1000, start: new THREE.Vector3(0, 8, 0), vel: new THREE.Vector3(0, -6, -4), seconds: 1.5, fxHz: 60 }).sim.lastEntryScale
    let compared = 0
    for (const kind of ['omega', 'cyber'] as const) {
      const builds = BUILDS.filter(b => b.kind === kind)
      const wheels = (b: (typeof BUILDS)[number]) => world(0).game && createVehicle(world(0).game, world(0).terrain, b.kind, new THREE.Vector3(0, 2, 0), 0, b.config).getWaterWheels().length
      const four = builds.find(b => b.config === 0)!, six = builds.filter(b => wheels(b) === 6)
      for (const b of six) { expect(entry(b), `${b.name} against ${four.name}`).toBeGreaterThanOrEqual(entry(four)); compared++ }
    }
    expect(compared).toBeGreaterThan(0)
  }, 60_000)

  it('(h) an entry\'s white mass grows with mass and speed, and a heavy truck wading in outdoes a buggy at speed', () => {
    // Round 2 on 9 December: the Omega at 2.5 m/s threw a low cloud at wheel height.
    for (const b of [1, 1.3, 2]) for (let m = 20; m <= 400; m += 20) for (let s = 0; s <= 30; s += 1) {
      const e = entryShape(m, b, s), heavier = entryShape(m + 20, b, s), faster = entryShape(m, b, s + 1)
      for (const x of [e.crownHeight, e.crownWidth, e.sheetReach, e.crown, e.sheet, e.mist]) expect(Number.isFinite(x)).toBe(true)
      expect(heavier.crownHeight).toBeGreaterThanOrEqual(e.crownHeight)
      expect(heavier.crown).toBeGreaterThanOrEqual(e.crown)
      expect(faster.crownHeight).toBeGreaterThanOrEqual(e.crownHeight)
      expect(faster.sheetReach).toBeGreaterThanOrEqual(e.sheetReach)
      expect(entryShape(m, b, s, .4).crownHeight).toBe(e.crownHeight)
    }
    const truck = (mass: number) => entryShape(mass, 1.2, 2.5), buggy = entryShape(30, 1.2, 12)
    expect(truck(118).crownHeight, 'an Omega wading in against a buggy at 12 m/s').toBeGreaterThan(buggy.crownHeight)
    expect(entryShape(118, 1.2, 12).crownWidth, 'wider than its beam').toBeGreaterThan(2.4)
  })

  it.each(BUILDS.map(b => [b.name, b] as const))('(d) %s reads wet after the water', (_name, build) => {
    vehicleWetBounce.value = 1
    const h = world(0.6, 1e6)
    const v = createVehicle(h.game, h.terrain, build.kind, new THREE.Vector3(0, 1.5, 0), 0, build.config)
    const response = (v as unknown as { surfaceResponse: { wetness: number; finish(dt: number): void } }).surfaceResponse
    for (let i = 0; i < 60; i++) {
      h.step(v)
      const p = v.body.translation(), q = v.body.rotation()
      v.object.position.set(p.x, p.y, p.z); v.object.quaternion.set(q.x, q.y, q.z, q.w)
      ;(v as unknown as { sampleWetFootprint(r: unknown): void }).sampleWetFootprint(response)
      response.finish(FIXED_DT)
    }
    expect(response.wetness, build.name).toBeGreaterThan(0)
  }, 60_000)

  it.each(BUILDS.map(b => [b.name, b] as const))('(e) %s: the effects move nothing and draw nothing non-finite', (_name, build) => {
    const run = (effects: boolean) => drive(build, { level: 1.2, start: new THREE.Vector3(0, 3, 6), vel: new THREE.Vector3(0, 0, -9), seconds: 2, fxHz: 120, throttle: 1, effects })
    const on = run(true), off = run(false)
    expect(on.path).toEqual(off.path)
    expect(on.path.every(Number.isFinite)).toBe(true)
    expect(on.rec.nonFinite).toBe(0)
    expect(finiteDrops(on.sim)).toBe(true)
  }, 60_000)
})

describe('the liquid effects never ask what kind of vehicle it is', () => {
  it('has no vehicle kind gate in the water effects code', () => {
    // A gate on a vehicle's kind (`v.kind === 'buggy'`, `kind.includes('buggy')`) is how Omega and
    // Cyber were left dry. The liquid's own kind (water or lava) is fine.
    for (const file of ['src/world/water/WaterEffects.ts', 'src/world/water/vehicleWaterFx.ts', 'src/world/water/spray.ts', 'src/world/water/spraySim.ts', 'src/world/water/ripples.ts']) {
      const src = readFileSync(file, 'utf8')
      expect(src, file).not.toMatch(/\b(?:v|vehicle|this\.vehicle|player)\??\.kind\s*(?:===|!==|==|!=)|\.kind\??\.includes\(/)
    }
    const effectsSrc = readFileSync('src/vehicles/effects/index.ts', 'utf8')
    expect(effectsSrc).not.toContain('LAVA_HULLS')
    const lavaBlock = effectsSrc.slice(effectsSrc.indexOf('private lavaFire('), effectsSrc.indexOf('private stopTrails('))
    expect(lavaBlock).not.toMatch(/\b(?:v|vehicle|this\.vehicle)\??\.kind\b|this\.buggy\b/)
  })

  it('measures a true hull-sized lava fire footprint for every registered build (#982)', () => {
    const footprints = new Map<string, ReturnType<typeof lavaHullFootprint>>()
    for (const build of BUILDS) {
      const h = world(0)
      const v = createVehicle(h.game, h.terrain, build.kind, new THREE.Vector3(0, 3, 0), 0, build.config)
      h.step(v)
      const fp = lavaHullFootprint(v)
      expect([fp.belly, fp.halfW, fp.halfL, fp.centerX, fp.centerF].every(Number.isFinite), build.name).toBe(true)
      expect(fp.belly, `${build.name} belly`).toBeGreaterThan(0.5)
      expect(fp.halfW, `${build.name} halfW`).toBeGreaterThan(0.3)
      expect(fp.halfL, `${build.name} halfL`).toBeGreaterThan(0.3)
      footprints.set(build.name, fp)
    }
    const buggy = footprints.get('buggy Standard') ?? [...footprints.entries()].find(([n]) => n.startsWith('buggy'))![1]
    const cyberLev = [...footprints.entries()].find(([n]) => n.startsWith('cyber') && n.includes('Leviathan'))![1]
    const omegaStd = [...footprints.entries()].find(([n]) => n.startsWith('omega') && n.includes('Standard'))![1]
    const omegaLev = [...footprints.entries()].find(([n]) => n.startsWith('omega') && n.includes('Leviathan'))![1]
    const rey = [...footprints.entries()].find(([n]) => n.startsWith('rey'))![1]
    expect(cyberLev.halfL, '6x6 Cyber Leviathan exceeds 6.4 m total lava fire length').toBeGreaterThan(3.2)
    expect(omegaStd.halfL, 'Omega Standard exceeds 4.8 m total lava fire length').toBeGreaterThan(2.4)
    expect(omegaLev.halfL, '6x6 Omega Leviathan longer than 4x4 Omega Standard').toBeGreaterThan(omegaStd.halfL)
    expect(buggy.halfL, 'Buggy stays compact').toBeLessThan(2.2)
    expect(rey.halfL, 'Rey stays rider-sized').toBeLessThan(0.7)
  }, 60_000)

  it('emits lava fire around the actual body perimeter of sunk Cyber Leviathan, Omega, and Buggy (#982)', () => {
    const targets = [
      BUILDS.find(b => b.kind === 'buggy' && b.config === 0)!,
      BUILDS.find(b => b.kind === 'omega' && b.config === 0)!,
      BUILDS.find(b => b.kind === 'omega' && b.name.includes('Leviathan'))!,
      BUILDS.find(b => b.kind === 'cyber' && b.name.includes('Leviathan'))!,
    ]
    for (const build of targets) {
      const h = harness()
      h.terrain.liquidKindAt = (() => 'lava') as never
      h.terrain.liquidHeightAt = (() => 2) as never
      const v = createVehicle(h.game, h.terrain, build.kind, new THREE.Vector3(0, 1.2, 0), 0, build.config)
      h.step(v)
      v.object.position.set(0, 1.2, 0)
      v.object.quaternion.identity()
      v.body.setTranslation({ x: 0, y: 1.2, z: 0 }, true)
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      const fp = lavaHullFootprint(v)
      const systems: { update?(dt: number, alpha?: number): void; fire?: ParticleBatch; embers?: ParticleBatch; crustSparks?: ParticleBatch }[] = []
      const fxGame = {
        scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), renderer: { toneMappingExposure: 1 },
        world: h.game.world,
        add(s: typeof systems[number]) { systems.push(s); return s },
        remove(s: typeof systems[number]) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1) },
      }
      const detach = attachVehicleEffects(fxGame as never, h.terrain, v, { local: false })
      try {
        const fxWorld = systems[0]!
        for (let i = 0; i < 180; i++) fxWorld.update!(1 / 60, 1)
        let minZ = Infinity, maxZ = -Infinity
        for (const batch of [fxWorld.fire!, fxWorld.embers!, fxWorld.crustSparks!]) {
          const origins = batch.mesh.geometry.getAttribute('fxOrigin')
          const settings = batch.mesh.geometry.getAttribute('fxSettings')
          for (let i = 0; i < origins.count; i++) {
            if (settings.getX(i) < 0) continue
            const z = origins.getZ(i)
            minZ = Math.min(minZ, z)
            maxZ = Math.max(maxZ, z)
          }
        }
        expect(maxZ - minZ, `${build.name} lava fire longitudinal span`).toBeGreaterThan(fp.halfL * 2 * 0.85)
      } finally {
        detach()
      }
    }
  }, 60_000)
})
