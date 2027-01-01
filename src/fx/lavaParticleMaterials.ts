/**
 * Reference-counted pool of shared NodeMaterials for lava vents (Emitters.ts) and ambient lava
 * sea life (LavaAmbient.ts). Both systems share identical fragment shading, blend states, and
 * instanced vertex layouts (`lavaSlotA`, `lavaSlotB`, `lavaSlotC`), switching vertex motion
 * per draw call via `userData.lavaParticle` so Volcanic worlds compile 3 pipelines instead of 6.
 */
import * as T from 'three/webgpu'
import {
  Fn, If, atan, attribute, cameraPosition, cameraViewMatrix, cos, dot, float, floor, fract, inverseSqrt, mix, select, sin, smoothstep, texture, time, uniform, uv, varying, vec2, vec3, vec4,
} from 'three/tsl'
import { NO_BED } from '../world/water/bed'
import { applyFireBlend, fireNoise, fireRamp, uprightQuad } from '../vehicles/effects/sprites'
import { vertexStageOnly } from '../vehicles/effects/vertexStage'
import { fireBlackbodyActiveNode, sparkStreakConservationNode } from './blackbody'
import { fireLookNodes, flameWisp, wispOutput } from './material'
import { createSoftDepthTexture, particleLightingNodes, softParticleDepthFactor } from './softDepth'
import { hotExposureNode } from '../vehicles/skins/hotExposure'

export type LavaParticleKind = 'flame' | 'embers' | 'smoke'
export type LavaParticleMaterial = T.MeshBasicNodeMaterial | T.SpriteNodeMaterial

export interface LavaParticleState {
  /** 0 for Emitters vents, 1 for LavaAmbient over the lava sea. */
  mode: 0 | 1
  clock: number
  wind: T.Vector2
  tall: number
  turbulence: number
  body: number
  level: number
  fire: number
  embers: number
  dim: number
  bedTexture: T.Texture
  bedFrame: T.Vector3
  swell: readonly [T.Vector4, T.Vector4, T.Vector4, T.Vector4]
}

const ZERO_VEC2 = new T.Vector2(0, 0)
const ZERO_VEC3 = new T.Vector3(1 / 2048, 0, 0)
const ZERO_VEC4 = new T.Vector4(0, 0, 0, 0)
const ZERO_SWELL: readonly [T.Vector4, T.Vector4, T.Vector4, T.Vector4] = [ZERO_VEC4, ZERO_VEC4, ZERO_VEC4, ZERO_VEC4]

const DEFAULT_STATE: LavaParticleState = {
  mode: 0,
  clock: 0,
  wind: ZERO_VEC2,
  tall: 1,
  turbulence: 1,
  body: 0.85,
  level: 0,
  fire: 1,
  embers: 1,
  dim: 1,
  bedTexture: NO_BED,
  bedFrame: ZERO_VEC3,
  swell: ZERO_SWELL,
}

export function createLavaParticleState(mode: 0 | 1): LavaParticleState {
  return {
    mode,
    clock: 0,
    wind: new T.Vector2(0, 0),
    tall: 1,
    turbulence: 1,
    body: 0.85,
    level: 0,
    fire: 1,
    embers: 1,
    dim: 1,
    bedTexture: NO_BED,
    bedFrame: new T.Vector3(1 / 2048, 0, 0),
    swell: [new T.Vector4(), new T.Vector4(), new T.Vector4(), new T.Vector4()],
  }
}

/** Edge of the square of ambient particles round the camera, metres. */
const AMBIENT_BOX = 110
const FIRES = 10
const FIRE_SPREAD = 5
const AMBIENT_KIND = { great: 0.05, tongue: 0.38, line: 0.5, ember: 0.84, spark: 0.93 } as const

const hermite = (x: T.Node<'float'>, lo: number, invSpan: number): T.Node<'float'> =>
  smoothstep(lo, lo + 1 / invSpan, x)
const invHermite = (x: T.Node<'float'>, lo: number, invSpan: number): T.Node<'float'> =>
  float(1).sub(hermite(x, lo, invSpan))

function readState(object: T.Object3D | null | undefined): LavaParticleState {
  return (object?.userData?.lavaParticle as LavaParticleState | undefined) ?? DEFAULT_STATE
}

function makeObjectUniforms() {
  const mode = uniform(0).onObjectUpdate(({ object }) => readState(object).mode)
  const clock = uniform(0).onObjectUpdate(({ object }) => readState(object).clock)
  const wind = uniform(new T.Vector2()).onObjectUpdate(({ object }) => readState(object).wind)
  const tall = uniform(1).onObjectUpdate(({ object }) => readState(object).tall)
  const turbulence = uniform(1).onObjectUpdate(({ object }) => readState(object).turbulence)
  const body = uniform(0.85).onObjectUpdate(({ object }) => readState(object).body)
  const level = uniform(0).onObjectUpdate(({ object }) => readState(object).level)
  const fire = uniform(1).onObjectUpdate(({ object }) => readState(object).fire)
  const embers = uniform(1).onObjectUpdate(({ object }) => readState(object).embers)
  const dim = uniform(1).onObjectUpdate(({ object }) => readState(object).dim)
  const bedFrame = uniform(new T.Vector3(1 / 2048, 0, 0)).onObjectUpdate(({ object }) => readState(object).bedFrame)
  const bedMap = texture(NO_BED).onObjectUpdate(({ object }) => readState(object).bedTexture)
  const swell = [0, 1, 2, 3].map(i =>
    uniform(new T.Vector4()).onObjectUpdate(({ object }) => readState(object).swell[i]),
  )
  return { mode, clock, wind, tall, turbulence, body, level, fire, embers, dim, bedFrame, bedMap, swell }
}

type ObjectUniforms = ReturnType<typeof makeObjectUniforms>

