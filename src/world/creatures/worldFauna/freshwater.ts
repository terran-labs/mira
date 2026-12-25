/**
 * Procedural freshwater lake animals sculpted into the shared `FaunaBatch` skinned-mesh
 * pipeline (`fur` + `polished` materials, zero extra shader pipelines, <= 9 bones each so
 * `maxBones` never grows past the deer):
 * - River otter: streamlined dark-chestnut swimmer with pale throat, whiskers, sinuous rudder
 *   tail, corkscrew swimming, playful belly-up back-floating, and curious underwater glances.
 * - Western painted pond turtle: domed olive-charcoal carapace with warm amber-vermilion rim
 *   markings, ochre plastron, striped head/neck, calm log basking, and four-flipper bed gliding.
 * - Common diving loon: bold black-and-white checkered alpine plumage, dark emerald head with
 *   crisp white ribbed necklace collar, dagger bill, ruby eye, peering pose, and smooth deep dives.
 */
import type * as THREE from 'three/webgpu'
import type { Coat } from './sculpt'
import { Sculpt, color, joint, mix, sides, smooth } from './sculpt'

const otterDark = color(0x36241a)
const otterMid = color(0x5b3e2b)
const otterCream = color(0xc9b69c)
const otterNose = color(0x1f1714)

const turtleShell = color(0x283422)
const turtleScute = color(0x3a4a2f)
const turtleRim = color(0xba5b29)
const turtlePlastron = color(0xdab76c)
const turtleSkin = color(0x2c3825)
const turtleStripe = color(0xd8b857)

const loonBlack = color(0x161a1c)
const loonWhite = color(0xf0f2ee)
const loonGreen = color(0x14332a)
const loonBelly = color(0xe4e8e4)
const loonCrimson = color(0xa51d26)

export interface FreshwaterLook {
  /** 0..1 forward swimming speed. */
  pace: number
  /** 0..1 fully underwater. */
  submerged: number
  /** 0..1 calm basking or belly-up back-floating rest. */
  rest: number
  /** 0..1 playful corkscrew / back-float / underwater peering. */
  play: number
  /** 0..1 quiet visitor curiosity. */
  curiosity: number
  /** Head turn angle toward visitor (radians). */
  turn: number
}

/**
 * River otter (~8 bones: torso, hindquarters, tail, head, 4 webbed paws).
 * Local +X forward, +Y up, +Z right; origin sits at mid-torso so roll spins cleanly on axis.
 */
