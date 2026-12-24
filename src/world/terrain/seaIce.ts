/**
 * A frozen sea: the Ice Moon's. When the world setting `world.seaFrozen` is on (defined by
 * the water's parameters; read here by id, so there is one flag and no import between the
 * lanes), the liquid queries treat the sea as absent and the sea is a sheet of ice instead:
 *  - a slab collider whose top is the sea level, slippery (friction SEA_ICE_FRICTION), over
 *    the same window of ground as the terrain's heightfield and moved with it;
 *  - the sea's meshes drawn with an ice material: pale floes, blue only in the cracks
 *    between them and in shadow, a little gloss.
 * Inland Alpine ice uses the same material and friction with its own clipped surfaces.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, abs, attribute, cameraPosition, color, dot, float, mix, positionLocal, positionWorld, select, smoothstep, uniform, vec2, vec3, vec4, wgslFn } from 'three/tsl'
import { enableF16, fastNoise3, useShaderF16 } from '../../core/shaderF16'
import { params } from '../../../shared/params'
import { longFrames } from '../../core/longFrames'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { COLLIDER_MARGIN } from './collider'
import type { TerrainData } from './generate'
import { SEA_ICE } from './palettes'
import { clipmapNodes } from '../water/clipmap'
import { ICE_SHARE, SNOW_TINT, useSubsurfaceLighting } from './surfaceLook'
import { SHORE_REACH, SHORE_ROUGHNESS, SHORE_SNOW } from './iceShore'
import { ZONE_WIND } from './elevationZones'
import { resolvedQualityProfile } from '../../core/quality'
import { shadeAt } from './seamShift'

/** Grip of a tyre or a body on the ice sheet: the heightfield's is 1. */
export const SEA_ICE_FRICTION = 0.06
/** Half the slab's thickness. Thick enough that nothing tunnels through it at speed. */
const SLAB = 2

let seaFrozenParam: ReturnType<typeof params.get> | undefined

/** True when the world's sea is frozen. */
export function seaFrozen(): boolean {
  if (!seaFrozenParam) seaFrozenParam = params.get('world.seaFrozen')
  return seaFrozenParam?.value === true
}

/**
 * The ice sheet's collider: a slab with its top at `level`, covering the same window as the
 * terrain's heightfield centred at (centreX, centreZ). Where the ground rises above the sea
 * the heightfield is on top; where it lies below, the ice is.
 */
export function createSeaIceCollider(world: RAPIER.World, data: TerrainData, centreX: number, centreZ: number, level: number): RAPIER.Collider {
  const spanStart = longFrames.start()
  try {
    longFrames.event('terrain.collider.ice')
    const cx = Number.isFinite(centreX) ? centreX : 0
    const cz = Number.isFinite(centreZ) ? centreZ : 0
    const y = Number.isFinite(level) ? level : 0
    const extent = (data.resolution - 1 + 2 * COLLIDER_MARGIN) * data.cell
    return world.createCollider(
      RAPIER.ColliderDesc.cuboid(extent / 2, SLAB, extent / 2)
        .setTranslation(cx, y - SLAB, cz)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(SEA_ICE_FRICTION),
    )
  } finally {
    longFrames.end('terrain.collider.ice', spanStart)
  }
}


/**
 * The ice sheet's look, from the driver's seat to the horizon. All generated from world
 * position, no textures:
 *  - floes a few hundred metres across in two whites, the older ice greyer;
 *  - wind-scoured patches of polished blue ice, smoother, so the sun glints off them;
 *  - pressure ridges: bright, rough bands where floes met, tens of metres apart;
 *  - cracks at three scales, the finest a few metres apart, blue, fading with distance
 *    before they could shimmer.
 * Flat and opaque. Drawn on the sea's own meshes, so it follows the window, the apron to the
 * horizon and the planet's curve exactly as the sea does.
 */
const _oldC = new THREE.Color(SEA_ICE.old)
const _floeC = new THREE.Color(SEA_ICE.floe)
const _scourC = new THREE.Color(SEA_ICE.scour)
const _ridgeC = new THREE.Color(SEA_ICE.floe).multiplyScalar(1.06)
const _crackC = new THREE.Color(SEA_ICE.crack)

