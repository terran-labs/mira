import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, vec3, vec4 } from 'three/tsl'
import { params } from '../../shared/params'
import { PostChain } from '../../src/fx/post/PostChain'
import { BEAM_DENSITY_SCALE, BEAM_DUST, BEAM_GAIN, BeamSum, beamAlong, type BeamLamp } from '../../src/fx/post/beamSum'
import { froxelLampEyeFade, type FroxelLamp } from '../../src/fx/post/froxelGrid'
import { addFroxelLamp, beginFroxelLamps, froxelBeamKeep } from '../../src/fx/post/froxelLamps'
import * as P from '../../src/fx/post/params'
import { CLEAR_AIR_CONE_DUST, CONE_DENSITY_SCALE, CONE_GAIN } from '../../src/vehicles/effects/cones'
import { curveOffset, updateCurve } from '../../src/world/curve'
import { cameraInWater } from '../../src/world/water/daylight'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

// Headlight beams summed along the line of sight (#860). What a player would see if these broke: a beam
// that fades out next to its own lamp, an oncoming car that greys the night behind it (#673), a flash from
// a number that is not one, a beam drawn twice or not at all, or one that hangs in the air above its car.
type V = [number, number, number]
const EDGE = Math.cos(Math.PI / 6), REACH = 60, PITCH = 0.17
/** A buggy's two lamps, 1.05 m up and 1.2 m apart at the origin, shining along +x and a little down. */
const LAMPS: V[] = [[0, 1.05, -0.6], [0, 1.05, 0.6]]
const place = (at: V, eye: V): BeamLamp => ({
  x: at[0] - eye[0], y: at[1] - eye[1], z: at[2] - eye[2], reach: REACH,
  ax: Math.cos(PITCH), ay: -Math.sin(PITCH), az: 0, edge: EDGE, near: 1, far: 1, soft: 0.04,
})
const toward = (eye: V, at: V): V => {
  const d: V = [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]], l = Math.hypot(...d)
  return [d[0] / l, d[1] / l, d[2] / l]
}
/** Metres to flat ground along a ray, or far away. */
const ground = (eye: V, ray: V) => (ray[1] < -1e-6 ? -eye[1] / ray[1] : 1e5)
const seen = (eye: V, at: V) => {
  const ray = toward(eye, at)
  return LAMPS.reduce((sum, lamp) => sum + beamAlong(place(lamp, eye), ...ray, ground(eye, ray)), 0)
}
/** The same light added up a step at a time, with nothing solved. */
function stepped(eye: V, at: V): number {
  const ray = toward(eye, at), end = Math.min(ground(eye, ray), 200), n = 40000, step = end / n
  let total = 0
  for (const lamp of LAMPS) {
    const l = place(lamp, eye), along = l.ax * ray[0] + l.ay * ray[1] + l.az * ray[2]
    for (let i = 0; i < n; i++) {
      const s = (i + 0.5) * step, x = ray[0] * s - l.x, y = ray[1] * s - l.y, z = ray[2] * s - l.z
      const q = x * x + y * y + z * z, far = Math.sqrt(q), c = (x * l.ax + y * l.ay + z * l.az) / Math.max(far, 1e-6)
      if (c <= EDGE || far >= REACH) continue
      total += ((c - EDGE) / (1 - EDGE)) ** 2 / (q + l.soft) * (1 - far / REACH) ** 2 * froxelLampEyeFade(s) * (1 - 0.75 * along * along) * step
    }
  }
  return total
}
const SIDE: V = [2.5, 1.5, 20], ONCOMING: V = [25, 1.6, 0]
const off = (degrees: number): V => { const a = degrees * Math.PI / 180; return [25 - 25 * Math.cos(a), 1.1, 25 * Math.sin(a)] }
const peak = Math.max(...[0.5, 1, 1.5, 2].map(x => seen(SIDE, [x, 0.8, 0])))

const saved = [P.postBeamSum, P.postFroxelFog, P.postFroxelSun, P.postFroxelSlices, P.postFroxelLampGain, P.postFroxelBeamKeep].map(p => [p.def.id, p.value] as const)
afterEach(() => { for (const [id, value] of saved) params.set(id, value); updateCurve(new THREE.Vector3(), 0); cameraInWater.value = 0; vi.restoreAllMocks() })

