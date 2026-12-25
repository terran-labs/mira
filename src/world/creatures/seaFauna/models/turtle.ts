import type * as THREE from 'three/webgpu'
import { Sculpt, color, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'

import { swimArm, swimBody, swimSpine, type Fin } from '../swimBody'
import { fixed } from '../../worldFauna/skin'

export function turtleJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = swimSpine(root,[.55,.475,.395,0],3)
  const shell = body.spine[3]
  const fore = (s: number) => swimArm(shell,.295,-.054,s*.294,0,-.013,s*.252)
  const hind = (s: number) => swimArm(shell,-.37,-.049,s*.203,-.09,0,s*.09)
  return { ...body, shell, foreL:fore(-1), foreR:fore(1), hindL:hind(-1), hindR:hind(1) }
}

export type TurtleJoints = ReturnType<typeof turtleJoints>
export type TurtleSkin = ReturnType<typeof turtleSkin>

const straw = color(0xffe4a6), olive = color(0x566039), umber = color(0x503726)
const amber = color(0xc89549), moss = color(0x455540), sand = color(0xeace90)

// Five vertebral shields between four paired costals. Curving the seams toward
// the rim keeps the rays on each shield centred as the shell narrows aft.
const shellPaint: Paint = (p, top, side) => {
  if (top < -.16) return mix(straw, sand, Math.abs(side) ** 4)
  if (top < .09) return sand
  const lateral = Math.abs(side)
  const row = (.5 - p.x) * 5 + lateral * lateral * .63
  const edge = lateral - .37 - .07 * Math.cos(2 * Math.PI * row)
  const spinal = edge < 0
  const u = spinal ? row : row * .8 + .3
  const v = spinal ? lateral : lateral - .67
  const x = u - Math.floor(u) - .5
  const ray = Math.atan2(v, x)
  const sun = .5 + .29 * Math.sin(11 * ray + 3 * u) + .2 * Math.cos(21 * ray + v)
  const base = mix(olive, umber, .35 + .32 * Math.cos(3 * Math.floor(u)))
  const shield = mix(base, amber, sun * (.33 + Math.hypot(x, v)))
  const gap = Math.min(Math.abs(edge), .5 - Math.abs(x))
  return mix(shield, sand, .69 * (1 - smooth(gap, .008, .063)) + smooth(lateral, .93, 1) * .5)
}

// Staggered dark plates, broken by a fine warm reticulum.
function plates(u: number, v: number, top: number) {
  const row = Math.round(v)
  u += .5 * (row & 1)
  const r = Math.hypot(u - Math.round(u), v - row)
  const scale = mix(moss, umber, .4 + .33 * Math.cos(4 * Math.round(u) + row))
  return mix(sand, scale, (1 - smooth(r, .39, .56)) * smooth(top, -.7, .1))
}

export function turtleSkin(ctx: Coat, j: TurtleJoints) {
  const shell = new Sculpt(ctx, j.shell, 'Sunburst carapace and plastron')
  const eyes = new Sculpt(ctx, j.root, 'Turtle eyes', true, fixed(j.root,j.spine[0]))
  shell.loft([
    [-.5,.012,0,.009,.023],[-.45,.014,0,.056,.14],[-.37,.025,0,.097,.225],
    [-.28,.036,0,.132,.289],[-.18,.043,0,.159,.345],[-.075,.047,0,.18,.384],
    [.035,.05,0,.19,.4],[.13,.047,0,.183,.395],[.23,.041,0,.159,.368],
    [.33,.03,0,.127,.314],[.42,.018,0,.078,.23],[.477,.012,0,.04,.13],[.50,.007,0,.009,.028],
  ], shellPaint, { grain:0, rings:36, nearRings:44, steps:3 })

  // Front and rear blades share their rim with the soft body beneath the
  // shell. Each fore blade sweeps through the water after its upper arm.
  const fore = (s: number): Fin => ({
    ...(s < 0 ? j.foreL : j.foreR), angle:s*Math.PI/2, from:8, to:11, spread:.43,
    sections:[
      [.284,-.05,s*.276,.092,.045],[.309,-.063,s*.36,.109,.048],
      [.315,-.071,s*.45,.107,.037],[.294,-.074,s*.55,.096,.032],
      [.278,-.07,s*.636,.113,.029],[.236,-.062,s*.73,.11,.025],
      [.18,-.052,s*.815,.09,.019],[.095,-.043,s*.909,.05,.011],
      [.035,-.037,s*.949,0,0],
    ],
    paint:(p,top)=>plates(14*p.x,15*(Math.abs(p.z)-.3),top),
  })
  const hind = (s: number): Fin => ({
    ...(s < 0 ? j.hindL : j.hindR), angle:s*Math.PI/2, from:3, to:5, spread:.42,
    sections:[
      [-.35,-.048,s*.16,.09,.033],[-.376,-.048,s*.217,.092,.037],
      [-.41,-.053,s*.255,.087,.034],[-.476,-.062,s*.316,.084,.027],
      [-.552,-.071,s*.357,.063,.016],[-.6,-.074,s*.375,0,0],
    ],
    paint:(p,top)=>plates(14*p.x,15*Math.abs(p.z),top),
  })
  const body = swimBody(ctx,j,[
    [-.56,-.042,.003,.004],[-.484,-.036,.025,.026],[-.45,-.031,.035,.061],
    [-.424,-.032,.041,.1],[-.365,-.034,.056,.176],[-.288,-.04,.07,.239],
    [-.17,-.039,.081,.302],[.024,-.03,.094,.35],[.193,-.037,.086,.327],
    [.264,-.042,.081,.306],[.318,-.042,.076,.279],[.38,-.036,.072,.224],
    [.414,-.028,.074,.146],[.446,-.023,.078,.089],[.486,-.02,.074,.075],
    [.529,-.02,.068,.069],[.558,-.018,.078,.081],[.602,-.013,.084,.089],
    [.655,-.014,.077,.079],[.69,-.02,.059,.064],[.71,-.025,.041,.045],
    [.72,-.027,.017,.022],[.723,-.027,.005,.007],
  ],(p,top) => {
    const neck = mix(straw,olive,smooth(top,-.66,.52)*(.73+.07*Math.sin(105*p.x)))
    if (p.x < .52) return neck
    const pattern = plates(25*(p.x-.54),28*(p.y+.02+Math.abs(p.z)*.31),top)
    const beak = smooth(p.x,.666,.701)*(1-smooth(p.y,-.054,.014))
    const mouth = smooth(p.x,.655,.683)*(1-smooth(Math.abs(top+.31),.04,.18))
    return mix(mix(neck,mix(pattern,straw,beak),smooth(p.x,.52,.56)),umber,mouth)
  },[fore(-1),fore(1),hind(-1),hind(1)],{
    detail:[ctx.mobile ? [20,2,9] : [24,2,13], [16,1,7], [8,1,3]],
  })
  for (const s of sides) {
    eyes.oval([.649,.006,s*.075],[.023,.021,.012],0xbc8537,0,11)
    eyes.oval([.653,.006,s*.081],[.016,.016,.01],0x18232b,0,9)
    eyes.oval([.709,.003,s*.019],[.005,.003,.004],umber,0,6)
  }
  return { body, shell:shell.finish(), eyes:eyes.finish() }
}
