import { expect, it } from 'vitest'
import { forgeRoute } from '../../src/dev/theLab/forgeRoute'
import { exhibits } from '../../src/dev/theLab/catalog'
import { exhibitLook, lookOn, looksOn } from '../../src/dev/theLab/worlds'
import { RECIPE_IDS, type RecipeId } from '../../shared/recipes'
import { copyLabVisitSwitches } from '../../src/dev/theLab/visitURL'
import { FORMER_ITEMS, sections, sectionFromQuery } from '../../src/dev/theLab/routes'

const route = (query: string) => Object.fromEntries(forgeRoute(new URLSearchParams(query)))

it('retains the truck build and body study when a showroom link is reopened', () => {
  const link = 'forge=vehicles&vehicle=game-cyber&design=cfg-3'
  expect(route(link + '&study1065=2')).toMatchObject({ vehicle: 'game-cyber', design: 'cfg-3', study1065: '2' })
  expect(route(link + '&study1065=9')).not.toHaveProperty('study1065')
})

it('opens every link to the former NPCs and Creatures pages on the one NPCs page', () => {
  for (const query of ['forge=npcs', 'forge=npcs&item=omega-pilot', 'forge=npcs&item=rey&vehicle=rey&lineup=1', 'forge=creatures']) {
    expect(sectionFromQuery(forgeRoute(new URLSearchParams(query))), query).toBe('NPCs')
  }
  for (const query of ['section=creatures', 'section=Creatures&item=yeti', 'tab=creatures', 'section=npcs&item=omega-pilot']) {
    expect(sectionFromQuery(new URLSearchParams(query)), query).toBe('NPCs')
  }
  for (const item of ['rey', FORMER_ITEMS['omega-pilot']]) expect(exhibits.find(exhibit => exhibit.id === item)?.category, item).toBe('NPCs')
  // The links the owner has open.
  for (const item of ['goat-billy', 'deer-buck', 'yeti', 'spinner-dolphin', 'green-turtle']) {
    expect(route('forge=creatures&item=' + item)).toEqual({ section: 'npcs', item })
    expect(exhibits.find(exhibit => exhibit.id === item)?.category, item).toBe('NPCs')
  }
  expect(route('forge=space-bases&mode=drive&vehicle=rey')).toEqual({
    section: 'space bases', mode: 'drive', vehicle: 'rey',
  })
})

it('opens the NPCs page on somebody worth meeting', () => {
  // The page starts with the first of its list.
  const npcs = exhibits.filter(exhibit => exhibit.category === 'NPCs').map(exhibit => exhibit.id), place = (id: string) => npcs.indexOf(id)
  expect(npcs[0]).toBe('goat-billy')
  const met = ['goat-kid', 'deer-buck', 'yeti', 'polar-bear', 'rey', 'penguin'].map(place)
  expect(met).toEqual([...met].sort((a, b) => a - b))
  expect(met.every(at => at >= 0)).toBe(true)
})

it.each(['day', 'night'])('opens the %s shark and manta in Tropic and respects a chosen biome', light => {
  const stand = exhibits.find(e => e.id === 'whale-shark-manta-' + light)!
  expect(RECIPE_IDS[exhibitLook(stand)]).toBe('archipelago')
  expect(RECIPE_IDS[exhibitLook(stand, 'volcanic')]).toBe('volcanic')
  expect(RECIPE_IDS[exhibitLook(stand, 'badlands')]).toBe('ares')
})

