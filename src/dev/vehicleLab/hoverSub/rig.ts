/**
 * Five organic hovercraft that become submarines (issue #373). Vehicle lab only: nothing under
 * src/vehicles is edited or drawn here.
 *
 * The owner's direction, 6 December 2026, after the first study (#295): the Cuttlefish's large
 * glowing side fins are the theme; the hull is Nautilus-style organics, for contrast with the
 * hard metallic vehicles; the rear takes Torpedo's sweeping spoiler and its two-stage tail fin,
 * with a permanent fin in hover that grows a second section as a submarine; Manta is dropped.
 * And nothing may pass through a surface that looks solid: the hull itself is reshaped.
 *
 * So each variation here is its own hull (hull.ts), not fittings added to the shipped one:
 *
 *  - The mantle fins live in a real channel pressed into each flank. Fairing petals cut from
 *    the same skin close it flush for hover and swing clear on their own hinges.
 *  - The tail fin is a sleeve with a second stage nested inside it. The stage's lit tip caps
 *    the sleeve in hover and rises along the fin's own rake as a submarine.
 *  - The spoiler's halves pivot inside a bullet fairing on the fin, so their roots stay
 *    buried at every sweep.
 *  - Carapace shells, nozzle petals, boom carriages and telescoping drive rings each move in
 *    the open, on a hinge, a rail or a nest that is there to be seen in both states.
 *
 * `clearance()` measures how far any moving panel reaches into the hull, and the test holds it
 * near zero through every morph.
 *
 * Left-hand parts are the right-hand ones under a mirrored group, so each pair is posed once.
 */
import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { loft, surfRings } from '../../../vehicles/jetgen/shapes'
import { hoverSubEffects, type HoverSubEffects } from './effects'
import { Hull, type HullSpec } from './hull'
import { hoverSubMaterials, type GlowHandle, type HoverSubMaterials } from './materials'
import { clamp01, duct, foil, lerp, pod, rotor, Sheet, stage, sweep } from './parts'

const DEG = Math.PI / 180
const V = THREE.Vector3
const TURQUOISE = 0x2ee6c8, VIOLET = 0x9a5cff, AQUA = 0x35dcff, ROSE = 0xff6fb5, GOLD = 0xffc86a, MINT = 0x6dffb0

export interface SubScheme {
  id: string
  short: string
  name: string
  tagline: string
  /** What moves. */
  caption: string
  /** How it would swim. */
  physics: string
  paint: number
  accent: number
  /** The shell's marking: its colour and how strongly it shows, 0 to 1. */
  stripe: [number, number]
  /** The mantle fins' light, nose to tail. */
  glow: [number, number]
  hull: HullSpec
  canopy: { z0: number; z1: number; width: number; height: number }
  /** Fairing petals over the fin channel: which edge they hinge on, or none where the channel stays open. */
  doors: { mode: 'up' | 'down' | 'split' | 'none'; count: number }
  /** The mantle fin: its width, the share of it out in hover (as a maglev skirt), and its droop then, degrees. */
  fin: { width: number; hover: number; droop: number }
  /** Maglev pads on the belly: [x, z, half width, half length]; x = 0 is one pad on the keel. */
  pads: [number, number, number, number][]
  /** The tail fin and the spoiler on it. Lengths in metres, `rake` in metres aft per metre up. */
  tail: { z: number; rake: number; chord: number; taper: number; h1: number; h2: number; spoilerY: number; span: number; sweep: number; endplates: boolean }
  drive: 'pumpjet' | 'twin' | 'rings'
  /** Carapace shells over the back that part as it dives, between these stations. */
  shells?: { z0: number; z1: number }
  /** A lateral line and ribs of light along each flank. */
  lines?: boolean
}

const groove = (z0: number, z1: number, depth = .055): HullSpec['groove'] => ({ z0, z1, depth, inner: .1, outer: .19 })

