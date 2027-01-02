import { describe, expect, it } from 'vitest'
import { buildTree, exportDefs, exportSection, exportWorld, fraction, limits, parseWorld, pasteSummary, show, type PropertyDef } from '../../src/ui/inspector/model'

const def = (id: string, group: string, scope: 'world' | 'client', value: number | boolean, min?: number, max?: number, step?: number): PropertyDef => ({ id, label: id, group, scope, default: value, min, max, step })
const DEFS = [
  def('world.seed', 'World', 'world', 1, 1, 999999, 1), def('sun.timeOfDay', 'Sun', 'world', 16.5, 0, 24, 0.01), def('sky.sunDisc', 'Sky', 'world', true),
  def('bots.count', 'Bots', 'world', 0, 0, 8, 1), def('buggy.grip', 'Buggy', 'world', 1, 0, 2, 0.01), def('camera.sensitivity', 'Camera', 'client', 1, 0.1, 4, 0.1),
  def('novel.thing', 'Brand new group', 'world', 3, 0, 9, 1), def('novel.mine', 'Another new group', 'client', false),
]
const values = new Map<string, number | boolean>(DEFS.map(d => [d.id, d.default]))

describe('the inspector tree', () => {
  const tree = buildTree(DEFS)
  it('puts every property in exactly one logical section', () => {
    expect(tree.map(s => s.id)).toEqual(['game', 'world', 'performance'])
    expect(tree[0].title).toBe('Game')
    expect(tree.reduce((n, s) => n + s.count, 0)).toBe(DEFS.length)
    expect(tree.find(s => s.id === 'world')!.tree.map(g => g.name)).toContain('Sky')
  })
  it('finds a home for groups nobody listed, by who they affect', () => {
    expect(tree.find(s => s.id === 'world')!.tree.map(g => g.name)).toEqual(['Sun', 'World', 'Sky', 'Buggy', 'Bots', 'Brand new group'])
    expect(tree.find(s => s.id === 'performance')!.tree.map(g => g.name)).toEqual(['Camera', 'Another new group'])
    expect(tree.find(s => s.id === 'world')!.parts.at(-1)!.title).toBe('Brand new group')
  })
  it('places Time of day first in World above Gravity without duplicating it in Sun', () => {
    const ordered = buildTree([
      def('world.gravity', 'World', 'world', 9.81, 0, 30, 0.01),
      def('world.seed', 'World', 'world', 1, 1, 999999, 1),
      def('sun.dayLength', 'Sun', 'world', 600),
      def('sun.timeOfDay', 'Sun', 'world', 16.5, 0, 24, 0.01),
    ])
    const world = ordered.find(s => s.id === 'world')!
    const thisWorld = world.parts.find(p => p.title === 'This world')!
    const weather = world.parts.find(p => p.title === 'Time and weather')!
    expect(thisWorld.groups.flatMap(g => g.properties.map(p => p.id))).toEqual(['sun.timeOfDay', 'world.gravity', 'world.seed'])
    expect(weather.groups.flatMap(g => g.properties.map(p => p.id))).toEqual(['sun.dayLength'])
  })
  it('nests game and sky groups without duplicating or changing their scopes', () => {
    const groups = ['Game', 'Tag', 'Tag beams', 'Zorb', 'Sun', 'Sky', 'Weather']
    const tree = buildTree(groups.map((group, i) => def(`nested.${i}`, group, 'world', 1)))
    const world = tree.find(s => s.id === 'world')!
    expect(world.parts.map(p => [p.title, p.groups.map(g => g.name)])).toEqual([['Time and weather', ['Sun', 'Sky', 'Weather']], ['Players', ['Zorb']], ['Gear', ['Tag beams']], ['Modes and rules', ['Game', 'Tag']]])
    expect(tree.flatMap(s => s.tree.flatMap(g => g.properties)).every(p => p.scope === 'world')).toBe(true)
    expect(tree.reduce((n, s) => n + s.count, 0)).toBe(groups.length)
  })
  it('keeps original group names and search aliases when folding World settings together', () => {
    const moved = [
      ['Players', 'Vehicle'], ['Players', 'Rey'], ['Characters', 'Chime'],
      ['Characters', 'World: Animals'], ['Characters', 'Water: Whale Sharks'],
      ['Water', 'Water: Seafloor'], ['Water', 'Water: Sky floor'],
    ]
    const world = buildTree(moved.map(([, group], i) => def(`moved.${i}`, group, 'world', 1))).find(s => s.id === 'world')!
    expect(world.parts.map(p => p.title)).toEqual(['Water', 'Players', 'Characters'])
    for (const [i, [title, group]] of moved.entries()) {
      const part = world.parts.find(p => p.title === title)!
      expect(part.groups.find(g => g.name === group)?.properties.map(d => d.id)).toEqual([`moved.${i}`])
      if (title === 'Players') expect(part.aliases.split(' ')).toEqual(expect.arrayContaining(['vehicles', 'characters']))
    }
  })
  it('states the limits of each in plain words', () => {
    expect(limits(DEFS[1])).toBe('0 to 24 · default 16.5 · shared with everyone in the room')
    expect(limits(DEFS[2])).toBe('on or off · default on · shared with everyone in the room')
    expect(limits(DEFS[5])).toBe('0.1 to 4 · default 1 · yours only')
    expect(fraction(DEFS[1], 12)).toBe(0.5); expect(fraction(DEFS[2], true)).toBeNull()
    expect(show(16.5, DEFS[1])).toBe('16.5'); expect(show(3, DEFS[3])).toBe('3'); expect(show(false)).toBe('off')
  })
})

