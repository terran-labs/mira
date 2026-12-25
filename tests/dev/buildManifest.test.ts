import { afterEach, describe, expect, it } from 'vitest'
import { params, sunSpatialScale, worldSeed } from '../../shared/params'
import '../../shared/previewParams'
import { applyStartWorld } from '../../src/core/startWorld'
import { joinRoom } from '../../src/core/publicWorlds'
import { roomFromQuery } from '../../src/core/roomAddress'
import { FIELD_SWITCHES } from '../../src/core/fieldSwitches'
import { type PlaytestAction, buildManifest, issueURL, playtestURL } from '../../src/dev/theLab/buildManifest'
import { exhibits } from '../../src/dev/theLab/catalog'
import { vignetteIds } from '../../src/dev/theLab/vignettes'
import { sectionFromQuery, sectionLink, sections } from '../../src/dev/theLab/routes'
import { forgeRoute } from '../../src/dev/theLab/forgeRoute'
import { SPACE_BASE_DESIGN_IDS } from '../../src/dev/theLab/spaceBasesState'
import { ATMOSPHERE_CAMERA_IDS, normalizeAtmospherePlanet } from '../../src/dev/theLab/atmospherePresets'
import { archetypes } from '../../src/dev/theLab/volcanoArchetypes'
import { selectionFromSearch } from '../../src/dev/vehicleLab/tree'
import { exhibits as vehicleExhibits } from '../../src/dev/vehicleLab/registry'
import { SUB_SCHEMES } from '../../src/dev/vehicleLab/hoverSub/rig'
import { isParallelRoom } from '../../src/net/parallel'
import { VEHICLE_KINDS } from '../../src/vehicles'
import { applyPlanet, currentPlanet, planetById } from '../../src/world/planets'
import { linkHour } from '../../src/world/linkStart'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { SOUNDSCAPE_TARGETS } from '../../src/audio/score/soundscapes'

const original = params.snapshot('world')
afterEach(() => params.applySnapshot(original, 'preset'))

