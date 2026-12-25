import { Scene } from 'three/webgpu'
import { beforeAll, expect, it, vi } from 'vitest'
import { Game } from '../../src/core/Game'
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

const covered: [string, string[], number][] = [['is slow', ['badlands', 'desert', 'archipelago'], 250], ['never answers', ['swamp', 'obsidian'], 0]]
for (const [how, ids, answers] of covered) {
  it(`the cover of an entry lifts on a sky with every planet's map in it when the worker ${how}`, async () => {
    const desk = new Desk(), atlas = new SkyPlanetAtlas(), sky = () => ids.map((id, slot) => atlas.syncSlot(slot, id, true, none()))
    atlas.worker = () => desk
    expect(sky()).toEqual(ids.map(() => -1))
    atlas.paintAhead()
    let most = 0
    const work = answers ? setInterval(() => { most = Math.max(most, desk.asked.length); if (desk.asked.length) desk.work() }, answers) : undefined
    vi.stubGlobal('requestAnimationFrame', (frame: () => void) => frame())
    try {
      // The game's own covered entry, with this sky for its one system and no GPU device.
      await Object.assign(Object.create(Game.prototype), {
        scene: new Scene(), renderer: { render() {}, backend: {} }, quality: { governor: { level: 3, auto: false } },
        systems: [{ finishCovered: (turn: () => Promise<void>) => atlas.whole(turn) }],
      }).warmEntry(new AbortController().signal, () => Infinity)
    } finally { clearInterval(work); vi.unstubAllGlobals() }
    expect(sky()).toEqual(ids.map((_, slot) => slot))
    // One at a time here too, however many this sky is short of.
    expect(most).toBeLessThan(2)
    atlas.dispose()
  })
}

it('the next world has every planet of its sky in its first frame', () => {
  const desk = new Desk(), atlas = new SkyPlanetAtlas(), sky = (ids: string[]) => ids.map((id, slot) => atlas.syncSlot(slot, id, true, none()))
  atlas.worker = () => desk
  for (let frame = 0; frame < 40; frame++) {
    sky(['moon'])
    atlas.paintAhead()
    // One at a time: a ground asked for meanwhile waits behind one map, not behind them all.
    expect(desk.asked.length).toBeLessThan(2)
    const job = frame % 2 ? desk.asked.shift() : undefined
    if (job) desk.say({ key: job.key, data: new Uint8ClampedArray(SKY_TILE_W * SKY_TILE_H * 4) })
  }
  expect(sky(['desert', 'alpine', 'ares'])).toEqual([0, 1, 2])
  atlas.dispose()
})
