import type * as THREE from 'three/webgpu'
import type { Coat, Paint, Ground } from './sculpt'
import { Sculpt, color, joint, mix, sides, smooth } from './sculpt'

const ivory = color(0xede0c7)
const dark = color(0x37251d)
const cinnamon = color(0x90603b)
const straw = color(0xb98e62)
const chestnut = color(0x694029)
const ash = color(0x89705d)

function eyes(face: Sculpt, wet: Sculpt, x: number, y: number, width: number, r: number, rim: number) {
  for (const s of sides) {
    const z = s*width
    face.oval([x,y,z],[r*1.54,r*1.26,r*.45],rim,.11,13)
    face.oval([x+.08*r,y,z+s*r*.17],[r*1.18,r*1.06,r*.48],0x39251a,.09,11)
    wet.oval([x+.14*r,y,z+s*r*.33],[r,r*.92,r*.71],0x211712,.09,15)
    wet.oval([x+.33*r,y+.1*r,z+s*r*.71],[r*.69,r*.64,r*.36],0x0b0c0d,0,12)
    wet.oval([x+.49*r,y+.4*r,z+s*r],[r*.13,r*.12,r*.07],0xfff6e4,0,7)
    face.tube([[x-r*1.13,y,z,.08*r],[x-.5*r,y+.93*r,z+s*r*.54,.13*r],
      [x+.42*r,y+r,z+s*r*.6,.12*r],[x+r*1.23,y+.32*r,z,.045*r]],0x2c201b,6,2)
  }
}

function whiskers(face: Sculpt, x: number, y: number, z: number, length: number, darkHair: boolean) {
  for (const side of sides) {
    for (let i = 0; i < (face.mobile ? 4 : 9); i++) {
      const sweep = face.random() * .57 - .3
      const up = face.random() * .7 - .45
      const l = length*(.72 + .45*face.random())
      const root = x - length*.13*face.random()
      const height = y + .06*length*(face.random()-.5)
      const shade = (i % 3 === 0) === darkHair ? ivory : dark
      face.tube([[root,height,side*z,l*.006],[root+l*sweep*.38,height+up*l*.48,side*(z+l*.48),l*.004],
        [root+l*sweep-l*.16,height+up*l*.78,side*(z+l),l*.0005]],shade,4,2)
    }
  }
}

function rabbitEar(ctx: Coat, head: THREE.Group, s: number, swept: boolean) {
  const ear = joint(head,'Ear pivot',-.027,.041,.019*s)
  const shell = new Sculpt(ctx,ear,'Cottontail ear')
  // Long dark tips, warm inner skin and a light fringe inside the rim.
  shell.loft([[0,0,0,.008,.009],[-.006,.021,s*.004,.009,.014],[-.014,.055,s*.008,.008,.019],
    [-.021,.095,s*.012,.006,.018],[-.023,.125,s*.013,.004,.01],[-.018,.14,s*.014,.0004,.001]],
    (p,h,f,t) => {
      const edge = mix(ash,dark,smooth(t,.57,.98))
      const skin = mix(color(0xaf7364),ivory,.79*smooth(Math.abs(f),.3,.93))
      return mix(edge,skin,(1-smooth(h,-.36,.21))*(1-smooth(t,.77,.93)))
    },{rings:18,steps:3,coat:.003,grain:4})
  shell.finish()
  return (t: number,curiosity: number) => {
    const flick = Math.max(0,Math.cos(t*1.85 + s))**36
    ear.rotation.x = s*(.22 + .09*Math.sin(t*.85 + s) + flick*.33)
    ear.rotation.z = (swept && s === -1 ? .91 : .025)*(1-curiosity) + .04*Math.sin(t*1.6) + .12*flick - .16*curiosity
  }
}

