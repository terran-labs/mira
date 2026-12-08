/**
 * Materials for the hover to submarine study (issues #295 and #373). Vehicle lab only.
 *
 * The body's paint, accent, chrome, frame, trim and canopy carry the numbers the shipped
 * hovercraft gives them (HoverBody), so the craft reads as the shipped craft in the lab's studio.
 * They are the study's own materials and not the game's showroom shading: each mode's lights are
 * a uniform here, set every frame from the morph.
 *
 * Everything the schemes light up goes through `glow()`: a dark, slightly wet surface that gives
 * off its own colour. At rest it is dark; in submarine mode it holds a calm level and swells now
 * and then in a slow wave that runs from nose to tail, each part on its own seed (docs/ART-STYLE.md,
 * section 4: a calm baseline and an asynchronous chorus, never synchronized stripes).
 *
 * `water` is how far under water the lab's studio is (0 daylight, 1 underwater). Lit surfaces
 * then take a moving caustic net on their upward faces, and light beams show in the water.
 */
import * as THREE from 'three/webgpu'
import { abs, attribute, clamp, dot, float, length, max, mix, normalView, normalWorld, positionLocal, positionViewDirection, positionWorld, sin, uniform, uv, vec2, vec3 } from 'three/tsl'
import { caustic } from '../underwater'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const hermite = (x: N, edge0: number, invSpan: number): THREE.Node<'float'> => {
  const t = clamp(edge0 === 0 ? x.mul(invSpan) : x.sub(edge0).mul(invSpan), 0, 1)
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}

export interface GlowHandle {
  material: THREE.MeshStandardNodeMaterial
  /** 0 dark to 1 fully lit. */
  level: { value: number }
  /** Its colour at the nose and at the tail. */
  color: THREE.Color
  to: THREE.Color
  /** Present when it is drawn progressively: the share of its length shown, 0 to 1. */
  reveal?: { value: number }
}

