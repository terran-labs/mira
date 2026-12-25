import { smooth } from '../../worldFauna/sculpt'
import type { Route } from './types'
import type { Leg } from './skeleton'

const tau = 2*Math.PI

/** Sample one fixed print on the scheduled path, relative to the moving
 * root. Include the tangent of the fox's arc and the steps of a turn on
 * the spot. No previous frame or camera distance enters a footfall. */
export function prints() {
  const from = { x:0, z:0, yaw:0 }, to = { ...from }
  const foot = { ...from, lift:0, y:0 }
  return function stride(l: Leg, p: Route, phase: number, length: number, height: number) {
    const n = p.strides || Infinity, u = p.strides ? p.travel! : phase/tau
    const offset = (l.fore ? 1 : -1)*l.side > 0 ? .5 : 0
    const k = Math.floor(u-offset)+offset
    const start = Math.max(p.strides ? 0 : -Infinity,k+.23)
    const end = Math.min(n,k+.77)
    const t = start < end ? smooth(u,start,end) : 0
    const distance = p.distance ?? 0, arc = p.arc ?? 0, turn = p.turn ?? 0
    const heading = (q: number) => turn*q - (arc ? Math.atan(Math.PI*arc*Math.sin(tau*q)/distance) : 0)
    const yaw = heading(u/n)
    function place(sample: number, out: typeof from) {
      const s = p.strides ? Math.max(0,Math.min(n,sample)) : sample
      const x = p.strides ? (s-u)*distance/n : (s-u)*length
      const z = arc*(Math.sin(Math.PI*s/n)**2-Math.sin(Math.PI*u/n)**2)
      out.yaw = heading(s/n)-yaw
      const c = Math.cos(out.yaw), b = Math.sin(out.yaw)
      out.x = Math.cos(yaw)*x-Math.sin(yaw)*z + c*l.foot.x+b*l.foot.z
      out.z = Math.sin(yaw)*x+Math.cos(yaw)*z - b*l.foot.x+c*l.foot.z
    }
    place(k,from)
    place(k+1,to)
    foot.x = from.x+(to.x-from.x)*t
    foot.z = from.z+(to.z-from.z)*t
    foot.yaw = from.yaw+(to.yaw-from.yaw)*t
    foot.lift = 4*t*(1-t)*height
    foot.y = foot.lift + foot.x*(p.slopeX ?? 0) + foot.z*(p.slopeZ ?? 0)
    return foot
  }
}
