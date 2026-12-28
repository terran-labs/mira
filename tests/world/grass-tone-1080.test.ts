/**
 * terrain.grassTone (#1080): the lake meadow's grass from its first green, at 0, to olive. `today` below is 0.
 *
 * Which plants change: the meadow clumps, the short sward and the bank sward. Everything else in the kit keeps its
 * own colour: seed heads, daisies and wildflowers, lupins, ferns, shrubs, cushions, waterline sedge, heath turf,
 * litter and stones. Which worlds: Alpine lake worlds of every revision, new and saved. No other world, and no
 * Alpine world from before the lake valley, whose meadow is another plant with its own paint.
 *
 * The bugs this catches: a slider that does nothing until the world is loaded again, a value of 0 that is not
 * exactly that first meadow, a saved lake world left in the old colour or fitted to another revision's greens, a meadow
 * whose dry and moist ground turn one flat colour, and a change that spills onto another plant or another world's
 * grass or soil.
 */
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { GroundCover, OLIVE_BLADE, grassTone, shadeTint } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

const SEED = 894493
const saved = params.snapshot('all')
afterEach(() => { params.applySnapshot(saved); snapSeaLevel() })

interface Planted {
  kind: string; spec: { forestFloor?: string }; activeCount: number
  activeSlots: Int32Array; slotTint: Float32Array; slotShape: Uint8Array
}
interface Look { clumps: number[][]; swards: number[][]; rest: number[][]; soil: number[] }

/** Every plant's tint, the three grasses apart from the rest, and the colour the soil under dense grass is darkened by. */
function look(cover: GroundCover): Look {
  const out: Look = { clumps: [], swards: [], rest: [], soil: shadeTint.value.toArray() }
  for (const l of (cover as unknown as { layers: Planted[] }).layers) {
    if (l.kind === 'motes') continue
    const sward = l.spec.forestFloor === 'sward' || l.spec.forestFloor === 'bankSward'
    for (const s of Array.from(l.activeSlots.slice(0, l.activeCount)).sort((a, b) => a - b)) {
      // Shape 1 of either sward is the heath and sedge turf.
      const into = l.kind === 'grass' ? out.clumps : sward && l.slotShape[s] === 0 ? out.swards : out.rest
      into.push(Array.from(l.slotTint.slice(s * 3, s * 3 + 3)))
    }
  }
  return out
}

/** The same meadow at each setting, changed while the world is open. */
function looks(tones: number[], level = 3, resolution?: number): Look[] {
  snapSeaLevel()
  const data = sharedTerrain(SEED, currentTerrainSettings(), resolution ? { resolution } : undefined), start = data.layout.spawns[0], camera = new PerspectiveCamera()
  camera.position.set(start.x, 20, start.z)
  const cover = new GroundCover(new Scene(), new HeightSampler(data), camera)
  try {
    cover.sliceMs = Infinity
    cover.setLevel(level, level * 2)
    return tones.map(tone => { params.set(grassTone.def.id, tone); cover.update(); cover.update(); return look(cover) })
  } finally { cover.dispose() }
}
const mean = (tints: number[][], c: number) => tints.reduce((sum, tint) => sum + tint[c], 0) / tints.length

it.each([[2, 'new'], [1, 'saved, revision 1'], [0, 'saved, before revisions']])('turns the grass of a lake world olive, and only the grass (revision %i, %s)', (revision) => {
  applyPlanet('alpine', SEED, { fresh: true, nameSeed: 1 })
  params.set('terrain.alpineRevision', revision)
  const [today, half, full, back] = looks([0, 0.5, 1, 0])
  for (const c of [0, 1, 2]) {
    // The average blade lands on the olive, and every blade gets there by the same factor, so none loses its own green.
    expect(Math.abs(mean([...full.clumps, ...full.swards], c) / OLIVE_BLADE[c] - 1)).toBeLessThan(0.1)
    const gain = full.clumps[0][c] / today.clumps[0][c]
    for (const kind of ['clumps', 'swards'] as const) {
      expect(today[kind].length).toBeGreaterThan(100)
      expect(full[kind].length).toBe(today[kind].length)
      expect(Math.max(...today[kind].map((tint, i) => Math.abs(full[kind][i][c] / tint[c] / gain - 1)))).toBeLessThan(1e-5)
      expect(Math.max(...today[kind].map((tint, i) => Math.abs(half[kind][i][c] / tint[c] / ((1 + gain) / 2) - 1)))).toBeLessThan(1e-5)
    }
  }
  expect(today.rest.length).toBeGreaterThan(100)
  expect(full.rest).toEqual(today.rest)
  // Worlds with the dark moss soil lose half of the darkening. The oldest never had it.
  today.soil.forEach((v, c) => expect(full.soil[c]).toBeCloseTo(revision ? (1 + v) / 2 : v, 9))
  expect(back).toEqual(today)
}, 60_000)

it.each([...RECIPE_IDS.filter(id => id !== 'alpine'), 'alpine before the lake valley', 'a lake world in the isles look'])('leaves %s alone', (world) => {
  applyPlanet(world.includes('lake') ? 'alpine' : world, SEED, { fresh: !world.startsWith('alpine'), nameSeed: 1 })
  if (world.startsWith('a lake')) params.set('terrain.look', 3)
  const [today, full] = looks([0, 1], 1, world.includes('lake') ? undefined : 129)
  expect(full).toEqual(today)
}, 60_000)
