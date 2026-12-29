import { randomStream, smooth } from '../worldFauna/sculpt'
import { COUNT, FOOT, type Dune } from './dune'
import type { Trace } from './motion'

const { PI,sin,cos } = Math
const gap = 1.14, bend = 1.45, ring = 1.48
const start = gap*(COUNT-1)/2+.28
const turn = start + bend*PI/2, length = FOOT-bend, foot = turn+length

export function crossing(down: number) {
  return start+bend-(start+bend-ring)*smooth(down,bend,FOOT)
}

/** One track, measured from the centre of the crest. It curls round
 * the last carrier, runs downhill and ends in a loose, open circle.
 * The leader walks furthest round it. On the return the last leads. */
export function procession(site: Dune, seed: number) {
  const random = randomStream(seed^0x391b)
  const hand = site.hand ?? 1
  const down = Math.atan2(site.dz,site.dx)
  function point(distance: number, out: Trace) {
    let u = distance, v = 0, angle = PI/2
    if (distance>=foot) {
      const a = (distance-foot)/ring
      const r = ring+.135*sin(3*a)+.064*sin(5*a)
      u = r*cos(a)
      v = FOOT+r*sin(a)
      angle = -a
    } else if (distance>=turn) {
      const f = (distance-turn)/length
      const span = start+bend-ring
      u = crossing(distance-turn+bend)
      v = bend+distance-turn
      angle = Math.atan(-span*6*f*(1-f)/length)
    } else if (distance>start) {
      const a = (distance-start)/bend
      u = start+bend*sin(a)
      v = bend*(1-cos(a))
      angle -= a
    }
    u *= hand
    out.x = site.x+site.dx*v-site.dz*u
    out.z = site.z+site.dz*v+site.dx*u
    out.angle = down+hand*angle
  }
  const pair = 1+Math.floor(random()*(COUNT-3))
  return Array.from({ length:COUNT },(_,i) => {
    const cluster = i===pair ? -.21 : i===pair+1 ? .21 : (random()-.5)*.32
    const crest = gap*((COUNT-1)/2-i)+cluster
    const rest = foot+ring*(.12+.78*(COUNT-1-i)+(random()-.5)*.12)
    const face = .7+random()*.54
    const phase = random(), scale = .88+.21*random()
    return { crest,rest,phase,scale,
      place(distance: number, stand: number, seated: number, out: Trace) {
        point(distance,out)
        out.angle += hand*((face-PI/2)*stand - (PI/2)*seated)
      },
    }
  })
}
