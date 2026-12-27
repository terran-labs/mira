import * as T from 'three/webgpu'
import { TUB } from './parts/interior'

/** Positions and orientations in the same frame as the generated cabin. */
export interface EntryPose {
  readonly position: T.Vector3
  readonly rotation: T.Quaternion
}

function pose(x: number, y: number, z: number, yaw: number, pitch: number): EntryPose {
  return { position: new T.Vector3(x, y, z), rotation: new T.Quaternion().setFromEuler(new T.Euler(pitch, yaw, 0, 'YXZ')) }
}

/** Evaluate the very same superellipse and sloping crown that buildInterior rolls. */
export function buggyRim(side: number, z: number) {
  const t = Math.abs(z - TUB.y) / TUB.halfLen
  const x = TUB.halfWid * (1 - t ** (2 / TUB.square)) ** (TUB.square / 2)
  return pose(side * x, TUB.deck + TUB.deckRise * z + TUB.rimLift, z, -Math.PI / 2, 0)
}

export type BuggyEntry = ReturnType<typeof buggyEntry>

export function buggyEntry(field: T.Group) {
  return {
    leftHand: buggyRim(-1, TUB.y - .35 * TUB.halfLen),
    rightHand: buggyRim(-1, TUB.y + .35 * TUB.halfLen),
    // The raised inner face of the scallop is the only purchase below the deck.
    foot: pose(-.886, .1712, -.147, -1.44, .42),
    seat: pose(0, TUB.floor + .168, TUB.y - .322, 0, 1.036),
    // Inboard of the hips so a heel never passes through its hip's IK axis.
    heel: new T.Vector3(.097, TUB.floor + .12, -.474),
    // The detail switch owns the group. Only open the sheet inside it.
    open(open: boolean) {
      for (const mesh of field.children) mesh.visible = !open
    },
  }
}
