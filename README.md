# Dependabot Auto Merge Action

[![CI](https://github.com/andyklimczak/dependabot-auto-merge-action/actions/workflows/ci.yml/badge.svg)](https://github.com/andyklimczak/dependabot-auto-merge-action/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Automatically approve verified Dependabot pull requests and merge them **after required CI checks pass**. Choose patches only, patches and minors, or include majors.

## Quick start

Add `.github/workflows/dependabot-automerge.yml` to your repository:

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
    if: github.event.pull_request.user.login == 'dependabot[bot]'
    runs-on: ubuntu-latest
    steps:
      - uses: andyklimczak/dependabot-auto-merge-action@v1
        with:
          token: ${{ secrets.DEPENDABOT_AUTOMERGE_PAT }}
          max-update-type: minor
          merge-method: squash
```

For stronger supply-chain protection, pin the action to a full release commit SHA instead of `v1`.

### Repository setup

1. Configure your updates in `.github/dependabot.yml`.
2. Enable **Allow auto-merge** and your chosen merge method in repository settings.
3. Require at least one real CI check on the default branch through branch protection or an active ruleset. Run CI separately on `pull_request` events. The action refuses to enable auto-merge without required checks.
4. Add `DEPENDABOT_AUTOMERGE_PAT` to both **Actions** and **Dependabot** secrets. Use a repository-scoped PAT with **Contents** and **Pull requests** read/write permissions, plus **Workflows** read/write for workflow updates. A classic PAT needs `repo` and `workflow`; a GitHub App token with equivalent access also works.

Prefer a PAT/App token over `GITHUB_TOKEN` so merges trigger subsequent CI and deployment workflows.

## Configuration

| Input | Default | Description |
|---|---|---|
| `token` | Required | PAT or GitHub App installation token. |
| `max-update-type` | `minor` | `none`: manual only · `patch`: patches · `minor`: patches + minors · `major`: all three. |
| `merge-method` | `squash` | `squash`, `merge`, or `rebase`. |
| `approve` | `'true'` | Submit an approval on eligible PRs. |
| `dry-run` | `'false'` | Report the decision without changing reviews or auto-merge. |

Grouped PRs use their **highest** update level. Unclassified updates remain manual. Security updates follow the same policy and never bypass CI. Selecting `major` explicitly accepts automated breaking-version updates when your required checks pass.

For a processed PR outside the selected policy, any existing auto-merge request is disabled. Changing the policy does not retroactively process all open PRs; re-run their workflows as needed.

**Outputs:** `outcome` (`enabled`, `disabled`, `unchanged`, `dry-run`, or `skipped`), `update-type`, and `reason`. Decisions also appear in the workflow summary.

## Security

- **Never check out PR code or run PR scripts in this privileged job.** No checkout is needed to use the action.
- Only open, non-draft Dependabot PRs from the same repository targeting its default branch are eligible.
- Verifies Dependabot metadata/signatures, rechecks live PR identity and head SHA, and guards merge enablement against stale commits.
- Never bypasses branch rules or merges directly. No runtime npm dependencies; API requests have timeouts and refuse redirects.

## Contributing

Issues and pull requests are welcome. Requires Node.js 22+ and Bash; GitHub-hosted Ubuntu runners are recommended.

```bash
npm run check
```

CI runs 60 tests on Node 22, 24, and 26, plus a composite-action smoke test.

## License

[MIT](LICENSE)
