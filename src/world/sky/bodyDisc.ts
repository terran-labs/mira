/**
 * One body of a world's sky (`surfaceSky`) as the sky's shader takes it (AlienSkyMesh.ts): where its disc
 * stands and how large, which way its sun is and how much of it is lit, and its colour with its kind in `w`.
 * The sky over the player and the sky behind a world arch's opening (#993) both fill their slots here, so a
 * planet seen through the ring is the one that stands there on the other side.
 */
import type { Vector3, Vector4 } from 'three/webgpu'
import type { surfaceSky } from './ephemeris'

export type SkyBody = ReturnType<typeof surfaceSky>[number]
export interface BodyDisc { disk: { value: Vector4 }; light: { value: Vector3 }; phase: { value: number }; color: { value: Vector4 } }

const INV_255 = 1 / 255

export function setBodyDisc(slot: BodyDisc, body: SkyBody): void {
  const bd = body.direction, bl = body.light
  slot.disk.value.set(bd[0], bd[1], bd[2], Math.sin(body.radius))
  slot.light.value.set(bl[0], bl[1], bl[2])
  slot.phase.value = body.phase
  slot.color.value.set((body.color >> 16 & 255) * INV_255, (body.color >> 8 & 255) * INV_255, (body.color & 255) * INV_255, body.kind === 'neighbour' ? 2 : Number(body.parent))
}