describe('the sum of one beam (#860)', () => {
  it('is the light found by walking the line of sight', () => {
    for (const x of [0.5, 1, 2, 4, 8, 14]) expect(Math.abs(seen(SIDE, [x, 0.6, 0]) - stepped(SIDE, [x, 0.6, 0]))).toBeLessThan(0.05 * peak)
    for (const degrees of [5, 10, 20, 30]) expect(Math.abs(seen(ONCOMING, off(degrees)) - stepped(ONCOMING, off(degrees)))).toBeLessThan(0.05 * peak)
  })

  it('is the light found by walking any line, through thin beams and far ones, and past them', () => {
    let seed = 860, lit = 0
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
    const unit = (v: number[]): V => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l] }
    const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const any = () => unit([rnd() - 0.5, rnd() - 0.5, rnd() - 0.5])
    for (let k = 0; k < 400; k++) {
      // A lamp `out` metres beside the line, `foot` metres along it, turned roughly toward it.
      const ray = any(), foot = 30 + rnd() * 270, out = 3 + rnd() * 20, v = any(), side = unit(v.map((c, i) => c - ray[i] * dot(v, ray)))
      const aim = unit(side.map((c, i) => -c + ray[i] * (rnd() - 0.5) * 6 + (rnd() - 0.5) * 0.4)), edge = Math.cos(0.03 + rnd() * 0.9)
      const stop = rnd() < 0.5 ? 1e4 : foot + (rnd() - 0.3) * out * 4, along = dot(aim, ray), p = -dot(aim, side)
      const at = ray.map((c, i) => c * foot + side[i] * out)
      // Reach, mist and lens are held level: they are read at two places, and the sum of the cone's light is exact.
      const got = beamAlong({ x: at[0], y: at[1], z: at[2], reach: 1e9, ax: aim[0], ay: aim[1], az: aim[2], edge, near: 1, far: 1, soft: 1e-6 }, ...ray, stop)
      const n = 5000, from = Math.atan2(-foot, out), step = (Math.atan2(stop - foot, out) - from) / n
      let walked = 0
      for (let i = 0; i < n; i++) {
        const t = from + step * (i + 0.5), c = Math.cos(t) * p + Math.sin(t) * along
        if (c > edge) walked += ((c - edge) / (1 - edge)) ** 2 / out * step * (1 - 0.75 * along * along)
      }
      if (walked > 0) lit++
      expect(Math.abs(got - walked) * out, `line ${k}: ${got} against ${walked}`).toBeLessThan(0.001)
    }
    expect(lit).toBeGreaterThan(100)
  })

  it('is nothing on a line that passes the lamp out of its reach', () => {
    for (const reach of [20, 60]) for (const x of [-30, 0, 5, 30]) for (const past of [1e-3, 1, 200]) {
      const lamp = { ...place([0, 1.05, 0], [x, 1.05, -(reach + past)]), reach }
      expect(beamAlong(lamp, 1, 0, 0, 1e4)).toBe(0)
      expect(beamAlong(lamp, -1, 0, 0, 1e4)).toBe(0)
    }
  })

  it('is brightest at the lamp from the side, and only fades from there', () => {
    let last = seen(SIDE, [2, 0.6, 0])
    expect(last).toBeGreaterThan(0.3 * peak)
    for (const x of [4, 6, 9, 14, 20]) {
      const now = seen(SIDE, [x, 0.6, 0])
      expect(now).toBeGreaterThan(0)
      expect(now).toBeLessThan(last)
      last = now
    }
  })

  it('keeps an oncoming car from greying the night around it (#673)', () => {
    for (const degrees of [0, 0.5, 1, 2]) expect(seen(ONCOMING, off(degrees))).toBeLessThan(0.4 * peak)
    for (const degrees of [10, 20, 30]) expect(seen(ONCOMING, off(degrees))).toBeLessThan(0.1 * peak)
  })

  it('is a finite amount of light, never less than none, from anywhere', () => {
    const at = [-300, -9, -0.6, 0, 0.6, 3, 25, 700]
    for (const x of at) for (const y of [-5, 1.05, 40]) for (const z of at) for (const ray of [[1, 0, 0], [-1, 0, 0], [0, -1, 0], [0, 0, 1], toward([0, 0, 0], [3, -1, 0.5])] as V[]) {
      for (const stop of [0, 0.1, 12, 1e7]) {
        const light = beamAlong(place([0, 1.05, -0.6], [x, y, z]), ...ray, stop)
        expect(Number.isFinite(light) && light >= 0, `${x} ${y} ${z} along ${ray} to ${stop}: ${light}`).toBe(true)
      }
    }
  })
})

