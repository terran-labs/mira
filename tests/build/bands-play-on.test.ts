/**
 * What a brush stroke leaves of the Mire's gecko bands (#542, #1388).
 *
 * The bug this catches: a band's bank was searched for on the ground as it stands, so a hollow dug anywhere sent every
 * band and climber to another place, and built their skins and moss again in view; or a band played on inside a tower.
 */
import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { wrapCoord, wrapDistance } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain, type GenerateOptions, type TerrainData } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { createGrove } from '../../src/world/terrain/mireFlora/grove'
import { makesRoom } from '../../src/world/terrain/madeGround'
import { MireFlora } from '../../src/world/terrain/mireFlora/MireFlora'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { openGround } from './homeGround'
import { SCULPT, type SculptKind } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'

type Spot = { x: number; z: number }
type Geckos = NonNullable<ReturnType<typeof createGrove>>['geckos']
const at = (p: Spot) => `${p.x.toFixed(2)},${p.z.toFixed(2)}`

function marsh() {
  applyPlanet('swamp', 1, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const settings = currentTerrainSettings(), plain = generateTerrain(1, settings), sea = worldLavaAltitude.value
  openGround(plain)
  return {
    plain,
    water: (x: number, z: number, of: TerrainData) => lavaSurfaceAt(of.lava, wrapCoord(x, of.size), wrapCoord(z, of.size), sea),
    shaped(t: SculptKind, place: Spot, r: number, a: number) {
      return this.made({ sculpt: [{ t, x: wrapCoord(place.x, plain.size), z: wrapCoord(place.z, plain.size), r, a }] })
    },
    made(work: GenerateOptions) {
      const data = generateTerrain(1, settings, work)
      openGround(data)
      data.made = plain
      return data
    },
  }
}

/** Everybody, where they belong, and whether they are there. */
const cast = (band: Geckos) => ({
  bands: band.stages.map(s => ({ at: at(s.site), kind: s.site.kind, here: !s.site.gone, fans: s.fans.map(f => [f.id, at(f)]) })),
  climbers: band.climbs.map(c => ({ at: at(c.host?.laid ?? c.perch.start), phase: c.phase, here: !c.resident.gone })),
})
const marked = () => { const out: string[] = []; forEachWildlifeMark(m => { if (m.kind === 'gecko') out.push(at(m)) }); return out }

it('keeps every band and climber a stroke does not touch, and takes a dug up band away whole until it is undone', async () => {
  const swamp = marsh(), { plain, water } = swamp, { size } = plain, scene = new T.Scene(), ground = new HeightSampler(plain)
  const flora = new MireFlora(scene, ground, new T.PerspectiveCamera(), () => true, () => [], water, () => 1)
  const reshape = (data: TerrainData) => { ground.data = data; flora.reseat() }
  try {
    flora.prepareCoveredDraw()
    await flora.warmCpuDuringBatch(async () => {})
    const band = flora.geckos!, first = cast(band)
    const reef = band.sites.find(s => s.kind === 'reef')!, stage = band.stages.find(s => s.site === reef)!
    expect(first.bands.length).toBeGreaterThan(1)
    expect(marked()).toEqual(band.sites.map(at))
    const skins = () => { const out = new Set<unknown>(); scene.traverse(m => { if (m instanceof T.Mesh) out.add(m.material) }); return out }
    const worn = skins()

    // A hill, as far from every band as this world allows.
    const spots = Array.from({ length: 200 }, (_, i) => ({ x: size * (i / 200 - .5), z: size * (((i * 73) % 200) / 200 - .5) }))
    const room = (p: Spot) => Math.min(...band.sites.map(s => wrapDistance(s.x, s.z, p.x, p.z, size)))
    const hill = spots.reduce((a, b) => (room(b) > room(a) ? b : a)), hills = swamp.shaped(SCULPT.raise, hill, 24, 6)
    expect(room(hill)).toBeGreaterThan(60)
    reshape(hills)
    expect(flora.geckos).toBe(band)
    const after = cast(band)
    expect(after.bands).toEqual(first.bands)
    for (const [i, c] of after.climbers.entries()) {
      const { host, perch } = band.climbs[i], root = host?.laid ?? perch.start
      if (wrapDistance(root.x, root.z, hill.x, hill.z, size) > 40) expect(c).toEqual(first.climbers[i])
    }
    for (const skin of skins()) expect(worn.has(skin)).toBe(true)

    // Dug up: nobody plays, dances, listens or can be met there, on the map or in a car's way.
    reshape(swamp.shaped(SCULPT.carve, reef, 8, 3))
    expect(cast(band).bands.map(b => b.here)).toEqual(first.bands.map(b => b.at !== at(reef)))
    expect(marked()).toEqual(first.bands.map(b => b.at).filter(p => p !== at(reef)))
    const seats = new Set([...stage.players, ...stage.fans].map(p => at(p.resident.root.position)))
    forEachWildlife((x, _y, z, _r, _buffer, id) => { if (id === 'mire-gecko') expect(seats.has(at({ x, z }))).toBe(false) })
    expect((band.concert as unknown as { nearest(eye: object): unknown }).nearest(reef)).not.toBe(reef)
    band.update(.016, reef, true)
    expect(stage.pads.visible).toBe(false)

    // Somebody who joins now finds the same animals in the same places.
    const joined = createGrove(new T.Scene(), new HeightSampler(ground.data), water, [])!
    expect(cast(joined.geckos).climbers).toEqual(cast(band).climbers)
    expect(cast(joined.geckos).bands).toEqual(cast(band).bands)
    joined.dispose()

    // A tower at the edge of the bank sends that band off, and nobody else.
    const piece = { x: reef.x + 9, z: reef.z, x2: reef.x + 9, z2: reef.z, r: 5 }
    expect(makesRoom(plain, piece)).toBe(true)
    reshape(swamp.made({ scatterKeepOut: [piece] }))
    expect(cast(band).bands.map(b => b.here)).toEqual(first.bands.map(b => b.at !== at(reef)))

    reshape(plain)
    expect(cast(band)).toEqual(first)
    expect(marked()).toEqual(band.sites.map(at))
    band.update(.016, reef, true)
    expect(stage.pads.visible).toBe(true)
  } finally { flora.dispose() }
  expect(scene.children).toHaveLength(0)
}, 60_000)
