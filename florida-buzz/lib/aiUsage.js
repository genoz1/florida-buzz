'use strict';

/**
 * Lightweight OpenAI usage logging. Does not change model choice or prompts.
 * Workflow comes from FB_AI_WORKFLOW (set by the job runner) or the process role.
 */

function workflowName(env = process.env) {
  return String(env.FB_AI_WORKFLOW || env.FB_PROCESS_ROLE || 'web').slice(0, 80);
}

function tokenCount(usage, keys) {
  if (!usage || typeof usage !== 'object') return null;
  for (const key of keys) {
    const value = Number(usage[key]);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function logAiUsage({
  kind,
  model,
  usage = null,
  searches = null,
  logger = console,
  env = process.env,
} = {}) {
  const payload = {
    workflow: workflowName(env),
    kind: kind || 'unknown',
    model: model || null,
    inputTokens: tokenCount(usage, ['input_tokens', 'prompt_tokens']),
    outputTokens: tokenCount(usage, ['output_tokens', 'completion_tokens']),
    totalTokens: tokenCount(usage, ['total_tokens']),
    searches: searches == null ? null : Number(searches) || 0,
  };
  logger.log(`[ai-usage] ${JSON.stringify(payload)}`);
  return payload;
}

module.exports = { logAiUsage, workflowName };
