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
/** A vertex's streamed floats, side by side: position, fxAge (born, life, alpha), fxColor (rgb, tread), fxRun, then fxSide for a facing trail. */
const POS=0,AGE=3,COLOR=6,RUN=10,SIDE=12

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
  /** Every vertex's streamed values in one buffer (POS to SIDE): a quad laid, stretched or ended is one upload, not four. */
  private readonly vertices:T.InterleavedBuffer
  /** Floats per vertex: 12, or 16 for a facing trail, whose vertices also carry their direction along the trail and signed half width. */
  private readonly stride:number
  private readonly facing:boolean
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
    const g=new T.BufferGeometry(),uvs=new Float32Array(capacity*8),indices=new Uint32Array(capacity*6)
    for(let i=0;i<capacity;i++){
      const u=i*8,k=i*6,v=i*4
      uvs[u]=0;uvs[u+1]=0;uvs[u+2]=1;uvs[u+3]=0;uvs[u+4]=0;uvs[u+5]=1;uvs[u+6]=1;uvs[u+7]=1
      indices[k]=v;indices[k+1]=v+2;indices[k+2]=v+1;indices[k+3]=v+1;indices[k+4]=v+2;indices[k+5]=v+3
    }
    this.expiry=new Float64Array(capacity);this.serials=new Float64Array(capacity)
    // Streamed, to avoid a full upload on every render pass. A run starts open at both ends.
    this.facing=!!o.facing
    const S=this.stride=this.facing?16:12,v=new Float32Array(capacity*4*S)
    for(let k=RUN;k<v.length;k+=S){v[k]=OPEN_END;v[k+1]=OPEN_END}
    this.vertices=new T.InterleavedBuffer(v,S).setUsage(T.StreamDrawUsage)
    const at=(size:number,offset:number)=>new T.InterleavedBufferAttribute(this.vertices,size,offset)
    g.setAttribute('position',at(3,POS));g.setAttribute('uv',new T.BufferAttribute(uvs,2));g.setAttribute('fxAge',at(3,AGE));g.setAttribute('fxColor',at(4,COLOR));g.setIndex(new T.BufferAttribute(indices,1));g.setDrawRange(0,0)
    if(mark)g.setAttribute('fxRun',at(2,RUN))
    if(this.facing)g.setAttribute('fxSide',at(4,SIDE))
    // Marks attenuate destination RGB and preserve its alpha on both canvas and HDR targets.
    const d=attribute('fxAge','vec3'),age=this.clock.sub(d.x).div(d.y)
    // rgb, and in w how deep a print the ground takes (tyre marks only; see treads.ts).
    const tint=attribute('fxColor','vec4')
    // One material serves both water halves: which half a draw is comes from its mesh
    // (waterHalfWeight 'auto', set by attachWaterHalf), so the far half builds nothing of its own.
    const makeMaterial = () => {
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
        const seen=far.mul(groundSeenThroughWaterNode()).mul(waterHalfWeight(positionWorld,'auto'))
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
        if(this.facing){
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
            if(this.facing){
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
            out.assign(base.mul(waterHalfWeight(positionWorld,'auto')))
          })
          return out
        })()
      }
      return m
    }
    const baseOrder = additive ? 2 : 1
    this.mesh=new T.Mesh(g,makeMaterial());this.mesh.frustumCulled=false;this.mesh.renderOrder=baseOrder
    this.beyond=new T.Mesh(g,this.mesh.material)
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
    const v=this.vertices.array as Float32Array,S=this.stride,q=i*4*S
    const sxH=side.x*half,syH=side.y*half,szH=side.z*half
    // Corners a+side, a-side, b+side, b-side; end a laid at bornA, end b now.
    this.corner(v,q,a.x+sxH,a.y+syH,a.z+szH,bornA,life,alphaA,colorA,tread)
    this.corner(v,q+S,a.x-sxH,a.y-syH,a.z-szH,bornA,life,alphaA,colorA,tread)
    this.corner(v,q+2*S,b.x+sxH,b.y+syH,b.z+szH,now,life,alphaB,colorB,tread)
    this.corner(v,q+3*S,b.x-sxH,b.y-syH,b.z-szH,now,life,alphaB,colorB,tread)
    v[q+RUN]=startA;v[q+RUN+1]=OPEN_END;v[q+S+RUN]=startA;v[q+S+RUN+1]=OPEN_END
    v[q+2*S+RUN]=startB;v[q+2*S+RUN+1]=OPEN_END;v[q+3*S+RUN]=startB;v[q+3*S+RUN+1]=OPEN_END
    this.expiry[i]=now+life
    this.heights.add(Math.min(a.y,b.y)-half,Math.max(a.y,b.y)+half,now+life,now)
    // Neighbouring quads share one range, so a frame's quads are one upload (fx/updateRanges.ts).
    markRange(this.vertices,q,4*S);this.vertices.needsUpdate=true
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
    if(!this.facing||!Number.isFinite(a.x+a.y+a.z+b.x+b.y+b.z+width+life+alphaA+alphaB+bornA)||a.distanceToSquared(b)>900||!(life>0))return -1
    const i=this.take(into)
    if(i===-1)return -1
    const serial=this.takenSerial,now=this.clock.value,half=width*.5
    let ax=b.x-a.x,ay=b.y-a.y,az=b.z-a.z
    const l=Math.sqrt(ax*ax+ay*ay+az*az)
    if(l>1e-6){const invL=1/l;ax*=invL;ay*=invL;az*=invL}else{ax=0;ay=0;az=1}
    const v=this.vertices.array as Float32Array,S=this.stride,q=i*4*S
    // Corners on the centre line (the shader pushes them out by fxSide): a twice, then b twice.
    this.corner(v,q,a.x,a.y,a.z,bornA,life,alphaA,color,1);this.sideAt(v,q,ax,ay,az,half)
    this.corner(v,q+S,a.x,a.y,a.z,bornA,life,alphaA,color,1);this.sideAt(v,q+S,ax,ay,az,-half)
    this.corner(v,q+2*S,b.x,b.y,b.z,now,life,alphaB,color,1);this.sideAt(v,q+2*S,ax,ay,az,half)
    this.corner(v,q+3*S,b.x,b.y,b.z,now,life,alphaB,color,1);this.sideAt(v,q+3*S,ax,ay,az,-half)
    this.expiry[i]=now+life
    this.heights.add(Math.min(a.y,b.y)-half,Math.max(a.y,b.y)+half,now+life,now)
    markRange(this.vertices,q,4*S);this.vertices.needsUpdate=true
    this.mesh.geometry.setDrawRange(0,this.count*6);this.mesh.visible=true
    return i+this.capacity*serial
  }
  /** One vertex's position, fxAge and fxColor, at float `o` of `v`. */
  private corner(v:Float32Array,o:number,x:number,y:number,z:number,born:number,life:number,alpha:number,c:T.Color,tread:number){
    v[o+POS]=x;v[o+POS+1]=y;v[o+POS+2]=z
    v[o+AGE]=born;v[o+AGE+1]=life;v[o+AGE+2]=alpha
    v[o+COLOR]=c.r;v[o+COLOR+1]=c.g;v[o+COLOR+2]=c.b;v[o+COLOR+3]=tread
  }
  /** A facing trail vertex's direction along the trail and signed half width. */
  private sideAt(v:Float32Array,o:number,x:number,y:number,z:number,half:number){v[o+SIDE]=x;v[o+SIDE+1]=y;v[o+SIDE+2]=z;v[o+SIDE+3]=half}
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
    const v=this.vertices.array as Float32Array,S=this.stride,q=i*4*S
    v[q+RUN+1]=endA;v[q+S+RUN+1]=endA;v[q+2*S+RUN+1]=endB;v[q+3*S+RUN+1]=endB
    markRange(this.vertices,q,4*S);this.vertices.needsUpdate=true
  }
  /**
   * Collapse quads whose life is over, oldest first, so they draw nothing. A quad that outlives
   * an older one waits for it; lives differ by surface, so a few faded quads may be kept a
   * little longer than they need. Once none is left, the ring starts again from empty.
   */
  expire(){
    if(this.live===0){if(this.count>0)this.clear();this.settle();return}
    const now=this.clock.value,a=this.vertices.array as Float32Array,cap=this.capacity,S=this.stride
    let changed=false
    while(this.live>0&&this.expiry[this.oldest]<=now){
      // Collapse the quad onto its first corner: it draws nothing.
      const i=this.oldest,base=i*4*S
      const x0=a[base+POS],y0=a[base+POS+1],z0=a[base+POS+2]
      for(let k=1;k<4;k++){const o=base+k*S+POS;a[o]=x0;a[o+1]=y0;a[o+2]=z0}
      markRange(this.vertices,base,4*S);changed=true
      let next=i+1;if(next===cap)next=0
      this.oldest=next;this.live--
    }
    if(changed&&this.live>0)this.vertices.needsUpdate=true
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
    const a=this.vertices.array as Float32Array
    for(let i=POS;i<a.length;i+=this.stride){a[i]+=dx;a[i+2]+=dz}
    // One range over the whole buffer. Emits later this frame add their own small ranges, which
    // overlap it harmlessly; replacing it would upload only those and lose the shift.
    this.vertices.clearUpdateRanges();this.vertices.addUpdateRange(0,a.length);this.vertices.needsUpdate=true
  }
  clear(){
    this.heights.clear()
    this.count=this.cursor=this.live=this.oldest=0;this.mesh.geometry.setDrawRange(0,0)
    this.vertices.clearUpdateRanges()
  }
  dispose(){this.detachHalf();this.beyond.dispose();(this.beyond.material as T.Material).dispose();this.mesh.removeFromParent();this.mesh.geometry.dispose();this.mesh.material.dispose()}
}
