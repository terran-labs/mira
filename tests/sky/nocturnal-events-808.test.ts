/**
 * Issue #808 Phase 3 invariants (zero pinned tuning numbers; derives all bounds from the
 * parameter registry):
 *  1. Every nocturnal event & pre-dawn mist parameter is world-scoped with identical beta and
 *     production defaults (#680).
 *  2. Deterministic multi-client & room-server agreement: same nightIndex, event, and stage
 *     for every client from (worldSeed, sunTimeOfDay, sunDayEpoch, sunDayLength, sunNightShare),
 *     with zero mid-night event flip across 00:00 midnight.
 *  3. Airless Moon (world.atmosphere = 0, look = 7) gets strictly nothing: no mist boost, no
 *     aurora surge, no meteor shower, even under forced slider overrides.
 *  4. Smooth C1 act boundaries across all 24 hours (no pop-in or midnight seam) and exact zero
 *     during daytime [06:00, 18:00].
 *  5. All 7 active Lobby biomes produce finite bounded outputs; turning sky.nocturnalEvents off
 *     restores neutral multipliers; non-finite inputs never produce NaN/Infinity.
 */
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyChannelDefaults, params } from '../../shared/params'
import { applyRoomWorld } from '../../src/net/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet, planetById } from '../../src/world/planets'
import * as orbit from '../../src/world/sky/ephemeris'
import { currentHour, hourAt, setDayClock } from '../../src/world/sky/dayCycle'
import { sunDayEpoch, sunDayLength, sunNightShare } from '../../src/world/sky/dayParams'
import { sunTimeOfDay } from '../../src/world/sky/skyParams'
import {
  createNocturnalEffects,
  createNocturnalStage,
  evaluateNocturnalStage,
  followNocturnalStage,
  nocturnalActWeights,
  nocturnalNightIndex,
  pickNocturnalEvent,
} from '../../src/world/sky/nocturnalEvents'
import {
  skyNightAuroraSurge,
  skyNightMeteorChance,
  skyNightMeteorBurst,
  skyNightAuroraChance,
  skyNightPredawnMist,
  skyNocturnalEvents,
} from '../../src/world/sky/nocturnalParams'
import { fogLighting, updateFogLighting } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { meteorSlotChance, wrapHour } from '../../src/world/sky/skyMath'

const ACTIVE_LOBBY_BIOMES = ['alpine', 'ice', 'archipelago', 'desert', 'swamp', 'volcanic', 'moon'] as const

const ALL_NOCTURNAL_PARAMS = [
  skyNocturnalEvents,
  skyNightMeteorChance,
  skyNightAuroraChance,
  skyNightAuroraSurge,
  skyNightMeteorBurst,
  skyNightPredawnMist,
] as const

afterEach(() => {
  applyChannelDefaults('production')
  applyPlanet('volcanic', 1)
  setDayClock(() => Date.now() / 1000)
  fogLighting.predawnMist = 0
})

