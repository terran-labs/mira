import { color, joint, mix, sides, smooth, type Coat } from '../../worldFauna/sculpt'
import type { Group } from 'three/webgpu'
import { part, sculpt, Skin, type Tier } from './parts'
import type { SkimmerBuilder, SkimmerPose } from './types'

const { sin, cos, PI } = Math
const shale = color(0x203847), lagoon = color(0x38787a), salt = color(0xffebcb)
const rust = color(0xc45232), apricot = color(0xffbc70), pupil = color(0x100e20)
const span = 2.02, shoulder = .119, step = (span * .5 - shoulder) / 5
const chords = [
  [0, .045, .13, .26, .39, .54, .68, .79, .86, .91, .97, 1],
  [0, .13, .37, .68, .87, .96, 1],
  [0, .32, .82, 1],
]

function membrane(tier: Tier, side: number, panel: number) {
  const skin = new Skin()
  const rows = [9, 4, 2][tier], chord = chords[tier]
  // Two skins meet along the lips. The narrow rust hem has actual windows
  // between its ribs, so the sky shows through on the opaque coat draw.
  for (const surface of sides) {
    skin.patch(rows, chord.length - 1, side === surface, (u, _v, i, j) => {
      const t = chord[j]
      const offset = (panel ? -.009 : -.027) * (1 - u) + (step + (panel === 4 ? 0 : .009)) * u
      const reach = (step * panel + offset) / (step * 5)
      const centre = -.065 + .073 * sin(PI * reach) - .236 * reach ** 2
      const width = .021 + .729 * Math.sqrt(Math.max(0, 1 - reach)) * (1 - .18 * reach)
      const arch = sin(PI * t)
      const rib = .5 + .5 * cos(PI * i)
      const x = centre + (.5 - t) * width + .006 * rib * t ** 4
      const y = width * arch * (.039 + surface * (.068 - .047 * t) + rib * .009) - .024 * t * t
      const band = sin(16 * reach + 5 * t + 2 * sin(8 * t))
      const ink = surface > 0 ? mix(shale, lagoon, .54 + .4 * band) : mix(salt, apricot, .21 + .18 * band)
      const seam = mix(rust, apricot, rib * .56 + .27 * t)
      const tint = mix(ink, seam, Math.max(1 - smooth(t, 0, .13), smooth(t, .68, .91), smooth(reach, .76, 1)))
      if (surface > 0 && t > .15 && t < .68) {
        const d = Math.hypot((reach - .56) * 1.7, t - .4)
        tint.lerp(salt, .8 * (1 - smooth(Math.abs(d - .126), .01, .065)))
      }
      return [x, y, side * offset, tint]
    }, (i, j) => tier < 2 && i % 2 === 1 && j === chord.length - 3)
  }
  return skin.finish()
}

function fin(ctx: Coat, body: Group, side: number) {
  const panels: Group[] = []
  for (let i = 0; i < 5; i++) {
    const hinge = joint(panels[i - 1] ?? body, 'Fin hinge', 0, 0, side * (i ? step : shoulder))
    part(ctx, hinge, 'Rust veil', tier => membrane(tier, side, i))
    panels.push(hinge)
  }
  return (p: SkimmerPose) => {
    let previous = 0
    for (let i = 0; i < panels.length; i++) {
      // Specify absolute slopes so the travelling wave cannot accumulate
      // enough rotation to double the tip back through the belly.
      const angle = (.061 + p.amplitude * (.18 + .11 * i) * sin(p.ripple - i * .86)) * (1 - p.settle)
      const pivot = panels[i]
      pivot.rotation.x = -side * (angle - previous)
      if (!i) pivot.position.y = .006 - .067 * p.settle
      previous = angle
    }
  }
}

