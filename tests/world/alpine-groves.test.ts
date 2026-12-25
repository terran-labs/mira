import { describe, expect, it } from 'vitest'
import { scenerySpringPhysics } from '../../shared/previewParams'
import { wrapCoord } from '../../shared/wrap'
import { tyreGeometry } from '../../src/vehicles/MiraBuggy'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { cavernMagmaPoolSurfaceAt } from '../../src/world/terrain/caves/cavernShape'
import { forestPass, SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { hash2 } from '../../src/world/terrain/noise'
import { MAX_GRADE } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SceneryCatalog } from '../../src/world/terrain/sceneryCatalog'
import { springCavePoolSurfaceAt } from '../../src/world/terrain/springCaveLayout'
import { treeContact } from '../../src/world/terrain/trees'

const alpine = PLANETS.find(({ id }) => id === 'alpine')!
const sea = Number(alpine.values['world.lavaAltitude'])
const springs = Boolean(alpine.values['world.scenerySpringPhysics'] ?? scenerySpringPhysics.def.default)
const tyre = tyreGeometry(1)
// A whole tyre radius beside the hub overestimates the stock tyre half-width during steering.
const buggyHalfWidth = tyre.x + tyre.radius
const targetPitchM = 8
const targetWindowM = 48

// These three species have private capsule dimensions in trees.ts. The other solid
// species come directly from the same catalog that Trees uses.
const stem: Record<number, { radius: number; tip: number; lean: number }> = {
  [SPECIES.conifer]: SceneryCatalog.conifer.stem,
  [SPECIES.broadleaf]: SceneryCatalog.broadleaf.stem,
  [SPECIES.palm]: SceneryCatalog.palm.stem,
  [SPECIES.cactus]: SceneryCatalog.cactus.stem,
  [SPECIES.snag]: SceneryCatalog.snag.stem,
  [SPECIES.alpineFir]: { radius: .52, tip: .37, lean: .08 },
  [SPECIES.alpineHemlock]: { radius: .58, tip: .4, lean: .18 },
  [SPECIES.alpineKrum]: { radius: .35, tip: .2, lean: .65 },
}

function matchingSlots(before: Float32Array, after: Float32Array) {
  const sameTuple = (a: number, b: number) => {
    for (let field = 0; field < TREE_STRIDE; field++) {
      if (!Object.is(before[a + field], after[b + field])) return false
    }
    return true
  }
  const matches: number[] = []
  let a = 0
  for (let b = 0; b < after.length; b += TREE_STRIDE) {
    while (a < before.length && !sameTuple(a, b)) a += TREE_STRIDE
    if (a === before.length) throw Error(`Grove added, modified or reordered tree tuple ${b / TREE_STRIDE}`)
    matches.push(a / TREE_STRIDE)
    a += TREE_STRIDE
  }
  return matches
}

function surveyGrid(data: TerrainData) {
  const n = Math.ceil(data.size / targetPitchM), pitch = data.size / n, half = data.size / 2
  const cellArea = pitch * pitch, sampler = new HeightSampler(data)
  const viable = new Uint8Array(n * n)
  const wrap = (i: number) => (i + n) % n
  const index = (x: number, z: number) => wrap(z) * n + wrap(x)
  const normal = { x: 0, y: 1, z: 0 }
  const minNormalY = 1 / Math.hypot(1, MAX_GRADE)
  function dryAndGentle(x: number, z: number) {
    x = wrapCoord(x, data.size)
    z = wrapCoord(z, data.size)
    const ground = sampler.heightAt(x, z)
    if (ground <= sea || sampler.normalAt(x, z, normal).y < minNormalY) return false
    // Native river surfaces also exclude potentially wet ground along a raised or seated bank.
    const inland = lavaSurfaceAt(data.lava, x, z, sea)
    const spring = springCavePoolSurfaceAt(data.caves, x, z, inland)
    return ground > cavernMagmaPoolSurfaceAt(data.caverns ?? [], x, z, spring)
  }
  const offsets = [[0, 0], [-.5, 0], [.5, 0], [0, -.5], [0, .5]] as const
  let viableCells = 0
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    const cx = (x + .5) * pitch - half, cz = (z + .5) * pitch - half
    if (offsets.every(([dx, dz]) => dryAndGentle(cx + pitch * dx, cz + pitch * dz))) {
      viable[z * n + x] = 1
      viableCells++
    }
  }
  return { n, pitch, half, index, viable, cellArea, viableCells }
}

function densestWindow(counts: Uint16Array, n: number, width: number) {
  // An integral image with enough wrapped padding to query every possible window origin.
  const extent = n + width, sum = new Uint32Array(extent * extent)
  for (let z = 1; z < extent; z++) {
    let row = 0
    for (let x = 1; x < extent; x++) {
      row += counts[((z - 1) % n) * n + ((x - 1) % n)]
      sum[z * extent + x] = row + sum[(z - 1) * extent + x]
    }
  }
  let max = 0
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    const bottom = (z + width) * extent, top = z * extent
    max = Math.max(max, sum[bottom + x + width] - sum[top + x + width] - sum[bottom + x] + sum[top + x])
  }
  return max
}

