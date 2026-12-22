# 05 · External tools: what they really do

Read this before calling Tirion, Omega, SonarQube or GitHub. Do not rely on memory: several of these behaviours are surprising.

| Mark | Meaning |
|---|---|
| **TESTED** | Run on 22 December 2026 against the real package |
| **DOCS** | Read in the vendor's documentation, linked |
| **UNVERIFIED** | Not confirmed. A named task checks it before anything depends on it |

Tirion was **never installed or run** while these docs were written. Everything about it is DOCS at best.

## UNVERIFIED list

| # | Question | Checked in | If the answer is no |
|---|---|---|---|
| U1 | Which field of Tirion's `result-json` holds the cost, and which the request count? | M2.1 | Cost unknown means charge the full cap. Correct, but wasteful |
| U2 | Does `--access workspace` with `--prompt-permission-mode allow-and-record` finish without a person? | M2.1 | Try `--access auto`, then add precise `--allow-tool` rules |
| U3 | Does `--shell-sandbox required` start on your laptop? | M2.1 | On Linux install bubblewrap. Otherwise use a VM. Do not drop to `off` |
| U4 | Does the hook fire for every kind of edit, moves and deletes included? | M2.4 | The diff check still catches it. Record the gap |
| U5 | In PR analysis from CI, is `commit.sha` the PR head or GitHub's merge commit? | M4.1 | Set `sonar.scm.revision` to the head SHA |
| U6 | Shape of SonarQube's endpoints for PR issues, gate conditions and rule text | M4.1 | Use the scanner's log output as the finding |
| U7 | GitHub can rerun a finished workflow by API (DOCS). Does the rerun make SonarQube analyse the same SHA again? | M4.1 | Treat as `unavailable`, needs a person |
| U8 | Does `runModelGradedEval` fit our cases, given its row type is about "weak tasks"? | M6.5 | Use our own scorer, and pass its results through Omega's custom `scorer` |

## Tirion