export const SUB_SCHEMES: SubScheme[] = [
  {
    id: 'argonaut', short: '1 Argonaut', name: 'Argonaut', tagline: 'A chambered teardrop shell. Eyelid petals lift off the fin channel, and a pump-jet closes its nozzle.',
    caption: 'A teardrop shell with growth ribs. Eight fairing petals hinge up off the fin channel one after another, nose to tail, and the mantle fins slide out under them. The tail fin’s second stage rises out of its sleeve, the spoiler sweeps back inside its bullet fairing, and the pump-jet’s twelve nozzle petals close down for water.',
    physics: 'The all-rounder: swims on its fins at low speed and on the pump-jet at high speed, with the tall fin holding it straight.',
    paint: 0xe9e2d2, accent: 0x2ee6c8, stripe: [0x8a3f1c, .85], glow: [TURQUOISE, VIOLET],
    hull: { ribs: 'chambers', ribHeight: .018, groove: groove(-1.25, 1.2), rows: [[-1.92, .03, .03, .03, .30, 2.2], [-1.8, .24, .11, .09, .30, 2.2], [-1.45, .56, .22, .16, .30, 2.4], [-.85, .86, .31, .21, .31, 2.6], [-.15, .98, .36, .23, .32, 2.7], [.55, .9, .34, .22, .33, 2.6], [1.15, .64, .28, .2, .34, 2.4], [1.6, .36, .22, .19, .36, 2.2], [1.9, .24, .22, .22, .37, 2]] },
    canopy: { z0: -1.42, z1: -.1, width: .42, height: .3 },
    doors: { mode: 'up', count: 8 }, fin: { width: .58, hover: 0, droop: 0 },
    pads: [[.5, -.75, .16, .24], [.52, .55, .16, .24]],
    tail: { z: .55, rake: .55, chord: .8, taper: .7, h1: .42, h2: .8, spoilerY: .27, span: .86, sweep: 30, endplates: false },
    drive: 'pumpjet',
  },
  {
    id: 'sepia', short: '2 Sepia', name: 'Sepia', tagline: 'A broad pleated carapace that hovers on its own fins, with twin thrusters on booms.',
    caption: 'A wide, low carapace with pleats along its back. Its fin channel is always open: in hover the mantle fins stand half out and angled down as a glowing maglev skirt, then reach full width, level off and start to ripple. The spoiler’s tips rest on two end plates in hover; it sweeps back off them and the plates fold flat into stern planes. Two ring thrusters ride aft along their booms.',
    physics: 'The stable one: widest fins and a flat body, so it holds a depth and a heading hands-off and turns flat. Slowest to roll.',
    paint: 0x2b2136, accent: 0x38f5d0, stripe: [0xd9c8a6, .7], glow: [MINT, AQUA],
    hull: { ribs: 'pleats', ribHeight: .014, groove: groove(-1.2, 1.25, .05), rows: [[-1.8, .04, .03, .03, .28, 2.4], [-1.68, .4, .1, .08, .28, 2.6], [-1.3, .8, .19, .14, .28, 3], [-.6, 1.06, .26, .18, .29, 3.2], [.2, 1.12, .28, .19, .3, 3.2], [.9, .98, .26, .18, .3, 3], [1.45, .66, .2, .15, .31, 2.6], [1.78, .3, .12, .1, .32, 2.3], [1.88, .04, .03, .03, .32, 2.2]] },
    canopy: { z0: -1.3, z1: -.05, width: .46, height: .3 },
    doors: { mode: 'none', count: 0 }, fin: { width: .66, hover: .42, droop: 20 },
    pads: [[0, -.7, .2, .34], [0, .55, .2, .34]],
    tail: { z: .6, rake: .5, chord: .74, taper: .66, h1: .4, h2: .72, spoilerY: .3, span: .8, sweep: 34, endplates: true },
    drive: 'twin',
  },
  {
    id: 'ammonite', short: '3 Ammonite', name: 'Ammonite', tagline: 'A tall coiled dome. Strake petals drop under the fins, and drive rings telescope from the tail.',
    caption: 'A short, tall shell with a whorl coiled on each flank. Six fairing petals hinge down off the fin channel and stay out as strakes under the fins. The tail fin’s second stage rises, the spoiler sweeps, and three drive rings telescope out of the tail nozzle, each nested in the one before.',
    physics: 'The agile one: short and deep, so it pivots quickly and can hold still on its fins. The ring drive gives a smooth surge with little wake.',
    paint: 0xd9b48a, accent: 0xffc86a, stripe: [0x5a2414, .8], glow: [GOLD, ROSE],
    hull: { ribs: 'spiral', ribHeight: .02, groove: groove(-1.05, 1.1), rows: [[-1.7, .03, .03, .03, .3, 2.2], [-1.58, .26, .12, .09, .3, 2.3], [-1.2, .62, .26, .17, .31, 2.5], [-.6, .88, .4, .22, .33, 2.6], [.1, .94, .48, .24, .35, 2.6], [.75, .82, .42, .23, .35, 2.5], [1.25, .56, .3, .21, .36, 2.3], [1.62, .3, .23, .21, .37, 2.1], [1.8, .23, .22, .22, .37, 2]] },
    canopy: { z0: -1.3, z1: -.2, width: .38, height: .24 },
    doors: { mode: 'down', count: 6 }, fin: { width: .5, hover: 0, droop: 0 },
    pads: [[.46, -.6, .15, .22], [.46, .5, .15, .22]],
    tail: { z: .62, rake: .45, chord: .7, taper: .6, h1: .36, h2: .7, spoilerY: .24, span: .7, sweep: 26, endplates: false },
    drive: 'rings',
  },
  {
    id: 'spirula', short: '4 Spirula', name: 'Spirula', tagline: 'A sleek smooth fuselage lit by a lateral line. Its petals part like lips, top and bottom.',
    caption: 'A long, slender, smooth body. Each of its fin channel’s nine fairings is a pair of lips that part up and down, and a lateral line with short ribs of light draws itself along the flank above them. The tallest tail fin of the five rises in its sleeve, a small spoiler sweeps hard back, and the pump-jet’s nozzle petals close down.',
    physics: 'The fast one: least drag and the most fin area aft, for long straight runs and wide carving turns. It keeps its speed through a dive from a jump.',
    paint: 0xd4e8ec, accent: 0x9a5cff, stripe: [0x3a4f9a, .7], glow: [AQUA, VIOLET],
    hull: { ribs: 'smooth', ribHeight: 0, groove: groove(-1.5, 1.45, .05), rows: [[-2.15, .02, .02, .02, .3, 2], [-2, .16, .09, .07, .3, 2.1], [-1.5, .46, .2, .15, .3, 2.3], [-.8, .7, .28, .19, .31, 2.4], [0, .78, .31, .21, .32, 2.4], [.8, .68, .28, .2, .33, 2.3], [1.5, .44, .22, .18, .34, 2.2], [1.95, .24, .19, .18, .36, 2], [2.15, .19, .19, .19, .36, 2]] },
    canopy: { z0: -1.62, z1: -.25, width: .36, height: .27 },
    doors: { mode: 'split', count: 9 }, fin: { width: .52, hover: 0, droop: 0 },
    pads: [[.4, -.9, .13, .26], [.42, .1, .13, .26], [.34, 1.05, .11, .22]],
    tail: { z: .75, rake: .7, chord: .86, taper: .62, h1: .44, h2: .9, spoilerY: .26, span: .62, sweep: 40, endplates: false },
    drive: 'pumpjet', lines: true,
  },
  {
    id: 'abalone', short: '5 Abalone', name: 'Abalone', tagline: 'A smooth shell whose back parts in two carapace halves over a lit lining.',
    caption: 'A smooth shell with a two-part carapace over its back. As it dives the halves lift and swing apart about their fore corners, showing a lit lining beneath, and the tail fin’s second stage rises between them. Seven petals hinge up off the fin channel, the spoiler sweeps back off its end plates, which fold into stern planes, and the pump-jet closes its nozzle.',
    physics: 'The showy one: the parted carapace works as dive brakes and trim, so it stops and settles fast. Middling speed.',
    paint: 0x143a40, accent: 0xff7ad9, stripe: [0x061a1e, .7], glow: [ROSE, TURQUOISE],
    hull: { ribs: 'smooth', ribHeight: 0, groove: groove(-1.2, 1.02), rows: [[-1.85, .03, .03, .03, .3, 2.3], [-1.72, .3, .11, .09, .3, 2.4], [-1.3, .68, .23, .16, .3, 2.7], [-.6, .96, .31, .21, .31, 2.9], [.2, 1.02, .34, .22, .32, 2.9], [.9, .88, .31, .21, .33, 2.7], [1.4, .58, .25, .19, .34, 2.4], [1.72, .32, .21, .2, .36, 2.1], [1.9, .24, .22, .22, .36, 2]] },
    canopy: { z0: -1.36, z1: -.12, width: .42, height: .28 },
    doors: { mode: 'up', count: 7 }, fin: { width: .56, hover: 0, droop: 0 },
    pads: [[.52, -.7, .16, .24], [.52, .5, .16, .24]],
    tail: { z: .62, rake: .5, chord: .76, taper: .66, h1: .4, h2: .76, spoilerY: .29, span: .7, sweep: 32, endplates: true },
    drive: 'pumpjet', shells: { z0: -.02, z1: 1.36 },
  },
]

