import { hasRequiredChecks, isAllowed, liveDecision, updateType } from './policy.mjs';

export async function applyPolicy({ api, config, event, repoName, metadata }) {
  const [owner, name, extra] = repoName.split('/');
  if (!owner || !name || extra) throw new Error('GITHUB_REPOSITORY must be owner/repository.');
  const repoPath = `/repos/${owner}/${name}`;
  const prPath = `${repoPath}/pulls/${event.pull_request.number}`;
  // REST uses dependabot[bot] consistently and exposes protection without a
  // privileged repository-settings GraphQL query.
  const [repository, pr] = await Promise.all([api.rest(repoPath), api.rest(prPath)]);
  if (!repository) throw new Error('The token cannot access this repository.');
  const type = updateType(metadata);
  const result = (outcome, reason) => ({ outcome, 'update-type': type, reason });
  const skip = liveDecision(repository, pr, event, repoName);
  if (skip) return result('skipped', skip);

  async function disable() {
    await api.graphql('mutation($id: ID!) { disablePullRequestAutoMerge(input: {pullRequestId: $id}) { clientMutationId } }', { id: pr.node_id });
  }
  if (!isAllowed(type, config.maxUpdateType)) {
    const reason = `Update type ${type} is outside the configured ${config.maxUpdateType} policy; manual merging is required.`;
    if (config.dryRun) return result('dry-run', reason);
    if (pr.auto_merge) {
      await disable();
      return result('disabled', reason);
    }
    return result('unchanged', reason);
  }

  // GitHub may omit these settings for a token without administration access.
  // In that case the enable mutation still enforces the repository's settings.
  if (repository.allow_auto_merge === false) throw new Error('Enable Allow auto-merge in the repository settings.');
  const methodSetting = { squash: 'allow_squash_merge', merge: 'allow_merge_commit', rebase: 'allow_rebase_merge' }[config.mergeMethod];
  if (repository[methodSetting] === false) throw new Error('The configured merge method is disabled in repository settings.');
  const base = encodeURIComponent(pr.base.ref);
  const branch = await api.rest(`${repoPath}/branches/${base}`);
  if (!hasRequiredChecks(branch)) {
    let rules;
    try {
      rules = await api.rest(`${repoPath}/rules/branches/${base}`);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
    if (!hasRequiredChecks(branch, rules)) throw new Error('Configure at least one required CI status check on the target branch before using auto-merge.');
  }

  if (config.dryRun) return result('dry-run', `Would ${config.approve ? 'approve and ' : ''}enable ${config.mergeMethod} auto-merge for this ${type} update after required checks pass.`);
  if (config.approve) {
    await api.rest(`${prPath}/reviews`, 'POST', {
      event: 'APPROVE', commit_id: pr.head.sha,
      body: `Eligible ${type} Dependabot update under the ${config.maxUpdateType} auto-merge policy. Required CI checks must pass before merging.`,
    });
  }
  if (pr.auto_merge?.merge_method?.toLowerCase() === config.mergeMethod) return result('enabled', 'Auto-merge is already enabled with the configured method; required checks remain enforced.');
  if (pr.auto_merge) await disable();
  await api.graphql(`mutation($id: ID!, $method: PullRequestMergeMethod!, $sha: GitObjectID!) {
    enablePullRequestAutoMerge(input: {pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $sha}) { clientMutationId }
  }`, { id: pr.node_id, method: config.mergeMethod.toUpperCase(), sha: pr.head.sha });
  return result('enabled', `Enabled ${config.mergeMethod} auto-merge for this ${type} update; GitHub will merge only after required checks pass.`);
}
