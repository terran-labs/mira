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
import { applyShowroom, paintMetallic, paintOmegaSatin, roleOf, setRole, type SurfaceRole } from '../../src/vehicles/skins/showroom'
import { wetDarkening } from '../../src/vehicles/skins/wetSurface'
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
              if (rig.name === 'single canopy') {
                // A clear Ride windscreen must discard before writing any target,
                // including the velocity used to reproject the world behind it (#2007).
                expect(fragment.replace(/\s+/g, '')).toMatch(/\.[aw]<=0\.0\)+\{discard;/)
              }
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

describe('metallic clear coat paint (issue 532) and merged16|p unification (issue 151)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const firstMatrixFor = (node: any, object: T.Object3D): T.Matrix4 | undefined => {
    let found: T.Matrix4 | undefined
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    node?.traverse((n: any) => {
      if (n.updateType === 'object' && typeof n.update === 'function') n.update({ object })
      if (!found && n.value instanceof T.Matrix4) found = n.value
    })
    return found
  }

  it('scopes Omega satin to the tagged draw and restores metallic paint on the same material', () => {
    const previousTier = vehicleShading.value
    const previousMetallic = paintMetallic.value
    const previousSatin = paintOmegaSatin.value
    const plain = part('paint')
    const omega = metallic()
    const source = omega.material
    source.userData.satinPaint = true
    source.color.setHex(0x7b3c2a)
    source.roughness = 0.63
    source.metalness = 0.23
    const plainRoot = new T.Group().add(plain)
    const omegaRoot = new T.Group().add(omega)
    const decorate = Object.assign(() => {}, { decorationId: 'test-omega-satin-share' })
    let disposePlain: (() => void) | undefined
    let disposeOmega: (() => void) | undefined
    try {
      params.set(vehicleShading.def.id, 3)
      params.set(paintMetallic.def.id, 1)
      params.set(paintOmegaSatin.def.id, false)
      disposePlain = applyShowroom(plainRoot, decorate)
      disposeOmega = applyShowroom(omegaRoot, decorate)
      const material = plain.material as unknown as T.MeshPhysicalNodeMaterial
      expect(omega.material).toBe(plain.material)
      expect(material.userData.mergedPalette).toBe(true)
      const sample = (mesh: T.Mesh) => {
        const [r, g, b, roughness] = firstMatrixFor(material.roughnessNode, mesh)!.elements
        const metalness = firstMatrixFor(material.metalnessNode, mesh)!.elements[3]
        const [coat, , flake, metallicMask] = firstMatrixFor(material.clearcoatNode, mesh)!.elements
        return { rgb: [r, g, b], roughness, metalness, coat, flake, metallicMask }
      }
      const originalOmega = sample(omega)
      const originalPlain = sample(plain)
      expect(originalOmega.coat).toBeGreaterThan(0)
      expect(originalOmega.flake).toBeGreaterThan(0)
      expect(originalOmega.metallicMask).toBeGreaterThan(0)
      expect(originalPlain.metallicMask).toBe(0)

      params.set(paintOmegaSatin.def.id, true)
      const satin = sample(omega)
      expect(satin).toEqual({
        rgb: source.color.toArray(), roughness: source.roughness, metalness: source.metalness,
        coat: 0, flake: 0, metallicMask: 0,
      })
      expect(sample(plain)).toEqual(originalPlain)
      expect(sample(omega)).toEqual(satin)
      const role = roleOf(source, omega.name)
      expect(role).toBe('paint')
      expect(wetDarkening(role, satin.roughness)).toBeCloseTo(0.10)

      params.set(paintOmegaSatin.def.id, false)
      expect(sample(omega)).toEqual(originalOmega)
      expect(sample(plain)).toEqual(originalPlain)
      expect(plain.material).toBe(material)
      expect(omega.material).toBe(material)
    } finally {
      disposeOmega?.()
      disposePlain?.()
      params.set(paintOmegaSatin.def.id, previousSatin)
      params.set(paintMetallic.def.id, previousMetallic)
      params.set(vehicleShading.def.id, previousTier)
    }
  })

  it('shares one merged16|p material and shader across metallic and non-metallic vehicles while gating flop per object', () => {
    const decorate = Object.assign(() => {}, { decorationId: 'test-metallic-share' })
    for (const tier of [2, 3] as const) {
      params.set(vehicleShading.def.id, tier)
      const check = (metallicOn: boolean) => {
        params.set('paint.metallicClearcoat', metallicOn ? 1 : 0)
        const a = new T.Group(), plain = part('paint'); a.add(plain)
        const b = new T.Group(), tagged = metallic(); b.add(tagged)
        const bodyA = new T.Group(); bodyA.add(part('paint'), part('frame')); mergeStatic(bodyA, true)
        const bodyB = new T.Group(); bodyB.add(metallic(), part('frame')); mergeStatic(bodyB, true)
        const mergedPlain = bodyA.children[0] as T.Mesh
        const mergedTagged = bodyB.children[0] as T.Mesh
        const dA = applyShowroom(a, decorate), dB = applyShowroom(b, decorate)
        const dMA = applyShowroom(bodyA, decorate), dMB = applyShowroom(bodyB, decorate)
        try {
          // Single-surface and merged bodies (metallic Omega and non-metallic Buggy/Jet) share one merged16|p material.
          expect(tagged.material).toBe(plain.material)
          expect(mergedPlain.material).toBe(plain.material)
          expect(mergedTagged.material).toBe(plain.material)
          const mat = plain.material as unknown as T.MeshPhysicalNodeMaterial
          expect(mat.userData.mergedPalette).toBe(true)

          const plainWgsl = buildStages(plain, T.WGSLNodeBuilder).fragment
          const taggedWgsl = buildStages(tagged, T.WGSLNodeBuilder).fragment
          expect(taggedWgsl).toBe(plainWgsl)
          expect(shaderScopeErrors(buildStages(plain, T.WGSLNodeBuilder).vertex, plainWgsl, 'wgsl')).toEqual([])

          // Trigger palette fill for plain, then read slot 0 channels: metallic flop mask (ct.w) is always 0.
          const plainCr = firstMatrixFor(mat.roughnessNode, plain)!
          const plainEm = firstMatrixFor(mat.metalnessNode, plain)!
          const plainCt = firstMatrixFor(mat.clearcoatNode, plain)!
          expect(plainCt.elements[3]).toBe(0)
          expect(plainCr.elements[3]).toBeCloseTo(0.34, 5)
          expect(plainEm.elements[3]).toBeCloseTo(0.72, 5)

          // Trigger palette fill for tagged on the exact same shared material.
          const taggedCr = firstMatrixFor(mat.roughnessNode, tagged)!
          const taggedEm = firstMatrixFor(mat.metalnessNode, tagged)!
          const taggedCt = firstMatrixFor(mat.clearcoatNode, tagged)!
          if (metallicOn) {
            expect(taggedCt.elements[3]).toBe(1)
            expect(taggedCt.elements[0]).toBe(1)
            expect(taggedCt.elements[1]).toBeGreaterThan(0)
            expect(taggedCt.elements[1]).toBeLessThan(0.05)
            expect(taggedCr.elements[3]).toBeGreaterThan(0.1)
            expect(taggedCr.elements[3]).toBeLessThan(0.34)
            expect(taggedEm.elements[3]).toBeGreaterThan(0.5)
            expect(taggedEm.elements[3]).toBeLessThan(0.9)
          } else {
            expect(taggedCt.elements[3]).toBe(0)
            expect(taggedCr.elements[3]).toBeCloseTo(0.34, 5)
            expect(taggedEm.elements[3]).toBeCloseTo(0.72, 5)
          }
          return plainWgsl
        } finally { dA(); dB(); dMA(); dMB() }
      }
      const offWgsl = check(false)
      const onWgsl = check(true)
      expect(onWgsl).toBe(offWgsl)
    }
  })
})