type Meshes = [THREE.BufferGeometry, THREE.Material][]
type Triple = [number, number, number]
interface Petal { group: THREE.Group; rest: THREE.Quaternion; sign: number; order: number; reach: number }

/** One variation: its own hull and everything that moves on it. */
class Variant {
  readonly root = new THREE.Group()
  readonly hull: Hull
  readonly glass: THREE.Object3D
  /** Where the two dive lamps sit and aim. */
  readonly lamp: { at: THREE.Vector3; aim: THREE.Vector3 }
  /** Half size of the hull's footprint. */
  readonly foot: THREE.Vector2
  /** Where the driver's eye is, for the lab's cockpit view. */
  readonly eye: THREE.Vector3
  private readonly mirror = new THREE.Group()
  /** Parts that swing or slide in the open, which must never reach into the hull. */
  private readonly clear: THREE.Object3D[] = []
  private readonly groups: THREE.Group[] = []
  private readonly glows: GlowHandle[] = []
  private readonly spinners: { object: THREE.Object3D; rate: number }[] = []
  private readonly petals: Petal[] = []
  private readonly fins: Sheet[] = []
  private readonly finGroups: THREE.Group[] = []
  private readonly skin: ReturnType<HoverSubMaterials['membrane']>
  private readonly lining: GlowHandle
  private readonly pad: GlowHandle
  private readonly columns: { mesh: THREE.Mesh; y: number }[] = []
  private readonly upper: THREE.Group
  private readonly upperTravel: THREE.Vector3
  private readonly upperHome: THREE.Vector3
  private readonly edge: GlowHandle
  private readonly tips: GlowHandle
  private readonly wings: THREE.Group[]
  private plates: THREE.Group[] = []
  private readonly shells: THREE.Group[] = []
  private readonly shellGlow?: GlowHandle
  private readonly lines: GlowHandle[] = []
  private readonly driveLight: GlowHandle
  private readonly nozzlePetals: THREE.Object3D[] = []
  private carriages: THREE.Group[] = []
  private rods: THREE.Group[] = []
  private readonly rings: THREE.Group[] = []
  private readonly jets: THREE.Group[] = []
  private readonly beams: ReturnType<HoverSubMaterials['beam']>
  private readonly lens: GlowHandle
  private readonly cushion: THREE.Mesh
  private readonly dust: THREE.Mesh
  private readonly white = new THREE.Color(0xe8f4ff)
  private readonly tint = new THREE.Color()
  private readonly turn = new THREE.Quaternion()
  private readonly zAxis = new V(0, 0, 1)

