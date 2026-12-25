import * as T from 'three/webgpu'
import { sides } from './sculpt'

/** The middle coat carries a shallow patch of colour instead of a round
 * eyeball. Spend the same vertices around the outline, fading the outer
 * row into the cheek. Both eyes follow the same lid or head joint. */
export function paintedEyes(halfSpan: number, radius: number, forward: number, depth: number,
  iris: T.Color, coat: T.Color) {
  return (g: T.BufferGeometry, level: number) => {
    if (level !== 1) return
    const n = 16, side = Math.sqrt(1-forward*forward)
    const xyz: number[] = [], rgb: number[] = [], uv: number[] = [], index: number[] = []
    const weights: number[] = [], slots: number[] = []
    for (const s of sides) {
      const centre = xyz.length/3
      function dot(h: number, w: number, d: number, shade: T.Color) {
        const out = depth+radius*d
        xyz.push(out*forward+radius*w*side,radius*h,s*(halfSpan+out*side-radius*w*forward))
        rgb.push(shade.r,shade.g,shade.b)
        uv.push(.5+.4*w,.5+.4*h)
        slots.push(0,0,0,0)
        weights.push(1,0,0,0)
      }
      dot(0,0,.36,iris)
      for (const [j,r] of [.6,.95,1.21].entries()) {
        const first = xyz.length/3
        for (let k=0;k<n;k++) {
          const a = k*2*Math.PI/n, h = Math.sin(a), w = s*Math.cos(a)
          const shade = j===2 ? coat : iris
          dot(h*r,w*r,.36-.39*r*r,shade)
          const i = first+k, next = first+(k+1)%n
          if (j===0) index.push(centre,i,next)
          else index.push(i-n,i,next,next,next-n,i-n)
        }
      }
    }
    g.setAttribute('position',new T.Float32BufferAttribute(xyz,3))
    g.setAttribute('color',new T.Float32BufferAttribute(rgb,3))
    g.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
    g.setAttribute('skinIndex',new T.Uint16BufferAttribute(slots,4))
    g.setAttribute('skinWeight',new T.Float32BufferAttribute(weights,4))
    g.deleteAttribute('normal')
    g.setIndex(index)
    g.computeVertexNormals()
  }
}
