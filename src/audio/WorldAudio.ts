import { nearestImage } from '../../shared/wrap'
import type { Terrain } from '../world/Terrain'
import { alpineAscentActive } from '../world/terrain/alpineValley'
import type { TerrainData } from '../world/terrain/generate'
import type { CavernPlacement } from '../world/terrain/caves/cavernShape'
import { IdlePlug, unit } from './Engine'
import { kRate } from './kRate'
export type AudioTerrain = Terrain & {
  readonly geckoConcert?: import('./GeckoBand').GeckoConcert
  readonly alienBase?: import('../world/moonAlienBase').MoonAlienBase
  readonly size?: number
  readonly data?: {
    readonly size: number
    readonly cell: number
    readonly caverns?: readonly CavernPlacement[]
  } & Partial<Pick<TerrainData, 'seed' | 'settings' | 'layout'>>
  vents?(): readonly { x: number; y: number; z: number }[]
  thermalVentSites?(): readonly { x: number; y: number; z: number; height: number }[]
  waterfallProximity?(p: { x: number; y: number; z: number }): number
  monumentProximity?(p: { x: number; y: number; z: number }): number
  archDraftIntensity?(p: { x: number; y: number; z: number }, v: { x: number; z: number }): number
}
/** The landmark's chord is its own voice since 3 December 2026 (landmarkVoice.ts). */
export interface WorldAudioMix {
  waterfall?: number
  archDraft?: number
  ascent?: AlpineAscentAmbience
  storm?: { age: number; cycle: number; channel: number }
}

export interface AlpineAscentAmbience {
  /** Terrain identity for rejecting an old sample during a world switch. */
  data?: AudioTerrain['data']
  active: boolean
  exposure: number
  shore: number
}
const RING_RADII = [0, 12, 32, 70] as const
const RING_RADII_SQ = [0, 144, 1024, 4900] as const
const INV_70 = 1 / 70
const RING_COS = Array.from({ length: 8 }, (_, i) => Math.cos((i * Math.PI) / 4))
const RING_SIN = Array.from({ length: 8 }, (_, i) => Math.sin((i * Math.PI) / 4))

const soften = (value: number) => {
  const t = unit(value)
  return t * t * (3 - 2 * t)
}
const ASCENT_SHORE_RINGS = [0, 8, 24] as const

/** Positive for sea, negative for lakes. Sample on the existing spatial tick.
 * A deep ocean without a nearby bank has no breaking surf. */
export function coastProximity(terrain: AudioTerrain | undefined, p: { x: number; y: number; z: number }) {
  if (!terrain?.liquidBodyAt || !terrain.liquidLevelAt || !Number.isFinite(p.x + p.y + p.z)) return 0
  let water = 0, bank = 0
  for (const radius of ASCENT_SHORE_RINGS) {
    const reach = 1 - radius / 32
    for (let i = 0; i < (radius ? 8 : 1); i++) {
      const x = p.x + radius * RING_COS[i], z = p.z + radius * RING_SIN[i]
      const body = terrain.liquidBodyAt(x, z)
      if (!body) { bank = Math.max(bank, reach); continue }
      if (body.liquid !== 'water' || body.frozen || body.still) continue
      const level = terrain.liquidLevelAt(x, z)
      const gain = reach * soften(1 - Math.abs(p.y - level) / 32)
      if (gain > Math.abs(water)) water = body.kind === 'sea' ? gain : -gain
      if (!radius) bank = soften(1 - (level - terrain.heightAt(x, z)) / 6)
    }
    if (water && bank) break
  }
  return water * bank
}

/** Sample only in the existing spatial audio pass. Keep airborne lakeside
 * sound separate from open sea, frozen surfaces and underwater ambience. */
