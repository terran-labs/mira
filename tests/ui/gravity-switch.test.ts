import { expect, it, vi } from 'vitest'
import { params, worldAtmosphere, worldGravity } from '../../shared/params'
import { densityPresets, formatAtmosphere, gravityPresets } from '../../src/ui/inspector/gravity'
import { buildTree, fraction, heavyLeft, shownValue, storedValue } from '../../src/ui/inspector/model'
import { defaultOf } from '../../src/ui/inspector/defaults'

it('orders four planet choices from strongest to weakest with matching units', () => {
  expect(gravityPresets.ids.map(id => {
    const { label, caption, value } = gravityPresets.choices[id]
    return [label + caption, value]
  })).toEqual([['Jupiter (2.53 g)', 24.79], ['Earth (1 g)', 9.81], ['Mars (0.38 g)', 3.72], ['Moon (0.17 g)', 1.62]])
  expect(densityPresets.ids.map(id => {
    const { label, value } = densityPresets.choices[id]
    return [label, formatAtmosphere(value)]
  })).toEqual([['Venus', '3.00 atm'], ['Earth', '1.00 atm'], ['Mars', '0.32 atm'], ['Moon', '0.00 atm']])
  expect(formatAtmosphere(1.2)).toBe('1.20 atm')
})

it('places the maximum on the left and keeps custom values in physical units', () => {
  for (const { def } of [worldGravity, worldAtmosphere]) {
    expect(heavyLeft(def.id)).toBe(true)
    expect(fraction(def, def.max!)).toBe(0)
    expect(fraction(def, def.min!)).toBe(1)
    expect(fraction(def, defaultOf(def))).toBeCloseTo((def.max! - def.default) / (def.max! - def.min!))
    expect(storedValue(def, shownValue(def, 1.234))).toBe(1.234)
  }
  expect(heavyLeft('sun.timeOfDay')).toBe(false)
  expect(gravityPresets.selected(0.81)).toBeUndefined()
  expect(densityPresets.selected(2)).toBeUndefined()
})

it('round-trips the heavy stops through a room snapshot and resets both to Earth', () => {
  const previous = params.snapshot()
  vi.stubGlobal('window', {})
  try {
    gravityPresets.apply('jupiter')
    densityPresets.apply('venus')
    const saved = JSON.stringify(params.snapshot('world', true))
    for (const { def } of [worldGravity, worldAtmosphere]) params.set(def.id, defaultOf(def), 'local')
    expect(gravityPresets.selected(worldGravity.value)).toBe('earth')
    expect(densityPresets.selected(worldAtmosphere.value)).toBe('earth')
    params.applySnapshot(JSON.parse(saved), 'remote')
    expect(gravityPresets.selected(worldGravity.value)).toBe('jupiter')
    expect(densityPresets.selected(worldAtmosphere.value)).toBe('venus')
  } finally {
    params.applySnapshot(previous)
    vi.unstubAllGlobals()
  }
})

it('keeps gravity and atmospheric density together below Time of day in the first World section', () => {
  const time = { id: 'sun.timeOfDay', label: 'Time of day', scope: 'world', group: 'Sun', default: 12 } as const
  const seed = { id: 'world.seed', label: 'World seed', scope: 'world', group: 'World', default: 1 } as const
  const sections = buildTree([seed, worldAtmosphere.def, time, worldGravity.def])
  const world = sections.find(section => section.id === 'world')
  expect(world?.parts[0]?.groups.flatMap(group => group.properties.map(def => def.id))).toEqual([time.id, worldGravity.def.id, worldAtmosphere.def.id, seed.id])
  expect(sections.filter(section => section.tree.some(group => group.properties.includes(worldGravity.def))).map(section => section.id))
    .toEqual(['world'])
})

it('sets the existing registry only through the current room permission and preserves a custom value', () => {
  const previous = worldGravity.value, previousDensity = worldAtmosphere.value
  const room = { locked: true, isHost: false, canEditWorld: false }
  vi.stubGlobal('window', { miraNet: room })
  const changed = vi.fn()
  const unsubscribe = params.onChange(changed)
  try {
    const id = worldGravity.def.id
    const custom = worldGravity.def.default - 0.01
    params.set(id, custom, 'remote')
    changed.mockClear()
    expect(gravityPresets.selected(worldGravity.value)).toBeUndefined()

    gravityPresets.apply('mars')
    expect(worldGravity.value).toBe(custom)
    expect(changed).not.toHaveBeenCalled()

    params.set(worldAtmosphere.def.id, 0.56, 'remote')
    densityPresets.apply('mars')
    expect(worldAtmosphere.value).toBe(0.56)
    expect(densityPresets.selected(worldAtmosphere.value)).toBeUndefined()

    room.locked = false
    room.canEditWorld = true
    gravityPresets.apply('mars')
    expect(worldGravity.value).toBe(3.72)
    expect(gravityPresets.selected(worldGravity.value)).toBe('mars')
    expect(changed).toHaveBeenLastCalledWith(id, 3.72, 'local')

    gravityPresets.apply('moon')
    expect(worldGravity.value).toBe(1.62)
    expect(gravityPresets.selected(worldGravity.value)).toBe('moon')
    expect(changed).toHaveBeenLastCalledWith(id, worldGravity.value, 'local')

    for (const preset of densityPresets.ids) {
      densityPresets.apply(preset)
      expect(densityPresets.selected(worldAtmosphere.value)).toBe(preset)
      expect(changed).toHaveBeenLastCalledWith(worldAtmosphere.def.id, worldAtmosphere.value, 'local')
    }
    expect(densityPresets.selected(0.32)).toBe('mars')
    gravityPresets.apply('earth')
    expect(worldGravity.value).toBe(worldGravity.def.default)
    expect(gravityPresets.selected(worldGravity.value)).toBe('earth')
  } finally {
    unsubscribe()
    params.set(worldAtmosphere.def.id, previousDensity, 'remote')
    params.set(worldGravity.def.id, previous, 'remote')
    vi.unstubAllGlobals()
  }
})
