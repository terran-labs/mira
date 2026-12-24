/** Grey silhouette studies for the Fire glassworkers. The skull, crest and muzzle move as one. */
import * as THREE from 'three/webgpu'
import { Sculpt, color, mix, type Coat } from '../worldFauna/sculpt'
import { fixed, strand, type Link } from '../worldFauna/skin'
import type { ChimeBones } from './chime'

const V = THREE.Vector3
const grey = color(0x969696), pale = color(0xbbbbbb), dark = color(0x454545)
const link = (bone: THREE.Group, y: number, soft: number, up = false): Link =>
  ({ bone, at: new V(0, y, 0), way: new V(0, up ? 1 : -1, 0), soft })

function skull(ctx: Coat, { head, root }: ChimeBones) {
  const shape = new Sculpt(ctx, head, 'Muzzle', false, fixed(root, head))
  shape.loft([[-.178,.022,0,.064,.063],[-.115,.017,0,.136,.121],[-.024,.01,0,.166,.142],
    [.071,.004,0,.153,.137],[.165,-.016,0,.112,.104],[.284,-.037,0,.083,.078],
    [.376,-.048,0,.077,.076],[.424,-.056,0,.06,.064],[.439,-.06,0,.028,.035]],
    grey, { rings: 22, steps: 3 })
  const eyes = new Sculpt(ctx, head, 'Eyes', true, fixed(root, head))
  for (const s of [-1,1]) {
    // The eye sits inside the taper of the skull. Only a small curved cap clears the lid.
    shape.oval([.068,.03,s*.125],[.067,.059,.023],pale,.07,14)
    eyes.oval([.07,.027,s*.128],[.052,.044,.027],0x252525,.07,14)
    eyes.oval([.092,.044,s*.151],[.008,.007,.005],0xfafafa,0,7)
    shape.oval([.376,-.014,s*.068],[.017,.008,.005],dark,-.1,7)
    shape.tube([[.167,-.068,s*.093,.002],[.219,-.084,s*.077,.004],
      [.294,-.089,s*.062,.004],[.377,-.091,s*.063,.004],[.419,-.091,s*.052,.004],
      [.433,-.09,s*.033,.004],[.437,-.09,0,.003]],dark,6)
  }
  shape.finish(true)
  eyes.finish(true)

  // Roll the last rings back down the bore after lofting, so the tangent stays continuous at the rim.
  const bell = new Sculpt(ctx, head, 'Hollow crest', false, fixed(root, head))
  const rows = [[.293,-.004,0,.047],[.179,.032,0,.068],[.058,.086,0,.095],
    [-.05,.144,0,.099],[-.16,.208,0,.087],[-.28,.267,0,.076],
    [-.414,.312,0,.07],[-.561,.345,0,.066],[-.688,.355,0,.064],
    [-.802,.351,0,.068],[-.885,.339,0,.078]]
  const end = new V().fromArray(rows.at(-1)!)
  const axis = end.clone().sub(new V().fromArray(rows.at(-2)!)).normalize()
  for (const [d, r] of [[.006,.079],[.011,.069],[.052,.061],[.131,.053]]) {
    const p = end.clone().addScaledVector(axis, d)
    rows.push([p.x,p.y,p.z,r])
  }
  bell.tube(rows, (_, _top, _side, t) => t > .88 ? dark : grey, 18, 1)
  bell.finish(true, (g, level) => {
    const { position } = g.attributes
    const count = position.count / (level === 2 ? (rows.length + 1) / 2 : rows.length)
    const p = new V()
    for (let i = position.count - count * (level === 2 ? 1 : 2); i < position.count; i++) {
      const d = p.fromBufferAttribute(position, i).sub(end).dot(axis)
      p.add(end).addScaledVector(axis, -2 * (d - .011))
      position.setXYZ(i, p.x, p.y, p.z)
    }
    g.computeVertexNormals()
  })
}

