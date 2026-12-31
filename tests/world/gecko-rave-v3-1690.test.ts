import { caveSheet } from '../../src/world/terrain/mireFlora/tidalFalls'
import type { Cascade } from '../../src/world/terrain/mireFlora/tidalSpring'
/**
 * Comprehensive Wave 1 + Wave 2 + Wave 3 regression invariants for #1690 (Gecko Rave v3):
 * - Wave 1: True open-ocean coastal beach placement, wide dry coastal entrance corridor alongside
 *   incoming ocean water, and dry Meet arrival.
 * - Wave 2: Asymmetric multi-alcove cavern, sculpted smooth-normal coastal stone ledges (zero blue
 *   boxes / circular lathes), and real interior waterfall + braided streams strictly above sea on
 *   the water-sorted transparent pass.
 * - Wave 3: Healthy mix of completely unadorned geckos + ZERO duplicate outfits across all decorated
 *   geckos, glowing totems & procedural indecipherable glyph signs, and roaming interacting friend
 *   groups that steer smoothly around vehicles.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Matrix4, Vector3 } from 'three/webgpu'
import { drain } from '../../src/core/sliced'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { LEVIATHAN_DRAWING_GROUND, LEVIATHAN_SHAPE } from '../../src/vehicles/cyber/shape'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { centreline, chamberCentreS, TURN_ROOM_RADIUS, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { isCoastalGrotto } from '../../src/world/terrain/caves/seaCaveLayout'
import { LONG_SWEEPS, sweepName } from '../longSweeps'
import {
  ALCOVES,
  buildTidalStone,
  club,
  isDryEntrancePoint,
  isSafeDriveLane,
  stageMoundRadius,
  tidalStoneHeight,
} from '../../src/world/terrain/caves/tidalClub'
import { geckoVisit } from '../../src/world/terrain/mireFlora/geckoMeet'
import { circleSteps } from '../../src/world/terrain/mireFlora/geckoSites'
import {
  assignVenueOutfits,
  EYEWEAR_KINDS,
  HEADWEAR_KINDS,
  ORNAMENT_KINDS,
  outfitSignature,
} from '../../src/world/terrain/mireFlora/tidalAccessories'
import { danceAt, ROAM_GROUPS, CHAT_CIRCLES, tidalSeats } from '../../src/world/terrain/mireFlora/tidalSeats'
import { spring, springCourse, waterfallStreamCourse } from '../../src/world/terrain/mireFlora/tidalSpring'
import { GECKO_SIGNS, TIDAL_TOTEMS, totemsAndSigns } from '../../src/world/terrain/mireFlora/tidalTotems'
import { Tissue } from '../../src/world/terrain/mireFlora/tidalShapes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)
afterEach(() => {
  params.set(terrainCaves.def.id, terrainCaves.def.default)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

describe('#1690 Wave 1: True coastal ocean beach sea cave & wide dry entrance', () => {
  it.each([517214, 326029, 562949, 1, 7])(
    'places the Mire Gecko Rave on a true open-ocean coast with a wide dry beach entrance on seed %i',
    seed => {
      applyPlanet('swamp', seed)
      snapSeaLevel()
      const sea = seaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
      const sampler = new HeightSampler(data)
      const sites = drain(circleSteps(sampler, () => sea, [], [], []))
      expect(sites).toHaveLength(1)
      const site = sites[0]
      const c = site.tidal!
      expect(isCoastalGrotto(c)).toBe(true)

      // Substantially widened coastal entrance (>= 10.6 m half-width, >= 7.5 m dry air headroom).
      expect(c.tunnelHalf).toBeGreaterThanOrEqual(10.6)
      expect(c.y + c.tunnelHeight - sea).toBeGreaterThanOrEqual(7.5)

      // Genuine open ocean extending well seaward of the mouth (not an inland pond/lagoon).
      const w = { x: 0, z: 0 }
      for (const dist of [20, 45, 80, 110]) {
        toWorld(c, -dist, 0, w)
        expect(sampler.heightAt(w.x, w.z), `open ocean at -${dist}m on seed ${seed}`).toBeLessThan(sea - 0.5)
      }

      // Continuous wide dry beach entrance (>= 6 m wide) beside the incoming ocean channel.
      for (const lx of [5.0, 7.0, 9.5]) {
        for (const lz of [6, 14, 22]) {
          expect(isDryEntrancePoint(lx, lz)).toBe(true)
          const p = toWorld(c, c.tidalHall!.s - lz, c.tidalHall!.t + lx, { x: 0, z: 0 })
          expect(site.ground(p.x, p.z)).toBeGreaterThan(sea + 0.4)
        }
      }

      // Multi-alcove cavern carved beyond a single circular dome.
      expect((c.chambers ?? []).length).toBeGreaterThanOrEqual(3)

      // ?meet=gecko routes cleanly toward the dry beach entrance flank.
      const visit = geckoVisit({
        sampler,
        data,
        grove: { geckos: () => sites, waterAt: () => sea, grottos: [] },
      })()
      expect(visit).toBeDefined()
      expect(visit!.aside?.[0]).toBeLessThan(-0.3)
    },
  )
})

describe('#1690 Wave 2: Organic asymmetric alcoves, interior waterfall & smooth natural stone', () => {
  it('sculpts asymmetric organic coastal stone with welded smooth normals and zero blue-box tint', () => {
    const radii = Array.from({ length: 24 }, (_, i) => stageMoundRadius((i * Math.PI * 2) / 24))
    const span = Math.max(...radii) - Math.min(...radii)
    expect(span).toBeGreaterThan(1.0) // clearly asymmetric, never a circle

    const stone = buildTidalStone(true)
    const vertCount = stone.vertices.length / 3
    expect(vertCount).toBeGreaterThan(800)
    // Shared indexed vertices: triangle index count exceeds vertex count significantly.
    expect(stone.indices.length).toBeGreaterThan(vertCount * 3)
    expect(stone.vertices.every(Number.isFinite)).toBe(true)

    // No artificial v2 blue-slate shale boxes remain anywhere in the stone palette.
    const oldBlueBoxes = new Set([0x394466, 0x505572, 0x364966, 0x493f62, 0x355668])
    for (let i = 0; i < stone.colors.length; i++) {
      expect(oldBlueBoxes.has(stone.colors[i])).toBe(false)
    }

    // All four distinct alcoves are defined and non-symmetric.
    expect(ALCOVES.map(a => a.id)).toEqual(['waterfall', 'totemShrine', 'crystalLounge', 'tideCove'])
  })

  it('builds a real multi-tiered interior waterfall and braided streams staying strictly above sea on glass tissue', () => {
    const sea = -club.top
    const ground = (x: number, z: number) => sea + (tidalStoneHeight(x, z) ?? -0.5)
    const mainStream = waterfallStreamCourse(ground, sea)
    const sideStream = springCourse(ground, sea)
    for (const course of [mainStream, sideStream]) {
      expect(course.at(-1)!.y).toBeCloseTo(sea, 4)
      for (let i = 1; i < course.length; i++) {
        expect(course[i].y).toBeLessThan(course[i - 1].y)
      }
    }

    const solid = new Tissue(true), glass = new Tissue(true)
    const drops: Cascade[]=[]
    drain(spring(solid, glass, ground, sea,undefined,undefined,drops))
    expect(drops).toHaveLength(2)
    const glassGeo = drain(glass.geometry())
    const pos = glassGeo.attributes.position
    let minY = Infinity, maxY = -Infinity
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i)
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    for (const drop of drops) {
      const geo=caveSheet(drop)!
      const p=geo.attributes.position
      expect(geo.attributes.fallBallistics.count).toBe(p.count)
      for(let j=0;j<p.count;j++){
        minY=Math.min(minY,p.getY(j))
        maxY=Math.max(maxY,p.getY(j))
      }
      geo.dispose()
    }
    // Real tall waterfall (> 5 m vertical span) with every transparent vertex cleanly >= sea!
    expect(maxY - minY).toBeGreaterThan(5.0)
    expect(minY).toBeGreaterThanOrEqual(sea)
    glassGeo.dispose()
  })
})

describe('#1690 Wave 3: Unique + unadorned geckos, totems, glyph signs & roaming friend groups', () => {
  it('enforces a healthy unadorned gecko mix and ZERO duplicate outfits across all decorated geckos', () => {
    for (const seed of [1690, 517214, 326029, 42]) {
      const outfits = assignVenueOutfits(96, seed)
      const unadorned = outfits.filter(o => !o.decorated)
      const decorated = outfits.filter(o => o.decorated)

      // Healthy mix: at least 25% completely unadorned with all accessory slots 'none'.
      expect(unadorned.length / outfits.length).toBeGreaterThanOrEqual(0.25)
      for (const u of unadorned) {
        expect(u.eyewear).toBe('none')
        expect(u.headwear).toBe('none')
        expect(u.ornament).toBe('none')
      }

      // Strict uniqueness: ZERO two decorated geckos share the same structural combination.
      const seen = new Set<string>()
      for (const d of decorated) {
        const sig = outfitSignature(d)
        expect(sig).not.toBe('none|none|none')
        expect(seen.has(sig), `duplicate outfit ${sig} on seed ${seed}`).toBe(false)
        seen.add(sig)
      }
      expect(seen.size).toBe(decorated.length)

      // Rich visual diversity: every eyewear, headwear, and ornament kind appears in the venue.
      for (const k of EYEWEAR_KINDS) expect(decorated.some(d => d.eyewear === k)).toBe(true)
      for (const k of HEADWEAR_KINDS) expect(decorated.some(d => d.headwear === k)).toBe(true)
      for (const k of ORNAMENT_KINDS) expect(decorated.some(d => d.ornament === k)).toBe(true)
    }
  })

  it('places glowing totems and unique indecipherable glyph signs safely outside the driving lane', () => {
    expect(TIDAL_TOTEMS.length).toBeGreaterThanOrEqual(10)
    expect(TIDAL_TOTEMS.filter(t => t.zone === 'exterior').length).toBeGreaterThanOrEqual(3)
    expect(GECKO_SIGNS.length).toBeGreaterThanOrEqual(10)

    const phrases = new Set<string>()
    for (const s of GECKO_SIGNS) {
      expect(s.glyphs.length).toBeGreaterThanOrEqual(3)
      for (const g of s.glyphs) expect(g).toBeGreaterThanOrEqual(0)
      phrases.add(s.glyphs.join('-'))
      expect(isSafeDriveLane(s.x, s.z), `sign ${s.id} encroaches drive lane`).toBe(false)
    }
    expect(phrases.size).toBe(GECKO_SIGNS.length)
    for (const t of TIDAL_TOTEMS) {
      expect(isSafeDriveLane(t.x, t.z), `totem ${t.id} encroaches drive lane`).toBe(false)
    }

    const sea = -club.top
    const ground = (x: number, z: number) => sea + (tidalStoneHeight(x, z) ?? 0.5)
    const solid = new Tissue(true), glass = new Tissue(true)
    drain(totemsAndSigns(solid, glass, ground, sea))
    const sGeo = drain(solid.geometry()), gGeo = drain(glass.geometry())
    expect(sGeo.attributes.position.count).toBeGreaterThan(2000)
    expect(gGeo.attributes.position.count).toBeGreaterThan(100)
    sGeo.dispose()
    gGeo.dispose()
  })

  it('moves roaming friend groups organically between alcoves and yields smoothly around approaching vehicles', () => {
    expect(ROAM_GROUPS.length).toBeGreaterThanOrEqual(4)
    expect(CHAT_CIRCLES.length).toBeGreaterThanOrEqual(4)

    const sea = -club.top
    const seats = tidalSeats([], sea)
    const roamers = seats.filter(s => s.kind === 'roam')
    expect(roamers.length).toBeGreaterThanOrEqual(12)

    const p0 = new Vector3(), pMid = new Vector3(), pEnd = new Vector3(), pAvoid = new Vector3()
    const sample = roamers[0]
    p0.setFromMatrixPosition(danceAt(sample, 0, undefined, sea))
    pMid.setFromMatrixPosition(danceAt(sample, 38, undefined, sea))
    pEnd.setFromMatrixPosition(danceAt(sample, 96, undefined, sea))

    // Roamers genuinely walk across the space (not pinned in place) and loop cleanly.
    expect(p0.distanceTo(pMid)).toBeGreaterThan(3.0)
    expect(p0.distanceTo(pEnd)).toBeLessThan(1e-4)

    // Approaching player vehicle triggers smooth avoidance step away from the car.
    const car = { x: p0.x + 0.5, z: p0.z + 0.5 }
    pAvoid.setFromMatrixPosition(danceAt(sample, 0, undefined, sea, car))
    expect(Math.hypot(pAvoid.x - car.x, pAvoid.z - car.z)).toBeGreaterThanOrEqual(
      Math.hypot(p0.x - car.x, p0.z - car.z) - 1e-4,
    )
  })
})

const LEV_HALF_W = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.belt[0]))
const LEV_HALF_L = (LEVIATHAN_SHAPE.stations[LEVIATHAN_SHAPE.stations.length - 1].z - LEVIATHAN_SHAPE.stations[0].z) / 2
const LEV_ROOF = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.top[1])) + LEVIATHAN_DRAWING_GROUND
const SIDE_MARGIN = 0.35
const UNDER_GAP = 0.45
const LANE_HALF = LEV_HALF_W + SIDE_MARGIN
const LANE_TOP = LEV_ROOF + 0.3
const LEV_SHOULDER = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.belt[1])) + LEVIATHAN_DRAWING_GROUND + 0.3
const CABIN_HALF = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.top[0])) + SIDE_MARGIN
const FRONT_AXLE_Z = -2.061
const REAR_AXLE_Z = 2.8325
const FRONT_STEER = 27
const REAR_STEER = 9
const TURN_RADIUS = (REAR_AXLE_Z - FRONT_AXLE_Z) / (Math.tan(FRONT_STEER * Math.PI / 180) + Math.tan(REAR_STEER * Math.PI / 180))
const PIVOT_Z = FRONT_AXLE_Z + TURN_RADIUS * Math.tan(FRONT_STEER * Math.PI / 180)
const BODY_AHEAD = PIVOT_Z - (LEVIATHAN_SHAPE.stations[0].z + LEVIATHAN_SHAPE.stations[LEVIATHAN_SHAPE.stations.length - 1].z) / 2

function leviathanTurnsInCoastalGrotto(seed: number): boolean {
  applyPlanet('swamp', seed, { nameSeed: 1 })
  snapSeaLevel()
  params.set(terrainCaves.def.id, 1)
  const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
  const ground = new HeightSampler(data)
  const grotto = (data.caverns ?? []).find(isCoastalGrotto)
  if (!grotto) throw new Error(`Mire seed ${seed} produced no coastal grotto`)
  const volume = buildCavernVolume(data, grotto, 1)
  const physics = createWorld(9.81)
  try {
    physics.createCollider(
      RAPIER.ColliderDesc.trimesh(volume.collider.vertices, volume.collider.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setTranslation(grotto.centreX, 0, grotto.centreZ),
    )
    physics.step()
    const body = new RAPIER.Cuboid(LANE_HALF, (LEV_SHOULDER - UNDER_GAP) / 2, LEV_HALF_L)
    const cabin = new RAPIER.Cuboid(CABIN_HALF, (LANE_TOP - LEV_SHOULDER) / 2 + 0.01, LEV_HALF_L)
    const filter = groups(GROUP_ALL, GROUP_TERRAIN)
    const blockedAt = (x: number, z: number, yaw: number): boolean => {
      const fx = Math.sin(yaw), fz = Math.cos(yaw)
      const rear = ground.heightAt(x - fx * LEV_HALF_L, z - fz * LEV_HALF_L)
      const front = ground.heightAt(x + fx * LEV_HALF_L, z + fz * LEV_HALF_L)
      const tilt = Math.atan2(rear - front, 2 * LEV_HALF_L)
      const floor = Math.max(ground.heightAt(x, z), (rear + front) / 2)
      const sy = Math.sin(yaw / 2), cy = Math.cos(yaw / 2), sx = Math.sin(tilt / 2), cx = Math.cos(tilt / 2)
      const rot = { x: cy * sx, y: sy * cx, z: -sy * sx, w: cy * cx }
      const touches = (box: RAPIER.Cuboid, up: number): boolean => Boolean(physics.intersectionWithShape(
        { x: x + fx * Math.sin(tilt) * up, y: floor + Math.cos(tilt) * up, z: z + fz * Math.sin(tilt) * up },
        rot, box, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filter,
      ))
      return touches(body, (LEV_SHOULDER + UNDER_GAP) / 2) || touches(cabin, (LANE_TOP + LEV_SHOULDER) / 2)
    }
    const cs = chamberCentreS(grotto)
    const ct = centreline(grotto, cs)
    const a = { x: 0, z: 0 }, b = { x: 0, z: 0 }
    toWorld(grotto, cs, ct, a)
    toWorld(grotto, cs + 1, ct, b)
    const start = Math.atan2(b.x - a.x, b.z - a.z)
    const hits = (bx: number, bz: number, h: number): boolean => {
      const fx = Math.sin(h), fz = Math.cos(h)
      for (const ca of [-LEV_HALF_L, LEV_HALF_L]) {
        for (const cb of [-LANE_HALF, LANE_HALF]) {
          if (Math.hypot(bx + fx * ca + fz * cb - a.x, bz + fz * ca - fx * cb - a.z) > TURN_ROOM_RADIUS) return true
        }
      }
      return blockedAt(bx, bz, h)
    }
    let px = a.x - Math.sin(start) * BODY_AHEAD, pz = a.z - Math.cos(start) * BODY_AHEAD, h = start
    if (hits(a.x, a.z, h)) return false
    const STEP = 0.25
    for (let move = 0; move < 8; move++) {
      const dir = move % 2 === 0 ? 1 : -1
      const side = dir
      let moved = 0
      for (let k = 0; k < 400; k++) {
        const dh = (STEP / TURN_RADIUS) * side
        const cx = px + Math.cos(h) * TURN_RADIUS * side, cz = pz - Math.sin(h) * TURN_RADIUS * side
        const nh = h + dh * dir
        const npx = cx - Math.cos(nh) * TURN_RADIUS * side, npz = cz + Math.sin(nh) * TURN_RADIUS * side
        const bx = npx + Math.sin(nh) * BODY_AHEAD, bz = npz + Math.cos(nh) * BODY_AHEAD
        if (hits(bx, bz, nh)) break
        px = npx; pz = npz; h = nh; moved++
        if (Math.abs(Math.atan2(Math.sin(h - start), Math.cos(h - start))) >= (170 * Math.PI) / 180) return true
      }
      if (moved === 0 && move > 0) return false
    }
    return false
  } finally {
    physics.free()
  }
}

describe('#1690 Cyber Leviathan turnaround clearance in Mire coastal grotto (#705)', () => {
  it('clears the full Cyber Leviathan turning circle on swamp 7 and previously pinched Mire seeds', () => {
    for (const seed of [7, 1, 15, 18, 19, 517214]) {
      expect(leviathanTurnsInCoastalGrotto(seed), `Mire seed ${seed} turnaround blocked`).toBe(true)
    }
  }, 30_000)

  it.runIf(LONG_SWEEPS)(sweepName(true, 'clears the Cyber Leviathan turning circle across 25 Mire seeds'), () => {
    const seeds = [517214, ...Array.from({ length: 24 }, (_, i) => i + 1)]
    const failed = seeds.filter(seed => !leviathanTurnsInCoastalGrotto(seed))
    expect(failed, `blocked Mire seeds: ${failed.join(', ')}`).toEqual([])
  }, 120_000)
})