function makeAmbientHelpers(u: ObjectUniforms, seed: T.Node<'vec4'>) {
  const swellLift = (home: T.Node<'vec2'>) => Fn(() => {
    const lift = float(0).toVar()
    for (const s of u.swell) {
      If(s.w.notEqual(0), () => {
        lift.addAssign(s.w.mul(sin(s.x.mul(home.x).add(s.y.mul(home.y)).add(s.z))))
      })
    }
    return lift
  })()
  const bedDepth = (home: T.Node<'vec2'>) =>
    u.level.sub(u.bedMap.sample(home.mul(u.bedFrame.x).add(u.bedFrame.y.add(0.5))).level(float(0)).r.add(u.bedFrame.z))
  const lifeCycle = (life: T.Node<'float'>) => {
    const phase = time.div(life).add(seed.z.mul(7.3)).toVar()
    const age = fract(phase).toVar(), cycle = floor(phase).toVar()
    const hop = fract(sin(vec2(cycle.mul(12.9898).add(seed.x.mul(78.233)), cycle.mul(39.346).add(seed.y.mul(11.135)))).mul(43758.5453))
    return { age, own: fract(hop.add(seed.xy)).toVar() }
  }
  const patchAt = (home: T.Node<'vec2'>) => Fn(() => {
    const pIn = fireNoise(home.mul(0.022).sub(u.wind.mul(time.mul(0.02)))).mul(0.7).add(fireNoise(home.mul(0.09).add(time.mul(0.05))).mul(0.3)).toVar()
    const p = float(0).toVar()
    If(pIn.greaterThan(0.38), () => {
      If(pIn.lessThan(0.56), () => { p.assign(hermite(pIn, 0.38, 1 / 0.18)) }).Else(() => { p.assign(1) })
    })
    return p
  })()
  return { swellLift, bedDepth, lifeCycle, patchAt }
}

