import * as T from 'three/webgpu'
import { StockParts, type Point } from '../omega/stockGeometry'
import { CYBER_CONFIG } from './params'
import {
  BAJA_LIP,
  BAJA_ROCKER_X,
  BAJA_TUB_X,
  bajaPanelX,
  bajaRocker,
  CANTRAIL_WIDTH,
  TRACK_WHEEL_OUTSET,
  LEVIATHAN_WHEEL_OUTSET,
  OFFROAD_SHAPE,
  LEVIATHAN_SHAPE,
  cyberArches,
  coverHalf,
  doorSkinX,
  sideGlassX,
} from './shape'
import { LEVIATHAN_CARRY } from './leviathanCarry'
import { TRACK_POD_HALF_WIDTH } from '../trackPod'
import { fitCyberCabin } from './stockHardware'
import { fascia } from './variantFascia'
import { bajaBumper } from './bajaBumper'
import { bajaArch, bajaOutline, bajaReturns, bajaSection } from './bajaFlank'
import {
  back,
  belt,
  cowl,
  dark,
  greenhouse,
  nose,
  outer,
  part,
  peak,
  roof,
  satin,
  shadeReturns,
  sheet,
  steel,
  tail,
  trim,
  type Pair,
} from './variantPanels'

const joints: Pair[] = [
  [-0.89, -0.9],
  [0.145, 0.116],
  [1.31, 1.34],
]

/** Convert the wheel openings into the cabin's drawing frame exactly once.
 * Unlike the bed and glazing, they are measured on the finished chassis. */
function frame(config: number) {
  const six = config === CYBER_CONFIG.leviathan,
    tracks = config === CYBER_CONFIG.tracks
  const carry = six ? LEVIATHAN_CARRY : new T.Matrix4()
  const m = carry.elements
  const arch = cyberArches(config).map(({ points }, i) => {
    const path = points.map(([z, h]): Pair => [(m[14] - z) / m[10], h / m[5]])
    // End the front flare at the bumper, leaving the tire or idler exposed
    // below it. The rear wheel openings keep their vertical mud guards.
    if (!i) {
      const [y, h] = path[3],
        [end, low] = path[4]
      const tip = Math.min(end, 2.546)
      path.splice(4, 2, [tip, h + ((low - h) * (tip - y)) / (end - y)])
    }
    return path
  })
  const lip = six
    ? (LEVIATHAN_SHAPE.hub.x + LEVIATHAN_WHEEL_OUTSET + LEVIATHAN_SHAPE.tyreHalfWidth + 0.095) / m[0]
    : tracks ? OFFROAD_SHAPE.hub.x + TRACK_WHEEL_OUTSET + TRACK_POD_HALF_WIDTH + 0.047 : BAJA_LIP
  return { six, tracks, carry, arch, lip }
}
type Frame = ReturnType<typeof frame>


