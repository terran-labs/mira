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
  const eyes = joint(head,'eyes',.045,.081)
  const jaw = joint(head,'jaw',.076,.057)
  const nose = joint(head,'nose',.168,.069)

  const suit = new Sculpt(ctx,body,'Adélie bib')
  const skin = { grain: .08, steps: 2, rings: 12 }
  suit.loft([
    [-.051,-.285,0,.019,.031],[-.027,-.251,0,.078,.086],[-.012,-.181,0,.13,.117],
    [0,-.071,0,.158,.135],[0,.029,0,.154,.136],[.015,.126,0,.136,.122],
    [.018,.219,0,.106,.102],[.018,.258,0,.09,.09],[.018,.302,0,.045,.046],
  ], p => p.x > -.014 + Math.max(0,p.y-.085)*.51 && p.y < .186-.044*(p.z/.11)**2 ? snow : night, skin)
  suit.finish()
  const cap = new Sculpt(ctx,head,'Velvet hood')
  // The hood's lower rings follow the body's own taper through the neck (#1019: the owner's sheet
  // showed a hard line where they met), so the two surfaces cross at a shallow angle; more rings and
  // steps round the crown's outline at the near level.
  cap.loft([
    [0,-.082,0,.112,.108],[0,-.042,0,.117,.111],[.002,0,0,.104,.1],[.006,.05,0,.097,.095],
    [.011,.095,0,.087,.085],[.015,.128,0,.07,.069],[.016,.15,0,.042,.042],[.016,.163,0,.01],
  ], black, { ...skin, rings: 16, steps: 3 })
  cap.loft([[.071,.072,0,.024,.031],[.106,.073,0,.019,.025],[.15,.071,0,.011,.015],[.168,.068,0,.004]],
    p => p.x > .146 ? horn : night, { ...skin, rings: 8 })
  cap.finish()
  const bill = new Sculpt(ctx,jaw,'Lower mandible')
  bill.loft([[0,0,0,.009,.019],[.05,0,0,.008,.018],[.085,.003,0,.004,.009]],0xb86748,{...skin,rings:7})
  bill.finish()
  const glints = new Sculpt(ctx,eyes,'White eye rings',true)
  for (const s of sides) {
    // A single domed disc keeps the white rim visible through a blink.
    glints.loft([[0,0,s*.071,.011],[0,0,s*.092,.017],
      [0,0,s*.094,.0105],[0,0,s*.097,.002]],
    (_, _top, _side, t) => t < .6 ? snow : night, {axis:[1,0,0],rings:12,steps:3})
  }
  glints.finish()
  const tail = new Sculpt(ctx,joint(body,'tail',-.058,-.222),'Stiff tail')
  tail.loft([[-.148,-.096,0,.004,.012],[-.078,-.057,0,.019,.047],[0,0,0,.031,.058]],black,{...skin,rings:8})
  tail.finish()
  const limbs = sides.map(s => {
    const wing = joint(body,s < 0 ? 'flipperL' : 'flipperR',0,.133,.109*s)
    const foot = joint(body,s < 0 ? 'footL' : 'footR',-.025,-.244,.058*s)
    const blade = new Sculpt(ctx,wing,'White edged flipper')
    blade.loft([[0,.027,0,.031,.017],[0,-.028,s*.025,.054,.021],
      [-.018,-.088,s*.042,.066,.019],[-.044,-.155,s*.048,.062,.016],
      [-.072,-.215,s*.049,.047,.012],[-.09,-.246,s*.048,.029,.01],
      [-.098,-.258,s*.046,.008,.005]],
    (_,top) => top < -.76 ? snow : night, {...skin,rings:10})
    blade.finish()
    const web = new Sculpt(ctx,foot,'Webbed toes')
    web.loft([[-.028,-.023,0,.021,.026],[.025,-.057,s*.007,.021,.04],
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
        // Once the body tips forward, its X axis points down. Roll the
        // paddle flat first, then sweep it out without lifting the tip.
        const stroke = signed(p.flap)
        const sweep = (1-prone)*spread*1.44 + prone*(.07+.47*spread)
        const roll = (1-prone)*(-stroke*.82) + prone*(1.25-.34*stroke)
        wing.rotation.set(-s*sweep, s*roll, -.14*step, 'XYZ')
        foot.rotation.z = -.31*step - 1.48*prone + s*.38*prone*unit(p.kick)*Math.sin(p.kickPhase)
        foot.position.y = -.244 + .047*Math.max(0,step)
      }
    },
  } }
}
