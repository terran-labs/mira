# Drifting and moored ice slabs (#1019)

Ice slabs drift by room clock while paused. Vehicles resting on one resume at the same slab-local spot, heading and speed after a pause, hidden tab, room join or reload. Apply this once in one step. Never use a rescue or move a vehicle in water, on shore or in air. If the slab is gone, stay put, except to lift above newly risen ground on reload. See `tests/vehicles2/no-reset.test.ts`.

One moored slab per basin (`sea.floes.moored`, `moorSteps`) neither drifts nor turns. A tongue of shelf ice lets every vehicle drive on.

- `tongueRide` joins firm ice to the slab rim. `passToSlab` transfers its load. Read `leadOf` before `state`. Only the slab sends its six numbers.
- Face the nearest rim squarely. Lean only along the tongue (`wayX` in `tilt.ts`). Sideways lean makes a step. Keep the drawn mouth, bent collision face and shared outline together (`MOUTH`).
- In play, `mount.ts` replans across frames. Keep old slabs until ready. Dependent plans wait for `floesUnderWay` to clear.
- Keep open water animals clear of held ice (`FloePlan.held`, `smallLife/nursery.ts`). Preserve the last beluga home (`sharedFloesSteps`).
- Plan ice animals after slabs. Check `onTongueWay` for seal rests, penguin routes, walrus banks and any new resting animal.
