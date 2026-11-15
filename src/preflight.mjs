import { configFromEnv, eventDecision } from './policy.mjs';
import { createApi, fail, output, readEvent } from './runtime.mjs';

try {
  configFromEnv(process.env);
  const reason = eventDecision(process.env, readEvent());
  if (reason) {
    output({ eligible: false, outcome: 'skipped', reason });
  } else {
    createApi(); // Validate that a token exists before invoking metadata verification.
    output({ eligible: true });
  }
} catch (error) {
  fail(error);
}
