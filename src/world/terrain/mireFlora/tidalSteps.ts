import { MathUtils, Vector3 } from 'three/webgpu'
import { slidePoint, stairPoint } from './geckoSocialBooth'
import type { Floor, Tissue } from './tidalShapes'

const { abs, cos, sin, PI, SQRT1_2 } = Math
const ease = MathUtils.smoothstep

/** Both sweeps run downhill. Start inside the stalk and finish below the
 * cave floor so there is no exposed end to either bank. */
function sections(out: Tissue, side: number, ground: Floor) {
  const foot = side<0 ? stairPoint(0) : slidePoint(1)
  const base = ground(foot.x,foot.z)
  const rows = [-.28,-.14,-.06].map(t=>({
    t, centre:new Vector3(side*(1.6+3.8*t),1.55+t,-5+.56*t),
  }))
  if (side<0) {
    // Round the nosing of each bed without moving the flat under a pad.
    const profile = out.near ? [[0,.085],[.13,.01],[.45,0],[.84,-.004],[.96,-.042]]
      : [[0,.085],[.24,0],[.88,-.008]]
    for (let k=0;k<8;k++) {
      const top = stairPoint(1-k/8).y
      for (const [u,rise] of profile) {
        const t = (k+u)/8, centre = stairPoint(1-t)
        centre.y = top+(t>0 ? rise : 0)+base*t
        rows.push({t,centre})
      }
    }
  } else {
    const n = out.sample(34,16)
    for (let j=0;j<n;j++) {
      const t = j/n, centre = slidePoint(t)
      centre.y += base*t
      rows.push({t,centre})
    }
  }
  foot.y = base
  rows.push({t:1,centre:foot},{t:1.08,centre:foot.clone().add(new Vector3(side*.18,-.23,.18))})
  return rows
}

/** Tiny liverwort fans rooted at actual vertices on the damp shoulders.
 * A folded blade opens into a spoon, with light only at the thin lip. */
function sprig(out: Tissue, moss: number, root: Vector3, phase: number) {
  const rows = out.sample(6,4)
  for (let i=0;i<5;i++) {
    const a = phase+i*2.4, scale = .16+.057*cos(5*a)
    out.rings(out.sample(6,4),rows,(j,b)=>{
      const f = j/(rows-1), curl = f*f
      const width = scale*(.014+.19*sin(PI*f**1.46))
      const w = width*cos(b), r = scale*(.29*f+.52*curl)
      out.vertex(new Vector3(root.x+r*cos(a)-w*sin(a),
        root.y-.035+scale*(1.43*f-.66*curl)+width*(.34*sin(b)+.24*cos(b)**2),
        root.z+r*sin(a)+w*cos(a)),f<.45 ? 0x335039 : f<.85 ? 0x7eaf49 : 0xb6e97a,.31*f**4,moss)
    })
  }
}

export function* tidalSteps(out: Tissue, ground: Floor, moss: number) {
  for (const side of [-1,1]) {
    const slide = side>0
    const rows = sections(out,side,ground)
    const half = out.sample(slide ? 13 : 9,6), depth = out.sample(7,4)
    const count = 2*(half+depth)+1
    const tufts = [.17,.38,.57,.81]
    const roots: Vector3[] = []
    const p = new Vector3()
    let bed = 0
    // One ring crosses the walking surface, rolls down both flanks and
    // closes underground. Reverse the left bank to keep the normals out.
    out.rings(count,rows.length,(j,a)=>{
      const {t,centre} = rows[j]
      const k = side*(Math.round(a*count/(2*PI))-half-depth)
      const u = MathUtils.clamp(k/half,-1,1)
      const edge = ease(abs(u),.53,1)
      const wall = Math.max(0,(abs(k)-half)/depth)
      const spread = ease(t,-.34,.12)
      const exposed = ease(t,0,.19)*(1-ease(t,.77,1))
      const fold = sin(17*t+3*u+wall*3)+.45*cos(36*t-4*u-wall*2)
      const grain = sin(33*u+3*sin(7*t+u)+2*t)
      const width = (.29+.49*spread+.09*fold*edge)*(1+.32*wall*wall)
      // Wear is strongest on the outer edges. The inner half follows
      // the exact route and the eight changes of height under the feet.
      const across = u*width*SQRT1_2
      const along = (.047*fold+.024*sin(11*u+t*8))*edge*exposed
      p.set(centre.x+side*(across+along),centre.y,centre.z-across+along)
      const ridge = ease(abs(u),.4,.8)*(1-ease(abs(u),.83,1))
      const seam = .5+.5*cos(22*t-4*u+wall*5)
      if (slide) {
        // A worn dark heart with raised fibres, an uneven lip, and a
        // shallow bank that changes sides through the two turns.
        p.y += exposed*(.12*u*u+.105*ridge+.048*u*cos(2*PI*t)+.054*edge*fold+.014*grain)
      } else {
        p.y += edge*(.053*fold-.062)+.007*sin(22*t+6*u)
      }
      p.y -= .105*edge**3
      if (wall) {
        // Carry the flank's first sample down to the buried edge.
        if (wall===1 || k*side===half+1) bed = ground(p.x,p.z)-.24
        p.y += (bed-p.y)*wall + wall*(1-wall)*(.19*fold-.14*seam)
      }
      const velvet = edge+.42*ridge+.31*fold+.15*grain-2.1*wall
      const stone = wall>.78 ? 0x3c4130 : seam>.84 ? 0x584844 : fold>.2 ? 0x987557 : 0x736050
      const bark = grain>.62 ? 0x987058 : grain<-.53 ? 0x493234 : 0x68453d
      const tint = velvet>.94 ? 0x83ac45 : velvet>.56 ? 0x446e39 :
        wall ? stone : slide ? bark : seam>.67 ? 0x948674 : 0xb2a387
      const light = velvet>.56 ? .08+.26*seam**3 : .03+.06*seam
      out.vertex(p,tint,light,moss)
      if (roots.length<tufts.length && t>=tufts[roots.length] && k===(roots.length%2 ? 1 : -1)*Math.round(.83*half)) {
        roots.push(p.clone())
      }
    })
    yield
    for (const [i,root] of roots.entries()) {
      sprig(out,moss,root,side+i*2.4)
      yield
    }
  }
}
