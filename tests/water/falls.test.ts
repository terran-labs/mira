import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { RIVER_DRAPE_DEPTH, buildFallSheet, riverPieces } from '../../src/world/water/falls'
import { fallsFromRivers } from '../../src/world/water/mist'
import { buildRiverSurface } from '../../src/world/water/surface'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'

const lip = { x: 0, y: 10, z: 0 }, foot = { x: 8, y: 0, z: 0 }
const empty = { heightAt: () => -10 }

describe('falling sheets', () => {
  it('joins the lip and pool with a flush rounded crest, accelerating arc, and submerged plunge tuck', () => {
    const g = buildFallSheet(empty, lip, foot, 2, 9.81, 6)!
    expect(g).not.toBeNull()
    const p = g.getAttribute('position'), uv = g.getAttribute('uv'), n = g.getAttribute('normal')
    const duration = Math.sqrt(2 * 10 / 9.81)
    // Flush rounded lead-in at lip height with upward water normal (zero +0.04 m vertical step).
    expect(p.getY(0)).toBeCloseTo(10, 4)
    expect(n.getY(0)).toBeGreaterThan(0.95)
    // Bottom tucks cleanly into the receiving pool below foot.y (zero floating bottom edge).
    expect(p.getX(p.count - 1)).toBeGreaterThanOrEqual(8)
    expect(p.getY(p.count - 1)).toBeLessThan(0)
    expect(p.getY(p.count - 1)).toBeCloseTo(-0.45, 2)
    for (let i = 0; i < p.count; i++) {
      const t = uv.getY(i)
      if (t >= 0 && t <= duration + 1e-5) {
        expect(p.getY(i)).toBeCloseTo(10 - .5 * 9.81 * t * t, 4)
      }
    }
    g.dispose()
  })
  it('rejects an arc pierced between its banks', () => {
    const ridge = { heightAt: (x: number, z: number) => Math.abs(z) < .3 && x > 3 && x < 5 ? 12 : -10 }
    expect(buildFallSheet(ridge, lip, foot, 2, 9.81, 6)).toBeNull()
  })
  it('keeps shallow, blocked or excessively fast flows as cascades', () => {
    expect(buildFallSheet(empty, lip, { ...foot, x: 30 }, 2, 9.81, 6)).toBeNull()
    expect(buildFallSheet({ heightAt: () => 20 }, lip, foot, 2, 9.81, 6)).toBeNull()
    expect(buildFallSheet(empty, lip, foot, 2, 9.81, 1)).toBeNull()
    expect(buildFallSheet(empty, lip, foot, 2, 0, 6)).toBeNull()
  })
})

