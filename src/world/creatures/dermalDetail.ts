/**
 * Shared analytical bind-space dermal detail for marine mammals (#1738).
 *
 * Differentiates ONLY smooth analytical fields via dFdx/dFdy before applying
 * fwidth anti-aliasing masks (differentiating fwidth is undefined in WGSL and
 * produces 2x2 quad faceting and edge bands).
 */
import { cos, float, normalView, positionGeometry, positionView, sin, smoothstep, type Node } from 'three/tsl'
import { skipInNormalsPrePass } from '../../core/prePassSkip'

export interface DermalDetailOptions {
  mobile: boolean
  /** Normal relief amplitude for medium hide undulation / folds (metres). */
  hideBump: number
  /** Normal relief amplitude for fine dermal pore/tubercle grain (metres). */
  grainBump: number
  /** Spatial frequency multiplier for medium hide undulation. */
  hideFreq?: number
  /** Spatial frequency multiplier for fine dermal grain. */
  grainFreq?: number
  /** Optional 0..1 mask excluding eyes, tusks, or glossy anatomy. */
  mask?: Node<'float'>
  /** Optional base view-space normal to perturb (defaults to normalView). */
  baseNormal?: Node<'vec3'>
}

export function buildDermalDetail({
  mobile,
  hideBump,
  grainBump,
  hideFreq = 1,
  grainFreq = 1,
  mask,
  baseNormal = normalView,
}: DermalDetailOptions) {
  const q = positionGeometry
  const warpA = sin(q.x.mul(6.3 * hideFreq).sub(q.z.mul(7.9 * hideFreq)).add(cos(q.y.mul(7.4 * hideFreq).add(q.x.mul(3.9 * hideFreq))).mul(1.25)))
  const warpB = cos(q.z.mul(7.1 * hideFreq).add(q.y.mul(6.5 * hideFreq)).sub(sin(q.x.mul(7.7 * hideFreq).sub(q.z.mul(3.5 * hideFreq))).mul(1.25)))
  const wx = q.x.add(warpA.mul(.14 / hideFreq))
  const wy = q.y.add(warpB.mul(.14 / hideFreq))
  const wz = q.z.add(warpA.sub(warpB).mul(.11 / hideFreq))

  const hideA = sin(wx.mul(12.6 * hideFreq).add(wy.mul(7.1 * hideFreq)).sub(wz.mul(11.1 * hideFreq)))
  const hideB = cos(wx.mul(8.8 * hideFreq).sub(wy.mul(13.7 * hideFreq)).add(wz.mul(8.4 * hideFreq)))
  const hideC = sin(wx.mul(15.5 * hideFreq).sub(wy.mul(11.3 * hideFreq)).sub(wz.mul(12.4 * hideFreq)))
  const leather = hideA.mul(hideB).mul(.6).add(hideC.mul(.4))

  const grainPhase = wx.mul(34 * grainFreq).add(wz.mul(30 * grainFreq)).add(wy.mul(26 * grainFreq))
  const grainAA = smoothstep(.9, 2.3, grainPhase.fwidth()).oneMinus()
  const rawGrain = sin(wx.mul(34 * grainFreq).sub(wy.mul(26 * grainFreq)))
    .mul(cos(wz.mul(30 * grainFreq).add(wx.mul(20 * grainFreq))))
  const grain = rawGrain.mul(grainAA)

  const scale = mask ? float(mobile ? .58 : 1).mul(mask) : float(mobile ? .58 : 1)
  const hx = leather.dFdx().mul(hideBump).add(rawGrain.dFdx().mul(grainBump).mul(grainAA)).mul(scale)
  const hy = leather.dFdy().mul(hideBump).add(rawGrain.dFdy().mul(grainBump).mul(grainAA)).mul(scale)
  const dx = positionView.dFdx()
  const dy = positionView.dFdy()
  const across = dy.cross(baseNormal)
  const along = baseNormal.cross(dx)
  const det = dx.dot(across)
  const bump = across.mul(hx).add(along.mul(hy)).mul(det.sign())
  const normal = skipInNormalsPrePass(
    baseNormal.mul(det.abs().max(.000001)).sub(bump).normalize(),
    baseNormal,
  )

  return { normal, leather, grain, warpA, warpB }
}
