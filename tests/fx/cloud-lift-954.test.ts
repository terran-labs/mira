/**
 * The cloud on a peak (#954, weather.capCloud) is drawn by the march and cut into shadows, and rain falls out of it. What
 * must stay true: all of them give the land's lift the same weight. One that does not has a bare peak at some
 * graphics level, a shadow under no cloud, or snow out of clear air.
 *
 * A new way to draw the deck (the painted one, paintedDeck.ts) belongs in SITES: the number it is handed, not its source.
 */
import { afterEach, expect, it } from 'vitest'
import {
  DepthTexture, HemisphereLight, LightsNode, Matrix4, Mesh, MeshBasicNodeMaterial, PerspectiveCamera, PlaneGeometry, Scene, Vector3, WGSLNodeBuilder, WebGPURenderer,
} from 'three/webgpu'
import { texture, uniform } from 'three/tsl'
import { weatherCapCloud } from '../../shared/previewParams'
import { liftShare, liftScale, localCover, strataFor } from '../../src/fx/post/cloudLook'
import { cloudVolumeStrata } from '../../src/fx/post/cloudStrata'
import { postCloudWeather } from '../../src/fx/post/params'
import { cloudShadowUniforms, resetCloudShadow, updateCloudShadow } from '../../src/world/weather/cloudShadow'
import { weatherColumn } from '../../src/world/weather/weatherState'

interface Case { planetCover: number; look: number; cap: number; amount: number }
const CASES: Case[] = [0, 0.37, 0.55].flatMap(cap => [[0.15, 2, 1], [0.12, 1, 1], [0.07, 5, 0.4], [0.45, 3, 1], [0.7, 8, 0.4], [0.03, 2, 1]].map(([planetCover, look, amount]) => ({ planetCover, look, cap, amount })))
const coverOf = (c: Case) => Math.min(1, c.planetCover * strataFor(c.look, 1).cumulus)

/** The march's own shader, built, and every number it is handed a frame. */
function march(): (c: Case, frame: number) => number[] {
  const clouds = { coverage: 0.15, density: 0.16, atmosphere: 1, scale: 0.00017, elevation: 0.8, speed: 0.002, offset: { x: 0, y: 0 }, worldSize: 2048, look: 2 }
  const camera = { projInv: uniform(new Matrix4()), camWorld: uniform(new Matrix4()), camPos: uniform(new Vector3(0, 374, 0)) }
  const source = { sunDirection: new Vector3(0.4, 0.6, 0.7).normalize(), clouds }
  const material = new MeshBasicNodeMaterial()
  material.fragmentNode = (cloudVolumeStrata(texture(new DepthTexture(2, 2)), camera as never, source as never, { scale: 0.35, steps: 16, lightTaps: 2, look: 2, adaptive: true }) as unknown as { node: typeof material.fragmentNode }).node
  const mesh = new Mesh(new PlaneGeometry(2, 2), material), renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined }); Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  type Number_ = { isUniformNode?: boolean; value: unknown; updateType: string; update(frame: { renderId: number }): void }
  const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as { scene: Scene; camera: PerspectiveCamera; lightsNode: LightsNode; updateNodes: Number_[]; build(): void }
  builder.scene = new Scene(); builder.scene.add(mesh); builder.camera = new PerspectiveCamera(); builder.lightsNode = new LightsNode().setLights([new HemisphereLight()])
  builder.build()
  const numbers = builder.updateNodes.filter(n => n.isUniformNode && typeof n.value === 'number' && n.updateType === 'render')
  return (c, frame) => {
    clouds.coverage = c.planetCover; clouds.look = c.look
    return numbers.map(n => { n.update({ renderId: frame }); return n.value as number })
  }
}

/** The number each is handed for the land's lift. The march's has no name in a shader: it is the one that is right in every case. */
const SITES: Record<string, () => (c: Case, frame: number) => number[]> = {
  'the march': march,
  'its shadow': () => c => {
    updateCloudShadow({
      setting: 1, lightY: 1, light: { x: 0, y: 1, z: 0 }, cover: coverOf(c), planetCover: c.planetCover, atmosphere: 1, matchesClouds: true,
      base: 300, thickness: 160, worldSize: 2048, cells: 17, driftX: 0, driftZ: 0, speed: 0, weatherAmount: c.amount, weatherTexture: null,
    })
    return [(cloudShadowUniforms.shade.value as Vector3).z]
  },
}

afterEach(() => { for (const p of [weatherCapCloud, postCloudWeather]) p.value = p.def.default; resetCloudShadow() })

for (const [site, make] of Object.entries(SITES)) {
  it(`${site} takes the land's lift at the one scale, with a cap and without`, () => {
    const read = make()
    let right: number[] | null = null
    CASES.forEach((c, i) => {
      weatherCapCloud.value = c.cap; postCloudWeather.value = c.amount
      const want = liftScale(c.amount, c.planetCover, coverOf(c)), numbers = read(c, i + 1)
      right = (right ?? numbers.map((_, n) => n)).filter(n => Object.is(numbers[n], want))
      expect(right.length, `case ${JSON.stringify(c)}: nothing here is ${want}`).toBeGreaterThan(0)
    })
    expect(right).toHaveLength(1)
  })
}

it('is the scale rain and the CPU\'s own cover are worked out at', () => {
  for (const c of CASES) {
    weatherCapCloud.value = c.cap
    const cover = coverOf(c), want = liftScale(c.amount, c.planetCover, cover)
    const deck = { cover, planetCover: c.planetCover, liftShare: liftShare(c.planetCover, cover), local: c.cap > 0 ? 1 : 0, amount: c.amount, usualKind: 0.5, spread: 1, base: 300, thickness: 160 }
    // Where nothing is cut off at the most cover a place takes.
    const at = (lift: number) => weatherColumn({ coverage: 0, kind: 0.5, moisture: 0.5, lift }, deck).cover
    if (at(1) < 0.8) expect(at(1) - at(0)).toBeCloseTo(want, 12)
    expect(at(1)).toBeCloseTo(localCover(cover, c.planetCover, 0, 1, c.amount), 12)
  }
})
