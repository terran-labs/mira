/**
 * Grazing headlight normal stabilization (#1278).
 *
 * Bugs these catch:
 *   - at grazing headlight incidence on flat or gently sloped terrain (dot(N_geom, L) ~ 0.03..0.12),
 *     screen-space dFdx/dFdy bump normals swing dot(N_bump, L) from 0 (pitch-black troughs) to
 *     400%+ (blinding ridges), creating wavy horizontal zebra/diffractive streaks across the cone;
 *   - backfaces of hills or boulders facing away from the headlights bleed light;
 *   - steep slopes, cliffs, or cave walls facing the beam lose their 3D rock relief;
 *   - terrain or cave-rock materials fail WGSL/GLSL compilation or leak extra texture samplers
 *     when paired with two real-time HeadlightSpots.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import {
  HEADLIGHT_GRAZING_DOT_FLOOR,
  HEADLIGHT_GRAZING_RELIEF_END,
  HeadlightSpot,
  grazingHeadlightNormalFactor,
} from '../../src/vehicles/effects/headlightSpot'
import { lampsAsPainted } from '../../src/vehicles/effects/lampDarkGround'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

function makeTwoHeadlights(): T.SpotLight[] {
  const spots: T.SpotLight[] = []
  for (const x of [-0.6, 0.6]) {
    const spot = new HeadlightSpot(0xfffde0, 100, 50, Math.PI / 6, 1, 1)
    spot.position.set(x, 1.1, -1.8)
    spot.target.position.set(x, 0, -16)
    spots.push(spot)
  }
  return spots
}

function makeTerrainMesh(material: T.Material): T.Mesh {
  const geom = new T.PlaneGeometry(16, 16, 2, 2)
  geom.rotateX(-Math.PI / 2)
  const count = geom.attributes.position.count
  geom.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(count), 1))
  geom.setAttribute('road', new T.BufferAttribute(new Float32Array(count).fill(100), 1))
  geom.setAttribute('cavity', new T.BufferAttribute(new Float32Array(count), 1))
  return new T.Mesh(geom, material)
}

function makeCaveMesh(material: T.Material): T.Mesh {
  const geom = new T.BoxGeometry(4, 4, 4)
  const count = geom.attributes.position.count
  geom.setAttribute('cavernData', new T.BufferAttribute(new Float32Array(count * 4), 4))
  geom.setAttribute('caveFill', new T.BufferAttribute(new Float32Array(count), 1))
  geom.setAttribute('caveMouth', new T.BufferAttribute(new Float32Array(count), 1))
  return new T.Mesh(geom, material)
}

describe('grazing headlight normal stabilization (#1278)', () => {
  it('suppresses pitch-black troughs and 400% spikes at grazing incidence without backface bleed', () => {
    // Backfaces never bleed light regardless of bump normal tilt.
    for (const geomNL of [-1, -0.25, -1e-4, 0]) {
      for (const bumpNL of [-0.5, 0, 0.2, 0.8]) {
        expect(grazingHeadlightNormalFactor(geomNL, bumpNL)).toBe(0)
      }
    }
    expect(grazingHeadlightNormalFactor(Number.NaN, 0.5)).toBe(0)
    expect(grazingHeadlightNormalFactor(0.1, Number.POSITIVE_INFINITY)).toBe(0)

    // Flat ground 20 m ahead of a hovercraft: geomNL ~ 0.055, micro-bumps swing bumpNL by +/-0.25.
    const geomNL = 0.055
    const trough = grazingHeadlightNormalFactor(geomNL, geomNL - 0.25)
    const peak = grazingHeadlightNormalFactor(geomNL, geomNL + 0.25)
    // Trough stays lit (never collapses to 0 pitch black) and peak stays tightly bounded around geomNL.
    expect(trough).toBeGreaterThan(geomNL * 0.75)
    expect(peak).toBeLessThan(geomNL * 1.25)
    expect(peak / trough).toBeLessThan(1.5)
  })

  it('preserves 100% bump normal relief on hills, cliffs and cave walls facing the headlight', () => {
    for (const geomNL of [HEADLIGHT_GRAZING_RELIEF_END, 0.7, 0.95]) {
      for (const bumpNL of [0, 0.2, 0.65, 1]) {
        expect(grazingHeadlightNormalFactor(geomNL, bumpNL)).toBeCloseTo(bumpNL, 6)
      }
      expect(grazingHeadlightNormalFactor(geomNL, -0.2)).toBe(0)
    }
  })

  it('guarantees a strictly positive lifted dot floor across every unit normal/light pair', () => {
    // Verify the exact shader algebra: |L + lift * N|^2 = 1.0625 - b^2 >= 0.0625 for all b in [-1, 1].
    for (let i = -100; i <= 100; i++) {
      const b = i / 100
      const lift = Math.max(0, HEADLIGHT_GRAZING_DOT_FLOOR - b)
      const lenSq = 1 + 2 * lift * b + lift * lift
      const effDot = (b + lift) / Math.sqrt(lenSq)
      expect(lenSq).toBeGreaterThanOrEqual(HEADLIGHT_GRAZING_DOT_FLOOR * HEADLIGHT_GRAZING_DOT_FLOOR - 1e-9)
      expect(effDot).toBeGreaterThanOrEqual(0.24)
      expect(Number.isFinite(effDot)).toBe(true)
    }
  })

  it('compiles terrain (Glacial, Volcanic, Alpine) and cave-rock with two HeadlightSpots cleanly in WGSL and GLSL', () => {
    const spots = makeTwoHeadlights()
    const terrain = createTerrainMaterial()
    const cave = createCaveRock(terrain)
    const plainMat = new T.MeshStandardNodeMaterial({ color: 0x334455 })
    const animalMat = lampsAsPainted(new T.MeshStandardNodeMaterial({ color: 0x050505 }))
    const terrainMesh = makeTerrainMesh(terrain.material)
    const caveMesh = makeCaveMesh(cave.material)
    const plainMesh = new T.Mesh(new T.BoxGeometry(1, 1, 1), plainMat)
    const animalMesh = new T.Mesh(new T.BoxGeometry(1, 1, 1), animalMat)

    try {
      expect((terrain.material as { headlightBaseNormal?: unknown }).headlightBaseNormal).toBeDefined()
      expect((cave.material as { headlightBaseNormal?: unknown }).headlightBaseNormal).toBeDefined()

      for (const [label, look, lava, snow] of [
        ['Glacial', 4, false, 30],
        ['Volcanic', 0, true, 1e6],
        ['Alpine', 2, false, 120],
      ] as const) {
        terrain.setLook(look, lava, lava, snow)
        for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
          const st = buildStages(terrainMesh, Builder, spots)
          expect(shaderScopeErrors(st.vertex, st.fragment, lang), `${label} terrain (${lang})`).toEqual([])
        }
      }

      for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
        const caveSt = buildStages(caveMesh, Builder, spots)
        expect(shaderScopeErrors(caveSt.vertex, caveSt.fragment, lang), `cave-rock (${lang})`).toEqual([])
        const plainSt = buildStages(plainMesh, Builder, spots)
        expect(shaderScopeErrors(plainSt.vertex, plainSt.fragment, lang), `plain (${lang})`).toEqual([])
        const animalSt = buildStages(animalMesh, Builder, spots)
        expect(shaderScopeErrors(animalSt.vertex, animalSt.fragment, lang), `animal (${lang})`).toEqual([])
      }
    } finally {
      terrainMesh.geometry.dispose()
      caveMesh.geometry.dispose()
      plainMesh.geometry.dispose()
      animalMesh.geometry.dispose()
      plainMat.dispose()
      animalMat.dispose()
      cave.dispose()
      terrain.dispose()
    }
  })
})
