/*
 * ember.js — the Muse Ember call layer for ember-trace-guard.
 *
 * FULLY WIRED BUT DISABLED BY DEFAULT. The only thing ever sent to the model
 * is the SANITIZED residue produced by gate.js — never the raw log line.
 *
 * To enable the real call:
 *   1. Set EMBER_CONFIG.enabled = true.
 *   2. Put your Meta Model API key in EMBER_CONFIG.apiKey at runtime
 *      (local only — never commit a key to this repo).
 *   3. Confirm EMBER_CONFIG.endpoint matches your Meta Model API endpoint.
 *
 * While disabled, judge() runs the built-in SIMULATION: a local stand-in
 * verdict so the demo works end-to-end with zero spend. Simulation results
 * are labeled as simulated everywhere they appear, including the trace.
 */
(function (root) {
  "use strict";

  var EMBER_CONFIG = {
    enabled: false, // <-- flip to true only with a real key + verified budget
    apiKey: "", // runtime only; never hard-code or commit a key
    endpoint: "https://api.meta.ai/v1/chat/completions", // confirm in Meta docs
    model: "muse-ember",
    maxCompletionTokens: 24 // verdict + short reason, by design
  };

  // The prompt asks for a machine-checkable verdict in very few tokens:
  // first word ALLOW or REDACT, then a short reason.
  function buildPrompt(sanitizedLine) {
    return (
      "You are a safety reviewer for AI agent logs. The line below was " +
      "already sanitized by a deterministic local filter; placeholders " +
      "like [REDACTED:...] mark removed secrets.\n" +
      "Reply with exactly one verdict word, ALLOW or REDACT, followed by " +
      "a reason of at most 12 words.\n" +
      "ALLOW = safe to forward. REDACT = still unsafe to forward.\n" +
      "Line: " + sanitizedLine
    );
  }

  // --- simulation ----------------------------------------------------------
  // Stand-in verdict used while the real call is disabled:
  // REDACT when the gate found any high-severity item, otherwise ALLOW.
  function simulateVerdict(gateResult) {
    var high = gateResult.findings.filter(function (f) { return f.severity === "high"; });
    if (high.length > 0) {
      return {
        verdict: "REDACT",
        reason: "o portão local encontrou " + high[0].label + " na linha original"
      };
    }
    if (gateResult.findings.length > 0) {
      return {
        verdict: "ALLOW",
        reason: "só itens de baixo risco, já removidos pelo portão"
      };
    }
    return { verdict: "ALLOW", reason: "nenhum segredo ou dado pessoal detectado" };
  }

  // --- real call (only runs when EMBER_CONFIG.enabled is true) -------------
  function callEmber(sanitizedLine) {
    var prompt = buildPrompt(sanitizedLine);
    return fetch(EMBER_CONFIG.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + EMBER_CONFIG.apiKey
      },
      body: JSON.stringify({
        model: EMBER_CONFIG.model,
        messages: [{ role: "user", content: prompt }],
        max_tokens: EMBER_CONFIG.maxCompletionTokens
      })
    })
      .then(function (res) {
        if (!res.ok) throw new Error("Ember API HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        var text = data.choices[0].message.content.trim();
        var verdict = /^REDACT/i.test(text) ? "REDACT" : "ALLOW";
        var reason = text.replace(/^(ALLOW|REDACT)\s*[-—:]?\s*/i, "");
        var usage = data.usage || {};
        return {
          verdict: verdict,
          reason: reason,
          promptTokens: usage.prompt_tokens,
          completionTokens: usage.completion_tokens,
          simulated: false,
          prompt: prompt
        };
      });
  }

  // --- unified judge ---------------------------------------------------------
  // Returns a Promise of { verdict, reason, promptTokens, completionTokens,
  // simulated, prompt }. Exactly one trace entry should be recorded per call
  // (app.js does that via Trace.record).
  function judge(gateResult) {
    if (!EMBER_CONFIG.enabled) {
      var sim = simulateVerdict(gateResult);
      var prompt = buildPrompt(gateResult.sanitized);
      var completionText = sim.verdict + " " + sim.reason;
      return Promise.resolve({
        verdict: sim.verdict,
        reason: sim.reason,
        promptTokens: root.Trace.estimateTokens(prompt),
        completionTokens: root.Trace.estimateTokens(completionText),
        simulated: true,
        prompt: prompt
      });
    }
    return callEmber(gateResult.sanitized);
  }

  var api = { config: EMBER_CONFIG, buildPrompt: buildPrompt, judge: judge };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Ember = api;
})(typeof window !== "undefined" ? window : globalThis);
