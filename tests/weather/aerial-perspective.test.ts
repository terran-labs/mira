/**
 * Aerial perspective from the planet's own air (issue 427, src/world/sky/aerialPerspective.ts),
 * what must stay true: an airless world is untouched; every world's far land takes its own
 * air's colour; the far ridge the owner looked at from 408 m is plainly hazed where it was not;
 * the volcano is still seen from a spawn pad; the two points along a sight line stand for the
 * whole of it; and nothing is ever non-finite.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { aerialMie, aerialRayleigh, aerialScattering } from '../../shared/previewParams'
import { params } from '../../shared/params'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { aerialColumnMarched, aerialLive, aerialPerspective, createAerialResult, updateAerialLive, type AerialAir } from '../../src/world/sky/aerialPerspective'
import { createAtmoState, updateAtmoState } from '../../src/world/sky/planetaryAtmo'
import { currentSkyParams, skyAtmoDensity, skyAtmoHeight } from '../../src/world/sky/skyParams'
import { sharedTerrain } from '../world/sharedTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { spawnPointAt } from '../../src/world/terrain/spawn'
import { AERIAL_DENSITY, aerial, aerialDensityNow, aerialWeights, fogLighting, hazeDepth, hazeNow, updateFogLighting } from '../../src/world/weather/fog'
import { atmosphereValue } from '../../src/world/weather/params'

afterEach(() => { applyPlanet('volcanic', 1, { source: 'preset' }); aerialLive.on = 0 })

/** The drawn planet's radius on the default island, metres (curve.ts). */
const RADIUS = 770.3
/** A sun 50 degrees up: day, too high for the low sun grade. */
const NOON = Math.sin((50 * Math.PI) / 180)
const copy = (a: AerialAir): AerialAir => ({ ...a, tauR: [...a.tauR], tauM: [...a.tauM], warm: [...a.warm], ambient: [...a.ambient] })

/** The air of a planet as Environment sets it, the camera `altitude` metres up under a sun `sunY` high. */
function airOf(planet: string, altitude: number, sunY = NOON, terminator = true): AerialAir {
  applyPlanet(planet, 1, { source: 'preset' })
  const p = currentSkyParams()
  const atmo = updateAtmoState(createAtmoState(), p, RADIUS, skyAtmoHeight.value, skyAtmoDensity.value, 8)
  atmo.local = terminator ? 1 : 0
  return copy(updateAerialLive(atmo, p, sunY, altitude, true, aerialRayleigh.value, aerialMie.value, terminator))
}
const AIRY = PLANETS.map(p => p.id).filter(id => id !== 'moon')
/** The owner's view: from 408 m, a ridge 100 m high 950 m away along the sight line. */
const RIDGE = { altitude: 408, height: 100, chord: 950 }

