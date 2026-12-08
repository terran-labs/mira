import { expect, it } from 'vitest'
import { GLSLNodeBuilder, Mesh, MeshBasicNodeMaterial, PerspectiveCamera, Scene, SphereGeometry, Vector3, WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu'
import { uniform } from 'three/tsl'
import { galacticBandRGB, galacticBandSample, galacticSkyNode, heroPeak, heroProfile, sampleHero } from '../../src/world/sky/galacticSky'

it('keeps the expensive dust and fine stars in a continuous tilted band', () => {
  const n = 4096
  let inside = 0, deepestRift = 0
  for (let i = 0; i < n; i++) {
    const y = 2 * (i + .5) / n - 1, t = i * Math.PI * (3 - Math.sqrt(5)), r = Math.sqrt(1 - y * y)
    const band = galacticBandSample([r * Math.cos(t), y, r * Math.sin(t)])
    if (!band.envelope) { expect(band.bandMask).toBe(0); continue }
    inside++
    const clear = band.envelope * (.3 + band.cloud)
    expect(band.bandMask).toBeLessThanOrEqual(clear)
    deepestRift = Math.max(deepestRift, 1 - band.bandMask / clear)
  }
  expect(inside / n).toBeLessThan(.4)
  expect(deepestRift).toBeGreaterThan(.5)
  const a = galacticBandSample([-1, 0, -.00001]), b = galacticBandSample([-1, 0, .00001])
  expect(a.bandMask).toBeCloseTo(b.bandMask, 2)
  expect(galacticBandSample([1, 0, 0]).bulge).toBeGreaterThan(a.bulge)
})

it('fades the band continuously through every slider step, including its broad halo', () => {
  const peak = galacticBandRGB([1, 0, 0], 0, 1)
  const groundLuma = peak[0] * .2126 + peak[1] * .7152 + peak[2] * .0722
  expect(groundLuma).toBeGreaterThan(.04)
  expect(groundLuma).toBeLessThan(.10)
  for (const direction of [[1, 0, 0], [0, 1, 0]] as const) {
    const base = galacticBandRGB(direction, 1, 1)
    expect(Math.min(...base)).toBeGreaterThan(0)
    for (let step = 0; step <= 40; step++) {
      const rgb = galacticBandRGB(direction, 1, step / 20)
      rgb.forEach((channel, i) => expect(channel).toBeCloseTo(base[i] * step / 20))
    }
  }
})

it('retains a subtle ground population and bright orbital heroes before the display tone curve', () => {
  let bright = 0
  for (let i = 0; i < 1000; i++) {
    const m = (i + .5) / 1000
    const ground = heroPeak(m, 0, 2.2), orbit = heroPeak(m, 1, 2.2)
    if (m < .9) expect(ground).toBeLessThan(1)
    expect(ground).toBeLessThan(3)
    expect(orbit).toBeGreaterThan(ground)
    expect(orbit).toBeLessThanOrEqual(4.5)
    if (orbit >= 3.2) bright++
  }
  expect(bright).toBeGreaterThan(20)
  expect(bright).toBeLessThan(80)
  let brightest = 0
  for (let i = 0; i < 16384; i++) {
    const y = 2 * (i + .5) / 16384 - 1, t = i * 2.39996323, r = Math.sqrt(1 - y*y)
    const dir = [r*Math.cos(t), y, r*Math.sin(t)] as const
    const exposed = sampleHero(dir, .24, .001, 1.8, 1, 2.2, 1, 1)
    brightest = Math.max(brightest, exposed)
    if (exposed) {
      expect(sampleHero(dir, .24, .001, 1.8, 1, 2.2, 1, .25) * .25).toBeCloseTo(exposed)
      expect(sampleHero(dir, .24, .001, 1.8, 1, 2.2, 0, 1)).toBe(0)
    }
  }
  expect(brightest).toBeGreaterThan(1)
})

it('resolves a bright ground-night core below the orbital shoulder threshold', () => {
  // Desert night at the 22 m camera, a 58 degree vertical field in 675 rendered pixels.
  // The planetary ray march gives a neutral source 0.857 transmission at 28 degrees.
  const clarity = .17, radius = .24 - .12 * (1 - clarity)
  const angle = 2 * Math.tan(29 * Math.PI / 180) / 675
  const peak = heroPeak(1, clarity, 2.2)
  const attenuated = peak * heroProfile(0, radius, angle, 1.8, peak, clarity, 1) * .857
  expect(attenuated).toBeGreaterThan(2.3)
  expect(attenuated).toBeLessThan(2.6)
})

it('gives only the brightest cores a smooth shoulder bounded inside their own cell', () => {
  const profile = (d: number, peak: number, pixel = .001) => heroProfile(d, .24, pixel, 1.8, peak, 1, 1)
  expect(heroProfile(.30, .12, .001, 1.8, 5, 0, 1)).toBe(0)
  expect(profile(.30, 2)).toBe(0)
  expect(profile(.30, 4.2)).toBeGreaterThan(0)
  let prior = profile(0, 4.2)
  for (let d = .01; d <= .45; d += .01) {
    const value = profile(d, 4.2)
    expect(value).toBeLessThanOrEqual(prior)
    prior = value
  }
  expect(prior).toBe(0)
  expect(profile(0, 4.2, .003)).toBeLessThan(profile(0, 4.2))
})

it.each([['WGSL', WGSLNodeBuilder], ['GLSL', GLSLNodeBuilder]] as const)(
  'generates the %s galactic material without sampling textures or taking divergent derivatives', (_, Builder) => {
    const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    renderer.hasFeature = () => false
    const material = new MeshBasicNodeMaterial(), geometry = new SphereGeometry()
    try {
      material.colorNode = galacticSkyNode({
        skyDir: uniform(new Vector3(0, 1, 0)), pixelAngle: uniform(.001), starSize: uniform(1.8),
        radius: uniform(.24), twinkle: uniform(0), clarity: uniform(1), gain: uniform(1),
        orbitalStars: uniform(1), milkyWay: uniform(1), boost: uniform(2.2), exposure: uniform(.3),
      })
      const builder = new Builder(new Mesh(geometry, material), renderer) as unknown as {
        camera: PerspectiveCamera; scene: Scene; build(): void; fragmentShader: string
      }
      builder.camera = new PerspectiveCamera()
      builder.scene = new Scene()
      builder.build()
      expect(builder.fragmentShader).not.toMatch(/\b(?:texture\w*|texelFetch|dpdx|dpdy|dFdx|dFdy)\s*\(/)
      expect(builder.fragmentShader).not.toMatch(/\buniform\s+(?:\w+\s+)?[iu]?sampler\w+\s+\w+|:\s*(?:texture_\w+|sampler)\b/)
      expect(builder.fragmentShader).toMatch(/\bfract\s*\(/)
      expect(builder.fragmentShader).toMatch(/\bif\s*\(/)
    } finally { material.dispose(); geometry.dispose() }
  },
)
