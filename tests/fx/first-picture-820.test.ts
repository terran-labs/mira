/** What motion blur and antialiasing are told of a thing that comes into the picture (#820). */
import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'

type Inside = { previousModelWorldMatrix: { value: THREE.Matrix4 }; known: { value: number } }
const camera = new THREE.PerspectiveCamera()

/** Draws one picture after another, always with the ground in it, and with `mesh` where `place` puts it, or without it. Returns where it is taken to have been. */
function pictures(mesh: THREE.Mesh, bones?: { before: boolean }) {
  const velocity = new CurvedVelocity(), inside = velocity as unknown as Inside, ground = new THREE.Mesh()
  let frameId = 10
  const pose = () => { // as three's own skinning does it, once in a picture
    const { skeleton } = mesh as THREE.SkinnedMesh
    skeleton.previousBoneMatrices!.set(skeleton.boneMatrices!); skeleton.update()
  }
  return (x?: number) => {
    frameId++
    const frame = (object: THREE.Object3D) => ({ frameId, camera, object }) as unknown as THREE.NodeFrame
    velocity.update(frame(ground)); velocity.updateAfter(frame(ground))
    if (x === undefined) return undefined
    const root = bones ? (mesh as THREE.SkinnedMesh).skeleton.bones[0] : mesh
    root.position.x = x; root.updateMatrixWorld()
    if (bones?.before) pose()
    velocity.update(frame(mesh))
    if (bones && !bones.before) pose()
    velocity.updateAfter(frame(mesh))
    return bones ? (mesh as THREE.SkinnedMesh).skeleton.previousBoneMatrices![12] : inside.previousModelWorldMatrix.value.elements[12]
  }
}

it('gives a thing that was hidden no speed in the picture it comes back in, and one that was there the speed it has', () => {
  const draw = pictures(new THREE.Mesh())
  expect([draw(3), draw(4), draw(5)], 'in every picture').toEqual([3, 3, 4])
  draw(); draw()
  expect([draw(80), draw(81)], 'a vehicle or a field that was away for two pictures').toEqual([80, 80])
  draw()
  expect([draw(200), draw(201)], 'away for one').toEqual([200, 200])
})

it.each([[true], [false]])('does so for an animal, whose bones place it, posed before its speed is asked for: %s', before => {
  const bone = new THREE.Bone(), animal = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicNodeMaterial()), skeleton = new THREE.Skeleton([bone], [new THREE.Matrix4()])
  animal.bind(skeleton, new THREE.Matrix4())
  skeleton.previousBoneMatrices = new Float32Array(skeleton.boneMatrices!)
  const draw = pictures(animal, { before })
  draw(3)
  expect([draw(4), draw(5)], 'in every picture').toEqual([3, 4])
  draw(); draw()
  expect([draw(80), draw(81)], 'away for two pictures').toEqual([80, 80])
})

it('leaves an animal its speed while one level of detail takes over from another', () => {
  const bone = new THREE.Bone(), skeleton = new THREE.Skeleton([bone], [new THREE.Matrix4()]), velocity = new CurvedVelocity()
  const [near, far] = [0, 1].map(() => { const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicNodeMaterial()); mesh.bind(skeleton, new THREE.Matrix4()); return mesh })
  skeleton.previousBoneMatrices = new Float32Array(skeleton.boneMatrices!)
  const was = [near, near, far, far].map((object, i) => {
    bone.position.x = i; bone.updateMatrixWorld()
    skeleton.previousBoneMatrices!.set(skeleton.boneMatrices!); skeleton.update()
    velocity.update({ frameId: 10 + i, camera, object } as unknown as THREE.NodeFrame)
    return skeleton.previousBoneMatrices![12]
  })
  expect(was.slice(1)).toEqual([0, 1, 2])
})

it('knows which instances were there in the picture before', () => {
  const many = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicNodeMaterial(), 8), velocity = new CurvedVelocity(), ground = new THREE.Mesh()
  let frameId = 10
  const draw = (count: number) => {
    many.count = count; frameId++
    velocity.update({ frameId, camera, object: ground } as unknown as THREE.NodeFrame)
    if (count) velocity.update({ frameId, camera, object: many } as unknown as THREE.NodeFrame)
    return (velocity as unknown as Inside).known.value
  }
  expect([draw(3), draw(3), draw(5), draw(2), draw(5)], 'instances with a last place').toEqual([0, 3, 3, 5, 2])
  draw(0)
  expect([draw(5), draw(5)], 'after a picture without any').toEqual([0, 5])
})
