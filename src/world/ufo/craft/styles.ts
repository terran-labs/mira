/**
 * Surface treatments for UFO craft (#630). All TSL, no textures.
 *
 * Craft geometry is built at unit size (greatest extent 1) and scaled by its object, so
 * `positionLocal` reads the same across a one metre orb and a two kilometre pyramid: stone
 * grain, liquid ripples and light filaments keep their proportion to the hull. Each style's
 * materials are made once and shared by every craft wearing it; swapping a style swaps a
 * material pair and never rebuilds geometry. Colours that differ per craft (a glow, an aura)
 * travel in a vertex colour attribute so their materials can be shared too.
 */
import { softenParticle } from '../../../fx/softDepth'
import * as THREE from 'three/webgpu'
import {
  abs, attribute, clamp, color, dot, exp, float, mix, mx_fractal_noise_float, mx_noise_float,
  max, normalView, normalViewGeometry, positionLocal, positionView, positionViewDirection, pow, sin, smoothstep, time, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import type { CraftStyleId } from './types'
import { ufoParams } from './params'

type FloatNode = THREE.Node<'float'>

/** Facing ratio, 1 where the surface faces the camera and 0 at the silhouette. */
const facing = () => abs(dot(normalView, positionViewDirection))

/**
 * Perturb the view-space normal by a procedural height using screen derivatives
 * (Mikkelsen 2010, the same construction three's bump map uses for textures).
 */
function bumpNormal(h: FloatNode, strength: FloatNode) {
  const p = positionView
  const n = normalView
  const sx = p.dFdx(), sy = p.dFdy()
  const r1 = sy.cross(n), r2 = n.cross(sx)
  const det = dot(sx, r1)
  const dh = vec2(h.dFdx(), h.dFdy()).mul(strength)
  const grad = det.sign().mul(r1.mul(dh.x).add(r2.mul(dh.y)))
  return det.abs().mul(n).sub(grad).normalize()
}

export interface StyleInfo {
  readonly id: CraftStyleId
  readonly label: string
  /** One line for the page: what it looks like and what it costs. */
  readonly summary: string
}

export const STYLE_INFO: Readonly<Record<CraftStyleId, StyleInfo>> = {
  'obsidian-mirror': { id: 'obsidian-mirror', label: 'Obsidian mirror', summary: 'Dark glass with a cool grazing sheen and satin graphite trim.' },
  'weathered-stone': { id: 'weathered-stone', label: 'Weathered stone', summary: 'Pitted mineral strata with warm, dressed stone inserts.' },
  'pearl-liquid-metal': { id: 'pearl-liquid-metal', label: 'Pearl liquid metal', summary: 'Slow ripples bend a shifting thin-film sheen across the hull. Brushed titanium frames hold their colour.' },
  'pure-light': { id: 'pure-light', label: 'Pure light', summary: 'No surface at all: the form is only light, brightest at its edges, with filaments drifting through it. Additive, no lighting.' },
  'veiled-glass': { id: 'veiled-glass', label: 'Veiled glass', summary: 'Transparent blue glass with milky edges and denser frosted ribs.' },
  porcelain: { id: 'porcelain', label: 'Porcelain', summary: 'Ivory satin glaze with fine tooling and smoky ceramic inserts.' },
  'opal-pearl-shell': { id: 'opal-pearl-shell', label: 'Pearl shell', summary: 'Warm pearl white under a clear coat, fine nacre growth rings, and a soft rainbow that gathers at the edges.' },
  'opal-facets': { id: 'opal-facets', label: 'Opal facets', summary: 'Milky white facets that seem lit from inside: patches of cyan, rose and gold fire wake at grazing angles, crossed by faint inner fractures.' },
  'opal-satin-sweep': { id: 'opal-satin-sweep', label: 'Satin sweep', summary: 'Satin white brushed along the span, with a soft sheen and fine coloured reflections running in the grain.' },
}

export interface StyleMaterials {
  readonly hull: THREE.Material
  readonly trim: THREE.Material
}

export interface SharedMaterials {
  /** Emissive seams, bands and light cores; colour from the vertex colour attribute. */
  readonly glow: THREE.MeshBasicNodeMaterial
  /** Instanced soft light sprites around every light. */
  readonly halo: THREE.SpriteNodeMaterial
  /** A soft aura shell around a form (the lens). */
  readonly aura: THREE.MeshBasicNodeMaterial
  /** Light filling an opening (the corona). */
  readonly disc: THREE.MeshBasicNodeMaterial
  /** A lit cloud bank of soft sprites (the cloud ship). */
  readonly cloud: THREE.SpriteNodeMaterial
}

/**
 * Presence, dissolve and extra glow for one craft, read per object at draw time
 * (`Craft.setPresence` writes them to each part's `userData`). The materials stay shared by
 * every craft and nothing is rebuilt when the values change.
 */
function presenceNodes() {
  const read = (key: string, fallback: number) =>
    uniform(fallback).onObjectUpdate(({ object }) => {
      const v = (object?.userData as Record<string, unknown> | undefined)?.[key]
      return typeof v === 'number' && Number.isFinite(v) ? v : fallback
    })
  const presence = read('ufoPresence', 1), dissolve = read('ufoDissolve', 0), glow = read('ufoGlow', 0)
  // The hull breaks into noise from the threshold up; a thin lit seam runs along the break.
  const n = mx_noise_float(positionLocal.mul(7)).mul(0.5).add(0.5)
  const t = max(dissolve, float(1).sub(presence)).mul(1.15).sub(0.07)
  const mask = smoothstep(t.sub(0.02), t.add(0.02), n)
  const seam = float(1).sub(smoothstep(0, 0.05, abs(n.sub(t)))).mul(smoothstep(-0.07, -0.04, t))
  return { presence, dissolve, glow, mask, seam }
}

const SEAM = 0xffe6c0

/** Compress peak brightness before applying the tint so bright cores retain their hue. */
function softLight(level: FloatNode) {
  const positive = level.max(0)
  return positive.div(positive.mul(0.65).add(1))
}

/** A broad grazing reflection broken by fine tool marks. Fade the marks before they alias. */
function grazingFinish(tint: number, intensity: number, trim: boolean) {
  const incidence = abs(dot(normalViewGeometry, positionViewDirection)).clamp(0, 1)
  const rim = float(1).sub(incidence).pow(trim ? 2.1 : 3.2)
  const toolPath = positionLocal.dot(vec3(0.16, 1, 0.27)).mul(trim ? 180 : 286)
  const resolved = float(1).sub(smoothstep(0.55, 2.6, toolPath.fwidth()))
  const toolMarks = sin(toolPath).mul(resolved).mul(trim ? 0.26 : 0.14)
  return color(tint).mul(rim.mul(toolMarks.add(1)).mul(intensity).mul(ufoParams.surfaceFinish.uniform))
}

/** Give a surface the presence hooks. Opaque surfaces discard where dissolved. */
function withPresence(m: THREE.Material, kind: 'opaque' | 'additive' | 'transparent'): THREE.Material {
  const nm = m as THREE.MeshStandardNodeMaterial
  const p = presenceNodes()
  const added = color(SEAM).mul(softLight(p.seam.mul(1.3).add(p.glow.mul(0.45))))
  if (kind === 'opaque') {
    nm.opacityNode = p.mask
    nm.alphaTest = 0.5
    nm.emissiveNode = nm.emissiveNode ? (nm.emissiveNode as ReturnType<typeof color>).add(added) : added
  } else if (kind === 'transparent') {
    nm.opacityNode = (nm.opacityNode as ReturnType<typeof float>).mul(p.mask).add(p.seam.mul(0.6))
    nm.emissiveNode = (nm.emissiveNode as ReturnType<typeof color>).add(added)
  } else {
    nm.colorNode = (nm.colorNode as ReturnType<typeof color>).mul(p.mask).mul(float(1).add(softLight(p.glow))).add(added)
  }
  return m
}

const cache = new Map<CraftStyleId, StyleMaterials>()
let shared: SharedMaterials | undefined

function obsidian(): THREE.Material {
  const m = new THREE.MeshPhysicalNodeMaterial({ color: 0x111923, roughness: 0.19, metalness: 0.28, clearcoat: 0.8, clearcoatRoughness: 0.12 })
  // Faint conchoidal ripples catch the reflection without reading as texture.
  const h = mx_noise_float(positionLocal.mul(5)).mul(0.5).add(mx_noise_float(positionLocal.mul(17)).mul(0.15))
  m.normalNode = bumpNormal(h, float(0.0035))
  m.emissiveNode = grazingFinish(0x96b7da, 0.21, false)
  m.name = 'ufo-obsidian'
  return m
}

function stone(): THREE.Material {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 })
  const p = positionLocal
  const grain = mx_fractal_noise_float(p.mul(9), 4, 2, 0.5).toVar()
  const strata = sin(p.y.mul(46).add(grain.mul(5)).add(mx_noise_float(p.mul(2)).mul(3))).mul(0.5).add(0.5).toVar()
  const pits = smoothstep(0.42, 0.62, mx_noise_float(p.mul(38))).toVar()
  const light = color(0x9a958b), dark = color(0x4a4741), warm = color(0x7d6a55)
  const base = mix(dark, light, clamp(grain.mul(0.5).add(0.5), 0, 1))
  m.colorNode = mix(mix(base, warm, strata.mul(0.22)), dark.mul(0.6), pits.mul(0.5))
  m.roughnessNode = float(0.86).add(pits.mul(0.1))
  m.normalNode = bumpNormal(grain.mul(0.6).add(strata.mul(0.25)).sub(pits.mul(0.4)), float(0.012).mul(ufoParams.stoneRelief.uniform))
  m.emissiveNode = grazingFinish(0xc7ae8b, 0.055, false)
  m.name = 'ufo-stone'
  return m
}

