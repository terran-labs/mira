import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { ditherThreshold, impostorMaterial, type ImpostorAtlas } from '../../src/world/terrain/conifers/coniferImpostor'
import { coniferMaterial } from '../../src/world/terrain/conifers/coniferMaterial'
import { createTropicLagoonMaterial, createTropicLandMaterial } from '../../src/world/terrain/tropicFlora/tropicMaterial'

/*
 * #1158: trees turned to a see-through net as they changed to their distant picture. The scatter
 * pattern that shares pixels between the two was written into the opacity of materials with
 * alphaToCoverage, where three also thins the pixels the pattern keeps. It belongs in maskNode.
 */
const pattern = (ditherThreshold() as unknown as { shaderNode: unknown }).shaderNode
const scatters = (root: THREE.Node | null | undefined): boolean => {
  let found = false
  root?.traverse(node => {
    const n = node as unknown as { shaderNode?: unknown; scope?: string }
    if (n.shaderNode === pattern || n.scope === 'coordinate') found = true
  })
  return found
}

const map = new THREE.Texture()
const atlas = { color: map, normal: map, cols: 1, rows: 1, frame: 128, bakeMs: 0, dispose() {}, variants: [{ radius: 3, centerY: 8, col: 0, row: 0 }] } satisfies ImpostorAtlas
const reach = { near: { value: 40 }, band: { value: 20 }, worldSize: { value: 0 }, far: { value: 1200 } }

describe('a tree stays solid while it changes to its distant picture (#1158)', () => {
  const materials: Record<string, () => THREE.MeshStandardNodeMaterial> = {
    'tree model': () => coniferMaterial(map, { fade: true }),
    'plain tree model': () => coniferMaterial(map),
    'distant picture': () => impostorMaterial(atlas, reach),
    'island canopy': () => createTropicLandMaterial(map, true),
    'lagoon plants': () => createTropicLagoonMaterial(map, true),
  }
  for (const [name, make] of Object.entries(materials)) it(`${name}: the scatter is in the mask, not the opacity`, () => {
    const material = make()
    expect(material.alphaToCoverage).toBe(true)
    expect(scatters(material.opacityNode)).toBe(false)
    expect(scatters(material.maskNode)).toBe(true)
  })

  it('no other material with alphaToCoverage writes a scatter into its opacity', () => {
    const src = join(__dirname, '../../src'), wrong: string[] = []
    for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts')) continue
      const text = readFileSync(join(src, file), 'utf8')
      if (!/alphaToCoverage(\s*=|:)\s*true/.test(text)) continue
      for (const [line] of text.matchAll(/\.opacityNode\s*=.*/g)) if (/dither|noise|screenCoordinate/i.test(line)) wrong.push(`${file}: ${line.trim()}`)
    }
    expect(wrong).toEqual([])
  })
})