function buildFlameMaterial(): T.MeshBasicNodeMaterial {
  const u = makeObjectUniforms()
  const slotA = attribute('lavaSlotA', 'vec4')
  const slotB = attribute('lavaSlotB', 'vec4')
  const slotC = attribute('lavaSlotC', 'vec2')
  const hot = hotExposureNode(), L = fireLookNodes()
  const { swellLift, bedDepth, lifeCycle, patchAt } = makeAmbientHelpers(u, slotA)

  // Shared vertex evaluation: mode 0 = vent flame (Emitters), mode 1 = sea flame (LavaAmbient).
  const vert = Fn(() => {
    const outPos = vec3(0, 0, 0).toVar()
    const outStr = float(0).toVar()
    If(u.mode.lessThan(0.5), () => {
      const origin = slotA.xyz, birth = slotA.w
      const radius = slotB.x, heightArg = slotB.y, intensity = slotB.z
      const randX = slotB.w, randY = slotC.x
      const standing = randY.lessThan(0.34).toVar()
      const lifetime = select(standing, float(2.2).add(randX.mul(1.4)), float(1.1).add(randX.mul(0.9))).toVar()
      const phase = u.clock.sub(birth).div(lifetime).add(randX.mul(5.7)).toVar()
      const age = fract(phase).toVar(), turn = floor(phase).toVar()
      const own = fract(sin(vec2(turn.mul(12.9898).add(randX.mul(78.233)), turn.mul(39.346).add(randY.mul(11.135)))).mul(43758.5453)).toVar()
      const angle = own.x.mul(Math.PI * 2).toVar()
      const reach = radius.mul(own.y.sqrt()).mul(select(standing, float(0.75), float(0.55))).toVar()
      const tall = u.tall.mul(heightArg).mul(L.height).toVar()
      const rem = float(1).sub(age).toVar()
      const climb = select(standing, float(0), float(1).sub(rem.mul(rem)).mul(tall).mul(0.62).add(tall.mul(0.12)))
      const drift = u.wind.mul(age).mul(lifetime).mul(select(standing, float(0), float(0.16))).toVar()
      const base = origin.add(vec3(angle.cos().mul(reach).add(drift.x), climb, angle.sin().mul(reach).add(drift.y))).toVar()
      outPos.assign(base)
      const camDelta = base.sub(cameraPosition).toVar()
      const camD2 = camDelta.dot(camDelta).toVar()
      If(camD2.greaterThan(6.25), () => {
        const clear = float(1).toVar()
        If(camD2.lessThan(81.0), () => { clear.assign(hermite(camD2.sqrt(), 2.5, 1 / 6.5)) })
        const grow = float(1).toVar(), die = float(1).toVar()
        If(standing, () => {
          If(age.lessThan(0.2), () => { grow.assign(hermite(age, 0, 5)) })
            .ElseIf(age.greaterThan(0.7), () => { die.assign(invHermite(age, 0.7, 1 / 0.3)) })
        }).Else(() => {
          If(age.lessThan(0.12), () => { grow.assign(hermite(age, 0, 1 / 0.12)) })
            .ElseIf(age.greaterThan(0.45), () => { die.assign(invHermite(age, 0.45, 1 / 0.55)) })
        })
        const str = grow.mul(die).mul(clear).mul(intensity.min(1.5)).mul(0.7).toVar()
        If(str.greaterThan(0.001), () => {
          const width = radius.mul(select(standing, float(1.5).add(own.y.mul(1.1)), float(0.85).sub(age.mul(0.2)))).mul(L.width.mul(0.6)).toVar()
          const height = float(0).toVar()
          If(standing, () => {
            const breathe = sin(u.clock.mul(float(2.6).add(randX.mul(2))).add(randY.mul(40))).mul(0.1).add(0.95)
            height.assign(tall.mul(float(0.34).add(own.x.mul(0.3))).mul(grow.mul(0.7).add(0.3)).mul(breathe))
          }).Else(() => {
            height.assign(width.mul(float(1.5).sub(age.mul(0.3))).mul(L.aspect))
          })
          const lean = u.wind.mul(height).mul(0.035).add(vec2(sin(u.clock.mul(1.3).add(randX.mul(50))), sin(u.clock.mul(1.1).add(randY.mul(50)))).mul(height.mul(0.05)))
          outPos.assign(uprightQuad(base, width, height, lean))
          outStr.assign(str)
        })
      })
    }).Else(() => {
      const seed = slotA
      const isGreat = seed.w.lessThan(AMBIENT_KIND.great)
      const isLine = seed.w.greaterThanEqual(AMBIENT_KIND.tongue).and(seed.w.lessThan(AMBIENT_KIND.line))
      const camXZ = cameraPosition.xz
      const flameBox = AMBIENT_BOX * 0.9, invFlameBox = 1 / flameBox
      const { age, own } = lifeCycle(float(2.4).add(seed.z.mul(2.2)))
      const ownF = own.mul(FIRES).toVar()
      const cellOf = floor(ownF).toVar(), within = fract(ownF)
      const fireAt = fract(sin(vec2(cellOf.dot(vec2(127.1, 311.7)), cellOf.dot(vec2(269.5, 183.3)))).mul(43758.5453)).mul(0.7).add(0.15)
      const gathered = cellOf.add(fireAt).mul(1 / FIRES).add(within.sub(0.5).mul(select(isLine, float((FIRE_SPREAD * 1.6) * invFlameBox), float(FIRE_SPREAD * invFlameBox))))
      const home = fract(gathered.sub(camXZ.mul(invFlameBox))).sub(0.5).mul(flameBox).add(camXZ).toVar()
      outPos.assign(vec3(home.x, u.level, home.y))
      const offCentre = home.sub(camXZ).abs().toVar()
      const m = offCentre.x.max(offCentre.y).toVar()
      const inBox = float(1).toVar()
      If(m.greaterThan(flameBox * 0.38), () => {
        If(m.lessThan(flameBox * 0.5), () => { inBox.assign(invHermite(m, flameBox * 0.38, 1 / (flameBox * 0.12))) })
          .Else(() => { inBox.assign(0) })
      })
      const fireCap = u.fire.min(1).toVar()
      If(fireCap.greaterThan(0.02).and(inBox.greaterThan(0.02)), () => {
        const depth = bedDepth(home).toVar()
        If(depth.greaterThan(-0.12), () => {
          const open = float(0).toVar()
          If(depth.greaterThan(0.35), () => {
            If(depth.lessThan(0.8), () => { open.assign(hermite(depth, 0.35, 1 / 0.45)) }).Else(() => { open.assign(1) })
          })
          const shore = float(0).toVar()
          If(depth.lessThan(0.95), () => {
            shore.assign(1)
            If(depth.lessThan(0.12), () => { shore.assign(hermite(depth, -0.12, 1 / 0.24)) })
              .ElseIf(depth.greaterThan(0.45), () => { shore.assign(invHermite(depth, 0.45, 2)) })
          })
          const openWeight = float(0).toVar()
          If(open.greaterThan(0.001), () => { openWeight.assign(open.mul(patchAt(home))) })
          const where = inBox.mul(openWeight.max(shore.mul(0.85))).mul(fireCap).toVar()
          If(where.greaterThan(0.02), () => {
            const basePos = vec3(home.x, u.level.add(select(isLine, float(-0.04), float(-0.2))).add(swellLift(home)), home.y).toVar()
            const camDelta = basePos.sub(cameraPosition).toVar()
            const camD2 = camDelta.dot(camDelta).toVar()
            If(camD2.greaterThan(6.25), () => {
              const camClear = float(1).toVar()
              If(camD2.lessThan(81.0), () => { camClear.assign(hermite(camD2.sqrt(), 2.5, 1 / 6.5)) })
              const grow = float(1).toVar(), die = float(1).toVar()
              If(age.lessThan(0.2), () => { grow.assign(hermite(age, 0, 5)) })
                .ElseIf(age.greaterThan(0.68), () => { die.assign(invHermite(age, 0.68, 1 / 0.32)) })
              const str = grow.mul(die).mul(where).mul(select(isGreat, float(1.12), float(1))).mul(camClear).toVar()
              If(str.greaterThan(0.001), () => {
                const scale = u.fire.max(0.5).min(1.5).toVar()
                const tongueWidth = float(1).add(own.y.mul(own.y).mul(1.7)).mul(select(isGreat, float(1.8), float(1))).toVar()
                const w = select(isLine, float(2.2).add(own.y.mul(2.2)), tongueWidth.mul(L.width)).mul(scale)
                const tongueHeight = tongueWidth.mul(float(1.2).add(seed.z.mul(1))).add(shore.mul(0.4))
                const breathe = sin(time.mul(float(2.1).add(seed.x.mul(1.7))).add(seed.y.mul(40))).mul(0.09).add(0.95)
                const h = select(isLine, float(1.1).add(seed.z.mul(0.9)), tongueHeight).mul(scale).mul(u.tall).mul(L.height).mul(grow.mul(0.75).add(0.25)).mul(die.mul(0.5).add(0.5)).mul(breathe).toVar()
                const lean = u.wind.mul(h).mul(0.04).add(vec2(sin(time.mul(1.1).add(seed.x.mul(50))), sin(time.mul(0.9).add(seed.y.mul(50)))).mul(h.mul(0.05)))
                outPos.assign(uprightQuad(basePos, w, h, lean))
                outStr.assign(str)
              })
            })
          })
        })
      })
    })
    return vec4(outPos, outStr)
  })().toVar()

  const flameData = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(u.mode.lessThan(0.5), () => {
      const birth = slotA.w, randX = slotB.w, randY = slotC.x
      const standing = randY.lessThan(0.34).toVar()
      const lifetime = select(standing, float(2.2).add(randX.mul(1.4)), float(1.1).add(randX.mul(0.9))).toVar()
      const phase = u.clock.sub(birth).div(lifetime).add(randX.mul(5.7)).toVar()
      const turn = floor(phase).toVar()
      const own = fract(sin(vec2(turn.mul(12.9898).add(randX.mul(78.233)), turn.mul(39.346).add(randY.mul(11.135)))).mul(43758.5453))
      const flow = u.clock.mul(float(1.9).add(randX.mul(1.1))).add(randY.mul(23))
      out.assign(vec4(own.x, own.y, flow, standing.select(0, 1)))
    }).Else(() => {
      const seed = slotA
      const isLine = seed.w.greaterThanEqual(AMBIENT_KIND.tongue).and(seed.w.lessThan(AMBIENT_KIND.line))
      const { own } = lifeCycle(float(2.4).add(seed.z.mul(2.2)))
      const flow = time.mul(float(1.5).add(seed.x.mul(0.9))).add(own.y.mul(17))
      out.assign(vec4(own.x, own.y, flow, isLine.select(1, 0)))
    })
    return out
  })()

  const flameMeta = Fn(() => {
    // (heatScale, str, exposureDim, depthFadeSpan)
    const out = vec4(1, vert.w, u.dim, float(1.8).mul(L.width).mul(0.5)).toVar()
    If(u.mode.lessThan(0.5), () => {
      const birth = slotA.w, randX = slotB.w, randY = slotC.x
      const standing = randY.lessThan(0.34).toVar()
      const lifetime = select(standing, float(2.2).add(randX.mul(1.4)), float(1.1).add(randX.mul(0.9))).toVar()
      const age = fract(u.clock.sub(birth).div(lifetime).add(randX.mul(5.7)))
      out.x.assign(select(standing, float(1), float(0.82).sub(age.mul(0.45))))
      out.z.assign(hot)
      out.w.assign(slotB.x.mul(L.width).mul(0.55))
    })
    return out
  })()

  const material = new T.MeshBasicNodeMaterial({ name: 'lava-flame', side: T.DoubleSide, forceSinglePass: true })
  applyFireBlend(material)
  material.positionNode = vert.xyz
  const vFlame = varying(flameData, 'vLavaFlame')
  const vFlameMeta = varying(flameMeta, 'vLavaFlameMeta')
  const flameDepthTex = createSoftDepthTexture()
  const lit = Fn(() => {
    const res = vec4(0, 0, 0, 0).toVar()
    const str = vFlameMeta.y.toVar()
    If(str.greaterThan(0.001), () => {
      const isVent = u.mode.lessThan(0.5)
      const spread = select(isVent, float(0), vFlame.w)
      const loose = select(isVent, vFlame.w, float(0))
      const shape = flameWisp(vec2(uv().x.mul(2).sub(1), uv().y), vFlame.xy, vFlame.z, u.turbulence, spread, loose)
      const cooled = { ...shape, heat: shape.heat.mul(vFlameMeta.x) }
      const out = wispOutput(cooled, str, u.body)
      // Premultiplied fire blend: scale BOTH RGB light and alpha cover by soft depth factor (#684).
      const soft = softParticleDepthFactor(vFlameMeta.w, {
        depthTex: flameDepthTex,
        nearFade: false,
        minRange: 0.4,
        maxRange: 3.5,
        scaleByFlameSoftness: true,
      }).toVar()
      res.assign(vec4(out.rgb.mul(soft), out.alpha.mul(soft)))
    })
    return res
  })().toVar()
  material.colorNode = lit.xyz.mul(vFlameMeta.z)
  material.opacityNode = lit.w
  return material
}

