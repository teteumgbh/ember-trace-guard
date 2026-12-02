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
   National-document detection is **country-agnostic by design**, in two
   layers:
   - **Layer 1 — labeled fields (global by nature).** A `key=value` or
     `"key": "value"` pair whose key names a document — `ssn`, `cpf`,
     `passport`, `national_id`, `tax_id`, `rg`, `ine`, `dni`, `curp`,
     including snake/kebab variants like `national-id` — has its *value*
     redacted whatever its format. Many national documents have no fixed
     shape at all (a passport number is just a short code), so the label
     is the signal — and labels work for every country at once.
   - **Layer 2 — loose formats (a lean, high-precision set).** Bare values
     with a recognizable, verifiable shape: US Social Security numbers
     (`000-00-0000`), Brazilian CPF numbers (`000.000.000-00`), IBANs
     (flagged only when the Mod-97 checksum passes), and payment card
     numbers (Luhn-checked, so random IDs and timestamps are not
     false-flagged).
   - **Credentials and tokens.** AWS access keys (`AKIA…`/`ASIA…`),
     private-key headers, Bearer tokens, bare JSON Web Tokens (`eyJ…`),
     credential assignments (`api_key=`, `password:`, `token=`, `secret=`…),
     email addresses, and prompt-injection phrases embedded in log text,
     which are neutralized rather than merely flagged. Each hit is replaced
     in place with a typed placeholder (`[REDACTED:AWS_KEY]`,
     `[REDACTED:PASSPORT]`), keeping the line readable.
2. **Findings without values** — the gate reports finding *types and counts*
   only. A secret's value is never copied into findings, the trace, or any
   log output. The test suite asserts this invariant on every case.
3. **Ember verdict (`ember.js`)** — the sanitized residue (never the raw
   line) is sent with a prompt that demands a one-word verdict plus a reason
   of at most 12 words, capped at 24 completion tokens. Cheap by design.
4. **Trace ledger (`trace.js`)** — each call appends one JSONL entry:
   `{timestamp, model, sanitized_prompt, chars_before, chars_after,
   prompt_tokens, completion_tokens, total_tokens, cost_usd,
   cumulative_cost_usd, verdict, simulated}`. The page shows the running
   ledger and exports it as `trace.jsonl`.
   - `sanitized_prompt` is the exact minimal text handed to the Ember
     layer — the gate's residue, never the raw line — so the ledger itself
     proves what left the machine.
   - `chars_before` / `chars_after` record the line length before and
     after the gate: the size reduction is auditable per call.
   - `cost_usd` / `cumulative_cost_usd` are computed from the `PRICE`
     config in `ember.js` once real per-token pricing is filled in. Until
     then they stay `null` — the ledger never invents a price or a cost.

## Running the demo

Open `index.html` in a browser — no build step, no server needed. Six
one-click preset buttons are built in: a clean line, a line leaking an AWS
key, a PII line with an email address and an SSN, a prompt-injection
attempt hidden inside a log line, a password assignment line, and an
airline check-in line carrying a labeled passport number. All preset
values are obviously fake.

**The Ember call ships disabled.** With no key configured, the page runs a
clearly labeled **simulation**: a local stand-in verdict (REDACT when the
gate found any high-severity item, otherwise ALLOW) with token counts
estimated at ~4 characters per token. Simulated trace entries are always
marked `"simulated": true` and are never presented as real API usage.

## Enabling the real Ember call

1. Open `ember.js` and set `EMBER_CONFIG.enabled = true`.
2. Set `EMBER_CONFIG.apiKey` at runtime (local use only — **never commit a
   key**), and confirm `EMBER_CONFIG.endpoint` matches the Meta Model API.
3. Fill in `PRICE.inputPer1M` / `PRICE.outputPer1M` in `ember.js` from the
   official Meta Model API pricing, so the ledger's `cost_usd` fields become
   real numbers instead of `null`.
4. From that point, `Ember.judge()` sends the sanitized residue, parses the
   verdict, and records the **real** `usage` token counts returned by the
   API into the same trace ledger (`"simulated": false`).

## Budget design: provably under $10

- The model is called **only** on sanitized residue — the shortest possible
  input — and the response is capped at 24 tokens.
- A typical line costs ~120–150 total tokens per call (see `TESTS.md` for
  measured estimates from the test run), so even thousands of demo calls
  stay in the cents range, far under the $10 cap.
- The trace ledger is the audit trail: anyone can sum `total_tokens` across
  `trace.jsonl` and verify the spend claim themselves. Once pricing is
  configured, the last line's `cumulative_cost_usd` states the project's
  total spend directly.

## Final submission rule for the trace

The submitted `trace.jsonl` must contain **no `"simulated": true` lines** —
only real Ember calls count as usage proof. In development the page exports
everything (simulated and real alike); before submitting, filter the
exported file and remove every simulated line. Development behavior is
unchanged: simulation stays available locally, it just never ships.

## Tests

```
node tests/run-tests.js
```

Runs the exact gate/verdict modules the page loads against eighteen cases
(clean, AWS key, injection + email, password, API key, Bearer token, card
number, private-key header, and a Luhn-invalid digit string that must NOT
be flagged; labeled passport, DNI, INE and `national-id` values caught by
Layer 1; a bare JWT; IBANs with valid and invalid Mod-97 checksums; and
an unlabeled short order code that must NOT be flagged), plus the six page
presets as full cases (clean, AWS key, email + SSN, hidden prompt
injection, password, labeled passport). Every case checks the
leak-free invariant, the full trace-field set, a secret-free
`sanitized_prompt`, matching char counts, and `null` cost fields while
pricing is unconfigured. The suite regenerates `TESTS.md` with inputs,
sanitized outputs, findings, verdicts, and the trace produced.

## Layout

| File | Role |
|---|---|
| `index.html` | Single-page UI (plain-language verdict banner) |
| `gate.js` | Deterministic local sanitization gate |
| `ember.js` | Muse Ember call layer (disabled by default) + simulation |
| `trace.js` | JSONL token trace ledger |
| `app.js` | UI wiring |
| `tests/run-tests.js` | Node test suite → `TESTS.md` |