Reference: [headless](https://www.tirioncode.com/reference/automate/headless/) · [exit codes](https://www.tirioncode.com/reference/cli/exit-codes/) · [access levels](https://www.tirioncode.com/reference/permissions/access-levels/) · [cost](https://www.tirioncode.com/reference/models/cost-and-usage/) · [hooks](https://www.tirioncode.com/reference/extending/hooks/) · [sandbox](https://www.tirioncode.com/reference/sandbox/confinement-model/)

### The command

Starting point. M2.1 confirms or corrects it, and records the final form here.

```text
tirion --prompt -                       prompt on stdin
  --cd <worktree>
  --mode build
  --access workspace
  --prompt-permission-mode allow-and-record
  --session-id gp-<attemptId>           add --resume-existing after a crash
  --hooks-config <runDir>/hooks.json    trusted for this run only
  --format result-json --result-file <runDir>/result.json
  --timeout 1500 --max-model-requests 80
  --shell-sandbox required --allow-network=deny
  --no-subagents --no-memory-auto-save
```

### Behaviour that matters

| Fact | Consequence | Mark |
|---|---|---|
| A `--prompt` run is its own process, not part of the background service | It can outlive the crew. Boot must kill it | DOCS |
| The cap is `TIRION_SESSION_COST_CAP_USD`. A resumed session keeps its earlier spend and cap | Resume needs its own reservation | DOCS |
| Under a cap, a hosted model with no known price is refused before sending | `gp doctor` must check the chosen model | DOCS |
| Exit codes: 0, 1, 2, 3, 75 connection lost (safe to retry), 130, 143 timeout | 75 is an infrastructure failure, not an attempt | DOCS |
| `result-json` has `final_text`, `outcome`, `session_id`, `usage.session`, `usage.session_incomplete`, `exit_code`, `exit_classification` | The exit code is recorded, never trusted | DOCS |
| `--shell-sandbox` defaults to `best-effort`, which may run commands unconfined | Always `required` | DOCS |
| Under the sandbox, reads are mostly open and some cache folders stay writable | Keep `state/` and `sealed/` away from its worktree and out of its prompt | DOCS |
| Telemetry is on by default. Session traces stay off until approved | Set both off in the crew's `TIRION_HOME` | DOCS |
| `AGENTS.md` in the workspace is loaded automatically | The target repo's own file is part of Tirion's input. Record its hash | DOCS |

### Hooks

- A `PreToolUse` hook gets JSON on stdin. **Exit 2 blocks**, with the reason on stderr. Exit 0 allows.
- **Any other failure lets the edit through,** unless the hook sets `"onFailure": "block"`. A crash or timeout in our hook would open the gate.
- Matcher `Edit|Write` receives `tool_input.file_path` as an absolute path. A delete arrives as `Edit` with `operation: "delete"`. A move arrives as `Edit` with `move_from`, then `Write` with `move_to`.
- Hooks run **outside** the sandbox. Shell commands arrive as `Bash`, not as edits, so a shell command can change a file without this hook. That is why the diff check exists.
- A malformed hooks file stops the launch with exit 2.

<!-- example-hooks -->
```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [
          {
            "id": "gp-scope",
            "command": "node",
            "args": ["/abs/path/packages/connectors/src/tirion/scope-hook.ts", "/abs/path/runs/n_x/attempts/a_x/scope.json"],
            "onFailure": "block"
          }
        ]
      }
    ]
  }
}
```

### Its environment

Built from an allow-list, never by deleting names from the parent's environment.

| Set | Value |
|---|---|
| `PATH`, `LANG`, `TMPDIR` | From the parent |
| `HOME` | An empty folder in the run directory, so it cannot find `~/.ssh`, `~/.git-credentials` or `gh` logins |
| `TIRION_HOME` | The crew's own Tirion home |
| The model key | The one variable Tirion needs |
| `TIRION_SESSION_COST_CAP_USD` | The attempt cap |
| `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_TERMINAL_PROMPT=0` | No saved git logins |

`GP_GITHUB_TOKEN`, `SONAR_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN` and `SSH_AUTH_SOCK` must be absent. A test checks this from inside the child process.

## Omega 1.9.0

Source: [github.com/future-agi/omega](https://github.com/future-agi/omega) · [durability](https://github.com/future-agi/omega/blob/main/docs/public-docs/concepts/durability.md) · [idempotent side effects](https://github.com/future-agi/omega/blob/main/docs/public-docs/how-to/workflows/make-side-effects-idempotent.md)

Import from `@future-agi/omega-core`, never `@omega/...`.

### Work queue

| Fact | Mark |
|---|---|
| Enqueueing the key of a queued, leased **or done** job returns it with `deduped: true`. Dead and failed jobs release the key | TESTED |
| **An expired lease counts as an attempt.** With the default maximum of 3, a job whose worker kept crashing was dead after the fourth crash | TESTED |
| Renewing every 15 s kept a 60 s lease alive past 60 s | TESTED |
| `defer` returns a job without using an attempt | DOCS (type definitions) |
| Methods are synchronous: `enqueue`, `lease`, `renewLease`, `complete`, `fail`, `defer`, `expireLeases` | TESTED |

### Durable tasks

| Fact | Mark |
|---|---|
| A failed epoch cannot run again under the same ID: "cannot replace failed with started" | TESTED |
| **A new epoch runs steps again that had already succeeded.** Step `a` ran twice over two epochs | TESTED |
| After SIGKILL inside a step, running again at once returns `failed`, "claimed by another driver" | TESTED |
| `planOmegaDurableTaskRecovery` with `staleAfterMs: 0` then returned `needs_review` and `unsafeStartedStepIds: ["push"]`. Running with those IDs as `takeOverStepIds` succeeded | TESTED |
| A `compute` step runs again on replay and must return the same value. Anything variable belongs in an `activity` step | DOCS |

### Subagents

| Fact | Mark |
|---|---|
| **SIGKILL on the process holding `SubagentSupervisor` leaves the child running** | TESTED |
| `createShellSubagentProfile` times out after 120 s by default. Set `timeoutMs` | DOCS (type definitions) |

### Agents and money

| Fact | Mark |
|---|---|
| Two `runAgent` calls share nothing: each saw only its own system and user message, and no tools with `tools: []` | TESTED |
| `providerFromModel` works only for `vendor:model` names, and **the provider's `id` must equal the agent's `model`** | TESTED |
| `createSpendBudgetLedger` needs `mode: "block"`. Its price table is keyed by provider `id`, with `inputPerMillionUsd` and `outputPerMillionUsd` | TESTED |
| A new ledger starts at 0. `initialSpend` restores a total | TESTED |
| It counts only Omega's own model calls. **Tirion's spending is invisible to it** | DOCS |
| A call that does not fit is refused before any HTTP request | TESTED |
| A call that fails midway is charged at its worst-case estimate | TESTED |
| `AnthropicMessagesProvider` retries by itself: one failing call made 4 HTTP requests | TESTED |
| The ledger refuses providers without `honorsMaxOutputTokens: true` and `hardBudget.estimateInputTokens`. The built-in Anthropic provider has both. **A fake provider must declare them too** | TESTED |

## SonarQube Cloud

Docs: [branch analysis](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/branch-analysis/) · [plans](https://docs.sonarsource.com/sonarqube-cloud/administering-sonarcloud/managing-subscription/subscription-plans/) · [automatic analysis](https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/automatic-analysis) · [scan action](https://github.com/SonarSource/sonarqube-scan-action)

| Fact | Mark |
|---|---|
| Free plan: only `main` and pull requests **into** `main` are analysed | DOCS |
| The open-source plan adds branch analysis | DOCS |
| Automatic analysis has no coverage and may skip commits. It cannot be on together with CI analysis | DOCS |
| `sonar.scm.revision` overrides the commit shown in results | DOCS |
| `GET /api/project_pull_requests/list?project=KEY` returns, per PR, `key`, `status.qualityGateStatus`, `analysisDate`, `commit.sha` | TESTED (read a public project) |
| `GET /api/project_analyses/search?project=KEY&ps=1` returns `revision` for the main branch | TESTED (same) |
| `SONAR_TOKEN` is not given to workflows started from forks | DOCS |
| Tirion's built-in SonarQube checks (Vortex) need a separate paid subscription | DOCS |

### CI analysis

The important lines. The full workflow is written in M0.6.

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
    ref: ${{ github.event.pull_request.head.sha || github.sha }}
- run: pnpm test:coverage            # writes coverage/lcov.info
- uses: SonarSource/sonarqube-scan-action@v7
  env:
    SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}
  with:
    args: >
      -Dsonar.scm.revision=${{ github.event.pull_request.head.sha || github.sha }}
```

Check the action's current major version when you write the file. Its docs showed `v7`, its README mentioned `v8.3.0`.

### The gate rule

`passed` needs all three: `commit.sha` equals the candidate's head, `qualityGateStatus` is `OK`, and `analysisDate` is present. No analysis yet, or another commit, is `pending`. After `timeoutS`, `pending` becomes `unavailable`.

**Do not push an empty commit to wake SonarQube.** The spec's Appendix C suggests it, but it changes the commit, and the locked verdict belongs to the old one. Ask GitHub to rerun the workflow once instead.

## GitHub

| Fact | Mark |
|---|---|
| Find a PR: `GET /repos/{o}/{r}/pulls?head={o}:{branch}&state=all` | DOCS |
| Create a draft: `POST /repos/{o}/{r}/pulls` with `draft: true` | DOCS |
| Creating a PR can fail with HTTP 422. That a *duplicate* head and base gives 422 is common knowledge, not stated in the description | UNVERIFIED, checked in M4.3 |
| Rerun a workflow: `POST /repos/{o}/{r}/actions/runs/{run_id}/rerun`. Find runs with `GET .../actions/runs?head_sha=` | DOCS |
| Draft PRs work in public repos on the free plan. Private repos need a paid plan | DOCS |

Read from [GitHub's published API description](https://github.com/github/rest-api-description). Use a fine-grained token limited to the target repo, with read and write on Contents, Pull requests and Actions. After a 403 or 429, obey `retry-after`.

Because GitHub refuses the duplicate itself, forgetting to look first does not create a second PR. It leaves a candidate **stuck** on a 422. The M9 ablation should show exactly that.
