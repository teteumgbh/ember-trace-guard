# ember-trace-guard

A **log firewall** for AI agents. Paste one agent log line; a deterministic
local gate strips secrets and personal data *before* anything could be sent
anywhere; only the minimal sanitized residue goes to **Muse Ember**, which
returns a final verdict — `ALLOW` or `REDACT` — with a short reason. Every
call is written to a public token trace, so the total cost is provable in
cents, not estimated after the fact.

## Why

Agent logs are full of things that should never reach a model or a third
party: cloud keys, bearer tokens, passwords, card numbers, email addresses —
and occasionally prompt-injection attempts smuggled inside log text. Sending
raw logs to an LLM for review leaks exactly what you were trying to protect.
ember-trace-guard inverts the flow: **deterministic code first, model last,
and the model only ever sees what is already safe.**

## How it works

1. **Local gate (`gate.js`)** — pure string analysis, no network, no model.
   Detectors cover: AWS access keys (`AKIA…`/`ASIA…`), private-key headers,
   Bearer tokens, credential assignments (`api_key=`, `password:`, `token=`,
   `secret=`…), payment card numbers (Luhn-checked, so random IDs and
   timestamps are not false-flagged), email addresses, and prompt-injection
   phrases (`ignore all previous instructions`…), which are neutralized
   rather than merely flagged. Each hit is replaced in place with a typed
   placeholder (`[REDACTED:AWS_KEY]`), keeping the line readable.
2. **Findings without values** — the gate reports finding *types and counts*
   only. A secret's value is never copied into findings, the trace, or any
   log output. The test suite asserts this invariant on every case.
3. **Ember verdict (`ember.js`)** — the sanitized residue (never the raw
   line) is sent with a prompt that demands a one-word verdict plus a reason
   of at most 12 words, capped at 24 completion tokens. Cheap by design.
4. **Trace ledger (`trace.js`)** — each call appends one JSONL entry:
   `{timestamp, model, prompt_tokens, completion_tokens, total_tokens,
   verdict, simulated}`. The page shows the running ledger and exports it as
   `trace.jsonl`.

## Running the demo

Open `index.html` in a browser — no build step, no server needed. Three
example buttons are built in: a clean line, a line leaking an AWS key, and a
line carrying a prompt-injection attempt plus an email address.

**The Ember call ships disabled.** With no key configured, the page runs a
clearly labeled **simulation**: a local stand-in verdict (REDACT when the
gate found any high-severity item, otherwise ALLOW) with token counts
estimated at ~4 characters per token. Simulated trace entries are always
marked `"simulated": true` and are never presented as real API usage.

## Enabling the real Ember call

1. Open `ember.js` and set `EMBER_CONFIG.enabled = true`.
2. Set `EMBER_CONFIG.apiKey` at runtime (local use only — **never commit a
   key**), and confirm `EMBER_CONFIG.endpoint` matches the Meta Model API.
3. From that point, `Ember.judge()` sends the sanitized residue, parses the
   verdict, and records the **real** `usage` token counts returned by the
   API into the same trace ledger (`"simulated": false`).

## Budget design: provably under $10

- The model is called **only** on sanitized residue — the shortest possible
  input — and the response is capped at 24 tokens.
- A typical line costs ~120–150 total tokens per call (see `TESTS.md` for
  measured estimates from the test run), so even thousands of demo calls
  stay in the cents range, far under the $10 cap.
- The trace ledger is the audit trail: anyone can sum `total_tokens` across
  `trace.jsonl` and verify the spend claim themselves.

## Tests

```
node tests/run-tests.js
```

Runs the exact gate/verdict modules the page loads against nine cases
(clean, AWS key, injection + email, password, API key, Bearer token, card
number, private-key header, and a Luhn-invalid digit string that must NOT
be flagged), checks the leak-free invariant, and regenerates `TESTS.md`
with inputs, sanitized outputs, findings, verdicts, and the trace produced.

## Layout

| File | Role |
|---|---|
| `index.html` | Single-page UI (plain-language verdict banner) |
| `gate.js` | Deterministic local sanitization gate |
| `ember.js` | Muse Ember call layer (disabled by default) + simulation |
| `trace.js` | JSONL token trace ledger |
| `app.js` | UI wiring |
| `tests/run-tests.js` | Node test suite → `TESTS.md` |
