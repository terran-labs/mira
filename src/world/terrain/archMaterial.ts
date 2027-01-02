/**
 * Shared opaque procedural architectural solid material and primitive Rapier collider
 * builder. Extracted from `MonumentSystem.ts` so `MaterializationPad`, `MoonMarker`,
 * `SunkenStructures`, and `WorldArch` do not pull `MonumentSystem` or `monumentShapes.ts`
 * into the startup bundle.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, abs, atan, attribute, float, fract, length, max, mix, modelPosition, normalWorld, positionGeometry, positionLocal, positionView, positionWorld, sin, uniform, vec2, vec3, vec4, wgslFn } from 'three/tsl'
import { enableF16, fastNoise3 as mx_noise_float, useShaderF16 } from '../../core/shaderF16'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { GROUP_ALL, GROUP_TERRAIN, RAMP_DECK_GROUPS, RAPIER, groups } from '../../core/physics'
import { params } from '../../../shared/params'
import { glacialDetailMask } from '../sky/glacialOrbitNodes'
import { applyCurve } from '../curve'
import { conduitGlow, wakeFlare } from './bioGlow'
import { PAD_DECK_RADIUS } from './roadConstants'
import { worldSeaKind } from './settings'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import type { MonumentCollider } from './monumentShapes'

/** Matching `GLACIAL_ICE` in `monumentShapes.ts` (avoid static import of shape builders). */
const GLACIAL_ICE = 2

const hermite = (x: THREE.Node<'float'>, lo: number | THREE.Node<'float'>, invSpan: number): THREE.Node<'float'> => {
  const shifted = lo === 0 ? x : x.sub(lo)
  const u = (invSpan === 1 ? shifted : shifted.mul(invSpan)).clamp(0, 1).toVar()
  return u.mul(u).mul(float(3).sub(u.mul(2)))
}
const invHermite = (x: THREE.Node<'float'>, lo: number | THREE.Node<'float'>, invSpan: number): THREE.Node<'float'> =>
  float(1).sub(hermite(x, lo, invSpan))

const monumentPadColRoughF16 = wgslFn(`
fn monumentPadColRoughF16(inlayIn: f32, trimIn: f32, grainIn: f32, fxIn: vec3<f32>) -> vec4<f32> {
  let inlay = f16(inlayIn);
  let trim = f16(trimIn);
  let grain = f16(grainIn);
  let deck = mix(vec3<f16>(0.11h, 0.13h, 0.16h), vec3<f16>(0.22h, 0.25h, 0.29h), trim) * (grain + 1.0h);
  let col = mix(deck, vec3<f16>(fxIn), inlay * 0.45h);
  let rough = mix(0.76h, 0.28h, max(trim, inlay)) + grain * 0.5h;
  return vec4<f32>(vec3<f32>(col), f32(rough));
}
`)

const monumentStoneFinishF16 = wgslFn(`
fn monumentStoneFinishF16(
  vColIn: vec3<f32>, mottleIn: f32, streakIn: f32, depositIn: f32, detailIn: f32,
  jointIn: f32, bandIn: f32, groundAoIn: f32, polishIn: f32
) -> vec4<f32> {
  let mottle = f16(mottleIn);
  let detail = f16(detailIn);
  let shade = (mottle + f16(streakIn) + f16(depositIn) * detail + 1.0h)
    * (1.0h - f16(jointIn) * detail) * (1.0h - f16(bandIn) * detail) * f16(groundAoIn);
  let col = vec3<f16>(vColIn) * shade;
  let rough = mix(0.86h, 0.11h, f16(polishIn)) + mottle * 0.5h;
  return vec4<f32>(vec3<f32>(col), f32(rough));
}
`)

