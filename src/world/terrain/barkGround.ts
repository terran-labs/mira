/**
 * Bark that belongs where it stands, by day and by night (#1056, #1117).
 *
 * The owner, 24 December 2026: "vegetation needs to blend as absolutely smoothly as possible into
 * the surrounding terrain environment. I love it when vegetation glows, but I don't love it when
 * the bark of glowing trees fails to match the terrain they are planted in."
 *
 * Three things kept a trunk apart from its ground, and all are put right here for the Archipelago, the
 * Mire and the Desert, whose plants call `bark()`, and for the Glacial trees, which use the same parts
 * in a material of their own (glacialFlora/glacialMaterial.ts):
 *
 *  - Its colour was picked for the plant. Bark now takes its ground's colour from the root up,
 *    all of it at the foot and a share of it to the top, and keeps its own ribs and rings as
 *    lighter and darker places in that colour.
 *  - Its far side went black at night. The night has one low light that casts no shadow, and a dim
 *    fill (starlightNight.ts), and an upright surface turned from the light had only the fill, an
 *    eighth of what level ground has. `lightBarkAtNight` gives it the level ground's own share.
 *  - The ground never goes black at night (#715), and is lifted more than what stands on it (#1156), so on a
 *    dark world a trunk of the ground's own colour stood at half its tone. `fillBarkToGround` ends that.
 *
 * The lowest hand's breadth of a trunk is the exact ground under it, read per vertex (`rootInGround`,
 * #1067). This is the rest of the trunk, so it takes the ground's mean colour, which costs nothing
 * to look up. The root's mix is laid over this one.
 */
import * as T from 'three/webgpu'
import { Fn, If, diffuseColor, diffuseContribution, float, mix, modelWorldMatrix, normalView, positionGeometry, positionLocal, property, renderGroup, smoothstep, uniform, varying, varyingProperty, vec2, vec3, vec4 } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { outdoorMinimum } from './alpineCliffs/surface'
import { seaLevel } from '../seaLevel'
import { mireGroundRun } from './mireZones'
import { LOOK_MIRE, paletteFor } from './palettes'
import { currentFootGround, followMireShore } from './vegBlend'

/** How far bark takes the colour of its ground. */
export const barkGroundBlend = defineParam<number>({
  id: 'flora.barkGroundBlend', label: 'Bark takes the colour of its ground', group: 'Graphics', scope: 'client',
  default: 0.85, min: 0, max: 1, step: 0.05,
})

/** Bark keeps this share of its ground's colour at the top, and all of it at the foot; the fade takes this many metres. */
export const BARK_TOP = 0.45
export const BARK_FADE = 4
/** Bark turned from the night's light takes this much of it, and eases into the lit side over this much. */
const BARK_SHADE = 0.38
const BARK_SHADE_EASE = 0.2

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

// ---------------------------------------------------------------------------------------
// The far side at night
// ---------------------------------------------------------------------------------------

/**
 * What bark facing away from the night's light takes of it, over what it would take by facing it.
 * Level ground takes four parts of the night's one light to one of the fill. Ground throws much of
 * its light back up at what stands on it, so bark never falls below the level ground's own share.
 * The side that faces the light keeps what it had. `nl` is the cosine between the bark's normal and
 * the light.
 */
export const barkNightWrap = (nl: N): N => {
  // A little less the further it turns away, so the far side still shows it is round.
  const shade = nl.mul(0.14).add(1).mul(BARK_SHADE)
  const over = nl.sub(shade)
  return over.mul(over).add(BARK_SHADE_EASE ** 2).sqrt().add(nl).add(shade).mul(0.5).sub(nl.max(0))
}

/**
 * A share of bark's own night light, less the plant's foot. `rootInGround` lights that as the ground is lit, and
 * this fades in where that fades out.
 */
const aboveFoot = (builder: T.NodeBuilder, share: N): N => {
  const own = (builder as N).material?.footOwn
  return own ? share.mul(own()) : share
}

