/**
 * #1109 and #1256: Alpine conifers stay solid across their entire 3D-to-impostor handover
 * (no bare-trunk wire-mesh gap) and pack all impostor varyings within WebGPU and WebGL 2 limits.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import {
  CONIFER_HANDOVER_BAND,
  CONIFER_VARIANTS,
  ConiferForest,
  coniferHandoverBand,
  desktopPineShoots,
  type PlantedConifer,
} from '../../src/world/terrain/conifers/coniferForest'
import {
  frameBasis,
  impostorGeometry,
  impostorMaterial,
  lastPictureMip,
  pictureExtent,
  type ImpostorAtlas,
  type TwigEdges,
} from '../../src/world/terrain/conifers/coniferImpostor'
import { growVariant } from '../../src/world/terrain/conifers/coniferVariants'
import { coniferMaterial } from '../../src/world/terrain/conifers/coniferMaterial'
import { pixelInputs } from '../lib/pixelInputs'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const map = new THREE.DataTexture(new Uint8Array([40, 80, 40, 255]), 1, 1)
const pictured = CONIFER_VARIANTS.filter(v => !v.meshOnly)
const atlas: ImpostorAtlas = {
  color: map,
  normal: map,
  cols: 4,
  rows: 4,
  frame: 64,
  bakeMs: 0,
  dispose() {},
  variants: pictured.map((v, i) => ({
    radius: 10,
    halfWidth: v.upright || v.fitted ? 4.5 : 10,
    centerY: 9,
    near: v.farReach || v.meshReach,
    upright: !!v.upright,
    col: i % 4,
    row: Math.floor(i / 4),
  })),
}
const reach = { near: { value: 42 }, band: { value: 8 }, worldSize: { value: 2048 }, far: { value: 1600 } }
const twigs: TwigEdges = {
  sprays: map,
  tiles: pictured.map(v => v.twig),
  strength: () => 1,
  shade: () => 0.8,
  open: () => 1,
  sheen: () => 0.2,
}

describe('conifer LOD handover continuity (#1109) and twig-edge shader budgets (#1256)', () => {
  it.each([64, 80])('keeps the neighbouring trunk out of the top of a %i texel picture (#1136)', frame => {
    const last = lastPictureMip(frame)
    const edge = (1 - pictureExtent(frame)) / 2
    expect(edge * frame).toBeCloseTo(1)
    for (let i = 0; i <= last * 4; i++) {
      const level = i / 4
      const margin = Math.max(edge, 0.5 * 2 ** Math.ceil(level) / frame)
      // Even the soft twig sample (level one near the tree) must have
      // its two bilinear taps inside this frame in both bracketing mips.
      for (const mip of [Math.floor(level), Math.ceil(level), Math.max(1, Math.ceil(level))]) {
        const rows = frame / 2 ** mip
        expect(Number.isInteger(rows)).toBe(true)
        expect(margin * rows - 0.5).toBeGreaterThanOrEqual(-1e-9)
        expect((1 - margin) * rows - 0.5).toBeLessThanOrEqual(rows - 1 + 1e-9)
      }
    }
  })

  it('keeps the foot and top at their projected heights when looking up at a distant tree', () => {
    const heights = pictured.map(def => {
      const { base, detail, far } = growVariant(def, false)
      base.computeBoundingBox()
      const { min, max } = base.boundingBox!
      const height = max.y - min.y
      base.dispose()
      detail?.dispose()
      far?.dispose()
      return height
    })
    const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000)
    const center = new THREE.Vector3()
    for (const height of [Math.min(...heights), Math.max(...heights)]) {
      for (const below of [0, 10, 20]) {
        camera.position.set(30, -below, 40)
        camera.lookAt(center)
        camera.updateMatrixWorld()
        const { up } = frameBasis(camera.position.clone().normalize())
        for (const y of [-height / 2, height / 2]) {
          const trunk = new THREE.Vector3(0, y, 0).project(camera)
          const card = up.clone().multiplyScalar(y).project(camera)
          expect(card.y).toBeCloseTo(trunk.y, 6)
        }
      }
    }
  })

  it('marks every pictured conifer variant as late-leaving and leaves mesh-only variants untouched', () => {
    const trees: PlantedConifer[] = CONIFER_VARIANTS.map((_, variant) => ({
      x: variant * 25, y: 0, z: 0, yaw: 0, girth: 1, height: 1, tint: 1, variant,
    }))
    const forest = new ConiferForest(trees, 2048, new THREE.MeshStandardNodeMaterial(), false)
    try {
      for (const mesh of forest.group.children as THREE.InstancedMesh[]) {
        const m = /^Conifer (\d+) (.+)$/.exec(mesh.name)
        if (!m) continue
        const def = CONIFER_VARIANTS[Number(m[1])]
        if (def.meshOnly) {
          expect(mesh.userData.coniferLate, `${def.form} ${m[2]}`).toBeUndefined()
        } else {
          expect(mesh.userData.coniferLate, `${def.form} ${m[2]}`).toBe(true)
        }
      }
    } finally {
      forest.dispose()
    }
  })

  it('keeps a kind with a mesh reach of its own whole out to it, and no other kind (#1498)', () => {
    const own = CONIFER_VARIANTS.findIndex(v => v.meshReach), other = CONIFER_VARIANTS.findIndex(v => v.form === 'aspen')
    const midReach = 42, band = coniferHandoverBand(true, midReach), reach = CONIFER_VARIANTS[own].meshReach!
    expect(reach).toBeGreaterThan(midReach)
    const camera = new THREE.PerspectiveCamera(), far = reach + band
    // One of each kind just inside the reach, just inside the end of the band, and past it.
    const trees: PlantedConifer[] = [reach - 0.5, far - 0.5, far + 2].flatMap(x => [own, other].map(variant => ({ x, y: 0, z: 0, yaw: 0, girth: 1, height: 1, tint: 1, variant })))
    const forest = new ConiferForest(trees, 2048, new THREE.MeshStandardNodeMaterial(), false)
    try {
      // Pictures stand past the mesh reach; without them every mesh carries the whole draw distance.
      ;(forest as unknown as { impostor: THREE.Mesh }).impostor = new THREE.Mesh()
      forest.update(camera, null, { heroReach: 0, heroCount: 0, midReach, band, shadowReach: 0, shadows: false, far: 1600 } as Parameters<ConiferForest['update']>[2])
      const drawn = (variant: number) => (forest.group.getObjectByName(`Conifer ${variant} base`) as THREE.InstancedMesh)
      expect(drawn(own).count).toBe(2)
      expect(drawn(own).userData.coniferReach).toBe(reach)
      expect(drawn(other).count).toBe(trees.filter(t => t.variant === other && t.x < midReach + band).length)
    } finally {
      forest.dispose()
    }
  })

  it('keeps at least one form at 100% coverage across the entire handover band and finishes mesh fade before CPU removal', () => {
    const cases = [
      { label: 'phone Medium', midReach: 42, band: coniferHandoverBand(true, 42) },
      { label: 'phone High', midReach: 75, band: coniferHandoverBand(true, 75) },
      { label: 'desktop High', midReach: 140, band: coniferHandoverBand(false, 140) },
      { label: 'redwood farReach on phone', midReach: 240, band: coniferHandoverBand(true, 42) },
    ]
    for (const { label, midReach, band } of cases) {
      expect(band, label).toBeGreaterThanOrEqual(8)
      expect(band, label).toBeLessThanOrEqual(CONIFER_HANDOVER_BAND)
      const halfBand = band * 0.5
      for (let step = 0; step <= 400; step++) {
        const dist = midReach - 4 + (band + 8) * (step / 400)
        // Exact shader formulas: impostor rises over first half; 3D mesh (1/8 m quantized) leaves over second half.
        const impostorFade = Math.max(0, Math.min(1, (dist - midReach) / halfBand))
        const meshDist = Math.floor(dist * 8) / 8
        const meshOut = Math.max(0, Math.min(1, (meshDist - (midReach + halfBand)) / halfBand))
        const meshKeep = 1 - meshOut
        // At every distance either the 3D mesh or the impostor is 100% solid.
        expect(Math.max(meshKeep, impostorFade), `${label} at ${dist.toFixed(2)} m`).toBeGreaterThanOrEqual(1 - 1e-9)
      }
      // At CPU gather cutoff (midReach + band + 0.25), the quantized mesh fade is already 100% dissolved.
      const cutoffDist = Math.floor((midReach + band + 0.25) * 8) / 8
      const meshOutAtCutoff = Math.max(0, Math.min(1, (cutoffDist - (midReach + halfBand)) / halfBand))
      expect(meshOutAtCutoff, `${label} cutoff`).toBe(1)
    }
  })

  it.each([
    [2, 'WGSL', 'wgsl', THREE.WGSLNodeBuilder, []],
    [2, 'WGSL f16', 'wgsl', THREE.WGSLNodeBuilder, ['shader-f16']],
    [2, 'GLSL', 'glsl', THREE.GLSLNodeBuilder, []],
    [3, 'WGSL', 'wgsl', THREE.WGSLNodeBuilder, []],
    [3, 'WGSL f16', 'wgsl', THREE.WGSLNodeBuilder, ['shader-f16']],
    [3, 'GLSL', 'glsl', THREE.GLSLNodeBuilder, []],
  ] as const)('impostor (%i views, twig edges) compiles cleanly on %s and stays inside stage input limits', (views, _name, lang, Builder, features) => {
    const material = impostorMaterial(atlas, reach, views, undefined, twigs)
    const mesh = new THREE.Mesh(impostorGeometry(4), material)
    try {
      const { vertex, fragment } = buildStages(mesh, Builder as typeof THREE.WGSLNodeBuilder, [], features)
      expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
      expect(vertex).not.toMatch(/\b(?:dpdx|dpdy|fwidth|dFdx|dFdy|textureSample|textureSampleBias|textureSampleGrad|textureGrad)\s*\(/)
      expect(vertex).toContain('vImpostorWhole')
      const backend = lang === 'wgsl' ? 'webgpu' : 'webgl2'
      if (features.length === 0) {
        const { used, limit, names } = pixelInputs(mesh, backend)
        expect(used, `${views} views ${backend}: ${names.join(', ')}`).toBeLessThanOrEqual(limit)
      }
    } finally {
      mesh.geometry.dispose()
      material.dispose()
    }
  })

  it('keeps the pine trunk fixed and the desktop shoot shader valid on both backends', () => {
    const { base, detail } = growVariant(pictured.find(v => v.form === 'sierraPine')!, true)
    const tree = desktopPineShoots(base)
    const material = coniferMaterial(map, { fade: true })
    const mesh = new THREE.InstancedMesh(tree, material, 2)
    mesh.setColorAt(0, new THREE.Color())
    try {
      const shift = tree.getAttribute('pineShoot'), leaf = base.getAttribute('leaf')
      expect(shift.count).toBe(leaf.count)
      expect(leaf.array.every((weight, i) => shift.getW(i) === weight)).toBe(true)
      let moved = 0
      for (let i = 0; i < shift.count; i++) {
        const offset = Math.hypot(shift.getX(i), shift.getY(i), shift.getZ(i))
        if (offset === 0) continue
        expect(Number.isFinite(offset) && leaf.getX(i) === 1).toBe(true)
        moved++
      }
      expect(moved).toBeGreaterThan(0)
      expect(tree.index!.count).toBe(base.index!.count)
      console.info('Desktop Sierra pine', tree.index!.count / 3, 'triangles and', moved / 4, 'shoots')
      for (const [Builder, lang] of [[THREE.WGSLNodeBuilder, 'wgsl'], [THREE.GLSLNodeBuilder, 'glsl']] as const) {
        const { vertex, fragment } = buildStages(mesh, Builder)
        expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
        expect(vertex).toContain('pineShoot')
      }
    } finally {
      tree.dispose()
      base.dispose()
      detail?.dispose()
      material.dispose()
    }
  })

  it('keeps coniferMaterial within stage input limits on WebGPU and WebGL 2', () => {
    const geometry = new THREE.PlaneGeometry(1, 1)
    const n = geometry.getAttribute('position').count
    geometry.setAttribute('leaf', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1))
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3))
    const material = coniferMaterial(map, { fade: true })
    const mesh = new THREE.InstancedMesh(geometry, material, 2)
    try {
      for (const backend of ['webgpu', 'webgl2'] as const) {
        const { used, limit, names } = pixelInputs(mesh, backend)
        expect(used, `${backend}: ${names.join(', ')}`).toBeLessThanOrEqual(limit)
      }
    } finally {
      geometry.dispose()
      material.dispose()
    }
  })
})
