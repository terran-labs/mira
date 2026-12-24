import { color, joint, mix, sides, smooth, type Paint } from '../../worldFauna/sculpt'
import { eyes, sculpt, span, whiskers } from './parts'
import type { DrylandBuilder, FennecPose } from './types'

export const fennecFox: DrylandBuilder<FennecPose> = (ctx, root) => {
  const dune = mix(color(0xc38a53), color(0xe6b57e), ctx.random())
  const milk = color(0xffebce), soot = color(0x392428)
  const coat: Paint = (_, top) => mix(dune, milk, smooth(-top, .05, .7))
  const body = sculpt(ctx, root, 'mantle', (s, t) => {
    s.loft([[-.157,0,0,.009],[-.122,0,0,.059,.053],[-.06,.004,0,.062,.049],
      [.01,.01,0,.051,.042],[.079,.006,0,.069,.05],[.122,.021,0,.054,.046],
      [.159,.049,0,.025]], coat, { rings:[14,7,4][t], steps:t ? 1 : 2 })
  })
  const head = sculpt(ctx, root, 'face', (s, t) => {
    s.loft([[-.053,0,0,.008],[-.031,0,0,.044,.045],[0,.004,0,.056,.056],
      [.03,0,0,.047,.05],[.052,-.009,0,.03,.033],[.073,-.017,0,.017,.022],
      [.093,-.016,0,.008,.011]], coat, { rings:[16,8,4][t], steps:t ? 1 : 2 })
    if (t === 2) return
    s.oval([.09,-.013,0],[.01,.009,.013],soot,0,t ? 5 : 9)
    if (t) return
    for (const d of sides) {
      s.oval([.026,-.017,d*.032],[.034,.018,.021],milk,-.16,8)
      s.tube([[.038,.008,d*.043,.006],[.05,-.002,d*.035,.004],
        [.065,-.012,d*.027,.001]],0x905536,6,2)
      s.oval([.035,.024,d*.033],[.015,.006,.009],milk,-.37,6)
      s.tube([[.013,-.002,d*.047,.012],[-.009,-.009,d*.057,.008],
        [-.024,-.018,d*.064,.0006]],milk,6,2)
    }
    whiskers(s,.066,-.016,.019,.044)
  })
  const nose = joint(head,'nose',.1,-.013)
  const gaze = eyes(ctx,head,.042,.009,.036,.0115)
  const ears = sides.map(d => {
    const ear = sculpt(ctx, head, d < 0 ? 'left ear' : 'right ear', (s,t) => {
      s.loft([[0,0,0,.014,.019],[-.003,.025,0,.022,.032],[-.004,.063,0,.019,.037],
        [0,.095,0,.013,.028],[.006,.12,0,.007,.014],[.009,.129,0,.002,.003]],
      (_,top,side,a) => mix(mix(dune,milk,smooth(-top,0,.55)),soot,
        smooth(a,.8,1)*(.35+.45*Math.abs(side))), { rings:[12,6,3][t], steps:t ? 1 : 2 })
      if (t === 2) return
      s.loft([[.015,.021,0,.004,.01],[.015,.046,0,.007,.024],[.013,.073,0,.006,.026],
        [.014,.097,0,.004,.018],[.014,.116,0,.001,.002]],
      (_,__,side,a) => mix(mix(color(0xa75345),color(0xe99c87),a),milk,smooth(Math.abs(side),.57,1)),
      { rings:t ? 5 : 10, steps:t ? 1 : 2 })
      if (!t) s.oval([.019,.034,-.009*d],[.007,.019,.01],milk,.13,6)
    })
    ear.position.set(-.015,.032,d*.031)
    return ear
  })

  // Three brush sections can wrap the outside of the sleeping fox.
  const tail = [0,1,2].map(i => sculpt(ctx,root,'brush '+i,(s,t) => {
    const r = [.025,.039,.033][i]
    s.loft([[.007,0,0,r*.63],[-.02,0,0,r],[-.06,-.006,0,r*1.04],
      [-.091,-.002,0,i===2 ? .015 : r],[-.102,0,0,i===2 ? .002 : r*.65]],
    (_,top,__,a) => mix(mix(dune,milk,smooth(top,.18,1)),soot,i===2 ? smooth(a,.26,.71) : 0),
    { rings:[11,6,3][t], steps:t ? 1 : 2 })
  }))

  const legs = [false,true].flatMap(front => sides.map(d => {
    const thigh = sculpt(ctx,root,'upper leg',(s,t) => {
      const r = front ? .027 : .039
      const bulge = t === 2 ? [[.02,0,0,r]] : [[.005,0,0,r],[.04,0,0,r*.89]]
      s.loft([[-.021,0,0,.009],...bulge,[.08,0,0,.014]],dune,{rings:[9,5,3][t],steps:t ? 1 : 2})
    })
    const shin = sculpt(ctx,root,'sock',(s,t) => {
      s.tube([[0,.007,0,.014],[0,-.034,0,.012],[.002,-.066,0,.009],[.011,-.076,0,.01]],
        (_,__,___,a) => mix(dune,milk,smooth(a,.1,.74)),[8,5,3][t],t ? 1 : 2)
      if (t === 2) return
      s.oval([.012,-.077,0],[.024,.012,.015],milk,0,t ? 4 : 7)
      if (!t) for (const i of [-1,0,1]) s.oval([.029,-.079,i*.008],[.01,.009,.006],milk,0,4)
    })
    return {front,d,thigh,shin}
  }))
  return {
    nose, length:.64,
    pose(p) {
      const c = p.curl, awake = 1-c, sit = p.sit*awake
      const dig = p.dig*awake, run = p.trot*awake
      const stride = Math.sin(p.stride), rise = .01*run*stride*stride
      const y = .144 + rise - .043*sit - .076*c - .019*dig
      body.position.set(-.029*c,y,0)
      body.rotation.z = .36*sit - .26*dig - .08*c
      body.scale.x = 1-.11*c
      head.position.set(.146-.03*sit-.075*c,.19+rise-.072*dig-.134*c,.083*c)
      head.rotation.set(0,-p.yaw*awake-2.72*c,p.pitch*awake-.64*dig-.06*c,'YXZ')
      gaze.scale.y = 1-.95*p.blink
      for (let i=0;i<2;i++) {
        const d = sides[i], turn = i ? p.earRight : p.earLeft
        ears[i].rotation.set(d*(.32+.32*c),-turn*awake-d*.2,.12+.65*c,'YZX')
      }
      for (const {front,d,thigh,shin} of legs) {
        const swing = d*(front ? stride : -stride)
        const hipX = (front ? .085 : -.1) - .029*c - (front ? .024*sit : 0)
        const hipY = y + (front ? .036*sit-.02*dig : -.03*sit+.023*dig)
        const step = .051*run*swing + (front ? dig*(.05+.052*swing) : .045*sit)
        const lift = Math.max(0,d*Math.cos(p.stride)*(front ? 1 : -1))
        const kneeY = .086-.052*c-(front ? .036*dig : .047*sit)+.02*lift*run
        const kneeX = hipX + (front ? -.012 : .019)+step*.52
        span(thigh,.08,hipX,hipY,d*.032,kneeX,kneeY)
        shin.position.set(kneeX,kneeY,d*.032)
        shin.rotation.z = step*4 + (front ? .19 : -.24) + (front ? .18*dig : 0)
        const footHeight = .025*lift*(run+(front ? dig : 0))
        const offset = Math.sin(shin.rotation.z)
        // Rock onto the heel as the toes lift during a digging stroke.
        const pad = offset > 0 ? .005 - .01*offset : .029
        shin.scale.y = Math.max(.22,(kneeY+pad*offset-footHeight)/(.089*Math.cos(shin.rotation.z)))
      }
      let x = -.128-.015*c, h = y-.018*sit, z = .006*c
      for (let i=0;i<3;i++) {
        const yaw = (.12+.12*stride*run)*awake + [1.55,2.95,3.36][i]*c
        const pitch = ([.46,.31,-.35][i]-.21*sit)*awake + (i===0 ? .19*c : 0)
        tail[i].position.set(x,h,z)
        tail[i].rotation.set(0,yaw,pitch,'YXZ')
        x -= .096*Math.cos(pitch)*Math.cos(yaw)
        h -= .096*Math.sin(pitch)
        z += .096*Math.cos(pitch)*Math.sin(yaw)
      }
    },
  }
}
