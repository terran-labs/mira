import { beforeAll, expect, it, vi } from 'vitest'
import { SKY_ATLAS_COLS, SKY_ATLAS_W, SKY_TILE_H, SKY_TILE_W, SkyPlanetAtlas, buildSkyPlanetTile } from '../../src/world/sky/skyPlanetAtlas'

/** The game's own terrain worker, answering in this thread through the copy a real one would make. */
const scope = { onmessage: null as ((event: { data: unknown }) => void) | null, reply: undefined as unknown, postMessage(reply: unknown, transfer?: Transferable[]) { scope.reply = structuredClone(reply, { transfer }) } }
beforeAll(async () => {
  vi.stubGlobal('self', scope)
  try { await import('../../src/world/terrain/terrainWorker') } finally { vi.unstubAllGlobals() }
})

class Desk extends EventTarget {
  readonly asked: { key: string; id: string }[] = []
  postMessage(message: unknown): void { this.asked.push(message as { key: string; id: string }) }
  say(data: unknown): void { this.dispatchEvent(new MessageEvent('message', { data })) }
  work(): void { const job = this.asked.shift(); scope.onmessage?.({ data: job }); this.say(scope.reply) }
}
const tileAt = (atlas: SkyPlanetAtlas, slot: number) => {
  const out: number[] = [], x = (slot % SKY_ATLAS_COLS) * SKY_TILE_W, y = Math.floor(slot / SKY_ATLAS_COLS) * SKY_TILE_H
  for (let row = 0; row < SKY_TILE_H; row++) out.push(...atlas.data.subarray(((y + row) * SKY_ATLAS_W + x) * 4, ((y + row) * SKY_ATLAS_W + x + SKY_TILE_W) * 4))
  return Uint8Array.from(out)
}
const none = () => ({ remaining: 0 })

// The maps already made are kept for the session, so each row has planets of its own.
it('the worker paints a planet of the sky exactly as the frame would, and no other planet stands in for it meanwhile', () => {
  const desk = new Desk(), atlas = new SkyPlanetAtlas()
  atlas.worker = () => desk
  for (const [slot, id] of ['volcanic', 'ice'].entries()) {
    expect(atlas.syncSlot(slot, id, true, none())).toBe(-1)
    desk.work()
    expect(atlas.syncSlot(slot, id, true, none())).toBe(slot)
    expect(tileAt(atlas, slot)).toEqual(buildSkyPlanetTile(id))
  }
  expect(atlas.syncSlot(0, 'desert', true, none())).toBe(-1)
  atlas.dispose()
})

it('a planet has its map without the worker when that breaks', () => {
  const desk = new Desk(), atlas = new SkyPlanetAtlas()
  atlas.worker = () => desk
  expect(atlas.syncSlot(0, 'moon', true, { remaining: 1 })).toBe(-1)
  desk.dispatchEvent(new Event('error'))
  expect(atlas.syncSlot(0, 'moon', true, { remaining: 1 })).toBe(0)
  expect(tileAt(atlas, 0)).toEqual(buildSkyPlanetTile('moon'))
  atlas.dispose()
})

it('the next world has every planet of its sky in its first frame', () => {
  const desk = new Desk(), atlas = new SkyPlanetAtlas(), sky = (ids: string[]) => ids.map((id, slot) => atlas.syncSlot(slot, id, true, none()))
  atlas.worker = () => desk
  for (let frame = 0; frame < 40; frame++) {
    sky(['moon', 'desert', 'swamp'])
    atlas.paintAhead()
    // One at a time: a ground asked for meanwhile waits behind one map, not behind them all.
    expect(desk.asked.length).toBeLessThan(2)
    const job = frame % 2 ? desk.asked.shift() : undefined
    if (job) desk.say({ key: job.key, data: new Uint8ClampedArray(SKY_TILE_W * SKY_TILE_H * 4) })
  }
  expect(sky(['desert', 'swamp', 'archipelago', 'alpine', 'ares'])).toEqual([0, 1, 2, 3, 4])
  atlas.dispose()
})
