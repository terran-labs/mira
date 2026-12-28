import type { Group } from 'three/webgpu'
import { point } from '../../mireFauna/models/limb'
import { color, joint, mix, smooth, type Sculpt, type Socket } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'
import type { Plumage } from './model'

const black=color(0x181726),quill=color(0x373248)
const rootX=.046,rootY=.755,rootZ=.061,elbowZ=.226,wristZ=.391

export function wing(body:Group,s:number) {
  const side=s<0?'left ':'right '
  const arm=joint(body,side+'shoulder',rootX,rootY,s*rootZ)
  const mantle=joint(arm,side+'coverts')
  const elbow=joint(arm,side+'elbow',0,0,s*(elbowZ-rootZ))
  const hand=joint(elbow,side+'wrist',0,0,s*(wristZ-elbowZ))
  const socket:Socket={at:point(.034,.755,s*.115),way:point(0,.12,s),along:.111,across:.058}

  function pose(open:number) {
    const fold=1-open
    // Fold the forearm back on the humerus and turn the primaries
    // in under the drooping scapulars. In display the wrist is highest.
    arm.rotation.set(-s*.39*open,-s*(1.49*fold+.18*open),0,'YXZ')
    elbow.rotation.set(s*.12*open,s*(2.995*fold+.38*open),0,'YXZ')
    hand.rotation.set(s*(.57*open+.022*fold),-s*(3.26*fold+.28*open),
      1.45*fold+.89*open,'YXZ')
    mantle.rotation.z=1.42*fold+.89*open
    mantle.scale.x=1-.62*fold
    hand.scale.set(1-.89*fold,1,1-.24*fold)
  }
  return {s,mantle,hand,socket,pose}
}

