/** Amber light rising around a carried vehicle, computed from cylinder coordinates. */
import * as THREE from 'three/webgpu'
import { color, float, max, positionWorld, smoothstep, uniform, uv } from 'three/tsl'
import type { Game } from '../../core/Game'
import { graphicsLevel, levelNumber } from '../../core/quality'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'
import { warmGear } from '../warm'

type N = any
export interface LiftFieldOptions { radius: number; height: number; seed: number }
export const liftFieldOptions: LiftFieldOptions = { radius: 3.2, height: 3.8, seed: 17 }

function liftFieldMaterial(clock: N, breath: N, detail: N, seed: number, half: 'near' | 'far'): THREE.MeshBasicNodeMaterial {
  const m = new THREE.MeshBasicNodeMaterial({
    name: half === 'far' ? 'gear yoink lift field beyond water' : 'gear yoink lift field',
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
  })
  const p: N = uv(), y = p.y
  const edges = smoothstep(0, 0.12, y).mul(float(1).sub(smoothstep(0.8, 1, y)))
  // Three soft bands rise toward the lifted vehicle. The level-zero field uses only these.
  const phase = y.mul(3).sub(clock.mul(0.65)).fract()
  const phaseDist = phase.sub(0.5).abs()
  const bandBase = max(float(0), float(1).sub(phaseDist.mul(10)))
  const band = bandBase.mul(bandBase)
  // Glints spiral up the field. A fixed seed offsets the pattern without a bitmap or noise table.
  const x = p.x.mul(18).add(y.mul(5)).add(seed).fract().sub(0.5).abs()
  const dotX = max(float(0), float(1).sub(x.mul(10)))
  const dotY = max(float(0), float(1).sub(phaseDist.mul(7)))
  const dots = dotX.mul(dotX).mul(dotX).mul(dotY.mul(dotY).mul(dotY))
  const shape = band.mul(0.25).add(dots.mul(detail).mul(1.6)).mul(edges).mul(breath)
  const tint: N = color(new THREE.Color(2.5, 1.25, 0.16))
  const w: N = waterHalfWeight(positionWorld, half)
  m.colorNode = tint.mul(shape).mul(hotExposureNode()).mul(w)
  m.opacityNode = shape.mul(0.3).clamp(0, 0.6).mul(w)
  m.blending = THREE.CustomBlending
  m.blendSrc = THREE.OneFactor
  m.blendDst = THREE.OneMinusSrcAlphaFactor
  m.blendSrcAlpha = THREE.OneFactor
  m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
  return m
}

export class LiftFieldLook {
  readonly geometry = new THREE.CylinderGeometry(1, 1, 1, 24, 1, true)
  readonly material: THREE.MeshBasicNodeMaterial
  readonly beyondMaterial: THREE.MeshBasicNodeMaterial
  private readonly clock: N = uniform(0)
  private readonly breath: N = uniform(0.92)
  private readonly detail: N = uniform(1)
  private readonly unwarm: () => void

  constructor(game: Game, readonly options = liftFieldOptions) {
    this.material = liftFieldMaterial(this.clock, this.breath, this.detail, options.seed, 'near')
    this.beyondMaterial = liftFieldMaterial(this.clock, this.breath, this.detail, options.seed, 'far')
    this.unwarm = warmGear(game, [[this.geometry, this.material], [this.geometry, this.beyondMaterial]])
  }

  create(): THREE.Mesh {
    const mesh = new THREE.Mesh(this.geometry, this.material)
    mesh.scale.set(this.options.radius, this.options.height, this.options.radius)
    mesh.visible = false
    const beyond = new THREE.Mesh(this.geometry, this.beyondMaterial)
    mesh.userData.detachWaterHalf = attachWaterHalf(mesh, beyond, 0)
    return mesh
  }

  update(time: number): void {
    this.clock.value = time
    this.breath.value = Math.sin(time * 2) * 0.08 + 0.92
    this.detail.value = levelNumber(graphicsLevel.value) === 0 ? 0 : 1
  }

  dispose(): void { this.unwarm(); this.geometry.dispose(); this.material.dispose(); this.beyondMaterial.dispose() }
}
