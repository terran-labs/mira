/**
 * A plant's foot on photographed ground (#1067).
 *
 * The bug this catches: the ground lays the photographs' own colours over its generated one, and a foot knew only the
 * generated one. A palm's root was a grey ring on a warm white beach.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, vec3 } from 'three/tsl'
import { params } from '../../shared/params'
import { vegFootPhoto } from '../../shared/previewParams'
import { ClipmapField, GroundReader } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial, type GroundNode } from '../../src/world/terrain/material'
import { lobeSurface } from '../../src/world/terrain/mireFlora/lobeSurface'
import { surface as mireSurface } from '../../src/world/terrain/mireFlora/surface'
import { TERRAIN_PBR_PACKS, type TerrainPbrPackId } from '../../src/world/terrain/pbrTerrainPackRegistry'
import { terrainPbrPackNode, terrainPbrPackReady } from '../../src/world/terrain/pbrTerrainPacks'
import { setFootGround } from '../../src/world/terrain/vegBlend'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { runShader } from '../lib/shaderSum'

/** The ground's shared noise held still, so its graph can be worked out. */
vi.mock('../../src/core/shaderF16', async (load) => {
  const real = await load<typeof import('../../src/core/shaderF16')>()
  const { float: number } = await import('three/tsl')
  return { ...real, useShaderF16: () => false, fastNoise3: () => number(0) }
})

const saved = params.snapshot('all')
const ground = createTerrainMaterial()
beforeEach(() => { params.applySnapshot(saved) })
afterAll(() => { ground.dispose(); params.applySnapshot(saved) })

const LOOKS = { tropic: 3, mire: 8, desert: 1, mars: 9 } as const
/** The colour of a foot `height` metres over the sea on ground that leans by `slope` (1 - normal.y), with the photographs `here` or still on their way. */
function foot(world: keyof typeof LOOKS, height: number, slope = 0, here = 1): number[] {
  ground.setLook(LOOKS[world], false, false, 1e6)
  ground.setSea(0)
  terrainPbrPackReady(world as TerrainPbrPackId).value = here
  const up = 1 - slope
  return runShader(() => ground.footGround(vec3(40, height, 60), {
    normal: vec3(Math.sqrt(1 - up * up), up, 0), rock: float(0), cavity: float(0), canopy: float(0),
  } as never, { shore: true }))
}
const gap = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]))
const look = (world: TerrainPbrPackId) => {
  const { ground: laid } = TERRAIN_PBR_PACKS[world]
  if (laid.kind !== 'layered') throw Error(world)
  return laid.look
}

describe('a foot on photographed ground (#1067)', () => {
  it('takes the beach it stands on', () => {
    const { colour: [, , sand], share: [, , share] } = look('tropic')
    // Sand, with a trace of damp left in it, and no turf yet.
    const before = foot('tropic', 1, 0, 0), after = foot('tropic', 1)
    before.forEach((own, i) => expect(after[i]).toBeCloseTo(own + (sand[i] - own) * share, 2))
    expect(gap(after, before)).toBeGreaterThan(0.05)
  })

  it('takes the rubble on a bank, and the generated colour of turf and cliffs', () => {
    const { colour: [, rubble], looseStrength } = look('tropic')
    const before = foot('tropic', 30, 0.165, 0)
    expect(looseStrength).toBeGreaterThan(0.5)
    expect(gap(foot('tropic', 30, 0.165), rubble)).toBeLessThan(gap(before, rubble))
    for (const slope of [0, 0.6]) expect(gap(foot('tropic', 30, slope), foot('tropic', 30, slope, 0))).toBeLessThan(1e-6)
  })

  it('stays as it was on the Mire, whose moss keeps the generated colour down to the water', () => {
    for (const height of [0.2, 1, 5]) expect(gap(foot('mire', height), foot('mire', height, 0, 0))).toBeLessThan(1e-6)
  })

  it('has the shade of the plants over the photographs too', () => {
    const open = foot('tropic', 1)
    ground.setCoverShade((_: GroundNode, colour: GroundNode) => vec3(colour).mul(0.5))
    try { foot('tropic', 1).forEach((v, i) => expect(v).toBeCloseTo(open[i] / 2, 5)) }
    finally { ground.setCoverShade(null) }
  })

  it('follows its setting', () => {
    const before = foot('tropic', 1, 0, 0)
    params.set(vegFootPhoto.def.id, 0)
    expect(gap(foot('tropic', 1), before)).toBeLessThan(1e-6)
  })
})

describe('the moss going on over a Ripple Pad\'s foot (#1067)', () => {
  /** The pixel shader of the Mire's broad plants. */
  function lobe(Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder, lang: 'wgsl' | 'glsl'): string {
    const atlas = new THREE.DataTexture(new Uint8Array([90, 80, 128, 255]), 1, 1), reader = new GroundReader()
    reader.follow(new ClipmapField())
    setFootGround({ reader, look: ground })
    const geometry = new THREE.CylinderGeometry(0.4, 0.5, 6, 6, 2), n = geometry.getAttribute('position').count
    for (const [name, size] of Object.entries({ tissue: 4, pigment: 3, veinCentre: 1, lodFade: 1 })) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n * size).fill(0.4), size))
    const material = lobeSurface(atlas, mireSurface(atlas, false)), mesh = new THREE.InstancedMesh(geometry, material, 1)
    try {
      const { vertex, fragment } = buildStages(mesh, Builder, [], [])
      expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
      return fragment
    } finally { setFootGround(null); reader.dispose(); geometry.dispose(); material.dispose() }
  }

  // Bug: a browser refuses a shader that takes a derivative inside a branch, and every Ripple Pad is gone.
  it('takes its derivatives before it asks whether a pixel is foot', () => {
    for (const [Builder, lang, derivative] of [[THREE.WGSLNodeBuilder, 'wgsl', 'dpdx('], [THREE.GLSLNodeBuilder, 'glsl', 'dFdx(']] as const) {
      const text = lobe(Builder, lang), branch = text.indexOf('footGrain = '), taken = text.slice(0, branch).lastIndexOf(derivative)
      expect(branch, lang).toBeGreaterThan(0)
      expect(taken, lang).toBeGreaterThan(0)
      expect(text.slice(taken, branch).match(/\bif \(/g)?.length, `${lang}: only the question itself may stand between them`).toBe(1)
    }
  })

  // Bug: the photographs arrive seconds after the plants, and a shader built again for them freezes the game.
  it('builds nothing when the photographs arrive', () => {
    const node = terrainPbrPackNode('mire'), before = node.value, waiting = lobe(THREE.WGSLNodeBuilder, 'wgsl')
    const file = new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 8 * 4).fill(130), 4, 4, 8)
    // Filtered as the real file is (pbrTerrainPackLoad.ts): another filter would be another shader.
    file.minFilter = THREE.LinearMipmapLinearFilter; file.magFilter = THREE.LinearFilter
    node.value = file
    try { expect(evened(lobe(THREE.WGSLNodeBuilder, 'wgsl'))).toBe(evened(waiting)) }
    finally { node.value = before; file.dispose() }
  })
})

/** three counts its unnamed functions through a whole session: give them their order in this text instead. */
function evened(text: string): string {
  const seen = new Map<string, number>()
  return text.replace(/\bfn\d+\b/g, (name) => { if (!seen.has(name)) seen.set(name, seen.size); return `fn_${seen.get(name)}` })
}
