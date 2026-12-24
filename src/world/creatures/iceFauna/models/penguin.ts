import { Group, MathUtils, Vector3 } from 'three/webgpu'
import { Sculpt, joint, sides, color, mix, smooth } from '../../worldFauna/sculpt'
import { look, signed, unit } from './face'
import type { IceBuilder, PenguinPose } from './types'

const black = 0x172536, white = 0xfff9e8, pink = 0xf29b79

const snow = color(white), night = color(black), horn = color(0xe6ac7a)
/** The bib's upper edge on the throat: its height at the middle, and how far it falls by the flippers. */
const BIB_TOP = .19, BIB_FALL = .05
/** Where the eye meets the hood, as the half width of the head at the eye joint, and the hood's outward normal there. */
const EYE_SURFACE = .0806, EYE_NORMAL = [.385, .2, .9]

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
    // Match the hood at the pivot and round the hidden cap so the
    // last visible row doesn't tip sharply into the head.
    [.017,.172,0,.115,.11],[.018,.219,0,.102,.102],[.018,.264,0,.09,.09],
  ], p => {
    // Black runs down the back and round the throat. The bib ends in one curve, highest at the
    // middle of the throat and falling toward the flippers; both edges are blended over a row
    // of the mesh, so the line is smooth where a hard test on each vertex made a sawtooth.
    const front = smooth(p.x - (-.014 + Math.max(0,p.y-.085)*.51), -.02, .02)
    const under = smooth(BIB_TOP - BIB_FALL*(p.z/.11)**2 - p.y, -.014, .014)
    return mix(night, snow, front*under)
  }, { ...skin, rings: 15 })
  suit.finish()
  const cap = new Sculpt(ctx,head,'Velvet hood')
  // A matching ring count keeps the black hood flush with the throat.
  // Below the pivot the hood turns inside the bib on a spherical collar.
  cap.loft([
    [0,-.1,0,.025],[0,-.075,0,.069],[0,-.035,0,.096],[0,0,0,.102],[.006,.05,0,.097,.095],
    [.011,.095,0,.087,.085],[.015,.128,0,.07,.069],[.016,.15,0,.042,.042],[.016,.163,0,.01],
  ], black, { ...skin, rings: 15, steps: 3 })
  cap.loft([[.071,.072,0,.024,.031],[.106,.073,0,.019,.025],[.15,.071,0,.011,.015],[.168,.068,0,.004]],
    p => p.x > .146 ? horn : night, { ...skin, rings: 8 })
  cap.finish()
  const bill = new Sculpt(ctx,jaw,'Lower mandible')
  bill.loft([[0,0,0,.009,.019],[.05,0,0,.008,.018],[.085,.003,0,.004,.009]],0xb86748,{...skin,rings:7})
  bill.finish()
  const glints = new Sculpt(ctx,eyes,'White eye rings',true)
  for (const s of sides) {
    // A low dome set into the head along the head's own normal there, so the white ring lies on
    // the surface and a small dark eye rises a few millimetres from it. The disc used to stand
    // straight out sideways, a sixth of the head's width proud: from the front it showed past the
    // silhouette like an ear. The white rim still shows through a blink.
    const [nx, ny, nz] = EYE_NORMAL
    glints.loft([-.002, .002, .0045].map((d, i) =>
      [nx*d, ny*d, s*(EYE_SURFACE + nz*d), [.018, .0105, .002][i]]),
    (_, _top, _side, t) => t < .42 ? snow : night, {axis:[1,0,0],rings:12,steps:3})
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
    // Three stations: the toes' rounded end was a fourth, which the far level could not afford.
    web.loft([[-.028,-.023,0,.021,.026],[.025,-.057,s*.007,.021,.04],
      [.127,-.065,s*.022,.006,.043]],pink,{...skin,rings:8,steps:1})
    web.finish()
    return { s, wing, foot }
  })
  return { root, model: {
    length: .70, stand: .32, nose, halfExtents: new Vector3(.223,.39,.20),
    pose(p) {
      const prone = unit(p.prone), display = unit(p.display)*(1-prone)
      const gait = unit(p.gait)*(1-MathUtils.smoothstep(prone,0,.5))
      body.rotation.set(.19*gait*Math.sin(p.stride),0,-Math.PI/2*prone)
      // Tipped over about its middle a penguin's belly would hang a hand's breadth off the ice: let it down.
      body.position.y = -.161*MathUtils.smoothstep(prone,.3,1)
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
