import { Fn, If, cos, float, fwidth, materialColor, max, sin, smoothstep, uv, vec3, vec4 } from 'three/tsl'

// The pod shares one draw with seals and penguins. Only its near and
// middle skins carry negative U. Take derivatives before diverging, then
// leave the plain coat and the far skin at their vertex colours.
export const narwhalColour = Fn(() => {
  const result = vec4(materialColor).toVar()
  const st = uv()
  const width = fwidth(st).toVar()
  const pixel = max(width.x,width.y).toVar()
  If(st.x.lessThan(-2).and(pixel.lessThan(.089)),()=>{
    const u = st.x.add(5).toVar(), v = st.y
    // Long broken pools in the direction of travel. Two different bends
    // stop the streaks forming parallel rows as they break up on the sides.
    const a = u.mul(13).add(v.mul(8)).add(sin(u.mul(5).add(v.mul(11))).mul(1.32)).toVar()
    const b = v.mul(31).add(sin(u.mul(8).sub(v.mul(7))).mul(1.24)).toVar()
    const field = sin(a).mul(cos(b)).add(sin(a.mul(1.92).add(b.mul(.73))).mul(.33))
      .add(cos(b.mul(1.61).sub(a.mul(.71))).mul(.25))
    const density = smoothstep(-.3,.45,v).toVar()
    const blur = pixel.mul(6).add(.13).toVar()
    const ink = smoothstep(float(.7).sub(blur),blur.add(.7),field.add(density.mul(1.22)))
    // Replace the mean pigment with the individual blotches. Fade them
    // back to that same mean before the smallest streaks turn subpixel.
    const dye = vec3(.94,.91,.84)
    const pigment = dye.mul(ink).oneMinus().div(dye.mul(density.mul(.81)).oneMinus())
    const strength = smoothstep(-.31,-.105,v).mul(smoothstep(-2.29,-1.72,u))
      .mul(smoothstep(.69,1.13,u).oneMinus()).mul(smoothstep(.026,.089,pixel).oneMinus())
    result.mulAssign(vec4(pigment.sub(1).mul(strength).add(1),1))
  })
  return result
})
