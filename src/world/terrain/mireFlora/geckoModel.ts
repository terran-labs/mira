import * as T from 'three/webgpu'
import { Sculpt, scenery, joint, color, mix, smooth, sides, type Coat, type Socket, type Paint } from '../../creatures/worldFauna/sculpt'
import { animalOutput } from '../../../fx/post/animalHistory'

const V = T.Vector3

/** Staggered rows of scales. The same relief is mip filtered away as the animal recedes. */
export function geckoPalette(mobile: boolean): Coat['palette'] {
  const n = 128, pixels = new Uint8Array(n*n*4)
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const a = (x + 4 * (Math.floor(y/8) % 2)) % 8 - 3.5, b = y % 8 - 3.5
    const shade = 248 - 61 * smooth(Math.hypot(a, b), 1, 4.8)
    pixels.set([shade, shade, shade, 255], (y*n+x)*4)
  }
  const map = new T.DataTexture(pixels, n, n)
  map.wrapS = map.wrapT = T.RepeatWrapping
  map.magFilter = T.LinearFilter
  map.minFilter = T.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  const fur = scenery(new T.MeshStandardNodeMaterial({ name: 'Mire scales', vertexColors: true,
    map, roughness: .53, bumpMap: mobile ? null : map, bumpScale: .00032 }), mobile)
  const polished = scenery(new T.MeshStandardNodeMaterial({ name: 'Gecko eyes', vertexColors: true, roughness: .16 }), mobile)
  fur.outputNode = polished.outputNode = animalOutput
  return { fur, polished, dispose() { map.dispose(); fur.dispose(); polished.dispose() } }
}

// The head runs from .27 to .77. The widest section is .42 across and .23 deep.
const profile = [
  [-.87,.085,.49,0],[-.925,.074,.535,.022],[-1.03,.062,.53,.031],[-1.12,.055,.44,.041],
  [-1.13,.062,.31,.052],[-1.055,.08,.17,.065],[-.93,.097,.073,.079],[-.76,.117,.021,.093],
  [-.56,.134,0,.104,.112],[-.39,.15,0,.116,.143],[-.29,.159,0,.126,.164],
  [-.17,.165,0,.14,.176],[0,.177,0,.146,.18],[.14,.193,0,.135,.164],
  [.21,.218,0,.124,.14],[.27,.252,0,.107,.124],[.34,.283,0,.106,.163],
  [.435,.301,0,.115,.21],[.51,.306,0,.108,.194],[.57,.302,0,.095,.164],
  [.665,.292,0,.077,.126],[.725,.29,0,.062,.097],[.758,.29,0,.044,.06],[.77,.29,0,0],
]
const dorsal = color(0x24ad68), jade = color(0x04564e), sea = color(0x64ffd7), cream = color(0xecffbb)
const paint: Paint = (p, top, flank, t) => {
  const band = Math.sin(t * 59 + 1.4 * flank + .62 * Math.sin(8*flank))
  const skin = mix(jade, dorsal, .5 + .42 * band + .18 * top)
  const stripe = Math.abs(top - .45 - .14 * Math.sin(t * 38))
  skin.lerp(sea, .86 * (1 - smooth(stripe, .01, .24)))
  if (t < .74) skin.lerp(color(0xffb831), smooth(Math.cos(t*83) * Math.sin(9*flank), .47, .93))
  return skin.lerp(cream, 1 - smooth(top, -.63, -.16))
}

