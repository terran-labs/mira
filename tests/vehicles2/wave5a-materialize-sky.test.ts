/**
 * Wave 5A graphics & orbital sky tests:
 *  - #538: Two-pass vertical beam-down materialize & X-ray solidify scan + WGSL/GLSL shader checks
 *  - #545: Alpine vs Archipelago orbital differentiation + rotating textured sky planets + WGSL/GLSL checks
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityLevel } from '../../src/core/quality'
import {
  materializeBeamDown, materializeScanIn, materializeXray,
  scanProgress, solidifyProgress, xrayScanInProgress,
} from '../../src/vehicles/effects/materializeParams'
import { ArrivalLook, ArrivalMaterials } from '../../src/vehicles/effects/arrivalLook'
import { ORDINARY_BODY, PLANETS } from '../../src/world/planets'
import { celestialSystem, projectCelestials } from '../../src/world/sky/ephemeris'
import {
  SKY_ATLAS_H, SKY_ATLAS_W, SkyPlanetAtlas, buildSkyPlanetTile,
  skyTexturedPlanets, skyTexturedPlanetsActive,
} from '../../src/world/sky/skyPlanetAtlas'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

describe('#538 two-pass vertical beam-down materialize and X-ray solidify scan', () => {
  it('keeps single-pass scan math when the scan-in share is zero and orders the two passes when it is not', () => {
    // Single-pass (scanInShare = 0) matches legacy scanProgress identically.
    for (const p of [0, 0.25, 0.5, 0.75, 1]) {
      expect(xrayScanInProgress(p, 0)).toBe(1)
      expect(solidifyProgress(p, 0.5, 0)).toBeCloseTo(scanProgress(p, 0.5), 6)
    }

    // Two-pass (0..45% Pass 1 beam-down, 45..55% suspended X-ray beat, 55..100% Pass 2 bottom-to-top solidify).
    expect(xrayScanInProgress(0, 0.45)).toBe(0)
    expect(xrayScanInProgress(0.225, 0.45)).toBeCloseTo(0.5, 5)
    expect(xrayScanInProgress(0.45, 0.45)).toBe(1)
    expect(solidifyProgress(0.45, 0.5, 0.45)).toBe(0)
    expect(solidifyProgress(0.50, 0.5, 0.45)).toBe(0)
    expect(solidifyProgress(0.55, 0.5, 0.45)).toBe(0)
    expect(solidifyProgress(0.775, 0.5, 0.45)).toBeCloseTo(0.5, 5)
    expect(solidifyProgress(1.0, 0.5, 0.45)).toBe(1)
  })

  it('sweeps xrayFront top-to-bottom in Pass 1, holds suspended in Beat, and climbs front bottom-to-top in Pass 2', () => {
    params.set(materializeScanIn.def.id, 0.45)
    params.set(materializeBeamDown.def.id, 1)
    params.set(materializeXray.def.id, 0.5)

    const terrain = { size: 100, heightAt: () => 0 } as never
    const look = new ArrivalLook(2, terrain)
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 4), new THREE.MeshBasicMaterial())
    const root = new THREE.Group()
    root.position.set(0, 3, 0)
    root.add(mesh)
    root.updateMatrixWorld(true)

    try {
      look.centre.set(0, 3, 0)
      look.start({ object: root, colors: { body: 0x224488, accent: 0x55ddff } }, false)

      // Pass 1 early & late: xrayFront descends top-to-bottom while solidify front waits at bottom.
      look.update(0.016, 0.1, 0, 1, 1)
      const p1Early = look.scanState
      look.update(0.016, 0.35, 0, 1, 1)
      const p1Late = look.scanState
      expect(p1Early.xrayDir).toBe(1)
      expect(p1Late.xrayDir).toBe(1)
      expect(p1Late.xrayFront).toBeLessThan(p1Early.xrayFront)
      expect(p1Early.front).toBeCloseTo(p1Late.front, 5)

      // Suspended X-ray beat (50%): Pass 1 complete (xrayDir = 0), Pass 2 hasn't climbed yet.
      look.update(0.016, 0.5, 0, 1, 1)
      const beat = look.scanState
      expect(beat.xrayDir).toBe(0)
      expect(beat.front).toBeCloseTo(p1Early.front, 5)

      // Pass 2 solidification (70% -> 95%): front climbs smoothly bottom-to-top.
      look.update(0.016, 0.7, 0, 1, 1)
      const p2Mid = look.scanState
      look.update(0.016, 0.95, 0, 1, 1)
      const p2High = look.scanState
      expect(p2Mid.front).toBeGreaterThan(beat.front)
      expect(p2High.front).toBeGreaterThan(p2Mid.front)
    } finally {
      look.dispose()
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
    }
  })

  it('compiles the arrival ghost shader for both faces in WGSL and GLSL', () => {
    const materials = new ArrivalMaterials()

    const geo = new THREE.BoxGeometry(1, 1, 1)
    const mesh = new THREE.Mesh(geo, materials.ghost)
    const beforeSide = materials.ghost.side
    try {
      for (const [lang, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
        materials.ghost.side = THREE.FrontSide
        const front = buildStages(mesh, Builder)
        expect(shaderScopeErrors(front.vertex, front.fragment, lang), `ArrivalMaterials.ghost FrontSide (${lang})`).toEqual([])

        materials.ghost.side = THREE.BackSide
        const back = buildStages(mesh, Builder)
        expect(shaderScopeErrors(back.vertex, back.fragment, lang), `ArrivalMaterials.ghost BackSide (${lang})`).toEqual([])
      }
    } finally {
      materials.ghost.side = beforeSide
      geo.dispose()
      materials.dispose()
    }
  })
})

describe('#545 Alpine vs Archipelago orbital differentiation and rotating textured sky planets', () => {
  it('advances axial spin in ephemeris and packs rotating textured sky atlas on High+ with Obsidian night glow', () => {
    const bodies = PLANETS.map((p) => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: p.swatch[0] }))
    const system = celestialSystem(bodies)
    const t0 = projectCelestials(system, 'obsidian', 100, 12, 0, 0)
    const t1 = projectCelestials(system, 'obsidian', 160, 12, 0, 0)
    expect(t0.length).toBeGreaterThan(0)
    expect(Number.isFinite(t0[0].spin)).toBe(true)
    expect(t1[0].spin!).not.toBeCloseTo(t0[0].spin!, 6)

    // The parameter set to zero turns textured sky planets off at any level.
    expect(skyTexturedPlanetsActive(4, 0)).toBe(false)

    // Atlas packs tiles cleanly into one 512x128 RGBA texture and encodes lava seam glow in alpha.
    const obsidianTile = buildSkyPlanetTile('obsidian')!
    expect(obsidianTile).not.toBeNull()
    let glowingTexels = 0
    for (let i = 3; i < obsidianTile.length; i += 4) if (obsidianTile[i] > 20) glowingTexels++
    expect(glowingTexels).toBeGreaterThan(10)

    const atlas = new SkyPlanetAtlas()
    try {
      expect(atlas.texture.image.width).toBe(SKY_ATLAS_W)
      expect(atlas.texture.image.height).toBe(SKY_ATLAS_H)
      const budget = { remaining: 2 }
      expect(atlas.syncSlot(0, 'alpine', false, budget)).toBe(-1)
      expect(atlas.syncSlot(0, 'alpine', true, budget)).toBe(0)
      expect(atlas.syncSlot(1, 'archipelago', true, budget)).toBe(1)
    } finally {
      atlas.dispose()
    }
  })

  it('compiles AlienSkyMesh with rotating textured celestial planets cleanly in both WGSL and GLSL', () => {
    params.set(qualityLevel.def.id, 4)
    params.set(skyTexturedPlanets.def.id, 1)
    const sky = new AlienSkyMesh()
    try {
      for (const [lang, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
        const { vertex, fragment } = buildStages(sky, Builder)
        expect(shaderScopeErrors(vertex, fragment, lang), `AlienSkyMesh (${lang})`).toEqual([])
      }
    } finally {
      sky.geometry.dispose()
      ;(sky.material as THREE.Material).dispose()
    }
  }, 60_000)
})
