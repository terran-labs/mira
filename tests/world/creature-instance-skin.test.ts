import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { attribute } from 'three/tsl'
import { InstanceSkin, instanceSkinOf } from '../../src/world/creatures/instanceSkin'
import { validateShaderMesh } from '../lib/shaderScope'

function swimmer() {
  const root = new T.Group(), chest = new T.Bone(), tip = new T.Bone()
  root.add(chest)
  chest.add(tip)
  chest.position.x = .25
  tip.position.x = .75
  const skin = new InstanceSkin(root,[chest,tip],2)
  const g = new T.InstancedBufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute([2,0,0, 1,1,0, 1,0,1],3))
  g.setAttribute('normal',new T.Float32BufferAttribute([1,0,0, 1,0,0, 1,0,0],3))
  g.setAttribute('skinIndex',new T.Uint16BufferAttribute([0,1,0,0, 1,0,0,0, 1,0,0,0],4))
  g.setAttribute('skinWeight',new T.Float32BufferAttribute([.25,.75,0,0, 1,0,0,0, 1,0,0,0],4))
  g.setAttribute('poseRow',new T.InstancedBufferAttribute(new Float32Array([1,0]),1))
  g.instanceCount = 2
  return { root, chest, tip, skin, g }
}

it('keeps the swimmer’s own pose when distance sorting swaps two rows', () => {
  const { root, chest, tip, skin, g } = swimmer()
  const point = (row: number, previous = false) => skin.place(row,g,0,new T.Vector3(),previous)
  try {
    root.position.y = 50
    tip.rotation.z = Math.PI / 2
    const frame = new T.Matrix4().makeTranslation(5,0,0)
    skin.write(0,'left',frame)
    frame.identity()
    tip.rotation.z = -Math.PI / 2
    skin.write(1,'right')
    skin.upload()
    expect(point(0).distanceTo(new T.Vector3(1.25,.75,0))).toBeLessThan(1e-6)
    expect(point(1).distanceTo(new T.Vector3(1.25,-.75,0))).toBeLessThan(1e-6)
    expect(point(1,true)).toEqual(point(1))
    expect(point(0).applyMatrix4(skin.frame(0,frame)).x).toBeCloseTo(6.25)
    tip.rotation.z = 0
    chest.position.y = 1
    skin.write(0,'right')
    skin.write(1,'left')
    skin.upload()
    expect(point(1).distanceTo(new T.Vector3(2,1,0))).toBeLessThan(1e-6)
    expect(point(1,true).y).toBeCloseTo(.75)
    expect(point(0,true).y).toBeCloseTo(-.75)
    skin.write(0,'new arrival')
    skin.upload()
    expect(point(0,true)).toEqual(point(0))
  } finally {
    g.dispose()
    skin.dispose()
  }
})

it('builds the weighted positions and normals on both graphics paths', () => {
  const { skin, g } = swimmer()
  const material = new T.MeshBasicNodeMaterial()
  try {
    const posed = skin.nodes(attribute('poseRow','float'))
    material.positionNode = posed.position
    material.colorNode = posed.normal.toVarying()
    const mesh = new T.Mesh(g,material)
    skin.attach(mesh)
    expect(instanceSkinOf(mesh)).toBe(skin)
    expect(validateShaderMesh(mesh)).toEqual([])
  } finally {
    g.dispose()
    material.dispose()
    skin.dispose()
  }
})
