import type { Group } from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'

export function sandGrazerJoints(root: Group, scale = 1) {
  root.scale.setScalar(scale)
  const chest = joint(root,'chest')
  const head = joint(chest,'head',.51,.012)
  const tail1 = joint(chest,'tail1',-.37)
  const tail2 = joint(tail1,'tail2',-.44)
  return {
    chest, head, lip:joint(head,'lip',.41,-.041), tail1, tail2, fluke:joint(tail2,'fluke',-.39),
    flipperL:joint(chest,'flipperL',.29,-.146,-.268), flipperR:joint(chest,'flipperR',.29,-.146,.268),
  }
}

export type SandGrazerJoints = ReturnType<typeof sandGrazerJoints>
export type SandGrazerSkin = ReturnType<typeof sandGrazerSkin>
const sand = color(0xedc995), milk = color(0xffebca), sienna = color(0xa25f3b), umber = color(0x52363a)

// A double scallop over the shoulder, the same pattern on a calf at half scale.
function saddle(origin: number): Paint {
  return p => {
    const x = p.x+origin
    // The saddle fades out over a band several rings wide. A narrow band with a fine scallop
    // stepped from ring to ring and read as a saw-tooth edge (desert frame 02, e2fe67d50).
    const edge = .12-.15*Math.cos(6*x)+.012*Math.cos(20*x)
    const mask = (1-smooth(Math.abs(x),.4,.76))*smooth(p.y,edge-.1,edge+.12)
    return mix(mix(sand,milk,smooth(-p.y,.04,.23)),sienna,mask)
  }
}

// The head runs into the shoulder without a neck: the ring the two parts share (chest x .51,
// head x 0) is as wide as its neighbours, and each part's hidden collar lies close under the other's skin.
export function sandGrazerSkin(ctx: Coat, j: SandGrazerJoints) {
  const skin = {rings:24,steps:3,grain:.07}
  const chest = new Sculpt(ctx,j.chest,'Dune saddle')
  chest.loft([
    [-.57,0,0,.03],[-.5,0,0,.223],[-.37,0,0,.304,.293],[-.18,0,0,.36,.34],
    [.036,0,0,.384,.369],[.25,0,0,.361,.35],[.41,0,0,.326,.328],[.51,.012,0,.303,.311],
    [.617,.022,0,.236],[.676,.027,0,.028],
  ],saddle(0),skin)
  const head = new Sculpt(ctx,j.head,'Scoop muzzle')
  head.loft([
    [-.187,0,0,.035],[-.113,0,0,.262],[0,0,0,.303,.311],[.141,.022,0,.298,.305],
    [.27,.023,0,.247,.271],[.337,-.011,0,.181,.219],[.398,-.047,0,.125,.138],[.437,-.047,0,.074,.085],
  ],saddle(.51),skin)
  const eyes = new Sculpt(ctx,j.head,'Grazer eyes',true)
  const lip = new Sculpt(ctx,j.lip,'Prehensile lip')
  lip.loft([[-.095,0,0,.064,.108],[0,.007,0,.127,.149],[.084,-.008,0,.098,.112],
    [.147,-.074,0,.076,.09],[.158,-.157,0,.059,.075],[.147,-.216,0,.067,.109],[.132,-.238,0,.033,.073]],
  (_p,top,_side,t) => mix(sand,sienna,.18*(1-top)+smooth(t,.65,1)*.56),{...skin,rings:18})
  for (const s of sides) {
    eyes.oval([.239,.063,s*.278],[.05,.046,.026],0x251c27,0,12)
    eyes.oval([.254,.08,s*.299],[.009,.01,.005],0xfffbeb,0,6)
    head.loft([[.019,.134,s*.215,.013],[.098,.143,s*.25,.04,.021],
      [.196,.133,s*.25,.033,.021],[.276,.101,s*.232,.008]],milk,{...skin,rings:10})
    lip.oval([.201,-.19,s*.045],[.011,.024,.019],umber,0,8)
    head.tube([[.286,-.093,s*.233,.003],[.351,-.118,s*.182,.007],[.411,-.129,s*.107,.005]],umber,6)
  }
  const tail1 = new Sculpt(ctx,j.tail1,'Dune haunch')
  tail1.loft([[-.571,0,0,.021],[-.503,0,0,.127,.125],[-.44,0,0,.167,.154],
    [-.239,0,0,.226,.224],[0,0,0,.304,.293],[.151,0,0,.254,.233],[.214,0,0,.031]],
  saddle(-.37),{...skin,rings:20})
  const tail2 = new Sculpt(ctx,j.tail2,'Paddle stem')
  tail2.loft([[-.47,0,0,.021],[-.39,0,0,.076,.126],[-.27,0,0,.094,.112],
    [-.139,0,0,.127,.129],[0,0,0,.167,.154],[.096,0,0,.132],[.138,0,0,.025]],
  saddle(-.81),{...skin,rings:16})
  const fluke = new Sculpt(ctx,j.fluke,'Cleft paddle')
  const margin: Paint = (_p,top,side,t) => mix(mix(milk,sand,smooth(top,-.8,.1)),sienna,
    .68*smooth(Math.abs(side),.78,1)+.46*smooth(t,.63,1))
  for (const s of sides) {
    fluke.loft([[0,0,-.029*s,.06,.139],[-.068,0,.053*s,.061,.22],[-.122,0,.162*s,.047,.232],
      [-.159,.005,.269*s,.035,.181],[-.196,.01,.339*s,.024,.108],[-.218,.022,.376*s,.004,.035]],
    margin,{...skin,rings:16,axis:[-s,0,0]})
  }
  function paddle(pivot: Group, s: number) {
    const fin = new Sculpt(ctx,pivot,'Lobed fore paddle')
    fin.loft([[.029,.031,-.083*s,.049,.071],[0,0,0,.066,.115],[-.04,-.065,.094*s,.049,.133],
      [-.124,-.124,.189*s,.043,.142],[-.195,-.142,.254*s,.028,.104],[-.266,-.132,.29*s,.006,.032]],
    margin,{...skin,rings:14,axis:[-s,0,0]})
    return fin.finish()
  }
  return { chest:chest.finish(),head:head.finish(),lip:lip.finish(),tail1:tail1.finish(),tail2:tail2.finish(),
    fluke:fluke.finish(),flipperL:paddle(j.flipperL,-1),flipperR:paddle(j.flipperR,1),eyes:eyes.finish() }
}
