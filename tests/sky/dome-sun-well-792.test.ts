/**
 * #792: under a full overcast the cloud round the hidden sun is not darkened.
 *
 * At noon under solid dome cloud the sun's place showed a dark well about 45 degrees across with
 * faint rings. The sky was not making it: the sky shader painted solid red still showed it. The
 * post chain's sun glare darkens the frame round a sun whose disc is covered, to take away the
 * glow the sky drew round it. Its probe counted cloud over the disc as cover, but the sky already
 * takes the sun's glow where cloud covers it (the dome's own subtraction, the volume's
 * transmittance), so the glow was taken twice and the cloud round the sun went dark. The glare
 * now reads the disc as the depth alone sees it: terrain and objects over a sun still take its
 * glow, cloud is left as drawn. The lens flare still fades behind cloud.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Param, ParamValue } from '../../shared/params'
import type { QualityLevel } from '../../src/core/quality'
import { PostChain, SUN_PROBE_DEPTH_U, SUN_PROBE_SEEN_U, type PostGraphPreset } from '../../src/fx/post/PostChain'
import * as P from '../../src/fx/post/params'

const src = readFileSync(resolve(import.meta.dirname, '../../src/fx/post/PostChain.ts'), 'utf8')

describe('the cloud round a sun hidden in solid cloud (#792)', () => {
  it('the glare answers to the depth over the disc, never to cloud', () => {
    expect(src).toMatch(/const discProbe = sunDepthProbe\.toVar\(\)\s*const glareRaw = u\.glare\.mul\(float\(1\)\.sub\(discProbe\.r\)\)/)
    expect(src).toMatch(/const sunDepthProbe = sunSeenTex\.sample\(vec2\(SUN_PROBE_DEPTH_U, 0\.5\)\)/)
    // The probe's second texel is the depth's reading alone: the cloud enters only the first.
    const probe = src.slice(src.indexOf('const sunSeen = Fn('), src.indexOf('const sunSeenTex: N = rtt(sunSeen(), 2, 1'))
    expect(probe).toMatch(/const out = vec4\(depthSeen, 0, 0, 1\)/)
    expect(probe).toMatch(/If\(screenCoordinate\.x\.lessThan\(1\), \(\) => \{\s*const seenVal: N = depthSeen\.mul\(probeOpen\(/)
  })

  it('reads each texel of the two-texel probe at its centre, so neither blends into the other', () => {
    expect(SUN_PROBE_SEEN_U).toBe(0.25)
    expect(SUN_PROBE_DEPTH_U).toBe(0.75)
    expect(src).not.toMatch(/sunSeen(?:Tex|Ref)\.sample\(vec2\(0\.5, 0\.5\)\)/)
  })

  it('preserves the fixed 2x1 sunSeenTex probe across park and reactivation, and still disposes it on teardown', async () => {
    const patched: [Param<ParamValue>, ParamValue][] = [
      [P.postOn, true], [P.postSunGlare, 0.75], [P.postFlare, 0.5], [P.postShafts, 0],
      [P.postBloom, 0], [P.postAO, 0], [P.postGI, 0], [P.postContact, 0],
      [P.postClouds, 0], [P.postDebug, 0], [P.postMotionBlur, 0], [P.postHeat, 0], [P.postTemporal, false],
    ]
    const original = patched.map(([param]) => param.value)
    const pipelineDraw = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const renderer = {
      toneMapping: THREE.ACESFilmicToneMapping,
      outputColorSpace: THREE.SRGBColorSpace,
      toneMappingExposure: 1,
      getDrawingBufferSize: (size: THREE.Vector2) => size.set(800, 450),
    } as unknown as THREE.WebGPURenderer
    let level: QualityLevel = 3
    const chain = new PostChain({
      quality: { postTier: 'lite', getQualityState: () => ({ level }) },
    }, { sunDirection: new THREE.Vector3(0, 1, -1).normalize() })
    const medium: PostGraphPreset = { level: 2, tier: 'lite', value: id => id === 'post.bloom' ? 0.4 : undefined }
    const draw = () => chain.render(renderer, scene, camera)
    const warm = { yieldFrame: vi.fn(async () => {}), draw: vi.fn(draw) }

    type BuiltProbe = {
      sunSeenTex: { renderTarget: THREE.RenderTarget; autoResize: boolean } | null
      targets: THREE.RenderTarget[]
    }
    const currentBuilt = () => (chain as unknown as { built: BuiltProbe | null }).built
    const standbyGraphs = () => [...(chain as unknown as { standby: Map<string, BuiltProbe> }).standby.values()]

    try {
      for (const [param, value] of patched) param.value = value
      draw()
      const highGraph = currentBuilt()!
      expect(highGraph.sunSeenTex).toBeTruthy()
      expect(highGraph.sunSeenTex!.autoResize).toBe(false)
      expect([highGraph.sunSeenTex!.renderTarget.width, highGraph.sunSeenTex!.renderTarget.height]).toEqual([2, 1])

      // Covered warm-up builds the Medium neighbor and parks it immediately into standby.
      await chain.warmCovered(warm, medium)
      expect(standbyGraphs()).toHaveLength(1)
      const mediumGraph = standbyGraphs()[0]
      expect(mediumGraph.sunSeenTex).toBeTruthy()
      expect([mediumGraph.sunSeenTex!.renderTarget.width, mediumGraph.sunSeenTex!.renderTarget.height]).toEqual([2, 1])
      // Auto-resizing targets still shrink to 1x1 while parked.
      expect(mediumGraph.targets.length).toBeGreaterThan(0)
      for (const rt of mediumGraph.targets) {
        expect([rt.width, rt.height]).toEqual([1, 1])
      }

      // Live quality switch L3 -> L2 activates Medium and parks High.
      level = 2
      P.postBloom.value = 0.4
      draw()
      expect(currentBuilt()).toBe(mediumGraph)
      expect([mediumGraph.sunSeenTex!.renderTarget.width, mediumGraph.sunSeenTex!.renderTarget.height]).toEqual([2, 1])
      expect([highGraph.sunSeenTex!.renderTarget.width, highGraph.sunSeenTex!.renderTarget.height]).toEqual([2, 1])

      // Live quality switch L2 -> L3 reactivates High without rebuilding and keeps 2x1 intact.
      level = 3
      P.postBloom.value = 0
      draw()
      expect(currentBuilt()).toBe(highGraph)
      expect(chain.builds).toBe(2)
      expect([highGraph.sunSeenTex!.renderTarget.width, highGraph.sunSeenTex!.renderTarget.height]).toEqual([2, 1])

      // Full disposal still disposes sunSeenTex.renderTarget on both active and standby graphs.
      const highDispose = vi.spyOn(highGraph.sunSeenTex!.renderTarget, 'dispose')
      const mediumDispose = vi.spyOn(mediumGraph.sunSeenTex!.renderTarget, 'dispose')
      chain.dispose()
      expect(highDispose).toHaveBeenCalledOnce()
      expect(mediumDispose).toHaveBeenCalledOnce()
    } finally {
      chain.dispose()
      pipelineDraw.mockRestore()
      patched.forEach(([param], i) => { param.value = original[i] })
    }
  })
})
