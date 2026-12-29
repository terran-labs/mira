import * as T from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { glacialGroves } from '../../shared/previewParams'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDelta } from '../../shared/wrap'
import { applyCurve } from '../../src/world/curve'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { generateTerrain, SEA_LEVEL } from '../../src/world/terrain/generate'
import { glacialGroundColour } from '../../src/world/terrain/glacialGround'
import {
  GLACIAL_MAX_PLANTS,
  GLACIAL_PAD_CLEAR,
  GLACIAL_RIVER_MARGIN,
  GLACIAL_ROAD_CLEAR,
  GLACIAL_SEA_CLEAR_HEIGHT,
  GLACIAL_SPACE_BASE_MARGIN,
  planGlacialFlora,
  type PlacedGlacialPlant,
} from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { createGlacialFloraAtlas } from '../../src/world/terrain/glacialFlora/glacialAtlas'
import { GlacialFlora, glacialFloraViewFor, glacialViewTiers } from '../../src/world/terrain/glacialFlora/GlacialFlora'
import { createGlacialFloraMaterial } from '../../src/world/terrain/glacialFlora/glacialMaterial'
import { buildGlacialVariants, CLUSTERS, CORE_BASE, CORE_SPAN, species } from '../../src/world/terrain/glacialFlora/glacialSpecies'
import { GroveSpacing, grovePoints, groundHabitat, groveQuotas, planGroves, planLoners } from '../../src/world/terrain/groves'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { distanceToPolylineCapped } from '../../src/world/terrain/raster'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { usePlantIrradiance } from '../../src/world/terrain/vegBlend'
import { pixelInputs } from '../lib/pixelInputs'
import { validateShaderMesh } from '../lib/shaderScope'
import { spaceBaseBlocker } from './spaceBaseBlocker'

/** The owner's world on 24 December 2026, the one his screenshot shows. */
const OWNER_SEED = 698755

function glacialWorld(seed: number) {
  const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  return { data, sampler: new HeightSampler(data) }
}

function plan(sampler: HeightSampler, groves: boolean): { placed: PlacedGlacialPlant[]; ms: number } {
  params.set(glacialGroves.def.id, groves ? 1 : 0)
  const t0 = performance.now()
  const placed = planGlacialFlora(sampler)
  return { placed, ms: performance.now() - t0 }
}

