import * as T from 'three/webgpu'
import { grip, type Hold, type Shares } from '../worldFauna/skin'
import { thinRed } from '../thinParts'

const { Vector3: V } = T
export type Row = [T.Vector3, number, number?]

/** Indexed lofts. The ring at a limb root is the actual boundary of the
 * hole in the flank. No seam copies, including across the fin ridge. */
export class Surface {
  private points: number[] = []
  private shades: number[] = []
  private uv: number[] = []
  private slots: number[] = []
  private weights: number[] = []
  private shares: Shares = new Map()
  private faces: number[] = []
  readonly cheek: number[] = []
  private gillRings: {index:number, blend:number, radius:number}[] = []
  constructor(readonly bones: T.Object3D[], readonly mobile: boolean, readonly cave: boolean, readonly level: 0 | 1 | 2) {}

  point(p: T.Vector3, shade: T.Color, hold: Hold, skin = 0, top = 0) {
    this.shares.clear()
    hold.weigh(p, 1, this.shares)
    grip(this.shares, this.bones, this.slots, this.weights)
    this.shades.push(shade.r, shade.g, shade.b)
    this.uv.push(skin, top)
    return this.points.push(p.x, p.y, p.z) / 3 - 1
  }

  tri(a: number, b: number, c: number) {
    this.faces.push(a,b,c)
  }

  join(a: number[], b: number[]) {
    let i = 0, j = 0
    while (i < a.length || j < b.length) {
      const u = a[i % a.length], v = b[j % b.length]
      if ((i+1)*b.length <= (j+1)*a.length) this.tri(u, a[++i % a.length], v)
      else this.tri(u, b[++j % b.length], v)
    }
  }

  /** Carry the section frame along the limb, including through the elbow. */
  sweep(rows: Row[], n: number, hold: Hold | ((row: number) => Hold), base: T.Color, tip: T.Color, axis: T.Vector3,
    rim?: number[], gillKnots?: number[]) {
    const u = axis.clone(), v = new V(), dir = new V()
    let prev = rim
    rows.forEach(([p, r, w = r], i) => {
      const support = typeof hold === 'function' ? hold(i) : hold
      const tint = base.clone().lerp(tip, i / (rows.length - 1))
      dir.subVectors(rows[Math.min(i+1,rows.length-1)][0],rows[Math.max(i-1,0)][0]).normalize()
      v.crossVectors(dir,u).normalize()
      u.crossVectors(v,dir)
      const ring: number[] = []
      for (let j=0; j<(r ? n : 1); j++) {
        const a = 2*Math.PI*j/n
        const radial = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(v,Math.sin(a))
        const q = p.clone().addScaledVector(radial,w)
        if (w !== r) {
          // The palm spreads sideways regardless of twist in the forearm.
          const vertical = new V(0,1,0).addScaledVector(dir,-dir.y).normalize()
          q.addScaledVector(vertical,(r-w)*radial.dot(vertical))
        }
        const index = this.point(q,tint,support)
        if (gillKnots && r) {
          const blend = 1-T.MathUtils.smoothstep(gillKnots[i],.055,.19)
          this.gillRings.push({index,blend,radius:r})
        }
        ring.push(index)
      }
      if (prev) {
        if (ring.length === 1) prev.forEach((k,j) => this.tri(k,prev![(j+1)%prev!.length],ring[0]))
        else this.join(prev,ring)
      }
      prev = ring
    })
  }

  // Borrow the local cheek colour and normal at the join. Blend in bind
  // space so both follow the moving stalk without a bright seam.
  private blendRoots(g: T.BufferGeometry) {
    const {normal,color,position} = g.attributes
    const p = new V(), q = new V(), tint = new V(), direction = new V()
    for (const {index,blend,radius} of this.gillRings) {
      if (blend) {
        p.fromBufferAttribute(position,index)
        tint.setScalar(0)
        direction.setScalar(0)
        let sum = 0
        for (const j of this.cheek) {
          const d2 = p.distanceToSquared(q.fromBufferAttribute(position,j))
          if (d2>.03**2) continue
          const weight = 1/(d2+.004**2)**2
          sum += weight
          tint.addScaledVector(q.fromBufferAttribute(color,j),weight)
          direction.addScaledVector(q.fromBufferAttribute(normal,j),weight)
        }
        if (sum) {
          tint.divideScalar(sum).lerp(q.fromBufferAttribute(color,index),1-blend)
          direction.normalize().lerp(q.fromBufferAttribute(normal,index),1-blend).normalize()
          color.setXYZ(index,tint.x,tint.y,tint.z)
          normal.setXYZ(index,direction.x,direction.y,direction.z)
        }
      }
      if (this.mobile) color.setX(index,thinRed(color.getX(index),radius))
    }
  }

  finish() {
    const g = new T.BufferGeometry()
    g.setIndex(this.faces)
    for (const [name, data, size] of [
      ['position',this.points,3], ['color',this.shades,3], ['uv',this.uv,2], ['skinWeight',this.weights,4],
    ] as const) g.setAttribute(name, new T.Float32BufferAttribute(data,size))
    g.setAttribute('skinIndex', new T.Uint16BufferAttribute(this.slots,4))
    g.computeVertexNormals()
    this.blendRoots(g)
    return g
  }
}
