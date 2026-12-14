/**
 * Issue #678: Vehicle shaders (Omega multi-layer metallic clearcoat + Buggy hexagonal scales).
 *
 * Invariants held:
 *  1. Bug 1 (per-slot METALLIC_ENV_GAIN on merged16|p): merged multi-surface metallic vehicles
 *     share the same pooled MeshPhysicalNodeMaterial with non-metallic vehicles (zero extra
 *     pipelines), keep material-wide hasMetallicPaint falsy so matte trim/rubber stay at 1.0x,
 *     and apply per-slot IBL radiance/irradiance/clearcoat gain inside setupEnvironment cleanly
 *     in both WGSL and GLSL.
 *  2. Bug 2 (leanInNormalsPrePass stale scMats): calling onObjectUpdate on normalNode alone
 *     (as in GTAO normals pre-pass where colorNode/emissiveNode/clearcoatNode are pruned) still
 *     refreshes scMats for both merged16|p and tyrePalette materials when switching vehicles.
 *  3. Tuned #678 defaults keep flat hex cells readable close up and at chase distance while
 *     keeping paint.metallicClearcoat's production/beta gating untouched for #680.
 */
import * as T from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { createLiquidState } from '../../src/vehicles/lava'
import { mergeStatic, type VehicleDetail } from '../../src/vehicles/skins/mergeStatic'
import { applySharedPlainShowroom } from '../../src/vehicles/skins/sharedPlain'
import {
  applyShowroom,
  paintCoatTexture,
  paintFlakes,
  paintMetallic,
  paintScaleDepth,
  paintScaleSize,
  paintSeamWidth,
  paintSeams,
  setRole,
} from '../../src/vehicles/skins/showroom'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function runNormalPassFor(node: any, object: T.Object3D, renderId: number): T.Matrix4[] {
  const mats: T.Matrix4[] = []
  node?.traverse((n: any) => {
    if (n.updateType === 'object' && typeof n.update === 'function') {
      n.update({ object, renderId })
    }
    if (n.value instanceof T.Matrix4) mats.push(n.value)
  })
  return mats
}

