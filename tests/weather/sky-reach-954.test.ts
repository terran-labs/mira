/**
 * The wider sky in the land's baked shade (issue 954, src/world/weather/skyReach.ts).
 *
 * What a player would see if these failed: open plains going dark, ridges darker than the gorges under them, a line
 * of light or dark across the world where the tile wraps, black ground from one broken height, a planet's far side
 * shading the near one, and land that changes though the setting is off.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { curveRadius } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import type { TerrainOutcropping } from '../../src/world/terrain/TerrainOutcroppings'
import { CONTACT_STRIDE, buildButtress } from '../../src/world/terrain/alpineCliffs/buttress'
import { bakeContactShade, bakeContacts } from '../../src/world/terrain/alpineCliffs/contact'
import { createGranite } from '../../src/world/terrain/alpineCliffs/granite'
import { buildKnob } from '../../src/world/terrain/alpineCliffs/meadow'
import { AO_LEAST, CAVITY_RADII, cachedCavity, cachedShade, shadeWithSky, unpackCavity } from '../../src/world/terrain/cavity'
import { ClipmapField, packClipmap } from '../../src/world/terrain/clipmapField'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SKY_NEAR_CELLS, finishWideSky, lightMap, lightMapFloor, lightMapOpen, mixShade, skyBend, skySteps, takeSkySettings, wideSky, wideSkyRound, withWideSkyAt } from '../../src/world/weather/skyReach'
import { sharedTerrain } from '../world/sharedTerrain'

const SIZE = 2048, CELL = 4, ROW = SIZE / CELL + 1
/** A wrapping world from a height function of the flat place. */
function world(height: (x: number, z: number) => number) {
  const heights = new Float32Array(ROW * ROW)
  for (let j = 0; j < ROW; j++) for (let i = 0; i < ROW; i++) heights[j * ROW + i] = height((i % (ROW - 1)) * CELL - SIZE / 2, (j % (ROW - 1)) * CELL - SIZE / 2)
  return { resolution: ROW, cell: CELL, heights }
}
/** Distance from `at` along one axis, the short way round the world. */
const away = (x: number, at: number) => { const d = Math.abs(x - at) % SIZE; return Math.min(d, SIZE - d) }
const bytes = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength)
const same = (a: Float32Array, b: Float32Array) => bytes(a).equals(bytes(b))
const least = (v: Float32Array) => v.reduce((a, b) => Math.min(a, b), Infinity)
/** A setting, taken as a new world or the settings veil takes it. */
const put = (id: string, v: number) => { params.set(id, v); takeSkySettings() }
/** The map on, with both sliders where the limits below were read: they hold wherever the defaults are tuned to. */
const on = () => { params.set(lightMapFloor.def.id, 0.35); params.set(lightMapOpen.def.id, 0); put(lightMap.def.id, 1) }
/** Runs a sliced job to its end and hands back its commit. */
const ready = (job: Generator<void, (() => void) | undefined>) => { let step = job.next(); while (!step.done) step = job.next(); return step.value }
/** The share of its sky the far land leaves a place, down to the 0.35 floor. */
const sky = (land: ReturnType<typeof world>, x: number, z: number) => { finishWideSky(land); return withWideSkyAt(1, land, x, z) }
afterEach(() => {
  for (const p of [lightMap, lightMapFloor, lightMapOpen, worldLavaAltitude]) params.set(p.def.id, p.def.default)
  takeSkySettings()
  applyPlanet('volcanic', 1, { source: 'preset' })
})

