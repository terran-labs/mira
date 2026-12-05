/**
 * The shipped hovercraft as moving parts, and four ways for it to become a submarine (issue #295).
 *
 * Vehicle lab only. The game's hovercraft is not touched: body.ts runs the shipped generator and
 * names its pieces, and this file hangs them from pivots and adds each scheme's own fittings.
 * Stock, and every scheme at 0 %, is the shipped craft with nothing added.
 *
 * The added fittings stow inside the hull and come out through its skin without modelled doors
 * or sockets, as the jet tail fold study's parts do. A scheme chosen for the game would need
 * those designed. A fitting is not drawn while it is fully stowed.
 *
 * Every scheme is a function of the morph (0 hover, 1 submarine) and a clock for what keeps
 * moving once it is a submarine (fins, vectoring pods, light). Left-hand fittings are the
 * right-hand ones under a mirrored group, so each pair is posed once.
 */
import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { DuctFan } from '../../../vehicles/hover/DuctFan'
import { loft } from '../../../vehicles/jetgen/shapes'
import type { ShippedHover, ShippedPart } from './body'
import { hoverSubMaterials, type GlowHandle, type HoverSubMaterials } from './materials'
import { canopyPoint, canopySection, clamp01, duct, foil, lerp, onSkin, pod, rotor, Sheet, skinNormal, skinPoint, stage, sweep } from './parts'

export const SUB_SCHEMES = [
  {
    id: 'stock', short: 'Stock', name: 'Stock', tagline: 'The shipped hovercraft, for reference.',
    caption: 'The shipped hovercraft. Nothing moves.',
    physics: 'Today it skims the surface on its four lift pads and has no way down.',
  },
  {
    id: 'manta', short: '1 Manta', name: 'Manta hydro-wing', tagline: 'The wing becomes swept dive planes and two propulsors rise from the rear deck.',
    caption: 'The wing unlocks from the duct cowl, rides out over the rear quarters and settles on the flanks as two swept dive planes. The lift fans tilt aft, tuck up and close behind iris seals with a cyan rim. Two shrouded propulsors rise from the rear deck, a visor rim closes round the canopy and a warm and a cyan floodlight come up on the nose.',
    physics: 'Flies through the water on its planes: neutrally buoyant, banks into turns and pitches to dive or climb, with a hydro-boost surge from the propulsors. Sub mode arms only over water or on a trajectory that ends in it.',
  },
  {
    id: 'nautilus', short: '2 Nautilus', name: 'Nautilus bathysphere seal', tagline: 'Sealed and armoured, with a ballast keel and four vectoring dive pods.',
    caption: 'Armoured cowls rise from the shoulders and slide over the intakes, and a tail cone plugs the duct. The lift blisters draw up into the hull and a ballast keel with a lit depth-trim strip grows down in their place. Four vectoring dive pods swing out on booms, and a titanium halo closes over the canopy.',
    physics: 'Hovers in the water like a bathysphere: holds any depth hands-off on its keel, turns on the spot, and climbs, dives and strafes on the four pods. Slowest of the four, and the most precise. Same water-only gate.',
  },
  {
    id: 'torpedo', short: '3 Torpedo', name: 'Torpedo-chine propulsor', tagline: 'Flush chine, a dorsal fin, bow planes and twin ring-duct thrusters.',
    caption: 'The lift blisters retract flush into the belly and the chine lights aqua. A two-stage dorsal fin rises from the spine, the wing sweeps back into tail planes, bow planes swing out of the nose cheeks, and two ring-duct thrusters with counter-rotating rotors slide aft out of the rear quarters.',
    physics: 'The fast one: long straight runs, wide carving turns on the bow planes and fin, and a strong hydro-boost. It keeps its speed through a ballistic water entry, so diving in from a jump is the way to use it.',
  },
  {
    id: 'cuttlefish', short: '4 Cuttlefish', name: 'Bioluminescent cuttlefish mantle', tagline: 'Rippling mantle fins, gill louvers and a silent plasma-ring drive.',
    caption: 'A living mantle fin slides out of each flank and ripples from nose to tail. Gill louvers close over the lift ports, a translucent ridge rises along the spine, a lateral line and its ribs light along the body, and three plasma rings telescope out of the duct as a silent drive.',
    physics: 'Swims by its fins: silent, agile at low speed, able to hold still, back up and roll. The plasma rings add a smooth surge with no wake. Its light rhythm shows speed and depth. Same water-only gate.',
  },
] as const

const DEG = Math.PI / 180
const V = THREE.Vector3
const CYAN = 0x2ef0d8, WARM = 0xffc27a, ICE = 0xa8e2ff, AQUA = 0x35dcff, TURQUOISE = 0x2ee6c8, VIOLET = 0x9a5cff
/** What each scheme turns the canopy and the headlamp band to, and its two dive lamps (right, left). */
const LOOK = [
  { canopy: 0x38f5a0, opacity: .18, band: 0xe8f4ff, lamps: [0xffffff, 0xffffff], power: 0 },
  { canopy: 0x1fd8c8, opacity: .3, band: 0x8ff7ea, lamps: [WARM, 0x6ff0ff], power: 190 },
  { canopy: 0xa8dcff, opacity: .26, band: ICE, lamps: [ICE, ICE], power: 130 },
  { canopy: 0x35c8ff, opacity: .3, band: AQUA, lamps: [AQUA, AQUA], power: 160 },
  { canopy: 0x7a6cff, opacity: .28, band: TURQUOISE, lamps: [TURQUOISE, VIOLET], power: 90 },
]

