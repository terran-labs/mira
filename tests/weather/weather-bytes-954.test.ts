/**
 * The weather and fog maps with every setting of #954 off, to the byte, as they were before it (335246f37).
 * This holds only that the preview settings leave today's sky alone, for the merge that brings them in.
 * DELETE THIS FILE in the first commit that changes a weather default or the weather formula on purpose: from
 * then on these digests pin tuning, and printing new ones would hold nothing a player could see.
 */
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { createFogCloudBridge } from '../../src/world/weather/fogBridge'
import { buildFogMap } from '../../src/world/weather/fogMap'
import { buildWeatherMap, createWeatherMap } from '../../src/world/weather/weatherMap'

const SIZE = 4000, TAU = Math.PI * 2
const heightAt = (x: number, z: number) => 40 + 110 * Math.sin(x * TAU / SIZE * 2) * Math.cos(z * TAU / SIZE * 3) + 380 * Math.exp(-((x - 600) ** 2 + (z + 300) ** 2) / (500 * 500))
const land = { size: SIZE, heightAt, liquidAt: (x: number, z: number) => heightAt(x, z) < 0 ? 'water' : null }
const digest = (parts: ArrayBufferView[]) => {
  const h = createHash('sha256')
  for (const p of parts) h.update(new Uint8Array(p.buffer, p.byteOffset, p.byteLength))
  return h.digest('hex').slice(0, 24)
}

const WEATHER = [
  'f4ce8f5fca9c10c9d9e51b21', '9f45d29228ec231a8c1745a0', 'f0cb20c848f04cfed4be8585', 'd7fe339b97cbbc54e7b8d23a', '1de2e1fb7f0a6df5177c40da',
  '2a71efd8664f40bf30c4023b', 'cf367d2bbec0961beabe340d', 'ea0907a8420f700ddbe04e3e', '1b347d8ad87fd0df08627908', 'c3c4d4f7167154c91b2e2ff2',
]

it('leaves every world\'s cloud map as it was', () => {
  WEATHER.forEach((was, look) => {
    const parts: ArrayBufferView[] = []
    for (const seed of [1, 4242]) for (const cells of [128, 256]) for (const synoptic of [false, true]) parts.push(buildWeatherMap(land, seed, look, 0, cells, undefined, synoptic, 1).data)
    expect(digest(parts), `look ${look}`).toBe(was)
  })
})

it('leaves the fog map, and the two coupled at run time, as they were', () => {
  expect(digest([1, 4242].map(seed => buildFogMap(land, 0, seed, 128).data))).toBe('ca7c989719803f283ed4d018')
  const map = createWeatherMap({ size: SIZE, heightAt, onRegenerate: () => () => {} }), fog = { map: buildFogMap(land, 0, 7, 128), refreshMap() {} }
  createFogCloudBridge(fog, map).update()
  expect(digest([map.map.data, fog.map.data])).toBe('a271adfd2cf1584d91c2f8d8')
  map.dispose()
})
