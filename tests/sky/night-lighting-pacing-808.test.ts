/**
 * Issue #808 Phase 1 + Phase 2 invariants:
 * 1. Night directional key (silver against indigo, smooth cross-lit nocturnal drift, damped snow
 *    ground bounce). Since #1844 it is moonlight and casts shadows.
 * 2. CSM shutoff when shadow intensity drops to 0 (zero GPU shadow pass cost, zero
 *    shader recompile by keeping light.castShadow intact).
 * 3. Airless Moon realism (zero meteors, zero auroras even under forced storm/slider).
 * 4. Constant-speed planet rotation (#1335 replacing #808's night warp): strictly linear,
 *    analytically invertible solarHourFromCyclePhase / cyclePhaseFromSolarHour, backward-compatible
 *    sun.nightShare deserialization at 0.50, deterministic room sync.
 */
import { DirectionalLight, HemisphereLight, PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyChannelDefaults, params } from '../../shared/params'
import { applyRoomWorld } from '../../src/net/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { createEnvironment, shouldRenderSunShadows } from '../../src/world/Environment'
import { applyPlanet, ORDINARY_BODY, PLANETS, planetById } from '../../src/world/planets'
import * as orbit from '../../src/world/sky/ephemeris'
import { celestialSystem, projectCelestials } from '../../src/world/sky/ephemeris'
import {
  NIGHT_KEY_AZIMUTH_OFFSET_DEG, NIGHT_KEY_DRIFT_HALF_DEG, NIGHT_KEY_ELEVATION_DEG,
  MOONLIT_AMBIENT_TINT, NIGHT_SKY_DIR_Y, STARLIGHT_KEY_TINT,
  starlightKeyDirection,
} from '../../src/world/sky/starlightNight'
import {
  bindDayClock, currentHour, cyclePhaseFromSolarHour, hourAt, setDayClock, solarHourFromCyclePhase,
} from '../../src/world/sky/dayCycle'
import { sunDayEpoch, sunDayLength, sunNightShare } from '../../src/world/sky/dayParams'
import { sunTimeOfDay } from '../../src/world/sky/skyParams'
import { auroraConfluence } from '../../src/world/sky/auroraConfluence'

afterEach(() => {
  applyChannelDefaults('production')
  applyPlanet('volcanic', 1)
  params.set(sunNightShare.def.id, sunNightShare.def.default, 'remote')
  setDayClock(() => Date.now() / 1000)
})

