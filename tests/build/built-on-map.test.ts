/**
 * A base a player built can be found again (#542). A world is two kilometres across, and without a
 * mark the only way back is to remember it. What must stay true:
 *  - one place is one mark, however many pieces stand there, and it stays put while the place grows;
 *  - a place across the world's edge is one place, drawn where it stands;
 *  - the world search knows it as soon as it is built, and lets go of it once it is taken down.
 */
import { describe, expect, it } from 'vitest'
import { EMPTY_SAVE, PlacementCache, STOREY, type BuildPiece, type BuildSave, type BuildWorld } from '../../src/build/playerBase'
import { buildTileSize } from '../../src/build/tile'
import { WorldGuide } from '../../src/ui/finder/WorldGuide'
import { builtPlaces } from '../../src/world/architecture/baseMap'
import { Waypoint } from '../../src/world/guide/waypoint'
import type { Terrain, TerrainLandmark } from '../../src/world/Terrain'

const flat: BuildWorld = { look: 0, ground: () => 0 }
const SIZE = buildTileSize()
const piece = (id: number, k: string, x: number, z: number, more: Partial<BuildPiece> = {}): BuildPiece => ({ id, k, x, y: 0, z, r: 0, s: 1, g: 1, ...more })
const save = (...pieces: BuildPiece[]): BuildSave => ({ ...EMPTY_SAVE, n: pieces.length + 1, pieces })
const places = (...pieces: BuildPiece[]) => builtPlaces(new PlacementCache().placements(save(...pieces), flat), SIZE)

const terrace = piece(1, 'terrace', 100, 100)
const wayUp = piece(2, 'span', 50, 100, { x2: 87.5, y2: STOREY, z2: 100, g2: 0 })

describe('a base a player built, on the map', () => {
  it('is one mark for each place, which stays put while the place grows', () => {
    const grown = places(terrace, wayUp, piece(3, 'dome', 160, 100), piece(4, 'base-overpass', 100, 210), piece(5, 'spire', -700, -700))
    expect(grown.map(p => [p.x, p.z])).toEqual([[100, 100], [-700, -700]])
    expect(places(terrace).map(p => [p.x, p.z])).toEqual([[100, 100]])
  })

  it('points the way in: the arrow stands at the foot of the ramp and up it', () => {
    const [{ base }] = places(terrace, wayUp)
    expect(base.roads.length).toBe(1)
    expect(base.entries.length).toBe(1)
    expect(base.entries[0].x).toBeCloseTo(-50, 0)
    expect(base.entries[0].dx).toBeCloseTo(1, 3)
  })

  it('is no place when only a ramp, a gate, a jump or a fountain stands there', () => {
    expect(places(piece(1, 'span', 0, 0, { x2: 40, y2: STOREY, z2: 0, g2: 0 }), piece(2, 'gate', 300, 0), piece(3, 'kicker', 600, 0), piece(4, 'pool', 0, 500))).toEqual([])
  })

  it('is one place across the edge of the world, with its roads beside its mark', () => {
    const edge = SIZE / 2
    const found = places(piece(1, 'terrace', edge - 20, 0), piece(2, 'terrace', -edge + 30, 0), piece(3, 'ramp', -edge + 60, 0))
    expect(found.length).toBe(1)
    for (const { points } of found[0].base.roads) for (const p of points) expect(Math.hypot(p.x, p.z)).toBeLessThan(120)
  })
})

describe('a base a player built, in the world search', () => {
  it('is found as soon as it stands, and a marker to it is let go once it is taken down', () => {
    let marks: readonly TerrainLandmark[] = []
    const terrain = { size: SIZE, heightAt: () => 0, landmarks: () => marks } as unknown as Terrain
    const still = { active: false, update() {}, refresh() {} }
    const guide: WorldGuide = Object.assign(Object.create(WorldGuide.prototype), {
      waypoint: new Waypoint(() => {}), finder: still, chip: still, shell: { style: { setProperty() {} } }, at: { x: 0, y: 0, z: 0 },
      bots() {}, places: null, stale: false,
    })
    const tick = () => guide.update(1 / 60, { x: 0, y: 0, z: 0 }, 0, true, false, false)
    guide.setTerrain(terrain); tick()
    expect(guide.find('home')).toEqual([])

    marks = places(terrace, wayUp).map(p => ({ ...p, kind: 'base', built: true })); tick()
    const [mine] = guide.find('home')
    expect([mine.name, mine.x, mine.z]).toEqual(['Homemade base', 100, 100])
    guide.waypoint.toggle(mine, SIZE)
    marks = [...marks]; tick()
    expect(guide.waypoint.isPinned(mine), 'still there').toBe(true)
    marks = []; tick()
    expect(guide.waypoint.isPinned(mine), 'taken down').toBe(false)
  })
})
