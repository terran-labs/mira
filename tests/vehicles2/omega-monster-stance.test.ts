/**
 * The Omega's Monster stance (issue 925). What must stay true for the Standard, Behemoth and
 * Leviathan builds at every tyre size the build takes:
 *
 *  - no tyre passes through bodywork or another tyre, anywhere in its travel and its steering,
 *    measured from the mounted meshes (omegaClearance.ts);
 *  - the stock size is the truck as it shipped, and the stance grows from there with no cliff in
 *    the slider;
 *  - the wheels the truck drives on are the wheels it draws: same track, same height, same width;
 *  - it rests upright on every wheel, stays finite, and drives and steers at the smallest size,
 *    the fit point and the largest;
 *  - moving the slider while it stands never puts a tyre through the body on the way;
 *  - a truck placed on large tyres (a reload, a rebuilt world, a setting that arrived after it
 *    was built) is set down standing, not sunk in the ground and not dropped.
 *
 * Bugs these catch: a body or wheel mesh changed without the stance table (omegaStanceTable.ts);
 * a drawn wheel that leaves its physics wheel behind; a six-wheeler whose tandem tyres overlap;
 * a saved monster truck that loads with its tyres under the road. How wide, how tall or how
 * sharply any size turns is tuning and is not asserted (tools/handling-report.ts reports it).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { omegaStanceLift, omegaTireScale } from '../../shared/omegaParams'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import type { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA_BUILDS, wheelZ, type OmegaBuild } from '../../src/vehicles/omega/omegaChassis'
import { omegaFit, omegaRestHeight, omegaStance, omegaTireLimit } from '../../src/vehicles/omega/omegaStance'
import { swapPlacement } from '../../src/vehicles/swap'
import {
  bodyCloud, dropSweep, hits, mountedTruck, tyreGap, wheelDiscs, yawReach, yawSweep,
  type Cloud, type Disc, type WheelCase,
} from './omegaClearance'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const TYRED = OMEGA_BUILDS.filter(b => b.gear !== 'tracks')
const NAMES = TYRED.map(b => [b.name, b] as const)
const SET = omegaTireScale.def.id, MIN = omegaTireScale.def.min!
/** The share of a big tyre's room taken by lift (omega.stanceLift): both ends of the slider, where it ships, and between. */
const SHARE = omegaStanceLift.def.id
const SHARES = [...new Set([0, 0.25, 0.5, 0.75, 1, omegaStanceLift.def.default as number])]

/** The sizes a build is held at: every 0.05 from the smallest to its limit and halfway between those (the table's rows are 0.05 apart), the fit point, just past it, and the limit. */
function sizes(build: OmegaBuild): number[] {
  const fit = omegaFit(build)!, max = omegaTireLimit(build), out = new Set<number>()
  for (let s = MIN; s < max; s += 0.05) out.add(Number(s.toFixed(3)))
  for (let s = 1.025; s < max; s += 0.05) out.add(Number(s.toFixed(3)))
  for (const s of [fit.fit, Math.min(max, fit.fit + 0.01), max]) out.add(Number(s.toFixed(2)))
  return [...out].sort((a, b) => a - b)
}

/** The parts of a truck the test poses by hand. */
interface Posable { drop: number[]; lastDrop: number[]; steer: number[]; lastSteer: number[] }
function pose(truck: Omega, yaw: number, drop: number): void {
  const p = truck as unknown as Posable
  for (let k = 0; k < truck.wheelCount; k++) { p.drop[k] = p.lastDrop[k] = drop; p.steer[k] = p.lastSteer[k] = yaw }
  truck.update(1 / 60, 1)
}
/** Take a tyre size at once, as a placed truck does. */
function resize(truck: Omega, setting: number): void {
  params.set(SET, setting)
  truck.teleport(new THREE.Vector3(0, 3, 0), 0)
}
/** Wheel `i` as the truck has it now, for the clearance measures: every angle it can steer to and all its travel. */
function wheelCase(truck: Omega, discs: readonly Disc[], reach: readonly number[], i: number): WheelCase {
  const wheel = truck.wheels[i]
  return {
    discs, side: wheel.side, x: wheel.side * truck.hubX, y: truck.bumpYFor(wheel), z: wheelZ(wheel),
    size: truck.tyre, width: truck.tyreWidthScale, margin: 0,
    yaws: yawSweep(Math.min(reach[i], truck.steerLock * Math.PI / 180)), drops: dropSweep(truck.build.travel),
  }
}