function wings(body: StockParts, kit: StockParts, f: Frame, near: boolean) {
  const [front, rear] = f.arch
  const baja = !f.tracks && !f.six
  if (baja) bajaBumper(kit, f.lip, rear[0][0], near)
  // The liner laps the leading and trailing returns. Keep the steel
  // behind the lip and leave room for the fold into the vertical legs.
  const wing = (path: Pair[]): Pair[] => path.map(([y, h], i) => {
    const spread = i === 0 ? -0.042 : i === path.length - 1 ? 0.042 : 0
    return [y + spread, h]
  })
  const line: Pair[] = baja ? bajaOutline(f.arch)
    : [[tail + 0.012, 0.69], ...wing(rear), ...wing(front).slice(0, -1), [2.56, f.tracks ? 0.835 : 0.62]]
  // A continuous folded side, parted at the door gaps. Interpolate across
  // the well so the rear door can wrap over the first axle on the 6x6.
  function bottom(y: number) {
    const k = Math.max(
      1,
      line.findIndex(p => p[0] >= y)
    )
    const [a, h] = line[k - 1],
      [b, z] = line[k]
    const height = h + ((z - h) * (y - a)) / (b - a)
    return baja ? height : Math.max(0.46, height + 0.007)
  }
  const edges = [line[0][0], ...(near ? joints.map(p => p[0]) : []), 2.56]
  for (const s of [-1, 1]) {
    function cross(y: number, tuck: number): Point[] {
      const lo = bottom(y)
      if (baja) return bajaSection(y, lo, tuck, s, near)
      const fold = Math.max(0.622, lo + 0.04),
        top = belt(y)
      const path = near
        ? [
            [0.999, top],
            [0.999707, top - 0.000293],
            [1, top - 0.001],
            [doorSkinX(fold), fold],
            [doorSkinX(lo), lo + 0.002],
            [doorSkinX(lo) - 0.000586, lo + 0.000586],
            [doorSkinX(lo) - 0.002, lo],
            [doorSkinX(lo) - 0.018, lo],
            [doorSkinX(fold) - 0.019, fold],
            [0.982, top],
          ]
        : [
            [1, top],
            [doorSkinX(fold), fold],
            [doorSkinX(lo), lo],
            [doorSkinX(lo) - 0.018, lo],
            [0.982, top],
          ]
      return path.map(([x, z]) => [s * (x - tuck), y, z])
    }
    for (let i = 1; i < edges.length; i++) {
      const a = edges[i - 1] + (i > 1 ? 0.0015 : 0),
        b = edges[i] - (i < edges.length - 1 ? 0.0015 : 0)
      const rows = [cross(a, near ? 0.001 : 0)]
      if (near) rows.push(cross(a + 0.000293, 0.000293), cross(a + 0.001, 0))
      for (const [y] of line) if (y > a + 0.001 && y < b - 0.001) rows.push(cross(y, 0))
      if (near) rows.push(cross(b - 0.001, 0), cross(b - 0.000293, 0.000293))
      rows.push(cross(b, near ? 0.001 : 0))
      body.rings(steel, rows, 26)
      if (i > 1)
        kit.rings(
          dark,
          [a - 0.011, a + 0.009].map(y => cross(y, 0.006)),
          0
        )
    }
    if (baja) {
      bajaReturns(kit, s, f.arch, near)
      continue
    }
    for (const [i, path] of f.arch.entries()) {
      const section = (j: number, x: number, d: number): Point => {
        const [y, h] = path[j]
        const a = path[Math.max(0, j - 1)],
          b = path[Math.min(path.length - 1, j + 1)]
        const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
        // Run both the rolled edge and its highlight in to the same
        // narrow return. A full-width end cap reads as a hanging block.
        if (i === 0 && j === path.length - 1) {
          x = Math.min(x, 1.011) + Math.max(0, x - 1.011) * 0.12
          d *= 0.25
        }
        return [s * x, y - Math.sin(angle) * d, h + Math.cos(angle) * d]
      }
      const width = f.tracks ? 0.088 : 0.078
      const { lip } = f
      kit.rings(
        trim,
        path.map((_, j) => {
          const p = (x: number, u: number) => section(j, x, width * u)
          return near
            ? [
                p(0.55, 0),
                p(lip - 0.013, 0),
                p(lip - 0.004, 0.04),
                p(lip, 0.13),
                p(lip, 0.54),
                p(lip - 0.004, 0.65),
                p(lip - 0.014, 0.71),
                p(1.011, 1),
                p(0.979, 1),
                p(0.55, 0.45),
              ]
            : [p(0.55, 0), p(lip, 0), p(lip, 0.56), p(0.972, 1), p(0.55, 0.4)]
        }),
        0
      )
      if (!near) continue
      // Hard anodized edge inset on the outer facet of the flare.
      kit.rings(
        satin,
        path.map((_, j) => [
          section(j, lip - 0.003, 0.018),
          section(j, lip + 0.002, 0.018),
          section(j, lip + 0.002, 0.024),
          section(j, lip - 0.003, 0.024),
        ]),
        0
      )
      const [a, z] = path[2],
        [b] = path[3]
      const span = b - a
      for (const y of [a + 0.035, b - 0.035]) {
        kit.box('CyberRotor', [0.005, 0.015, 0.015], [s * (lip + 0.001), y, z + 0.034], 0, [Math.PI / 4, 0, 0], 0)
      }
      const marker = i ? 'CyberRunningLamp' : 'CyberAmberLamp'
      kit.box(marker, [0.007, 0.112, 0.014], [s * (lip + 0.002), a + span * (i ? 0.22 : 0.78), z + 0.033], 0.002)
    }
    const a = rear.at(-1)![0],
      b = front[0][0]
    kit.rings(
      trim,
      [a, b].map(y => [
        [s * 0.972, y, 0.459],
        [s * 1.014, y, 0.424],
        [s * 0.994, y, 0.366],
        [s * 0.827, y, 0.337],
        [s * 0.526, y, 0.346],
        [s * 0.526, y, 0.474],
      ]),
      0
    )
    if (near) {
      const ext = f.tracks ? 0.101 : 0.074
      kit.rings(
        satin,
        [a + 0.062, b - 0.062].map(y => [
          [s * 0.981, y, 0.425],
          [s * (1 + ext), y, 0.417],
          [s * (1 + ext), y, 0.394],
          [s * (0.976 + ext), y, 0.378],
          [s * 0.955, y, 0.378],
        ]),
        0
      )
      const steps = f.tracks ? 5 : 2
      for (let k = 0; k < steps; k++) {
        const y = a + ((b - a) * (k + 0.5)) / steps
        kit.box(dark, [ext, 0.21, 0.012], [s * (1 + ext / 2), y, 0.418], 0.003, [0, 0, 0], 0)
      }
    }
  }
  const panWidth = baja ? 2 * BAJA_TUB_X : f.tracks ? 0.996 : 1.1
  // Sculpt the underbody floor with real recessed axle-bay suspension pockets (#2097):
  // - Central structural battery pack tray sits flush at z = 0.343..0.451 between the wheel wells.
  // - Front & rear axle bays recess upward to z = 0.425..0.475 so lower wishbones, rear H-arms,
  //   CV half-shafts, tie-rods, and steering actuators articulate through full bump/droop/lock
  //   with ZERO pan or skid-plate intersection while keeping the cabin/trunk completely sealed.
  const midRear = f.six ? -0.78 : -1.16
  const midFore = f.six ? 1.28 : 1.32
  kit.box(dark, [panWidth, midFore - midRear, 0.108], [0, (midFore + midRear) * 0.5, 0.397], 0, [0, 0, 0], 0)
  // Front & rear recessed axle-bay ceilings sealing the Gigacasting cradles cleanly overhead.
  const frontBayStart = midFore
  const frontBayEnd = 2.53
  kit.box(dark, [panWidth, frontBayEnd - frontBayStart, 0.056], [0, (frontBayStart + frontBayEnd) * 0.5, 0.453], 0, [0, 0, 0], 0)
  const rearBayStart = -2.59
  const rearBayEnd = midRear
  kit.box(dark, [panWidth, rearBayEnd - rearBayStart, 0.056], [0, (rearBayStart + rearBayEnd) * 0.5, 0.453], 0, [0, 0, 0], 0)
  // Inboard walls close the wheel tubs on the linkage seat line.
  for (const [a, b, h] of [
    // The tandem wheel tub sits below the aft end of the solar cassette.
    [-2.71, -0.892, f.six ? 1.108 : 1.218],
    [1.36, 2.65, 0.992],
  ]) {
    kit.box(dark, [f.six ? 1.09 : panWidth, b - a, h - 0.438], [0, (a + b) / 2, (h + 0.438) / 2], 0, [0, 0, 0], 0)
  }
}

