import { waterWakeLook } from '../../../shared/previewParams'
import * as T from 'three/webgpu'
import { Break, Fn, If, Loop, abs, float, max, renderGroup, texture, uniform, uniformArray, uv, vec2, vec3, vec4 } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const vec2Hermite0 = (x: any, invSpan: number): any => {
  const u = x.mul(invSpan).clamp(0, 1).toVar()
  return u.mul(u).mul(vec2(3).sub(u.mul(2)))
}
import { defineParam, waterRippleIsotropic } from '../../../shared/params'
import { resolvedQualityProfile } from '../../core/quality'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import { DisturbanceQueue, RipplePulses, RippleSleep, snappedOrigin } from './rippleMath'

const EMPTY_RIPPLE_TEX = (() => {
  const tex = new T.DataTexture(new Uint8Array(4), 1, 1)
  tex.minFilter = T.LinearFilter
  tex.magFilter = T.LinearFilter
  tex.wrapS = T.ClampToEdgeWrapping
  tex.wrapT = T.ClampToEdgeWrapping
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return tex
})()

export const waterRipples = defineParam<boolean>({id:'water.ripples',label:'Simulated ripples',group:'Water',scope:'client',default:true})
export { waterWakeLook }
export const waterRippleSize = defineParam({id:'water.rippleSize',label:'Ripple window (m)',group:'Water',scope:'client',default:128,min:32,max:256,step:16})
/** Every ripple source at once (vehicles, Zorbs and effects each have their own in spray.ts). */
export const waterRippleGain = defineParam({id:'water.rippleGain',label:'Ripples: overall strength',group:'Water',scope:'client',default:1,min:0,max:4,step:.05})
/**
 * How fast ripples run out across the water, m/s. Slower than a hull reads as a V behind it (the
 * hull outruns its own rings); 12 m/s before 30 November 2026, faster than most driving, so a
 * wake was a blur of rings instead.
 */
export const waterRippleSpeed = defineParam({id:'water.rippleSpeed',label:'Ripples: speed (m/s)',group:'Water',scope:'client',default:4.5,min:1,max:20,step:.1})
/** Seconds for a ripple to fall to about a third (1/e); 1 s before 30 November 2026. */
export const waterRipplePersistence = defineParam({id:'water.ripplePersistence',label:'Ripples: persistence (s)',group:'Water',scope:'client',default:1.8,min:.3,max:6,step:.05})
/** Metres the surface's vertices rise per unit of ripple height (the light always takes the full slope). 0: lighting only. */
export const waterRippleLift = defineParam({id:'water.rippleLift',label:'Ripples: surface lift (m)',group:'Water',scope:'client',default:.22,min:0,max:1,step:.01})
/** Most a cell of the field may stand above or below rest: whatever is poured in, it never grows past this. */
export const RIPPLE_HEIGHT_MAX = 3
/** Slope the light takes per unit of the field's height gradient: the rings read in the shading at chase distance, over the chop. */
const RIPPLE_SLOPE = 2.5