describe('the frame\'s beams (#860)', () => {
  const lamp: FroxelLamp = { x: 300, y: 5, z: 40, dx: 1, dy: 0, dz: 0, reach: REACH, slope: 0.577, r: 1, g: 1, b: 1 }
  const eye = new THREE.Vector3(10, 8, -20)

  it('glows by the painted cones\' own rule, so mist shows a beam alike at every level', () => {
    expect([BEAM_GAIN, BEAM_DENSITY_SCALE, BEAM_DUST]).toEqual([CONE_GAIN, CONE_DENSITY_SCALE, CLEAR_AIR_CONE_DUST])
  })

  it('has none without air, without a strength or without a lamp', () => {
    const beams = new BeamSum()
    beams.update(eye, [lamp], 1, 1, 0.5)
    expect(beams.count.value).toBe(1)
    for (const [count, air, strength] of [[1, 0, 0.5], [1, 1, 0], [0, 1, 0.5]]) {
      beams.update(eye, [lamp], count, air, strength)
      expect(beams.count.value).toBe(0)
    }
  })

  it('leaves the lamp where the lamp is drawn, on a round world', () => {
    updateCurve(eye, 2048)
    const drop = curveOffset(lamp.x, lamp.y, lamp.z, { x: 0, y: 0, z: 0 })
    expect(drop.y).toBeLessThan(-10)
    const beams = new BeamSum()
    beams.update(eye, [lamp], 1, 1, 0.5)
    const at = beams['rows'][0], aim = beams['rows'][1]
    expect(at.x).toBeCloseTo(lamp.x + drop.x - eye.x, 6)
    expect(at.y).toBeCloseTo(lamp.y + drop.y - eye.y, 6)
    expect(at.z).toBeCloseTo(lamp.z + drop.z - eye.z, 6)
    // Level on the ground it drives on, so it points down as seen from here.
    expect(aim.y).toBeLessThan(-0.1)
  })

  it('builds a shader on both renderers', () => {
    const beams = new BeamSum(), material = new THREE.NodeMaterial(), mesh = new THREE.Mesh(new THREE.PlaneGeometry(), material)
    material.fragmentNode = vec4(beams.light(vec3(0, 0, 1), float(100)), 1)
    try {
      for (const [lang, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
        const { vertex, fragment } = buildStages(mesh, Builder)
        expect(fragment).toMatch(/inversesqrt/i)
        expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
      }
    } finally { mesh.geometry.dispose(); material.dispose() }
  })
})

describe('the beams in the picture (#860)', () => {
  function drawn(beamSum: number, slices = 48) {
    params.set('post.froxelFog', 1); params.set('post.froxelSun', 1); params.set('post.froxelSlices', slices); params.set('post.beamSum', beamSum)
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { getContext: () => null, _nodes: { nodeFrame: new THREE.NodeFrame() } })
    vi.spyOn(renderer, 'render').mockImplementation(() => {})
    const chain = new PostChain({ quality: { postTier: 'full' } }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => { chain['activeFroxelFog']?.updateBefore({ renderer }) })
    beginFroxelLamps(0, 0, 0)
    addFroxelLamp(5, 1, -9, 0, 0, -1, REACH, 0.577, 1, 1, 1)
    try {
      chain.render(renderer, new THREE.Scene(), new THREE.PerspectiveCamera())
      const graph = chain['built']!, fog = graph.froxelFog
      return { key: graph.key, cells: fog ? fog['u'].lampCount.value : 0, sum: fog?.['beams']?.count.value }
    } finally { chain.dispose() }
  }

  it('draws each beam once: in the cells, or summed', () => {
    const off = drawn(0), on = drawn(0.5)
    expect(off).toMatchObject({ cells: 1, sum: undefined })
    expect(on).toMatchObject({ cells: 0, sum: 1 })
    expect(on.key).not.toBe(off.key)
    // The strength is live: moving it builds nothing.
    expect(drawn(1).key).toBe(on.key)
  })

  it('shows a camera under water no beam that shines in the air above (#1336)', () => {
    cameraInWater.value = 1
    expect(drawn(0.5)).toMatchObject({ cells: 0, sum: 0 })
  })

  it('leaves no part of a painted cone on top of a summed beam', () => {
    params.set('post.froxelBeamKeep', 0.5)
    params.set('post.beamSum', 0)
    expect(froxelBeamKeep()).toBe(0.5)
    params.set('post.beamSum', 0.33)
    expect(froxelBeamKeep()).toBe(0)
  })

  it('changes nothing at a level without the volume, whose painted cones stay', () => {
    expect(drawn(1, 0).key).toBe(drawn(0, 0).key)
  })
})
