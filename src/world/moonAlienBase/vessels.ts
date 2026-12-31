import * as T from 'three/webgpu'
import { Shell } from './shapes'

const { cos, sin, PI } = Math
const shell = 0xcebdec, jade = 0x167986, ink = 0x251947, amber = 0xffba63

/** One batch per ship. Each throat and running light answers its own dock. */
export function vessel(id: number) {
  const s = new Shell()
  const signal = -4-id
  const color = [0x52ffec, 0xff929f, 0x9fbaff][id]
  if (id === 0) {
    // Ribbon wings fork backwards around a luminous pearl.
    for (const side of [-1, 1]) {
      for (let k = 0; k < 2; k++) {
        const wing = (t: number, a: number): [number,number,number] => {
          const f = Math.sin(PI*t)**.55
          return [side*(1+(11-3*k)*t), (4-7*k)*t*t+cos(a)*f, 6*t*t-2+sin(a)*f*(4-k)]
        }
        s.sweep(20, 10, (t,a) => wing(t,side*a), k ? jade : shell)
        for (const a of [-PI/2, PI/2]) s.vein(t => wing(t,a),.18,color,signal,16)
      }
    }
    s.add(new T.IcosahedronGeometry(3.5,1).scale(1,.85,1.6), ink)
    s.add(new T.SphereGeometry(2,16,10).translate(0,.7,-4),color,signal)
  } else if (id === 1) {
    // Upright open wheel with three satellite pods.
    s.add(new T.TorusGeometry(5.7,1.4,8,36).scale(1.36,.76,1),jade)
    for (const side of [-1, 1]) {
      s.add(new T.TorusGeometry(5.7,.35,6,36).scale(1.36,.76,1).translate(0,0,side*1.32),color,signal)
    }
    for (let j = 0; j < 3; j++) {
      const a = j*PI*2/3, x = 8*sin(a), y = 4*cos(a)
      s.add(new T.IcosahedronGeometry(1.9,1).scale(1,.75,2.8).translate(x,y,0),amber)
      s.add(new T.OctahedronGeometry(1.3).translate(x,y,-4),color,signal)
    }
    s.add(new T.OctahedronGeometry(2.5).scale(1,.8,1.7),color,signal)
  } else {
    // Nautilus. The offset spiral wraps a suspended polyhedral engine.
    for (let j = 0; j < 15; j++) {
      const a = j*2.4, r = 3 + j*.39
      const g = new T.IcosahedronGeometry(1.5).scale(1.12,.8,3.3)
        .rotateX(-.32).rotateY(-a).translate(r*cos(a), j*.36-2, r*sin(a))
      s.add(g,j%2 ? shell : jade)
      s.add(new T.OctahedronGeometry(1).translate(r*cos(a),j*.36-.95,r*sin(a)),color,signal)
    }
    s.add(new T.IcosahedronGeometry(3.8,1),ink)
    s.add(new T.TorusGeometry(4,.48,6,32).rotateX(PI/2),color,signal)
  }
  return s.finish()
}