export function sampleAlpineAscentAmbience(
  terrain: AudioTerrain | undefined,
  p: { x: number; y: number; z: number },
  submerged: number,
  out: AlpineAscentAmbience,
): void {
  const data = terrain?.data
  out.data = data
  out.active = false
  out.exposure = 0
  out.shore = 0
  if (!terrain || !data || data.seed === undefined || !data.settings || submerged > 0 ||
      !alpineAscentActive(data as Pick<TerrainData, 'seed' | 'settings'>) ||
      !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return

  const { x, y, z } = p
  const highCountry = soften((y - 24) / Math.max(90, (data.layout?.summitHeight ?? 240) - 54))
  let shelter = 0
  // Broad ridges shelter one side of a bench. Compare them with the listener
  // instead of the ground below it, so a camera above the valley opens out.
  for (let i = 0; i < 8; i += 2) {
    const flank = terrain.heightAt(x + 27 * RING_COS[i], z + 27 * RING_SIN[i])
    shelter += soften((flank - y - 2) / 21)
  }
  out.active = true
  out.exposure = unit((0.26 + 0.74 * highCountry) * (1 - 0.68 * shelter / 4))

  const bodyAt = terrain.liquidBodyAt
  const levelAt = terrain.liquidLevelAt
  if (!bodyAt || !levelAt) return
  let near = 0
  for (const radius of ASCENT_SHORE_RINGS) {
    const samples = radius === 0 ? 1 : 8
    const reach = 1 - radius / 32
    for (let i = 0; i < samples; i++) {
      const sx = x + RING_COS[i] * radius
      const sz = z + RING_SIN[i] * radius
      const body = bodyAt.call(terrain, sx, sz)
      if (body?.kind !== 'inland' || body.liquid !== 'water' || body.frozen) continue
      const dy = y - levelAt.call(terrain, sx, sz)
      near = Math.max(near, reach * soften(1 - Math.abs(dy) / 36))
    }
    if (near >= reach) break
  }
  out.shore = near
}

export function lavaProximity(terrain:AudioTerrain,p:{x:number;y:number;z:number}):number {
  if(terrain.hasLava&&!terrain.hasLava())return 0
  const px=p.x,py=p.y,pz=p.z
  if(!Number.isFinite(px)||!Number.isFinite(py)||!Number.isFinite(pz))return 0
  let near=0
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
    const size=terrain.data?.size??terrain.size??0
    const maxVentD=(1-near)*70
    let bestVentD2=maxVentD*maxVentD
    for(let i=0,n=vents.length;i<n;i++){
      const v=vents[i]
      const vx=size>0?nearestImage(v.x,px,size):v.x
      const dx=vx-px
      const dx2=dx*dx
      if(dx2>=bestVentD2)continue
      const vz=size>0?nearestImage(v.z,pz,size):v.z
      const dz=vz-pz,h2=dx2+dz*dz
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
  private lastShore=NaN
  private lastDraft=NaN
  private lastStrike = NaN
  private rumble?: { filter: BiquadFilterNode; gain: GainNode; end: number }

  // Tap the existing noise source only while the distant roll is audible. The room
  // clock carries the delay, so a pause or a world change leaves no scheduled cue.
  private thunder(storm: WorldAudioMix['storm'], now: number): void {
    if (this.rumble && (!storm || now >= this.rumble.end)) {
      this.source.disconnect(this.rumble.filter)
      this.rumble.filter.disconnect()
      this.rumble.gain.disconnect()
      this.rumble = undefined
    }
    if (!storm || this.rumble || storm.cycle === this.lastStrike) return
    const arrival = storm.age - (1.2 + storm.channel * 0.9)
    if (arrival < 0 || arrival > 0.25) return
    this.lastStrike = storm.cycle
    const filter = this.context.createBiquadFilter(), gain = this.context.createGain()
    filter.type = 'lowpass'
    filter.Q.value = 1.4
    filter.frequency.setValueAtTime(210, now)
    filter.frequency.exponentialRampToValueAtTime(58, now + 1.7)
    gain.gain.setValueAtTime(0, now)
    gain.gain.linearRampToValueAtTime(0.17, now + 0.07)
    gain.gain.exponentialRampToValueAtTime(0.065, now + 0.24)
    gain.gain.linearRampToValueAtTime(0.105, now + 0.36)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 2.8)
    this.source.connect(filter).connect(gain).connect(this.output)
    this.rumble = { filter, gain, end: now + 2.8 }
  }

  constructor(private readonly context:BaseAudioContext,private readonly output:AudioNode,noise:AudioBuffer){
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
    if(this.disposed)return
    const now=knownNow ?? this.context.currentTime
    if(!Number.isFinite(now))return
    if (extras?.storm || this.rumble) this.thunder(enabled ? extras?.storm : undefined, now)
    const prox=unit(proximity),level=enabled?prox*.3:0
    const falls=enabled&&extras?.waterfall?unit(extras.waterfall):0
    const draft=enabled&&extras?.archDraft?unit(extras.archDraft):0
    const shore=enabled&&extras?.ascent?.active?unit(extras.ascent.shore):0
    const waterActivity=Math.max(falls,shore)
    const dL=level-this.lastLevel,levelChanged=!(dL<=1e-4&&dL>=-1e-4)
    const dP=prox-this.lastProx,proxChanged=!(dP<=1e-4&&dP>=-1e-4)
    const dF=falls-this.lastFalls,dS=shore-this.lastShore
    const waterChanged=!(dF<=1e-4&&dF>=-1e-4&&dS<=1e-4&&dS>=-1e-4)
    const dD=draft-this.lastDraft,draftChanged=!(dD<=1e-4&&dD>=-1e-4)
    if(!levelChanged&&!proxChanged&&!waterChanged&&!draftChanged){
      if(this.lavaPlug.connected||this.fallsPlug.connected||this.archPlug.connected){
        this.lavaPlug.step(level,now);this.fallsPlug.step(waterActivity,now);this.archPlug.step(draft,now)
      }
      return
    }
    this.lavaPlug.step(level,now);this.fallsPlug.step(waterActivity,now);this.archPlug.step(draft,now)
    if(levelChanged){
      this.lastLevel=level
      this.gain.gain.setTargetAtTime(level,now,.4)
      this.depth.gain.setTargetAtTime(level*.55,now,.4)
    }
    if(proxChanged){
      this.lastProx=prox
      this.filter.frequency.setTargetAtTime(100+prox*110,now,.4)
    }
    if(waterChanged){
      this.lastFalls=falls;this.lastShore=shore
      // Blend the edge of the lake into the existing water voice. A nearby
      // waterfall still owns its level and most of its tone.
      const fallGain=falls*.22
      const shoreGain=shore*(1-falls)*.044
      const waterGain=fallGain+shoreGain
      const fallHz=580+falls*520
      const shoreShare=shoreGain>0?shoreGain/waterGain:0
      this.fallsGain.gain.setTargetAtTime(waterGain,now,.35)
      this.fallsFilter.frequency.setTargetAtTime(fallHz+(890+shore*170-fallHz)*shoreShare,now,.35)
    }
    if(draftChanged){
      this.lastDraft=draft
      this.archGain.gain.setTargetAtTime(draft*.24,now,.09)
      this.archFilter.frequency.setTargetAtTime(340+draft*640,now,.09)
    }
  }
  dispose():void{
    if(this.disposed)return;this.disposed=true
    this.thunder(undefined, 0)
    this.lavaPlug.unplug();this.fallsPlug.unplug();this.archPlug.unplug()
    for(const s of [this.source,this.pulse,this.fallsSource,this.archSource]){try{s.stop()}catch{/* already stopped */}}
    for(const n of [this.source,this.pulse,this.filter,this.gain,this.depth,this.fallsSource,this.fallsFilter,this.fallsGain,this.archSource,this.archFilter,this.archGain])n.disconnect()
  }
}
