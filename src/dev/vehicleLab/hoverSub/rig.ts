/**
 * Hover to submarine study, second pass (issue #373): Spirula's underwater accents on the game's
 * own hovercraft. Vehicle lab only: nothing under src/vehicles is edited here.
 *
 * The owner, 6 December 2026, on the first study's five hulls: "I love the way Spirula looks
 * underwater, but it looks terrible as a hovercraft above ground. You were supposed to start
 * with the body style we had from our current hovercraft and add these accents and structural
 * details to the underwater mode ... I did give you permission to modify the rear fin design
 * above water, for example, but not to completely resculpt the body down into a simple shape."
 *
 * So every variation here is the live hovercraft, drawn by the game's own body
 * (vehicles/hover/HoverBody.ts over the Lowwing design, with the wing sweep, retracting lift
 * blisters, chine light and Torpedo fittings it already carries for hover.subMode). At the
 * surface that body is all there is, but for the one thing the owner allowed: a variation may
 * stand a low fin root on the rear deck. As it dives, Spirula's parts come out of it:
 *
 *  - mantle and dive fins: lit membranes that slide out from under the chine's ledge, level off
 *    and ripple aft (one long fin, a fore and aft pair, three scallops, or pectorals with tail
 *    streamers);
 *  - a lateral line and ribs of light that draw themselves along the flank, and a brow of
 *    light round the canopy's foot;
 *  - the tail: the game's two-stage dorsal fin, a tall sail whose second stage rises out of a
 *    permanent root, or a canted pair;
 *  - the drive: the game's twin ring ducts, or one propulsor on a boom drawn out of the stern
 *    duct, which turns with the helm.
 *
 * The variations differ in those four and in nothing else. Their paint is the hovercraft's own.
 *
 * Left-hand parts are the right-hand ones under a mirrored group, so each pair is posed once.
 */
import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { HoverBody } from '../../../vehicles/hover/HoverBody'
import { hoverHull } from '../../../vehicles/hover/kit'
import { LOWWING, LOWWING_EYE } from '../../../vehicles/hover/lowwing'
import { hoverSubEffects, type HoverSubEffects } from './effects'
import { Hull } from './hull'
import { hoverSubMaterials, type GlowHandle, type HoverSubMaterials } from './materials'
import { clamp01, duct, foil, lerp, pod, rotor, Sheet, stage, sweep } from './parts'
import { LANTERN_HOVER_SPEC, LanternWings, type LanternStern } from './stern'
import { VenturiDress, venturiNacelleZ, type VenturiMechanics } from './venturi'

const DEG = Math.PI / 180
const V = THREE.Vector3
const TURQUOISE = 0x2ee6c8, VIOLET = 0x9a5cff, AQUA = 0x35dcff, ROSE = 0xff6fb5, GOLD = 0xffc86a, MINT = 0x6dffb0

/** A membrane fin on each flank. Stations in metres along the hull; `width` is its reach at full spread. */
export interface FinSpec {
  kind: 'mantle' | 'streamer'
  z0: number
  z1: number
  width: number
  /** How blunt its ends are: 1 a pointed leaf, .4 a long even skirt. */
  round: number
  /** Metres its free edge trails aft of its root. */
  rake: number
  /** How much of the swimming wave it carries, and where in the wave it starts. */
  wave: number
  phase: number
  /** When in the morph it comes out, 0 to 1. */
  from: number
}

export interface SubScheme {
  id: string
  short: string
  name: string
  tagline: string
  /** What moves. */
  caption: string
  /** How it would swim. */
  physics: string
  /** The hovercraft's own paint and accent: every variation wears them. */
  paint: number
  accent: number
  /** The fins' and lines' light, nose to tail. */
  glow: [number, number]
  fins: FinSpec[]
  /** Light on the hull: a lateral line, ribs branching from it, a brow round the canopy's foot. */
  lines: { lateral: boolean; ribs: boolean; brow: boolean }
  /** The tail: the game's two-stage fin, a tall sail, a canted pair, or the hinged Venturi assembly. */
  tail: 'torpedo' | 'sail' | 'vee' | 'venturi'
  /** The drive: the game's twin ring ducts, or one propulsor on a boom out of the stern duct. */
  drive: 'rings' | 'propulsor'
  /** The game's bow planes. */
  bowplanes: boolean
  /** Degrees the rear wing sweeps past the game's own 26. */
  sweep: number
  lantern?: LanternStern
  venturi?: VenturiMechanics
}

const mantle = (z0: number, z1: number, width: number, o: Partial<FinSpec> = {}): FinSpec => ({ kind: 'mantle', z0, z1, width, round: .55, rake: 0, wave: 1, phase: 0, from: .25, ...o })

const lantern: SubScheme = {
  id: 'lantern', short: '4 Lantern', name: 'Spirula Lantern', tagline: 'Broad pectoral fins, trailing tail streamers, a canted pair of fins, and a brow of light round the canopy.',
  caption: 'A broad pectoral fin opens under each shoulder, and a long lit streamer trails from each rear quarter. A brow of light draws itself round the canopy’s foot and a lateral line runs back from it. Above water it wears two low canted fin roots beside the cowl. A second stage rises out of each. The propulsor is drawn out of the stern duct.',
  physics: 'The agile one: it pitches and rolls on its pectorals, the canted fins give it bite in a bank, and the streamers damp the tail.',
  paint: LOWWING.paint, accent: LOWWING.accent, glow: [GOLD, ROSE],
  fins: [mantle(-1.5, -.1, .82, { round: .9, rake: .5, phase: 0, from: .2 }),
    { kind: 'streamer', z0: 1.5, z1: 2.85, width: .16, round: 1, rake: 0, wave: 1, phase: 1.3, from: .45 }],
  lines: { lateral: true, ribs: false, brow: true }, tail: 'vee', drive: 'propulsor', bowplanes: false, sweep: 6,
}

