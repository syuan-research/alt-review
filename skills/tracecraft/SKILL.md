---
name: tracecraft
description: Read Tracecraft Sources and propose qualitative Coding in Staging. Use when asked to find evidence in a Tracecraft project, apply its Codebook, or review earlier Sources after a Code changes.
---

# Tracecraft

Use the project's Codebook to connect a consequential observation to a Quotation the reviewer can inspect. Read enough of the Source to judge the observation in context.

## Read the Source

Use `tracecraft list --project <slug>` to locate a Source and `tracecraft outline <source-id>` to locate the relevant turns. Read them with `tracecraft show <source-id> --turns <range>`. Add preceding turns, thinking, or tool results when they could change the interpretation. Use `tracecraft code list --project <slug>` for Code IDs and definitions.

For a Code change, use `tracecraft drift-context <code-id> --project <slug>`. Use the positive examples and current definition to guide reading of `candidate_rereview_sources`. Propose a missed Coding when the evidence makes a material difference to how the revised Code applies.

## Propose Coding

Read `human_coded_sources` from `tracecraft list --project <slug>`. Begin project-wide suggestions when the count reaches five. For a single-Source trial the user explicitly requests before that threshold, pass `--force` on that Source only.

Read `tracecraft stage list --project <slug> --status dismissed` before submitting a suggestion. Use the dismissal reasons to recognize evidence the reviewer considers too weak or low priority.

Choose the smallest Quotation that carries the evidence. Use the `block_id` from `show` for a text span and `block_index` for a block range. Submit the proposal through Staging so the reviewer can accept, change, or dismiss it.

```sh
tracecraft stage add --project <slug> --source <source-id> --target 'span:<block-id>:<quote>' --code <code-id> --rationale '<why this evidence fits the Code>'
```

Report the `staging_id` for each proposal you made. If the evidence did not support a proposal, tell the user what you found in the Source.