describe('In This Build', () => {
  it('shows unique review cards and actions with valid statuses', () => {
    expect(buildManifest.length).toBeGreaterThan(0)
    expect(new Set(buildManifest.map(f => f.id)).size).toBe(buildManifest.length)
    expect(new Set(buildManifest.map(f => f.title)).size).toBe(buildManifest.length)
    for (const f of buildManifest) {
      expect(f.id).toMatch(/^[a-z][a-z0-9-]+$/)
      expect(['Needs Sign-Off', 'In Progress', 'Revision Requested', 'Deferred']).toContain(f.status)
      for (const n of f.issues) expect(Number.isInteger(n) && n > 0).toBe(true)
      expect(f.working.length, f.id).toBeGreaterThan(40)
      // One or two sentences.
      expect(f.working.split(/[.!?](?:\s|$)/).filter(Boolean).length, f.id).toBeLessThanOrEqual(2)
      expect(f.lookFor.length, f.id).toBeGreaterThanOrEqual(2)
      expect(f.lookFor.length, f.id).toBeLessThanOrEqual(3)
      expect(f.actions.length, f.id).toBeGreaterThanOrEqual(1)
      const actions = f.actions.map(({ label: _label, ...destination }) => JSON.stringify(destination))
      expect(new Set(actions).size, f.id).toBe(actions.length)
      expect(new Set(f.actions.map(a => a.label)).size, f.id).toBe(actions.length)
      // No dashes that read as machine prose (AGENTS.md, prose quality).
      for (const text of [f.title, f.working, ...f.lookFor]) expect(text, f.id).not.toMatch(/[–—]|--/)
    }
    expect(issueURL(407)).toBe('https://github.com/terran-labs/mira/issues/407')
  })

  it('opens a real study for every inspect action', async () => {
    for (const f of buildManifest) for (const a of f.actions) {
      if (a.kind !== 'inspect') continue
      expect(sections).toContain(a.section)
      if (a.section === 'Planets') {
        expect(planetById(a.query.planet)).toBeDefined()
        expect(archetypes).toHaveProperty(a.query.volcano)
      } else if (a.section === 'Vehicles') {
        const exhibit = vehicleExhibits.find(exhibit => exhibit.id === a.query.vehicle)
        expect(exhibit, `${f.id}: ${a.query.vehicle}`).toBeDefined()
        if (a.query.design) expect((await exhibit?.designs())?.some(design => design.id === a.query.design), f.id).toBe(true)
        if (a.query.vehicle === 'hover-sub-morph') expect(SUB_SCHEMES.some(scheme => scheme.id === a.query.scheme), f.id).toBe(true)
      } else if (a.section === 'UFO Studies') {
        const query = new URLSearchParams(sectionLink(a.section, new URLSearchParams(), a.query))
        expect(sectionFromQuery(query)).toBe('UFO Studies')
      } else if (a.section === 'Scenes') {
        expect(vignetteIds).toContain(a.query.item)
      } else if (a.section === 'Atmosphere') {
        expect(normalizeAtmospherePlanet(a.query.planet)).toBe(a.query.planet)
        expect(ATMOSPHERE_CAMERA_IDS).toContain(a.query.camera)
      } else if (a.section === 'Audio') {
        expect(SOUNDSCAPE_TARGETS).toContain(a.query.world ?? 'lobby')
      } else if (a.section === 'Space Bases') {
        expect(SPACE_BASE_DESIGN_IDS).toContain(a.query.archetype)
      } else {
        const exhibit = exhibits.find(exhibit => exhibit.id === a.query.item)
        expect(exhibit?.category).toBe(a.section === 'Effects' ? 'FX' : a.section)
      }
    }
  })

  it('gives every landed card its own picture, a way in and a drive, ahead of the older reviews', () => {
    const landed = buildManifest.filter(f => f.vignette)
    expect(buildManifest.slice(0, landed.length)).toEqual(landed)
    expect(landed.map(f => f.vignette).sort()).toEqual([...vignetteIds].sort())
    for (const f of landed) {
      expect(f.actions[0], f.id).toMatchObject({ kind: 'inspect', section: 'Scenes', query: { item: f.vignette } })
      expect(f.actions[1], f.id).toMatchObject({ kind: 'playtest' })
    }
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

  it('keeps every Forge section reachable from its link and opens the requested showcase', () => {
    for (const section of sections) expect(sectionFromQuery(new URLSearchParams(sectionLink(section, new URLSearchParams())))).toBe(section)
    expect(sectionFromQuery(forgeRoute(new URLSearchParams('forge=in+this+build')))).toBe('In This Build')
    expect(sectionFromQuery(new URLSearchParams('tab=in%20this%20build'))).toBe('In This Build')
    for (const category of ['Vegetation', 'Creatures', 'Structures', 'FX']) expect(exhibits.some(e => e.category === category), category).toBe(true)
    for (const id of ['hover-sub-morph', 'jet-headlights', 'buggy-headlights']) expect(vehicleExhibits.some(e => e.id === id), id).toBe(true)
  })

  it('keeps one in-progress sky review with separate day, sunset and night visits', () => {
    const sky = buildManifest.filter(f => f.category === 'Sky')
    expect(sky).toHaveLength(1)
    expect(sky[0].status).toBe('In Progress')
    expect(sky[0].issues).toEqual(expect.arrayContaining([384, 385, 386, 358, 357, 360, 410]))
    expect(sky[0].previousCards?.map(card => card.id)).toEqual(['volumetric-clouds', 'orbital-light', 'night-aurora-clouds'])
    const visits = sky[0].actions.filter((a): a is PlaytestAction => a.kind === 'playtest')
    expect(visits).toHaveLength(3)
    expect(new Set(visits.map(a => a.settings['sun.timeOfDay'])).size).toBe(3)
    expect(visits.every(a => a.settings['sun.dayLength'] === 0)).toBe(true)
  })

  it.each([
    ['buggy-headlights', 'Needs Sign-Off', { vehicle: 'buggy-headlights', design: 'nacelle-2', view: 'pair', lights: '0' }],
    ['hover-sub', 'Needs Sign-Off', { vehicle: 'hover-sub-morph', scheme: 'venturi-wrap', morph: '100', env: 'underwater' }],
  ] as const)('links the pending %s card to its current study', (id, status, query) => {
    const card = buildManifest.find(f => f.id === id)
    expect(card?.status).toBe(status)
    const action = card?.actions[0]
    expect(action).toMatchObject({ kind: 'inspect', section: 'Vehicles' })
    if (action?.kind !== 'inspect') return
    expect(action.query).toEqual(query)
    const route = forgeRoute(new URLSearchParams({ forge: query.vehicle, ...action.query }))
    expect(Object.fromEntries(route)).toEqual({ section: 'vehicles', ...query })
  })

  it('leads with the chosen Jet ribbon and keeps the other designs for reference', () => {
    const card = buildManifest.find(f => f.id === 'jet-headlights')
    expect(card?.status).toBe('In Progress')
    const actions = card?.actions ?? []
    expect(actions).toHaveLength(3)
    const designs = actions.map(action => {
      expect(action).toMatchObject({ kind: 'inspect', section: 'Vehicles' })
      if (action.kind !== 'inspect') return undefined
      const link = sectionLink(action.section, new URLSearchParams(), action.query)
      expect(sectionFromQuery(new URLSearchParams(link))).toBe('Vehicles')
      const selected = selectionFromSearch(link)
      expect(selected.vehicle).toBe('jet-headlights')
      return selected.design
    })
    expect(designs).toEqual(['wing-root-ribbon', 'wing-root-paired', 'wing-root'])
  })

  it('asks for review of the three UFO studies', () => {
    expect(buildManifest.find(f => f.id === 'ufo-studies')).toMatchObject({
      issues: [630],
      status: 'Needs Sign-Off',
      actions: [{ kind: 'inspect', section: 'UFO Studies', query: {} }],
    })
  })

  it('opens the Venturi mechanisms beside Venturi 6 and the earlier Lantern', () => {
    const card = buildManifest.find(f => f.id === 'hover-sub')
    const schemes = (card?.actions ?? []).map(a => a.kind === 'inspect' ? a.query.scheme : undefined)
    expect(schemes).toEqual(['venturi-wrap', 'venturi-intake', 'venturi-trim', 'lantern-venturi', 'lantern'])
  })

  it('gives the sky review a direct route into the atmosphere workbench', () => {
    const sky = buildManifest.find(f => f.id === 'atmosphere')
    expect(sky?.actions[0]).toMatchObject({ kind: 'inspect', section: 'Atmosphere', query: { planet: 'alpine', camera: 'flight' } })
    const route = forgeRoute(new URLSearchParams({ forge: 'atmosphere', planet: 'alpine', camera: 'flight' }))
    expect(Object.fromEntries(route)).toEqual({ section: 'atmosphere', planet: 'alpine', camera: 'flight' })
  })

  it.each([
    ['glacial-rock-ice', 'ice', 526290, 'buggy'],
    ['tropic-starship', 'archipelago', 8526, 'hovercraft'],
  ] as const)('visits %s on its checked seed', (id, planet, seed, vehicle) => {
    expect(buildManifest.find(f => f.id === id)?.actions).toEqual([expect.objectContaining({ kind: 'playtest', planet, seed, vehicle })])
  })

  it.each([
    ['terrain-lod', 'alpine', 'jet'],
    ['mire-glow', 'swamp', 'hovercraft'],
  ])('keeps the shipped %s feature available for review', (id, planet, vehicle) => {
    expect(buildManifest.find(f => f.id === id)).toMatchObject({
      status: 'Needs Sign-Off',
      actions: [expect.objectContaining({ kind: 'playtest', planet, vehicle })],
    })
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
    if (target.switches?.meet) expect(linkHour(query.get('time'))).toBe(target.settings['sun.timeOfDay'])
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

  // A link that leaves a setting out can open the land that seed had long ago, without what the card is about.
  const landed = buildManifest.filter(f => f.vignette).map(f => [f.title, f.actions[1] as PlaytestAction] as const)
  it.each(landed)('opens %s on the land a new visitor finds', (_title, target) => {
    applyPlanet(target.planet, target.seed, { fresh: true, resetWorld: true, source: 'preset' })
    const today = params.snapshot('world')
    params.applySnapshot(original, 'preset')
    applyStartWorld(playtestURL(target, new URL('https://example.test/lab.html')).searchParams, null)
    expect(params.snapshot('world')).toEqual({ ...today, ...target.settings })
  })

  // These are about the sky overhead. One hour all round the planet would put them under its equator's.
  const ownSky = ['The Moon’s one marker', 'The whales’ sky floor', 'Fly Alpine at night']
  const keepsSky = ([title, a]: readonly [string, PlaytestAction]) => ownSky.includes(title) || ownSky.includes(a.label ?? '')
  it.each(playtests.filter(keepsSky))('opens %s under the sky the planet has there', (_title, target) => {
    applyStartWorld(playtestURL(target, new URL('https://example.test/lab.html')).searchParams, null)
    expect(sunSpatialScale.value).toBe(sunSpatialScale.def.default)
  })

  // The sun stands elsewhere over each landing pad unless a visit asks for one hour all round (sun.spatialScale).
  it.each(playtests.filter(p => 'sun.timeOfDay' in p[1].settings && !keepsSky(p)))('opens %s in the light its hour names, wherever the pad is', (_title, target) => {
    applyStartWorld(playtestURL(target, new URL('https://example.test/lab.html')).searchParams, null)
    const size = 3000, pads = [-1400, -500, 0, 700, 1300].map(x => hourWhere(x, size, 0) - hourWhere(0, size, 0))
    expect(pads.every(hours => hours === 0)).toBe(true)
  })
})