/** Light the far side, from inside a lighting model's `direct`. `night` is 0 by day, 1 on bark, and less on petals and leaves that take a part of it. */
export function lightBarkAtNight(input: N, night: N, builder: T.NodeBuilder): void {
  // The sky's one light only: a headlight must not reach round a trunk.
  if (!input.lightNode?.light?.isDirectionalLight) return
  input.reflectedLight.directDiffuse.addAssign(
    barkNightWrap(normalView.dot(input.lightDirection)).mul(aboveFoot(builder, night)).mul(input.lightColor).mul(diffuseColor.rgb).mul(1 / Math.PI),
  )
}

/**
 * Bark shows at least what bare ground of its colour would on the same face (`outdoorMinimum`), so a trunk is never the
 * dark thing on a pale floor. Call it when every light is in: it fills up what is missing and adds nothing where
 * there is enough. What glows is added after this. By day it does nothing. `wood` is 1 on bark, and `form` its own
 * ribs and rings round 1 (`barkForm`), or a trunk held up by this would be one flat tone.
 */
export function fillBarkToGround(builder: T.NodeBuilder, wood: N, form: N): void {
  const { directDiffuse, indirectDiffuse } = (builder as N).context.reflectedLight
  const bark = aboveFoot(builder, wood).toVar()
  If(bark.greaterThan(0), () => {
    const shown = directDiffuse.add(indirectDiffuse).dot(vec3(0.2126, 0.7152, 0.0722))
    indirectDiffuse.addAssign(outdoorMinimum(normalView, diffuseColor.rgb, shown.div(form)).floor.mul(form).mul(bark))
  })
}

/**
 * The sky's reflection on what is not metal. Three works out a metal's reflection as well and mixes
 * the two by metalness, which on a plant is 0: this is the same light without the half it throws away.
 */
export function plantIndirectSpecular(model: T.PhysicalLightingModel, builder: T.NodeBuilder): void {
  const { singleScatteringDielectric: single, multiScatteringDielectric: multi } = model as N
  const { radiance, iblIrradiance, reflectedLight } = (builder as N).context
  const sky = iblIrradiance.mul(1 / Math.PI)
  reflectedLight.indirectSpecular.addAssign(radiance.mul(single).add(multi.mul(sky)))
  reflectedLight.indirectDiffuse.addAssign(diffuseContribution.mul(single.add(multi).oneMinus()).mul(sky))
}

/** The standard lighting for a plant, with bark lit at night as above. By day it adds nothing. */
export class NightBarkLighting extends T.PhysicalLightingModel {
  constructor(private readonly night: N, private readonly wood: N, private readonly form: N) { super() }
  override direct(input: N, builder: T.NodeBuilder): void {
    super.direct(input, builder)
    lightBarkAtNight(input, this.night, builder)
  }
  override indirectSpecular(builder: T.NodeBuilder): void { plantIndirectSpecular(this, builder) }
  override indirect(builder: T.NodeBuilder): void {
    super.indirect(builder)
    if (this.wood) fillBarkToGround(builder, this.wood, this.form)
  }
}

// ---------------------------------------------------------------------------------------
// The ground's colour in the bark
// ---------------------------------------------------------------------------------------

/**
 * A world's soil and its sand as mean colours: the patches the ground's shader adds with noise are not reproduced.
 * With its wetland shore on (`mireShore`, terrain.mireWetland), the Mire's ground is a `run` of colours from the water up.
 */
export function groundTones(look: number, mireShore = false): { soil: T.Color; sand: T.Color; run?: T.Color[] } {
  if (mireShore && look === LOOK_MIRE) {
    const run = mireGroundRun()
    return { soil: run[run.length - 1], sand: run[1], run }
  }
  const p = paletteFor(look)
  return { soil: new T.Color(p.groundDark).lerp(new T.Color(p.groundLight), 0.5), sand: new T.Color(p.shore) }
}

/** The colour `at` along a run of them: 0 is the first, 1 the second. */
export const runColour = (run: T.Color[], at: N): N =>
  run.slice(1).reduce((c: N, next, i) => mix(c, vec3(tone(next)), at.sub(i).clamp(0, 1)), vec3(tone(run[0])))

