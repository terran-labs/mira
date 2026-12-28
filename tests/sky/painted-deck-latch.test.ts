/**
 * The painted deck (issue 954) and the post chain's kept graph.
 *
 * The bug this catches: Auto has eased the graphics level, so the post chain keeps the graph of the level
 * above (the downward latch, issue 408). The player then picks another sky.paintedDeck. The dome repaints
 * with the new clouds, but the kept graph still holds the old cloud field in its sun mask, so the sun's
 * shafts and glare are covered by clouds that are no longer in the sky, or shine through ones that are.
 * The post chain must see that its graph is stale and build again (behind the settings veil, core/quality.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, type ParamValue } from '../../shared/params'
import { autoQuality, levelsForProfile, presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { skyPaintedDeck } from '../../src/world/sky/skyParams'

describe('painted deck and the post chain kept through an eased level', () => {
  const saved = new Map<string, ParamValue>()
  const setParam = (id: string, value: ParamValue) => {
    if (!saved.has(id)) { const p = params.get(id); if (p) saved.set(id, p.value) }
    params.set(id, value)
  }
  const applyPreset = (level: QualityLevel) => {
    setParam(qualityProfile.def.id, 2)
    for (const [id, value] of Object.entries(presetFor(level, 'desktop'))) setParam(id, value)
  }
  afterEach(() => {
    for (const [id, value] of saved) params.set(id, value)
    saved.clear()
    vi.restoreAllMocks()
  })

  it('builds the sun mask again when sky.paintedDeck changes while an eased level keeps the graph above', () => {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 800, height: 450 } as HTMLCanvasElement })
    Object.assign(renderer.backend, { device: {} })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null, getDrawingBufferSize: (size: THREE.Vector2) => size.set(800, 450) })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 800 / 450, 0.1, 2000), sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    let level: QualityLevel = 4
    const chain = new PostChain(
      { quality: { get postTier() { return levelsForProfile('desktop')[level].postTier }, postBudget: 1, getQualityState: () => ({ level, auto: true, pinned: false }) } },
      { sunDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), clouds: { coverage: 0.45, density: 1, atmosphere: 1, scale: 0.0002, elevation: 0.5, speed: 0, offset: { x: 0, y: 0 }, worldSize: 2048, look: 2 } as never },
    )
    try {
      setParam(autoQuality.def.id, true)
      setParam(skyPaintedDeck.def.id, 0)
      applyPreset(4)
      chain.render(renderer, scene, camera)
      const builds = chain.builds
      // Auto eases to Medium, where the dome paints the clouds: the graph of the level above is kept.
      level = 2
      applyPreset(2)
      expect(chain.needsLiveBuild()).toBe(false)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(builds)
      const kept = chain.activeGraphKey
      // The player picks a painted look. The kept graph's sun mask holds the old cloud field.
      setParam(skyPaintedDeck.def.id, 1)
      expect(chain.needsLiveBuild()).toBe(true)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(builds + 1)
      expect(chain.activeGraphKey).not.toBe(kept)
    } finally {
      chain.dispose()
    }
  })

  // sky.paintedDeck and sky.shadeTable choose shader code. A level with a value of its own would build a new sky, seconds long
  // on a slow computer, in the middle of a drive whenever Auto stepped onto it.
  it('has one sky shader for all of a device\'s levels', () => {
    for (const profile of ['desktop', 'mobile'] as const) for (const id of ['sky.paintedDeck', 'sky.shadeTable'])
      expect(new Set(([0, 1, 2, 3, 4, 5] as QualityLevel[]).map(level => presetFor(level, profile)[id])).size, `${profile} ${id}`).toBe(1)
  })

  it('builds no sky when Auto steps a computer from High to Medium and back', () => {
    setParam(autoQuality.def.id, true)
    const step = (level: QualityLevel) => { applyPreset(level); setParam(qualityLevel.def.id, level); sky.syncShaderFeatures() }
    applyPreset(3); setParam(qualityLevel.def.id, 3)
    const sky = new AlienSkyMesh(), material = sky.material as THREE.Material & { colorNode: unknown }
    try {
      step(3)
      const built = material.colorNode, version = material.version
      for (const level of [2, 3, 2, 3] as QualityLevel[]) {
        step(level)
        expect(material.colorNode === built, `level ${level}`).toBe(true)
        expect(material.version, `level ${level}`).toBe(version)
      }
    } finally { sky.geometry.dispose(); material.dispose() }
  })
})
