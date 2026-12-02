/*
 * trace.js — JSONL trace ledger for ember-trace-guard.
 *
 * Every Ember verdict call (real or simulated) appends one entry:
 *   { timestamp, model, prompt_tokens, completion_tokens, total_tokens,
 *     verdict, simulated }
 *
 * The ledger is the project's cost proof: token counts per call, exportable
 * as trace.jsonl. Simulated entries are ALWAYS marked "simulated": true —
 * simulated numbers are estimates for the local demo and are never presented
 * as real API usage.
 */
(function (root) {
  "use strict";

  var entries = [];

  // Rough pre-API estimate only: ~4 characters per token.
  function estimateTokens(text) {
    return Math.max(1, Math.ceil(String(text).length / 4));
  }

  function record(fields) {
    var entry = {
      timestamp: new Date().toISOString(),
      model: fields.model || "muse-ember",
      prompt_tokens: fields.promptTokens | 0,
      completion_tokens: fields.completionTokens | 0,
      total_tokens: (fields.promptTokens | 0) + (fields.completionTokens | 0),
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
    var t = { calls: entries.length, prompt: 0, completion: 0, total: 0 };
    entries.forEach(function (e) {
      t.prompt += e.prompt_tokens;
      t.completion += e.completion_tokens;
      t.total += e.total_tokens;
    });
    return t;
  }

  function clear() {
    entries.length = 0;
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