describe('rivers off a drop', () => {
  // A plateau at 20 m ending in a cliff at x = 30, a plunge pool surface at 2 m below it.
  const cliff = { heightAt: (x: number) => (x < 30 ? 20 : 0) }
  const pool = (x: number) => (x >= 30 ? 2 : -Infinity)
  // The planned surface runs level past the lip, as the generator plans it over a carved pool.
  const planned = Array.from({ length: 11 }, (_, i) => ({ x: i * 6, y: 21.2 - i * .05, z: 0 }))

  it('never draws a vertex hanging above both the ground and the receiving water', () => {
    const before = buildRiverSurface(cliff, planned, 10, () => 1)
    expect(highestFloat(cliff, pool, before, 10)).toBeGreaterThan(15)
    const pieces = riverPieces(cliff, planned, 9, pool, 9.81, 6)
    const after = buildRiverSurface(cliff, pieces.points, 10, () => 1)
    expect(highestFloat(cliff, pool, after, 10)).toBeLessThanOrEqual(1e-3)
    // It stops at the pool instead of lying on top of it.
    const end = pieces.points.at(-1)!
    expect(end.x).toBeGreaterThanOrEqual(30)
    expect(end.x).toBeLessThan(36)
    expect(end.y).toBeCloseTo(2)
    // The level water reaches the edge itself before it falls.
    expect(pieces.points.some((p) => p.x > 29.5 && p.x <= 30 && p.y > 20)).toBe(true)
  })

  it('falls from the lip to the pool with a sheet and mist at the foot', () => {
    const pieces = riverPieces(cliff, planned, 9, pool, 9.81, 6)
    expect(pieces.sheets.length).toBe(1)
    const p = pieces.sheets[0].getAttribute('position')
    // From the planned surface at the edge to the pool, landing out from the cliff foot and tucking in.
    expect(p.getY(0)).toBeCloseTo(21.2 - 5 * .05, 1)
    expect(p.getY(p.count - 1)).toBeLessThan(2)
    expect(p.getY(p.count - 1)).toBeCloseTo(1.55, 2)
    expect(p.getX(p.count - 1)).toBeGreaterThan(30)
    const falls = fallsFromRivers([pieces])
    expect(falls).toHaveLength(1)
    expect(falls[0].y).toBeCloseTo(2)
  })

  it('leaves no floating river surface on the ice moon Vagard III (seed 1)', () => {
    applyPlanet('ice', 1)
    const data = generateTerrain(1, currentTerrainSettings())
    const ground = new HeightSampler(data)
    const lava = data.lava
    const waterAt = (x: number, z: number) => {
      let y = data.settings.dry ? -Infinity : 0
      for (const b of lava.lake ? [lava.lake, ...lava.pools] : lava.pools) {
        if ((x - b.x) ** 2 + (z - b.z) ** 2 < b.radius ** 2) y = Math.max(y, b.surface)
      }
      return y
    }
    let worstBefore = 0, worstAfter = 0
    for (const r of lava.rivers) {
      const before = buildRiverSurface(ground, r.points, r.width + 1.5, () => 1)
      worstBefore = Math.max(worstBefore, highestFloat(ground, waterAt, before, r.width + 1.5))
      const pieces = riverPieces(ground, r.points, r.width, waterAt, 9.81, 6)
      const after = buildRiverSurface(ground, pieces.points, r.width + 1.5, () => 1)
      worstAfter = Math.max(worstAfter, highestFloat(ground, waterAt, after, r.width + 1.5))
    }
    // River 1 ran its last 18 m level over its mouth pool, 4 m above the water.
    expect(worstBefore).toBeGreaterThan(3)
    expect(worstAfter).toBeLessThanOrEqual(.25)
  })
})

/**
 * Metres the highest ribbon vertex that could hang in the air stands above both the water depth
 * over the ground and the receiving water: the centre line (the drape's own) and the outer edges.
 * Columns in between lie level across the river (surface.ts buildRiverSurface), over water that
 * may run deeper on one side of the bed, which is not floating.
 */
function highestFloat(ground: { heightAt(x: number, z: number): number }, waterAt: (x: number, z: number) => number, g: THREE.BufferGeometry, width: number): number {
  const p = g.getAttribute('position'), uv = g.getAttribute('uv')
  let worst = -Infinity
  for (let i = 0; i < p.count; i++) {
    // uv.x is the offset across: the centre line, or an outer edge.
    const offset = Math.abs(uv.getX(i))
    if (offset > 1e-6 && Math.abs(offset - width / 2) > 1e-6) continue
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
    worst = Math.max(worst, y - Math.max(ground.heightAt(x, z) + RIVER_DRAPE_DEPTH, waterAt(x, z)))
  }
  g.dispose()
  return worst
}