function buildEmbersMaterial(): T.SpriteNodeMaterial {
  const u = makeObjectUniforms()
  const slotA = attribute('lavaSlotA', 'vec4')
  const slotB = attribute('lavaSlotB', 'vec4')
  const slotC = attribute('lavaSlotC', 'vec2')
  const hot = hotExposureNode(), L = fireLookNodes()
  const { swellLift, bedDepth, lifeCycle, patchAt } = makeAmbientHelpers(u, slotA)

  // Returns vec4(worldPos, weight): weight is opacity for vents (mode 0) and spatial `where` for ambient (mode 1).
  const emberVert = Fn(() => {
    const outPos = vec3(0, 0, 0).toVar()
    const outWeight = float(0).toVar()
    If(u.mode.lessThan(0.5), () => {
      const origin = slotA.xyz, birth = slotA.w
      const radius = slotB.x, heightArg = slotB.y, intensity = slotB.z
      const randX = slotB.w, randY = slotC.x
      const thrown = randY.lessThan(0.6).toVar()
      const lifetime = select(thrown, float(1.2).add(randX.mul(1.2)), float(3).add(randX.mul(2))).toVar()
      const phase = u.clock.sub(birth).div(lifetime).add(randX.mul(5.7)).toVar()
      const age = fract(phase).toVar(), turn = floor(phase).toVar(), seconds = age.mul(lifetime).toVar()
      const own = fract(sin(vec2(turn.mul(12.9898).add(randX.mul(78.233)), turn.mul(39.346).add(randY.mul(11.135)))).mul(43758.5453)).toVar()
      const angle = own.x.mul(Math.PI * 2).toVar()
      const tall = u.tall.mul(heightArg).toVar()
      const yOff = float(0).toVar(), out = float(0).toVar(), driftScale = float(0.25).toVar(), wander = vec2(0, 0).toVar()
      If(thrown, () => {
        const launch = tall.mul(float(0.2).add(own.y.mul(0.32))).mul(19.6).sqrt()
        yOff.assign(seconds.mul(launch).sub(seconds.mul(seconds).mul(4.9)).max(0))
        out.assign(seconds.mul(float(0.6).add(own.y.mul(1.6))))
      }).Else(() => {
        yOff.assign(float(1).sub(float(1).sub(age).pow(1.7)).mul(tall).mul(float(0.6).add(own.y.mul(0.5))))
        out.assign(age.mul(radius).mul(1.5))
        driftScale.assign(0.9)
        wander.assign(vec2(sin(u.clock.mul(1.7).add(randX.mul(40))), sin(u.clock.mul(1.3).add(randY.mul(40)))).mul(age))
      })
      const drift = u.wind.mul(seconds).mul(driftScale).toVar()
      const reach = radius.mul(own.y.sqrt()).mul(0.6).add(out).toVar()
      outPos.assign(origin.add(vec3(angle.cos().mul(reach).add(drift.x).add(wander.x), yOff, angle.sin().mul(reach).add(drift.y).add(wander.y))))
      const f = float(1).toVar()
      If(age.lessThan(0.06), () => { f.assign(hermite(age, 0, 1 / 0.06)) })
        .ElseIf(age.greaterThan(0.65), () => { f.assign(invHermite(age, 0.65, 1 / 0.35)) })
      outWeight.assign(f.mul(intensity.min(1.5)))
    }).Else(() => {
      const seed = slotA
      const isEmber = seed.w.greaterThanEqual(AMBIENT_KIND.line).and(seed.w.lessThan(AMBIENT_KIND.ember))
      const camXZ = cameraPosition.xz, invBox = 1 / AMBIENT_BOX
      const life = select(isEmber, float(3).add(seed.z.mul(2.5)), float(0.9).add(seed.z.mul(0.7))).toVar()
      const { age, own } = lifeCycle(life)
      const home = fract(own.sub(camXZ.mul(invBox))).sub(0.5).mul(AMBIENT_BOX).add(camXZ).toVar()
      outPos.assign(vec3(home.x, u.level, home.y))
      const offCentre = home.sub(camXZ).abs().toVar()
      const m = offCentre.x.max(offCentre.y).toVar()
      const inBox = float(1).toVar()
      If(m.greaterThan(AMBIENT_BOX * 0.38), () => {
        If(m.lessThan(AMBIENT_BOX * 0.5), () => { inBox.assign(invHermite(m, AMBIENT_BOX * 0.38, 1 / (AMBIENT_BOX * 0.12))) })
          .Else(() => { inBox.assign(0) })
      })
      const emberCap = u.embers.min(1).toVar()
      If(emberCap.greaterThan(0.02).and(inBox.greaterThan(0.02)), () => {
        const depth = bedDepth(home).toVar()
        If(depth.greaterThan(-0.12), () => {
          const open = float(0).toVar()
          If(depth.greaterThan(0.35), () => {
            If(depth.lessThan(0.8), () => { open.assign(hermite(depth, 0.35, 1 / 0.45)) }).Else(() => { open.assign(1) })
          })
          const whereRaw = float(0).toVar()
          If(isEmber, () => {
            const patch = float(0).toVar()
            If(open.greaterThan(0.001), () => { patch.assign(patchAt(home)) })
            whereRaw.assign(open.mul(patch.mul(0.7).add(0.3)))
          }).Else(() => {
            const shore = float(0).toVar()
            If(depth.lessThan(0.95), () => {
              shore.assign(1)
              If(depth.lessThan(0.12), () => { shore.assign(hermite(depth, -0.12, 1 / 0.24)) })
                .ElseIf(depth.greaterThan(0.45), () => { shore.assign(invHermite(depth, 0.45, 2)) })
            })
            whereRaw.assign(shore)
            If(open.greaterThan(0.001).and(shore.lessThan(0.45)), () => {
              whereRaw.assign(shore.max(open.mul(patchAt(home)).mul(0.45)))
            })
          })
          const where = inBox.mul(emberCap).mul(whereRaw).toVar()
          If(where.greaterThan(0.02), () => {
            const rise = float(0).toVar(), sideways = vec2(0, 0).toVar()
            If(isEmber, () => {
              const drift = u.wind.mul(age).mul(life).mul(0.6)
              const curl = vec2(sin(time.mul(1.7).add(seed.x.mul(40))), sin(time.mul(1.3).add(seed.y.mul(40)))).mul(age.mul(1.1))
                .add(vec2(fireNoise(vec2(seed.x.mul(31), time.mul(0.6))), fireNoise(vec2(seed.y.mul(31), time.mul(0.6).add(9)))).sub(0.5).mul(age.mul(2.4)))
              rise.assign(float(1).sub(float(1).sub(age).pow(1.6)).mul(float(3.5).add(seed.z.mul(8))).mul(u.tall))
              sideways.assign(curl.add(drift))
            }).Else(() => {
              const throwUp = seed.z.mul(2.6).add(1.6)
              const sparkT = age.mul(life).toVar()
              rise.assign(sparkT.mul(throwUp).sub(sparkT.mul(sparkT).mul(4.9)).max(0))
              sideways.assign(own.sub(0.5).mul(age.mul(2.6)))
            })
            outPos.assign(vec3(home.x.add(sideways.x), u.level.add(0.04).add(swellLift(home)).add(rise), home.y.add(sideways.y)))
            outWeight.assign(where)
          })
        })
      })
    })
    return vec4(outPos, outWeight)
  })().toVar()

  const emberSize = Fn(() => {
    const isVent = u.mode.lessThan(0.5)
    const isEmber = slotA.w.greaterThanEqual(AMBIENT_KIND.line).and(slotA.w.lessThan(AMBIENT_KIND.ember))
    const ventSz = float(0.1).add(slotC.x.mul(0.13)).mul(L.emberSize).mul(emberVert.w.greaterThan(0.001).select(1, 0))
    const ambSz = select(isEmber, float(0.1).add(slotA.y.mul(0.14)), float(0.08).add(slotA.y.mul(0.08))).mul(L.emberSize).mul(emberVert.w.greaterThan(0.02).select(1, 0))
    return select(isVent, ventSz, ambSz)
  })().toVar()

  // Analytical instantaneous 3D velocity for energy-conserving motion-blurred spark streaks (#1577).
  const bbOn = fireBlackbodyActiveNode()
  const emberFlight = Fn(() => {
    const vel = vec3(0, 0, 0).toVar()
    const w = emberVert.w.toVar()
    If(bbOn.greaterThan(0.5).and(w.greaterThan(0.001)), () => {
      If(u.mode.lessThan(0.5), () => {
        const birth = slotA.w, radius = slotB.x, heightArg = slotB.y
        const randX = slotB.w, randY = slotC.x
        const thrown = randY.lessThan(0.6).toVar()
        const lifetime = select(thrown, float(1.2).add(randX.mul(1.2)), float(3).add(randX.mul(2))).toVar()
        const phase = u.clock.sub(birth).div(lifetime).add(randX.mul(5.7)).toVar()
        const age = fract(phase).toVar(), turn = floor(phase).toVar(), seconds = age.mul(lifetime).toVar()
        const own = fract(sin(vec2(turn.mul(12.9898).add(randX.mul(78.233)), turn.mul(39.346).add(randY.mul(11.135)))).mul(43758.5453)).toVar()
        const angle = own.x.mul(Math.PI * 2).toVar()
        const tall = u.tall.mul(heightArg).toVar()
        If(thrown, () => {
          const launch = tall.mul(float(0.2).add(own.y.mul(0.32))).mul(19.6).sqrt()
          const vy = launch.sub(seconds.mul(9.8))
          const vRad = float(0.6).add(own.y.mul(1.6))
          vel.assign(vec3(angle.cos().mul(vRad).add(u.wind.x.mul(0.25)), vy, angle.sin().mul(vRad).add(u.wind.y.mul(0.25))))
        }).Else(() => {
          const vy = float(1.7).mul(float(1).sub(age).max(0.01).pow(0.7)).mul(tall).mul(float(0.6).add(own.y.mul(0.5))).div(lifetime)
          const vRad = radius.mul(1.5).div(lifetime)
          const wx = cos(u.clock.mul(1.7).add(randX.mul(40))).mul(1.7).mul(age)
          const wz = cos(u.clock.mul(1.3).add(randY.mul(40))).mul(1.3).mul(age)
          vel.assign(vec3(angle.cos().mul(vRad).add(u.wind.x.mul(0.9)).add(wx), vy, angle.sin().mul(vRad).add(u.wind.y.mul(0.9)).add(wz)))
        })
      }).ElseIf(w.greaterThan(0.02), () => {
        const seed = slotA
        const isEmber = seed.w.greaterThanEqual(AMBIENT_KIND.line).and(seed.w.lessThan(AMBIENT_KIND.ember))
        const life = select(isEmber, float(3).add(seed.z.mul(2.5)), float(0.9).add(seed.z.mul(0.7))).toVar()
        const { age, own } = lifeCycle(life)
        If(isEmber, () => {
          const vy = float(1.6).mul(float(1).sub(age).max(0.01).pow(0.6)).mul(float(3.5).add(seed.z.mul(8))).mul(u.tall).div(life)
          const cx = cos(time.mul(1.7).add(seed.x.mul(40))).mul(1.87).mul(age)
          const cz = cos(time.mul(1.3).add(seed.y.mul(40))).mul(1.43).mul(age)
          vel.assign(vec3(u.wind.x.mul(0.6).add(cx), vy, u.wind.y.mul(0.6).add(cz)))
        }).Else(() => {
          const throwUp = seed.z.mul(2.6).add(1.6)
          const sparkT = age.mul(life)
          const vy = throwUp.sub(sparkT.mul(9.8))
          const vx = own.x.sub(0.5).mul(2.6).div(life)
          const vz = own.y.sub(0.5).mul(2.6).div(life)
          vel.assign(vec3(vx, vy, vz))
        })
      })
    })
    return cameraViewMatrix.mul(vec4(vel, 0)).xy
  })().toVar()

  // Returns vec3(widthScale, aspect, energyScale): strictly (1, 1, 1) when legacy mode is active.
  const emberStreak = Fn(() => {
    const out = vec3(1, 1, 1).toVar()
    If(bbOn.greaterThan(0.5).and(emberSize.greaterThan(1e-4)), () => {
      out.assign(sparkStreakConservationNode(emberFlight.length(), emberSize, 0.045))
    })
    return out
  })().toVar()

  const emberShadeVert = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const w = emberVert.w.toVar()
    If(u.mode.lessThan(0.5), () => {
      If(w.greaterThan(0.001), () => {
        const birth = slotA.w, randX = slotB.w, randY = slotC.x
        const lifetime = select(randY.lessThan(0.6), float(1.2).add(randX.mul(1.2)), float(3).add(randX.mul(2))).toVar()
        const age = fract(u.clock.sub(birth).div(lifetime).add(randX.mul(5.7))).toVar()
        const flicker = sin(age.mul(lifetime).mul(27).add(randX.mul(60))).mul(0.22).add(0.78)
        const col = fireRamp(mix(float(1), float(0.2), age)).mul(flicker).mul(hot).mul(L.emberLight).mul(1.5).mul(emberStreak.z)
        out.assign(vec4(col, w))
      })
    }).Else(() => {
      If(w.greaterThan(0.02), () => {
        const seed = slotA
        const isEmber = seed.w.greaterThanEqual(AMBIENT_KIND.line).and(seed.w.lessThan(AMBIENT_KIND.ember))
        const life = select(isEmber, float(3).add(seed.z.mul(2.5)), float(0.9).add(seed.z.mul(0.7))).toVar()
        const age = fract(time.div(life).add(seed.z.mul(7.3))).toVar()
        const fade = float(1).toVar()
        If(age.lessThan(0.1), () => { fade.assign(hermite(age, 0, 10)) })
          .ElseIf(age.greaterThan(0.6), () => { fade.assign(invHermite(age, 0.6, 2.5)) })
        const flicker = sin(age.mul(life).mul(27).add(seed.x.mul(60))).mul(0.22).add(0.78)
        const col = fireRamp(mix(float(1), float(0.2), age)).mul(flicker).mul(u.dim).mul(L.emberLight).mul(1.5).mul(emberStreak.z)
        out.assign(vec4(col, fade.mul(w)))
      })
    })
    return out
  })()

  const sprite = new T.SpriteNodeMaterial({ name: 'lava-embers', transparent: true, depthWrite: false, blending: T.AdditiveBlending })
  sprite.positionNode = vertexStageOnly(emberVert.xyz, vec3(0))
  sprite.scaleNode = vertexStageOnly(vec2(emberSize.mul(emberStreak.x), emberSize.mul(emberStreak.y)), vec2(0))
  sprite.rotationNode = vertexStageOnly(Fn(() => {
    const rot = float(0).toVar()
    If(bbOn.greaterThan(0.5).and(emberStreak.y.greaterThan(1.02)), () => {
      rot.assign(atan(emberFlight.y, emberFlight.x.add(1e-5)).sub(Math.PI / 2))
    })
    return rot
  })(), float(0))
  const vEmber = varying(emberShadeVert, 'vLavaEmber')
  const emberDepthTex = createSoftDepthTexture()
  const ep = uv().mul(2).sub(1).toVar()
  const emberShape = Fn(() => {
    const out = float(0).toVar()
    const r2 = ep.dot(ep).toVar()
    If(vEmber.w.greaterThan(0.001).and(r2.lessThan(1.0)), () => {
      const core = float(0).toVar()
      const ax = ep.x.abs().toVar()
      If(ax.lessThan(0.5), () => {
        const axW = float(1).toVar()
        If(ax.greaterThan(0.08), () => { axW.assign(invHermite(ax, 0.08, 1 / 0.42)) })
        const ay = ep.y.abs().toVar()
        const ayW = float(1).toVar()
        If(ay.greaterThan(0.25), () => { ayW.assign(invHermite(ay, 0.25, 1 / 0.75)) })
        core.assign(axW.mul(ayW))
      })
      const haloBase = invHermite(r2.sqrt(), 0, 1).toVar()
      const soft = softParticleDepthFactor(float(0.35), {
        depthTex: emberDepthTex,
        nearFade: true,
        nearStart: 0.35,
        nearEnd: 1.1,
        minRange: 0.25,
        maxRange: 1.0,
        scaleByFlameSoftness: true,
      })
      out.assign(core.add(haloBase.mul(haloBase).mul(0.22)).mul(soft))
    })
    return out
  })()
  // AdditiveBlending: soft factor already multiplies colorNode directly via emberShape (#684).
  sprite.colorNode = vEmber.xyz.mul(emberShape)
  sprite.opacityNode = vEmber.w
  return sprite
}

