/**
 * The painted deck (issue 954) is cut and lit by the march's own numbers.
 *
 * The bug this catches: someone retunes the marched clouds (how quickly light dies inside them, how dark a base
 * goes, how deep the creases are cut) and the painted clouds keep the old number, so the same cloud changes
 * brightness or size when a player's graphics level steps between the two.
 *
 * Each number is changed in cloudStrata.ts, where the march declares it, and the painted deck has to come out
 * different in every place it uses that number. A copy kept in paintedDeck.ts leaves the deck as it was.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

type March = typeof import('../../src/fx/post/cloudStrata')

/** Where the deck uses each number: where it stands, its light worked out once a frame, and its shader in full and half precision. */
const USED = {
  EXTINCTION: ['full', 'half'],
  SUN_EXTINCTION: ['light', 'full', 'half'],
  ANVIL_COVER: ['place'],
  BASE_SHADE: ['full', 'half'],
  CREASE_CUT: ['full', 'half'],
  PROFILE_CUT: ['full', 'half'],
  BASE_BLEED: ['full', 'half'],
  GROUND_BOUNCE: ['light'],
  SUN_GAIN: ['full', 'half'],
  FILL_GAIN: ['full', 'half'],
  SHADOW_GAIN: ['full', 'half'],
} as const satisfies Partial<Record<keyof March, readonly ('place' | 'light' | 'full' | 'half')[]>>
type Shared = keyof typeof USED

/** The painted deck as it comes out with one of the march's numbers half as large again, or with all of them as shipped. */
async function painted(changed?: Shared): Promise<Record<'place' | 'light' | 'full' | 'half', string>> {
  // Some of the numbers are written into the shader's text as the module loads, so the module is loaded afresh.
  vi.resetModules()
  vi.doMock('../../src/fx/post/cloudStrata', async (original) => {
    const march = await original<March>()
    return { ...march, ...(changed ? { [changed]: march[changed] * 1.5 } : {}) }
  })
  const THREE = await import('three/webgpu')
  const { Fn, vec3, vec4 } = await import('three/tsl')
  const { buildStages, steadyNames } = await import('../lib/shaderScope')
  const { createDeckLight, createPaintedDeck, deckLightFrame, deckPlacement } = await import('../../src/world/sky/paintedDeck')
  const { currentSkyParams } = await import('../../src/world/sky/skyParams')

  const clouds = {
    coverage: 0.4, density: 0.4, scale: 0.0002, elevation: 0.5, offset: { x: 0, y: 0 }, atmosphere: 1, worldSize: 4096, speed: 0.002,
    look: 6, // The planet whose clouds spread into anvils.
    sky: {
      params: currentSkyParams(), intensity: 20,
      zenith: [0.2, 0.3, 0.5] as [number, number, number], toward: [0.6, 0.5, 0.4] as [number, number, number],
      twilight: [1, 0.7, 0.5] as [number, number, number], aurora: [0, 0, 0] as [number, number, number],
    },
  }
  const place = deckPlacement(clouds)
  const light = deckLightFrame({ clouds, sunDirection: { x: 0.6, y: 0.5, z: 0.62 }, eye: { x: 0, y: 40, z: 0 } }, place.thickness, 40, createDeckLight())

  const deck = createPaintedDeck()
  deck.prepare = () => {} // The shape noise is not what is asked about here.
  const shader = (half: boolean): string => {
    const material = new THREE.NodeMaterial()
    ;(material as unknown as { fragmentNode: unknown }).fragmentNode = Fn(() => vec4(deck.node(vec3(0.2, 0.8, 0.5).normalize(), vec3(900, 40, -700), 3)))()
    return steadyNames(buildStages(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material), THREE.WGSLNodeBuilder, [], half ? ['shader-f16'] : []).fragment)
  }
  return { place: JSON.stringify(place), light: JSON.stringify(light), full: shader(false), half: shader(true) }
}

describe('painted deck numbers', () => {
  let shipped: Awaited<ReturnType<typeof painted>>
  beforeAll(async () => { shipped = await painted() })
  afterAll(() => { vi.doUnmock('../../src/fx/post/cloudStrata'); vi.resetModules() })

  it('comes out the same each time while the march is left alone', async () => {
    // Without this the cases below prove nothing: any difference between two loads would pass for a number that moved.
    const again = await painted()
    for (const part of ['place', 'light', 'full', 'half'] as const) expect(again[part], part).toBe(shipped[part])
    // The two shaders are different code: one of them would otherwise go unchecked below.
    expect(shipped.half).toContain('enable f16;')
    expect(shipped.full).not.toContain('enable f16;')
  })

  it.each(Object.keys(USED) as Shared[])('follows the march when %s is retuned', async (name) => {
    const moved = await painted(name)
    for (const part of USED[name]) expect(moved[part] === shipped[part], `the painted deck's ${part} kept its own ${name}`).toBe(false)
  })
})
