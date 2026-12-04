# World entry and bot frame gaps in beta v26.12.408

A WebGPU browser frame took 1,333 ms entirely between Play and covered graphics preparation in one of ten entries. Another took 1,117 ms. The other eight stayed below a second outside preparation. In warmed worlds, bot joins and departures built zero shaders or pipelines on either backend. Some of those frames still took half a second.

## Measurements on the M2

Each cell gives the median of the ten session maxima, followed by the smallest and largest maximum, in milliseconds. For the first four rows both ends of the browser animation interval had to fall inside the stated window. The last row uses the earlier probe's convention, which assigned an interval to the phase active at its end.

| Window | WebGPU | Forced WebGL 2 |
| --- | ---: | ---: |
| Quiet world, no bots | 150 (133 to 467) | 142 (133 to 300) |
| Bot arrival | 150 (133 to 350) | 158 (133 to 500) |
| Bot departure | 133 (133 to 250) | 150 (117 to 500) |
| Play to playable, excluding any overlap with covered graphics preparation | 150 (133 to 1,333) | 167 (133 to 550) |
| Entry observation including its edges and tail, excluding preparation | 708 (233 to 3,717) | 175 (150 to 750) |

The source was the recorded 408 main commit `7c2dc5d1`. The test ran its production build in local Workers with Chrome at 960 × 600, Medium, Alpine seed 1. Each session entered a fresh private room through the shell's Play method, waited for a connected, playable world with no bots, sampled quiet play, then requested one bot and waited for its arrival and departure effects. The backend order alternated each round. The GPU initialization diagnostic allowed 60 seconds for adapter startup. The entry deadline kept its shipping setting. Other jobs shared the machine. No page errors or lost long-frame records were reported.

Time from Play to playable was 8,075 ms (6,475 to 14,104) on WebGPU and 8,268 ms (6,191 to 18,609) on WebGL. Under this load the longest frame touching warm-up reached 950 ms on WebGPU and 3,450 ms on WebGL. The earlier five pairs stayed within half a second during warm-up. This run exceeded it.

## What the entry labels establish

The old probe kept the magnitude of the 1,299.9 ms gap but dropped its timestamp. Its largest saved callback lasted 409 ms in a 1,186 ms engine interval marked `bot.depart`, `Join world`, `bot.remove` and `network.welcome`. It included a 220 ms submission and 128 ms of system updates. The submission ended before Play. Recovery of the exact browser frame from that summary is impossible.

In the repeat, four of ten WebGPU sessions had a gap of at least 1.3 seconds under the old definition. The largest in each of those four straddled Play and overlapped the join and welcome events. The 3,717 ms gap began 1,630 ms before Play. Its overlapping engine interval included 743 ms of render submission, of which 590 ms built node graphs. In another session the 1,679 ms engine interval overlapping a 1,783 ms browser gap contained an 11.5 ms game callback. The same event labels cover different work.

With both endpoints strictly after Play, the 1,333 ms case was game frame four. It followed the interval marked `Join world` and `network.welcome`, before `Covered precompile`. Its 1,325 ms engine interval contained 250 ms of system updates and 26 ms of physics. The callback took 281 ms, leaving about 1,043 ms outside it. Chrome also recorded animation and layout callbacks during this period. These clocks overlap. Adding them would count some time twice.

Three additional WebGPU entries with Chrome process tracing had outside-preparation maxima of 1,583, 217 and 133 ms. The 1,583 ms interval crossed Play. Starting 10 ms after Play, the GPU process spent 785 ms in a compositor-thread task handling a message. A 118 ms WebGPU command-buffer flush ran on the GPU main thread during the same interval. The synchronous Play method took 60 ms, including 59 ms in the room join hook. The trace identifies where the post-click wall time went in this repeat. It does not identify which draw held the compositor, or how much time the shared machine spent descheduled.

## Warmed bot work

Across 20 arrivals and 20 departures there were zero shader module creations, pipeline creations, WebGL shader compiles or program links. The largest synchronous bot work was 25.5 ms for `bot.build` on WebGPU and 19.8 ms for `bot.add` on WebGL. The largest tagged departure work took 1.7 and 6.7 ms respectively. The 350 ms WebGPU arrival interval included vehicle creation. The two 500 ms WebGL extremes had no bot event in the overlapping game frame. The arrival included 119 ms of physics and 108 ms of system updates. The departure included a 178 ms render submission. These measurements give no basis for adding a bot vehicle pool.

## Next experiment and cost

Allow one engineer 60 to 90 minutes, plus the heavy-job queue, to isolate the pre-entry draw. Start tracing before the first world submission. Alternate five pairs per backend against this main build using a diagnostic-only variant that skips the second and third covered startup draws. Keep the first draw, the visible galaxy and entry preparation in both arms. Record the GPU queue completion time, the compositor interval, Play to playable and the first revealed frame. A shorter pre-entry gap that reappears during preparation or reveal would rule out this change as a fix.

For bots, allow 30 to 45 minutes plus queue time if the owner can reproduce the freeze. In the same warmed room, interleave ten genuine arrivals with ten equally long quiet windows under the same camera and quality level. Enable the existing per-system profiler and join the render, physics and vehicle spans to each exact frame. The current medians differ by at most 17 ms and neither WebGL half-second frame contains a bot lifecycle call. A lifecycle optimization needs a repeatable cost in that path first.

The runs cover the host bot lifecycle on this Mac. Owner devices, a remote client's bot replica and a loaded rehearsal on the frozen deployment remain unverified.
