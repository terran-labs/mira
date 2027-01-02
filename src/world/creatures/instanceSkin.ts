/** A shared skeleton for an instanced school. The joints pose one animal at
 * a time. Its offset matrices stay in its own row until the next frame. */
import * as T from 'three/webgpu'
import { attribute, dot, int, ivec2, normalize, textureLoad, vec3, vec4 } from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { restOf } from './worldFauna/skin'

export class InstanceSkin {
  readonly skeleton: T.Skeleton
  private readonly matrices: Float32Array
  private readonly palette: T.DataTexture

  /** The identity root lives outside the scene. Its placement is supplied by the instance. */
  constructor(readonly root: T.Group, bones: T.Group[], readonly capacity: number) {
    root.updateMatrixWorld(true)
    this.skeleton = new T.Skeleton(bones as unknown as T.Bone[], bones.map(b => restOf(b, root).invert()))
    // Three affine rows per bone, no fourth row or filtering. Integer fetches
    // work on WebGL 2 as well as WebGPU, including in the covered warm draw.
    const width = 3 * bones.length
    const data = new Float32Array(width * 4 * capacity)
    for (let i = 0; i < data.length; i += 12) data[i] = data[i + 5] = data[i + 10] = 1
    this.matrices = data
    this.palette = new T.DataTexture(data, width, capacity, T.RGBAFormat, T.FloatType)
    this.palette.needsUpdate = true
  }

  write(row: number): void {
    this.root.updateMatrixWorld(true)
    this.skeleton.update()
    const src = this.skeleton.boneMatrices!, dst = this.matrices
    let k = row * this.skeleton.bones.length * 12
    for (let i = 0; i < this.skeleton.bones.length * 16; i += 16) {
      for (let j = i; j < i + 3; j++) {
        dst[k++] = src[j]
        dst[k++] = src[j + 4]
        dst[k++] = src[j + 8]
        dst[k++] = src[j + 12]
      }
    }
  }

  upload(): void { this.palette.needsUpdate = true }

  /** Reuse the weighted rows for the point and its normal. Joints only rotate and translate. */
  nodes(row: T.Node<'float'>) {
    const slots = attribute('skinIndex', 'uvec4')
    const weights = attribute('skinWeight', 'vec4')
    const point = vec4(attribute('position', 'vec3'), 1)
    const normal = attribute('normal', 'vec3')
    const blend = (axis: number) => {
      const part = (k: 'x' | 'y' | 'z' | 'w') =>
        textureLoad(this.palette, ivec2(int(slots[k]).mul(3).add(axis), int(row))).mul(weights[k])
      return part('x').add(part('y')).add(part('z')).add(part('w')).toVar()
    }
    const x = blend(0), y = blend(1), z = blend(2)
    return {
      position: vec3(dot(x, point), dot(y, point), dot(z, point)),
      // First column of the same blended bone transform for flank UVs.
      along: vec3(x.x, y.x, z.x),
      normal: normalize(vec3(dot(x.xyz, normal), dot(y.xyz, normal), dot(z.xyz, normal))),
    }
  }

  dispose(): void {
    deferTextureDispose(this.palette)
    this.skeleton.dispose()
  }
}
