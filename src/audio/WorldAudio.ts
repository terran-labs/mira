import type { Terrain } from '../world/Terrain'
import { unit } from './Engine'
import { kRate } from './kRate'
export type AudioTerrain = Terrain & {
  vents?(): readonly { x: number; y: number; z: number }[]
  waterfallProximity?(p: { x: number; y: number; z: number }): number
  monumentProximity?(p: { x: number; y: number; z: number }): number
  archDraftIntensity?(p: { x: number; y: number; z: number }, v: { x: number; z: number }): number
}
export interface WorldAudioMix { waterfall?: number; monument?: number; archDraft?: number }
export function lavaProximity(terrain:AudioTerrain,p:{x:number;y:number;z:number}):number {
  let near=0
  // Sparse rings find nearby rivers and coastlines without scanning the terrain mesh.
  for(const radius of [0,12,32,70])for(let i=0;i<(radius?8:1);i++) {
    const x=p.x+Math.cos(i*Math.PI/4)*radius,z=p.z+Math.sin(i*Math.PI/4)*radius
    const y=terrain.liquidHeightAt?.(x,z)??-Infinity
    if(terrain.liquidKindAt?.(x,z)==='lava'&&Number.isFinite(y))near=Math.max(near,unit(1-Math.hypot(radius,p.y-y)/100))
  }
  for(const v of terrain.vents?.()??[])near=Math.max(near,unit(1-Math.hypot(v.x-p.x,v.y-p.y,v.z-p.z)/70))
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
  private readonly monoOscA:OscillatorNode
  private readonly monoOscB:OscillatorNode
  private readonly monoFilter:BiquadFilterNode
  private readonly monoGain:GainNode
  private readonly archSource:AudioBufferSourceNode
  private readonly archFilter:BiquadFilterNode
  private readonly archGain:GainNode
  private disposed=false
  constructor(private readonly context:BaseAudioContext,output:AudioNode,noise:AudioBuffer){
    this.source=context.createBufferSource();this.source.buffer=noise;this.source.loop=true
    this.filter=context.createBiquadFilter();this.filter.type='lowpass';this.filter.frequency.value=135;this.filter.Q.value=1.2
    this.gain=context.createGain();this.gain.gain.value=0;this.source.connect(this.filter).connect(this.gain).connect(output)
    this.pulse=context.createOscillator();this.pulse.frequency.value=3.7;this.depth=context.createGain();this.depth.gain.value=0;this.pulse.connect(this.depth).connect(this.gain.gain)
    this.fallsSource=context.createBufferSource();this.fallsSource.buffer=noise;this.fallsSource.loop=true
    this.fallsFilter=context.createBiquadFilter();this.fallsFilter.type='bandpass';this.fallsFilter.frequency.value=720;this.fallsFilter.Q.value=0.7
    this.fallsGain=context.createGain();this.fallsGain.gain.value=0;this.fallsSource.connect(this.fallsFilter).connect(this.fallsGain).connect(output)
    this.monoOscA=context.createOscillator();this.monoOscA.type='sine';this.monoOscA.frequency.value=110
    this.monoOscB=context.createOscillator();this.monoOscB.type='sine';this.monoOscB.frequency.value=165.4
    this.monoFilter=context.createBiquadFilter();this.monoFilter.type='lowpass';this.monoFilter.frequency.value=380;this.monoFilter.Q.value=1.0
    this.monoGain=context.createGain();this.monoGain.gain.value=0
    this.monoOscA.connect(this.monoFilter);this.monoOscB.connect(this.monoFilter);this.monoFilter.connect(this.monoGain).connect(output)
    this.archSource=context.createBufferSource();this.archSource.buffer=noise;this.archSource.loop=true
    this.archFilter=context.createBiquadFilter();this.archFilter.type='bandpass';this.archFilter.frequency.value=340;this.archFilter.Q.value=2.2
    this.archGain=context.createGain();this.archGain.gain.value=0;this.archSource.connect(this.archFilter).connect(this.archGain).connect(output)
    this.source.start();this.pulse.start();this.fallsSource.start();this.monoOscA.start();this.monoOscB.start();this.archSource.start()
    // Filter and oscillator params glided by update(), once per quantum (kRate.ts). gain.gain stays a-rate: the pulse modulates it.
    kRate(this.filter.frequency,this.filter.Q,this.pulse.frequency,this.fallsFilter.frequency,this.fallsFilter.Q,this.monoOscA.frequency,this.monoOscB.frequency,
      this.monoFilter.frequency,this.monoFilter.Q,this.archFilter.frequency,this.archFilter.Q)
  }
  update(proximity:number,enabled:boolean,extras?:WorldAudioMix):void{
    const now=this.context.currentTime
    const level=enabled?unit(proximity)*.3:0
    this.gain.gain.setTargetAtTime(level,now,.4);this.depth.gain.setTargetAtTime(level*.55,now,.4);this.filter.frequency.setTargetAtTime(100+unit(proximity)*110,now,.4)
    const falls=enabled?unit(extras?.waterfall??0):0
    this.fallsGain.gain.setTargetAtTime(falls*.22,now,.35);this.fallsFilter.frequency.setTargetAtTime(580+falls*520,now,.35)
    const mono=enabled?unit(extras?.monument??0):0
    this.monoGain.gain.setTargetAtTime(mono*.09,now,.5);this.monoFilter.frequency.setTargetAtTime(260+mono*240,now,.5)
    const draft=enabled?unit(extras?.archDraft??0):0
    this.archGain.gain.setTargetAtTime(draft*.24,now,.09);this.archFilter.frequency.setTargetAtTime(340+draft*640,now,.09)
  }
  dispose():void{
    if(this.disposed)return;this.disposed=true
    for(const s of [this.source,this.pulse,this.fallsSource,this.monoOscA,this.monoOscB,this.archSource])s.stop()
    for(const n of [this.source,this.pulse,this.filter,this.gain,this.depth,this.fallsSource,this.fallsFilter,this.fallsGain,this.monoOscA,this.monoOscB,this.monoFilter,this.monoGain,this.archSource,this.archFilter,this.archGain])n.disconnect()
  }
}
