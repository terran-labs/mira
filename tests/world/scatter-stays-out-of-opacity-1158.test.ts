import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, texture, uv } from 'three/tsl'
import { ditherThreshold, impostorGeometry, impostorMaterial, type ImpostorAtlas } from '../../src/world/terrain/conifers/coniferImpostor'
import { coniferMaterial } from '../../src/world/terrain/conifers/coniferMaterial'
import { createTropicLagoonMaterial, createTropicLandMaterial } from '../../src/world/terrain/tropicFlora/tropicMaterial'
import { readsInPatternBranch } from '../lib/patternBranch'
import { buildStages } from '../lib/shaderScope'

/*
 * #1158: trees turned to a see-through net as they changed to their distant picture. The scatter
 * pattern that shares pixels between the two chose the opacity, so the leaf texture was read inside
 * a branch that differs between neighbouring pixels, where its mip is undefined. It goes in maskNode.
 */
const map = new THREE.Texture()
const atlas = { color: map, normal: map, cols: 1, rows: 1, frame: 128, bakeMs: 0, dispose() {}, variants: [{ radius: 3, halfWidth: 3, centerY: 8, col: 0, row: 0 }] } satisfies ImpostorAtlas
const reach = { near: { value: 40 }, band: { value: 20 }, worldSize: { value: 0 }, far: { value: 1200 } }

function treeGeometry(): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(1, 1), n = g.getAttribute('position').count
  g.setAttribute('botanics', new THREE.BufferAttribute(new Float32Array(n * 2).fill(1), 2))
  g.setAttribute('leaf', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1))
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3))
  return g
}
const fragment = (geometry: THREE.BufferGeometry, material: THREE.Material) => buildStages(new THREE.InstancedMesh(geometry, material, 2), THREE.WGSLNodeBuilder).fragment

describe('a tree stays solid while it changes to its distant picture (#1158)', () => {
  const cases: Record<string, () => string> = {
    'tree model': () => fragment(treeGeometry(), coniferMaterial(map, { fade: true })),
    'plain tree model': () => fragment(treeGeometry(), coniferMaterial(map)),
    'Tropic tree': () => fragment(treeGeometry(), createTropicLandMaterial(map, false)),
    'Tropic tree on a phone': () => fragment(treeGeometry(), createTropicLandMaterial(map, true)),
    'Tropic lagoon plant': () => fragment(treeGeometry(), createTropicLagoonMaterial(map, false)),
    'Tropic lagoon plant on a phone': () => fragment(treeGeometry(), createTropicLagoonMaterial(map, true)),
    'distant picture': () => buildStages(new THREE.Mesh(impostorGeometry(2), impostorMaterial(atlas, reach)), THREE.WGSLNodeBuilder).fragment,
    'distant picture with twig edges (#1256)': () => buildStages(new THREE.Mesh(impostorGeometry(2),
      impostorMaterial(atlas, reach, 2, undefined, { sprays: map, tiles: ['fir'], strength: () => 1, shade: () => 1, open: () => 1, sheen: () => 1 })), THREE.WGSLNodeBuilder).fragment,
  }
  for (const [name, build] of Object.entries(cases)) it(`${name}: no texture is read inside a branch on the scatter`, () => {
    const text = build()
    expect(text).toContain('52.9829189')
    expect(text).toMatch(/textureSample/)
    expect(readsInPatternBranch(text)).toEqual([])
  })

  it('finds the read that made the trees see-through', () => {
    const material = new THREE.MeshStandardNodeMaterial()
    material.opacityNode = float(0.3).greaterThan(ditherThreshold()).select(float(0), texture(map, uv()).a)
    expect(readsInPatternBranch(fragment(treeGeometry(), material))).toHaveLength(1)
  })
})
