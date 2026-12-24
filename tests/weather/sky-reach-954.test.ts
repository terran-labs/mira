/**
 * The wider sky in the land's baked shade (issue 954, src/world/weather/skyReach.ts).
 *
 * What a player would see if these failed: open plains going dark, ridges darker than the gorges under them, a line
 * of light or dark across the world where the tile wraps, black ground from one broken height, a planet's far side
 * shading the near one, and land that changes though the setting is off.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { curveRadius } from '../../src/world/curve'
import { finishWideSky, lightMap, lightMapFloor, lightMapOpen, skyBend, warmWideSky, wideSky, withWideSkyAt } from '../../src/world/weather/skyReach'

const SIZE = 2048, CELL = 4, ROW = SIZE / CELL + 1
/** A wrapping world from a height function of the flat place. */
function world(height: (x: number, z: number) => number) {
  const heights = new Float32Array(ROW * ROW)
  for (let j = 0; j < ROW; j++) for (let i = 0; i < ROW; i++) heights[j * ROW + i] = height((i % (ROW - 1)) * CELL - SIZE / 2, (j % (ROW - 1)) * CELL - SIZE / 2)
  return { resolution: ROW, cell: CELL, heights }
}
/** Distance from `at` along one axis, the short way round the world. */
const away = (x: number, at: number) => { const d = Math.abs(x - at) % SIZE; return Math.min(d, SIZE - d) }
const least = (v: Float32Array) => v.reduce((a, b) => Math.min(a, b), Infinity)
const on = () => params.set(lightMap.def.id, 1)
/** The share of its sky the far land leaves a place, down to the 0.35 floor. */
const sky = (land: ReturnType<typeof world>, x: number, z: number) => withWideSkyAt(1, land, x, z, 0)
afterEach(() => { for (const p of [lightMap, lightMapFloor, lightMapOpen]) params.set(p.def.id, p.def.default) })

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

  it('gives the same answer in slices under the entry cover', async () => {
    on()
    const land = (x: number, z: number) => 80 * Math.sin(x / 130) * Math.cos(z / 170)
    const whole = world(land), sliced = world(land)
    finishWideSky(whole)
    let frames = 0
    await warmWideSky(sliced, async () => { frames++ }, () => true, 0)
    expect(frames).toBeGreaterThan(1)
    expect(wideSky(sliced)).toEqual(wideSky(whole))
  })

  it('can leave ordinary ground its light and still darken a gorge', () => {
    on()
    // Rolling land everywhere, so that ordinary ground sees less than the whole sky, and one deep gorge.
    const land = world((x, z) => 400 + 60 * Math.sin(x / 65) * Math.cos(z / 65) - 260 * Math.exp(-((away(x, 500) / 110) ** 2)))
    const places = Array.from({ length: 400 }, (_, i) => [(i % 20) * 100 - 1000, Math.floor(i / 20) * 100 - 1000])
    const middling = () => places.map(([x, z]) => sky(land, x, z)).sort((a, b) => a - b)[200]
    const before = middling(), deep = sky(land, 500, 0)
    params.set(lightMapOpen.def.id, 1)
    expect(before).toBeLessThan(0.97)
    expect(middling()).toBeGreaterThan(0.97)
    expect(sky(land, 500, 0)).toBeLessThan(0.9)
    expect(sky(land, 500, 0)).toBeGreaterThanOrEqual(deep)
  })
})
