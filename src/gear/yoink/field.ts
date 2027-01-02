/** Amber light rising around a carried vehicle, computed from cylinder coordinates. */
import { softenParticle } from '../../fx/softDepth'
import * as THREE from 'three/webgpu'
import { Fn, If, color, float, max, positionWorld, uniform, uv } from 'three/tsl'
import type { Game } from '../../core/Game'
import { retire } from '../../core/retire'
import { graphicsLevel, levelNumber } from '../../core/quality'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'
import { warmGear } from '../warm'

type N = any
export interface LiftFieldOptions { radius: number; height: number; seed: number }
export const liftFieldOptions: LiftFieldOptions = { radius: 3.2, height: 3.8, seed: 17 }

function liftFieldMaterial(clock: N, breath: N, detail: N, seed: number, half: 'near' | 'far' | 'auto'): THREE.MeshBasicNodeMaterial {
  const m = new THREE.MeshBasicNodeMaterial({
    name: half === 'far' ? 'gear yoink lift field beyond water' : 'gear yoink lift field',
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
  })
  const p: N = uv()
  const vTint: N = color(new THREE.Color(2.5, 1.25, 0.16)).mul(hotExposureNode()).toVarying('vLiftTint')
  // Check narrow band (phaseDist < 1/7, ~28.6% of cylinder) BEFORE 10-wave-sine waterHalfWeight,
  // and branch non-overlapping end fades (y < 0.12 vs y > 0.8) so the middle 68% skips both Hermites.
  const shapeW = Fn(() => {
    const out = float(0).toVar()
    const y = p.y
    const phase = y.mul(3).sub(clock.mul(0.65)).fract()
    const phaseDist = phase.sub(0.5).abs().toVar()
    // Both band (phaseDist < 0.1) and glints (phaseDist < 1/7) vanish outside 1/7: skip waterHalfWeight and edge smoothsteps too.
    If(phaseDist.lessThan(1 / 7), () => {
      const hw = waterHalfWeight(positionWorld, half).toVar()
      If(hw.greaterThan(0.001), () => {
        const bandBase = max(float(0), float(1).sub(phaseDist.mul(10))).toVar()
        const accum = bandBase.mul(bandBase).mul(0.25).toVar()
        If(detail.greaterThan(0.5), () => {
          const x = p.x.mul(18).add(y.mul(5)).add(seed).fract().sub(0.5).abs()
          const dotX = max(float(0), float(1).sub(x.mul(10))).toVar()
          const dotY = float(1).sub(phaseDist.mul(7)).toVar()
          accum.addAssign(dotX.mul(dotX).mul(dotX).mul(dotY.mul(dotY).mul(dotY)).mul(1.6))
        })
        const edges = float(1).toVar()
        If(y.lessThan(0.12), () => {
          const e0 = y.mul(1 / 0.12).clamp(0, 1).toVar()
          edges.assign(e0.mul(e0).mul(float(3).sub(e0.mul(2))))
        }).ElseIf(y.greaterThan(0.8), () => {
          const e1 = y.sub(0.8).mul(5).clamp(0, 1).toVar()
          edges.assign(float(1).sub(e1.mul(e1).mul(float(3).sub(e1.mul(2)))))
        })
        out.assign(accum.mul(edges).mul(breath).mul(hw))
      })
    })
    return out
  })().toVar()
  m.colorNode = vTint.mul(shapeW)
  m.opacityNode = shapeW.mul(0.3).clamp(0, 0.6)
  m.blending = THREE.CustomBlending
  m.blendSrc = THREE.OneFactor
  m.blendDst = THREE.OneMinusSrcAlphaFactor
  m.blendSrcAlpha = THREE.OneFactor
  m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
  softenParticle(m, .18)
  return m
}

export class LiftFieldLook {
  readonly geometry = new THREE.CylinderGeometry(1, 1, 1, 24, 1, true)
  readonly material: THREE.MeshBasicNodeMaterial
  readonly beyondMaterial: THREE.MeshBasicNodeMaterial
  private readonly clock: N = uniform(0)
  private readonly breath: N = uniform(0.92)
  private readonly detail: N = uniform(1)
  private lastDetail = 1
  private readonly unwarm: () => void

  constructor(game: Game, readonly options = liftFieldOptions) {
    this.material = liftFieldMaterial(this.clock, this.breath, this.detail, options.seed, 'auto')
    this.beyondMaterial = this.material
    this.unwarm = warmGear(game, [[this.geometry, this.material]])
  }

  create(): THREE.Mesh {
    const mesh = new THREE.Mesh(this.geometry, this.material)
    mesh.scale.set(this.options.radius, this.options.height, this.options.radius)
    mesh.visible = false
    const beyond = new THREE.Mesh(this.geometry, this.beyondMaterial)
    mesh.userData.beyondMesh = beyond
    mesh.userData.detachWaterHalf = attachWaterHalf(mesh, beyond, 0)
    return mesh
  }

  releaseField(mesh: THREE.Mesh): void {
    ;(mesh.userData.detachWaterHalf as (() => void) | undefined)?.()
    mesh.removeFromParent()
    const beyond = mesh.userData.beyondMesh as THREE.Mesh | undefined
    retire(mesh, beyond)
  }

  update(time: number): void {
    this.clock.value = time
    this.breath.value = Math.sin(time * 2) * 0.08 + 0.92
    const nextDetail = levelNumber(graphicsLevel.value) === 0 ? 0 : 1
    if (nextDetail !== this.lastDetail) {
      this.lastDetail = nextDetail
      this.detail.value = nextDetail
    }
  }

  dispose(): void { this.unwarm(); this.geometry.dispose(); this.material.dispose(); this.beyondMaterial.dispose() }
}