function buildSmokeMaterial(): T.SpriteNodeMaterial {
  const u = makeObjectUniforms()
  const slotA = attribute('lavaSlotA', 'vec4')
  const slotB = attribute('lavaSlotB', 'vec4')
  const slotC = attribute('lavaSlotC', 'vec2')
  const hot = hotExposureNode(), L = fireLookNodes()
  const { swellLift, bedDepth, lifeCycle } = makeAmbientHelpers(u, slotA)

  // Returns vec4(worldPos, alpha) for both vents (mode 0) and ambient shoreline smoke (mode 1).
  const smokeVert = Fn(() => {
    const outPos = vec3(0, 0, 0).toVar()
    const outAlpha = float(0).toVar()
    If(u.mode.lessThan(0.5), () => {
      const origin = slotA.xyz, birth = slotA.w
      const radius = slotB.x, heightArg = slotB.y, intensity = slotB.z
      const randX = slotB.w, randY = slotC.x
      const lifetime = 8
      const age = fract(u.clock.sub(birth).mul(0.125).add(randX)).toVar()
      const angle = randY.mul(Math.PI * 2).toVar()
      const r = radius.mul(age.mul(2).add(0.5)).mul(randX.sqrt()).toVar()
      const drift = u.wind.mul(age).mul(lifetime).toVar()
      outPos.assign(origin.add(vec3(angle.cos().mul(r).add(drift.x), age.mul(heightArg), angle.sin().mul(r).add(drift.y))))
      const f = float(1).toVar()
      If(age.lessThan(0.1), () => { f.assign(hermite(age, 0, 10)) })
        .ElseIf(age.greaterThan(0.45), () => { f.assign(invHermite(age, 0.45, 1 / 0.55)) })
      outAlpha.assign(f.mul(intensity).mul(0.34).mul(L.smoke))
    }).Else(() => {
      const seed = slotA, camXZ = cameraPosition.xz, invBox = 1 / AMBIENT_BOX
      const life = float(5).add(seed.z.mul(3)).toVar()
      const { age, own } = lifeCycle(life)
      const home = fract(own.sub(camXZ.mul(invBox))).sub(0.5).mul(AMBIENT_BOX).add(camXZ).toVar()
      outPos.assign(vec3(home.x, u.level, home.y))
      const offCentre = home.sub(camXZ).abs().toVar()
      const m = offCentre.x.max(offCentre.y).toVar()
      const inBox = float(1).toVar()
      If(m.greaterThan(AMBIENT_BOX * 0.38), () => {
        If(m.lessThan(AMBIENT_BOX * 0.5), () => { inBox.assign(invHermite(m, AMBIENT_BOX * 0.38, 1 / (AMBIENT_BOX * 0.12))) })
          .Else(() => { inBox.assign(0) })
      })
      const emberCap = u.embers.min(1).toVar()
      If(emberCap.greaterThan(0.02).and(inBox.greaterThan(0.02)), () => {
        const depth = bedDepth(home).toVar()
        If(depth.greaterThan(-0.12).and(depth.lessThan(0.95)), () => {
          const shore = float(1).toVar()
          If(depth.lessThan(0.12), () => { shore.assign(hermite(depth, -0.12, 1 / 0.24)) })
            .ElseIf(depth.greaterThan(0.45), () => { shore.assign(invHermite(depth, 0.45, 2)) })
          If(shore.greaterThan(0.02), () => {
            const fade = float(1).toVar()
            If(age.lessThan(0.1), () => { fade.assign(hermite(age, 0, 10)) })
              .ElseIf(age.greaterThan(0.6), () => { fade.assign(invHermite(age, 0.6, 2.5)) })
            const drift = u.wind.mul(age).mul(life).mul(0.6).toVar()
            outPos.assign(vec3(home.x.add(drift.x), u.level.add(0.04).add(swellLift(home)).add(age.mul(3.5)), home.y.add(drift.y)))
            outAlpha.assign(fade.mul(shore).mul(inBox).mul(emberCap).mul(0.26).mul(L.smoke))
          })
        })
      })
    })
    return vec4(outPos, outAlpha)
  })().toVar()

  const smokeSize = Fn(() => {
    const isVent = u.mode.lessThan(0.5)
    const ventAge = fract(u.clock.sub(slotA.w).mul(0.125).add(slotB.w))
    const ventSz = slotB.x.mul(2.2).mul(ventAge.add(0.5)).mul(smokeVert.w.greaterThan(0.001).select(1, 0))
    const ambAge = fract(time.div(float(5).add(slotA.z.mul(3))).add(slotA.z.mul(7.3)))
    const ambSz = float(0.9).add(slotA.y).mul(ambAge.add(0.4)).mul(smokeVert.w.greaterThan(0).select(1, 0))
    return select(isVent, ventSz, ambSz)
  })()

  const smokeMetaVert = Fn(() => {
    const a = smokeVert.w.toVar()
    const second = float(0).toVar()
    If(u.mode.lessThan(0.5), () => {
      const age = fract(u.clock.sub(slotA.w).mul(0.125).add(slotB.w)).toVar()
      If(a.greaterThan(0.001).and(age.lessThan(0.4)), () => { second.assign(invHermite(age, 0, 2.5)) })
    }).Else(() => {
      second.assign(1)
      const age = fract(time.div(float(5).add(slotA.z.mul(3))).add(slotA.z.mul(7.3))).toVar()
      If(a.greaterThan(0.001).and(age.lessThan(0.5)), () => { second.assign(hermite(age, 0, 2)) })
    })
    return vec3(a, second, smokeSize)
  })()

  const smokeOffVert = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(u.mode.lessThan(0.5), () => {
      const rand = vec2(slotB.w, slotC.x)
      out.assign(vec4(
        rand.mul(41).add(vec2(0, u.clock.mul(-0.12))),
        rand.mul(17).add(vec2(u.clock.mul(0.05), u.clock.mul(-0.2))),
      ))
    }).Else(() => {
      out.assign(vec4(
        slotA.xy.mul(41).add(vec2(0, time.mul(-0.25))),
        slotA.xy.mul(17).add(vec2(time.mul(0.05), time.mul(-0.2))),
      ))
    })
    return out
  })()

  const smokeWarmVert = Fn(() => {
    return select(u.mode.lessThan(0.5), vec3(0.95, 0.34, 0.08).mul(hot), vec3(0.9, 0.33, 0.08).mul(u.dim))
  })()

  const sprite = new T.SpriteNodeMaterial({ name: 'lava-smoke', transparent: true, depthWrite: false, blending: T.NormalBlending })
  sprite.positionNode = vertexStageOnly(smokeVert.xyz, vec3(0))
  sprite.scaleNode = vertexStageOnly(vec2(smokeSize, smokeSize), vec2(0))
  const vSmokeMeta = varying(smokeMetaVert, 'vLavaSmokeMeta')
  const vSmokeOff = varying(smokeOffVert, 'vLavaSmokeOff')
  const vWarmCol = varying(smokeWarmVert, 'vLavaSmokeWarm')
  const ventGrey = uniform(new T.Color(0x45414a))
  const smokeDepthTex = createSoftDepthTexture()
  const smokeLight = particleLightingNodes()
  const q = uv().mul(2).sub(1).toVar()
  const smokeShade = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const r2 = float(q.dot(q)).toVar()
    If(vSmokeMeta.x.greaterThan(0.001).and(r2.lessThan(0.8464)), () => {
      const isVent = u.mode.lessThan(0.5)
      const ragged = float(fireNoise(q.mul(select(isVent, float(1.8), float(1.9))).add(vSmokeOff.xy))).toVar()
      const pIn = r2.sqrt().add(ragged.mul(0.35)).toVar()
      If(pIn.lessThan(0.92), () => {
        const puffBase = invHermite(pIn, 0, 1 / 0.92).toVar()
        const veil = float(fireNoise(q.mul(3.7).add(vSmokeOff.zw)))
        const puff = puffBase.mul(puffBase.sqrt()).mul(veil.mul(0.75).add(0.3))
        // Volumetric 3D top-down sky/sun crown lighting + warm magma under-bounce (#684).
        const zBulge = float(1.0).sub(r2).max(0.08).sqrt().toVar()
        const nView = vec3(q.x, q.y, zBulge).mul(inverseSqrt(r2.add(zBulge.mul(zBulge)))).toVar()
        const sunView = smokeLight.sunViewDir
        const upView = smokeLight.upViewDir
        const sunWrap = smoothstep(-0.35, 0.85, dot(nView, sunView).clamp(-1, 1))
        const skyCrown = dot(nView, upView).mul(0.5).add(0.5).clamp(0, 1)
        const skyShade = mix(vec3(0.66, 0.64, 0.70), vec3(1.16, 1.14, 1.18), skyCrown)
        const crownLit = mix(vec3(0.85), skyShade.add(vec3(0.32, 0.28, 0.24).mul(sunWrap)), smokeLight.sunDay)
        const underBounce = smoothstep(0.45, -0.75, q.y)
        const col = vec3(0, 0, 0).toVar()
        If(isVent, () => {
          const warm = float(0).toVar()
          If(vSmokeMeta.y.greaterThan(0.001), () => {
            warm.assign(vSmokeMeta.y.mul(underBounce.mul(0.65).add(0.35)))
          })
          const baseCol = crownLit.mul(ventGrey)
          col.assign(mix(baseCol, vWarmCol, warm).add(vWarmCol.mul(underBounce.mul(0.22))).mul(ragged.mul(0.45).add(0.75)))
        }).Else(() => {
          const qyMix = float(0).toVar()
          If(q.y.greaterThan(-0.6), () => {
            If(q.y.lessThan(0.5), () => { qyMix.assign(hermite(q.y, -0.6, 1 / 1.1).mul(0.6)) }).Else(() => { qyMix.assign(0.6) })
          })
          const coolCol = vec3(0.27, 0.25, 0.28).mul(crownLit)
          col.assign(mix(vWarmCol, coolCol, vSmokeMeta.y.max(qyMix)).add(vWarmCol.mul(underBounce.mul(0.18))).mul(ragged.mul(0.4).add(0.8)))
        })
        const soft = softParticleDepthFactor(vSmokeMeta.z.mul(0.55), {
          depthTex: smokeDepthTex,
          nearFade: true,
          nearStart: 1.0,
          nearEnd: 3.5,
          minRange: 0.45,
          maxRange: 4.5,
          scaleByFlameSoftness: true,
        })
        out.assign(vec4(col, puff.mul(vSmokeMeta.x).mul(soft)))
      })
    })
    return out
  })().toVar()
  sprite.colorNode = smokeShade.rgb
  sprite.opacityNode = smokeShade.a
  return sprite
}

const pool = new Map<LavaParticleKind, { material: LavaParticleMaterial; refs: number }>()

export function acquireLavaParticleMaterial(kind: LavaParticleKind): LavaParticleMaterial {
  let entry = pool.get(kind)
  if (!entry) {
    const material = kind === 'flame'
      ? buildFlameMaterial()
      : kind === 'embers'
        ? buildEmbersMaterial()
        : buildSmokeMaterial()
    entry = { material, refs: 0 }
    pool.set(kind, entry)
  }
  entry.refs++
  return entry.material
}

export function releaseLavaParticleMaterial(kind: LavaParticleKind): void {
  const entry = pool.get(kind)
  if (!entry) return
  entry.refs--
  if (entry.refs <= 0) {
    entry.material.dispose()
    pool.delete(kind)
  }
}
