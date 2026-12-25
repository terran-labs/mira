import * as THREE from 'three/webgpu'
import { color, mix, type Coat } from '../../worldFauna/sculpt'
import { restOf } from '../../worldFauna/skin'

type Point = [number,number,number]
export interface Plume {
  base: Point
  end: Point
  width: number
  tip: THREE.Color
}

const flint = color(0x393741), glass = color(0x656572)

// The same quills, right down to the far silhouette. Lose the rolled
// edges first, then keep just the two vanes and their bright point.
export function fan(ctx: Coat, root: THREE.Group, pivot: THREE.Group, plumes: Plume[], side = 0) {
  const frame = restOf(pivot,root)
  const levels = [0,1,2].map(level=>{
    const xyz: number[] = [], normal: number[] = [], tint: number[] = [], uv: number[] = []
    const faces: number[] = [], weights: number[] = []
    for (const {base,end,width,tip} of plumes) {
      const at = new THREE.Vector3(...base), line = new THREE.Vector3(...end).sub(at)
      const up = side ? new THREE.Vector3(0,0,side) : new THREE.Vector3(0,1,0)
      const across = new THREE.Vector3().crossVectors(line,up).normalize()
      up.crossVectors(across,line).normalize()
      const vertex = (t: number, span: number, arch: number, shade: THREE.Color, n: THREE.Vector3) => {
        const p = at.clone().addScaledVector(line,t).addScaledVector(across,width*span)
          .addScaledVector(up,width*(arch+.41*Math.sin(Math.PI*t)))
        xyz.push(p.x,p.y,p.z)
        normal.push(n.x,n.y,n.z)
        tint.push(shade.r,shade.g,shade.b)
        weights.push(1,0,0,0)
        uv.push(t*.69,.38*span)
        return xyz.length/3-1
      }
      const start = vertex(0,0,0,flint,up)
      if (level===2) {
        const a = vertex(.81,-1,0,glass,up), b = vertex(.81,1,0,glass,up)
        // A single hot corner would tint half a vane at distance.
        const end = vertex(1,0,0,tip.clone().multiplyScalar(.73),up)
        faces.push(start,b,end,start,end,a, start,end,b,start,a,end)
        continue
      }
      const count = level ? 4 : ctx.mobile ? 5 : 7
      const rows = level ? [.54,.85] : [.22,.55,.79,.91]
      let previous = -1
      for (const t of rows) {
        const first = xyz.length/3
        for (let i=0;i<count;i++) {
          const theta = 2*Math.PI*i/count
          const h = Math.cos(theta), z = Math.sin(theta)
          const n = up.clone().multiplyScalar(h).addScaledVector(across,.47*z).normalize()
          const shade = mix(flint,glass,.39+.33*h+.15*z)
          vertex(t,z*Math.sin(Math.PI*t)**.54,.28*h,t>.9 ? tip : shade,n)
          const a = first+i, b = first+(i+1)%count
          if (previous>=0) faces.push(a-count,b-count,b, a-count,b,a)
          else faces.push(start,b,a)
        }
        previous = first
      }
      const point = vertex(1,0,0,tip,up)
      for (let k=0;k<count;k++) faces.push(previous+k,previous+(k+1)%count,point)
    }
    const g = new THREE.BufferGeometry()
    g.setIndex(faces)
    g.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3))
    g.setAttribute('normal',new THREE.Float32BufferAttribute(normal,3))
    g.setAttribute('color',new THREE.Float32BufferAttribute(tint,3))
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2))
    g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(new Uint16Array(weights.length),4))
    g.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4))
    return g
  })
  ctx.batch!.add(pivot,false,levels,{root,frame,bones:[pivot],rests:[frame]})
}