interface Part {
  name: string
  group: THREE.Group
  home: THREE.Vector3
  /** Not on the shipped craft: one of a scheme's own fittings. */
  added: boolean
  /** A point in the part's frame that must lie inside the hull for the part to count as attached. */
  anchor?: THREE.Vector3
}
type Meshes = [THREE.BufferGeometry, THREE.Material][]
type Triple = [number, number, number]

export class HoverSubRig {
  readonly object = new THREE.Group()
  readonly materials: HoverSubMaterials
  /** The two dive lamps, right and left. Off (and costing nothing) until a scheme lights them. */
  readonly lamps: THREE.SpotLight[] = []
  /** The canopy, for the lab's cockpit view to hide. */
  readonly glass: THREE.Object3D
  private readonly mirror = new THREE.Group()
  private readonly parts: Part[] = []
  private readonly glows: GlowHandle[] = []
  private readonly levels: { value: number }[] = []
  private readonly fan: DuctFan
  /** Rotors, with their turns per second flat out; negative turns the other way. */
  private readonly spinners: { object: THREE.Object3D; rate: number }[] = []
  /** How hard the air drive and the water drive are working, for spin(). */
  private air = 1
  private wet = 0
  private headlights = false
  private readonly white = new THREE.Color(0xe8f4ff)
  private readonly scratch = new V()

  private readonly wing: Part[]
  private readonly blisters: Part[]
  private readonly ports: Part[]
  private readonly pedestal: Part
  private readonly wingTip: GlowHandle
  private readonly chine: GlowHandle
  private readonly manta: ReturnType<HoverSubRig['buildManta']>
  private readonly nautilus: ReturnType<HoverSubRig['buildNautilus']>
  private readonly torpedo: ReturnType<HoverSubRig['buildTorpedo']>
  private readonly cuttle: ReturnType<HoverSubRig['buildCuttlefish']>

  constructor(private readonly shipped: ShippedHover, paint: THREE.ColorRepresentation, accent: THREE.ColorRepresentation) {
    const m = this.materials = hoverSubMaterials(paint, accent), s = shipped
    this.mirror.scale.x = -1
    this.object.add(this.mirror)
    this.object.userData.vehicleColors = { body: m.paint.color, accent: m.accent.color }
    const of = (name: ShippedPart, ...materials: THREE.Material[]): Meshes => s.parts[name].map((p, i) => [p.geometry, materials[i] ?? materials[0]])

    // What never moves. The shipped body drops its 'glow' pieces (the game draws the exhaust
    // with its thruster effect); here the duct plug and the port faces carry that light.
    this.add('body', [
      ...of('hull', m.paint), ...of('tub', m.trim), ...of('coaming', m.paint), ...of('headSurround', m.frame), ...of('tailSurround', m.frame),
      ...of('intakeR', m.paint, m.paint, m.chrome, m.frame), ...of('intakeL', m.paint, m.paint, m.chrome, m.frame),
      ...of('cowl', m.paint, m.frame), ...of('plug', m.plug), ...of('noseStripe', m.accent), ...of('skirt', m.frame),
      ...s.head.map(g => [g, m.head] as Meshes[number]), ...s.tail.map(g => [g, m.tail] as Meshes[number]),
    ])
    for (const name of ['cowlGlow', 'plugGlow', 'portGlowFR', 'portGlowFL', 'portGlowAR', 'portGlowAL'] as const) for (const p of s.parts[name]) p.geometry.dispose()
    m.nozzleCentre.set(0, s.nozzle.y)
    this.glass = this.add('canopy', of('canopy', m.canopy)).group

    // The duct's two fans and rudder vanes, as HoverBody fits them.
    this.fan = new DuctFan(m.chrome, false)
    this.fan.object.position.set(0, s.nozzle.y, s.nozzle.z - .075)
    this.object.add(this.fan.object)
    for (const x of [-.08, .08]) {
      const vane = new THREE.Mesh(new THREE.BoxGeometry(.018, Math.min(.25, s.nozzle.halfHeight * 1.7), .09), m.chrome)
      vane.position.set(x, s.nozzle.y, s.nozzle.z - .045)
      this.object.add(vane)
    }

    // What the schemes move. The wing's halves turn about its root on the cowl.
    this.wingTip = this.glow(CYAN, { accentBase: true, strength: .55 })
    this.chine = this.glow(AQUA, { accentBase: true, strength: .55 })
    const root = (name: 'wingR' | 'wingL'): Triple => { const g = s.parts[name][0].geometry; g.computeBoundingBox(); const box = g.boundingBox!; return [0, box.max.y - .05, (box.min.z + box.max.z) / 2] }
    this.wing = [this.add('wing-R', of('wingR', m.paint, this.wingTip.material), { pivot: root('wingR') }), this.add('wing-L', of('wingL', m.paint, this.wingTip.material), { pivot: root('wingL') })]
    // The pedestal the wing stands on, with its stripe: it follows the wing down in the scheme that takes the wing away.
    this.pedestal = this.add('pedestal', [...of('pedestal', m.paint), ...of('wingStripe', m.accent)])
    this.add('chine', of('chine', this.chine.material))
    const corners = ['FR', 'FL', 'AR', 'AL'] as const
    this.blisters = corners.map((c, i) => this.add(`blister-${c}`, of(`blister${c}`, m.paint), { pivot: s.ports[i] }))
    this.ports = corners.map((c, i) => this.add(`port-${c}`, of(`port${c}`, m.chrome, m.port), { pivot: s.ports[i] }))

    // Dive lamps: two spot lights that every scheme shares. Their intensity goes to zero rather
    // than their visibility, because adding or removing a light recompiles every lit material.
    for (const [x, y, z] of [...s.beams].sort((a, b) => b[0] - a[0])) {
      const lamp = new THREE.SpotLight(0xffffff, 0, 26, .5, .7, 1.3)
      lamp.name = 'Dive lamp'
      lamp.position.set(x, y + .12, z)
      lamp.target.position.set(x * 1.15, y - .9, z - 6)
      this.object.add(lamp, lamp.target)
      this.lamps.push(lamp)
    }

    this.manta = this.buildManta()
    this.nautilus = this.buildNautilus()
    this.torpedo = this.buildTorpedo()
    this.cuttle = this.buildCuttlefish()
    this.pose(0, 0)
  }

