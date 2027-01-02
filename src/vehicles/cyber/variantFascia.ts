import { StockParts, type Point } from '../omega/stockGeometry'
import { cowl, dark, outer, peak, roof, satin, steel, tail, trim, type Pair } from './variantPanels'
import { offroadNoseAt as noseAt, OFFROAD_PROJECTOR, roofBarHeight, TRACK_LAMP_RISE } from './shape'
import { LEVIATHAN_CARRY } from './leviathanCarry'

const head = 'CyberHeadLamp',
  running = 'CyberRunningLamp',
  rear = 'CyberTailLamp'

const face = [-1, -0.67, 0, 0.67, 1]
export const OFFROAD_HITCH_INSET = 0.09

/** A flat cap and a single raked rear face. The base follows both
 * pitches of the roof and the ends tuck inside the steel cantrails. */
function roofBar(kit: StockParts, near: boolean, six: boolean) {
  const h = roof(peak)
  const lip = (x: number) => peak + 0.045 - Math.max(0, Math.abs(x) - 0.57) * 0.14
  const back = peak - 0.084
  const rise = roofBarHeight(six)
  const top = h + rise
  const lensScale = rise / roofBarHeight(false)
  const lower = h + 0.008 * lensScale, upper = h + 0.035 * lensScale
  const xs = near ? [-0.749, -0.702, -0.57, 0.57, 0.702, 0.749] : [-0.72, 0.72]
  kit.rings(
    trim,
    xs.map(x => {
      const y = lip(x)
      const crown = Math.abs(x) > 0.72 ? Math.sign(x) * 0.72 : x
      return [
        [x, back, roof(back) - 0.003],
        [x, peak, h - 0.003],
        [x, y, roof(y) - 0.003],
        [crown, y, top - 0.005],
        [crown, y - 0.005, top],
        [crown, back + 0.033, top],
      ]
    }),
    0
  )
  const lens = (a: number, b: number) =>
    kit.rings(head, [a, b].map(x => [
      [x, lip(x) - 0.004, lower],
      [x, lip(x) + 0.003, lower],
      [x, lip(x) + 0.002, upper],
      [x, lip(x) - 0.004, upper],
    ]), 0)
  if (!near) {
    lens(-0.57, 0.57)
    return
  }
  for (let i = -5; i < 5; i++) lens(i * 0.114 + 0.001, (i + 1) * 0.114 - 0.001)
  lens(-0.699, -0.571)
  lens(0.571, 0.699)
}

/** Forged bow shackle and horizontal pivot seated in a bumper pocket. */
function rearShackle(kit: StockParts, x: number, depth: number) {
  const pin = 0.601, radius = 0.043
  const bow: Point[][] = []
  for (let i = -1; i <= 7; i++) {
    const a = Math.max(0, Math.min(6, i)) * Math.PI / 6
    const z = i < 0 || i > 6 ? pin : 0.552
    bow.push(Array.from({ length: 6 }, (_, k): Point => {
      const t = k * Math.PI / 3
      const r = radius + 0.011 * Math.cos(t)
      return [x + r * Math.cos(a), tail + depth + 0.011 * Math.sin(t), z - r * Math.sin(a)]
    }))
  }
  kit.rings('CyberRotor', bow, 70)
  kit.rings(satin, [-0.066, 0.066].map(dx =>
    Array.from({ length: 8 }, (_, k): Point => [
      x + dx, tail + depth + 0.015 * Math.cos(k * Math.PI / 4), pin + 0.015 * Math.sin(k * Math.PI / 4),
    ])), 50)
  kit.box(trim, [0.048, 0.076, 0.05], [x, tail + depth + 0.03, pin], 0, [0, 0, 0], 0)
}

/** Sweep the optics, recesses and armour around the same two front corner
 * folds. End the skid inboard of the steered running gear. */
