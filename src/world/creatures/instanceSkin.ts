/**
 * One weighted rig for a batch of swimmers. Pose the joints in the root's frame,
 * write one row for each animal, then upload once across all levels of detail.
 * The draw supplies heading, scale and world position separately.
 */
import * as T from 'three/webgpu'
import { attribute, dot, int, ivec2, normalize, textureLoad, vec3, vec4 } from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { restOf } from './worldFauna/skin'

type Identity = number | string

// Keep the live joints out of userData. A mesh can be cloned for the
// focus pass without trying to serialise its scene and bone hierarchy.
const skins = new WeakMap<T.Object3D,InstanceSkin>()
export function instanceSkinOf(mesh: T.Object3D): InstanceSkin | undefined {
  return skins.get(mesh)
}

export class InstanceSkin {
  readonly inverseBind: readonly T.Matrix4[]
  private readonly inverseRoot = new T.Matrix4()
  private readonly matrix = new T.Matrix4()
  private readonly stride: number
  private readonly data: Float32Array
  private readonly texture: T.DataTexture
  private readonly history: Float32Array
  private readonly previous: T.DataTexture
  private readonly snapshot: Float32Array
  private readonly frames: T.Matrix4[]
  private last = new Map<Identity,number>()
  private writing = new Map<Identity,number>()

  constructor(readonly root: T.Object3D, readonly bones: readonly T.Object3D[], private readonly capacity: number) {
    this.inverseBind = bones.map(bone => restOf(bone,root).invert())
    this.frames = Array.from({ length:capacity },() => new T.Matrix4())
    // Three affine rows per joint. Integer texel fetches avoid filtering
    // across a joint boundary and work on both WebGPU and WebGL 2.
    const width = 3*bones.length
    this.stride = width*4
    this.data = new Float32Array(this.stride*capacity)
    this.history = new Float32Array(this.data.length)
    this.snapshot = new Float32Array(this.data.length)
    this.texture = new T.DataTexture(this.data,width,capacity,T.RGBAFormat,T.FloatType)
    this.previous = new T.DataTexture(this.history,width,capacity,T.RGBAFormat,T.FloatType)
    // A covered warmup draw can precede the first visitor to deep water.
    for (let k=0;k<this.data.length;k+=12) this.data[k] = this.data[k+5] = this.data[k+10] = 1
    this.history.set(this.data)
    this.texture.needsUpdate = this.previous.needsUpdate = true
  }

  /** Let the laboratory show the rig behind this batch. */
  attach(mesh: T.Mesh): void {
    skins.set(mesh,this)
  }

  /** The same placement the batch applies after skinning, for the joint overlay. */
  frame(row: number, out: T.Matrix4): T.Matrix4 {
    return out.copy(this.frames[row])
  }

  /** Rows actually posed for the current draw, in staging order. */
  rows(): IterableIterator<number> {
    return this.last.values()
  }

  /** Joint in the staged animal's frame. The live rig is scratch space
   * and may already be posing another member of the same batch. */
  joint(row: number, slot: number, out: T.Vector3): T.Vector3 {
    const a = this.data, k = row*this.stride+12*slot
    const { x,y,z } = out.setFromMatrixPosition(this.matrix.copy(this.inverseBind[slot]).invert())
    return out.set(
      a[k]*x+a[k+1]*y+a[k+2]*z+a[k+3],
      a[k+4]*x+a[k+5]*y+a[k+6]*z+a[k+7],
      a[k+8]*x+a[k+9]*y+a[k+10]*z+a[k+11],
    )
  }

  write(row: number, id: Identity = row, frame?: T.Matrix4): void {
    if (!Number.isInteger(row) || row<0 || row>=this.capacity) throw new RangeError('Swimmer outside its bone palette')
    if (frame) this.frames[row].copy(frame)
    else this.frames[row].identity()
    this.root.updateWorldMatrix(true,true)
    this.inverseRoot.copy(this.root.matrixWorld).invert()
    const start = row*this.stride, dst = this.data
    for (let i=0; i<this.bones.length; i++) {
      const e = this.matrix.multiplyMatrices(this.inverseRoot,this.bones[i].matrixWorld).multiply(this.inverseBind[i]).elements
      for (let j=0; j<3; j++) {
        const k = start+12*i+4*j
        dst[k] = e[j]
        dst[k+1] = e[j+4]
        dst[k+2] = e[j+8]
        dst[k+3] = e[j+12]
      }
    }
    // A different animal may have occupied this row at the previous
    // distance sort. New arrivals start with zero local displacement.
    const old = this.last.get(id)
    const src = old===undefined ? dst : this.snapshot
    const from = (old ?? row)*this.stride
    for (let j=0;j<this.stride;j++) this.history[start+j] = src[from+j]
    this.writing.set(id,row)
  }

  upload(): void {
    if (this.writing.size) {
      this.snapshot.set(this.data)
      this.texture.needsUpdate = this.previous.needsUpdate = true
    }
    const last = this.last
    this.last = this.writing
    this.writing = last
    last.clear()
  }

  /** The same four slots and weights as a Sculpt skin. Share the three
   * blended rows between the point and its normal. Joints rotate rigidly. */
  nodes(row: T.Node<'float'>) {
    const joints = attribute('skinIndex','uvec4')
    const weights = attribute('skinWeight','vec4')
    const point = vec4(attribute('position','vec3'),1)
    const normal = attribute('normal','vec3')
    const blend = (texture: T.DataTexture, axis: number) => {
      const part = (slot: 'x' | 'y' | 'z' | 'w') => {
        const coord = ivec2(int(joints[slot]).mul(3).add(axis),int(row))
        return textureLoad(texture,coord).mul(weights[slot])
      }
      return part('x').add(part('y')).add(part('z')).add(part('w')).toVar()
    }
    const x = blend(this.texture,0), y = blend(this.texture,1), z = blend(this.texture,2)
    return {
      position: vec3(dot(x,point),dot(y,point),dot(z,point)),
      normal: normalize(vec3(dot(x.xyz,normal),dot(y.xyz,normal),dot(z.xyz,normal))),
      previous: vec3(dot(blend(this.previous,0),point),dot(blend(this.previous,1),point),dot(blend(this.previous,2),point)),
    }
  }

  /** Local vertex for software drawings and contact checks. */
  place(row: number, geometry: T.BufferGeometry, vertex: number, out: T.Vector3, previous = false): T.Vector3 {
    const { position,skinIndex,skinWeight } = geometry.attributes
    const x = position.getX(vertex), y = position.getY(vertex), z = position.getZ(vertex)
    const a = previous ? this.history : this.data
    out.set(0,0,0)
    for (let j=0;j<4;j++) {
      const w = skinWeight.getComponent(vertex,j)
      if (!w) continue
      const k = row*this.stride+12*skinIndex.getComponent(vertex,j)
      out.x += w*(a[k]*x+a[k+1]*y+a[k+2]*z+a[k+3])
      out.y += w*(a[k+4]*x+a[k+5]*y+a[k+6]*z+a[k+7])
      out.z += w*(a[k+8]*x+a[k+9]*y+a[k+10]*z+a[k+11])
    }
    return out
  }

  dispose(): void {
    deferTextureDispose(this.texture)
    deferTextureDispose(this.previous)
    this.last.clear()
    this.writing.clear()
  }
}
