/**
 * Issue 289: rivers lie in the ground, and run into still liquid without a seam.
 *
 * The bugs these hold off, both seen by the owner on Volcanic in the beta:
 *  - a lava river drawn as a ribbon hanging in the air beside a flank and ending as a shelf above
 *    the slope (its planned line stood up to 66 m above the ground on seeds 1 to 3), and a vehicle
 *    floating on liquid that is not there;
 *  - a hard line where a river meets its pool, lake or sea, the two drawn with different patterns.
 *
 * Behind `terrain.riverSeating` (shared/previewParams.ts): off in production, on in beta.
 */
import { Ray, Vector3 } from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { riverSeating } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { RIVER_DRAPE_DEPTH, lavaFeeders, lavaSurfaceAt } from '../../src/world/terrain/lava'
import { CONFLUENCE_REACH, CONFLUENCE_RUN, confluenceLine, drapedRivers, receivingWater, riverCrossing, riverPieces, seatLevel, waterRiverLines } from '../../src/world/water/falls'
import { buildRiverSurface, buildStillSurface } from '../../src/world/water/surface'

afterEach(() => { applyPlanet('volcanic', 1, { nameSeed: 0 }); params.set(riverSeating.def.id, riverSeating.def.default) })

const built = new Map<string, { data: ReturnType<typeof generateTerrain>, ground: HeightSampler }>()
/** A planet's world with rivers seated or not, generated once per file. Shared: read, never write. */
function world(planet: string, seed: number, seated: number) {
  const key = `${planet}|${seed}|${seated}`
  if (built.has(key)) return built.get(key)!
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(riverSeating.def.id, seated)
  const data = generateTerrain(seed, currentTerrainSettings()); sealSeam(data)
  const out = { data, ground: new HeightSampler(data) }
  built.set(key, out)
  return out
}

/** Ordinary river beds, before fitting the glass spillways. */
function ribbons(data: ReturnType<typeof generateTerrain>, ground: HeightSampler, sea: number, step: number) {
  const lava = data.lava, hot = data.settings.kind === 0, seated = !!data.settings.riverSeating
  const stillAt = receivingWater(lava, sea)
  const blendAt = receivingWater(lava, sea, true)
  const poolAndSea = receivingWater({ lake: null, rivers: lava.rivers, pools: lava.pools }, sea)
  const lines = waterRiverLines(data, ground, sea)
  return lava.rivers.flatMap((r, ri) => {
    if (r.points.length < 2) return []
    if (hot) {
      if (!lines) return [{ r, ri, line: r.points, drawn: r.points, geometry: buildRiverSurface(ground, r.points, r.width + 1.5, () => 0, step) }]
      if (lines[ri].length < 2) return []
      const drawn = confluenceLine(lines[ri], blendAt)
      return [{ r, ri, line: lines[ri], drawn, geometry: buildRiverSurface(ground, drawn, r.width + 1.5, () => 0, step, { seat: seatLevel(r, blendAt), alongSurface: true }) }]
    }
    const pieces = riverPieces(ground, r.points, r.width, r.overflow ? poolAndSea : stillAt, 9.81, 4, lines![ri])
    if (pieces.points.length < 2) return []
    const drawn = seated ? confluenceLine(pieces.points, blendAt, receivingWater(lava, -Infinity)) : pieces.points
    return [{ r, ri, line: lines![ri], drawn, geometry: buildRiverSurface(ground, drawn, r.width + 1.5, () => 1, step, seated ? { seat: seatLevel(r, blendAt) } : {}) }]
  })
}

/**
 * The most any ribbon vertex stands above both the ground under it and the still liquid there
 * (`worst`). A river's own pool backs up into its mouth, which is carved below the pool and a
 * little beyond its disc: liquid level with the pool there is the pool's, and `backwater` is the
 * furthest such a vertex lies outside the disc.
 */
function worstHover(data: ReturnType<typeof generateTerrain>, ground: HeightSampler, sea: number, step: number) {
  const stillAt = receivingWater(data.lava, sea, true)
  let worst = -Infinity, vertices = 0, backwater = 0
  for (const { r, geometry } of ribbons(data, ground, sea, step)) {
    const pos = geometry.getAttribute('position')
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), over = y - Math.max(ground.heightAt(x, z), stillAt(x, z))
      vertices++
      if (data.settings.riverSeating && !r.pool.flowingMouth && over > RIVER_DRAPE_DEPTH + 1e-3 && y <= r.pool.surface + 1e-3) {
        backwater = Math.max(backwater, Math.hypot(x - r.pool.x, z - r.pool.z) - r.pool.radius)
        continue
      }
      worst = Math.max(worst, over)
    }
  }
  return { worst, vertices, backwater }
}

