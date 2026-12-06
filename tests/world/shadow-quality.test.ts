import { expect, it } from 'vitest'
import { DirectionalLight, PerspectiveCamera, Scene, Vector3, WebGLCoordinateSystem } from 'three/webgpu'
import type { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { shadowQuality } from '../../src/world/sky/skyParams'
import { shadowFloor } from '../../src/world/lowSunShadow'

it('raises only the shadow camera and restores the original caster when disabled', () => {
  const scene = new Scene()
  const environment = createEnvironment({ scene } as Game, { size: 0 } as Terrain)
  try {
    const sun = scene.children.find(o => o instanceof DirectionalLight)!
    const rig = (sun.shadow as typeof sun.shadow & { shadowNode: CSMShadowNode & {
      stabilizeSun: boolean
      enabled: { value: boolean }
      _init(builder: object): void
    } }).shadowNode
    rig._init({ camera: new PerspectiveCamera(), renderer: { coordinateSystem: WebGLCoordinateSystem } })
    rig.enabled.value = true
    for (const degrees of [1, 3, 5]) {
      const pitch = degrees * Math.PI / 180
      sun.position.set(Math.cos(pitch), Math.sin(pitch), 0)
      const direct = sun.position.clone()
      for (const enabled of [false, true, false]) {
        rig.stabilizeSun = enabled
        rig.updateBefore({} as Parameters<CSMShadowNode['updateBefore']>[0])
        expect(sun.position.toArray()).toEqual(direct.toArray())
        for (const cascade of rig.lights) {
          const direction = new Vector3().subVectors(cascade.position, cascade.target.position).normalize()
          expect(Math.asin(direction.y) * 180 / Math.PI).toBeCloseTo(enabled ? Math.max(degrees, shadowFloor.value) : degrees)
        }
      }
    }
  } finally {
    environment.dispose?.()
  }
})

it('suspends Low shadow draws and restores Medium on the same sun and cascades', () => {
  const scene = new Scene()
  const previous = shadowQuality.value
  params.set(shadowQuality.def.id, 1)
  const environment = createEnvironment({ scene } as Game, { size: 0 } as Terrain)
  try {
    const sun = scene.children.find(o => o instanceof DirectionalLight)!
    const readRig = () => (sun.shadow as typeof sun.shadow & { shadowNode?: object }).shadowNode
    const rig = readRig()
    expect(rig).toBeDefined()
    for (const quality of [0, 1]) {
      params.set(shadowQuality.def.id, quality)
      expect(scene.children.find(o => o instanceof DirectionalLight)).toBe(sun)
      expect(readRig()).toBe(rig)
      expect(sun.castShadow).toBe(true)
      expect(sun.shadow.autoUpdate).toBe(quality > 0)
    }
  } finally {
    environment.dispose?.()
    params.set(shadowQuality.def.id, previous)
  }
})
