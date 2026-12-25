/** A whale shark faces +Z. Joint positions are fractions of nose to fork length.
 * The same bind skeleton serves all three builds and distances. */
import * as THREE from 'three/webgpu'

const { smoothstep, clamp } = THREE.MathUtils
const { sin, cos, abs } = Math
const spine = [.12, .27, .38, .5, .62, .74, .84, .915, .968]
const CHEST = 1, FORK = 8, FIN = 9, GILL = 13, JAW = 15

export class SharkRig {
  readonly root = new THREE.Group()
  readonly bones: THREE.Bone[] = []
  constructor() {
    const joint = (slot: number, parent: THREE.Object3D, name: string, x: number, y: number, z: number) => {
      const bone = new THREE.Bone()
      bone.name = name
      bone.position.set(x, y, z)
      parent.add(bone)
      this.bones[slot] = bone
      return bone
    }
    const chest = joint(CHEST, this.root, 'Chest', 0, 0, .5 - spine[CHEST])
    const skull = joint(0, chest, 'Skull', 0, 0, spine[CHEST] - spine[0])
    for (let i = 2; i <= FORK; i++) {
      joint(i, this.bones[i - 1], i === FORK ? 'Caudal fin' : 'Spine ' + i, 0, 0, spine[i - 1] - spine[i])
    }
    for (const side of [0, 1]) {
      const s = side ? 1 : -1
      const label = side ? 'Left' : 'Right'
      const arm = joint(FIN + 2 * side, chest, label + ' pectoral', s * .11, -.013, 0)
      joint(FIN + 2 * side + 1, arm, label + ' paddle', s * .073, -.024, -.046)
      joint(GILL + side, skull, label + ' gills', s * .11, 0, spine[0] - .166)
    }
    joint(JAW, skull, 'Jaw', 0, -.012, spine[0] - .24)
  }

  /** Evaluate the room-clock phase as a double. Putting that angle into an
   * instance float first can freeze the tail for minutes late in a session. */
  pose(phase: number, speed: number, stroke: number, turn: number, ahead: number, gaze: number, feed: number) {
    const amplitude = (.05 + .035 * speed) * stroke
    const bones = this.bones
    bones[0].rotation.y = .07 * gaze
    // Follow the travelling curve with rigid links. Taking the difference
    // of adjacent bearings keeps the length of the stock through a turn.
    let lastX = 0, yaw = 0
    for (let i = CHEST; i < FORK; i++) {
      const a = spine[i + 1]
      const envelope = smoothstep(a, spine[CHEST], 1)
      const wave = amplitude * envelope * envelope * sin(phase - 5 * a)
      const x = wave + turn * .39 * (a - spine[CHEST]) ** 2
      const bearing = -Math.asin(clamp((x - lastX) / (a - spine[i]), -.88, .88))
      bones[i].rotation.y = bearing - yaw
      lastX = x
      yaw = bearing
    }
    // The chest is the parent of the skull and the fins. Counter its first
    // small rotation so neither the mouth nor the gaze swims with the tail.
    bones[0].rotation.y -= bones[CHEST].rotation.y
    bones[FORK].rotation.y = -.25 * stroke * cos(phase - 5.1) - .28 * yaw
    const breath = .5 + .5 * sin(phase * .5 - .46)
    for (let side = 0; side < 2; side++) {
      const s = side ? 1 : -1
      bones[FIN + 2 * side].rotation.z = .19 * ahead + s * .065 * sin(.5 * phase + 1.3)
      bones[FIN + 2 * side + 1].rotation.z = .075 * turn + s * .055 * sin(.5 * phase + .57)
      bones[GILL + side].rotation.y = -s * (.016 + .075 * breath + .031 * feed)
    }
    // The hinge reaches back to the gills. A small drop as it opens
    // fills the throat instead of drawing the chin up to a hard corner.
    const opening = .005 * breath + feed * (.086 + .052 * breath)
    bones[JAW].rotation.x = opening * .64
    bones[JAW].position.y = -.012 - opening * .086
  }
}

/** Each vertex follows two neighbouring spine joints. A paddle may also
 * use its two arm joints. At the root it keeps the trunk weights exactly. */
export function weightShark(geometry: THREE.BufferGeometry) {
  const { position, sharkSurf: surf } = geometry.attributes
  const joints = new Uint16Array(position.count * 4)
  const weights = new Float32Array(joints.length)
  for (let i = 0; i < position.count; i++) {
    const k = i * 4
    const a = surf.getX(i), part = surf.getZ(i), span = surf.getW(i)
    const x = position.getX(i), y = position.getY(i)
    const side = x > 0 ? 1 : 0
    let first = 0
    while (first < FORK - 1 && spine[first + 1] < a) first++
    const u = smoothstep(a, spine[first], spine[first + 1])
    let limb = 0
    if (part === 1 && surf.getY(i) > .2 && surf.getY(i) < .8 && surf.getY(i) !== .5) {
      limb = smoothstep(span, 0, .45)
      const tip = smoothstep(span, .36, .94)
      joints[k + 2] = FIN + 2 * side
      joints[k + 3] = joints[k + 2] + 1
      weights[k + 2] = limb * (1 - tip)
      weights[k + 3] = limb * tip
    } else if (part === 0 && a < .27) {
      // The lip itself opens right up to the corners. Behind it the
      // weight recedes below the eye and blends into the chest.
      const throat = smoothstep(a, .008, .065)
      const lower = 1 - smoothstep(y, -.008 - .02 * throat, -.002 - .004 * throat)
      const jaw = lower * (1 - smoothstep(a, .081, .245))
      const gill = smoothstep(a, .158, .19) * (1 - smoothstep(a, .229, .267))
        * smoothstep(abs(x), .055, .09) * (1 - jaw)
      joints[k + 2] = JAW
      joints[k + 3] = GILL + side
      weights[k + 2] = jaw
      weights[k + 3] = gill
      limb = jaw + gill
    }
    joints[k] = first
    joints[k + 1] = first + 1
    weights[k] = (1 - u) * (1 - limb)
    weights[k + 1] = u * (1 - limb)
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joints, 4))
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4))
}