describe('aerial perspective', () => {
  it('is a world setting, and off leaves the shipped layer alone', () => {
    expect(aerialScattering.def.scope).toBe('world')
    expect(params.get('weather.aerialRayleigh')).toBe(aerialRayleigh)
    expect(params.get('weather.aerialMie')).toBe(aerialMie)
    // Off: the shipped thin layer is what it was. On: it stands down, so the land is never hazed twice.
    applyPlanet('desert', 1, { source: 'preset' })
    updateFogLighting(0)
    aerialLive.on = 0
    expect(aerialDensityNow()).toBeCloseTo(AERIAL_DENSITY * aerial.value * atmosphereValue() * Math.min(1, fogLighting.densityScale), 12)
    expect(aerialDensityNow()).toBeGreaterThan(0)
    aerialLive.on = 1
    expect(aerialDensityNow()).toBe(0)
  })

  it('leaves an airless world exactly as it is', () => {
    const air = airOf('moon', RIDGE.altitude)
    expect(air.on).toBe(0)
    for (const chord of [1, 950, 5000]) for (const cos of [-1, 0, 1]) {
      const r = aerialPerspective(air, RIDGE.height, chord, cos)
      expect(r.through).toEqual([1, 1, 1])
      expect(r.light).toEqual([0, 0, 0])
    }
    // And any world with the preview off.
    applyPlanet('desert', 1, { source: 'preset' })
    const p = currentSkyParams()
    const off = updateAerialLive(updateAtmoState(createAtmoState(), p, RADIUS, 720, 1, 8), p, NOON, 408, false, 0.5, 0.9, true, copy(aerialLive))
    expect(off.on).toBe(0)
    expect(aerialPerspective(off, 100, 950, 0).through).toEqual([1, 1, 1])
  })

  it('gives every world with air its own colour of distance', () => {
    const report: string[] = []
    const seen: Record<string, { through: number[]; light: number[] }> = {}
    for (const id of AIRY) {
      const r = aerialPerspective(airOf(id, RIDGE.altitude), RIDGE.height, RIDGE.chord, 0)
      seen[id] = { through: [...r.through], light: [...r.light] }
      report.push(`${id}: through ${r.through.map(v => v.toFixed(3)).join(' ')}, light ${r.light.map(v => v.toFixed(4)).join(' ')}, column ${r.column.toFixed(2)}`)
      for (const v of [...r.through, ...r.light]) expect(Number.isFinite(v), id).toBe(true)
      for (const v of r.through) { expect(v, id).toBeGreaterThan(0); expect(v, id).toBeLessThan(1) }
      expect(Math.max(...r.light), id).toBeGreaterThan(0)
    }
    console.log(report.join('\n'))
    // The channel a world's air scatters most is the one it hides most and adds most.
    const most = (v: number[]) => v.indexOf(Math.max(...v)), least = (v: number[]) => v.indexOf(Math.min(...v))
    for (const id of AIRY) {
      applyPlanet(id, 1, { source: 'preset' })
      const rc = currentSkyParams().rayleighColor
      expect(most(seen[id].light), `${id} light`).toBe(most(rc))
      expect(least(seen[id].through), `${id} through`).toBe(most(rc))
    }
    // Blue worlds: red comes through best, blue is added most.
    for (const id of ['alpine', 'desert', 'archipelago', 'ice']) {
      const { through, light } = seen[id]
      expect(through[0], id).toBeGreaterThan(through[1])
      expect(through[1], id).toBeGreaterThan(through[2])
      expect(light[2], id).toBeGreaterThan(light[0])
    }
  })

  it('hazes the far ridge seen from 408 m over the desert, where the shipped layer left it bare', () => {
    const air = airOf('desert', RIDGE.altitude)
    const r = aerialPerspective(air, RIDGE.height, RIDGE.chord, 0)
    // The shipped layer over the same sight line: about 1%.
    applyPlanet('desert', 1, { source: 'preset' })
    updateFogLighting(0)
    aerialLive.on = 0
    const upper = { density: aerialDensityNow(), height: skyAtmoHeight.value / 6, sea: 0 }
    const level = Math.sqrt(RIDGE.chord ** 2 - (RIDGE.altitude - RIDGE.height) ** 2)
    const shipped = 1 - Math.exp(-aerialWeights().z * hazeDepth(upper, new Vector3(0, RIDGE.altitude, 0), new Vector3(level, RIDGE.height, 0)))
    console.log(`desert ridge from 408 m: blue hidden ${(100 - r.through[2] * 100).toFixed(1)}% (shipped ${(shipped * 100).toFixed(1)}%), red hidden ${(100 - r.through[0] * 100).toFixed(1)}%`)
    expect(shipped).toBeLessThan(0.02)
    expect(1 - r.through[2]).toBeGreaterThan(0.2)
    // Not a wall: the ridge still shows.
    expect(r.through[2]).toBeGreaterThan(0.35)
    expect(r.through[0]).toBeGreaterThan(0.8)
    // Nearer land is hazed less, and the air adds more light toward the sun than across it.
    const near = aerialPerspective(air, RIDGE.height, 400, 0)
    expect(near.through[2]).toBeGreaterThan(r.through[2])
    const toward = aerialPerspective(air, RIDGE.height, RIDGE.chord, 0.95), across = aerialPerspective(air, RIDGE.height, RIDGE.chord, 0)
    expect(toward.light[0]).toBeGreaterThan(across.light[0])
    // A sunward face in its own shade takes less of that glow, never more.
    const shaded = aerialPerspective(air, RIDGE.height, RIDGE.chord, 0.95, 0)
    expect(shaded.light[0]).toBeLessThan(toward.light[0])
  })

  it('follows the curved sight line: a level chord dips into denser air', () => {
    const air = airOf('desert', 60)
    // Level from 60 m to 60 m, 950 m apart: half way the chord is far below 60 m on a 770 m planet.
    const curved = aerialPerspective(air, 60, 950, 0).column
    const flat = 950 * air.invHr * Math.exp(-60 * air.invHr)
    expect(curved).toBeGreaterThan(flat * 1.5)
    // And the chord ends at the surface's own height whatever its length.
    for (const [alt, h, chord] of [[408, 100, 950], [3, 250, 700], [1500, 0, 1500], [5, 5, 30]] as const) {
      const a = airOf('alpine', alt)
      const two = aerialPerspective(a, h, chord, 0).column, marched = aerialColumnMarched(a, h, chord)
      expect(Math.abs(two - marched) / marched, `${alt} m to ${h} m over ${chord} m`).toBeLessThan(0.15)
    }
  })

  it('still shows the volcano from a spawn pad', () => {
    const report: string[] = []
    const out = createAerialResult()
    for (const id of AIRY) {
      // Two worlds of each planet whose pads stand no further from the volcano than the ridge the far rule was set for.
      // A base takes the pads with it, and Badlands 1 has one further out than that since #1009.
      let seen = 0
      for (const seed of [1, 4821, 2, 3, 4, 5, 6, 7]) {
        if (seen === 2) break
        applyPlanet(id, seed, { source: 'preset' })
        const h = hazeNow()
        const data = sharedTerrain(seed, currentTerrainSettings())
        const sampler = new HeightSampler(data)
        const v = data.layout.volcano
        if ([0, 1, 2, 3].some(i => { const s = spawnPointAt(sampler, i); return wrapDistance(s.x, s.z, v.x, v.z, data.size) > RIDGE.chord })) continue
        seen++
        const p = currentSkyParams()
        const atmo = updateAtmoState(createAtmoState(), p, RADIUS, skyAtmoHeight.value, skyAtmoDensity.value, 8)
        for (let i = 0; i < 4; i++) {
          const s = spawnPointAt(sampler, i)
          // The near way round the planet, not straight across the map.
          const dx = wrapDelta(v.x, s.x, data.size), dz = wrapDelta(v.z, s.z, data.size), d = Math.hypot(dx, dz) || 1
          const eye = new Vector3(v.x + dx, s.y + 3, v.z + dz)
          let rimH = 0, rimR = 0
          for (let r = 20; r < 400; r += 5) { const y = sampler.heightAt(v.x + dx / d * r, v.z + dz / d * r); if (y > rimH) { rimH = y; rimR = r } }
          const rim = new Vector3(v.x + dx / d * rimR, rimH, v.z + dz / d * rimR)
          const air = updateAerialLive(atmo, p, NOON, eye.y, true, aerialRayleigh.value, aerialMie.value, true, copy(aerialLive))
          const r = aerialPerspective(air, rim.y, eye.distanceTo(rim), 0, 1, 1, out)
          const least = Math.min(...r.through), withHaze = least * Math.exp(-hazeDepth(h, eye, rim))
          report.push(`${id} ${seed} pad ${i}: ${eye.distanceTo(rim).toFixed(0)} m, rim through the air ${(least * 100).toFixed(0)}%, with the haze ${(withHaze * 100).toFixed(0)}%`)
          // In the channel the air hides most: the rim keeps six tenths of its contrast through the
          // air alone (the shipped layers' own rule, fog.test.ts), and half with the height haze as well.
          // That is the rule at a pad's distance, never over 630 m. A base may stand further out (Desert 4821: 944 m), and
          // there the rim answers to the far ridge's rule above: hazed, but not a wall.
          const far = d > 650
          expect(least, `${id} seed ${seed} pad ${i} rim through the air`).toBeGreaterThan(far ? 0.35 : 0.6)
          expect(withHaze, `${id} seed ${seed} pad ${i} rim with the haze`).toBeGreaterThan(far ? 0.35 : 0.5)
        }
      }
      expect(seen, `${id} worlds with the volcano in reach`).toBe(2)
    }
    console.log(report.join('\n'))
  }, 120_000)

  it('holds nothing non-finite, whatever it is asked', () => {
    const out = createAerialResult()
    for (const id of [...AIRY, 'moon']) for (const altitude of [-40, 0, 0.5, 3, 408, 719, 721, 4000, NaN]) for (const sunY of [-1, -0.05, 0, 0.02, 0.3, 1]) {
      const air = airOf(id, altitude, sunY, altitude !== 3)
      for (const height of [-60, 0, 100, 900, 5000]) for (const chord of [0, 1e-6, 1, 950, 20000, Infinity, NaN]) for (const cos of [-1, 0, 0.26, 1]) {
        const r = aerialPerspective(air, height, chord, cos, 0.5, 0.7, out)
        for (const v of r.through) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1) }
        for (const v of r.light) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0) }
      }
    }
    // Night: the air scatters no sunlight, only the night sky's.
    const night = airOf('alpine', 3, -0.5)
    const dark = aerialPerspective(night, 100, 950, 0), day = aerialPerspective(airOf('alpine', 3), 100, 950, 0)
    expect(Math.max(...dark.light)).toBeLessThan(Math.max(...day.light) * 0.2)
  })
})