export function cottontail(ctx: Coat, root: THREE.Group, resting: boolean, ground: Ground) {
  const body = new Sculpt(ctx, root, 'Cottontail')
  const coat = (p: THREE.Vector3, h: number) => {
    const flecks = .22*Math.sin(p.x*242+p.y*115)*Math.cos(p.z*217)
    const agouti = mix(ash, dark, .34*smooth(h,.35,1)+flecks)
    return mix(agouti,ivory,.77*(1-smooth(h,-.93,-.37)))
  }
  body.loft([[-.158,.092,0,.03,.033],[-.127,.109,0,.086,.076],[-.07,.119,0,.103,.089],
    [.005,.109,0,.084,.074],[.075,.122,0,.079,.069],[.104,.149,0,.061,.051],
    [.113,.175,0,.044,.046]],coat,{rings:24,steps:4,coat:.012,grain:2})
  body.oval([-.166,.105,0],[.046,.044,.041],0xefe6d4,-.49,16)
  for (const s of sides) {
    const hindY = ground(-.082,.057*s)
    const foreY = ground(.113,.036*s)
    body.loft([[-.137,.089,.047*s,.025,.026],[-.086,.091,.056*s,.082,.049],
      [-.018,.069,.052*s,.06,.043],[.011,.051,.042*s,.018,.02]],
      coat,{rings:16,steps:3,coat:.008,grain:2})
    body.oval([-.05,hindY+.017,.057*s],[.079,.022,.026],0xb3997f,-.025,12)
    body.loft([[.06,.137,.035*s,.034,.022],[.08,.087,.035*s,.02,.017],
      [.09,.03+foreY,.036*s,.013,.014],[.108,.014+foreY,.036*s,.012,.012]],
      (p,h,f,t)=>mix(ash,ivory,t*.9),{rings:12,steps:3})
    body.oval([.114,foreY+.011,.036*s],[.032,.012,.015],0xe1cbaf,-.09,12)
  }
  body.finish()
  const head = joint(root,'Rabbit head',.098,.186)
  const face = new Sculpt(ctx,head,'Cottontail muzzle')
  const wet = new Sculpt(ctx,head,'Rabbit eyes',true)
  const agouti = (p: THREE.Vector3, h: number) => {
    const cheek = Math.abs(p.z)
    const orbit = ((p.x-.021)/.027)**2 + ((p.y-.012)/.021)**2
    const highlight = .42*smooth(cheek,.032,.05)*(1-smooth(orbit,.8,1.55))
    return mix(mix(coat(p,h),straw,highlight),dark,.66*(1-smooth(orbit,.26,.71)))
  }
  face.loft([[-.066,0,0,.011,.022],[-.046,.005,0,.054,.046],[-.012,.005,0,.066,.059],
    [.022,.007,0,.061,.056],[.049,-.003,0,.044,.043],[.076,-.02,0,.025,.028],
    [.088,-.021,0,.011,.013]],agouti,{rings:30,steps:5,coat:.006,grain:2.5})
  for (const s of sides) {
    face.oval([.049,-.027,.019*s],[.034,.024,.024],0xb1977b,-.16,14)
    face.tube([[.054,-.043,.022*s,.0005],[.07,-.044,.014*s,.0014],[.086,-.032,0,.001]],0x49332b,5)
  }
  eyes(face,wet,.022,.012,.05,.011,0x947659)
  face.oval([.063,-.043,0],[.023,.012,.021],ivory,0,12)
  whiskers(face,.074,-.026,.024,.076,false)
  face.finish()
  wet.finish()
  const nose = new Sculpt(ctx,head,'Twitching nose',true)
  nose.oval([.087,-.021,0],[.007,.006,.01],0x6e4843,-.28,10)
  const noseMesh = nose.finish(true)
  const ears = sides.map(s => rabbitEar(ctx,head,s,resting))
  return (t: number,curiosity=0,turn=0) => {
    const sniff = Math.sin(t*20)*(.5+.5*Math.sin(t*2.7))
    noseMesh.position.y = .0016*sniff
    head.rotation.y = .22*Math.sin(t*.71)*(1-curiosity) + .82*turn*curiosity
    head.rotation.z = ((resting ? -.33 : .035) - .28*Math.max(0, Math.sin(t*.59))**8)*(1-curiosity) + .032*Math.sin(t*3.7) + .24*curiosity
    for (const move of ears) move(t,curiosity)
  }
}

function willow(face: Sculpt) {
  face.tube([[.226,-.069,-.27,.002],[.215,-.051,-.12,.005],[.217,-.05,0,.006],
    [.20,-.042,.108,.005],[.23,-.004,.222,.0035],[.261,.016,.285,.001]],0x735030,7)
  for (let i = 0; i < 7; i++) {
    const z = .126 + i*.021
    const x = .203 + .35*(z-.12)
    const y = -.044 + .34*(z-.105)
    const s = i%2 ? 1 : -1
    face.loft([[x,y,z,.001,.001],[x+.02*s,y+.018,z+.014,.002,.009],
      [x+.052*s,y+.038,z+.043,.0003,.0006]],i%2 ? 0x7d9137 : 0x586c2d,{rings:6,steps:2})
  }
}