function pearl(): THREE.Material {
  const m = new THREE.MeshPhysicalNodeMaterial({
    color: 0xd7e1ee, metalness: 0.76, roughness: 0.24, iridescence: 0.8, iridescenceIOR: 1.33,
  })
  const flow = vec3(0, time.mul(0.04), time.mul(0.025))
  const h = mx_noise_float(positionLocal.mul(6).add(flow)).add(mx_noise_float(positionLocal.mul(15).sub(flow.mul(2))).mul(0.3))
  m.normalNode = bumpNormal(h, float(0.006).mul(ufoParams.liquidRipple.uniform))
  m.iridescenceThicknessNode = mix(float(220), float(640), h.mul(0.5).add(0.5))
  m.emissiveNode = grazingFinish(0xb1d6ec, 0.13, false)
  m.name = 'ufo-pearl'
  return m
}

function pureLight(trim = false): THREE.Material {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  const f = float(1).sub(facing()).toVar()
  const p = positionLocal
  const drift = mx_noise_float(p.mul(4).add(vec3(0, time.mul(0.08), 0))).toVar()
  const filaments = pow(abs(sin(p.y.mul(38).add(drift.mul(4)).sub(time.mul(0.35)))), float(18)).mul(0.35)
  const body = float(trim ? 0.28 : 0.1).add(pow(f, float(trim ? 3 : 2.4)).mul(trim ? 0.65 : 0.95)).add(filaments.mul(float(1).sub(f)))
  m.colorNode = mix(color(trim ? 0xa0d6ff : 0xffe2b0), color(trim ? 0x80b9ed : 0xa8dcff), f)
    .mul(softLight(body.mul(ufoParams.lightBrightness.uniform)))
  // Added light takes no fog: fog would add its own colour where the light is zero.
  m.fog = false
  m.name = trim ? 'ufo-pure-light-trim' : 'ufo-pure-light'
  return m
}