function lanternVariant(identity: Pick<SubScheme, 'id' | 'short' | 'name' | 'tagline' | 'caption' | 'physics'>,
  stern: LanternStern, forefin: FinSpec): SubScheme {
  return { ...lantern, ...identity, lantern: stern, fins: [forefin, lantern.fins[1]] }
}

const classicSchemes: SubScheme[] = [
  {
    id: 'mantle', short: '1 Mantle', name: 'Spirula Mantle', tagline: 'One long rippling fin down each flank, the game’s dorsal fin, and a single propulsor drawn out of the stern duct.',
    caption: 'The hovercraft as it is. As it dives, one long lit membrane slides out from under each chine and starts to ripple aft, a lateral line with short ribs of light draws itself along the flank, the rear wing sweeps back, the game’s two-stage dorsal fin rises through the cowl, and a propulsor on a boom is drawn out of the stern duct. Nothing is added above water.',
    physics: 'The all-rounder: swims on its fins at low speed and on the propulsor at high speed, and steers by turning the propulsor.',
    paint: LOWWING.paint, accent: LOWWING.accent, glow: [AQUA, VIOLET],
    fins: [mantle(-1.5, 1.42, .62)],
    lines: { lateral: true, ribs: true, brow: false }, tail: 'torpedo', drive: 'propulsor', bowplanes: false, sweep: 0,
  },
  {
    id: 'dive', short: '2 Dive', name: 'Spirula Dive', tagline: 'Swept dive fins forward and a mantle fin aft, with the game’s bow planes, dorsal fin and twin ring ducts.',
    caption: 'The closest to the hovercraft’s shipped submarine. A swept dive fin opens under each shoulder and a shorter mantle fin under each rear quarter, with a gap at the waist where the hull narrows. The lateral line joins them. The bow planes, the two-stage dorsal fin and the twin ring ducts are the game’s own. Nothing is added above water.',
    physics: 'The precise one: the fore fins and bow planes trim depth, the aft fins and ring ducts push. Turns flat and holds a depth hands-off.',
    paint: LOWWING.paint, accent: LOWWING.accent, glow: [TURQUOISE, AQUA],
    fins: [mantle(-1.62, -.3, .56, { round: .8, rake: .34, phase: 0, from: .2 }), mantle(.05, 1.48, .6, { round: .7, rake: .12, phase: 1.7, from: .34 })],
    lines: { lateral: true, ribs: false, brow: false }, tail: 'torpedo', drive: 'rings', bowplanes: true, sweep: 0,
  },
  {
    id: 'veil', short: '3 Veil', name: 'Spirula Veil', tagline: 'Three overlapping scallops of fin, ribs of light on the flank, and a tall sail that rises out of a permanent root.',
    caption: 'Three scalloped fins open one after another under each chine, nose to tail, and ripple out of step like a veil. Ribs of light branch up the flank with no line under them. The rear wing sweeps hard back. Above water it wears a low fin root on the rear deck (the one change to the hovercraft); as it dives a tall second stage with a lit tip rises out of it. The ring ducts are the game’s.',
    physics: 'The stable one: the most fin area and the tallest sail, so it holds a heading and carves wide turns. Slowest to roll.',
    paint: LOWWING.paint, accent: LOWWING.accent, glow: [MINT, ROSE],
    fins: [mantle(-1.58, -.42, .5, { round: .7, phase: 0, from: .18 }), mantle(-.72, .5, .58, { round: .7, phase: 2.1, from: .28 }), mantle(.22, 1.46, .52, { round: .7, phase: 4.2, from: .38 })],
    lines: { lateral: false, ribs: true, brow: false }, tail: 'sail', drive: 'rings', bowplanes: false, sweep: 12,
  },
  lantern,
  lanternVariant({
    id: 'lantern-shroud', short: '5 Shroud', name: 'Lantern Shroud',
    tagline: 'A short round shroud and a broad pair of swept stern planes.',
    caption: 'Smaller shoulder fins unfold first. A round propeller guard extends behind the stern, while broad swept planes and canted fins open behind the cabin.',
    physics: 'The circular guard leaves an even gap around the propeller. Broad stern planes give the design authority at low speed.',
  }, {
    drive: { width: .239, height: .239, length: .29, wall: .035, section: 2, exit: .98, rotorRadius: .177, travel: 1.37, shaft: 1.10, supports: 3 },
    plane: { extend: .23, sweep: .44, curve: 1.3, tip: .09, taper: .10 },
    fins: { height: .60, rake: .66, cant: 27 },
  }, mantle(-1.44, -.17, .66, { round: .95, rake: .40, wave: .9, from: .2 })),
  lanternVariant({
    id: 'lantern-venturi', short: '6 Venturi', name: 'Lantern Venturi',
    tagline: 'A long oval nozzle and narrow, deeply swept stern planes.',
    caption: 'Slender swept shoulder fins open under the chine. One propeller runs ahead of the tapered outlet, while the paired planes extend farther aft and turn down gently at their ends.',
    physics: 'The taper guides the wake aft. Narrow outer tips and the longer tail give the design less area side-on to the flow.',
  }, {
    drive: { width: .278, height: .211, length: .52, wall: .029, section: 2, exit: .88, rotorRadius: .153, travel: 1.41, shaft: 1.18, supports: 3 },
    plane: { extend: .41, sweep: .70, curve: 1.65, tip: -.005, taper: .22 },
    fins: { height: .68, rake: .82, cant: 20 },
  }, mantle(-1.42, -.23, .59, { round: 1.15, rake: .43, wave: .78, from: .2 })),
  lanternVariant({
    id: 'lantern-keel', short: '7 Keel', name: 'Lantern Keel',
    tagline: 'A rounded rectangular slot and extended tails with downturned tips.',
    caption: 'Compact rounded shoulder fins open beneath the canopy. A ribbed collar guides the single propeller out of the stern slot. The paired tail tips track outward and aft as they turn down.',
    physics: 'The wider slot supports a low-profile installation. The deeper outer tips add lateral area for a steadier heading.',
  }, {
    drive: { width: .305, height: .222, length: .40, wall: .034, section: 3.6, exit: .93, rotorRadius: .159, travel: 1.45, shaft: 1.22, supports: 4 },
    plane: { extend: .32, sweep: .54, curve: 1.18, tip: -.14, taper: .14 },
    fins: { height: .54, rake: .72, cant: 35 },
  }, mantle(-1.40, -.19, .63, { round: .82, rake: .33, wave: .82, from: .2 })),
]

