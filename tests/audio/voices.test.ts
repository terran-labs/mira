import { repulsorHumGain } from '../../src/audio/Engine'
import {expect,it} from 'vitest'
import {voiceProfile,motionMix,motorLevel} from '../../src/audio/Engine'
import {lavaProximity,type AudioTerrain} from '../../src/audio/WorldAudio'
it('gives the five families distinct spectra and a flight roar for the jet',()=>{
 const base={speed:25,throttle:.8,airborne:false}
 const profiles=['buggy-syn3h','buggy-classic','jet','hovercraft','tank'].map(kind=>voiceProfile({...base,kind}))
 expect(new Set(profiles.map(p=>JSON.stringify(p))).size).toBe(5)
 expect(voiceProfile({...base,kind:'jet',wings:true}).roar).toBeGreaterThan(profiles[2].roar)
 expect(motionMix({...base,altitude:600}).wind).toBeGreaterThan(motionMix(base).wind)
})
it('finds lava coastlines and optional vents but excludes water and distant altitude',()=>{
 const t={liquidHeightAt:()=>0,liquidKindAt:(x:number)=>x>10?'lava':null} as unknown as AudioTerrain
 expect(lavaProximity(t,{x:0,y:2,z:0})).toBeGreaterThan(.5)
 expect(lavaProximity(t,{x:0,y:200,z:0})).toBe(0)
 t.liquidKindAt=()=> 'water';expect(lavaProximity(t,{x:0,y:2,z:0})).toBe(0)
 t.vents=()=>[{x:3,y:2,z:0,kind:'flame' as const,size:4}];expect(lavaProximity(t,{x:0,y:2,z:0})).toBeGreaterThan(.9)
})
it('silences the buggy motor while its wings are out, and nothing else',()=>{
 const base={speed:30,throttle:1,airborne:true}
 expect(motorLevel({...base,kind:'buggy-syn3h',wings:true})).toBe(0)
 expect(motorLevel({...base,kind:'buggy',wings:true})).toBe(0)
 expect(motorLevel({...base,kind:'buggy-syn3h',wings:false})).toBe(1)
 expect(motorLevel({...base,kind:'buggy-syn3h'})).toBe(1)
 // The jet flies on its engines; a wing state on any other vehicle changes nothing.
 for(const kind of ['jet','hovercraft','tank'])expect(motorLevel({...base,kind,wings:true})).toBe(1)
})
it('quiets the jet down to idle when throttle drops to zero or negative Q input',()=>{
 for(const wings of [false,true]){
  const down=motionMix({kind:'jet',speed:45,throttle:-1,airborne:wings,wings})
  const zero=motionMix({kind:'jet',speed:45,throttle:0,airborne:wings,wings})
  const cruise=motionMix({kind:'jet',speed:45,throttle:0.5,airborne:wings,wings})
  const full=motionMix({kind:'jet',speed:45,throttle:1,airborne:wings,wings})
  expect(down).toEqual(zero)
  expect(zero.engine).toBeLessThan(cruise.engine)
  expect(cruise.engine).toBeLessThan(full.engine)

  const vDown=voiceProfile({kind:'jet',speed:45,throttle:-1,airborne:wings,wings})
  const vZero=voiceProfile({kind:'jet',speed:45,throttle:0,airborne:wings,wings})
  const vCruise=voiceProfile({kind:'jet',speed:45,throttle:0.5,airborne:wings,wings})
  const vFull=voiceProfile({kind:'jet',speed:45,throttle:1,airborne:wings,wings})
  expect(vDown).toEqual(vZero)
  expect(vZero.roar).toBeLessThan(vCruise.roar)
  expect(vCruise.roar).toBeLessThan(vFull.roar)
  expect(vZero.cutoff).toBeLessThan(vCruise.cutoff)
  expect(vZero.pitch).toBeLessThan(vCruise.pitch)
 }
})

it('ducks the repulsor hum in flight and increases gain under lift load', () => {
  expect(repulsorHumGain()).toBe(0)
  expect(repulsorHumGain(.4)).toBeGreaterThan(0)
  expect(repulsorHumGain(1)).toBeGreaterThan(repulsorHumGain(.4))
})
