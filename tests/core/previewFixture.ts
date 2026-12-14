/** A test-only world setting with unified beta and production defaults (#680). */
export const previewFixture = {
  id: 'world.testPreview', label: 'Test preview', group: 'Test', scope: 'world',
  default: 1, min: 0, max: 5,
} as const