const venturiReference = classicSchemes.find(scheme => scheme.id === 'lantern-venturi')!

function venturiVariant(
  identity: Pick<SubScheme, 'id' | 'short' | 'name' | 'tagline' | 'caption' | 'physics'>,
  mechanics: VenturiMechanics,
): SubScheme {
  return {
    ...venturiReference, ...identity, venturi: mechanics, lantern: undefined,
    fins: [venturiReference.fins[0]], lines: { lateral: false, ribs: false, brow: false },
    tail: 'venturi', drive: 'rings', sweep: 0,
  }
}

export const SUB_SCHEMES = [...classicSchemes,
  venturiVariant({
    id: 'venturi-wrap', short: 'Wrap', name: 'Venturi Wrap',
    tagline: 'Swept rear fenders with one illuminated edge.',
    caption: 'The Venturi 6 shoulder fins stay. Broad rear fenders wrap forward, then a thinner foil slides out between their shells. The original twin nacelles extend farther. Both stern planes pivot away from the fixed striped center.',
    physics: 'Broad front shoulders carry the sweep into the stern. The raised stabilizer extends from its visible root in the water.',
  }, {
    lighting: 'ribbon', fenderFlare: .075, slide: .28, nacelleTravel: .30, shroudTravel: 0, hingeRadius: .107,
    sweep: 16, tip: 13, tipTrim: 0, stabilizerTravel: .38, stabilizerChord: .88,
  }),
  venturiVariant({
    id: 'venturi-intake', short: 'Intake', name: 'Venturi Intake',
    tagline: 'Segmented fender lighting and longer intake travel.',
    caption: 'The twin intake bodies extend farther from the hull, with the existing shrouds sliding a little farther aft than the rotor carriage near the end of the stroke. Segmented inlays trace the outer fender edges, and rounded bearings carry the stern planes.',
    physics: 'The small final intake stroke exposes more of the original inlet. The same two main nacelles supply propulsion.',
  }, {
    lighting: 'segments', fenderFlare: .035, slide: .32, nacelleTravel: .35, shroudTravel: .020, hingeRadius: .139,
    sweep: 20, tip: 17, tipTrim: 0, stabilizerTravel: .42, stabilizerChord: .93,
  }),
  venturiVariant({
    id: 'venturi-trim', short: 'Trim', name: 'Venturi Trim',
    tagline: 'Twin fender inlays and downturned tips on separate hinges.',
    caption: 'A second fine inlay follows each broad fender. The fixed center houses the stern-plane pivots, the taller stabilizer slides up, and the downturned tips adjust on their hinge pins with steering in the water.',
    physics: 'The tips keep a downturned neutral angle and adjust on each side with the helm.',
  }, {
    lighting: 'twin', fenderFlare: .055, slide: .36, nacelleTravel: .28, shroudTravel: 0, hingeRadius: .123,
    sweep: 22, tip: 22, tipTrim: 7, stabilizerTravel: .46, stabilizerChord: 1.03,
  }),
]

type Meshes = [THREE.BufferGeometry, THREE.Material][]
type Triple = [number, number, number]

/** The hovercraft's hull as numbers, for placing parts on it. Never drawn: the game's body is what is seen. */
const HULL = new Hull({ rows: hoverHull(LOWWING), ribs: 'smooth', ribHeight: 0, groove: { z0: 0, z1: 0, depth: 0, inner: .1, outer: .19 } })
/** The chine's ledge at a station: its half width and height (lowwing.ts draws it 4 cm proud of the hull, 14 cm under its centre). */
const chine = (z: number): [number, number] => { const [w, , , yc] = HULL.at(z); return [w + .04, Math.max(.055, yc - .14)] }
/** The canopy's foot on the deck, as lowwing.ts places it, at the hull's own scale. */
const CANOPY = { z0: LOWWING.canopy.z0 * 1.25, z1: LOWWING.canopy.z1 * 1.25, width: LOWWING.canopy.width * 1.1 }
/** The game's own wing sweep under water (HoverBody.setSubPose), degrees. */
const GAME_SWEEP = 26
/** The rear deck between the canopy and the wing: its height (measured on the live body, .56 to .58 m) and where a fin may start. */
const FIN_SEAT = { y: .57, z: .45 }

