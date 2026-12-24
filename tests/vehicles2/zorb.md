# Zorb mode

Press X to ride inside a force-field ball; press it again to get out. Code is in
`src/vehicles/zorb.ts`, wired through `Vehicle.ts`.

## Size and look

- Radius: the ball's scale is `ramoSpheres * 15 + camOffset` and its radius is half the scale.
  At the default size .5 a buggy (clearance 3) gets 5.25 m, a jet (5) 6.25 m and a hovercraft
  (2) 4.75 m.
- Colours: tag colour (.035, .565, 1, .278) and ram colour (0, 1, 0, .2275). The zorb ball rests
  at the ram colour's alpha .2275; its tint is the vehicle accent.
- Physics material: friction .1 and .1, bounciness .5 (`zorb.bounce` sets it live).
- Shading: a rim of 1 below facing ratio .08, falling to .14 by .78, over a grey marble with thin
  bright ridges tiled 4x4. Both are generated in the shader.

## Direction

Camera-local input directions (x, y, z) become (x, y, -z) in the three.js camera frame. Torques
are axial and become (-x, -y, z), matching `unityTorque`. Tests check three camera headings:
forward input moves away from the camera, right input to its right, back input toward it. The
horizontal spin is about up x velocity, so the ball rolls the way it travels. The torque uses
the full camera transform, so a camera pitched down also yaws the ball a little.

## Behaviour

- The collider starts growing on the first physics step after the toggle.
- The ball centre sits .35 m above the vehicle's centre of mass. On the pivot, the buggy's mass
  .2 m ahead of it swung the car about 70 degrees nose down at rest.
- Switching off shrinks the ball (ramping to 4 m/s, slower than gravity) and sets the car down
  on its wheels, instead of dropping it from the middle of a 10 m ball. Switching off while
  bouncing can still land the car on its roof; the 3 s upright rescue covers the local player.
- Liquids: the ball floats with its base .4 m under water or lava, drag 1.2 x .15 per second in
  water and lava viscosity x .15 in lava, and the vehicle inside neither heats nor sticks. The
  shared liquid pass measured immersion at the ball centre and held a ball in deep lava forever.
- Controllers: no self righting, no upright rescue, no jet
  hover hold (it thrust along the tumbling jet's up axis), and the hovercraft rides passively (its
  glide grip and drag cut the ball to a third of its speed; its 15 m hover would float it).

## Fast morph (`zorb.morph`, #226)

`zorb.morph` 0 selects the classic look. Styles 1 to 3 use `zorb.morphTime`
(default 0.60 s) and draw the morph shell with one material and three looks picked by a
uniform: 1 meridian fold, 2 lattice bloom, 3 petal unfurl. `zorb.morphGlow` and
`zorb.morphDetail` tune the shell's brightness and pattern density.

- With the beta world setting `zorb.constantOpening` enabled, the radius grows by the same
  amount each fixed step until it reaches its target. A fresh classic opening takes one
  second. The other styles take `zorb.morphTime`. Beside a cliff, the expanding sphere
  pushes the vehicle away from the rock. The lattice scan continues through contact.
- With the preview disabled, the fast opening eases out. It checks fixed terrain and
  structures before each increase and can pause under a low roof. Other vehicle hulls can
  move under contact as the ball expands (#307).
- On ground, structures or a liquid surface, the changing radius raises or lowers the car
  through its vertical velocity. When a closing ball loses support, the car gives back the
  downward speed supplied by the morph and keeps its own fall. Opening and closing entirely
  in the air leave the fall alone.

## Springy open and quick drop (`zorb.lively`, #483)

A world preview setting, off in production and on in beta, for styles 1 to 3. It is latched when
each morph begins, so a live change never reshapes a ball part way.

- Opening: the radius follows 1 - (1 - s)^k (`zorb.openEase`, default 3) over `zorb.morphTime`,
  with constant opening on or off. The carry still lifts the car with the growing sphere, but
  gives back the lent speed only down to the speed that clears its support by
  `zorb.deployBounce` (plus what the ball still has to grow), so the car leaves the ground,
  falls back and bounces on the ball's restitution. On water or lava buoyancy lifts the ball
  before the carry does, so the pop (`zorb.deployBounce` + `zorb.waterPop`) is given as the
  field locks and the ball bobs back by buoyancy. Both are a speed straight up through the
  centre of mass: every mass pops the same height and nothing is turned. Remote copies get no
  lift; they follow their owner's pose.
- Closing: the ball collapses on s squared over `zorb.collapseTime` and carries nothing. Its base
  retreats faster than anything falls, so the car is under gravity from the first step and drops
  from the middle of the ball onto its suspension or into the liquid. A shrinking sphere only
  moves away from what it touches, so nothing ends inside the ground.
- Look (client settings): the morph front follows the same ease, its light gathers to
  1 + `zorb.lockFlash` at the lock, the shield flares by half that, the drawn shell springs past
  its size by up to `zorb.lockWobble` on a damped spring, and the light and flare melt back over
  `zorb.meltTime`. Same material, same uniforms, no new pipeline. Closing, a camera inside the ball
  sees the lattice at `zorb.closeRide` of its light (#825).
- Measured headless with the defaults (`zorb-springy.test.ts`, 9 December 2026): every kind pops
  0.65 to 0.70 m on flat ground, bounces once more (about 0.18 m) and rests within about a second;
  on water the ball rises 1.77 m above its floating level, plunges 0.47 m, bobs once and rests in
  about 3 s; a close on the ground falls at -9.77 to -9.81 m/s² from its first step. Landing
  from the pop lights the shield's impact flare, as any bounce does.
- `tests/vehicles2/zorb-springy.test.ts` holds the invariants, and `zorb-opening.test.ts` runs its
  clearance checks (wall, gully, inverted slope, water, lava, every kind) with the preview off
  and on.
- The buggy's wings fold away within the morph's time. Leaving with Space, they are drawn
  unfolding from the closing shell and carry weight as soon as the ball is gone.
- `tests/vehicles2/zorb-morph.test.ts` holds the invariants: no vehicle is thrown, buried or
  dropped, the lift does not flare the shield, a fall in the air is unchanged, and the ball
  ends floating on water and lava.
- `tools/zorb-morph-shots.mjs` photographs each style frame by frame on a virtual clock and
  measures the frame cost.

## Evidence

`node tests/vehicles2/zorb-capture.mjs` against
`npx vite --port 5206 --strictPort --config tests/vehicles2/zorb-vite.config.ts` writes
`/tmp/syn3h-vehicles2/zorb/contact-sheet.png` and `results.json`: buggy at noon, night and
graphics level 0, each grown, rolling, just after an 18 m drop, and after switching off.
`KIND=jet,hovercraft,tank LABELS=noon` writes the other kinds to a subfolder.

On 14 November 2026: no page or console errors; the camera sat 11.6 m from the ball centre; the
ball rolled at 18 m/s after 2.4 s of W; drop impacts flared alpha to 1.2 to 1.7; every vehicle
ended upright on its wheels, tracks or skirt after switching off. The shield adds one draw call
(146 to 147 at night, 91 to 92 at level 0). Frame times on the shared headless host were too
noisy to attribute; no GPU timing was taken.

Night reads clearly. At noon the swirl and rim are readable but the cyan washes toward white over
bright desert, since an additive layer cannot darken; the contact caustic is subtle by day.
