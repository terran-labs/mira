// The alpha channel holds one catchlight. The pupil opens under it at dusk.
export function frogIris(size: number) {
  const data = new Uint8Array(size*size*4)
  const fade = (x: number) => {
    const u = Math.min(1,Math.max(0,x))
    return u*u*(3-2*u)
  }
  for (let j=0; j<size; j++) for (let i=0; i<size; i++) {
    const x = ((i+.5)/size-.5)*2.4, y = ((j+.5)/size-.5)*2.4
    const r = Math.hypot(x,y), a = Math.atan2(y,x)
    const edge = fade((r-.905)/.11)
    const glint = fade((.155-Math.hypot(x-.29,y-.26))/.072)
    const fibers = Math.sin(29*a+3*r)*Math.sin(47*a-6*r)
    const gold = (.93-.17*y+.08*fibers)*(1-edge)
    const k = 4*(j*size+i)
    data[k]   = Math.min(255,12+244*gold)
    data[k+1] = Math.min(255,23+(126+50*r)*gold)
    data[k+2] = 24+24*gold
    data[k+3] = 255*glint
  }
  return data
}
