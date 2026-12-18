import type * as THREE from 'three/webgpu'
import type { Coat, Paint, Ground } from './sculpt'
import { Sculpt, joint, sides, color, mix, smooth } from './sculpt'

const cream = color(0xe7d6b8), black = color(0x2e221d), ivory = color(0xf3e5c9)
const velvet = color(0x664637), brow = color(0x473327)

function forkedAntler(head: Sculpt, side: number, variation: number) {
  // The main beam divides and both branches fork again. Tips are rubbed pale.
  const bone: Paint = (p, h, f, t) => mix(velvet, cream, .13 + .15*h + .56*t*t)
  function branch(rows: number[][]) {
    head.tube(rows.map(([x,y,z,r]) => [x,y*variation,side*z,r]), bone, 9, 3)
  }
  branch([[-.052,.075,.055,.023],[-.06,.127,.075,.025],[-.103,.194,.126,.018],
    [-.138,.24,.196,.016],[-.15,.318,.244,.014],[-.114,.419,.254,.009],[-.08,.50,.24,.0005]])
  branch([[-.115,.219,.162,.016],[-.048,.234,.215,.015],[.039,.276,.245,.012],
    [.122,.346,.237,.008],[.176,.428,.196,.0005]])
  branch([[-.145,.292,.232,.012],[-.193,.335,.22,.011],[-.214,.39,.203,.006],[-.209,.454,.189,.0004]])
  branch([[.032,.274,.244,.011],[.038,.349,.253,.009],[.063,.434,.246,.005],[.091,.479,.212,.0004]])
  branch([[-.074,.154,.096,.011],[-.024,.181,.097,.008],[.02,.227,.08,.0006]])
  head.oval([-.063,.129,side*.078],[.031,.017,.028],0x795b3f,.13,10)
}

function deerHead(ctx: Coat, neck: THREE.Group, coat: THREE.Color, buck: boolean, fawn: boolean) {
  const head = joint(neck, 'Poll', .265,.417)
  if (fawn) head.scale.setScalar(1.17)
  const face = new Sculpt(ctx,head,'Face and crown')
  const wet = new Sculpt(ctx,head,'Nose',true)
  const eyes = joint(head,'Eyelids',.067,-.005,0)
  const glass = new Sculpt(ctx,eyes,'Corneas',true)
  const earPivots = []
  const muzzle = color(0xb69a7d)
  // Crown, brow ridge, facial taper and the darker bridge of the nose.
  face.loft([[-.11,-.005,0,.015,.03],[-.086,.002,0,.076,.078],[-.025,.007,0,.103,.098],
    [.042,-.009,0,.106,.092],[.107,-.044,0,.084,.073],[.163,-.082,0,.061,.052],
    [.21,-.103,0,.053,.05],[.243,-.112,0,.032,.041],[.252,-.115,0,.014,.023]],
    (p,h,f,t) => {
      const mask = mix(coat, brow, .68 * smooth(h,.28,1) + .17*t)
      const jaw = mix(mask, cream, .81*(1-smooth(h,-.88,-.47)))
      const orbit = ((p.x-.065)/.061)**2 + ((p.y+.008)/.04)**2
      const shade = mix(jaw,muzzle,.42*smooth(p.x,.12,.22))
      return mix(shade,black,.84*(1-smooth(orbit,.14,1.8)))
    }, { rings:22, steps:3, coat:.008, grain:2 })
  face.loft([[.025,-.06,0,.03,.055],[.096,-.112,0,.036,.054],[.175,-.149,0,.026,.044],
    [.219,-.154,0,.018,.035],[.235,-.149,0,.004,.013]],0xcab499)
  wet.oval([.239,-.104,0],[.029,.025,.044],0x2a211e,-.32,14)
  for (const s of sides) {
    const z = s*.09
    // Dark tear duct, pale eyebrow and the high white cheek patch.
    face.oval([.066,-.006,z*.925],[.039,.023,.01],0x654431,-.25,14)
    glass.oval([0,0,z],[.03,.0165,.011],0x2a1d17,-.15,14)
    glass.oval([.003,0,s*.096],[.022,.014,.009],0x432b1b,-.14,14)
    glass.oval([.005,0,s*.102],[.018,.007,.005],0x100e0c,-.08,12)
    glass.oval([.011,.004,s*.106],[.0024,.0017,.0011],0xb9c6cb,0,7)
    face.tube([[.034,.001,s*.094,.001],[.055,.012,s*.096,.004],
      [.077,.011,s*.094,.004],[.104,-.014,s*.077,.0005]],0x302219)
    face.tube([[.04,-.011,s*.091,.001],[.058,-.022,s*.094,.003],
      [.078,-.021,s*.09,.002],[.1,-.017,s*.079,.0004]],0x654836)
    face.tube([[.086,-.017,z,.006],[.108,-.035,s*.074,.005],[.124,-.05,s*.066,.001]],0x573522)
    wet.oval([.253,-.104,s*.032],[.011,.005,.005],0x100f0e,.57,8)
    face.tube([[.161,-.125,s*.045,.0007],[.194,-.135,s*.048,.0027],
      [.224,-.137,s*.039,.0025],[.251,-.131,s*.012,.0012]],0x35241a,6)
    const pivot = joint(head,'Listening ear',-.06,.049,s*.053)
    const ear = new Sculpt(ctx,pivot,'Pinna')
    ear.loft([[0,0,0,.012,.011],[-.022,.044,s*.044,.029,.026],
      [-.052,.094,s*.093,.034,.053],[-.064,.147,s*.14,.022,.044],
      [-.066,.186,s*.165,.011,.024],[-.065,.205,s*.174,.001,.002]],
      (p,h,f,t) => {
        const rim = mix(coat,black,.82*smooth(t,.69,1))
        const lining = mix(color(0x9b6652),ivory,.38 + .38*t)
        return mix(rim,lining,smooth(p.x + t*.075,.002,.024) * (1-smooth(t,.72,.94)))
      },{rings:14,steps:3,coat:.008,grain:2,axis:[0,1,0]})
    ear.finish()
    earPivots.push(pivot)
    if (buck) forkedAntler(face,s, .95 + .1*ctx.random())
  }
  face.finish()
  glass.finish()
  wet.finish()
  return {head,earPivots,eyes}
}

