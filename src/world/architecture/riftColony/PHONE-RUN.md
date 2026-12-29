# Rift on the frozen phone build

Use public Rift seed `102488`. Record the frozen commit, device, browser and thermal state with the phone measurements.

## Port rumble at entry

Measure the time the audio worker takes to generate the port rumble on the phone. Nexus measured **107.6 ms** on `b1234ad15`. Chrome slowed the page fourfold but did not slow the worker. The worker timing excludes startup and transfer.

## Spoke town on the canyon road

Use Mobile Medium in portrait with automatic quality off. Set `sun.dayLength` to `0` and `sun.timeOfDay` to `23.190625`. Aim both cameras at **(-588, 53.06, -736)** with an **80° vertical field of view**. Keep both the hour and lens fixed.

Use the input eye positions below in world metres. Heading is clockwise from north (negative Z). Positive pitch looks up. Each eye starts 2.15 m above the road.

| Distance | Input eye (X, Y, Z) | Heading | Pitch | Town detail | Triangles submitted | Colour draws |
| --- | --- | ---: | ---: | --- | ---: | ---: |
| 218 m | (-374.893443, 22.058275, -690.244025) | 282.118° | +8.095° | Close | 126,559 | 3 |
| 242 m | (-353.608048, 24.026990, -676.093340) | 284.337° | +6.843° | Middle | 43,052 | 2 |

The rendered eye heights were 22.096348 m and 24.065063 m respectively. Use the input heights with the cinematic camera so it applies its own correction once.

Compare the 242 m seat, then 218 m, then 242 m again. Let the view settle at each stop. Compare frame times at matched thermal state. The ridge covers slightly different ground in each view. If the close seat costs at most 1 ms more per frame, stop. If it costs more, isolate the ground contribution and report it to the lead before changing any phone preset.

The counts above are for the town alone in Nexus phone emulation on `3f9b329e5`, job `1229-002206-capture-3f9b329e5`, at 430 × 882 CSS pixels and device scale 2. The 242 m seat submitted the same count in both directions. At 405 m the canyon road submitted 43,052 triangles in two draws. At 751.1 m the port submitted 36,662 in two. Physical phone timings remain to be measured.
