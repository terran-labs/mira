/**
 * Which way a craft faces. Motion takes yaw 0 as facing -Z (three.js forward), so a heading
 * from a velocity is atan2(-vx, -vz). The generator builds a craft's nose on +X
 * (src/world/ufo/craft/classes.ts, its conventions). `noseForward` puts a generated craft in a
 * carrier turned a quarter turn, so its nose points along -Z, and motion moves the carrier.
 * A cigar or a triangle then flies nose first and "turns to face you" shows its nose.
 *
 * Anchors stay in the generator's frame; turn them by NOSE_YAW about +Y for the carrier's.
 */
import * as THREE from 'three/webgpu'
import type { Craft } from './contract'

/** The carrier's turn that takes the generator's +X nose to motion's -Z. */
export const NOSE_YAW = Math.PI / 2

export function noseForward<T extends Craft>(craft: T): Omit<T, 'object'> & { object: THREE.Group } {
  const carrier = new THREE.Group()
  carrier.name = 'ufo-carrier-' + craft.classId
  craft.object.rotation.set(0, NOSE_YAW, 0)
  carrier.add(craft.object)
  // The Craft's methods are closures over its own parts, so a shallow copy keeps them working.
  return { ...craft, object: carrier }
}

/** Motion's yaw for travel along (vx, vz): yaw 0 faces -Z. */
export function headingOf(vx: number, vz: number): number {
  return Math.atan2(-vx, -vz)
}
