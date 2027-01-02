/**
 * The planet card's button enters public Alpine as the mountains by itself (#1065), since a visitor whose room did not answer was left
 * in the old Alpine by the sea. The bugs this would catch: that visitor again; ground that is built twice, under a player who drives on
 * it already, when the answer comes late and says the same; and a visitor who stands on other ground than the room they join.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { params, worldSeed } from '../../shared/params'
import { alpineRevisionParam } from '../../shared/previewParams'
import { canonicalNameSeed, canonicalSeed, dailyPublicPlanet } from '../../shared/publicWorldIdentity'
import { PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { applyRoomWorld } from '../../src/net/params'
import { Shell } from '../../src/ui/Shell'
import { applyPlanet, currentPlanet } from '../../src/world/planets'
import { terrainKey } from '../../src/world/terrain/bootTerrain'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { knownParams } from './known-params'

const RELIEF = 'terrain.alpineRelief', MOUNTAINS = ALPINE_SIERRA_SETTINGS[RELIEF]
const ground = () => terrainKey(worldSeed.value, currentTerrainSettings()), relief = () => params.get(RELIEF)!.value
let before: ReturnType<typeof params.snapshot>
beforeEach(() => { before = params.snapshot(); vi.stubGlobal('matchMedia', () => ({ matches: true })) })
afterEach(() => { params.applySnapshot(before, 'preset'); vi.unstubAllGlobals() })

/** A lobby that shows Fire; its visitor opens Alpine's card and presses the button. */
async function press(now = 100_000): Promise<void> {
  applyPlanet('volcanic', canonicalSeed('volcanic'), { source: 'preset' })
  // Match production lobby previews (#2063): default public rooms use today's UTC daily planet so welcome never rebuilds ground.
  const pair = dailyPublicPlanet('alpine', now)
  const shell = {
    previews: new PublicPreviews(() => pair),
    dropping: false, savedEntering: false, started: false, menuVisible: true, leftWorld: false, selectedBiome: { recipe: 'alpine' },
    biomeBanner: { open: true, close: vi.fn(), showEntryNotice: vi.fn() }, publicDirectoryVisible: () => true, roomInput: { value: '' }, play: vi.fn(), say: vi.fn(),
  }
  const enter = (Shell.prototype as unknown as { enterPublicInstance(row: object, anySeat?: boolean): Promise<boolean> }).enterPublicInstance
  expect(await enter.call(shell, { room: 'public-alpine', recipeId: 'alpine', slot: 1, joinable: true }, true)).toBe(true)
  expect(shell.play).toHaveBeenCalledOnce()
  expect(currentPlanet().id).toBe('alpine')
  expect(worldSeed.value).toBe(pair.seed)
}
/** What a visitor who brings these settings is told by the room. `newest` is the ground their page can build, which it says with every hello (net/index.ts). */
function told(room: Room, brings: Record<string, unknown>, newest = alpineRevisionParam.def.max): Record<string, unknown> {
  const heard: ServerMessage[] = []
  const peer: Peer = { send: data => { if (typeof data === 'string') heard.push(JSON.parse(data)) }, close() {} }
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, sparseWorld: true, alpineRelief4: true, terrainRevision: newest, name: 'Driver', params: brings }))
  expect(heard.some(message => message.type === 'welcome')).toBe(true)
  return knownParams(heard)
}

it('is in the mountains when no room answers', async () => {
  await press()
  expect(relief()).toBe(MOUNTAINS)
})

it('keeps the very ground it stands on when a new room answers late', async () => {
  await press()
  const stood = ground()
  applyRoomWorld(told(new Room('public-alpine', { now: () => 100_000 }), params.snapshot('world', true)))
  expect(relief()).toBe(MOUNTAINS)
  expect(ground()).toBe(stood)
})

it('takes the settings of a room that has its own', async () => {
  const room = new Room('public-alpine', { now: () => 100_000 })
  // Somebody is in the old Alpine there, as a room that began before the mountains has it.
  told(room, { 'terrain.kind': 2, 'terrain.look': 2, 'world.seed': canonicalSeed('alpine'), 'world.nameSeed': canonicalNameSeed('alpine'), [RELIEF]: 0, 'terrain.alpineAscent': 0, 'world.gravity': 3 }, 0)
  const its = room.snapshot().params
  expect(its[RELIEF] ?? 0).not.toBe(MOUNTAINS)
  await press()
  const alone = ground()
  applyRoomWorld(told(room, params.snapshot('world', true)))
  expect(room.snapshot().params[RELIEF]).toBe(its[RELIEF])
  expect(ground()).not.toBe(alone)
  for (const id of [...Object.keys(ALPINE_SIERRA_SETTINGS), 'world.gravity']) if (its[id] !== undefined && params.get(id)) expect(params.get(id)!.value, id).toBe(its[id])
})
