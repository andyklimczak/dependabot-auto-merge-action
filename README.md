# Dependabot Auto Merge Action

A focused GitHub Action that approves verified Dependabot PRs and enables GitHub's auto-merge **only behind required CI checks**. Choose how far updates may go: patches only, patches and minors, or even majors.

- No application code checkout, package installation, or PR script execution.
- No runtime npm dependencies and no generated bundle to maintain.
- Verified Dependabot metadata/signatures via the pinned official `dependabot/fetch-metadata` action.
- Live PR identity and head SHA checks; merge mutations include `expectedHeadOid`.
- Classic branch protection and active rulesets with required status checks are supported.
- Cumulative update limits, configurable merge method, optional approval, and dry-run mode.

## Usage

Add `.github/workflows/dependabot-automerge.yml` to the consuming repository:

```yaml
name: Dependabot auto-merge

on:
  pull_request_target:
    types: [opened, reopened, synchronize, ready_for_review]

permissions:
  contents: read
  pull-requests: read

concurrency:
  group: dependabot-automerge-${{ github.event.pull_request.number }}
  cancel-in-progress: false

jobs:
  auto-merge:
    if: >-
      github.event.pull_request.user.login == 'dependabot[bot]' &&
      github.event.pull_request.head.repo.full_name == github.repository &&
      !github.event.pull_request.draft
    runs-on: ubuntu-latest
    steps:
      - uses: andyklimczak/dependabot-auto-merge-action@v1
        with:
          token: ${{ secrets.DEPENDABOT_AUTOMERGE_PAT }}
          max-update-type: minor
          merge-method: squash
```

**Pin the action to a full commit SHA for stronger supply-chain protection**, with a release comment so Dependabot can update the pin. `v1` tracks reviewed compatible releases; do not use `main` in production callers.

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `token` | Required | PAT or GitHub App installation token with repository access. |
| `max-update-type` | `minor` | `none`, `patch`, `minor`, or `major`; see below. |
| `merge-method` | `squash` | `squash`, `merge`, or `rebase`. Must be enabled in repository settings. |
| `approve` | `true` | Whether to submit an approval on the checked commit. Set `false` if another reviewer handles approvals. |
| `dry-run` | `false` | Inspect the live PR and required checks, but never approve, enable, disable, or merge anything. |

Update levels are **cumulative**:

| `max-update-type` | Patch PR | Minor PR | Major PR |
|---|---|---|---|
| `none` | Manual | Manual | Manual |
| `patch` | Auto | Manual | Manual |
| `minor` | Auto | Auto | Manual |
| `major` | Auto | Auto | Auto |

For grouped PRs, the **highest** update level in the group determines eligibility. Security PRs follow the same policy; they do not bypass CI or the configured update level. Unclassified updates always remain manual.

For a processed PR outside the selected policy, an existing auto-merge request is disabled. This also makes `none` useful as an off switch. Changing configuration does not retroactively process every open PR: re-run the relevant workflow or trigger a new supported PR event. Disabling the workflow entirely does **not** cancel GitHub auto-merge requests that were already enabled. Existing reviews are not deleted.

### Examples

Patches only:

```yaml
with:
  token: ${{ secrets.DEPENDABOT_AUTOMERGE_PAT }}
  max-update-type: patch
```

Include major updates, after required CI passes:

```yaml
with:
  token: ${{ secrets.DEPENDABOT_AUTOMERGE_PAT }}
  max-update-type: major
  merge-method: rebase
```

Test a policy without making changes:

```yaml
with:
  token: ${{ secrets.DEPENDABOT_AUTOMERGE_PAT }}
  max-update-type: major
  dry-run: 'true'
```

## Required per-repository setup

The action intentionally does **not** change repository settings or provide an unsafe "skip CI" mode.

1. Keep `.github/dependabot.yml` in each repository to configure ecosystems, schedules, grouping, and exclusions.
2. Enable **Settings → General → Pull Requests → Allow auto-merge** and the chosen merge method.
3. Configure branch protection or an active ruleset on the default branch with **at least one required CI check**. Require the branch to be up to date if you want validation against the latest base. The action refuses approval/enablement when no required status checks exist. Make sure the required check really exercises your application's tests; review approval alone is not a substitute.
4. Keep CI separate from the privileged workflow. Dependency PRs should run tests on the unprivileged `pull_request` event.
5. Add the automation token as a secret and pass it explicitly. Keep permissions least-privileged.

### Token permissions

A fine-grained PAT restricted to the consuming repository needs **Contents: read/write**, **Pull requests: read/write**, and **Workflows: read/write** if it will merge GitHub Actions updates. A classic PAT instead needs `repo` and `workflow`. GitHub App installation tokens with equivalent permissions can also be passed in. The token's identity must be permitted to review/merge the PR and must not be the PR author.

Use a PAT or GitHub App token rather than `GITHUB_TOKEN` when merges must trigger subsequent CI/deployment workflows. GitHub can suppress events produced by `GITHUB_TOKEN`. The automatic token's workflow read permissions alone are not used to authorize approvals or merges.

For Dependabot-triggered runs, store the token under the same secret name in **Actions** and **Dependabot** secrets. Never commit it, put it in a workflow input as plaintext, or print it:

```bash
gh secret set DEPENDABOT_AUTOMERGE_PAT --repo OWNER/REPO
gh secret set DEPENDABOT_AUTOMERGE_PAT --app dependabot --repo OWNER/REPO
```

Organization-level secrets can be shared with selected repositories when your GitHub plan permits it. The shared action's repository does not need the consuming repositories' secrets: it runs inside each caller's workflow.

## Security and behavior

- Supports only `pull_request_target` on open, non-draft Dependabot PRs originating in the **same repository** and targeting the **default branch**. Other events/identities are skipped without API mutations.
- The caller workflow must be trusted. **Never add a checkout of the PR branch or run PR code in this privileged job.** Downloading this pinned action is sufficient; no caller checkout is needed.
- Metadata verification is not disabled. Only recognized semver levels are eligible.
- Re-reads PR state from GitHub before acting and skips stale events. Reviews identify the specific commit and enablement uses an atomic expected-head guard.
- GitHub enforces CI, reviews, and other branch rules. The action never requests an admin bypass, merges directly, or installs rules.
- For already-enabled auto-merge using the requested method, reruns are idempotent. A changed method disables the previous request before enabling the new one.
- `major` means you explicitly accept automated breaking-version changes **when your required checks pass**. Good CI reduces risk; it does not prove that a major update is safe.
- An empty token or invalid input fails with an actionable error. API failures do not print tokens or response bodies. Requests have timeouts and refuse redirects.

## Outputs

| Output | Values |
|---|---|
| `outcome` | `enabled`, `disabled`, `unchanged`, `dry-run`, or `skipped`. |
| `update-type` | `patch`, `minor`, `major`, or `unknown`; empty when skipped at preflight. |
| `reason` | Human-readable explanation, also written to the workflow summary. |

## Development and releases

Node.js 22+ and Bash are required on the runner. GitHub-hosted Ubuntu runners are recommended. The official metadata verification step uses its own Node 24 action runtime.

```bash
npm run check
```

Tests cover the complete update-policy matrix, invalid inputs, event/live identity guards, stale commits, required CI protection/rulesets, dry runs, idempotency, and API error handling. CI runs on Node 22, 24, and 26 and exercises the actual composite action's safe-skip path.

Release reviewed commits with a semver tag such as `v1.0.0`, then move the `v1` compatibility tag to that same commit for consumers choosing major tags. Update full-SHA callers through reviewed Dependabot PRs.

Licensed under [MIT](LICENSE).
