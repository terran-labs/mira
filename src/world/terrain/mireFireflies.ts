/** The Mire's sparse reed-bed flies reuse the cover batch. Only lit insects need
 * terrain and wave samples, taken at their final position after flight and scare. */
import { softenParticle } from '../../fx/softDepth'
import * as THREE from 'three/webgpu'
import { attribute, smoothstep, uv, varying, vec2, vec3, vec4 } from 'three/tsl'
import { vertexStageOnly } from '../../vehicles/effects/vertexStage'
import { applyCurve } from '../curve'
import { FIREFLY_NEAR_FADE_START, FIREFLY_NEAR_FADE_END, fireflies } from './fireflies'

const { smoothstep: smooth, clamp } = THREE.MathUtils
type HeightAt = (x: number, z: number) => number

export function mireBlink(seconds: number, turn: number): number {
  const beat = seconds * fireflies.rate.value * (0.78 + 0.44 * ((turn * 7.13) % 1)) + turn * 3.71
  const phase = beat - Math.floor(beat)
  return smooth(phase, 0, 0.06) * (1 - smooth(phase, 0.06, 0.28))
}

/** Full quad width. The core spans a fifth, with a faint halo around it. */
export function mireFlyWidth(distance: number, scale: number): number {
  return Math.min(distance * 0.011, 0.052 + 0.033 * scale + distance * 0.003)
}

export function aboveLiquid(eye: THREE.Vector3, surface: HeightAt): boolean {
  return eye.y > surface(eye.x, eye.z)
}

/** Reuse aGround (unused plant normals) for xyz and illuminated width. */
export function flyReeds(
  batch: { originArr: Float32Array; paramArr: Float32Array; groundArr: Float32Array; drawn: number },
  eye: THREE.Vector3, clock: number, reach: number, height: HeightAt, surface: HeightAt,
): void {
  const { originArr: root, paramArr: param, groundArr: flight } = batch
  for (let i = 0; i < batch.drawn; i++) {
    const j = i * 4, k = i * 3, turn = param[j]
    flight[j + 3] = 0
    if ((turn * 5.39) % 1 > fireflies.out.value) continue
    const pulse = mireBlink(clock, turn)
    if (pulse <= 0) continue
    const t = clock * (0.75 + (turn * 1.37) % 1)
    // Short dashes between hovering pauses, with independent wing-height bob.
    const dart = Math.tanh(3 * Math.sin(t * 1.7 + turn))
    const span = Math.min(1.2, fireflies.wander.value * 0.38)
    let x = root[k] + span * (0.52 * Math.sin(t + turn) + 0.48 * dart)
    let z = root[k + 2] + span * (0.58 * Math.cos(t * 0.73) + 0.42 * Math.sin(2.7 * t + dart))
    for (const { value: v } of fireflies.scare) {
      if (v.w <= 0) continue
      const dx = x - v.x, dz = z - v.y
      const push = v.w * (1 - smooth(dx * dx + dz * dz, 0, v.z * v.z)) * 0.25
      x += dx * push
      z += dz * push
    }
    const ground = height(x, z), water = surface(x, z)
    if (!Number.isFinite(ground) || !(ground >= water)) continue
    const y = ground + clamp(param[j + 3] * fireflies.height.value + 0.19 * Math.sin(t * 3.1 + turn), 0.31, 2.99)
    const d = Math.hypot(x - eye.x, y - eye.y, z - eye.z)
    const fade = smooth(d, FIREFLY_NEAR_FADE_START, FIREFLY_NEAR_FADE_END) * (1 - smooth(d, reach * 0.65, reach))
    flight[j] = x
    flight[j + 1] = y
    flight[j + 2] = z
    flight[j + 3] = mireFlyWidth(d, param[j + 1]) * Math.sqrt(pulse * fade)
  }
}

export function mireFlyMaterial(): THREE.SpriteNodeMaterial {
  const material = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  const flight = attribute<'vec4'>('aGround', 'vec4')
  const tint = attribute<'vec3'>('aPlantTint', 'vec3')
  material.positionNode = vertexStageOnly(flight.xyz, vec3(0))
  material.scaleNode = vertexStageOnly(vec2(flight.w), vec2(0))
  const light = varying(vec4(tint, fireflies.night.mul(fireflies.glow).mul(fireflies.brightness)))
  const p = uv().mul(2).sub(1)
  const r2 = p.dot(p)
  material.colorNode = light.xyz.mul(3.2)
  material.opacityNode = smoothstep(0, 0.055, r2).oneMinus().add(r2.oneMinus().clamp().pow(4).mul(0.09)).mul(light.w)
  softenParticle(material, .08)
  material.name = 'fireflies'
  applyCurve(material)
  return material
}
