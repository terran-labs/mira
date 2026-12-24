import * as T from 'three/webgpu'
import { ReyTail } from './tail'

function joint(parent: T.Object3D, name: string, x: number, y: number, z = 0) {
  const node = new T.Bone()
  node.name = 'rey-' + name
  node.position.set(x, y, z)
  parent.add(node)
  return node
}

function leg(parent: T.Bone, side: number) {
  const hip = joint(parent, 'hip', side * .115, -.05)
  const knee = joint(hip, 'knee', 0, -.38)
  const ankle = joint(knee, 'ankle', 0, -.36)
  const toes = joint(ankle, 'toes', 0, -.085, -.072)
  return { hip, knee, ankle, toes }
}

function arm(parent: T.Bone, side: number) {
  const clavicle = joint(parent, 'clavicle', side * .054, .098, .005)
  const shoulder = joint(clavicle, 'shoulder', side * .176, -.018)
  const elbow = joint(shoulder, 'elbow', 0, -.26)
  const wrist = joint(elbow, 'wrist', 0, -.236)
  const fingers = [-1, 0, 1].map(i => joint(wrist, 'finger', i * .026, -.042, -.005))
  return { clavicle, shoulder, elbow, wrist, fingers }
}

/** All three skins bind to the same standing pose. Build before mounting or animating. */
export class ReySkeleton {
  readonly object = new T.Group()
  readonly boardAnchor = joint(this.object, 'board-anchor', 0, -.88)
  readonly pelvis = joint(this.object, 'pelvis', 0, -.02)
  readonly torso = joint(this.pelvis, 'torso', 0, .08)
  readonly back = joint(this.torso, 'back', 0, .15)
  readonly chest = joint(this.back, 'chest', 0, .15)
  readonly neck = joint(this.chest, 'neck', 0, .146, .005)
  readonly nape = joint(this.neck, 'nape', 0, .048)
  readonly head = joint(this.nape, 'head', 0, .026)
  readonly jaw = joint(this.head, 'jaw', 0, .18, .018)
  readonly eyes = [-1, 1].map(side => ({
    iris: joint(this.head, 'iris', side * .083, .264, -.10),
    upper: joint(this.head, 'upper-lid', side * .083, .308, -.08),
    lower: joint(this.head, 'lower-lid', side * .083, .220, -.11),
  }))
  readonly leftLeg = leg(this.pelvis, -1)
  readonly rightLeg = leg(this.pelvis, 1)
  readonly leftArm = arm(this.chest, -1)
  readonly rightArm = arm(this.chest, 1)
  readonly tail = new ReyTail(this.pelvis)
  readonly skeleton: T.Skeleton

  constructor() {
    const bones: T.Bone[] = []
    this.object.updateMatrixWorld(true)
    this.object.traverse(node => { if (node instanceof T.Bone) bones.push(node) })
    this.skeleton = new T.Skeleton(bones)
  }
}