  constructor(readonly spec: SubScheme, private readonly m: HoverSubMaterials, private readonly fx: HoverSubEffects, index: number) {
    const hull = this.hull = new Hull(spec.hull), g = spec.hull.groove
    this.root.name = spec.name
    this.mirror.scale.x = -1
    this.root.add(this.mirror)
    this.foot = new THREE.Vector2(Math.max(...spec.hull.rows.map(r => r[1])), (hull.z1 - hull.z0) / 2)

    // The shell, and the dark lining of the fin channel with its own low light.
    this.lining = this.glow(spec.glow[0], { to: spec.glow[1], strength: .9, seed: index })
    this.fixed('hull', [[hull.geometry(), m.shell], [hull.liner(), this.lining.material]])
    const leftLiner = new THREE.Mesh(hull.liner(), this.lining.material)
    this.mirror.add(leftLiner)

    // The canopy: a glass blister seated in the hull's crown, over a dark tub.
    const c = spec.canopy
    const blister = (grow: number, sink: number) => loft(Array.from({ length: 25 }, (_, j) => {
      const s = j / 24, z = lerp(c.z0, c.z1, s), env = Math.max(.02, Math.sin(Math.PI * s))
      const cw = c.width * env ** .5 * grow, crown = hull.heightAt(0, z) + c.height * env ** .62 * grow, foot = hull.heightAt(cw, z) - sink
      return Array.from({ length: 28 }, (_, i) => {
        const a = i / 28 * Math.PI * 2, co = Math.cos(a), si = Math.sin(a), p = .78
        return new V(cw * Math.sign(co) * Math.abs(co) ** p, si >= 0 ? foot + (crown - foot) * si ** p : foot - .03 * -si, z)
      })
    }))
    this.glass = this.fixed('canopy', [[blister(1, .02), m.canopy]])
    this.fixed('tub', [[blister(.86, 0), m.trim]], [0, -.05, 0])
    const seat = lerp(c.z0, c.z1, .45)
    this.eye = new V(0, hull.heightAt(0, seat) + c.height * .5, seat)

    // Headlamps in the nose cheeks, each with its beam.
    this.lens = this.glow(0xe8f4ff, { strength: 2.2 })
    this.beams = m.beam(0xdff2ff)
    const hz = hull.z0 + .42, cheek = hull.point(hz, 30 * DEG, -.012, true)
    const lamp = pod([[-.1, .008, .006, .006, 0, 2], [-.05, .075, .034, .034, 0, 2.3], [.05, .065, .03, .03, 0, 2.3], [.11, .008, .006, .006, 0, 2]], 6, 18)
    const cone = new THREE.CylinderGeometry(.6, .04, 5, 28, 1, true).translate(0, 2.5, 0).rotateX(-(Math.PI / 2 + .12))
    for (const side of this.pair('headlamp', [[lamp, this.lens.material]], [cheek.x, cheek.y, cheek.z])) {
      const beam = new THREE.Mesh(cone, this.beams.material)
      beam.position.set(0, 0, -.08); beam.name = 'Headlight beam'; beam.frustumCulled = false
      side.add(beam)
    }
    this.lamp = { at: new V(cheek.x, cheek.y + .05, cheek.z - .1), aim: new V(cheek.x * 1.2, cheek.y - .9, cheek.z - 6) }

    // Fairing petals over the fin channel, each on its own hinge along the channel's lip.
    const d = spec.doors
    if (d.mode !== 'none') {
      const zA = g.z0 + .02, step = (g.z1 - g.z0 - .04) / d.count
      for (let k = 0; k < d.count; k++) {
        const a = zA + step * k + .004, b = zA + step * (k + 1) - .004
        const halves: ['top' | 'bottom', number, number][] = d.mode === 'up' ? [['top', -g.outer, g.outer]] : d.mode === 'down' ? [['bottom', -g.outer, g.outer]] : [['top', .003, g.outer], ['bottom', -g.outer, -.003]]
        for (const [hinge, a0, a1] of halves) {
          const panel = hull.panel(a, b, () => [a0, a1], { lift: -1, thick: .014, hinge })
          for (const parent of [this.root, this.mirror]) {
            const group = this.part(`petal-${k}-${hinge}`, [[panel.geometry, m.shell]], parent, true)
            group.position.setFromMatrixPosition(panel.frame); group.quaternion.setFromRotationMatrix(panel.frame)
            this.petals.push({ group, rest: group.quaternion.clone(), sign: panel.sign, order: d.count > 1 ? k / (d.count - 1) : 0, reach: d.mode === 'split' ? 80 : d.mode === 'up' ? 96 : 100 })
          }
        }
      }
    }

    // The mantle fins: one rippling sheet rooted on the floor of each channel.
    this.skin = m.membrane(spec.glow[0], spec.glow[1], index)
    for (const parent of [this.root, this.mirror]) {
      const sheet = new Sheet(64, 7), group = this.part('mantle-fin', [[sheet.geometry, this.skin.material]], parent, true)
      this.fins.push(sheet); this.finGroups.push(group)
    }

    // A lateral line above each channel, and short ribs of light that branch up from it.
    if (spec.lines) {
      const line = this.glow(spec.glow[0], { to: spec.glow[1], reveal: true, strength: 1.4, seed: index + 3 })
      const rib = this.glow(spec.glow[0], { to: spec.glow[1], reveal: true, strength: 1.3, seed: index + 4, pulse: .8 })
      const up = g.outer * 1.7, on = (z: number, a: number) => hull.point(z, a, .004, true)
      const path = Array.from({ length: 57 }, (_, i) => on(lerp(g.z0 - .2, g.z1 + .15, i / 56), up))
      const ribs = Array.from({ length: 13 }, (_, k) => {
        const z = lerp(g.z0, g.z1, k / 12), pts = Array.from({ length: 9 }, (_, i) => on(z + i * .012, lerp(up, up + .3, i / 8)))
        return sweep(pts, u => .01 * (1 - .6 * u), { caps: false, squash: .7, normals: pts.map((_, i) => hull.normal(z, lerp(up, up + .3, i / 8))) })
      })
      this.pair('lateral-line', [[sweep(path, u => .012 * (.3 + .7 * Math.sin(Math.PI * u) ** .5), { caps: false }), line.material], [mergeGeometries(ribs), rib.material]])
      for (const r of ribs) r.dispose()
      this.lines.push(line, rib)
    }

    // Maglev pads set in the belly, each with a field column down to the floor.
    this.pad = this.glow(spec.accent, { strength: 2.2, pulse: 1.6, seed: index + 1 })
    for (const [x, z, rx, rz] of spec.pads) {
      const y = hull.heightAt(x, z, true) + .006
      const lens = pod([[-rz, .01, .004, .004, 0, 2], [-rz * .62, rx * .85, .02, .028, 0, 2.3], [rz * .62, rx * .85, .02, .028, 0, 2.3], [rz, .01, .004, .004, 0, 2]], 6, 20)
      const rim = pod([[-rz * 1.12, .01, .004, .004, 0, 2], [-rz * .7, rx * 1.02, .014, .02, 0, 2.3], [rz * .7, rx * 1.02, .014, .02, 0, 2.3], [rz * 1.12, .01, .004, .004, 0, 2]], 6, 20)
      const groups = x ? this.pair('maglev-pad', [[lens, this.pad.material], [rim, m.titanium]], [x, y, z]) : [this.fixed('maglev-pad', [[lens, this.pad.material], [rim, m.titanium]], [0, y, z])]
      for (const group of groups) {
        const column = fx.column(Math.max(rx, rz) * .85)
        column.position.y = -.03
        group.add(column)
        this.columns.push({ mesh: column, y: y - .03 })
      }
    }

    // The tail fin: a sleeve that is always there, and a second stage nested inside it.
    const t = spec.tail, tk = .085, margin = .03, overlap = .08, show = .03
    const yb = Math.min(hull.heightAt(0, t.z), hull.heightAt(0, t.z + t.chord)) - .06
    const chord = (y: number) => t.chord - t.taper * y
    const sleeve = loft(surfRings([[0, yb, t.z, chord(0), tk], [0, yb + t.h1 / 2, t.z + t.rake * t.h1 / 2, chord(t.h1 / 2), tk], [0, yb + t.h1, t.z + t.rake * t.h1, chord(t.h1), tk]], 14, 22, false, false).rings)
    this.fixed('tail-fin-sleeve', [[sleeve, m.pearl]])
    const row = (y: number, thick: number, grow = 0) => [0, y, t.rake * y + margin - grow, chord(y) - 2 * margin + 2 * grow, thick]
    const y0 = t.h1 - (t.h2 - t.h1) - overlap + show, mid = (y0 + t.h2) / 2
    this.edge = this.glow(spec.accent, { strength: 1.7, seed: index + 2 })
    this.upper = this.part('tail-fin-stage', [
      [foil([row(y0, tk * .6), row(mid, tk * .6), row(t.h2, tk * .6)]), m.pearl],
      [foil([row(t.h2 - .11, tk * .66, .004), row(t.h2 + .003, tk * .66, .004)], 8), this.edge.material],
    ], this.root, false, [0, yb, t.z])
    // It slides along the fin's own rake, so it stays inside the sleeve all the way down.
    this.upperTravel = new V(0, -1, -t.rake).multiplyScalar(t.h2 - t.h1 - show)
    this.upperHome = this.upper.position.clone()

    // The spoiler: two halves that pivot inside a bullet fairing on the fin.
    const ys = yb + t.spoilerY, zs = t.z + t.rake * t.spoilerY + chord(t.spoilerY) * .5, cs = chord(t.spoilerY) * .62
    this.fixed('spoiler-bullet', [[pod([[-cs * .75, .01, .01, .01, 0, 2], [-cs * .4, .1, .075, .075, 0, 2.1], [cs * .25, .11, .08, .08, 0, 2.1], [cs * .8, .01, .01, .01, 0, 2]], 8, 22), m.pearl]], [0, ys, zs])
    const span = t.endplates ? Math.min(t.span, hull.at(zs)[0] * .82 - .04) : t.span, drop = -.03
    this.tips = this.glow(spec.accent, { accentBase: true, strength: .9 })
    const wing = (x: number) => [x, drop * (x / span) ** 2, -cs / 2 + .14 * cs * (x / span), cs * (1 - .5 * x / span), .1]
    this.wings = this.pair('spoiler', [
      [foil([wing(-.1), wing(span * .45), wing(span * .86)], 14, 18), m.pearl],
      [foil([wing(span * .84), wing(span)], 8, 18), this.tips.material],
    ], [.04, ys, zs], true)
    if (t.endplates) {
      // End plates the spoiler's tips rest on in hover; they fold out flat into stern planes.
      const xe = .04 + span, base = hull.heightAt(xe, zs) - .05, top = ys + drop - .012 - base, ce = cs * .62
      const plate = foil([[0, 0, -ce / 2, ce, .1], [0, top * .5, -ce / 2 + .02, ce * .9, .1], [0, top, -ce / 2 + .05, ce * .72, .1]], 12, 18)
      this.plates = this.pair('end-plate', [[plate, m.pearl]], [xe, base, zs])
    }

    // Carapace shells over the back, with a lit lining under them.
    if (spec.shells) {
      const s = spec.shells
      const edges = (u: number): [number, number] => [g.outer * 2.4 + (1 - Math.sin(Math.PI * u) ** .55) * .55, Math.PI / 2 - .09]
      const shell = hull.panel(s.z0, s.z1, edges, { lift: .008, thick: .028, hinge: 'corner', round: .5 })
      // Under each shell, gills of light set in the hull's own skin: hidden while the shell is shut.
      this.shellGlow = this.glow(spec.glow[0], { to: spec.glow[1], strength: 1.6, seed: index + 5, pulse: .9 })
      const gills = Array.from({ length: 11 }, (_, k) => {
        const u = (k + 1) / 12, z = lerp(s.z0, s.z1, u), [a0, a1] = edges(u), from = a0 + .1, to = a1 - .06
        const pts = Array.from({ length: 12 }, (_, i) => hull.point(z + .05 * (i / 11) ** 2, lerp(from, to, i / 11), .001, true))
        return sweep(pts, v => .012 * Math.sin(Math.PI * v) ** .5 + .002, { caps: false, squash: .35, normals: pts.map((_, i) => hull.normal(z, lerp(from, to, i / 11))) })
      })
      this.pair('shell-gills', [[mergeGeometries(gills), this.shellGlow.material]])
      for (const gill of gills) gill.dispose()
      for (const parent of [this.root, this.mirror]) {
        const group = this.part('carapace-shell', [[shell.geometry, m.shell]], parent, true)
        group.position.setFromMatrixPosition(shell.frame)
        group.userData.home = group.position.clone()
        this.shells.push(group)
      }
    }

    // The drive.
    this.driveLight = this.glow(spec.accent, { strength: 1.8, seed: index + 6, pulse: 2 })
    const [tw, , , ty] = hull.at(hull.z1), R = tw + .05, EXIT = .86
    if (spec.drive === 'twin') {
      // Two ring thrusters, each on a carriage that rides a boom out of the rear quarter.
      const za = hull.z1 - 1.05, at = hull.point(za, 38 * DEG, 0, true), n = hull.normal(za, 38 * DEG), off = .21, r = .17
      // A socket faired into the rear quarter, and the rod each carriage draws out of it.
      this.pair('boom-socket', [[pod([[-.3, .012, .012, .012, 0, 2], [-.1, .075, .075, .075, 0, 2.2], [.42, .07, .07, .07, 0, 2.2], [.52, .05, .05, .05, 0, 2]], 6, 16), m.pearl]], [at.x, at.y, za])
      this.rods = this.pair('boom-rod', [[pod([[-.95, .01, .01, .01, 0, 2], [-.9, .04, .04, .04, 0, 2], [.1, .04, .04, .04, 0, 2], [.16, .01, .01, .01, 0, 2]], 5, 14), m.titanium]], [at.x, at.y, za + .5])
      const strut = sweep([new V(0, 0, 0), new V(n.x * off, n.y * off, 0)], () => .028, { around: 10 })
      this.carriages = this.pair('thruster-carriage', [
        [duct(.068, .068, .22, .02).translate(0, 0, -.11), m.titanium], [strut, m.titanium],
        [duct(r, r, .36, .034).translate(n.x * off, n.y * off, -.18), m.pearl],
        [duct(r - .03, r - .03, .08, .012).translate(n.x * off, n.y * off, -.04), this.driveLight.material],
      ], [at.x, at.y, za + .5], true)
      const blades = rotor(r - .04, .05, 5, .62)
      for (const rod of this.rods) rod.userData.home = rod.position.clone()
      this.carriages.forEach((carriage, i) => {
        this.spinner(carriage, blades, 3.2, [n.x * off, n.y * off, 0])
        const jet = fx.jet(r - .03, index * 4 + i)
        jet.position.set(n.x * off, n.y * off, .18)
        carriage.add(jet); this.jets.push(jet)
        carriage.userData.home = carriage.position.clone()
      })
    } else {
      // One nozzle round the tail, with a rotor inside it.
      // A short shroud drawn in toward its exit, so the tail flows into it.
      this.fixed('nozzle', [[duct(R, R, .4, .032, 2, 40, EXIT).translate(0, 0, -.2), m.pearl], [duct(R * .93 - .03, R * .93 - .03, .08, .01, 2, 40).translate(0, 0, .04), this.driveLight.material]], [0, ty, hull.z1])
      this.spinner(this.groups[this.groups.length - 1], rotor(R * .9 - .04, .07, 7, .6), 2.6, [0, 0, .05])
      const jet = fx.jet(R * .8, index * 4)
      jet.position.set(0, ty, hull.z1 + .2)
      this.root.add(jet); this.jets.push(jet)
      if (spec.drive === 'pumpjet') {
        // Twelve nozzle petals hinged on the rim, which close down for water.
        const lap = R * EXIT * Math.PI / 12 * 1.08
        const plate = pod([[0, lap, .007, .007, 0, 2.3], [.09, lap * .9, .006, .006, 0, 2.3], [.18, lap * .6, .004, .004, 0, 2]], 5, 12)
        for (let k = 0; k < 12; k++) {
          const a = k / 12 * Math.PI * 2, arm = new THREE.Group(), leaf = new THREE.Mesh(plate, m.titanium)
          arm.position.set(Math.cos(a) * (R * EXIT - .012), ty + Math.sin(a) * (R * EXIT - .012), hull.z1 + .19)
          arm.rotation.z = a - Math.PI / 2
          leaf.castShadow = true
          arm.add(leaf); this.root.add(arm)
          this.nozzlePetals.push(leaf)
        }
      } else {
        // Three drive rings nested in the nozzle, which telescope out of it.
        for (let k = 0; k < 3; k++) {
          const r = R * EXIT - .04 - k * .04
          const ring = this.part(`drive-ring-${k}`, [[duct(r, r, .26, .028, 2, 36), m.titanium], [duct(r - .026, r - .026, .1, .01, 2, 36).translate(0, 0, .09), this.driveLight.material]], this.root, false, [0, ty, hull.z1])
          this.rings.push(ring)
        }
      }
    }

    // What the hover drive does to the floor.
    this.cushion = fx.cushion()
    this.cushion.scale.set(this.foot.x * 2.9, 1, this.foot.y * 2.5)
    this.dust = fx.dust(index)
    this.root.add(this.cushion, this.dust)
  }