export function sculptGecko(ctx: Coat) {
  const root = new T.Group()
  root.name = 'Mire gecko'
  const hips = joint(root, 'hips', -.29,.159)
  const chest = joint(hips, 'chest', .43,.034)
  const neck = joint(chest, 'neck', .13,.059)
  const skull = joint(neck, 'skull', .09,.04)
  const jaw = joint(skull, 'jaw', .105,-.022)
  const sac = joint(neck, 'pouch', .092,-.06)
  const tail = [hips]
  for (const i of [8,6,4,2]) {
    const a = profile[i], b = profile[i+2]
    tail.push(joint(tail.at(-1)!, 'tail', a[0]-b[0], a[1]-b[1], a[2]-b[2]))
  }
  const legs = sides.flatMap(side => sides.map(end => {
    const x = end > 0 ? .14 : -.29
    const socket: Socket = { at: new V(x,.141,side*.15), way: new V(0,-.22,side), along: .082, across: .067 }
    const shoulder = joint(end > 0 ? chest : hips, 'shoulder', 0,.141-(end > 0 ? .193 : .159),side*.15)
    const elbow = joint(shoulder,'elbow',-end*.105,-.023,side*.161)
    const foot = joint(elbow,'foot',end*.18,-.092,side*.025)
    return { socket, side, end, x, shoulder, elbow, foot }
  }))
  const skin = new Sculpt(ctx, root, 'Gecko skin')
  skin.loft(profile, paint, { rings: 24, steps: 3, grain: 1.8, fixedUp: [0,1,0], sockets: legs.map(l => l.socket) })
  for (const { socket, side: s, end: e, x } of legs) {
    skin.limb(socket, [
      [x-.029*e,.14,.205*s,.063,.077],[x-.091*e,.13,.271*s,.058,.064],
      [x-.105*e,.118,.311*s,.049],[x-.054*e,.086,.327*s,.043],
      [x+.035*e,.047,.331*s,.032],[x+.075*e,.026,.336*s,.024,.04],
      [x+.1*e,.021,.36*s,.019,.047],[x+.124*e,.019,.38*s,0],
    ], (_,top,_side,t) => mix(top < 0 ? cream : dorsal, sea, t*t), { rings: 11, fixedUp: [0,1,0] })
    for (let k = -2; k <= 2; k++) {
      const angle = .77 + k*.59, length = .144 - .009*k*k
      const toe = (d: number, y: number, h: number, w: number) =>
        [x + e*(.093 + d*length*Math.cos(angle)), y, s*(.355 + d*length*Math.sin(angle)), h, w]
      skin.loft([toe(.03,.021,.012,.014),toe(.42,.026,.011,.012),toe(.7,.014,.009,.011),
        toe(.86,.01,.01,.024),toe(.965,.009,.008,.019),toe(1.02,.009,0,0)],
      (_,top,_side,t) => mix(dorsal, top < 0 ? cream : sea, t), { rings: 7, steps: 1, fixedUp: [0,1,0] })
    }
  }
  const eyes = new Sculpt(ctx, root, 'Iris and pupil', true)
  for (const s of sides) {
    // A shallow corneal dome faces 60 degrees out from the nose.
    const eye = (d: number, r: number) => [.523+d*.5,.326+d*.18,s*(.18+d*.847),r,r*1.04]
    eyes.loft([eye(-.043,0),eye(-.025,.069),eye(0,.067),eye(.009,.061),eye(.016,.056),
      eye(.022,.052),eye(.029,.043),eye(.035,.032),eye(.041,0)],
      (_,h,w,t) => {
        if (t < .34) return jade
        if (t < .45) return color(0x102123)
        const iris = mix(color(0xffbc39), sea, .5 + .44*h + .09*Math.cos(w*28))
        return iris.lerp(color(0x051221), smooth(t, .58, .72) * (1 - smooth(Math.abs(w)*(1-t), .085, .158)))
      }, { rings: 24, fixedUp: [0,1,0] })
    eyes.loft([[.691,.328,s*.09,0],[.702,.332,s*.087,.011],[.714,.328,s*.081,0]],0x0a3629,{rings:8})
    // Trace the lip at the intersection of each snout section and the jaw.
    const edge = profile.slice(18).map(([x,y,,h,w]) => {
      const lip = .264 + .008 * Math.max(0, (.56-x)/.05) + .016*smooth(x,.68,.77)
      return [x, lip, s*(w ?? h)*Math.sqrt(Math.max(0,1-((lip-y)/Math.max(h,.001))**2)),.0036]
    })
    edge[edge.length-1] = [.769,.28,0,.0036]
    eyes.loft(edge,0x183029,{rings:6,axis:[0,1,0]})
  }
  skin.finish()
  eyes.finish()
  return { root, hips, chest, neck, skull, sac, jaw, tail: tail.slice(1), legs }
}
