/**
 * The painted deck (issue 954): where it is seen from, and which look a shader holds.
 *
 * The deck stands in the world, so what covers the sun depends on where the player is. The bugs this catches:
 *   1. The sun mask is drawn on a quad, whose own camera is a flat one at the world's origin. Read from there, the sun's
 *      shafts and glare are covered by clouds hundreds of metres from the ones the player sees over the sun.
 *   2. The reflection capture's cube camera never leaves the world's origin either, so water and paint would mirror the
 *      clouds over the middle of the world.
 *   3. The sun mask's shader compiles some time after its graph was keyed. Read from the live setting then, a graph
 *      keyed for one look could hold another's clouds, and would be kept and reused under the wrong name.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, uniform } from 'three/tsl'
import { params, type ParamValue } from '../../shared/params'
import { presetFor, qualityProfile } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
import { createPaintedDeck, setDomePaintedDeck, type PaintedDeck } from '../../src/world/sky/paintedDeck'
import { skyPaintedDeck } from '../../src/world/sky/skyParams'
import { buildStages } from '../lib/shaderScope'

const PLAYER = new THREE.Vector3(900, 40, -700)

describe('where the painted deck is seen from', () => {
  const saved = new Map<string, ParamValue>()
  const setParam = (id: string, value: ParamValue) => {
    if (!saved.has(id)) { const p = params.get(id); if (p) saved.set(id, p.value) }
    params.set(id, value)
  }
  afterEach(() => {
    for (const [id, value] of saved) params.set(id, value)
    saved.clear()
    setDomePaintedDeck(null)
    vi.restoreAllMocks()
  })

  it('gives the sun mask the player\'s eye and the look its graph was keyed for', () => {
    const asked: { eye: { value: THREE.Vector3 }; look: number }[] = []
    setDomePaintedDeck({
      ready: uniform(1),
      opacity: (_direction: unknown, eye: { value: THREE.Vector3 }, look: number) => { asked.push({ eye, look }); return float(0.5) },
    } as unknown as PaintedDeck)
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 800, height: 450 } as HTMLCanvasElement })
    Object.assign(renderer.backend, { device: {} })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null, getDrawingBufferSize: (size: THREE.Vector2) => size.set(800, 450) })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 800 / 450, 0.1, 2000), sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    camera.position.copy(PLAYER)
    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    setParam(qualityProfile.def.id, 2)
    for (const [id, value] of Object.entries(presetFor(2, 'desktop'))) setParam(id, value)
    setParam('post.shafts', 0.8)
    setParam('post.shaftRework', 1)
    setParam('post.clouds', 0)
    setParam(skyPaintedDeck.def.id, 2)
    const chain = new PostChain(
      { quality: { postTier: 'full', postBudget: 1, getQualityState: () => ({ level: 2, auto: false, pinned: true }) } } as never,
      { sunDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), clouds: { coverage: 0.45, density: 1, atmosphere: 1, scale: 0.0002, elevation: 0.5, speed: 0, offset: { x: 0, y: 0 }, worldSize: 2048, look: 2 } as never },
    )
    try {
      chain.render(renderer, scene, camera)
      const { maskTex, sunSeenTex } = (chain as unknown as { built: { maskTex: { node: THREE.Node } | null; sunSeenTex: { node: THREE.Node } | null } }).built
      // The player moves the selector on before the masks have compiled.
      setParam(skyPaintedDeck.def.id, 3)
      for (const pass of [maskTex, sunSeenTex]) {
        expect(pass).toBeTruthy()
        asked.length = 0
        const material = new THREE.NodeMaterial()
        ;(material as unknown as { fragmentNode: THREE.Node }).fragmentNode = pass!.node
        buildStages(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material), THREE.WGSLNodeBuilder)
        expect(asked.length).toBeGreaterThan(0)
        for (const { eye, look } of asked) {
          expect(look).toBe(2)
          expect(eye.value.distanceTo(PLAYER)).toBeLessThan(1e-6)
        }
      }
    } finally {
      chain.dispose()
    }
  })

  it('gives a reflection capture and a flat quad the player\'s eye, and a camera in the world its own', () => {
    const deck = createPaintedDeck()
    deck.source = { eye: PLAYER } as unknown as PaintedDeck['source']
    const eye = deck.eye as { value: THREE.Vector3; update(frame: unknown): void }
    const seenFrom = (camera: THREE.Camera): number[] => { camera.updateMatrixWorld(); eye.update({ camera }); return eye.value.toArray() }
    const capture = new THREE.CubeCamera(1, 1000, new THREE.CubeRenderTarget(8))
    for (const face of capture.children) expect(seenFrom(face as THREE.Camera)).toEqual(PLAYER.toArray())
    expect(seenFrom(new THREE.OrthographicCamera())).toEqual(PLAYER.toArray())
    const other = new THREE.PerspectiveCamera()
    other.position.set(-120, 8, 64)
    expect(seenFrom(other)).toEqual([-120, 8, 64])
  })
})