describe('the sky a place sees past the land beyond 48 m', () => {
  it('leaves level ground all of its sky', () => {
    on()
    const flat = world(() => 20)
    finishWideSky(flat)
    expect(least(wideSky(flat)!)).toBeCloseTo(1, 6)
  })

  it('takes sky from the floor of a wide gorge and leaves the ridge above it brighter', () => {
    on()
    // A floor 160 m wide between slopes 200 m high: its middle is out of the near bake's reach.
    const gorge = world(x => Math.min(200, Math.max(0, (away(x, 0) - 80) * 1.2)))
    const floor = sky(gorge, 0, 0), rim = sky(gorge, 300, 0)
    expect(floor).toBeLessThan(0.92)
    expect(rim).toBeGreaterThan(floor + 0.05)
  })

  it('gives a cliff its sky back as it rises, from its foot in a gorge to all of it above the rim', () => {
    on()
    const gorge = world(x => Math.min(200, Math.max(0, (away(x, 0) - 80) * 1.2)))
    const foot = sky(gorge, 0, 0), at = wideSkyRound(gorge, { min: { x: -30, y: 0, z: -30 }, max: { x: 30, y: 300, z: 30 } })
    expect(Math.abs(at(0, 0, 0) - foot)).toBeLessThan(0.05)
    for (let y = 10; y <= 300; y += 10) expect(at(0, y, 0)).toBeGreaterThanOrEqual(at(0, y - 10, 0))
    expect(at(0, 300, 0)).toBeCloseTo(1, 6)
    put(lightMap.def.id, 0)
    expect(wideSkyRound(gorge, { min: { x: -30, y: 0, z: -30 }, max: { x: 30, y: 300, z: 30 } })(0, 0, 0)).toBe(1)
  })

  it('is the same beside a hill in the middle of the tile and one across its edge', () => {
    on()
    const hill = (at: number) => world((x, z) => 180 * Math.exp(-(away(x, at) ** 2 + away(z, at) ** 2) / (2 * 60 ** 2)))
    const middle = hill(0), edge = hill(SIZE / 2)
    for (const [dx, dz] of [[100, 0], [-100, 0], [0, 130], [90, -90], [-160, 40]]) {
      const wrapped = (v: number) => ((v + SIZE * 1.5) % SIZE) - SIZE / 2
      expect(sky(edge, wrapped(SIZE / 2 + dx), wrapped(SIZE / 2 + dz))).toBeCloseTo(sky(middle, dx, dz), 2)
    }
  })

  it('never gives a broken number, whatever the heights hold', () => {
    on()
    const broken = world((x, z) => (x === 0 && z === 0 ? NaN : x === 40 ? Infinity : 30 * Math.sin(x / 90)))
    finishWideSky(broken)
    const share = wideSky(broken)!
    expect(share.every(v => v >= 0 && v <= 1 + 1e-6)).toBe(true)
    expect(sky(broken, NaN, 0)).toBe(1)
  })

  it('lets the planet hide its own far side, by the radius it is drawn at', () => {
    for (const [size, curve] of [[2048, 0.75], [4096, 1], [1024, 0.3]]) expect(skyBend(size, curve)).toBeCloseTo(1 / (2 * curveRadius(size, curve)), 12)
    expect(skyBend(2048, 0)).toBe(0)
  })

  it('gives the same answer in slices, with another land worked out between them', () => {
    on()
    const land = (x: number, z: number) => 80 * Math.sin(x / 130) * Math.cos(z / 170)
    const whole = world(land), sliced = world(land)
    let slices = 0
    for (const _ of skySteps(sliced)) if (++slices === 3) finishWideSky(whole)
    expect(slices).toBeGreaterThan(3)
    expect(wideSky(sliced)).toEqual(wideSky(whole))
    // The same land finished by somebody who could not wait, in the middle of a direction: none of its sky counts twice.
    const hurried = world(land)
    slices = 0
    for (const _ of skySteps(hurried)) if (++slices === 6) finishWideSky(hurried)
    expect(wideSky(hurried)).toEqual(wideSky(whole))
  })

  it('can leave ordinary ground its light and still darken a gorge', () => {
    on()
    // Rolling land everywhere, so that ordinary ground sees less than the whole sky, and one deep gorge.
    const land = world((x, z) => 400 + 60 * Math.sin(x / 65) * Math.cos(z / 65) - 260 * Math.exp(-((away(x, 500) / 110) ** 2)))
    const places = Array.from({ length: 400 }, (_, i) => [(i % 20) * 100 - 1000, Math.floor(i / 20) * 100 - 1000])
    const middling = () => places.map(([x, z]) => sky(land, x, z)).sort((a, b) => a - b)[200]
    const before = middling(), deep = sky(land, 500, 0)
    put(lightMapOpen.def.id, 1)
    expect(before).toBeLessThan(0.97)
    expect(middling()).toBeGreaterThan(0.97)
    expect(sky(land, 500, 0)).toBeLessThan(0.9)
    expect(sky(land, 500, 0)).toBeGreaterThanOrEqual(deep)
  })
})