describe('covered liquid preparation', () => {
  it('binds the sky capture before the first playable water frame', () => {
    applyPlanet('alpine', 1)
    const scene = new THREE.Scene()
    const volcanics = new Volcanics(scene, new HeightSampler(generateTerrain(1, currentTerrainSettings())))
    const capture = new THREE.Texture()
    try {
      scene.environment = capture
      const materials = [volcanics['newSea'], volcanics['newStill'], volcanics['newRiver']].map(surface => surface.material)
      volcanics.prepareWorldDraw()
      for (const material of materials) expect(material.envMap).toBe(capture)
      const versions = materials.map(material => material.version)
      volcanics.renderUpdate(1 / 60)
      volcanics.prepareWorldDraw()
      expect(materials.map(material => material.version)).toEqual(versions)
    } finally {
      volcanics.dispose()
      capture.dispose()
    }
  })

  it.each(['volcanic', 'obsidian', 'alpine'] as const)('prepares live lava batches and dormant eruption layers before play (%s)', planet => {
    applyPlanet(planet, 1)
    const scene = new THREE.Scene()
    const ground = new HeightSampler(generateTerrain(1, currentTerrainSettings()))
    const volcanics = new Volcanics(scene, ground)
    try {
      volcanics.prepareCoveredDraw()
      const layers = [...volcanics.precompileMeshes()]
      expect(layers.map(mesh => mesh.name)).toEqual(
        planet === 'alpine'
          ? ['waterfall-mist']
          : ['geyser-flame', 'geyser-smoke', 'Lava bank stones fine', 'Lava bank stones coarse', 'Lava bank stones fine edge', 'lava-bank-embers', 'lava-bank-fumes'],
      )
      expect([...volcanics.precompileQualityMeshes()]).toEqual(layers)
      expect([...volcanics.precompileFirstMeshes()]).toEqual(layers)
      for (const mesh of layers) {
        expect(scene.getObjectById(mesh.id)).toBe(mesh)
        if (mesh.name) expect(scene.getObjectByName(mesh.name)).toBe(mesh)
      }
      if (planet !== 'alpine') {
        const ventKinds = new Set(ground.data.vents.map(vent => vent.kind))
        expect(ventKinds.size).toBeGreaterThan(0)
        for (const name of ['lava-flames', 'lava-ambient', 'lava-ambient-smoke', ...[...ventKinds].map(kind => `lava-vent-${kind}`)]) {
          const mesh = scene.getObjectByName(name) as THREE.Mesh<THREE.InstancedBufferGeometry>
          expect(mesh?.visible, name).toBe(true)
          expect(mesh.geometry.instanceCount, name).toBeGreaterThan(0)
        }
      }
    } finally {
      volcanics.dispose()
    }
  })
})

describe('volcanics waterfall and river placement (#139)', () => {
  it('places lakes, pools, rivers, and waterfall sheets in canonical world coordinates and wraps by whole tiles', () => {
    for (const planet of ['archipelago', 'volcanic', 'alpine', 'desert'] as const) {
      applyPlanet(planet, 1)
      const data = generateTerrain(1, currentTerrainSettings())
      const sampler = new HeightSampler(data)
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera()
      camera.position.set(0, 50, 0)
      const volcanics = new Volcanics(scene, sampler, () => 1, () => 1, camera)
      try {
        const entries = (volcanics as unknown as { meshes: { mesh: THREE.Mesh; x: number; z: number }[] }).meshes
        expect(entries.length, `${planet} has inland/flow meshes`).toBeGreaterThan(0)
        for (const entry of entries) {
          const geometry = entry.mesh.geometry
          const slope = geometry.getAttribute('slope')
          if (slope) {
            const position = geometry.getAttribute('position'), edge = geometry.getAttribute('edge')
            // Under waterwaysV2, bank-tucked outer skirts sit inside raised terrain banks with edge === 1.25.
            const minWetEdge = data.settings.waterwaysV2 ? 1.25 : 0
            for (let i = 0; i < position.count; i++) {
              if (slope.getX(i) <= 0.3 || edge.getX(i) <= minWetEdge) continue
              expect(position.getY(i), planet).toBeGreaterThan(sampler.heightAt(position.getX(i), position.getZ(i)))
            }
          }
          expect(entry.mesh.position.x, `${planet} origin shift x`).toBe(0)
          expect(entry.mesh.position.z, `${planet} origin shift z`).toBe(0)
        }
        // Crossing the wrap seam moves meshes only by exact integer multiples of data.size.
        camera.position.set(data.size * 0.75, 50, -data.size * 0.75)
        volcanics.afterCamera()
        for (const entry of entries) {
          const stepsX = Math.round(entry.mesh.position.x / data.size)
          const stepsZ = Math.round(entry.mesh.position.z / data.size)
          expect(entry.mesh.position.x, `${planet} wrap shift x`).toBeCloseTo(stepsX * data.size, 6)
          expect(entry.mesh.position.z, `${planet} wrap shift z`).toBeCloseTo(stepsZ * data.size, 6)
          expect(Math.abs(entry.x + entry.mesh.position.x - camera.position.x), `${planet} wrapped center x`).toBeLessThanOrEqual(data.size / 2 + 1e-6)
          expect(Math.abs(entry.z + entry.mesh.position.z - camera.position.z), `${planet} wrapped center z`).toBeLessThanOrEqual(data.size / 2 + 1e-6)
        }
      } finally {
        volcanics.dispose()
      }
    }
  })
})
