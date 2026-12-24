/**
 * The light a far-away player sees where a visiting craft is (#1006).
 *
 * The owner, 24 December 2026, asked what players far across the world should see of a craft
 * visiting somebody else: "A distant light on the same path". The hull fades out a few hundred
 * metres from each viewer (motion/visitFlight.ts `visitPresence`); this light fades in over the
 * same metres, so a far player sees a small steady light in the sky moving exactly as the craft
 * moves, and driving toward it turns the light into the craft with no pop.
 *
 * One sprite and one material, built with the kept craft and drawn under the entry cover, so
 * nothing is built when a craft arrives. It keeps the same size on screen at any distance and
 * sits where the planet's curve draws that point, so the horizon hides it as it would the hull.
 */
import * as THREE from 'three/webgpu'
import { clamp, dot, exp, float, pow, uniform, uv } from 'three/tsl'
import { defineParam, params } from '../../../shared/params'
import { curveOffset } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'

const group = 'UFO visits'
/** How bright the far light is. 0 turns it off on this screen. */
export const ufoFarLight = defineParam<number>({ id: 'ufo.farLight', label: 'Distant craft light', group, scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })
/** Its size on screen, as a thousandth of its distance. */
export const ufoFarLightSize = defineParam<number>({ id: 'ufo.farLightSize', label: 'Distant craft light size', group, scope: 'client', default: 22, min: 4, max: 80, step: 1 })

export interface VisitBeacon {
  readonly object: THREE.Object3D
  /** Show the light at a flat world point at `level` 0..1, as seen from `eye`. */
  show(x: number, y: number, z: number, level: number, eye: THREE.Vector3): void
  dispose(): void
}

export function createVisitBeacon(scene: THREE.Object3D): VisitBeacon {
  const level = uniform(0)
  const material = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  // A hot pinpoint and a soft halo that is nothing before the quad's edge, as the craft's own lights.
  const q = uv().mul(2).sub(1)
  const r2 = dot(q, q)
  const core = exp(r2.mul(-60))
  const soft = pow(clamp(float(1).sub(r2), 0, 1), float(3)).mul(0.22)
  material.colorNode = uniform(new THREE.Color(0.82, 0.93, 1)).mul(core.mul(1.6).add(soft)).mul(level)
  material.fog = false
  material.name = 'ufo-far-light'
  const sprite = new THREE.Sprite(material)
  sprite.name = 'ufo-far-light'
  sprite.visible = false
  sprite.frustumCulled = false
  registerAcrossWater(sprite, 'above')
  scene.add(sprite)
  const bend = new THREE.Vector3()
  const stop = params.onChange(id => { if (id === ufoFarLight.def.id && !ufoFarLight.value) sprite.visible = false })

  return {
    object: sprite,
    show(x, y, z, amount, eye) {
      const shown = Number.isFinite(x + y + z + amount) ? Math.max(0, Math.min(1, amount)) * ufoFarLight.value : 0
      if (!(shown > 0.002)) { sprite.visible = false; return }
      curveOffset(x, y, z, bend)
      sprite.position.set(x + bend.x, y + bend.y, z + bend.z)
      const size = Math.max(2, sprite.position.distanceTo(eye) * ufoFarLightSize.value / 1000)
      sprite.scale.set(size, size, 1)
      level.value = shown
      sprite.visible = true
    },
    dispose() {
      stop()
      unregisterAcrossWater(sprite)
      sprite.removeFromParent()
      material.dispose()
    },
  }
}