function leg(body: Sculpt, coat: THREE.Color, front: boolean, s: number, ground: Ground, fawn: boolean) {
  const z = s * (front ? .119 : .128)
  const hip = front ? .34 : -.356
  const foot = hip + (front ? .01 : -.04) + (s === 1 ? .046 : -.054)
  const sole = ground(foot,z)
  const step = foot - hip
  const knee = front ? hip-.02 : hip+.066
  const hock = front ? foot-.011 : hip-.085
  const limb: Paint = (p,h,f,t) => {
    const hide = mix(coat,brow,.16+.35*smooth(t,.32,.75))
    const inside = .18*(1-smooth(Math.abs(p.z),.084,.145))
    return mix(mix(hide,cream,inside),black,.59*smooth(t,.62,1))
  }
  const thigh = fawn ? .86 : 1
  body.loft([
    [hip-.028,.964,z*.4,.067,.053],[hip,.822,z*.59,.141*thigh,.099*thigh],
    [knee,.675,z*.81,front ? .082 : .129,front ? .067 : .083],
    [knee,.57,z*.93,front ? .049 : .079,front ? .048 : .057],
    [hock+.013,.408+sole*.3,z,.034,.031],[hock,.337+sole*.45,z,.035,.03],
    [foot-step*.43,.20+sole*.72,z,.02,.02],[foot-.014,.1+sole,z,.027,.025],
    [foot+.011,.047+sole,z,.023,.022],[foot+.023,.029+sole,z,.012,.017]],
    limb,{rings:12,steps:2,coat:.009,direction:1})
  for (const toe of sides) {
    body.loft([[foot-.018,sole+.028,z+toe*.011,.015,.012],
      [foot+.011,sole+.03,z+toe*.013,.032,.016],[foot+.054,sole+.016,z+toe*.015,.017,.013],
      [foot+.065,sole+.009,z+toe*.017,.007,.004]],0x372c23,{rings:8,steps:2})
  }
}