/** A colour as a shader constant, to four places. */
const tone = (c: T.Color): T.Vector3 => new T.Vector3(+c.r.toFixed(4), +c.g.toFixed(4), +c.b.toFixed(4))

/** The shore's sand goes from nine tenths of the ground to none of it between these heights over the water (material.ts, at the default `terrain.blendWidth`). */
const SAND = 0.9
const SAND_LOW = 1.4
const SAND_HIGH = 11

/** Bark's own light and dark places, round 1: its ribs and rings, whatever colour it takes. Only a `BarkMaterial` sets it, with its colour. */
export const barkForm: N = property('float', 'BarkForm')

/** Bark at this height up its plant, as the root's blend leaves it: 1 is all ground, `top` what is left of it above. In metres. */
export const barkGroundShare = (up: N, top = BARK_TOP, fade: N = BARK_FADE): N => smoothstep(0, fade, up).mul(top - 1).add(1)

/** x: `barkGroundBlend`, y: the water's height. */
const state = new T.Vector2(barkGroundBlend.value, 0)
const stateU = uniform(state).setGroup(renderGroup).onRenderUpdate(() => state.set(barkGroundBlend.value, seaLevel()))

/**
 * What a vertex tells its pixels about its bark: x, how much of its ground is sand, or on the
 * Mire's wetland shore where in its run of colours it is; y, how much of the ground's
 * colour it takes; z, how far up the foot's climb it is, and w, how far its ground leans towards the light: only
 * `rootInGround` sets those two. One of the sixteen inputs a desktop's pixel shader has, not two: with the ground's
 * colour in it and the foot beside it, the Desert's and the Archipelago's plants had none left (#1067).
 */
const barkPlace: N = varyingProperty('vec4', 'vBarkPlace')
/** In the vertex stage: the share of the sky the ground under the foot gets. */
const footSkyAt: N = property('float', 'FootSky')

/**
 * A plant's material whose bark matches its ground. Call `bark` before the first build.
 *
 * The colour goes in after three has applied the texture, the vertex colours and the instance's: put
 * into `colorNode` it would be multiplied by the plant's own tint again (#728), and a colour node
 * would change what the leaves' cut-out shadows are made of. It is a method of the class, so that
 * `rootInGround`, which wraps the class's, can still lay the foot over it.
 */
export class BarkMaterial extends T.MeshStandardNodeMaterial {
  /** The colour of the ground it stands in, and how much of that its bark takes. */
  private barkGround: N = null
  /** Per vertex: the first two numbers of `barkPlace`. */
  private barkVertex: N = null
  /** Where `rootInGround` puts how far up the foot's climb a point is, in place of an input of its own. */
  readonly footUp: N = barkPlace.z
  /** And where it puts how far its ground leans towards the light (`footLean`). */
  readonly footSlope: N = barkPlace.w
  /** And the share of the sky its ground gets. */
  readonly footSkyAt: N = footSkyAt
  /** Where a pixel finds that share: an input of its own, or a place in one `sharedInput` made. */
  footSky: N = varying(footSkyAt)
  /** On the Mire: whether its wetland shore is on (#919), built in as the ground has it. Never on any other world. An own property, so it is in the shader's key. */
  mireShore?: boolean
  /** How much of its far side a point has lit: 0 by day, all of it on bark, and a part on petals and leaves. */
  private barkNight: N = null
  /** 1 where the wood is drawn as the ground itself, for a plant that reads the ground it stands in. */
  private barkRoot: N = null

