import * as THREE from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { fixed, type Hold } from '../../worldFauna/skin'
import { swimArm, swimBody, swimSpine, type Fin } from '../swimBody'
import type { MireFins, Ray } from '../mireFins'

export function mudHopperJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const rig = swimSpine(root,[.021,0,-.021,-.041,-.055],1)
  const [head,body] = rig.spine
  const arms = sides.map(s => swimArm(body,.013,-.006,s*.012,-.005,-.007,s*.01))
  const eyes = sides.map(s => joint(head,'eye',.013,.02,.008*s))
  const rays = [.009,-.004,-.016].map(x => joint(body,'sail ray',x,.013))
  return { ...rig, head, body, arms, eyes, rays }
}
export type MudHopperJoints = ReturnType<typeof mudHopperJoints>
export type MudHopperSkin = ReturnType<typeof mudHopperSkin>

const bronze = color(0xa17349), peat = color(0x494b39), jade = color(0x398579)
const sand = color(0xf1d59e), dew = color(0x95dfbd)
const lip = color(0x492b29)
const mouthY = (x: number) => -.004 + .0047*(1-smooth(x,.034,.048))

// Take one row along the smile on each cheek. Both end at the same
// height as the centre of the snout, so the cap joins the two halves.
function cheek(angle: number, around: number, x: number, y: number, height: number) {
  if (x < .03 || around < 10) return angle
  const sign = angle > Math.PI ? -1 : 1
  const theta = sign > 0 ? angle : 2*Math.PI-angle
  const row = Math.round(theta*around/(2*Math.PI))
  const line = Math.round(around/4)
  const rise = mouthY(x)-y
  const at = (offset: number) => Math.acos(THREE.MathUtils.clamp((rise+offset)/height,-1,1))
  if (row === line) return sign*at(0)

  // Plain skin on either side limits the width of the painted line.
  const lower = row > line
  const edge = at(lower ? -.0013 : .0013)
  const rows = lower ? around/2-line : line
  return sign*THREE.MathUtils.lerp(edge,lower ? Math.PI : 0,(Math.abs(row-line)-1)/(rows-1))
}

const bars: Paint = (p,top) => {
  if (p.x >= .037 && Math.abs(p.y-mouthY(p.x)) < 1e-7) return lip
  const flank = mix(bronze,jade,.38+.27*Math.sin(p.x*89+.4))
  const bar = smooth(Math.sin(343*p.x+1.9*top+.64*Math.sin(59*p.x)),.08,.93)
  const back = mix(flank,peat,.62*bar*smooth(top,-.51,.55))
  const speck = Math.cos(716*p.x+3*top)*Math.sin(861*p.z-4*top)
  const scales = mix(back,dew,smooth(speck,.66,.99)*.78)
  return mix(scales,sand,smooth(-top,.17,.84))
}

const sail: Ray[] = [
  [.012,.012,.0125,.021,0xf7ce73],[.01,.013,.011,.031,0xffc759],
  [.007,.013,.0075,.035,0xefa744],[.004,.013,.003,.036,0x84d6b9],
  [.001,.013,-.001,.035,0x2f9e91],[-.002,.013,-.005,.034,0x73dec3],
  [-.005,.013,-.008,.033,0x256c76],[-.008,.013,-.011,.031,0x29747c],
  [-.011,.012,-.015,.03,0x72d5ba],[-.014,.011,-.019,.028,0x419e91],
  [-.017,.01,-.023,.025,0x83d8b1],[-.02,.009,-.026,.021,0xf0b954],
  [-.023,.008,-.028,.015,0xf5c36e],
]

function paddle(j: MudHopperJoints, i: number): Fin {
  const s = sides[i]
  return {
    from:8, to:10, angle:s*.61*Math.PI, spread:.38, ...j.arms[i],
    paint: (p,top,along,t) => mix(mix(bronze,sand,.5+.4*top),jade,
      smooth(t,.45,.98)*(.62+.34*Math.cos(along*12))),
    sections: [
      [.014,-.006,s*.013,.006,.005],[.013,-.008,s*.018,.005,.0045],
      [.007,-.013,s*.022,.0036,.0035],[.008,-.018,s*.024,.005,.0028],
      [.004,-.022,s*.027,.011,.0016],[.001,-.024,s*.031,.011,.001],
      [-.003,-.024,s*.035,0,0],
    ],
  }
}

