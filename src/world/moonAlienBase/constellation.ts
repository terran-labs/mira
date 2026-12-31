import * as T from 'three/webgpu'
import { Shell } from './shapes'

const { PI, sin, cos } = Math

/** Compact near the visitor, open sky between the two upper necklaces.
 * The outer one clears the descending ships while they turn into the bays. */
export const orbits = [
  { r: 10, y: 24, size: 1.15, count: 15, tilt: .15, rate: .19 },
  { r: 56, y: 115, size: 3.5, count: 24, tilt: .19, rate: -.072 },
  { r: 98, y: 73, size: 4.1, count: 30, tilt: .13, rate: .043 },
]

/** A single indexed mesh for a chain of jewel clusters. Vertex colour
 * carries the mineral tint, with brighter inner facets and filigree. */
export function necklace({ r, size, count }: typeof orbits[number]) {
  const s = new Shell()
  for (let i = 0; i < count; i++) {
    const a = 2*PI*i/count
    const main = i%3 === 0
    const k = size*(main ? 1.24 : .65)
    const radius = r + size*1.25*cos(a*6)
    const x = radius*cos(a), y = size*1.44*sin(a*3), z = radius*sin(a)
    const tint = [0x21ffcb,0x7d53ff,0xff4da9,0xffbd42,0x21bfff][i%5]
    const facet = i%4 === 0 ? new T.OctahedronGeometry(k)
      : i%4 === 1 ? new T.IcosahedronGeometry(k)
      : i%4 === 2 ? new T.LatheGeometry([new T.Vector2(0,-k), new T.Vector2(k,-k*.55), new T.Vector2(.72*k,.72*k), new T.Vector2(0,1.15*k)],6)
      : new T.LatheGeometry([new T.Vector2(0,-k*1.35), new T.Vector2(k,0), new T.Vector2(0,k*1.35)], 5)
    s.add(facet.scale(1,main ? 1.85 : 1.34,1).rotateZ(.3*sin(a*3)).rotateY(-a).translate(x,y,z), tint,.5)
    s.add(new T.OctahedronGeometry(k*.48).scale(.74,2,.74).translate(x,y,z), tint,1.7)
    if (main) {
      for (const lean of [.49, -.49]) s.add(new T.TorusGeometry(k*1.42,k*.045,4,20)
        .rotateX(PI/2+lean).rotateY(-a).translate(x,y,z),0xd9fcff,2)
    }
    for (const sign of [-1,1]) {
      s.add(new T.OctahedronGeometry(k*.23).translate(x,y+sign*k*(main?2.7:2.2),z),tint,2.4)
    }
  }
  return s.finish()
}