function deck(kit: StockParts, f: Frame, near: boolean) {
  const scaleX = f.carry.elements[0]
  const half = (y: number) => coverHalf(y, scaleX)
  const slats: Pair[] = [[tail + 0.032, 0]]
  // A single folded surface, as on Standard. Separate vertical slat edges
  // alias to black stripes from the chase camera.
  if (near)
    for (let i = 0; i < 40; i++) {
      const y = tail + 0.057 + i * 0.048
      slats.push([y - 0.009, 0], [y, 0.00018], [y + 0.009, 0])
    }
  slats.push([back - 0.004, 0])
  kit.rings(
    near ? 'CyberTonneau' : satin,
    slats.map(([y, h]) => [
      [half(y), y, roof(y) + h - 0.009],
      [-half(y), y, roof(y) + h - 0.009],
      [-half(y), y, roof(y) - 0.022],
      [half(y), y, roof(y) - 0.022],
    ]),
    0
  )
  for (const s of [-1, 1]) {
    if (!near || !(f.six || f.tracks)) continue
    // Low tie-down channels outside the solar cassette. The arctic truck
    // has raised grab rails, the tandem has four recessed rack cleats.
    function rail(a: number, b: number, lift: number, w: number, h: number, role: string) {
      kit.rings(
        role,
        [a, b].map(y => {
          const x = half(y) + 0.013 / scaleX,
            z = roof(y) + lift
          return [
            [s * (x - w), y, z],
            [s * (x + w), y, z],
            [s * (x + w), y, z + h * 0.64],
            [s * (x + w * 0.7), y, z + h],
            [s * (x - w), y, z + h],
          ]
        }),
        0
      )
    }
    rail(tail + 0.081, back - 0.052, -0.006, 0.012 / scaleX, 0.014, dark)
    if (f.tracks) rail(tail + 0.135, back - 0.113, 0.051, 0.01, 0.032, satin)
    for (const y of [tail + 0.171, back - 0.149]) {
      rail(y - 0.034, y + 0.034, 0.002, 0.012 / scaleX, f.six ? 0.017 : 0.06, trim)
      if (f.six) rail(y - 0.047, y + 0.047, 0.018, 0.011 / scaleX, 0.01, satin)
    }
  }
}