export function fascia(
  body: StockParts,
  kit: StockParts,
  lights: StockParts,
  tails: StockParts,
  near: boolean,
  tracks: boolean,
  six: boolean
) {
  roofBar(kit, near, six)
  // Keep the central winch at the same height. Pull the sides of the
  // bumper above the idler at simultaneous full rock, bump and lock.
  const rise = tracks ? TRACK_LAMP_RISE : 0
  const width = tracks ? 0.485 : 0.535
  const ribbon = (dst: StockParts, role: string, xs: number[], profile: (h: number, x: number) => Pair[]) =>
    dst.rings(
      role,
      xs.map(x =>
        profile(roof(noseAt(x)), x).map(([d, h]): Point => [
          role === steel && Math.abs(x) === 1 && d > 0.036 ? x * 0.99 : x,
          noseAt(x) - d + Math.max(0, Math.abs(x) - 0.67) * 2.5 * Math.max(0, d - 0.036),
          h,
        ])
      ),
      0
    )
  const band = (role: string, x: number, w: number, z: number, h: number, depth: number, t: number) =>
    (role === rear || role === running ? tails : kit).box(role, [w, t, h], [x, tail + depth + t / 2, z], 0, [0, 0, 0], 0)
  body.rings(
    steel,
    face.map(x => [
      [x, noseAt(x) - 0.002, roof(noseAt(x))],
      [x * outer(cowl), cowl + 0.003, roof(cowl + 0.003)],
      [x * outer(cowl), cowl + 0.003, roof(cowl + 0.003) - 0.018],
      [x, noseAt(x) - 0.002, roof(noseAt(x)) - 0.008],
    ]),
    0
  )
  // Return the steel across the end of each lens. The folded wing ends
  // 18 mm inboard, so the white stripe stops just inside that edge.
  const insetEnds = (depth: number) => face.map(x => Math.abs(x) === 1 ? x * (1 - depth) : x)
  for (const s of [-1, 1]) {
    ribbon(body, steel, [s * 0.984, s * 0.999], h => [
      [0.002, h - 0.005],
      [0.002, h - 0.061],
      [0.024, h - 0.061],
      [0.024, h - 0.005],
    ])
  }
  ribbon(kit, dark, insetEnds(0.015), h => [
    [0.008, h - 0.006],
    [0.012, h - 0.065],
    [0.051, h - 0.064],
    [0.053, h - 0.007],
  ])
  ribbon(lights, head, insetEnds(0.021), (h, x) => [
    [0.004, h - 0.01],
    [0.007, h - 0.042 - 0.009 * Math.abs(x)],
    [0.017, h - 0.042 - 0.009 * Math.abs(x)],
    [0.014, h - 0.01],
  ])
  // The grapple sits flush on the unbroken centre fold at noseAt(0).
  ribbon(body, steel, face, (h, x) => [
    [x ? 0.002 : 0, h - 0.058],
    [x ? 0.015 : 0, x ? 0.681 + rise : 0.681],
    [0.018, x ? 0.669 + rise : 0.669],
    [0.05, x ? 0.669 + rise : 0.669],
    [0.043, h - 0.058],
  ])
  ribbon(kit, dark, face, () => [
    [0.039, 0.674 + rise],
    [0.045, 0.595 + rise],
    [0.135, 0.588 + rise],
    [0.094, 0.675 + rise],
  ])
  ribbon(kit, trim, tracks ? [-width, 0, width] : face, () => [
    [0.014, 0.605 + rise],
    [0.023, 0.569 + rise],
    [0.071, 0.51],
    [0.155, 0.517],
    [0.15, 0.605 + rise],
  ])
  ribbon(kit, dark, [-width, 0, width], () => [
    [0.106, 0.531],
    [0.127, 0.409],
    [0.188, 0.409],
    [0.188, 0.543],
  ])
  if (tracks) {
    for (const s of [-1, 1]) {
      ribbon(kit, trim, [s * 0.482, s], () => [
        [0.018, 0.61 + rise],
        [0.032, 0.588 + rise],
        [0.092, 0.586 + rise],
        [0.095, 0.611 + rise],
      ])
    }
  }
  kit.rings(
    satin,
    [-width, width].map(x => [
      [x, 2.711, 0.429],
      [x, 2.696, 0.406],
      [x, 2.468, 0.335],
      [x, 2.27, 0.342],
      [x, 2.27, 0.431],
    ]),
    0
  )

  // Same apertures as Standard. The short centre stop sits just below
  // the running blade. Only the fixed corners span the full lens height.
  band(satin, 0, 2, 1.349, 0.018, 0.001, 0.034)
  band(dark, 0, 1.99, 1.286, 0.112, 0.005, 0.072)
  band(running, 0, 1.662, 1.313, 0.014, 0.0005, 0.014)
  band(rear, 0, 0.41, 1.2885, 0.019, 0.001, 0.013)
  for (const s of [-1, 1]) {
    band(rear, s * 0.9205, 0.131, 1.293, 0.068, 0, 0.014)
    if (!near) continue
    band(trim, s * 0.844, 0.008, 1.289, 0.11, 0.002, 0.012)
    for (const z of [1.253, 1.333]) band(running, s * 0.9205, 0.139, z, 0.006, 0.0015, 0.014)
  }
  if (near) {
    for (const [i, role] of [satin, dark].entries()) {
      kit.rings(
        role,
        [0, 0.012].map(d =>
          Array.from({ length: 8 }, (_, k): Point => {
            const r = (i ? 0.009 : 0.015) + 0.22 * d
            return [Math.cos((k * Math.PI) / 4) * r, tail + 0.002 - 0.002 * i + d, 1.255 + Math.sin((k * Math.PI) / 4) * r]
          })
        ),
        0
      )
    }
  }
  body.rings(
    steel,
    [-1, 1].map(s => [
      [s, tail + 0.015, 1.231],
      [s, tail + 0.011, 1.211],
      [s * 0.976, tail + 0.054, 0.719],
      [s * 0.972, tail + 0.065, 0.708],
      [s * 0.966, tail + 0.099, 0.708],
      [s * 0.992, tail + 0.074, 1.231],
    ]),
    0
  )
  if (tracks || six) {
    band(dark, 0, 1.956, 0.682, 0.078, 0.084, tracks ? 0.037 : 0.142)
    band(trim, 0, tracks ? 0.97 : 1.12, 0.489, 0.098, 0.146, 0.238)
    for (const s of [-1, 1]) {
      kit.rings(
        trim,
        [0.228, ...(near ? [0.342, 0.36, 0.51, 0.528] : []), 0.677, 0.99].map(x => {
          const cut = tracks ? 0 : Math.max(0, x - 0.677) * 0.34
          const pocket = x === 0.36 || x === 0.51
          const depth = tracks ? 0.087 : 0.212
          return [
            [s * x, tail + 0.018 + cut, 0.664],
            [s * x, tail + (pocket ? 0.064 : 0.005) + cut, 0.623],
            [s * x, tail + (pocket ? 0.074 : 0.043) + cut, 0.521 + cut * 0.48],
            [s * x, tail + depth, 0.525 + cut * 0.48],
            [s * x, tail + depth + 0.007, 0.661],
          ]
        }),
        0
      )
      if (near) band('CyberAccent', s * 0.793, 0.146, 0.686, 0.021, 0.074, 0.026)
    }
  }
  if (!near) return
  for (const s of [-1, 1]) {
    const { x, inset } = OFFROAD_PROJECTOR
    const h = OFFROAD_PROJECTOR.h + rise
    ribbon(kit, head, [s * (x - 0.106), s * (x + 0.106)], () => [
      [inset, h + 0.01],
      [inset + 0.001, h - 0.01],
      [inset + 0.022, h - 0.01],
      [inset + 0.021, h + 0.01],
    ])
    for (let i = 0; i < 6; i++) {
      const x = 0.422 + 0.041 * i
      ribbon(kit, i < 2 ? satin : head, [s * x, s * (x + 0.034)], () => [
        [0.028, 0.653 + rise],
        [0.03, 0.626 + rise],
        [0.05, 0.626 + rise],
        [0.048, 0.653 + rise],
      ])
    }
    // Skid ribs follow its leading fold. Keep the approach face clear.
    for (const x of [0.122, 0.236, 0.35]) {
      kit.box(dark, [0.039, 0.153, 0.011], [s * x, 2.574, 0.365], 0.003, [0.302, 0, 0], 0)
    }
    rearShackle(kit, s * 0.435, tracks || six ? 0.017 : 0.037)
  }
  for (const h of [0.439, 0.474, 0.509])
    ribbon(kit, trim, [-width, 0, width], () => [
      [0.068, h],
      [0.072, h - 0.008],
      [0.14, h - 0.007],
      [0.14, h],
    ])
  for (let k = -4; k <= 4; k++)
    kit.box(trim, [0.007, 0.054, 0.088], [k * 0.103, noseAt(k * 0.103) - 0.097, 0.475], 0, [0, 0, 0], 0)

  // Tow hitch mouth at the actual cord origin after the 6x6 carry.
  const hitch = six ? 0.12 / LEVIATHAN_CARRY.elements[10] : OFFROAD_HITCH_INSET
  const z = six ? 0.71 / LEVIATHAN_CARRY.elements[5] : 0.62
  band(satin, 0, 0.202, z, 0.113, hitch + 0.006, 0.171)
  band(dark, 0, 0.142, z, 0.066, hitch, 0.023)
}