/** An independent ray through the approach to a glass lip and the seated
 * crater spill. A vehicle can cross an airborne curtain without floating on it. */
function feederRay(ground: HeightSampler, line: NonNullable<ReturnType<typeof waterRiverLines>>[number], width: number) {
  const plan = lavaFeeders.get(line)
  if (!plan) return
  const mesh = buildRiverSurface(ground, plan.ribbon, width + 2.5, () => 0, 2,
    { bankTucked: true, alongSurface: true, lavaBanks: { cell: ground.data.cell } })
  const pos = mesh.getAttribute('position'), time = mesh.getAttribute('confluence'), ix = mesh.index!.array
  // The fitted spill has no flight time. Identify its rows by their
  // positions, including full-width rows where the flow has no speedup.
  const ribbon: Parameters<typeof buildRiverSurface>[1] = plan.ribbon
  const spill = new Set<string>()
  for (const { fall } of ribbon) {
    if (!fall?.spill || !fall.vertices) continue
    const { xyz } = fall.vertices
    for (let i = 0; i < xyz.length; i += 3) spill.add(`${xyz[i]},${xyz[i + 2]}`)
  }
  const seated = (i: number) => spill.size > 0 && spill.has(`${pos.getX(i)},${pos.getZ(i)}`)
  const triangles: Vector3[] = []
  for (let i = 0; i < ix.length; i += 3) {
    const a = time.getY(ix[i]), b = time.getY(ix[i + 1]), c = time.getY(ix[i + 2])
    const feeder = Math.max(a, b, c) <= 0 && Math.min(a, b, c) < 0
    if (!feeder && !(seated(ix[i]) && seated(ix[i + 1]) && seated(ix[i + 2]))) continue
    for (let j = 0; j < 3; j++) triangles.push(new Vector3().fromBufferAttribute(pos, ix[i + j]))
  }
  mesh.dispose()
  const ray = new Ray(new Vector3(), new Vector3(0, -1, 0)), hit = new Vector3()
  return (x: number, z: number) => {
    ray.origin.set(x, 1000, z)
    let top = -Infinity
    for (let i = 0; i < triangles.length; i += 3) {
      if (ray.intersectTriangle(triangles[i], triangles[i + 1], triangles[i + 2], false, hit)) top = Math.max(top, hit.y)
    }
    return top
  }
}

describe('the preview setting', () => {
  it('is a world setting the terrain settings carry', () => {
    expect(riverSeating.def).toMatchObject({ id: 'terrain.riverSeating', scope: 'world' })
    expect(currentTerrainSettings().riverSeating).toBe(riverSeating.def.default)
  })

  it('off, a lava river is drawn and floated on exactly as before: its planned line, level across, no weights', () => {
    const { data, ground } = world('volcanic', 1, 0)
    expect(waterRiverLines(data, ground, 0)).toBeUndefined()
    const drawn = ribbons(data, ground, 0, 2)
    expect(drawn.length).toBeGreaterThan(1)
    for (const { r, geometry } of drawn) {
      const pos = geometry.getAttribute('position'), uv = geometry.getAttribute('uv'), weights = geometry.getAttribute('confluence')
      // The centre line is the planned one, point for point.
      const centre: number[] = []
      for (let i = 0; i < pos.count; i++) if (uv.getX(i) === 0) centre.push(pos.getY(i))
      expect(centre[0]).toBeCloseTo(r.points[0].y, 4)
      expect(centre[centre.length - 1]).toBeCloseTo(r.points[r.points.length - 1].y, 4)
      for (let i = 0; i < weights.count; i++) { expect(weights.getX(i)).toBe(0); expect(weights.getY(i)).toBe(1) }
    }
    // The fault this setting is for is still there with it off: metres of air under the ribbon.
    expect(worstHover(data, ground, 0, 2).worst).toBeGreaterThan(5)
  })
})

