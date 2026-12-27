// Four seconds at 64 Hz. The single looping source follows the chosen
// sand mode by changing playback rate, including the grain noise.
export const grainRate=8192
export const grainFundamental=64
export const grainGain=.348
const cycle=grainRate/grainFundamental
const tau=2*Math.PI

/** The upper partials carry the pitch on speakers that lose the bass.
 * Each swells and drifts separately. Interpolate their sine and cosine
 * weights once per period, so synthesis needs no per-sample trig. */
export function duneGrains() {
  const sine=Float32Array.from({length:cycle},(_,j)=>Math.sin(tau*j/cycle))
  const loop=new Float32Array(4*grainRate)
  const periods=loop.length/cycle
  const partials=[1,.67,.48,.34,.237,.167,.115,.079]
  for (let h=1;h<=partials.length;h++) {
    const level=.325*partials[h-1]
    let x=0,y=0
    for (let i=0;i<=periods;i++) {
      const a=tau*i/periods
      const bend=.32*Math.sin(2*a)+.087*Math.sin(5*a)+.032*Math.sin(11*a)
      const phase=h*bend+.43*h*h+.48*Math.sin((1+h%3)*a+1.37*h)
      const gain=level*(1+.15*Math.cos((1+h%4)*a+h)+.09*Math.sin((5+h%3)*a-.63*h))
      const nx=gain*Math.cos(phase),ny=gain*Math.sin(phase)
      const dx=(nx-x)/cycle,dy=(ny-y)/cycle
      if (i) for (let j=0;j<cycle;j++) {
        loop[(i-1)*cycle+j]+=x*sine[j*h%cycle]+y*sine[(j*h+cycle/4)%cycle]
        x+=dx; y+=dy
      }
      x=nx; y=ny
    }
  }
  // A dry sliding whisper above the hum. Remove the slow part of the
  // noise and taper it to zero across the join in the loop.
  let seed=1389,slow=0,swish=0,grit=0
  for (let i=0;i<loop.length;i++) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    const dust=seed/2147483648-1
    slow+=.32*(dust-slow)
    grit+=.68*(dust-slow-grit)
    swish+=.0012*(dust-swish)
    const edge=Math.min(i,loop.length-1-i,cycle)/cycle
    loop[i]+=.485*grit*edge*(1+7*swish)
  }
  return loop
}
