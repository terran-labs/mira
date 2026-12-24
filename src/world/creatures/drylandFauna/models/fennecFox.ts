import { color, joint, mix, sides, smooth, type Paint } from '../../worldFauna/sculpt'
import { eyes, sculpt, span, whiskers, FINE } from './parts'
import type { DrylandBuilder, FennecPose } from './types'

// The sleeping curl. Each brush section's turn, how much fuller the brush lies, and how far its
// sections close up sideways: together they bring the brush against the flank from root to tip.
const SLEEP_YAW = [1.3, 2.75, 3.3], SLEEP_FLUFF = .2, SLEEP_TIGHT = .25

export const fennecFox: DrylandBuilder<FennecPose> = (ctx, root) => {
  const dune = mix(color(0xc38a53), color(0xe6b57e), ctx.random())
  const milk = color(0xffebce), soot = color(0x392428)
  const coat: Paint = (_, top) => mix(dune, milk, smooth(-top, .05, .7))
  const body = sculpt(ctx, root, 'mantle', (s, t) => {
    if (t === 2) {
      s.loft([[-.157,0,0,.013],[-.11,0,0,.065,.054],[.01,.01,0,.055,.046],
        [.087,.008,0,.07,.054],[.159,.049,0,.029]],coat,{grain:FINE,rings:5,steps:1})
      return
    }
    s.loft([[-.157,0,0,.009],[-.122,0,0,.059,.053],[-.06,.004,0,.062,.049],
      [.01,.01,0,.051,.042],[.079,.006,0,.069,.05],[.122,.021,0,.054,.046],
      [.159,.049,0,.025]], coat, {grain:FINE,rings:t ? 7 : 14, steps:t ? 1 : 2 })
  })
  const head = sculpt(ctx, root, 'face', (s, t) => {
    if (t === 2) {
      s.loft([[-.053,0,0,.011],[-.013,.002,0,.056],[.03,0,0,.05],
        [.071,-.017,0,.019,.023],[.098,-.013,0,.01]],
      (p,top) => mix(coat(p,top,0,0),soot,smooth(p.x,.074,.094)),{grain:FINE,rings:6,steps:1})
      return
    }
    s.loft([[-.053,0,0,.008],[-.031,0,0,.044,.045],[0,.004,0,.056,.056],
      [.03,0,0,.047,.05],[.052,-.009,0,.03,.033],[.073,-.017,0,.017,.022],
      [.093,-.016,0,.008,.011]], coat, {grain:FINE,rings:t ? 8 : 16, steps:t ? 1 : 2 })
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
      if (t === 2) {
        s.loft([[0,-.012,0,.014,.019],[-.004,.05,0,.022,.039],
          [.002,.096,0,.014,.029],[.009,.129,0,.002,.003]],
        (_,top,__,a) => mix(milk,color(0xba5c50),smooth(-top,.02,.8)*smooth(1-a,0,.22)),
        {grain:FINE,rings:4,steps:1})
        return
      }
      s.loft([[0,0,0,.014,.019],[-.003,.025,0,.022,.032],[-.004,.063,0,.019,.037],
        [0,.095,0,.013,.028],[.006,.12,0,.007,.014],[.009,.129,0,.002,.003]],
      (_,top,side,a) => mix(mix(dune,milk,smooth(-top,0,.55)),soot,
        smooth(a,.8,1)*(.35+.45*Math.abs(side))), {grain:FINE,rings:t ? 6 : 12, steps:t ? 1 : 2 })
      s.loft([[.015,.021,0,.004,.01],[.015,.046,0,.007,.024],[.013,.073,0,.006,.026],
        [.014,.097,0,.004,.018],[.014,.116,0,.001,.002]],
      (_,__,side,a) => mix(mix(color(0xa75345),color(0xe99c87),a),milk,smooth(Math.abs(side),.57,1)),
      {grain:FINE,rings:t ? 5 : 10, steps:t ? 1 : 2 })
      if (!t) s.oval([.019,.034,-.009*d],[.007,.019,.01],milk,.13,6)
    })
    ear.position.set(-.015,.032,d*.031)
    return ear
  })

  // Adjacent brush sections share a radius at the pivot. The rounded
  // returns fill the outside of the bend when the brush curls over the nose.
  const tail = [0,1,2].map(i => sculpt(ctx,root,'brush '+i,(s,t) => {
    const start = [.019,.036,.043][i], end = [.036,.043,.002][i]
    const profile = i === 2
      ? [[.024,0,0,.026],[0,0,0,start],[-.031,0,0,.041],[-.064,0,0,.032],
        [-.087,0,0,.019],[-.102,0,0,end]]
      : [[.018,0,0,start*.65],[0,0,0,start],[-.043,0,0,i ? .042 : .028],
        [-.077,0,0,end*.97],[-.096,0,0,end],[-.096-end*.73,0,0,end*.69],
        [-.096-end,0,0,.003]]
    const coarse = i === 2 ? [profile[0],profile[1],profile[3],profile[5]]
      : i === 0 ? [profile[1],profile[4],profile[5]] : [profile[1],profile[2],profile[4],profile[5]]
    s.loft(t === 2 ? coarse : profile,
      (p,top) => mix(mix(dune,milk,smooth(top,.18,1)),soot,i === 2 ? smooth(-p.x,.035,.078) : 0),
      {grain:FINE,rings:[11,7,4][t],steps:t ? 1 : 2})
  }))

  const legs = [false,true].flatMap(front => sides.map(d => {
    const thigh = sculpt(ctx,root,'upper leg',(s,t) => {
      const r = front ? .031 : .046
      const profile = [[-.046,0,0,.012],[-.018,0,0,r*.86,r*.64],[.013,0,0,r,r*.78],
        [.041,.003,0,r*.87,r*.7],[.066,.001,0,.022,.018],[.083,0,0,.016],[.095,0,0,.005]]
      s.loft(t === 2 ? [profile[0],profile[2],profile[5]] : profile,
        (_,__,___,a) => mix(dune,milk,.19*smooth(a,.5,1)),{grain:FINE,rings:[9,6,3][t],steps:t ? 1 : 2})
    })
    const shin = sculpt(ctx,root,'sock',(s,t) => {
      const shade: Paint = (_,__,___,a) => mix(dune,milk,smooth(a,.08,.7))
      if (t === 2) {
        s.loft([[0,.01,0,.017],[0,-.053,0,.011],[.002,-.078,0,.012,.016],
          [.031,-.079,0,.009,.013]],shade,{grain:FINE,rings:3,steps:1})
        return
      }
      s.loft([[0,.016,0,.014],[0,-.008,0,.017],[0,-.039,0,.013],
        [.002,-.062,0,.011],[.008,-.076,0,.011]],shade,{grain:FINE,rings:t ? 5 : 8,steps:t ? 1 : 2})
      s.oval([.012,-.076,0],[.024,.013,.017],milk,0,t ? 6 : 8)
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
      // Asleep the head lies against the shoulder, turned back along the flank, with the muzzle
      // tipped up a little so the nose rests on top of the brush instead of inside it.
      head.position.set(.146-.03*sit-.058*c,.19+rise-.072*dig-.108*c,.066*c)
      head.rotation.set(0,-p.yaw*awake-2.9*c,p.pitch*awake-.64*dig+.15*c,'YXZ')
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
        span(thigh,.08,hipX,hipY,d*.028,kneeX,kneeY)
        shin.position.set(kneeX,kneeY,d*.028)
        shin.rotation.z = step*4 + (front ? .19 : -.24) + (front ? .18*dig : 0)
        const footHeight = .025*lift*(run+(front ? dig : 0))
        const offset = Math.sin(shin.rotation.z)
        // Rock onto the heel as the toes lift during a digging stroke.
        const pad = offset > 0 ? .005 - .01*offset : .029
        shin.scale.y = Math.max(.22,(kneeY+pad*offset-footHeight)/(.089*Math.cos(shin.rotation.z)))
      }
      let x = -.128-.015*c, h = y-.018*sit, z = .006*c
      for (let i=0;i<3;i++) {
        // Awake the brush is one shallow curve: no joint bends more than a fifth of a radian
        // more than the one before it, where the last used to kink up by two thirds of one.
        const yaw = (.12+.12*stride*run)*awake + SLEEP_YAW[i]*c
        const pitch = ([.44,.24,.04][i]-.21*sit)*awake + (i===0 ? .19*c : 0)
        tail[i].position.set(x,h,z)
        tail[i].rotation.set(0,yaw,pitch,'YXZ')
        // Asleep it fluffs out and lies against the flank, so the curl has no hole in it.
        tail[i].scale.set(1,1+SLEEP_FLUFF*c,1+SLEEP_FLUFF*c)
        x -= .096*Math.cos(pitch)*Math.cos(yaw)
        h -= .096*Math.sin(pitch)
        z += .096*Math.cos(pitch)*Math.sin(yaw)*(1-SLEEP_TIGHT*c)
      }
    },
  }
}