describe('seated rivers lie in the ground', () => {
  // Bug: a ribbon hanging in the air over a flank, a pool's bowl or a missing bank.
  it.each([['volcanic', 1], ['volcanic', 2], ['alpine', 4], ['desert', 4]] as const)('%s %i: no ribbon vertex stands more than a river deep above the ground or the still liquid there', (planet, seed) => {
    const { data, ground } = world(planet, seed, 1)
    for (const step of [3, 1]) {
      const { worst, vertices, backwater } = worstHover(data, ground, 0, step)
      expect(vertices).toBeGreaterThan(200)
      expect(worst, `at ${step} m`).toBeLessThanOrEqual(RIVER_DRAPE_DEPTH + 1e-3)
      // The pool stands in its own carved mouth and nowhere else: within the mouth's last stretch.
      expect(backwater, `at ${step} m`).toBeLessThan(24)
    }
  }, 120_000)

  // Bug: a vehicle floating on liquid that is not drawn, or sinking through liquid that is.
  it.each([['volcanic', 1], ['volcanic', 2], ['alpine', 4]] as const)('%s %i: physics floats things on the drawn ribbon, including the approach to a glass lip', (planet, seed) => {
    const { data, ground } = world(planet, seed, 1)
    const lava = data.lava, lines = waterRiverLines(data, ground, 0)!, stillAt = receivingWater(lava, 0, true)
    const feeders = lines.map((line, i) => feederRay(ground, line, lava.rivers[i].width))
    let compared = 0
    for (const { r, ri, geometry } of ribbons(data, ground, 0, 2)) {
      const pos = geometry.getAttribute('position'), uv = geometry.getAttribute('uv'), edge = geometry.getAttribute('edge')
      const alone = { lake: null, pools: [], rivers: [r] }
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), g = ground.heightAt(x, z)
        const all = lavaSurfaceAt(lava, x, z, 0, lines, g)
        // Deep liquid must match a still body or the visible surface over a glass sill.
        if (all > g + RIVER_DRAPE_DEPTH + 1e-3) {
          const levels = [Math.max(0, stillAt(x, z)), r.pool.surface]
          if (!levels.some(level => Math.abs(all - level) < 1e-3)) {
            expect(Math.max(...feeders.map(ray => ray?.(x, z) ?? -Infinity)), `${all} over ground ${g}`).toBeCloseTo(all, 3)
          }
        }
        // Only a real pool can back up into the river. At a flowing
        // junction even the last wet row must stay seated on the bed.
        if (r.pool.flowingMouth) expect(y).toBeLessThanOrEqual(Math.max(stillAt(x, z), g + RIVER_DRAPE_DEPTH) + 1e-3)
        else expect(y).toBeGreaterThanOrEqual(Math.min(r.pool.surface, g + 0.25) - 1e-3)
        // On the centre line the river alone is the ribbon, to a millimetre (32 bit vertices).
        if (uv.getX(i) !== 0 || edge.getX(i) <= 0) continue
        const river = lavaSurfaceAt(alone, x, z, -Infinity, [lines[ri]], g)
        if (!Number.isFinite(river) || y <= stillAt(x, z) + 1e-3) continue
        const overGlass = feeders[ri]?.(x, z) ?? -Infinity
        expect(river).toBeCloseTo(Number.isFinite(overGlass) ? overGlass : y, 2)
        compared++
      }
    }
    expect(compared, `${planet} ${seed}`).toBeGreaterThan(40)
  }, 120_000)

  // Bug: the pool a river ends in drawn as a disc standing out over its low lip, a shelf in the air.
  it.each([['volcanic', 1], ['volcanic', 2], ['alpine', 4]] as const)('%s %i: a pool or lake rim lies on the ground wherever its lip is lower than its surface', (planet, seed) => {
    const { data, ground } = world(planet, seed, 1)
    const bodies = data.lava.lake ? [data.lava.lake, ...data.lava.pools] : data.lava.pools
    expect(bodies.length).toBeGreaterThanOrEqual(data.settings.waterwaysV2 ? 1 : 3)
    const crossing = riverCrossing(data.lava)
    let laid = 0, mouths = 0
    for (const b of bodies) for (const step of [3, 1]) {
      const pos = buildStillSurface(ground, b.x, b.surface, b.z, b.radius, step, (x, z) => !crossing(x, z)).getAttribute('position')
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
        // Inside the rim, and where a river runs in or out, the surface is the level physics
        // floats things on: the river's ribbon meets it there (the confluence tests).
        if (Math.hypot(x - b.x, z - b.z) < b.radius - 1e-3) expect(y).toBeCloseTo(b.surface, 4)
        else if (crossing(x, z)) { mouths++; expect(y).toBeCloseTo(b.surface, 4) }
        else { expect(y).toBeLessThanOrEqual(Math.min(b.surface, ground.heightAt(x, z) + 0.25) + 1e-3) }
      }
    }
    expect(mouths).toBeGreaterThanOrEqual(data.settings.waterwaysV2 ? 1 : 5)
    // Verify buildStillSurface's lip callback still lowers outer vertices over a synthetic low lip.
    const sloped = { heightAt: (x: number) => (x > 5 ? 6 : 12) }
    const synth = buildStillSurface(sloped, 0, 10, 0, 10, 2, () => true).getAttribute('position')
    for (let i = 0; i < synth.count; i++) {
      if (Math.hypot(synth.getX(i), synth.getZ(i)) >= 10 - 1e-3 && synth.getY(i) < 9.95) laid++
    }
    expect(laid).toBeGreaterThan(4)
  })

  // Bug: the head of a river out of the summit lake drawn as a sheet under the lake's surface.
  // (Archipelago seed 1: its spillway starts over six metres of lake, where the others' is shallow.)
  it('a river out of the lake lies at the lake\'s level while it is in the lake', () => {
    const { data, ground } = world('archipelago', 1, 1)
    const lake = data.lava.lake!, lines = waterRiverLines(data, ground, 0)!
    let inLake = 0
    data.lava.rivers.forEach((r, ri) => {
      if (!r.overflow) return
      for (const p of lines[ri]) {
        if (Math.hypot(p.x - lake.x, p.z - lake.z) >= lake.radius || ground.heightAt(p.x, p.z) > lake.surface - RIVER_DRAPE_DEPTH) continue
        inLake++
        expect(Math.abs(p.y - lake.surface)).toBeLessThan(0.3)
      }
    })
    expect(inLake).toBeGreaterThan(2)
  })

  it('a lava river is one line for drawing and physics, the same for every client', () => {
    const { data, ground } = world('volcanic', 2, 1)
    const lines = waterRiverLines(data, ground, 0)!
    expect(lines).toBe(drapedRivers(data.lava, ground, 0, true))
    expect(lines.filter((l) => l.length > 1).length).toBeGreaterThan(1)
    // Every river runs down from its source to the liquid it ends in.
    for (const line of lines) if (line.length > 1) expect(line[line.length - 1].y).toBeLessThan(line[0].y)
  })
})

