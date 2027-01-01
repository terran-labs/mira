import * as T from 'three/webgpu'
import { beltHeight, CANTRAIL_SEAL, CANTRAIL_WIDTH, CYBER_HEIGHT, deckHeight, OFFROAD_NOSE, OFFROAD_TAIL, OFFROAD_SHAPE } from './shape'
import { StockParts, type Point } from '../omega/stockGeometry'

/** Class A stations (blender/standard.py), in the offroad drawing frame.
 * Y points forward, Z up. Keep the ends and bed break on the carry datums. */
export const nose = OFFROAD_NOSE,
  tail = -OFFROAD_TAIL,
  peak = -OFFROAD_SHAPE.stations[3].z,
  cowl = -OFFROAD_SHAPE.stations[2].z,
  back = -OFFROAD_SHAPE.stations[4].z
const height = CYBER_HEIGHT
const shoulder = 2.56
export const roof = (y: number) =>
  y < peak ? deckHeight(y) : y < cowl ? height - ((y - peak) * (height - 1.243)) / (cowl - peak) : 1.243 - (y - cowl) * 0.35
export const belt = beltHeight
const glassX = (y: number, z: number) => 1 - 0.395 * (z - belt(y))
export const outer = (y: number) => glassX(y, roof(y))
const rearCorner = back - 0.005
const high = (y: number) => roof(y) - 0.062
const low = (y: number) => belt(y) + 0.084
const tip = peak + (high(peak) - low(peak)) / ((height - 1.243) / (cowl - peak) + belt(1) - belt(0))
export const steel = 'CyberSteel',
  trim = 'CyberCladding',
  dark = 'CyberLiner',
  satin = 'CyberAlloy'
const glass = 'CyberGlass'
export type Pair = [number, number]

export function sheet(parts: StockParts, role: string, face: Point[], [x, y, z]: Point) {
  parts.rings(role, [face, face.map(([a, b, c]) => [a + x, b + y, c + z])], 0)
}

export function part(name: string, parts: StockParts) {
  const group = parts.build()
  group.name = name
  return group
}

/** The glass is a closed, recessed solid. The metal, seals and panes all use
 * the same perimeter, including the break at the peak and the quarter light. */
