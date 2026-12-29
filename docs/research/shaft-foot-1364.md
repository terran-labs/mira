# Shaft foot trial (#1364)

**Held.** The long Cyber Leviathan escaped from more shafts, but two approaches that previously worked left it pinned against the wall. Keep the support fix at the skylight lip separate from this branch.

| Survey | Actual shafts | Approaches | Shafts with failed exits before | Freed | Newly trapped | Shafts with failed exits after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 34 known worlds | 104 | 416 | 21 | 18 | 0 | 3 |
| 30 fresh worlds | 78 | 312 | 25 | 15 | 2 | 12 |

Each shaft had three approaches at 1.6 m/s (centre and 0.95 m either side) and one at 15 m/s. A steering retry that drove out counted as a pass. A guard correction failed. Alpine 856324 0/0 fast stopped outside on both builds and did not enter the shaft.

The known comparison reuses the unchanged runs. The shelf rule kept 86 rounded patches and restored 18 original ones, checked vertex by vertex. Badlands 45190 0/0, Obsidian 685348 0/0 and the shared route in Desert 7 were driven again. For the fresh comparison, 257 approaches entered a shaft. Successful exits rose from 222 to 243, with 23 gains and two losses. Only the three cases below were repeated after the support change.

## Three fresh starts to keep

Distances run horizontally from the stopped car on the retry to the exit recorded by a successful control drive. The driver registers an exit 8 m past the mouth. Mouth distances are estimates from the last 8 m of that trace. The tyre heights are measured above the planned floor at the wheel in the 65 second run.

| Start | Original | Final trial | What held the car |
| --- | --- | --- | --- |
| Tropic 152547 0/0 left | Out in 27.56 s | Still inside at 95 s, 72.3 m from the exit (about 67 m from the mouth) | Chassis on the floor, one tyre braced 6.30 m up the side wall |
| Desert 145828 0/0 left | Out on retry in 31.42 s | Still inside at 95 s, 43.6 m from the exit (about 36 m from the mouth) | Two tyres braced 5.85 and 5.93 m up the wall |
| Desert 145828 3/0 centre | No exit | Out on retry in 73.42 s | The first trial lifted the car through the roof. The revised support query left it in the cave and the driver recovered. |

Neither lost car was circling on free wheels. The ground guard at Desert 3/0 had queried a point at 34.56 m. The old rock field said solid, but the actual collision mesh had air from 31.84 to 40.52 m. Use the revised mesh for the support test before treating the intact hill as ground.

The grid matched at 1,227,179 points outside the patches on 34 worlds. The 86 patches still need investigation. At 1 cm either side of 198,365 moved triangle centres, 156 inward probes read solid and 154 outward probes read air. The check reported these disagreements even though the job exited successfully. At the deep lip, the support lookup added a paired median of 0.0303 ms per frame. That exceeds the 0.0015 ms limit. Keep this experiment off the release branch.

## Original traps still open

The original overhang stays at these three sites. In the slow approach test the Cyber Leviathan could not drive out on the original rock. The trial made room to escape here, but it also created two new traps elsewhere. The clearance check rejects the trial at these sites.

| World and seed | Cave / shaft | Centre X, Z (m) | Approach at 1.6 m/s | Clearance missing (m) |
| --- | --- | --- | --- | --- |
| Desert 1 | 0/0 | 713.51, 735.67 | Centre | 0.155 |
| Desert 17 | 2/0 | 184.31, -163.58 | Centre | 0.546 |
| Badlands 7 | 1/1 | 167.19, -517.72 | Centre and 0.95 m left | 0.474 |

The last column measures how far a shelf in the trial fell short of the chassis diagonal. Inspect the underside of the overhang before changing it. Repeat the slow entries and the 15 m/s approach, including the steering retry. Keep the original exits at Badlands 45190 0/0 and Obsidian 685348 0/0 as controls.