export const dustSkimmer: SkimmerBuilder = (ctx, root) => {
  const body = joint(root, 'Dust skimmer', 0, .108)
  sculpt(ctx, body, 'Soft keel and mantle', (s, tier) => {
    const profile = [[-.58, .002, 0, .021, .035], [-.38, 0, 0, .046, .126],
      [-.18, 0, 0, .081, .18], [0, .001, 0, .103, .2],
      [.144, .002, 0, .105, .209], [.25, .004, 0, .084, .197],
      [.321, .003, 0, .063, .157], [.362, 0, 0, .024, .096]]
    s.loft(tier === 2 ? [profile[0], profile[2], profile[4], profile[6], profile[7]] : profile,
      (p, top, flank) => {
        const streak = .5 + .5 * cos(23 * p.x + flank ** 2 * 7)
        const mantle = mix(shale, lagoon, streak * .77)
        const line = smooth(Math.abs(flank), .76, .99) * smooth(top, -.03, .24)
        return mix(mix(salt, mantle, smooth(top, -.25, .22)), apricot, line)
      }, { rings: [14, 8, 4][tier], steps: tier ? 1 : 2 })
    if (tier === 2) return
    for (const side of sides) {
      s.loft([[.237, 0, .09 * side, .034, .044], [.335, -.012, .125 * side, .039, .044],
        [.412, -.014, .116 * side, .028, .035], [.439, 0, .099 * side, .009, .014]],
      (_, top) => mix(apricot, rust, top * .46 + .5), { rings: tier ? 5 : 8, steps: tier ? 1 : 2 })
    }
    s.loft([[.35, -.011, -.088, .004], [.356, -.023, 0, .006], [.35, -.011, .088, .004]],
      shale, { axis: [-1, 0, 0], rings: 5, steps: 2 })
  })
  const tail = joint(body, 'Streamered tail', -.435, 0)
  sculpt(ctx, tail, 'Paddle', (s, tier) => {
    const profile = [[-.57, .002, 0, .004, .012], [-.526, 0, 0, .019, .071],
      [-.415, -.003, 0, .015, .043], [-.32, 0, 0, .019, .022],
      [-.166, .003, 0, .022, .035], [.023, 0, 0, .038, .076]]
    s.loft(tier === 2 ? [profile[0], profile[1], profile[3], profile[5]] : profile,
      (_, top, _side, t) => mix(apricot, mix(rust, shale, .6 + .4 * top), smooth(t, .1, .64)),
      { rings: [10, 6, 4][tier], steps: tier ? 1 : 2 })
  })
  const eyes = sides.map(side => {
    const stalk = joint(body, 'Eye stalk', .226, .041, .119 * side)
    sculpt(ctx, stalk, 'Eye cup', (s, tier) => {
      const path = [[0, 0, 0, .037], [.009, .052, side * .019, .021],
        [.038, .115, side * .041, .037], [.056, .13, side * .048, .04]]
      s.loft(tier === 2 ? [path[0], path[1], path[3]] : path,
        (_, _top, _side, t) => mix(lagoon, apricot, t ** 2),
        { rings: [9, 5, 4][tier], steps: tier ? 1 : 2 })
    })
    const eye = joint(stalk, 'Eye', .067, .137, side * .05)
    sculpt(ctx, eye, 'Jet eye', (s, tier) => {
      s.loft([[-.021, 0, 0, .018], [.012, 0, 0, .038], [.039, 0, 0, .009]],
        pupil, { rings: [10, 6, 3][tier], steps: tier ? 1 : 3 })
      if (tier === 2) return
      s.oval([.032, .013, side * .013], [.008, .008, .009], 0xf9ffff, 0, tier ? 4 : 6)
      if (!tier) s.oval([.036, -.005, 0], [.004, .004, .004], 0x83ebdf, 0, 5)
    }, true)
    return eye
  })
  const fins = sides.map(side => fin(ctx, body, side))
  return {
    span, length: 1.444, eyes,
    pose(p) {
      const air = 1 - p.settle
      body.rotation.x = -p.bank * air
      tail.rotation.y = .18 * sin(p.ripple - 1.6) * air * p.amplitude
      tail.rotation.z = .085 * p.settle
      for (const eye of eyes) {
        eye.parent!.rotation.set(0, -p.look, -.34 * p.settle)
        eye.scale.y = 1 - .96 * p.blink
      }
      for (const wave of fins) wave(p)
    },
  }
}
