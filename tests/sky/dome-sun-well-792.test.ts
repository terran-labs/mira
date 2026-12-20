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
import { describe, expect, it } from 'vitest'
import { SUN_PROBE_DEPTH_U, SUN_PROBE_SEEN_U } from '../../src/fx/post/PostChain'

const src = readFileSync(resolve(import.meta.dirname, '../../src/fx/post/PostChain.ts'), 'utf8')

describe('the cloud round a sun hidden in solid cloud (#792)', () => {
  it('the glare answers to the depth over the disc, never to cloud', () => {
    expect(src).toMatch(/const glareRaw = u\.glare\.mul\(float\(1\)\.sub\(sunDepthSeen\)\)/)
    expect(src).toMatch(/const sunDepthSeen = sunSeenTex\.sample\(vec2\(SUN_PROBE_DEPTH_U, 0\.5\)\)\.r/)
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
})
