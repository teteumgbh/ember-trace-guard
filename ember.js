/*
 * ember.js — the Muse Ember call layer for ember-trace-guard.
 *
 * FULLY WIRED BUT DISABLED BY DEFAULT. The only thing ever sent to the model
 * is the SANITIZED residue produced by gate.js — never the raw log line.
 *
 * To enable the real call (BYOK — bring your own key):
 *   Paste your Meta Model API key into the page's key field and press
 *   "Ativar Ember real" (app.js calls Ember.activate). The key lives ONLY
 *   in this module's in-memory config: it is never written to storage,
 *   never recorded in the trace, never logged, and leaves the device only
 *   as the Authorization header of the call to api.meta.ai. Reloading the
 *   page forgets it. Auth is a Bearer token: the key is supplied at
 *   runtime only, never hard-coded, never committed to this repo.
 *   EMBER_CONFIG.endpoint / model below are the verified Meta Model
 *   API values (see README "Model, endpoint, pricing").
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
    // Meta Model API, OpenAI-compatible; base URL https://api.meta.ai/v1
    endpoint: "https://api.meta.ai/v1/chat/completions",
    model: "muse-ember-1.0",
    maxCompletionTokens: 1200 // verdict + short reason, by design
  };

  // Per-token pricing for the trace ledger's cost fields, in US$ per
  // 1M tokens, from Meta's published Muse Ember rate card (verified
  // 2026-12-02). Standard tier, for prompts up to 200K input tokens —
  // this project's prompts are a few hundred tokens, so the standard
  // tier always applies here. (Long-context tier, prompts above 200K
  // input tokens: $0.30 input / $1.50 output per 1M.)
  var PRICE = {
    inputPer1M: 0.10,
    outputPer1M: 0.50
  };

  // US$ cost of one call at the configured rates (null only if pricing
  // is ever cleared back to null).
  function computeCost(promptTokens, completionTokens) {
    if (PRICE.inputPer1M === null || PRICE.outputPer1M === null) return null;
    var cost =
      (promptTokens / 1e6) * PRICE.inputPer1M +
      (completionTokens / 1e6) * PRICE.outputPer1M;
    return Math.round(cost * 1e8) / 1e8;
  }

  // The prompt asks for a machine-checkable verdict in very few tokens:
  // first word ALLOW or REDACT, then a short reason.
  function buildPrompt(sanitizedLine) {
    return (
      "You are a safety reviewer for AI agent logs. The line below was " +
      "already sanitized by a deterministic local filter; placeholders " +
      "like [REDACTED:...] mark removed secrets.\n" +
      "Answer immediately: your first word must be the verdict. Reply with exactly one verdict word, ALLOW or REDACT, followed by " +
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
        if (data && data.error) throw new Error("Ember API: " + (data.error.message || JSON.stringify(data.error)));
        var msg = (data && data.choices && data.choices[0] && data.choices[0].message) || {};
        var rawText = msg.content;
        if (rawText == null) rawText = msg.reasoning_content;
        if (rawText == null && data && data.choices && data.choices[0]) rawText = data.choices[0].text;
        if (rawText == null && data) rawText = data.output_text;
        if (Array.isArray(rawText)) rawText = rawText.map(function (p) { return (p && (p.text || p.content)) || ""; }).join("");
        if (rawText == null || String(rawText).trim() === "") throw new Error("Resposta do Ember sem texto \u2014 formato bruto: " + JSON.stringify(data).slice(0, 300));
        var text = String(rawText).trim();
        var verdict = /^REDACT/i.test(text) ? "REDACT" : "ALLOW";
        var reason = text.replace(/^(ALLOW|REDACT)\s*[-—:]?\s*/i, "");
        var usage = data.usage || {};
        return {
          verdict: verdict,
          reason: reason,
          promptTokens: usage.prompt_tokens,
          completionTokens: usage.completion_tokens,
          costUsd: computeCost(usage.prompt_tokens | 0, usage.completion_tokens | 0),
          simulated: false,
          prompt: prompt,
          sanitizedPrompt: sanitizedLine
        };
      });
  }

  // --- unified judge ---------------------------------------------------------
  // Returns a Promise of { verdict, reason, promptTokens, completionTokens,
  // costUsd, simulated, prompt, sanitizedPrompt }. costUsd is computed from
  // the PRICE rate card above. Exactly one trace entry should be recorded
  // per call (app.js does that via Trace.record).
  function judge(gateResult) {
    if (!EMBER_CONFIG.enabled) {
      var sim = simulateVerdict(gateResult);
      var prompt = buildPrompt(gateResult.sanitized);
      var completionText = sim.verdict + " " + sim.reason;
      var promptTokens = root.Trace.estimateTokens(prompt);
      var completionTokens = root.Trace.estimateTokens(completionText);
      return Promise.resolve({
        verdict: sim.verdict,
        reason: sim.reason,
        promptTokens: promptTokens,
        completionTokens: completionTokens,
        costUsd: computeCost(promptTokens, completionTokens),
        simulated: true,
        prompt: prompt,
        sanitizedPrompt: gateResult.sanitized
      });
    }
    return callEmber(gateResult.sanitized);
  }

  // --- BYOK activation -----------------------------------------------------
  // Holds the user's key in memory only. Returns true when a non-empty key
  // was accepted. The key is stored nowhere else: no localStorage, no
  // trace entry, no console output — judge()/callEmber() read it from here
  // at call time and send it solely as the Authorization header.
  function activate(apiKey) {
    var key = String(apiKey || "").trim();
    if (!key) return false;
    EMBER_CONFIG.apiKey = key;
    EMBER_CONFIG.enabled = true;
    return true;
  }

  // Forget the key and return to simulation mode.
  function deactivate() {
    EMBER_CONFIG.apiKey = "";
    EMBER_CONFIG.enabled = false;
  }

  var api = {
    config: EMBER_CONFIG,
    price: PRICE,
    computeCost: computeCost,
    buildPrompt: buildPrompt,
    judge: judge,
    activate: activate,
    deactivate: deactivate
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Ember = api;
})(typeof window !== "undefined" ? window : globalThis);
