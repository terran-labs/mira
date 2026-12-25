/**
 * What the laboratory says about how an animal moves, and the bones it draws over it (#1065). The bugs this catches: the
 * owner is told an animal has a skin over bones when it is made of hard parts, or the other way round; a leg is drawn
 * hanging in the air beside its body; its shadow or its wake is counted as a part of it; or an animal has walked off, or
 * stands in another pose, once it has been counted.
 */
import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { positionLocal } from 'three/tsl'
import { Anatomy } from '../../src/dev/theLab/anatomy'
import { ANIMALS } from '../../src/dev/theLab/animals'
import { standAnimal } from '../../src/dev/theLab/animalStand'

const node = (parent: THREE.Object3D, x: number, y = 0) => { const made = new THREE.Object3D(); made.position.set(x, y, 0); parent.add(made); return made }
const box = (x: number) => new THREE.BoxGeometry(.2, .2, .2).translate(x, 0, 0)

/** Points of a box each given to these bones in these shares. */
function skinned(geometry: THREE.BufferGeometry, bones: THREE.Object3D[], shares: (i: number) => [number, number, number]): THREE.SkinnedMesh {
  const { count } = geometry.attributes.position, slots = new Uint16Array(4 * count), weights = new Float32Array(4 * count)
  for (let i = 0; i < count; i++) { const [a, b, of] = shares(i); slots.set([a, b, 0, 0], 4 * i); weights.set([of, 1 - of, 0, 0], 4 * i) }
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(slots, 4)).setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4))
  const mesh = new THREE.SkinnedMesh(geometry)
  mesh.bindMode = THREE.DetachedBindMode
  mesh.updateWorldMatrix(true, true)
  mesh.bind(new THREE.Skeleton(bones as THREE.Bone[], bones.map(bone => bone.matrixWorld.clone().invert())), new THREE.Matrix4())
  return mesh
}

it('tells a skin over bones from hard parts on joints, from what a shader bends, and from what stands still', () => {
  const object = new THREE.Group(), root = node(object, 0), back = node(root, 0), neck = node(back, 1), horn = node(neck, .3), lid = node(neck, .4), knee = node(root, 0, -1)
  object.updateMatrixWorld(true)
  const all = [back, neck, horn, lid, knee]
  const through = (look: () => void) => { neck.rotation.z = lid.rotation.x = knee.rotation.z = .5; object.updateMatrixWorld(true); look(); neck.rotation.z = lid.rotation.x = knee.rotation.z = 0; look() }
  const says = (...meshes: THREE.Mesh[]) => {
    object.remove(...object.children.filter(child => child !== root)); object.add(...meshes)
    return new Anatomy({ object, through }).says
  }
  const skin = skinned(box(.5), all, i => [0, 1, i % 2 ? .5 : 1])
  const on = (slot: number) => skinned(box(0), all, () => [slot, 0, 1])
  // The horn never moves against the neck. The lid does.
  expect(says(skin, on(2))).toBe('How it moves: skin over 2 bones.')
  expect(says(skin, on(2), on(3))).toBe('How it moves: skin over 2 bones, and hard parts on 1 more joint.')
  expect(says(on(0), on(1), on(2), on(3), on(4))).toBe('How it moves: hard parts on 4 joints.')
  expect(says(on(0))).toBe('How it moves: it does not. It is one hard part.')
  const jelly = new THREE.Mesh(box(0), new THREE.MeshBasicNodeMaterial())
  jelly.material.positionNode = positionLocal.mul(2)
  expect(says(jelly)).toBe('How it moves: the shader bends it, with no bones.')
  const hidden = on(3)
  hidden.visible = false
  expect(says(skin, hidden)).toBe('How it moves: skin over 2 bones.')
})

/** One of each family and each way of being made. */
const COUNTED = ['deer-doe', 'yeti', 'polar-bear', 'chipmunk', 'painted-turtle', 'loon', 'penguin', 'arctic-fox', 'narwhal', 'basalt-tortoise', 'chime', 'fennec-fox', 'burrowing-owl', 'capybara', 'day-octopus']

it.each(ANIMALS.filter(({ id }) => COUNTED.includes(id)))('$name has all its bones in one piece, inside its picture, and goes on as it was', animal => {
  const model = standAnimal(animal), anatomy = new Anatomy(model), root = model.object.getObjectByName(animal.body)!
  model.choices!().find(({ id }) => id === 'pose')!.set(model.choices!()[0].options[1].value)
  const poseOf = () => { const found: { name: string; at: THREE.Vector3; turn: THREE.Quaternion }[] = []; root.traverse(({ name, position, quaternion }) => found.push({ name, at: position.clone(), turn: quaternion.clone() })); return found }
  const was = poseOf()
  // A skin is one where a point follows more than one bone.
  const bends = anatomy.drawn().some(mesh => { const { skinWeight } = mesh.geometry.attributes; return Array.from({ length: skinWeight.count }, (_, i) => skinWeight.getX(i)).some(most => most < .9 && most > .1) })
  expect(anatomy.says).toMatch(bends ? /skin over \d+ bones/ : /hard parts on \d+ joints\.$/)
  // Every animal here is drawn as skins. The shadow under a Yeti and the wake behind a loon are not.
  expect(anatomy.drawn().filter(mesh => !(mesh as THREE.SkinnedMesh).isSkinnedMesh)).toEqual([])
  // In the same place and the same pose. A breath and a glance run on the game's own clock, which does not start over.
  const moved = poseOf().flatMap(({ name, at, turn }, i) => {
    const far = at.distanceTo(was[i].at), degrees = turn.angleTo(was[i].turn) * 180 / Math.PI
    return far > .02 || degrees > 4 ? [`${name || i}: ${(1000 * far).toFixed(1)} mm, ${degrees.toFixed(1)} degrees`] : []
  })
  expect(moved).toEqual([])

  const ends: THREE.Vector3[] = [], piece: number[] = [], room = model.frame!.clone().expandByScalar(.05)
  const of = (i: number) => { while (piece[i] !== i) i = piece[i]; return i }
  const end = (at: THREE.Vector3) => {
    expect(room.containsPoint(at), `a bone at ${at.toArray().map(x => x.toFixed(2))}`).toBe(true)
    const i = ends.findIndex(known => known.distanceTo(at) < 1e-5)
    return i >= 0 ? i : (piece.push(ends.length), ends.push(at.clone()) - 1)
  }
  anatomy.bones((from, to) => { piece[of(end(from))] = of(end(to)) })
  expect(ends.length).toBeGreaterThan(8)
  expect(new Set(ends.map((_, i) => of(i))).size).toBe(1)
  model.dispose!()
})

it('centres the end of a broad joint but leaves an asymmetric tip on its own side', () => {
  const end = (left: number) => {
    const object = new THREE.Group(), base = node(object, 0), jaw = node(base, 1)
    object.updateMatrixWorld(true)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 2, 0, left, 2, 0, .5], 3))
    object.add(skinned(g, [base, jaw], i => [i === 0 ? 0 : 1, 0, .9]))
    let last = NaN
    new Anatomy({ object }).bones((_, b) => { last = b.z })
    return last
  }
  expect(end(-.5)).toBeCloseTo(0)
  expect(end(-.2)).toBeCloseTo(.5)
})
