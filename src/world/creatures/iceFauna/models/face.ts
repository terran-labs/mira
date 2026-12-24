import type * as THREE from 'three/webgpu'
import { MathUtils } from 'three/webgpu'
import type { IceHeadPose } from './types'

export const unit = (value: number) => MathUtils.clamp(value, 0, 1)
export const signed = (value: number) => MathUtils.clamp(value, -1, 1)

// The look channels are in the observer's convention. Our animals face +X.
// The eye pivot is on the line through both pupils, so a blink stays centred.
export function look(head: THREE.Group, eyes: THREE.Group, p: IceHeadPose, limit: number, lift = 0) {
  head.rotation.set(MathUtils.clamp(p.headRoll, -.45, .45),
    -MathUtils.clamp(p.headYaw, -limit, limit), lift - MathUtils.clamp(p.headPitch, -limit, limit), 'ZYX')
  eyes.scale.y = 1 - .96 * unit(p.blink)
}
