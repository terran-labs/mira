import {applyCurve} from '../../world/curve'
import {hotExposureNode} from '../skins/hotExposure'
import * as T from 'three/webgpu'
import {Fn,If,attribute,cameraPosition,cross,float,inverseSqrt,max,positionLocal,positionView,positionWorld,renderGroup,uniform,uv,vec2,vec3,vec4} from 'three/tsl'
import {SHOULDER_TREAD,markAcross,markAlong,markOpacity,markShoulder,nodeOps,unlitShadeNode,type MarkAlpha} from './sprites'
import {groundSeenThroughWaterNode} from '../../world/water/sight'
import {attachWaterHalf,waterHalfWeight} from '../../world/water/sideOfSurface'
import {HeightEnvelope} from '../../world/water/heightEnvelope'
import {markRange} from '../../fx/updateRanges'

/** Run distance written where a mark has not ended (yet): far beyond any end fade. */
export const OPEN_END=1e4

const hermite=(x:any,lo:number,invSpan:number|T.Node<'float'>):T.Node<'float'>=>{
  const s=(lo===0?x:x.sub(lo)).mul(invSpan).clamp(0,1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}
const invHermite=(x:any,hi:number,invSpan:number):T.Node<'float'>=>{
  const diff=float(hi).sub(x)
  const s=(invSpan===1?diff:diff.mul(invSpan)).clamp(0,1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}

/**
 * One global capped quad ring, after VhiclSkidmarks.cs 20-24, 96-195. Two uses:
 *
 * - Tyre marks (`mark` given, see `tyreMarkAlpha`): each quad carries its tone relative to the
 *   ground (a per-channel ratio used for contrast), its tread depth and, per corner, its alpha,
 *   when it was laid and its distance from where the mark began and to where it ended. The
 *   shader turns those into soft edges, soft ends, an ease in behind the tyre (`markEnvelope`)
 *   and a gradual fade over the mark's life, scaled by the `strength`, `softness` and `fadeIn`
 *   uniforms. The result multiplies the lit ground already drawn (see the constructor), so a
 *   mark is always a shade of the ground under it. All per vertex values and arithmetic: one
 *   draw for every mark, no extra pass or target.
 * - Soft additive trails (no `mark`). With `facing`, a trail quad stores the centre line and
 *   the shader turns its width toward the camera every frame (`trail`), so a ribbon seen
 *   almost end-on from a chase camera never flips or vanishes the way one faced once, when it
 *   was laid, does. With `keepLive`, a full ring refuses a new quad instead of taking over a
 *   visible one: a trail is shortened, never cut out from the middle.
 *
 * Quads whose life is over are collapsed to nothing (`expire`), so they cost no fill, and the
 * ring starts again from empty once every quad has expired.
 */
export class RibbonBatch {
  readonly mesh:T.Mesh<T.BufferGeometry,T.MeshBasicNodeMaterial|T.MeshStandardNodeMaterial>
  readonly beyond:T.Mesh<T.BufferGeometry,T.MeshBasicNodeMaterial|T.MeshStandardNodeMaterial>
  /** Set once a frame by the effects update; shared render group, so one copy per pass rather than per mesh. */
  readonly clock=uniform(0).setGroup(renderGroup)
  /** Tyre marks: multiplies every alpha (markParams.ts). */
  readonly strength=uniform(1)
  /** Tyre marks: share of each side that fades to nothing. */
  readonly softness=uniform(.4)
  /** Seconds a newly laid stretch takes to ease in to full strength: tyre marks, and facing trails. */
  readonly fadeIn=uniform(.35)
  private readonly invFadeIn=uniform(1/.35).setGroup(renderGroup).onRenderUpdate(()=>1/Math.max(this.fadeIn.value,1e-3))
  /** Tyre marks: strength of the lighter shoulder relative to the trough (markParams.ts). */
  readonly shoulder=uniform(1)
  private cursor=0
  private count=0
  private live=0
  /** Heights the live quads reach: their ends, padded by half their width (a mark's sides, a trail facing the camera). */
  private readonly heights=new HeightEnvelope()
  private oldest=0
  private serial=0
  private readonly expiry:Float64Array
  private readonly serials:Float64Array
  private readonly position:T.BufferAttribute
  private readonly data:T.BufferAttribute
  private readonly tint:T.BufferAttribute
  private readonly run:T.BufferAttribute
  /** Facing trails: each vertex's direction along the trail and signed half width. */
  private readonly side?:T.BufferAttribute
  private readonly keepLive:boolean
  private readonly detachHalf: () => void
  /** Quads still visible. */
  get used(){return this.live}
  /** Quads refused because every one was still visible (keepLive). */
  refused=0
  private readonly invCapacity:number
  constructor(readonly capacity:number,mark?:MarkAlpha,additive=false,endFade=1,o:{facing?:boolean;keepLive?:boolean}={}){
    this.invCapacity=1/capacity
    this.keepLive=o.keepLive??false
    const g=new T.BufferGeometry(),positions=new Float32Array(capacity*12),uvs=new Float32Array(capacity*8),indices=new Uint32Array(capacity*6)
    for(let i=0;i<capacity;i++){
      const u=i*8,k=i*6,v=i*4
      uvs[u]=0;uvs[u+1]=0;uvs[u+2]=1;uvs[u+3]=0;uvs[u+4]=0;uvs[u+5]=1;uvs[u+6]=1;uvs[u+7]=1
      indices[k]=v;indices[k+1]=v+2;indices[k+2]=v+1;indices[k+3]=v+1;indices[k+4]=v+2;indices[k+5]=v+3
    }
    this.expiry=new Float64Array(capacity);this.serials=new Float64Array(capacity)
    // Stream these buffers to avoid a full upload on every render pass.
    this.position=new T.BufferAttribute(positions,3).setUsage(T.StreamDrawUsage)
    this.data=new T.BufferAttribute(new Float32Array(capacity*12),3).setUsage(T.StreamDrawUsage)
    this.tint=new T.BufferAttribute(new Float32Array(capacity*16),4).setUsage(T.StreamDrawUsage)
    this.run=new T.BufferAttribute(new Float32Array(capacity*8).fill(OPEN_END),2).setUsage(T.StreamDrawUsage)
    g.setAttribute('position',this.position);g.setAttribute('uv',new T.BufferAttribute(uvs,2));g.setAttribute('fxAge',this.data);g.setAttribute('fxColor',this.tint);g.setIndex(new T.BufferAttribute(indices,1));g.setDrawRange(0,0)
    if(mark)g.setAttribute('fxRun',this.run)
    if(o.facing){this.side=new T.BufferAttribute(new Float32Array(capacity*16),4).setUsage(T.StreamDrawUsage);g.setAttribute('fxSide',this.side)}
    // Marks attenuate destination RGB and preserve its alpha on both canvas and HDR targets.
    const d=attribute('fxAge','vec3'),age=this.clock.sub(d.x).div(d.y)
    // rgb, and in w how deep a print the ground takes (tyre marks only; see treads.ts).
    const tint=attribute('fxColor','vec4')
    const makeMaterial = (half: 'near' | 'far') => {
      const m=mark?new T.MeshBasicNodeMaterial({transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,blending:T.CustomBlending,fog:false,toneMapped:false}):new T.MeshBasicNodeMaterial({transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,blending:additive?T.AdditiveBlending:T.NormalBlending})
      if(mark){
        // On shared-blend MRTs, velocity has alpha one and must pass through in full.
        m.blendEquation=T.AddEquation;m.blendSrc=T.SrcAlphaFactor;m.blendDst=T.OneMinusSrcAlphaFactor
        m.blendEquationAlpha=T.AddEquation;m.blendSrcAlpha=T.ZeroFactor;m.blendDstAlpha=T.OneFactor
        m.polygonOffset=true;m.polygonOffsetFactor=-1;m.polygonOffsetUnits=-4
        const r=attribute('fxRun','vec2')
        // Evaluate quad view distance and far fade in the vertex stage to skip per-fragment sqrt and smoothstep.
        const vRibbonDistFar=Fn(()=>{
          const d2=positionView.dot(positionView).toVar()
          const out=vec2(160,0).toVar()
          If(d2.lessThan(25600),()=>{
            const viewDistV=d2.sqrt().toVar()
            const farV=float(1).toVar()
            If(viewDistV.greaterThan(70),()=>{
              farV.assign(invHermite(viewDistV,160,1/90))
            })
            out.assign(vec2(viewDistV,farV))
          })
          return out
        })().toVarying('vRibbonDist')
        const viewDist=vRibbonDistFar.x
        const far=vRibbonDistFar.y
        // What reaches the camera of anything painted on the ground here: all of it in air; under
        // water what the haze leaves of the bed itself (sight.ts). Without it a mark darkened the
        // water's haze, not the bed: charcoal stripes out through the distance (issue 331).
        const seen=far.mul(groundSeenThroughWaterNode()).mul(waterHalfWeight(positionWorld,half))
        // Pass `seen` as an explicit Fn parameter so node graph traversals inspect waterSightNodes
        // while wrong water-half and >160 m faded quads still skip tread pattern, markAlong/Across/Shoulder.
        m.colorNode=Fn(([s]:[any])=>{
          const coverage=float(0).toVar()
          If(s.greaterThan(0.001),()=>{
            const arrive=this.clock.sub(d.x).mul(this.invFadeIn).clamp(0,1)
            const along=markAlong(nodeOps,r.x,r.y,age,endFade,arrive)
            const body=markOpacity(nodeOps,d.z,this.strength).mul(along).toVar()
            // Skip tread pattern, shoulder rim, and across math on faded-out mark ends.
            If(body.greaterThan(0.001),()=>{
              const u=uv().toVar()
              const filtered=float(.7).toVar()
              const rim=float(0).toVar()
              // Beyond 70 m the tread pattern blends fully to 0.7 and the displaced rim is gone.
              // Within 20 m (~60% of visible tracks), fade70 == 0: skip Hermite and blend mix.
              If(viewDist.lessThan(70),()=>{
                const fade70=float(0).toVar()
                If(viewDist.greaterThan(20),()=>{
                  fade70.assign(hermite(viewDist,20,0.02))
                })
                const pattern=mark(u.x,u.y,tint.w,viewDist)
                filtered.assign(fade70.greaterThan(0).select(fade70.mix(pattern,float(.7)),pattern))
                rim.assign(body.mul(markShoulder(nodeOps,u.x,this.softness)).mul(tint.w.min(SHOULDER_TREAD)).mul(this.shoulder).mul(float(1).sub(fade70)).clamp(0,1).mul(s))
              })
              const amount=body.mul(markAcross(nodeOps,u.x,this.softness)).mul(filtered).clamp(0,1).mul(s)
              // Keep surface contrast, including pale frost, as a shade of the receiving pixel.
              const contrast=tint.xyz.sub(1).abs().dot(vec3(.2126,.7152,.0722)).clamp(0,1)
              coverage.assign(amount.sub(rim).max(0).mul(contrast).clamp(0,1))
            })
          })
          // A neutral RGB fragment could still write velocity in the main MRT.
          coverage.lessThanEqual(.001).discard()
          return vec4(0,0,0,coverage)
        })(seen)
        m.opacityNode=float(1)
        applyCurve(m)
      }else{
        const trailAge=age.toVar()
        const trailAlive=trailAge.lessThan(1).and(d.z.greaterThan(0.001)).toVar()
        if(this.side){
          const s=attribute('fxSide','vec4')
          // Collapse expired/invisible facing-trail quads to their centerline and skip cross + inverseSqrt.
          m.positionNode=Fn(()=>{
            const pos=positionLocal.toVar()
            If(trailAlive,()=>{
              const across3=cross(s.xyz,cameraPosition.sub(positionLocal)).toVar()
              pos.assign(positionLocal.add(across3.mul(inverseSqrt(max(across3.dot(across3),1e-10))).mul(s.w)))
            })
            return pos
          })()
        }
        // Pack per-vertex colour and life fade in one guarded varying so expired ring slots skip
        // exposure/unlit lighting ALU and trail fragments only evaluate across^2 * waterHalf.
        const vTrail=Fn(()=>{
          const out=vec4(0,0,0,0).toVar()
          If(trailAlive,()=>{
            const lifeFade=float(1).toVar()
            if(additive){
              lifeFade.assign(invHermite(trailAge,1,1))
            }else{
              If(trailAge.greaterThan(0.65),()=>{ lifeFade.assign(invHermite(trailAge,1,1/0.35)) })
            }
            const a=d.z.mul(lifeFade).toVar()
            if(this.side){
              const elapsed=this.clock.sub(d.x).toVar()
              If(elapsed.lessThan(this.fadeIn),()=>{ a.mulAssign(hermite(elapsed,0,this.invFadeIn)) })
            }
            out.assign(vec4(tint.xyz.mul(additive?hotExposureNode():unlitShadeNode()),a))
          })
          return out
        })().toVarying('vTrail')
        m.colorNode=vTrail.xyz
        const across0=float(1).sub(uv().x.sub(.5).abs().mul(2)).toVar()
        const across=across0.mul(across0)
        // Skip 10-wave-sine waterHalfWeight on transparent/expired trail pixels.
        m.opacityNode=Fn(()=>{
          const out=float(0).toVar()
          const base=vTrail.w.mul(across).toVar()
          If(base.greaterThan(0.001),()=>{
            out.assign(base.mul(waterHalfWeight(positionWorld,half)))
          })
          return out
        })()
      }
      return m
    }
    const baseOrder = additive ? 2 : 1
    this.mesh=new T.Mesh(g,makeMaterial('near'));this.mesh.frustumCulled=false;this.mesh.renderOrder=baseOrder
    this.beyond=new T.Mesh(g,makeMaterial('far'))
    // The far-side clone is skipped while the camera and every live quad are on one side of the sea (heights).
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, baseOrder, undefined, this.heights.extent(this.clock))
    // For checks and tools that measure what the batch draws.
    this.mesh.userData.ribbon=this
  }
  /** A trail quad: one alpha for the whole quad. */
  add(a:T.Vector3,b:T.Vector3,side:T.Vector3,width:number,life:number,alpha:number,color:T.Color,tread=1){
    return this.mark(a,b,side,width,life,alpha,alpha,color,color,tread)
  }
  /**
   * A tyre mark quad from `a` to `b`. `alphaA` and `alphaB`, and `colorA` and `colorB`, are
   * the alpha and tint at each end, so a mark strengthens, weakens and changes colour smoothly
   * where the ground does; `startA` and `startB` the metres from where this mark began, and
   * `bornA` the clock time end `a` was laid (end `b` is laid now). `into`, an id from an
   * earlier call, rewrites that quad in place instead of taking a new one: the emitter keeps
   * one live quad per wheel from its last committed point to the tyre and stretches it every
   * frame. A quad since reused by the ring is not touched; a new one is taken instead.
   * Returns an id for `endAt` and `into`, or -1 if the quad was refused.
   */
  mark(a:T.Vector3,b:T.Vector3,side:T.Vector3,width:number,life:number,alphaA:number,alphaB:number,colorA:T.Color,colorB:T.Color,tread=1,startA=OPEN_END,startB=OPEN_END,bornA=this.clock.value,into=-1):number{
    if(!Number.isFinite(a.x+a.y+a.z+b.x+b.y+b.z+width+life+alphaA+alphaB+bornA)||a.distanceToSquared(b)>900||!(life>0))return -1
    const i=this.take(into)
    if(i===-1)return -1
    const serial=this.takenSerial
    const half=width*.5,now=this.clock.value
    const posArr=this.position.array as Float32Array
    const dataArr=this.data.array as Float32Array
    const tintArr=this.tint.array as Float32Array
    const runArr=this.run.array as Float32Array
    const sxH=side.x*half,syH=side.y*half,szH=side.z*half
    const b12=i*12,b16=i*16,b8=i*8
    posArr[b12]=a.x+sxH;posArr[b12+1]=a.y+syH;posArr[b12+2]=a.z+szH
    posArr[b12+3]=a.x-sxH;posArr[b12+4]=a.y-syH;posArr[b12+5]=a.z-szH
    posArr[b12+6]=b.x+sxH;posArr[b12+7]=b.y+syH;posArr[b12+8]=b.z+szH
    posArr[b12+9]=b.x-sxH;posArr[b12+10]=b.y-syH;posArr[b12+11]=b.z-szH
    dataArr[b12]=bornA;dataArr[b12+1]=life;dataArr[b12+2]=alphaA
    dataArr[b12+3]=bornA;dataArr[b12+4]=life;dataArr[b12+5]=alphaA
    dataArr[b12+6]=now;dataArr[b12+7]=life;dataArr[b12+8]=alphaB
    dataArr[b12+9]=now;dataArr[b12+10]=life;dataArr[b12+11]=alphaB
    const ar=colorA.r,ag=colorA.g,ab=colorA.b,br=colorB.r,bg=colorB.g,bb=colorB.b
    tintArr[b16]=ar;tintArr[b16+1]=ag;tintArr[b16+2]=ab;tintArr[b16+3]=tread
    tintArr[b16+4]=ar;tintArr[b16+5]=ag;tintArr[b16+6]=ab;tintArr[b16+7]=tread
    tintArr[b16+8]=br;tintArr[b16+9]=bg;tintArr[b16+10]=bb;tintArr[b16+11]=tread
    tintArr[b16+12]=br;tintArr[b16+13]=bg;tintArr[b16+14]=bb;tintArr[b16+15]=tread
    runArr[b8]=startA;runArr[b8+1]=OPEN_END;runArr[b8+2]=startA;runArr[b8+3]=OPEN_END
    runArr[b8+4]=startB;runArr[b8+5]=OPEN_END;runArr[b8+6]=startB;runArr[b8+7]=OPEN_END
    this.expiry[i]=now+life
    this.heights.add(Math.min(a.y,b.y)-half,Math.max(a.y,b.y)+half,now+life,now)
    // Neighbouring quads share one range, so one upload per attribute (fx/updateRanges.ts).
    markRange(this.position,b12,12);this.position.needsUpdate=true;markRange(this.data,b12,12);this.data.needsUpdate=true;markRange(this.tint,b16,16);this.tint.needsUpdate=true
    markRange(this.run,b8,8);this.run.needsUpdate=true
    this.mesh.geometry.setDrawRange(0,this.count*6);this.mesh.visible=true
    return i+this.capacity*serial
  }
  /**
   * The slot for a quad: `into`'s own while it is live, else the next in the ring. A full ring
   * overwrites its oldest quad, still live or not, unless the batch keeps live quads: then the
   * new quad is refused (-1).
   */
  private takenSerial=0
  private take(into:number):number{
    const own=this.slotOf(into)
    if(own>=0){this.takenSerial=this.serials[own];return own}
    const cap=this.capacity
    if(this.live===cap&&this.keepLive){this.refused++;return -1}
    const i=this.cursor
    let next=i+1;if(next===cap)next=0
    this.cursor=next
    if(this.count<cap)this.count++
    if(this.live===cap){let o=this.oldest+1;if(o===cap)o=0;this.oldest=o}
    else this.live++
    this.takenSerial=this.serials[i]=++this.serial
    return i
  }
  /**
   * A facing trail quad (batch made with `facing`) along the centre line from `a`, laid at clock
   * time `bornA` with alpha `alphaA`, to `b`, laid now with `alphaB`. `into` rewrites that quad
   * in place while it is live: the emitter stretches its newest quad to the wingtip every frame
   * and starts the next one at each emission, so the trail's head glides instead of stepping.
   * Returns an id for `into`, or -1 if the quad was refused.
   */
  trail(a:T.Vector3,bornA:number,alphaA:number,b:T.Vector3,alphaB:number,width:number,life:number,color:T.Color,into=-1):number{
    const side=this.side
    if(!side||!Number.isFinite(a.x+a.y+a.z+b.x+b.y+b.z+width+life+alphaA+alphaB+bornA)||a.distanceToSquared(b)>900||!(life>0))return -1
    const i=this.take(into)
    if(i===-1)return -1
    const serial=this.takenSerial,now=this.clock.value,half=width*.5
    let ax=b.x-a.x,ay=b.y-a.y,az=b.z-a.z
    const l=Math.sqrt(ax*ax+ay*ay+az*az)
    if(l>1e-6){const invL=1/l;ax*=invL;ay*=invL;az*=invL}else{ax=0;ay=0;az=1}
    const posArr=this.position.array as Float32Array
    const sideArr=side.array as Float32Array
    const dataArr=this.data.array as Float32Array
    const tintArr=this.tint.array as Float32Array
    const b12=i*12,b16=i*16
    posArr[b12]=a.x;posArr[b12+1]=a.y;posArr[b12+2]=a.z
    posArr[b12+3]=a.x;posArr[b12+4]=a.y;posArr[b12+5]=a.z
    posArr[b12+6]=b.x;posArr[b12+7]=b.y;posArr[b12+8]=b.z
    posArr[b12+9]=b.x;posArr[b12+10]=b.y;posArr[b12+11]=b.z
    sideArr[b16]=ax;sideArr[b16+1]=ay;sideArr[b16+2]=az;sideArr[b16+3]=half
    sideArr[b16+4]=ax;sideArr[b16+5]=ay;sideArr[b16+6]=az;sideArr[b16+7]=-half
    sideArr[b16+8]=ax;sideArr[b16+9]=ay;sideArr[b16+10]=az;sideArr[b16+11]=half
    sideArr[b16+12]=ax;sideArr[b16+13]=ay;sideArr[b16+14]=az;sideArr[b16+15]=-half
    dataArr[b12]=bornA;dataArr[b12+1]=life;dataArr[b12+2]=alphaA
    dataArr[b12+3]=bornA;dataArr[b12+4]=life;dataArr[b12+5]=alphaA
    dataArr[b12+6]=now;dataArr[b12+7]=life;dataArr[b12+8]=alphaB
    dataArr[b12+9]=now;dataArr[b12+10]=life;dataArr[b12+11]=alphaB
    const cr=color.r,cg=color.g,cb=color.b
    tintArr[b16]=cr;tintArr[b16+1]=cg;tintArr[b16+2]=cb;tintArr[b16+3]=1
    tintArr[b16+4]=cr;tintArr[b16+5]=cg;tintArr[b16+6]=cb;tintArr[b16+7]=1
    tintArr[b16+8]=cr;tintArr[b16+9]=cg;tintArr[b16+10]=cb;tintArr[b16+11]=1
    tintArr[b16+12]=cr;tintArr[b16+13]=cg;tintArr[b16+14]=cb;tintArr[b16+15]=1
    this.expiry[i]=now+life
    this.heights.add(Math.min(a.y,b.y)-half,Math.max(a.y,b.y)+half,now+life,now)
    markRange(this.position,b12,12);this.position.needsUpdate=true;markRange(this.data,b12,12);this.data.needsUpdate=true
    markRange(this.tint,b16,16);this.tint.needsUpdate=true;markRange(side,b16,16);side.needsUpdate=true
    this.mesh.geometry.setDrawRange(0,this.count*6);this.mesh.visible=true
    return i+this.capacity*serial
  }
  /** The ring slot of quad `id`, or -1 if it is none or has since been reused. */
  private slotOf(id:number){
    if(id<0)return -1
    const i=id%this.capacity
    return this.serials[i]===(id-i)*this.invCapacity&&this.expiry[i]>this.clock.value?i:-1
  }
  /**
   * A mark ended: give quad `id` its distance to the end at each end, `endA` and `endB` metres,
   * so it fades out there. Does nothing if the quad has since been reused.
   */
  endAt(id:number,endA:number,endB:number){
    const i=this.slotOf(id)
    if(i<0)return
    const runArr=this.run.array as Float32Array
    const b8=i*8
    runArr[b8+1]=endA;runArr[b8+3]=endA;runArr[b8+5]=endB;runArr[b8+7]=endB
    markRange(this.run,b8,8);this.run.needsUpdate=true
  }
  /**
   * Collapse quads whose life is over, oldest first, so they draw nothing. A quad that outlives
   * an older one waits for it; lives differ by surface, so a few faded quads may be kept a
   * little longer than they need. Once none is left, the ring starts again from empty.
   */
  expire(){
    if(this.live===0){if(this.count>0)this.clear();this.settle();return}
    const now=this.clock.value,a=this.position.array as Float32Array,cap=this.capacity
    let changed=false
    while(this.live>0&&this.expiry[this.oldest]<=now){
      const i=this.oldest,base=i*12
      const x0=a[base],y0=a[base+1],z0=a[base+2]
      a[base+3]=x0;a[base+4]=y0;a[base+5]=z0
      a[base+6]=x0;a[base+7]=y0;a[base+8]=z0
      a[base+9]=x0;a[base+10]=y0;a[base+11]=z0
      markRange(this.position,base,12);changed=true
      let next=i+1;if(next===cap)next=0
      this.oldest=next;this.live--
    }
    if(changed&&this.live>0)this.position.needsUpdate=true
    if(this.live===0&&this.count>0)this.clear()
    this.settle()
  }
  /**
   * Once a frame, from expire(), before anything is drawn: an empty batch (nothing emitted, or
   * everything expired and cleared) is hidden, so it costs no draw call in any pass; one with
   * quads is shown with its full range (restored if a warm-up's undo zeroed it). A batch the gear
   * warm-up has exposed for a warm draw (three vertices in an empty batch, weapons/warm.ts) is
   * left as it is: its pipelines are built there and in covered entry (EffectWorld).
   */
  private settle(){
    const g=this.mesh.geometry,want=this.count*6
    if(this.count>0){
      if(g.drawRange.count!==want)g.setDrawRange(0,want)
      if(!this.mesh.visible)this.mesh.visible=true
    }else if(g.drawRange.count===0&&this.mesh.visible)this.mesh.visible=false
  }
  /**
   * Move every stored quad by (dx, dz), for a world seam (see ParticleBatch.shift for why the
   * buffer is rewritten rather than offset by a uniform). Rewrites positions in place and
   * uploads the buffer once.
   */
  shift(dx:number,dz:number){
    const a=this.position.array as Float32Array
    for(let i=0;i<a.length;i+=3){a[i]+=dx;a[i+2]+=dz}
    // One range over the whole buffer. Emits later this frame add their own small ranges, which
    // overlap it harmlessly; replacing it would upload only those and lose the shift.
    this.position.clearUpdateRanges();this.position.addUpdateRange(0,a.length);this.position.needsUpdate=true
  }
  clear(){
    this.heights.clear()
    this.count=this.cursor=this.live=this.oldest=0;this.mesh.geometry.setDrawRange(0,0)
    this.position.clearUpdateRanges();this.data.clearUpdateRanges();this.tint.clearUpdateRanges();this.run.clearUpdateRanges();this.side?.clearUpdateRanges()
  }
  dispose(){this.detachHalf();this.beyond.dispose();(this.beyond.material as T.Material).dispose();this.mesh.removeFromParent();this.mesh.geometry.dispose();this.mesh.material.dispose()}
}
