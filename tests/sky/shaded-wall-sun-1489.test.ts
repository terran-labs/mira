/**
 * #1489: cracks on a wall turned away from the sun shone as rows of bright points, because the light asked only the
 * relief's tilted normal. The ground names its own smooth normal, and the sun is gone where that turns away.
 */
import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { vec3 } from 'three/tsl'
import { SUN_WALL_DARK, SUN_WALL_LIT, TerminatorSunLight, setSunWall } from '../../src/world/sky/terminatorNodes'
import { createTerrainMaterial } from '../../src/world/terrain/material'

const share = (degrees: number) => T.MathUtils.smoothstep(Math.sin(degrees * Math.PI / 180), SUN_WALL_DARK, SUN_WALL_LIT)

it('takes the sun off a wall turned away from it and leaves level ground its evening sun', () => {
  for (const past of [-6, -20, -90]) expect(share(past), `${past} degrees`).toBe(0)
  for (const over of [2, 5, 45, 90]) expect(share(over), `${over} degrees`).toBe(1)
})

it('names the ground\'s own smooth normal, not the relief\'s', () => {
  const material = createTerrainMaterial() as unknown as { __miraSunWall?: { normal: unknown }; headlightBaseNormal: unknown; normalNode: unknown }
  expect(material.__miraSunWall?.normal).toBe(material.headlightBaseNormal)
  expect(material.__miraSunWall?.normal).not.toBe(material.normalNode)
})

it('asks that normal in the shader of a surface that names one, and in no other', () => {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const fragment = (named: boolean) => {
    const material = new T.MeshStandardNodeMaterial(), sun = new TerminatorSunLight(0xffffff, 1), scene = new T.Scene()
    if (named) setSunWall(material, { normal: vec3(0.125, 0.25, 0.9375), keeps: null })
    const mesh = new T.Mesh(new T.PlaneGeometry(), material); scene.add(sun, mesh)
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; fragmentShader: string }
    b.scene = scene; b.camera = new T.PerspectiveCamera(); b.lightsNode = new T.LightsNode().setLights([sun])
    b.build()
    return b.fragmentShader
  }
  expect(fragment(true)).toMatch(/0\.125, 0\.25, 0\.9375/)
  expect(fragment(false)).not.toMatch(/0\.125, 0\.25, 0\.9375/)
})
