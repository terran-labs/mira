import type * as THREE from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'

export function turtleJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const shell = joint(root, 'shell')
  const neck = joint(shell, 'neck', .40, -.02)
  const head = joint(neck, 'head', .14)
  const foreL = joint(shell, 'foreL', .30, -.05, -.30)
  const foreR = joint(shell, 'foreR', .30, -.05, .30)
  return {
    shell, neck, head, foreL, foreR,
    foreBladeL: joint(foreL, 'foreBladeL', 0, 0, -.25),
    foreBladeR: joint(foreR, 'foreBladeR', 0, 0, .25),
    hindL: joint(shell, 'hindL', -.38, -.05, -.22),
    hindR: joint(shell, 'hindR', -.38, -.05, .22),
  }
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
  const neck = new Sculpt(ctx, j.neck, 'Folded neck')
  const head = new Sculpt(ctx, j.head, 'Blunt green turtle muzzle')
  const eyes = new Sculpt(ctx, j.head, 'Turtle eyes', true)
  const skin = { grain: .06, rings: 16, steps: 2 }
  shell.loft([
    [-.5,.012,0,.009,.023],[-.45,.014,0,.056,.14],[-.37,.025,0,.097,.225],
    [-.28,.036,0,.132,.289],[-.18,.043,0,.159,.345],[-.075,.047,0,.18,.384],
    [.035,.05,0,.19,.4],[.13,.047,0,.183,.395],[.23,.041,0,.159,.368],
    [.33,.03,0,.127,.314],[.42,.018,0,.078,.23],[.477,.012,0,.04,.13],[.50,.007,0,.009,.028],
  ], shellPaint, { ...skin, rings: 40, steps: 3 })
  shell.loft([[-.562,-.042,0,.002],[-.491,-.036,0,.022,.026],[-.398,-.025,0,.042,.048]], olive, skin)
  neck.loft([
    [-.07,0,0,.041],[-.021,0,0,.087],[.04,0,0,.08],[.105,0,0,.069],[.146,0,0,.068],[.19,0,0,.011],
  ], (_, top, _s, t) => mix(straw, olive, smooth(top, -.66, .52) * (.73 + .08 * Math.sin(t * 27))), skin)
  head.loft([
    [-.061,0,0,.012],[-.032,0,0,.059],[.014,.003,0,.077,.081],[.062,.007,0,.084,.089],
    [.115,.006,0,.077,.079],[.15,0,0,.059,.064],[.17,-.005,0,.041,.045],[.18,-.007,0,.018,.023],
  ], (p, top) => mix(plates(25*p.x, 28*(p.y + Math.abs(p.z)*.31), top), straw,
    smooth(p.x, .135, .167) * (1 - smooth(p.y, -.034, .034))), { ...skin, rings: 26, steps: 3 })
  for (const s of sides) {
    eyes.oval([.11,.026,s*.074], [.023,.021,.012], 0xbc8537, 0, 12)
    eyes.oval([.114,.026,s*.08], [.016,.016,.01], 0x18232b, 0, 9)
    eyes.oval([.119,.033,s*.089], [.004,.004,.002], 0xe5ffff, 0, 6)
    head.oval([.169,.023,s*.019], [.005,.003,.004], umber, 0, 6)
    head.tube([[.124,-.023,s*.071,.001],[.157,-.022,s*.055,.002],
      [.174,-.019,s*.032,.002],[.18,-.017,0,.001]], umber, 6, 1)
  }

  function wing(group: THREE.Group, s: number, kind: 'fore' | 'blade' | 'hind') {
    const part = new Sculpt(ctx, group, 'Paddle ' + group.name)
    const rows = kind === 'fore' ? [
      [-.036,.012,-.124,.037,.06],[-.01,0,-.047,.053,.097],[.012,-.011,.046,.048,.108],
      [.018,-.018,.145,.038,.107],[0,-.022,.25,.031,.094],[-.009,-.022,.295,.008,.058],
    ] : kind === 'blade' ? [
      [.014,-.022,-.06,.009,.046],[0,-.022,0,.031,.094],[-.014,-.021,.078,.031,.112],
      [-.055,-.015,.165,.026,.115],[-.12,-.004,.27,.019,.09],[-.20,.007,.365,.011,.048],
      [-.256,.014,.401,.003,.009],
    ] : [
      [.086,.029,-.083,.022,.041],[.025,.003,-.027,.039,.065],[-.029,-.005,.03,.037,.089],
      [-.108,-.011,.096,.027,.091],[-.181,-.022,.139,.017,.062],[-.218,-.024,.151,.004,.012],
    ]
    for (const p of rows) p[2] *= s
    part.loft(rows, (p, top) => plates(14 * p.x, 15 * (p.z * s + (kind === 'blade' ? .25 : 0)), top),
      { ...skin, axis: [-s,0,0], rings: 14 })
    return part.finish()
  }
  return {
    shell: shell.finish(), neck: neck.finish(), head: head.finish(), eyes: eyes.finish(),
    foreL: wing(j.foreL,-1,'fore'), foreR: wing(j.foreR,1,'fore'),
    foreBladeL: wing(j.foreBladeL,-1,'blade'), foreBladeR: wing(j.foreBladeR,1,'blade'),
    hindL: wing(j.hindL,-1,'hind'), hindR: wing(j.hindR,1,'hind'),
  }
}
