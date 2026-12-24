import { Fn, max, vec3 } from 'three/tsl'

type N = any

// Scale chroma by the full channel difference. Both temporal resolves keep
// these signed values until conversion back to nonnegative linear RGB.
export const rgbToYCoCg = Fn(([c]: [N]) => {
  const co = c.r.sub(c.b).toVar()
  const t = c.b.add(co.mul(0.5)).toVar()
  const cg = c.g.sub(t).toVar()
  const y = t.add(cg.mul(0.5))
  return vec3(y, co, cg)
})

export const yCoCgToRgb = Fn(([ycc]: [N]) => {
  const t = ycc.x.sub(ycc.z.mul(0.5)).toVar()
  const g = ycc.z.add(t)
  const b = t.sub(ycc.y.mul(0.5)).toVar()
  const r = b.add(ycc.y)
  return max(vec3(r, g, b), vec3(0))
})
