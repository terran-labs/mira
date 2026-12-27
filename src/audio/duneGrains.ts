// Four seconds at 64 Hz. Stepping through the loop at f/64 moves the
// whole spectrum together. No recording, filter bank or second voice.
export const grainRate=8192
export const grainFundamental=64
export const grainGain=.105
const cycle=grainRate/grainFundamental
const tau=2*Math.PI

/** Each pass of the vibrating sand starts a little avalanche of its own.
 * Vary the upper partials separately from the fundamental so quieter
 * shoulders of a swell still reach a phone speaker. */
export function duneGrains() {
  const low=new Float32Array(cycle),high=new Float32Array(cycle)
  for (let j=0;j<cycle;j++) {
    const a=tau*j/cycle
    low[j]=Math.sin(a)+.31*Math.sin(2*a+.63)+.225*Math.sin(3*a-.43)
    for (let h=4;h<=14;h++) high[j]+=.69/h*Math.sin(h*a+h*h*.73)
  }
  const loop=new Float32Array(4*grainRate)
  let seed=1389,grain=0,last=0,bend=0,shine=.77,body=.88
  for (let offset=0;offset<loop.length;offset+=cycle) {
    const a=tau*(offset+cycle)/loop.length
    // Periodic phase modulation pulls the pitch up and down by about 1%.
    const db=(8*Math.sin(3*a)+2*Math.sin(13*a)+.47*Math.sin(39*a)-bend)/cycle
    const ds=(.63+.22*Math.sin(5*a)+.14*Math.cos(9*a)-shine)/cycle
    const dl=(.81+.11*Math.sin(2*a)+.07*Math.cos(7*a)-body)/cycle
    for (let j=0;j<cycle;j++) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0
      const dust=seed/2147483648-1
      // Two moving averages let the impacts merge into a soft rasp.
      last+=.43*(dust-last)
      grain+=.51*(last-grain)
      const i=offset+j
      const edge=Math.min(i,loop.length-1-i,cycle)/cycle
      const p=j+cycle+bend+grain*.52*edge
      const lo=Math.floor(p)%cycle, hi=(lo+1)%cycle, k=p-Math.floor(p)
      const bass=low[lo]+k*(low[hi]-low[lo])
      const buzz=high[lo]+k*(high[hi]-high[lo])
      loop[i]=.61*(body*bass+shine*(buzz+.24*grain*edge))
      bend+=db; shine+=ds; body+=dl
    }
  }
  return loop
}