  // ---------------------------------------------------------------------------------------
  // Building
  // ---------------------------------------------------------------------------------------

  private part(name: string, meshes: Meshes, parent: THREE.Object3D = this.root, clear = false, at?: Triple): THREE.Group {
    const group = new THREE.Group()
    group.name = name
    for (const [geometry, material] of meshes) {
      const mesh = new THREE.Mesh(geometry, material)
      mesh.castShadow = mesh.receiveShadow = !material.transparent && !(material as THREE.MeshStandardNodeMaterial).maskNode
      group.add(mesh)
    }
    if (at) group.position.set(...at)
    parent.add(group)
    this.groups.push(group)
    if (clear) this.clear.push(group)
    return group
  }

  private fixed(name: string, meshes: Meshes, at?: Triple): THREE.Group { return this.part(name, meshes, this.root, false, at) }

  /** The same part on both sides: the right-hand one, and again under the mirrored group. */
  private pair(name: string, meshes: Meshes, at?: Triple, clear = false): THREE.Group[] {
    return [this.part(`${name}-R`, meshes, this.root, clear, at), this.part(`${name}-L`, meshes, this.mirror, clear, at)]
  }

  private glow(...a: Parameters<HoverSubMaterials['glow']>): GlowHandle {
    const g = this.m.glow(...a)
    this.glows.push(g)
    return g
  }

