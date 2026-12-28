import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPolicy } from '../src/automerge.mjs';
import { configFromEnv, eventDecision, hasRequiredChecks, isAllowed, updateType } from '../src/policy.mjs';
import { createApi } from '../src/runtime.mjs';

const sha = 'a'.repeat(40);
const repoName = 'example/app';
function fixture() {
  const event = {
    action: 'opened', repository: { default_branch: 'main' },
    pull_request: {
      number: 12, state: 'open', draft: false, user: { login: 'dependabot[bot]' },
      head: { sha, repo: { full_name: repoName } }, base: { ref: 'main' },
    },
  };
  const repository = { archived: false, default_branch: 'main' };
  const pr = {
    node_id: 'PR_example', state: 'open', draft: false, base: { ref: 'main' },
    user: { login: 'dependabot[bot]' }, head: { sha, repo: { full_name: repoName } },
    auto_merge: null,
  };
  const branch = {
    protected: true,
    protection: { enabled: true, required_status_checks: { contexts: ['validate'], enforcement_level: 'non_admins' } },
  };
  const calls = [];
  const api = {
    async graphql(query, variables) {
      calls.push({ query, variables });
      assert.ok(query.startsWith('mutation'), 'the action must not require a privileged GraphQL query');
      return {};
    },
    async rest(path, method = 'GET', body) {
      calls.push({ path, method, body });
      if (path === `/repos/${repoName}`) return repository;
      if (path === `/repos/${repoName}/pulls/12`) return pr;
      if (path === `/repos/${repoName}/branches/main`) return branch;
      return [];
    },
  };
  return { api, config: configFromEnv({}), event, repoName, metadata: 'version-update:semver-patch', repository, pr, branch, calls };
}
const writes = f => f.calls.filter(c => c.method === 'POST' || c.query?.startsWith('mutation'));

for (const [maximum, allowed] of Object.entries({ none: [], patch: ['patch'], minor: ['patch', 'minor'], major: ['patch', 'minor', 'major'] })) {
  for (const type of ['patch', 'minor', 'major', 'unknown']) {
    test(`${maximum} policy ${allowed.includes(type) ? 'allows' : 'rejects'} ${type}`, () => {
      assert.equal(isAllowed(type, maximum), allowed.includes(type));
    });
  }
}

test('defaults to minor/patch squash merges with approvals and no dry-run', () => {
  assert.deepEqual(configFromEnv({}), { maxUpdateType: 'minor', mergeMethod: 'squash', approve: true, dryRun: false });
});
for (const [key, value] of [['AUTOMERGE_MAX_UPDATE_TYPE', 'latest'], ['AUTOMERGE_MAX_UPDATE_TYPE', '__proto__'], ['AUTOMERGE_MERGE_METHOD', '--admin'], ['AUTOMERGE_APPROVE', 'yes'], ['AUTOMERGE_DRY_RUN', '1']]) {
  test(`rejects invalid ${key}=${value}`, () => assert.throws(() => configFromEnv({ [key]: value })));
}
test('unknown and unclassified metadata fail closed', () => {
  for (const value of ['', undefined, 'version-update:unknown', 'version-update:semver-patch\nmajor']) assert.equal(updateType(value), 'unknown');
});
test('eligible PR context passes', () => {
  assert.equal(eventDecision({ GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_REPOSITORY: repoName }, fixture().event), null);
});
for (const [name, mutate] of [
  ['human author', f => { f.event.pull_request.user.login = 'human'; }],
  ['fork', f => { f.event.pull_request.head.repo.full_name = 'attacker/app'; }],
  ['wrong base', f => { f.event.pull_request.base.ref = 'dev'; }],
  ['draft', f => { f.event.pull_request.draft = true; }],
  ['closed', f => { f.event.pull_request.state = 'closed'; }],
  ['missing SHA', f => { delete f.event.pull_request.head.sha; }],
  ['wrong activity', f => { f.event.action = 'edited'; }],
]) {
  test(`preflight skips ${name}`, () => {
    const f = fixture(); mutate(f);
    assert.ok(eventDecision({ GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_REPOSITORY: repoName }, f.event));
  });
}
test('unprivileged or unrelated events do not invoke privileged operations', () => {
  assert.ok(eventDecision({ GITHUB_EVENT_NAME: 'pull_request' }, fixture().event));
  assert.ok(eventDecision({ GITHUB_EVENT_NAME: 'workflow_dispatch' }, {}));
});