/** Keep the well silhouettes and the folded roof far away. The panes and
 * the cover become opaque so the whole truck can share one draw. */
function distant(f: Frame) {
  const p = new StockParts()
  const railWidth = CANTRAIL_WIDTH / f.carry.elements[0]
  const outline: Pair[] = [
    [tail, belt(tail)],
    [2.56, belt(2.56)],
    [nose, roof(nose)],
    [nose - 0.02, 0.65],
    ...f.arch[0].slice().reverse(),
    ...f.arch[1].slice().reverse(),
    [tail + 0.042, 0.6],
  ]
  if (!f.six && !f.tracks) {
    const lower: Pair[] = [[tail + 0.012, 0.69], ...f.arch[1], ...f.arch[0]]
    const rows = lower.map(([y, z]) => {
      const h = Math.max(z, bajaRocker(y))
      const x = bajaPanelX(y, h)
      return [[-1, y, belt(y)], [-x, y, h], [x, y, h], [1, y, belt(y)]] as Point[]
    })
    rows.push([[-0.67, nose, roof(nose)], [-0.67, nose, 0.65], [0.67, nose, 0.65], [0.67, nose, roof(nose)]])
    p.rings(steel, rows, 0)
    for (const s of [-1, 1]) {
      bajaArch(p, f.arch[0], s, true, 2)
      bajaArch(p, f.arch[1], s, false, 2)
    }
    p.rings(trim, [f.arch[1].at(-1)![0], f.arch[0][0][0]].map(y => [
      [-BAJA_ROCKER_X, y, bajaRocker(y)], [-1.11, y, 0.392],
      [1.11, y, 0.392], [BAJA_ROCKER_X, y, bajaRocker(y)],
    ]), 0)
  } else {
    sheet(
      p,
      steel,
      outline.map(([y, z]) => [-0.99, y, z]),
      [1.98, 0, 0]
    )
  }
  for (const s of [-1, 1]) {
    sheet(
      p,
      steel,
      [tail, peak, cowl, 2.56].map(y => [s * outer(y), y, roof(y)]),
      [-s * railWidth, 0, 0]
    )
    sheet(
      p,
      satin,
      [
        [back, 1.354],
        [back, 1.553],
        [peak, 1.732],
        [1.986, 1.21],
      ].map(([y, z]) => [s * (sideGlassX(y, z) + 0.004), y, z]),
      [-s * 0.012, 0, 0]
    )
  }
  for (const [a, b] of [
    [tail, peak],
    [peak, cowl],
    [cowl, 2.56],
  ]) {
    sheet(
      p,
      a === cowl ? steel : satin,
      [
        [1, a],
        [-1, a],
        [-1, b],
        [1, b],
      ].map(([s, y]) => [s * (outer(y) - railWidth), y, roof(y) - 0.002]),
      [0, 0, -0.018]
    )
  }
  p.box('CyberHeadLamp', [1.98, 0.03, 0.042], [0, nose - 0.013, roof(nose) - 0.025], 0, [0, 0, 0], 0)
  // Closed triangular lenses keep all three stop regions visible at distance.
  function lens(role: string, x: number, width: number, low: number, high: number) {
    p.rings(role, [x - width / 2, x + width / 2].map(u => [
      [u, tail - 0.003, low], [u, tail - 0.003, high], [u, tail + 0.019, (low + high) / 2],
    ]), 0)
  }
  lens('CyberRunningLamp', 0, 1.662, 1.304, 1.326)
  lens('CyberTailLamp', 0, 0.41, 1.268, 1.298)
  for (const s of [-1, 1]) lens('CyberTailLamp', s * 0.92, 0.14, 1.25, 1.335)
  p.box(trim, [1.91, 0.153, 0.196], [0, nose - 0.088, 0.558], 0, [0, 0, 0], 0)
  if (f.tracks || f.six) {
    p.box(trim, [1.98, 0.232, 0.213], [0, tail + 0.121, 0.559], 0, [0, 0, 0], 0)
  } else {
    p.rings(trim, [-f.lip, -1, 1, f.lip].map(x => {
      const tuck = Math.abs(x) > 1 ? 0.218 : 0.01
      return [
        [x, tail + tuck, 0.7], [x, tail + tuck, 0.502], [x, tail + tuck + 0.103, 0.394],
        [x, f.arch[1][0][0] - 0.012, 0.4], [x, f.arch[1][0][0] - 0.012, 0.697],
      ]
    }), 0)
  }
  return part('LOD2', p)
}

