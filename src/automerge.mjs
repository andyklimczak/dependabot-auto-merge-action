import { hasRequiredChecks, isAllowed, liveDecision, updateType } from './policy.mjs';

const prQuery = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    isArchived autoMergeAllowed mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
    defaultBranchRef { name }
    pullRequest(number: $number) {
      id state isDraft headRefOid baseRefName
      author { login }
      headRepository { nameWithOwner }
      baseRef { branchProtectionRule { requiresStatusChecks requiredStatusCheckContexts } }
      autoMergeRequest { mergeMethod }
    }
  }
}`;

export async function applyPolicy({ api, config, event, repoName, metadata }) {
  const [owner, name, extra] = repoName.split('/');
  if (!owner || !name || extra) throw new Error('GITHUB_REPOSITORY must be owner/repository.');
  const { repository } = await api.graphql(prQuery, { owner, name, number: event.pull_request.number });
  if (!repository) throw new Error('The token cannot access this repository.');
  const pr = repository.pullRequest;
  const type = updateType(metadata);
  const result = (outcome, reason) => ({ outcome, 'update-type': type, reason });
  const skip = liveDecision(repository, pr, event, repoName);
  if (skip) return result('skipped', skip);

  async function disable() {
    await api.graphql('mutation($id: ID!) { disablePullRequestAutoMerge(input: {pullRequestId: $id}) { clientMutationId } }', { id: pr.id });
  }
  if (!isAllowed(type, config.maxUpdateType)) {
    const reason = `Update type ${type} is outside the configured ${config.maxUpdateType} policy; manual merging is required.`;
    if (config.dryRun) return result('dry-run', reason);
    if (pr.autoMergeRequest) {
      await disable();
      return result('disabled', reason);
    }
    return result('unchanged', reason);
  }

  if (!repository.autoMergeAllowed) throw new Error('Enable Allow auto-merge in the repository settings.');
  const methodSetting = { squash: 'squashMergeAllowed', merge: 'mergeCommitAllowed', rebase: 'rebaseMergeAllowed' }[config.mergeMethod];
  if (!repository[methodSetting]) throw new Error('The configured merge method is disabled in repository settings.');
  if (!hasRequiredChecks(pr)) {
    let rules;
    try {
      rules = await api.rest(`/repos/${owner}/${name}/rules/branches/${encodeURIComponent(pr.baseRefName)}`);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    if (!hasRequiredChecks(pr, rules)) throw new Error('Configure at least one required CI status check on the target branch before using auto-merge.');
  }

  if (config.dryRun) return result('dry-run', `Would ${config.approve ? 'approve and ' : ''}enable ${config.mergeMethod} auto-merge for this ${type} update after required checks pass.`);
  if (config.approve) {
    await api.rest(`/repos/${owner}/${name}/pulls/${event.pull_request.number}/reviews`, 'POST', {
      event: 'APPROVE', commit_id: pr.headRefOid,
      body: `Eligible ${type} Dependabot update under the ${config.maxUpdateType} auto-merge policy. Required CI checks must pass before merging.`,
    });
  }
  const mergeMethod = config.mergeMethod.toUpperCase();
  if (pr.autoMergeRequest?.mergeMethod === mergeMethod) return result('enabled', 'Auto-merge is already enabled with the configured method; required checks remain enforced.');
  if (pr.autoMergeRequest) await disable();
  await api.graphql(`mutation($id: ID!, $method: PullRequestMergeMethod!, $sha: GitObjectID!) {
    enablePullRequestAutoMerge(input: {pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $sha}) { clientMutationId }
  }`, { id: pr.id, method: mergeMethod, sha: pr.headRefOid });
  return result('enabled', `Enabled ${config.mergeMethod} auto-merge for this ${type} update; GitHub will merge only after required checks pass.`);
}