describe('a world as JSON', () => {
  it('writes out every shared property and no personal one, and reads itself back', () => {
    const json = exportWorld(DEFS, id => values.get(id))
    expect(json.mira).toBe('world'); expect(Object.keys(json.values)).not.toContain('camera.sensitivity'); expect(json.values['sun.timeOfDay']).toBe(16.5)
    const back = parseWorld(JSON.stringify(json), DEFS)
    expect(back.ok && back.entries.length).toBe(6); expect(back.ok && back.skipped).toEqual([])
  })
  it('pulls numbers inside their limits and says so', () => {
    const result = parseWorld('{"mira":"world","version":1,"values":{"sun.timeOfDay":99,"bots.count":-4,"world.seed":7}}', DEFS)
    expect(result.ok && result.entries).toEqual([{ id: 'sun.timeOfDay', value: 24, adjusted: true }, { id: 'bots.count', value: 0, adjusted: true }, { id: 'world.seed', value: 7, adjusted: false }])
    expect(result.ok && pasteSummary(result)).toBe('3 properties pasted, 2 pulled inside limits.')
  })
  it('still pastes a world copied before the rename', () => {
    const result = parseWorld('{"syn3h":"world","version":1,"values":{"bots.count":2}}', DEFS) // rename-keep
    expect(result.ok && result.entries).toEqual([{ id: 'bots.count', value: 2, adjusted: false }])
  })
  it('leaves out what it does not know, wrong kinds, and personal settings in a world', () => {
    const result = parseWorld('{"values":{"made.up":1,"sky.sunDisc":"yes","sun.timeOfDay":"noon","camera.sensitivity":3,"bots.count":2}}', DEFS)
    expect(result.ok && result.entries).toEqual([{ id: 'bots.count', value: 2, adjusted: false }])
    expect(result.ok && result.skipped.map(s => s.id)).toEqual(['made.up', 'sky.sunDisc', 'sun.timeOfDay', 'camera.sensitivity'])
  })
  it('accepts a bare object of values, and a personal section only when allowed', () => {
    expect(parseWorld('{"bots.count":3}', DEFS).ok).toBe(true)
    const you = buildTree(DEFS).find(s => s.id === 'performance')!, json = JSON.stringify(exportSection(you, id => values.get(id)))
    const refused = parseWorld(json, DEFS); expect(refused.ok).toBe(false)
    const allowed = parseWorld(json, DEFS, { personal: true }); expect(allowed.ok && allowed.entries.map(e => e.id)).toEqual(['camera.sensitivity', 'novel.mine'])
  })
  it('refuses what is not a world, without throwing', () => {
    for (const text of ['', 'hello', '[]', '42', 'null', '{"mira":"world"}', '{"values":{}}']) expect(parseWorld(text, DEFS).ok).toBe(false)
    expect(parseWorld('{"values":{"__proto__":{"x":1},"constructor":2}}', DEFS).ok).toBe(false)
  })
  it('exports and applies scoped setting subsets safely', () => {
    const soundDefs = [
      def('camera.sensitivity', 'Camera', 'client', 1, 0.1, 4, 0.1),
      def('novel.mine', 'Another new group', 'client', false),
    ]
    const exported = exportDefs('performance/Camera', [soundDefs[0]], id => (id === 'camera.sensitivity' ? 2.5 : undefined))
    expect(exported).toEqual({ mira: 'section', version: 1, section: 'performance/Camera', values: { 'camera.sensitivity': 2.5 } })

    const bare = parseWorld('{"camera.sensitivity":2.5,"bots.count":4}', soundDefs, { personal: true })
    expect(bare.ok).toBe(true)
    if (bare.ok) {
      expect(bare.kind).toBe('section')
      expect(bare.entries).toEqual([{ id: 'camera.sensitivity', value: 2.5, adjusted: false }])
      expect(bare.skipped.map(entry => entry.id)).toEqual(['bots.count'])
    }

    const explicitWorld = parseWorld('{"mira":"world","version":1,"values":{"camera.sensitivity":2.5}}', soundDefs, { personal: true })
    expect(explicitWorld.ok).toBe(false)

    const mismatch = parseWorld('{"sun.timeOfDay":12}', soundDefs, { personal: true })
    expect(mismatch).toEqual({ ok: false, why: 'Nothing in that JSON can be pasted here.' })
  })
})

it('groups large settings values using the device locale', () => {
  expect(show(4800, { step: 48 })).toBe(new Intl.NumberFormat().format(4800))
})
