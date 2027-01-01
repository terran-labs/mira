import { Float32BufferAttribute, Group, Mesh } from 'three/webgpu'
import { buildCyberWheel } from './stockHardware'
import type { Point } from '../omega/stockGeometry'

/** Behemoth and Leviathan share the authored beadlock wheel. The mount sets its scale for each chassis. */
export function buildCyberBehemothWheel() {
  const hw = 0.175,
    rim = 0.228,
    radius = 0.45
  const [wheel, caliper] = buildCyberWheel(hw, rim, (spin, face, lathe) => {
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

    // Two machined returns around the beadlock. Split each spoke at the
    // boss and land the ends inside the ring, clear of the fixed caliper.
    lathe(
      'CyberCladding',
      [
        [rim - 0.026, face - 0.016],
        [rim - 0.024, face + 0.005],
        [rim - 0.019, face + 0.01],
        [rim + 0.013, face + 0.01],
        [rim + 0.016, face + 0.007],
        [rim + 0.018, face - 0.008],
      ],
      32
    )
    lathe(
      'CyberRotor',
      [
        [rim - 0.022, face + 0.009],
        [rim - 0.019, face + 0.012],
        [rim - 0.016, face + 0.012],
        [rim - 0.016, face + 0.008],
      ],
      32
    )
    for (let k = 0; k < 6; k++) {
      const a = (k * tau) / 6
      for (const side of [-1, 1]) {
        spin.rings(
          'CyberAlloy',
          [
            [0.048, 0.009, 0.015, -0.006],
            [0.114, 0.026, 0.012, -0.014],
            [0.216, 0.053, 0.017, 0.005],
          ].map(([z, d, w, rake]) => {
            const p = (x: number, y: number) => radial(a, face + rake + x, side * d + y, z)
            return [p(-0.034, -w), p(-0.005, -w), p(0, -w + 0.005), p(0, w - 0.005), p(-0.005, w), p(-0.034, w)]
          }),
          0
        )
      }
    }
    lathe(
      'CyberCladding',
      [
        [0, face + 0.007],
        [0.054, face + 0.007],
        [0.065, face + 0.003],
        [0.071, face - 0.026],
        [0, face - 0.026],
      ],
      12
    )
    for (const [count, r, x, size] of [
      [12, rim - 0.002, face + 0.015, 0.007],
      [6, 0.044, face + 0.012, 0.008],
    ]) {
      for (let i = 0; i < count; i++) {
        spin.rings(
          'CyberRotor',
          [x - 0.011, x].map(depth =>
            Array.from({ length: 6 }, (_, j) =>
              radial((i * tau) / count, depth, size * Math.sin((j * tau) / 6), r + size * Math.cos((j * tau) / 6))
            )
          ),
          0
        )
      }
    }
  })
  // Preserve recess shading through the same vertex layout as Standard.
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
