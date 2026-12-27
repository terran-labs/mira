import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { vec3 } from 'three/tsl'
import { params } from '../../shared/params'
import { ddgiGpuState, sampleDdgiMistNode } from '../../src/fx/gi/ddgiNodes'
import { gfxDdgi } from '../../src/fx/gi/ddgiParams'
import { PostChain } from '../../src/fx/post/PostChain'
import * as P from '../../src/fx/post/params'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { sumOf } from '../lib/shaderSum'

// Bounce light on the fog volume's mist (#1442).
const saved = [gfxDdgi, P.postMistBounce, P.postFroxelFog, P.postFroxelSun, P.postFroxelSlices].map(p => [p.def.id, p.value] as const)
const probes = [ddgiGpuState.global, ddgiGpuState.c0Anchor, ddgiGpuState.c1Anchor].map(v => [v, v.clone()] as const)
afterEach(() => {
  for (const [id, value] of saved) params.set(id, value)
  for (const [live, was] of probes) live.copy(was)
  vi.restoreAllMocks()
})

// A player would pay for reading the probes in every cell of the volume with nothing to show for it, or
// lose the picture where there are no probes to read.
describe('the volume with no bounce light in it', () => {
  function drawn(strength: number, ddgi = 1, webgpu = true) {
    for (const [id, value] of [['post.froxelFog', 1], ['post.froxelSun', 1], ['post.froxelSlices', 48], ['gfx.ddgi', ddgi], ['post.mistBounce', strength]] as const) params.set(id, value)
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { getContext: () => null, _nodes: { nodeFrame: new THREE.NodeFrame() } })
    if (webgpu) Object.assign(renderer.backend, { device: {} })
    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const chain = new PostChain({ quality: { postTier: 'full' } }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    try {
      chain.render(renderer, new THREE.Scene(), new THREE.PerspectiveCamera())
      const { key, froxelFog } = chain['built']!
      const { vertex, fragment } = buildStages(new THREE.QuadMesh(froxelFog!['injectMaterial']), THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(vertex, fragment, 'wgsl')).toEqual([])
      return { key, probes: (fragment.match(/var<storage,\s*read>/g) ?? []).length }
    } finally { chain.dispose() }
  }

  it('is the volume of before as shipped, and wherever the probes do not run', () => {
    const off = drawn(P.postMistBounce.def.default), on = drawn(0.15)
    expect(off.probes).toBe(0)
    expect(on.probes).toBe(1)
    expect(on.key).not.toBe(off.key)
    expect(drawn(0.15, 0)).toEqual(off)
    expect(drawn(0.15, 1, false)).toEqual(off)
    // The strength is live: moving it builds nothing.
    expect(drawn(1).key).toBe(on.key)
  })
})

// A player would see mist glow with light left over from the far side of a grid that wraps round.
describe('the light the mist finds', () => {
  const light = (at: [number, number, number]) => sumOf(sampleDdgiMistNode(vec3(...at)))

  it('is none outside the probes, and none while they are off', () => {
    ddgiGpuState.global.set(1, 1, 0.22, 0.14)
    ddgiGpuState.c0Anchor.set(-12, -5, -12, 2.2)
    ddgiGpuState.c1Anchor.set(-80, -36, -80, 14.5)
    for (const at of [[90, 0, 0], [-90, 0, 0], [0, 45, 0], [0, -45, 0], [0, 0, 90], [0, 0, -90], [4000, 900, -4000]] as const) expect(light([...at]), `${at}`).toEqual([0, 0, 0])
    // Inside, it goes on to read them, which this evaluator cannot: the zeros above are not a gate left shut.
    expect(() => light([0, 0, 0])).toThrow(/no sum for/)
    ddgiGpuState.global.x = 0
    expect(light([0, 0, 0])).toEqual([0, 0, 0])
  })
})