describe('in the shade the ground reads', () => {
  const valley = () => world(x => Math.min(220, Math.max(0, (away(x, 0) - 70) * 1.3)))

  it('is the shipped shade itself with the setting off, or before the sky is worked out', () => {
    const land = valley()
    finishWideSky(land)
    expect(cachedShade(land)).toBe(cachedCavity(land))
    on()
    const fresh = valley()
    expect(cachedShade(fresh)).toBe(cachedCavity(fresh))
    expect(cachedShade(fresh, true)).not.toBe(cachedCavity(fresh))
  })

  it('stays as it is while a slider moves, and changes all at once when the settings are taken', () => {
    on()
    const land = valley(), drawn = cachedShade(land, true), pit = shadeWithSky(0.8, land, 0, 0)
    params.set(lightMapFloor.def.id, 0.8)
    params.set(worldLavaAltitude.def.id, 40)
    params.set(lightMap.def.id, 0)
    expect(cachedShade(land, true)).toBe(drawn)
    expect(shadeWithSky(0.8, land, 0, 0)).toBe(pit)
    takeSkySettings()
    expect(cachedShade(land, true)).toBe(cachedCavity(land))
    expect(shadeWithSky(0.8, land, 0, 0)).toBe(0.8)
  })

  it('only ever darkens, never past the darkest hollow, and leaves the crevices alone, wherever the floor is set', () => {
    on()
    const land = valley(), before = cachedCavity(land)
    for (const floor of [0.35, 0.6, 0.9]) {
      put(lightMapFloor.def.id, floor)
      const after = cachedShade(land, true)
      expect(after.cavity).toBe(before.cavity)
      expect(after.ao.every((v, i) => v <= before.ao[i] && v >= AO_LEAST - 1e-6)).toBe(true)
    }
    put(lightMapFloor.def.id, 0.35)
    const middle = (before.n / 2) * before.n + before.n / 2
    expect(cachedShade(land).ao[middle]).toBeLessThan(before.ao[middle] - 0.1)
  })

  it('leaves a gully its own shade where the far sky is open, wherever the floor is set', () => {
    for (const near of [0.35, 0.4, 0.73, 1]) for (const floor of [0.35, 0.6, 0.9]) expect(mixShade(near, 1, floor)).toBe(near)
  })

  it('begins where the near bake ends, so no land counts twice or not at all', () => {
    expect(SKY_NEAR_CELLS).toBe(Math.max(...CAVITY_RADII.map(([cells]) => cells)))
  })

  it('follows the sea when it rises over a gorge floor', () => {
    on()
    const land = valley(), dry = cachedShade(land, true).ao, middle = (ROW - 1) / 2 * (ROW - 1) + (ROW - 1) / 2
    put(worldLavaAltitude.def.id, 60)
    expect(cachedShade(land, true).ao[middle]).toBeGreaterThan(dry[middle] + 0.05)
  })

  it('reaches the drawn land and its cliffs on a switch, moves nothing else, and leaves no trace switched back', () => {
    applyPlanet('alpine', 4, { source: 'preset' })
    const data = sharedTerrain(4, currentTerrainSettings()), shipped = packClipmap(data, true), field = new ClipmapField()
    field.update(data)
    field.setCavity(true)
    const drawn = () => field.atlas.image.data as Float32Array
    expect(same(drawn(), shipped)).toBe(true)

    const sampler = new HeightSampler(data), shell = buildButtress(0), knob = buildKnob(0), table = new Float32Array(CONTACT_STRIDE * 4 * 2)
    const wall = [{ x: 92, y: 310, z: -345, yaw: 0.63, pitch: 0, roll: 0, sx: 41, sy: 72, sz: 17, radius: 45, archetype: 0, solid: true, footMinY: 270, footMaxY: 350, topY: 382, skirtBottomY: 256 }] as TerrainOutcropping[]
    // A meadow knob on the same land (#1033): a shell of its own, so its foot stands on other ground than a wall's would.
    const cliff: TerrainOutcropping[] = [...wall, { ...wall[0], variant: 1 }]
    bakeContacts(sampler, cliff, shell, table, knob)

    on()
    const commit = ready(field.relight(data))
    expect(same(drawn(), shipped)).toBe(true)
    commit!()
    expect(same(drawn(), packClipmap(data, true))).toBe(true)
    let darker = 0
    for (let i = 0; i < shipped.length; i += 4) {
      // Heights, road distance, normals and flags: the same bits. In the shared channel, the same lava mask and crevice.
      if (!Object.is(drawn()[i], shipped[i]) || !Object.is(drawn()[i + 2], shipped[i + 2]) || !Object.is(drawn()[i + 3], shipped[i + 3])) throw new Error(`cell ${i / 4} moved`)
      const now = unpackCavity(drawn()[i + 1]), was = unpackCavity(shipped[i + 1])
      if (now.cavity !== was.cavity || Math.abs(now.volcanic - was.volcanic) > 2e-4) throw new Error(`cell ${i / 4}: the lava mask or the crevice moved`)
      if (now.ao < was.ao - 0.05) darker++
    }
    expect(darker).toBeGreaterThan(0)

    // The feet of the cliff and the knob take the very shade they would have been built with.
    ready(bakeContactShade(sampler, cliff, shell, table, knob))!()
    const built = new Float32Array(table.length)
    bakeContacts(sampler, cliff, shell, built, knob)
    expect(table).toEqual(built)

    // Carried up its face, the wider sky rides above that same shade in whole twos. A wrong one is a cliff that glows.
    const foot = table.slice()
    ready(bakeContactShade(sampler, cliff, shell, table, knob, true))!()
    let shared = 0, wrong = 0
    for (let k = 3; k < table.length; k += 4) {
      const gone = Math.floor(table[k] / 2)
      if (gone > 0) shared++
      if (gone < 0 || !(Math.abs(table[k] - 2 * gone - foot[k]) < 3e-4)) wrong++
    }
    expect(shared).toBeGreaterThan(0)
    expect(wrong).toBe(0)

    put(lightMap.def.id, 0)
    // Switched off, the shares are gone before the shader that reads them is: both shaders then draw the shipped cliff.
    const plain = new Float32Array(table.length)
    bakeContacts(sampler, cliff, shell, plain, knob)
    ready(bakeContactShade(sampler, cliff, shell, table, knob, true))!()
    expect(table).toEqual(plain)
    const granite = createGranite(false), ownShader = granite.material.aoNode
    granite.carrySky!(true)
    expect(granite.material.aoNode).not.toBe(ownShader)
    granite.carrySky!(false)
    expect(granite.material.aoNode).toBe(ownShader)
    granite.material.dispose()

    // Dropped half way, as a second switch does, it has changed nothing and the next one still lands.
    field.relight(data).next()
    ready(field.relight(data))!()
    expect(same(drawn(), shipped)).toBe(true)
    field.atlas.dispose(); shell.dispose(); knob.dispose()
  }, 60_000)
})
