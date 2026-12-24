# Animation: weight, feet, attention

Open this for anything that walks, swims, flies, looks or breathes. The owner's words: "I want AAA style animations: terrain footfalls, inverse kinematics, all of it" (#1065).

## How motion works here

Motion is computed, not recorded. An animal's journey is planned from the world seed, and its pose is a function of that plan and the room's clock (`src/world/creatures/plan.ts`, `pose.ts`). Every player in a room sees the same animal take the same step, a reload changes nothing, and nothing drifts. Keep it that way:

- Never add up a pose frame by frame when it can be computed from time.
- A reaction to one player (a glance, a sidestep) is an offset laid over the plan. It eases in, settles and eases out.
- Two animals never move in step. Phase, tempo and habits come from the seed.

## What is already right, and stays

| Behaviour | How | Where |
|---|---|---|
| Planted feet do not slide | Footfall number k is one fixed point in the world | `pose.ts`, `footfall` |
| A swinging foot clears the ground | It rides above the higher of the straight path and the terrain | `pose.ts`, `walkPose` |
| The knee is solved, not posed | Two bones close the gap from hip to foot; elbows fold back, stifles forward | `rig.ts`, `applyCreaturePose` |
| No leg overstretches | The body lowers until every foot is within reach | `pose.ts` |
| The body sits on the slope | Pitch and roll come from the ground under fore and hind feet, with limits | `pose.ts` |
| Starting and stopping | First feet lift before the body moves, and the stance squares up afterwards | `pose.ts` |
| Bounding | The body arcs, nose up as it leaves and down as it lands | `pose.ts`, `bound` |
| Soles tilt to the ground, toes push off | Rey only | `src/vehicles/rey/footGait.ts` |

## What the standard adds

**N6. Feet meet the slope. New in this guide, for the owner's approval.** A planted hoof, paw or sole turns to lie on the ground under it, up to about 24 degrees, the limit the body's own pitch uses. Beyond that it stands on its edge or toe, as a goat does. It leaves heel first and lands on the edge that reaches the ground first: a small roll for a hoof, a larger one for a paw, a clear push from the toe for a boot. A foothold that is blocked or too steep is refused before the foot sets off, which matters most for goats on ledges. Today animals' hooves turn with heading and lift only.

**N7. Weight you can see. New in this guide, for the owner's approval.**
- The trunk moves over the feet that carry it before the others lift: a small shift sideways at a walk, more in a heavy animal.
- The pelvis and shoulders tilt with their own pair of legs, and the spine joins them. A walking back is never a plank.
- A turn starts in the head, passes down the neck, then the chest, then the hips.
- Heavy animals start slowly, stop slowly and settle after they stop.
- Breathing moves the ribs, not the whole body. It quickens after a run and slows at rest.
- Loose parts follow late and stop late: ears, tail, beard, skirt, belly. Use a damped spring in its exact form, which behaves the same at any frame rate. Springs only dress the drawing. Feet and body stay a function of the plan and the clock.
- Size sets the tempo. Work out step time and springiness from leg length, so that a bear is not an enlarged cat.

**N8. Attention has an order. New in this guide, for the owner's approval.** Eyes first, then head, then neck, then body, each starting a little after the last. Where the head points is decided first, and the neck is solved to reach it. What it looks at comes from a score: interest and distance raise it, and it falls once the animal has had a good look, then recovers. The gaze lands on something, stays there, and moves on. A turn is shared along the neck, more at the top. Family C already settles its gaze on a view before it moves; keep that.

**N9. What each distance keeps. New in this guide, for the owner's approval.**

| | Near | Middle | Far |
|---|---|---|---|
| Planted feet, solved legs, body on the slope | yes | yes | yes |
| Spine and neck curve | yes | yes | neck as one |
| Weight shift, loose parts | yes | tail only | no |
| Head follows its gaze | yes | yes | no |
| Hoof and toe tilt | yes | no | no |
| Breathing, ears, eyelids, jaw | yes | no | no |

A lower graphics level brings these distances closer through `fauna.range`. It never makes a near animal move worse. Feet are planted at Minimal too.

**N10. Rey: an upright walker with a real spine. New in this guide, for the owner's approval.** The owner asked for "a biped that can actually walk around" (#459). The feet are already right: boots pinned while planted, legs solved, soles on the slope, the pelvis lowered so that both feet reach (`footGait.ts`, `motion.ts`). Keep them. What is missing is everything above the belt:
- **Spine.** Today it is a pelvis and one rigid torso. Give it three joints that bend toward the path and turn against the hips.
- **Neck.** Today the head hangs straight off the torso. Give it two joints. Decide where the head points first, then solve the neck to reach it, as The Last Guardian did.
- **Attention.** Today the head follows steering, stance and aim. Give it something to look at, chosen as in N8. A glance toward nearby riders exists on `feat/888-rey-blink-glance`; start from it.
- **Arms.** They swing on a formula. Give them an elbow and wrist that follow through, and hands that reach what they touch.
- **Cost.** Rey is at 8,115 triangles near, cape and tail included. Pay for new joints by moving triangles, not by adding them.
- **Tail.** Today it is a drawn curve that does not know where the ground is. The owner wants it "hanging down towards the ground most of the time while still remaining expressive". Make it a chain with weight, resting on the ground when low, swinging against the hips and catching his balance.

He is not a lizard on its hind legs. A sprawled walk with a wave through the body belongs to a four-legged lizard, if Mira ever has one.

## Gaits and changes

An animal picks a gait for a whole leg of its journey, from the distance and the pace of its group, and its stride grows with its speed so that legs do not whirl (`plan.ts`).

**N11. Changing gait in motion. New in this guide, for the owner's approval.**
- Change gait at a footfall, never in the middle of a step. A foot on the ground stays where it is through the change.
- A gait is more than faster legs: footfall order, the share of time on the ground, bob, rock and neck carriage all change.
- Blend by easing the numbers that make the pose. Never fade between two finished poses while feet are down, because feet slide.

## Character

- **Curious, never afraid.** "Animals should never show fear" (`plan.ts`). When a buggy comes close an animal looks up, thinks, steps aside or carries on eating. No bolting herd, cowering, flattened ears or tucked tail. Nothing a player drives or fires harms it.
- **Doing something.** Graze, drink, scratch, nap, watch, play, follow, lead. The owner on whale sharks: "Gentle giants" that "should appear highly intelligent" (#717).
- **In its own place.** "The whole point of mountain goats is that they scurry around way up on the mountains" (#820). If the animal is not doing the thing it is known for, it is not finished.
- No loop a player can spot: "no single repeated motion" (`docs/ART-STYLE.md` section 4). Rests differ in length, and a habit does not repeat on a beat.

## Bodies that wave

Fish, rays, sharks and jellies bend in the vertex shader. The wave starts small at the head and grows to the tail, each animal has its own tempo, and a turn leans into itself. Start from the untransformed `position`: on an `InstancedMesh`, three applies the instance matrix to `positionLocal` first, and motion written from it works on world coordinates (`docs/ART-STYLE.md` section 4).

## Plants and cloth

- Large plants bend on joints and keep their thickness (#710). Small ones lean from one gust pattern and one wake, and swing back past upright before they settle (#465). See N19 in [vegetation-and-ground.md](vegetation-and-ground.md).
- Cloth hangs from where it is fastened and lags the body. Rey's cape should look like "fine linen" (#459).

## On camera

Nothing starts on the first frame. Feet, breath, dust, wake and throttle are already going when recording begins. The full rule is in [proof-and-review.md](proof-and-review.md).
