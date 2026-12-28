# Factory rule evolution

Never leave a lasting factory rule or operational improvement solely in agent memory.

1. **Identify the lesson.** Choose a change that applies across the factory. Leave one-off issue notes and temporary debugging state out of standing instructions.
2. **Draft the edit.** Name each file, quote the exact proposed wording and list pros, cons and any clarifying questions. Keep universal rules and routing in `AGENTS.md`. Put procedures in the relevant [Pico guide](SKILL.md) or its references.
3. **Ask the owner.** Publish the proposal on a Global Question Card via `update_questions` with `audience: "owner"`. Wait for explicit approval before editing repository instructions.
4. **Commit the approved change.** Use a clean worker branch. Replace or remove superseded rules in the same commit. Verify the affected guides and send the branch through the next release train to `main` so future agents inherit the same instructions.
