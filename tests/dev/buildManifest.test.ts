import { afterEach, describe, expect, it } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import '../../shared/previewParams'
import { applyStartWorld } from '../../src/core/startWorld'
import { joinRoom } from '../../src/core/publicWorlds'
import { roomFromQuery } from '../../src/core/roomAddress'
import { FIELD_SWITCHES } from '../../src/core/fieldSwitches'
import { type PlaytestAction, buildManifest, issueURL, playtestURL } from '../../src/dev/theLab/buildManifest'
import { exhibits } from '../../src/dev/theLab/catalog'
import { sections } from '../../src/dev/theLab/routes'
import { SPACE_BASE_DESIGN_IDS } from '../../src/dev/theLab/spaceBasesState'
import { archetypes } from '../../src/dev/theLab/volcanoArchetypes'
import { exhibits as vehicleExhibits } from '../../src/dev/vehicleLab/registry'
import { SUB_SCHEMES } from '../../src/dev/vehicleLab/hoverSub/rig'
import { isParallelRoom } from '../../src/net/parallel'
import { VEHICLE_KINDS } from '../../src/vehicles'
import { currentPlanet, planetById } from '../../src/world/planets'
import { SOUNDSCAPE_TARGETS } from '../../src/audio/score/soundscapes'

const original = params.snapshot('world')
afterEach(() => params.applySnapshot(original, 'preset'))