  /**
   * `wood` is 1 on bark and 0 elsewhere, from the mesh. `look` is the world. `dusk` is 0 by day.
   * `upright` is what has its far side lit, where that is more than the bark. `top` is the share of
   * its ground's colour a trunk keeps above its foot, and `fade` how many metres up that is reached.
   * `foot` is for a plant that reads the very ground it stands in. Its `colour` takes the place of the
   * world's mean soil, and where `share` is 1 the wood is that ground and nothing else, without ribs or
   * a night light of its own, so no line shows where the two meet (#568). Both are read per pixel.
   */
  bark(wood: N, look: number, dusk: N, { upright = wood, top = BARK_TOP, fade = BARK_FADE, foot }: { upright?: N; top?: number; fade?: N; foot?: { colour: N; share: N } } = {}): void {
    if (look !== LOOK_MIRE) this.mireShore = false
    else if (this.mireShore === undefined) followMireShore(this, () => this.bark(wood, look, dusk, { upright, top, fade, foot }))
    // Where there is no terrain there is no shore either.
    const shore = this.mireShore ? currentFootGround() : null
    const { soil, sand, run } = groundTones(look, !!shore)
    const up = positionGeometry.y
    const share = barkGroundShare(up, top, fade).mul(stateU.x).mul(wood)
    if (foot) {
      this.barkGround = vec4(foot.colour, mix(varying(share), 1, foot.share))
      this.barkNight = upright.mul(dusk).mul(foot.share.oneMinus())
      this.barkRoot = foot.share
      return
    }
    // The ground is taken to pass through the plant's own foot.
    const base = modelWorldMatrix.mul(vec4(positionLocal, 1)).y.sub(up)
    // The Mire's shore is its soil, near enough.
    const plain = tone(soil).distanceTo(tone(sand)) < 0.05
    const sandy = plain ? float(0) : smoothstep(SAND_LOW, SAND_HIGH, base.sub(stateU.y)).oneMinus().mul(SAND)
    if (run && shore) {
      // The ground under each vertex itself, not the plant's foot: a tree's height goes with its scale, and
      // the shore's colours change within a metre of it.
      const at = modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz
      const along = Fn(() => {
        const out = float(0).toVar()
        If(share.greaterThan(0), () => {
          const ground = shore.reader.read(at.xz)
          const floor = mix(base, ground.height, shore.reader.on)
          out.assign(shore.look.mireRun(vec3(at.x, floor, at.z), ground.normal.y))
        })
        return out
      })()
      this.barkVertex = vec2(along, share)
      this.barkGround = vec4(runColour(run, barkPlace.x), barkPlace.y)
    } else {
      this.barkVertex = vec2(sandy, share)
      this.barkGround = vec4(plain ? vec3(tone(soil)) : mix(vec3(tone(soil)), vec3(tone(sand)), barkPlace.x), barkPlace.y)
    }
    this.barkNight = upright.mul(dusk)
  }

  /**
   * Three numbers a pixel reads, in one input with the foot's share of the sky. The Desert's, the Archipelago's and
   * the Mire's plants have no input left for that alone, nor for how far they are through a change of shape
   * (`lodFade`, #1015). Call it before `rootInGround`, and read the three in a pixel only: they are written once the
   * vertex is placed.
   */
  sharedInput(own: N): N {
    const input = varying(vec4(own, footSkyAt))
    this.footSky = input.w
    return input.xyz
  }

  // Once three has placed and swayed the vertex. The foot, which wraps this, sets its own number after it.
  override setupPosition(builder: T.NodeBuilder): ReturnType<T.MeshStandardNodeMaterial['setupPosition']> {
    const local = super.setupPosition(builder)
    if (this.barkVertex) barkPlace.assign(vec4(this.barkVertex, 0, 0))
    return local
  }

  override setupDiffuseColor(builder: T.NodeBuilder): void {
    super.setupDiffuseColor(builder)
    if (!this.barkGround) return
    // Its own light and dark places, drawn in the ground's colour.
    const form = diffuseColor.g.sqrt().mul(1.3).add(0.5)
    barkForm.assign(this.barkRoot ? mix(form, 1, this.barkRoot) : form)
    ;(diffuseColor as N).rgb.assign(mix(diffuseColor.rgb, this.barkGround.rgb.mul(barkForm), this.barkGround.a))
  }

  override setupLightingModel(): T.PhysicalLightingModel {
    // All bark takes some of its ground's colour, and nothing else does: that says what is wood.
    // So the ground colour slider at 0 also ends this light for the Mire and the Desert. The Archipelago's wood comes from its mesh.
    return new NightBarkLighting(this.barkNight, this.barkGround && this.barkGround.a.mul(8).min(1), barkForm)
  }
}
