interface CompanyInvitation {
  readonly inviting: boolean
  /** Who invites, as the prompt says it: "Wave to the Arctic foxes". */
  readonly friends: string
}

// Let the HUD read the local invitation without loading Glacial in the lobby.
export let activeCompany: CompanyInvitation | undefined
export function showCompany(company?: CompanyInvitation) { activeCompany = company }