export function hoverSubMaterials(paintColor: THREE.ColorRepresentation, accentColor: THREE.ColorRepresentation) {
  const water = uniform(0)
  /** Seconds, for the slow light rhythm. The lab's own clock, so a still frame is repeatable. */
  const clock = uniform(0)
  const accentTint = uniform(new THREE.Color(accentColor))
  const made: THREE.Material[] = []
  /** Surfaces that wear the accent paint and follow it when the lab repaints the craft. */
  const accentLike: THREE.Color[] = []
  const keep = <M extends THREE.Material>(m: M): M => { made.push(m); return m }

  // Caustic light on upward faces. A dark metallic paint shows little of it; that is correct.
  const net = caustic(positionWorld.xz.add(positionWorld.y.mul(.35))).mul(max(normalWorld.y, 0).pow(.7)).mul(water)
  const lit = (o: THREE.MeshStandardNodeMaterialParameters, own?: N): THREE.MeshStandardNodeMaterial => {
    const m = keep(new THREE.MeshStandardNodeMaterial(o))
    const base = new THREE.Color(o.color ?? 0xffffff)
    const wash = vec3(.45, 1, .9).mul(net).mul(vec3(base.r, base.g, base.b).mul(.9).add(.05))
    m.emissiveNode = own ? own.add(wash) : wash
    return m
  }

  const paint = lit({ name: 'Paint', color: paintColor, metalness: .8, roughness: .24 })
  // The organic shell: a soft pearl, not a hard metal, with a faint sheen of the accent where it
  // turns away from the eye (the owner, 6 December 2026: playful contrast against how hard and
  // metallic the other vehicles are).
  const sheenRim = float(1).sub(abs(dot(normalView, positionViewDirection)))
  const sheen = mix(accentTint as N, vec3(1, .86, .95), .45).mul(sheenRim.mul(sheenRim).mul(sheenRim)).mul(.16)
  const pearl = lit({ name: 'Pearl', color: paintColor, metalness: .25, roughness: .34 }, sheen)
  // The hull's own skin: the same pearl, with the shell's marking (hull.ts paints it on as `tone`).
  const shellTint = uniform(new THREE.Color(paintColor)), stripeTint = uniform(new THREE.Color(0x7a3b1e)), stripe = uniform(1)
  const shell = lit({ name: 'Shell', color: paintColor, metalness: .25, roughness: .34 }, sheen)
  shell.colorNode = mix(shellTint as N, stripeTint as N, (attribute('tone', 'float') as N).mul(stripe))
  const accent = lit({ name: 'Accent', color: accentColor, roughness: .4 })
  const chrome = lit({ name: 'Chrome', color: 0xd5dce2, metalness: 1, roughness: .18 })
  const frame = lit({ name: 'Frame', color: 0x171c24, metalness: .3, roughness: .6 })
  const trim = lit({ name: 'Trim', color: 0x161c22, roughness: 1, metalness: 0 })
  const titanium = lit({ name: 'Titanium', color: 0x7f8993, metalness: .95, roughness: .36 })
  /** Iris blades, seen from below and from either side. */
  const iris = lit({ name: 'Iris', color: 0x8d97a1, metalness: .9, roughness: .3, side: THREE.DoubleSide })
  const canopy = keep(new THREE.MeshStandardNodeMaterial({ name: 'Canopy', color: accentColor, transparent: true, opacity: .18, depthWrite: false, side: THREE.DoubleSide, roughness: .1 }))
  canopy.forceSinglePass = true
  const head = keep(new THREE.MeshStandardMaterial({ name: 'Headlamp', color: 0xd8e4ff, emissive: 0xe8f4ff, emissiveIntensity: 0 }))
  const tail = keep(new THREE.MeshStandardMaterial({ name: 'Tail lamp', color: 0x400808, emissive: 0xff1605, emissiveIntensity: .08 }))

  // The lift ports' and the rear duct's dark faces carry the drive's light, brightest in the
  // middle of each mouth: the lab's stand-in for the game's pad fields and thrust plume.
  const lift = uniform(1), thrust = uniform(1)
  const mouth = (level: N, centre: N, rx: number, ry: number) => {
    const d = length(centre.mul(vec2(1 / rx, 1 / ry)))
    return accentTint.mul(level).mul(float(1).sub(hermite(d, .15, 1 / .85))).mul(2.4)
  }
  /** Port faces are posed about their own centre, so the local position is the offset from it. */
  const port = lit({ name: 'Lift port', color: 0x171c24, metalness: .3, roughness: .6 }, mouth(lift, positionLocal.xz, .15, .2))
  const nozzleCentre = uniform(new THREE.Vector2())
  const plug = lit({ name: 'Duct plug', color: 0x171c24, metalness: .3, roughness: .6 }, mouth(thrust, positionLocal.xy.sub(nozzleCentre), .36, .13))

  /**
   * A surface that gives off light. Its colour grades from `color` at the nose to `to` at the
   * tail and can be changed afterwards. `seed` offsets its rhythm. `reveal` draws it
   * progressively along its own length (the loft's v coordinate), for ribs and rims that grow
   * into place. `accentBase` makes its unlit surface the craft's accent paint.
   */
  const glow = (color: THREE.ColorRepresentation, o: { to?: THREE.ColorRepresentation; seed?: number; reveal?: boolean; accentBase?: boolean; strength?: number; pulse?: number } = {}): GlowHandle => {
    const level = uniform(0), seed = o.seed ?? 0
    const a = new THREE.Color(color), b = new THREE.Color(o.to ?? color)
    const grade = mix(uniform(a), uniform(b), hermite(positionWorld.z, -1.6, 1 / 3.4))
    // A slow swell that travels aft, raised to a power so it is at rest most of the time.
    const swellWave = sin(positionWorld.z.mul(.9).sub(clock.mul(o.pulse ?? .55)).add(seed * 2.4)).mul(.5).add(.5)
    const swell2 = swellWave.mul(swellWave)
    const swell = swell2.mul(swell2).mul(swellWave)
    const breath = sin(clock.mul(.31).add(seed * 5.1)).mul(.08).add(.92)
    const m = lit({ name: 'Glow', color: o.accentBase ? accentColor : 0x0c1216, metalness: o.accentBase ? 0 : .2, roughness: o.accentBase ? .4 : .35 }, grade.mul(level).mul(breath.mul(.55).add(swell.mul(.75))).mul(o.strength ?? 1.3))
    if (o.accentBase) accentLike.push(m.color)
    const handle: GlowHandle = { material: m, level, color: a, to: b }
    if (o.reveal) { handle.reveal = uniform(0); m.maskNode = uv().y.lessThanEqual(handle.reveal as N); m.side = THREE.DoubleSide }
    return handle
  }

  /** Bare metal that is drawn progressively along its own length, for frames that close into place. */
  const metal = () => {
    const reveal = uniform(0)
    const m = lit({ name: 'Frame metal', color: 0x9aa4ae, metalness: .95, roughness: .34, side: THREE.DoubleSide })
    m.maskNode = uv().y.lessThanEqual(reveal)
    return { material: m, reveal }
  }

  /**
   * The light inside a drive ring: it fills the ring's opening, brightest in the middle and
   * gone before the rim, and breathes slowly. Additive, so it has no edge of its own.
   */
  const aura = (color: THREE.ColorRepresentation, seed = 0) => {
    const level = uniform(0), c = new THREE.Color(color)
    const m = keep(new THREE.MeshBasicNodeMaterial({ name: 'Drive aura', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true }))
    m.fog = false
    const r = uv().sub(.5).length().mul(2)
    const body = float(1).sub(hermite(r, 0, 1)).pow(2.6)
    const dance = sin(r.mul(7).sub(clock.mul(1.7)).add(seed * 3)).mul(.18).add(.82)
    m.colorNode = vec3(c.r, c.g, c.b).mul(body).mul(dance).mul(level).mul(.5)
    return { material: m, level }
  }

  /**
   * A translucent fin: thin living tissue lit from inside, brightest along its free edge (the
   * loft's u coordinate runs root to edge) and where it turns away from the eye.
   */
  const membrane = (color: THREE.ColorRepresentation, to: THREE.ColorRepresentation, seed = 0) => {
    const level = uniform(0)
    const a = new THREE.Color(color), b = new THREE.Color(to)
    const m = keep(new THREE.MeshStandardNodeMaterial({ name: 'Membrane', color: 0x0d2a30, transparent: true, depthWrite: false, side: THREE.DoubleSide, roughness: .25, metalness: 0 }))
    m.forceSinglePass = true
    const edge = hermite(uv().x, .15, 1 / .85)
    const rimF = float(1).sub(abs(dot(normalView, positionViewDirection)))
    const rim = rimF.mul(rimF)
    const swellWave = sin(positionWorld.z.mul(1.3).sub(clock.mul(.7)).add(seed * 2.4)).mul(.5).add(.5)
    const swell2 = swellWave.mul(swellWave)
    const swell = swell2.mul(swell2)
    const grade = mix(vec3(a.r, a.g, a.b), vec3(b.r, b.g, b.b), hermite(positionWorld.z, -1.4, 1 / 3))
    m.emissiveNode = grade.mul(level).mul(edge.mul(.9).add(rim.mul(.5)).add(.12)).mul(swell.mul(.9).add(.5)).mul(2.3)
    m.opacityNode = level.mul(mix(float(.34), float(.78), edge))
    return { material: m, level }
  }

  /**
   * A light beam in the water: a cone with no surface, only light, thick where the eye looks
   * through its middle and gone at its edge and its far end. It shows faintly in air.
   */
  const beam = (color: THREE.ColorRepresentation) => {
    const level = uniform(0)
    const m = keep(new THREE.MeshBasicNodeMaterial({ name: 'Beam', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide }))
    m.fog = false
    const c = new THREE.Color(color)
    const through = abs(dot(normalView, positionViewDirection)).pow(2.2)
    const along = float(1).sub(uv().y).pow(1.6).mul(hermite(uv().y, 0, 1 / .06))
    // Slow drifting unevenness, as silt in the beam.
    const silt = sin(positionWorld.x.mul(3.1).add(positionWorld.z.mul(2.3)).add(clock.mul(.4))).mul(.12).add(.88)
    m.colorNode = vec3(c.r, c.g, c.b).mul(through).mul(along).mul(silt).mul(level).mul(mix(float(.03), float(.15), water))
    return { material: m, level }
  }

  return {
    paint, pearl, shell, stripeTint: stripeTint.value as THREE.Color, stripe, accent, chrome, frame, trim, titanium, iris, canopy, head, tail, port, plug,
    water, clock, lift, thrust, nozzleCentre: nozzleCentre.value as THREE.Vector2,
    glow, metal, aura, membrane, beam,
    setColors(body: THREE.ColorRepresentation, accentTo: THREE.ColorRepresentation) {
      paint.color.set(body); pearl.color.set(body); (shellTint.value as THREE.Color).set(body); accent.color.set(accentTo); (accentTint.value as THREE.Color).set(accentTo)
      for (const c of accentLike) c.set(accentTo)
    },
    accentColor: accent.color,
    dispose() { for (const m of made) m.dispose() },
  }
}
export type HoverSubMaterials = ReturnType<typeof hoverSubMaterials>
