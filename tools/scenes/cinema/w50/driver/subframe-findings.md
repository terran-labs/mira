# Sub-frame test (v26.12.1012, 3840x2160, 60 fps)

Cases: the ramp approach on desert 2 (fast-forwarded to the lip, the last 12 of 78 frames compared) and 12 frames of the aurora push-in. Each rendered at 4, 8 and 16 sub-frames.

| Case | 4 vs 16 | 8 vs 16 | ms a frame: 4 / 8 / 16 |
|---|---|---|---|
| Ramp (fast) | PSNR 33.8 dB, SSIM 0.9953 | PSNR 34.9 dB, SSIM 0.9963 | 627 / 2053 / 1967 |
| Aurora (slow) | PSNR 43.3 dB, SSIM 0.9970 | PSNR 38.2 dB, SSIM 0.9962 | 3008 / 3875 / 8533 |

The timings are noisy: the machine was shared and the load moved during the run. The aurora's 4-sub-frame score beats its 8, which points to noise from animated cloud and aurora rather than a real difference.

200% crops of the ramp (the wheel, wing and ramp edge) at 4, 8 and 16 sub-frames: /tmp/mira-535-driver/sf-crops-ramp.png. No stepping or ghost copies are visible at 4. Static edges are equally clean in all three.

Caveats:
- This test's fastest motion is a tracked buggy, not the jet's roll and dive.
- A different sub-frame count steps the physics differently, so positions shift slightly between versions. A master is therefore not frame-identical to its draft.

Proposed table:
- 16: the cold open (the roll and the dive have the fastest screen motion; not proven safe at less).
- 8: caverns, ramp pair, hovercraft, Omega, Mars.
- 4: plants (both), orbit, aurora and the close.

Projected time for the whole master set at 4:3 (3840x2880, about 1.33 times the 16:9 cost), about 130 s of picture at 60 fps (7,800 frames):
- 16 everywhere: about 5.9 hours.
- The table: about 3.8 hours.