export function greenhouse(body: StockParts, trimParts: StockParts, panes: StockParts, near: boolean, joints: Pair[], scaleX: number) {
  for (const s of [-1, 1]) {
    const side = (role: string, yz: Pair[], depth = 0) =>
      sheet(
        role === steel ? body : role === glass ? panes : trimParts,
        role,
        yz.map(([y, z]) => [s * (glassX(y, z) + depth), y, z]),
        [-s * 0.01, 0, 0]
      )
    const edges: Pair[] = [[tail, tail], ...(near ? joints : []), [shoulder, tip]]
    for (let i = 1; i < edges.length; i++) {
      const [a, b] = edges[i - 1],
        [c, d] = edges[i]
      const l = i > 1 ? 0.0015 : 0,
        r = i < edges.length - 1 ? 0.0015 : 0
      const face: Pair[] = [
        [a + l, belt(a + l)],
        [c - r, belt(c - r)],
        [d - r, low(d - r)],
      ]
      if (i > 1) face.push([b + l, low(b + l)])
      else if (!near) face.push([-0.9, low(-0.9)])
      side(steel, face)
      if (l)
        side(
          dark,
          [
            [a - 0.01, belt(a) - 0.003],
            [a + 0.01, belt(a) - 0.003],
            [b + 0.01, low(b)],
            [b - 0.01, low(b)],
          ],
          -0.004
        )
    }
    side(steel, [
      [tail, belt(tail)],
      [-0.9, low(-0.9)],
      [rearCorner, high(rearCorner)],
      [back, roof(back)],
    ])
    side(steel, [
      [back, roof(back)],
      [peak, height],
      [cowl, roof(cowl)],
      [shoulder, belt(shoulder)],
      [tip, low(tip)],
      [peak, high(peak)],
      [rearCorner, high(rearCorner)],
    ])
    if (!near) {
      side(satin, [
        [-0.9, low(-0.9)],
        [rearCorner, high(rearCorner)],
        [peak, high(peak)],
        [tip, low(tip)],
      ])
      continue
    }
    function pane(role: string, a: number, b: number, c: number, d: number) {
      const path: Pair[] = [
        [a, low(a)],
        [b, high(b)],
      ]
      if (b < peak && d > peak) path.push([peak, high(peak)])
      path.push([d, high(d)], [c, low(c)])
      side(role, path, role === glass ? -0.001 : 0.001)
    }
    pane(trim, -0.9, rearCorner, -0.806, -0.798)
    pane(glass, -0.806, -0.798, 0.062, 0.03)
    pane(trim, 0.062, 0.03, 0.215, 0.165)
    pane(glass, 0.215, 0.165, 1.327, 1.254)
    pane(trim, 1.327, 1.254, 1.353, 1.282)
    side(
      glass,
      [
        [1.353, low(1.353)],
        [1.282, high(1.282)],
        [tip, low(tip)],
      ],
      -0.001
    )
    for (const [a, b] of [
      [rearCorner, peak],
      [peak, tip],
    ]) {
      side(
        dark,
        [
          [a, high(a) + 0.002],
          [b, high(b) + 0.002],
          [b, high(b) - 0.012],
          [a, high(a) - 0.012],
        ],
        0.003
      )
    }
    side(
      dark,
      [
        [-0.9, low(-0.9) - 0.002],
        [tip - 0.05, low(tip - 0.05) - 0.002],
        [tip - 0.05, low(tip - 0.05) + 0.01],
        [-0.9, low(-0.9) + 0.01],
      ],
      0.003
    )
    for (const [a, b] of [
      [0.063, 0.031],
      [0.21, 0.16],
    ]) {
      side(
        satin,
        [
          [a, low(a) + 0.011],
          [b, high(b) - 0.013],
          [b + 0.003, high(b) - 0.013],
          [a + 0.003, low(a) + 0.011],
        ],
        0.003
      )
    }

    // Triangular mirror, swept into a quarter-light foot with a recessed face.
    trimParts.rings(
      trim,
      [0.922, 1.052].map(x => [
        [s * x, 1.1, 1.218],
        [s * x, 1.325, 1.218],
        [s * x, 1.3, 1.294],
        [s * x, 1.12, 1.311],
      ]),
      0
    )
    const mirror = [
      [0.982, 1.268],
      [1.195, 1.278],
      [1.207, 1.322],
      [1.028, 1.448],
      [0.982, 1.43],
    ]
    const trailing = (x: number) => 1.035 + (1.207 - x) * 0.76
    trimParts.rings(
      trim,
      [
        mirror.map(([x, z]) => [s * x, trailing(x), z]),
        mirror.map(([x, z]) => [s * (1.06 + (x - 1.06) * 0.96), trailing(x) + 0.057, z - 0.004]),
        mirror.map(([x, z]) => [s * (1.067 + (x - 1.067) * 0.32), 1.323, 1.282 + (z - 1.282) * 0.34]),
      ],
      0
    )
    sheet(
      trimParts,
      'CyberRotor',
      mirror.map(([x, z]) => {
        const u = 1.081 + (x - 1.081) * 0.89
        return [s * u, trailing(u) - 0.002, 1.33 + (z - 1.33) * 0.85]
      }),
      [0, 0.004, 0]
    )
  }

  function panel(dst: StockParts, role: string, a: number, b: number, inset: number, offset: number) {
    sheet(
      dst,
      role,
      [
        [1, a],
        [-1, a],
        [-1, b],
        [1, b],
      ].map(([s, y]) => [s * (outer(y) - inset), y, roof(y) + offset]),
      [0, 0, -0.012]
    )
  }
  for (const [a, b] of [
    [back, peak - 0.015],
    [peak + 0.015, cowl],
  ]) {
    // Neither edge of the steel changes course at the rear glass.
    // Compensate for the 6x6 carry so the finished strip stays 36 mm.
    const start = a === back ? tail : a
    const railWidth = CANTRAIL_WIDTH / scaleX
    const gasket = railWidth + CANTRAIL_SEAL / scaleX
    panel(panes, near ? glass : satin, a, b, railWidth, -0.001)
    for (const s of [-1, 1]) {
      const rail = (role: string, w: number, inset: number, lift: number) =>
        sheet(
          role === steel ? body : trimParts,
          role,
          [
            [start, w],
            [start, inset],
            [b, inset],
            [b, w],
          ].map(([y, d]) => [s * (outer(y) - d), y, roof(y) + lift]),
          [0, 0, role === steel ? -0.021 : -0.017]
        )
      rail(steel, 0, railWidth, 0.0002)
      rail(dark, railWidth, gasket, -0.0002)
    }
    if (near) {
      panel(trimParts, dark, a + 0.002, a + 0.045, gasket - 0.003, 0.0013)
      panel(trimParts, dark, b - 0.056, b - 0.002, gasket - 0.003, 0.0013)
    }
  }
  body.rings(
    steel,
    [peak - 0.015, peak, peak + 0.015].map(y => [
      [outer(y) - 0.01, y, roof(y)],
      [0.01 - outer(y), y, roof(y)],
      [0.01 - outer(y), y, roof(y) - 0.012],
      [outer(y) - 0.01, y, roof(y) - 0.012],
    ]),
    0
  )
  if (!near) return
  trimParts.rings(
    trim,
    [0.574, 1.86, 2.103].map(y =>
      [
        [0.066, 0.004],
        [0.099, 0.004],
        [0.094, 0.019],
        [0.074, 0.021],
      ].map(([w, h]): Point => [w - outer(y), y, roof(y) + h])
    ),
    0
  )
  trimParts.box(trim, [0.044, 0.065, 0.038], [-0.85, 2.115, 1.271], 0.004)
  trimParts.box(dark, [1.83, 0.088, 0.048], [0, 2.164, 1.21], 0, [0, 0, 0], 0)
  trimParts.box(dark, [1.74, 0.046, 0.452], [0, -0.913, 1.367], 0, [0, 0, 0], 0)
  trimParts.box(dark, [1.064, 0.042, 0.672], [0, -0.913, 0.815], 0, [0, 0, 0], 0)
}

/** Soft contact shading in the recesses only. Keep the broad stainless
 * faces neutral so showroom reflections and the player's wrap stay live. */
export function shadeReturns(node: T.Group) {
  for (const child of node.children) {
    if (!(child instanceof T.Mesh) || child.name === 'CyberTonneau') continue
    const g = child.geometry,
      p = g.attributes.position,
      n = g.attributes.normal
    const rgb = new T.Float32BufferAttribute(new Float32Array(p.count * 3), 3)
    for (let i = 0; i < p.count; i++) {
      const recess = Math.min(1, Math.max(0, (1 - Math.abs(p.getX(i))) * 5))
      const underside = Math.max(0, -n.getY(i))
      const occlusion = (0.14 + 0.22 * recess) * underside + 0.18 * recess * Math.max(0, 1 - p.getY(i))
      const v = 1 - occlusion
      rgb.setXYZ(i, v, v, v)
    }
    g.setAttribute('color', rgb)
  }
}
