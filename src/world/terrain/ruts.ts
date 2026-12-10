/**
 * Where the wheel ruts run on roads and tracks (issue 531): half the vehicles' track, in world
 * metres either side of the road's centreline, for every rut the ground draws (material.ts: the
 * worn tracks' ruts, the cobbled road's ruts, the panelled road's wheel troughs) and the bare
 * ground groundcover leaves for them.
 *
 * The ruts once ran 1.3 to 1.65 m out, 2.6 to 3.3 m apart, wider than the Omega's own wheels. The
 * vehicles' half tracks (hub centre to centreline, tests/world/road-ruts.test.ts measures them
 * from their chassis): the buggy 1.10 m, the Omega 0.93 m, the Cyber 0.905 m, the Leviathan
 * 1.10 m. Their wheels run about 2.0 to 2.2 m apart, so the ruts do too.
 */
export const RUT_HALF_TRACK = 1.05