export function pinion(root:Group,coat:Sculpt,paint:Plumage,body:Group,w:ReturnType<typeof wing>,mobile:boolean) {
  const {s,mantle,hand,socket}=w
  const {down,blush,coral,ruff}=paint
  const axis:[number,number,number]=[-s,0,0]
  const fan=strand(root,mantle,[{bone:hand,at:point(0,0,.31*s),way:point(0,0,s),soft:.134}])
  coat.over(fan)
  // The two skins meet at a welded opening in the breast. The bow of
  // the wing carries a curved band of coral even at the far distance.
  coat.limb(socket,[
    [.027,.754,.14*s,.049,.098],[.014,.75,.201*s,.043,.117],
    [.009,.75,.292*s,.037,.125],[.012,.748,.385*s,.03,.123],
    [.023,.75,.472*s,.022,.119],[.028,.752,.541*s,.019,.098],
    [.026,.754,.618*s,.014,.075],[.012,.754,.697*s,.008,.044],
    [-.021,.752,.742*s,.002,.013],
  ],(p,h,f,t)=>{
    const tips=.5+.5*Math.cos(116*Math.abs(p.z)+12*p.x)
    return mix(mix(ruff,coral,.57+.28*h+.12*tips),blush,.42*smooth(p.x,.025,.138)+.34*(1-t))
  },{axis,rings:9,nearRings:13,steps:2,grain:3.2})

  // Broad inner secondaries. A continuous, cambered underlayer keeps
  // light from leaking through the overlaps when the wrist turns.
  coat.loft([
    [-.066,.763,.146*s,.009,.034],[-.102,.765,.199*s,.013,.096],
    [-.12,.766,.261*s,.013,.124],[-.128,.765,.335*s,.012,.135],
    [-.126,.765,.424*s,.013,.144],[-.117,.762,.51*s,.011,.139],
    [-.123,.763,.61*s,.009,.115],[-.124,.757,.696*s,.006,.067],
    [-.105,.751,.773*s,.002,.015],
  ],(p,h)=>mix(black,quill,.17+.14*h+.1*Math.cos(120*Math.abs(p.z)+14*p.x)),{axis,rings:6,steps:1,grain:3})
  for(let i=0;i<7;i++) {
    if(mobile && i%3) continue
    const u=i/6,z=.184+.255*u,x=-.232-.056*Math.sin(2.15*u)
    coat.loft([[-.105,.752,z*s,.007,.025],[-.177,.743,(z+.008)*s,.009,.036],
      [x+.017,.742,(z+.024)*s,.006,.032],[x,.741,(z+.031)*s,.001,.01]],
    (_p,h,f)=>mix(black,quill,.22+.14*h+.15*f),{rings:5,steps:1,near:'only',grain:3})
  }
  coat.over(fixed(root,hand))
  // Each primary ends in a rounded, swept point, separated at the tip.
  for(let i=0;i<9;i++) {
    const u=i/8, x=.006-.162*u
    const end=.839-.216*(u-.22)**2-.203*u*u
    const tip=x-.102-.059*Math.sin(Math.PI*u)-.018*u
    coat.loft([[x,.775,.419*s,.007,.024],[x-.036,.757,(.446+(end-.446)*.36)*s,.009,.034],
      [tip+.044,.75,(end-.062)*s,.007,.032],
      [tip+.011,.744,(end-.015)*s,.005,.021],[tip,.745,end*s,.0015,.006]],
    (_p,h,f,t)=>mix(black,quill,.14+.18*h+.16*f+.11*t),
    {axis,rings:6,steps:1,near:i%2?'only':i%4===0?false:true,grain:3.3})
  }
  coat.over(fan)
  for(let i=0;i<9;i++) {
    const reach=(.14-.064*(i/8)**2+.014*Math.sin(1.14*i))*(.95+.1*coat.random())
    const sweep=(.052+.031*(i/8))*(.94+.12*coat.random())
    if(mobile && i%3) continue
    const z=.156+i*.05
    // Rounded coverts lap the black vanes on the front of the salute.
    const y=.715+.02*(i/8)
    coat.loft([[.049,y+.036,z*s,.005,.018],[.006,y+.003,(z+sweep*.22)*s,.008,.039],
      [-reach*.48,y,(z+sweep*.56)*s,.008,.041],[-reach*.87,y+.003,(z+sweep*.88)*s,.005,.029],
      [-reach,y+.009,(z+sweep)*s,.001,.007]],
    (_p,h,f,t)=>mix(mix(coral,blush,.14*(1-t)),ruff,.19*t+.08*f),
    {rings:6,steps:1,near:i%3?'only':true,grain:3})
  }

  coat.over(fixed(root,body))
  coat.loft([
    [-.35,.683,s*.028,.004,.007],[-.284,.706,s*.061,.031,.024],
    [-.207,.731,s*.089,.062,.037],[-.129,.742,s*.106,.082,.043],
    [-.041,.747,s*.107,.097,.04],[.048,.752,s*.096,.082,.034],
    [.114,.748,s*.069,.041,.024],[.139,.751,s*.05,.013,.009],
  ],(p,h,f,t)=>{
    const streak=Math.cos(87*p.x-46*p.y)
    return mix(mix(ruff,coral,.58+.18*streak),mix(blush,down,.44+.23*h),
      smooth(h+.09*streak+.56*t,-.14,.77))
  },{rings:9,nearRings:10,steps:2,fixedUp:[0,1,0],grain:3.4})

  // Long pale plumes trail over the vermilion shoulder, with fine tips
  // turned down towards the tail. Their roots stay on the shoulder blade.
  for(let i=0;i<10;i++) {
    if(mobile && i%3) continue
    const u=i/9,x=.065-.271*u,y=.80+.038*Math.sin(Math.PI*(u+.09))
    const reach=.123+.03*u,z=.103+.04*Math.sin(Math.PI*(u+.12))
    coat.loft([[x-reach,y-.103+.004*Math.sin(i*2.2),z*(.89-.68*u**3)*s,.008,.012],
      [x-reach*.8,y-.083,z*(1-.51*u**3)*s,.027,.022],[x-reach*.39,y-.039,(z-.01)*s,.039,.019],
      [x,y-.009,(z-.045)*s,.009,.008]],
    (_p,h,f,t)=>mix(mix(blush,down,.56+.29*h),coral,(1-t)*(.23+.21*Math.cos(i*2))),
    {rings:6,steps:1,near:i%3?'only':true,grain:3.3})
  }
}