const seaIceBlendF16 = wgslFn(`
fn seaIceBlendF16(floeMixIn: f32, scourIn: f32, ridgeIn: f32, cracksIn: f32, grainIn: f32) -> vec4<f32> {
  let oldC = vec3<f16>(${_oldC.r.toFixed(5)}h, ${_oldC.g.toFixed(5)}h, ${_oldC.b.toFixed(5)}h);
  let floeC = vec3<f16>(${_floeC.r.toFixed(5)}h, ${_floeC.g.toFixed(5)}h, ${_floeC.b.toFixed(5)}h);
  let scourC = vec3<f16>(${_scourC.r.toFixed(5)}h, ${_scourC.g.toFixed(5)}h, ${_scourC.b.toFixed(5)}h);
  let ridgeC = vec3<f16>(${_ridgeC.r.toFixed(5)}h, ${_ridgeC.g.toFixed(5)}h, ${_ridgeC.b.toFixed(5)}h);
  let crackC = vec3<f16>(${_crackC.r.toFixed(5)}h, ${_crackC.g.toFixed(5)}h, ${_crackC.b.toFixed(5)}h);
  let scour = f16(scourIn);
  let ridge = f16(ridgeIn);
  let cracks = f16(cracksIn);
  var ice = mix(oldC, floeC, f16(floeMixIn));
  ice = mix(ice, scourC, scour * 0.75h);
  ice = mix(ice, ridgeC, ridge);
  let col = mix(ice + vec3<f16>(f16(grainIn)), crackC, cracks * 0.8h);
  let rough = mix(0.42h, 0.12h, scour) + ridge * 0.35h + cracks * 0.3h;
  return vec4<f32>(vec3<f32>(col), f32(rough));
}
`)