export function beaver(ctx: Coat, root: THREE.Group, swimming: boolean, ground: Ground) {
  const body = new Sculpt(ctx,root,'Beaver coat and paddle')
  const seal = color(swimming ? 0x493227 : 0x674737)
  const fur = (p: THREE.Vector3, h: number) => {
    const highlight = .13 * Math.sin(p.x*87+p.z*163+Math.cos(p.y*56)*1.2)
    return mix(mix(seal,dark,.64*smooth(h,.5,1)),cinnamon,.33*(1-smooth(h,-.75,.09))+highlight)
  }
  body.loft([[-.415,.152,0,.045,.049],[-.359,.181,0,.136,.145],[-.246,.206,0,.187,.195],
    [-.105,.215,0,.204,.204],[.02,.209,0,.18,.187],[.162,.208,0,.162,.142],
    [.244,.238,0,.137,.12],[.296,.269,0,.069,.08]],fur,
    {rings:28,steps:4,coat:swimming ? .005 : .016,grain:1.5})
  // Broad, flattened tail with scaly crosshatching and a furred root.
  const tail: Paint = (p,h,f,t) => {
    const scales = Math.sin((p.x+p.z)*145)*Math.sin((p.x-p.z)*145)
    return mix(color(0x342822),seal,(t<.72 ? .18+.17*scales : .56))
  }
  const tailY = swimming ? .065 : ground(-.565,0)
  body.loft([[-.692,tailY+.022,0,.007,.016],[-.652,tailY+.025,0,.018,.064],
    [-.555,tailY+.029,0,.025,.093],[-.475,tailY+.046,0,.029,.088],
    [-.396,.099,0,.043,.064],[-.329,.148,0,.067,.088]],tail,{rings:24,steps:6,grain:2})
  if (!swimming) {
    for (const s of sides) {
      const z = s*.128
      const y = ground(-.184,z)
      const front = ground(.214,s*.095)
      body.oval([-.19,.14,z],[.153,.114,.082],0x5b3926,.22,16)
      body.oval([-.149,.023+y,z],[.093,.026,.052],0x43332a,0,12)
      body.loft([[.063,.275,z*.48,.044],[.073,.199,z*.73,.067],[.093,.128,z*.97,.047],
        [.146,.069+front,z,.031],[.205,.028+front,s*.095,.022]],
        (p,h,f,t)=>mix(seal,dark,t*t),{rings:14,steps:3,coat:.008,direction:1})
      for (let k=-2;k<=2;k++) {
        const toe = s*.095+k*.008
        body.tube([[.194,.029+front,toe,.008],[.232,.016+front,toe*1.06,.006],
          [.246-.004*Math.abs(k),.004+front,toe*1.11,.001]],0x382b26,6)
      }
    }
  }
  body.finish()
  const head = joint(root,'Beaver head',.224,.272)
  const face = new Sculpt(ctx,head,'Beaver muzzle')
  const wet = new Sculpt(ctx,head,'Beaver eyes and rhinarium',true)
  face.loft([[-.103,-.018,0,.077,.085],[-.035,.003,0,.126,.124],[.055,.011,0,.121,.132],
    [.123,-.004,0,.091,.116],[.18,-.016,0,.065,.09],[.218,-.022,0,.033,.054]],
    fur,{rings:26,steps:4,coat:.009,grain:2})
  for (const s of sides) {
    face.oval([-.012,.095,s*.092],[.027,.034,.021],0x573a2b,.2,13)
    face.oval([-.004,.098,s*.103],[.018,.023,.013],0x2e211c,.18,10)
    face.oval([.161,-.031,s*.052],[.062,.052,.049],0x735239,-.24,15)
    wet.oval([.226,.008,.024*s],[.011,.006,.009],0x130f0d,0,8)
    face.tube([[.199,-.062,.055*s,.001],[.207,-.059,.031*s,.004],[.22,-.048,0,.002]],0x281e19)
  }
  eyes(face,wet,.088,.047,.109,.014,0x805431)
  wet.oval([.207,.006,0],[.027,.023,.046],0x28201c,-.19,14)
  face.oval([.161,-.068,0],[.048,.025,.062],0xa67b53,0,12)
  whiskers(face,.196,-.032,.078,.119,true)
  if (swimming) willow(face)
  face.finish()
  wet.finish()
  return (t: number,curiosity=0,turn=0) => {
    head.rotation.y = .12*Math.sin(t*.86)*(1-curiosity) + .63*turn*curiosity
    head.rotation.z = (swimming ? .09 : -.07) + .045*Math.sin(t*1.72) + .02*Math.sin(t*4) + .26*curiosity
  }
}

