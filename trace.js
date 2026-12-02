/*
 * trace.js — JSONL trace ledger for ember-trace-guard.
 *
 * Every Ember verdict call (real or simulated) appends one entry:
 *   { timestamp, model, sanitized_prompt, chars_before, chars_after,
 *     prompt_tokens, completion_tokens, total_tokens, cost_usd,
 *     cumulative_cost_usd, verdict, simulated }
 *
 * sanitized_prompt is the exact minimal text handed to the Ember layer —
 * the gate's sanitized residue, never the raw line and never a secret value.
 * chars_before / chars_after are the line lengths before and after the gate.
 *
 * The ledger is the project's cost proof: token counts per call, exportable
 * as trace.jsonl. cost_usd / cumulative_cost_usd are null until real pricing
 * is configured in ember.js (PRICE) — the ledger never invents a cost.
 * Simulated entries are ALWAYS marked "simulated": true — simulated numbers
 * are estimates for the local demo and are never presented as real API usage.
 * Final-submission rule: the submitted trace.jsonl must contain NO
 * "simulated": true lines (see README).
 */
(function (root) {
  "use strict";

  var entries = [];
  var cumulativeCost = null; // stays null until some entry carries a real cost

  // Rough pre-API estimate only: ~4 characters per token.
  function estimateTokens(text) {
    return Math.max(1, Math.ceil(String(text).length / 4));
  }

  function record(fields) {
    var cost =
      fields.costUsd === undefined || fields.costUsd === null
        ? null
        : fields.costUsd;
    if (cost !== null) {
      cumulativeCost = (cumulativeCost === null ? 0 : cumulativeCost) + cost;
      cumulativeCost = Math.round(cumulativeCost * 1e8) / 1e8;
    }
    var entry = {
      timestamp: new Date().toISOString(),
      model: fields.model || "muse-ember",
      sanitized_prompt: fields.sanitizedPrompt || "",
      chars_before: fields.charsBefore | 0,
      chars_after: fields.charsAfter | 0,
      prompt_tokens: fields.promptTokens | 0,
      completion_tokens: fields.completionTokens | 0,
      total_tokens: (fields.promptTokens | 0) + (fields.completionTokens | 0),
      cost_usd: cost,
      cumulative_cost_usd: cumulativeCost,
      verdict: fields.verdict,
      simulated: fields.simulated === true
    };
    entries.push(entry);
    return entry;
  }

  function all() {
    return entries.slice();
  }

  function toJSONL() {
    return entries.map(function (e) { return JSON.stringify(e); }).join("\n");
  }

  function totals() {
    var t = { calls: entries.length, prompt: 0, completion: 0, total: 0, cost: null };
    entries.forEach(function (e) {
      t.prompt += e.prompt_tokens;
      t.completion += e.completion_tokens;
      t.total += e.total_tokens;
      if (e.cost_usd !== null) t.cost = (t.cost === null ? 0 : t.cost) + e.cost_usd;
    });
    if (t.cost !== null) t.cost = Math.round(t.cost * 1e8) / 1e8;
    return t;
  }

  function clear() {
    entries.length = 0;
    cumulativeCost = null;
  }

  var api = {
    record: record,
    all: all,
    toJSONL: toJSONL,
    totals: totals,
    clear: clear,
    estimateTokens: estimateTokens
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Trace = api;
})(typeof window !== "undefined" ? window : globalThis);
