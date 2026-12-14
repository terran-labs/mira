import type { Terrain } from '../world/Terrain'
import type { CavernPlacement } from '../world/terrain/caves/cavernShape'
import type { SeaCaveSite } from '../world/terrain/SeaCaves'
import { IdlePlug, unit } from './Engine'
import { kRate } from './kRate'
export type AudioTerrain = Terrain & {
  readonly size?: number
  readonly data?: {
    readonly size: number
    readonly cell: number
    readonly caverns?: readonly CavernPlacement[]
  }
  vents?(): readonly { x: number; y: number; z: number }[]
  thermalVentSites?(): readonly { x: number; y: number; z: number; height: number }[]
  readonly seaCaves?: { sites(): readonly SeaCaveSite[] }
  waterfallProximity?(p: { x: number; y: number; z: number }): number
  monumentProximity?(p: { x: number; y: number; z: number }): number
  archDraftIntensity?(p: { x: number; y: number; z: number }, v: { x: number; z: number }): number
}
/** The landmark's chord is its own voice since 3 December 2026 (landmarkVoice.ts). */
export interface WorldAudioMix { waterfall?: number; archDraft?: number }
const RING_RADII = [0, 12, 32, 70] as const
const RING_RADII_SQ = [0, 144, 1024, 4900] as const
const INV_70 = 1 / 70
const RING_COS = Array.from({ length: 8 }, (_, i) => Math.cos((i * Math.PI) / 4))
const RING_SIN = Array.from({ length: 8 }, (_, i) => Math.sin((i * Math.PI) / 4))

