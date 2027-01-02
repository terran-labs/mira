import { BufferAttribute, BufferGeometry, Float32BufferAttribute, type Vector3 } from 'three/webgpu'
import { attribute, cameraPosition, float, max, min, mix, positionWorld, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { packedNormals } from '../meshBuilder'
import type { ColonySite } from '../../riftTraffic/colony'

// These are the wall faces themselves. A bay has its own tangent,
// width in storey heights, and stable lamp and furnishing choices.
export function roomWalls(){
  const xyz:number[]=[], paint:number[]=[], indices:number[]=[]
  function wall(a:Vector3,b:Vector3,c:Vector3,d:Vector3,seed:number){
    const n=xyz.length/3
    const tangent=b.clone().sub(a).normalize()
    const aspect=a.distanceTo(b)/Math.max(.1,d.y-a.y)
    const id=(seed*73+19)%101
    for(const [j,p] of [a,b,c,d].entries()){
      xyz.push(p.x,p.y,p.z)
      // The four corners and the lamp id (0..100) fit exactly in paint.
      // The same three floats that fold a dome rib hold the room frame.
      paint.push(j===1||j===2?255:0,j>1?255:0,id,0)
      axes.push(tangent.x,tangent.z,aspect)
    }
    indices.push(n,n+1,n+2,n,n+2,n+3)
  }
  const axes:number[]=[]
  function geometry(){
    const g=new BufferGeometry()
    g.setAttribute('position',new Float32BufferAttribute(xyz,3))
    g.setAttribute('aPaint',new BufferAttribute(new Uint8Array(paint),4,true))
    g.setAttribute('folded',new Float32BufferAttribute(axes,3))
    g.setIndex(indices)
    g.computeVertexNormals()
    g.setAttribute('normal',new BufferAttribute(packedNormals(g.getAttribute('normal').array as Float32Array),4,true))
    return g
  }
  return {wall,geometry}
}

export function roomColour(night:ColonySite['materials']['night']){
  const paint=attribute('aPaint','vec4')
  const frameData=attribute('folded','vec3')
  const bay=vec4(paint.xy,frameData.z,paint.z.mul(255))
  const axis=frameData.xy
  const id=bay.w.round()
  const dark=night??float(0)
  const door=id.mod(4).equal(0)
  const span=bay.z.mul(door.select(.245,id.mod(3).mul(.046).add(.326))).max(.19)
  const sill=door.select(.04,.24)
  const height=door.select(.81,.49)
  const p=vec2(bay.x.sub(.5).mul(bay.z),bay.y.sub(sill))
  const radius=door.select(min(span,.38),.186)
  const q=vec2(p.x.abs().sub(span),max(p.y.sub(height),p.y.negate()))
  const rounded=q.add(radius)
  const edge=rounded.max(0).length().add(min(max(rounded.x,rounded.y),0)).sub(radius)
  const aa=bay.y.fwidth().clamp(.006,.13)
  const reveal=smoothstep(aa.negate(),aa,edge)
  const lip=smoothstep(aa.negate(),aa,edge.sub(.053))
  const wall=mix(vec3(.35,.146,.076),vec3(.14,.048,.025),dark).mul(bay.y.mul(.38).add(.7))
  const frame=mix(vec3(.031,.014,.01),wall,lip)
  // Cast the eye ray into a shallow room. A grazing eye sees the
  // jamb first and a head-on eye sees the lamp against the far wall.
  const view=cameraPosition.sub(positionWorld).normalize()
  const slope=vec2(view.xz.dot(axis),view.y).negate()
    .div(view.xz.dot(vec2(axis.y,axis.x.negate())).abs().max(.12))
  const extent=vec2(span,height.mul(.5))
  const local=p.sub(vec2(0,extent.y))
  const hit=extent.sub(local.mul(slope.sign())).div(slope.abs().max(.001))
  const z=min(min(hit.x,hit.y),.62).max(0)
  const uv=local.add(slope.mul(z)).div(extent).mul(.5).add(.5)
  const x=uv.x,y=uv.y
  const lamp=vec2(x.sub(id.mod(5).mul(.1).add(.3)).mul(1.6),y.sub(.81)).length()
  const pool=float(1).div(lamp.mul(lamp).mul(19).add(.36))
  const shelves=y.mul(4).fract().sub(.5).abs().lessThan(.072).and(x.greaterThan(.64))
  const stem=x.sub(.25).abs().lessThan(.015).and(y.lessThan(.38))
  const leaves=vec2(x.sub(.25),y.sub(.33)).length().lessThan(.11)
    .or(vec2(x.sub(.16),y.sub(.23)).length().lessThan(.075))
  const furnishing=id.mod(2).equal(0).select(shelves,stem.or(leaves))
  const mullion=p.x.div(span).abs().sub(.53).abs().mul(span)
  const bars=door.select(1,smoothstep(.014,aa.add(.03),mullion))
  const inside=pool.add(.14).mul(y.mul(.85).add(.15)).mul(smoothstep(0,.18,z))
    .mul(furnishing.select(.15,1)).mul(bars)
  const warm=mix(vec3(1,.34,.072),vec3(1,.68,.29),id.mod(7).div(6))
  const room=warm.mul(inside).mul(id.lessThan(24).select(.018,dark.mul(2.3).add(.14)))
  const reflection=vec3(.075,.118,.14).mul(view.y.abs().add(.4)).mul(float(1).sub(dark.mul(.87)))
  return mix(room.add(reflection),frame,reveal)
}
