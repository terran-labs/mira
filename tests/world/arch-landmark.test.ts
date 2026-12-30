/**
 * World arch on the map (#993): with the setting off there is no arch to list, so nothing of it
 * is drawn or pointed to. The terrain's landmarks() adds the arch only from worldArchSite().
 */
import { afterEach, expect, it, vi } from 'vitest'
import '../../src/ui/minimapLayers'
import '../../src/world/arch/farViewParams'
import { params } from '../../shared/params'
import { LANDMARK_DEFAULT_COLORS, landmarkTier } from '../../shared/mapParams'
import { worldArch } from '../../src/world/arch/params'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'

afterEach(() => params.set(worldArch.def.id, worldArch.def.default, 'preset'))

it('lists only usable arch settings and lets the confirmed creator raise the arch', () => {
  const room = { connected: false, id: 1, players: new Map([[1, { role: 'creator' }]]) }
  vi.stubGlobal('window', { miraNet: room })
  try {
    const arch = params.all().filter(({ def }) => def.id === 'world.arch' || def.id === 'hud.mapWorldArch' || def.id.startsWith('arch.'))
    const listed = () => arch.filter(({ def }) => !def.hidden).map(({ def }) => def.id)
    params.set(worldArch.def.id, false, 'preset')
    expect(listed()).toEqual([])
    room.connected = true
    expect(listed()).toEqual(['world.arch'])
    room.players.clear()
    expect(listed()).toEqual([])
    params.set(worldArch.def.id, true, 'preset')
    expect(listed()).toEqual(arch.map(({ def }) => def.id))
    expect(listed()).toEqual(expect.arrayContaining(['world.arch', 'arch.look', 'arch.farView', 'hud.mapWorldArch']))
  } finally { vi.unstubAllGlobals() }
})

it('gives no arch site while world.arch is off', () => {
  params.set(worldArch.def.id, false, 'preset')
  // The gate is read before the world is touched, so an empty stand-in is enough.
  expect(ProceduralTerrain.prototype.worldArchSite.call({} as ProceduralTerrain)).toBeNull()
})

it('is a major landmark with its own colour', () => {
  expect(landmarkTier('worldArch')).toBe(2)
  expect(LANDMARK_DEFAULT_COLORS.worldArch).toMatch(/^#[0-9a-f]{6}$/)
  const others = Object.entries(LANDMARK_DEFAULT_COLORS).filter(([kind]) => kind !== 'worldArch').map(([, colour]) => colour)
  expect(others).not.toContain(LANDMARK_DEFAULT_COLORS.worldArch)
})