describe.each(NAMES)('the Omega %s on every tyre size it takes', (_name, build) => {
  let truck: Omega, dispose: () => void, discs: Disc[], clouds: Cloud[], reach: number[], shape: string
  beforeAll(async () => {
    const m = await mountedTruck(build, 1)
    truck = m.truck; dispose = m.dispose; shape = m.shape
    discs = wheelDiscs(truck)
    reach = yawReach(build)
    const biggest = discs[0].radius * build.tyre * omegaTireLimit(build)
    clouds = build.wheels.map((_w, i) => bodyCloud(truck, i, biggest + 0.4))
  })
  afterAll(() => dispose())

  it('is measured on the body players see', () => {
    // Bug caught: the mesh files stop decoding headless and the stance is silently held to the stand-in shape.
    expect(shape).toBe('shipped')
    for (const cloud of clouds) expect(cloud.length).toBeGreaterThan(3000)
  })

  it.each(SHARES)('stands as it shipped at stock, and its stance grows from there with no cliff in the slider, lift share %s', share => {
    const table = omegaFit(build)!, first = table.lift[0]
    // No tick of the slider moves a hub further, out or down, than the fit point's whole need spread evenly from stock.
    const tick = 0.01, spread = first ? tick / (table.fit - 1) : 0
    const out = first ? table.steps[first.findIndex(need => need === 0)] * spread : 0, up = first ? first[0] * spread : 0
    const at = (s: number) => ({ ...omegaStance(build, s, undefined, share) })
    for (const s of [MIN, 0.9, 1]) expect(at(s)).toMatchObject({ step: 0, lift: 0, lock: Infinity })
    let last = at(1)
    for (let s = 1 + tick; s < omegaTireLimit(build) + tick / 2; s += tick) {
      const now = at(s)
      expect(now.step, `step at ${s.toFixed(2)}`).toBeGreaterThanOrEqual(last.step)
      expect(now.lift, `lift at ${s.toFixed(2)}`).toBeGreaterThanOrEqual(last.lift)
      expect(now.step - last.step, `step at ${s.toFixed(2)}`).toBeLessThanOrEqual(out + 1e-9)
      expect(now.lift - last.lift, `lift at ${s.toFixed(2)}`).toBeLessThanOrEqual(up + 1e-9)
      last = now
    }
  })

  // Up to the fit point a build is held to what that point means: clean driving straight through
  // all its travel (at the far end of crab steer on full bump the shipped truck already brushes its
  // arches; that is recorded on issue 925, and the stance only makes it less). Past the
  // fit point the stance makes the room, and must make all of it: every angle the lock allows, at
  // every share of lift against step the owner can set.
  it.each(SHARES)('no tyre passes through the bodywork at any size, steering angle or travel, lift share %s', share => {
    for (const s of sizes(build)) {
      params.set(SHARE, share)
      resize(truck, s)
      const inside = s <= omegaFit(build)!.fit
      for (let i = 0; i < truck.wheelCount; i++) {
        const c = wheelCase(truck, discs, reach, i)
        const found = hits(clouds[i], inside ? { ...c, yaws: [0] } : c)
        expect(found.count, `size ${s} wheel ${i}, step ${truck.stanceStep.toFixed(3)} m, lift ${truck.stanceLift.toFixed(3)} m: ${found.count} points of bodywork inside the tyre, deepest ${found.depth.toFixed(3)} m`).toBe(0)
      }
    }
  })

  // The tyre against its own arms, spring and steering link is not held here yet: the links for a
  // stepped-out, lifted hub are still to be drawn (issue 925). tools/omega-clearance.ts reports that
  // contact per size in its last table; it becomes an invariant here when those links land.

  it('no tyre touches the next one along', () => {
    for (const s of sizes(build)) {
      resize(truck, s)
      for (const side of [-1, 1]) {
        const row = build.wheels.map((w, i) => ({ w, i })).filter(e => e.w.side === side)
        for (let a = 0; a < row.length; a++) for (let b = a + 1; b < row.length; b++) {
          for (const t of yawSweep(1)) {
            const lock = truck.steerLock * Math.PI / 180
            const yawA = Math.min(reach[row[a].i], lock) * t, yawB = Math.min(reach[row[b].i], lock) * (row[a].w.front === row[b].w.front ? t : -t)
            const gap = tyreGap(discs, truck.tyre, truck.tyreWidthScale,
              { x: side * truck.hubX, y: 0, z: wheelZ(row[a].w), yaw: yawA }, { x: side * truck.hubX, y: 0, z: wheelZ(row[b].w), yaw: yawB })
            expect(gap, `size ${s}: wheels ${row[a].i} and ${row[b].i}`).toBeGreaterThan(0)
          }
        }
      }
    }
  })

  it('draws its wheels where it drives on them', () => {
    const m = new THREE.Matrix4(), at = new THREE.Vector3(), scale = new THREE.Vector3(), q = new THREE.Quaternion()
    for (const s of [MIN, omegaFit(build)!.fit, omegaTireLimit(build)]) {
      resize(truck, s)
      pose(truck, 0, build.travel / 2)
      const water = truck.getWaterWheels()
      const rubber = truck.gear.meshes.find(mesh => mesh instanceof THREE.InstancedMesh) as THREE.InstancedMesh
      for (const [i, wheel] of truck.wheels.entries()) {
        rubber.getMatrixAt(i, m); m.decompose(at, q, scale)
        // Bug caught: the drawn wheel steps out and the wheel the truck stands on stays under the body, or the other way.
        expect(at.x).toBeCloseTo(wheel.side * truck.hubX, 5)
        expect(at.y).toBeCloseTo(truck.bumpYFor(wheel) - build.travel / 2, 5)
        expect(scale.y).toBeCloseTo(truck.tyre, 5)
        expect(scale.x).toBeCloseTo(truck.tyreWidthScale, 5)
        expect(water[i].x).toBeCloseTo(at.x, 5)
        expect(water[i].radius).toBeCloseTo(truck.wheelRadius, 5)
        expect(water[i].width).toBeCloseTo(truck.tyreWidth, 5)
      }
      expect(truck.hubX).toBeCloseTo(omegaStance(build, s).hubX, 6)
    }
  })
})

