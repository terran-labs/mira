import { Fn, If, cos, fwidth, materialColor, max, sin, smoothstep, uv, vec3, vec4 } from 'three/tsl'
import { blotches } from '../../swim/mantle'

// The pod shares one draw with seals and penguins. Only its near and
// middle skins carry negative U. Take derivatives before diverging, then
// leave the plain coat and the far skin at their vertex colours.
export const narwhalColour = Fn(() => {
  const result = vec4(materialColor.rgb,1).toVar()
  const st = uv()
  const width = fwidth(st).toVar()
  const pixel = max(width.x,width.y).toVar()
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
  return result
})
