# Freedom Control contributor instructions

Read the [organization contribution guide](https://github.com/ArmadaOS-Freedom/.github/blob/main/CONTRIBUTING.md). Report concrete problems in this repository’s Issues. Use [ArmadaOS Freedom Discussions](https://github.com/ArmadaOS-Freedom/armadaos-freedom/discussions) for general questions and early ideas. Link related issues in PRs using this repository’s existing format.

## Before handoff

Inspect the complete diff, new files and public material before handing work to a human. Fix issues introduced by the change, recheck the diff and rerun affected checks.

1. **Repository hygiene.** Keep the diff focused. Exclude local configuration, build output, temporary logs and unused files.
2. **Documentation hygiene.** Update the existing guide that owns the behavior. Remove stale directions and put verification evidence in the PR.
3. **Defensive programming.** Keep checks tied to real failures and preserve diagnostics. Before adding or tightening a security restriction, explain the risk, proposal and affected workflows. Get explicit maintainer approval.
4. **Change scope.** Reuse existing implementations. Keep speculative abstractions, options, dependencies and unrelated refactors out of the diff.
5. **Commit hygiene.** Credit the real authors. Preserve licenses, source notices and upstream patch trailers. Omit tool branding and AI credits from newly written content. Answer AI-use fields separately.
6. **Comments.** Explain non-obvious constraints. Remove comments that repeat the code or describe obsolete behavior.
7. **Redaction.** Remove credentials, device identifiers, personal data and private paths from public text and attachments. Retain the details needed to reproduce the issue.
8. **Directory layout.** Follow this repository’s structure and naming. Explain the need for a new top-level directory and get maintainer approval first. After moves, update references to old paths in code, builds, packaging and docs.

## Repository layout

- Keep the React and Python plugin code in `decky/armada-control/`. Preserve the plugin and Python package names used by Armada integration.
- Keep companion host services and installed configuration in `system_files/` at their target paths. Use `tests/` for host regressions and `decky/armada-control/tests/` for plugin tests. Keep upstream credit and bundled notices.

## Verification

- For power-profile changes, run `python3 tests/sm8850-power-test.py`. For plugin, touch or host-service changes, use the relevant job in [the test workflow](.github/workflows/test.yml).
- Identify the host, device and system version when reporting runtime behavior. Report source and CI results separately from behavior tested in Decky.