describe('#808 Phase 1: stylized shadowless night key, zero night CSM, and airless Moon realism', () => {
  it('sculpts night relief with one light, bluer shade than light, and a smooth drift through the night', () => {
    expect(NIGHT_SKY_DIR_Y).toBeCloseTo(Math.sin(NIGHT_KEY_ELEVATION_DEG * Math.PI / 180), 9)
    // Shade is a deeper blue than the light beside it.
    expect(STARLIGHT_KEY_TINT[0] / STARLIGHT_KEY_TINT[2]).toBeGreaterThan(MOONLIT_AMBIENT_TINT[0] / MOONLIT_AMBIENT_TINT[2] + 0.1)

    // Cross-lit azimuth + smooth 24 h periodic ±17.5 deg nocturnal drift with zero midnight wrap jump.
    const dDusk = starlightKeyDirection(20, 18)
    const dBeforeMid = starlightKeyDirection(20, 23.99)
    const dAfterMid = starlightKeyDirection(20, 0.01)
    const dDawn = starlightKeyDirection(20, 6)
    for (const d of [dDusk, dBeforeMid, dAfterMid, dDawn]) {
      expect(Math.hypot(d[0], d[1], d[2])).toBeCloseTo(1, 9)
      expect(d[1]).toBeCloseTo(NIGHT_SKY_DIR_Y, 9)
    }
    // Continuity across midnight 23.99 -> 0.01
    expect(Math.hypot(dAfterMid[0] - dBeforeMid[0], dAfterMid[2] - dBeforeMid[2])).toBeLessThan(0.01)
    // Total azimuth sweep from dusk (18 h) to dawn (6 h) equals 2 * NIGHT_KEY_DRIFT_HALF_DEG (35 deg).
    const azOf = (v: readonly number[]) => Math.atan2(v[2], v[0]) * 180 / Math.PI
    const normDiff = (a: number, b: number) => ((((a - b) % 360) + 540) % 360) - 180
    expect(normDiff(azOf(dDawn), azOf(dDusk))).toBeCloseTo(2 * NIGHT_KEY_DRIFT_HALF_DEG, 6)
    expect(normDiff(azOf(starlightKeyDirection(40, 0)), 40 + NIGHT_KEY_AZIMUTH_OFFSET_DEG)).toBeCloseTo(0, 6)
  })

  it('disables CSM shadow updates and shader sampling on a starlit night, draws them by moonlight, and restores cleanly at sunrise', () => {
    expect(shouldRenderSunShadows(false, 0.85)).toBe(false)
    expect(shouldRenderSunShadows(true, 0)).toBe(false)
    expect(shouldRenderSunShadows(true, 1e-5)).toBe(false)
    expect(shouldRenderSunShadows(true, 0.05)).toBe(true)

    const saved = params.snapshot('all')
    applyPlanet('alpine', 894493, { timeOfDay: 1.5 })
    params.set('sun.dayLength', 0)
    params.set('sky.moonlight', 1)
    params.set('gfx.shadowQuality', 2)
    params.set('light.landShadow', 1)
    const scene = new Scene()
    const game = { scene, camera: new PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
    let underRoof = false
    const hill = { size: 2048, isInsideCavernAt: () => underRoof, heightAt: (x: number, z: number) => Math.hypot(x, z) < 50 ? 160 : 0 }
    const env = createEnvironment(game as unknown as Game, hill as unknown as Terrain)
    const orbitSpy = vi.spyOn(orbit, 'surfaceSky')
    const dirLight = scene.children.find((o): o is DirectionalLight => o instanceof DirectionalLight)!
    const shNode = (dirLight.shadow as unknown as { shadowNode?: { enabled: { value: boolean }; lights: { shadow?: { autoUpdate: boolean } }[] } }).shadowNode!
    try {
      // Keep the light and its bindings while the cascades sleep (#408).
      orbitSpy.mockImplementation((_id, _t, _h, _lat, _az, sun) => { sun.splice(0, 3, 0, -0.5, 0); return [] })
      env.update!(1, 0)
      expect(dirLight.castShadow).toBe(true)
      expect(dirLight.shadow.intensity).toBe(0)
      expect(shNode.enabled.value).toBe(false)
      expect(dirLight.shadow.autoUpdate).toBe(false)
      for (const l of shNode.lights) expect(l.shadow?.autoUpdate).toBe(false)

      // Moonlight casts them (#1844).
      params.set('sky.moonlight', 7)
      env.update!(1, 0)
      expect(dirLight.shadow.intensity).toBeGreaterThan(0.5)
      expect(shNode.enabled.value).toBe(true)
      // The ridge shades the land behind it, and the sky still lights that shade.
      const key = env.lightDirection
      const flank = (distance: number) => {
        const scale = distance / Math.hypot(key.x, key.z)
        return env.terrainShade.lightLeft({ x: key.x * scale, y: 0, z: key.z * scale })
      }
      expect(flank(110).sun).toBe(1)
      expect(flank(-110).sun).toBeLessThan(1)
      expect(flank(-110).sky).toBeGreaterThan(0)
      params.set('sky.moonlight', 1)
      env.update!(1, 0)
      expect(shNode.enabled.value).toBe(false)

      // A solid cave roof needs the maps even by plain starlight (#1857).
      underRoof = true
      env.update!(1, 0)
      expect(shNode.enabled.value).toBe(true)
      expect(dirLight.shadow.intensity).toBe(1)
      underRoof = false
      env.update!(1, 0)
      expect(shNode.enabled.value).toBe(false)

      // Sunrise / midday: CSM automatically re-enables with zero pipeline rebuild.
      orbitSpy.mockImplementation((_id, _t, _h, _lat, _az, sun) => { sun.splice(0, 3, 0.5, 0.7, 0.5); return [] })
      env.update!(1, 0)
      expect(dirLight.shadow.intensity).toBeGreaterThan(0.5)
      expect(shNode.enabled.value).toBe(true)
      expect(dirLight.shadow.autoUpdate).toBe(true)
    } finally {
      orbitSpy.mockRestore()
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })

  it('draws the shadow maps for a covered preparation in the dark, and stops them in play (#1046)', () => {
    const saved = params.snapshot('all')
    applyPlanet('alpine', 894493, { timeOfDay: 1.5 })
    params.set('sun.dayLength', 0)
    params.set('sky.moonlight', 1)
    params.set('gfx.shadowQuality', 2)
    const scene = new Scene()
    const game = { scene, camera: new PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false, preparingDraws: false }
    const env = createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    const orbitSpy = vi.spyOn(orbit, 'surfaceSky')
    orbitSpy.mockImplementation((_id, _t, _h, _lat, _az, sun) => { sun.splice(0, 3, 0, -0.5, 0); return [] })
    const light = scene.children.find((o): o is DirectionalLight => o instanceof DirectionalLight)!
    const csm = (light.shadow as unknown as { shadowNode?: { enabled: { value: boolean } } }).shadowNode!
    try {
      env.update!(1, 0)
      expect(csm.enabled.value).toBe(false)
      // Under the cover every caster meets its shadow shader; the dark still shows no shadow.
      game.preparingDraws = true
      env.update!(1, 0)
      expect(csm.enabled.value).toBe(true)
      expect(light.shadow.autoUpdate).toBe(true)
      expect(light.shadow.intensity).toBe(0)
      game.preparingDraws = false
      env.update!(1, 0)
      expect(csm.enabled.value).toBe(false)
      expect(light.shadow.autoUpdate).toBe(false)
      // Shadows switched off by the player stay off under the cover too.
      params.set('gfx.shadowQuality', 0)
      game.preparingDraws = true
      env.update!(1, 0)
      expect(csm.enabled.value).toBe(false)
    } finally {
      orbitSpy.mockRestore()
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })

  it('eliminates meteors and auroras on airless Moon even under forced storms and slider overrides', () => {
    const moon = planetById('moon')!
    expect(moon.values['world.atmosphere']).toBe(0.32)
    expect(moon.values['sky.meteors']).toBe(0)
    expect(moon.values['sky.aurora']).toBe(0)
    expect(auroraConfluence(7, 1, 0.85, -0.8, 0)).toBe(0)

    const saved = params.snapshot('all')
    applyPlanet('moon', 1, { timeOfDay: 1.5 })
    params.set('sun.dayLength', 0)
    // Even if a user or storm forces sliders up on an airless world, vacuum gates both to 0.
    params.set('sky.meteors', 2)
    params.set('sky.aurora', 2)
    params.set('sky.auroraActivity', 1)
    const scene = new Scene()
    const game = { scene, camera: new PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
    const env = createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    const orbitSpy = vi.spyOn(orbit, 'surfaceSky')
    const hemi = scene.children.find((o): o is HemisphereLight => o instanceof HemisphereLight)!
    try {
      orbitSpy.mockImplementation((_id, _t, _h, _lat, _az, sun) => { sun.splice(0, 3, 0, -0.6, 0); return [] })
      env.update!(1, 0)
      const sky = scene.children.find(o => 'meteorStrength' in o) as {
        meteorStrength: { value: number }
        auroraStrength: { value: number }
        aurora: { gate: { value: number } }
      } | undefined
      expect(sky).toBeDefined()
      expect(sky!.meteorStrength.value).toBe(0)
      expect(sky!.auroraStrength.value).toBe(0)
      expect(sky!.aurora.gate.value).toBe(0)
      // Damped ground bounce keeps Moon undersides darker than sky fill.
      expect(hemi.groundColor.g).toBeLessThan(hemi.color.g)
    } finally {
      orbitSpy.mockRestore()
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })
})

describe('#808 Phase 2 / #1335: constant-speed linear rotation and backward-compatible sun.nightShare', () => {
  it('defaults sun.nightShare to 0.50 identically on beta and production (#680, #1335)', () => {
    expect(sunNightShare.def.default).toBe(0.50)
    expect(sunNightShare.def.scope).toBe('world')
    expect(sunNightShare.def.min).toBe(0.15)
    expect(sunNightShare.def.max).toBe(0.50)
    applyChannelDefaults('beta')
    expect(sunNightShare.value).toBe(0.50)
    applyChannelDefaults('production')
    expect(sunNightShare.value).toBe(0.50)
  })

  it('is strictly linear, monotonic, and analytically invertible regardless of legacy sun.nightShare values', () => {
    for (const share of [0.15, 0.24, 0.35, 0.50]) {
      // Exact linear phase map: 06:00 -> 0, 18:00 -> 0.5 regardless of legacy share parameter.
      expect(cyclePhaseFromSolarHour(6, share)).toBeCloseTo(0, 12)
      expect(cyclePhaseFromSolarHour(18, share)).toBeCloseTo(0.5, 12)
      expect(solarHourFromCyclePhase(0, share)).toBeCloseTo(6, 12)
      expect(solarHourFromCyclePhase(0.5, share)).toBeCloseTo(18, 12)

      // Roundtrip precision & strictly constant angular velocity over 960 points around the full 24 h circle.
      let prevP = -1
      let prevH = -1
      const N = 960
      for (let i = 0; i < N; i++) {
        const h = (6 + (i / N) * 24) % 24
        const p = cyclePhaseFromSolarHour(h, share)
        expect(p).toBeGreaterThan(prevP)
        prevP = p
        const back = solarHourFromCyclePhase(p, share)
        const err = Math.abs((((back - h) % 24) + 36) % 24 - 12)
        expect(err, `roundtrip share=${share} h=${h}`).toBeLessThan(1e-11)

        const p2 = i / N
        const h2 = solarHourFromCyclePhase(p2, share)
        const u2 = (((h2 - 6) % 24) + 24) % 24
        expect(u2).toBeGreaterThan(prevH)
        prevH = u2
        const backP = cyclePhaseFromSolarHour(h2, share)
        const pErr = Math.abs((((backP - p2) % 1) + 1.5) % 1 - 0.5)
        expect(pErr, `phase roundtrip share=${share} p=${p2}`).toBeLessThan(1e-11)
      }
      // Constant derivative: d(hour)/d(phase) === 24 everywhere (zero warp, zero corner kink).
      const dp = 1 / 960
      for (let i = 0; i < 960; i++) {
        const a = solarHourFromCyclePhase(i * dp, share)
        const b = solarHourFromCyclePhase((i + 1) * dp, share)
        const dh = (((b - a) % 24) + 24) % 24
        expect(dh / (24 * dp)).toBeCloseTo(1, 9)
      }
    }

    // Constant angular speed everywhere: 25% of dayLength advances exactly 6 hours, 50% advances 12 hours.
    expect(hourAt(12, 1000, 1000, 1250, 0.50)).toBeCloseTo(18, 12)
    expect(hourAt(18, 1000, 1000, 1500, 0.24)).toBeCloseTo(6, 12)
    expect(hourAt(6, 1000, 1000, 1500, 0.24)).toBeCloseTo(18, 12)
  })

  it('keeps the clock continuous when legacy sun.nightShare changes and holds still when stopped', () => {
    let now = 1_800_000_000
    setDayClock(() => now)
    applyPlanet('alpine', 1, { source: 'remote' })
    params.set(sunDayLength.def.id, 1000, 'remote')
    params.set(sunTimeOfDay.def.id, 12, 'remote')
    params.set(sunDayEpoch.def.id, now, 'remote')
    params.set(sunNightShare.def.id, 0.24, 'remote')
    const unbind = bindDayClock()
    try {
      now += 312.5
      const before = currentHour(now)
      params.set(sunNightShare.def.id, 0.5, 'local')
      expect(currentHour(now)).toBeCloseTo(before, 6)
      // Stopped clock holds anchor hour.
      params.set(sunDayLength.def.id, 0, 'local')
      now += 600
      expect(currentHour(now)).toBeCloseTo(before, 6)
    } finally {
      unbind()
    }
  })

  it('keeps two room clients and the room server in exact solar-hour and ephemeris agreement across legacy nightShare snapshots', () => {
    const system = celestialSystem(PLANETS.map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: p.swatch[0] })))
    const shares = [sunNightShare.def.min!, sunNightShare.def.default, sunNightShare.def.max!]
    const saved = params.snapshot('all')
    try {
      for (const share of shares) {
        const anchorHour = 19.25
        const anchorTime = 1_800_000_000
        const dayLength = 720
        const roomTime = anchorTime + 137.5
        // Room server validates and stores world params (dayParams is imported directly by server/room.ts).
        const roomSnapshot: Record<string, unknown> = {
          [sunTimeOfDay.def.id]: anchorHour,
          [sunDayEpoch.def.id]: anchorTime,
          [sunDayLength.def.id]: dayLength,
          [sunNightShare.def.id]: share,
        }
        // Client A starts from an unrelated local nightShare; Client B joins late from default.
        params.set(sunNightShare.def.id, share === 0.5 ? 0.15 : 0.5, 'local')
        applyRoomWorld(roomSnapshot)
        const hourA = currentHour(roomTime)
        const skyA = projectCelestials(system, 'alpine', roomTime, hourA, 50, 0)

        params.set(sunNightShare.def.id, sunNightShare.def.default, 'local')
        applyRoomWorld(roomSnapshot)
        const hourB = currentHour(roomTime)
        const skyB = projectCelestials(system, 'alpine', roomTime, hourB, 50, 0)

        // Exact server-vs-client and client-vs-client agreement on both hour and celestial positions.
        const serverHour = hourAt(anchorHour, anchorTime, dayLength, roomTime, share)
        expect(hourA, `share=${share} A vs server`).toBeCloseTo(serverHour, 12)
        expect(hourB, `share=${share} B vs server`).toBeCloseTo(serverHour, 12)
        expect(skyA, `share=${share} celestials`).toEqual(skyB)
      }

      // Legacy room snapshot omitting sun.nightShare resets both clients to 0.50 linear constant spin.
      params.set(sunNightShare.def.id, 0.24, 'local')
      applyRoomWorld({ [sunTimeOfDay.def.id]: 18, [sunDayEpoch.def.id]: 1_800_000_000, [sunDayLength.def.id]: 1000 })
      expect(sunNightShare.value).toBe(0.50)
      expect(currentHour(1_800_000_500)).toBeCloseTo(6, 10)
    } finally {
      params.applySnapshot(saved)
    }
  })
})