function groveMetrics(data: TerrainData, grid: ReturnType<typeof surveyGrid>) {
  const { n, pitch, half, index, viable, cellArea, viableCells } = grid
  const occupied = new Uint8Array(n * n), blocked = new Uint8Array(n * n), counts = new Uint16Array(n * n)
  let solidTrunks = 0, trunksOnViableGround = 0
  for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
    const x = data.trees[i], z = data.trees[i + 2], scale = data.trees[i + 3], species = data.trees[i + 4]
    if (treeContact(species, scale, springs) !== 'solid') continue
    solidTrunks++
    const cell = index(Math.floor((x + half) / pitch), Math.floor((z + half) / pitch))
    // Count even steep hillside stands when comparing the densest grove.
    counts[cell]++
    if (viable[cell]) trunksOnViableGround++
    const slot = data.treeOriginalSlots?.[i / TREE_STRIDE] ?? i / TREE_STRIDE
    const hash = hash2(slot, 7, data.seed)
    const { radius, tip, lean } = stem[species]
    const girth = scale * (.85 + .3 * (((hash >>> 8) & 255) / 255))
    const angle = species === SPECIES.alpineKrum ? 2 * (-.33 + ((hash & 255) / 255 - .5) * .48) : (hash & 255) * 2 * Math.PI / 255
    const dx = lean * girth * Math.cos(angle), dz = -lean * girth * Math.sin(angle)
    // Extend the full stem axis by the physical capsule radius and a half cell diagonal.
    // Using the full axis rather than the inset capsule endpoints is conservative in plan.
    const stemReach = (radius + tip) * .5 * girth + pitch / Math.SQRT2
    const reach = stemReach + buggyHalfWidth, axis2 = dx * dx + dz * dz
    const left = Math.floor((x + half + Math.min(0, dx) - reach) / pitch)
    const right = Math.floor((x + half + Math.max(0, dx) + reach) / pitch)
    const bottom = Math.floor((z + half + Math.min(0, dz) - reach) / pitch)
    const top = Math.floor((z + half + Math.max(0, dz) + reach) / pitch)
    for (let iz = bottom; iz <= top; iz++) for (let ix = left; ix <= right; ix++) {
      const k = index(ix, iz)
      if (!viable[k]) continue
      const px = (ix + .5) * pitch - half - x, pz = (iz + .5) * pitch - half - z
      const t = axis2 ? Math.max(0, Math.min(1, (px * dx + pz * dz) / axis2)) : 0
      const gap = Math.hypot(px - t * dx, pz - t * dz)
      if (gap <= stemReach) occupied[k] = 1
      if (gap <= reach) blocked[k] = 1
    }
  }

  const visited = new Uint8Array(n * n), queue = new Uint32Array(n * n)
  let openCells = 0, largest = 0, components = 0
  for (let cell = 0; cell < viable.length; cell++) {
    if (!viable[cell] || blocked[cell] || visited[cell]) continue
    visited[cell] = 1
    components++
    let head = 0, tail = 1
    queue[0] = cell
    while (head < tail) {
      const k = queue[head++], x = k % n, z = Math.floor(k / n)
      for (const next of [index(x - 1, z), index(x + 1, z), index(x, z - 1), index(x, z + 1)]) {
        if (!viable[next] || blocked[next] || visited[next]) continue
        visited[next] = 1
        queue[tail++] = next
      }
    }
    openCells += tail
    largest = Math.max(largest, tail)
  }
  const width = Math.max(1, Math.round(targetWindowM / pitch)), windowArea = width * width * cellArea
  const densestTrunks = densestWindow(counts, n, width)
  return {
    blocked,
    report: {
      solidTrunks, trunksOnViableGround,
      occupiedM2: occupied.reduce((sum, hit) => sum + hit, 0) * cellArea,
      densestTrunks, densestTrunksPerHectare: densestTrunks * 10000 / windowArea,
      openM2: openCells * cellArea, openCoverage: openCells / viableCells, components,
      largestOpenM2: largest * cellArea, largestOpenCoverage: largest / viableCells,
    },
  }
}

describe('Alpine grove thinning', () => {
  it.each([1, 373048])('removes only original vegetation on seed %i', seed => {
    const data = generateTerrain(seed, {
      ...settingsForRecipe(alpine), alpineAscent: 1, alpineRelief: 2, treeCover: .7,
    })
    // Replay only vegetation. Both layouts use the same relief 2 height grid.
    const baseline: TerrainData = { ...data, settings: { ...data.settings, alpineRelief: 1 } }
    forestPass.run(baseline)
    expect(data.trees.length % TREE_STRIDE).toBe(0)
    expect(baseline.trees.length % TREE_STRIDE).toBe(0)
    // Both layouts take the same cliff-face trees off (#917) and keep each survivor's planted slot,
    // so a grove survivor's slot is the slot its baseline twin carries.
    const baseSlot = (i: number) => baseline.treeOriginalSlots?.[i] ?? i
    const originals = matchingSlots(baseline.trees, data.trees).map(baseSlot)
    expect(data.treeOriginalSlots ? [...data.treeOriginalSlots] : undefined).toEqual(originals)

    const grid = surveyGrid(data)
    expect(grid.viableCells).toBeGreaterThan(0)
    const before = groveMetrics(baseline, grid), after = groveMetrics(data, grid)
    console.info('Alpine grove survey', JSON.stringify({
      seed, gridPitchM: grid.pitch, windowM: Math.max(1, Math.round(targetWindowM / grid.pitch)) * grid.pitch,
      maxGrade: MAX_GRADE, seaLevelM: sea, buggyWidthM: 2 * buggyHalfWidth,
      viableM2: grid.viableCells * grid.cellArea, before: before.report, after: after.report,
    }))
    expect(after.report.solidTrunks).toBeGreaterThan(0)
    expect(after.report.solidTrunks).toBeLessThan(before.report.solidTrunks)
    expect(after.report.densestTrunks).toBeLessThanOrEqual(before.report.densestTrunks)
    expect(after.blocked.every((blocked, i) => !blocked || before.blocked[i])).toBe(true)
  })
})