  private spinner(parent: THREE.Object3D, geometry: THREE.BufferGeometry, rate: number, at: Triple): void {
    const mesh = new THREE.Mesh(geometry, this.m.chrome)
    mesh.position.set(...at); mesh.castShadow = true
    parent.add(mesh)
    this.spinners.push({ object: mesh, rate })
  }

  // ---------------------------------------------------------------------------------------
  // Posing
  // ---------------------------------------------------------------------------------------

  /** `f` runs from 0 (hover) to 1 (submarine); `height` is how far the craft rides over the floor. */
  pose(f: number, time: number, height: number, headlights: boolean): { air: number; wet: number } {
    const s = this.spec, m = this.m, hull = this.hull, g = s.hull.groove
    // The air drive spools down early; the water drive comes up late.
    const air = 1 - stage(f, .05, .4), wet = stage(f, .7, 1), sub = stage(f, .5, 1)

    // Canopy and headlamps take the fins' colour as it becomes a submarine.
    m.canopy.color.copy(m.accentColor).lerp(this.tint.set(s.glow[1]), sub * .7)
    m.canopy.opacity = lerp(.2, .3, sub)
    const lit = Math.max(headlights ? 1 : 0, wet)
    this.lens.color.copy(this.white).lerp(this.tint.set(s.glow[0]), sub * .5); this.lens.to.copy(this.lens.color)
    this.lens.level.value = .15 + .85 * lit
    this.beams.level.value = lit

    // Fairing petals swing clear one after another, nose to tail.
    for (const p of this.petals) {
      const open = stage(f, .06 + .2 * p.order, .3 + .2 * p.order)
      p.group.quaternion.copy(p.rest).multiply(this.turn.setFromAxisAngle(this.zAxis, p.sign * p.reach * DEG * open))
    }

    // The mantle fins slide out of the channel, level off and ripple.
    const out = s.fin.hover + (1 - s.fin.hover) * stage(f, .28, .72), swim = stage(f, .55, 1), droop = s.fin.droop * DEG * (1 - stage(f, .3, .7))
    const co = Math.cos(droop), si = Math.sin(droop)
    this.fins.forEach((sheet, side) => {
      this.finGroups[side].visible = out > 0
      if (out > 0) sheet.write((u, v, p) => {
        const z = lerp(g.z0 + .14, g.z1 - .14, u), width = s.fin.width * Math.sin(Math.PI * u) ** .55 * out
        // As a submarine it swims: a wave runs aft along it. In hover it only shivers on the field.
        const wave = swim * (Math.sin(z * 4.2 - time * 2.1 + side * 1.9) * .075 + Math.sin(z * 1.7 - time * .9 + side) * .04) + (1 - swim) * Math.sin(z * 9 - time * 6 + side) * .008
        hull.point(z, 0, .004, false, p)
        // Inside the channel the fin runs straight out; it only sags and waves once it is past the lips.
        const free = clamp01((width * v - g.depth) / .1)
        p.x += width * v * co; p.y += -width * v * si + free * (wave * v ** 1.4 - .035 * v * v * (1 - swim * .5))
      })
    })
    this.skin.level.value = out > 0 ? lerp(.55, 1, swim) : 0
    this.lining.level.value = .12 + .5 * stage(f, .2, .6)
    this.lines.forEach((line, i) => { const r = stage(f, .3 + i * .2, .7 + i * .2); line.reveal!.value = r; line.level.value = r })

    // Maglev pads and their field columns: the columns reach from each pad to the floor.
    this.pad.level.value = .1 + .9 * air
    for (const c of this.columns) c.mesh.scale.y = Math.max(.02, c.y + height)
    this.cushion.position.y = -height + .012
    this.cushion.visible = this.dust.visible = air > .01
    for (const c of this.columns) c.mesh.visible = air > .01

    // The tail fin's second stage rises along the fin's rake; the spoiler sweeps back.
    const rise = stage(f, .32, .72)
    this.upper.position.copy(this.upperHome).addScaledVector(this.upperTravel, 1 - rise)
    this.edge.level.value = .35 + .65 * sub
    const sweepBack = stage(f, .45, .85)
    for (const wing of this.wings) wing.rotation.y = -s.tail.sweep * DEG * sweepBack
    this.tips.level.value = .4 + .6 * sub
    // The end plates fold out flat once the spoiler's tips have left them.
    const fold = stage(f, .58, .92)
    for (const plate of this.plates) plate.rotation.z = -86 * DEG * fold

    // Carapace shells lift a little and swing apart about their fore corners.
    const part = stage(f, .15, .58)
    for (const shell of this.shells) {
      shell.position.copy(shell.userData.home as THREE.Vector3); shell.position.y += .03 * part
      shell.rotation.set(-4 * DEG * part, 13 * DEG * part, 7 * DEG * part, 'YXZ')
    }
    if (this.shellGlow) this.shellGlow.level.value = stage(f, .3, .7)

    // The drive: nozzle petals close, carriages ride aft, drive rings telescope.
    const drive = stage(f, .42, .85)
    for (const leaf of this.nozzlePetals) leaf.rotation.x = 17 * DEG * drive
    for (const carriage of [...this.carriages, ...this.rods]) carriage.position.z = (carriage.userData.home as THREE.Vector3).z + .5 * drive
    this.rings.forEach((ring, k) => { ring.position.z = hull.z1 + lerp(-.07 + k * .012, .18 + k * .2, stage(f, .4 + k * .1, .7 + k * .1)) })
    if (this.rings.length) this.jets[0].position.z = hull.z1 + .2 + .6 * drive
    this.driveLight.level.value = Math.max(air, wet) * .9 + .1
    return { air, wet }
  }

