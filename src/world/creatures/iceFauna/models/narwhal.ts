import { color, mix, smooth, type Sculpt } from '../../worldFauna/sculpt'
import { whale } from './beluga'
import type { IceBuilder, WhalePose } from './types'

const ivory = color(0xfff1ce), flax = color(0xcda874)

// Left upper lip, two metres of exposed ivory. The shallow relief disappears
// beyond portrait distance but the winding colour stays on the shaft.
function spiral(skull: Sculpt) {
  const shaft: number[][] = [], ridge: number[][] = []
  const height = .017, offset = -.09
  const turns = 4.5
  for (let i = 0; i <= 24; i++) {
    const t = i/24
    shaft.push([.57+2.1*t,height,offset,.014+.032*(1-t)**1.2])
  }
  shaft.push([2.678,height,offset,.011],[2.683,height,offset,.005])
  skull.loft(shaft,p => {
    const phase = Math.atan2(p.z-offset,p.y-height) + 2*Math.PI*turns*(p.x-.57)/2.1
    return mix(ivory,flax,.52*smooth(Math.cos(phase),-.38,1))
  },{rings:12,steps:1,grain:.05})
  for (let i = 0; i <= 63; i++) {
    const t = i/63, angle = -2*Math.PI*turns*t, radius = .014+.032*(1-t)**1.2
    ridge.push([.57+2.1*t,height+radius*Math.cos(angle),offset+radius*Math.sin(angle),.0032-.002*t])
  }
  skull.tube(ridge,ivory,6,1)
}

export const buildNarwhal: IceBuilder<WhalePose> = (ctx,scale = 1) => whale(ctx,scale,spiral)