describe('the six-wheeler stops where its tandem tyres would touch', () => {
  it('holds the shared setting to its own limit, and the four-wheelers go all the way', () => {
    const leviathan = OMEGA_BUILDS.find(b => b.is6x6)!
    expect(omegaTireLimit(leviathan)).toBeLessThan(omegaTireScale.def.max!)
    expect(omegaStance(leviathan, omegaTireScale.def.max!).setting).toBe(omegaTireLimit(leviathan))
    for (const build of TYRED) if (!build.is6x6) expect(omegaTireLimit(build)).toBe(omegaTireScale.def.max!)
  })
})

/** A truck on the flat with a player's controls. */
function driven(build: OmegaBuild, setting: number) {
  return (async () => {
    const m = await mountedTruck(build, setting)
    const v = m.truck
    params.set(SET, setting)
    const input = new Input(new EventTarget() as unknown as Window)
    const game = m.h.game as unknown as { input: Input; time: number }
    game.input = input; game.time = 0
    v.isLocal = true
    const step = (n: number) => m.h.step(v, n)
    const up = () => { const r = v.body.rotation(); return 1 - 2 * (r.x * r.x + r.z * r.z) }
    const heading = () => { const q = v.body.rotation(); return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x)) }
    const finite = () => {
      const p = v.body.translation(), q = v.body.rotation(), l = v.body.linvel(), w = v.body.angvel()
      return [p.x, p.y, p.z, q.x, q.y, q.z, q.w, l.x, l.y, l.z, w.x, w.y, w.z, v.tyre, v.stanceStep, v.stanceLift, ...v.steer, ...v.drop, ...v.spin, ...v.load].every(Number.isFinite)
    }
    return { v, input, step, up, heading, finite, dispose: m.dispose }
  })()
}