test('approves the checked commit and enables auto-merge with an atomic SHA guard', async () => {
  const f = fixture();
  assert.equal((await applyPolicy(f)).outcome, 'enabled');
  assert.equal(writes(f).length, 2);
  assert.equal(writes(f)[0].body.commit_id, sha);
  assert.ok(writes(f)[1].query.includes('expectedHeadOid: $sha'));
  assert.deepEqual(writes(f)[1].variables, { id: 'PR_example', method: 'SQUASH', sha });
});
for (const method of ['squash', 'merge', 'rebase']) {
  test(`supports ${method} merging`, async () => {
    const f = fixture(); f.config.mergeMethod = method;
    await applyPolicy(f);
    assert.equal(writes(f).at(-1).variables.method, method.toUpperCase());
  });
}
test('major merging must be explicitly enabled', async () => {
  const f = fixture(); f.metadata = 'version-update:semver-major';
  assert.equal((await applyPolicy(f)).outcome, 'unchanged');
  assert.equal(writes(f).length, 0);
  f.config.maxUpdateType = 'major';
  assert.equal((await applyPolicy(f)).outcome, 'enabled');
});
for (const metadata of ['version-update:semver-major', 'unclassified']) {
  test(`disables a previously enabled auto-merge for ${metadata}`, async () => {
    const f = fixture(); f.metadata = metadata;
    f.pr.auto_merge = { merge_method: 'squash' };
    assert.equal((await applyPolicy(f)).outcome, 'disabled');
    assert.equal(writes(f).length, 1);
    assert.ok(writes(f)[0].query.includes('disablePullRequestAutoMerge'));
  });
}
test('none policy disables auto-merge for every update type', async () => {
  const f = fixture(); f.config.maxUpdateType = 'none';
  f.pr.auto_merge = { merge_method: 'squash' };
  assert.equal((await applyPolicy(f)).outcome, 'disabled');
});
for (const [name, mutate] of [
  ['stale head SHA', f => { f.pr.head.sha = 'b'.repeat(40); }],
  ['closed PR', f => { f.pr.state = 'closed'; }],
  ['draft PR', f => { f.pr.draft = true; }],
  ['changed author', f => { f.pr.user.login = 'human'; }],
  ['changed repository', f => { f.pr.head.repo.full_name = 'attacker/app'; }],
  ['changed base', f => { f.pr.base.ref = 'other'; }],
  ['archived repository', f => { f.repository.archived = true; }],
]) {
  test(`does not mutate a ${name}`, async () => {
    const f = fixture(); mutate(f);
    assert.equal((await applyPolicy(f)).outcome, 'skipped');
    assert.equal(writes(f).length, 0);
  });
}
test('refuses to approve or merge when no CI checks are required', async () => {
  const f = fixture(); f.branch.protection.required_status_checks = { contexts: [] };
  await assert.rejects(applyPolicy(f), /required CI/);
  assert.equal(writes(f).length, 0);
});
test('supports required checks enforced by active rulesets', async () => {
  const f = fixture(); f.branch.protected = false;
  const rest = f.api.rest;
  f.api.rest = async (path, method, body) => {
    if (path === `/repos/${repoName}/rules/branches/main`) {
      return [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'CI' }] } }];
    }
    return rest(path, method, body);
  };
  assert.equal((await applyPolicy(f)).outcome, 'enabled');
});
test('recognizes the app-bound check entries exposed by the branch endpoint', () => {
  const { branch } = fixture();
  branch.protection.required_status_checks = { contexts: [], checks: [{ context: 'CI', app_id: 15368 }], enforcement_level: 'non_admins' };
  assert.equal(hasRequiredChecks(branch), true);
  branch.protection.required_status_checks.enforcement_level = 'off';
  assert.equal(hasRequiredChecks(branch), false);
});
test('disabled repository auto-merge fails before approval', async () => {
  const f = fixture(); f.repository.allow_auto_merge = false;
  await assert.rejects(applyPolicy(f), /Allow auto-merge/);
  assert.equal(writes(f).length, 0);
});
test('disabled repository merge method fails before approval', async () => {
  const f = fixture(); f.repository.allow_squash_merge = false;
  await assert.rejects(applyPolicy(f), /merge method/);
  assert.equal(writes(f).length, 0);
});
test('dry-run performs no writes even when auto-merge should be disabled', async () => {
  for (const maximum of ['none', 'major']) {
    const f = fixture(); f.config.dryRun = true; f.config.maxUpdateType = maximum;
    f.pr.auto_merge = { merge_method: 'squash' };
    assert.equal((await applyPolicy(f)).outcome, 'dry-run');
    assert.equal(writes(f).length, 0);
  }
});
test('approval can be disabled', async () => {
  const f = fixture(); f.config.approve = false;
  await applyPolicy(f);
  assert.equal(writes(f).length, 1);
  assert.ok(writes(f)[0].query.includes('enablePullRequestAutoMerge'));
});
test('an existing matching auto-merge is idempotent', async () => {
  const f = fixture(); f.config.approve = false;
  f.pr.auto_merge = { merge_method: 'squash' };
  assert.equal((await applyPolicy(f)).outcome, 'enabled');
  assert.equal(writes(f).length, 0);
});
test('changing merge methods disables the previous request first', async () => {
  const f = fixture(); f.config.approve = false;
  f.pr.auto_merge = { merge_method: 'merge' };
  await applyPolicy(f);
  assert.ok(writes(f)[0].query.includes('disablePullRequestAutoMerge'));
  assert.ok(writes(f)[1].query.includes('enablePullRequestAutoMerge'));
});
test('approval errors prevent auto-merge mutations', async () => {
  const f = fixture();
  const rest = f.api.rest;
  f.api.rest = async (path, method, body) => {
    if (method === 'POST') throw new Error('Approval failed');
    return rest(path, method, body);
  };
  await assert.rejects(applyPolicy(f), /Approval failed/);
  assert.equal(writes(f).length, 0);
});
test('an empty secret fails with an actionable message', () => {
  assert.throws(() => createApi({}), /token input is empty/);
});
test('API errors never include tokens or response bodies', async () => {
  const api = createApi({ AUTOMERGE_TOKEN: 'super-secret' }, async () => ({ ok: false, status: 403, json: () => ({ token: 'super-secret' }) }));
  await assert.rejects(api.rest('/test'), error => !error.message.includes('super-secret') && error.message.includes('403'));
});
test('requests carry authentication, a timeout, and refuse redirects', async () => {
  let captured;
  const api = createApi({ AUTOMERGE_TOKEN: 'secret', GITHUB_API_URL: 'https://github.example/api/v3', GITHUB_GRAPHQL_URL: 'https://github.example/api/graphql' }, async (url, options) => {
    captured = { url, options }; return { ok: true, status: 200, json: async () => ({ data: { ok: true } }) };
  });
  await api.graphql('query { viewer { login } }', {});
  assert.equal(captured.url, 'https://github.example/api/graphql');
  assert.equal(captured.options.headers.Authorization, 'Bearer secret');
  assert.equal(captured.options.redirect, 'error');
  assert.ok(captured.options.signal instanceof AbortSignal);
});
