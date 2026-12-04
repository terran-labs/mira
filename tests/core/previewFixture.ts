/** A test-only world setting, off in production and on in beta. */
export const previewFixture = {
  id: 'world.testPreview', label: 'Test preview', group: 'Test', scope: 'world',
  default: 0, betaDefault: 1, min: 0, max: 5,
} as const
