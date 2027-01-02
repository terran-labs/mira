/**
 * Tropic whale (#1089). The neutral shape measures 28 m from nose to tail
 * fork, the same two landmarks used to measure a whale shark. The fluke
 * tips sweep behind the fork. Stand and world supply their own sea batch.
 */
import * as THREE from 'three/webgpu'
import { drain } from '../../../../core/sliced'
import { tropicWhaleLength } from '../../../../../shared/faunaParams'
import { color, joint, mix, randomStream, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { strokePhase, swimArm, swimBodySteps, swimSpine, swimWave, type Fin } from '../swimBody'
import { blinkWeight, contour, CROWN, eye, guard, latitude, skin } from './tropicWhaleSkin'
import { whaleFace } from './tropicWhaleFace'
import { whaleLight, type WhaleAge, type WhaleWater } from './tropicWhaleLight'
import { liquidDaylight } from '../../../water/daylight'

const ADULT = 28
// Spread the bend over a long nape. The first link and the skull stay
// aligned so the eye and jaw travel with the cheek, even at full rise.
const NECK = [0, .15, .215, .24, .23, .165]
const slate = color(0x233e56), blue = color(0x52798a), ivory = color(0xf4e3c5)
const { PI, cos } = Math

const blade: Paint = (_, top) => mix(ivory, slate, smooth(top, -.84, .07))

function tailMark(phase: number): Paint {
  return (_, top, forward, reach) => {
    const fan = .32 * cos(reach * 13 + phase) + .12 * cos(reach * 31 + 2 * phase)
    const margin = smooth(reach, .1, .4) * (1 - smooth(reach, .78, .99))
    const pale = margin * smooth(-top, .07, .56) * smooth(forward + fan, -.85, -.36)
    return mix(slate, ivory, pale)
  }
}

function sections(brow: number): Parameters<typeof swimBodySteps>[2] {
  // Tail stock, waist, chest, then the high forehead above a lower jaw.
  const rows: Parameters<typeof swimBodySteps>[2] = [
    [-14, .02, .025, .034], [-13.96, .02, .099, .14], [-13.6, .035, .21, .38],
    [-13.1, .06, .274, .54], [-12.43, .07, .339, .53], [-11.78, .07, .438, .473],
    [-11.1, .054, .56, .447], [-10, .032, .733, .55], [-8.8, .024, .952, .713],
    [-7.4, .058, 1.264, .963], [-6.2, .094, 1.561, 1.27], [-5.2, .103, 1.785, 1.53],
    [-4.1, .077, 2.01, 1.82], [-2.7, .025, 2.265, 2.15], [-1, -.041, 2.483, 2.49],
    [.9, -.076, 2.609, 2.79], [2.55, -.078, 2.674, 2.985], [3.9, -.069, 2.719, 3.105],
    [4.8, -.068, 2.728, 3.15], [5.7, -.026, 2.686, 3.178], [6.58, .065, 2.585, 3.146],
    [7.34, .110, 2.514, 3.045], [8.12, .157, 2.446, 2.89], [8.94, .154, 2.418, 2.67],
    [CROWN, .133, 2.397, 2.46], [10.45, .126, 2.366, 2.355], [11.04, .039, 2.164, 2.277],
    [11.31, -.046, 2.029, 2.23], [11.57, -.151, 1.88, 2.18], [11.77, -.245, 1.764, 2.13],
    [11.94, -.335, 1.654, 2.074], [12.18, -.461, 1.476, 1.968],
    [12.38, -.534, 1.344, 1.856], [12.62, -.581, 1.21, 1.736], [13.02, -.604, 1.087, 1.513],
    // Round the nose in the middle shape too. At 27 m this is the skyline.
    [13.24, -.618, 1.04, 1.354], [13.42, -.634, .98, 1.19], [13.59, -.656, .89, 1.013],
    [13.73, -.683, .764, .836], [13.84, -.712, .619, .647], [13.94, -.748, .394, .401],
    [13.976, -.755, .254, .26], [13.994, -.759, .136, .147],
    [14, -.76, .047, .077],
  ]
  // More sections at the canthi and mouth corner, without adding rows
  // to the rest of the animal or changing the openings of its fins.
  const cheek = rows.findIndex(row => row[0] === CROWN)
  function insert(at: number, samples: number[]) {
    const [x, y, h, w] = rows[at - 1], [end, v, a, b] = rows[at]
    const extra: typeof rows = samples.map(u => {
      const t = (u - x) / (end - x)
      return [u, y + (v - y) * t, h + (a - h) * t, w + (b - w) * t]
    })
    rows.splice(at, 0, ...extra)
  }
  insert(cheek + 1, [9.889, 9.98, 10.16])
  insert(cheek, [9.13, 9.257, 9.335, 9.406, 9.465, 9.525, 9.583, 9.64, 9.698, 9.755, 9.798])
  // Carry the crown over the whole nape, keeping the jaw in place.
  // A short transition here leaves a hollow between the vents and chest.
  for (const row of rows) {
    const lift = brow * smooth(row[0], 3.9, 10.2) * (1 - smooth(row[0], 10.58, 13.38))
    row[1] += lift / 2
    row[2] += lift / 2
  }
  return rows
}

// The short spans that shape the eyelids would run all the way around
// the skull as thin strips. Fan them out over the brow and throat while
// keeping the same cross sections. The lip and lids keep their spacing.
function headSurface(profile: Parameters<typeof swimBodySteps>[2]) {
  const start = profile.findIndex(row => row[0] === 8.12)
  const end = profile.findIndex(row => row[0] === 11.04)
  const crest = profile.findIndex(row => row[0] === 12.38)
  // The extra eyelid sections lie on straight chords. Use only the
  // original head sections for the continuous curve over the forehead.
  const arch = profile.filter(([x]) => x <= 8.94 || x === CROWN || x >= 10.45)
  return (p: THREE.Vector3, top: number, side: number, level: number) => {
    if (p.x > profile[start][0] && p.x < profile[end][0]) {
      // Slide the upper rows only a little. They already turn across the brow.
      const spread = .26 * smooth(top, .18, .94) + smooth(-top, .39, .76)
      if (spread > 0) {
        let i = start
        while (profile[i + 1][0] < p.x) i++
        const u = (p.x - profile[i][0]) / (profile[i + 1][0] - profile[i][0])
        const even = THREE.MathUtils.lerp(profile[start][0], profile[end][0], (i + u - start) / (end - start))
        p.x = THREE.MathUtils.lerp(p.x, even, spread * .76)
        let j = start
        while (profile[j + 1][0] < p.x) j++
        const v = (p.x - profile[j][0]) / (profile[j + 1][0] - profile[j][0])
        const delta = (k: number) => THREE.MathUtils.lerp(profile[j][k], profile[j + 1][k], v)
          - THREE.MathUtils.lerp(profile[i][k], profile[i + 1][k], u)
        p.y += delta(1) + top * delta(2)
        p.z += side * delta(3)
      }
    }
    if (level === 0 && p.x > profile[start][0] && p.x < profile[crest][0] && top > .18) {
      // Keep the same longitudinal stations as the cheek. Moving a
      // second time here can carry a brow vertex past its neighbour.
      // Tangents in metres keep the arch smooth across unequal spans.
      let j = 1
      while (arch[j + 1][0] < p.x) j++
      const a = arch[j - 1], b = arch[j], c = arch[j + 1], d = arch[j + 2]
      const dx = c[0] - b[0], t = (p.x - b[0]) / dx
      const curve = (k: number) => {
        const left = (c[k] - a[k]) / (c[0] - a[0]), right = (d[k] - b[k]) / (d[0] - b[0])
        return THREE.MathUtils.lerp(b[k], c[k], t * t * (3 - 2 * t))
          + dx * t * (1 - t) * ((1 - t) * left - t * right)
      }
      const blend = smooth(top, .18, .67)
      p.y = THREE.MathUtils.lerp(p.y, curve(1) + top * curve(2), blend)
      p.z = THREE.MathUtils.lerp(p.z, side * curve(3), blend)
    }
    contour(p, top, side, level)
  }
}

export function buildTropicWhale(ctx: Coat, seed = 1089, age: WhaleAge = 'adult', water?: WhaleWater) {
  return drain(tropicWhaleSteps(ctx, seed, age, water))
}

/** `lit`: what `whaleLight` gave for this seed and age, when the skin was made before the body. */
export function* tropicWhaleSteps(ctx: Coat, seed: number, age: WhaleAge, water?: WhaleWater, lit?: ReturnType<typeof whaleLight>) {
  const root = new THREE.Group()
  root.name = 'Tropic whale'
  const length = tropicWhaleLength.value * (age === 'calf' ? .25 : 1)
  root.scale.setScalar(length / ADULT)
  const random = randomStream(seed)
  const brow = (random() - .5) * .42
  const offset = random()
  const body = swimSpine(root, [
    9.1, 8.25, 7.4, 6.55, 5.7, 4.85, 4, 2.2, .35, -1.5, -3.4, -5.3, -7.2, -9, -10.6, -11.8, -12.9,
  ], NECK.length)
  const chest = body.spine[4], stock = body.spine[body.spine.length - 1]
  const hands = [-1, 1].map(s => ({ s, ...swimArm(chest, 0, -1.01, s * 2.9, -3.67, -2.26, s * 3.68) }))
  const flukes = [-1, 1].map(s => ({ s, ...swimArm(stock, 0, .06, s * .46, -.32, -.17, s * 2.42) }))
  function pectoral({ s, arm, tip }: typeof hands[number]): Fin {
    return {
      from: 17, to: 21, angle: s * 1.94, spread: .209, nearRadius: 4, arm, tip, paint: blade,
      // Spend the last three spans turning through the tip. The chord
      // closes faster than the centre moves, so both edges round the pole.
      sections: [
        [5.67, -1.012, s * 3.012, 1.68, .607], [5.54, -1.265, s * 3.548, 1.55, .495],
        [5.05, -1.65, s * 4.08, 1.46, .431], [4.17, -2.27, s * 5.02, 1.52, .364],
        [2.78, -2.948, s * 6.08, 1.429, .269], [1.39, -3.548, s * 6.928, 1.251, .215],
        [.34, -4.09, s * 7.515, 1.101, .179], [-.446, -4.387, s * 7.96, .84, .146],
        [-.991, -4.462, s * 8.223, .586, .111], [-1.338, -4.456, s * 8.357, .37, .078],
        [-1.513, -4.442, s * 8.414, .177, .041], [-1.56, -4.437, s * 8.43, 0, 0],
      ],
    }
  }
  function fluke({ s, arm, tip }: typeof flukes[number]): Fin {
    // Ease the small nick into both adjacent chords. The leading edge stays put.
    const nick = .04 + .08 * random()
    return {
      from: 1, to: 6, angle: s * Math.PI / 2, spread: .214, arm, tip, paint: tailMark(random() * 2 * PI),
      sections: [
        [-12.55, .06, s * .42, 1.45, .153], [-12.813, .045, s * .859, 1.528, .238],
        [-13.12, .025, s * 1.35, 1.746, .277], [-13.236, -.04, s * 2.1, 1.585, .245],
        [-13.219 + nick * .24, -.095, s * 2.88, 1.217 - nick * .24, .216],
        [-13.296 + nick, -.107, s * 3.24, 1.087 - nick, .201],
        [-13.47 + nick * .24, -.11, s * 3.62, .958 - nick * .24, .174],
        [-13.96, -.035, s * 4.29, .771, .14], [-14.59, .139, s * 4.86, .483, .098],
        [-15.075, .318, s * 5.223, .249, .06], [-15.38, .412, s * 5.4, 0, 0],
      ],
    }
  }
  // Body UVs stay zero. The eyes use both channels for reflected light.
  const profile = sections(brow)
  const blink = joint(body.spine[0], 'Lids', eye.x - body.stations[0], eye.y)
  yield* swimBodySteps(ctx, body, profile, skin(random()), [...hands.map(pectoral), ...flukes.map(fluke)], {
    latitude, contour: headSurface(profile), flex: { bone: blink, weight: blinkWeight },
    // Trade intermediate rows on the long flanks for narrower spans round
    // the fin tips. The swimmer keeps the full rim of each socket.
    keepRow(level, row, steps) {
      if (level || row % steps === 0) return true
      const x = profile[Math.floor(row / steps)][0]
      // Pay for the rounder shoulder from the smooth spans either side of the eye.
      if (x >= 7.34 && (x <= 8.94 || x === 10.45) && row % steps === 1) {
        return ctx.mobile && x === 8.12
      }
      return x >= 3.9 && (x < 11.04 || row % steps === 1)
    },
    detail: [ctx.mobile ? [72, 2, 18] : [72, 3, 22], [32, 1, 15], [12, 1, 5]],
  })

  yield
  const forehead = profile.find(row => row[0] === CROWN)!
  const valve = joint(body.spine[0], 'Blowhole', CROWN - body.stations[0], forehead[1] + forehead[2] + guard(CROWN, 0))
  const look = whaleFace(ctx, root, body.spine[0], body.stations[0], offset, blink)
  yield
  const light = lit ?? whaleLight(ctx.palette.fur, ctx.palette.polished, seed, age, ctx.mobile, water)

  // Both landmarks follow the skull, including its independent turn and lift.
  const skull = body.spine[0]
  const neck = body.spine[1], section = profile.find(row => row[0] === 8.12)!
  const mouth = new THREE.Vector3(), vent = new THREE.Vector3()
  const cue = { mouth, vent, breath: 0 }
  const spineYaw = new Float64Array(body.spine.length)
  return {
    root, length,
    // Project the nape ellipse along the bent spine to the water. The
    // neck tapers by about 23 cm per metre towards the skull.
    waterline(out: THREE.Vector3, angle: number, sea: number) {
      neck.updateWorldMatrix(true, false)
      const m = neck.matrixWorld, up = m.elements[1]
      const y = section[1] + (section[2] + .07) * Math.cos(angle), side = Math.sin(angle)
      out.set(0, y, side * section[3]).applyMatrix4(m)
      if (up < .45) return false
      const x = (sea - out.y) / up
      if (Math.abs(x) > 1.8) return false
      out.set(x, y, side * (section[3] + .06 - .23 * x)).applyMatrix4(m)
      return true
    },
    landmarks() {
      skull.updateWorldMatrix(true, false)
      mouth.set(13.8 - body.stations[0], -.76, 0).applyMatrix4(skull.matrixWorld)
      vent.copy(valve.position).applyMatrix4(skull.matrixWorld)
      return cue
    },
    pose(seconds: number, visitor?: THREE.Vector3, rise = 0, daylight = liquidDaylight.value, air?: number, target?: THREE.Vector3, greeting = 0) {
      const up = smooth(rise, 0, 1)
      const beat = strokePhase(seconds, 1 / 7.2, offset)
      const cycle = strokePhase(seconds, 1 / 21.6, offset)
      const cruise = .07 + .72 * smooth(Math.cos(cycle), -.65, .48)
      const effort = THREE.MathUtils.lerp(cruise, .22, up)
      swimWave(body, beat, effort, 0, 0, 0, 0)
      for (let i = 0; i < body.shoulder; i++)
        body.spine[i].rotation.z += NECK[i] * THREE.MathUtils.degToRad(52) * up
      // A turn takes about three seconds to travel from the brow to the flukes.
      const turn = strokePhase(seconds, 1 / 24, offset)
      const headStation = body.stations[0]
      for (let i = 0; i < body.spine.length; i++) {
        spineYaw[i] = .22 * Math.sin(turn - .039 * (headStation - body.stations[i]))
      }
      for (let i = 0; i < body.spine.length; i++) {
        if (i === body.shoulder) continue
        body.spine[i].rotation.y = spineYaw[i] - spineYaw[i < body.shoulder ? i + 1 : i - 1]
      }
      // The same breath opens the vents and spreads the pleats. End the
      // expansion before the skull and the tail so neither grows with it.
      const breath = air ?? smooth(cos(cycle), .937, .994)
      cue.breath = breath
      // The blowhole landmark drives the width of both slits, in metres.
      valve.scale.y = .005 + .051 * breath
      light(seconds, daylight, target, valve.scale.y)
      const breadth = 1 + .036 * breath
      body.spine[body.shoulder].scale.z = breadth
      // Ease the sides back in across three links on either side of the
      // chest. A single step pinched the flank below the vent stripe.
      const taper = Math.cbrt(1 / breadth)
      for (let i = 1; i <= 3; i++) {
        body.spine[4 - i].scale.z = taper
        body.spine[6 + i].scale.z = taper
      }
      look(seconds, visitor, up, smooth(rise, 0, .39))
      for (const { s, arm, tip } of hands) {
        arm.rotation.x = s * .16 * Math.sin(cycle + s * .56)
        tip.rotation.x = s * .24 * Math.sin(cycle + s * .56 - .75)
        if (s > 0) {
          arm.rotation.x -= .46 * greeting
          tip.rotation.x -= .21 * greeting
        }
      }
      for (const { s, tip } of flukes) tip.rotation.x = s * .18 * effort * Math.sin(beat - 4.2)
    },
  }
}
