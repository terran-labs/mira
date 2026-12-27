import { wrapDelta } from '../../shared/wrap'
import { duneVolume } from '../world/dunes/params'
import { duneGrains, grainFundamental, grainGain, grainRate } from './duneGrains'

/** One source for the current Desert, published on its paused clock. */
export interface Resonance { x:number; y:number; z:number; hz:number; strength:number }
let source:Resonance|undefined
let prepare:(()=>void)|undefined

/** Either the world or audio unlock can arrive first. Only build the voice
 * once both are present, before any track crosses the face. */
export function mountDuneSound(next:Resonance) {
  source=next
  prepare?.()
  return ()=>{
    if (source!==next) return
    source=undefined
    prepare?.()
  }
}

export function duneHum(ctx:AudioContext,bus:AudioNode) {
  let sound:ReturnType<typeof makeVoice>|undefined
  function sync() {
    if (source) sound ??= makeVoice(ctx,bus)
    else { sound?.dispose(); sound=undefined }
  }
  prepare=sync
  sync()
  return {
    get nodeCount(){ return sound ? 2 : 0 },
    update(now:number,at:{x:number;y:number;z:number},size:number,volume:number) {
      sound?.update(now,at,size,volume)
    },
    dispose(){ if (prepare===sync) prepare=undefined; sound?.dispose(); sound=undefined },
  }
}

function makeVoice(ctx:AudioContext,bus:AudioNode) {
  const voice=ctx.createBufferSource(), gain=ctx.createGain()
  const wave=duneGrains()
  voice.buffer=ctx.createBuffer(1,wave.length,grainRate)
  voice.buffer.copyToChannel(wave,0)
  voice.loop=true
  gain.gain.value=0
  voice.connect(gain).connect(bus)
  voice.start()
  let level=0, frequency=0
  function update(now:number,at:{x:number;y:number;z:number},size:number,volume:number) {
    let next=0
    if (volume>0 && source && source.strength>0) {
      const d=Math.hypot(wrapDelta(at.x,source.x,size),source.y-at.y,wrapDelta(at.z,source.z,size))
      if (d<70) {
        if (frequency!==source.hz) {
          frequency=source.hz
          voice.playbackRate.setValueAtTime(frequency/grainFundamental,now)
        }
        next=grainGain*volume*duneVolume.value*source.strength*(1-d/70)**2
      }
    }
    if (next!==level) gain.gain.setTargetAtTime(level=next,now,.045)
  }
  return {update,dispose(){voice.stop();voice.disconnect();gain.disconnect()}}
}
