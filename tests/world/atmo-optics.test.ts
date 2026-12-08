import { expect, it } from 'vitest'
import { GLSLNodeBuilder, Mesh, MeshBasicNodeMaterial, PerspectiveCamera, Scene, SphereGeometry, Vector3, WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu'
import { uniform } from 'three/tsl'
import {
  earthshine, earthshineNode, iceHalo, iceHaloNode, iceHaloWeight, lunarAureole, lunarAureoleNode,
  twilightOpticsWeight, twilightSky, twilightSkyNode,
} from '../../src/world/sky/atmoOptics'

type RGB = readonly [number, number, number]
const rad = Math.PI / 180
function direction(elevation: number, azimuth = 0): RGB {
  const e = elevation * rad, a = azimuth * rad
  return [Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)]
}
const grey: RGB = [0.3, 0.3, 0.3], black: RGB = [0, 0, 0]
const brightness = (v: RGB) => v[0] + v[1] + v[2]

it('attenuates orange and red through the twilight ozone path while retaining amber toward the low sun', () => {
  const sun = direction(-4), zenith = twilightSky(grey, direction(90), sun, 1)
  expect(zenith[2]).toBeGreaterThan(zenith[1])
  expect(zenith[1]).toBeGreaterThan(zenith[0])
  expect(zenith[2]).toBeLessThanOrEqual(grey[2])
  const amber: RGB = [0.6, 0.32, 0.10], horizon = twilightSky(amber, direction(2), sun, 1)
  expect(horizon[0] / amber[0]).toBeGreaterThan(zenith[0] / grey[0])
  expect(horizon[0]).toBeGreaterThan(horizon[1])
  expect(horizon[1]).toBeGreaterThan(horizon[2])
})

it('raises the rose arch above a darker antisolar wedge as the sun descends', () => {
  const crest = (sun: RGB) => {
    let peak = 0, angle = 0
    for (let e = 0; e < 30; e += 0.1) {
      const [r, , b] = twilightSky(black, direction(e, 180), sun, 1)
      if (r > b && r > peak) { peak = r; angle = e }
    }
    return angle
  }
  expect(crest(direction(-7))).toBeGreaterThan(crest(direction(-2)))
  const sun = direction(-5), top = crest(sun)
  const sample = (e: number) => twilightSky(black, direction(e, 180), sun, 1)
  const low = sample(2), pink = sample(top), shoulder = sample(top + 7)
  expect(low[2]).toBeGreaterThan(low[0])
  expect(brightness(low)).toBeLessThan(brightness(pink))
  expect(pink[0]).toBeGreaterThan(pink[2])
  expect(shoulder[0]).toBeGreaterThan(shoulder[2])
  expect(shoulder[0]).toBeLessThan(pink[0])
  expect(sample(55)).toEqual(black)
  expect(twilightSky(black, direction(top), sun, 1)).toEqual(black)
  const wedge = twilightSky(grey, direction(2, 180), sun, 1)
  expect(wedge[0]).toBeLessThan(wedge[2])
  expect(brightness(wedge)).toBeLessThan(brightness(twilightSky(grey, direction(2), sun, 1)))
})

it('places a dispersed ring at 22 degrees and two brighter spots at the solar elevation', () => {
  const elevation = 6, sun = direction(elevation)
  const ring = (angle: number) => iceHalo(direction(elevation + angle), sun, 1)
  expect(ring(18)).toEqual(black)
  expect(ring(26)).toEqual(black)
  expect(ring(21.55)[0]).toBeGreaterThan(ring(21.55)[2])
  expect(ring(22.5)[2]).toBeGreaterThan(ring(22.5)[0])
  const y = sun[1], azimuth = Math.acos((Math.cos(22 * rad) - y * y) / (1 - y * y)) / rad
  const left = iceHalo(direction(elevation, -azimuth), sun, 1), right = iceHalo(direction(elevation, azimuth), sun, 1)
  expect(left).toEqual(right)
  expect(brightness(left)).toBeGreaterThan(brightness(ring(22)))
})

