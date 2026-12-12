# Audit reporting contract

This is the default contract for a generated project-local audit skill. Tailor its output location or existing project conventions during authoring, keeping one consistent schema and scoring scale. These numbers are workflow estimates, not an industry standard or promises of elapsed time.

## Evidence and record keeping

An accepted issue needs a real trigger, expected and actual behavior, consequence, current source locations, and either a reproduction or a complete corroborated static trace. Unresolved runtime assumptions remain investigation items. Record evidence confidence separately from uncertainty in the proposed fix estimate. No finding quota applies.

Use source paths with verified lines or symbols and the inspected baseline. Keep evidence concise and redact secret values. Use relative Markdown links between reports and computed paths back to source; never invent a location or command result.

Default layout:

~~~text
.project-audit/<utc-timestamp>-<unique-id>/
  run.md
  agents/<assignment>.md
  agents/<assignment>-update-<n>.md
  validation.md
  issues/ISS-001.md
  groups/GRP-001-short-name.md
  summary.md
~~~

Create issue/group records only for accepted findings. Save every auditor's substantive summary, including clean, partial, failed, and follow-up work. Preserve original reports. IDs are unique within a run; cross-run references include the run ID.

## Scores

Priority measures urgency and consequence:

| Numeric value | Label | Meaning |
| --- | --- | --- |
| 0 | P0 | Confirmed critical exposure, ongoing data loss, or essential system failure requiring immediate containment. |
| 1 | P1 | Major failure or corroborated serious risk on a supported path; address in the next relevant work cycle. |
| 2 | P2 | Bounded defect, demonstrated maintenance cost, or measurable inefficiency suitable for planned repair. |
| 3 | P3 | Small concrete benefit with limited urgency; taste alone does not qualify. |

Explain the affected flow, blast radius, trigger frequency when known, and workaround. A hypothetical catastrophe is an urgent investigation, not a verified P0.

Difficulty measures reasoning:
1. Mechanical correction with clear expected behavior.
2. Local logic and familiar edge cases.
3. Interacting modules or meaningful domain/state reasoning.
4. Subtle concurrency, migration, compatibility, or specialist constraints.
5. Architectural or domain ambiguity requiring substantial discovery.

Complexity measures total resolution and verification work:

| Points | Scope anchor |
| --- | --- |
| 1 | Tiny local correction with a focused existing check. |
| 2 | Isolated behavior change and small validation addition. |
| 3 | Several coordinated edits with regression coverage. |
| 5 | Cross-module correction with integration checks. |
| 8 | Cross-package/flow work, compatibility change, or substantial test setup. |
| 13 | Broad work or meaningful unknowns; identify smaller stages. |
| 21 | Too large or uncertain for one execution batch; split before implementation. |

Choose 1, 2, 3, 5, 8, 13, or 21 points and a low-high range from the same scale containing the estimate. Explain the assumptions: affected contracts, migration/setup, rollout needs, and checks. Points are not hours. Unclear remedies get discovery points and pending resolution estimates in the investigation section.

Evidence confidence describes reproduction/static confirmation and remaining assumptions. Estimate confidence (high/medium/low) describes knowledge of the implementation and verification scope.

For each group:
- Priority is the minimum numeric priority of its accepted issues.
- Difficulty starts at the highest member difficulty, increasing only for a named integration problem, capped at 5.
- Complexity estimates the combined implementation and validation once. Show overlap adjustments, then a justified scale point and range, such as 3 + 3 - 1 shared fixture = 5 points (3-8).
- Keep dependencies outside the group's estimate and link them. A total sums group points only, labeled a rough size indicator.
- Prefer independently verifiable batches around 1-8 points; justify 13 and split 21. Readiness and urgency determine order; smaller work breaks ties among similar impact.

## Report contents

### run.md

Record the objective, baseline and dirty state, included/excluded flows and paths, applicable rules, report/ignore mechanism, and status (in-progress/complete/partial). Maintain the coverage and assignment table: area, owner, inspected scope, status, report link, and gaps. Account for applicable execution/log flows, effective configuration, and documentation/AI-guidance consistency; give a reason for inapplicable systems. State whether the investigation used subagents, a mixed approach, or sequential execution.

### agents/<assignment>.md

Include owned and inspected scope; checks and results; each candidate's provisional ID, source locations, trigger-to-impact explanation, preliminary scores, confidence, minimal remedy, and acceptance check; plus negative results, hypotheses, and unexamined scope.

A challenge review records confirm/reject/duplicate/needs-evidence verdicts and the evidence behind them. Preserve the original candidate and disagreement until reconciliation.

### validation.md

Map every candidate to its canonical issue, duplicate destination, rejection reason, or investigation entry. Record meaningful commands with execution directory, exit/result, and limitations. Distinguish checks run from identified-only checks. Include report-storage verification and final working-tree comparison.

For findings about complex execution, retain the causal trace and unresolved boundary assumptions. For logging/configuration findings, record the environment/mode, setting sources and precedence, affected consumers, and correlated non-secret evidence needed to reproduce them. For guidance discrepancies, cite the exact claim and contradicting source/configuration/test, its user or agent impact, and whether intended policy is established or disputed.

### issues/ISS-###.md

Each accepted issue contains:
- ID, concrete title, status, owning group link, baseline, and contributing auditor links.
- Numeric priority, difficulty, complexity/range, evidence confidence, estimate confidence, and rationale.
- Trigger, expected/actual behavior, impact, source locations, and reproduction or static proof.
- Smallest useful remedy, affected contracts/paths and required configuration/documentation/AI-guidance updates, dependencies, and observable acceptance criteria.
- Dated status changes and resolution evidence when implementation proceeds.

Statuses: open, in-progress, blocked, resolved, dismissed. Each issue has exactly one owning group; other relationships are links.

### groups/GRP-###-short-name.md

Include the independently reviewable outcome; member issue links; aggregate scores, range, confidence, and calculation; dependencies/blockers and conflicting file ownership; likely affected paths; ordered steps; and acceptance criteria. Keep scope and compatibility constraints explicit. Record status and resolution evidence for authorized fixes.

### summary.md

Include the consequence-level conclusion, coverage and status, counts by priority, and an ordered table of group links/outcomes/scores/estimates/dependencies. Identify the first ready group and any immediate containment; keep hypotheses and discovery estimates separate. Link run.md, validation.md, all auditor reports, and groups; groups link every canonical issue.

State failed/unavailable checks and uncovered areas. An audit with no accepted issues still describes its inspected scope and limitations. For follow-ups, preserve this conclusion and write summary-update-001.md (incrementing thereafter); link the current conclusion from run.md.

## Completion checks

Verify all IDs, links, dependencies, reciprocal issue/group membership, calculations, and confirmed counts. Resolve dependency cycles by changing group boundaries. Totals exclude rejected, duplicate, and unverified candidates. Confirm the coverage record distinguishes checked, unresolved, and inapplicable deep flows, configuration paths, and guidance claims. For authorized resolutions, retain evidence that affected implementation and guidance agree with the intended contract. Verify actual report files are untracked and ignored for Git projects, and preserve older runs and existing source changes.