function veiled(trim = false): THREE.Material {
  const m = new THREE.MeshPhysicalNodeMaterial({ color: trim ? 0x83b6cf : 0xdfe9f2, roughness: trim ? 0.35 : 0.16, metalness: 0, transparent: true, depthWrite: false, clearcoat: 0.6 })
  const f = float(1).sub(facing()).toVar()
  m.opacityNode = mix(float(trim ? 0.32 : 0.07), float(trim ? 0.86 : 0.72), pow(f, float(1.8)))
  const veil = mx_noise_float(positionLocal.mul(5).add(vec3(time.mul(0.03), 0, 0))).mul(0.5).add(0.5)
  m.emissiveNode = color(0xcfe4ff).mul(f.mul(veil).mul(0.08)).add(grazingFinish(0x8ac9ed, trim ? 0.2 : 0.11, trim))
  m.name = trim ? 'ufo-veiled-glass-trim' : 'ufo-veiled-glass'
  return m
}

function porcelain(): THREE.Material {
  const m = new THREE.MeshPhysicalNodeMaterial({ color: 0xeeebe4, roughness: 0.4, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.25 })
  m.emissiveNode = grazingFinish(0xffe0b8, 0.09, false)
  m.name = 'ufo-porcelain'
  return m
}

/**
 * Pearl shell (#630): warm white nacre under a clear coat. Concentric growth rings, broken by a
 * slow drift, give fine relief and a faint tide in the white; the thin film thickens toward the
 * silhouette so the rainbow gathers at the edges and the faces stay white.
 */
