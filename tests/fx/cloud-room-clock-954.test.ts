import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { Fn, positionLocal, texture, uniform, vec4 } from 'three/tsl'
import { params } from '../../shared/params'
import { resolvedQualityProfile } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
import { cloudVolumeStrata } from '../../src/fx/post/cloudStrata'
import { skyCloudField } from '../../src/world/sky/AlienSkyMesh'
import { adoptSharedWeather, weatherShared } from '../../src/world/weather/params'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const share = (on: number) => { params.set(weatherShared.def.id, on); adoptSharedWeather() }
afterEach(() => share(weatherShared.def.default as number))

/** The march's shader as it is sent to the GPU. */
function march(look: 1 | 2, Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder): string {
  const camera = { projInv: uniform(new THREE.Matrix4()), camWorld: uniform(new THREE.Matrix4()), camPos: uniform(new THREE.Vector3(0, 374, 0)) }
  const source = {
    sunDirection: new THREE.Vector3(0.4, 0.6, 0.7).normalize(), sunColor: new THREE.Color(1, 1, 1), horizonColor: new THREE.Color(0.5, 0.7, 1),
    clouds: { coverage: 0.15, density: 0.16, atmosphere: 1, scale: 0.00017, elevation: 0.8, speed: 0.002, offset: { x: 0, y: 0 }, worldSize: 2048, look },
  }
  const volume = cloudVolumeStrata(texture(new THREE.DepthTexture(2, 2)), camera, source, { scale: 0.5, steps: 24, lightTaps: 3, look }) as unknown as { node: THREE.Node; dispose?: () => void }
  try { return shaderOf(volume.node, Builder) } finally { volume.dispose?.() }
}
/** The dome's own clouds, whole as the sky draws them or lean as the sun's mask reads them. */
const dome = (lean: boolean, Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder) => shaderOf(Fn(() => vec4(skyCloudField(positionLocal.normalize(), {
  coverage: uniform(0.4), density: uniform(0.16), scale: uniform(0.00017), elevation: uniform(0.8), speed: uniform(0.000008), offset: uniform(new THREE.Vector2()),
} as never, undefined, lean).opacity))(), Builder)
/** Three numbers its functions across every shader built so far (fn188), so those are counted from the first here. */
function shaderOf(node: THREE.Node, Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder): string {
  const material = new THREE.MeshBasicNodeMaterial(), plane = new THREE.PlaneGeometry(2, 2)
  material.fragmentNode = node
  try {
    const { vertex, fragment } = buildStages(new THREE.Mesh(plane, material), Builder), seen = new Map<string, string>()
    expect(shaderScopeErrors(vertex, fragment, Builder === THREE.GLSLNodeBuilder ? 'glsl' : 'wgsl')).toEqual([])
    return fragment.replace(/\b([A-Za-z]\w*?_|fn)(\d+)\b/g, (whole, stem) => { if (!seen.has(whole)) seen.set(whole, `${stem}#${seen.size}`); return seen.get(whole)! })
  } finally { material.dispose(); plane.dispose() }
}

describe('cloud noise on the room\'s clock (#954)', () => {
  // The room's turn wraps where the baked volumes repeat. Look 1's noise does not repeat there: on that clock its
  // clouds would jump every few minutes.
  it('turns look 2 with weather.shared and never look 1', () => {
    for (const Builder of [THREE.WGSLNodeBuilder, THREE.GLSLNodeBuilder]) for (const look of [1, 2] as const) {
      share(0)
      const page = march(look, Builder)
      share(1)
      const room = march(look, Builder)
      if (look === 2) expect(room).not.toBe(page)
      else expect(room).toBe(page)
    }
  })

  // At the lowest levels the dome draws the clouds, and two players in one room saw different ones (#871).
  it('turns the dome\'s clouds with weather.shared, in the sky and in the sun\'s mask', () => {
    for (const Builder of [THREE.WGSLNodeBuilder, THREE.GLSLNodeBuilder]) for (const lean of [false, true]) {
      share(0)
      const page = dome(lean, Builder)
      share(1)
      expect(dome(lean, Builder)).not.toBe(page)
      share(0)
      expect(dome(lean, Builder)).toBe(page)
    }
  })

  // A guest whose level was eased down keeps the graph of the level above. When the host switches the weather that
  // graph is on the wrong clock, and their clouds would be shaped unlike everybody else's.
  it('does not keep an eased level on the graph of the other clock', () => {
    const chain = new PostChain({ quality: { postTier: 'full' } }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    try {
      const held = { ...chain['liveSpec'], key: 'held', cloudsOn: true, cloudLook: 2 }
      Object.assign(chain, { latchedDropSpec: held, latchedDropLevel: 4, latchedDropColorSpace: 'srgb', latchedDropProfile: resolvedQualityProfile() })
      chain['standby'].set('held', {} as never)
      expect(chain['canReuseLatchedDrop']({ ...held }, 3, false, 'srgb')).toBe(true)
      expect(chain['canReuseLatchedDrop']({ ...held, cloudClock: '|room' }, 3, false, 'srgb')).toBe(false)
      // With no march in the graph the sun's mask still reads the dome's clouds.
      expect(chain['canReuseLatchedDrop']({ ...held, cloudsOn: false, cloudClock: '|room' }, 3, false, 'srgb')).toBe(false)
    } finally {
      chain['standby'].clear()
      chain.dispose()
    }
  })
})
