import { StockParts, type Point } from '../omega/stockGeometry'
import { cowl, dark, nose, outer, roof, satin, steel, tail, trim, type Pair } from './variantPanels'
import { offroadNoseAt as noseAt, OFFROAD_PROJECTOR, TRACK_LAMP_RISE } from './shape'
import { LEVIATHAN_CARRY } from './leviathanCarry'

const head = 'CyberHeadLamp',
  rear = 'CyberTailLamp'

const face = [-1, -0.67, 0, 0.67, 1]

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
  // Keep the central winch at the same height. Pull the sides of the
  // bumper above the idler at simultaneous full rock, bump and lock.
  const rise = tracks ? TRACK_LAMP_RISE : 0
  const width = tracks ? 0.485 : 0.535
  const ribbon = (dst: StockParts, role: string, xs: number[], profile: (h: number, x: number) => Pair[]) =>
    dst.rings(
      role,
      xs.map(x =>
        profile(roof(noseAt(x)), x).map(([d, h]): Point => [
          x,
          noseAt(x) - d + Math.max(0, Math.abs(x) - 0.67) * 2.5 * Math.max(0, d - 0.036),
          h,
        ])
      ),
      0
    )
  const band = (role: string, x: number, w: number, z: number, h: number, depth: number, t: number) =>
    (role === rear ? tails : kit).box(role, [w, t, h], [x, tail + depth + t / 2, z], 0, [0, 0, 0], 0)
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
  ribbon(kit, dark, face, h => [
    [0.008, h - 0.006],
    [0.012, h - 0.065],
    [0.051, h - 0.064],
    [0.053, h - 0.007],
  ])
  ribbon(lights, head, face, (h, x) => [
    [0.004, h - 0.01],
    [0.007, h - 0.042 - 0.009 * Math.abs(x)],
    [0.017, h - 0.042 - 0.009 * Math.abs(x)],
    [0.014, h - 0.01],
  ])
  ribbon(body, steel, face, h => [
    [0.002, h - 0.058],
    [0.015, 0.681 + rise],
    [0.018, 0.669 + rise],
    [0.05, 0.669 + rise],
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

  // The corner lights stop at the tailgate joints. The centre blade has
  // three optically separate lenses above the camera.
  band(satin, 0, 2, 1.349, 0.018, 0.001, 0.034)
  band(dark, 0, 1.99, 1.286, 0.112, 0.005, 0.072)
  if (near) {
    for (const s of [-1, 1]) {
      band(rear, s * 0.5065, 0.649, 1.313, 0.022, 0, 0.014)
      band(rear, s * 0.9205, 0.129, 1.313, 0.022, 0, 0.014)
      band(trim, s * 0.844, 0.008, 1.289, 0.11, 0.002, 0.012)
      band(trim, s * 0.92, 0.125, 1.268, 0.041, 0.003, 0.017)
    }
    for (const i of [-1, 0, 1]) band(rear, i * 0.12, 0.116, 1.313, 0.022, 0, 0.014)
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
  } else band(rear, 0, 1.97, 1.313, 0.022, 0, 0.014)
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
  band(dark, 0, 1.956, 0.682, 0.078, 0.084, tracks ? 0.037 : 0.142)
  band(trim, 0, tracks ? 0.97 : 1.12, 0.489, 0.098, 0.146, 0.238)
  for (const s of [-1, 1]) {
    kit.rings(
      trim,
      (tracks ? [0.228, 0.475, 0.99] : [0.228, 0.677, 0.99]).map(x => {
        const cut = tracks ? 0 : Math.max(0, x - 0.677) * 0.34
        const depth = tracks ? 0.087 : 0.212
        return [
          [s * x, tail + 0.018 + cut, 0.664],
          [s * x, tail + 0.005 + cut, 0.623],
          [s * x, tail + 0.043 + cut, 0.521 + cut * 0.48],
          [s * x, tail + depth, 0.525 + cut * 0.48],
          [s * x, tail + depth + 0.007, 0.661],
        ]
      }),
      0
    )
    if (near) band('CyberAccent', s * 0.793, 0.146, 0.686, 0.021, 0.074, 0.026)
  }
  if (!near) return
  for (const s of [-1, 1]) {
    const { x, inset } = OFFROAD_PROJECTOR
    const h = OFFROAD_PROJECTOR.h + rise
    ribbon(lights, head, [s * (x - 0.106), s * (x + 0.106)], () => [
      [inset, h + 0.01],
      [inset + 0.001, h - 0.01],
      [inset + 0.022, h - 0.01],
      [inset + 0.021, h + 0.01],
    ])
    for (let i = 0; i < 6; i++) {
      const x = 0.422 + 0.041 * i
      ribbon(i < 2 ? kit : lights, i < 2 ? satin : head, [s * x, s * (x + 0.034)], () => [
        [0.028, 0.653 + rise],
        [0.03, 0.626 + rise],
        [0.05, 0.626 + rise],
        [0.048, 0.653 + rise],
      ])
    }
    // Skid ribs follow its leading fold. The tow loops stay inside the
    // approach angle and have open eyes even at an oblique camera angle.
    for (const x of [0.122, 0.236, 0.35]) {
      kit.box(dark, [0.039, 0.153, 0.011], [s * x, 2.574, 0.365], 0.003, [0.302, 0, 0], 0)
    }
    for (const y of [2.722, tail + 0.047]) {
      const role = tracks ? 'CyberRotor' : 'CyberAccent'
      const x = s * (tracks ? 0.399 : 0.453),
        z = y > 0 ? 0.482 : 0.556
      for (const dx of [-0.049, 0.049]) kit.box(role, [0.022, 0.079, 0.092], [x + dx, y, z], 0.005)
      kit.box(role, [0.118, 0.035, 0.024], [x, y, z - 0.046], 0.006)
      kit.box(satin, [0.153, 0.054, 0.039], [x, y, z + 0.037], 0.007)
    }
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

  // Socket mouths are the actual cord origins, after the 6x6 carry.
  const hitch = six ? 0.12 / LEVIATHAN_CARRY.elements[10] : 0.09
  const z = six ? 0.71 / LEVIATHAN_CARRY.elements[5] : 0.62
  band(satin, 0, 0.202, z, 0.113, hitch + 0.006, 0.171)
  band(dark, 0, 0.142, z, 0.066, hitch, 0.023)
  kit.box(satin, [0.267, 0.045, 0.095], [0, nose - 0.027, 0.785], 0.012)
  kit.box(dark, [0.213, 0.014, 0.049], [0, nose - 0.007, 0.785], 0.005)
}