export function riverOtter(ctx: Coat, root: THREE.Group, scale = 1): (t: number, look: FreshwaterLook) => void {
  root.scale.setScalar(scale)
  const bodyRoot = joint(root, 'Otter body')

  // Front torso: sleek hydrodynamic chest tapering cleanly into the neck (seamless coat shading).
  const torso = new Sculpt(ctx, bodyRoot, 'Otter torso')
  const otterCoat = (_p: THREE.Vector3, top: number) => {
    const dorsal = mix(otterMid, otterDark, smooth(top, -0.1, 0.72))
    const belly = (1 - smooth(top, -0.62, -0.05)) * 0.56
    return mix(dorsal, otterCream, belly)
  }
  torso.loft([
    [-0.14, 0.0, 0, 0.088, 0.086],
    [-0.04, 0.008, 0, 0.094, 0.092],
    [0.09, 0.012, 0, 0.088, 0.084],
    [0.21, 0.022, 0, 0.072, 0.070],
    [0.31, 0.036, 0, 0.058, 0.056],
  ], otterCoat, { rings: 12, steps: 2, coat: 0.005, grain: 2.2 })
  torso.finish()

  // Flexible hindquarters pivot for sinuous underwater undulation (identical coat blend across seam).
  const hips = joint(bodyRoot, 'Otter hips', -0.13, 0, 0)
  const rear = new Sculpt(ctx, hips, 'Otter hindquarters')
  rear.loft([
    [-0.25, -0.004, 0, 0.058, 0.056],
    [-0.14, 0.002, 0, 0.082, 0.080],
    [0.0, 0.0, 0, 0.089, 0.086],
  ], otterCoat, { rings: 11, steps: 2, coat: 0.005, grain: 2.2 })
  rear.finish()

  // Long muscular tapering rudder tail (signature otter silhouette).
  const tailPivot = joint(hips, 'Otter tail', -0.24, -0.004, 0)
  const tail = new Sculpt(ctx, tailPivot, 'Otter tail')
  tail.loft([
    [-0.44, -0.006, 0, 0.011, 0.012],
    [-0.31, -0.004, 0, 0.024, 0.028],
    [-0.16, -0.002, 0, 0.040, 0.044],
    [0.0, 0.0, 0, 0.056, 0.054],
  ], (_p, top) => mix(otterMid, otterDark, smooth(top, -0.2, 0.65)),
    { rings: 10, steps: 2, grain: 2.5 })
  tail.finish()

  // Rounded playful otter head with pale cheeks, little round ears, glossy eyes, and whiskers.
  const headPivot = joint(bodyRoot, 'Otter head', 0.31, 0.038, 0)
  const head = new Sculpt(ctx, headPivot, 'Otter head')
  const eyes = new Sculpt(ctx, headPivot, 'Otter eyes', true)
  head.loft([
    [-0.04, -0.004, 0, 0.052, 0.054],
    [0.02, 0.004, 0, 0.058, 0.064],
    [0.08, 0.0, 0, 0.048, 0.056],
    [0.135, -0.008, 0, 0.032, 0.042],
    [0.162, -0.012, 0, 0.016, 0.022],
  ], (_p, top, _f, along) => {
    const crown = mix(otterMid, otterDark, smooth(top, -0.1, 0.72))
    const throat = (1 - smooth(top, -0.62, -0.05)) * 0.56
    const cheeks = (1 - smooth(top, -0.35, 0.25)) * smooth(along, 0.2, 0.9) * 0.78
    return mix(crown, otterCream, Math.max(throat, cheeks))
  }, { rings: 12, steps: 2, grain: 2.5 })
  for (const s of sides) {
    // Small rounded ears set low on the sides of the head.
    head.oval([0.005, 0.034, s * 0.054], [0.014, 0.014, 0.010], otterDark, 0, 7)
    // Glossy dark button eyes.
    eyes.oval([0.085, 0.020, s * 0.044], [0.012, 0.012, 0.010], 0x161210, 0, 8)
    eyes.oval([0.092, 0.024, s * 0.050], [0.003, 0.003, 0.002], 0xfff4e0, 0, 5)
    // Crisp bright whiskers (4 per side, lean triangles).
    for (let w = 0; w < 3; w++) {
      const yOff = -0.010 + w * 0.006
      const sweep = -0.018 + w * 0.010
      head.tube([
        [0.132, yOff, s * 0.030, 0.0014],
        [0.132 + sweep, yOff - 0.004, s * 0.082, 0.0006],
      ], otterCream, 4, 1)
    }
  }
  // Wide dark diamond nose pad.
  eyes.oval([0.160, -0.006, 0], [0.014, 0.012, 0.018], otterNose, 0, 8)
  head.finish()
  eyes.finish()

  // Four articulated webbed paws (forepaws fold on chest during back-floating, hind paws paddle).
  const forePaws = sides.map(s => {
    const p = joint(bodyRoot, `Otter forepaw ${s > 0 ? 'R' : 'L'}`, 0.16, -0.048, s * 0.072)
    const sc = new Sculpt(ctx, p, 'Otter forepaw')
    sc.loft([
      [0, 0.01, 0, 0.022, 0.020],
      [-0.01, -0.055, s * 0.012, 0.017, 0.016],
      [0.015, -0.082, s * 0.014, 0.011, 0.024],
    ], otterDark, { rings: 7, steps: 1 })
    sc.finish()
    return { p, s }
  })
  const hindPaws = sides.map(s => {
    const p = joint(hips, `Otter hindpaw ${s > 0 ? 'R' : 'L'}`, -0.15, -0.044, s * 0.070)
    const sc = new Sculpt(ctx, p, 'Otter hindpaw')
    sc.loft([
      [0, 0.01, 0, 0.026, 0.022],
      [-0.045, -0.048, s * 0.016, 0.018, 0.020],
      [-0.088, -0.068, s * 0.018, 0.012, 0.032],
    ], otterDark, { rings: 7, steps: 1 })
    sc.finish()
    return { p, s }
  })

  return (t, look) => {
    const swim = 1 - look.rest
    // Each beat is steady, and only how far it swings changes. A clock times a changing speed leaps whole strokes in a
    // frame: the tail flew from side to side whenever the otter turned over to float.
    const beat = t * 5
    const wave = Math.sin(beat) * swim
    const wave2 = Math.sin(beat - 1.15) * swim

    // Sinuous dorsoventral + lateral body undulation (classic river otter propulsion).
    hips.rotation.z = 0.24 * wave * (0.4 + 0.6 * look.pace)
    hips.rotation.y = 0.14 * Math.cos(beat * 0.5) * swim
    tailPivot.rotation.z = 0.36 * wave2 * (0.4 + 0.6 * look.pace)
    tailPivot.rotation.y = 0.20 * Math.sin(beat * 0.5 - 0.8) * swim

    // Playful head tilt during back-floating or curious underwater visits.
    headPivot.rotation.z = 0.26 * look.rest - 0.10 * wave + 0.12 * look.curiosity
    headPivot.rotation.y = look.turn * (0.65 + 0.35 * look.curiosity) + 0.14 * Math.sin(t * 1.4) * look.rest
    headPivot.rotation.x = 0.16 * Math.sin(t * 1.9) * (look.rest + look.curiosity * 0.6)

    for (const { p, s } of forePaws) {
      // Tucked sleekly along ribs when cruising underwater; folded neatly onto chest when back-floating!
      const chestPat = Math.sin(t * 4.2 + s * 1.4) * 0.16 * look.rest
      p.rotation.z = -0.85 * swim + 0.28 * look.rest + chestPat
      p.rotation.x = s * (-0.18 * swim + 0.92 * look.rest)
    }
    for (const { p, s } of hindPaws) {
      const side = s > 0 ? 0 : Math.PI * 0.65
      const kick = Math.sin(beat + side) * 0.42 * swim + Math.sin(t * 3.4 + side) * 0.22 * look.rest
      p.rotation.z = -0.55 * swim + kick
      p.rotation.x = s * 0.16
    }
  }
}

