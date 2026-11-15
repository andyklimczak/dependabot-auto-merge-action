import { appendFileSync, readFileSync } from 'node:fs';

export function readEvent(env = process.env) {
  if (!env.GITHUB_EVENT_PATH) throw new Error('GITHUB_EVENT_PATH is required.');
  return JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
}

export function output(values, env = process.env) {
  if (env.GITHUB_OUTPUT) {
    for (const [key, value] of Object.entries(values)) {
      // All outputs are fixed policy messages / enumerated values, never PR text.
      appendFileSync(env.GITHUB_OUTPUT, `${key}=${String(value).replace(/[\r\n]/g, ' ')}\n`);
    }
  }
  if (values.reason) {
    console.log(values.reason);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `### Dependabot auto-merge\n\n${values.reason}\n\n`);
  }
}

export function fail(error) {
  const message = String(error.message).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.error(`::error::${message}`);
  process.exitCode = 1;
}

export function createApi(env = process.env, fetchImpl = fetch) {
  const token = env.AUTOMERGE_TOKEN;
  if (!token) throw new Error('The token input is empty. Add DEPENDABOT_AUTOMERGE_PAT to repository secrets and pass it to this action.');
  const restUrl = (env.GITHUB_API_URL ?? 'https://api.github.com').replace(/\/$/, '');
  const graphqlUrl = env.GITHUB_GRAPHQL_URL ?? `${restUrl}/graphql`;
  async function request(url, method = 'GET', body) {
    const response = await fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30000),
      redirect: 'error',
    });
    if (!response.ok) {
      // Never log bodies, headers, or tokens. Preserve enough context to debug.
      const error = new Error(`GitHub API returned HTTP ${response.status}. Check the token permissions and repository settings.`);
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  }
  return {
    rest: (path, method, body) => request(`${restUrl}${path}`, method, body),
    async graphql(query, variables) {
      const result = await request(graphqlUrl, 'POST', { query, variables });
      if (result.errors?.length) throw new Error('GitHub GraphQL rejected the operation. Check auto-merge settings, token permissions, and whether the PR changed.');
      return result.data;
    },
  };
}