it('counts a merged world as the world it joined on the NPCs page (#1093)', () => {
  const at = (id: RecipeId) => RECIPE_IDS.indexOf(id)
  expect(looksOn('NPCs').map(look => RECIPE_IDS[look])).toEqual(['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'moon', 'swamp', 'ares'])
  expect(looksOn('Vegetation')).toHaveLength(RECIPE_IDS.length)
  // An old link opens the world its own joined, and still opens its own ground among the plants.
  expect((['obsidian', 'badlands', 'ice'] as const).map(id => lookOn('NPCs', at(id)))).toEqual([at('volcanic'), at('ares'), at('ice')])
  expect((['obsidian', 'badlands'] as const).map(id => lookOn('Vegetation', at(id)))).toEqual([at('obsidian'), at('badlands')])
})

it('opens each real section and defaults unknown routes to In This Build', () => {
  for (const section of sections) expect(sectionFromQuery(forgeRoute(new URLSearchParams({ forge: section })))).toBe(section)
  for (const forge of ['1', 'showcase', 'unknown', '']) expect(route('forge=' + forge)).toEqual({ section: 'in this build' })
  expect(route('vehicle=jet&room=private')).toEqual({})
})

it('opens the actual workbench exhibits with their valid options', () => {
  expect(route('forge=jet-headlights&scheme=dual-slit&pair=1&angle=pilot')).toEqual({ section: 'vehicles', vehicle: 'jet-headlights', scheme: 'dual-slit', pair: '1', angle: 'pilot' })
  expect(route('forge=buggy-headlights&variant=slit&beam=warm&lights=1')).toMatchObject({ vehicle: 'buggy-headlights', variant: 'slit', beam: 'warm', lights: '1' })
  for (const alias of ['hover-sub','hover-sub-morph']) expect(route('forge=' + alias + '&scheme=veil&morph=51')).toEqual({ section: 'vehicles', vehicle: 'hover-sub-morph', scheme: 'veil', morph: '51' })
  for (const alias of ['volcanoes', 'planets']) expect(route('forge=' + alias)).toEqual({ section: 'planets', planet: 'volcanic', volcano: 'breached-caldera' })
  expect(route('forge=planets&planet=ice&volcano=rift-spine&hour=5')).toMatchObject({ planet: 'ice', volcano: 'rift-spine', hour: '5' })
  for (const alias of ['atmosphere', 'atmospheric-studies', 'skies']) expect(route('forge=' + alias)).toEqual({ section: 'atmosphere', planet: 'obsidian' })
  expect(route('forge=atmosphere&planet=karaith&style=jade-ember&camera=orbit&hour=5.75&seed=685348')).toEqual({
    section: 'atmosphere',
    planet: 'obsidian',
    style: 'jade-ember',
    camera: 'orbit',
    hour: '5.75',
    seed: '685348',
  })
  expect(route('forge=atmosphere&planet=kalraith&style=jade-obsidian-ember&camera=orbit&hour=5.75&seed=7')).toEqual({
    section: 'atmosphere',
    planet: 'volcanic',
    style: 'jade-obsidian-ember',
    camera: 'orbit',
    hour: '5.75',
    seed: '7',
  })
  expect(route('forge=effects&lineup=0&item=waterfall&biome=alpine')).toMatchObject({ item: 'waterfall', lineup: '0', biome: 'alpine' })
  for (const alias of ['audio', 'music', 'soundscapes']) expect(route('forge=' + alias)).toEqual({ section: 'audio' })
  expect(route('forge=audio&world=mire&variation=2&state=battle&seed=42')).toEqual({
    section: 'audio',
    world: 'swamp',
    variation: '2',
    state: 'battle',
    seed: '42',
  })
  expect(route('forge=audio&world=invalid&variation=99&state=nope')).toEqual({ section: 'audio' })
  for (const alias of ['space-bases', 'spacebases']) expect(route('forge=' + alias)).toEqual({ section: 'space bases' })
  expect(route('forge=arrival-court')).toEqual({ section: 'space bases', archetype: 'arrival-court' })
  expect(route('forge=space-bases&archetype=mire-spire-atrium&biome=mire&vehicle=omega&config=3&mode=drive&lod=1&lighting=dusk&seed=77')).toEqual({
    section: 'space bases',
    archetype: 'mire-spire-atrium',
    biome: 'swamp',
    vehicle: 'omega',
    config: '3',
    mode: 'drive',
    lod: '1',
    lighting: 'dusk',
    seed: '77',
  })
  expect(route('forge=space-bases&vehicle=buggy&config=3')).toEqual({ section: 'space bases', vehicle: 'buggy' })
  expect(route('forge=space-bases&archetype=nope&biome=invalid&vehicle=tank&mode=fly&lod=9&lighting=noon&seed=-5')).toEqual({
    section: 'space bases',
  })
})

it('preserves the revised Buggy design and its paired view without overriding the housing', () => {
  expect(route('forge=buggy-headlights&design=nacelle-2&view=pair&lights=0')).toEqual({
    section: 'vehicles', vehicle: 'buggy-headlights', design: 'nacelle-2', view: 'pair', lights: '0',
  })
  expect(route('forge=buggy-headlights&variant=unknown&view=unknown')).toEqual({
    section: 'vehicles', vehicle: 'buggy-headlights',
  })
})

it('restores Venturi mechanisms and preserves the original Lantern links', () => {
  expect(route('forge=hover-sub-morph')).toEqual({
    section: 'vehicles', vehicle: 'hover-sub-morph', scheme: 'venturi-wrap',
  })
  for (const scheme of ['lantern', '3', 'lantern-shroud', 'lantern-venturi', 'lantern-keel', 'venturi-wrap', 'venturi-intake', 'venturi-trim']) {
    expect(route(`forge=hover-sub-morph&scheme=${scheme}&morph=100&env=underwater`)).toEqual({
      section: 'vehicles', vehicle: 'hover-sub-morph', scheme, morph: '100', env: 'underwater',
    })
  }
  expect(route('forge=hover-sub-morph&scheme=lantern-unknown')).toEqual({
    section: 'vehicles', vehicle: 'hover-sub-morph', scheme: 'mantle',
  })
})

it('drops foreign and malformed options and leaves the playtest free of entry routing and private tokens', () => {
  const entry = new URL('https://beta.mira.cc/v/26.12.7/?forge=planets&room=secret&creator=secret&planet=constructor&volcano=invalid&hour=NaN&seed=999999&webgl=1&gfx=4')
  expect(Object.fromEntries(forgeRoute(entry.searchParams))).toEqual({ section: 'planets', planet: 'volcanic', volcano: 'breached-caldera' })
  expect(Object.fromEntries(copyLabVisitSwitches(entry, new URL('/', entry)).searchParams)).toEqual({ v: '26.12.7', webgl: '1', gfx: '4' })
})

it('forwards the UFO studies\' own selectors and nothing else', () => {
  expect(route('forge=ufo+studies&u.class=pyramid&u.style=opal-facets&u.craft=boomerang&u.mist=triangle&x=1&u.bad=%3Cscript%3E&u.unknown=1')).toEqual({
    section: 'ufo studies', 'u.class': 'pyramid', 'u.style': 'opal-facets', 'u.craft': 'boomerang', 'u.mist': 'triangle',
  })
  expect(route('forge=ufo+studies')).toEqual({ section: 'ufo studies' })
  expect(route('forge=ufo+studies&u.at=12.5&u.scale=1.235e%2B4')).toEqual({ section: 'ufo studies', 'u.at': '12.5', 'u.scale': '1.235e+4' })
})

it('opens one animal at the pose, detail, shapes and light asked for', () => {
  for (const forge of ['npcs', 'creatures']) expect(route('forge=' + forge + '&item=goat-billy&pose=looking-about&detail=far&shapes=phone&light=night&show=skeleton&room=secret')).toEqual({
    section: 'npcs', item: 'goat-billy', pose: 'looking-about', detail: 'far', shapes: 'phone', light: 'night', show: 'skeleton',
  })
  expect(route('forge=npcs&item=goat-billy&pose=%3Cscript%3E&detail=furthest')).toEqual({ section: 'npcs', item: 'goat-billy' })
})
