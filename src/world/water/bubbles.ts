import { registerAcrossWater, unregisterAcrossWater } from './acrossSurface'
import { cachedDrapedRivers, drapedRivers } from './falls'
import { cutCockpit, isInsideActiveCockpit, outsideCockpit, syncCutout } from './vehicleCutout'
import * as T from 'three/webgpu'
import { Fn, If, attribute, float, positionWorld, select, smoothstep, uv, vec2, vec3, vec4 } from 'three/tsl'
import { worldGravity } from '../../../shared/params'
import { graphicsLevel } from '../../core/quality'
import { seaLevel } from '../seaLevel'
import { findDrops, type LavaFeatures } from '../terrain/lava'
import { defaultLiquid } from '../terrain/inlandLiquid'
import type { Terrain } from '../Terrain'

/** A bubble's one colour, linear: pale water-blue air. Its rim takes this, its highlight is white. */
export const BUBBLE_TINT:readonly [number,number,number]=[.55,.78,.9]
/**
 * How much a bubble catches the light from above, 0 to 1: bright near the surface, a dim rim
 * below 14 m. A vent's bubbles carry their own. Never negative: a negative value once meant a
 * glowing orb in place of the bubble (issue 390), and nothing draws one now.
 */
export function bubbleGlint(depth:number,vent=false):number {
  if(vent)return .78
  return depth>14?0:Math.exp(-Math.max(0,depth)*(1/1.5))
}
export interface Bubble { vent?:boolean; vehicle?:boolean; plunge?:boolean; x:number; y:number; z:number; radius:number; age:number; life:number; speed:number; phase:number; drift:number; top?:number; vx?:number; vy?:number; vz?:number; ax?:number; ay?:number; az?:number; jetTime?:number }
export interface PlungePoolSite { x:number; y:number; z:number; height:number; width:number; dirX:number; dirZ:number }
type Water = Pick<Terrain, 'heightAt'|'liquidHeightAt'|'liquidKindAt'>
type PlungeTerrainData = { lava: LavaFeatures; settings: { kind: number; dry: number; riverSeating?: number; landlocked?: number } }
// A lively stream of bubbles off big submerged vehicles (and multiple vehicles underwater)
// needs generous headroom at medium/high quality (#522), while ambient bubbles stay sparse.
const capacities=[24,112,240]
const ambientCapacities=[16,40,64]
export const bubbleCapacity = (tier:number) => capacities[Math.max(0,Math.min(2,Math.round(tier)))]
export const bubbleAmbientCapacity = (tier:number) => ambientCapacities[Math.max(0,Math.min(2,Math.round(tier)))]
/** Waterfall plunge bubbles are capped at 50% of active capacity so vehicle trails, breath, and vents never starve (#1657). */
export const bubblePlungeCapacity = (capacity:number) => Math.floor(Math.max(0,capacity)*0.5)
/** The batch is sized once for the largest tier; a tier change only changes how many are live. */
export const bubbleBatchCapacity = capacities[2]
/** Small bubbles rise slower: roughly terminal velocity for millimetre to centimetre bubbles. */
export const bubbleRiseSpeed = (radius:number) => .18+Math.min(.5,radius*9)

/** Impact speed (m/s) of a waterfall stream plunging from `dropHeight` metres under `gravity`. */
export function plungeImpactSpeed(dropHeight:number,gravity=9.81,lipSpeed=1.2):number {
  const h=Number.isFinite(dropHeight)&&dropHeight>0?dropHeight:0
  const g=Number.isFinite(gravity)&&gravity>0?gravity:9.81
  const v0=Number.isFinite(lipSpeed)&&lipSpeed>0?lipSpeed:0
  return Math.sqrt(v0*v0+2*g*h)
}

/**
 * Submerged bubble entrainment depth (metres) beneath a waterfall plunge footprint (#1657).
 * Scales monotonically with drop height / impact speed and stays strictly above the pool bed.
 */
export function plungeEntrainmentDepth(dropHeight:number,poolDepth:number,gravity=9.81):number {
  if(!Number.isFinite(poolDepth)||poolDepth<=0.25)return 0
  const h=Number.isFinite(dropHeight)&&dropHeight>0?dropHeight:0
  const speed=plungeImpactSpeed(h,gravity)
  const raw=Math.max(0.45,Math.min(9.0,0.42*Math.sqrt(h)+0.18*speed))
  return Math.max(0,Math.min(poolDepth-0.15,raw))
}

/**
 * Closed-form damped capillary spheroid axes `(x, y)` for a rising gas bubble (#1657).
 * Larger bubbles flatten into volume-conserving oblate spheroids (`x > 1 > y`, `x^2 * y ~= 1`)
 * with damped mode-2 capillary wobble; tiny bubbles stay nearly spherical. Strictly finite and bounded.
 */