export function chimeBody(ctx: Coat, b: ChimeBones) {
  const { root, f, hip, ribs, neck, head, tail, heel, thigh } = b
  const h = f.hip, y = h + f.ribs, w = f.span, a = f.arm, x = f.chest
  const back = strand(root, hip, [link(ribs, h + f.ribs * .48, .29, true),
    link(neck, y, .16, true), link(head, y + f.throat - .1, .082, true)])
  const body = new Sculpt(ctx, root, 'Keel and neck', false, back)
  const skullX = x + f.reach, top = y + f.throat
  body.loft([[-.231,h-.009,0,w*.42,w*.44],[-.109,h+.014,0,w*.92,w*.8],
    [.026,h+.072,0,w*1.18,w],[x*.52,h+.22,0,w*1.27,w*1.055],
    [x*.86,y-.145,0,w*1.19,w*.99],[x,y-.034,0,w*.88,w*.82],
    [x+.013,y+.088,0,.094+w*.17,.065+w*.23],[x-.028,y+.214,0,.073+w*.16,.054+w*.19],
    [x-.088,y+f.throat*.48,0,.073+w*.11,.064+w*.1],
    [x-.079,y+f.throat*.69,0,.087,.078],[x-.021,top-.157,0,.093,.082],
    [skullX-.122,top-.074,0,.098,.092],[skullX-.015,top-.022,0,.092,.092]],
    grey, { rings:20, steps:3 })
  body.over(strand(root,hip,[{ bone:tail, at:new V(-.17, h, 0), way:new V(-1,0,0), soft:.125 }]))
  body.loft([[.027,h+.061,0,.82*w,.84*w],[-.134,h+.045,0,w*.93,w*.78],
    [-.32,h-.031,0,w*.65,w*.54],[-.57*f.tail,h-.127,0,w*.442,w*.34],
    [-.78*f.tail,h-.21,0,w*.265,w*.22],[-.96*f.tail,h-.247,0,.028,.025],
    [-f.tail,h-.244,0,.011,.01]],grey,{ rings:14 })

  for (const { s, upper, lower, foot, toes } of b.legs) {
    const z = s*w*.66, k = h - thigh
    body.over(strand(root,hip,[link(upper,h,.099),link(lower,k,.103),link(foot,heel,.076),link(toes,.071,.049)]))
    body.loft([[0,h+.121,z,w*.41,w*.43],[0,h,z,w*.719,w*.551],
      [.003,h-.137,z,w*.697,w*.464],[.013,k+.12,z,w*.384,w*.31],
      [.012,k,z,.066,.056],[-.016,k-.121,z,.066,.056],
      [-.02,heel+.14,z,.045,.04],[-.01,heel+.01,z,.053,.047],
      [0,heel-.075,z,.039,.035],[0,.19,z,.036,.032],[.003,.072,z,.052,.063]],
      grey, { rings:13 })
    body.over(fixed(root,toes))
    body.oval([.015,.051,z],[.105,.051,.078],grey,0,10)
    for (const d of [-1,0,1]) body.tube([[.012,.049,z+d*.032,.04],
      [.091,.041,z+d*.054,.04],[.192-.024*Math.abs(d),.03,z+d*.086,.029],
      [.254-.033*Math.abs(d),.028,z+d*.101,.022],[.266-.033*Math.abs(d),.028,z+d*.104,.011]],
      grey,8)
  }
  for (const { s, upper, lower, foot, fingers } of b.hands) {
    const z = s*w, u = y-.085, wrist = u-2*a
    body.over(strand(root, ribs, [link(upper,u+.04,.078),link(lower,u-a,.095),link(foot,wrist,.066)]))
    body.loft([[x,u+.065,z*.81,.05,.048],[x,u,z,.093,.084],
      [x+.001,u-.092,z,.082,.075],[x+.005,u-.22,z,.066,.058],
      [x-.004,u-a+.066,z,.046,.047],[x,u-a,z,.051,.047],
      [x+.002,u-a-.117,z,.057,.053],[x,wrist+.067,z,.038,.034],[x,wrist-.058,z,.042,.027]],
      grey,{rings:12})
    body.over(fixed(root,foot))
    body.oval([x,wrist-.082,z],[.071,.077,.034],grey,0,10)
    body.tube([[x+.024,wrist-.05,z,.036],[x+.062,wrist-.085,z-s*.023,.026],
      [x+.083,wrist-.114,z-s*.048,.021],[x+.077,wrist-.126,z-s*.072,.017]],grey,8)
    body.over(strand(root,foot,[link(fingers,wrist-.127,.035)]))
    for (const d of [-1,0,1]) {
      const dy = wrist-.251+.016*Math.abs(d)
      body.tube([[x+.037*d,wrist-.114,z,.025],[x+.043*d,wrist-.164,z,.019],
        [x+.055*d,dy+.037,z-s*.011,.014],[x+.058*d,dy+.009,z-s*.029,.018],
        [x+.057*d,dy,z-s*.041,.011]],(_, _top, _side, t) => mix(grey,dark,t*t),8)
    }
  }

  // Loose blown beads hang below the throat. The folded ash sheet follows the back to the tail.
  body.over(back)
  for (let i = 0; i < 15; i++) {
    const phi = Math.PI * 2 * i / 15
    const depth = Math.cos(phi), r = .034 + .009 * depth
    body.oval([x+.006+.173*depth,y+.09-.081*depth,.147*Math.sin(phi)],[r,r*1.14,r],pale,0,7)
  }
  for (const s of [-1,1]) {
    body.loft([[x-.083,y+.048,s*w*.261,.058,.058],[x*.58,y-.008,s*w*.5,.097,w*.516],
      [x*.14,h+.315,s*w*.62,.118,w*.557],[-.16,h+.186,s*w*.737,.138,w*.467],
      [-.327,h+.058,s*w*.72,.116,w*.412],[-.421,h-.081,s*w*.584,.04,w*.301],
      [-.44,h-.12,s*w*.52,.02,.026]],pale,{rings:11})
  }
  body.finish(true)
  skull(ctx,b)
}
