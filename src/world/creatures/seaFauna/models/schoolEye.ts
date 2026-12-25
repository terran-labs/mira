import { Color } from 'three/webgpu'

// Refine the six triangles around a flank vertex. The pupil fades into
// a small iris within this ring, never across a whole cheek or gill.
// Splitting every shared spoke once keeps the school mesh watertight.
export function schoolEye(position: number[], color: number[], uv: number[], index: number[],
  eye: number, radius: number, close: boolean, reef = false) {
  const pupil = new Color(0x091729), iris = new Color(0xe2b56a)
  const rim = new Map<number,number>()
  const side = Math.sign(position[3*eye+2])
  function spoke(v: number) {
    const existing = rim.get(v)
    if (existing !== undefined) return existing
    const x = position[3*v]-position[3*eye], y = position[3*v+1]-position[3*eye+1]
    const t = Math.min(.84, radius/Math.hypot(x,y))
    const start = position.length/3
    for (const f of close ? [.64,1] : [1]) {
      for (const [data,n] of [[position,3],[uv,2]] as const) {
        for (let j=0;j<n;j++) {
          const a = data[n*eye+j]
          data.push(a+(data[n*v+j]-a)*t*f)
        }
      }
      position[position.length-1] += side*radius*(f<1 ? (reef ? .32 : .17) : .045)
      const tint = new Color().fromArray(color,3*eye)
      if (reef && f<1) tint.copy(pupil).lerp(iris,y>0 && x>0 ? .62 : .012)
      else if (reef) tint.lerp(iris,.75)
      else if (f<1) tint.copy(pupil).lerp(iris,y>0 && x>0 ? .36 : .015)
      else tint.lerp(iris,.34)
      tint.toArray(color,color.length)
    }
    rim.set(v,start)
    return start
  }
  const end = index.length
  for (let k=0;k<end;k+=3) {
    const j = index[k]===eye ? 0 : index[k+1]===eye ? 1 : index[k+2]===eye ? 2 : -1
    if (j<0) continue
    const a = index[k+(j+1)%3], b = index[k+(j+2)%3]
    let u = spoke(a), v = spoke(b)
    index[k]=eye; index[k+1]=u; index[k+2]=v
    if (close) {
      index.push(u,u+1,v+1, u,v+1,v)
      u++; v++
    }
    index.push(u,a,b, u,b,v)
  }
  position[3*eye+2] += side*radius*(reef ? .44 : .26)
  pupil.toArray(color,3*eye)
}
