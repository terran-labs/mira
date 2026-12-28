---
name: mira-pico-factory
description: Use this playbook when proposing a lasting change to how the Mira Pico Factory organizes or runs its work.
---

# Mira Pico Factory

## 1. Factory Rule Evolution

1. **Identify a lasting lesson.** Choose a change to how the whole factory organizes or runs its work. Leave one-off issue notes and temporary debugging state out of the rules.
2. **Draft the proposal.** Name each target file and give the exact wording, pros, cons and any clarifying questions. Keep standing rules short in `AGENTS.md`. Put detailed procedures in `.claude/skills/mira-pico-factory/SKILL.md`.
3. **Ask the owner.** Publish the proposal on a Global Question Card through `update_questions` with `audience: "owner"`. Wait for explicit approval before editing any repository instructions.
4. **Commit the approved change.** Use a clean worker branch. Remove or replace any rule it supersedes in the same commit. Send the branch on the next release train to `main` so every future agent inherits the same instructions.
