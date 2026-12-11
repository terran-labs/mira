// Every showroom material compiles on the device, not only as a node graph. The bug: the paint's
// etch function (#503, 1799709ce) read normalLocal inside a WGSL function, where the varying is
// out of scope, so the paint, the tyres and chrome rings and the stators failed to build on
// WebGPU and the vehicle drew with whatever was left. Checked for each role, both the merged
// palette and the per-surface path, every tier, on the WGSL and GLSL builders.
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { mergeStatic } from '../../src/vehicles/skins/mergeStatic'
import { applyShowroom, setRole, type SurfaceRole } from '../../src/vehicles/skins/showroom'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => { params.set(vehicleShading.def.id, vehicleShading.def.default); params.set('paint.metallicClearcoat', 0) })

/** A paint part Omega tags as multi-layer metallic (issue 532). */
const metallic = () => { const m = part('paint'); m.material.userData.metallicPaint = true; return m }

const part = (role: SurfaceRole, color = 0x3366aa) => new T.Mesh(new T.BoxGeometry(), setRole(new T.MeshStandardMaterial({ color, roughness: .4 }), role))

/** One vehicle-like root per build path; returns the meshes whose materials to compile. */
function rigs(): { name: string; root: T.Group; meshes: () => T.Mesh[] }[] {
  const single = (role: SurfaceRole) => { const root = new T.Group(), m = part(role); root.add(m); return { name: `single ${role}`, root, meshes: () => [m] } }
  const merged = (name: string, roles: SurfaceRole[]) => {
    const root = new T.Group()
    for (const r of roles) root.add(part(r))
    mergeStatic(root, true)
    return { name, root, meshes: () => root.children.filter((o): o is T.Mesh => o instanceof T.Mesh) }
  }
  const tank = () => {
    // Untagged physical clear coat material: inferred as paint, keeps its own coat.
    const root = new T.Group(), m = new T.Mesh(new T.BoxGeometry(), new T.MeshPhysicalMaterial({ color: 0x556644, roughness: .36, clearcoat: .5, clearcoatRoughness: .15 }))
    root.add(m); return { name: 'single authored clear coat', root, meshes: () => [m] }
  }
  return [
    // The cockpit canopy's force field, with its inside lower rim glow (issue 526).
    single('paint'), single('accent'), single('chrome'), single('tyre'), single('frame'), single('canopy'), tank(),
    merged('merged palette', ['paint', 'accent', 'chrome', 'frame']),
    // A tyre keeps a body off the palette: the per-surface merged path with cell masks.
    merged('merged per surface', ['paint', 'accent', 'chrome', 'tyre']),
  ]
}

describe('showroom shaders compile as whole stages', () => {
  for (const [lang, Builder] of [['wgsl', T.WGSLNodeBuilder], ['glsl', T.GLSLNodeBuilder]] as const) {
    it(`names only identifiers in scope, at every tier, in ${lang}`, () => {
      const errors: string[] = []
      const names: string[] = []
      let built = 0
      params.set('paint.metallicClearcoat', 1)
      for (const tier of [1, 2, 3]) {
        params.set(vehicleShading.def.id, tier)
        for (const rig of rigs()) {
          const dispose = applyShowroom(rig.root, () => {})
          try {
            for (const mesh of rig.meshes()) {
              const { vertex, fragment } = buildStages(mesh, Builder)
              built++
              names.push((mesh.material as T.Material).name)
              for (const e of shaderScopeErrors(vertex, fragment, lang)) errors.push(`tier ${tier} ${rig.name} (${(mesh.material as T.Material).name}): ${e}`)
            }
          } finally { dispose() }
        }
      }
      expect(built).toBeGreaterThan(20)
      // The canopy rig built the shared force field (its inside rim glow included).
      expect(names.some(n => /force field/.test(n))).toBe(true)
      expect(errors).toEqual([])
    })
  }
})

describe('metallic clear coat paint (issue 532)', () => {
  const fragmentOf = (mesh: T.Mesh, root: T.Group) => {
    const dispose = applyShowroom(root, () => {})
    try { return buildStages(mesh, T.WGSLNodeBuilder).fragment } finally { dispose() }
  }
  it('draws a tagged paint surface with its own layered shader from the clear coat tier up, only when switched on', () => {
    params.set(vehicleShading.def.id, 2)
    const shade = () => {
      const a = new T.Group(), plain = part('paint'); a.add(plain)
      const b = new T.Group(), tagged = metallic(); b.add(tagged)
      return { plain: fragmentOf(plain, a), tagged: fragmentOf(tagged, b), material: () => tagged.material }
    }
    params.set('paint.metallicClearcoat', 0)
    const off = shade()
    expect(off.tagged).toBe(off.plain)
    params.set('paint.metallicClearcoat', 1)
    const on = shade()
    expect(on.tagged).not.toBe(on.plain)
    // An untagged vehicle's paint is not touched by the switch.
    expect(on.plain).toBe(off.plain)
  })
})
