# Working on Autopilot

Read `plan.md` before changing code. It is the standalone implementation reference. Start with the progress record, invariants and relevant milestone. Verify actual files and scripts before relying on them.

- Follow the user’s requested scope. Otherwise pick the earliest unfinished item, not an entire future release.
- Keep changes small and test the failure path. Update the progress record and checkboxes with actual evidence. Never mark a live gate passed using mocks.
- Keep default tests offline. No paid runs, external writes, cloud provisioning or live credentials without authorization.
- Preserve isolated execution, candidate-specific review and verification, and draft-only publication. Never merge automatically.
- Always add doc string, function desctiption, file description( at top for this), and calss description everything, so that use/reviewer can understsnd easily.
- make sure tests follow the same dir structure as teh core logic
- `pi-autofix` is historical context, not a dependency. Do not change sibling projects as part of Autopilot work.