export function capillarySpheroidAxes(radius:number,age:number,phase:number,riseSpeed=bubbleRiseSpeed(radius)):{x:number;y:number} {
  const r=Number.isFinite(radius)&&radius>0?radius:0.02
  const t=Number.isFinite(age)&&age>0?age:0
  const ph=Number.isFinite(phase)?phase:0
  const v=Number.isFinite(riseSpeed)&&riseSpeed>0?riseSpeed:0.25
  // Equilibrium oblateness grows with bubble radius and rise speed (Weber/Eotvos regime).
  const oblate=Math.min(0.32,Math.max(0,(r-0.014)*4.6)*(0.75+Math.min(0.45,v*0.55)))
  const baseY=1-oblate
  // Damped mode-2 capillary oscillation: smaller bubbles oscillate faster, amplitude decays with age.
  const freq=Math.min(20,Math.max(7.5,7.2+0.15/Math.max(r,0.012)))
  const damp=0.42+0.58*Math.exp(-t*0.65)
  const amp=Math.min(0.14,Math.max(0.015,(r-0.008)*2.4))*damp
  const sy=Math.max(0.62,Math.min(1.16,baseY+Math.sin(ph+t*freq)*amp))
  const sx=Math.max(0.86,Math.min(1.34,1/Math.sqrt(sy)))
  return {x:sx,y:sy}
}

/** The bubbles in the world now, for whatever breathes in it. */
let live: UnderwaterBubbles | null = null
/** A driver breathing out under water at a point: `count` small bubbles, if any water effects are running. */
export function exhaleBubbles(x:number,y:number,z:number,count:number):void { live?.breath(x,y,z,count) }

