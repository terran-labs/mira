import * as T from 'three/webgpu'
import { drain } from '../../../core/sliced'

// One small, generated colour map for the whole school. The upper half
// follows the fish in centimetres, the lower half follows the fin rays.
const width=512, height=256
export const panels={
  flank:[0,0,512], tail:[0,128,192], dorsal:[192,128,128], paired:[320,128,112], adipose:[432,128,64],
}
export function troutUV(panel:keyof typeof panels,u:number,v:number) {
  const [x,y,w]=panels[panel]
  return [(x+4+u*(w-8))/width,(y+4+v*120)/height]
}

const {abs,sin,cos,floor,sqrt}=Math
const fade=T.MathUtils.smoothstep
const lerp=T.MathUtils.lerp
function hash(x:number,y:number) {
  let a=Math.imul(x,256493573)^Math.imul(y,846658951)
  a=Math.imul(a^(a>>>16),0x7feb352d)
  return ((a^(a>>>15))>>>0)/4294967296
}

// Irregular rows, with one round spot per cell. The caudal is much
// more heavily speckled than the shoulder.
function freckles(x:number,y:number) {
  const j=floor(y),i=floor(x+.5*(j&1))
  const a=x+.5*(j&1)-i-.23-.54*hash(i,j), b=y-j-.23-.54*hash(j,i+31)
  const radius=.09+.13*hash(i+22,j+14)
  return 1-fade(sqrt(a*a+b*b),radius*.68,radius*1.18)
}

const parr=[11.1,13.9,16.6,19.4,22.5,25.3,28.1,30.5,33.2,35.6]
export function troutPigment() {
  const map=troutMap()
  drain(paintTrout(map))
  return map
}

// Discovery needs the final sampler and texture size, but not the painted scales.
export function troutMap() {
  const map=new T.DataTexture(new Uint8Array(width*height*4).fill(255),width,height)
  map.colorSpace=T.SRGBColorSpace
  map.magFilter=T.LinearFilter
  map.minFilter=T.LinearMipmapLinearFilter
  map.generateMipmaps=true
  map.needsUpdate=true
  return map
}

export function* paintTrout(map:T.DataTexture) {
  const data=new Uint8ClampedArray(map.image.data!.buffer)
  let r=0,g=0,b=0
  function wash(t:number,hex:number) {
    r=lerp(r,hex>>16,t)
    g=lerp(g,hex>>8&255,t)
    b=lerp(b,hex&255,t)
  }
  for (const [panel,[left,top,w]] of Object.entries(panels)) {
    for (let j=0;j<128;j++) for (let i=0;i<w;i++) {
      if (i===0 && j%8===0) yield
      const u=(i-3.5)/(w-8), v=(j-3.5)/120
      const grain=hash(i,j)-.5
      let light=grain*12
      if (panel==='flank') {
        const x=u*40, y=v*10-5
        const h=y+.085*sin(x*1.57)+.14*grain
        const lateral=y-.21-.27*sin(x*.155)-.08*grain
        const head=1-fade(x,7.9,10)
        wash(1,0xffd533)
        wash(fade(h,-1.9,2.8),0xe6af2a)
        wash(fade(h,.7,3.45),0x40552e)
        wash(fade(h,2.5,4.25),0x27372e)
        wash(1-fade(h,-3.46+.003*(x-17)**2,-2.33+.003*(x-17)**2),0xff350d)
        wash(head*.56,0xb58435)
        wash(head*fade(y,-.51,2.14),0x515837)
        wash(head*.65*(1-fade(abs(y+.77),.05,.67)),0xfde5a6)
        wash(head*(1-fade(y,-2.4,-1.1)),0xffbd4d)
        wash((1-fade(abs(lateral),.4,1.01))*fade(x,6.8,11)*(1-fade(x,29,38)),0xec1812)
        for (let k=0;k<parr.length;k++) {
          const dx=(x-parr[k]+.1*y+.14*grain)/(1.19-.021*k)
          if (abs(dx)>1.38) continue
          const dy=(lateral+.18+.19*sin(k*42)+.1*grain)/(2.08-.097*k)
          wash((1-fade(dx*dx+dy*dy,.25,1.65))*(.56-.27*(1-fade(abs(lateral),.05,.59))),0x1a373d)
        }
        wash(.55*fade(x,32,39),0x9a9050)
        wash(freckles(x/1.03,y)*Math.max(fade(x,26,36),fade(h,2.3,4.15)*fade(x,3,11))*.98,0x141b18)
        const row=y*3.1, scallop=cos(16*x+2.5*cos(Math.PI*row)+1.7*y)
        light+=fade(x,8,12)*(scallop*6+4*cos(row*6.28)+grain*13)
        // The preoperculum curves down and forward behind the eye.
        const cheek=x+.32*(y+.15)**2
        wash((1-fade(abs(cheek-7.4),.33,1.92))*(1-fade(abs(y+.38),.8,2.1)),0xe74623)
        wash((1-fade(abs(cheek-8.95),.04,.18))*(1-fade(abs(y),1.6,2.32)),0x613e22)
        wash((1-fade(abs(cheek-9.16),.06,.23))*(1-fade(abs(y),1.55,2.32)),0xfada84)
        wash((1-fade(abs(lateral+.27),.015,.07))*fade(x,8,13)*.6,0xffb95d)
      } else {
        const tail=panel==='tail', dorsal=panel==='dorsal'
        const ray=v*(tail ? 19 : dorsal ? 12 : 11)
        wash(1,tail ? 0xbd9142 : dorsal ? 0xa18939 : 0xf1912c)
        wash(fade(u,.38,1)*.76,tail ? 0xec661e : 0xde571a)
        wash((1-fade(u,0,.42))*.81,tail||dorsal ? 0x8b914e : 0xfcc353)
        if (panel!=='paired') wash(freckles(u*(tail ? 8 : 6),v*(tail ? 10 : 4))*.92,0x1d251b)
        light+=13*cos(ray*6.283)+9*sin(ray*12.566)+7*grain
        const edge=1-u
        wash((1-fade(edge,.07,.15))*(tail ? .45 : .9),0x301e17)
        wash((1-fade(edge,.032,.068))*(tail ? .32 : 1),0xfff7cf)
      }
      // Continue the exact flank pattern across the overlapping wrist
      // and the first three centimetres of the rays, then reveal the fins.
      if (panel==='tail' && u<.58) {
        const h=v*2-1
        const x=36.45+u*(7.05+1.22*h*h)-.2*h*u
        const y=h*(1.38+u*3.46)-.18*u+.22*u*sin(2*Math.PI*v)
        const at=4*(Math.min(511,Math.floor(4+x*12.6))+width*Math.floor(64+y*12))
        const k=fade(u,.31,.58)
        r=lerp(data[at],r,k); g=lerp(data[at+1],g,k); b=lerp(data[at+2],b,k)
        light*=k
      }
      const off=4*((j+top)*width+i+left)
      data[off]=r+light
      data[off+1]=g+light
      data[off+2]=b+light
    }
  }
  map.needsUpdate=true
}