export interface ArchitecturalSolidUniforms {
  mode?: 0 | 1 | 2
  includeSunken?: boolean
  finish?: THREE.UniformNode<'vec4', THREE.Vector4>
  archLampScaled?: THREE.UniformNode<'color', THREE.Color>
  archTuning?: THREE.UniformNode<'vec3', THREE.Vector3>
  clock?: THREE.UniformNode<'float', number>
  emissiveGain?: THREE.UniformNode<'float', number>
  fxColor?: THREE.UniformNode<'color', THREE.Color>
  padEmit?: THREE.UniformNode<'color', THREE.Color>
  seaUniform?: THREE.UniformNode<'float', number>
  growthTint?: THREE.UniformNode<'vec3', THREE.Vector3>
  glowScale?: THREE.UniformNode<'float', number>
}

export interface ArchitecturalSolidState {
  mode: 0 | 1 | 2
  finish?: { value: THREE.Vector4 }
  archLampScaled?: { value: THREE.Color }
  archTuning?: { value: THREE.Vector3 }
  clock?: { value: number }
  emissiveGain?: { value: number }
  fxColor?: { value: THREE.Color }
  padEmit?: { value: THREE.Color }
  seaUniform?: { value: number }
  growthTint?: { value: THREE.Vector3 }
  glowScale?: { value: number }
}

interface SharedArchEntry {
  material: THREE.MeshStandardNodeMaterial
  uniforms: ArchitecturalSolidUniforms & { archMode?: THREE.UniformNode<'float', number> }
  includeSunken: boolean
  dry: boolean | null
  stopSeaKind: () => void
  users: number
}

const sharedArchMaterials = new WeakMap<THREE.Scene, SharedArchEntry>()

function syncSharedEntry(entry: SharedArchEntry, includeSunken: boolean): void {
  if (entry.includeSunken === includeSunken) return
  entry.includeSunken = includeSunken
  applyArchitecturalSolidNodes(entry.material, entry.uniforms, includeSunken)
  entry.material.needsUpdate = true
}

export function syncSharedArchitecturalSolid(
  scene: THREE.Scene,
  dry: boolean,
  seaIsWater: boolean = Number(worldSeaKind.value) === 1,
): void {
  const entry = sharedArchMaterials.get(scene)
  if (!entry) return
  entry.dry = dry
  syncSharedEntry(entry, !dry && seaIsWater)
}

export function sharedArchitecturalSolidMaterial(
  scene: THREE.Scene,
  includeSunken?: boolean,
): {
  material: THREE.MeshStandardNodeMaterial
  release: () => void
} {
  let entry = sharedArchMaterials.get(scene)
  if (!entry) {
    const defFinish = new THREE.Vector4()
    const defLamp = new THREE.Color()
    const defTuning = new THREE.Vector3(1, 1, 1)
    const defFx = new THREE.Color(0x48e8d8)
    const defPadEmit = new THREE.Color(0x5ae8ff).multiplyScalar(0.82 * 1.6)
    const defGrowth = new THREE.Vector3(0.27, 0.72, 0.60)
    let lastObj: THREE.Object3D | undefined
    let lastState: ArchitecturalSolidState | undefined
    const stateOf = (object?: THREE.Object3D): ArchitecturalSolidState | undefined => {
      if (object !== lastObj) {
        lastObj = object
        lastState = object?.userData?.archSolid as ArchitecturalSolidState | undefined
      }
      return lastState
    }
    const perObj = <T>(fallback: T, read: (s: ArchitecturalSolidState) => T | undefined) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (uniform(fallback as any) as any).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => {
        const s = stateOf(object)
        const v = s ? read(s) : undefined
        return v !== undefined ? v : fallback
      })
    const initialSunken = includeSunken ?? true
    const uniforms: ArchitecturalSolidUniforms & { archMode?: THREE.UniformNode<'float', number> } = {
      archMode: perObj(0, s => s.mode),
      finish: perObj(defFinish, s => s.finish?.value),
      archLampScaled: perObj(defLamp, s => s.archLampScaled?.value),
      archTuning: perObj(defTuning, s => s.archTuning?.value),
      clock: perObj(0, s => s.clock?.value),
      emissiveGain: perObj(2.1, s => s.emissiveGain?.value),
      fxColor: perObj(defFx, s => s.fxColor?.value),
      padEmit: perObj(defPadEmit, s => s.padEmit?.value),
      seaUniform: perObj(0, s => s.seaUniform?.value),
      growthTint: perObj(defGrowth, s => s.growthTint?.value),
      glowScale: perObj(1, s => s.glowScale?.value),
    }
    const material = createArchitecturalSolidMaterial({ ...uniforms, includeSunken: initialSunken })
    const created: SharedArchEntry = {
      material,
      uniforms,
      includeSunken: initialSunken,
      dry: null,
      stopSeaKind: () => {},
      users: 0,
    }
    created.stopSeaKind = params.onChange(id => {
      if (id === worldSeaKind.def.id && created.dry !== null) {
        syncSharedEntry(created, !created.dry && Number(worldSeaKind.value) === 1)
      }
    })
    entry = created
    sharedArchMaterials.set(scene, entry)
  } else if (includeSunken !== undefined) {
    syncSharedEntry(entry, includeSunken)
  }
  entry.users++
  const held = entry
  let released = false
  return {
    material: held.material,
    release: () => {
      if (released) return
      released = true
      if (--held.users <= 0) {
        held.stopSeaKind()
        if (sharedArchMaterials.get(scene) === held) sharedArchMaterials.delete(scene)
        held.material.dispose()
      }
    },
  }
}