  // ---------------------------------------------------------------------------------------
  // Building
  // ---------------------------------------------------------------------------------------

  /**
   * One movable part. Geometry given in the craft's frame is moved to the pivot's; `local` says
   * it was built there already (as shared geometry must be, since it is moved only once).
   */
  private add(name: string, meshes: Meshes, o: { pivot?: Triple; added?: boolean; anchor?: Triple; parent?: THREE.Object3D; local?: boolean } = {}): Part {
    const group = new THREE.Group(), pivot = new V(...(o.pivot ?? [0, 0, 0]))
    group.name = name
    for (const [geometry, material] of meshes) {
      if (o.pivot && !o.local) geometry.translate(-pivot.x, -pivot.y, -pivot.z)
      const mesh = new THREE.Mesh(geometry, material)
      mesh.castShadow = mesh.receiveShadow = !material.transparent && !(material as THREE.MeshStandardNodeMaterial).maskNode
      group.add(mesh)
    }
    group.position.copy(pivot)
    ;(o.parent ?? this.object).add(group)
    const part: Part = { name, group, home: pivot, added: Boolean(o.added), anchor: o.anchor && new V(...o.anchor) }
    this.parts.push(part)
    return part
  }

  /** A fitting on each side: the right-hand one, and the same again under the mirrored group. `left` gives the left its own materials. */
  private pair(name: string, meshes: Meshes, o: { pivot?: Triple; anchor?: Triple }, left?: THREE.Material[]): Part[] {
    return [
      this.add(`${name}-R`, meshes, { ...o, added: true, local: true }),
      this.add(`${name}-L`, left ? meshes.map(([g], i) => [g, left[i]]) : meshes, { ...o, added: true, local: true, parent: this.mirror }),
    ]
  }

  private glow(...a: Parameters<HoverSubMaterials['glow']>): GlowHandle {
    const g = this.materials.glow(...a)
    this.glows.push(g); this.levels.push(g.level)
    return g
  }

