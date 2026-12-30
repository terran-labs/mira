/**
 * Glacial ice hall hanging crystal cluster visibility (#1606).
 *
 * Bugs these catch:
 *   - hanging crystal clusters and their stone bases inside Glacial's blue-lit ice hall collapse
 *     into a near-black silhouette (`RGB 8/12/19` against `RGB 41/71/89` blue ice) because
 *     `cave-finds` lacks `cave-rock`'s Glacial transmitted ice-hall ambient light;
 *   - adding ice-hall ambient light leaks glow into dark non-Glacial caves (Fire, Mire, Alpine,
 *     Desert, etc.) or makes Glacial crystals glow brighter than surrounding ice at midnight;
 *   - `cave-finds` WGSL/GLSL compilation regresses or adds extra texture bindings.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { createCaveFindMaterial, glacialIceHallAmbient } from '../../src/world/terrain/caves/caveFinds'
import { ICE_HALL_BASE_RGB, ICE_TURQUOISE, iceDaylight } from '../../src/world/terrain/caves/rockMaterial'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const NON_GLACIAL_LOOKS = [0, 1, 2, 3, 5, 6, 7, 8, 9] as const

describe('Glacial ice hall crystal cluster ambient light (#1606)', () => {

  it('matches Glacial blue-turquoise ice-hall light by day and stays subdued below ice at midnight', () => {
    const noon = glacialIceHallAmbient(4, 6.46, 0.369, 1.5)
    const day = iceDaylight(6.46, 0.369, 1.5)
    const rockNoonB = ICE_HALL_BASE_RGB[2] * (ICE_TURQUOISE[2] * day.x + 1)
    expect(noon.z).toBeCloseTo(rockNoonB, 4)
    expect(noon.z).toBeGreaterThan(noon.y)
    expect(noon.y).toBeGreaterThan(noon.x)
    expect(noon.z).toBeGreaterThan(0.25)

    // At full midnight (`sun = 0`), stays strictly below the surrounding ice wall's own base radiance
    // so clusters reflect the blue ice without glowing in darkness.
    const midnight = glacialIceHallAmbient(4, 0, 1.5, 1.5)
    expect(midnight.x).toBeGreaterThan(0)
    expect(midnight.z).toBeGreaterThan(midnight.y)
    expect(midnight.z).toBeLessThan(ICE_HALL_BASE_RGB[2] * 0.8)
    expect(midnight.z).toBeLessThan(noon.z * 0.15)
  })

  it('adds strictly zero ambient light on every non-Glacial world at noon and midnight', () => {
    for (const look of NON_GLACIAL_LOOKS) {
      for (const [sun, exp] of [[6.5, 0.37], [0.5, 0.9], [0, 1.5]] as const) {
        const v = glacialIceHallAmbient(look, sun, exp, 1.5)
        expect([v.x, v.y, v.z], `look ${look} sun ${sun}`).toEqual([0, 0, 0])
      }
    }
  })

  it('handles non-finite inputs without producing NaN or negative radiance', () => {
    const v = glacialIceHallAmbient(4, Number.NaN, Number.NaN, Number.NaN)
    expect(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)).toBe(true)
    expect(v.x).toBeGreaterThanOrEqual(0)
    expect(v.y).toBeGreaterThanOrEqual(0)
    expect(v.z).toBeGreaterThanOrEqual(0)
  })

  it('compiles cave-finds cleanly in WGSL and GLSL with zero extra textures and Glacial facet shading', () => {
    const sunOnGround = { value: new T.Color(6.46, 6.46, 6.46) }
    const mat = createCaveFindMaterial(sunOnGround)
    const box = new T.BoxGeometry()
    const count = box.getAttribute('position').count
    box.setAttribute('color', new T.BufferAttribute(new Float32Array(count * 3).fill(0.35), 3))
    box.setAttribute('findAttr', new T.BufferAttribute(new Float32Array(count * 4).fill(1), 4))
    const mesh = new T.Mesh(box, mat)
    try {
      for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
        const { vertex, fragment } = buildStages(mesh, Builder, [])
        expect(shaderScopeErrors(vertex, fragment, lang), `cave-finds (${lang})`).toEqual([])
        // Glacial ice-hall facet bounce terms must be emitted in the compiled shader (#1606).
        for (const lit of ['0.38', '0.18', '0.26', '2.2']) {
          expect(fragment.includes(lit), `cave-finds (${lang}) missing Glacial facet term ${lit}`).toBe(true)
        }
        // Only Three.js's DFG_LUT + the shared sky-access atlas texture may be bound in cave-finds (<= 2, matching #1254).
        const texBindings = lang === 'wgsl'
          ? (fragment.match(/\btexture_2d\b/g) ?? []).length
          : (fragment.match(/\buniform\s+sampler2D\b/g) ?? []).length
        expect(texBindings, `cave-finds (${lang}) texture bindings`).toBeLessThanOrEqual(2)
      }
    } finally {
      box.dispose()
      mat.dispose()
    }
  })
})
