/**
 * Wildflowers (issue 313). The owner on 5 December 2026: "the flowers are much too regular. If
 * you are going to have flowers, you should have multiple varieties of flowers and vary them
 * more." What must stay true: several kinds grow, gathered into pockets with open grass
 * between them, each plant its own size, lean and shade; every kind stays under the height cap
 * and keeps its height in the distance; and with the preview off the meadow is as shipped.
 * How many flowers a meadow holds is tuning, and is printed here, not asserted.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { wildflowers } from '../../shared/previewParams'
import { FLORA, wildflowerKinds, type Ground, type LayerSpec, type Plant } from '../../src/world/terrain/flora'
import { CLUMP, MAX_PLANT_HEIGHT, POCKET, clumpAt, coverHeights, layerShapes, plantTop } from '../../src/world/terrain/groundcover'
import { phash2, pperlin } from '../../src/world/terrain/noise'

const saved = wildflowers.value
afterEach(() => { wildflowers.value = saved })

/** A square of meadow, in cells of the flowers' grid, wrapped like a world. */
const N = 256, SPACING = 1.6, SIZE = N * SPACING
const triangles = (g: { getAttribute(name: string): { count: number } }) => g.getAttribute('position').count / 3

/** The flower layer of a look: the one on the flowers' grid that is not grass, seed heads or night life. */
function flowerLayer(look: number): LayerSpec {
  const layers = FLORA[look].layers(100)
  return layers.find((l) => l.shapes) ?? layers.filter((l) => l.n === 80 && l.spacing === SPACING && !l.motes)[1]
}

interface Grown { x: number; z: number; shape: number; scale: number; lx: number; lz: number; tint: string }

/** Plant the whole square the way Layer.plantCell hands ground to a layer. */
function plantMeadow(layer: LayerSpec): Grown[] {
  const grown: Grown[] = []
  const g: Ground = { x: 0, z: 0, y: 12, patch: 0, region: 0, rock: 0, flow: 0, clumpD: 0, clump: 0, outX: 0, outZ: 0, treeLine: 100, pocket: 0 }
  const out: Plant = { scale: 0, r: 1, g: 1, b: 1, lx: 0, lz: 0, shape: 0 }
  const noise = (x: number, z: number, cycles: number, seed: number) => 0.5 + 0.5 * pperlin((x / SIZE) * cycles, (z / SIZE) * cycles, seed, cycles, cycles)
  for (let cx = 0; cx < N; cx++) for (let cz = 0; cz < N; cz++) {
    const h = phash2(cx, cz, 91, N)
    g.x = (cx + 0.1 + 0.8 * ((h & 1023) / 1023)) * SPACING
    g.z = (cz + 0.1 + 0.8 * (((h >>> 10) & 1023) / 1023)) * SPACING
    g.patch = noise(g.x, g.z, Math.max(1, Math.round(SIZE * 0.012)), 9)
    g.region = noise(g.x, g.z, Math.max(1, Math.round(SIZE * 0.004)), 4242)
    g.pocket = noise(g.x, g.z, Math.round(SIZE / POCKET), 21)
    clumpAt(g, g.x, g.z, Math.round(SIZE / CLUMP), 5)
    out.scale = 0; out.lx = 0; out.lz = 0; out.shape = 0
    layer.grow(g, h, out)
    if (out.scale > 0) grown.push({ x: cx, z: cz, shape: out.shape, scale: out.scale, lx: out.lx, lz: out.lz, tint: [out.r, out.g, out.b].map((v) => v.toFixed(1)).join() })
  }
  return grown
}

/** Plants in each block of 8 by 8 cells (12.8 m). */
function blocks(grown: Grown[]): Uint16Array {
  const counts = new Uint16Array((N / 8) ** 2)
  for (const p of grown) counts[(p.x >> 3) * (N / 8) + (p.z >> 3)]++
  return counts
}