// Run the rings of the sphere around the line of sight. A pair of close
// rings keeps the edge of the dark pupil sharp even at middle distance.
function hopperEye(side: number, around: number, middle: boolean) {
  const highlight = .30
  const angles = middle
    ? [0,highlight,.57,.69,.91,1.40,1.96,2.54,Math.PI]
    : [0,.18,highlight,.43,.58,.67,.81,1.06,1.37,1.72,2.08,2.44,2.8,Math.PI]
  const eye = new THREE.SphereGeometry(1,around,angles.length-1)
  const { position,normal } = eye.attributes
  const paint = new THREE.Float32BufferAttribute(new Float32Array(position.count*3),3)
  const pupil = color(0x101d24), amber = color(0xf2b560), rim = color(0x73503a)
  const glint = color(0xe6f6ed)
  for (let j=0; j<angles.length; j++) {
    const a = angles[j], r = Math.sin(a), y = Math.cos(a)
    const shade = a < .6 ? pupil : mix(amber,rim,smooth(a,.69,1.26))
    for (let i=0; i<=around; i++) {
      const k = j*(around+1)+i, b = 2*Math.PI*i/around
      const x = -r*Math.cos(b), z = r*Math.sin(b)
      position.setXYZ(k,x,y,z)
      normal.setXYZ(k,x,y,z)
      const tint = a === highlight && (i === 0 || i === around) ? glint : shade
      paint.setXYZ(k,tint.r,tint.g,tint.b)
    }
  }
  eye.setAttribute('color',paint)
  eye.rotateZ(-Math.PI/2+.12).rotateY(-side*.68)
  return eye.scale(.0065,.0065,.0065)
}

export function mudHopperSkin(ctx: Coat,j: MudHopperJoints,fins: MireFins) {
  const {root,head,body,eyes,rays} = j
  swimBody(ctx,j,[
    [-.071,.001,.003,.0005],[-.068,.001,.008,.001],[-.062,.001,.01,.0014],
    [-.052,0,.007,.002],[-.045,0,.005,.003],[-.035,0,.008,.005],
    [-.021,.001,.011,.008],[-.006,.001,.014,.011],[.005,.001,.015,.013],
    [.013,.001,.015,.014],[.021,.001,.016,.016],[.03,.001,.016,.018],
    [.038,0,.015,.019],[.045,-.002,.011,.016],[.049,-.003,.006,.012],
    [.051,-.004,.002,.006],
  ],bars,[paddle(j,0),paddle(j,1)],{
    detail: [ctx.mobile ? [14,2,7] : [20,2,9],[10,1,5],[7,1,2]],
    latitude: cheek,
    contour(p,top) {
      // Keep the fan thin, with a rounded outer edge and raised rays.
      if (p.x < -.051) p.z *= 1 + .22*Math.cos(15*top)
    },
  })

  const hood = new Sculpt(ctx,root,'Hopper brow',false,fixed(root,head))
  const batch = ctx.batch!
  for (let i=0;i<2;i++) {
    const s = sides[i], z = s*.008
    // The lower cup stays with the cheek. The eye retracts into it whole.
    hood.loft([[.023,.011,z,.002],[.029,.012,z,.0065,.007],
      [.035,.012,z,.0075,.0074],[.04,.011,z,.006,.006],[.043,.01,z,.002]],
    (_,top) => mix(bronze,peat,smooth(top,.25,.85)),{rings:9,steps:2})
    batch.add(eyes[i],true,batch.worn ? [] : [
      hopperEye(s,ctx.mobile ? 14 : 18,false), hopperEye(s,12,true), undefined,
    ])
  }
  hood.finish()

  // Each ray pivots at its own foot. Share the membrane between the two
  // nearest rays and leave the submerged seam on the animal's back.
  const fan: Hold = {
    root, bones:[body,...rays],
    weigh(p,amount,shares) {
      const lift = smooth(p.y,.013,.02)
      const front = smooth(p.x,-.004,.009), back = 1-smooth(p.x,-.016,-.004)
      shares.set(body,amount*(1-lift))
      shares.set(rays[0],amount*lift*front)
      shares.set(rays[1],amount*lift*(1-front-back))
      shares.set(rays[2],amount*lift*back)
    },
  }
  return { fin:fins.add(fan,sail,0x195763) }
}
