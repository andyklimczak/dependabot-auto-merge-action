const levels = { none: 0, patch: 1, minor: 2, major: 3 };

export function configFromEnv(env) {
  const maxUpdateType = env.AUTOMERGE_MAX_UPDATE_TYPE ?? 'minor';
  const mergeMethod = env.AUTOMERGE_MERGE_METHOD ?? 'squash';
  if (!Object.hasOwn(levels, maxUpdateType)) throw new Error('max-update-type must be none, patch, minor, or major.');
  if (!['squash', 'merge', 'rebase'].includes(mergeMethod)) throw new Error('merge-method must be squash, merge, or rebase.');
  function boolean(name, fallback) {
    const value = env[name] ?? fallback;
    if (!['true', 'false'].includes(value)) throw new Error(`${name} must be true or false.`);
    return value === 'true';
  }
  return {
    maxUpdateType, mergeMethod,
    approve: boolean('AUTOMERGE_APPROVE', 'true'),
    dryRun: boolean('AUTOMERGE_DRY_RUN', 'false'),
  };
}

export function updateType(metadata) {
  const type = metadata?.replace(/^version-update:semver-/, '');
  return ['patch', 'minor', 'major'].includes(type) ? type : 'unknown';
}

export function isAllowed(type, maximum) {
  return Object.hasOwn(levels, type) && type !== 'none' && levels[type] <= levels[maximum];
}

export function eventDecision(env, event) {
  if (env.GITHUB_EVENT_NAME !== 'pull_request_target') return 'Only pull_request_target events are supported.';
  if (!['opened', 'reopened', 'synchronize', 'ready_for_review'].includes(event.action)) return 'Unsupported PR activity.';
  const pr = event.pull_request;
  if (pr?.user?.login !== 'dependabot[bot]') return 'The PR author is not Dependabot.';
  if (!env.GITHUB_REPOSITORY || pr.head?.repo?.full_name !== env.GITHUB_REPOSITORY) return 'Cross-repository PRs are not eligible.';
  if (!event.repository?.default_branch || pr.base?.ref !== event.repository.default_branch) return 'Only PRs targeting the default branch are eligible.';
  if (pr.state !== 'open' || pr.draft) return 'Closed or draft PRs are not eligible.';
  if (!Number.isSafeInteger(pr.number) || pr.number <= 0 || !/^[a-f0-9]{40,64}$/.test(pr.head?.sha ?? '')) return 'Invalid PR number or head SHA.';
  return null;
}

export function liveDecision(repository, pr, event, repoName) {
  if (repository.archived || !pr || pr.state !== 'open' || pr.draft || !pr.node_id) return 'The PR is no longer open and eligible.';
  if (pr.user?.login !== 'dependabot[bot]' || pr.head?.repo?.full_name !== repoName) return 'The live PR identity is not trusted.';
  if (!repository.default_branch || pr.base?.ref !== repository.default_branch) return 'The PR no longer targets the default branch.';
  if (pr.head.sha !== event.pull_request.head.sha) return 'The PR changed after this event; wait for the new run.';
  return null;
}

export function hasRequiredChecks(branch, rules = []) {
  const checks = branch?.protection?.required_status_checks;
  if (branch?.protected && branch.protection?.enabled && checks?.enforcement_level !== 'off' &&
    (checks?.contexts?.some(Boolean) || checks?.checks?.some(check => Boolean(check.context)))) return true;
  return rules.some(rule => rule.type === 'required_status_checks' &&
    rule.parameters?.required_status_checks?.some(check => Boolean(check.context)));
}
