import { Color, StreamDrawUsage, Float32BufferAttribute, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardNodeMaterial, Sphere, SphereGeometry } from 'three/webgpu'
import { attribute, cos as cosine, normalGeometry, uniform, vec3 } from 'three/tsl'
import { faunaRange } from '../../../../shared/faunaParams'
import { hotExposureNode } from '../../../vehicles/skins/hotExposure'
import { applyCurve } from '../../curve'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { Tissue, v, type Surface } from './tidalShapes'
import { danceAt, tidalSeats } from './tidalSeats'
import type { GeckoActor } from './geckoSocialRig'

const {sin,cos}=Math
const dyes = [0x4af8b0,0xff7474,0xad8aff,0x64cdff,0xffab41,0xe26bc2,0x89df54]
const cuffs = [0x29faff,0xff258f,0xbaff32,0xffb232]
const ink=0x171330, ice=0xefffff

/** One indexed miniature. The tail tapers through alternating dark bands,
 * the air sac joins the jaw and all four cuffs sit over the narrow wrists.
 * Dye is per instance, so lens, mouth, belly and jewellery keep their hues. */
function* miniature(near:boolean,mobile:boolean) {
  const t=new Tissue(near,mobile)
  const n=t.sample(10,6)
  const back=[
    [-1.03,.11,.22,.004],[-.88,.09,.19,.046],[-.73,.1,.09,.061],
    [-.56,.13,.02,.092],[-.39,.17,0,.13],[-.21,.2,0,.173],
    [-.04,.275,0,.178],[.09,.39,0,.151],[.16,.51,0,.137],[.24,.55,0,.02],
  ]
  t.rings(n,back.length,(j,a)=>{
    const [x,y,z,r]=back[j]
    const belly=cos(a)<-.45
    t.vertex(v(x-.45*r*cos(a),y+r*cos(a),z-r*sin(a)),belly?0xffd392:j%3?0xeaffef:0x7197b0,.48,belly?1:0)
  })
  function oval(x:number,y:number,z:number,w:number,h:number,d:number,col:number,l:number,band=1,tilt=0) {
    const rows=w>.14 ? t.sample(7,4) : 3
    t.rings(w>.1 ? n : t.sample(6,4),rows+1,(j,a)=>{
      const u=Math.PI*j/rows
      const r=j===rows ? 0 : sin(u), dx=w*cos(a)*r, dz=d*sin(a)*r
      t.vertex(v(x+dx*cos(tilt)+dz*sin(tilt),y-h*cos(u),z+dz*cos(tilt)-dx*sin(tilt)),col,l,band)
    },true)
  }
  oval(.238,.577,0,.284,.162,.23,0xffffff,.55,0)
  oval(.348,.524,0,.187,.08,.19,0xffcd83,.4)
  oval(.434,.53,0,.104,.013,.145,ink,.12)
  // Bridge and brow connect both lenses across the snout.
  t.stem([v(.395,.678,-.148),v(.452,.691,0),v(.395,.678,.148)],.022,ink,ink,.09,1,0,1,1)
  for(const s of [-1,1]) {
    const a=-s*.67
    t.stem([v(.493,.53,0),v(.46,.535,.099*s),v(.393,.549,.15*s)],.011,ink,ink,.06,1,0,1,.59)
    if (near && !mobile) oval(.482,.594,.056*s,.014,.01,.011,ink,.1)
    oval(.33,.667,s*.174,.052,.116,.157,0x0e1131,.12,1,a)
    oval(.357,.671,s*.201,.034,.105,.135,0x352180,.67,1,a)
    oval(.385,.704,s*.216,.018,.013,.104,0x20cbea,1.55,2,a)
    if (near) oval(.397,.71,s*.231,.012,.031,.012,ice,3,2)
    for(const e of [-1,1]) {
      const hand=e>0
      const socket=hand?v(.06,.36,s*.11):v(-.22,.179,s*.103)
      const elbow=hand?v(.025,.38,s*.337):v(-.38,.12,s*.254)
      const foot=hand?v(.178,.54+s*.066,s*.405):v(-.164,.041,s*.34)
      t.stem([socket,elbow,foot],.078,0xffffff,0xffffff,.47,0,0,1,.56)
      const wrist=foot.clone().lerp(elbow,.32)
      t.stem([wrist.clone().lerp(elbow,.15),wrist,foot.clone().lerp(elbow,.15)],
        .066,ink,cuffs[(hand?2:0)+(s>0?1:0)],4.3,2,0,1,1)
      oval(foot.x,foot.y,foot.z,.093,.045,.065,0xf2fff1,.56,0)
      if (near && !mobile) for(const i of [-1,0,1]) {
        const tip=foot.clone().add(v(.133-.022*i*i,hand?.068:-.02,i*.068))
        t.stem([foot,tip],.022,0xffffff,0xefffff,.48,0,0,1,.65)
      }
    }
  }
  return yield* t.geometry()
}

