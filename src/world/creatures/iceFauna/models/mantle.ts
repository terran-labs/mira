import { Fn, If, abs, attribute, cos, fwidth, materialColor, max, min, positionGeometry, positionWorld, renderGroup, sin, uniform, smoothstep, uv, vec2, vec3, vec4 } from 'three/tsl'
import { seaLevel } from '../../../seaLevel'
import { blotches } from '../../swim/mantle'

// A lead is still water. Only the skin that has cleared the surface
// takes on the grey of a wet coat, leaving the submerged white alone.
const water = uniform(0).setGroup(renderGroup).onRenderUpdate(() => seaLevel())
export const belugaFilm = Fn(() =>
  smoothstep(1.8, 2.2, uv().y).mul(smoothstep(-.04, .09, positionWorld.y.sub(water))))

// The pod, seals and penguins share one coat. The pod marks negative U,
// seals and penguins mark separate bands of negative V.
export const iceColour = Fn(() => {
  const result = vec4(materialColor.rgb,1).toVar()
  const st = uv()
  const width = fwidth(st).toVar()
  const pixel = max(width.x,width.y).toVar()
  const z = positionGeometry.z
  If(st.y.lessThan(-3),()=>{
    const x = st.x, y = st.y.add(4).toVar()
    // One continuous edge from under the chin, behind the flipper and
    // down the flank. Round the corner without softening the feathers.
    const side = x.add(.014).add(smoothstep(.03,.13,y).mul(.032))
      .add(smoothstep(.14,.25,y.negate()).mul(.05)).toVar()
    const chin = y.add(z.mul(z).mul(2.45)).negate().add(.197).toVar()
    const corner = max(0,abs(side.sub(chin)).negate().add(.04))
    const shoulder = vec2(x,y.sub(.13).mul(1.25)).length().sub(.034)
    const hem = y.add(.268).sub(z.mul(z).mul(2.1))
    const edge = min(min(shoulder,hem),min(side,chin).sub(corner.mul(corner).div(.16)))
    const feather = max(.002,pixel.mul(.52))
    const bib = smoothstep(feather.negate(),feather,edge)
    const base = max(attribute('color','vec3'),vec3(.001)).toVar()
    const white = vec3(1.34,1.28,1.135).div(base)
    result.mulAssign(vec4(white.sub(1).mul(bib).add(1),1))
    If(pixel.lessThan(.016),()=>{
      const dy = y.sub(.294)
      const radius = vec2(x.sub(.07).mul(1.12).add(dy.mul(.11)),dy).length()
      const blur = max(.0007,pixel.mul(.52))
      const ring = smoothstep(blur.negate(),blur,radius.sub(.0173).abs().sub(.0026)).oneMinus()
      const pale = vec3(1,.96,.86).div(base)
      result.mulAssign(vec4(pale.sub(1).mul(ring).add(1),1))
    })
  })
  const sealPixel = max(pixel,fwidth(z)).toVar()
  If(st.y.greaterThan(-3).and(st.y.lessThan(-1.4)).and(sealPixel.lessThan(.055)),()=>{
    // Warp the two axes in rest space. Small flecks break the edges of
    // the larger pale islands, most densely on the seal's sides.
    const x = st.x, y = st.y.add(2).toVar()
    const a = x.mul(32).add(z.mul(9)).add(sin(y.mul(16).add(x.mul(8)))).toVar()
    const b = y.mul(37).sub(z.mul(28)).add(cos(x.mul(16).add(z.mul(9)))).toVar()
    const freckle = sin(a).mul(cos(b)).add(sin(b.mul(1.73).sub(a.mul(.57))).mul(.34))
    const flank = smoothstep(.12,.39,abs(z)).mul(smoothstep(.08,.34,abs(y)).oneMinus())
    const islands = smoothstep(.37,.96,freckle.add(flank.mul(.3)))
    const saddle = smoothstep(-.23,.04,y).mul(smoothstep(.56,.88,x).oneMinus())
    const fade = smoothstep(.014,.055,sealPixel).oneMinus()
    const gain = islands.mul(saddle).mul(fade).mul(.92).toVar()
    result.mulAssign(vec4(vec3(1.12,1,.82).mul(gain).add(1),1))
  })
  If(st.x.lessThan(-2).and(pixel.lessThan(.089)),()=>{
    const u = st.x.add(5).toVar(), v = st.y
    const density = smoothstep(-.3,.45,v).toVar()
    // The low edges of the long streaks separate into small flecks.
    const flank = smoothstep(-.2,.13,v).oneMinus()
    const grain = sin(u.mul(52).add(v.mul(16))).mul(cos(v.mul(69).sub(u.mul(12))))
    const edge = density.add(flank.mul(grain.mul(.27).sub(.105)))
    const ink = blotches(u,v,edge,pixel)
    // Replace the mean pigment with the individual blotches. Fade them
    // back to that same mean before the smallest streaks turn subpixel.
    const dye = vec3(.94,.91,.84)
    const pigment = dye.mul(ink).oneMinus().div(dye.mul(density.mul(.81)).oneMinus())
    const back = smoothstep(.075,.396,v).mul(.38).oneMinus()
    const strength = smoothstep(-.455,-.067,v).mul(smoothstep(-2.29,-1.72,u))
      .mul(smoothstep(.27,1.14,u).oneMinus()).mul(smoothstep(.026,.089,pixel).oneMinus()).mul(back)
    result.mulAssign(vec4(pigment.sub(1).mul(strength).add(1),1))
  })
  If(st.y.greaterThan(1.8),()=>{
    const film = belugaFilm().toVar()
    const edge = smoothstep(.02,.16,abs(positionWorld.y.sub(water))).oneMinus()
    const x = st.x, y = st.y.sub(3).toVar()
    // Follow the actual lip and throat fold in the unbent skin.
    const lip = smoothstep(1.31,1.61,x).mul(-.066).add(-.092).add(smoothstep(1.61,1.73,x).mul(.005))
    const line = smoothstep(.006,.029,abs(y.sub(lip))).oneMinus().mul(smoothstep(1.27,1.35,x))
    // In the nod the skin gathers under the jaw. The lower lip of
    // the crease runs out gradually and the nape stays smooth.
    const fold = x.add(y.mul(y).mul(.27)).sub(.968).toVar()
    const neck = smoothstep(-.16,-.01,fold).mul(smoothstep(.01,.10,fold).oneMinus())
      .mul(smoothstep(-.28,.18,y).oneMinus())
    const socket = vec2(x.sub(1.29).div(.088),y.add(.035).div(.066)).length()
    const lid = smoothstep(.52,1.16,socket).oneMinus()
    const soft = max(line.mul(.79),max(neck.mul(.14),lid.mul(.68)))
    const shade = soft.mul(film).oneMinus().mul(edge.mul(.64).oneMinus())
    result.mulAssign(vec4(vec3(.36,.32,.3).mul(film).oneMinus().mul(shade),1))
  })
  return result
})