describe('In This Build', () => {
  it('has the twenty cards, each its own, each written for someone about to judge it', () => {
    expect(buildManifest).toHaveLength(20)
    expect(new Set(buildManifest.map(f => f.id)).size).toBe(buildManifest.length)
    expect(new Set(buildManifest.map(f => f.title)).size).toBe(buildManifest.length)
    for (const f of buildManifest) {
      expect(f.id).toMatch(/^[a-z][a-z0-9-]+$/)
      expect(['Needs Sign-Off', 'Void Study', 'Live in Beta', 'Perf Fix']).toContain(f.status)
      for (const n of f.issues) expect(Number.isInteger(n) && n > 0).toBe(true)
      expect(f.working.length, f.id).toBeGreaterThan(40)
      // One or two sentences.
      expect(f.working.split(/[.!?](?:\s|$)/).filter(Boolean).length, f.id).toBeLessThanOrEqual(2)
      expect(f.lookFor.length, f.id).toBeGreaterThanOrEqual(2)
      expect(f.lookFor.length, f.id).toBeLessThanOrEqual(3)
      expect(f.actions.length, f.id).toBeGreaterThanOrEqual(1)
      // No dashes that read as machine prose (AGENTS.md, prose quality).
      for (const text of [f.title, f.working, ...f.lookFor]) expect(text, f.id).not.toMatch(/[–—]|--/)
    }
    // Every issue the coordinator listed has a card.
    const issues = new Set(buildManifest.flatMap(f => f.issues))
    for (const n of [391, 406, 408, 407, 373, 380, 379, 384, 385, 386, 358, 357, 360, 400, 401, 402, 398, 399, 397, 409, 410, 411, 412]) expect(issues.has(n), `#${n}`).toBe(true)
    expect(issueURL(407)).toBe('https://github.com/terran-labs/mira/issues/407')
  })

  it('opens a study that exists for every Inspect in Void: no dead routes', () => {
    let inspected = 0
    for (const f of buildManifest) for (const a of f.actions) {
      if (a.kind !== 'inspect') continue
      inspected++
      expect(sections).toContain(a.section)
      if (a.section === 'Planets') {
        expect(planetById(a.query.planet)).toBeDefined()
        expect(archetypes).toHaveProperty(a.query.volcano)
      } else if (a.section === 'Vehicles') {
        expect(vehicleExhibits.some(exhibit => exhibit.id === a.query.vehicle), `${f.id}: ${a.query.vehicle}`).toBe(true)
        if (a.query.scheme) expect(SUB_SCHEMES.some(scheme => scheme.id === a.query.scheme), `${f.id}: ${a.query.scheme}`).toBe(true)
      } else if (a.section === 'Audio') {
        expect(SOUNDSCAPE_TARGETS).toContain(a.query.world ?? 'lobby')
      } else if (a.section === 'Space Bases') {
        expect(SPACE_BASE_DESIGN_IDS).toContain(a.query.archetype)
      } else {
        const exhibit = exhibits.find(exhibit => exhibit.id === a.query.item)
        expect(exhibit?.category).toBe(a.section === 'Effects' ? 'FX' : a.section)
      }
    }
    expect(inspected).toBeGreaterThanOrEqual(4)
    // The studies the owner asked to reach from a card.
    const studies = buildManifest.flatMap(f => f.actions).filter(a => a.kind === 'inspect').map(a => a.kind === 'inspect' ? a.query.vehicle ?? a.query.volcano : '')
    for (const id of ['buggy-headlights', 'hover-sub-morph', 'jet-headlights', 'breached-caldera']) expect(studies).toContain(id)
  })

  it('opens the expanded Arrival Court in the Lab when the review card offers to drive it', () => {
    const card = buildManifest.find(feature => feature.id === 'space-bases-lab')
    const action = card?.actions.find(candidate => candidate.label === 'Drive the Arrival Court')
    expect(action).toMatchObject({
      kind: 'inspect',
      section: 'Space Bases',
      query: { archetype: 'arrival-court', mode: 'drive' },
    })
  })

  it('keeps every section of the Void reachable', () => {
    expect([...sections]).toEqual(['In This Build', 'Planets', 'Atmosphere', 'Vehicles', 'Space Bases', 'Audio', 'Vegetation', 'Creatures', 'Structures', 'Effects'])
    for (const category of ['Vegetation', 'Creatures', 'Structures', 'FX']) expect(exhibits.some(e => e.category === category), category).toBe(true)
    for (const id of ['hover-sub-morph', 'jet-headlights', 'buggy-headlights']) expect(vehicleExhibits.some(e => e.id === id), id).toBe(true)
  })

  const playtests = buildManifest.flatMap(f => f.actions.filter((a): a is PlaytestAction => a.kind === 'playtest').map(a => [f.title, a] as const))
  it.each(playtests)('launches %s in a fresh room with its advertised settings', (_title, target) => {
    const originalEntry = new URL('https://example.test/v/26.12.646/assets/creation-build/lab.html?room=public-volcanic&planet=volcanic&seed=1&item=grotto&webgl=1&gfx=2')
    const url = playtestURL(target, originalEntry)
    expect(url.origin).toBe(originalEntry.origin)
    expect(url.pathname).toBe('/')
    const query = url.searchParams
    expect(query.get('autoplay')).toBe('1')
    expect(query.get('v')).toBe('26.12.646')
    for (const key of ['webgl', 'gfx']) expect(query.get(key)).toBe(originalEntry.searchParams.get(key))
    expect(query.has('item') || query.has('planet') || query.has('seed')).toBe(false)
    expect(query.get('vehicle')).toBe(target.vehicle)
    expect(VEHICLE_KINDS.some(({ kind }) => kind === target.vehicle)).toBe(true)
    // A visit's switches are ones the game knows.
    for (const [key, value] of Object.entries(target.switches ?? {})) {
      expect(FIELD_SWITCHES.some(s => s.name === key), key).toBe(true)
      expect(query.get(key)).toBe(value)
    }
    const room = roomFromQuery(query)
    expect(isParallelRoom(room)).toBe(true)
    expect(playtestURL(target, originalEntry).searchParams.get('room')).not.toBe(room)
    expect(applyStartWorld(query, null).source).toBe('link')
    expect(currentPlanet().id).toBe(target.planet)
    expect(worldSeed.value).toBe(target.seed)
    expect(joinRoom(room, currentPlanet().id)).toEqual({ room, recipe: null })
    for (const [id, value] of Object.entries(target.settings)) {
      expect(params.get(id)?.def.scope).toBe('world')
      expect(params.get(id)?.value).toBe(value)
    }
  })
})
