import type { Group } from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { fixed } from '../../worldFauna/skin'
import { swimArm, swimBody, swimSpine, type Fin } from '../swimBody'

export function sandGrazerJoints(root: Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = swimSpine(root,[.56,.41,.24,-.09,-.49,-.87,-1.21],2)
  const [head,,chest] = body.spine
  const left = swimArm(chest,.05,-.165,-.31,-.112,-.102,-.179)
  const right = swimArm(chest,.05,-.165,.31,-.112,-.102,.179)
  return { ...body, head, lip:joint(head,'lip',.35,-.032), left, right }
}

export type SandGrazerJoints = ReturnType<typeof sandGrazerJoints>
export type SandGrazerSkin = ReturnType<typeof sandGrazerSkin>
const sand = color(0xedc995), milk = color(0xffebca), sienna = color(0xa25f3b), umber = color(0x52363a)

const honey = color(0xc18b57), caramel = color(0x804636)
const flecks = [
  [-.47,.065,.085],[-.29,-.006,.064],[-.16,-.082,.052],
  [.029,-.132,.054],[.121,-.062,.042],[.293,.075,.061],
]

const fold = (d: number) => .16*(1-smooth(Math.abs(d),0,.049)) - .05*(1-smooth(Math.abs(d+.049),0,.042))

// Distances in the adult's rest frame. The large soft wash carries the saddle
// on the sparsest rings. The broken edge follows it down both flanks.
const saddle: Paint = (p,top,side) => {
  const { x,y } = p
  const sun = smooth(top,-.44,.93)
  const skin = mix(mix(sand,milk,smooth(-top,.08,.68)),honey,.36*sun)
  const edge = y + .028 - 1.12*(x+.074)**2
  const dapple = Math.sin(39*x+12*y+side)*Math.cos(34*y-9*x)
  const wash = smooth(edge,-.135,.132)
  const fleck = smooth(edge+.067*dapple,-.064,.061)
  const mask = .54*wash+.46*fleck
  const coat = mix(skin,mix(sienna,caramel,.52*sun),mask)
  for (const [cx,cy,r] of flecks) {
    const dx = x-cx, dy = y-cy
    if (Math.abs(dx) < r && Math.abs(dy) < r)
      coat.lerp(sienna,.62*(1-smooth(dx*dx+dy*dy,0,r*r)))
  }

  // A shaded hollow and a roll of pale skin at the neck and behind the paddle.
  const throat = fold(x-.505-.36*y*y) + .56*fold(x-.421-.55*y*y)
  const shoulder = fold(x-.092+.42*(y+.142))
  const shade = throat*(1-smooth(Math.abs(y),.083,.248))
    + shoulder*(1-smooth(Math.abs(y+.161),.048,.162))
  coat.multiplyScalar(1-Math.abs(side)*shade)
  const bite = smooth(x,.902,.978)*smooth(-y,.13,.274)
  const cheek = smooth(x,.71,.79)*(1-smooth(x,.86,.95))
  const smile = 1-smooth(Math.abs(top+.45+.16*smooth(x,.74,.905)),.018,.144)
  const socket = 1-smooth(((x-.742)/.075)**2+((y-.061)/.061)**2,.22,1)
  return mix(mix(coat,sienna,.74*bite),umber,.71*cheek*smile+.26*socket)
}

const margin: Paint = (_p,top,side,t) => mix(mix(milk,sand,smooth(top,-.8,.1)),sienna,
  .54*smooth(Math.abs(side),.69,1)+.46*smooth(t,.63,1))

