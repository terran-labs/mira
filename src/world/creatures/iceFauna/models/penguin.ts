import { Group, MathUtils, Vector3 } from 'three/webgpu'
import { Sculpt, joint, sides, color } from '../../worldFauna/sculpt'
import { look, signed, unit } from './face'
import type { IceBuilder, PenguinPose } from './types'

const black = 0x172536, white = 0xfff9e8, pink = 0xf29b79

const snow = color(white), night = color(black), horn = color(0xe6ac7a)

export const buildPenguin: IceBuilder<PenguinPose> = (ctx, scale = 1) => {
  const root = new Group()
  root.scale.setScalar(scale)
  const body = joint(root,'body')
  const head = joint(body,'head',.018,.219)
  const eyes = joint(head,'eyes',.055,.083)
  const jaw = joint(head,'jaw',.076,.057)
  const nose = joint(head,'nose',.168,.069)

  const suit = new Sculpt(ctx,body,'Adélie bib')
  const skin = { grain: .08, steps: 2, rings: 16 }
  suit.loft([
    [-.051,-.285,0,.019,.031],[-.027,-.251,0,.078,.086],[-.012,-.181,0,.13,.117],
    [0,-.071,0,.158,.135],[0,.029,0,.154,.136],[.003,.122,0,.136,.122],
    [.012,.19,0,.106,.1],[.018,.23,0,.089,.088],[.021,.277,0,.036,.041],
  ], p => p.x > -.014 + Math.max(0,p.y-.085)*.51 && p.y < .224 ? snow : night, skin)
  suit.finish()
  const cap = new Sculpt(ctx,head,'Velvet hood')
  cap.loft([
    [-.003,-.054,0,.025],[0,-.013,0,.092],[.013,.049,0,.104,.1],[.022,.095,0,.091,.089],
    [.022,.14,0,.058,.061],[.021,.16,0,.012],
  ], black, { ...skin, rings: 14 })
  cap.loft([[.071,.072,0,.024,.031],[.106,.073,0,.019,.025],[.15,.071,0,.011,.015],[.168,.068,0,.004]],
    p => p.x > .146 ? horn : night, { ...skin, rings: 8 })
  cap.finish()
  const bill = new Sculpt(ctx,jaw,'Lower mandible')
  bill.loft([[0,0,0,.009,.019],[.05,0,0,.008,.018],[.085,.003,0,.004,.009]],0xb86748,{...skin,rings:7})
  bill.finish()
  const glints = new Sculpt(ctx,eyes,'White eye rings',true)
  for (const s of sides) {
    glints.oval([0,0,s*.086],[.0109,.0109,.005],white,0,7)
    glints.oval([.001,0,s*.089],[.0076,.0077,.005],0x08111e,0,6)
  }
  glints.finish()
  const tail = new Sculpt(ctx,joint(body,'tail',-.058,-.222),'Stiff tail')
  tail.loft([[-.148,-.096,0,.004,.012],[-.078,-.057,0,.019,.047],[0,0,0,.031,.058]],black,{...skin,rings:8})
  tail.finish()
  const limbs = sides.map(s => {
    const wing = joint(body,s < 0 ? 'flipperL' : 'flipperR',0,.133,.109*s)
    const foot = joint(body,s < 0 ? 'footL' : 'footR',-.025,-.244,.058*s)
    const blade = new Sculpt(ctx,wing,'White edged flipper')
    blade.loft([[0,.025,0,.026,.016],[0,-.032,s*.025,.053,.018],[-.026,-.121,s*.041,.047,.012],
      [-.075,-.222,s*.046,.026,.008],[-.113,-.265,s*.04,.003]],
    (p,top) => s*p.z < .032 && top > -.78 ? snow : night, {...skin,rings:10})
    blade.finish()
    const web = new Sculpt(ctx,foot,'Webbed toes')
    web.loft([[-.033,-.022,0,.018,.023],[0,-.045,0,.029,.03],[.048,-.063,s*.009,.013,.043],
      [.116,-.065,s*.021,.008,.047],[.131,-.065,s*.023,.004,.031]],pink,{...skin,rings:8,steps:1})
    web.finish()
    return { s, wing, foot }
  })
  return { root, model: {
    length: .70, stand: .32, nose, halfExtents: new Vector3(.223,.39,.20),
    pose(p) {
      const prone = unit(p.prone), display = unit(p.display)*(1-prone)
      const gait = unit(p.gait)*(1-MathUtils.smoothstep(prone,0,.5))
      body.rotation.set(.19*gait*Math.sin(p.stride),0,-Math.PI/2*prone)
      look(head, eyes, p, .62, 1.47*prone + 1.1*display)
      jaw.rotation.z = -.32*unit(p.bill)
      for (const {s,wing,foot} of limbs) {
        const step = s * gait * Math.cos(p.stride)
        const spread = Math.max(unit(p.flipperSpread),display)
        wing.rotation.set(-s*spread*1.44, -s*signed(p.flap)*.82, -.14*step, 'YXZ')
        foot.rotation.z = -.31*step - 1.48*prone + s*.38*prone*unit(p.kick)*Math.sin(p.kickPhase)
        foot.position.y = -.244 + .047*Math.max(0,step)
      }
    },
  } }
}