export function muleDeer(ctx: Coat, root: THREE.Group, kind: string, ground: Ground, grass=0) {
  const buck = kind === 'buck', fawn = kind === 'fawn'
  const coat = color(buck ? 0x836950 : fawn ? 0xb37143 : 0x997555)
  const body = new Sculpt(ctx,root,'Mule deer')
  const tail = joint(root,'Tail',-.511,.945)
  const flag = new Sculpt(ctx,tail,'Black-tipped flag')
  flag.loft([[0,0,0,.025],[-.055,-.038,0,.038],[-.062,-.127,0,.028],[-.053,-.193,0,.006]],
    (p,h,f,t) => mix(cream,black,smooth(t,.58,.73)),{coat:.024,direction:1})
  flag.finish()
  const spots: number[][] = []
  if (fawn) {
    for (const s of sides) {
      for (let row = 0; row < 3; row++) {
        for (let j = 0; j < 8; j++) {
          spots.push([-.447 + j*.1 + ctx.random()*.04, .917 + row*.052 + ctx.random()*.034, s])
        }
      }
    }
  }
  body.loft([[-.552,.86,0,.063,.059],[-.48,.866,0,.184,.154],[-.347,.856,0,.226,.192],
    [-.207,.855,0,.211,.181],[-.036,.835,0,.225,.19],[.159,.826,0,.242,.19],
    [.30,.85,0,.255,.177],[.404,.876,0,.224,.148],[.487,.88,0,.144,.104],[.512,.862,0,.052,.062]],
    (p,h,f) => {
      const spine = mix(coat,brow,.56*smooth(h,.69,1))
      const flank = mix(spine,cream, .52*(1-smooth(h,-.98,-.74)))
      const base = mix(flank,ivory,.85*(1-smooth(p.x,-.54,-.388))*smooth(h,-.84,.05))
      if (fawn && p.y > .88) {
        let d = 1
        for (const [x,y,s] of spots) {
          if (s*p.z > 0) d = Math.min(d,(p.x-x)**2 + (p.y-y)**2)
        }
        return mix(base,ivory, .93*(1-smooth(d,.00006,.00061)))
      }
      return base
    }, {rings:fawn?40:24,steps:fawn?6:3,coat:fawn ? .013 : .02})
  for (const s of sides) {
    leg(body,coat,true,s,ground,fawn)
    leg(body,coat,false,s,ground,fawn)
  }
  body.finish()
  const neck = joint(root,'Withers',.31,.92)
  const mane = new Sculpt(ctx,neck,'Neck and throat')
  mane.loft([[-.115,-.096,0,.068,.081],[.033,.04,0,.138,.12],[.132,.152,0,.141,.109],
    [.17,.27,0,.112,.09],[.214,.368,0,.085,.074],[.268,.419,0,.072,.065]],
    (p,h,f,t) => {
      const nape = mix(coat,brow,(buck ? .59 : .37)*smooth(h,-.1,1)*smooth(t,.22,.6))
      return mix(nape,cream, smooth(t,.47,.78)*(1-smooth(h,-.78,-.22)))
    },{rings:20,steps:4,coat:buck ? .031 : .015})
  mane.finish()
  const {head,earPivots,eyes} = deerHead(ctx, neck, coat, buck, fawn)
  // Reach through the shoulder when grazing. At full extension the skull
  // counter-rotates and the muzzle rests just above the sampled grass.
  const down = -2.16, noseDown = -1.06
  const reach = .265*Math.sin(down)+.417*Math.cos(down)
  const muzzle = head.scale.x*(.239*Math.sin(noseDown)-.104*Math.cos(noseDown)-.029)
  const low = grass+.018-reach-muzzle
  return (t: number,curiosity=0,turn=0,seconds=t) => {
    const swing = Math.sin(t*.35)
    const browse = buck ? Math.sin(seconds*.23-1.25) : fawn ? Math.sin(seconds*.38-.6) : Math.cos(seconds*.31)
    const dip = smooth(browse,buck ? .46 : -.12,.86)*(1-curiosity)
    neck.position.set(.31+.112*dip,.92+(low-.92)*dip,0)
    neck.rotation.z = (-.08+.032*Math.sin(t*1.65)+curiosity*.16)*(1-dip) + down*dip
    neck.rotation.y = (.1*swing*(1-curiosity) + turn*curiosity*.39)*(1-dip)
    head.rotation.y = ((-.15 + .24*Math.sin(.54*t))*(1-curiosity) + turn*curiosity*.61)*(1-dip)
    head.rotation.z = (-.05-curiosity*.09)*(1-dip) + dip*(noseDown-down+.039*Math.sin(t*5))
    eyes.scale.y = 1-.95*smooth(Math.cos(t*1.24+.18*Math.sin(t*.7)),.992,.9999)
    for (let i = 0; i < 2; i++) {
      const flick = Math.max(0, Math.cos(t*1.9 + 2.35*i)) ** 42
      earPivots[i].rotation.x = sides[i] * (.11*Math.sin(t*.8 + i) + .45*flick - .33*curiosity)
    }
    tail.rotation.x = .07*Math.sin(t*1.3) + .38*Math.max(0,Math.sin(t*1.7))**22
  }
}
