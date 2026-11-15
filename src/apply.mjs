import { configFromEnv, eventDecision } from './policy.mjs';
import { applyPolicy } from './automerge.mjs';
import { createApi, fail, output, readEvent } from './runtime.mjs';

try {
  const config = configFromEnv(process.env);
  const event = readEvent();
  const reason = eventDecision(process.env, event);
  if (reason) {
    output({ outcome: 'skipped', reason });
  } else {
    output(await applyPolicy({
      api: createApi(), config, event,
      repoName: process.env.GITHUB_REPOSITORY,
      metadata: process.env.AUTOMERGE_UPDATE_TYPE,
    }));
  }
} catch (error) {
  fail(error);
}