/** Bounded CPU lifecycle; water queries pop each bubble at the actual moving surface. */
export class BubbleField {
  readonly particles:Bubble[]=[]
  private readonly pool:Bubble[]=[]
  private carry=0
  private seed=731
  private stepCount=0
  private lastDragDt=-1
  private cachedDrag=1
  private last={x:Infinity,y:Infinity,z:Infinity}
  private random(){this.seed=(Math.imul(this.seed,1664525)+1013904223)>>>0;return this.seed*(1/4294967296)}
  /** Optional spatial exclusion predicate (e.g. active CockpitVolume cutout, #534). */
  exclude?:(x:number,y:number,z:number,radius:number)=>boolean
  private alloc(x:number,y:number,z:number,radius:number,life:number,speed:number,phase:number,drift:number,top?:number):Bubble{
    const b=this.pool.pop()
    if(b){
      b.x=x;b.y=y;b.z=z;b.radius=radius;b.age=0;b.life=life;b.speed=speed;b.phase=phase;b.drift=drift;b.top=top
      b.vent=false
      b.vehicle=false
      b.plunge=false
      b.vx=b.vy=b.vz=b.ax=b.ay=b.az=b.jetTime=undefined
      return b
    }
    return {x,y,z,radius,age:0,life,speed,phase,drift,top}
  }
  clear(){
    for(let i=0;i<this.particles.length;i++)this.pool.push(this.particles[i])
    this.particles.length=0;this.carry=0;this.last.x=this.last.y=this.last.z=Infinity
  }
  /** Spawn up to `count` bubbles round a point (a submerged, moving vehicle), within capacity. */
  emit(x:number,y:number,z:number,count:number,spread:number,water:Water,capacity:number,vent=false,radiusScale=1,vehicle=false){
    if(!Number.isFinite(x+y+z+spread)||!(count>0))return
    const rScale=Number.isFinite(radiusScale)&&radiusScale>0?radiusScale:1
    for(let i=0;i<count&&this.particles.length<capacity;i++){
      const px=x+(this.random()-.5)*spread,pz=z+(this.random()-.5)*spread,py=y+(this.random()-.5)*spread*.5,radius=(.012+this.random()*this.random()*.05)*rScale
      if(this.exclude?.(px,py,pz,radius))continue
      if(water.liquidKindAt?.(px,pz)!=='water')continue
      const top=water.liquidHeightAt?.(px,pz)??-Infinity
      if(py-radius<=water.heightAt(px,pz)||py+radius>=top)continue
      const bubble=this.alloc(px,py,pz,radius,2.2+this.random()*3.2,bubbleRiseSpeed(radius),this.random()*Math.PI*2,.04+this.random()*.08,top)
      if (vent) {
        bubble.vent=true
        bubble.speed=1.05+0.65*this.random()
        bubble.life=4+3*this.random()
        bubble.radius*=1.8
      } else if (vehicle) {
        bubble.vehicle=true
      }
      this.particles.push(bubble)
    }
  }
  /** Spawn slipstream bubbles near a thruster nozzle that accelerate along `(dx, dy, dz)`. */
  emitJet(x:number,y:number,z:number,dx:number,dy:number,dz:number,power:number,spread:number,water:Water,capacity:number){
    if(this.particles.length>=capacity||!Number.isFinite(x+y+z+dx+dy+dz+power+spread))return
    const px=x+(this.random()-.5)*spread,pz=z+(this.random()-.5)*spread,py=y+(this.random()-.5)*spread*.5,radius=.012+this.random()*this.random()*.05
    if(this.exclude?.(px,py,pz,radius))return
    if(water.liquidKindAt?.(px,pz)!=='water')return
    const top=water.liquidHeightAt?.(px,pz)??-Infinity
    if(py-radius<=water.heightAt(px,pz)||py+radius>=top)return
    const v0=.55,acc=5.5+3.5*Math.min(2,Math.max(0,power))
    const b=this.alloc(px,py,pz,radius,2+this.random()*3,bubbleRiseSpeed(radius),this.random()*Math.PI*2,.04+this.random()*.08,top)
    b.vehicle=true
    b.vx=dx*v0;b.vy=dy*v0;b.vz=dz*v0;b.ax=dx*acc;b.ay=dy*acc;b.az=dz*acc;b.jetTime=.55
    this.particles.push(b)
  }
  /**
   * Entrain aerated plunge-pool bubbles tightly inside the submerged impact column at a waterfall foot (#1657).
   * Strictly bounded to `<= 50%` of `capacity` across all falls combined so submerged vehicles, breath,
   * and vents keep their full headroom.
   */
  emitPlunge(
    x:number,surfaceY:number,z:number,dropHeight:number,width:number,dirX:number,dirZ:number,
    count:number,water:Water,capacity:number,gravity=9.81,
  ){
    if(!Number.isFinite(x+surfaceY+z+dropHeight+width+dirX+dirZ)||!(count>0)||!(dropHeight>0))return
    const maxPlunge=bubblePlungeCapacity(capacity)
    if(maxPlunge<=0)return
    let livePlunge=0
    for(let i=0;i<this.particles.length;i++)if(this.particles[i].plunge)livePlunge++
    const budget=Math.min(count,maxPlunge-livePlunge,capacity-this.particles.length)
    if(budget<=0)return
    const dLen=Math.hypot(dirX,dirZ)
    const ux=dLen>1e-4?dirX/dLen:1,uz=dLen>1e-4?dirZ/dLen:0
    const perpX=-uz,perpZ=ux
    const span=Math.max(1.2,Math.min(12,width))
    const coreWidth=Math.min(span*0.48,2.8)
    const coreLength=Math.min(2.2,span*0.30+0.9)
    const impactSpeed=plungeImpactSpeed(dropHeight,gravity)
    let emitted=0
    for(let i=0;i<budget&&this.particles.length<capacity&&livePlunge+emitted<maxPlunge;i++){
      const across=(this.random()-.5)*coreWidth
      const forward=0.3+this.random()*coreLength
      const px=x+perpX*across+ux*forward,pz=z+perpZ*across+uz*forward
      if(water.liquidKindAt?.(px,pz)!=='water')continue
      const top=water.liquidHeightAt?.(px,pz)??surfaceY
      if(!Number.isFinite(top))continue
      const bed=water.heightAt(px,pz)
      const poolDepth=top-bed
      const maxPen=plungeEntrainmentDepth(dropHeight,poolDepth,gravity)
      if(maxPen<=0.1)continue
      const radius=0.042+Math.pow(this.random(),1.15)*0.095
      // Seed bubbles right inside the churning vertical impact column below the waterfall foot.
      const depthBias=0.12+this.random()*Math.min(maxPen*0.65,2.4)
      const py=Math.max(bed+radius+0.05,Math.min(top-radius-0.06,top-depthBias))
      if(py-radius<=bed||py+radius>=top)continue
      if(this.exclude?.(px,py,pz,radius))continue
      const swirlAngle=this.random()*Math.PI*2
      const radialPush=(0.25+0.70*this.random())*Math.min(1.6,0.14*impactSpeed)
      const forwardPush=(0.30+0.65*this.random())*Math.min(1.8,0.15*impactSpeed)
      // Strong downward plunge momentum keeps the aerated column dense before buoyancy carries it up.
      const depthScale=Math.min(1,maxPen/3.0)
      const plungeVy=-impactSpeed*(0.36+0.30*this.random())*depthScale
      const b=this.alloc(
        px,py,pz,radius,
        2.0+this.random()*2.4,
        bubbleRiseSpeed(radius)*(1.05+0.25*this.random()),
        this.random()*Math.PI*2,
        0.04+this.random()*0.08,
        top,
      )
      b.plunge=true
      b.vx=ux*forwardPush+Math.cos(swirlAngle)*radialPush
      b.vy=plungeVy
      b.vz=uz*forwardPush+Math.sin(swirlAngle)*radialPush
      this.particles.push(b)
      emitted++
    }
  }
  step(dt:number,eye:{x:number;y:number;z:number},water:Water,capacity:number,enabled=true,split=false,knownSurface?:number,ambientCapacity=capacity){
    if(!enabled){if(this.particles.length)this.clear();return}
    if(!Number.isFinite(eye.x+eye.y+eye.z))return
    let surface:number
    if(knownSurface!==undefined){
      if(!Number.isFinite(knownSurface)){if(this.particles.length)this.clear();return}
      surface=knownSurface
    }else{
      if(water.liquidKindAt?.(eye.x,eye.z)!=='water'){if(this.particles.length)this.clear();return}
      surface=water.liquidHeightAt?.(eye.x,eye.z)??-Infinity
    }
    if(!split&&!(eye.y<surface)){if(this.particles.length)this.clear();return}
    const ldx=eye.x-this.last.x,ldy=eye.y-this.last.y,ldz=eye.z-this.last.z
    if(ldx*ldx+ldy*ldy+ldz*ldz>400)this.clear()
    this.last.x=eye.x;this.last.y=eye.y;this.last.z=eye.z
    dt=Number.isFinite(dt)?Math.max(0,Math.min(.1,dt)):0
    let drag=-1
    const stepIdx=++this.stepCount
    const particles=this.particles
    const ambCap=Math.min(capacity,ambientCapacity)
    const plungeCap=bubblePlungeCapacity(capacity)
    let used=0,ambUsed=0,plungeUsed=0
    for(let i=0;i<particles.length;i++){
      const p=particles[i]
      // Rise with a helical wobble: real bubbles of this size zigzag as they climb.
      p.age+=dt
      if(p.age>=p.life){this.pool.push(p);continue}
      p.y+=p.speed*dt
      if(p.vx!==undefined&&p.vy!==undefined&&p.vz!==undefined){
        if(p.jetTime&&p.jetTime>0){
          const accelStep=Math.min(dt,p.jetTime)
          p.vx+=(p.ax??0)*accelStep;p.vy+=(p.ay??0)*accelStep;p.vz+=(p.az??0)*accelStep
          p.jetTime-=accelStep
        }else{
          if(drag<0){
            if(dt<=0)drag=1
            else{
              if(dt!==this.lastDragDt){this.lastDragDt=dt;this.cachedDrag=Math.exp(-dt*4.5)}
              drag=this.cachedDrag
            }
          }
          p.vx*=drag;p.vy*=drag;p.vz*=drag
        }
        p.x+=p.vx*dt;p.y+=p.vy*dt;p.z+=p.vz*dt
        // Keep downward-plunging waterfall bubbles from penetrating the submerged pool bed.
        if(p.plunge&&p.vy<0){
          const floor=water.heightAt(p.x,p.z)+p.radius+0.05
          if(p.y<floor){p.y=floor;p.vy=Math.abs(p.vy)*0.18}
        }
      }
      const w=p.phase+p.age*(5+p.radius*40)
      const wobble=dt*3*p.drift
      p.x+=Math.cos(w)*wobble;p.z+=Math.sin(w)*wobble
      const ex=p.x-eye.x,ey=p.y-eye.y,ez=p.z-eye.z
      const maxDistSq=p.vent ? 3600 : p.plunge ? 1296 : p.vehicle ? 784 : 144
      if(ex*ex+ey*ey+ez*ez>maxDistSq){this.pool.push(p);continue}
      if(this.exclude?.(p.x,p.y,p.z,p.radius)){this.pool.push(p);continue}
      // Refresh wave surface every step within 3.5 m of the surface (or when dt === 0),
      // and stagger deep-bubble refreshes 1-in-16 frames to cut CPU wave/Perlin lookups by ~94%.
      const needSurface=p.top===undefined||dt===0||p.y+p.radius>=p.top-3.5||((stepIdx+i)&15)===0
      if(needSurface){
        if(water.liquidKindAt?.(p.x,p.z)!=='water'){this.pool.push(p);continue}
        const top=water.liquidHeightAt?.(p.x,p.z)??-Infinity
        if(p.y+p.radius>=top){this.pool.push(p);continue}
        p.top=top
      }
      const isAmbient=!p.vehicle&&!p.vent&&!p.plunge
      const isPlunge=p.plunge===true
      if(used<capacity&&(!isAmbient||ambUsed<ambCap)&&(!isPlunge||plungeUsed<plungeCap)){
        particles[used++]=p
        if(isAmbient)ambUsed++
        if(isPlunge)plungeUsed++
      }else this.pool.push(p)
    }
    particles.length=used
    // Ambient bubbles are sparse: most of the budget is for trails behind moving vehicles.
    this.carry+=dt*ambCap*(1/4.5)
    while(this.carry>=1){
      this.carry--
      if(particles.length>=capacity||ambUsed>=ambCap)continue
      const x=eye.x+(this.random()-.5)*12,z=eye.z+(this.random()-.5)*12
      const y=eye.y-.3-this.random()*3,radius=.01+this.random()*this.random()*.035
      if(this.exclude?.(x,y,z,radius))continue
      if(water.liquidKindAt?.(x,z)!=='water')continue
      const top=water.liquidHeightAt?.(x,z)??-Infinity
      if(y-radius<=water.heightAt(x,z)||y+radius>=top)continue
      particles.push(this.alloc(x,y,z,radius,3+this.random()*3,bubbleRiseSpeed(radius),this.random()*Math.PI*2,.03+this.random()*.06,top))
      ambUsed++
    }
  }
}