describe('Groves: plants gather with open ground between (#1056)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    params.set(glacialGroves.def.id, glacialGroves.def.default)
  })

  it('keeps the plants where they stand until a change of layout is covered, then hands the animals the new ones', async () => {
    const { sampler } = glacialWorld(OWNER_SEED)
    const classes = new Set(['is-galaxy'])
    let covered = false
    const shell = { classList: { contains: (name: string) => classes.has(name) }, querySelector: () => null }
    vi.stubGlobal('document', {
      querySelector: (selector: string) =>
        selector === '.mira-shell' ? shell : selector === '.entry-warm-progress' && covered ? {} : null,
    })
    const flora = new GlacialFlora(new T.Scene(), sampler, new T.PerspectiveCamera())
    try {
      const groves = flora.plan
      expect(flora.plan).toBe(groves)
      params.set(glacialGroves.def.id, 0)
      flora.update()
      expect(flora.plan).toBe(groves)
      expect(flora.relayout()).toBe(true)
      const scatter = flora.plan
      expect(scatter).not.toBe(groves)
      expect(scatter).not.toEqual(groves)

      // The room's setting arrives while the plants are being built behind the cover.
      covered = true
      let waits = 0
      await flora.warmCpuDuringBatch(async () => {
        if (++waits !== 2) return
        params.set(glacialGroves.def.id, 1)
        flora.relayout()
      })
      expect(waits).toBeGreaterThanOrEqual(2)
      expect(flora.active).toBe(true)
      expect(flora.placements).toBe(flora.plan)
      expect(flora.placements).toEqual(groves)

      // Leaving for the lobby puts the plants away. The ground is the same, so the plan stands.
      const standing = flora.plan
      covered = false
      flora.update()
      expect(flora.active).toBe(false)
      expect(flora.plan).toBe(standing)
    } finally {
      flora.dispose()
    }
  })

  it('keeps the old plants up while the first stroke lays the new ones a few rows at a time, then shows what a reload shows (#1557)', () => {
    const { data, sampler } = glacialWorld(OWNER_SEED)
    const flora = new GlacialFlora(new T.Scene(), sampler, new T.PerspectiveCamera())
    try {
      flora.update()
      const was = flora.placements
      expect(was.length).toBeGreaterThan(0)
      sampler.data = { ...data, heights: data.heights.map(h => h + 0.5), made: data }
      const job = flora.reseatSteps()
      let pieces = 0
      while (!job.next().done) {
        pieces++
        expect(flora.active && flora.placements === was, `piece ${pieces}`).toBe(true)
      }
      expect(pieces).toBeGreaterThan(20)
      expect(flora.active).toBe(true)
      expect(flora.placements).not.toBe(was)
      expect(flora.placements).toEqual(planGlacialFlora(new HeightSampler({ ...sampler.data })))

      // The room's setting changes in the middle of a first stroke. The unfinished plan is of the old layout and may not win.
      sampler.data = { ...sampler.data, made: { ...data } }
      const next = flora.reseatSteps()
      for (let i = 0; i < 5; i++) expect(next.next().done).toBe(false)
      params.set(glacialGroves.def.id, 0)
      expect(flora.relayout()).toBe(true)
      while (!next.next().done);
      expect(flora.active && !flora.layoutChanged).toBe(true)
      expect(flora.placements).toEqual(planGlacialFlora(new HeightSampler({ ...sampler.data })))
    } finally {
      flora.dispose()
    }
  })

  it('plans the same groves twice, inside the world, crowded at the heart and thin at the rim', () => {
    const size = 2048
    // Good ground in a diagonal band, none elsewhere: groves must follow it.
    const suit = (x: number, z: number) => Math.max(0, 1 - Math.abs(x - z) / 300)
    const options = { size, seed: 1056, spacing: 110, minRadius: 16, maxRadius: 46, share: 0.5, tries: 5, suit, floor: 0.28 }
    const sites = planGroves(options)
    expect(planGroves(options)).toEqual(sites)
    expect(sites.length).toBeGreaterThan(8)
    let inner = 0
    let outer = 0
    for (const site of sites) {
      expect(suit(site.x, site.z)).toBeGreaterThan(0.28)
      expect(Math.abs(site.x)).toBeLessThanOrEqual(size / 2)
      expect(Math.abs(site.z)).toBeLessThanOrEqual(size / 2)
      const points = grovePoints(site, { size, seed: 7, tries: 80 })
      expect(grovePoints(site, { size, seed: 7, tries: 80 })).toEqual(points)
      for (const p of points) {
        expect(p.x).toBeGreaterThanOrEqual(-size / 2)
        expect(p.x).toBeLessThan(size / 2)
        expect(p.z).toBeGreaterThanOrEqual(-size / 2)
        expect(p.z).toBeLessThan(size / 2)
        const d = Math.hypot(wrapDelta(site.x, p.x, size), wrapDelta(site.z, p.z, size))
        expect(d).toBeLessThanOrEqual(site.radius * 1.0001)
        expect(p.rim).toBeCloseTo(d / site.radius, 5)
        if (p.rim < 0.5) inner++
        else outer++
      }
    }
    // The inner half of the radius is a quarter of the area: it must hold far more than a quarter of the plants.
    expect(inner).toBeGreaterThan(outer)
    // A budget shared among the groves is never overspent, whatever the budget.
    for (const budget of [0, 1, 7, 500, 1760]) {
      const quotas = groveQuotas(sites, budget)
      expect(quotas.length).toBe(sites.length)
      for (const q of quotas) expect(Number.isInteger(q) && q >= 0).toBe(true)
      expect(quotas.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(budget)
    }
    // Open ground: most of the world's cells hold no grove.
    expect(sites.length).toBeLessThan(Math.round(size / 110) ** 2 * 0.5)
    for (const p of planLoners({ size, seed: 3, spacing: 72, share: 0.1 })) {
      expect(p.x).toBeGreaterThanOrEqual(-size / 2)
      expect(p.x).toBeLessThan(size / 2)
    }
  })

  it('keeps planted circles apart across the world seam and reads the ground', () => {
    const spacing = new GroveSpacing(1024)
    expect(spacing.fits(511, 0, 3)).toBe(true)
    spacing.add(511, 0, 3)
    // Two metres away through the seam.
    expect(spacing.fits(-511, 0, 3)).toBe(false)
    expect(spacing.fits(-500, 0, 3)).toBe(true)
    expect(spacing.fits(511, 5.9, 3)).toBe(false)
    expect(spacing.fits(511, 6.1, 3)).toBe(true)
    // A slope falling toward +x, wind blowing toward +x: a lee side, no hollow.
    const lee = groundHabitat((x) => -0.2 * x, 0, 0, 14, 1, 0)
    expect(lee.slope).toBeCloseTo(0.2, 6)
    expect(lee.lee).toBeCloseTo(1, 6)
    expect(lee.hollow).toBeCloseTo(0, 6)
    // A bowl is a hollow; a flat floor under a wall is a bench.
    expect(groundHabitat((x, z) => 0.01 * (x * x + z * z), 0, 0, 14, 1, 0).hollow).toBeGreaterThan(1)
    expect(groundHabitat((x) => (x > 20 ? (x - 20) * 1.5 : 0), 0, 0, 14, 1, 0).bench).toBeGreaterThan(0.5)
  })

  it('keeps every Glacial keep-out, plans the same plants twice, never overlaps two, and plants no more than today', () => {
    for (const seed of [canonicalSeed('ice'), OWNER_SEED]) {
      const { data, sampler } = glacialWorld(seed)
      const today = plan(sampler, false)
      const groves = plan(sampler, true)
      const again = plan(sampler, true)
      expect(again.placed, `seed ${seed}`).toEqual(groves.placed)
      const placed = groves.placed
      const size = data.size
      const half = size / 2
      // The grid still plants a base's yard (#542), off everything built there. Every other plant is a grove's or
      // stands alone, and keeps off the whole lot.
      const grid = new Set(today.placed.map((p) => `${p.x},${p.z}`))
      const built = spaceBaseBlocker(data.spaceBases, (d) => wrapDelta(0, d, size))
      for (const kind of species) expect(placed.some((p) => p.kind === kind), `seed ${seed} ${kind}`).toBe(true)
      expect(placed.length, `seed ${seed}`).toBeLessThanOrEqual(GLACIAL_MAX_PLANTS)
      for (const p of placed) {
        const label = `seed ${seed} ${p.kind} (${p.x.toFixed(1)}, ${p.z.toFixed(1)})`
        expect(Math.abs(p.x), label).toBeLessThanOrEqual(half)
        expect(Math.abs(p.z), label).toBeLessThanOrEqual(half)
        const groundY = sampler.heightAt(p.x, p.z)
        expect(groundY, label).toBeGreaterThanOrEqual(SEA_LEVEL + GLACIAL_SEA_CLEAR_HEIGHT - 1e-3)
        expect(groundY, label).toBeGreaterThanOrEqual(lavaSurfaceAt(data.lava, p.x, p.z, SEA_LEVEL) + 0.59)
        expect(nearCavern(data, p.x, p.z, 10), label).toBe(false)
        for (const cave of data.caves ?? [])
          expect(Math.hypot(wrapDelta(p.x, cave.x, size), wrapDelta(p.z, cave.z, size)), label).toBeGreaterThanOrEqual(cave.clearRadius)
        if (data.monument)
          expect(Math.hypot(wrapDelta(p.x, data.monument.x, size), wrapDelta(p.z, data.monument.z, size)), label).toBeGreaterThanOrEqual(data.monument.radius)
        for (const sp of data.layout.spawns)
          expect(Math.hypot(wrapDelta(p.x, sp.x, size), wrapDelta(p.z, sp.z, size)), label).toBeGreaterThanOrEqual(GLACIAL_PAD_CLEAR - 1e-3)
        expect(built(p.x, p.z, GLACIAL_SPACE_BASE_MARGIN - 1e-3), label).toBe(false)
        for (const sb of data.spaceBases ?? [])
          if (!grid.has(`${p.x},${p.z}`)) expect(Math.hypot(wrapDelta(p.x, sb.x, size), wrapDelta(p.z, sb.z, size)), label).toBeGreaterThanOrEqual(
            Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + GLACIAL_SPACE_BASE_MARGIN - 1e-3,
          )
        for (const road of data.roads)
          expect(distanceToPolylineCapped(road.points, road.closed, p.x, p.z, GLACIAL_ROAD_CLEAR + 4), label).toBeGreaterThanOrEqual(GLACIAL_ROAD_CLEAR - 1e-3)
        for (const river of data.lava.rivers) {
          const clear = river.width * 0.5 + GLACIAL_RIVER_MARGIN
          expect(distanceToPolylineCapped(river.points, false, p.x, p.z, clear), label).toBeGreaterThanOrEqual(clear - 1e-3)
        }
        if (data.lava.lake)
          expect(Math.hypot(wrapDelta(p.x, data.lava.lake.x, size), wrapDelta(p.z, data.lava.lake.z, size)), label).toBeGreaterThanOrEqual(data.lava.lake.radius + 5 - 1e-3)
      }
      // No trunk inside another's: the colliders are built from this plan.
      const trees = placed.filter((p) => p.kind === 'bristlecone')
      let nearest = Infinity
      for (let i = 0; i < trees.length; i++)
        for (let j = i + 1; j < trees.length; j++) {
          const d = Math.hypot(wrapDelta(trees[i].x, trees[j].x, size), wrapDelta(trees[i].z, trees[j].z, size))
          if (d < nearest) nearest = d
          expect(d, `seed ${seed}`).toBeGreaterThanOrEqual(2.4 * (trees[i].girth + trees[j].girth) - 1e-6)
        }

      // Reported, never pinned: how many plants, how gathered, and how long the plan takes.
      const count = (list: PlacedGlacialPlant[]) => species.map((k) => `${k} ${list.filter((p) => p.kind === k).length}`).join(', ')
      // The share of 64 m squares on the island that hold no plant: open ground.
      const open = (list: PlacedGlacialPlant[]) => {
        const n = Math.round(size / 64)
        const held = new Set(list.map((p) => Math.floor(((p.x + half) / size) * n) + n * Math.floor(((p.z + half) / size) * n)))
        const reach = data.layout.islandRadius * 1.28
        let land = 0
        for (let cz = 0; cz < n; cz++) for (let cx = 0; cx < n; cx++) if (Math.hypot(((cx + 0.5) / n - 0.5) * size, ((cz + 0.5) / n - 0.5) * size) < reach) land++
        return (1 - held.size / land).toFixed(2)
      }
      // A plant's company: how many others stand within 30 m, on average.
      const company = (list: PlacedGlacialPlant[]) => {
        let sum = 0
        for (const a of list) for (const b of list) if (a !== b && Math.hypot(wrapDelta(a.x, b.x, size), wrapDelta(a.z, b.z, size)) < 30) sum++
        return (sum / Math.max(1, list.length)).toFixed(1)
      }
      const ms = (groves: boolean) => [0, 1, 2].map(() => plan(sampler, groves).ms).sort((a, b) => a - b)[1].toFixed(1)
      console.log(
        `GROVE-CENSUS seed ${seed} size ${size} | today: ${today.placed.length} (${count(today.placed)}) open ${open(today.placed)} company ${company(today.placed)} plan ${ms(false)} ms` +
          ` | groves: ${placed.length} (${count(placed)}) open ${open(placed)} company ${company(placed)} plan ${ms(true)} ms nearest trees ${nearest.toFixed(1)} m`,
      )
      // Denser groves pay for themselves with emptier ice: never more plants than today's plan,
      // which is the grove plan's own budget. And never an empty world: gathering the plants
      // must not lose most of them (the first grove plan kept 72 of 1,760).
      expect(placed.length, `seed ${seed}`).toBeLessThanOrEqual(today.placed.length)
      expect(placed.length, `seed ${seed}`).toBeGreaterThan(today.placed.length / 2)
    }
  })

  // Bug: trees on a cliff's lip or a steep slope stood on roots that hung in the air and showed their cut ends.
  it('stands no ice tree on a lip or on ground of 35 degrees, and every root ends in the ground', () => {
    const root = buildGlacialVariants().find((v) => v.kind === 'bristlecone')!.hero.getAttribute('position')
    // The trunk's 61 rings of 36 points come first, its end the lowest. Seven side roots follow, 7 rings of 8, the tip last.
    const ends = Array.from({ length: 36 }, (_, i) => i)
    for (let side = 1; side <= 7; side++) for (let i = 1; i <= 8; i++) ends.push(36 * 61 + side * 56 - i)
    for (const seed of [canonicalSeed('ice'), OWNER_SEED, 4]) {
      const { sampler } = glacialWorld(seed)
      const trees = plan(sampler, true).placed.filter((p) => p.kind === 'bristlecone')
      expect(trees.length).toBeGreaterThan(100)
      for (const p of trees) {
        const label = `seed ${seed} (${p.x.toFixed(1)}, ${p.z.toFixed(1)})`
        const ground = sampler.heightAt(p.x, p.z), reach = 1.7 * p.girth
        let fall = 0
        for (let i = 0; i < 72; i++) {
          const way = (i / 36) * Math.PI
          fall = Math.max(fall, ground - sampler.heightAt(p.x + reach * Math.cos(way), p.z + reach * Math.sin(way)))
        }
        // A degree over the limit: the planner looks sixteen ways, this looks seventy-two.
        expect((Math.atan(fall / reach) * 180) / Math.PI, label).toBeLessThan(36)
        const c = Math.cos(p.yaw), s = Math.sin(p.yaw)
        const highest = Math.max(...ends.map((k) => {
          const x = root.getX(k) * p.girth, z = root.getZ(k) * p.girth
          return p.y + root.getY(k) * p.height - sampler.heightAt(p.x + x * c + z * s, p.z - x * s + z * c)
        }))
        expect(highest, label).toBeLessThan(0)
      }
    }
  })

  it('gives every plant small lights at every level of detail and never lights one all over', () => {
    for (const v of buildGlacialVariants())
      for (const [tier, geo] of [v.hero, v.mid, v.far].entries()) {
        const label = `${v.kind} tier ${tier}`
        const pigment = geo.getAttribute('pigment')
        const tissue = geo.getAttribute('tissue')
        expect(pigment.itemSize, label).toBe(4)
        let hearts = 0
        let veins = 0
        for (let i = 0; i < pigment.count; i++) {
          const packed = pigment.getW(i)
          // The species survives interpolation: every vertex sits inside its own whole number.
          expect(Math.floor(packed), label).toBe(species.indexOf(v.kind))
          expect(packed - Math.floor(packed), label).toBeGreaterThanOrEqual(CORE_BASE - 1e-6)
          expect(packed - Math.floor(packed), label).toBeLessThanOrEqual(CORE_BASE + CORE_SPAN + 1e-6)
          // Below 0 is how near a needle is to its cluster's heart, and only a Bristlecone has needles.
          const needle = v.kind === 'bristlecone' && tissue.getZ(i) > 0
          expect(tissue.getW(i), label).toBeGreaterThanOrEqual(needle ? -1 : 0)
          expect(tissue.getW(i), label).toBeLessThanOrEqual(1)
          if (!needle && packed - Math.floor(packed) > CORE_BASE + CORE_SPAN * 0.5) hearts++
          if (tissue.getW(i) > 0.5) veins++
        }
        // A far plant keeps both lights, and neither covers the plant. A vein's mask says only
        // how strongly a part's veins shine; the material draws the thin lines.
        for (const [name, lit] of [['hearts', hearts], ['veins', veins]] as const) {
          expect(lit, `${label} ${name}`).toBeGreaterThan(0)
          expect(lit / pigment.count, `${label} ${name}`).toBeLessThan(0.4)
        }
        geo.dispose()
      }
  })

  it('lights the same needle clusters of a tree near and far, each in one small place', () => {
    const [tree] = buildGlacialVariants()
    const seen = [tree.hero, tree.mid, tree.far].map((geo) => {
      const [position, pigment, tissue] = ['position', 'pigment', 'tissue'].map((name) => geo.getAttribute(name))
      const index = geo.index!
      const hearts = new Map<number, { near: number; feet: T.Vector3[] }>()
      for (let i = 0; i < position.count; i++) {
        const near = -tissue.getW(i)
        if (near <= 0) continue
        const cluster = ((pigment.getW(i) - CORE_BASE) / CORE_SPAN) * CLUSTERS
        expect(cluster).toBeCloseTo(Math.round(cluster), 3)
        const best = hearts.get(Math.round(cluster))
        const at = new T.Vector3().fromBufferAttribute(position, i)
        // A needle's foot has two or three corners, all as near as its middle.
        if (!best || near > best.near + 1e-5) hearts.set(Math.round(cluster), { near, feet: [at] })
        else if (near > best.near - 1e-5) best.feet.push(at)
      }
      // A number holds over a whole needle: the shader reads it between the corners.
      for (let i = 0; i < index.count; i += 3) {
        const corners = [0, 1, 2].map((k) => index.getX(i + k))
        if (corners.some((k) => tissue.getW(k) < 0)) expect(new Set(corners.map((k) => pigment.getW(k))).size).toBe(1)
      }
      geo.dispose()
      return new Map([...hearts].map(([cluster, { feet }]) => [cluster, feet.reduce((sum, p) => sum.add(p), new T.Vector3()).divideScalar(feet.length)]))
    })
    const [hero, ...rest] = seen
    expect(hero.size).toBeGreaterThan(20)
    for (const far of rest) {
      expect([...far.keys()].sort((a, b) => a - b)).toEqual([...hero.keys()].sort((a, b) => a - b))
      // A light may not jump along its branch when the tree changes shape.
      for (const [cluster, at] of far) expect(at.distanceTo(hero.get(cluster)!), `cluster ${cluster}`).toBeLessThan(1)
    }
  })

  it('closes every trunk and branch without a line down its bark where the skin meets itself', () => {
    // The mesh of a tube has two columns of vertices on one line. If their normals differ, the
    // night's low light goes from grey to black across that line, from the foot to the crown.
    for (const v of buildGlacialVariants())
      for (const [tier, geo] of [v.hero, v.mid, v.far].entries()) {
        const position = geo.getAttribute('position')
        const normal = geo.getAttribute('normal')
        const tissue = geo.getAttribute('tissue')
        const seen = new Map<string, number>()
        const [a, b] = [new T.Vector3(), new T.Vector3()]
        let met = 0
        for (let i = 0; i < position.count; i++) {
          if (tissue.getZ(i) >= 0) continue
          const key = a.fromBufferAttribute(position, i).toArray().map((x) => x.toFixed(4)).join()
          const other = seen.get(key)
          if (other === undefined) seen.set(key, i)
          else {
            met++
            expect(a.fromBufferAttribute(normal, i).dot(b.fromBufferAttribute(normal, other)), `${v.kind} tier ${tier} vertex ${i}`).toBeGreaterThan(0.999)
          }
        }
        if (v.kind !== 'sunrose') expect(met, `${v.kind} tier ${tier}`).toBeGreaterThan(0)
        geo.dispose()
      }
  })

  it('never passes a view\'s triangle limit, and in groves leaves no plant out that its far shape could have shown', () => {
    // Triangles of a plant's three shapes, near to far, as the meshes have them in order of size.
    const shapes = buildGlacialVariants().map((v) => {
      const row = [v.hero, v.mid, v.far].map((g) => g.index!.count / 3)
      for (const g of [v.hero, v.mid, v.far]) g.dispose()
      return row
    })
    for (const mobile of [false, true]) {
      const view = glacialFloraViewFor(mobile, 1400)
      for (const n of [0, 5, 40, 90, 150, 400, 2000]) {
        // n plants in view, nearest first, a few metres apart, kinds in turn.
        const distOf = (k: number) => 3 + (k * view.far) / Math.max(1, n)
        const trianglesOf = (k: number, tier: number) => shapes[k % shapes.length][tier]
        const run = (hold: boolean) => {
          const tiers = new Uint8Array(n)
          const drawn = glacialViewTiers(n, distOf, trianglesOf, view, hold, tiers)
          let triangles = 0
          let hero = 0
          let mid = 0
          for (let k = 0; k < drawn; k++) {
            triangles += trianglesOf(k, tiers[k])
            if (tiers[k] === 0) hero++
            else if (tiers[k] === 1) mid++
          }
          const label = `${mobile ? 'phone' : 'desktop'} ${n} plants hold ${hold}`
          expect(triangles, label).toBeLessThanOrEqual(view.triangleBudget)
          expect(hero, label).toBeLessThanOrEqual(view.heroCount)
          expect(mid, label).toBeLessThanOrEqual(view.midCount)
          return { drawn, tiers: [...tiers.slice(0, drawn)], triangles }
        }
        const shipped = run(false)
        const held = run(true)
        expect(held.drawn, `${n} plants`).toBeGreaterThanOrEqual(shipped.drawn)
        // Where nothing was left out, holding changes nothing.
        if (shipped.drawn === n) expect(held.tiers, `${n} plants`).toEqual(shipped.tiers)
        // A plant is left out only when one more far shape would not fit.
        if (held.drawn < n) expect(held.triangles + trianglesOf(held.drawn, 2), `${n} plants`).toBeGreaterThan(view.triangleBudget)
      }
    }
  })

  it('tells a plant a usable colour for whatever ground it stands in', () => {
    // The plant's material divides by this colour: a zero or a non-finite channel would turn
    // the plant black or white.
    for (const ice of [-1, 0, 0.5, 1, 2])
      for (const slope of [0, 0.1, 0.27, 0.6, 1]) {
        const c = glacialGroundColour(ice, slope, [0, 0, 0])
        for (const v of c) {
          expect(Number.isFinite(v), `ice ${ice} slope ${slope}`).toBe(true)
          expect(v, `ice ${ice} slope ${slope}`).toBeGreaterThan(0.05)
          expect(v, `ice ${ice} slope ${slope}`).toBeLessThanOrEqual(1)
        }
      }
  })

  // Bug: a browser refuses a shader that takes in one value too many, and then not one plant is drawn.
  it('builds one shader with both lights, inside the inputs every browser allows', () => {
    const atlas = createGlacialFloraAtlas()
    const geo = buildGlacialVariants()[0].far
    const { material } = createGlacialFloraMaterial(atlas.texture)
    // As the game dresses it (GlacialFlora.ts).
    usePlantIrradiance(material)
    applyCurve(material, 'instance')
    const mesh = new T.InstancedMesh(geo, material, 1)
    mesh.setMatrixAt(0, new T.Matrix4())
    mesh.setColorAt(0, new T.Color(1, 1, 1))
    expect(validateShaderMesh(mesh)).toEqual([])
    for (const backend of ['webgpu', 'webgl2'] as const) {
      const { used, limit, names } = pixelInputs(mesh, backend)
      console.log(`GLACIAL-INPUTS ${backend} ${used} of ${limit}`)
      expect(used, names.join(' ')).toBeLessThanOrEqual(limit)
    }
    material.dispose()
    geo.dispose()
    atlas.texture.dispose()
  })
})
