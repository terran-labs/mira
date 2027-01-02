import { Float32BufferAttribute, Group, Mesh } from 'three/webgpu'
import { buildCyberWheel } from './stockHardware'
import { aeroCover } from './aeroCover'
import type { Point } from '../omega/stockGeometry'

/** Behemoth and Leviathan share one armored wheel. The mount scales it for each chassis. */
export function buildCyberBehemothWheel() {
  const hw = 0.175,
    rim = 0.228,
    radius = 0.45
  const [wheel, caliper] = buildCyberWheel(hw, rim, spin => {
    const tau = Math.PI * 2
    function radial(angle: number, x: number, y: number, z: number): Point {
      const c = Math.cos(angle),
        s = Math.sin(angle)
      return [x, y * c - z * s, y * s + z * c]
    }

    // Taper alternating shoulder blocks into the outboard sidewall. The
    // shader owns the full crown, including the inboard contact shoulder.
    for (let k = 0; k < 24; k++) {
      const a = (k * tau) / 24
      const inner = radius * (k % 2 ? 0.848 : 0.795)
      spin.rings(
        'CyberTyre',
        [
          [hw - 0.018, 0.028, 0.96],
          [hw + 0.009, 0.024, 0.945],
          [hw + 0.014, 0.019, 0.92],
        ].map(([x, w, r]) => [
          radial(a, x, -w + 0.011, inner),
          radial(a, x, w * 0.86, inner + 0.009),
          radial(a, x, w, radius * r - 0.008),
          radial(a, x, w * 0.68, radius * r),
          radial(a, x, -w, radius * r - 0.006),
        ]),
        0
      )
    }

    aeroCover(spin, radius, hw)
  })
  // Preserve recess shading through the same vertex layout as Standard,
  // including the stationary caliper so it shares Standard's caliper pipeline (#2191).
  for (const mesh of wheel.children) {
    if (!(mesh instanceof Mesh)) continue
    const p = mesh.geometry.attributes.position
    const shade = new Float32BufferAttribute(new Float32Array(p.count * 3), 3)
    for (let i = 0; i < p.count; i++) {
      const depth = Math.min(1, Math.max(0, (hw * 0.82 - p.getX(i)) / 0.085))
      const v = Math.hypot(p.getY(i), p.getZ(i)) < rim ? 1 - 0.46 * depth : 1
      shade.setXYZ(i, v, v, v)
    }
    mesh.geometry.setAttribute('color', shade)
  }
  for (const mesh of caliper.children) {
    if (!(mesh instanceof Mesh) || mesh.geometry.hasAttribute('color')) continue
    const p = mesh.geometry.attributes.position
    mesh.geometry.setAttribute('color', new Float32BufferAttribute(new Float32Array(p.count * 3).fill(1), 3))
  }
  return [wheel, caliper]
}

let shared: Group | undefined
/**
 * The one Behemoth and Leviathan wheel scene, built once: the trucks mount it (cyberVariant), and
 * the loading cover reads its tyre's contact points from it (treadWarm.ts) without building a body.
 */
export function cyberBajaWheel(): Group {
  return (shared ??= new Group().add(...buildCyberBehemothWheel()))
}