/**
 * One generated billboard batch, allocated once at construction at the largest tier's size
 * and kept in the scene with no live instances, so its pipeline compiles with everything
 * else at load (three creates the pipeline even for an instance count of 0) and no dive or
 * tier change ever builds one. No textures.
 */
export class UnderwaterBubbles {
  readonly field=new BubbleField()
  readonly mesh:T.Mesh<T.InstancedBufferGeometry,T.SpriteNodeMaterial>
  readonly capacity=bubbleBatchCapacity
  private readonly posAttr:T.InstancedBufferAttribute
  private readonly lookAttr:T.InstancedBufferAttribute
  private unsubscribe: (()=>void)|undefined
  private warmed = false
  private plungeSites: PlungePoolSite[] | null = null
  private plungeSource: PlungeTerrainData | null = null
  private plungeCarry = 0
  private readonly nearbyPool: { site: PlungePoolSite | null; wx: number; wz: number; d2: number }[] = []
  constructor(private scene:T.Scene,private terrain:Water & Pick<Terrain,"hasInlandWater"|"onRegenerate"|"regeneratedByReshape"|"thermalVentSites"|"size"|"wrapSize"> & { data?: PlungeTerrainData },private camera:T.Camera){
    this.unsubscribe=terrain.onRegenerate?.(()=>{
      this.plungeSites=null;this.plungeSource=null
      if(!terrain.regeneratedByReshape?.())this.clear()
    })
    this.field.exclude=isInsideActiveCockpit
    live=this
    const plane=new T.PlaneGeometry(1,1),g=new T.InstancedBufferGeometry().copy(plane as unknown as T.InstancedBufferGeometry);plane.dispose()
    this.posAttr=new T.InstancedBufferAttribute(new Float32Array(this.capacity*3),3).setUsage(T.StreamDrawUsage)
    // scaleX, scaleY (closed-form capillary spheroid axes), fade, glint.
    this.lookAttr=new T.InstancedBufferAttribute(new Float32Array(this.capacity*4),4).setUsage(T.StreamDrawUsage)
    g.setAttribute('bubblePosition',this.posAttr)
    g.setAttribute('bubbleLook',this.lookAttr)
    g.instanceCount=0
    // scaleX, scaleY, signedFade (< 0 marks waterfall plunge bubbles), glint.
    // Non-plunge bubbles (vehicle trails, breath, vents, ambient) keep bit-for-bit original shading
    // with zero extra vertex buffers, varyings, or samplers (#1657).
    const look=attribute('bubbleLook','vec4')
    const glint=look.w.max(0).toVar(),rawFade=look.z,fade=rawFade.abs().toVar()
    const isPlunge=rawFade.lessThan(0)
    const tintGain=select(isPlunge,glint.mul(.62).add(.42).negate(),glint.mul(.6).add(.4))
    const vGain=vec4(
      tintGain,
      select(isPlunge,glint.mul(.95).add(.20),glint.mul(.9).add(.15)),
      select(isPlunge,glint.mul(.50).add(.32),glint.mul(.35).add(.3)).mul(fade),
      select(isPlunge,glint.mul(.62).add(.28),glint.mul(.5).add(.25)).mul(fade),
    ).toVarying('vBubbleGain')
    const hermite = (x: T.Node<'float'>, lo: number, invSpan: number): T.Node<'float'> => smoothstep(lo, lo + 1 / invSpan, x)
    const invHermite = (x: T.Node<'float'>, hi: number, invSpan: number): T.Node<'float'> => float(1).sub(smoothstep(hi - 1 / invSpan, hi, x))
    const shade=Fn(()=>{
      const out=vec4(0,0,0,0).toVar()
      const p=uv().mul(2).sub(1).toVar()
      const d2=p.dot(p).toVar()
      If(d2.lessThan(1),()=>{
        {
          const ring=float(0).toVar()
          If(d2.greaterThan(0.36),()=>{
            const r=d2.sqrt().toVar()
            // Rise [0.6, 0.86] and fall [0.86, 1.0] meet at r = 0.86 (d2 = 0.7396) without overlapping.
            If(d2.lessThan(0.7396),()=>{
              ring.assign(hermite(r,0.6,1/0.26))
            }).Else(()=>{
              ring.assign(invHermite(r,1,1/0.14))
            })
          })
          const hlD=p.sub(vec2(-.3,.36)).toVar()
          const hlD2=hlD.dot(hlD).toVar()
          const highlight=float(0).toVar()
          If(hlD2.lessThan(0.09),()=>{
            If(hlD2.lessThanEqual(0.0004),()=>{
              highlight.assign(1)
            }).Else(()=>{
              highlight.assign(invHermite(hlD2.sqrt(),0.3,1/0.28))
            })
          })
          const sheen=select(vGain.x.lessThan(0),float(1).sub(d2).mul(0.22),float(0))
          const body=ring.add(sheen)
          If(body.add(highlight).greaterThan(0),()=>{
            const rgb=vec3(...BUBBLE_TINT).mul(vGain.x.abs()).add(highlight.mul(vGain.y))
            const alpha=body.mul(vGain.z).add(highlight.mul(vGain.w)).min(0.95)
            out.assign(vec4(rgb,alpha))
          })
        }
      })
      return out
    })().toVar()
    const material=new T.SpriteNodeMaterial({transparent:true,depthWrite:false})
    const bubblePos=attribute('bubblePosition','vec3')
    material.positionNode=bubblePos
    // Collapse any bubble whose centre/radius overlaps the active closed CockpitVolume (#534).
    const outside=outsideCockpit(bubblePos,look.x.max(look.y).mul(0.5))
    material.scaleNode=vec2(look.x.mul(outside),look.y.mul(outside))
    material.colorNode=cutCockpit(shade.xyz,positionWorld)
    material.opacityNode=shade.w
    this.mesh=new T.Mesh(g,material);this.mesh.name='underwater-bubbles';this.mesh.frustumCulled=false
    this.mesh.onBeforeRender=()=>{this.warmed=true}
    registerAcrossWater(this.mesh, "below")
    this.scene.add(this.mesh)
  }
  clear(){this.field.clear();this.plungeCarry=0;this.mesh.geometry.instanceCount=0;if(this.warmed)this.mesh.visible=false}
  /** Trail from a submerged vehicle: denser the faster it moves. */
  /** A breath let out at a point: a few bubbles in a tight cluster, only near enough to the eye to be seen. */
  breath(x:number,y:number,z:number,count:number){
    if(!Number.isFinite(x+y+z)||!(count>0))return
    const e=this.camera.position,size=this.terrain.wrapSize??this.terrain.size,halfSize=size*0.5,invSize=size>0?1/size:0
    const rawX=x-e.x,rawZ=z-e.z
    const wx=(rawX<=halfSize&&rawX>=-halfSize)||!(invSize>0)?x:x-Math.round(rawX*invSize)*size
    const wz=(rawZ<=halfSize&&rawZ>=-halfSize)||!(invSize>0)?z:z-Math.round(rawZ*invSize)*size
    const dx=wx-e.x,dy=y-e.y,dz=wz-e.z
    if(dx*dx+dy*dy+dz*dz<196)this.field.emit(wx,y,wz,count,.07,this.terrain,bubbleCapacity(graphicsLevel.value))
  }
  trail(x:number,y:number,z:number,speed:number,dt:number){
    if(!Number.isFinite(speed)||!Number.isFinite(dt))return
    const capacity=bubbleCapacity(graphicsLevel.value)
    const rate=Math.min(1,Math.max(0,speed)*.125)*capacity*.9
    this.trailCarry+=rate*Math.max(0,Math.min(.1,dt))
    const n=Math.floor(this.trailCarry);this.trailCarry-=n
    if(n>0)this.field.emit(x,y,z,n,1.4,this.terrain,capacity,false,1.25,true)
  }
  /** Emit vehicle-driven underwater bubbles (wheels, hull wake, entry bursts, #522). */
  vehicleBurst(x:number,y:number,z:number,count:number,spread:number,radiusScale=1.25){
    if(count<=0)return
    this.field.emit(x,y,z,count,spread,this.terrain,bubbleCapacity(graphicsLevel.value),false,radiusScale,true)
  }
  private ventPulse=0
  private ventCarry=0
  fissures(dt:number) {
    if(!Number.isFinite(dt)||dt<=0)return
    this.ventCarry+=Math.min(.1,dt)*7
    const count=Math.floor(this.ventCarry)
    if (!count) return
    this.ventCarry-=count
    this.ventPulse=(this.ventPulse+1)%4
    const eye=this.camera.position,size=this.terrain.wrapSize??this.terrain.size,halfSize=size*0.5,invSize=size>0&&Number.isFinite(size)?1/size:0
    const sites=this.terrain.thermalVentSites?.()
    if(!sites||sites.length===0||!Number.isFinite(eye.x+eye.y+eye.z))return
    const capacity=bubbleCapacity(graphicsLevel.value)
    const offset=this.ventPulse===1 ? -1.5 : this.ventPulse===3 ? 1.8 : 0
    for(let i=0;i<sites.length;i++) {
      const site=sites[i]
      const dsx=site.x-eye.x,dsz=site.z-eye.z
      const x=!(invSize>0)||(dsx<halfSize&&dsx>=-halfSize)?site.x:site.x-size*Math.floor(dsx*invSize+0.5)
      const z=!(invSize>0)||(dsz<halfSize&&dsz>=-halfSize)?site.z:site.z-size*Math.floor(dsz*invSize+0.5)
      const dx=eye.x-x,dz=eye.z-z,dy=eye.y-site.y-site.height
      if(dx*dx+dz*dz+dy*dy>3025) continue
      let px=x,pz=z,y=site.y+site.height
      if(offset!==0){
        const angle=site.height*3
        px=x+Math.cos(angle)*offset;pz=z+Math.sin(angle)*offset
        y=this.terrain.heightAt(px,pz)+site.height*0.38
      }
      this.field.emit(px,y,pz,count,0.45,this.terrain,capacity,true)
    }
  }
  private trailCarry=0
  /**
   * Bubbles shed along a submerged thruster's jet (thrusterOutlets.ts): from its exit at
   * (x, y, z) along the unit direction (dx, dy, dz) out to `reach` metres, more the harder it
   * pushes. They then rise and pop like any other.
   */
  jet(x:number,y:number,z:number,dx:number,dy:number,dz:number,reach:number,power:number,dt:number){
    if(!Number.isFinite(x+y+z+dx+dy+dz+reach+power+dt))return
    const capacity=bubbleCapacity(graphicsLevel.value)
    this.jetCarry+=Math.max(0,Math.min(2,power))*capacity*.4*Math.max(0,Math.min(.1,dt))
    while(this.jetCarry>=1){
      this.jetCarry--
      this.jetSeed=(Math.imul(this.jetSeed,1664525)+1013904223)>>>0
      const u=this.jetSeed*(1/4294967296),t=u*u*.25,d=reach*t
      this.field.emitJet(x+dx*d,y+dy*d,z+dz*d,dx,dy,dz,power,.12+.2*t,this.terrain,capacity)
    }
  }
  private jetCarry=0
  private jetSeed=977
  private resolvePlungeSites():PlungePoolSite[] {
    const data=this.terrain.data
    if(!data||!data.lava||data.settings.dry>0||this.terrain.hasInlandWater?.()===false||data.lava.rivers.length===0)return []
    if(this.plungeSites&&this.plungeSource===data)return this.plungeSites
    const sea=data.settings.landlocked ? -Infinity : seaLevel()
    const seated=!!data.settings.riverSeating
    const draped=cachedDrapedRivers(data.lava,sea,seated)??drapedRivers(data.lava,this.terrain,sea,seated)
    const sites:PlungePoolSite[]=[]
    for(let ri=0;ri<draped.length;ri++){
      const pts=draped[ri],river=data.lava.rivers[ri]
      if(!river||pts.length<2||(river.liquid??defaultLiquid(data.settings))==='lava')continue
      const drops=findDrops(pts)
      for(let di=0;di<drops.length;di++){
        const s=drops[di].steepest
        if(!s||s.height<2)continue
        const lip=pts[Math.min(pts.length-1,Math.max(0,s.start))]
        const foot=pts[Math.min(pts.length-1,Math.max(0,s.end))]
        const dx=foot.x-lip.x,dz=foot.z-lip.z,len=Math.hypot(dx,dz)
        sites.push({
          x:foot.x,y:foot.y,z:foot.z,
          height:s.height,width:river.width,
          dirX:len>1e-4?dx/len:1,dirZ:len>1e-4?dz/len:0,
        })
      }
    }
    this.plungeSites=sites;this.plungeSource=data
    return sites
  }
  /** Emit aerated plunge-pool bubble curtains beneath nearby waterfalls while underwater/split-view (#1657). */
  plungePools(dt:number){
    if(!Number.isFinite(dt)||dt<=0)return
    const eye=this.camera.position
    if(!Number.isFinite(eye.x+eye.y+eye.z))return
    const sites=this.resolvePlungeSites()
    if(sites.length===0)return
    const capacity=bubbleCapacity(graphicsLevel.value)
    const maxPlunge=bubblePlungeCapacity(capacity)
    if(maxPlunge<=0)return
    let livePlunge=0
    const particles=this.field.particles
    for(let i=0;i<particles.length;i++)if(particles[i].plunge)livePlunge++
    const remaining=maxPlunge-livePlunge
    if(remaining<=0){this.plungeCarry=0;return}
    const size=this.terrain.wrapSize??this.terrain.size,halfSize=size*0.5,invSize=size>0&&Number.isFinite(size)?1/size:0
    const pool=this.nearbyPool
    let nearbyCount=0
    for(let i=0;i<sites.length;i++){
      const site=sites[i]
      const dsx=site.x-eye.x,dsz=site.z-eye.z
      const wx=!(invSize>0)||(dsx<halfSize&&dsx>=-halfSize)?site.x:site.x-size*Math.floor(dsx*invSize+0.5)
      const wz=!(invSize>0)||(dsz<halfSize&&dsz>=-halfSize)?site.z:site.z-size*Math.floor(dsz*invSize+0.5)
      const dx=eye.x-wx,dz=eye.z-wz,dy=eye.y-site.y
      const d2=dx*dx+dz*dz+dy*dy
      if(d2<=1764){
        let slot=pool[nearbyCount]
        if(!slot)pool[nearbyCount]=slot={site:null,wx:0,wz:0,d2:0}
        slot.site=site;slot.wx=wx;slot.wz=wz;slot.d2=d2
        nearbyCount++
      }
    }
    if(nearbyCount===0)return
    const rate=Math.max(14,maxPlunge*0.55)
    this.plungeCarry+=Math.min(.1,dt)*rate
    const wanted=Math.floor(this.plungeCarry)
    if(wanted<=0)return
    this.plungeCarry-=wanted
    const budget=Math.min(wanted,remaining)
    // In-place insertion sort on persistent scratch slots (typically 1..4 falls): zero per-frame allocation.
    for(let i=1;i<nearbyCount;i++){
      const cur=pool[i]
      let j=i-1
      while(j>=0&&pool[j].d2>cur.d2){pool[j+1]=pool[j];j--}
      pool[j+1]=cur
    }
    const g=worldGravity.value
    const basePerFall=Math.floor(budget/nearbyCount)
    let extra=budget-basePerFall*nearbyCount
    for(let i=0;i<nearbyCount;i++){
      const share=basePerFall+(extra>0?1:0)
      if(extra>0)extra--
      if(share<=0)continue
      const {site,wx,wz}=pool[i]
      if(site)this.field.emitPlunge(wx,site.y,wz,site.height,site.width,site.dirX,site.dirZ,share,this.terrain,capacity,g)
    }
  }
  update(dt:number,enabled=true,split=false,knownSurface?:number){
    const g=this.mesh.geometry
    const eye=this.camera.position
    const submerged=enabled&&(split||(knownSurface!==undefined?eye.y<knownSurface:this.terrain.liquidKindAt?.(eye.x,eye.z)==='water'&&eye.y<(this.terrain.liquidHeightAt?.(eye.x,eye.z)??-Infinity)))
    if(submerged&&dt>0)this.plungePools(dt)
    const idleEmpty=this.field.particles.length===0&&g.instanceCount===0
    if(idleEmpty&&(!enabled||(!split&&knownSurface!==undefined&&!(eye.y<knownSurface)))){
      if(this.warmed)this.mesh.visible=false
      return
    }
    const capacity=bubbleCapacity(graphicsLevel.value)
    syncCutout()
    this.field.step(dt,eye,this.terrain,capacity,enabled,split,knownSurface,bubbleAmbientCapacity(graphicsLevel.value))
    const pos=this.posAttr,look=this.lookAttr
    const n=Math.min(this.capacity,this.field.particles.length)
    if(n===0&&g.instanceCount===0){if(this.warmed)this.mesh.visible=false;return}
    g.instanceCount=n
    if(n===0){if(this.warmed)this.mesh.visible=false;return}
    this.mesh.visible=true
    const posArr=pos.array as Float32Array,lookArr=look.array as Float32Array
    const particles=this.field.particles
    for(let i=0;i<n;i++){
      const p=particles[i],surface=p.top??this.terrain.liquidHeightAt?.(p.x,p.z)??p.y,depth=surface>p.y?surface-p.y:0
      const po=i*3,lo=i*4
      const axes=capillarySpheroidAxes(p.radius,p.age,p.phase,p.speed)
      const baseGlint=bubbleGlint(depth,p.vent===true)
      const glint=p.plunge?Math.min(1,Math.max(baseGlint,0.72+0.28*Math.exp(-depth*0.22))):baseGlint
      const fade=Math.max(0,Math.min(1,p.age*4,(p.life-p.age)*2.5))
      posArr[po]=p.x;posArr[po+1]=p.y;posArr[po+2]=p.z
      lookArr[lo]=p.radius*2*axes.x
      lookArr[lo+1]=p.radius*2*axes.y
      lookArr[lo+2]=p.plunge?-Math.max(1e-4,fade):fade
      lookArr[lo+3]=glint
    }
    pos.clearUpdateRanges();pos.addUpdateRange(0,n*3);pos.needsUpdate=true
    look.clearUpdateRanges();look.addUpdateRange(0,n*4);look.needsUpdate=true
  }
  dispose(){if(live===this)live=null;unregisterAcrossWater(this.mesh);this.unsubscribe?.();this.clear();this.scene.remove(this.mesh);this.mesh.geometry.dispose();this.mesh.material.dispose()}
}