/**
 * Western painted freshwater pond turtle (~7 bones: carapace/plastron, head/neck, 4 webbed flippers).
 * Local +X forward, +Y up, +Z right; origin sits at bottom-centre of the plastron.
 */
export function pondTurtle(ctx: Coat, root: THREE.Group, scale = 1): (t: number, look: FreshwaterLook) => void {
  root.scale.setScalar(scale)
  const shellPivot = joint(root, 'Turtle shell')

  // Domed carapace + warm ochre plastron painted with crisp scute patterns and vermilion rim.
  const shell = new Sculpt(ctx, shellPivot, 'Turtle carapace')
  shell.loft([
    [-0.165, 0.022, 0, 0.012, 0.042],
    [-0.125, 0.044, 0, 0.040, 0.112],
    [-0.045, 0.056, 0, 0.054, 0.136],
    [0.040, 0.054, 0, 0.052, 0.132],
    [0.118, 0.040, 0, 0.036, 0.102],
    [0.155, 0.020, 0, 0.010, 0.038],
  ], (p, top, flank) => {
    if (top < -0.18) return turtlePlastron
    // Warm amber-vermilion painted border along the lower carapace margin.
    const rimBand = (1 - smooth(top, 0.05, 0.34)) * smooth(Math.abs(flank), 0.52, 0.92)
    // Subtle dark hex/ring scute grooves across the dome.
    const ridge = 0.5 + 0.5 * Math.sin(p.x * 46) * Math.cos(p.z * 38)
    const dome = mix(turtleShell, turtleScute, ridge * 0.65)
    return mix(dome, turtleRim, rimBand * 0.85)
  }, { rings: 14, steps: 2, grain: 2.0 })
  // Short tapered dark tail at rear of shell.
  shell.loft([
    [-0.215, 0.016, 0, 0.004, 0.005],
    [-0.165, 0.022, 0, 0.011, 0.012],
  ], turtleSkin, { rings: 6, steps: 1 })
  shell.finish()

  // Extendable olive-striped head & neck (stretches upward to soak in the sun while basking).
  const headPivot = joint(shellPivot, 'Turtle head', 0.145, 0.036, 0)
  const head = new Sculpt(ctx, headPivot, 'Turtle head')
  const eyes = new Sculpt(ctx, headPivot, 'Turtle eyes', true)
  head.loft([
    [-0.025, 0.0, 0, 0.018, 0.019],
    [0.025, 0.005, 0, 0.017, 0.018],
    [0.068, 0.010, 0, 0.022, 0.023],
    [0.105, 0.008, 0, 0.016, 0.017],
    [0.122, 0.005, 0, 0.007, 0.008],
  ], (_p, top, flank) => {
    // Signature yellow neck and cheek stripes of a western painted turtle.
    const stripe = smooth(Math.abs(flank), 0.65, 0.92) * (1 - smooth(Math.abs(top), 0.18, 0.45))
    return mix(turtleSkin, turtleStripe, stripe * 0.85)
  }, { rings: 9, steps: 1 })
  for (const s of sides) {
    eyes.oval([0.088, 0.016, s * 0.018], [0.006, 0.006, 0.005], 0x161410, 0, 6)
  }
  head.finish()
  eyes.finish()

  // Four articulated webbed paddle flippers.
  const flippers = [
    { x: 0.088, y: 0.024, z: 0.105, fore: true, s: 1 },
    { x: 0.088, y: 0.024, z: -0.105, fore: true, s: -1 },
    { x: -0.095, y: 0.022, z: 0.098, fore: false, s: 1 },
    { x: -0.095, y: 0.022, z: -0.098, fore: false, s: -1 },
  ].map(({ x, y, z, fore, s }) => {
    const p = joint(shellPivot, `Turtle ${fore ? 'fore' : 'hind'} flipper ${s > 0 ? 'R' : 'L'}`, x, y, z)
    const sc = new Sculpt(ctx, p, 'Turtle flipper')
    const len = fore ? 0.095 : 0.085
    sc.loft([
      [0, 0, 0, 0.013, 0.014],
      [fore ? 0.018 : -0.022, -0.005, s * len * 0.55, 0.011, 0.020],
      [fore ? 0.010 : -0.036, -0.008, s * len, 0.006, 0.026],
    ], (_p, top) => mix(turtleSkin, turtleStripe, 0.25 * smooth(top, 0.2, 0.8)), { rings: 6, steps: 1 })
    sc.finish()
    return { p, fore, s }
  })

  return (t, look) => {
    // Stretch head up calmly while basking in the sun; hold sleekly forward while underwater gliding.
    const extend = 0.018 * look.rest
    headPivot.position.x = 0.145 + extend
    headPivot.rotation.z = 0.28 * look.rest + 0.08 * look.curiosity + 0.04 * Math.sin(t * 1.1)
    headPivot.rotation.y = look.turn * 0.55 + 0.12 * Math.sin(t * 0.55) * look.rest

    const swim = 1 - look.rest
    const stroke = t * (2.6 + 1.4 * look.pace)
    for (const { p, fore, s } of flippers) {
      const phaseOffset = fore ? (s > 0 ? 0 : Math.PI) : (s > 0 ? Math.PI * 0.85 : -Math.PI * 0.15)
      const sweep = Math.sin(stroke + phaseOffset) * swim
      const feather = Math.cos(stroke + phaseOffset) * swim
      // Calm basking splays hind legs lazily back and rests forelegs on the log.
      const baskY = fore ? s * 0.35 : -s * 0.55
      p.rotation.y = baskY * look.rest + s * (0.48 * sweep)
      p.rotation.x = -s * (0.14 * look.rest + 0.22 * feather)
    }
  }
}