  spin(step: number): void { for (const s of this.spinners) s.object.rotation.z += step * s.rate }

  /**
   * How far the deepest point of any swinging or sliding part reaches into the hull, metres, and
   * which part it is. Zero or less means everything is clear.
   */
  clearance(): { depth: number; part: string } {
    this.root.updateMatrixWorld(true)
    const inverse = new THREE.Matrix4().copy(this.root.matrixWorld).invert(), local = new THREE.Matrix4(), p = new V()
    let depth = -Infinity, part = ''
    for (const group of this.clear) {
      if (!group.visible) continue
      group.traverse(o => {
        if (!(o instanceof THREE.Mesh) || (o.material as THREE.Material).blending === THREE.AdditiveBlending) return
        const position = o.geometry.getAttribute('position')
        local.multiplyMatrices(inverse, o.matrixWorld)
        for (let i = 0; i < position.count; i++) {
          const d = this.hull.depth(p.fromBufferAttribute(position, i).applyMatrix4(local))
          if (d > depth) { depth = d; part = group.name }
        }
      })
    }
    return { depth, part }
  }

  matrices(): number[] {
    this.root.updateMatrixWorld(true)
    const out: number[] = []
    this.root.traverse(o => { out.push(...o.matrixWorld.elements) })
    return out
  }
}

