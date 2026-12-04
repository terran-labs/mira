import { afterEach, expect, it, vi } from 'vitest'
import type { ResumeSnapshot } from '../../src/core/resume'

const previewId = 'world.testPreview'
const clientId = 'client.testPreview'
const noSession = { getItem: () => null }

async function boot(hostname: string, entry: 'client' | 'map' = 'client') {
  vi.resetModules()
  vi.stubGlobal('location', new URL(`https://${hostname}/`))
  const { defineParam, params } = await import('../../shared/params')
  const early = defineParam<boolean>({
    id: previewId, label: 'Test preview', group: 'Test', scope: 'world', default: false, betaDefault: true,
  })
  if (entry === 'map') {
    vi.stubGlobal('self', {})
    await import('../../src/ui/planets/planetMapWorker')
  } else {
    await import('../../src/core/clientDefaults')
  }
  const late = defineParam<number>({
    id: clientId, label: 'Test client preview', group: 'Test', scope: 'client', default: 0, betaDefault: 1,
  })
  return { params, early, late, ...(await import('../../src/world/planets')) }
}

afterEach(() => vi.unstubAllGlobals())

it.each([
  ['beta.mira.cc', true],
  ['mira-preview.example.workers.dev', true],
  ['mira.cc', false],
] as const)('applies runtime defaults to eager and lazy client declarations on %s', async (host, beta) => {
  const { early, late } = await boot(host)
  expect([early.value, early.def.default]).toEqual([beta, beta])
  expect([late.value, late.def.default]).toEqual([Number(beta), Number(beta)])
})

it('uses the same beta defaults in the separately initialized map worker', async () => {
  const { early, late } = await boot('beta.mira.cc', 'map')
  expect(early.value).toBe(true)
  expect(late.value).toBe(1)
})

it('shares exact preview values in both directions across channels', async () => {
  const beta = await boot('beta.mira.cc')
  beta.applyPlanet('alpine', 42)
  const untouchedBeta = beta.encodeWorld()
  expect(untouchedBeta).toBe(`alpine.42~${previewId}=true`)
  beta.params.set(previewId, false)
  const manualOff = beta.encodeWorld()
  expect(manualOff).toBe(`alpine.42~${previewId}=false`)

  const production = await boot('mira.cc')
  production.applyPlanet('alpine', 42)
  const untouchedProduction = production.encodeWorld()
  expect(untouchedProduction).toBe(manualOff)
  expect(production.decodeWorld(untouchedBeta)).toBe(true)
  expect(production.early.value).toBe(true)
  expect(production.decodeWorld(manualOff)).toBe(true)
  expect(production.early.value).toBe(false)

  const recipient = await boot('beta.mira.cc')
  expect(recipient.decodeWorld(untouchedProduction)).toBe(true)
  expect(recipient.early.value).toBe(false)
  // Picking another planet preserves manual settings. Old links without the setting
  // still open the recipe with this client's default.
  recipient.applyPlanet('desert', 43)
  expect(recipient.early.value).toBe(false)
  expect(recipient.decodeWorld('alpine.42')).toBe(true)
  expect(recipient.early.value).toBe(true)
  expect(recipient.decodeWorld(`alpine.42~${clientId}=0`)).toBe(true)
  expect(recipient.late.value).toBe(1)
})

it('retains old saved values, fills omissions, and honors explicit link off on resume', async () => {
  const { early, params } = await boot('beta.mira.cc')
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
  expect(early.value).toBe(true)
  snapshot.world[previewId] = false
  applyStartWorld(new URLSearchParams(), storage)
  expect(early.value).toBe(false)
  snapshot.world[previewId] = true
  const { saved } = applyStartWorld(new URLSearchParams(`world=alpine.42~${previewId}=false`), storage)
  expect(early.value).toBe(false)
  expect(saved?.p).toEqual(snapshot.p)
  expect(params.get('world.gravity')?.value).toBe(4)
  applyStartWorld(new URLSearchParams('world=alpine.43'), noSession)
  expect(early.value).toBe(true)

  const libraryEntry = {
    id: '80281141-e3a9-4bea-a91f-215d5dc0b8aa', savedAt: 0, recipeId: 'alpine' as const, seed: 42,
    world: { mira: 'world' as const, version: 1 as const, values: { 'world.seed': 42, 'terrain.look': 2 } },
  }
  const defs = params.all().map(p => p.def)
  expect(savedWorldPlan(libraryEntry, defs)[previewId]).toBe(true)
  const explicitOff = { ...libraryEntry, world: { ...libraryEntry.world, values: { ...libraryEntry.world.values, [previewId]: false } } }
  expect(savedWorldPlan(explicitOff, defs)[previewId]).toBe(false)
})

it('saves a preview turned off by the entry link before the public address is cleaned', async () => {
  const { early, params } = await boot('beta.mira.cc')
  const { applyStartWorld } = await import('../../src/core/startWorld')
  const { ResumeSession } = await import('../../src/core/resume')
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', new EventTarget())

  const entry = `world=alpine.42~${previewId}=false`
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

  params.set(previewId, true)
  expect(applyStartWorld(new URLSearchParams(), { getItem: () => raw }).source).toBe('resume')
  expect(early.value).toBe(false)
})