describe('confluence weights', () => {
  const flat = (n: number, y = (i: number) => 10 - i * 0.1) => Array.from({ length: n }, (_, i) => ({ x: i * 1.25, y: y(i), z: 0 }))

  it('keeps a tributary flowing into its host without losing the source lake or changing flotation (#1641)', () => {
    const line = confluenceLine(flat(48, () => 2), x => x < 5 || x > 55 ? 2 : -Infinity)
    const build = (flowingMouth: boolean) => buildRiverSurface({ heightAt: () => 0 }, line, 8, () => 2, 1, {
      waterBanks: { cell: 1, carvedHead: false, flowingMouth },
    })
    const lake = build(false), stream = build(true)
    expect(stream.attributes.position.array).toEqual(lake.attributes.position.array)
    const blend = stream.attributes.confluence
    expect(blend.getX(0)).toBe(1)
    expect(lake.attributes.confluence.getX(blend.count - 1)).toBe(1)
    for (let i = 0; i < blend.count; i++) {
      if (stream.attributes.position.getX(i) > 30) expect(blend.getX(i)).toBe(0)
    }
  })

  // Bug: a line across the river where its look changes, or a ribbon end drawn on the pool.
  it('a river into a pool settles from 0 to 1 over the run, then thins to nothing over the water', () => {
    // 60 m of river that reaches a pool at height 4 from x = 70 on.
    const line = flat(57, (i) => (i < 56 ? 10 - i * 0.1 : 4))
    const stillAt = (x: number) => (x >= 69 ? 4 : -Infinity)
    const out = confluenceLine(line, stillAt, stillAt)
    const mouth = line.length - 1
    expect(out[0]).toMatchObject({ blend: 0, fade: 1 })
    expect(out[mouth].blend).toBe(1)
    expect(out[mouth].fade).toBe(1)
    // Free of the pool by more than the run: untouched, so the river upstream is drawn as it was.
    for (let i = 0; i <= mouth; i++) if (line[mouth].x - line[i].x >= CONFLUENCE_RUN) expect(out[i].blend).toBe(0)
    // Continuous and never falling toward the mouth.
    for (let i = 1; i <= mouth; i++) {
      expect(out[i].blend).toBeGreaterThanOrEqual(out[i - 1].blend)
      expect(out[i].blend - out[i - 1].blend).toBeLessThan(0.15)
    }
    // Carried on over the pool at the pool's level, settled, thinning to exactly nothing.
    const added = out.slice(mouth + 1)
    expect(added.length).toBeGreaterThan(2)
    expect(added[added.length - 1].x - line[mouth].x).toBeLessThanOrEqual(CONFLUENCE_REACH + 1e-6)
    for (const [i, p] of added.entries()) {
      expect(p).toMatchObject({ y: 4, blend: 1 })
      expect(p.fade).toBeLessThan(i ? added[i - 1].fade : 1)
    }
    expect(added[added.length - 1].fade).toBe(0)
    // Opaque lava takes the blend and nothing else: no added points, no thinning.
    const lava = confluenceLine(line, stillAt)
    expect(lava.length).toBe(line.length)
    expect(lava.every((p) => p.fade === 1)).toBe(true)
    expect(lava.map((p) => p.blend)).toEqual(out.slice(0, line.length).map((p) => p.blend))
  })

  it('a river out of a lake starts settled and thin, and runs free past the run', () => {
    // The first 12.5 m lie in a lake at height 10; no pool at the far end.
    const line = flat(60, (i) => (i <= 10 ? 10 : 10 - (i - 10) * 0.2))
    const stillAt = (x: number) => (x <= 12.6 ? 10 : -Infinity)
    const out = confluenceLine(line, stillAt, stillAt)
    expect(out.length).toBe(line.length)
    expect(out[0]).toMatchObject({ blend: 1, fade: 0 })
    for (let i = 0; i <= 10; i++) expect(out[i].blend).toBe(1)
    for (let i = 1; i < out.length; i++) {
      expect(out[i].blend).toBeLessThanOrEqual(out[i - 1].blend)
      expect(out[i].fade).toBeGreaterThanOrEqual(out[i - 1].fade)
    }
    for (let i = 0; i < out.length; i++) if (line[i].x - 12.5 >= CONFLUENCE_RUN) expect(out[i]).toMatchObject({ blend: 0, fade: 1 })
  })

  // Bug: a ribbon lying on the open sea, covering the sea's own waves with a flat patch.
  it('a river into the open sea settles but is not carried on over it', () => {
    const line = flat(57, (i) => (i < 56 ? 10 - i * 0.1 : 0))
    const out = confluenceLine(line, (x) => (x >= 69 ? 0 : -Infinity), () => -Infinity)
    expect(out.length).toBe(line.length)
    expect(out[out.length - 1]).toMatchObject({ blend: 1, fade: 1 })
  })

  it('a river that meets no still liquid carries no weights', () => {
    for (const reach of [() => -Infinity, undefined]) expect(confluenceLine(flat(40), () => -Infinity, reach).every((p) => p.blend === 0 && p.fade === 1)).toBe(true)
  })

  // Bug: the weights never reach the real rivers, so the seam stays.
  it.each([['volcanic', 1], ['alpine', 4]] as const)('%s %i: every river that reaches still liquid is settled where it does, in the ribbon that is drawn', (planet, seed) => {
    const { data, ground } = world(planet, seed, 1)
    const stillAt = receivingWater(data.lava, 0, true)
    const drawn = ribbons(data, ground, 0, 2)
    let mouths = 0, heads = 0
    for (const { r, line, geometry } of drawn) {
      const weights = geometry.getAttribute('confluence'), pos = geometry.getAttribute('position'), uv = geometry.getAttribute('uv')
      let top = 0, least = 1
      for (let i = 0; i < weights.count; i++) {
        const blend = weights.getX(i), fade = weights.getY(i)
        expect(blend).toBeGreaterThanOrEqual(0); expect(blend).toBeLessThanOrEqual(1)
        expect(fade).toBeGreaterThanOrEqual(0); expect(fade).toBeLessThanOrEqual(1)
        top = Math.max(top, blend); least = Math.min(least, blend)
        // Thinned or settled only where it lies in still liquid or within the run of some.
        if (uv.getX(i) === 0 && fade < 1) expect(pos.getY(i)).toBeLessThanOrEqual(stillAt(pos.getX(i), pos.getZ(i)) + 0.31)
      }
      const last = line[line.length - 1]
      if (last.y <= stillAt(last.x, last.z) + 0.3) { mouths++; expect(top).toBe(1) }
      if (r.overflow) { heads++; expect(weights.getX(0)).toBe(1) }
      if (r.source) expect(weights.getX(0)).toBe(1)
      // A river longer than two runs is free somewhere along it.
      let length = 0
      for (let i = 1; i < line.length; i++) length += Math.hypot(line[i].x - line[i - 1].x, line[i].z - line[i - 1].z)
      if (length > CONFLUENCE_RUN * 3) expect(least).toBe(0)
    }
    expect(mouths).toBeGreaterThan(1)
    expect(heads).toBe(1)
  }, 120_000)
})