export function lavaProximity(terrain:AudioTerrain,p:{x:number;y:number;z:number}):number {
  if(terrain.hasLava&&!terrain.hasLava())return 0
  let near=0
  const px=p.x,py=p.y,pz=p.z
  // Sparse rings find nearby rivers and coastlines without scanning the terrain mesh.
  // Radii increase monotonically, so stop checking outer rings once a closer hit beats them.
  const liquidKindAt=terrain.liquidKindAt
  if(liquidKindAt){
    const liquidHeightAt=terrain.liquidHeightAt
    let bestD2=10000
    for(let r=0;r<RING_RADII.length;r++){
      const r2=RING_RADII_SQ[r]
      if(r2>=bestD2)break
      const radius=RING_RADII[r]
      const n=radius?8:1
      for(let i=0;i<n;i++){
        const x=px+RING_COS[i]*radius,z=pz+RING_SIN[i]*radius
        if(liquidKindAt.call(terrain,x,z)!=='lava')continue
        const y=liquidHeightAt?liquidHeightAt.call(terrain,x,z):-Infinity
        if(Number.isFinite(y)){
          const dy=py-y,d2=r2+dy*dy
          if(d2<bestD2)bestD2=d2
        }
      }
    }
    if(bestD2<10000)near=unit(1-Math.sqrt(bestD2)*0.01)
  }
  const vents=terrain.vents?.()
  if(vents&&near<1){
    const maxVentD=(1-near)*70
    let bestVentD2=maxVentD*maxVentD
    for(let i=0,n=vents.length;i<n;i++){
      const v=vents[i],dx=v.x-px
      const dx2=dx*dx
      if(dx2>=bestVentD2)continue
      const dz=v.z-pz,h2=dx2+dz*dz
      if(h2>=bestVentD2)continue
      const dy=v.y-py,d2=h2+dy*dy
      if(d2<bestVentD2)bestVentD2=d2
    }
    if(bestVentD2<maxVentD*maxVentD){
      const ventNear=unit(1-Math.sqrt(bestVentD2)*INV_70)
      if(ventNear>near)near=ventNear
    }
  }
  return near
}
export class WorldAudio {
  private readonly source:AudioBufferSourceNode
  private readonly filter:BiquadFilterNode
  private readonly gain:GainNode
  private readonly pulse:OscillatorNode
  private readonly depth:GainNode
  private readonly fallsSource:AudioBufferSourceNode
  private readonly fallsFilter:BiquadFilterNode
  private readonly fallsGain:GainNode
  private readonly archSource:AudioBufferSourceNode
  private readonly archFilter:BiquadFilterNode
  private readonly archGain:GainNode
  private readonly lavaPlug:IdlePlug
  private readonly fallsPlug:IdlePlug
  private readonly archPlug:IdlePlug
  private disposed=false
  private lastLevel=NaN
  private lastProx=NaN
  private lastFalls=NaN
  private lastDraft=NaN
  constructor(private readonly context:BaseAudioContext,output:AudioNode,noise:AudioBuffer){
    this.source=context.createBufferSource();this.source.buffer=noise;this.source.loop=true
    this.filter=context.createBiquadFilter();this.filter.type='lowpass';this.filter.frequency.value=135;this.filter.Q.value=1.2
    this.gain=context.createGain();this.gain.gain.value=0;this.source.connect(this.filter).connect(this.gain)
    this.lavaPlug=new IdlePlug(this.gain,output,2)
    this.pulse=context.createOscillator();this.pulse.frequency.value=3.7;this.depth=context.createGain();this.depth.gain.value=0;this.pulse.connect(this.depth).connect(this.gain.gain)
    this.fallsSource=context.createBufferSource();this.fallsSource.buffer=noise;this.fallsSource.loop=true
    this.fallsFilter=context.createBiquadFilter();this.fallsFilter.type='bandpass';this.fallsFilter.frequency.value=720;this.fallsFilter.Q.value=0.7
    this.fallsGain=context.createGain();this.fallsGain.gain.value=0;this.fallsSource.connect(this.fallsFilter).connect(this.fallsGain)
    this.fallsPlug=new IdlePlug(this.fallsGain,output,1.75)
    this.archSource=context.createBufferSource();this.archSource.buffer=noise;this.archSource.loop=true
    this.archFilter=context.createBiquadFilter();this.archFilter.type='bandpass';this.archFilter.frequency.value=340;this.archFilter.Q.value=2.2
    this.archGain=context.createGain();this.archGain.gain.value=0;this.archSource.connect(this.archFilter).connect(this.archGain)
    this.archPlug=new IdlePlug(this.archGain,output,0.5)
    this.source.start();this.pulse.start();this.fallsSource.start();this.archSource.start()
    // Filter and oscillator params glided by update(), once per quantum (kRate.ts). gain.gain stays a-rate: the pulse modulates it.
    kRate(this.filter.frequency,this.filter.Q,this.pulse.frequency,this.fallsFilter.frequency,this.fallsFilter.Q,this.archFilter.frequency,this.archFilter.Q)
  }
  update(proximity:number,enabled:boolean,extras?:WorldAudioMix,knownNow?:number):void{
    const prox=unit(proximity),level=enabled?prox*.3:0
    const falls=enabled&&extras?.waterfall?unit(extras.waterfall):0
    const draft=enabled&&extras?.archDraft?unit(extras.archDraft):0
    const dL=level-this.lastLevel,levelChanged=!(dL<=1e-4&&dL>=-1e-4)
    const dP=prox-this.lastProx,proxChanged=!(dP<=1e-4&&dP>=-1e-4)
    const dF=falls-this.lastFalls,fallsChanged=!(dF<=1e-4&&dF>=-1e-4)
    const dD=draft-this.lastDraft,draftChanged=!(dD<=1e-4&&dD>=-1e-4)
    if(!levelChanged&&!proxChanged&&!fallsChanged&&!draftChanged){
      if(this.lavaPlug.connected||this.fallsPlug.connected||this.archPlug.connected){
        const now=knownNow ?? this.context.currentTime
        this.lavaPlug.step(level,now);this.fallsPlug.step(falls,now);this.archPlug.step(draft,now)
      }
      return
    }
    const now=knownNow ?? this.context.currentTime
    this.lavaPlug.step(level,now);this.fallsPlug.step(falls,now);this.archPlug.step(draft,now)
    if(levelChanged){
      this.lastLevel=level
      this.gain.gain.setTargetAtTime(level,now,.4)
      this.depth.gain.setTargetAtTime(level*.55,now,.4)
    }
    if(proxChanged){
      this.lastProx=prox
      this.filter.frequency.setTargetAtTime(100+prox*110,now,.4)
    }
    if(fallsChanged){
      this.lastFalls=falls
      this.fallsGain.gain.setTargetAtTime(falls*.22,now,.35)
      this.fallsFilter.frequency.setTargetAtTime(580+falls*520,now,.35)
    }
    if(draftChanged){
      this.lastDraft=draft
      this.archGain.gain.setTargetAtTime(draft*.24,now,.09)
      this.archFilter.frequency.setTargetAtTime(340+draft*640,now,.09)
    }
  }
  dispose():void{
    if(this.disposed)return;this.disposed=true
    for(const s of [this.source,this.pulse,this.fallsSource,this.archSource])s.stop()
    for(const n of [this.source,this.pulse,this.filter,this.gain,this.depth,this.fallsSource,this.fallsFilter,this.fallsGain,this.archSource,this.archFilter,this.archGain])n.disconnect()
  }
}
