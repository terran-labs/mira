import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { effectiveMapLayers, LANDMARK_DEFAULT_COLORS, mapBases, mapLandmarks as roomLandmarks, mapMinorFeatures, shouldShowLandmark } from '../../shared/mapParams'
import type { Terrain } from '../../src/world/Terrain'
import type { CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import type { SpringCavePlacement } from '../../src/world/terrain/springCaveLayout'
import { MapCutaways, planCutaway } from '../../src/ui/mapCutaways'
import { mapCutaway, mapLandmarks, mapSanctums } from '../../src/ui/minimapLayers'
import { MapBases, planEntries } from '../../src/ui/mapBases'
import { BASE_ARCHETYPE_IDS } from '../../src/world/architecture/grammar'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { baseMap } from '../../src/world/architecture/baseMap'
import { withSpaceBaseDistrict } from '../../src/world/architecture/districtLayout'

const bore = {
  x: 470, z: 0, dirX: 1, dirZ: 0, length: 120, bend: 12, through: true,
  chamberWide: 0, chamberLong: 0, chamberHeight: 0, tunnelHalf: 10,
} as CavernPlacement

describe('Map passage plans', () => {
  it('keeps both through mouths on the plan and follows the bend across the seam', () => {
    for (const width of [96, 210]) {
      const { channels, chambers } = planCutaway(bore, 1000, width)
      const axis = channels[0].points
      expect(axis[0]).toEqual({ x: 0, z: 0 })
      expect(axis.at(-1)!.x).toBeCloseTo(bore.length * width / 1000)
      expect(axis.at(-1)!.z).toBeCloseTo(0)
      expect(axis.some(p => p.z > 0)).toBe(true)
      expect(chambers).toHaveLength(0)
    }
  })

  it('shows the side gallery, its pocket and the main chamber even at phone scale', () => {
    const plan = planCutaway({
      ...bore, through: false, bend: 0, chamberLong: 16, chamberWide: 12, chamberHeight: 9,
      branches: [{ startS: 60, startT: 0, dirS: 0, dirT: -1, length: 25, halfWidth: 4, height: 5, pocketRadius: 7, pocketHeight: 6 }],
    }, 1000, 96)
    const [main, fork] = plan.channels
    expect(fork.points[0].x).toBeGreaterThan(0)
    expect(fork.points[0].x).toBeLessThan(main.points.at(-1)!.x)
    expect(fork.points[0].z).toBe(0)
    expect(fork.points[1].z).toBeLessThan(0)
    for (const channel of plan.channels) expect(plan.chambers).toContainEqual(expect.objectContaining(channel.points.at(-1)!))
  })

  it('takes the short route from a spring mouth to a pool across the world seam', () => {
    const spring = { x: 490, z: 0, poolX: -490, poolZ: 0, halfWidth: 6, chamberRadius: 8 } as SpringCavePlacement
    const { chambers } = planCutaway(spring, 1000, 96)
    expect(chambers[0].x).toBeGreaterThan(0)
    expect(chambers[0].x).toBeLessThan(96 / 2)
  })
})

describe('Map base plans', () => {
  it.each(BASE_ARCHETYPE_IDS)('marks every way into a %s outside its star, pointing up the ramp', id => {
    const plan = withSpaceBaseDistrict(generateWorldSpaceBase(id, 1, 42)), yaw = 0.7
    const map = baseMap(plan, yaw)
    const c = Math.cos(yaw), s = Math.sin(yaw)
    // Every ramp that starts on the ground has an arrow at its foot or beside it, on the turned base.
    for (const p of plan.primitives) {
      if (p.kind !== 'ramp' || p.openTip || !p.groundEntry && p.points[0][1] > 1.5) continue
      const [toe, up] = p.points.map(([x, , z]) => ({ x: x * c + z * s, z: z * c - x * s }))
      const entry = map.entries.find(e => Math.hypot(e.x - toe.x, e.z - toe.z) < 15)
      expect(entry, 'a ramp the map leaves out').toBeDefined()
      if (Math.hypot(entry!.x - toe.x, entry!.z - toe.z) < 0.01) {
        expect((up.x - toe.x) * entry!.dx + (up.z - toe.z) * entry!.dz).toBeGreaterThan(0)
      }
    }
    for (const [width, star] of [[96, 5], [210, 6.4]]) {
      const marks = planEntries(map, width / 2048, star)
      expect(marks.length).toBeGreaterThan(0)
      for (const m of marks) expect(Math.hypot(m.x, m.z)).toBeGreaterThan(star)
    }
  })
})

describe('Map base roads', () => {
  const kinds = ['base', 'sanctuary'] as const
  const switches = [mapBases, roomLandmarks, mapMinorFeatures, mapLandmarks.base, mapLandmarks.sanctuary]
  const previous = switches.map(p => p.value)
  beforeEach(() => {
    vi.stubGlobal('window', {})
    vi.stubGlobal('Path2D', class { moveTo() {} lineTo() {} closePath() {} })
    for (const p of switches) params.set(p.def.id, true)
  })
  afterEach(() => {
    switches.forEach((p, i) => params.set(p.def.id, previous[i]))
    vi.unstubAllGlobals()
  })

  it.each(kinds)('come and go with the star of a %s, whichever switch is turned', kind => {
    const mark = { x: 0, z: 0, kind, base: { roads: [{ points: [{ x: 0, z: 0 }, { x: 40, z: 0 }], closed: false }], entries: [{ x: 60, z: 0, dx: -1, dz: 0 }] } }
    const terrain = { size: 2048, landmarks: () => [mark] } as unknown as Terrain
    const fills: unknown[] = []
    const ctx = new Proxy({ fillStyle: '', fill() { fills.push(this.fillStyle) } }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D
    const layer = new MapBases()
    layer.prepare(terrain, 210, 6)
    const drawn = () => { fills.length = 0; layer.draw(ctx, 0, 0, 2048, 0, 320, .77); return fills.length > 0 }
    const star = () => shouldShowLandmark(kind, effectiveMapLayers(false)) && mapLandmarks[kind].value
    expect(drawn(), 'every switch on').toBe(true)
    expect(fills).toEqual([LANDMARK_DEFAULT_COLORS[kind]])
    for (const p of switches) {
      params.set(p.def.id, false)
      expect(drawn(), `${p.def.id} off`).toBe(star())
      params.set(p.def.id, true)
    }
  })
})

describe('Map cave access', () => {
  const switches = [mapCutaway, mapLandmarks.grotto, mapSanctums, roomLandmarks]
  const previous = switches.map(p => p.value)
  const room = { connected: true, id: 1, players: new Map<number, { role?: string }>() }
  const mapSanctum = vi.fn(() => ({ x: 0, z: 0 }))
  const terrain = {
    size: 1000, landmarks: () => [{ feature: 'grotto', passage: { ...bore, chamberLong: 16, chamberWide: 12, chamberHeight: 9 } }], mapSanctum,
  } as unknown as Terrain
  const fills: unknown[] = []
  const ctx = new Proxy({
    fillStyle: '',
    fill() { fills.push(this.fillStyle) },
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) }) as unknown as CanvasRenderingContext2D
  let layer: MapCutaways
  const draw = () => {
    fills.length = 0
    layer.draw(ctx, 0, 0, terrain.size, 0, 320, .77)
    return fills.slice()
  }

  beforeEach(() => {
    room.connected = true
    room.players.clear()
    mapSanctum.mockClear()
    vi.stubGlobal('window', { miraNet: room })
    vi.stubGlobal('Path2D', class { moveTo() {} lineTo() {} arc() {} })
    for (const p of switches) params.set(p.def.id, true)
    layer = new MapCutaways()
    layer.prepare(terrain, 96)
  })
  afterEach(() => {
    switches.forEach((p, i) => params.set(p.def.id, previous[i]))
    vi.unstubAllGlobals()
  })

  it('shows passages before discovery with lighter cutaway fill (#748), respecting kind and room visibility', () => {
    const shown = draw()
    expect(shown.length).toBeGreaterThan(0)
    expect(shown).toContain('rgba(22, 17, 31, .65)')
    params.set(mapLandmarks.grotto.def.id, false)
    expect(draw()).toEqual([])
    params.set(mapLandmarks.grotto.def.id, true)
    params.set(roomLandmarks.def.id, false)
    expect(draw()).toEqual([])
  })

  it('never grants a sanctum from saved preferences, another player, or a stale creator role', () => {
    params.set(mapSanctums.def.id, false)
    const plain = draw()
    expect(plain.length).toBeGreaterThan(0)
    params.set(mapSanctums.def.id, true)
    room.players.set(2, { role: 'creator' })
    layer.refreshAccess(terrain)
    expect(mapSanctums.def.hidden).toBe(true)
    expect(mapSanctum).not.toHaveBeenCalled()
    expect(draw()).toEqual(plain)
    room.players.set(room.id, { role: 'creator' })
    layer.refreshAccess(terrain)
    expect(mapSanctums.def.hidden).toBe(false)
    expect(draw()).not.toEqual(plain)
    params.set(mapCutaway.def.id, false)
    expect(draw()).toEqual([])
    params.set(mapCutaway.def.id, true)
    params.set(mapLandmarks.grotto.def.id, false)
    expect(draw()).toEqual([])
    params.set(mapLandmarks.grotto.def.id, true)
    params.set(mapSanctums.def.id, false)
    expect(draw()).toEqual(plain)
    params.set(mapSanctums.def.id, true)
    room.connected = false
    expect(mapSanctums.def.hidden).toBe(true)
    expect(draw()).toEqual(plain)
    room.connected = true
    room.players.delete(room.id)
    expect(mapSanctums.def.hidden).toBe(true)
    expect(draw()).toEqual(plain)
  })
})