/** One variation: the Spirula parts that dress the live body. */
class Dress {
  readonly root = new THREE.Group()
  /** Half size of the hull's footprint. */
  readonly foot = new THREE.Vector2(1.32, 2.02)
  private readonly mirror = new THREE.Group()
  private readonly groups: THREE.Group[] = []
  /** Parts that show above water: the fin roots the owner allowed, and nothing else. */
  readonly surfaceParts: THREE.Group[] = []
  private readonly glows: GlowHandle[] = []
  private readonly spinners: { object: THREE.Object3D; rate: number }[] = []
  private readonly fins: { spec: FinSpec; sheets: Sheet[]; groups: THREE.Group[] }[] = []
  private readonly skin: ReturnType<HoverSubMaterials['membrane']>
  private readonly lines: { light: GlowHandle; groups: THREE.Group[] }[] = []
  private readonly lanternFins: THREE.Group[] = []
  private readonly stages: { group: THREE.Group; home: THREE.Vector3; travel: THREE.Vector3 }[] = []
  private readonly edge?: GlowHandle
  private readonly propulsor?: THREE.Group
  private readonly venturi?: VenturiDress
  private readonly driveLight: GlowHandle
  private readonly jets: THREE.Group[] = []
  private readonly columns: { mesh: THREE.Mesh; y: number }[] = []
  private readonly cushion: THREE.Mesh
  private readonly dust: THREE.Mesh