/** RG stores total height and its previous value. BA stores the same pair without bow/stern forcing. Fixed 120 Hz, c from water.rippleSpeed, CFL <= .5. */
export class Ripples {
  private targets: T.RenderTarget[] = []
  private queue = new DisturbanceQueue()
  private sleep = new RippleSleep()
  private pulses = new RipplePulses()
  /** Simulation passes rendered since creation: evidence that an undisturbed field costs none. */
  readonly stats = { passes: 0 }
  // The field's corner and centre follow the camera, set once in update() before the simulation
  // passes and never inside them: one shared copy per pass, not one per water mesh.
  private origin = uniform(new T.Vector2()).setGroup(renderGroup)
  private center = uniform(new T.Vector2(64, 64)).setGroup(renderGroup)
  private shift = uniform(new T.Vector2())
  private extent = uniform(128)
  private halfExtent = uniform(64)
  private invExtent = uniform(1 / 128)
  private slopeScale = uniform((RIPPLE_SLOPE * 256 * 0.5) / 128)
  private active = uniform(0)
  private wakeSheen = uniform(1).setGroup(renderGroup).onRenderUpdate(()=>waterWakeLook.value === 1 ? .018 : 1)
  private stepWave = uniform(0)
  private isotropic = uniform(0)
  private coeff = uniform(0.01)
  private keep = uniform(.992)
  private lastPersistence = -1
  private lastSleepPersistence = -1
  private lastSpeed = -1
  private lastSizeForCoeff = -1
  private readonly savedClear = new T.Color()
  private eventVecs = Array.from({length:32},()=>new T.Vector4(0,0,1,0))
  private eventNodes = uniformArray(this.eventVecs, 'vec4')
  private eventCount = uniform(0)
  private source = texture(EMPTY_RIPPLE_TEX)
  private quad: T.QuadMesh | null = null
  private coveredDiscovered = false
  private coveredConfirmed = false
  private index = 0
  private accumulator = 0
  private positioned = false
  private tileSize = uniform(0)
  private invTileSize = uniform(0)
  readonly cells = 256
  private renderer!:T.WebGPURenderer
  /** Binding is separate so sea materials can capture nodes before game systems exist. */
  attach(renderer:T.WebGPURenderer):void {
    if(this.renderer!==renderer)this.dispose()
    this.renderer=renderer
  }
  /** Set the wrapping world width; zero is an unbounded flat lab. */
  configure(tileSize:number) {
    this.resetField()
    const t = Math.max(0, tileSize)
    this.tileSize.value = t
    this.invTileSize.value = t > 0 ? 1 / t : 0
  }
  disturb(x:number,z:number,radius:number,strength:number,hullWake=false) {
    if(!waterRipples.value)return
    if(!Number.isFinite(x)||!Number.isFinite(z)||!Number.isFinite(radius)||!Number.isFinite(strength))return
    strength*=waterRippleGain.value
    if(!Number.isFinite(strength)||strength===0)return
    const tile=this.tileSize.value
    if(tile>0&&this.positioned){const inv=this.invTileSize.value;x+=Math.round((this.origin.value.x+this.extent.value*0.5-x)*inv)*tile;z+=Math.round((this.origin.value.y+this.extent.value*0.5-z)*inv)*tile}
    this.queue.push(x,z,radius,strength,hullWake)
  }
  /**
   * A hit on the water: a crater `radius` metres across pushed down by `strength` at once, then
   * the same spot worked up and down for a moment (RipplePulses), so tight rings run out from it.
   */
  splash(x:number,z:number,radius:number,strength:number) {
    if(!waterRipples.value||!Number.isFinite(x)||!Number.isFinite(z)||!Number.isFinite(radius)||!Number.isFinite(strength))return
    this.disturb(x,z,radius,-strength)
    this.disturb(x,z,radius*1.8,strength*.4)
    this.pulses.add(x,z,Math.max(.6,radius*.4),strength*.5)
  }
  private invCells = 1 / 256
  private lastEventCount = 0
  // TSL node arguments intentionally accept any node shape supplied by the sea material.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private sampleHeight(p:any,lighting=false):any {
    // Always sample mip 0 explicitly: the field has no mipmaps, and rippleSlope/rippleLift sample inside
    // a non-uniform If(inWindow) branch where implicit-derivative sampling is invalid in WGSL.
    const field=this.source.sample(p).level(float(0)).toVar()
    return lighting ? this.wakeSheen.equal(1).select(field.r,field.b.add(field.r.sub(field.b).mul(this.wakeSheen))) : field.r
  }
  private sampleCoord(p:any,lighting=false):any {
    // Since 0.06 < 0.5, smoothstep(0, 0.06, p) * smoothstep(0, 0.06, 1 - p) === smoothstep(0, 0.06, min(p, 1 - p)).
    const e2=vec2Hermite0(p.min(float(1).sub(p)), 1 / 0.06).toVar()
    return this.sampleHeight(p,lighting).mul(e2.x.mul(e2.y)).mul(this.active)
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rippleHeight(worldXZ:any,lighting=false):any {
    const compute=Fn(([xz]:[any])=>{
      const out=float(0).toVar()
      // Uniform guard skips tile wrap, bounds math, smoothsteps, and texture fetch when ripples are asleep or outside the box.
      If(this.active.greaterThan(.5),()=>{
        const delta=xz.sub(this.center).toVar()
        const local: any=this.tileSize.greaterThan(0).select(delta.sub(delta.mul(this.invTileSize).add(.5).floor().mul(this.tileSize)),delta).toVar()
        const absLocal: any=local.abs().toVar()
        If(max(absLocal.x,absLocal.y).lessThan(this.halfExtent),()=>{
          const p=local.mul(this.invExtent).add(.5).toVar()
          const margin=vec2(.5).sub(absLocal.mul(this.invExtent)).toVar()
          const edge=float(1).toVar()
          // Inner 88% of the ripple window (margin >= 0.06 on both axes, 77.4% of area) has edge === 1.
          If(margin.x.min(margin.y).lessThan(0.06),()=>{
            const e2=vec2Hermite0(margin, 1 / 0.06).toVar()
            edge.assign(e2.x.mul(e2.y))
          })
          out.assign(this.sampleHeight(p,lighting).mul(edge).mul(this.active))
        })
      })
      return out
    })
    return compute(worldXZ).toVar()
  }
  /** Metres to lift a surface vertex at `worldXZ` (water.rippleLift): the field made solid. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rippleLift(worldXZ:any):any {
    const compute=Fn(([xz]:[any])=>{
      const out=float(0).toVar()
      // Uniform guard skips tile wrap, 4 smoothsteps, and texture fetch on every sea vertex when asleep.
      If(this.active.greaterThan(.5).and(this.lift.greaterThan(.001)),()=>{
        const delta=xz.sub(this.center).toVar()
        const local: any=this.tileSize.greaterThan(0).select(delta.sub(delta.mul(this.invTileSize).add(.5).floor().mul(this.tileSize)),delta).toVar()
        const absLocal: any=local.abs().toVar()
        If(max(absLocal.x,absLocal.y).lessThan(this.halfExtent),()=>{
          const p=local.mul(this.invExtent).add(.5).toVar()
          const margin=vec2(.5).sub(absLocal.mul(this.invExtent)).toVar()
          const edge=float(1).toVar()
          If(margin.x.min(margin.y).lessThan(0.06),()=>{
            const e2=vec2Hermite0(margin, 1 / 0.06).toVar()
            edge.assign(e2.x.mul(e2.y))
          })
          out.assign(this.sampleHeight(p,false).mul(edge).mul(this.active).mul(this.lift))
        })
      })
      return out
    })
    return compute(worldXZ).toVar()
  }
  private lift = uniform(waterRippleLift.value).setGroup(renderGroup).onRenderUpdate(()=>waterRippleLift.value)
  /** Surface slope (dx, dz) directly, sharing one 4-smoothstep window edge instead of 4x4 + normalize + div. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rippleSlope(worldXZ:any):any {
    const compute=Fn(([xz]:[any])=>{
      const s=vec2(0,0).toVar()
      // Uniform guard skips tile wrap and bounds math on every sea pixel when ripples are asleep.
      If(this.active.greaterThan(.5),()=>{
        const delta=xz.sub(this.center).toVar()
        const local: any=this.tileSize.greaterThan(0).select(delta.sub(delta.mul(this.invTileSize).add(.5).floor().mul(this.tileSize)),delta).toVar()
        const absLocal: any=local.abs().toVar()
        If(max(absLocal.x,absLocal.y).lessThan(this.halfExtent),()=>{
          const coord=local.mul(this.invExtent).add(.5).toVar()
          const inv=this.invCells
          const margin=vec2(.5).sub(absLocal.mul(this.invExtent)).toVar()
          const edge=float(1).toVar()
          If(margin.x.min(margin.y).lessThan(0.06),()=>{
            const e2=vec2Hermite0(margin, 1 / 0.06).toVar()
            edge.assign(e2.x.mul(e2.y))
          })
          const scale=this.slopeScale.mul(edge)
          // Difference total (r) and calm (b) channels together, then apply wakeSheen once to the vec2 gradient.
          const sR=this.source.sample(coord.add(vec2(inv,0))).level(float(0)).rb
          const sL=this.source.sample(coord.sub(vec2(inv,0))).level(float(0)).rb
          const sU=this.source.sample(coord.add(vec2(0,inv))).level(float(0)).rb
          const sD=this.source.sample(coord.sub(vec2(0,inv))).level(float(0)).rb
          const dX=sR.sub(sL).toVar(), dZ=sU.sub(sD).toVar()
          const gradR=vec2(dX.x,dZ.x), gradB=vec2(dX.y,dZ.y)
          const grad=this.wakeSheen.equal(1).select(gradR,gradB.add(gradR.sub(gradB).mul(this.wakeSheen)))
          s.assign(grad.mul(scale))
        })
      })
      return s
    })
    return compute(worldXZ).toVar()
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rippleNormal(worldXZ:any):any {
    const s = this.rippleSlope(worldXZ)
    return vec3(s.x.negate(), 1, s.y.negate()).normalize()
  }
  private allocate() {
    this.targets=Array.from({length:2},()=>{
      const rt=new T.RenderTarget(this.cells,this.cells,{type:T.HalfFloatType,format:T.RGBAFormat,minFilter:T.LinearFilter,magFilter:T.LinearFilter,depthBuffer:false})
      stampSwappableTexture(rt.texture,false)
      return rt
    })
    this.flatten()
    // Fresh targets restart the ping-pong. Keeping an old index of 1 made the next step
    // render into targets[0] while sampling it.
    this.source.value=this.targets[0].texture;this.index=0
    const material=new T.MeshBasicNodeMaterial()
    const desktop = resolvedQualityProfile() === 'desktop'
    material.fragmentNode=Fn(()=>{
      const uvCur=uv().toVar()
      const p=uvCur.add(this.shift).toVar(), d=1/this.cells
      const inside=p.x.greaterThanEqual(0).and(p.x.lessThanEqual(1)).and(p.y.greaterThanEqual(0)).and(p.y.lessThanEqual(1))
      const baseCur=vec2(0).toVar(), basePrior=vec2(0).toVar()
      // Guard texture fetches behind inside/stepWave so border-shifted and injection-only passes skip 4-5 reads.
      If(inside,()=>{
        const state=this.source.sample(p).level(float(0)).toVar(), h=state.rb, previous=state.ga
        If(this.stepWave.greaterThan(0),()=>{
          const sample=(offset:any)=>this.source.sample(p.add(offset)).level(float(0)).rb
          const sides=sample(vec2(d,0)).add(sample(vec2(-d,0))).add(sample(vec2(0,d))).add(sample(vec2(0,-d)))
          const axial=sides.sub(h.mul(4))
          const lap=desktop ? axial.toVar() : axial
          // Mehrstellen on both wave fields. Only a live desktop wave step can read the diagonals.
          if (desktop) If(this.isotropic.greaterThan(0), () => {
            const diag=sample(vec2(d,d)).add(sample(vec2(-d,d))).add(sample(vec2(d,-d))).add(sample(vec2(-d,-d)))
            lap.assign(sides.mul(4).add(diag).sub(h.mul(20)).mul(1/6))
          })
          // Bounded whatever is poured in, so the field can never run away.
          baseCur.assign(h.mul(2).sub(previous).mul(this.keep).add(lap.mul(this.coeff)).clamp(-RIPPLE_HEIGHT_MAX,RIPPLE_HEIGHT_MAX))
          basePrior.assign(h)
        }).Else(()=>{
          baseCur.assign(h)
          basePrior.assign(previous)
        })
      })
      const impulse=vec2(0).toVar()
      If(this.eventCount.greaterThan(0),()=>{
        const world=uvCur.mul(this.extent).add(this.origin).toVar()
        const sum=vec2(0).toVar()
        // Bounded loop over active eventCount breaks immediately instead of checking all 32 slots per texel.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        Loop(32,({i}:any)=>{
          If(float(i).greaterThanEqual(this.eventCount),()=>{Break()})
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const e: any=this.eventNodes.element(i).toVar()
          If(e.w.notEqual(0),()=>{
            const deltaE = world.sub(e.xy).toVar()
            const r = e.z.abs().toVar()
            const d2 = deltaE.dot(deltaE).toVar()
            // Guard sqrt/div/select behind d2 < r^2 (skips ~98% of 256x256 texels per active disturbance).
            If(d2.lessThan(r.mul(r)),()=>{
              const fall=float(1).sub(d2.sqrt().div(r)).toVar()
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const kick: any=fall.mul(fall).mul(e.w).toVar()
              sum.addAssign(vec2(kick,e.z.lessThan(0).select(0,kick)))
            })
          })
        })
        impulse.assign(sum)
      })
      const uvEdge = uvCur.min(float(1).sub(uvCur)).toVar()
      const edge = float(1).toVar()
      // 88.4% of simulation texels lie inside [0.03, 0.97]^2 where edge == 1: skip border Hermite there.
      If(uvEdge.x.lessThan(0.03).or(uvEdge.y.lessThan(0.03)), () => {
        const e2 = vec2Hermite0(uvEdge, 1 / 0.03).toVar()
        edge.assign(e2.x.mul(e2.y))
      })
      const current=baseCur.add(impulse).clamp(-RIPPLE_HEIGHT_MAX,RIPPLE_HEIGHT_MAX).mul(edge).toVar()
      const prior=basePrior.add(impulse).clamp(-RIPPLE_HEIGHT_MAX,RIPPLE_HEIGHT_MAX).mul(edge).toVar()
      return vec4(current.x,prior.x,current.y,prior.y)
    })()
    this.quad=new T.QuadMesh(material)
    this.quad.name='water-ripple-simulation'
  }
  /** Submit the first flat field under cover. Discovery defers pipeline compile; confirmation renders for real (#151). */
  prepareCovered(discover = false) {
    if (discover) {
      if (this.coveredConfirmed || this.coveredDiscovered) return
      if (!this.quad) this.allocate()
      const saved = this.renderer.getRenderTarget()
      try {
        this.renderer.setRenderTarget(this.targets[1])
        this.quad!.render(this.renderer)
        this.coveredDiscovered = true
      } finally { this.renderer.setRenderTarget(saved) }
      return
    }
    if (this.coveredConfirmed) return
    if (!this.quad) this.allocate()
    const saved = this.renderer.getRenderTarget()
    try {
      this.renderer.setRenderTarget(this.targets[1])
      this.quad!.render(this.renderer)
      this.coveredConfirmed = true
    } finally { this.renderer.setRenderTarget(saved) }
  }
  /** Zero both height buffers: a fresh field, and one waking after its window moved unseen. */
  private flatten() {
    const saved=this.renderer.getRenderTarget(), clear=this.renderer.getClearColor(this.savedClear), alpha=this.renderer.getClearAlpha()
    this.renderer.setClearColor(0,0)
    for(const target of this.targets){this.renderer.setRenderTarget(target);this.renderer.clear()}
    this.renderer.setRenderTarget(saved);this.renderer.setClearColor(clear,alpha)
  }
  private resetField() {
    this.active.value=0
    this.positioned=false
    this.accumulator=0
    this.queue.drain()
    this.pulses.clear()
    this.sleep.reset()
  }
  /** Put the ripple field back to sleep and clear queued disturbances on world switch. */
  clear() { this.resetField() }
  private readonly emitDisturb = (x: number, z: number, r: number, s: number) => this.disturb(x, z, r, s)
  update(dt:number,cameraX:number,cameraZ:number) {
    if(!this.renderer)return
    if(!waterRipples.value){
      if(this.positioned||this.queue.events.length||this.pulses.count)this.resetField()
      return
    }
    if(!Number.isFinite(cameraX)||!Number.isFinite(cameraZ))return
    const safeDt=Number.isFinite(dt)?Math.max(0,dt):0
    if(this.pulses.count)this.pulses.step(safeDt,this.emitDisturb)
    // Per 120 Hz step, so the field falls to 1/e over water.ripplePersistence seconds.
    const persistence=Math.max(.05,waterRipplePersistence.value)
    if(persistence!==this.lastSleepPersistence){
      this.lastSleepPersistence=persistence
      this.sleep.settle=Math.max(10,persistence*7)
    }
    // Asleep until something disturbs the water: no passes, no uploads, and the sea shader
    // reads a flat field through `active`. The targets and pipeline stay, so waking is free.
    if(!this.sleep.step(this.queue.events.length,safeDt)){
      if(this.active.value){this.active.value=0;this.positioned=false;this.accumulator=0}
      return
    }
    const size=waterRippleSize.value
    const speed=waterRippleSpeed.value
    const isotropic = waterRippleIsotropic.value ? 1 : 0
    if(speed!==this.lastSpeed||size!==this.lastSizeForCoeff||isotropic!==this.isotropic.value){
      this.isotropic.value=isotropic
      this.lastSpeed=speed;this.lastSizeForCoeff=size
      const cfl=(speed*(this.cells/120))/size
      // The coefficient is CFL squared. Keep the original axial tuning for lower presets.
      this.coeff.value=Math.min(isotropic ? .25 : .5,cfl*cfl)
    }
    if(persistence!==this.lastPersistence){this.lastPersistence=persistence;this.keep.value=Math.exp(-1/(120*persistence))}
    if(size!==this.extent.value){
      // Old texels represent different world positions at the new extent. Start flat
      // at the camera, then apply this frame's disturbances in world coordinates.
      this.extent.value=size
      this.halfExtent.value=size*0.5
      this.invExtent.value=1/size
      this.slopeScale.value=(RIPPLE_SLOPE*this.cells*0.5)/size
      this.positioned=false
      this.accumulator=0
    }
    if(!this.quad)this.allocate()
    else if(!this.positioned)this.flatten()
    const tile=this.tileSize.value
    if(tile>0&&this.positioned){const invT=this.invTileSize.value, halfS=size*0.5;cameraX+=Math.round((this.origin.value.x+halfS-cameraX)*invT)*tile;cameraZ+=Math.round((this.origin.value.y+halfS-cameraZ)*invT)*tile}
    const next=snappedOrigin(cameraX,cameraZ,this.cells,size)
    const invS=this.invExtent.value
    this.shift.value.set(this.positioned?(next.x-this.origin.value.x)*invS:0,this.positioned?(next.z-this.origin.value.y)*invS:0)
    this.origin.value.set(next.x,next.z);this.center.value.set(next.x+size*0.5,next.z+size*0.5);this.positioned=true;this.active.value=1
    this.accumulator+=Math.min(.05,safeDt)
    const count=Math.min(6,Math.floor(this.accumulator*120));this.accumulator-=count*(1/120)
    const events=this.queue.drain()
    const activeEvents=Math.min(this.eventVecs.length,events.length)
    this.eventCount.value=activeEvents
    const touch=Math.max(activeEvents,this.lastEventCount)
    for(let i=0;i<touch;i++){
      const e=events[i]
      if(e)this.eventVecs[i].set(e.x,e.z,e.hullWake ? -e.radius : e.radius,e.strength)
      else this.eventVecs[i].set(0,0,1,0)
    }
    this.lastEventCount=activeEvents
    // On high-refresh displays (120+ Hz), sub-step frames with no wave tick, no events, and no window
    // shift are pure identity copies; skip the redundant 256x256 GPU ping-pong pass.
    if(count===0&&activeEvents===0&&this.shift.value.x===0&&this.shift.value.y===0)return
    const saved=this.renderer.getRenderTarget()
    try {
      for(let i=0;i<Math.max(1,count);i++){
        this.stepWave.value=count>0?1:0
        this.index=1-this.index;this.renderer.setRenderTarget(this.targets[this.index]);this.quad!.render(this.renderer);this.stats.passes++
        this.source.value=this.targets[this.index].texture;this.shift.value.set(0,0)
        if(i===0 && activeEvents>0){
          this.eventCount.value=0
          for(let k=0;k<activeEvents;k++)this.eventVecs[k].w=0
          this.lastEventCount=0
        }
      }
    } finally {this.renderer.setRenderTarget(saved)}
  }
  /** Borrow the latest ping-pong target. A sleeping field has no light to project. */
  get causticSource() {
    return {
      texture: this.source.value, active: this.active.value > 0,
      center: this.center.value as Readonly<T.Vector2>, extent: this.extent.value, wrap: this.tileSize.value,
    } as const
  }

  dispose(){this.source.value=EMPTY_RIPPLE_TEX;for(const t of this.targets)deferTextureDispose(t);this.targets=[];(this.quad?.material as T.Material | undefined)?.dispose();this.quad?.dispose();this.quad=null;this.coveredDiscovered=false;this.coveredConfirmed=false;this.resetField()}
}

/** Shared by the sea shader and the game effects system; no GPU targets until enabled. */
export const rippleField=new Ripples()
