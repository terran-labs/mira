import * as THREE from 'three/webgpu'
import { RAPIER } from '../../core/physics'
import { sampleMushroomBend } from './mushroomBend'

export interface MushroomContact {
  height: number; stem: number; cap: number; scale: number; neckHeight: number
}

const YOUNG_SCALE = .9, MATURE_SCALE = 1.2
export const smallMushroom = (m: MushroomContact) => m.scale <= YOUNG_SCALE
export function mushroomResistance(m: MushroomContact, matureResistance: number) {
  const growth = THREE.MathUtils.clamp((m.scale - YOUNG_SCALE) / (MATURE_SCALE - YOUNG_SCALE), 0, 1)
  return 1 + (matureResistance - 1) * growth
}

const centre = new THREE.Vector3(), axis = new THREE.Vector3(), turn = new THREE.Quaternion()
const sample = { offset: 0, height: 0, angle: 0 }

/** Two short chords follow the curved stem; the rounded crown rides its tip.
 * A young fruiting body yields around the buggy. Its connected soft contacts supply
 * the rebound and its buried, solid foot has no underside for the chassis to hook. */
export function mushroomColliders(m: MushroomContact): RAPIER.ColliderDesc[] {
  const soft = smallMushroom(m), half = m.neckHeight / 4
  const stem = () => RAPIER.ColliderDesc.capsule(Math.max(0, half - m.stem), Math.min(half, m.stem)).setSensor(soft)
  const capHalf = (m.height - m.neckHeight) / 2
  const round = Math.min(capHalf * .75, m.cap * .45)
  const shapes = [stem().setTranslation(0, half, 0), stem().setTranslation(0, 3 * half, 0),
    RAPIER.ColliderDesc.roundCylinder(capHalf - round, m.cap - round, round)
      .setTranslation(0, m.neckHeight + capHalf, 0).setSensor(soft)]
  if (soft) shapes.push(RAPIER.ColliderDesc.ball(Math.min(m.stem, half)))
  return shapes
}

export function bendMushroomColliders(body: RAPIER.RigidBody, m: MushroomContact, x: number, z: number, angle: number) {
  const dx = angle ? x / angle : 0, dz = angle ? z / angle : 0
  axis.set(dz, 0, -dx)
  for (let i = 0; i < 3; i++) {
    sampleMushroomBend(m.neckHeight, angle, i === 2 ? 1 : .25 + .5 * i, sample)
    const capOffset = i === 2 ? (m.height - m.neckHeight) / 2 : 0
    const offset = sample.offset + capOffset * Math.sin(sample.angle)
    centre.set(dx * offset, sample.height + capOffset * Math.cos(sample.angle), dz * offset)
    const collider = body.collider(i)
    collider.setTranslationWrtParent(centre)
    collider.setRotationWrtParent(turn.setFromAxisAngle(axis, sample.angle))
  }
}