  constructor(readonly spec: SubScheme, private readonly m: HoverSubMaterials, fx: HoverSubEffects, ports: readonly [number, number, number][], index: number, body: THREE.Object3D) {
    this.root.name = spec.name
    this.mirror.scale.x = -1
    this.root.add(this.mirror)

    // The fins: sheets rooted under the chine's ledge, rewritten as they slide out and swim.
    this.skin = m.membrane(spec.glow[0], spec.glow[1], index)
    for (const fin of spec.fins) {
      const sheets: Sheet[] = [], groups: THREE.Group[] = []
      for (const parent of [this.root, this.mirror]) {
        const sheet = fin.kind === 'streamer' ? new Sheet(40, 4) : new Sheet(56, 7)
        sheets.push(sheet); groups.push(this.part(`${fin.kind}-fin`, [[sheet.geometry, this.skin.material]], parent))
      }
      this.fins.push({ spec: fin, sheets, groups })
    }

    // Light on the hull: each is drawn progressively, nose to tail, as it dives.
    const on = (z: number, a: number) => HULL.point(z, a, .012, true)
    const up = 15 * DEG
    if (spec.lines.lateral) {
      const line = this.glow(spec.glow[0], { to: spec.glow[1], reveal: true, strength: 1.4, seed: index + 3 })
      const path = Array.from({ length: 61 }, (_, i) => on(lerp(-1.72, 1.6, i / 60), up))
      this.lines.push({ light: line, groups: this.pair('lateral-line', [[sweep(path, u => .013 * (.3 + .7 * Math.sin(Math.PI * u) ** .5), { caps: false }), line.material]]) })
    }
    if (spec.lines.ribs) {
      const rib = this.glow(spec.glow[0], { to: spec.glow[1], reveal: true, strength: 1.3, seed: index + 4, pulse: .8 })
      const ribs = Array.from({ length: 13 }, (_, k) => {
        const z = lerp(-1.45, 1.5, k / 12), pts = Array.from({ length: 9 }, (_, i) => on(z + i * .014, lerp(up, up + .34, i / 8)))
        return sweep(pts, u => .011 * (1 - .6 * u), { caps: false, squash: .7, normals: pts.map((_, i) => HULL.normal(z, lerp(up, up + .34, i / 8))) })
      })
      this.lines.push({ light: rib, groups: this.pair('light-ribs', [[mergeGeometries(ribs), rib.material]]) })
      for (const r of ribs) r.dispose()
    }
    if (spec.lines.brow) {
      // Round the canopy's foot on the deck, from one rear corner forward round the nose and back.
      const brow = this.glow(spec.glow[0], { to: spec.glow[1], reveal: true, strength: 1.5, seed: index + 5 })
      const path = Array.from({ length: 41 }, (_, i) => {
        const s = i / 40, z = lerp(CANOPY.z1 - .1, CANOPY.z0 - .09, s), env = Math.sin(Math.PI * clamp01((z - CANOPY.z0 + .09) / (CANOPY.z1 - CANOPY.z0 + .18))) ** .5
        const x = CANOPY.width * 1.16 * env + .02
        return new V(x, HULL.heightAt(x, z) + .014, z)
      })
      this.lines.push({ light: brow, groups: this.pair('canopy-brow', [[sweep(path, u => .012 * (.4 + .6 * Math.sin(Math.PI * u) ** .5), { caps: false }), brow.material]]) })
    }

    // The tail. A sail or a canted pair stands on a permanent root: the one change above water.
    if (spec.venturi) {
      const rig = this.venturi = new VenturiDress(this.root, body, HULL, m, spec.venturi, index)
      this.surfaceParts.push(...rig.surface)
    } else if (spec.tail !== 'torpedo') {
      this.edge = this.glow(spec.glow[1], { strength: 1.7, seed: index + 2 })
      const vee = spec.tail === 'vee'
      const t = vee ? { rake: spec.lantern?.fins.rake ?? .6, chord: .62, taper: .52, h1: .2, h2: spec.lantern?.fins.height ?? .56, thick: .075 } : { rake: .62, chord: .82, taper: .58, h1: .22, h2: .86, thick: .08 }
      const chord = (y: number) => t.chord - t.taper * y, margin = .03, show = .028
      const root = foil([[0, 0, 0, chord(0), t.thick], [0, t.h1 / 2, t.rake * t.h1 / 2, chord(t.h1 / 2), t.thick], [0, t.h1, t.rake * t.h1, chord(t.h1), t.thick]], 14, 22)
      const row = (y: number, thick: number, grow = 0) => [0, y, t.rake * y + margin - grow, chord(y) - 2 * margin + 2 * grow, thick]
      const y0 = t.h1 - (t.h2 - t.h1) - .08 + show, mid = (y0 + t.h2) / 2
      const upper: Meshes = [
        [foil([row(y0, t.thick * .6), row(mid, t.thick * .6), row(t.h2, t.thick * .6)]), m.paint],
        [foil([row(t.h2 - .035, t.thick * .66, .003), row(t.h2 + .003, t.thick * .66, .003)], 6), this.edge.material],
      ]
      const travel = new V(0, -1, -t.rake).multiplyScalar(t.h2 - t.h1 - show)
      // Each fin has its own frame, so a canted one rises along its own lean.
      const stand = (parent: THREE.Object3D, at: Triple, cant: number) => {
        const frame = new THREE.Group()
        frame.name = 'tail-fin'
        frame.position.set(...at); frame.rotation.z = -cant
        parent.add(frame)
        this.groups.push(frame)
        const base = this.part('tail-fin-root', [[root, m.paint]], frame)
        const stageGroup = this.part('tail-fin-stage', upper, frame)
        // (The second stage's lit tip caps the root while it is down.)
        if (spec.lantern) this.lanternFins.push(frame)
        else this.surfaceParts.push(base, stageGroup)
        this.stages.push({ group: stageGroup, home: stageGroup.position.clone(), travel })
      }
      // Seated two centimetres into the deck, so the root grows out of it.
      const y = FIN_SEAT.y - .02
      if (vee) for (const parent of [this.root, this.mirror]) stand(parent, [.34, y, FIN_SEAT.z + .25], (spec.lantern?.fins.cant ?? 26) * DEG)
      else stand(this.root, [0, y, FIN_SEAT.z], 0)
    }

    // The drive.
    this.driveLight = this.glow(spec.glow[0], { strength: 1.8, seed: index + 6, pulse: 2 })
    if (spec.lantern) {
      const k = spec.lantern.drive
      const throat = -k.length * .51
      const spider = [0, 1, 2, 3].slice(0, k.supports).map(i => {
        const a = (i + .35) * Math.PI * 2 / k.supports
        const reach = 1 / Math.hypot(Math.sin(a) / k.width, Math.cos(a) / k.height) - k.wall * .55
        return foil([[0, .039, throat + .026, .095, .20], [0, reach, throat + .064, .075, .18]], 5, 12).rotateZ(a)
      })
      const supports = mergeGeometries(spider)
      for (const g of spider) g.dispose()
      this.propulsor = this.part('tail-propulsor', [
        [pod([[-k.shaft, .013, .013, .013, 0, 2], [-k.shaft * .72, .052, .047, .047, 0, 2],
          [throat + .015, .058, .058, .058, 0, 2], [throat + .14, .014, .014, .014, 0, 2]], 7, 18), m.titanium],
        [duct(k.width, k.height, k.length, k.wall, k.section, 36, k.exit).translate(0, 0, -k.length * .65), m.paint],
        [duct(k.width - k.wall * .45, k.height - k.wall * .45, .034, .009, k.section, 36, k.exit)
          .translate(0, 0, k.length * .27), this.driveLight.material],
        [supports, m.titanium],
      ])
      this.spinner(this.propulsor, rotor(k.rotorRadius, .045, k.supports === 4 ? 6 : 5, .54), 3.2, [0, 0, throat])
      this.addPropulsorWash(fx, index, k.rotorRadius, k.length * .36)
    } else if (spec.drive === 'propulsor') {
      // One ring duct on a boom, drawn aft out of the stern duct. It turns with the helm.
      const r = .2
      this.propulsor = this.part('tail-propulsor', [
        [pod([[-1.1, .02, .02, .02, 0, 2], [-.8, .06, .06, .06, 0, 2], [-.05, .065, .065, .065, 0, 2], [.16, .012, .012, .012, 0, 2]], 6, 16), m.titanium],
        [duct(r, r, .36, .036).translate(0, 0, -.18), m.paint],
        [duct(r - .034, r - .034, .08, .012).translate(0, 0, -.04), this.driveLight.material],
        [mergeGeometries([0, 1, 2].map(i => foil([[0, .05, -.07, .14, .12], [0, r - .02, -.06, .12, .12]], 4, 10).rotateZ(i * Math.PI * 2 / 3 + .5))), m.titanium],
      ])
      this.spinner(this.propulsor, rotor(r - .04, .06, 5, .62), 3.2, [0, 0, -.1])
      this.spinner(this.propulsor, rotor(r - .04, .06, 5, -.62), -3.2, [0, 0, .08])
      this.addPropulsorWash(fx, index, r - .03, .2)
    } else {
      // The game's ring ducts carry no wash of their own in the lab: give each one.
      for (const parent of [this.root, this.mirror]) {
        const jet = fx.jet(.15, index * 4 + this.jets.length)
        jet.position.set(.84, .29, 2.2)
        jet.userData.effect = true
        parent.add(jet); this.jets.push(jet)
      }
    }

    // What the hover drive does to the floor: a cushion, dust, and a field column under each real lift port.
    this.cushion = fx.cushion()
    this.cushion.scale.set(this.foot.x * 2.9, 1, this.foot.y * 2.5)
    this.dust = fx.dust(index)
    this.cushion.userData.effect = this.dust.userData.effect = true
    this.root.add(this.cushion, this.dust)
    for (const [x, y, z] of ports) {
      const column = fx.column(.2)
      column.position.set(x, y - .01, z)
      column.userData.effect = true
      this.root.add(column)
      this.columns.push({ mesh: column, y: y - .01 })
    }
  }

