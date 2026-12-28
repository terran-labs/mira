/**
 * terrain.grassTone (#1080): how much of its own colour today's Alpine grass keeps.
 *
 * The bugs this catches: a slider that does nothing until the world is loaded again, a value of 1 that is not
 * exactly today's meadow, and a change that spills onto ferns, heath or another world's grass.
 */
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { GroundCover, grassTone } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

const saved = params.snapshot('all')
afterEach(() => { params.applySnapshot(saved); snapSeaLevel() })

interface Planted { kind: string; spec: { forestFloor?: string }; activeCount: number; activeSlots: Int32Array; slotTint: Float32Array }

/** Every plant's tint by layer: the meadow, the two swards, and everything else. */
function tints(cover: GroundCover): { grass: number[][]; swards: number[][]; rest: number[][] } {
  const out = { grass: [] as number[][], swards: [] as number[][], rest: [] as number[][] }
  for (const l of (cover as unknown as { layers: Planted[] }).layers) {
    if (l.kind === 'motes') continue
    const floor = l.spec.forestFloor, into = l.kind === 'grass' ? out.grass : floor === 'sward' || floor === 'bankSward' ? out.swards : out.rest
    for (const s of Array.from(l.activeSlots.slice(0, l.activeCount)).sort((a, b) => a - b)) into.push(Array.from(l.slotTint.slice(s * 3, s * 3 + 3)))
  }
  return out
}

function meadow(world: string, seed: number): { cover: GroundCover; planted: (tone: number) => ReturnType<typeof tints> } {
  applyPlanet(world, seed, { fresh: true, nameSeed: 1 })
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), start = data.layout.spawns[0], camera = new PerspectiveCamera()
  camera.position.set(start.x, 20, start.z)
  const cover = new GroundCover(new Scene(), new HeightSampler(data), camera)
  cover.sliceMs = Infinity
  cover.setLevel(3, 6)
  return { cover, planted: tone => { params.set(grassTone.def.id, tone); cover.update(); cover.update(); return tints(cover) } }
}
const neutral = ([r, g, b]: number[]) => Math.abs(r - g) < 1e-6 && Math.abs(g - b) < 1e-6

it('gives Alpine grass its own colour back while the world is open, and nothing else', () => {
  expect(grassTone.def.default).toBe(1)
  const { cover, planted } = meadow('alpine', 894493)
  try {
    const today = planted(1), half = planted(1.5), own = planted(2), back = planted(1)
    expect(today.grass.length).toBeGreaterThan(100)
    expect(today.swards.length).toBeGreaterThan(100)
    expect(today.grass.some(neutral)).toBe(false)
    expect(own.grass.length).toBe(today.grass.length)
    expect(own.grass.every(neutral)).toBe(true)
    expect(own.swards.filter(neutral).length).toBeGreaterThan(100)
    for (let i = 0; i < today.grass.length; i++) for (let c = 0; c < 3; c++) {
      expect(half.grass[i][c]).toBeCloseTo((today.grass[i][c] + own.grass[i][c]) / 2, 5)
      expect(own.grass[i][c]).toBeGreaterThan(today.grass[i][c])
    }
    expect(own.rest).toEqual(today.rest)
    expect(back).toEqual(today)
  } finally { cover.dispose() }
}, 60_000)

it('leaves the grass of other worlds alone', () => {
  const { cover, planted } = meadow('swamp', 894493)
  try {
    const today = planted(1)
    expect(today.grass.length).toBeGreaterThan(0)
    expect(planted(2)).toEqual(today)
  } finally { cover.dispose() }
}, 60_000)
