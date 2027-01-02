/** Default finishes shared by the packed sculpt, moving cloth and distant silhouette. */
export const DUNE = {
  ceramic: 0xeee3d0, enamel: 0xf6e5ce, sand: 0xc6b398, shell: 0xd8c5ac,
  metal: 0xceba9e, champagne: 0xc29e74, linen: 0xedd1a5,
} as const

/** Last stitches and both clasps sit just inside the rear collar lip. */
export const COLLAR = { y: .456, z: .005, radiusX: .118, radiusZ: .111, halfArc: 1.26 } as const
