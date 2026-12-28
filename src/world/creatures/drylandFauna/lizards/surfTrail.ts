import * as T from 'three/webgpu'
import { retire } from '../../../../core/retire'
import { uploadChanged } from '../../../../fx/updateRanges'
import { groundColour } from '../../../../vehicles/effects/groundTone'
import { GROUND_SHADE_ORDER } from '../../groundShade'
import { keepsake } from '../../keepsakes'
import type { WorldFaunaContext } from '../../worldFauna'
import { scenery, type Ground } from '../../worldFauna/sculpt'
import { world, type Site } from './habitat'
import { ease } from './motion'
import { brakeSeconds, type leafOuting } from './surf'

type Run=NonNullable<ReturnType<typeof leafOuting>>

// No history buffer. Each cross section knows when the edge passed it,
// including the short stretch covered while braking.
export function passage(run:Run,decision:number,lap:number,at:number) {
  const start=run.launch+lap, stop=run.stop+lap
  if (decision<=start) return Infinity
  if (decision>=stop || at<=decision-start) return start+at
  const brake=brakeSeconds(stop,decision), d=at-(decision-start)
  return d>brake*.5 ? Infinity : decision+brake*(1-Math.sqrt(1-2*d/brake))
}

/** Like the seal's belly print, with a narrow shaded hollow and two
 * lips. One strip per path, including when the same leaf rides twice. */
export function surfTrail(top:T.Group,ground:Ground,mobile:boolean,drawn:WorldFaunaContext['drawnGround']) {
  const rows=101, cols=5, capacity=4*rows*cols
  const g=new T.BufferGeometry(), indices:number[]=[]
  const points=new T.BufferAttribute(new Float32Array(3*capacity),3)
  const colours=new T.BufferAttribute(new Float32Array(4*capacity),4).setUsage(T.StreamDrawUsage)
  const [r,gold,b]=groundColour(1,'sand')
  for(let i=0;i<capacity;i++) {
    const j=i%cols, k=i-cols
    if(j && Math.floor(i/cols)%rows) indices.push(k-1,k,i,k-1,i,i-1)
    const tone=j===2 ? .22 : j===1 ? 1.7 : 1.34
    colours.setXYZW(i,r*tone,gold*tone,b*tone,0)
  }
  g.setAttribute('position',points)
  g.setAttribute('color',colours)
  g.setIndex(indices)
  const mat=keepsake('leaf track',()=>scenery(new T.MeshStandardNodeMaterial({vertexColors:true,transparent:true,roughness:1,
    depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1}),mobile))
  mat.name='Loose sand at the lip of a leaf track'
  const mesh=new T.Mesh(g,mat)
  mesh.name='Leaf tracks'
  mesh.userData.waterSortExempt='Follows the opaque sand of a dry slope below the animal contact shade'
  mesh.renderOrder=GROUND_SHADE_ORDER-1
  mesh.visible=mesh.frustumCulled=false
  top.add(mesh)
  const slots=Array.from({length:4},()=>({path:undefined as Run|undefined,patch:{spacing:0,relief:0,morph:0}}))
  function lay(site:Site,run:Run,first:number) {
    const {sweep}=run
    const width=.19*run.fan.length
    for(let i=0;i<rows;i++) {
      const k=Math.min(i,sweep.length-1)
      const p=sweep[k], a=sweep[Math.max(0,k-1)], b=sweep[Math.min(k+1,sweep.length-1)]
      const du=b.u-a.u,dv=b.v-a.v
      const extent=width*(.93+.07*Math.sin(1.34*k))/Math.hypot(du,dv)
      for(let j=0;j<cols;j++) {
        const side=(j-2)*.5*extent
        const {x,z}=world(site,p.u-side*dv,p.v+side*du)
        points.setXYZ(first+i*cols+j,x,ground(x,z)+.006,z)
      }
    }
    points.needsUpdate=true
  }
  let count=0,changed=false
  function begin(dx:number,dz:number) {
    mesh.position.set(dx,0,dz)
    mesh.visible=false
    count=0
    changed=false
  }
  function draw(site:Site,run:Run,t:number,decision:number,until:number) {
    if(t<=run.launch || t>=until || decision<=run.launch) return
    const slot=slots[count],first=count++*rows*cols
    const {sweep,repeat}=run
    const mid=sweep[sweep.length>>1], p=world(site,mid.u,mid.v)
    if(drawn?.patchAt(p.x,p.z,14,slot.patch) || slot.path!==run) {
      lay(site,run,first)
      slot.path=run
      changed=true
    }
    const end=ease((until-t)/2)
    for(let i=0;i<rows;i++) {
      const at=sweep[i]?.time
      let strength=0
      if(at!==undefined) {
        const age=t-passage(run,decision,0,at)
        strength=ease(age/.16)*ease(1-age/20)
        if(repeat && decision>=run.stop) {
          const next=t-passage(run,decision,repeat,at)
          strength=Math.max(strength,ease(next/.16)*ease(1-next/20))
        }
        strength*=end*ease(Math.min(i,sweep.length-1-i)/3)*(.92+.08*Math.sin(1.7*i))
      }
      const base=first+i*cols
      colours.setW(base+1,strength*.26)
      colours.setW(base+2,strength*.53)
      colours.setW(base+3,strength*.31)
      if(strength>0) mesh.visible=true
    }
  }
  function finish() {
    if(changed) g.computeVertexNormals()
    if(!mesh.visible) return
    g.setDrawRange(0,count*(rows-1)*(cols-1)*6)
    uploadChanged(colours,count*rows*cols)
  }
  // The covered draw needs a normal attribute even before the first ride.
  g.setAttribute('normal',new T.BufferAttribute(new Float32Array(capacity*3),3))
  return {mesh,begin,draw,finish,dispose(){mesh.removeFromParent();g.dispose();retire(mesh);mat.dispose()}}
}