function pearlShell(): THREE.Material {
  const m = new THREE.MeshPhysicalNodeMaterial({
    color: 0xf4f0ea, roughness: 0.3, metalness: 0.04, clearcoat: 0.9, clearcoatRoughness: 0.1, iridescence: 1, iridescenceIOR: 1.3,
  })
  const p = positionLocal
  const wander = mx_noise_float(p.mul(3)).mul(0.6)
  const ringPath = p.xz.length().mul(92).add(wander.mul(6))
  // Rings fade before they alias, as the tool marks do.
  const rings = sin(ringPath).mul(float(1).sub(smoothstep(0.6, 2.4, ringPath.fwidth())))
  const grain = mx_noise_float(p.mul(24)).mul(0.25)
  m.normalNode = bumpNormal(rings.mul(0.5).add(grain), float(0.0022).mul(ufoParams.surfaceFinish.uniform))
  m.colorNode = mix(color(0xf6f2ec), color(0xe9eef4), rings.mul(0.5).add(0.5).mul(0.35))
  const edge = float(1).sub(facing()).pow(1.6)
  m.iridescenceThicknessNode = mix(float(120), float(560), edge.add(wander.mul(0.25)).clamp(0, 1))
  m.emissiveNode = grazingFinish(0xf3d9f0, 0.08, false)
  m.name = 'ufo-opal-pearl-shell'
  return m
}

/**
 * Opal facets (#630): milky white that seems lit from within. Opal's play of colour is drawn as
 * cells of cyan, rose and gold that wake toward grazing angles and shift as the view moves; thin
 * bright lines suggest fractures inside the stone. Opaque, so it costs no transmission pass.
 */
function opalFacets(): THREE.Material {
  const m = new THREE.MeshPhysicalNodeMaterial({ color: 0xeef1f5, roughness: 0.16, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06, sheen: 0.4, sheenColor: 0xdde8ff })
  const p = positionLocal
  const f = float(1).sub(facing()).toVar()
  const cell = mx_noise_float(p.mul(11).add(positionViewDirection.mul(0.35))).mul(0.5).add(0.5).toVar()
  const hue = mx_noise_float(p.mul(4.5).add(vec3(0, time.mul(0.02), 0))).mul(0.5).add(0.5).toVar()
  const fire = mix(mix(color(0x7fe3ff), color(0xff9ccd), smoothstep(0.25, 0.6, hue)), color(0xffd88a), smoothstep(0.6, 0.9, hue))
  const patches = smoothstep(0.58, 0.8, cell).mul(f.mul(0.8).add(0.2))
  const fracture = float(1).sub(smoothstep(0, 0.035, abs(mx_noise_float(p.mul(6.5))))).mul(0.35)
  m.colorNode = mix(color(0xf1f4f8), color(0xdfe6ee), f.mul(0.4))
  m.emissiveNode = fire.mul(patches.mul(0.22).mul(ufoParams.surfaceFinish.uniform)).add(color(0xe9f2ff).mul(fracture.mul(0.12))).add(grazingFinish(0xd8eaff, 0.06, false))
  m.normalNode = bumpNormal(fracture.mul(0.6).add(cell.mul(0.15)), float(0.0018))
  m.name = 'ufo-opal-facets'
  return m
}

/**
 * Satin sweep (#630): satin white brushed along the span. Fine lines run in the grain and the
 * thin film follows them, so the reflections break into narrow streaks of colour; a soft sheen
 * keeps the white warm where it faces away from the light.
 */
