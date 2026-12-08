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
  const m=new T.SpriteNodeMaterial({transparent:true,depthWrite:false,blending:T.AdditiveBlending})
  m.fog=false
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
  return m
}

/**
 * One additive billboard batch per vehicle for the hub motors: a fixed set of halo slots that
 * sit on the rotor/stator interface points and follow the motor effort every frame, plus a
 * ring of short lived sparks. Everything is generated in the shader (round falloff, ballistic
 * arc, fade), so there is no texture and no per-frame allocation. One draw call, and none at
 * all while the motors are idle because the mesh hides itself.
 */
export class MotorSparks {
  readonly mesh:T.Mesh<T.InstancedBufferGeometry,T.SpriteNodeMaterial>
  private readonly clock={value:0}
  private disposed=false
  private next=0
  private readonly origin:T.InstancedBufferAttribute
  private readonly velocity:T.InstancedBufferAttribute
  /** birth time, life, size, kind (0 spark, 1 halo). */
  private readonly info:T.InstancedBufferAttribute
  private readonly tint:T.InstancedBufferAttribute
  private readonly originArr:Float32Array
  private readonly velocityArr:Float32Array
  private readonly infoArr:Float32Array
  private readonly tintArr:Float32Array
  /** Clock time after which no emitted spark is still alive. */
  private sparksUntil=-1
  private halosLit=false
  private halosDirty=true
  private sparksDirty=false

  constructor(readonly halos:number,readonly sparks:number){
    const capacity=halos+sparks
    const plane=new T.PlaneGeometry(1,1),g=new T.InstancedBufferGeometry().copy(plane as unknown as T.InstancedBufferGeometry);plane.dispose();g.instanceCount=capacity
    const make=(n:number)=>new T.InstancedBufferAttribute(new Float32Array(capacity*n),n).setUsage(T.StreamDrawUsage)
    this.origin=make(3);this.velocity=make(3);this.info=make(4);this.tint=make(3)
    this.originArr=this.origin.array as Float32Array
    this.velocityArr=this.velocity.array as Float32Array
    this.infoArr=this.info.array as Float32Array
    this.tintArr=this.tint.array as Float32Array
    for(let i=0;i<capacity;i++)this.info.setXYZW(i,-1e4,1,0,i<halos?1:0)
    g.setAttribute('sparkOrigin',this.origin);g.setAttribute('sparkVelocity',this.velocity);g.setAttribute('sparkInfo',this.info);g.setAttribute('sparkTint',this.tint)
    const m=sharedMaterial??=makeMaterial()
    this.mesh=new T.Mesh(g,m);this.mesh.name='Motor sparks';this.mesh.frustumCulled=false;this.mesh.renderOrder=4;this.mesh.visible=false
    materialUsers++
    clocks.set(this.mesh,this.clock)
  }

  /** Place halo `i`; a zero size or black tint turns it off. */
  setHalo(i:number,x:number,y:number,z:number,size:number,r:number,g:number,b:number):void {
    const oa=this.originArr, ia=this.infoArr, ta=this.tintArr
    const o3=i*3, i2=i*4+2
    const fx=fround(x), fy=fround(y), fz=fround(z), fs=fround(size), fr=fround(r), fg=fround(g), fb=fround(b)
    if(oa[o3]!==fx||oa[o3+1]!==fy||oa[o3+2]!==fz||ia[i2]!==fs||ta[o3]!==fr||ta[o3+1]!==fg||ta[o3+2]!==fb){
      oa[o3]=fx;oa[o3+1]=fy;oa[o3+2]=fz;ia[i2]=fs;ta[o3]=fr;ta[o3+1]=fg;ta[o3+2]=fb
      this.halosDirty=true
    }
    if(size>0&&r+g+b>0)this.halosLit=true
  }

  emit(x:number,y:number,z:number,vx:number,vy:number,vz:number,life:number,size:number,r:number,g:number,b:number):void {
    const i=this.halos+this.next
    let next=this.next+1;if(next===this.sparks)next=0
    this.next=next
    const oa=this.originArr, va=this.velocityArr, ia=this.infoArr, ta=this.tintArr
    const i3=i*3, i4=i*4
    oa[i3]=x;oa[i3+1]=y;oa[i3+2]=z
    va[i3]=vx;va[i3+1]=vy;va[i3+2]=vz
    ia[i4]=this.clock.value;ia[i4+1]=life;ia[i4+2]=size;ia[i4+3]=0
    ta[i3]=r;ta[i3+1]=g;ta[i3+2]=b
    const end=this.clock.value+life
    if(end>this.sparksUntil)this.sparksUntil=end
    this.sparksDirty=true
  }

  /** Call once per frame after the halos and emissions. The buffers are small (under 2 KB). */
  commit(time:number,allowed:boolean):void {
    this.clock.value=time
    const hasSparks=time<this.sparksUntil
    const active=allowed&&(this.halosLit||hasSparks)
    this.mesh.visible=active
    if(active){
      const count=hasSparks?this.halos+this.sparks:this.halos
      if(this.mesh.geometry.instanceCount!==count)this.mesh.geometry.instanceCount=count
      if(this.halosDirty||this.sparksDirty){
        const uploadCount=this.sparksDirty?count:this.halos
        this.origin.clearUpdateRanges();this.origin.addUpdateRange(0,uploadCount*3);this.origin.needsUpdate=true
        this.info.clearUpdateRanges();this.info.addUpdateRange(0,uploadCount*4);this.info.needsUpdate=true
        this.tint.clearUpdateRanges();this.tint.addUpdateRange(0,uploadCount*3);this.tint.needsUpdate=true
        if(this.sparksDirty){
          this.velocity.clearUpdateRanges();this.velocity.addUpdateRange(this.halos*3,this.sparks*3);this.velocity.needsUpdate=true
        }
        this.halosDirty=false
        this.sparksDirty=false
      }
    }
    this.halosLit=false
  }

  /** Submit the live batch under cover without touching particle data or the simulation clock. */
  drawCovered(draw: () => void): void {
    if (this.disposed) { draw(); return }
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
