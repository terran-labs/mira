/**
 * The flash at a gear impact: a small intense core and a short soft falloff, in the colour it
 * is given (ParticleBatch's tint), the brightest moment of an impact, which bloom spreads. The
 * exhaust glow sprite it replaced is a faint violet haze, never above a tenth opaque, and a
 * flash drawn with it could not be seen by day.
 */
import { Fn, If, float, vec2, vec3 } from 'three/tsl'
import { additiveFxPoolMeta, type PooledSpriteMeta, type Sprite } from '../../vehicles/effects/sprites'

export const flashSprite: Sprite & { pooledSprite?: PooledSpriteMeta } = (p, _seed, _age, _octaves, _unit, pLen) => {
  // Reuse ParticleBatch's pre-checked pLen = sqrt(pLenSq) when provided to skip redundant dot + sqrt.
  const res = Fn(() => {
    const out = vec2(1, 0).toVar() // (brightness, alpha)
    const evalFlash = (r: ReturnType<typeof float>) => {
      // Core vanishes at r >= 0.16: skip Hermite across 97.44% of the disc area.
      const core = float(0).toVar()
      If(r.lessThan(0.16), () => {
        const ct = r.mul(1 / 0.16).toVar()
        core.assign(float(1).sub(ct.mul(ct).mul(float(3).sub(ct.mul(2)))))
      })
      const invR = float(1).sub(r).toVar()
      const halo = invR.mul(invR).mul(invR)
      out.assign(vec2(core.mul(2.5).add(1), core.add(halo.mul(0.6)).clamp(0, 1)))
    }
    if (pLen) {
      evalFlash(pLen)
    } else {
      const r2 = p.dot(p).toVar()
      If(r2.lessThan(1.0), () => { evalFlash(r2.sqrt().toVar()) })
    }
    return out
  })().toVar()
  return { rgb: vec3(res.x, res.x, res.x), alpha: res.y }
}
flashSprite.pooledSprite = additiveFxPoolMeta(4)
