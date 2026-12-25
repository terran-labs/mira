import * as THREE from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'
import { swimArm, swimBody, swimSpine, type Fin } from '../swimBody'
import type { MireFins, Ray } from '../mireFins'

export function mireWalkerJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const rig = swimSpine(root,[.059,.032,0,-.052,-.104,-.154],2)
  const [head,,body] = rig.spine
  const legs = [true,false].flatMap(fore => sides.map(side => {
    const x = fore ? .034 : -.036
    const link = swimArm(body,x,-.006,side*.019,fore ? -.008 : .008,-.019,side*.016)
    return { ...link, x, fore, side }
  }))
  const gills = sides.flatMap(side => [0,1,2].map(i =>
    joint(head,'gill',-.005-i*.004,.01-i*.007,side*.024)))
  return { ...rig, head, body, legs, gills }
}
export type MireWalkerJoints = ReturnType<typeof mireWalkerJoints>
export type MireWalkerSkin = ReturnType<typeof mireWalkerSkin>

const shell = color(0xf9dec8), jade = color(0x74a699), iris = color(0xac94ac)
const coral = color(0xc34b67), peach = color(0xf99b82)
const lip = color(0x834456)
const mouthY = (x: number) => -.0015-.0055*smooth(x,.075,.103)
const blush: Paint = (p,top,side) => {
  // The middle cheek has a row exactly on the smile, bounded by plain skin.
  if (p.x > .075 && Math.abs(p.y-mouthY(p.x)) < 1e-7) return lip
  const ripple = Math.sin(108*p.x+2*side)*Math.cos(143*p.z-2*top)
  const mantle = mix(iris,jade,.59+.28*ripple)
  const mask = smooth(top,-.53,.94) * (1-.66*smooth(p.x,.054,.105))
  const skin = mix(shell,mantle,mask)
  return mix(skin,peach,.32*smooth(p.x,.05,.078)*(1-smooth(Math.abs(p.y+.002),.002,.018)))
}

// One sheet runs from the shoulders, around the tip and back under the tail.
// Its inner edge stays inside the tapering tail muscle even on a strong kick.
const crest: Ray[] = [
  [.029,.017,.029,.021,0xbad6ae],[.009,.016,.007,.026,0xbce4cd],
  [-.017,.013,-.019,.029,0x9ed7c4],[-.041,.012,-.045,.031,0x9fdaca],
  [-.066,.009,-.072,.033,0xacdfcc],[-.094,.006,-.102,.034,0xb0dbd4],
  [-.121,.004,-.13,.031,0xadcad2],[-.145,.003,-.161,.023,0xe7b5bc],
  [-.164,.003,-.182,.014,0xffbbb2],[-.173,.003,-.191,.005,0xffc9ab],
  [-.164,.002,-.182,-.004,0xfbb4ae],[-.144,0,-.16,-.013,0xecafb1],
  [-.119,-.003,-.126,-.02,0xc4c4ca],[-.089,-.005,-.093,-.022,0xb6dcce],
  [-.06,-.008,-.056,-.017,0xb9dcbf],
]

function limb(j: MireWalkerJoints['legs'][number]): Fin {
  const { x, side: s, fore, arm, tip } = j
  const knee = x + (fore ? -.008 : .008)
  const palm = x + (fore ? .008 : -.002)
  return {
    from: fore ? 10 : 6, to: fore ? 12 : 8, angle: s*.61*Math.PI, spread: .34,
    arm, tip, paint: (p,top) => mix(shell,iris,.22+.2*top-.23*smooth(-p.y,.028,.042)),
    sections: [
      [x,-.006,s*.019,.009,.008],[x,-.011,s*.027,.007,.006],
      [knee,-.023,s*.034,.0055,.005],[knee,-.03,s*.037,.004,.004],
      [palm,-.044,s*.043,.0038,.003],[palm+.002,-.047,s*.047,.007,.0026],
      [palm+.005,-.047,s*.052,0,0],
    ],
  }
}