  private addPropulsorWash(fx: HoverSubEffects, index: number, radius: number, exit: number): void {
    const jet = fx.jet(radius, index * 4)
    jet.position.set(0, 0, exit)
    jet.userData.effect = true
    this.propulsor!.add(jet)
    this.jets.push(jet)
  }

  private part(name: string, meshes: Meshes, parent: THREE.Object3D = this.root, at?: Triple): THREE.Group {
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
    return group
  }

  private pair(name: string, meshes: Meshes): THREE.Group[] {
    return [this.part(`${name}-R`, meshes, this.root), this.part(`${name}-L`, meshes, this.mirror)]
  }

  private glow(...a: Parameters<HoverSubMaterials['glow']>): GlowHandle {
    const g = this.m.glow(...a)
    this.glows.push(g)
    return g
  }

  private spinner(parent: THREE.Object3D, geometry: THREE.BufferGeometry, rate: number, at: Triple): void {
    const mesh = new THREE.Mesh(geometry, this.m.chrome)
    mesh.name = 'propulsor-rotor'
    mesh.position.set(...at); mesh.castShadow = true
    parent.add(mesh)
    this.spinners.push({ object: mesh, rate })
  }

  /** `f` runs from 0 (hover) to 1 (submarine); `height` is how far the craft rides over the floor; `helm` is -1 to 1. */
  pose(f: number, time: number, height: number, helm: number): { air: number; wet: number } {
    const s = this.spec
    // The air drive spools down early; the water drive comes up late.
    const air = 1 - stage(f, .05, .4), wet = stage(f, .7, 1), swim = stage(f, .55, 1)

    // The fins slide out from under the chine, level off and ripple aft.
    let widest = 0
    for (const fin of this.fins) {
      const c = fin.spec, out = stage(f, c.from, Math.min(1, c.from + .42))
      widest = Math.max(widest, out)
      fin.sheets.forEach((sheet, side) => {
        fin.groups[side].visible = out > 0
        if (!(out > 0)) return
        if (c.kind === 'streamer') {
          // A ribbon from the rear quarter: it pays out aft and then streams.
          const [w, y] = chine(c.z0), length = (c.z1 - c.z0) * out
          sheet.write((u, v, p) => {
            // It thins to a point, and floats level in the wash once the craft is swimming.
            const along = u * length, taper = (1 - u) ** .7
            const wave = swim * c.wave * u * (Math.sin(u * 6.4 - time * 2.4 + c.phase + side * 1.3) * .11 + Math.sin(u * 2.9 - time * 1.1 + side) * .06)
            p.set(w * .9 + (v - .5) * c.width * taper + wave * .5, y + .04 + wave + .1 * u * swim - .12 * u * u * (1 - swim), c.z0 - .08 + along)
          })
          return
        }
        sheet.write((u, v, p) => {
          const z = lerp(c.z0, c.z1, u), env = Math.sin(Math.PI * u) ** c.round, width = c.width * env * out
          const [w, y] = chine(z)
          // As a submarine it swims: a wave runs aft along it. Until then it only shivers.
          const wave = swim * c.wave * (Math.sin(z * 4.2 - time * 2.1 + c.phase + side * 1.9) * .075 + Math.sin(z * 1.7 - time * .9 + c.phase * .5 + side) * .04) + (1 - swim) * Math.sin(z * 9 - time * 6 + side) * .006
          // Its root is tucked under the chine's ledge; it only sags and waves once it is clear of it.
          const reach = (width + .09) * v, free = clamp01((reach - .11) / .12)
          p.set(w - .1 + reach, y - .018 + free * (wave * v ** 1.4 - .03 * v * v * (1 - swim * .5)), z + c.rake * env * v * out)
        })
      })
    }
    this.skin.level.value = widest > 0 ? lerp(.55, 1, swim) : 0
    this.lines.forEach((line, i) => {
      const r = stage(f, .28 + i * .16, .68 + i * .16)
      line.light.reveal!.value = r; line.light.level.value = r
      for (const group of line.groups) group.visible = r > 0
    })

    // The tail's second stage rises out of its root along the fin's own rake.
    const rise = stage(f, .32, .74)
    for (const st of this.stages) st.group.position.copy(st.home).addScaledVector(st.travel, 1 - rise)
    const emerge = stage(f, .13, .50)
    for (const fin of this.lanternFins) {
      fin.visible = emerge > 0
      fin.position.y = FIN_SEAT.y - .02 - .30 * (1 - emerge)
    }
    if (this.edge) this.edge.level.value = .3 + .7 * swim
    this.venturi?.pose(f, helm)

    // The propulsor is drawn out of the stern duct and turns with the helm once it is working.
    const drawn = stage(f, .38, .82)
    if (this.propulsor) {
      this.propulsor.visible = drawn > 0
      const drive = s.lantern?.drive
      this.propulsor.position.set(0, drive ? HULL.at(1.5)[3] + .1 : .4,
        1.5 + drawn * (drive?.travel ?? 1.16))
      this.propulsor.rotation.y = -helm * 18 * DEG * wet
    }
    this.driveLight.level.value = wet * .9 + .1
    for (const jet of this.jets) {
      jet.visible = wet > .01
      if (s.venturi) jet.position.z = venturiNacelleZ(f, s.venturi) + .20
    }

    // The hover drive's light on the floor.
    this.cushion.position.y = -height + .012
    this.cushion.visible = this.dust.visible = air > .01
    for (const c of this.columns) { c.mesh.visible = air > .01; c.mesh.scale.y = Math.max(.02, c.y + height) }
    return { air, wet }
  }

