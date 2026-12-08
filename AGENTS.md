# AGENTS.md — Tracecraft

Tracecraft is a private local workbench for reading multi-source agent trajectories and notes, performing QDA-reliable human–AI hybrid qualitative coding, authoring evaluation questions/goldens/criteria, and calibrating human–AI reviews. **<sample-project>** is the first flagship benchmark built *with* Tracecraft, not the tool itself.

## Process and Records

- **Engineering tradition:** Follow Alt Theory's process skills under `<private-workspace>\llm-theo-development\local-skills\` (`shuai-swe-plan`, `codebase-design`, `domain-modeling`, `architecture`, and explicit-only `wayfinder` / `grilling` / `prototype` / `implement`).
- **Active Wayfinder map & process records (temporary home):**
  `<research-workspace>\workstream-b-sim-user-and-eval\notes-and-status\20261208-wayfinder-tracecraft.md`
- **Public/private code boundary:** This repository is **private** (`syuan-research/tracecraft`), yet raw personal conversation exports, participant transcripts, API keys, local SQLite indexes, and scratch runtime data must still stay **out of Git** (`.gitignore`).

## Architectural Invariants (Established)

1. **Tool vs. benchmark separation:** Keep Tracecraft general across benchmarks and coding projects; do not hardcode <sample-project> taxonomies or personal dataset paths into core logic.
2. **Source-of-truth storage:** Human- and agent-readable plain files (Markdown / JSONL) are the durable source of truth (syncable across machines via OneDrive); SQLite is a local, rebuildable query/index layer and must never be synced live across machines.
3. **First-class trajectory span:** Support spans (turn ranges / episodes) embedded inside long multi-turn trajectories with full preceding context and per-message model identity, alongside plain Markdown notes.
4. **CLI-first local agent bridge:** Do not build a hosted/subscription-backed LLM backend into the app. Expose a stable-ID `tracecraft` CLI + companion Agent Skill so any local subscribed coding agent can inspect context and write AI suggestions into a reviewable staging layer.
5. **Calibration signal discipline:** Record clean confirmation deltas (AI original suggestion vs. user-confirmed state + optional note) upon explicit user approval/save; do not log noisy intermediate drag/edit events.
6. **Impeccable isolation:** The machine-level `IMPECCABLE_CONTEXT_DIR` env var may point to Alt Theory's working set (`llm-theo-development/impeccable`). When running Impeccable for Tracecraft, explicitly override `IMPECCABLE_CONTEXT_DIR` (or clear it so Impeccable reads Tracecraft's own project directory) and never modify Alt Theory's Impeccable files.
