/**
 * #1259 Part 4: Underwater meet link for Tropic cruising 14 m whale sharks (`?meet=whale-shark`).
 *
 * Invariants locked down:
 * 1. `?meet=whale-shark` (and `?planet=tropic&meet=whale-shark`) routes to Tropic as an underwater
 *    link and preserves the Tropic lobby card copy ("Whale sharks cruise the deep water here.").
 * 2. On Tropic seed 8526, both desktop (1280x720) and upright phone (390x844) park on the deep
 *    seabed (>= 1.5 m water), place a traveling underwater lens (`!pose.fixed`, `<= sea - 0.3 m`)
 *    within water visibility framing the 14 m whale shark at >= 40 pt clear of phone HUD controls,
 *    travel smoothly alongside the shark across t = 0..10 s without lifting to the surface or
 *    losing the shark from the frame, and release cleanly on first player input.
 * 3. Pure physics (zero artificial holds): Buggy and Omega stay planted on the deep seabed for 6 s.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type RAPIER from '@dimforge/rapier3d-compat'
import type { System } from '../../src/core/Game'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { LINK_POSE_CLEAR, linkCameraHold } from '../../src/core/linkCamera'
import { roomSeconds } from '../../src/core/clock'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { MEET, MEET_LATER, MEET_LEAST, meetReply, meetThrough, type MeetGround } from '../../src/world/creatures/meet'
import { readLinkStart } from '../../src/world/linkStart'
import { createCast } from '../../src/world/creatures/cast'
import { planTropicSea } from '../../src/world/creatures/seaFauna/world'
import { setActiveWhaleSharks } from '../../src/world/water/whaleSharks/active'
import type { WhaleSharks } from '../../src/world/water/whaleSharks/WhaleSharks'
import { familyPositions } from '../../src/world/water/whaleSharks/pose'
import { waterTime } from '../../src/world/water/seaWaves'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sunWhere } from '../../src/world/sky/sunWhere'
import { wrapDelta } from '../../shared/wrap'
import type { MeetPose, MeetStart } from '../../src/world/Terrain'
import { createVehicle } from '../../src/vehicles'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { params, worldLavaAltitude } from '../../shared/params'
import { sharedTerrain } from './sharedTerrain'
import { harness } from '../vehicles2/harness'

const T = 1_800_000_000
const shelf = { createCollider: () => ({ isValid: () => false }) } as unknown as RAPIER.World

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })
afterAll(() => setDayClock(roomSeconds))

describe('underwater meet link: Tropic whale shark (#1259)', () => {
  it('routes ?meet=whale-shark to Tropic as an underwater link and preserves the lobby card copy', () => {
    expect(MEET['whale-shark'].planet).toBe('archipelago')
    const plain = readLinkStart(new URLSearchParams('meet=whale-shark'), () => {})
    expect(plain.asks).toBe(true)
    expect(plain.card).toBe('archipelago')
    expect(plain.underwater).toBe(true)
    expect(plain.says('archipelago')).toBe('Whale sharks cruise the deep water here.')

    const tropicAlias = readLinkStart(new URLSearchParams('planet=tropic&meet=whale-shark'), () => {})
    expect(tropicAlias.card).toBe('archipelago')
    expect(tropicAlias.underwater).toBe(true)

    const wrongPlanet = readLinkStart(new URLSearchParams('planet=alpine&meet=whale-shark'), () => {})
    expect(wrongPlanet.underwater).toBeUndefined()
  })

  it('tracks a cruising Tropic 8526 whale shark underwater across t=0..10s on desktop and phone and releases on input', () => {
    const seed = canonicalSeed('archipelago')
    setDayClock(() => T)
    applyPlanet('archipelago', seed, { nameSeed: 1, fresh: true })
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
    const sampler = new HeightSampler(data), trees = forestOccupancy(data), up = { x: 0, y: 1, z: 0 }
    const sea = worldLavaAltitude.value
    const liquidHeightAt = () => sea
    const clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r)
    const systems: System[] = []
    const game = {
      camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), world: shelf, isPaused: false,
      add(system: System) { systems.push(system); return system }, remove() {},
    }
    const fauna = createCast({ game, data, sampler, liquidHeightAt, clear, plants: [] } as unknown as WorldFaunaContext)
    const ground: MeetGround = {
      heightAt: (x, z) => sampler.heightAt(x, z),
      liquidHeightAt,
      lavaAt: () => false,
      upAt: (x, z) => sampler.normalAt(x, z, up).y,
      clear,
      size: data.size,
      sunAt: (x, z) => sunWhere(x, z, data.size),
      waterVisibility: 38,
    }
    const seaPlan = planTropicSea(data, { sea, seaKind: 1, frozen: false })
    expect(seaPlan.whaleSharks?.families.length ?? 0).toBeGreaterThan(0)
    try {
      const ask = (t: number, who = 'whale-shark') => fauna!.whereabouts(who, t)
      for (const [label, aspect] of [['desktop', 1280 / 720], ['phone', 390 / 844]] as const) {
        const start = meetReply('whale-shark', ask, T, ground, aspect)
        expect(start?.position, `${label}: no seabed start`).toBeDefined()
        if (!start?.position) continue
        expect(start.pose, `${label}: no underwater lens`).toBeDefined()
        const pos = start.position, pose = start.pose!

        // Parked safely on deep seabed; traveling underwater lens stays submerged below surface.
        expect(pose.fixed, `${label}: whale shark lens must travel, not stay fixed`).toBeUndefined()
        expect(sea - pos.y, `${label}: vehicle not submerged on seabed`).toBeGreaterThanOrEqual(1.5)
        expect(sea - pose.y, `${label}: lens too close to water surface`).toBeGreaterThanOrEqual(0.3)
        expect(pose.y - ground.heightAt(pose.x, pose.z), `${label}: lens clips bed`).toBeGreaterThan(LINK_POSE_CLEAR)

        const who = start.follow ?? 'whale-shark'
        const at0 = ask(T + MEET_LATER, who)!
        const feet = meetThrough(pose, at0.x, at0.y, at0.z, aspect, data.size)
        const head = meetThrough(pose, at0.x, at0.y + (at0.tall ?? 0), at0.z, aspect, data.size)
        expect(feet.ahead, `${label}: behind lens`).toBeGreaterThan(4)
        expect(head.up - feet.up, `${label}: whale shark smaller than 40 pt`).toBeGreaterThanOrEqual(MEET_LEAST)
        if (aspect < 1) {
          expect(feet.up, 'phone: behind drag ring').toBeGreaterThan(0.335)
          expect(head.up, 'phone: behind speed line').toBeLessThan(0.68)
        }

        // Simulate 10 full seconds of cruising with linkCameraHold and underwater ceiling clamp.
        let held = false, released = 0
        let latestPose: MeetPose = pose
        const hold = linkCameraHold({
          holdArm: () => { held = true }, holdLine: () => { held = true },
          releaseArm: () => { held = false; released++ }, get armHeld() { return held },
          holdPose: p => { if (p) latestPose = { ...p } },
        }, () => data.size, {
          ground: (x, z) => ground.heightAt(x, z),
          ceiling: () => sea - 0.3,
          clear: (x, z, r) => ground.clear?.(x, z, r) ?? true,
        })
        hold.take({ heading: start.heading, pose, animal: at0 }, 0)
        for (let step = 0; step <= 200; step++) {
          const dt = 0.05
          const at = ask(T + MEET_LATER + step * dt, who)!
          hold.step(dt, 1, pos.x, pos.z, false, at)
          expect(hold.held, `${label}: hold dropped early at ${(step * dt).toFixed(1)}s`).toBe(true)
          expect(latestPose.y, `${label}: lens poked above water`).toBeLessThanOrEqual(sea - 0.29)
          expect(latestPose.y, `${label}: lens clipped seabed`).toBeGreaterThan(ground.heightAt(latestPose.x, latestPose.z) + LINK_POSE_CLEAR - 1e-3)
          if (step % 40 === 0) {
            const view = meetThrough(latestPose, at.x, at.y + 1.0, at.z, aspect, data.size)
            expect(view.ahead, `${label} t=${(step * dt).toFixed(1)}s: shark behind lens`).toBeGreaterThan(4)
            expect(view.at, `${label} t=${(step * dt).toFixed(1)}s: shark off left edge`).toBeGreaterThan(0.1)
            expect(view.at, `${label} t=${(step * dt).toFixed(1)}s: shark off right edge`).toBeLessThan(0.9)
            expect(view.up, `${label} t=${(step * dt).toFixed(1)}s: shark off bottom`).toBeGreaterThan(0.15)
            expect(view.up, `${label} t=${(step * dt).toFixed(1)}s: shark off top`).toBeLessThan(0.85)
          }
        }
        // First player input releases the traveling underwater lens back to the vehicle camera.
        hold.step(0.05, 1, pos.x, pos.z, true, ask(T + MEET_LATER + 10.05, who)!)
        expect(hold.held, `${label}: still held after input`).toBe(false)
        expect(released, `${label}: did not release arm`).toBe(1)
      }
      // The bug: the lens only slid beside her, and once the pod had turned her tail blade filled the middle of the picture from top to
      // bottom (27 December 2026). From the first picture on, for a minute, at moments all through her round.
      const wrong: string[] = []
      let bent = 0, slid = 0, looks = 0, narrowest = Infinity
      for (const [label, aspect] of [['desktop', 1.6], ['phone', 390 / 844]] as const) for (let i = 0; i < 12; i++) {
        const now = T + i * 211, say = `${label}, ${i}`, start = meetReply('whale-shark', ask, now, ground, aspect) as MeetStart | undefined, pose = start?.pose, car = start?.position
        if (!start || !pose?.turn || !car) { wrong.push(`${say}: no lens that turns with her`); continue }
        const who = start.follow ?? 'whale-shark', first = ask(now + MEET_LATER, who)!
        let lens: MeetPose = pose, freed = 0
        const bad = new Map<string, number>(), note = (what: string, s: number) => { if (!bad.has(what)) bad.set(what, s) }
        const hold = linkCameraHold({ armHeld: true, holdArm() {}, holdLine() {}, releaseArm() { freed++ }, holdPose(p) { if (p) lens = { ...p } } }, () => data.size, {
          ground: ground.heightAt, ceiling: () => sea - .3, clear: ground.clear,
        })
        hold.take({ heading: start.heading, pose, animal: start.animal }, 0)
        const nose = (eye: { x: number; z: number }, at: { x: number; z: number; hx: number; hz: number }) => {
          const dx = wrapDelta(at.x, eye.x, data.size), dz = wrapDelta(at.z, eye.z, data.size)
          return Math.acos(Math.max(-1, Math.min(1, (dx * at.hx + dz * at.hz) / Math.hypot(dx, dz))))
        }
        for (let f = 0; f <= 1200; f++) {
          const at = ask(now + MEET_LATER + f / 20, who)!
          hold.step(.05, 1, car.x, car.z, false, at)
          if (!hold.held || freed) { note('let go', f / 20); break }
          if (f % 10) continue
          looks++
          bent = Math.max(bent, Math.acos(Math.max(-1, Math.min(1, at.hx * first.hx + at.hz * first.hz))))
          // Where the lens would be that only slid along with her.
          slid = Math.max(slid, nose({ x: pose.x + wrapDelta(first.x, at.x, data.size), z: pose.z + wrapDelta(first.z, at.z, data.size) }, at))
          // Seen from off her nose to a little behind abreast, a body is never one fin: at least half its length shows.
          const off = nose(lens, at)
          narrowest = Math.min(narrowest, Math.sin(off))
          if (off > 1.9 || Math.sin(off) < .5) note(`seen from ${off > 1.9 ? 'behind' : 'before'} her${ground.clear?.(lens.x, lens.z, 3) === false ? ', a rock beside the lens' : ''}`, f / 20)
          if (Math.hypot(wrapDelta(lens.x, car.x, data.size), wrapDelta(lens.z, car.z, data.size)) < 2.2) note('the lens is in the vehicle', f / 20)
          if (lens.y > sea - .29) note('the lens is out of the water', f / 20)
        }
        // Each fault once, with the second it begins, so that every moment is told of.
        for (const [what, s] of bad) wrong.push(`${say}: ${what} after ${s} s`)
      }
      console.info('[whale shark] looks, her own turn, a sliding lens off her nose at the worst, least share of her length', looks, bent.toFixed(2), slid.toFixed(2), narrowest.toFixed(2))
      expect(wrong).toEqual([])
      expect(slid, 'she never turned her tail to a lens that slides, so this proves nothing').toBeGreaterThan(1.9)

      // A shark that is drawn off its timetable, round somebody's car, takes the lens along, and the start stays by the timetable (#1426).
      const plan = seaPlan.whaleSharks!, planned = ask(T)!
      let aside = 0
      const drawing = { currentPlan: () => plan, mapPositions: (fi: number) => familyPositions(plan, fi, waterTime()).map(p => ({ ...p, x: p.x + aside, y: p.y - aside / 4, yaw: Math.atan2(planned.hx, planned.hz) })) }
      expect(planned.drawn?.(), 'a place although nothing is drawn').toBeUndefined()
      setActiveWhaleSharks(drawing as unknown as WhaleSharks)
      const on = ask(T)!.drawn!()!
      expect(Math.hypot(on.x - planned.x, on.y - planned.y, on.z - planned.z), 'the drawn shark is not where its timetable has it').toBeLessThan(.05)
      aside = 4
      const off = ask(T)!, aroundCar = off.drawn!()!
      expect(aroundCar.x - on.x).toBeCloseTo(4, 5)
      expect(aroundCar.y).toBeLessThan(on.y)
      expect([off.x, off.y, off.z]).toEqual([planned.x, planned.y, planned.z])
    } finally {
      setActiveWhaleSharks(null)
      fauna?.dispose()
    }
  }, 120_000)

  it('keeps Buggy and Omega planted on the deep seabed for 6 s by pure physics alone', () => {
    for (const kind of ['buggy', 'omega'] as const) {
      const h = harness()
      h.terrain.liquidHeightAt = () => 18 // 18 m deep Tropic ocean
      h.terrain.liquidKindAt = () => 'water'
      const input = new Input(new EventTarget() as unknown as Window)
      const game = h.game as unknown as { input: Input; time: number }
      game.input = input
      game.time = 0
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 0, 0))
      v.isLocal = true
      const startY = v.restHeight()
      v.teleport(new THREE.Vector3(0, startY, 0), 0)
      let artificialWrites = 0
      const origSet = v.body.setTranslation.bind(v.body)
      v.body.setTranslation = (p, wake) => { artificialWrites++; origSet(p, wake) }
      for (let i = 0; i < 300; i++) { h.step(v); game.time += 0.02 }
      const end = v.body.translation()
      expect(artificialWrites, `${kind}: artificial write`).toBe(0)
      expect(Math.hypot(end.x, end.z), `${kind}: drifted laterally`).toBeLessThan(0.5)
      expect(Math.abs(end.y - startY), `${kind}: rose off seabed`).toBeLessThan(0.5)
    }
  }, 30_000)
})
