/**
 * A brush stroke is on the drawn ground in the frame it is made, and the ground that follows half a second later lies
 * where the drawing was (#1822). Before, nothing moved until the hand had rested and the whole world was made again.
 */
import { describe, expect, it } from 'vitest'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { ClipmapField, SMOOTH_FLAG, packClipmap } from '../../src/world/terrain/clipmapField'
import type { TerrainData } from '../../src/world/terrain/generate'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { StrokeSketch, strokesBetween } from '../../src/world/terrain/strokeSketch'
import { sharedTerrain } from '../world/sharedTerrain'
import { shapeOpenGround } from './homeGround'

const worlds = { alpine: 373048, ice: 526290, volcanic: 982014 }

describe.each(Object.entries(worlds))('strokes on %s', (id, seed) => {
  const base = sharedTerrain(seed, settingsForRecipe(PLANETS.find(p => p.id === id)!))
  const made = (sculpt: readonly SculptStamp[]): TerrainData => shapeOpenGround(base, sculpt.length ? { sculpt } : undefined)
  const plain = made([]), pad = plain.layout.spawns[0], half = plain.size / 2
  const strokes: SculptStamp[] = [
    { t: SCULPT.raise, x: 210, z: -340, r: 60, a: 14 },
    { t: SCULPT.raise, x: 240, z: -330, r: 60, a: 14 },
    { t: SCULPT.carve, x: 190, z: -310, r: 40, a: 9 },
    { t: SCULPT.level, x: 300, z: -340, r: 48, a: plain.heights[0] + 6 },
    { t: SCULPT.smooth, x: 230, z: -320, r: 50, a: .8 },
    // Over the corner of the tile, where the world goes round; and where everybody arrives, which holds its ground.
    { t: SCULPT.raise, x: half - 5, z: half - 9, r: 44, a: 12 },
    { t: SCULPT.raise, x: pad.x + 30, z: pad.z, r: 50, a: 12 },
  ]
  /** The greatest difference in height, away from the water's edge, whose own rule waits for the ground (sculpt.ts keepNatural). */
  const apart = (a: Float32Array, b: Float32Array): number => {
    const { resolution: n, cell, lava } = plain, lakes = [...(lava.lake ? [lava.lake] : []), ...lava.pools]
    let most = 0
    for (let i = 0; i < a.length; i++) {
      const x = (i % n) * cell - half, z = Math.floor(i / n) * cell - half
      if (Math.abs(a[i] - b[i]) > most && !lakes.some(l => Math.hypot(l.x - x, l.z - z) < l.radius + 16)) most = Math.abs(a[i] - b[i])
    }
    return most
  }

  it('are drawn where the ground made with them will lie', () => {
    const sketch = new StrokeSketch(plain), after = made(strokes)
    // One at a time, as a hand makes them.
    strokes.forEach((_, i) => sketch.draw(strokes.slice(0, i + 1)))
    expect(apart(plain.heights, after.heights), 'what the strokes move').toBeGreaterThan(5)
    expect(apart(sketch.heights, after.heights), 'metres between the drawing and the ground').toBeLessThan(0.01)
  })

  it('leave the screen at once when they are taken back', () => {
    const sketch = new StrokeSketch(plain)
    sketch.draw(strokes)
    sketch.draw(strokes.slice(0, 2))
    expect(apart(sketch.heights, made(strokes.slice(0, 2)).heights)).toBeLessThan(0.01)
    // Also when the ground has been made with them already.
    const standing = new StrokeSketch(made(strokes.slice(0, 3)))
    standing.draw(strokesBetween(strokes.slice(0, 3), strokes.slice(0, 1)))
    expect(apart(standing.heights, made(strokes.slice(0, 1)).heights)).toBeLessThan(0.01)
    expect(strokesBetween(strokes.slice(0, 5), strokes.slice(0, 3)), 'a smoothed place is not guessed at').toEqual([])
  })

  it('grow under a held brush to what the stroke will be', () => {
    const sketch = new StrokeSketch(plain), held = strokes[2]
    sketch.draw(strokes.slice(0, 2))
    for (let a = 0.5; a <= held.a; a += 0.5) sketch.draw([...strokes.slice(0, 2), { ...held, a }])
    expect(apart(sketch.heights, made(strokes.slice(0, 3)).heights)).toBeLessThan(0.01)
  })

  it('reach the drawn ground lit as the ground will be, in parts of it only', () => {
    const field = new ClipmapField(), atlas = () => field.atlas.image.data as Float32Array
    field.update(plain)
    const screen = atlas().slice(), version = field.atlas.version, n = plain.resolution - 1
    let sent = 0
    field.copyPart = (from, _, part, at) => {
      const { data, width } = from.image as { data: Float32Array; width: number }
      for (let z = part.min.y; z < part.max.y; z++) for (let x = part.min.x; x < part.max.x; x++, sent++) {
        const to = (at.y + z - part.min.y) * n + at.x + x - part.min.x
        for (let c = 0; c < 4; c++) screen[4 * to + c] = data[4 * (z * width + x) + c]
      }
    }
    strokes.forEach((_, i) => field.sketch(strokes.slice(0, i + 1)))
    expect(screen.every((v, i) => v === atlas()[i]), 'the screen has all of it').toBe(true)
    expect(field.atlas.version, 'the whole atlas was not sent').toBe(version)
    expect(sent).toBeLessThan(n * n / 4)
    const whole = packClipmap({ ...plain, heights: (field.sketched!.data as TerrainData).heights })
    let wrong = 0
    for (let k = 0; k < whole.length; k += 4) if (atlas()[k] !== whole[k] || atlas()[k + 3] % SMOOTH_FLAG !== whole[k + 3] % SMOOTH_FLAG) wrong++
    expect(wrong, 'samples with another height or normal than the same ground packed whole').toBe(0)
    field.dispose()
  })

  it('stay on the screen when the ground for the earlier ones arrives in the middle of a drag', () => {
    const field = new ClipmapField(), first = made(strokes.slice(0, 1))
    const had = new Map([[plain, []], [first, strokes.slice(0, 1)]] as [TerrainData, SculptStamp[]][])
    let now = strokes.slice(0, 1)
    field.strokesAhead = data => strokesBetween(had.get(data)!, now)
    field.update(plain)
    field.drawStrokes()
    now = strokes.slice(0, 2)
    field.drawStrokes()
    const drawn = (field.sketched!.data as TerrainData).heights.slice()
    field.update(first)
    expect(apart((field.sketched!.data as TerrainData).heights, drawn)).toBeLessThan(0.01)
    had.set(plain, now)
    field.update(plain)
    expect(field.sketched, 'nothing ahead of a ground that has them all').toBeNull()
    field.dispose()
  })
})