export class HoverSubRig {
  readonly object = new THREE.Group()
  readonly materials: HoverSubMaterials
  readonly effects: HoverSubEffects
  /** The two dive lamps, right and left. Their intensity goes to zero, never their presence: a light added or removed recompiles every lit material. */
  readonly lamps: THREE.SpotLight[] = []
  private readonly variants: (Variant | undefined)[] = SUB_SCHEMES.map(() => undefined)
  private current = -1
  private air = 1
  private wet = 0
  private headlights = false
  private height = .3

  constructor() {
    const first = SUB_SCHEMES[0]
    this.materials = hoverSubMaterials(first.paint, first.accent)
    this.effects = hoverSubEffects(this.materials)
    this.object.userData.vehicleColors = { body: this.materials.pearl.color, accent: this.materials.accent.color }
    for (let i = 0; i < 2; i++) {
      const lamp = new THREE.SpotLight(0xffffff, 0, 26, .5, .7, 1.3)
      lamp.name = 'Dive lamp'
      this.object.add(lamp, lamp.target)
      this.lamps.push(lamp)
    }
    this.pose(0, 0)
  }

  /** The variation on show, built the first time it is asked for. */
  private variant(scheme: number): Variant {
    const index = Math.min(SUB_SCHEMES.length - 1, Math.max(0, Math.round(scheme) || 0))
    const v = this.variants[index] ??= new Variant(SUB_SCHEMES[index], this.materials, this.effects, index)
    if (this.current !== index) {
      for (const other of this.variants) if (other) other.root.removeFromParent()
      this.object.add(v.root)
      this.current = index
      this.setColors(v.spec.paint, v.spec.accent)
      this.materials.stripeTint.set(v.spec.stripe[0]); this.materials.stripe.value = v.spec.stripe[1]
      this.effects.foot.copy(v.foot)
      this.lamps.forEach((lamp, i) => {
        const side = i ? -1 : 1
        lamp.position.set(side * v.lamp.at.x, v.lamp.at.y, v.lamp.at.z)
        lamp.target.position.set(side * v.lamp.aim.x, v.lamp.aim.y, v.lamp.aim.z)
        lamp.color.set(v.spec.glow[0]).lerp(new THREE.Color(0xffffff), .6)
      })
    }
    return v
  }

  /** The glass of the variation on show, for the lab's cockpit view to hide. */
  get glass(): THREE.Object3D { return this.variant(this.current).glass }
  /** The driver's eye in the variation on show. */
  get eye(): THREE.Vector3 { return this.variant(this.current).eye }

  /** Paints the craft, and gives the hover drive's light the accent. */
  setColors(body: THREE.ColorRepresentation, accent: THREE.ColorRepresentation): void {
    this.materials.setColors(body, accent)
    this.effects.accent.set(accent)
  }

  /** Back to the colours of the variation on show. */
  resetColors(): void { const s = SUB_SCHEMES[Math.max(0, this.current)]; this.setColors(s.paint, s.accent) }

  /** How far the craft rides over the floor, for the effects that live on it. */
  setHeight(height: number): void { this.height = height; this.effects.floor.value = -height }

  /**
   * Poses the craft: `scheme` indexes SUB_SCHEMES, `fold` runs from 0 (hover) to 1 (submarine)
   * and `time` is seconds, for everything that keeps moving. A pose depends on nothing but its
   * arguments, the height and the headlights.
   */
  pose(scheme: number, fold: number, time = 0): void {
    const v = this.variant(scheme), m = this.materials
    m.clock.value = time
    const { air, wet } = v.pose(clamp01(fold), time, this.height, this.headlights)
    this.air = air; this.wet = wet
    this.effects.air.value = air; this.effects.wet.value = wet
    m.lift.value = air; m.thrust.value = air
    for (const lamp of this.lamps) lamp.intensity = 150 * Math.max(wet, this.headlights ? .6 : 0)
  }

  /** Turns the rotors. `throttle` is 0 to 1; they idle in air and work in water. */
  spin(dt: number, throttle: number): void {
    this.effects.throttle.value = clamp01(throttle)
    this.variants[this.current]?.spin(dt * Math.PI * 2 * (.25 + .75 * clamp01(throttle)) * Math.max(this.wet, this.air * .6))
  }

  setLights(on: boolean, braking: boolean): void {
    this.headlights = on
    this.materials.tail.emissiveIntensity = braking ? 1.5 : on ? .6 : .08
  }

  clearance(): { depth: number; part: string } { return this.variants[this.current]!.clearance() }
  matrices(): number[] { return this.variants[this.current]!.matrices() }

  dispose(): void {
    const geometries = new Set<THREE.BufferGeometry>()
    for (const v of this.variants) v?.root.traverse(o => { if (o instanceof THREE.Mesh) geometries.add(o.geometry) })
    for (const g of geometries) g.dispose()
    for (const lamp of this.lamps) lamp.dispose()
    this.effects.dispose()
    this.materials.dispose()
  }
}