function applyArchitecturalSolidNodes(
  solid: THREE.MeshStandardNodeMaterial,
  opts: ArchitecturalSolidUniforms & { archMode?: THREE.UniformNode<'float', number> },
  includeSunken: boolean,
): void {
  const archMode = opts.archMode ?? uniform(opts.mode ?? 0)
  const isPadOn = archMode.greaterThan(0.5).and(archMode.lessThan(1.5))
  const isSunkenOn = includeSunken ? archMode.greaterThan(1.5) : null
  const finish = opts.finish ?? uniform(new THREE.Vector4())
  const archLampScaled = opts.archLampScaled ?? uniform(new THREE.Color())
  const archTuning = opts.archTuning ?? uniform(new THREE.Vector3(1, 1, 1))
  const clock = opts.clock ?? uniform(0)
  const emissiveGain = opts.emissiveGain ?? uniform(2.1)
  const fxColor = opts.fxColor ?? uniform(new THREE.Color(0x48e8d8))
  const padEmit = opts.padEmit ?? uniform(new THREE.Color(0x5ae8ff).multiplyScalar(0.82 * 1.6))
  const seaUniform = includeSunken ? (opts.seaUniform ?? uniform(0)) : null
  const growthTint = includeSunken ? (opts.growthTint ?? uniform(new THREE.Vector3(0.27, 0.72, 0.60))) : null
  const glowScale = includeSunken ? (opts.glowScale ?? uniform(1)) : null

  const surf = attribute('surf', 'vec3')
  const vSurf = Fn(() => {
    if (!isSunkenOn) {
      const archV = surf.z.lessThan(0).toFloat().toVar()
      const courseV = mix(surf.z, surf.z.negate().sub(1), archV)
      const polishV = mix(surf.y, surf.y.add(finish.x.mul(float(1).sub(surf.y))).mul(archTuning.y).clamp(0, 1), archV)
      return vec4(archV, courseV, polishV, surf.x)
    }
    const out = vec4(0, 0, 0, surf.x).toVar()
    If(isSunkenOn, () => {
      out.x.assign(float(1).sub(surf.x).mul(float(1).sub(surf.y.mul(0.5))))
      out.y.assign(mix(float(0.82), float(0.3), surf.y))
      out.z.assign(mix(float(0.1), float(0.45), surf.y))
    }).Else(() => {
      const archV = surf.z.lessThan(0).toFloat().toVar()
      const courseV = mix(surf.z, surf.z.negate().sub(1), archV)
      const polishV = mix(surf.y, surf.y.add(finish.x.mul(float(1).sub(surf.y))).mul(archTuning.y).clamp(0, 1), archV)
      out.x.assign(archV)
      out.y.assign(courseV)
      out.z.assign(polishV)
    })
    return out
  })().toVarying('vMonSurf')
  const arch = vSurf.x, course = vSurf.y, polish = vSurf.z, glowAttr = vSurf.w
  const matt = float(1).sub(polish).toVar()
  const vMonVert = Fn(() => {
    const vLen2 = positionView.dot(positionView).toVar()
    const fFade = float(0).toVar()
    const evalMonument = () => {
      If(vLen2.lessThan(19600), () => {
        If(vLen2.lessThanEqual(4900), () => { fFade.assign(1) })
          .Else(() => { fFade.assign(invHermite(vLen2.sqrt(), 70, 1 / 70)) })
      })
      const gAO = float(1).toVar()
      If(positionLocal.y.lessThan(3.2), () => {
        If(positionLocal.y.lessThanEqual(-0.8), () => { gAO.assign(0.72) })
          .Else(() => { gAO.assign(hermite(positionLocal.y, -0.8, 0.25).mul(0.28).add(0.72)) })
      })
      const archV = surf.z.lessThan(0).toFloat()
      return vec3(fFade, gAO, mix(float(1 / 2.3), finish.y, archV))
    }
    if (!isSunkenOn) return evalMonument()
    const out = vec3(0, 0, 0).toVar()
    If(isSunkenOn, () => {
      If(vLen2.lessThan(16900), () => {
        If(vLen2.lessThanEqual(4225), () => { fFade.assign(1) })
          .Else(() => { fFade.assign(invHermite(vLen2.sqrt(), 65, 1 / 65)) })
      })
      out.assign(vec3(fFade, wakeFlare(positionWorld, 16), modelPosition.x.mul(0.0131).add(modelPosition.z.mul(0.0173)).fract()))
    }).Else(() => {
      out.assign(evalMonument())
    })
    return out
  })().toVarying('vMonVert')
  const fineFade = vMonVert.x, groundAO = vMonVert.y, invSpacing = vMonVert.z

  const auxData = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const padBranch = If(isPadOn, () => {
      const pos = positionLocal
      const r = length(vec2(pos.x, pos.z)).toVar()
      const grain = float(0).toVar()
      If(fineFade.greaterThan(0.001), () => {
        grain.assign(mx_noise_float(pos.mul(1.8)).mul(0.08).mul(fineFade))
      })
      const outerInlay = float(0).toVar()
      const dr = r.sub(5.15).abs().toVar()
      If(dr.lessThan(0.16), () => {
        const ringW = invHermite(dr, 0.06, 10)
        const angle = atan(pos.x, pos.z)
        const sectorPhase = fract(angle.mul(4 / Math.PI).add(0.5)).sub(0.5).abs()
        outerInlay.assign(ringW.mul(hermite(sectorPhase, 0.04, 25)))
      })
      const innerRing = invHermite(r.sub(1.85).abs(), 0.04, 12.5)
      const chevron = float(0).toVar()
      const absPosX = abs(pos.x).toVar()
      If(pos.z.lessThanEqual(-2.6).and(absPosX.lessThanEqual(1.35)), () => {
        const fwdDist = abs(pos.z.add(4.2).sub(absPosX.mul(0.85)))
        chevron.assign(invHermite(fwdDist, 0.06, 10))
      })
      const inlay = max(max(outerInlay, innerRing.mul(0.8)), chevron)
      const trimMask = hermite(r, 4.5, 1 / 1.15).mul(invHermite(r, 5.65, 1 / (PAD_DECK_RADIUS - 5.65)))
      out.assign(vec4(inlay, trimMask, grain, 0))
    })
    if (isSunkenOn) {
      padBranch.ElseIf(isSunkenOn, () => {
        const mottleFine = float(0).toVar()
        const w = fineFade.toVar()
        If(w.greaterThan(0.001), () => { mottleFine.assign(mx_noise_float(positionLocal.mul(4.3)).mul(0.06).mul(w)) })
        const mottle = mx_noise_float(positionLocal.mul(0.55)).mul(0.14).add(mottleFine)
        const growth = float(0).toVar()
        const seaLo = seaUniform!.sub(0.8).toVar()
        If(vSurf.x.greaterThan(0.001).and(normalWorld.y.greaterThan(0.15)).and(positionWorld.y.lessThan(seaLo.add(1.2))), () => {
          const submerged = float(1).toVar()
          If(positionWorld.y.greaterThan(seaLo), () => {
            submerged.assign(invHermite(positionWorld.y, seaLo, 1 / 1.2))
          })
          const gm = vSurf.x.mul(submerged).toVar()
          If(gm.greaterThan(0.001), () => {
            const patch = mx_noise_float(positionLocal.mul(0.23)).mul(0.5).add(0.5)
            const nyH = float(1).toVar()
            If(normalWorld.y.lessThan(0.85), () => { nyH.assign(hermite(normalWorld.y, 0.15, 1 / 0.7)) })
            const settled = nyH.mul(0.75).add(patch.mul(0.35)).toVar()
            If(settled.greaterThan(0.35), () => {
              const sh = float(1).toVar()
              If(settled.lessThan(0.95), () => { sh.assign(hermite(settled, 0.35, 1 / 0.6)) })
              growth.assign(sh.mul(gm))
            })
          })
        })
        out.assign(vec4(growth, mottle, 0, 0))
      })
    }
    return out
  })().toVar()

  const monColRough = Fn((_: unknown[], builder: THREE.NodeBuilder) => {
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const auxAnchor = auxData.x.mul(0)
    const out = vec4(auxAnchor, auxAnchor, auxAnchor, 0.76).toVar()
    const evalStone = () => {
      const mottleFine = float(0).toVar()
      const w = fineFade.toVar()
      If(w.greaterThan(0.001), () => { mottleFine.assign(mx_noise_float(positionLocal.mul(3.7)).mul(0.045).mul(w)) })
      const mottle = mx_noise_float(positionLocal.mul(0.4)).mul(0.11).add(mottleFine).toVar()
      const streak = float(0).toVar()
      const m = matt.toVar()
      If(m.greaterThan(0.001), () => { streak.assign(mx_noise_float(positionLocal.mul(vec3(1.1, 0.07, 1.1))).mul(0.14).mul(m)) })
      const cut = positionLocal.y.add(positionLocal.z.mul(0.38).add(positionLocal.x.abs().mul(finish.z)).mul(arch)).toVar()
      const joint = float(0).toVar()
      const band = float(0).toVar()
      const c = course.toVar()
      const stone = attribute('color', 'vec3').toVar()
      If(c.greaterThan((GLACIAL_ICE + 1) / 2), () => {
        const bed = positionLocal.dot(vec3(0.46, 1, -0.32)).add(mottle.mul(3.4)).add(streak.mul(2)).toVar()
        const fold = sin(bed.mul(1.9).add(positionLocal.z.mul(0.63))).toVar()
        const seam = fract(bed.mul(0.74).add(fold.mul(0.23))).sub(0.5).abs()
        const vein = float(1).sub(seam.mul(17)).clamp(0, 1).mul(fold.mul(0.12).add(0.21))
        const frost = vein.add(fold.mul(0.075).add(0.095))
        const blue = stone.mul(vec3(0.54, 0.88, 1.08))
        stone.assign(mix(stone, mix(blue, vec3(0.72, 0.96, 1), frost), w))
      }).ElseIf(c.greaterThan(0.001), () => {
        const row = fract(cut.mul(invSpacing).add(mx_noise_float(positionLocal.mul(0.25)).mul(0.03)))
        const rowOff = row.sub(0.5).abs().toVar()
        If(rowOff.lessThan(0.028), () => {
          const jh = float(1).toVar()
          If(rowOff.greaterThan(0.012), () => { jh.assign(invHermite(rowOff, 0.012, 1 / 0.016)) })
          joint.assign(jh.mul(c).mul(0.4))
        })
        const bandOff = fract(positionLocal.y.mul(1 / 5.8)).sub(0.5).abs().toVar()
        If(bandOff.lessThan(0.06), () => {
          const bh = float(1).toVar()
          If(bandOff.greaterThan(0.02), () => { bh.assign(invHermite(bandOff, 0.02, 25)) })
          band.assign(bh.mul(c).mul(0.22))
        })
      })
      const detail = mix(float(1), archTuning.x, arch).toVar()
      const deposit = float(0).toVar()
      const g = finish.w.mul(arch).mul(matt).mul(0.27).toVar()
      If(g.greaterThan(0.001), () => { deposit.assign(sin(cut.mul(2.7).add(mottle.mul(24))).mul(g)) })
      if (useF16) {
        out.assign(monumentStoneFinishF16({
          vColIn: stone, mottleIn: mottle, streakIn: streak, depositIn: deposit,
          detailIn: detail, jointIn: joint, bandIn: band, groundAoIn: groundAO, polishIn: polish,
        }))
      } else {
        const col = stone.mul(mottle.add(streak).add(deposit.mul(detail)).add(1))
          .mul(float(1).sub(joint.mul(detail))).mul(float(1).sub(band.mul(detail))).mul(groundAO)
        const rough = mix(float(0.86), float(0.11), polish).add(mottle.mul(0.5))
        out.assign(vec4(col, rough))
      }
    }
    const padColBranch = If(isPadOn, () => {
      const inlay = auxData.x, trimMask = auxData.y, grain = auxData.z
      if (useF16) {
        out.assign(monumentPadColRoughF16({ inlayIn: inlay, trimIn: trimMask, grainIn: grain, fxIn: fxColor }))
      } else {
        const deckColor = mix(vec3(0.11, 0.13, 0.16), vec3(0.22, 0.25, 0.29), trimMask).mul(grain.add(1))
        const col = mix(deckColor, fxColor, inlay.mul(0.45))
        const rough = mix(float(0.76), float(0.28), max(trimMask, inlay)).add(grain.mul(0.5))
        out.assign(vec4(col, rough))
      }
    })
    if (isSunkenOn) {
      padColBranch.ElseIf(isSunkenOn, () => {
        const growth = auxData.x, mottle = auxData.y
        const col = attribute('color', 'vec3').mul(mix(vec3(1, 1, 1), growthTint!.mul(0.62), growth)).mul(mottle.add(1))
        const rough = mix(vSurf.y, float(0.95), growth)
        out.assign(vec4(col, rough))
      }).Else(evalStone)
    } else {
      padColBranch.Else(evalStone)
    }
    return out
  })().toVar()

  solid.colorNode = skipInNormalsPrePass(monColRough.xyz, vec3(0.5))
  solid.roughnessNode = skipInNormalsPrePass(monColRough.w, float(1))
  solid.metalnessNode = skipInNormalsPrePass(isPadOn.select(
    mix(float(0.12), float(0.55), auxData.y),
    isSunkenOn ? isSunkenOn.select(vSurf.z.mul(float(1).sub(auxData.x)), polish.mul(0.62)) : polish.mul(0.62),
  ), float(0))
  solid.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const out = vec3(0).toVar()
    const evalMonGlow = () => {
      const glowW = glowAttr.toVar()
      If(glowW.greaterThan(0.001), () => {
        const wave = sin(positionLocal.y.mul(0.26).sub(clock.mul(1.05))).mul(0.22).add(0.88)
        out.assign(mix(fxColor, archLampScaled, arch).mul(glowW).mul(wave).mul(emissiveGain))
      })
    }
    const padEmitBranch = If(isPadOn, () => {
      out.assign(padEmit.mul(auxData.x))
    })
    if (isSunkenOn) {
      padEmitBranch.ElseIf(isSunkenOn, () => {
        If(glowScale!.greaterThan(0.001).and(glowAttr.greaterThan(0.001)), () => {
          const conduit = conduitGlow({
            color: attribute('color', 'vec3').mul(auxData.y.add(1)),
            mask: glowAttr,
            pos: positionGeometry,
            site: invSpacing,
            near: groundAO,
          })
          out.assign(conduit.mul(6.8).mul(glowScale!))
        })
      }).Else(evalMonGlow)
    } else {
      padEmitBranch.Else(evalMonGlow)
    }
    return out
  })(), vec3(0))
  solid.customProgramCacheKey = () => includeSunken ? 'arch-solid:sunken' : 'arch-solid:dry'
}