export function buildCyberVariantHull(config: number, needShared: boolean) {
  const f = frame(config)
  const panels = new StockParts(true),
    kit = new StockParts(true)
  const glass = new StockParts(),
    front = new StockParts(),
    rear = new StockParts()
  const mid = new StockParts()
  greenhouse(panels, kit, glass, true, joints, f.carry.elements[0])
  fascia(panels, kit, front, rear, true, f.tracks, f.six)
  wings(panels, kit, f, true)
  deck(kit, f, true)
  fitCyberCabin(config, kit)
  greenhouse(mid, mid, mid, false, joints, f.carry.elements[0])
  fascia(mid, mid, mid, mid, false, f.tracks, f.six)
  wings(mid, mid, f, false)
  deck(mid, f, false)

  const skin = part('LOD0_Steel', panels),
    armour = part('LOD0_Cladding', kit)
  shadeReturns(skin)
  shadeReturns(armour)
  const body = new T.Group()
  body.name = f.six ? 'cyber-leviathan' : f.tracks ? 'cyber-tracks' : 'cyber-baja'
  for (const node of [skin, armour, part('LOD1', mid), distant(f)]) {
    node.applyMatrix4(f.carry)
    body.add(node)
  }
  const shared = needShared ? [part('Shared_Window', glass), part('Shared_FrontLight', front), part('Shared_RearLight', rear)] : []
  return { body, shared }
}