describe('vehicle shaders #678 (Omega metallic clearcoat + Buggy hex scales)', () => {
  afterEach(() => {
    params.set(paintMetallic.def.id, paintMetallic.def.default)
    params.set(vehicleShading.def.id, vehicleShading.def.default)
  })

  it('applies per-slot METALLIC_ENV_GAIN on merged16|p without splitting pools or boosting matte trim (Bug 1)', () => {
    params.set(paintMetallic.def.id, 1)
    params.set(vehicleShading.def.id, 3)

    const makeOwner = () => {
      const owner = new T.Group()
      owner.userData.vehicleHeat = createLiquidState()
      const cbs = new Set<VehicleDetail>()
      owner.userData.registerVehicleDetail = (fn: VehicleDetail) => {
        cbs.add(fn)
        return () => cbs.delete(fn)
      }
      return owner
    }

    // Vehicle A: Omega-like (metallicPaint=true, noScales=true, mixed with matte trim)
    const omegaOwner = makeOwner()
    const omegaRoot = new T.Group()
    const omegaBody = new T.Group()
    const omegaPaint = setRole(new T.MeshStandardMaterial({ color: 0x3b86e5, roughness: 0.4 }), 'paint')
    omegaPaint.userData.noScales = true
    const omegaTrim = setRole(new T.MeshStandardMaterial({ color: 0x1c1e24, roughness: 0.85 }), 'trim')
    omegaTrim.userData.noScales = true
    omegaBody.add(new T.Mesh(new T.BoxGeometry(), omegaPaint), new T.Mesh(new T.BoxGeometry(), omegaTrim))
    mergeStatic(omegaBody)
    omegaRoot.add(omegaBody)
    omegaOwner.add(omegaRoot)

    // Vehicle B: Buggy-like (non-metallic paint + accent with hex scales enabled)
    const buggyOwner = makeOwner()
    const buggyRoot = new T.Group()
    const buggyBody = new T.Group()
    const buggyPaint = setRole(new T.MeshStandardMaterial({ color: 0x1f62b5, roughness: 0.35 }), 'paint')
    const buggyAccent = setRole(new T.MeshStandardMaterial({ color: 0x56c8e8, roughness: 0.32 }), 'accent')
    buggyBody.add(new T.Mesh(new T.BoxGeometry(), buggyPaint), new T.Mesh(new T.BoxGeometry(), buggyAccent))
    mergeStatic(buggyBody)
    buggyRoot.add(buggyBody)
    buggyOwner.add(buggyRoot)

    const disposeOmega = applySharedPlainShowroom(omegaRoot, { metallicPaint: true })
    const disposeBuggy = applySharedPlainShowroom(buggyRoot)
    const omegaMesh = omegaBody.getObjectByName('Merged static surfaces') as T.Mesh
    const buggyMesh = buggyBody.getObjectByName('Merged static surfaces') as T.Mesh
    const envTex = new T.CubeTexture()

    try {
      const mat = omegaMesh.material as T.MeshPhysicalNodeMaterial
      // Zero extra pipelines: Omega and Buggy share the exact same pooled merged16|p material.
      expect(buggyMesh.material).toBe(mat)
      expect(mat.userData.mergedPalette).toBe(true)
      // Material-wide hasMetallicPaint stays falsy so matte trim slots stay at 1.0x envMapIntensity.
      expect(mat.userData.hasMetallicPaint).toBeFalsy()

      // Attach a live environment texture so setupEnvironment emits PMREM IBL + per-slot metallic gain.
      const prevEnv = mat.envMap
      mat.envMap = envTex
      try {
        for (const [lang, Builder] of [['wgsl', T.WGSLNodeBuilder], ['glsl', T.GLSLNodeBuilder]] as const) {
          const { vertex, fragment } = buildStages(omegaMesh, Builder)
          expect(shaderScopeErrors(vertex, fragment, lang), `merged16|p env (${lang})`).toEqual([])
          // Per-slot METALLIC_ENV_GAIN - 1 (0.65) multiplier must scale radiance, iblIrradiance, and clearcoatRadiance.
          expect(fragment).toContain('0.65')
          expect(fragment).toMatch(/radiance\s*=\s*\(\s*radiance\s*\*/)
          expect(fragment).toMatch(/clearcoatRadiance\s*=\s*\(\s*clearcoatRadiance\s*\*/)
        }
      } finally {
        mat.envMap = prevEnv
      }
    } finally {
      envTex.dispose()
      disposeBuggy()
      disposeOmega()
      omegaMesh.geometry.dispose()
      buggyMesh.geometry.dispose()
    }
  }, 60_000)

  it('refreshes scMats during normals-only pre-pass when color/emissive nodes are pruned (Bug 2)', () => {
    params.set(paintMetallic.def.id, 1)
    params.set(vehicleShading.def.id, 3)

    // Vehicle A: Omega-like (noScales=true -> cell == 0)
    const omegaRoot = new T.Group()
    const omegaPaint = setRole(new T.MeshStandardMaterial({ color: 0x3b86e5 }), 'paint')
    omegaPaint.userData.noScales = true
    const omegaTrim = setRole(new T.MeshStandardMaterial({ color: 0x202020 }), 'trim')
    omegaTrim.userData.noScales = true
    omegaRoot.add(new T.Mesh(new T.BoxGeometry(), omegaPaint), new T.Mesh(new T.BoxGeometry(), omegaTrim))
    mergeStatic(omegaRoot)

    // Vehicle B: Buggy-like (noScales=false -> cell > 0)
    const buggyRoot = new T.Group()
    const buggyPaint = setRole(new T.MeshStandardMaterial({ color: 0x1f62b5 }), 'paint')
    const buggyAccent = setRole(new T.MeshStandardMaterial({ color: 0x56c8e8 }), 'accent')
    buggyRoot.add(new T.Mesh(new T.BoxGeometry(), buggyPaint), new T.Mesh(new T.BoxGeometry(), buggyAccent))
    mergeStatic(buggyRoot)

    // Tyre palette mesh: [tyre, chrome]
    const wheelRoot = new T.Group()
    const tyreMat = setRole(new T.MeshStandardMaterial({ color: 0x181818 }), 'tyre')
    const rimMat = setRole(new T.MeshStandardMaterial({ color: 0xcccccc }), 'chrome')
    wheelRoot.add(new T.Mesh(new T.BoxGeometry(), tyreMat), new T.Mesh(new T.BoxGeometry(), rimMat))
    mergeStatic(wheelRoot)

    const noop = () => {}
    const disposeOmega = applyShowroom(omegaRoot, noop)
    const disposeBuggy = applyShowroom(buggyRoot, noop)
    const disposeWheel = applyShowroom(wheelRoot, noop)

    const omegaMesh = omegaRoot.getObjectByName('Merged static surfaces') as T.Mesh
    const buggyMesh = buggyRoot.getObjectByName('Merged static surfaces') as T.Mesh
    const wheelMesh = wheelRoot.getObjectByName('Merged static surfaces') as T.Mesh

    try {
      const mergedMat = omegaMesh.material as T.MeshPhysicalNodeMaterial
      expect(buggyMesh.material).toBe(mergedMat)

      // Simulate normals-only pre-pass: ONLY normalNode updates run (crU/emU/ctU are pruned).
      const omegaScMats = runNormalPassFor(mergedMat.normalNode, omegaMesh, 101)
      expect(omegaScMats.length).toBeGreaterThan(0)
      expect(omegaScMats[0].elements[0]).toBe(0)

      // Next draw in the SAME pre-pass switches to Buggy: scMats[0] slot 0 must flip to Buggy's cell > 0.
      const buggyScMats = runNormalPassFor(mergedMat.normalNode, buggyMesh, 101)
      expect(buggyScMats[0].elements[0]).toBeGreaterThan(0.03)
      expect(buggyScMats[0].elements[2]).toBeGreaterThan(0.03)

      // Switching back to Omega on the next pass clears slot 0 back to 0.
      const omegaAgain = runNormalPassFor(mergedMat.normalNode, omegaMesh, 102)
      expect(omegaAgain[0].elements[0]).toBe(0)

      // Tyre palette normals-only pre-pass populates slot 1 (chrome knurl cell > 0) cleanly.
      const wheelMat = wheelMesh.material as T.MeshStandardNodeMaterial
      expect(wheelMat.userData.tyrePalette).toBe(true)
      const wheelScMats = runNormalPassFor(wheelMat.normalNode, wheelMesh, 103)
      expect(wheelScMats.length).toBeGreaterThan(0)
      // Slot 0 is tyre (cell=0), slot 1 (offset 4) is chrome (cell > 0).
      expect(wheelScMats[0].elements[0]).toBe(0)
      expect(wheelScMats[0].elements[4]).toBeGreaterThan(0)
    } finally {
      disposeWheel()
      disposeBuggy()
      disposeOmega()
      omegaMesh.geometry.dispose()
      buggyMesh.geometry.dispose()
      wheelMesh.geometry.dispose()
    }
  })

  it('dials Buggy hex scale defaults back up while preserving metallicClearcoat beta gating for #680', () => {
    expect(paintScaleSize.def.default).toBe(1)
    expect(paintScaleDepth.def.default).toBeGreaterThanOrEqual(0.35)
    expect(paintSeams.def.default).toBeGreaterThanOrEqual(0.3)
    expect(paintSeamWidth.def.default).toBeGreaterThanOrEqual(0.09)
    expect(paintCoatTexture.def.default).toBeGreaterThanOrEqual(0.05)
    expect(paintCoatTexture.def.default).toBeLessThanOrEqual(0.12)
    expect(paintFlakes.def.default).toBeGreaterThanOrEqual(0.5)
    // #680 owns global betaDefault unification; keep paint.metallicClearcoat gating intact here.
    expect(paintMetallic.def.default).toBe(0)
    expect(paintMetallic.def.betaDefault).toBe(1)
  })
})