export function raveSkin() {
  const material=new MeshStandardNodeMaterial({name:'Tidal iridescence',roughness:.42})
  const tint=attribute<'vec4'>('raveTint','vec4')
  const light=uniform(0)
  const p=attribute<'vec4'>('response','vec4')
  const colour=attribute<'vec3'>('color','vec3').mul(p.x.lessThan(.5).select(tint.xyz,vec3(1)))
  const shimmer=cosine(light.add(tint.w)).mul(.56).add(1.23)
  const base=normalGeometry.y.mul(.4).add(1.03)
  material.colorNode=colour
  material.emissiveNode=colour.mul(p.z).mul(p.x.greaterThan(1.5).select(shimmer,base)).mul(hotExposureNode())
  material.maskNode=lodDitherKeep(uniform(1).onObjectUpdate(({object})=>Number(object?.userData.fade??1)))
  applyCurve(material)
  return { material,light }
}

// Only the active prefix changes. A culled batch may miss a draw, so
// replace any pending range before publishing the next pose.
function upload(attribute:InstancedBufferAttribute, count:number) {
  attribute.clearUpdateRanges()
  if (!count) return
  attribute.addUpdateRange(0,count*attribute.itemSize)
  attribute.needsUpdate=true
}

const tint=new Color(), pose=new Matrix4(), local=new Matrix4(), parent=new Matrix4()
export function* clubCast(near:boolean,mobile:boolean,roof:Surface[],sea:number,skin:ReturnType<typeof raveSkin>) {
  const seats=tidalSeats(roof,sea)
  const bodies=new InstancedMesh(yield* miniature(near,mobile),skin.material,seats.length)
  const dye=new InstancedBufferAttribute(new Float32Array(4*seats.length),4)
  bodies.geometry.setAttribute('raveTint',dye)
  seats.forEach((s,i)=>{
    tint.setHex(dyes[i%dyes.length])
    dye.setXYZW(i,tint.r,tint.g,tint.b,s.phase)
  })
  // The soloists use their real skeletons. One instanced cut stone takes
  // the proportions of a wraparound lens, its frame, a glint or a cuff.
  const cut=new SphereGeometry(1,near&&!mobile?8:5,3)
  const response=new Float32Array(4*cut.attributes.position.count)
  for(let i=0;i<response.length;i+=4) response.set([0,0,1,1],i)
  const gems=new InstancedMesh(cut,skin.material,32*14)
  const jewels=new InstancedBufferAttribute(new Float32Array(gems.count*4),4)
  const white=new Float32Array(3*cut.attributes.position.count).fill(1)
  cut.setAttribute('color',new Float32BufferAttribute(white,3))
  cut.setAttribute('response',new Float32BufferAttribute(response,4))
  cut.setAttribute('raveTint',jewels.setUsage(StreamDrawUsage))
  for (const m of [bodies,gems]) {
    m.instanceMatrix.setUsage(StreamDrawUsage)
    m.boundingSphere=new Sphere(v(0,3,0),21)
    m.name=m===bodies?'Tidal dancers':'Tidal shades and cuffs'
  }
  function gem(x:number,y:number,z:number,w:number,h:number,d:number,angle:number,col:number,light:number) {
    local.makeRotationY(angle).scale(size.set(w,h,d)).setPosition(x,y,z).premultiply(pose)
    tint.setHex(col).multiplyScalar(light)
    jewels.setXYZW(gems.count,tint.r,tint.g,tint.b,0)
    gems.setMatrixAt(gems.count++,local)
  }
  const size=v(1,1,1), inverse=new Matrix4()
  function update(beat:number,actors:GeckoActor[],frame:Matrix4) {
    skin.light.value=(beat%1)*2*Math.PI
    const fraction=Math.min(1,faunaRange.value)*(near?1:.56)
    bodies.count=Math.round(seats.length*fraction)
    for (let i=0;i<bodies.count;i++) {
      const seat=seats[i]
      if(seat.parent>=0) bodies.getMatrixAt(seat.parent,parent)
      bodies.setMatrixAt(i,danceAt(seat,beat,seat.parent>=0?parent:undefined))
    }
    upload(bodies.instanceMatrix,bodies.count)
    inverse.copy(frame).invert()
    gems.count=0
    let index=0
    for(const actor of actors) {
      actor.root.updateMatrixWorld(true)
      pose.multiplyMatrices(inverse,actor.skull.matrixWorld)
      gem(.285,.033,0,.016,.018,.134,0,ink,1)
      for(const side of [-1,1]) {
        const a=-side*.91
        gem(.197,.033,.171*side,.045,.116,.146,a,ink,1)
        gem(.215,.037,.192*side,.034,.097,.128,a,0x4223ad,.59)
        gem(.235,.069,.213*side,.014,.017,.092,a,cuffs[index%4],1.24)
        gem(.244,.073,.216*side,.015,.039,.011,a,ice,2.44)
      }
      const flash=2.2+1.08*cos(beat*2*Math.PI+index)
      for(const leg of actor.legs) {
        pose.multiplyMatrices(inverse,leg.foot.matrixWorld)
        gem(-leg.end*.037,.022,-leg.side*.006,.034,.068,.069,0,cuffs[index++%4],flash)
      }
      index++
    }
    upload(gems.instanceMatrix,gems.count)
    upload(jewels,gems.count)
  }
  return { bodies,gems,update }
}
