// A listener joining at a handoff could hear a repeated kick, miss the
// incoming part or see the dancers snap when the last DJ hands back.
import { expect, it, vi } from 'vitest'
import { djTime, playBetween, pulse, roomSeconds, scores, setBeats, voiceKey } from '../../src/audio/geckoJam'
import { GeckoConcert } from '../../src/audio/GeckoBand'

it('keeps one continuous beat and four bars of overlap at every tempo change',()=>{
  for (const lap of [-1,0,6_000_000]) {
    for (let i=0;i<scores.length;i++) {
      const end = (lap*scores.length+i+1)*setBeats
      let last = -Infinity
      for (let remaining=17;remaining>0;remaining-=.25) {
        const seconds = roomSeconds(end-remaining)
        const t = djTime(seconds)
        expect(t.dj).toBe(i)
        expect(t.next).toBe((i+1)%scores.length)
        expect(t.beat).toBeGreaterThan(last)
        expect(t.beat).toBeCloseTo(end-remaining,5)
        expect(t.elapsed+t.remaining).toBeCloseTo(setBeats)
        expect(t.mix).toBeCloseTo(Math.max(0,1-remaining/16),5)
        last = t.beat
      }
      const handoff = roomSeconds(end)
      expect(djTime(handoff).dj).toBe((i+1)%scores.length)
      const before = pulse(handoff-.00001,false), after = pulse(handoff+.00001,false)
      expect(before.step).toBeCloseTo(after.step,5)
      expect(before.bounce).toBeCloseTo(after.bounce,5)
      expect(after.kick).toBeGreaterThan(0)
    }
  }
})

it('never loses or doubles a note when either listener slices a handoff differently',()=>{
  function notes(from: number, end: number) {
    const hits: string[] = []
    playBetween(from,end,(at,index,h)=>{
      if (!h.fill) hits.push([at,index,voiceKey(h)].join(':'))
    })
    return hits
  }
  for (let i=0;i<scores.length;i++) {
    const downbeat = (i+1+6_000_000*scores.length)*setBeats
    const from = roomSeconds(downbeat-17), end = roomSeconds(downbeat+1)
    const slices: string[] = []
    for (let t=from;t<end;t+=.17) slices.push(...notes(t,Math.min(t+.17,end)))
    expect(slices.sort()).toEqual(notes(from,end).sort())
    const kicks: number[] = []
    playBetween(roomSeconds(downbeat),end,(at,index,h)=>{
      if (h.kick && at===roomSeconds(downbeat)) kicks.push(index)
    })
    expect(kicks).toEqual([(i+1)%scores.length])
    const decks = new Set<number>()
    playBetween(roomSeconds(downbeat-8),roomSeconds(downbeat-6),(at,index,h)=>{
      decks.add(index)
      expect(pulse(at,true)[h.role]).toBeGreaterThan(0)
    })
    expect([...decks].sort()).toEqual([i,(i+1)%scores.length].sort())
  }
})

it('lets the horn add one local bass drop without changing the room song',async()=>{
  const eye = {x:0,y:0,z:0}, room = roomSeconds(12.2)
  vi.stubGlobal('AudioBuffer',class {
    constructor(readonly options: AudioBufferOptions) {}
    getChannelData() { return new Float32Array(this.options.length) }
  })
  async function listen(honk: boolean) {
    const concert = new GeckoConcert([eye],1000,()=>room)
    const hits: number[] = []
    const param = ()=>({value:0,setTargetAtTime(){}})
    const node = ()=>({
      connect:(dest: unknown)=>dest,disconnect(){},start:(t:number)=>hits.push(t),
      gain:param(),pan:param(),frequency:param(),detune:param(),Q:param(),
    })
    const ctx = {currentTime:0,sampleRate:48000,createGain:node,createBiquadFilter:node,
      createStereoPanner:node,createBufferSource:node} as unknown as BaseAudioContext
    const tick = ()=>concert.listen(ctx,node() as unknown as GainNode,eye,1,0)
    try {
      await concert.cover(eye,async()=>{})
      tick()
      if (honk) concert.honk()
      tick()
      await vi.runAllTimersAsync()
      tick()
      tick()
      return hits
    } finally { concert.dispose() }
  }
  vi.useFakeTimers()
  try {
    const quiet = await listen(false), loud = await listen(true)
    expect(loud).toEqual([...quiet,roomSeconds(13)-room])
  } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
})