export function chipmunk(ctx: Coat, root: THREE.Group, ground: Ground) {
  const body = new Sculpt(ctx,root,'Chipmunk')
  // Five dark dorsal stripes frame four pale stripes from rump to shoulder.
  const stripes: Paint = (p,h,f,t) => {
    const pattern = .5+.5*Math.cos(14.5*Math.acos(Math.max(-1,Math.min(1,h))))
    const back = mix(ivory,dark,smooth(pattern,.28,.68))
    const flank = mix(ivory,cinnamon,smooth(h,-.48,.15))
    return mix(flank,back,smooth(h,.53,.72)*smooth(t,.05,.27)*(1-smooth(t,.78,.96)))
  }
  body.loft([[-.047,.017,0,.013,.013],[-.044,.043,0,.043,.039],
    [-.023,.084,0,.041,.038],[.003,.114,0,.03,.028],[.022,.141,0,.024,.026]],
    stripes,{rings:36,steps:4,coat:.005,grain:3})
  const tail = joint(root,'Brush',-.062,.04)
  const brush = new Sculpt(ctx,tail,'Chipmunk tail')
  brush.loft([[0,0,0,.008],[-.046,.012,0,.013],[-.064,.053,0,.019],[-.059,.105,0,.021],
    [-.072,.14,0,.019],[-.103,.152,0,.011],[-.121,.142,0,.001]],
    (p,h,f,t)=>mix(mix(chestnut,straw,.73*Math.abs(f)),ivory,smooth(t,.78,1)),
    {rings:18,steps:4,coat:.012,direction:1,grain:3})
  brush.finish()
  const face = joint(root,'Chipmunk head',.023,.147)
  const mask = new Sculpt(ctx,face,'Striped cheeks')
  const wet = new Sculpt(ctx,face,'Chipmunk eyes',true)
  // Fade the stripes through the same hairs as the cheek. Vary the width at
  // the ear, eye and nose so the pale stripe breaks around the eye socket.
  const cheek = (p: THREE.Vector3, h: number) => {
    const center = .007-.19*p.x-.002*Math.cos(97*p.x)
    const d = p.y-center+.00085*Math.sin(460*p.x+230*p.z)
    const fade = smooth(p.x,-.028,-.009)*(1-smooth(p.x,.025,.049))*smooth(Math.abs(p.z),.008,.017)
    const brow = mix(cinnamon,ivory,.87*(1-smooth(h,-.9,-.4)))
    const undercoat = mix(brow,dark,.56*smooth(h,.36,1))
    const cream = 1-smooth(Math.abs(Math.abs(d)-.011),.0018,.0065)
    const black = 1-smooth(Math.abs(d),.003,.008)
    return mix(mix(undercoat,ivory,fade*.8*cream),dark,fade*black)
  }
  mask.loft([[-.033,0,0,.014],[-.013,.007,0,.033,.032],[.01,.006,0,.031,.03],
    [.035,-.003,0,.021,.021],[.057,-.009,0,.009,.01]],cheek,
    {rings:42,steps:6,coat:.0035,grain:3})
  for (const s of sides) {
    const y = ground(.001,s*.024)
    body.loft([[-.034,.065,.016*s,.014],[-.022,.043,.025*s,.023],
      [-.024,.023+y,.026*s,.015],[-.019,.009+y,.024*s,.009]],
      (p,h,f,t)=>mix(cinnamon,straw,t*.72),{rings:14,steps:4,coat:.003,direction:1})
    body.oval([-.003,y+.006,.024*s],[.025,.008,.011],straw,.01,11)
    for (const toe of [-1,0,1]) {
      body.tube([[.01,y+.007,.024*s+toe*.005,.0034],[.026,y+.004,.024*s+toe*.006,.0025],
        [.03,y+.001,.024*s+toe*.007,.0003]],0x895939,6)
    }
    body.loft([[-.005,.121,.012*s,.009],[.004,.109,.024*s,.012],[.018,.089,.024*s,.008],
      [.051,.109,.012*s,.006]],cinnamon,{rings:10,steps:3,coat:.002})
    body.oval([.053,.111,.012*s],[.009,.006,.008],straw,.4,9)
    mask.oval([-.016,.031,.02*s],[.011,.016,.007],chestnut,.12,11)
    mask.oval([-.013,.033,.023*s],[.007,.011,.005],0x4e2d20,.09,8)
  }
  eyes(mask,wet,.013,.009,.0265,.0064,0x63422f)
  wet.oval([.057,-.008,0],[.004,.003,.006],0x3e2a23,0,9)
  whiskers(mask,.044,-.009,.015,.032,false)
  body.oval([.053,.113,0],[.011,.015,.009],0x895026,.15,12)
  body.oval([.052,.122,0],[.012,.006,.011],0x4a2a16,.15,10)
  body.finish()
  mask.finish()
  wet.finish()
  return (t: number,curiosity=0,turn=0) => {
    const nibble = smooth(Math.sin(t*.97),-.3,.5)*(1-curiosity)
    face.rotation.z = -.12 - nibble*(.48 + .053*Math.sin(t*24))
    face.rotation.y = .45*Math.sin(t*1.3)*(1-nibble)*(1-curiosity) + turn*curiosity
    face.rotation.z += curiosity*.24
    tail.rotation.x = .16*Math.sin(.82*t) + .53*Math.max(0,Math.sin(t*2.1))**15 - .62*curiosity
  }
}