describe.each(NAMES)('the Omega %s, driven on its smallest, fit-point and largest tyres', (_name, build) => {
  const cases = [['smallest', MIN], ['fit point', omegaFit(build)!.fit], ['largest', omegaTireLimit(build)]] as const

  it.each(cases)('%s: rests upright on every wheel, drives and steers', async (_label, setting) => {
    const t = await driven(build, setting)
    try {
      const { v } = t
      v.teleport(new THREE.Vector3(0, v.restHeight(), 0), 0)
      t.step(240)
      expect(t.finite()).toBe(true)
      expect(t.up()).toBeGreaterThan(0.99)
      expect(v.wheelsGrounded).toBe(v.wheelCount)
      const rest = v.body.translation()
      // Bug caught: a wide stance that leaves the truck creeping or sinking where it stands.
      t.step(120)
      expect(Math.hypot(v.body.translation().x - rest.x, v.body.translation().z - rest.z)).toBeLessThan(0.05)
      expect(Math.abs(v.body.translation().y - rest.y)).toBeLessThan(0.02)
      Object.assign(t.input.state, { y: 1 })
      t.step(180)
      expect(v.body.translation().z).toBeLessThan(rest.z - 2)
      const h0 = t.heading()
      Object.assign(t.input.state, { y: 0.6, x: 1 })
      t.step(180)
      expect(Math.abs(t.heading() - h0)).toBeGreaterThan(0.15)
      expect(t.finite()).toBe(true)
      expect(t.up()).toBeGreaterThan(0.9)
    } finally { t.dispose() }
  })

  it('takes the slider from stock to the largest and back while standing, with no tyre in the body on the way', async () => {
    const t = await driven(build, 1)
    try {
      const { v } = t
      const discs = wheelDiscs(v), reach = yawReach(build)
      const clouds = build.wheels.map((_w, i) => bodyCloud(v, i, discs[0].radius * build.tyre * omegaTireLimit(build) + 0.4, 0.02))
      v.teleport(new THREE.Vector3(0, v.restHeight(), 0), 0)
      t.step(120)
      for (const goal of [omegaTireScale.def.max!, 1]) {
        params.set(SET, goal)
        for (let k = 0; k < 40; k++) {
          t.step(6)
          expect(t.finite()).toBe(true)
          expect(t.up()).toBeGreaterThan(0.97)
          for (let i = 0; i < v.wheelCount; i += 2) {
            // The wheel as it is this moment, wherever its suspension has it, straight ahead.
            const wheel = v.wheels[i]
            const c: WheelCase = { ...wheelCase(v, discs, reach, i), yaws: [0], drops: [v.drop[i]], y: v.bumpYFor(wheel) }
            expect(hits(clouds[i], c).count, `wheel ${i} at setting ${v.tyreSetting.toFixed(2)} on the way to ${goal}`).toBe(0)
          }
        }
        expect(v.tyreSetting).toBeCloseTo(Math.min(goal, omegaTireLimit(build)), 4)
        expect(v.wheelsGrounded).toBe(v.wheelCount)
      }
    } finally { t.dispose() }
  })

  it('is switched to on its largest tyres with them above the ground, before the truck exists to ask', () => {
    // Bug caught: another vehicle switched for a truck on big tyres, set down at the stock truck's height, tyres in the road.
    params.set(SET, omegaTireScale.def.max!)
    const flat = { heightAt: () => 5 }, still = { x: 0, y: 0, z: 0 }
    const place = swapPlacement({ position: { x: 0, y: 5.7, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, linvel: still, angvel: still }, 'omega', flat, build.id)
    const stance = omegaStance(build, omegaTireScale.def.max!)
    // The tread of the lowest tyre with its suspension hanging where it rests: hub depth and radius, from the truck's own figures.
    expect(place.position.y - omegaRestHeight(build)).toBeGreaterThan(5)
    expect(omegaRestHeight(build)).toBeGreaterThan(stance.radius + stance.lift)
  })

  it('placed on its largest tyres after the setting arrived, it is set down standing: no sinking, no drop', async () => {
    // Bug caught: a saved monster truck re-seated at the stock truck's height, tyres under the road, thrown out by the springs.
    const t = await driven(build, 1)
    try {
      const { v } = t
      params.set(SET, omegaTireScale.def.max!)
      // As worldEntry.seatAfterRebuild does: ask the truck where it rests, set it there.
      v.teleport(new THREE.Vector3(0, v.restHeight(), 0), 0)
      const y0 = v.body.translation().y
      expect(v.tyreSetting).toBeCloseTo(omegaTireLimit(build), 6)
      // What the switch and the reload ask before a truck exists is what the truck itself answers.
      expect(omegaRestHeight(build)).toBeCloseTo(v.restHeight(), 6)
      let low = Infinity, high = -Infinity, fastest = 0
      for (let k = 0; k < 180; k++) {
        t.step(1)
        const y = v.body.translation().y
        low = Math.min(low, y); high = Math.max(high, y); fastest = Math.max(fastest, Math.abs(v.body.linvel().y))
      }
      expect(t.finite()).toBe(true)
      expect(t.up()).toBeGreaterThan(0.99)
      expect(v.wheelsGrounded).toBe(v.wheelCount)
      // The tread never below the ground by more than a sidewall's squash, and no leap.
      expect(low).toBeGreaterThan(y0 - 0.12)
      expect(high).toBeLessThan(y0 + 0.12)
      expect(fastest).toBeLessThan(1.5)
    } finally { t.dispose() }
  })
})