export function sandGrazerSkin(ctx: Coat, j: SandGrazerJoints) {
  const fluke = (s: number): Fin => ({
    from:1,to:4,angle:s*Math.PI/2,paint:margin,
    sections:[
      [-1.23,0,s*.074,.129,.055],[-1.264,0,s*.13,.202,.053],
      [-1.313,.004,s*.199,.212,.048],[-1.354,.01,s*.273,.177,.037],
      [-1.387,.014,s*.341,.122,.028],[-1.407,.02,s*.374,.068,.016],
      [-1.415,.022,s*.394,0,0],
    ],
  })
  const paddle = (s: number): Fin => ({
    ...(s < 0 ? j.left : j.right),from:12,to:14,angle:s*.657*Math.PI,paint:margin,
    sections:[
      [.29,-.165,s*.31,.111,.051],[.248,-.205,s*.393,.126,.047],
      [.178,-.267,s*.489,.138,.044],[.101,-.287,s*.55,.113,.03],
      [.055,-.28,s*.578,.077,.02],[.018,-.261,s*.598,0,0],
    ],
  })
  const body = swimBody(ctx,j,[
    [-1.365,0,.009,.012],[-1.331,0,.045,.062],[-1.214,0,.076,.104],
    [-1.104,0,.091,.114],[-1.021,0,.111,.12],[-.913,0,.131,.135],
    [-.81,0,.167,.154],[-.607,0,.226,.224],[-.37,0,.304,.293],
    [-.18,0,.36,.34],[.036,0,.384,.369],[.122,0,.381,.361],
    [.159,0,.375,.358],[.29,0,.353,.346],[.425,.002,.325,.326],
    [.51,.012,.303,.311],[.651,.022,.298,.305],[.749,.025,.264,.278],
    [.813,.017,.217,.25],[.861,-.001,.156,.198],[.90,-.015,.113,.154],
    [.955,-.025,.098,.135],[1.005,-.058,.085,.12],[1.039,-.109,.067,.095],
    [1.05,-.165,.061,.081],[1.05,-.213,.069,.092],[1.05,-.247,.076,.115],
    [1.05,-.264,.059,.095],[1.05,-.271,.027,.061],
  ],saddle,[fluke(-1),fluke(1),paddle(-1),paddle(1)],{
    // The lip rounds a quarter circle into a soft, flared pad. The last
    // few rings face the sea floor and follow the lip through each nibble.
    pitch:(x,y)=>x > .9 ? -Math.atan2(x-.9,Math.max(0,.165+y)) : 0,
    flex:{bone:j.lip,weight:(x,y)=>smooth(x,.866,.993)*(.64+.36*smooth(-y,.003,.11))},
  })
  const eyes = new Sculpt(ctx,j.head,'Grazer eyes',true,fixed(j.root,j.head))
  const pores = new Sculpt(ctx,j.lip,'Grazer nostrils',false,fixed(j.root,j.lip))
  for (const s of sides) {
    // Spend the old outer oval on an open lid. Its widest row disappears
    // into the cheek, the inner edge curls over the dark eye.
    eyes.loft([
      [.182,.061,s*.263,.051,.06],
      [.182,.061,s*.274,.044,.052],
      [.182,.061,s*.279,.038,.046],
      [.182,.061,s*.282,.032,.04],
      [.182,.061,s*.283,.026,.035],
      [.182,.061,s*.284,.023,.031],
    ],(p,_top,_side,t) => mix(sand,umber,.18+.78*smooth(t,.17,.92)+.09*smooth(p.y,.06,.1)),
    { axis:[1,0,0],steps:1,rings:11 })
    eyes.oval([.182,.061,s*.268],[.038,.034,.018],0x251c27,0,10)
    pores.oval([.197,-.161,s*.038],[.009,.018,.014],umber,0,7)
  }
  // Follow the cheek as it curves away towards the nose. Carry the normals
  // through the same shear so the wet edge catches light from above.
  const eyeSkin = eyes.finish(false, geometry => {
    const { position,normal } = geometry.attributes
    for (let i=0;i<position.count;i++) {
      const x = position.getX(i)-.182, y = position.getY(i)-.061
      const sign = Math.sign(position.getZ(i))
      position.setZ(i,position.getZ(i) - sign*(.375*x+.145*y+2.4*x*x+2*y*y))
      const nz = normal.getZ(i)
      const nx = normal.getX(i)+sign*nz*(.375+4.8*x)
      const ny = normal.getY(i)+sign*nz*(.145+4*y)
      normal.setXYZ(i,nx,ny,nz)
    }
    geometry.normalizeNormals()
  })
  return { body, eyes:eyeSkin, pores:pores.finish() }
}
