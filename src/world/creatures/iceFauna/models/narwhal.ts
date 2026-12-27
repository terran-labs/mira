import { color, mix, smooth, type Sculpt } from '../../worldFauna/sculpt'
import { whale } from './beluga'
import type { IceBuilder, WhalePose } from './types'

const ivory = color(0xfff1ce), flax = color(0xcda874)

// The left tooth grows from the upper lip. Sculpt the spiral into the
// shaft before Sculpt computes its normals, so no second thread can
// separate or sparkle along the silhouette when seen from the ice.
function spiral(skull: Sculpt) {
  const shaft: number[][] = []
  const height = .017, offset = -.09, turns = 4.5
  for (let i = 0; i <= 30; i++) {
    const t = i/30
    shaft.push([.57+2.1*t,height,offset,.014+.032*(1-t)**1.2])
  }
  shaft.push([2.678,height,offset,.011],[2.683,height,offset,.005])
  skull.loft(shaft,p => {
    const t = (p.x-.57)/2.1
    const phase = Math.atan2(p.z-offset,p.y-height) + 2*Math.PI*turns*t
    const rib = (.5+.5*Math.cos(phase))**2
    const gain = 1+.095*rib*(1-smooth(t,.91,1))
    p.y = height+(p.y-height)*gain
    p.z = offset+(p.z-offset)*gain
    return mix(ivory,flax,.08+.56*(1-rib)+.14*(1-t))
  },{rings:10,nearRings:14,steps:1,grain:0})
}

export const buildNarwhal: IceBuilder<WhalePose> = (ctx,scale = 1) => whale(ctx,scale,spiral)