function plume(part: Sculpt, j: MireWalkerJoints, i: number) {
  const s = i < 3 ? -1 : 1, k = i%3
  const gill = j.gills[i]
  const x = .054-k*.004, y = .01-k*.007
  const dx = -.012-.012*k, dy = .043-.015*k, dz = .021+.011*k
  const way = new THREE.Vector3(dx,dy,s*dz)
  part.over(strand(j.root,j.head,[{ bone:gill, way,
    at: new THREE.Vector3(x,y,s*.024).addScaledVector(way,.15), soft:.01 }]))
  const stalk = (t: number) => [x+dx*t+.005*Math.sin(Math.PI*t), y+dy*t+.006*t*t, s*(.024+dz*t)]
  // The wide base is buried in the cheek. The fronds have two offset ranks,
  // each sweeping out from the shaft and back into the current.
  part.loft([[x,y,s*.019,.011,.004],[...stalk(.48),.0035,.003],[...stalk(1),.0006]],
    (_,top,side,t) => mix(coral,peach,.65*t+.12*top),{rings:7,steps:3,axis:[0,0,s]})
  for (const edge of sides) for (let n=0;n<5;n++) {
    const t = .24 + .155*n + .023*edge
    const [a,b,c] = stalk(t)
    const l = .006+.007*Math.sin(Math.PI*t)
    part.loft([[a,b,c,.0013],[a+edge*l*.56,b+.004,c+s*.004,.00155],
      [a+edge*l*.78-.003,b+.009-k*.002,c+s*.009,.00028]],
    mix(coral,peach,.22+.48*t+.12*edge),{rings:5,steps:1,near:'only'})
  }
}

export function mireWalkerSkin(ctx: Coat,j: MireWalkerJoints, fins: MireFins) {
  const { root,head,body,spine } = j
  swimBody(ctx,j,[
    [-.176,.003,.0007,.0005],[-.157,.003,.004,.002],[-.132,.002,.008,.004],
    [-.106,.001,.011,.006],[-.08,.001,.013,.01],[-.061,0,.015,.014],
    [-.047,0,.017,.017],[-.036,0,.018,.02],[-.025,0,.019,.022],
    [0,0,.021,.025],[.023,0,.02,.024],[.034,0,.019,.023],[.045,0,.018,.024],
    [.056,0,.019,.031],[.075,.001,.021,.039],[.09,.001,.018,.037],
    [.101,-.002,.013,.03],[.108,-.004,.006,.017],
  ],blush,j.legs.map(limb),{
    detail: [ctx.mobile ? [16,2,8] : [22,2,10],[12,1,6],[7,1,1]],
    contour(p,top,side,level) {
      // A broad, blunt snout with a shallow lip shelf.
      p.x += .002*smooth(p.x,.094,.108)*(1-top*top)
      // The close mouth is a fine tube. At middle distance use the fourth
      // point around each cheek and carry it across the end of the snout.
      if (level === 1 && p.x >= .075) {
        const row = Math.round(Math.acos(top)*6/Math.PI)
        const lipY = mouthY(p.x)
        if (p.x > .107 && row >= 4) {
          p.y = lipY
          p.x += .002*(1-Math.abs(side))
        } else if (row >= 3 && row <= 5) {
          p.y = lipY + (4-row)*.0024
        }
      }
    },
  })
  const web = strand(root,body,spine.slice(3).map((bone,k) => ({
    bone, at:new THREE.Vector3(-.026-.051*k,0,0), way:new THREE.Vector3(-1,0,0), soft:.04,
  })))
  const fin = fins.add(web,crest,0x956b90)
  const detail = new Sculpt(ctx,root,'Walker face and gills',false,fixed(root,head))
  const eyes = new Sculpt(ctx,root,'Walker eyes',true,fixed(root,head))
  for (const s of sides) {
    eyes.oval([.089,.009,s*.032],[.0057,.0059,.0051],0x251c30,0,9)
    detail.oval([.1,.005,s*.017],[.0013,.0007,.0011],0x775363,0,5)
    detail.tube([[.081,-.002,s*.038,.00045],[.092,-.005,s*.034,.00082],
      [.102,-.007,s*.027,.0009],[.109,-.007,s*.016,.00083],[.11,-.007,0,.00073]],lip,5,2)
  }
  for (let i=0;i<j.gills.length;i++) plume(detail,j,i)
  for (const {fore,side:s,x,tip} of j.legs) {
    detail.over(fixed(root,tip))
    const count = fore ? 4 : 5, palm = x + (fore ? .01 : 0)
    for (let i=0;i<count;i++) {
      const u = i/(count-1)*2-1, reach = .012-.005*u*u
      detail.loft([[palm+.004*u,-.047,s*.046,.0019],
        [palm+.004+.008*u,-.048,s*(.048+.48*reach),.0013],
        [palm+.008+.013*u,-.0485,s*(.048+reach),.00075]],shell,{ rings:5, steps:1, near:'only' })
    }
  }
  detail.finish()
  eyes.finish()
  return {fin}
}