export function createArchitecturalSolidMaterial(opts: ArchitecturalSolidUniforms & { archMode?: THREE.UniformNode<'float', number> } = {}): THREE.MeshStandardNodeMaterial {
  const solid = new THREE.MeshStandardNodeMaterial()
  solid.name = 'architectural-solid'
  solid.maskNode = glacialDetailMask()
  if (resolvedQualityProfile() === 'mobile') solid.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(solid, 0.84)
  applyArchitecturalSolidNodes(solid, opts, opts.includeSunken ?? true)
  applyCurve(solid)
  return solid
}

export function monumentColliderDesc(
  spec: MonumentCollider,
  origin: { x: number; y: number; z: number; scale: number },
  yaw: number,
): { desc: RAPIER.ColliderDesc; ox: number; oy: number; oz: number } {
  const [hx, hy, hz] = spec.h
  const s = origin.scale
  let desc: RAPIER.ColliderDesc
  if ((spec.kind === 'mesh' || spec.kind === 'trimesh') && spec.points && spec.indices) {
    const pts = new Float32Array(spec.points.length)
    for (let i = 0; i < pts.length; i++) pts[i] = spec.points[i] * s
    desc = RAPIER.ColliderDesc.trimesh(pts, spec.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
  } else if (spec.kind === 'hull' && spec.points) {
    const pts = new Float32Array(spec.points.length)
    for (let i = 0; i < pts.length; i++) pts[i] = spec.points[i] * s
    desc = RAPIER.ColliderDesc.convexHull(pts) ?? RAPIER.ColliderDesc.ball(0.01)
  } else if (spec.kind === 'cyl') {
    desc = RAPIER.ColliderDesc.cylinder(hy * s, hx * s)
  } else {
    desc = RAPIER.ColliderDesc.cuboid(hx * s, hy * s, hz * s)
  }
  desc.setCollisionGroups(spec.rampDeck ? RAMP_DECK_GROUPS : groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(spec.friction ?? 0.8)
  if (spec.friction !== undefined) desc.setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
  const sy = Math.sin(yaw / 2), cy = Math.cos(yaw / 2)
  const q = spec.q ?? [0, 0, 0, 1]
  desc.setRotation({
    x: cy * q[0] + sy * q[2],
    y: cy * q[1] + sy * q[3],
    z: cy * q[2] - sy * q[0],
    w: cy * q[3] - sy * q[1],
  })
  const sinY = Math.sin(yaw), cosY = Math.cos(yaw)
  const lx = spec.p[0] * s, lz = spec.p[2] * s
  const ox = lx * cosY + lz * sinY
  const oz = -lx * sinY + lz * cosY
  const oy = spec.p[1] * s
  desc.setTranslation(origin.x + ox, origin.y + oy, origin.z + oz)
  return { desc, ox, oy, oz }
}
