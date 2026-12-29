import { registerAcrossWater, unregisterAcrossWater } from './acrossSurface'
import { cutCockpit, isInsideActiveCockpit, outsideCockpit, syncCutout } from './vehicleCutout'
import * as T from 'three/webgpu'
import { Fn, If, attribute, float, positionWorld, smoothstep, uv, vec2, vec3, vec4 } from 'three/tsl'
import { graphicsLevel } from '../../core/quality'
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
export interface Bubble { vent?:boolean; vehicle?:boolean; x:number; y:number; z:number; radius:number; age:number; life:number; speed:number; phase:number; drift:number; top?:number; vx?:number; vy?:number; vz?:number; ax?:number; ay?:number; az?:number; jetTime?:number }
type Water = Pick<Terrain, 'heightAt'|'liquidHeightAt'|'liquidKindAt'>
// A lively stream of bubbles off big submerged vehicles (and multiple vehicles underwater)
// needs generous headroom at medium/high quality (#522), while ambient bubbles stay sparse.
const capacities=[24,112,240]
const ambientCapacities=[16,40,64]
export const bubbleCapacity = (tier:number) => capacities[Math.max(0,Math.min(2,Math.round(tier)))]
export const bubbleAmbientCapacity = (tier:number) => ambientCapacities[Math.max(0,Math.min(2,Math.round(tier)))]
/** The batch is sized once for the largest tier; a tier change only changes how many are live. */
export const bubbleBatchCapacity = capacities[2]
/** Small bubbles rise slower: roughly terminal velocity for millimetre to centimetre bubbles. */
export const bubbleRiseSpeed = (radius:number) => .18+Math.min(.5,radius*9)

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
    let used=0,ambUsed=0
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
      }
      const w=p.phase+p.age*(5+p.radius*40)
      const wobble=dt*3*p.drift
      p.x+=Math.cos(w)*wobble;p.z+=Math.sin(w)*wobble
      const ex=p.x-eye.x,ey=p.y-eye.y,ez=p.z-eye.z
      const maxDistSq=p.vent ? 3600 : p.vehicle ? 784 : 144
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
      const isAmbient=!p.vehicle&&!p.vent
      if(used<capacity&&(!isAmbient||ambUsed<ambCap)){particles[used++]=p;if(isAmbient)ambUsed++}
      else this.pool.push(p)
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
  constructor(private scene:T.Scene,private terrain:Water & Pick<Terrain,"onRegenerate"|"regeneratedByReshape"|"thermalVentSites"|"size"|"wrapSize">,private camera:T.Camera){
    this.unsubscribe=terrain.onRegenerate?.(()=>{if(!terrain.regeneratedByReshape?.())this.clear()})
    this.field.exclude=isInsideActiveCockpit
    live=this
    const plane=new T.PlaneGeometry(1,1),g=new T.InstancedBufferGeometry().copy(plane as unknown as T.InstancedBufferGeometry);plane.dispose()
    this.posAttr=new T.InstancedBufferAttribute(new Float32Array(this.capacity*3),3).setUsage(T.StreamDrawUsage)
    this.lookAttr=new T.InstancedBufferAttribute(new Float32Array(this.capacity*3),3).setUsage(T.StreamDrawUsage)
    g.setAttribute('bubblePosition',this.posAttr)
    g.setAttribute('bubbleLook',this.lookAttr)
    g.instanceCount=0
    // size, fade, glint. Glint is 1 at the surface and falls with depth: bubbles near the
    // top catch the light through the surface, deep ones are dim rims.
    // Hoist per-bubble glint/fade gains into one vertex varying and guard both sqrt()s behind r^2 < 1.
    const look=attribute('bubbleLook','vec3')
    const glint=look.z.max(0).toVar(),fade=look.y
    const vGain=vec4(
      glint.mul(.6).add(.4),
      glint.mul(.9).add(.15),
      glint.mul(.35).add(.3).mul(fade),
      glint.mul(.5).add(.25).mul(fade),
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
          If(ring.add(highlight).greaterThan(0),()=>{
            const rgb=vec3(...BUBBLE_TINT).mul(vGain.x).add(highlight.mul(vGain.y))
            const alpha=ring.mul(vGain.z).add(highlight.mul(vGain.w))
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
    const bubbleScale=look.x.mul(outsideCockpit(bubblePos,look.x.mul(0.5)))
    material.scaleNode=vec2(bubbleScale,bubbleScale)
    material.colorNode=cutCockpit(shade.xyz,positionWorld)
    material.opacityNode=shade.w
    this.mesh=new T.Mesh(g,material);this.mesh.name='underwater-bubbles';this.mesh.frustumCulled=false
    this.mesh.onBeforeRender=()=>{this.warmed=true}
    registerAcrossWater(this.mesh, "below")
    this.scene.add(this.mesh)
  }
  clear(){this.field.clear();this.mesh.geometry.instanceCount=0;if(this.warmed)this.mesh.visible=false}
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
  update(dt:number,enabled=true,split=false,knownSurface?:number){
    const g=this.mesh.geometry
    const idleEmpty=this.field.particles.length===0&&g.instanceCount===0
    if(idleEmpty&&(!enabled||(!split&&knownSurface!==undefined&&!(this.camera.position.y<knownSurface)))){
      if(this.warmed)this.mesh.visible=false
      return
    }
    const capacity=bubbleCapacity(graphicsLevel.value)
    syncCutout()
    this.field.step(dt,this.camera.position,this.terrain,capacity,enabled,split,knownSurface,bubbleAmbientCapacity(graphicsLevel.value))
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
      const o=i*3
      posArr[o]=p.x;posArr[o+1]=p.y;posArr[o+2]=p.z
      lookArr[o]=p.radius*2;lookArr[o+1]=Math.min(1,p.age*4,(p.life-p.age)*2.5);lookArr[o+2]=bubbleGlint(depth,p.vent===true)
    }
    pos.clearUpdateRanges();pos.addUpdateRange(0,n*3);pos.needsUpdate=true
    look.clearUpdateRanges();look.addUpdateRange(0,n*3);look.needsUpdate=true
  }
  dispose(){if(live===this)live=null;unregisterAcrossWater(this.mesh);this.unsubscribe?.();this.clear();this.scene.remove(this.mesh);this.mesh.geometry.dispose();this.mesh.material.dispose()}
}
