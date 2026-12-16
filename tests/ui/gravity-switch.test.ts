import { expect, it, vi } from 'vitest'
import { params, worldGravity } from '../../shared/params'
import { planetGravity } from '../../src/world/planetFacts'
import { planetById } from '../../src/world/planetRecipes'
import { applyGravityPreset, selectedGravityPreset } from '../../src/ui/inspector/gravity'
import { buildTree } from '../../src/ui/inspector/model'

it('keeps the shared gravity slider immediately below Time of day in the first World section', () => {
  const time = { id: 'sun.timeOfDay', label: 'Time of day', scope: 'world', group: 'Sun', default: 12 } as const
  const seed = { id: 'world.seed', label: 'World seed', scope: 'world', group: 'World', default: 1 } as const
  const sections = buildTree([seed, time, worldGravity.def])
  const world = sections.find(section => section.id === 'world')
  expect(world?.parts[0]?.groups.flatMap(group => group.properties.map(def => def.id))).toEqual([time.id, worldGravity.def.id, seed.id])
  expect(sections.filter(section => section.tree.some(group => group.properties.includes(worldGravity.def))).map(section => section.id))
    .toEqual(['world'])
})

it('sets the existing registry only through the current room permission and preserves a custom value', () => {
  const previous = worldGravity.value
  const room = { locked: true, isHost: false, canEditWorld: false }
  vi.stubGlobal('window', { miraNet: room })
  const changed = vi.fn()
  const unsubscribe = params.onChange(changed)
  try {
    const id = worldGravity.def.id
    const custom = worldGravity.def.default - 0.01
    params.set(id, custom, 'remote')
    changed.mockClear()
    expect(selectedGravityPreset(worldGravity.value)).toBeUndefined()

    applyGravityPreset('mars')
    expect(worldGravity.value).toBe(custom)
    expect(changed).not.toHaveBeenCalled()

    room.locked = false
    room.canEditWorld = true
    applyGravityPreset('mars')
    expect(worldGravity.value).toBe(3.72)
    expect(selectedGravityPreset(worldGravity.value)).toBe('mars')
    expect(changed).toHaveBeenLastCalledWith(id, 3.72, 'local')

    applyGravityPreset('moon')
    expect(worldGravity.value).toBe(planetGravity(planetById('moon')!))
    expect(selectedGravityPreset(worldGravity.value)).toBe('moon')
    expect(changed).toHaveBeenLastCalledWith(id, worldGravity.value, 'local')

    applyGravityPreset('earth')
    expect(worldGravity.value).toBe(worldGravity.def.default)
    expect(selectedGravityPreset(worldGravity.value)).toBe('earth')
  } finally {
    unsubscribe()
    params.set(worldGravity.def.id, previous, 'remote')
    vi.unstubAllGlobals()
  }
})
