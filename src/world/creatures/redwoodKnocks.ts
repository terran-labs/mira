/** Seconds from first contact. The fist and the surface of the water
 * both use these times. Each contact plays one precomputed impact. */
export const knocks = [[0,.59,1.23],[0,.32,1.15],[0,.86,1.23]] as const

/** Nearest steep face tall enough to throw the knock back towards the
 * clearing. Stop at the valley wall, never invent one on an open plain. */
export function echoDelay(log:{x:number;y:number;z:number}, ground:(x:number,z:number)=>number) {
  let nearest=Infinity
  for(let i=0;i<32;i++) {
    const dx=Math.cos(i*Math.PI/16), dz=Math.sin(i*Math.PI/16)
    let prior=ground(log.x+dx*12,log.z+dz*12)
    for(let d=16;d<=Math.min(280,nearest);d+=4) {
      const y=ground(log.x+dx*d,log.z+dz*d)
      if(y>log.y+7 && y-prior>3.2) { nearest=d;break }
      prior=y
    }
  }
  return 2*nearest/343
}

/** Render the same seeded excitations as the listening samples. Separate
 * the returns from the near field so the only valley-dependent quantity
 * is the length of the journey. Build a few partials or taps per slice. */
const hz=48000
export function* prepareKnocks(delay:number,bank:Float32Array[]) {
  let seed=1385
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)*2-1
  const bodies=[[187,.034,.23],[371,.039,.36],[643,.027,.45],[868,.021,.19],[1083,.015,.21],[1350,.018,.12],[1883,.012,.18],[2781,.007,.125],[3351,.004,.055]]
  function* wood(strength:number) {
    const samples=new Float64Array(Math.round(hz*.34))
    const tune=1+random()*.022
    let last=0
    for(let j=0;j<samples.length;j++){
      const t=j/hz
      const splinter=last*.76+random()*.24
      last=splinter
      samples[j]=strength*(3.55*splinter*Math.exp(-t/.0038)+.77*splinter*Math.exp(-t/.014))
    }
    for(const [f,time,gain] of bodies){
      yield
      const speed=tune*f*2*Math.PI*(1+random()*.009), life=time*(1+random()*.11)
      const delay=.00055+random()*.00052
      for(let j=Math.ceil(delay*hz);j<samples.length;j++){
        const t=j/hz-delay
        const mode=Math.sin(speed*t)*Math.exp(-t/life)*(1-Math.exp(-t/.00079))
        samples[j]+=strength*mode*gain
      }
    }
    return samples
  }
  for(const [i,pattern] of knocks.entries()) for(const j of pattern.keys()) {
    const back=Number.isFinite(delay) ? delay : 0
    const samples=new Float64Array(Math.ceil(hz*(back+.85)))
    const x=yield* wood([[1,.88,.74],[.7,.58,.9],[.94,.77,.91]][i][j])
    function place(time:number,gain:number,brightness:number) {
      const k=Math.round(time*hz)
      let air=0
      for(let n=0;n<x.length;n++) {
        air+=(x[n]-air)*brightness
        samples[k+n]+=gain*air
      }
    }
    place(0,1,.74)
    place(.011,-.115,.38)
    for(let k=0;k<32;k++) {
      if(!(k%3)) yield
      place(.023+.102*(k/32)**1.4,random()*.043*(1-k/32),.29)
    }
    if(back) place(back,.224,.23)
    for(let k=0;k<130;k++) {
      const t=(k/130)**1.24, gain=random()*.056*Math.exp(-t*4)
      if(!(k%3)) yield
      if(back) place(back+t*.49,gain,.17)
    }
    const pcm=new Float32Array(samples.length)
    for(let n=0;n<pcm.length;n++) pcm[n]=.39*samples[n]
    bank.push(pcm)
    yield
  }
}