describe.each([[2, 'alpine'], [3, 'archipelago']] as const)('wildflowers on %i (%s)', (look, name) => {
  it('leaves the meadow as shipped with the preview off', () => {
    wildflowers.value = 0
    expect(FLORA[look].layers(100).filter(l => !l.motes).some(l => l.shapes || l.pockets)).toBe(false)
    expect(wildflowerKinds(look).length).toBeGreaterThan(0)
  })

  it('grows every kind, in pockets with open grass between, each plant its own', () => {
    wildflowers.value = 0
    const before = plantMeadow(flowerLayer(look))
    wildflowers.value = 1
    const layer = flowerLayer(look)
    const kinds = wildflowerKinds(look)
    const shapes = layerShapes(layer)
    expect(shapes.length).toBe(kinds.length)
    expect(shapes.length).toBeGreaterThanOrEqual(4)
    const grown = plantMeadow(layer)

    // Varieties: every kind grows, and none is the whole meadow.
    const perKind = kinds.map((_, i) => grown.filter((p) => p.shape === i).length)
    for (const n of perKind) {
      expect(n).toBeGreaterThan(grown.length * 0.04)
      expect(n).toBeLessThan(grown.length * 0.6)
    }

    // Not evenly peppered: much of the meadow is open grass (a block with at most one stray),
    // and where flowers grow they gather. An even scatter of as many plants would leave
    // almost no block open.
    const counts = blocks(grown), mean = grown.length / counts.length
    const empty = counts.filter((c) => c <= 1).length / counts.length
    const densest = Math.max(...counts)
    const dispersion = counts.reduce((sum, c) => sum + (c - mean) ** 2, 0) / counts.length / mean

    // Reported, not asserted: what the meadow holds and what it costs to draw.
    const beforeLayer = (() => { wildflowers.value = 0; const l = flowerLayer(look); wildflowers.value = 1; return l })()
    const cost = (plants: Grown[], l: LayerSpec, far: boolean) => plants.reduce((sum, p) => {
      const s = layerShapes(l)[p.shape]
      return sum + triangles(far && s.far ? s.far : s.geometry)
    }, 0) / (N * N)
    process.stdout.write(`wildflowers ${name}: ${grown.length} plants in ${N * N} cells (was ${before.length}); `
      + `${kinds.map((k, i) => `${k.name} ${perKind[i]} (${triangles(shapes[i].geometry)}/${triangles(shapes[i].far!)} tris)`).join(', ')}; `
      + `open 12.8 m blocks ${(empty * 100).toFixed(0)}% (was ${(blocks(before).filter((c) => c <= 1).length / counts.length * 100).toFixed(0)}%), densest ${densest}, dispersion ${dispersion.toFixed(1)}; `
      + `triangles per cell near ${cost(grown, layer, false).toFixed(1)} (was ${cost(before, beforeLayer, false).toFixed(1)}), `
      + `far ${cost(grown, layer, true).toFixed(1)} (was ${cost(before, beforeLayer, true).toFixed(1)})\n`)

    expect(empty).toBeGreaterThan(0.05)
    // Gathered: block counts vary several times more than an even scatter's would (1 for Poisson).
    expect(dispersion).toBeGreaterThan(3)

    // Each plant its own: sizes, leans in every direction, and many shades.
    const scales = grown.map((p) => p.scale)
    expect(Math.max(...scales) / Math.min(...scales)).toBeGreaterThan(2)
    for (const sign of [1, -1]) {
      expect(grown.filter((p) => p.lx * sign > 0.05).length).toBeGreaterThan(grown.length * 0.1)
      expect(grown.filter((p) => p.lz * sign > 0.05).length).toBeGreaterThan(grown.length * 0.1)
    }
    expect(new Set(grown.map((p) => `${p.shape}:${p.tint}`)).size).toBeGreaterThanOrEqual(kinds.length * 3)

    // No kind outgrows the instance room the layer gives each shape, in any window the size
    // of the layer's own grid.
    const room = layer.n * layer.n * (layer.share ?? 1)
    for (let wx = 0; wx + layer.n <= N; wx += 44) for (let wz = 0; wz + layer.n <= N; wz += 44) {
      const inWindow = new Array(kinds.length).fill(0)
      for (const p of grown) if (p.x >= wx && p.x < wx + layer.n && p.z >= wz && p.z < wz + layer.n) inWindow[p.shape]++
      for (const n of inWindow) expect(n).toBeLessThan(room)
    }

  })

  it('keeps every kind under the height cap and as tall in the distance', () => {
    wildflowers.value = 1
    for (const l of coverHeights(look)) expect(l.capped).toBeLessThanOrEqual(MAX_PLANT_HEIGHT + 1e-6)
    for (const kind of wildflowerKinds(look)) {
      const near = plantTop(kind.shape.geometry), far = plantTop(kind.shape.far!)
      expect(near).toBeLessThanOrEqual(MAX_PLANT_HEIGHT)
      // The far shape stands as tall as the full one: no plant grows or shrinks as it changes.
      expect(Math.abs(far - near)).toBeLessThan(0.05)
      expect(triangles(kind.shape.far!)).toBeLessThan(triangles(kind.shape.geometry) / 2)
      const positions = kind.shape.geometry.getAttribute('position').array as Float32Array
      expect(positions.every(Number.isFinite)).toBe(true)
    }
  })
})
