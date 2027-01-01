import { softenParticle } from '../../fx/softDepth'
import {applyInlineRideFade} from '../effects/rideVisibility'
import {hotExposureNode} from './hotExposure'
import * as T from 'three/webgpu'
import {Fn,If,attribute,float,uniform,uv,vec2,vec3} from 'three/tsl'

/** Vehicle-local gravity for spark arcs, m/s². */
const GRAVITY = 6
const fround = Math.fround

const clocks = new WeakMap<T.Object3D, { value: number }>()
let sharedMaterial: T.SpriteNodeMaterial | undefined
let materialUsers = 0

function makeMaterial(): T.SpriteNodeMaterial {
  const clock=uniform(0).onObjectUpdate(({object})=>object ? clocks.get(object)?.value ?? 0 : 0)
  const info=attribute('sparkInfo','vec4'),halo=info.w,spark=float(1).sub(halo).toVar()
  const rawAge=clock.sub(info.x).toVar(),age=rawAge.max(0).toVar(),unit=age.div(info.y).clamp(0,1).toVar()
  const alive=halo.max(rawAge.greaterThanEqual(0).and(age.lessThan(info.y)).select(1,0)).toVar()
  const m=new T.SpriteNodeMaterial({name:'Motor sparks',transparent:true,depthWrite:false,blending:T.AdditiveBlending})
  // Halos stay put; sparks fly out along their launch velocity and fall in the vehicle frame.
  m.positionNode=attribute('sparkOrigin','vec3').add(attribute('sparkVelocity','vec3').mul(age).add(vec3(0,-GRAVITY*.5,0).mul(age.mul(age))).mul(spark))
  // Degenerate expired spark slots to 0x0 at the vertex stage so they rasterize zero fragments.
  const size=info.z.mul(float(1).sub(unit.mul(.6).mul(spark))).mul(alive).toVar()
  m.scaleNode=vec2(size,size)
  // Per-particle tint * exposure, fade alpha, and kind are uniform across the quad: hoist to varyings.
  const vSparkCol=attribute('sparkTint','vec3').mul(hotExposureNode()).toVarying('vSparkCol')
  const vSparkMeta=vec2(alive.mul(float(1).sub(unit.mul(spark))),halo).toVarying('vSparkMeta')
  // A hard white core for sparks, a soft wide falloff for the halo; skip outer corners and dead quads.
  // Pass vSparkMeta as an explicit Fn parameter so node traversal still finds the per-object clock uniform.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const opacity=Fn(([meta]:[any])=>{
    const out=float(0).toVar()
    const p=uv().mul(2).sub(1).toVar()
    const r2=p.dot(p).toVar()
    const alpha=meta.x
    If(r2.lessThan(1.0).and(alpha.greaterThan(0.001)),()=>{
      If(meta.y.greaterThan(.5),()=>{
        const hr=float(1).sub(r2.sqrt()).toVar()
        out.assign(hr.mul(hr).mul(hr.sqrt()).mul(alpha))
      }).Else(()=>{
        // Inner spark core (r <= 0.2, r2 <= 0.04) has full alpha: skip sqrt() and Hermite.
        If(r2.greaterThan(.04),()=>{
          const st=r2.sqrt().sub(.2).mul(1/.8).toVar()
          const sf=float(1).sub(st.mul(st).mul(float(3).sub(st.mul(2)))).toVar()
          out.assign(sf.mul(sf).mul(alpha))
        }).Else(()=>{
          out.assign(alpha)
        })
      })
    })
    return out
  })(vSparkMeta)
  m.colorNode=vSparkCol
  m.opacityNode=opacity
  softenParticle(m, .045)
  return applyInlineRideFade(m,'additive')
}

/**
 * One additive billboard batch per vehicle for the hub motors: a fixed set of halo slots that
 * sit on the rotor/stator interface points and follow the motor effort every frame, plus a
 * ring of short lived sparks. Everything is generated in the shader (round falloff, ballistic
 * arc, fade), so there is no texture and no per-frame allocation. One draw call, and none at
 * all while the motors are idle because the mesh hides itself.
 */
/** A spark's floats, side by side: origin, velocity, info (birth, life, size, kind) and tint. */
const O=0,V=3,I=6,C=10,RECORD=13

export class MotorSparks {
  readonly mesh:T.Mesh<T.InstancedBufferGeometry,T.SpriteNodeMaterial>
  private readonly clock={value:0}
  private disposed=false
  private next=0
  /** Every spark's record (O to C; info is birth time, life, size, kind 0 spark or 1 halo) in one buffer: a frame's changes are one upload, not four. */
  private readonly records:T.InstancedInterleavedBuffer
  private readonly rec:Float32Array
  /** Clock time after which no emitted spark is still alive. */
  private sparksUntil=-1
  private halosLit=false
  private dirtyStart=Infinity
  private dirtyEnd=0
  private readonly upload={start:0,count:0}

