import type { Mesh } from 'three/webgpu'
import type { Metalwork } from './metalwork'
import type { Tower } from './schedule'

const masks = [119, 36, 93, 109, 46, 107, 123, 37, 127, 111]
// Bit order follows the display from top to bottom, left to right.
const bars = [[0,1,1,0],[-.5,.5,0,1],[.5,.5,0,1],[0,0,1,0],[-.5,-.5,0,1],[.5,-.5,0,1],[0,-1,1,0]]

/** A split board over the drive and a small repeater on the inside bulkhead.
 * Only change the existing palette indices of the strokes, once a second. */
export function departures(m: Metalwork, x: number, y: number, z: number, scale: number) {
  const plate = m.vertexCount
  m.box('window', [x,y,z-.07], [10.8*scale,3.25*scale,.12])
  m.box('warm', [x,y-1.56*scale,z], [9.6*scale,.055*scale,.045])
  // Keep the tower digit separate from the minutes on both displays.
  const divider=x-1.08*scale, half=.06*scale, top=y+1.18*scale, bottom=y-1.18*scale
  m.face('warm',[divider-half,bottom,z],[divider+half,bottom,z],[divider+half,top,z],[divider-half,top,z])
  const begin = m.vertexCount
  function dash(u:number,v:number,w:number,h:number,angle=0) {
    const c=Math.cos(angle)*scale, s=Math.sin(angle)*scale
    const p=(i:number,j:number):[number,number,number]=>[x+scale*u+c*i*w-s*j*h,y+scale*v+s*i*w+c*j*h,z+.015]
    m.face('ice',p(-.5,-.5),p(.5,-.5),p(.5,.5),p(-.5,.5))
  }
  for(const u of [-2.34,.36,2.55,4.16]) {
    for(const [a,b,w,h] of bars) dash(u+a,b,w || .17,h || .17)
  }
  for(const side of [-1,1]) for(const v of [-1,1]) dash(-3.94,.43*v,1.36,.22,-side*v*.72)
  // The colon is lit continuously and supplies the resolved palette slot.
  const colon = m.vertexCount
  for(const v of [-.42,.42]) dash(1.45,v,.2,.2)
  let last=-1
  return (mesh: Mesh, tower: Tower, seconds: number)=>{
    const key=tower*1000+seconds
    if(key===last)return
    last=key
    const a=mesh.geometry.getAttribute('surfaceId')
    const dim=a.getX(plate), lit=a.getX(colon)
    let pos=begin
    function bar(on:boolean) {
      for(let k=0;k<4;k++) a.setX(pos++,on?lit:dim)
    }
    for(const digit of [tower+1,Math.floor(seconds/60),Math.floor(seconds%60/10),seconds%10]){
      for(let i=0;i<7;i++) bar(!!(masks[digit] & (1<<i)))
    }
    for(let i=0;i<4;i++) bar((i>>1)===tower)
    // A culled tower may go minutes without uploading the previous digits.
    if ('addUpdateRange' in a) {
      a.clearUpdateRanges()
      a.addUpdateRange(begin,pos-begin)
    }
    a.needsUpdate=true
  }
}

export function gate(m:Metalwork) {
  // The sign spans the arrival lane. The supports stand outside both curbs.
  for(const side of [-1,1]){
    const x=32+side*12
    m.beam('enamel',[x,0,42],[x,7.6,42],.64,.85)
    m.beam('enamel',[x,7.6,42],[32+side*8,10.5,42],.66,.82)
    m.beam('ice',[x,1,42.44],[x,7.6,42.44],.12,.07)
    m.beam('copper',[32+side*8,10.5,42],[32+side*5,10.5,42],.56,.64)
  }
  m.plate('enamel',[[26,9.25],[26.8,8.5],[37.2,8.5],[38,9.25],[38,11.75],[37.25,12.5],[26.75,12.5],[26,11.75]],42,.5,.1)
  return departures(m,32,10.5,42.32,1)
}