function satinSweep(): THREE.Material {
  const m = new THREE.MeshPhysicalNodeMaterial({
    color: 0xf2efe9, roughness: 0.46, metalness: 0.1, sheen: 0.6, sheenColor: 0xe9e0ff, sheenRoughness: 0.5, iridescence: 0.55, iridescenceIOR: 1.25,
  })
  const p = positionLocal
  const brushPath = p.z.mul(420).add(mx_noise_float(p.mul(vec3(2, 2, 40))).mul(3))
  const brush = sin(brushPath).mul(float(1).sub(smoothstep(0.6, 2.4, brushPath.fwidth())))
  const streak = mx_noise_float(p.mul(vec3(1.5, 1.5, 22))).mul(0.5).add(0.5)
  m.normalNode = bumpNormal(brush.mul(0.4), float(0.0016).mul(ufoParams.surfaceFinish.uniform))
  m.iridescenceThicknessNode = mix(float(180), float(620), streak)
  m.emissiveNode = grazingFinish(0xe8dcff, 0.07, false)
  m.name = 'ufo-opal-satin-sweep'
  return m
}

function satinTrim(name: string, base: number, rim: number, roughness: number, metalness: number) {
  const m = new THREE.MeshStandardNodeMaterial({ color: base, roughness, metalness })
  m.emissiveNode = grazingFinish(rim, 0.2, true)
  m.name = `ufo-${name}-trim`
  return m
}

function finishPair(hull: THREE.Material, trim: THREE.Material, kind: Parameters<typeof withPresence>[1] = 'opaque'): StyleMaterials {
  return { hull: withPresence(hull, kind), trim: withPresence(trim, kind) }
}

const BUILD: Record<CraftStyleId, () => StyleMaterials> = {
  'obsidian-mirror': () => finishPair(obsidian(), satinTrim('obsidian', 0x414e5c, 0xbed5e6, 0.42, 0.58)),
  'weathered-stone': () => finishPair(stone(), satinTrim('stone', 0x57473a, 0xd3b186, 0.64, 0.12)),
  'pearl-liquid-metal': () => finishPair(pearl(), satinTrim('pearl', 0x536479, 0x9fd9f3, 0.38, 0.65)),
  'pure-light': () => finishPair(pureLight(), pureLight(true), 'additive'),
  'veiled-glass': () => finishPair(veiled(), veiled(true), 'transparent'),
  porcelain: () => finishPair(porcelain(), satinTrim('porcelain', 0x54606e, 0xbcd7ea, 0.48, 0.12)),
  // Pale champagne and silver trims: no dark inlays on the friendly whites.
  'opal-pearl-shell': () => finishPair(pearlShell(), satinTrim('opal-pearl', 0xd8d2c8, 0xfff0e0, 0.34, 0.45)),
  'opal-facets': () => finishPair(opalFacets(), satinTrim('opal-facets', 0xd6dde6, 0xe8f4ff, 0.28, 0.35)),
  'opal-satin-sweep': () => finishPair(satinSweep(), satinTrim('opal-satin', 0xdcd6cc, 0xf1e6ff, 0.4, 0.4)),
}

export function styleMaterials(style: CraftStyleId): StyleMaterials {
  let s = cache.get(style)
  if (!s) { s = BUILD[style](); cache.set(style, s) }
  return s
}

