import { afterEach, expect, it, vi } from 'vitest'
import type { ResumeSnapshot } from '../../src/core/resume'

import { previewFixture } from './previewFixture'

const previewId = previewFixture.id
const clientId = 'audio.voice'
const noSession = { getItem: () => null }

async function boot(hostname: string, entry: 'client' | 'map' = 'client') {
  vi.resetModules()
  vi.stubGlobal('location', new URL(`https://${hostname}/`))
  const { defineParam, params } = await import('../../shared/params')
  const early = defineParam<number>(previewFixture)
  if (entry === 'map') {
    vi.stubGlobal('self', {})
    await import('../../src/ui/planets/planetMapWorker')
  } else {
    await import('../../src/core/clientDefaults')
  }
  return { params, early, ...(await import('../../src/world/planets')) }
}

afterEach(() => vi.unstubAllGlobals())

it.each([
  ['beta.mira.cc'],
  ['mira-preview.example.workers.dev'],
  ['mira.cc'],
] as const)('applies identical unified defaults to the client registry on %s (#680)', async (host) => {
  const { early } = await boot(host)
  expect([early.value, early.def.default]).toEqual([1, 1])
})

it('uses the same unified defaults in the separately initialized map worker', async () => {
  const { early } = await boot('beta.mira.cc', 'map')
  expect(early.value).toBe(1)
})

it('shares clean links and explicit world overrides in both directions across channels', async () => {
  const beta = await boot('beta.mira.cc')
  beta.applyPlanet('alpine', 42)
  const untouchedBeta = beta.encodeWorld()
  expect(untouchedBeta).toBe('alpine.42')
  beta.params.set(previewId, 0)
  const manualOff = beta.encodeWorld()
  expect(manualOff.split('~')[1].split(',')).toContain(`${previewId}=0`)

  const production = await boot('mira.cc')
  production.applyPlanet('alpine', 42)
  const untouchedProduction = production.encodeWorld()
  expect(untouchedProduction).toBe('alpine.42')
  expect(production.decodeWorld(untouchedBeta)).toBe(true)
  expect(production.early.value).toBe(1)
  expect(production.decodeWorld(manualOff)).toBe(true)
  expect(production.early.value).toBe(0)

  const recipient = await boot('beta.mira.cc')
  expect(recipient.decodeWorld(manualOff)).toBe(true)
  expect(recipient.early.value).toBe(0)
  // Picking another planet preserves manual settings. Clean links without the setting
  // open the recipe with the unified default.
  recipient.applyPlanet('desert', 43)
  expect(recipient.early.value).toBe(0)
  expect(recipient.decodeWorld('alpine.42')).toBe(true)
  expect(recipient.early.value).toBe(1)
  expect(recipient.decodeWorld(`alpine.42~${clientId}=0`)).toBe(true)
  expect(recipient.params.get(clientId)?.value).toBe(recipient.params.get(clientId)?.def.default)
})

it('retains old saved values, fills omissions, and honors explicit link off on resume', async () => {
  const { early, params, planetById } = await boot('beta.mira.cc')
  const { applyStartWorld } = await import('../../src/core/startWorld')
  const { savedWorldPlan } = await import('../../src/ui/galaxy/savedWorlds')
  const snapshot: ResumeSnapshot = {
    version: 1, savedAt: Date.now(), room: 'lobby', seed: 42, wasHost: true,
    world: { 'world.gravity': 4 }, kind: 'buggy',
    colors: { body: '#123456', accent: '#abcdef' }, p: [10, 12, 20], q: [0, 0, 0, 1],
    v: [0, 0, 0], w: [0, 0, 0], wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
  }
  const storage = { getItem: () => JSON.stringify(snapshot) }
  expect(applyStartWorld(new URLSearchParams('world=alpine.42'), storage).source).toBe('resume')
  expect(early.value).toBe(1)
  snapshot.world[previewId] = 0
  applyStartWorld(new URLSearchParams(), storage)
  expect(early.value).toBe(0)
  snapshot.world[previewId] = 1
  const { saved } = applyStartWorld(new URLSearchParams(`world=alpine.42~${previewId}=0`), storage)
  expect(early.value).toBe(0)
  expect(saved?.p).toEqual(snapshot.p)
  // The link names its destination, and a legacy lobby save cannot prove it is the same world
  // (#757): gravity is the destination's default from the registry, and the save itself is kept.
  const gravity = params.get('world.gravity')!
  expect(gravity.value).toBe(planetById('alpine')?.values['world.gravity'] ?? gravity.def.default)
  expect(snapshot.world['world.gravity']).toBe(4)
  applyStartWorld(new URLSearchParams('world=alpine.43'), noSession)
  expect(early.value).toBe(1)
  // An exact host resume with no world link, in a named private room, restores the saved gravity.
  const privateSave = { ...snapshot, room: 'private-world', world: { 'world.gravity': 4 } }
  const privateStorage = { getItem: () => JSON.stringify(privateSave) }
  expect(applyStartWorld(new URLSearchParams('room=private-world'), privateStorage).source).toBe('resume')
  expect(gravity.value).toBe(4)

  const libraryEntry = {
    id: '80281141-e3a9-4bea-a91f-215d5dc0b8aa', savedAt: 0, recipeId: 'alpine' as const, seed: 42,
    world: { mira: 'world' as const, version: 1 as const, values: { 'world.seed': 42, 'terrain.look': 2 } },
  }
  const defs = params.all().map(p => p.def)
  expect(savedWorldPlan(libraryEntry, defs)[previewId]).toBe(1)
  const explicitOff = { ...libraryEntry, world: { ...libraryEntry.world, values: { ...libraryEntry.world.values, [previewId]: 0 } } }
  expect(savedWorldPlan(explicitOff, defs)[previewId]).toBe(0)
})

it('saves a preview turned off by the entry link before the public address is cleaned', async () => {
  const { early, params } = await boot('beta.mira.cc')
  const { applyStartWorld } = await import('../../src/core/startWorld')
  const { ResumeSession } = await import('../../src/core/resume')
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', new EventTarget())

  const entry = `world=alpine.42~${previewId}=0`
  applyStartWorld(new URLSearchParams(entry), noSession)
  let raw: string | null = null
  const session = new ResumeSession({
    game: { input: { state: { special: false } } },
    terrain: {}, room: 'lobby', saved: null, entrySearch: entry,
    player: {
      kind: 'buggy', colors: { body: '#123456', accent: '#abcdef' }, wingsOpen: false,
      getState: () => ({ p: [10, 12, 20], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0] }),
    },
    storage: { setItem: (_key: string, value: string) => { raw = value } },
  } as ConstructorParameters<typeof ResumeSession>[0])
  try { session.update(2) } finally { session.dispose() }

  params.set(previewId, 1)
  expect(applyStartWorld(new URLSearchParams(), { getItem: () => raw }).source).toBe('resume')
  expect(early.value).toBe(0)
})