  spin(step: number): void { for (const s of this.spinners) s.object.rotation.z += step * s.rate }
}

export class HoverSubRig {
  readonly object = new THREE.Group()
  /** The live hovercraft: the game's own body at full detail, with the fittings it carries for hover.subMode. */
  readonly body = new HoverBody(LANTERN_HOVER_SPEC, 0, false, true)
  readonly materials: HoverSubMaterials
  readonly effects: HoverSubEffects
  /** The two dive lamps, right and left. Their intensity goes to zero, never their presence: a light added or removed recompiles every lit material. */
  readonly lamps: THREE.SpotLight[] = []
  /** The driver's eye: the hovercraft's own. */
  readonly eye = new V(...LOWWING_EYE)
  private readonly dresses: (Dress | undefined)[] = SUB_SCHEMES.map(() => undefined)
  private readonly wings: THREE.Object3D[] = []
  private readonly lanternWings = new LanternWings(this.body.object)
  private readonly torpedo: { fins: THREE.Object3D[]; rings: THREE.Object3D[]; planes: THREE.Object3D[] } = { fins: [], rings: [], planes: [] }
  private readonly rotors: { object: THREE.Object3D; z: number }[] = []
  private current = -1
  private air = 1
  private wet = 0
  private headlights = false
  private braking = false
  private height = .3
  private helm = 0
  private fold = -1

  constructor() {
    this.materials = hoverSubMaterials(LOWWING.paint, LOWWING.accent)
    this.effects = hoverSubEffects(this.materials)
    this.object.add(this.body.object)
    this.object.userData.vehicleColors = this.body.object.userData.vehicleColors
    this.body.object.traverse(o => {
      if (o.name === 'wing-R' || o.name === 'wing-L') this.wings.push(o)
      else if (o.name.startsWith('torpedo-fin')) this.torpedo.fins.push(o)
      else if (o.name === 'torpedo-thruster') {
        this.torpedo.rings.push(o)
        for (const rotor of o.children) {
          if (rotor.userData.torpedoRotor) this.rotors.push({ object: rotor, z: rotor.position.z })
        }
      }
      else if (o.name === 'torpedo-bowplane') this.torpedo.planes.push(o)
    })
    for (let i = 0; i < 2; i++) {
      const lamp = new THREE.SpotLight(0xffffff, 0, 26, .5, .7, 1.3)
      lamp.name = 'Dive lamp'
      const [x, y, z] = this.body.beams[i] ?? [i ? .6 : -.6, .22, -1.84]
      lamp.position.set(x, y + .04, z - .08); lamp.target.position.set(x * 1.2, y - .9, z - 6)
      this.object.add(lamp, lamp.target)
      this.lamps.push(lamp)
    }
    this.pose(0, 0)
  }

  /** The variation on show, built the first time it is asked for. */
  private dress(scheme: number): Dress {
    const index = Math.min(SUB_SCHEMES.length - 1, Math.max(0, Math.round(scheme) || 0))
    const d = this.dresses[index] ??= new Dress(SUB_SCHEMES[index], this.materials, this.effects, this.body.ports, index, this.body.object)
    if (this.current !== index) {
      for (const other of this.dresses) if (other) other.root.removeFromParent()
      this.object.add(d.root)
      this.current = index
      this.effects.foot.copy(d.foot)
      for (const lamp of this.lamps) lamp.color.set(d.spec.glow[0]).lerp(new THREE.Color(0xffffff), .6)
      // The body remembers its last pose: make it pose again for this variation's fittings.
      this.fold = -1
    }
    return d
  }

  /** The canopy's glass, for the lab's cockpit view to hide. */
  get glass(): THREE.Object3D { return this.body.object.getObjectByName('round3-glass') ?? this.body.object }