export function sharedMaterials(): SharedMaterials {
  if (shared) return shared
  const vColour = attribute('color', 'vec3')
  const glow = new THREE.MeshBasicNodeMaterial()
  const breathe = sin(time.mul(0.7)).mul(0.12).add(0.88)
  const gp = presenceNodes()
  // Per-light level (`Craft.setLightLevels`) for bodies that are lights, such as orbs.
  const vLevel = attribute('aLevel', 'float')
  const bodyLevel = ufoParams.glowIntensity.uniform.mul(breathe).mul(vLevel).mul(float(1).add(gp.glow))
  glow.colorNode = vColour.mul(softLight(bodyLevel)).add(color(SEAM).mul(gp.seam.mul(0.42)))
  glow.opacityNode = gp.mask
  glow.alphaTest = 0.5
  glow.name = 'ufo-glow'

  // Halos: a hot pinpoint core and a soft halo that fades to nothing before its quad's edge.
  const halo = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  const aLight = attribute('aLight', 'vec4')
  const aTint = attribute('aTint', 'vec4')
  halo.positionNode = aLight.xyz
  halo.scaleNode = vec2(aLight.w, aLight.w).mul(ufoParams.haloReach.uniform)
  const hp = presenceNodes()
  const level = attribute('aLevel', 'float').toVarying('vHaloLevel')
  const pulse = sin(time.mul(1.4).add(aTint.w.mul(6.2832))).mul(0.2).add(0.8).mul(level).mul(hp.presence).mul(float(1).add(hp.glow)).toVarying('vPulse')
  const tint = aTint.xyz.toVarying('vTint')
  const q = uv().mul(2).sub(1)
  const r2 = dot(q, q)
  const reach = ufoParams.haloReach.uniform
  const core = exp(r2.mul(reach).mul(reach).mul(-2.2))
  const soft = pow(clamp(float(1).sub(r2), 0, 1), float(3)).mul(0.28)
  halo.colorNode = tint.mul(softLight(core.mul(1.2).add(soft).mul(pulse).mul(ufoParams.glowIntensity.uniform)))
  softenParticle(halo, .12)
  halo.name = 'ufo-halo'

  // An aura: brightest where it faces the camera, nothing at its silhouette.
  const aura = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  const shimmer = mx_noise_float(positionLocal.mul(3).add(vec3(0, time.mul(0.2), 0))).mul(0.25).add(0.75)
  aura.colorNode = vColour.mul(pow(facing(), float(2.6)).mul(0.6).mul(shimmer)).mul(ufoParams.glowIntensity.uniform).mul(presenceNodes().presence)
  aura.fog = false
  aura.name = 'ufo-aura'

  // The opening's light: a soft swirl, strongest in a band just inside the ring, zero at the rim.
  const disc = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })
  const dq = uv().mul(2).sub(1)
  const dr = dq.length()
  const ang = dq.y.atan(dq.x)
  const swirl = mx_noise_float(vec3(dr.mul(3).sub(time.mul(0.05)), ang.sin().mul(1.5), ang.cos().mul(1.5).add(time.mul(0.03)))).mul(0.5).add(0.5)
  const band = smoothstep(1, 0.82, dr).mul(float(0.22).add(smoothstep(0.15, 0.9, dr).mul(0.78)))
  disc.colorNode = vColour.mul(band.mul(swirl).mul(0.9)).mul(ufoParams.glowIntensity.uniform).mul(presenceNodes().presence)
  disc.fog = false
  disc.name = 'ufo-disc'

  // Cloud: soft lit sprites drifting slowly round the hull, lit from below by the craft.
  const cloud = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false })
  const aPuff = attribute('aPuff', 'vec4')
  const aSeed = attribute('aSeed', 'vec4')
  const turn = time.mul(aSeed.y.mul(0.006).add(0.004))
  const cs = turn.cos(), sn = turn.sin()
  cloud.positionNode = vec3(aPuff.x.mul(cs).sub(aPuff.z.mul(sn)), aPuff.y.add(sin(time.mul(0.05).add(aSeed.x.mul(6.28))).mul(aPuff.w.mul(0.05))), aPuff.x.mul(sn).add(aPuff.z.mul(cs)))
  cloud.scaleNode = vec2(aPuff.w, aPuff.w)
  cloud.rotationNode = aSeed.z.mul(6.28).add(time.mul(0.01))
  const cq = uv().mul(2).sub(1)
  // A gaussian body broken gently by slow, broad noise: neighbouring puffs melt into one bank
  // instead of reading as separate lumps (no threshold, so no edge anywhere inside a puff).
  const density = mx_fractal_noise_float(vec3(cq.mul(0.8), aSeed.x.mul(9).add(time.mul(0.012))), 2, 2, 0.5).mul(0.5).add(0.6)
  const fall = exp(dot(cq, cq).mul(-3.2)).sub(0.0408).max(0)
  const under = clamp(aSeed.w, 0, 1)
  const cloudTint = attribute('color', 'vec3').toVarying('vCloudTint')
  cloud.colorNode = vec4(mix(color(0xd8d4cc), cloudTint.mul(1.6), under.mul(0.6)), 1)
  cloud.opacityNode = clamp(fall.mul(density).mul(density), 0, 1).mul(0.5).mul(ufoParams.cloudDensity.uniform).mul(presenceNodes().presence)
  softenParticle(cloud, .7)
  cloud.name = 'ufo-cloud'

  shared = { glow, halo, aura, disc, cloud }
  return shared
}

export function disposeCraftMaterials(): void {
  for (const { hull, trim } of cache.values()) {
    hull.dispose()
    trim.dispose()
  }
  cache.clear()
  if (shared) for (const m of Object.values(shared)) (m as THREE.Material).dispose()
  shared = undefined
}