  constructor(readonly halos:number,readonly sparks:number){
    const capacity=halos+sparks
    const plane=new T.PlaneGeometry(1,1),g=new T.InstancedBufferGeometry().copy(plane as unknown as T.InstancedBufferGeometry);plane.dispose();g.instanceCount=capacity
    this.rec=new Float32Array(capacity*RECORD)
    this.records=new T.InstancedInterleavedBuffer(this.rec,RECORD).setUsage(T.StreamDrawUsage)
    const at=(size:number,offset:number)=>new T.InterleavedBufferAttribute(this.records,size,offset)
    const info=at(4,I)
    for(let i=0;i<capacity;i++)info.setXYZW(i,-1e4,1,0,i<halos?1:0)
    g.setAttribute('sparkOrigin',at(3,O));g.setAttribute('sparkVelocity',at(3,V));g.setAttribute('sparkInfo',info);g.setAttribute('sparkTint',at(3,C))
    const m=sharedMaterial??=makeMaterial()
    this.mesh=new T.Mesh(g,m);this.mesh.name='Motor sparks';this.mesh.frustumCulled=false;this.mesh.renderOrder=4;this.mesh.visible=false
    materialUsers++
    clocks.set(this.mesh,this.clock)
  }

  private markRecord(offset:number):void {
    this.dirtyStart=Math.min(this.dirtyStart,offset)
    this.dirtyEnd=Math.max(this.dirtyEnd,offset+RECORD)
  }

  /** Place halo `i`; a zero size or black tint turns it off. */
  setHalo(i:number,x:number,y:number,z:number,size:number,r:number,g:number,b:number):void {
    if(i<0||i>=this.halos||!Number.isFinite(x+y+z+size+r+g+b))return
    const a=this.rec, k=i*RECORD
    const fx=fround(x), fy=fround(y), fz=fround(z), fs=fround(size), fr=fround(r), fg=fround(g), fb=fround(b)
    if(a[k+O]!==fx||a[k+O+1]!==fy||a[k+O+2]!==fz||a[k+I+2]!==fs||a[k+C]!==fr||a[k+C+1]!==fg||a[k+C+2]!==fb){
      a[k+O]=fx;a[k+O+1]=fy;a[k+O+2]=fz;a[k+I+2]=fs;a[k+C]=fr;a[k+C+1]=fg;a[k+C+2]=fb
      this.markRecord(k)
    }
    if(size>0&&r+g+b>0)this.halosLit=true
  }

  emit(x:number,y:number,z:number,vx:number,vy:number,vz:number,life:number,size:number,r:number,g:number,b:number):void {
    if(this.sparks===0||!(life>0&&Number.isFinite(life))||!Number.isFinite(x+y+z+vx+vy+vz+size+r+g+b))return
    const i=this.halos+this.next
    let next=this.next+1;if(next===this.sparks)next=0
    this.next=next
    const a=this.rec, k=i*RECORD
    a[k+O]=x;a[k+O+1]=y;a[k+O+2]=z
    a[k+V]=vx;a[k+V+1]=vy;a[k+V+2]=vz
    a[k+I]=this.clock.value;a[k+I+1]=life;a[k+I+2]=size;a[k+I+3]=0
    a[k+C]=r;a[k+C+1]=g;a[k+C+2]=b
    const end=this.clock.value+life
    if(end>this.sparksUntil)this.sparksUntil=end
    this.markRecord(k)
  }

  /** Call once per frame after the halos and emissions. */
  commit(time:number,allowed:boolean):void {
    if(!Number.isFinite(time)){this.halosLit=false;return}
    this.clock.value=time
    const hasSparks=time<this.sparksUntil
    const active=allowed&&(this.halosLit||hasSparks)
    this.mesh.visible=active
    if(active){
      const count=hasSparks?this.halos+this.sparks:this.halos
      if(this.mesh.geometry.instanceCount!==count)this.mesh.geometry.instanceCount=count
      if(this.dirtyEnd){
        // Both backends clear ranges on update, not allocation. Keep any unconsumed
        // span, including slots that expired while hidden, until Three copies it.
        const ranges=this.records.updateRanges
        if(ranges.length){
          this.dirtyStart=Math.min(this.dirtyStart,this.upload.start)
          this.dirtyEnd=Math.max(this.dirtyEnd,this.upload.start+this.upload.count)
        }else ranges.push(this.upload)
        this.upload.start=this.dirtyStart
        this.upload.count=this.dirtyEnd-this.dirtyStart
        this.records.needsUpdate=true
        this.dirtyStart=Infinity
        this.dirtyEnd=0
      }
    }
    this.halosLit=false
  }

  /** Submit the live batch under cover without touching particle data or the simulation clock. */
  drawCovered(draw: () => void): void {
    if (this.disposed || !this.rec.length) { draw(); return }
    const { geometry, visible } = this.mesh
    const instanceCount = geometry.instanceCount
    try {
      // A zero instance count would make Three skip submission. One existing slot is enough.
      geometry.instanceCount = 1
      this.mesh.visible = true
      draw()
    } finally {
      geometry.instanceCount = instanceCount
      this.mesh.visible = visible
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.mesh.removeFromParent()
    this.mesh.dispose()
    this.mesh.geometry.dispose()
    clocks.delete(this.mesh)
    if (--materialUsers === 0) {
      const material = sharedMaterial
      sharedMaterial = undefined
      material?.dispose()
    }
  }
}
