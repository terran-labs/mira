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
import { Fn, If, Loop, abs, attribute, cameraPosition, color, dot, float, mix, positionLocal, positionWorld, select, smoothstep, uniform, uniformArray, vec2, vec3, vec4, wgslFn } from 'three/tsl'
import { enableF16, fastNoise3, useShaderF16 } from '../../core/shaderF16'
import { params } from '../../../shared/params'
import { longFrames } from '../../core/longFrames'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { COLLIDER_MARGIN, createGridCollider } from './collider'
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
 *
 * With open leads (`iceTops`, seaLeads.ts, #892) the ice is instead a heightfield of those heights
 * on the terrain's own grid and window: the sea level on solid ice, shelving down at each lead's
 * edge and below the bed where the water is open, so a vehicle floats in the lead and drives out up
 * the shelf.
 */
export function createSeaIceCollider(world: RAPIER.World, data: TerrainData, centreX: number, centreZ: number, level: number,
  iceTops?: Float32Array): RAPIER.Collider {
  const spanStart = longFrames.start()
  try {
    longFrames.event('terrain.collider.ice')
    if (iceTops) return createGridCollider(world, data, iceTops, centreX, centreZ, SEA_ICE_FRICTION)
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
 * Open leads (#892) for the ice's look: the capsules nearest the camera, already shifted to the
 * image of the wrapping tile nearest it, as uniforms. No texture: the ice reads no texture at all
 * (#813, tests/water/frozen-shore-813.test.ts). The edge distance is evaluated exactly per
 * fragment over at most LEAD_SLOTS capsules, so the rim is smooth at any distance.
 *
 * LEAD_SLOTS holds every capsule a world plans at the default shape (39 on seed 373048), so at the
 * defaults nothing is ever left out and nothing pops. Turned up past that, the farthest capsules
 * drop out: each slot carries a weight that falls from 1 to 0 over the last FADE_BAND metres before
 * the range of the farthest one kept, so a lead fades away into plain ice at range instead of
 * vanishing when the set changes.
 */
export const LEAD_SLOTS = 48
/** Metres over which a lead at the edge of the kept set fades into plain ice. */
const FADE_BAND = 150
const leadEnds = uniformArray(Array.from({ length: LEAD_SLOTS }, () => new THREE.Vector4()), 'vec4')
const leadRadii = uniformArray(Array.from({ length: LEAD_SLOTS }, () => new THREE.Vector4()), 'vec4')
const leadCount = uniform(0, 'int')
const leadShelf = uniform(10)
const slotScratch: { d: number; c: number; ox: number; oz: number }[] = []
const byDistance = (a: { d: number }, b: { d: number }): number => a.d - b.d

/**
 * Point the ice's lead uniforms at the capsules nearest (camX, camZ): call once a frame (cheap: one
 * pass over the plan's capsules). `caps` is [ax, az, bx, bz, outer radius] runs; an empty array shows none.
 */
export function updateSeaLeadSlots(caps: Float64Array, shelf: number, size: number, camX: number, camZ: number): void {
  const n = caps.length / 5
  // Entries are kept and reused, so a frame allocates nothing once the plan's size is reached.
  while (slotScratch.length < n) slotScratch.push({ d: 0, c: 0, ox: 0, oz: 0 })
  for (let c = 0; c < n; c++) {
    const k = c * 5, mx = (caps[k] + caps[k + 2]) / 2, mz = (caps[k + 1] + caps[k + 3]) / 2
    const ox = size > 0 ? size * Math.round((camX - mx) / size) : 0, oz = size > 0 ? size * Math.round((camZ - mz) / size) : 0
    const dx = mx + ox - camX, dz = mz + oz - camZ
    const e = slotScratch[c]
    e.d = dx * dx + dz * dz; e.c = c; e.ox = ox; e.oz = oz
  }
  const live = slotScratch.length === n ? slotScratch : slotScratch.slice(0, n)
  if (n > LEAD_SLOTS) live.sort(byDistance)
  const count = Math.min(LEAD_SLOTS, n)
  // Range of the farthest kept capsule, when some are left out; with all kept, nothing fades.
  const reach = n > LEAD_SLOTS ? Math.sqrt(live[LEAD_SLOTS].d) : Infinity
  const ends = leadEnds.array as THREE.Vector4[], radii = leadRadii.array as THREE.Vector4[]
  for (let i = 0; i < count; i++) {
    const { c, ox, oz } = live[i], k = c * 5
    ends[i].set(caps[k] + ox, caps[k + 1] + oz, caps[k + 2] + ox, caps[k + 3] + oz)
    const d = Math.sqrt(live[i].d)
    const fade = reach === Infinity ? 1 : Math.min(1, Math.max(0, (reach - d) / FADE_BAND))
    radii[i].set(caps[k + 4], fade * fade * (3 - 2 * fade), 0, 0)
  }
  leadCount.value = count
  leadShelf.value = shelf > 0 ? shelf : 10
}

/** Signed distance to the nearest lead's outer shelf edge in the slots, metres (+ on the ice; 48 with none near). */
const leadEdge = Fn(([p]: [THREE.Node<'vec2'>]) => {
  const best = float(48).toVar()
  Loop(leadCount, ({ i }: { i: THREE.Node<'int'> }) => {
    const e = leadEnds.element(i) as unknown as THREE.Node<'vec4'>
    const a = e.xy, ab = e.zw.sub(a)
    const ap = p.sub(a)
    const t = dot(ap, ab).div(dot(ab, ab).max(1e-6)).clamp(0, 1)
    const r = leadRadii.element(i) as unknown as THREE.Node<'vec4'>
    // A capsule fading out at the edge of the kept set reads as plain ice by its weight's fall (r.y).
    const d = mix(float(48), ap.sub(ab.mul(t)).length().sub(r.x), r.y)
    best.assign(best.min(d))
  })
  return best
})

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
    return vec2(c, g)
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
  const cracks = cracksAndGrain.x.mul(float(1).sub(burial).pow2())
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
  const iceColour = mix(mix(iceSurface.xyz, cloudy, margin.x), packed, margin.y)
  const iceRough = mix(iceSurface.w, mix(0.43, SHORE_ROUGHNESS, margin.y), burial)
  // Open leads (#892): the signed distance to a lead's outer shelf edge, metres (+ on the ice).
  // Inside: the submerged shelf of pale ice going blue and then black as it drops away, under calm
  // glassy water. At the edge: a thin dark wet line, and on the ice a few metres of brash and snow
  // piled along the lip, broken up by the ice's own grain so the rim is never a clean cut-out.
  const sd = leadEdge(positionWorld.xz).add(grain.mul(18)).toVar()
  const sunk = smoothstep(0, leadShelf.negate(), sd).toVar()
  const wetWater = float(1).sub(smoothstep(-0.6, 0.15, sd)).toVar()
  const shelfCol = mix(vec3(0.42, 0.62, 0.7), vec3(0.008, 0.026, 0.045), sunk.mul(sunk).mul(0.6).add(sunk.mul(0.4)))
  const wetLine = float(1).sub(smoothstep(0.15, 0.9, sd)).mul(smoothstep(-0.6, 0.15, sd))
  const lip = smoothstep(0.4, 1.4, sd).mul(float(1).sub(smoothstep(2.5, 6, sd)))
  const onIce = mix(mix(iceColour, vec3(...SHORE_SNOW).mul(1.04), lip.mul(0.75)), vec3(0.3, 0.38, 0.44), wetLine.mul(0.8))
  material.colorNode = mix(onIce, shelfCol, wetWater)
  // Polished blue ice is smooth and catches the sun; ridges and cracks are rough. Open water is glassy.
  material.roughnessNode = mix(mix(iceRough, float(0.62), lip.mul(0.6)), float(0.04), wetWater)
  // Sea ice glows pale where the sun skims it (issue 430); open water does not. Nothing with terrain.subsurfaceLook off.
  useSubsurfaceLighting(material, float(ICE_SHARE).mul(float(1).sub(wetWater)), SNOW_TINT, true)
  return material
}
