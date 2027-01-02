/** The Yeti parts its hood at the crown and wears the coat away at the wrists and soles. */
import * as THREE from 'three/webgpu'
import { packPressure, type YetiPack } from './yetiPack'
import { groom } from '../worldFauna/groom'
import { randomStream, smooth, type Coat } from '../worldFauna/sculpt'

const distantWool = new THREE.Vector3(.49, .39, .27)
const fir = new THREE.Vector3(.134, .139, .045)

interface YetiFur {
  forest: boolean
  longReach?: boolean
  arm: number
  pack?: YetiPack
  detail: number
  seat: number
  chest: number
  width: number
  length: number
  shoulder: number
  wrist: number
  head: THREE.Vector3
  size: number
  girth: number
}

export function combYeti(ctx: Coat, fit: YetiFur, brow = false) {
  const { detail, width, length, shoulder, wrist, head, size, girth } = fit
  const locks = (total: number) => {
    // The beard shares the brow comb and trades a few locks for its undercoat.
    if (fit.forest) total -= Math.min(160, Math.round(.28 * total))
    const fringe = Math.round((fit.forest ? .104 : .064) * total)
    return brow ? fringe : total - fringe
  }
  const pressure = (x: number, y: number, z: number) => fit.pack && !brow ? packPressure(x, y, z, girth) : 0
  const desktop = [3750, 10850, 19730][detail], phone = [630, 4020, 6680][detail]
  // Spend more of the fixed coat on short, overlapping locks from hip to
  // ankle, especially in front where the hair lies close to the kneecap.
  const leg = (p: THREE.Vector3) => brow ? 0 : (1 - smooth(Math.abs(p.z) / girth, .44, .515))
    * smooth(p.y - .24 * p.x, .085, .265) * (1 - smooth(p.y, .76, 1.08))
    * (.5 + .5 * smooth(p.x, -.17, .12))
  // Redistribute the carrier's fixed number of locks onto the outside of
  // the elbow. The shoulder below the band keeps shorter, overlapping fur.
  const arm = (p: THREE.Vector3) => fit.pack && !brow ? smooth(Math.abs(p.z) / girth, .51, .67)
    * smooth(p.y, wrist + .04, wrist + .21) * (1 - smooth(p.y, shoulder - .29, shoulder + .075)) : 0
  // The thumb reaches over the shin in the rest pose. Follow its short diagonal
  // instead of continuing the inner edge of the palm all the way to the ankle.
  const hand = (x: number, y: number, z: number) => {
    const inset = (.62 * girth - Math.abs(z)) / fit.arm
    const below = (wrist - y) / fit.arm
    if (!fit.longReach) return (below > .029 && below < .251 && x > .012 * fit.arm && inset < .18)
      || (below < .41 && inset < .135)
    const thumb = below > .029 && below < .236 && Math.abs(x / fit.arm - .55 * below) < .062 && inset < .178
    return thumb || (below < .41 && inset < .13 && (x < .13 * fit.arm || inset < .105))
  }
  const mantle = (p: THREE.Vector3) => brow ? 0 : smooth(Math.abs(p.z) / girth, .16, .4)
    * smooth(p.y, shoulder - .34, shoulder - .045) * (1 - smooth(p.y, shoulder + .14, head.y + .14))
  // The inside of the forearm comes almost up against the hip. The two
  // surfaces face opposite ways where they meet in the resting pose.
  const forearm = (p: THREE.Vector3, n: THREE.Vector3) => {
    if (brow) return 0
    const h = (p.y - wrist) / fit.arm
    const side = Math.abs(p.z) / girth
    const inside = smooth(-Math.sign(p.z) * n.z, .1, .65)
    return smooth(side + .14 * inside, .44, .55) * smooth(h, -.025, .055) * (1 - smooth(h, .37, .65))
  }
  // No hair below the wrists, on the soles, or reaching across the eyes.
  // The brow is in skull space. The rest of the skin is in the root's frame.
  const coat = (x: number, y: number, z: number) => {
    if (brow) {
      if (fit.forest) {
        if (y < -.134) return 1.18 * smooth(-y, .135, .256)
        const hairline = .11 + .018 * Math.sin(39*z + 9*x) + .012 * Math.sin(71*z)
        return (.16 + .59 * smooth(Math.abs(z), .145, .31)) * smooth(y, hairline - .033, hairline + .084)
      }
      const hairline = .062 + .011 * Math.sin(39*z + 9*x) + .008 * Math.sin(71*z)
      return (.32 + .43 * smooth(Math.abs(z), .145, .31)) * smooth(y, hairline - .025, hairline + .046)
    }
    const sleeve = fit.forest ? smooth(Math.abs(z) / girth, .49, .61) : smooth(Math.abs(z) / girth, .435, .53)
    // Each edge recedes at a different height around the limb. Thin the
    // last locks as well as shortening them, leaving the palms bare.
    const edge = .047 * Math.sin(16 * x + 15 * z) + .022 * Math.sin(44 * z - 21 * x)
    const outer = smooth(Math.abs(z) / girth, .59, .74)
    const cuff = smooth(y + edge + .105 * outer, wrist - .042, wrist + .29)
    const base = smooth(y - .24 * x + edge, .047, .255) * (1 - sleeve * (1 - cuff))
    const collar = smooth(y, shoulder - .63, shoulder) * (1 - smooth(y, shoulder, head.y + .22))
    const hood = smooth(y, head.y - .22, head.y + .04)
    const cheek = smooth((x - head.x) / size, -.07, .18) * (1 - smooth(Math.abs(z) / size, .24, .39))
    const crest = smooth((y - head.y) / size, .08, .33)
    const mane = .94 + .6 * collar + .33 * hood + .21 * crest
    const back = 1 - smooth(x, -.17, .175)
    const forearm = sleeve * (1 - smooth(y, wrist + .48, wrist + .78))
    const calf = (1 - sleeve) * (1 - smooth(y, .42, .67))
    const drape = (.83 * (back - .19)) * (forearm + calf)
    const belly = smooth(x, .21, .36) * smooth(y, .73, 1.02) * (1 - smooth(y, 1.24, 1.6))
    const hem = belly * (.54 + .23 * Math.sin(19 * z + 13 * y) + .21 * Math.sin(49 * z - 9 * y))
    const fringe = smooth(y, head.y + (.1 + edge) * size, head.y + (.27 + edge) * size)
    if (fit.forest) {
      // Let the belly overhang the thighs. A little hair on the backs of the hands
      // follows the wrist, with the finger pads and the undersides left bare.
      const front = smooth(x, -.083, .276) * (1 - sleeve)
      const apron = smooth(y, shoulder - 1.22, shoulder - .98) * (1 - smooth(y, shoulder - .75, shoulder - .39))
      const face = cheek * smooth(y, shoulder, head.y) * (1 - fringe)
      const handBack = (1 - smooth(x, -.061, .015)) * sleeve
      const wristFade = smooth(y + .25 * edge, wrist + .035 - .15 * handBack, wrist + .245 - .18 * handBack)
      const heel = fit.longReach ? smooth(y + .55 * edge - .12 * x, .115, .32) : smooth(y + edge - .16 * x, .135, .405)
      return heel * (hand(x,y,z) ? wristFade : 1) * (1 - face) *
        (.94 + .24 * back + .29 * collar + .28 * drape + front * (.47 + .62 * apron))
    }
    return base * (1 - pressure(x, y, z)) * (mane + drape + hem)
      * (1 - .975 * cheek * smooth(y, shoulder, head.y) * (1 - fringe))
  }

  // Keep the broad, overlapping Yeti locks. The common comb already widens
  // individual hairs on a phone and at middle distance.
  const nearWidth = ctx.mobile ? 1.34 : 1.72
  const trail: number[] = []
  let next = 0
  // In the fur map the fine lines follow U. Keep V steady along the
  // comb's sweep, including where the hair parts above the shoulders.
  // Both sides of a socket use the same position in the resting body.
  const span = head.y + .18 - shoulder
  const grain = (p: THREE.Vector3, uv: THREE.Vector2) => {
    const up = (brow ? head.y + size*p.y : p.y) - shoulder
    const depth = brow ? head.x + size*p.x : p.x
    const side = brow ? size*p.z : p.z
    const t = THREE.MathUtils.clamp(up/span, 0, 1)
    // Integral of the smooth part in lie(). The short ripples belong
    // to the silhouette. Sampling them here kinks a line at every edge.
    const part = span*t*t*t*(1-.5*t) + Math.max(0, up-span)
    const cross = side + .6*(depth - .19*up) + part*(.65*Math.tanh(5*side) - .6*.24)
    // Keep several fibres under a pixel at portrait distance, so the
    // mip filter softens the undercoat behind the individual locks.
    uv.set(-5*(up + .32*depth), 10*cross)
  }
  // The body and brow get separate seeds before either comb runs. A change
  // in the number of shoulder locks must never shuffle the hair over the eyes.
  const brush = fit.forest ? ctx : { ...ctx, random: randomStream(ctx.random() * 0x100000000) }
  const original = locks(fit.forest ? 1010 : 200)
  // Give each pale lock its own root. Two broad points from a single
  // root look like a flat scale on a forearm close to a phone camera.
  const middle = { samples: original, paired: fit.forest, extra: randomStream(brow ? 0xb702 : 0xc04a) }
  const hairs: [number, number, number, number] = [locks(desktop), locks(phone), locks(ctx.mobile ? 1410 : 2960), 0]
  // Keep the fine down on the large-headed young. On adults the two
  // sides part by direction alone, without a dark line on the skin.
  const downy = size >= 1.34
  if (!downy && !brow) hairs[2] += ctx.mobile ? 68 : 300
  if (!fit.forest) {
    // The whole family can now wear the close coat at once. Keep the full
    // fringe but take some density out of the desktop undercoat.
    if (!brow && detail === 1) hairs[0] -= 2400
    // Eight fingers at 26 triangles apiece. Move a few more locks to the
    // brow and favour the outline of the shoulder over the flat back.
    hairs[2] += brow ? 32 : -240
  }
  // Every forest root, right out to the wrist, needs both blades. The
  // phone keeps its original roots and spends one extra triangle on each.
  if (fit.forest && ctx.mobile) hairs[2] = 2 * original
  function parting(x: number, y: number, z: number) {
    return (1 - smooth(x / girth, -.25, .04)) * smooth(y, 1.04, shoulder - .33)
      * (1 - smooth(Math.abs(z / girth), .31, .58))
  }
  // Long locks on the broad back lie flatter than the ruff. Fade this
  // treatment out across the shoulder sockets and the sides of the arms.
  const saddle = (p: THREE.Vector3) => brow ? 0 : smooth(-p.x / girth, .08, .32)
    * (1 - smooth(Math.abs(p.z) / girth, .39, .57))
    * (1 - smooth(p.y, shoulder - .28, shoulder + .075)) * smooth(p.y, fit.seat - .06, fit.seat + .05)
  const chest = (p: THREE.Vector3) => smooth(p.x, .1, .32) * (1 - smooth(p.y, shoulder - .32, shoulder + .02))
    * smooth(p.y, fit.seat, fit.seat + .3) * (1 - smooth(Math.abs(p.z) / girth, .3, .52))
  // The shoulder rolls out of the mantle into a short run of darker
  // locks on the outside of the arm, ending just above the elbow.
  const upperArm = (p: THREE.Vector3) => brow ? 0 : smooth(Math.abs(p.z) / girth, .54, .74)
    * (1 - smooth(Math.abs((shoulder - p.y) / fit.arm - .35), .19, .38))
  // The short upturned ends at the crown break the line against the sky.
  // Only grow them on the upward facing part of the hood.
  const crest = (p: THREE.Vector3, n: THREE.Vector3) => brow ? 0 :
    smooth((p.y - head.y) / size, .21, .32) * smooth(n.y, .36, .84)
  // Follow the same streaks in the short coat and over the surface of
  // the long locks. Distant moss belongs on the back, never the hands.
  const streak = (p: THREE.Vector3, curl: number) => .5 + .5 * Math.sin(36*p.z + 17*p.x + 4*p.y + .55*curl)
  const mossy = (p: THREE.Vector3) => !brow && p.x < -.174 && p.y > wrist + .54
  const nape = new THREE.Vector3()
  const comb = groom(brush, {
    hairs,
    middle,
    length, root: 1, tip: 1.31,
    thick(p, n, level) {
      const density = coat(p.x, p.y, p.z)
      if (level === 1 && !brow) {
        const ridge = parting(p.x, p.y, p.z)
        const outer = smooth(Math.abs(n.z), .28, .84)
        const seat = smooth(-p.x, .12, .24) * (1 - smooth(Math.abs(p.y - fit.seat - .105), .06, .2))
        const neck = 1 - smooth(Math.abs(p.y - shoulder - .15), .08, .33)
        const clumps = .68 + 1.33 * outer + (fit.forest ? 1.32 : 3.8) * mantle(p) + .82 * forearm(p, n) +
          .55 * leg(p) + 5.4 * seat + .53 * ridge + .68 * neck + 2.95 * saddle(p) + 2.2 * crest(p, n) + 1.7 * upperArm(p)
        if (density <= .08) return 0
        if (downy) return density * clumps
        // Bigfoot shows the front of the coat as the shoulders turn.
        // Redistribute the phone's paired locks down to the waist.
        const front = fit.forest && ctx.mobile ? 1 + 1.6 * chest(p) : 1 - .72 * chest(p)
        return density * (clumps + 3.2 * saddle(p) + 2.4 * crest(p, n)) * front
      }
      if (fit.forest) {
        if (density <= .08) return 0
        return density * (1 + 1.75 * mantle(p) + (fit.longReach ? 1.29 * leg(p) : 0) + .85 * forearm(p, n))
      }
      // Short locks on the lower rim soften the brow without hanging over the eye.
      if (brow) return density * (.28 + 2.8 * smooth(p.x, .17, .29))
      const sleeve = forearm(p, n)
      const seat = smooth(-p.x, .14, .29) * (1 - smooth(Math.abs(p.y - fit.seat - .105), .05, .16))
      return density > .08 ? Math.max(density, .76 * sleeve) *
        (1 + .86 * leg(p) + 1.18 * arm(p) + 1.25 * sleeve + 1.4 * seat) : 0
    },
    under(p, uv, n, shade, level) {
      const { x, y, z } = p
      const curl = Math.sin(19 * y + 12 * z + Math.sin(21 * x))
      const wave = Math.sin(53 * (x - .36 * y) + 31 * Math.abs(z) + 1.9 * curl)
      const tuft = Math.sin(122 * x - 46 * y + 57 * Math.abs(z) + 2.4 * wave)
      const relief = .64 * wave + .36 * tuft
      const mask = coat(x, y, z)
      if (level === 1 && !brow && mask > .08) {
        const ridge = parting(x, y, z)
        const seam = downy ? ridge * (1 - smooth(Math.abs(z), .018, .16)) : 0
        const neck = ridge * (1 - smooth(Math.abs(y - shoulder - .094), .035, .187))
        const drift = Math.abs(z) + .36 * y + .017 * Math.sin(23 * x + 9 * y)
        const tuft = Math.sin(43 * drift) + .42 * Math.sin(81 * drift + y)
        shade.multiplyScalar(.97 + .054 * tuft - .39 * seam - .19 * neck)
        p.addScaledVector(n, length * (.04 * tuft - .18 * seam))
      }
      if (level && fit.forest && mask > .08) {
        const mat = streak(p, Math.sin(41*x + 23*y + 34*Math.abs(z)))
        const sun = smooth(Math.abs(z)/girth,.27,.59) * smooth(y,wrist,wrist+.26)
        shade.multiplyScalar(.75 + .51*mat + .15*sun)
        if (mossy(p)) shade.lerp(fir, .54 * smooth(mat,.63,.96))
        p.addScaledVector(n, length * mask * (.057 + .082*mat))
      }
      const ripple = length * mask * relief * (level === 0 ? .084 : level === 1 ? .04 : 0)
      const pressed = pressure(x, y, z)
      p.addScaledVector(n, ripple - .022 * pressed)
      grain(p, uv)
      if (pressed && level === 2) shade.lerp(distantWool, .78 * pressed)
      else if (pressed) shade.multiplyScalar(1 - pressed * .19)
      shade.multiplyScalar(1 + (level === 0 ? .07 : level === 1 ? .0385 : .077) * relief * mask)
    },
    lie(p, n, random, along, hair) {
      const crown = smooth(n.y, .36, .92)
      const curl = Math.sin(41 * p.x + 23 * p.y + 34 * Math.abs(p.z))
      const part = brow ? 1 : smooth(p.y, shoulder, head.y + .18)
      const sweep = -.19 - .61 * crown - .24 * part
      along.set(sweep + .21 * curl + .22 * (random() - .5), -1,
        .19 * (random() - .5) + .36 * crown * n.z + .65 * part * Math.tanh(9 * p.z))
      along.addScaledVector(n, -along.dot(n)).normalize()
      // Lay overlapping locks down the arm. Shorten the last rows over
      // the wrist and keep the tip lift below one third of the length.
      const sleeve = forearm(p, n)
      const variation = .55 + .67 * random()
      const full = length * Math.max(.08, coat(p.x, p.y, p.z)) * variation * (1 - .31 * crown)
      const taper = smooth((p.y - wrist) / fit.arm, -.02, .46)
      const short = (.038 + .062 * taper) * girth * variation
      let len = THREE.MathUtils.lerp(full, short, sleeve)
      const back = hair.level === 1 ? saddle(p) : 0
      if (hair.level === 1) {
        const ridge = brow ? 0 : parting(p.x, p.y, p.z)
        const sweep = .28 + .29 * smooth(p.y, shoulder - .54, shoulder)
        const side = Math.tanh(18 * p.z + .11 * curl)
        along.z = .65 * along.z + side * (ridge * sweep + .32 * mantle(p))
        along.y = Math.min(along.y, -.84 * (1 - crown))
        along.normalize()
        const edge = .5 + .5 * Math.sin(44 * (Math.abs(p.z) + .36 * p.y) + curl)
        const elbow = sleeve * smooth(p.y, wrist + .21, wrist + .5)
        const hem = brow ? 0 : (1 - smooth(Math.abs(p.y - fit.seat - .15), .06, .26))
        len *= (brow ? 1.05 : 1.5) + .22 * edge + .38 * elbow + .22 * hem
        hair.root *= 1 - ((downy ? back : 0) + .8 * upperArm(p)) * (.21 + .21 * edge)
        if (downy) len *= 1 - .24 * back
        else if (back) {
          // Gather the ends in loose rows without moving the roots off
          // their skin triangles. Only the tips pick up a different tone.
          const row = Math.sin(30 * (p.y - .16 * Math.abs(p.z)) + .35 * curl)
          len = THREE.MathUtils.lerp(len, .214 + .031 * row + .017 * curl, back)
          hair.tip += back * (.13 - .41 * edge)
        }
        hair.shade.multiplyScalar(.88 + .14 * edge)
        const tuft = crest(p, n)
        if (tuft) {
          hair.root *= 1 - .21 * tuft
          if (downy) {
            along.addScaledVector(n, tuft * (1.18 + .46 * curl)).normalize()
            len *= 1 - .62 * tuft
          } else {
            // Sweep back in the tangent plane. With the comb's tip lift
            // the ends rise about 25 degrees from the scalp.
            // A straight sweep towards the nape is end-on from behind.
            // Let each side curl across the dome from an off-centre whorl.
            const whorl = Math.sign(p.z + .023 + .009 * curl)
            nape.set(-.74, 0, whorl * (.9 + .25 * curl))
            nape.addScaledVector(n, -nape.dot(n)).normalize().addScaledVector(n, .205)
            along.lerp(nape, tuft).normalize()
            len = THREE.MathUtils.lerp(len, length * (.6 * variation + .084 * curl), tuft)
            // Keep one point visible from behind the bowed head.
            hair.reverseFork = tuft > .33
          }
        }
      }
      hair.spread = width * (hair.level ? 1.83 : nearWidth)
      if (fit.forest) {
        const beard = brow && p.y < -.134
        const mat = streak(p, curl)
        const shoulderSun = smooth(Math.abs(p.z) / girth, .27, .59) * smooth(p.y, wrist, wrist + .26)
        const moss = mossy(p) && mat > .89
        const needle = moss && curl > .89
        // Taper over the heels and finger joints. A lock on a downward
        // facing patch still hangs down instead of projecting off the edge.
        const cape = mantle(p)
        const limit = brow ? .31 : hand(p.x,p.y,p.z) ? p.y - wrist + .168 : p.y - .087
        // On the convex shoulder, follow the tangent outward before falling.
        // Pointing down immediately buries the whole lock inside the arm.
        along.y = Math.min(along.y, -.69 + .32 * cape)
        along.z += .22 * cape * Math.sign(p.z)
        if (beard) along.x = -.11
        along.normalize()
        const shin = fit.longReach ? leg(p) : 0
        hair.lift = beard ? .43 : .86 + .12 * cape + .48 * shin
        hair.flare = -.08 * crown * (1 - cape)
        hair.spread *= needle ? .22 : 1.045 + .48 * cape + .46 * shin
        if (hair.level) {
          hair.spread *= ctx.mobile ? 1.52 : 1.25
          hair.lift *= .72
          if (ctx.mobile && !brow) {
            // Let the ends hang past the curve of the chest in soft rows.
            const bib = chest(p)
            along.x = THREE.MathUtils.lerp(along.x, .06 + .08 * curl, bib)
            along.normalize()
            hair.spread *= 1 - .24 * bib
            len = THREE.MathUtils.lerp(len, length * (1.42 + .47 * variation + .16 * curl), bib)
          }
        }
        hair.lift = THREE.MathUtils.lerp(hair.lift, .75, sleeve)
        hair.spread *= 1 + (ctx.mobile || hair.level ? .35 : .95) * sleeve
        hair.shade.multiplyScalar(.69 + .49 * mat)
        if (moss) hair.shade.lerp(fir, needle ? .96 : .62)
        if (!hair.level) hair.tip = 1.37 + .63 * shoulderSun + .22 * mat + .55 * shin
        const taper = fit.longReach ? .12 * shin : !brow && Math.abs(p.z) < .45 * girth
          ? .32 * smooth(p.x, -.085, .2) * (1 - smooth(p.y, .42, .96)) : 0
        return Math.max(.005, Math.min(limit, len * (.71 + .41 * mat) * (1 - .22 * cape - taper)))
      }
      const guard = leg(p) + .85 * arm(p)
      const cap = fit.pack && !brow ? smooth(Math.abs(p.z) / girth, .56, .75) * smooth(p.y, shoulder - .32, shoulder) : 0
      hair.spread = width * (hair.level ? 1.83 : nearWidth) * THREE.MathUtils.lerp(1 + .65 * guard, ctx.mobile ? 1.45 : 2.4, sleeve)
      hair.flare = .31 * crown * (1 - cap) * (1 - sleeve)
      hair.lift = THREE.MathUtils.lerp(1.04 + .39 * guard, .75, sleeve)
      if (hair.level) {
        const limb = Math.max(sleeve, upperArm(p))
        hair.spread = width * (ctx.mobile ? 1.32 : 1.12) * (brow ? .7 : 1 - .24 * limb)
        len *= .84 - .24 * limb
        hair.spread *= 1 - (downy ? .44 : .21) * back
        if (!downy) hair.spread *= 1 - .24 * crest(p, n)
        hair.lift *= brow ? 1.12 : .65 - .15 * back
        hair.flare *= .45
      }
      hair.shade.x *= .88
      hair.shade.z *= 1.055
      // Down follows the round skull in short overlapping strokes. Turn
      // neighbouring tips together instead of raising them like guard hair.
      const down = smooth(size, 1.34, 1.62) * smooth((brow ? p.y : (p.y - head.y) / size), .09, .23)
      if (down) {
        hair.spread *= 1 - .46 * down
        hair.lift *= 1 - .47 * down
        hair.flare *= 1 - down
        along.applyAxisAngle(n, .47 * down * curl)
        n.addScaledVector(along, .17 * down).normalize()
      }
      if (!brow && !hair.level && Math.abs(p.z) > .5 * girth && p.y < wrist + .63) {
        // Only the long fringe behind the wrist hangs from the chest.
        // Pulling the outside tips inward buries them in a bent forearm.
        const fringe = smooth(-n.x, .12, .78) * (1 - smooth(p.y, wrist + .34, wrist + .63))
        if (fringe) trail.push(next, Math.min(.105, len * .78) * smooth(Math.abs(p.z) / girth, .5, .58) * fringe * (1 - .78 * sleeve))
      }
      next++
      const reach = len * (1 + .24 * guard - .26 * cap - .22 * down)
      if (brow) return reach
      // The palm curls independently. Taper the fringe before the wrist
      // and keep those tips bound to the arm as it turns.
      if (hair.level && Math.abs(p.z) > .43 * girth && p.y < wrist + .42 * fit.arm) {
        return Math.min(reach, .008 + .56 * Math.max(0, p.y - wrist))
      }
      // The long apron overlaps the thighs in profile. Keep its lowest
      // edge close to the near coat when the carrier stands upright.
      if (hair.level && p.x > .22 && Math.abs(p.z) < .47 * girth && p.y > fit.seat && p.y < fit.seat + .54) {
        return Math.min(reach, length * (1.34 + .28 * curl))
      }
      // The short down of the heel and underside presses against the snow.
      // Lay the last locks out across the seat, with a broken edge.
      // A long middle lock just above the ankle can sweep below the
      // sole as the shin folds. Continue the taper up towards the knee.
      if (hair.level && !downy && p.y < .8) return Math.min(reach, .008 + .4 * Math.max(0, p.y - .205))
      if (p.y < .4) return Math.min(reach, .008 + .55 * Math.max(0, p.y - .205))
      if (p.x < 0 && p.y > .54 && p.y < fit.seat + .33 && Math.abs(p.z) < .58 * girth) {
        const gap = p.y - fit.seat + .12 * p.x
        if (gap > 0 && gap < .19 && p.x < -.14) {
          // Fan the tips along the snow. Neighbouring locks share a sweep
          // but their lengths vary, especially along the outside edge.
          const fan = 1 - smooth(gap, .065, .19)
          const side = Math.tanh(6 * p.z)
          const drop = Math.max(0, gap + .009 * curl - (hair.level === 1 ? .01 : .003))
          // Spread the ends over the snow. A long tuft on a downward
          // facing patch would otherwise point below the fringe.
          const fringe = hair.level === 1 ? .034 * (.94 + .16 * curl) : 0
          const out = .047 + .018 * variation + .019 * curl + fringe
          if (hair.level === 1) hair.lift *= 1 - .82 * smooth(-n.y, .12, .75)
          along.set(-out * (1 - .44 * Math.abs(side)), -drop, side * out)
          const run = along.length()
          along.normalize()
          hair.lift *= 1 - .88 * fan
          hair.spread *= 1 + .42 * fan
          return Math.min(run, reach * (1 + .7 * fan) + fringe)
        }
        return Math.min(reach, .014 + .008 * curl + .76 * Math.abs(gap))
      }
      return reach
    },
  })
  return (surface: THREE.BufferGeometry, level: number) => {
    const base = surface.attributes.position.count
    next = 0
    trail.length = 0
    // Trade the covered locks for cloth, keeping the brow untouched.
    if (fit.pack && !brow && level < 2) {
      const slot = level ? 2 : ctx.mobile ? 1 : 0
      const cloth = fit.pack.triangles[level]
      hairs[slot] = Math.max(0, hairs[slot] - cloth)
      // The sling is fitted immediately before this callback. Its cloth
      // used to displace all or part of the body's original middle comb.
      if (level === 1) middle.samples = Math.max(0, original - cloth)
    }
    const first = surface.index!.count
    comb(surface, level)
    if (!brow && !fit.forest && surface.index!.count > first) surface.userData.bodyLocks = first
    const { color, skinIndex, skinWeight } = surface.attributes
    // Each lock ends at the third vertex. Warm just that end, leaving the
    // underfur and the two buried corners in the blue of the snow.
    if (fit.forest) return
    if (!level) for (let tip = base + 2; tip < color.count; tip += 3) {
      color.setX(tip, color.getX(tip) * (1.62 / 1.31))
      color.setZ(tip, color.getZ(tip) * (1.16 / 1.31))
    }
    // A raised forearm still trails some hair towards the ground. Give only
    // the tip a small share of the chest. Its root stays on the moving skin.
    for (let i = 0; i < trail.length; i += 2) {
      const tip = base + 3 * trail[i] + 2, sag = trail[i + 1]
      const scale = (1 - sag) / (1 - skinWeight.getW(tip))
      skinIndex.setW(tip, fit.chest)
      skinWeight.setXYZW(tip, skinWeight.getX(tip) * scale, skinWeight.getY(tip) * scale, skinWeight.getZ(tip) * scale, sag)
    }
  }
}
