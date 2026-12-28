import * as T from 'three/webgpu'
import type { SlabPlan } from './slabPlan'

/** Four grass slings in a single draw. Long blades run from horn to
 * horn. Each cross strand goes under the blades its neighbours go over. */
export function hammocks(plan: SlabPlan, fine: boolean, mobile: boolean) {
  const p:number[]=[], c:number[]=[], weight:number[]=[], indices:number[]=[]
  const first:number[]=[]
  const grass = [0xcba049,0xbb8835,0xe2c466,0xa78d3b,0xd6ac54]
  const leaf = [0x8fa234,0x9dad4b,0xabb03a,0x839137]
  const tint = new T.Color()
  const {sin,cos,PI} = Math
  const warp = fine ? mobile ? 7 : 9 : 4
  const weft = fine ? mobile ? 14 : 19 : 7

  function stitch(u:number,h:number,v:number,drop:number,shade:number) {
    p.push(u,h,v)
    weight.push(drop)
    c.push(tint.r*shade,tint.g*shade,tint.b*shade)
  }
  function ribbon(n:number,colour:number,lay:(t:number,side:number)=>void) {
    tint.set(colour)
    for (let i=0;i<=n;i++) {
      const k=p.length/3
      lay(i/n,-1)
      lay(i/n,1)
      if (i) indices.push(k-2,k-1,k,k-1,k+1,k)
    }
  }

  for (const [id,bed] of plan.beds.entries()) {
    first.push(weight.length)
    const {u,h,v,sag} = bed
    const side = Math.sign(v)
    // q across the sling, s along it. The edge cords rise into the
    // knots. A sleeper loads the centre, leaving both lashings still.
    function basket(s:number,q:number,lift:number,shade:number) {
      const load=1-s*s
      const width=.028+.194*Math.pow(Math.max(0,load),.77)
      const rim=q*q*(.074+.009*sin(9*s+id))
      const skew=.009*load*sin(4*s+id)
      const y=h+.205*s*s+load*(rim+.006*sin(11*s+q*3+id))
      stitch(u+q*width+skew,y+lift,v+side*.68*s,sag*load,shade)
    }
    const offset = (x:number) => .043*sin(1.43*x+id)
    for (let i=0;i<warp;i++) {
      const q=(i+.5)*2/warp-1
      ribbon(weft*2,grass[(i+id)%grass.length],(t,b)=>{
        const lift=.009*sin((t*weft+i)*PI)
        basket(2*t-1,q+(.86*b+offset(t*13))/warp,lift,.91+.056*b+lift*12)
      })
    }
    for (let j=0;j<weft;j++) {
      ribbon(warp*2,grass[(j*3+id+2)%grass.length],(t,b)=>{
        const lift=-.009*sin((t*warp+j)*PI)
        basket((j+.5+.38*b+offset(6*t+j))*2/weft-1,2*t-1,lift,.93+.06*b+lift*14)
      })
    }
    for (const sign of [-1,1]) {
      // Split grass is doubled back to bind both long edges.
      for (const turn of [0,PI]) ribbon(fine ? 40 : 12,turn ? 0x966228 : 0xedc260,(t,b)=>{
        const a=t*14*PI+turn+id
        basket(2*t-1,sign*(1+.062*b+.033*cos(a)),.008*sin(a),.96+.16*b)
      })
      const z=v+side*sign*.68
      // Two turns round the rock, the short end pulled under itself.
      ribbon(fine ? 31 : 15,0xd7b257,(t,b)=>{
        const a=t*4.67*PI+.29*id
        stitch(u+.094*cos(a),h+.175+t*.076+.014*b,z+.103*sin(a),0,.89+.15*b)
      })
      for (const bend of [-1,1]) ribbon(5,0xb88b3b,(t,b)=>{
        stitch(u+.084+.054*t+.01*b,h+.22-.117*t*t,z+.039*bend*t+.009*b,0,1-.28*t)
      })
    }
    // The fresh patches cross the old plait at different angles.
    for (let j=0;j<(fine?3:1);j++) {
      ribbon(fine?10:5,leaf[(id+j)%4],(t,b)=>{
        const width=.026+.22*sin(PI*t)
        const q=.55+.58*t+b*width
        const s=.34+(j===2?-.87:j*.105)+(t-.5)*(.34-.09*id)
        basket(s,q,.019+.026*sin(PI*t)+.054*t*t,1.08-.23*b)
      })
    }
  }
  first.push(weight.length)
  const geometry = new T.BufferGeometry()
  const positions = new T.Float32BufferAttribute(p,3).setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('position',positions)
  geometry.setAttribute('color',new T.Float32BufferAttribute(c,3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const last = [0,0,0,0]
  function settle(load?: readonly number[]) {
    for (let i=0;i<4;i++) {
      const w=load?.[i] ?? 0
      if (w===last[i]) continue
      last[i]=w
      for (let j=first[i];j<first[i+1];j++) positions.setY(j,p[j*3+1]-weight[j]*w)
      positions.needsUpdate=true
    }
  }
  return {geometry,settle}
}