it('keeps the lunar aureole continuous through the limb and couples the glow and earthshine to opposite phases', () => {
  const moon = direction(40), radius = Math.sin(rad)
  const glow = (degrees: number, phase: number) => brightness(lunarAureole(direction(40 + degrees), moon, radius, phase, 1))
  expect(glow(1, 1)).toBeGreaterThan(glow(3, 1))
  expect(glow(3, 1)).toBeGreaterThan(glow(3, 0.15))
  expect(glow(1, 0)).toBe(0)
  expect(glow(20, 1)).toBe(0)
  expect(glow(1.000001, 1)).toBeCloseTo(glow(0.999999, 1), 5)
  const facing = direction(-40, 180), limb = direction(50, 180)
  const crescent = earthshine(facing, moon, 0.1, 1, 0)
  expect(crescent[2]).toBeGreaterThan(crescent[0])
  expect(brightness(crescent)).toBeGreaterThan(brightness(earthshine(limb, moon, 0.1, 1, 0)))
  expect(brightness(crescent)).toBeGreaterThan(brightness(earthshine(facing, moon, 1, 1, 0)))
  expect(earthshine(facing, moon, 0.1, 1, 1)).toEqual([0.03, 0.03, 0.03])
})

it('is finite on the poles and at the horizon, with exact off/vacuum identities and inactive solar windows at midday', () => {
  for (const e of [-90, -6, 0, 7, 90]) {
    const sun = direction(e)
    for (const ray of [sun, direction(-e, 180), direction(0), direction(90)]) {
      expect(twilightSky(grey, ray, sun, 0)).toEqual(grey)
      expect(iceHalo(ray, sun, 0)).toEqual(black)
      expect(lunarAureole(ray, sun, 0, 1, 0)).toEqual(black)
      expect(earthshine(ray, sun, 0, 0, 0)).toEqual([0.03, 0.03, 0.03])
      expect([...twilightSky(grey, ray, sun, 1), ...iceHalo(ray, sun, 1), ...lunarAureole(ray, sun, 0, 1, 1)].every(Number.isFinite)).toBe(true)
    }
  }
  for (const y of [-1, 1]) { expect(twilightOpticsWeight(y)).toBe(0); expect(iceHaloWeight(y)).toBe(0) }
  const boundary = (e: number) => twilightSky(grey, direction(e, 180), direction(-3), 1)
  const a = boundary(-0.000001), b = boundary(0.000001)
  for (const i of [0, 1, 2]) expect(a[i]).toBeCloseTo(b[i], 5)
})

it.each([['WGSL', WGSLNodeBuilder], ['GLSL', GLSLNodeBuilder]] as const)(
  'generates the %s optics material without texture or derivative instructions', (_, Builder) => {
    const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    renderer.hasFeature = () => false
    const geometry = new SphereGeometry(), material = new MeshBasicNodeMaterial()
    try {
      const ray = uniform(new Vector3(0, 1, 0)), sun = uniform(new Vector3(1, 0, 0)), strength = uniform(1)
      material.colorNode = twilightSkyNode(uniform(new Vector3(1, 1, 1)), ray, sun, strength)
        .add(iceHaloNode(ray, sun, strength)).add(lunarAureoleNode(ray, sun, uniform(0.01), uniform(0.5), strength))
        .add(earthshineNode(ray, sun, uniform(0.5), strength, uniform(0)))
      const builder = new Builder(new Mesh(geometry, material), renderer) as unknown as {
        camera: PerspectiveCamera; scene: Scene; build(): void; fragmentShader: string
      }
      builder.camera = new PerspectiveCamera(); builder.scene = new Scene()
      builder.build()
      expect(builder.fragmentShader).not.toMatch(/\b(?:texture\w*|texelFetch|dpdx|dpdy|dFdx|dFdy)\s*\(/)
      expect(builder.fragmentShader).toMatch(/\bexp\s*\(/)
      expect(builder.fragmentShader).toMatch(/\bif\s*\(/)
    } finally { geometry.dispose(); material.dispose() }
  },
)