describe('#808 Phase 3: staged nocturnal events & pre-dawn mist invariants', () => {
  it('registers all nocturnal event and pre-dawn mist params as world-scoped with beta/prod parity (#680)', () => {
    for (const p of ALL_NOCTURNAL_PARAMS) {
      expect(p.def.scope, p.def.id).toBe('world')
      applyChannelDefaults('beta')
      const betaVal = p.value
      applyChannelDefaults('production')
      const prodVal = p.value
      expect(betaVal, `${p.def.id} beta vs prod`).toBe(prodVal)
    }
  })

  it('keeps act weights C1-smooth across 24 h with zero pop-in, zero midnight seam, and exact zero in daytime', () => {
    // Daytime [06:00, 18:00) is strictly neutral.
    for (let h = 6; h < 18; h += 0.25) {
      const w = nocturnalActWeights(h)
      expect(w.act1).toBe(0)
      expect(w.act2).toBe(0)
      expect(w.act3).toBe(0)
    }
    // Midnight crossing 23.99 -> 0.01 is strictly continuous in Act 2 plateau.
    const preMid = nocturnalActWeights(23.99)
    const postMid = nocturnalActWeights(0.01)
    expect(Math.abs(postMid.act1 - preMid.act1)).toBeLessThan(1e-3)
    expect(Math.abs(postMid.act2 - preMid.act2)).toBeLessThan(1e-3)
    expect(Math.abs(postMid.act3 - preMid.act3)).toBeLessThan(1e-3)
    expect(preMid.act2).toBeGreaterThan(0.95)
    expect(postMid.act2).toBeGreaterThan(0.95)

    // Smoothness across 960 steps around the full 24 h circle: halving step size cuts max jump ~in half.
    const maxStepJump = (steps: number) => {
      let maxJ = 0
      const prev = nocturnalActWeights(0)
      for (let i = 1; i <= steps; i++) {
        const cur = nocturnalActWeights((i / steps) * 24)
        maxJ = Math.max(
          maxJ,
          Math.abs(cur.act1 - prev.act1),
          Math.abs(cur.act2 - prev.act2),
          Math.abs(cur.act3 - prev.act3),
        )
        prev.act1 = cur.act1; prev.act2 = cur.act2; prev.act3 = cur.act3
      }
      return maxJ
    }
    const coarse = maxStepJump(480)
    const fine = maxStepJump(960)
    expect(coarse).toBeLessThan(0.08)
    expect(fine).toBeLessThan(coarse * 0.55)

    // Each act reaches its peak cleanly in its intended nocturnal phase.
    expect(nocturnalActWeights(19.75).act1).toBeGreaterThan(0.9)
    expect(nocturnalActWeights(0.0).act2).toBeGreaterThan(0.9)
    expect(nocturnalActWeights(4.5).act3).toBeGreaterThan(0.9)
  })

  it('gives every client in a room the exact same nightIndex and nocturnal event with zero midnight flip', () => {
    const saved = params.snapshot('all')
    try {
      const anchorTime = 1_800_000_000
      const dayLength = 1000
      const anchorHour = 18.0
      for (const share of [sunNightShare.def.min!, sunNightShare.def.default, sunNightShare.def.max!]) {
        const nightSpan = dayLength * share
        // Sample across dusk (18:00), midnight (00:00), and pre-dawn (05:50): nightIndex stays identical.
        const samples = [0.02, 0.50, 0.96].map(frac => {
          const t = anchorTime + nightSpan * frac
          return nocturnalNightIndex(anchorHour, anchorTime, dayLength, dayLength, t, 0, share)
        })
        expect(samples[1], `share=${share} midnight`).toBe(samples[0])
        expect(samples[2], `share=${share} pre-dawn`).toBe(samples[0])
        // Just past 06:00 sunrise (when all nocturnal acts are 0), nightIndex increments by +1.
        const nextDayIdx = nocturnalNightIndex(anchorHour, anchorTime, dayLength, dayLength, anchorTime + nightSpan + 1, 0, share)
        expect(nextDayIdx, `share=${share} next sunrise`).toBe(samples[0] + 1)

        // Two room clients synced via applyRoomWorld compute identical stage.
        const roomTime = anchorTime + nightSpan * 0.5
        const roomSnap: Record<string, unknown> = {
          [sunTimeOfDay.def.id]: anchorHour,
          [sunDayEpoch.def.id]: anchorTime,
          [sunDayLength.def.id]: dayLength,
          [sunNightShare.def.id]: share,
          [skyNightMeteorChance.def.id]: 1,
        }
        applyRoomWorld(roomSnap)
        const hA = currentHour(roomTime)
        const idxA = nocturnalNightIndex(sunTimeOfDay.value, sunDayEpoch.value, sunDayLength.value, dayLength, roomTime, 0, sunNightShare.value)
        const stageA = evaluateNocturnalStage(2, 894493, idxA, hA, 1)

        // Client B starts from a different local nightShare before receiving room welcome.
        params.set(sunNightShare.def.id, share === 0.5 ? 0.15 : 0.5, 'local')
        applyRoomWorld(roomSnap)
        const hB = currentHour(roomTime)
        const idxB = nocturnalNightIndex(sunTimeOfDay.value, sunDayEpoch.value, sunDayLength.value, dayLength, roomTime, 0, sunNightShare.value)
        const stageB = evaluateNocturnalStage(2, 894493, idxB, hB, 1)

        expect(idxA).toBe(idxB)
        expect(stageA).toEqual(stageB)
      }
    } finally {
      params.applySnapshot(saved)
    }
  })

  it('keeps one night, and so one event, from local dusk to local dawn wherever the player stands', () => {
    const anchorTime = 1_800_000_123, day = 1000
    for (const longitude of [-3.1, -1.7, -0.4, 0, 0.4, 1.7, 3.1]) {
      let previous: { night: number; hour: number } | undefined
      let changes = 0
      for (let t = 0; t <= day * 3; t += 1) {
        const now = anchorTime + t
        const hour = wrapHour(hourAt(9, anchorTime, day, now) + longitude * 12 / Math.PI)
        const night = nocturnalNightIndex(9, anchorTime, day, day, now, longitude)
        if (previous && night !== previous.night) {
          // It changes only as the local hour passes sunrise, when no act is showing.
          expect(night, `longitude ${longitude}`).toBe(previous.night + 1)
          expect(previous.hour, `longitude ${longitude}`).toBeGreaterThan(5.5)
          expect(previous.hour, `longitude ${longitude}`).toBeLessThanOrEqual(6)
          expect(hour, `longitude ${longitude}`).toBeLessThan(6.5)
          changes++
        }
        previous = { night, hour }
      }
      expect(changes, `longitude ${longitude}`).toBe(3)
    }
  })

  it('keeps tonight\'s event when the clock is paused or anchored again at the same hour', () => {
    const day = 1000
    for (const anchorTime of [1_800_000_000, 1_800_000_333, 1_800_000_777]) {
      for (const elapsed of [120, 480, 770, 860, 940]) {
        const now = anchorTime + elapsed
        const hour = hourAt(9, anchorTime, day, now)
        const tonight = nocturnalNightIndex(9, anchorTime, day, day, now)
        expect(nocturnalNightIndex(hour, now, day, day, now), 'anchored again').toBe(tonight)
        expect(nocturnalNightIndex(hour, now, 0, day, now + 5000), 'paused').toBe(tonight)
      }
    }
  })

  it('makes a meteor shower more shooting stars, and an ordinary night exactly the old odds', () => {
    const share = (rate: number) => {
      let sum = 0
      for (let i = 0; i < 1000; i++) sum += meteorSlotChance((i + 0.5) / 1000, rate)
      return sum / 1000
    }
    expect(meteorSlotChance(0.80, 1)).toBe(0)
    expect(meteorSlotChance(0.92, 1)).toBe(1)
    expect(share(skyNightMeteorBurst.def.default)).toBeGreaterThan(share(1))
    expect(share(skyNightMeteorBurst.def.max!)).toBeLessThanOrEqual(1)
  })

  it('brings no aurora the weather did not, so a rare aurora stays rare (#317)', () => {
    for (const look of [0, 1, 2, 3, 4, 8]) for (let night = 0; night < 200; night++) for (const hour of [19.5, 22, 0, 2, 4.5]) {
      expect(evaluateNocturnalStage(look, 894493, night, hour, 1).auroraActivityFloor).toBe(0)
    }
    // One that is out is brightest in the middle of the night.
    const boost = (hour: number) => evaluateNocturnalStage(2, 894493, 0, hour, 1).auroraBoost
    expect(boost(0)).toBeGreaterThan(boost(21))
    expect(boost(19)).toBe(1)
    expect(boost(5)).toBe(1)
  })

  it('leaves an aurora held by hand alone, and never switches one on or off between two frames', () => {
    const saved = params.snapshot('all')
    try {
      params.set(skyNightMeteorChance.def.id, 0)
      params.set(skyNightAuroraChance.def.id, 1)
      const held = evaluateNocturnalStage(2, 1, 0, 0, 1, createNocturnalStage(), false)
      expect(held.auroraBoost).toBe(1)
      expect(held.auroraActivityFloor).toBe(0)

      const shown = createNocturnalEffects()
      const calm = createNocturnalStage()
      const aurora = evaluateNocturnalStage(2, 1, 0, 0, 1)
      expect(aurora.auroraActivityFloor).toBeGreaterThan(0.5)
      followNocturnalStage(shown, calm, 0)
      expect(shown).toEqual({ auroraBoost: 1, auroraActivityFloor: 0, meteorBoost: 1, mistBoost: 0 })
      followNocturnalStage(shown, aurora, 1 / 60)
      expect(shown.auroraActivityFloor).toBeLessThan(aurora.auroraActivityFloor * 0.05)
      for (let i = 0; i < 60 * 30; i++) followNocturnalStage(shown, aurora, 1 / 60)
      expect(shown.auroraActivityFloor).toBeCloseTo(aurora.auroraActivityFloor, 3)
      expect(shown.auroraBoost).toBeCloseTo(aurora.auroraBoost, 3)
    } finally {
      params.applySnapshot(saved)
    }
  })

  it('gives airless Moon strictly nothing (zero mist, zero aurora, zero meteors) even under forced sliders', () => {
    const moon = planetById('moon')!
    const moonLook = Number(moon.values['terrain.look'])
    for (let night = 0; night < 40; night++) {
      expect(pickNocturnalEvent(moonLook, 894493, night, 0, 1, 1)).toBe('calm')
      expect(pickNocturnalEvent(moonLook, 894493, night, 1, 1, 1)).toBe('calm')
      for (const h of [19.5, 0, 4.5]) {
        const st = evaluateNocturnalStage(moonLook, 894493, night, h, 0)
        expect(st.event).toBe('calm')
        expect(st.auroraBoost).toBe(1)
        expect(st.auroraActivityFloor).toBe(0)
        expect(st.meteorBoost).toBe(1)
        expect(st.mistBoost).toBe(0)
      }
    }

    // Live Environment check on Moon at Act 2 (midnight) and Act 3 (04:30 pre-dawn) under forced max sliders.
    const saved = params.snapshot('all')
    applyPlanet('moon', 894493, { timeOfDay: 4.5 })
    params.set('sun.dayLength', 0)
    params.set(skyNightMeteorChance.def.id, 1)
    params.set(skyNightPredawnMist.def.id, skyNightPredawnMist.def.max!)
    params.set('sky.aurora', 2)
    params.set('sky.meteors', 2)
    const scene = new Scene()
    const game = { scene, camera: new PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
    const env = createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    const orbitSpy = vi.spyOn(orbit, 'surfaceSky')
    try {
      orbitSpy.mockImplementation((_id, _t, _h, _lat, _az, sun) => { sun.splice(0, 3, 0, -0.5, 0); return [] })
      env.update!(1, 0)
      const sky = scene.children.find(o => 'meteorStrength' in o) as unknown as {
        meteorStrength: { value: number }
        auroraStrength: { value: number }
        aurora: { gate: { value: number } }
      }
      expect(env.nocturnal.event).toBe('calm')
      expect(env.nocturnal.mistBoost).toBe(0)
      expect(fogLighting.predawnMist).toBe(0)
      expect(sky.meteorStrength.value).toBe(0)
      expect(sky.auroraStrength.value).toBe(0)
      expect(sky.aurora.gate.value).toBe(0)
    } finally {
      orbitSpy.mockRestore()
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })

  it('produces finite bounded stages across all 7 active Lobby biomes and responds to registry toggles', () => {
    const saved = params.snapshot('all')
    try {
      const out = createNocturnalStage()
      for (const id of ACTIVE_LOBBY_BIOMES) {
        const recipe = planetById(id)!
        const look = Number(recipe.values['terrain.look'])
        const air = Number(recipe.values['world.atmosphere'] ?? 1)
        const seen = new Set<string>()
        for (let night = 0; night < 30; night++) {
          for (const h of [12, 19.5, 0, 4.5]) {
            evaluateNocturnalStage(look, 894493, night, h, air, out)
            expect(Number.isFinite(out.auroraBoost)).toBe(true)
            expect(Number.isFinite(out.auroraActivityFloor)).toBe(true)
            expect(Number.isFinite(out.meteorBoost)).toBe(true)
            expect(Number.isFinite(out.mistBoost)).toBe(true)
            expect(out.auroraBoost).toBeGreaterThanOrEqual(1)
            expect(out.meteorBoost).toBeGreaterThanOrEqual(1)
            expect(out.mistBoost).toBeGreaterThanOrEqual(0)
            if (h === 0) seen.add(out.event)
          }
        }
        if (id === 'moon') {
          expect(seen).toEqual(new Set(['calm']))
        } else {
          // Atmosphere-bearing active biomes stage pre-dawn mist in Act 3 when sky.nightPredawnMist > 0.
          if (skyNightPredawnMist.value > 0) {
            evaluateNocturnalStage(look, 894493, 0, 4.5, air, out)
            expect(out.mistBoost, `${id} Act 3 mist`).toBeGreaterThan(0)
          }
          // A chance of 1 is every night on every world; two of 0 leave every night calm.
          for (let night = 0; night < 30; night++) {
            expect(pickNocturnalEvent(look, 894493, night, air, 0, 0)).toBe('calm')
            expect(pickNocturnalEvent(look, 894493, night, air, 1, 0)).toBe('meteors')
            expect(pickNocturnalEvent(look, 894493, night, air, 0, 1)).toBe('aurora')
          }
        }
      }

      // Disabling sky.nocturnalEvents neutralizes all boosts cleanly.
      params.set(skyNocturnalEvents.def.id, false)
      evaluateNocturnalStage(2, 894493, 0, 4.5, 1, out)
      expect(out.event).toBe('calm')
      expect(out.auroraBoost).toBe(1)
      expect(out.meteorBoost).toBe(1)
      expect(out.mistBoost).toBe(0)

      // Non-finite inputs never produce NaN/Infinity.
      params.set(skyNocturnalEvents.def.id, true)
      expect(nocturnalNightIndex(Number.NaN, Number.POSITIVE_INFINITY, -5, Number.NaN, Number.NaN, Number.NaN)).toBe(0)
      evaluateNocturnalStage(Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN, out)
      expect(Number.isFinite(out.auroraBoost)).toBe(true)
      expect(Number.isFinite(out.meteorBoost)).toBe(true)
      expect(Number.isFinite(out.mistBoost)).toBe(true)
    } finally {
      params.applySnapshot(saved)
    }
  })

  it('thickens the mist lying in the valleys before dawn and not the haze over the whole sky', () => {
    applyPlanet('swamp', 894490)
    updateFogLighting(1, 1, 0)
    const haze = fogLighting.densityScale
    updateFogLighting(1, 1, 2)
    expect(fogLighting.densityScale).toBe(haze)
    const size = 1024
    const land = { size, heightAt: (x: number) => 40 * Math.abs(x) / size, liquidKindAt: () => null }
    const banks = createFogBanks(land as unknown as Terrain)
    try {
      const valley = (thicken: number) => {
        banks.update(4.5, new Vector3(), -0.5, 300, thicken)
        return (banks.input.weights as unknown as { value: { y: number } }).value.y
      }
      const plain = valley(0)
      expect(plain).toBeGreaterThan(0)
      expect(valley(1)).toBeGreaterThan(plain)
      // Changing only the thickness must reach the shader, and so must taking it away.
      expect(valley(0)).toBe(plain)
      expect(valley(Number.NaN)).toBe(plain)
    } finally {
      banks.dispose()
    }
  })
})