export function createSeaIceMaterial(options: { clipmap?: boolean } = {}): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.4, metalness: 0 })
  material.name = 'sea-ice'
  material.customProgramCacheKey = () => 'sea-ice'
  // Uniform-branch clipmap vs plain mesh geometry so the sea-ice horizon apron and clipmap rings
  // share one vertex/fragment program and WebGPU pipeline instead of compiling two ~39 KB copies.
  const isClipmap = uniform(options.clipmap ? 1 : 0)
  const grid = clipmapNodes()
  material.positionNode = select(isClipmap.greaterThan(0.5), vec3(grid.local.x, 0, grid.local.y), positionLocal)
  const p = positionWorld.xz.toVar()
  const hermite = (x: THREE.Node<'float'>, e0: number, invSpan: number): THREE.Node<'float'> =>
    smoothstep(e0, e0 + 1 / invSpan, x)
  const invHermite = (x: THREE.Node<'float'>, e1: number, invSpan: number): THREE.Node<'float'> =>
    float(1).sub(hermite(x, e1, invSpan))
  const at = (scale: number, salt: number) => fastNoise3(vec3(p.x.mul(scale), float(salt), p.y.mul(scale)))
  // How far away: fine detail fades out by 160 m, before it is smaller than a pixel; evaluate per vertex.
  const near = Fn(() => {
    const out = float(0).toVar()
    const dVec = positionWorld.sub(cameraPosition)
    const d2 = dot(dVec, dVec).toVar()
    If(d2.lessThan(25600), () => {
      If(d2.greaterThan(1600), () => {
        out.assign(invHermite(d2.sqrt(), 40, 1 / 120))
      }).Else(() => {
        out.assign(1)
      })
    })
    return out
  })().toVarying('vIceNear')
  const floeMix = Fn(() => {
    const f = at(0.006, 0.5).toVar()
    const out = float(0).toVar()
    If(f.greaterThan(-0.4), () => {
      If(f.lessThan(0.4), () => { out.assign(hermite(f, -0.4, 1.25)) }).Else(() => { out.assign(1) })
    })
    return out
  })()
  // Exact range bounds for secondary noise octaves (mx_noise_float in [-1, 1]):
  // skip fine warp/detail octaves where the coarse octave alone determines 0 or 1.
  const scour = Fn(() => {
    const a = at(0.018, 5.2).toVar()
    const out = float(0).toVar()
    // Exact range bounds for secondary octave (mx_noise_float in [-1, 1]):
    // a <= -0.15 => always 0; a >= 0.70 => always 1; evaluate fine noise + smoothstep only in between.
    If(a.greaterThan(-0.151), () => {
      If(a.lessThan(0.701), () => {
        const s = a.add(at(0.07, 6.1).mul(0.3)).toVar()
        If(s.greaterThan(0.15), () => {
          If(s.lessThan(0.4), () => { out.assign(hermite(s, 0.15, 4)) }).Else(() => { out.assign(1) })
        })
      }).Else(() => {
        out.assign(1)
      })
    })
    return out
  })().toVar()
  const ridge = Fn(() => {
    const a = at(0.011, 2.4).toVar()
    const out = float(0).toVar()
    If(abs(a).lessThan(0.261), () => {
      const d = abs(a.add(at(0.05, 4.4).mul(0.2))).toVar()
      If(d.lessThan(0.06), () => { out.assign(invHermite(d, 0, 1 / 0.06).mul(0.8)) })
    })
    return out
  })().toVar()
  // River and pool vertices are in terrain coordinates, including when
  // their mesh wraps. Only frozen spring meshes carry a sheltered reach.
  // Reset both uniforms on every draw since the sea shares this material.
  const none = new THREE.Vector4()
  const outlet = uniform(none.clone()).onObjectUpdate(({ object }) => object?.userData.iceOutlet ?? none)
  const bounds = uniform(none.clone()).onObjectUpdate(({ object }) => object?.userData.iceBounds ?? none)
  const distance = Fn(() => {
    const d = float(2).toVar()
    If(bounds.z.greaterThan(0), () => {
      const delta = positionLocal.xz.sub(outlet.xy)
      const along = dot(delta, outlet.zw)
      const across = abs(dot(delta, vec2(outlet.w.negate(), outlet.z)))
      d.assign(bounds.x.sub(along).max(along.sub(bounds.y)).max(across.sub(bounds.z)))
    })
    return d
  })().toVarying('vIceOutletDistance')
  // Ice under a spring's roof lies in the cave's shade. Lit as open floe it showed through the
  // mouth as a flat white disc, brighter than the snow outside (#819, Ice 7). `bounds.w` is where
  // the roof begins along the outlet; zero on every other mesh.
  const roofShade = Fn(() => {
    const shade = float(0).toVar()
    If(bounds.w.greaterThan(0), () => {
      const along = dot(positionLocal.xz.sub(outlet.xy), outlet.zw)
      shade.assign(smoothstep(bounds.w.sub(2), bounds.w.add(5), along))
    })
    return shade
  })().toVarying('vIceRoofShade')
  // Pack all three crack scales and near grain into one Fn so saturated primary/secondary cracks
  // short-circuit finer crack scales that cannot win max().
  const cracksAndGrain = Fn(() => {
    const c = float(0).toVar()
    const g = float(0).toVar()
    const a1 = at(0.009, 3.7).toVar()
    If(abs(a1).lessThan(0.211), () => {
      const d1 = abs(a1.add(at(0.045, 4.7).mul(0.18))).toVar()
      If(d1.lessThan(0.03), () => { c.assign(invHermite(d1, 0, 1 / 0.03)) })
    })
    If(c.lessThan(0.8), () => {
      const a2 = at(0.045, 8.3).toVar()
      If(abs(a2).lessThan(0.206), () => {
        const d2 = abs(a2.add(at(0.225, 9.3).mul(0.18))).toVar()
        If(d2.lessThan(0.025), () => {
          const c2 = invHermite(d2, 0, 40).mul(0.8).toVar()
          If(c2.greaterThan(c), () => { c.assign(c2) })
        })
      })
    })
    const n = near.toVar()
    If(n.greaterThan(0.001), () => {
      const maxNearCrack = n.mul(0.7).toVar()
      If(c.lessThan(maxNearCrack), () => {
        const a3 = at(0.16, 11.9).toVar()
        If(abs(a3).lessThan(0.211), () => {
          const d3 = abs(a3.add(at(0.8, 12.9).mul(0.18))).toVar()
          If(d3.lessThan(0.03), () => {
            const c3 = invHermite(d3, 0, 1 / 0.03).mul(maxNearCrack).toVar()
            If(c3.greaterThan(c), () => { c.assign(c3) })
          })
        })
      })
      g.assign(at(0.9, 1.3).mul(0.035).mul(n))
    })
    // Under a spring's roof the sea's wandering blue cracks are left out: on the dark ice there
    // they showed as black rivers behind the white fractures drawn for it below.
    return vec2(c.mul(smoothstep(0, 2, distance)).mul(float(1).sub(roofShade)), g)
  })().toVar()
  const grain = cracksAndGrain.y
  const shore = attribute('iceShore', 'vec2')
  // The last participating sea ring fades out as it collapses onto the
  // offshore grid. Inland shores stay visible in the high orbit camera.
  const strength = select(isClipmap.greaterThan(0.5),
    float(1).sub(smoothstep(4, 8, grid.fadeCell)), float(1)).toVarying('vIceShoreFade')
  const mobile = resolvedQualityProfile() === 'mobile'
  const margin = Fn(() => {
    const out = vec3(0).toVar()
    const d = shore.x.mul(SHORE_REACH).max(0).toVar()
    If(d.lessThan(6).and(strength.greaterThan(0)), () => {
      const q = shadeAt(positionWorld).xz
      const u = dot(q, vec2(...ZONE_WIND)), v = dot(q, vec2(-ZONE_WIND[1], ZONE_WIND[0]))
      const gust = fastNoise3(vec3(u.mul(0.125), v.mul(0.36), 14.5)).toVar()
      // The existing grain already fades with distance. Avoid a second
      // close noise octave on phones and beyond the near detail range.
      const fleck = grain.mul(13).toVar()
      if (!mobile) If(near.greaterThan(0), () => {
        fleck.addAssign(fastNoise3(vec3(q.mul(5.3), 31.7)).mul(near).mul(0.38))
      })
      // Long wind streaks survive the loss of near grain in the orbit view.
      // Break the edge over tens of metres, independently of the bank slope.
      const tongue = float(0).toVar()
      If(isClipmap.lessThan(0.5), () => {
        const drift = fastNoise3(vec3(u.mul(0.043), v.mul(0.118), 68.7))
        tongue.assign(smoothstep(-0.32, 0.38, drift.add(shore.y.mul(0.26))))
      })
      const width = shore.y.mul(3.3).add(gust.mul(5.2)).add(fleck.mul(1.7)).add(1.3)
        .add(tongue.mul(3)).clamp(0.25, 5.8).toVar()
      const cover = shore.y.mul(0.7).add(0.3).max(tongue)
      const powder = float(1).sub(smoothstep(width.mul(0.23), width, d)).mul(cover)
      const frostWidth = gust.mul(2.3).add(fleck).add(1.45).add(tongue.mul(2.3)).clamp(0.32, 4.9)
      const frost = float(1).sub(smoothstep(0.08, frostWidth, d))
      const contact = float(1).sub(smoothstep(0.06, 0.62, d))
      out.assign(vec3(frost, powder.max(contact), fleck.mul(float(1).sub(contact))).mul(strength))
    })
    return out
  })().toVar()
  const burial = margin.x.max(margin.y).toVar()
  // Bare ice under a spring's roof keeps its cracks: no drift covers them there, and without
  // them the pool is a blank sheet.
  const cracks = cracksAndGrain.x.mul(mix(float(1).sub(burial).pow2(), float(1), roofShade))
  const iceSurface = (Fn((_: unknown[], builder: THREE.NodeBuilder) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return seaIceBlendF16({ floeMixIn: floeMix, scourIn: scour, ridgeIn: ridge, cracksIn: cracks, grainIn: grain })
    }
    const floeCol = color(SEA_ICE.floe)
    const ridgeCol = color(new THREE.Color(SEA_ICE.floe).multiplyScalar(1.06))
    let ice = mix(color(SEA_ICE.old), floeCol, floeMix)
    ice = mix(ice, color(SEA_ICE.scour), scour.mul(0.75))
    ice = mix(ice, ridgeCol, ridge)
    const col = mix(ice.add(vec3(grain)), color(SEA_ICE.crack), cracks.mul(0.8))
    const rough = mix(float(0.42), float(0.12), scour).add(ridge.mul(0.35)).add(cracks.mul(0.3))
    return vec4(col, rough)
  })() as THREE.Node<'vec4'>).toVar()
  const cloudy = vec3(0.58, 0.72, 0.83).add(margin.z.mul(0.17))
  const packed = vec3(...SHORE_SNOW).add(margin.z.mul(0.105))
  // No snow drifts in under the roof either: there the pool is bare dark ice, glossy enough to
  // carry the mouth's light, where the drifted shore snow read as a grey paper disc.
  const open = mix(mix(iceSurface.xyz, cloudy, margin.x), packed, margin.y)
  // The sea's cracks are tens of metres apart, so a spring's pool ten metres across was a blank
  // sheet from inside (#819, Ice 7: with the roof hidden the whole pool held two of them, faint).
  // Under the roof the ice is clear black ice, and what shows is what such ice shows:
  //  - a few long fractures, nearly straight, about three metres apart, running right across;
  //  - younger ones at a steep angle that stop where they meet an older one (a T, never a closed
  //    cell), and short branches off the old ones that fade out;
  //  - each crack as a white sheet standing in the ice: a line with one soft side, wider the
  //    lower the eye, that slides as the eye moves;
  //  - clusters of small white bubbles frozen under the surface between them (the desktop's);
  //  - the mouth's daylight mirrored along the floor.
  // All of it inside the roof's shade: the open sea and lakes run none of it.
  const underRoof = (Fn(() => {
    const out = vec4(0).toVar()
    If(roofShade.greaterThan(0.001), () => {
      const ray = positionWorld.sub(cameraPosition).toVar()
      const range = ray.length().max(0.01).toVar()
      const sink = ray.y.abs().max(range.mul(0.22)).toVar()
      // Metres across the ice the eye's ray travels for each metre it sinks, bent toward the vertical.
      const lean = ray.xz.div(sink).mul(0.7).toVar()
      // A pixel's reach along the ice at this range and angle (m). A line thinner than it is
      // widened to it and dimmed, so nothing shimmers down the tunnel.
      const pixel = range.mul(range).div(sink).mul(0.0016).toVar()
      const tone = fastNoise3(vec3(p.x.mul(0.27), float(41.7), p.y.mul(0.27))).toVar()
      const sway = fastNoise3(vec3(p.x.mul(0.16), float(17.3), p.y.mul(0.16))).toVar()
      // Measured from the spring's outlet, so line numbers stay small enough to hash exactly.
      const delta = positionLocal.xz.sub(outlet.xy).toVar()
      const chance = (a: THREE.Node<'float'>, b: THREE.Node<'float'>, salt: number): THREE.Node<'float'> =>
        a.mul(127.1).add(b.mul(311.7)).add(salt).sin().mul(43758.5453).fract()
      // One family of cracks: lines about `spacing` metres apart across the heading `angle`,
      // swayed a little. Each line has its own place in its lane and its own slight slant, so no
      // two run parallel and the gaps are uneven (evenly spaced they read as a map's graticule).
      // `off` is the signed distance to the nearest (m), `id` which line that is, `strip` which
      // gap between two lines the point is in and `along` how far past the line behind it (lanes).
      const family = (angle: number, spacing: number, bend: THREE.Node<'float'>, salt: number) => {
        const normal = vec2(Math.cos(angle), Math.sin(angle))
        const u = dot(delta, normal).div(spacing).add(bend).toVar()
        const v = dot(delta, vec2(-Math.sin(angle), Math.cos(angle))).div(spacing).toVar()
        const id = u.add(0.5).floor().toVar()
        const turn = chance(id, float(salt), 7.9).toVar()
        // Straight runs a few metres long with a slight kink between them, each line's own.
        const kink = v.mul(0.9).add(turn.mul(7)).fract().sub(0.5).abs().sub(0.25).mul(0.22)
        // Held inside its lane, so the nearest line is always this one and none cross.
        const shift = chance(id, float(salt), 3.3).sub(0.5).mul(0.5)
          .add(turn.sub(0.5).mul(0.16).mul(v)).add(kink).clamp(-0.38, 0.38)
        const s = u.sub(id).sub(shift).toVar()
        const behind = s.lessThan(0).toFloat().toVar()
        return { normal, id, strip: id.sub(behind).toVar(), along: s.add(behind), off: s.mul(spacing).toVar() }
      }
      const line = (off: THREE.Node<'float'>, width: THREE.Node<'float'> | number): THREE.Node<'float'> => {
        const w = pixel.mul(1.5).max(width).toVar()
        return float(1).sub(smoothstep(0, w, off.abs())).mul((typeof width === 'number' ? float(width) : width).div(w).pow(0.4))
      }
      // The old fractures run unbroken, some hairlines and some a thumb wide. A younger one
      // exists only between two of them, so it ends on them; branches leave an old one about a
      // metre apart and die before the next, so the ice at the driver's feet is never bare.
      const old = family(0.35, 3.1, sway.mul(0.18), 1)
      const young = family(1.62, 3.9, tone.mul(0.2), 2)
      const branch = family(-0.62, 1.0, sway.mul(0.2), 3)
      // Fewer than half the young ones exist: every lane filled read as a lattice.
      const youngHere = chance(young.id, old.strip, 1.7).greaterThan(0.6).toFloat().toVar()
      // Branches are for the ice near the eye and fade with range, so none appears at once.
      const branchHere = chance(branch.id, old.strip, 9.2).greaterThan(0.5).toFloat()
        .mul(float(1).sub(smoothstep(0.1, 0.85, old.along)))
        .mul(float(1).sub(smoothstep(5, 9, range))).toVar()
      // Three widths of old fracture: a hairline, a finger and a thumb.
      const oldWidth = chance(old.id, float(1), 5.1).mul(3).floor().mul(0.012).add(0.01).toVar()
      const top = line(old.off, oldWidth).mul(tone.mul(0.25).add(0.75))
        .max(line(young.off, 0.016).mul(youngHere).mul(0.85))
        .max(line(branch.off, 0.009).mul(branchHere).mul(0.7)).toVar()
      // A crack is a sheet going 0.9 m down. The eye's ray through this point of the surface
      // meets it at the depth where the ray has crossed the distance to the crack: brightest just
      // under the line, gone at the sheet's foot. One divide a family and no second lookup, so a
      // phone draws it too; seen along a crack the sheet is edge on and narrows to the line.
      const sheet = (f: { normal: THREE.Node<'vec2'>; off: THREE.Node<'float'> }): THREE.Node<'float'> => {
        const across = dot(lean, f.normal).toVar()
        const depth = f.off.negate().mul(across.sign()).div(across.abs().max(0.02)).toVar()
        // Seen at a glancing angle a 0.9 m sheet would smear metres across the floor (a pale wedge
        // like folded paper): its veil is held to a hand's width or two of surface.
        const reach = float(0.35).div(across.abs().max(0.02)).min(0.9)
        return depth.greaterThan(0).toFloat().mul(float(1).sub(smoothstep(0, reach, depth)).pow2())
      }
      const sheets = sheet(old).max(sheet(young).mul(youngHere).mul(0.8)).toVar()
      const bubbles = float(0).toVar()
      if (!mobile) {
        // Bubbles are a centimetre or two across, in clusters, a hand's depth down.
        If(range.lessThan(6), () => {
          const q = p.add(lean.mul(0.07))
          const cluster = smoothstep(0.2, 0.5, fastNoise3(vec3(q.x.mul(0.6), float(63.1), q.y.mul(0.6))))
          const dots = smoothstep(0.5, 0.6, fastNoise3(vec3(q.x.mul(70), float(77.7), q.y.mul(70))))
          bubbles.assign(cluster.mul(dots).mul(float(1).sub(smoothstep(3, 6, range))))
        })
      }
      // The mouth's light: the eye's ray mirrored off the flat ice and followed to the mouth's
      // plane. It shows where that lands inside the opening, strongest at a glancing angle.
      const glint = float(0).toVar()
      const heading = ray.xz.div(range)
      const toMouth = dot(heading, outlet.zw).negate().toVar()
      If(toMouth.greaterThan(0.05), () => {
        const reach = dot(delta, outlet.zw).sub(bounds.w).max(0).div(toMouth).toVar()
        const up = ray.y.abs().div(range).toVar()
        const side = dot(delta, vec2(outlet.w.negate(), outlet.z))
          .add(dot(heading, vec2(outlet.w.negate(), outlet.z)).mul(reach)).add(tone.mul(0.8)).abs()
        const fresnel = float(1).sub(up).pow(5).mul(0.98).add(0.02)
        glint.assign(fresnel.mul(float(1).sub(smoothstep(1, 3.2, side))).mul(float(1).sub(smoothstep(1.5, 4, up.mul(reach)))))
      })
      const body = iceSurface.xyz.mul(vec3(0.05, 0.1, 0.17)).mul(tone.mul(0.3).add(0.9))
      const veils = vec3(0.62, 0.8, 0.92).mul(top.mul(0.8))
        .add(vec3(0.3, 0.5, 0.66).mul(sheets.mul(0.6)))
        .add(vec3(0.5, 0.66, 0.8).mul(bubbles.mul(0.4)))
      const light = vec3(0.6, 0.76, 0.92).mul(glint.mul(0.55)).mul(float(1).sub(top.mul(0.6)))
      out.assign(vec4(body.add(veils).add(light), iceSurface.w.mul(0.6).add(top.mul(0.3))))
    })
    return out
  })() as THREE.Node<'vec4'>).toVar()
  material.colorNode = mix(open, underRoof.xyz, roofShade)
  // Polished blue ice is smooth and catches the sun; ridges and cracks are rough.
  material.roughnessNode = mix(mix(iceSurface.w, mix(0.43, SHORE_ROUGHNESS, margin.y), burial), underRoof.w, roofShade)
  // Sea ice glows pale where the sun skims it (issue 430). Nothing with terrain.subsurfaceLook off.
  useSubsurfaceLighting(material, float(ICE_SHARE), SNOW_TINT, true)
  return material
}
