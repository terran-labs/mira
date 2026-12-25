/**
 * #892: the sea, the ice with open leads and the water in the leads each bind at most 12 uniform
 * buffers per shader stage, WebGPU's default limit (maxUniformBuffersPerShaderStage).
 *
 * The bug this catches: the leads' water was first a full copy of the sea surface plus four lead
 * arrays. Its fragment stage bound 15 uniform buffers, its pipeline failed validation
 * ("The number of uniform buffers (15) in the Fragment stage exceeds the maximum per-stage limit
 * (12)") and a player on the Glacial sea saw no water in any lead. A failure here means some water
 * or ice would vanish on some device.
 *
 * Each material is built offline in the real lit scene (createEnvironment: the sun's cascades, cloud
 * shadows, the sky light, the weather fog), as tests/core/texture-budget-772.test.ts builds the
 * ground, on desktop and phone at every level, and its `var<uniform>` declarations are counted per
 * stage. Each `uniformArray` is a buffer of its own; every plain uniform packs into its group's one
 * struct buffer, so a new plain uniform never moves this count and a new array always does.
 *
 * Live margin: the bind group layout a live renderer creates is generated from the same node
 * build's bindings, so the buffers it binds are the ones declared here. What a live renderer adds
 * beyond the offline build is the scene environment (LIVE_ONLY_TEXTURES in core/textureBudget.ts):
 * a sampled texture and its sampler, whose intensity is a plain uniform in an existing group
 * struct. So the margin assumed is 0 uniform buffers. This was reasoned from the build, not read
 * from a live bind group layout; if a live layout ever shows more, add the difference here.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import '../../src/world/terrain/settings'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { createEnvironment } from '../../src/world/Environment'
import { apronGeometry, createLeadWater } from '../../src/world/terrain/volcanics'
import { createSeaIceMaterial } from '../../src/world/terrain/seaIce'
import { createWaterSurface } from '../../src/world/water/surface'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

/** WebGPU's default maxUniformBuffersPerShaderStage, which Mira never asks to raise. */
const UNIFORM_BUFFERS_PER_STAGE = 12

const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved) })

/** The uniform buffers each stage of `mesh` declares, lit by every light in `scene`, and its loops over the leads near. */
function uniformBuffers(mesh: T.Mesh, scene: T.Scene, camera: T.Camera): { vertex: number; fragment: number; leadLoops: number } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  mesh.receiveShadow = true
  scene.add(mesh)
  try {
    const lights = scene.children.filter(o => (o as T.Light).isLight) as T.Light[]
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene; camera: T.Camera; lightsNode: unknown; fogNode: unknown; build(): void; vertexShader: string; fragmentShader: string
    }
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(lights)
    b.fogNode = (scene as unknown as { fogNode: unknown }).fogNode
    b.build()
    const count = (src: string) => (src.match(/var<uniform>/g) ?? []).length
    return { vertex: count(b.vertexShader), fragment: count(b.fragmentShader), leadLoops: (b.fragmentShader.match(/\bleadShape < /g) ?? []).length }
  } finally { scene.remove(mesh) }
}

function variants(prof: 1 | 2, level: QualityLevel) {
  params.set(qualityProfile.def.id, prof); params.set(qualityLevel.def.id, level)
  for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  const sea = apronGeometry({ size: 200, heightAt: () => -20 } as never, 100)
  const flat = new T.PlaneGeometry(4, 4, 2, 2)
  const out: { tag: string; vertex: number; fragment: number; leadLoops: number }[] = []
  const tag = `${prof === 2 ? 'desktop' : 'phone'} level ${level}`
  try {
    const ocean = createWaterSurface('sea'), lead = createLeadWater()
    const ice = createSeaIceMaterial({ clipmap: true, leads: true })
    out.push({ tag: `${tag} ocean`, ...uniformBuffers(new T.Mesh(sea, ocean.material), scene, camera) })
    out.push({ tag: `${tag} lead water`, ...uniformBuffers(new T.Mesh(sea, lead.material), scene, camera) })
    out.push({ tag: `${tag} ice with leads`, ...uniformBuffers(new T.Mesh(flat, ice), scene, camera) })
    ocean.material.dispose(); lead.material.dispose(); ice.dispose()
  } finally { env.dispose?.(); sea.dispose(); flat.dispose() }
  return out
}

describe('uniform buffers per stage on the frozen sea (#892)', () => {
  it('the ocean, the ice with leads and the lead water fit 12 per stage on desktop and phone at every level', () => {
    const rows: string[] = []
    for (const prof of [2, 1] as const) for (const level of [1, 2, 3, 4, 5] as QualityLevel[]) {
      for (const v of variants(prof, level)) {
        rows.push(`${v.tag}: vertex ${v.vertex}, fragment ${v.fragment}`)
        expect(v.vertex, `${v.tag}: vertex uniform buffers`).toBeLessThanOrEqual(UNIFORM_BUFFERS_PER_STAGE)
        expect(v.fragment, `${v.tag}: fragment uniform buffers`).toBeLessThanOrEqual(UNIFORM_BUFFERS_PER_STAGE)
        // The mask and the shelf seen under the water (#1019) share one walk over the leads: a second one would double its cost.
        if (v.tag.endsWith('lead water')) expect(v.leadLoops, `${v.tag}: loops over the leads near`).toBe(1)
      }
    }
    // Reported, not asserted: how close each material sits to the limit.
    console.info(`uniform buffers per stage (limit ${UNIFORM_BUFFERS_PER_STAGE}):\n${rows.join('\n')}`)
  }, 180_000)
})