  /** Paints the craft, and gives the hover drive's light the accent. */
  setColors(body: THREE.ColorRepresentation, accent: THREE.ColorRepresentation): void {
    this.body.setColors(body, accent)
    this.materials.setColors(body, accent)
    this.effects.accent.set(accent)
  }

  /** Back to the hovercraft's own colours. */
  resetColors(): void { this.setColors(LOWWING.paint, LOWWING.accent) }

  /** How far the craft rides over the floor, for the effects that live on it. */
  setHeight(height: number): void { this.height = height; this.effects.floor.value = -height }

  /** The helm, -1 to 1: an articulated drive turns with it. */
  setHelm(helm: number): void { this.helm = Math.min(1, Math.max(-1, helm || 0)) }

  /**
   * Poses the craft: `scheme` indexes SUB_SCHEMES, `fold` runs from 0 (hover) to 1 (submarine)
   * and `time` is seconds, for everything that keeps moving. A pose depends on nothing but its
   * arguments, the height, the helm and the lights.
   */
  pose(scheme: number, fold: number, time = 0): void {
    const d = this.dress(scheme), f = clamp01(fold), s = d.spec
    this.materials.clock.value = time
    if (f !== this.fold) {
      // The game's own morph: wing sweep, lift blisters, chine and canopy light, Torpedo fittings.
      // (Asked twice when a variation changes at the same fold, so the body does not skip it.)
      if (this.fold < 0) this.body.setSubPose(f > 0 ? 0 : 1e-6, 0)
      this.body.setSubPose(f, 0)
      this.fold = f
      // A variation leaves out the game fittings it replaces. Each is hidden, never removed.
      if (s.tail !== 'torpedo') for (const o of this.torpedo.fins) o.visible = false
      if (s.drive !== 'rings') for (const o of this.torpedo.rings) o.visible = false
      if (!s.bowplanes) for (const o of this.torpedo.planes) o.visible = false
      // The rear wing may sweep further than the game's own angle.
      const sweepBack = stage(f, .3, .75) * (GAME_SWEEP + s.sweep) * DEG
      for (const wing of this.wings) {
        wing.visible = !s.venturi
        wing.rotation.y = s.lantern ? 0 : wing.name === 'wing-R' ? -sweepBack : sweepBack
      }
      if (s.venturi) for (const ring of this.torpedo.rings) ring.position.z = venturiNacelleZ(f, s.venturi)
      // The inlet option carries its own duct aft by a few centimetres. Leave the
      // rotors on the main assembly travel, within the existing annular passage.
      const intake = stage(f, .57, .96) * (s.venturi?.shroudTravel ?? 0)
      for (const rotor of this.rotors) rotor.object.position.z = rotor.z - intake
      this.lanternWings.pose(s.lantern?.plane, f)
      if (this.body.fan) {
        const airFan = s.lantern ? 1 - stage(f, .10, .42) : 1
        this.body.fan.object.visible = airFan > 0
        this.body.fan.object.scale.setScalar(airFan)
      }
      this.body.setLights(this.headlights, this.braking)
    }
    const { air, wet } = d.pose(f, time, this.height, this.helm)
    this.air = air; this.wet = wet
    this.effects.air.value = air; this.effects.wet.value = wet
    this.materials.lift.value = air; this.materials.thrust.value = air
    for (const lamp of this.lamps) lamp.intensity = 150 * Math.max(wet, this.headlights ? .6 : 0)
  }

  /** Turns the rotors. `throttle` is 0 to 1; they idle in air and work in water. */
  spin(dt: number, throttle: number): void {
    this.effects.throttle.value = clamp01(throttle)
    this.body.setThrottle(throttle)
    this.body.spinSub(dt, throttle)
    this.dresses[this.current]?.spin(dt * Math.PI * 2 * (.25 + .75 * clamp01(throttle)) * this.wet)
  }

  setLights(on: boolean, braking: boolean): void {
    this.headlights = on; this.braking = braking
    this.body.setLights(on, braking)
  }

  /** Names of the dress's parts that show at the surface: only the fin roots the owner allowed. */
  surfaceParts(): string[] {
    const d = this.dresses[this.current]!
    const shown = new Set<string>()
    this.object.updateMatrixWorld(true)
    d.root.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return
      for (let p: THREE.Object3D | null = o; p && p !== d.root; p = p.parent) if (!p.visible) return
      // The drives' light on the air, the floor and the water is not a part of the craft.
      for (let p: THREE.Object3D | null = o; p && p !== d.root; p = p.parent) if (p.userData.effect) return
      shown.add(o.parent!.name)
    })
    return [...shown].sort()
  }

  /** The names a variation may show at the surface. */
  allowedAtSurface(): string[] { return [...new Set(this.dresses[this.current]!.surfaceParts.map(g => g.name))].sort() }

  matrices(): number[] {
    this.object.updateMatrixWorld(true)
    const out: number[] = []
    this.object.traverse(o => { out.push(...o.matrixWorld.elements) })
    return out
  }

  dispose(): void {
    const geometries = new Set<THREE.BufferGeometry>()
    for (const d of this.dresses) d?.root.traverse(o => { if (o instanceof THREE.Mesh) geometries.add(o.geometry) })
    for (const g of geometries) g.dispose()
    for (const lamp of this.lamps) lamp.dispose()
    this.body.dispose()
    this.effects.dispose()
    this.materials.dispose()
  }
}