  /** A rotor in `parent`, turning about its own z axis. */
  private spinner(parent: THREE.Object3D, geometry: THREE.BufferGeometry, rate: number, at: Triple = [0, 0, 0]): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, this.materials.chrome)
    mesh.position.set(...at); mesh.castShadow = true
    parent.add(mesh)
    this.spinners.push({ object: mesh, rate })
    return mesh
  }

  /** The outline of a lift port's mouth, as a share `f` of the shipped chrome ring, `drop` metres under the mouth. */
  private portOutline(f: number, drop: number, count = 40): THREE.Vector3[] {
    return Array.from({ length: count + 1 }, (_, i) => {
      const a = i / count * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), p = 2 / 3
      return new V(.17 * f * Math.sign(c) * Math.abs(c) ** p, -drop, .22 * f * Math.sign(s) * Math.abs(s) ** p)
    })
  }

  /** Scheme 1. */
  private buildManta() {
    const m = this.materials, s = this.shipped, b = s.builder

    // Iris seals under the four lift ports, with a rim of light. One sheet serves all four.
    const iris = new Sheet(40, 5)
    const seal = this.glow(CYAN, { strength: 1.5 })
    const rim = sweep(this.portOutline(.95, .067), () => .008, { around: 6 })
    const irises = s.ports.map((p, i) => this.add(`manta-iris-${i}`, [[iris.geometry, m.iris], [rim, seal.material]], { pivot: p, local: true, added: true, anchor: [0, .09, 0] }))

    // Shrouded propulsors that rise from the rear deck either side of the duct cowl.
    const light = this.glow(CYAN, { to: 0x39b8ff, strength: 1.6 })
    const props = this.pair('manta-propulsor', [
      [duct(.2, .2, .46, .035).translate(0, 0, -.23), m.paint],
      [duct(.169, .169, .1, .012).translate(0, 0, -.05), light.material],
      [pod([[-.3, .02, .02, .02, -.2, 2], [-.1, .1, .03, .13, -.2, 2.4], [.15, .1, .03, .13, -.2, 2.4], [.36, .02, .02, .02, -.2, 2]]), m.paint],
    ], { pivot: [.78, .66, 1.42], anchor: [0, -.32, 0] })
    const blades = rotor(.158, .04, 5, .62)
    for (const p of props) this.spinner(p.group, blades, 3.2)

    // A rim of light round the canopy's foot: the dive visor closing.
    const visor = this.glow(CYAN, { reveal: true, strength: 1.1 })
    const c = s.canopy, n = 44
    const foot = Array.from({ length: n + 1 }, (_, i) => { const z = lerp(c.z0 + .09, c.z1 - .08, i / n), sec = canopySection(b, c, z); return new V(sec.cw * 1.005, sec.yEdge + .085, z) })
    const visors = this.pair('manta-visor', [[sweep(foot, u => .026 * (.25 + .75 * Math.sin(Math.PI * u) ** .5), { caps: false }), visor.material]], { anchor: [.3, .3, -.5] })

    // Floodlights on the nose: a warm one to starboard and a cyan one to port, each with its beam.
    const lens = [this.glow(WARM, { strength: 2 }), this.glow(0x6ff0ff, { strength: 2 })]
    const beams = [m.beam(WARM), m.beam(0x6ff0ff)]
    this.levels.push(beams[0].level, beams[1].level)
    const at: Triple = [.6, b.skin(-1.6, .6) - .012, -1.6]
    const housing = pod([[-.2, .02, .015, .02, 0, 2.4], [-.12, .085, .06, .04, 0, 2.6], [.05, .08, .055, .04, 0, 2.6], [.24, .02, .012, .02, 0, 2.4]])
    const face = pod([[-.19, .012, .01, .01, .012, 2], [-.155, .06, .04, .026, .012, 2.2], [-.11, .07, .045, .03, .012, 2.2]], 5, 18)
    const floods = this.pair('manta-flood', [[housing, m.paint], [face, lens[0].material]], { pivot: at, anchor: [0, -.1, 0] }, [m.paint, lens[1].material])
    const cone = new THREE.CylinderGeometry(.62, .05, 5, 28, 1, true).translate(0, 2.5, 0).rotateX(-(Math.PI / 2 + .14))
    floods.forEach((p, i) => {
      const mesh = new THREE.Mesh(cone, beams[i].material)
      mesh.position.set(0, .012, -.17); mesh.name = 'Flood beam'
      p.group.add(mesh)
    })
    return { iris, irises, seal, props, light, visor, visors, floods, lens, beams, flood: at }
  }

  /** Scheme 2. */
  private buildNautilus() {
    const m = this.materials, s = this.shipped, b = s.builder, nz = s.nozzle

    // Armoured cowls over the two shoulder intakes.
    const armour = loft(onSkin(b, 40 * DEG, [[-1.32, .06, .012, 2.4], [-1.08, .24, .135, 2.6], [-.62, .25, .135, 2.6], [-.25, .19, .09, 2.4], [.12, .05, .012, 2.2]], .03, .1, 16))
    const cowls = this.pair('nautilus-cowl', [[armour, m.titanium]], { anchor: [.9, .3, -.7] })
    // A tail cone that plugs the duct.
    const cone = this.add('nautilus-tailcone', [[pod([[-.5, nz.halfWidth * .84, nz.halfHeight * .84, nz.halfHeight * .84, 0, 4.2], [-.05, nz.halfWidth * .84, nz.halfHeight * .84, nz.halfHeight * .84, 0, 4.2], [.18, nz.halfWidth * .55, nz.halfHeight * .7, nz.halfHeight * .7, 0, 3], [.38, .03, .02, .02, 0, 2.2]], 6, 28), m.titanium]],
      { pivot: [0, nz.y, nz.z], local: true, added: true, anchor: [0, 0, -.45] })

    // The ballast keel and its depth-trim strip.
    // Built hanging from the hull's underside, so it can deepen from a flat pad to its full draught.
    const rows = [[-1.5, .03, .02, .03], [-1.0, .2, .02, .3], [0, .27, .02, .38], [.9, .22, .02, .32], [1.55, .03, .02, .03]]
    const trim = this.glow(ICE, { to: 0x5fb4ff, strength: 1.5 })
    const keel = this.add('nautilus-keel', [
      [pod(rows.map(([z, w, t, bt]) => [z, w, t, bt, 0, 2.4]), 8, 28), m.paint],
      [pod(rows.map(([z, w, , bt]) => [z, w * (1 - (.16 / Math.max(bt, .17)) ** 2.4) ** (1 / 2.4) + .008, .016, .016, -.16, 2.4]), 8, 28), trim.material],
    ], { pivot: [0, .11, 0], local: true, added: true, anchor: [0, .2, 0] })

    // Four dive pods on booms, at the stations of the four lift ports.
    const light = this.glow(ICE, { strength: 1.5 })
    const boom = pod([[0, .07, .05, .05, 0, 2.2], [.3, .05, .04, .04, 0, 2.2], [.64, .045, .04, .04, 0, 2.2]], 6, 16).rotateY(Math.PI / 2)
    const shroud = duct(.16, .16, .2, .03).translate(0, 0, -.1), lining = duct(.135, .135, .06, .01).translate(0, 0, -.03), blades = rotor(.125, .035, 4, .6)
    const booms = [s.ports[0][2], s.ports[2][2]].map((z, k) => this.pair(`nautilus-boom-${k ? 'aft' : 'fore'}`, [[boom, m.titanium]], { pivot: [1.1, .29, z], anchor: [-.12, 0, 0] }).map(part => {
      // The pod's axis is upright: it pushes the craft up and down, and tilts to vector.
      const head = new THREE.Group(), upright = new THREE.Group()
      head.position.set(.62, 0, 0); upright.rotation.x = Math.PI / 2
      for (const [g, mat] of [[shroud, m.paint], [lining, light.material]] as Meshes) { const mesh = new THREE.Mesh(g, mat); mesh.castShadow = true; upright.add(mesh) }
      this.spinner(upright, blades, k ? -2.6 : 2.6)
      head.add(upright); part.group.add(head)
      return { part, head, aft: k === 1 }
    })).flat()

    // The halo: three hoops over the canopy that close from its sides, and a spine along its crown.
    const c = s.canopy, hoop = m.metal(), spine = m.metal()
    const arcs = [-1.0, -.5, 0].map(z => sweep(Array.from({ length: 19 }, (_, i) => canopyPoint(b, c, z, i / 18 * Math.PI / 2, .016)), () => .021, { caps: false }))
    const hoops = this.pair('nautilus-halo', [[mergeGeometries(arcs), hoop.material]], { anchor: [.4, .3, -.5] })
    for (const g of arcs) g.dispose()
    const crown = Array.from({ length: 33 }, (_, i) => canopyPoint(b, c, lerp(c.z0 + .16, c.z1 - .12, i / 32), Math.PI / 2, .016))
    const rail = this.add('nautilus-spine', [[sweep(crown, u => .021 * (.4 + .6 * Math.sin(Math.PI * u) ** .4), { caps: false }), spine.material]], { added: true, anchor: [0, .3, -.5] })
    return { cowls, cone, keel, trim, booms, light, hoops, hoop, rail, spine }
  }

  /** Scheme 3. */
  private buildTorpedo() {
    const m = this.materials
    const edge = this.glow(AQUA, { strength: 1.6 })

    // A dorsal fin in two stages: the upper one rises out of the lower.
    const lower = this.add('torpedo-fin-lower', [[foil([[0, 0, 0, 1.0, .075], [0, .2, .14, .86, .075], [0, .37, .27, .72, .08]]), m.paint]], { pivot: [0, .5, .5], local: true, added: true, anchor: [0, -.12, .4] })
    const upper = this.add('torpedo-fin-upper', [
      [foil([[0, 0, .27, .7, .06], [0, .2, .44, .48, .06], [0, .36, .62, .24, .06]]), m.paint],
      [foil([[0, .25, .49, .42, .075], [0, .365, .625, .235, .075]], 8), edge.material],
    ], { pivot: [0, .86, .5], local: true, added: true, anchor: [0, -.48, .6] })

    // Ring-duct thrusters on booms that slide aft out of the rear quarters, two rotors in each.
    const light = this.glow(AQUA, { strength: 1.7 })
    const vanes = [0, 1, 2].map(i => foil([[0, .04, -.07, .13, .12], [0, .168, -.06, .11, .12]], 4, 10).rotateZ(i * Math.PI * 2 / 3 + .5))
    const stator = mergeGeometries(vanes)
    for (const g of vanes) g.dispose()
    const rings = this.pair('torpedo-thruster', [
      [duct(.19, .19, .32, .035).translate(0, 0, -.16), m.paint],
      [duct(.158, .158, .08, .012).translate(0, 0, -.04), light.material],
      [pod([[-.8, .03, .03, .03, 0, 2], [-.5, .055, .055, .055, 0, 2], [.04, .055, .055, .055, 0, 2], [.2, .01, .01, .01, 0, 2]], 6, 16), m.paint],
      [stator, m.paint],
    ], { pivot: [.84, .29, 2.0], anchor: [0, 0, -.7] })
    const fore = rotor(.15, .058, 5, .62), aft = rotor(.15, .058, 5, -.62)
    for (const p of rings) { this.spinner(p.group, fore, 3.4, [0, 0, -.1]); this.spinner(p.group, aft, -3.4, [0, 0, .08]) }

    // Bow planes that swing out of the nose cheeks, lit along their tips.
    const planes = this.pair('torpedo-bowplane', [
      [foil([[0, 0, 0, .42, .08], [.34, 0, .05, .34, .08], [.7, -.02, .14, .19, .08]]), m.paint],
      [foil([[.4, -.003, .062, .32, .095], [.705, -.02, .143, .185, .095]], 8), edge.material],
    ], { pivot: [.74, .215, -1.72], anchor: [0, 0, .2] })
    return { lower, upper, rings, light, planes, edge }
  }

  /** Scheme 4. */
  private buildCuttlefish() {
    const m = this.materials, s = this.shipped, b = s.builder, nz = s.nozzle

    // The mantle fins: one rippling sheet along each flank.
    const skin = m.membrane(TURQUOISE, VIOLET, 1)
    const fins = [new Sheet(72, 6), new Sheet(72, 6)]
    const mantle = [
      this.add('cuttle-mantle-R', [[fins[0].geometry, skin.material]], { added: true, anchor: [.8, .29, 0] }),
      this.add('cuttle-mantle-L', [[fins[1].geometry, skin.material]], { added: true, anchor: [.8, .29, 0], parent: this.mirror }),
    ]
    // The ridge along the spine, from the canopy to the wing's pedestal.
    const ridgeSheet = new Sheet(40, 6)
    const ridge = this.add('cuttle-ridge', [[ridgeSheet.geometry, skin.material]], { added: true, anchor: [0, .35, .8] })

    // Gill louvers under each lift port: five slats that drop and turn shut.
    const gill = this.glow(TURQUOISE, { to: VIOLET, strength: 1.2, seed: 2 })
    const slat = pod([[-.15, .004, .004, .004, 0, 2], [-.1, .042, .008, .008, 0, 2.2], [.1, .042, .008, .008, 0, 2.2], [.15, .004, .004, .004, 0, 2]], 6, 14).rotateY(Math.PI / 2)
    const gills = s.ports.map((p, i) => {
      const part = this.add(`cuttle-gills-${i}`, [], { pivot: p, local: true, added: true, anchor: [0, .09, 0] })
      const slats = [-2, -1, 0, 1, 2].map(k => {
        const mesh = new THREE.Mesh(slat, gill.material), z = k * .075
        mesh.position.z = z
        // Each slat is as long as the mouth is wide where it lies.
        mesh.scale.x = (1 - (Math.abs(z) / .2) ** 3) ** (1 / 3) * .97
        mesh.castShadow = true
        part.group.add(mesh)
        return mesh
      })
      return { part, slats }
    })

    // The lateral line along each flank, and the short ribs that branch up from it.
    const line = this.glow(TURQUOISE, { to: VIOLET, reveal: true, strength: 1.4, seed: 3 })
    const rib = this.glow(TURQUOISE, { to: VIOLET, reveal: true, strength: 1.3, seed: 4, pulse: .8 })
    const on = (z: number, deg: number) => skinPoint(b, z, deg * DEG).addScaledVector(skinNormal(b, z, deg * DEG), .005)
    const flank = Array.from({ length: 57 }, (_, i) => on(lerp(-1.78, 1.62, i / 56), 12))
    const ribs = Array.from({ length: 11 }, (_, k) => {
      const z = lerp(-1.42, 1.42, k / 10), path = Array.from({ length: 9 }, (_, i) => on(z + i * .006, lerp(12, 24, i / 8)))
      return sweep(path, u => .011 * (1 - .6 * u), { caps: false, squash: .7, normals: path.map((_, i) => skinNormal(b, z, lerp(12, 24, i / 8) * DEG)) })
    })
    const lines = this.pair('cuttle-lateral-line', [[sweep(flank, u => .013 * (.3 + .7 * Math.sin(Math.PI * u) ** .5), { caps: false }), line.material]], { anchor: [.8, .29, 0] })
    const ribParts = this.pair('cuttle-ribs', [[mergeGeometries(ribs), rib.material]], { anchor: [.8, .29, 0] })
    for (const g of ribs) g.dispose()

    // The drive: three rings that telescope out of the duct, each lit inside.
    const plasma = this.glow(TURQUOISE, { to: VIOLET, strength: 1.8, seed: 5, pulse: 2.2 })
    const auras = [m.aura(0x49f0e0, 0), m.aura(0x7a8cff, 1), m.aura(VIOLET, 2)]
    for (const a of auras) this.levels.push(a.level)
    const drive = [0, 1, 2].map(k => {
      const w = nz.halfWidth * (.97 - .09 * k), h = nz.halfHeight * (.95 - .1 * k)
      const part = this.add(`cuttle-drive-${k}`, [
        [duct(w, h, .26, .03, 4.2, 40), m.frame],
        [duct(w - .028, h - .028, .12, .012, 4.2, 40).translate(0, 0, .07), plasma.material],
      ], { pivot: [0, nz.y, nz.z], local: true, added: true, anchor: [0, 0, -.3 - k * .19] })
      const disc = new THREE.Mesh(new THREE.CircleGeometry(1, 32).scale(w - .03, h - .03, 1), auras[k].material)
      disc.position.z = .13
      part.group.add(disc)
      return part
    })
    return { skin, fins, mantle, ridgeSheet, ridge, gill, gills, line, rib, lines, ribParts, plasma, auras, drive }
  }

  // ---------------------------------------------------------------------------------------
  // Posing
  // ---------------------------------------------------------------------------------------

  /** Shows a fitting once it has begun to deploy: `amount` is 0 while it is fully stowed. */
  private show(parts: Part | Part[], amount: number): boolean {
    for (const p of Array.isArray(parts) ? parts : [parts]) p.group.visible = amount > 0
    return amount > 0
  }

  /**
   * The lift blisters and their ports draw up into the hull, which leaves the belly flush. The
   * dark skirt stays where it is: it is the belly's own surface, the hull's underside lies 1 cm
   * above it, and the chine is a ledge that it covers from below.
   */
  private retractPlenum(a: number): void {
    for (const p of this.blisters) p.group.position.y = p.home.y + .14 * a
    for (const p of this.ports) p.group.position.y = p.home.y + .14 * a
  }

  /**
   * Poses the craft: `scheme` indexes SUB_SCHEMES, `fold` runs from 0 (hover) to 1 (submarine)
   * and `time` is seconds for what keeps moving in submarine mode. It resets every part first,
   * so a pose depends on nothing but its arguments.
   */
  pose(scheme: number, fold: number, time = 0): void {
    const m = this.materials, f = scheme ? clamp01(fold) : 0, look = LOOK[scheme] ?? LOOK[0]
    for (const p of this.parts) {
      p.group.position.copy(p.home); p.group.rotation.set(0, 0, 0); p.group.scale.set(1, 1, 1)
      p.group.visible = !p.added
    }
    for (const l of this.levels) l.value = 0
    for (const g of this.glows) if (g.reveal) g.reveal.value = 0
    m.clock.value = time
    // The air drive spools down early in every scheme; the water drive comes up late.
    this.air = 1 - stage(f, .06, .42)
    this.wet = stage(f, .72, 1)
    m.lift.value = this.air; m.thrust.value = this.air
    // Canopy, headlamp band and dive lamps take the scheme's colour as it becomes a submarine.
    const sub = stage(f, .55, 1)
    m.canopy.color.copy(m.accentColor).lerp(this.scratchColor.set(look.canopy), sub)
    m.canopy.opacity = lerp(.18, look.opacity, sub)
    m.head.emissive.copy(this.white).lerp(this.scratchColor.set(look.band), sub)
    m.head.emissiveIntensity = Math.max(this.headlights ? 3 : 0, 2.4 * sub)
    this.lamps.forEach((lamp, i) => {
      lamp.color.set(look.lamps[i]); lamp.intensity = look.power * this.wet
      const beam = this.shipped.beams[0]
      lamp.position.set((i ? -1 : 1) * Math.abs(beam[0]), beam[1] + .12, beam[2])
    })
    this.wingTip.level.value = 0; this.chine.level.value = 0
    if (scheme === 1) this.poseManta(f)
    else if (scheme === 2) this.poseNautilus(f, time)
    else if (scheme === 3) this.poseTorpedo(f)
    else if (scheme === 4) this.poseCuttlefish(f, time)
  }
  private readonly scratchColor = new THREE.Color()

  private poseManta(f: number): void {
    const k = this.manta
    // The wing: off the cowl, out over the rear quarters, down onto the flanks as dive planes.
    const a = stage(f, .05, .7)
    this.wing.forEach((p, i) => {
      const side = i ? -1 : 1
      p.group.position.set(side * 1.2 * a, lerp(p.home.y, .36, a) + .22 * Math.sin(Math.PI * a), p.home.z - .75 * a)
      // The wing already droops to its tips; a little dihedral levels it into a plane.
      p.group.rotation.set(0, side * -22 * DEG * a, side * 7 * DEG * a, 'YZX')
    })
    this.wingTip.color.set(CYAN); this.wingTip.to.set(CYAN)
    this.wingTip.level.value = stage(f, .7, 1)
    // Its pedestal sinks into the cowl behind it.
    this.pedestal.group.position.y = -.3 * stage(f, .2, .55)

    // The lift fans tilt aft, tuck up and close behind their irises.
    const tilt = stage(f, .08, .3) * (1 - stage(f, .3, .5)), tuck = stage(f, .3, .5), close = stage(f, .42, .7)
    for (const p of this.ports) { p.group.rotation.x = -24 * DEG * tilt; p.group.position.y = p.home.y + .075 * tuck }
    if (this.show(k.irises, close)) {
      k.iris.write((u, v, out) => {
        const ang = u * Math.PI * 2, c = Math.cos(ang), s = Math.sin(ang), r = 1 - close * v
        out.set(.153 * r * Math.sign(c) * Math.abs(c) ** (2 / 3), -.068 - .014 * close * (1 - r * r), .198 * r * Math.sign(s) * Math.abs(s) ** (2 / 3))
      })
      k.seal.level.value = stage(f, .62, .9)
    }

    // Propulsors rise from the rear deck once the wing has cleared it.
    const rise = stage(f, .45, .85)
    if (this.show(k.props, rise)) for (const p of k.props) p.group.position.y = p.home.y - .36 * (1 - rise)
    k.light.level.value = this.wet

    // The visor rim closes round the canopy from the nose.
    const rim = stage(f, .5, .82)
    this.show(k.visors, rim)
    k.visor.reveal!.value = rim; k.visor.level.value = stage(f, .6, .95)

    // Floodlights come up out of the nose deck and light.
    const up = stage(f, .55, .8), lit = stage(f, .78, 1)
    if (this.show(k.floods, up)) for (const p of k.floods) p.group.position.y = p.home.y - .12 * (1 - up)
    k.lens.forEach((l, i) => { l.level.value = lit; k.beams[i].level.value = lit })
    this.lamps.forEach((lamp, i) => lamp.position.set((i ? -1 : 1) * k.flood[0], k.flood[1] + .05, k.flood[2] - .2))
  }

  private poseNautilus(f: number, time: number): void {
    const k = this.nautilus
    // Armour rises from the shoulders and slides forward over the intakes; the tail cone plugs the duct.
    const cover = stage(f, .05, .42)
    if (this.show(k.cowls, cover)) for (const p of k.cowls) p.group.position.set(-.1 * (1 - cover), -.17 * (1 - cover) ** 2, .3 * (1 - cover))
    const plug = stage(f, .12, .5)
    if (this.show(k.cone, plug)) k.cone.group.position.z = k.cone.home.z - .58 * (1 - plug)

    // The lift blisters draw up and the keel deepens in their place.
    this.retractPlenum(stage(f, .2, .5))
    const drop = stage(f, .4, .78)
    if (this.show(k.keel, drop)) k.keel.group.scale.y = lerp(.04, 1, drop)
    k.trim.level.value = stage(f, .72, 1)

    // The booms swing out, the fore pair by way of the bow and the aft pair by way of the stern.
    const swing = stage(f, .45, .85), live = stage(f, .88, 1)
    k.booms.forEach((x, i) => {
      this.show(x.part, swing)
      x.part.group.rotation.y = (x.aft ? -1 : 1) * Math.PI * (1 - swing)
      // Once out, the pods work: each tilts a little on its own beat to hold the craft level.
      x.head.rotation.x = live * .32 * Math.sin(time * .8 + i * 1.7)
    })
    k.light.level.value = this.wet

    // The halo closes over the canopy from both sides, then the spine runs back along its crown.
    const hoop = stage(f, .5, .82), spine = stage(f, .7, .96)
    this.show(k.hoops, hoop); this.show(k.rail, spine)
    k.hoop.reveal.value = hoop; k.spine.reveal.value = spine
  }

  private poseTorpedo(f: number): void {
    const k = this.torpedo
    // The lift blisters retract flush, and the chine lights.
    this.retractPlenum(stage(f, .05, .35))
    this.chine.color.set(AQUA); this.chine.to.set(AQUA)
    this.chine.level.value = stage(f, .5, .9)

    // The dorsal fin rises in two stages.
    const first = stage(f, .15, .5), second = stage(f, .45, .8)
    if (this.show(k.lower, first)) k.lower.group.position.y = k.lower.home.y - .38 * (1 - first)
    if (this.show(k.upper, first)) k.upper.group.position.y = k.upper.home.y - .38 * (1 - first) - .355 * (1 - second)
    k.edge.level.value = stage(f, .75, 1)

    // The wing sweeps back into tail planes.
    const sweepBack = stage(f, .3, .75)
    this.wing.forEach((p, i) => { p.group.rotation.y = (i ? 1 : -1) * 26 * DEG * sweepBack })
    this.wingTip.color.set(AQUA); this.wingTip.to.set(AQUA)
    this.wingTip.level.value = stage(f, .7, 1)

    // Ring ducts slide aft out of the rear quarters; bow planes swing out of the cheeks.
    const slide = stage(f, .35, .8)
    if (this.show(k.rings, slide)) for (const p of k.rings) p.group.position.z = p.home.z - 1.05 * (1 - slide)
    k.light.level.value = this.wet
    const unfold = stage(f, .4, .8)
    if (this.show(k.planes, unfold)) for (const p of k.planes) p.group.rotation.y = lerp(-90, -10, unfold) * DEG
  }

  private poseCuttlefish(f: number, time: number): void {
    const k = this.cuttle, b = this.shipped.builder
    // The mantle slides out of each flank and ripples; the two sides are out of step.
    const out = stage(f, .1, .6)
    if (this.show(k.mantle, out)) k.fins.forEach((fin, side) => fin.write((u, v, p) => {
      const z = lerp(-1.6, 1.66, u), [w, , , y] = b.at(z), width = .36 * Math.sin(Math.PI * u) ** .6 * out
      const wave = Math.sin(z * 4.2 - time * 2.1 + side * 1.9) * .075 + Math.sin(z * 1.7 - time * .9 + side) * .04
      p.set(w - .07 + width * v, y - .01 - .05 * v * v + wave * v ** 1.4 * out, z)
    }))
    const rise = stage(f, .35, .8)
    if (this.show(k.ridge, rise)) k.ridgeSheet.write((u, v, p) => {
      const z = lerp(.38, 1.3, u), height = .36 * Math.sin(Math.PI * u) ** .7 * rise
      p.set(Math.sin(z * 5 - time * 1.6) * .035 * v * rise, .5 + height * v, z + .12 * v * v)
    })
    k.skin.level.value = stage(f, .3, .9)

    // Gill louvers drop out of the ports and turn shut.
    const drop = stage(f, .15, .4), shut = stage(f, .35, .65)
    for (const g of k.gills) if (this.show(g.part, drop)) for (const slat of g.slats) { slat.position.y = lerp(-.03, -.076, drop); slat.rotation.x = lerp(90, 13, shut) * DEG }
    k.gill.level.value = stage(f, .55, .9)

    // The lateral line lights from the nose, then its ribs.
    const line = stage(f, .3, .7), ribs = stage(f, .5, .9)
    this.show(k.lines, line); this.show(k.ribParts, ribs)
    k.line.reveal!.value = line; k.line.level.value = stage(f, .4, .85)
    k.rib.reveal!.value = ribs; k.rib.level.value = stage(f, .6, 1)
    this.wingTip.color.set(TURQUOISE); this.wingTip.to.set(VIOLET)
    this.wingTip.level.value = stage(f, .7, 1)

    // The plasma rings telescope out of the duct, the widest first.
    k.drive.forEach((p, i) => {
      const slide = stage(f, .4 + i * .1, .7 + i * .1)
      if (this.show(p, slide)) p.group.position.z = p.home.z + lerp(-.45, -.06 + i * .19, slide)
      k.auras[i].level.value = this.wet
    })
    k.plasma.level.value = this.wet
  }

  // ---------------------------------------------------------------------------------------
  // The lab's other needs
  // ---------------------------------------------------------------------------------------

  /** Turns the fans and rotors. `throttle` is 0 to 1; the air drive and the water drive each take their share of it. */
  spin(dt: number, throttle: number): void {
    this.fan.update(dt * this.air, throttle, this.air > .02)
    const step = dt * Math.PI * 2 * (.25 + .75 * clamp01(throttle)) * this.wet
    for (const s of this.spinners) s.object.rotation.z += step * s.rate
  }

  setLights(on: boolean, braking: boolean): void {
    this.headlights = on
    this.materials.tail.emissiveIntensity = braking ? 1.5 : on ? .6 : .08
  }

  /** How many of the schemes' own fittings are on show. None at 0 %. */
  shown(): number {
    let n = 0
    for (const p of this.parts) if (p.added && p.group.visible) n++
    return n
  }

  /** Every part's placement, flattened, for checking that a pose is finite. */
  matrices(): number[] {
    this.object.updateMatrixWorld(true)
    return this.parts.flatMap(p => p.group.matrixWorld.elements)
  }

  /** Fittings on show that are not attached: their anchor is outside the hull. Empty when all are attached. */
  floating(): string[] {
    this.object.updateMatrixWorld(true)
    const inverse = new THREE.Matrix4().copy(this.object.matrixWorld).invert(), at = new V()
    return this.parts.filter(p => p.added && p.group.visible && p.anchor).filter(p => {
      at.copy(p.anchor!).applyMatrix4(p.group.matrixWorld).applyMatrix4(inverse)
      return !this.shipped.inside(at.x, at.y, at.z)
    }).map(p => p.name)
  }

  dispose(): void {
    const geometries = new Set<THREE.BufferGeometry>()
    this.object.traverse(o => { if (o instanceof THREE.Mesh) geometries.add(o.geometry) })
    for (const g of geometries) g.dispose()
    for (const lamp of this.lamps) lamp.dispose()
    this.materials.dispose()
  }
}
