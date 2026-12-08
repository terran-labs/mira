/**
 * A frozen sea: the Ice Moon's. When the world setting `world.seaFrozen` is on (defined by
 * the water's parameters; read here by id, so there is one flag and no import between the
 * lanes), the liquid queries treat the sea as absent and the sea is a sheet of ice instead:
 *  - a slab collider whose top is the sea level, slippery (friction SEA_ICE_FRICTION), over
 *    the same window of ground as the terrain's heightfield and moved with it;
 *  - the sea's meshes drawn with an ice material: pale floes, blue only in the cracks
 *    between them and in shadow, a little gloss.
 * Lakes and rivers inland stay liquid; only the sea freezes.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, abs, cameraPosition, color, dot, float, mix, mx_noise_float, positionWorld, vec2, vec3 } from 'three/tsl'
import { params } from '../../../shared/params'
import { longFrames } from '../../core/longFrames'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { COLLIDER_MARGIN } from './collider'
import type { TerrainData } from './generate'
import { SEA_ICE } from './palettes'
import { clipmapNodes } from '../water/clipmap'
import { ICE_SHARE, SNOW_TINT, useSubsurfaceLighting } from './surfaceLook'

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
    const extent = (data.resolution - 1 + 2 * COLLIDER_MARGIN) * data.cell
    return world.createCollider(
      RAPIER.ColliderDesc.cuboid(extent / 2, SLAB, extent / 2)
        .setTranslation(centreX, level - SLAB, centreZ)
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
export function createSeaIceMaterial(options: { clipmap?: boolean } = {}): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.4, metalness: 0 })
  // On the liquid clipmap (src/world/water/clipmap.ts) the vertices are cell indices: place
  // them, flat at the sea level. Ice has no waves.
  if (options.clipmap) {
    const grid = clipmapNodes()
    material.positionNode = vec3(grid.local.x, 0, grid.local.y)
  }
  const p = positionWorld.xz.toVar()
  const hermite = (x: THREE.Node<'float'>, e0: number, invSpan: number): THREE.Node<'float'> => {
    const t = (e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan)).clamp(0, 1).toVar()
    return t.mul(t).mul(float(3).sub(t.mul(2)))
  }
  const invHermite = (x: THREE.Node<'float'>, e1: number, invSpan: number): THREE.Node<'float'> =>
    float(1).sub(hermite(x, e1, invSpan))
  const at = (scale: number, salt: number) => mx_noise_float(vec3(p.x.mul(scale), float(salt), p.y.mul(scale)))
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
  const cracks = cracksAndGrain.x
  const grain = cracksAndGrain.y
  const floeCol = color(SEA_ICE.floe)
  const ridgeCol = color(new THREE.Color(SEA_ICE.floe).multiplyScalar(1.06))
  let ice = mix(color(SEA_ICE.old), floeCol, floeMix)
  ice = mix(ice, color(SEA_ICE.scour), scour.mul(0.75))
  ice = mix(ice, ridgeCol, ridge)
  material.colorNode = mix(ice.add(vec3(grain)), color(SEA_ICE.crack), cracks.mul(0.8))
  // Polished blue ice is smooth and catches the sun; ridges and cracks are rough.
  material.roughnessNode = mix(float(0.42), float(0.12), scour).add(ridge.mul(0.35)).add(cracks.mul(0.3))
  // Sea ice glows pale where the sun skims it (issue 430). Nothing with terrain.subsurfaceLook off.
  useSubsurfaceLighting(material, float(ICE_SHARE), SNOW_TINT, true)
  return material
}