/**
 * Common Diving Loon (~7 bones: checkered body, curved neck/head + dagger bill, ruby eyes,
 * 2 sleek wings, 2 rear webbed feet).
 * Local +X forward, +Y up, +Z right; origin sits at waterline belly height.
 */
export function divingLoon(ctx: Coat, root: THREE.Group): (t: number, look: FreshwaterLook) => void {
  const bodyPivot = joint(root, 'Loon body')

  // Streamlined boat-shaped loon body with iconic geometric white-on-black checkered back.
  const body = new Sculpt(ctx, bodyPivot, 'Loon body')
  body.loft([
    [-0.36, 0.03, 0, 0.018, 0.036],
    [-0.26, 0.05, 0, 0.068, 0.095],
    [-0.08, 0.07, 0, 0.105, 0.140],
    [0.10, 0.075, 0, 0.108, 0.136],
    [0.24, 0.085, 0, 0.082, 0.095],
    [0.32, 0.105, 0, 0.050, 0.056],
  ], (p, top, flank) => {
    if (top < -0.25) return loonBelly
    // Crisp white rectangular checkerboard rows across the upper mantle & scapulars!
    const onBack = smooth(top, -0.02, 0.28) * (1 - smooth(p.x, 0.19, 0.27)) * smooth(p.x, -0.29, -0.19)
    const row = Math.sin(p.x * 52) > -0.05
    const col = Math.cos(flank * 16) > -0.05
    const checker = onBack > 0.2 && row && col ? onBack : 0
    return mix(loonBlack, loonWhite, checker * 0.96)
  }, { rings: 14, steps: 2, grain: 2.0 })
  body.finish()

  // Graceful neck + dark emerald head + crisp white ribbed necklace collar + black dagger bill.
  const neckPivot = joint(bodyPivot, 'Loon neck', 0.27, 0.10, 0)
  const head = new Sculpt(ctx, neckPivot, 'Loon head and neck')
  const wet = new Sculpt(ctx, neckPivot, 'Loon eyes and bill', true)
  head.loft([
    [-0.02, -0.02, 0, 0.044, 0.046],
    [0.02, 0.055, 0, 0.036, 0.038],
    [0.035, 0.135, 0, 0.033, 0.035],
    [0.045, 0.205, 0, 0.038, 0.040],
    [0.075, 0.232, 0, 0.044, 0.042],
    [0.120, 0.228, 0, 0.032, 0.030],
    [0.145, 0.222, 0, 0.016, 0.016],
  ], (p, _top, flank) => {
    // Crisp white vertical-striped collar band mid-neck (the unmistakable Common Loon necklace).
    const inCollar = p.y > 0.085 && p.y < 0.145 && Math.abs(flank) > 0.18
    const stripe = inCollar && Math.sin(flank * 28) > -0.15
    if (stripe) return loonWhite
    return mix(loonBlack, loonGreen, smooth(p.y, 0.14, 0.23))
  }, { rings: 12, steps: 2, grain: 2.5 })
  // Sleek tapered dark dagger bill.
  wet.loft([
    [0.135, 0.224, 0, 0.014, 0.012],
    [0.190, 0.220, 0, 0.008, 0.007],
    [0.242, 0.216, 0, 0.002, 0.002],
  ], 0x1b2024, { rings: 7, steps: 1 })
  // Iconic ruby-crimson glossy eyes!
  for (const s of sides) {
    wet.oval([0.106, 0.234, s * 0.034], [0.009, 0.009, 0.007], loonCrimson, 0, 7)
    wet.oval([0.110, 0.235, s * 0.038], [0.004, 0.004, 0.003], 0x0b0b0c, 0, 5)
  }
  head.finish()
  wet.finish()

  // Two sleek tucked wings (press tighter against flanks during underwater dives).
  const wings = sides.map(s => {
    const w = joint(bodyPivot, `Loon wing ${s > 0 ? 'R' : 'L'}`, 0.04, 0.08, s * 0.125)
    const sc = new Sculpt(ctx, w, 'Loon wing')
    sc.loft([
      [-0.30, -0.01, 0, 0.016, 0.012],
      [-0.12, 0.008, s * 0.015, 0.046, 0.022],
      [0.08, 0.005, s * 0.010, 0.044, 0.020],
      [0.18, -0.005, 0, 0.020, 0.010],
    ], (p, top) => {
      const spot = top > -0.1 && Math.sin(p.x * 52) > 0.35 && Math.cos(p.y * 85) > 0.1
      return spot ? loonWhite : loonBlack
    }, { rings: 8, steps: 1 })
    sc.finish()
    return { w, s }
  })

  // Rear-set webbed feet (powerful underwater propulsion, tucked near tail).
  const feet = sides.map(s => {
    const f = joint(bodyPivot, `Loon foot ${s > 0 ? 'R' : 'L'}`, -0.27, 0.005, s * 0.075)
    const sc = new Sculpt(ctx, f, 'Loon webbed foot')
    sc.loft([
      [0.01, 0.01, 0, 0.012, 0.012],
      [-0.06, -0.035, s * 0.010, 0.010, 0.022],
      [-0.12, -0.055, s * 0.015, 0.007, 0.044],
    ], 0x222628, { rings: 6, steps: 1 })
    sc.finish()
    return { f, s }
  })

  return (t, look) => {
    // When underwater, stretch neck sleekly forward into a torpedo silhouette!
    // When peering (`look.play > 0` on surface), dip bill gently into water to scout the lake floor!
    const peerDip = look.play * (1 - look.submerged)
    const torpedo = look.submerged
    neckPivot.rotation.z = -0.92 * torpedo - 0.58 * peerDip + 0.04 * Math.sin(t * 1.3) * (1 - torpedo)
    neckPivot.rotation.y = (look.turn * 0.5 + 0.22 * Math.sin(t * 0.65)) * (1 - torpedo) * (1 - peerDip)

    for (const { w, s } of wings) {
      // Press sleekly flat while diving; slight relaxed breathing rise on surface.
      w.rotation.x = s * (0.08 * (1 - torpedo) - 0.10 * torpedo)
      w.rotation.z = -0.06 * torpedo
    }
    const kickFreq = 2.4 + 4.2 * torpedo
    for (const { f, s } of feet) {
      const stroke = Math.sin(t * kickFreq + (s > 0 ? 0 : Math.PI))
      f.rotation.z = -0.25 - 0.35 * torpedo + stroke * (0.28 + 0.45 * torpedo)
      f.rotation.y = s * (0.15 + 0.20 * stroke * torpedo)
    }
  }
}
