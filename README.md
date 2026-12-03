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
     config in `ember.js`, which carries Meta's published Muse Ember
     rates (see the next section) — real numbers on every entry.

## Model, endpoint, pricing

Verified against Meta's published Meta Model API rate card (2026-12-02):

- **Model:** `muse-ember-1.0`
- **Endpoint:** `https://api.meta.ai/v1/chat/completions`
  (OpenAI-compatible; base URL `https://api.meta.ai/v1`)
- **Auth:** Bearer token. The API key is supplied at runtime only —
  never hard-coded, never committed to this repo.
- **Pricing (standard tier):** US$0.10 per 1M input tokens, US$0.50 per
  1M output tokens, for prompts up to 200K input tokens. This project's
  prompts are a few hundred tokens, so the standard tier always applies
  here. (Long-context tier, prompts above 200K input tokens: US$0.30
  input / US$1.50 output per 1M.)
- A typical call (~124 tokens) costs ≈ US$0.00002 at these rates.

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

## Enabling the real Ember call — BYOK (bring your own key)

The page has a built-in key field, so anyone can run **real** Muse Ember
calls from their own phone or browser, with their own Meta Model API key:

1. Open `index.html` and paste your Meta Model API key into the
   **"Sua chave da Meta Model API"** field at the top of the page.
2. Press **"Ativar Ember real"**. The badge at the top switches from
   *"MODO SIMULAÇÃO — Ember desligado"* to *"MODO REAL — Muse Ember"*,
   and the status line confirms activation.
3. Run the preset buttons (or paste your own log lines) as usual. Each
   verdict now comes from the real API: `Ember.judge()` sends only the
   sanitized residue, parses the verdict, and records the **real** `usage`
   token counts returned by the API into the same trace ledger
   (`"simulated": false`). `PRICE` in `ember.js` already carries Meta's
   published rate card (standard tier), so `cost_usd` is a real number
   from the first call.
4. Press **"Exportar trace.jsonl"** to download the ledger as proof of
   usage and spend.

**Where the key lives — and where it never goes.** The key is held only in
the page's in-memory config (`Ember.activate()` in `ember.js`). It is
never written to `localStorage` or any other storage, never recorded in
the trace or in any exported file, and never logged. The only place it
leaves the device is as the `Authorization: Bearer …` header of the call
to `api.meta.ai`. Reloading the page forgets the key completely; without
a key the app stays in simulation mode, exactly as shipped.

**Failed calls stay honest.** If a real call fails (network error or an
HTTP error such as 401), the page shows the error plainly in the banner
and verdict area and records **nothing** in the trace — a failed call
never produces an entry claiming a verdict.

## Budget design: provably under $10

- The model is called **only** on sanitized residue — the shortest possible
  input — and the response is capped at 24 tokens.
- A typical line costs ~120–150 total tokens per call (see `TESTS.md` for
  measured estimates from the test run), so even thousands of demo calls
  stay in the cents range, far under the $10 cap.
- The trace ledger is the audit trail: anyone can sum `total_tokens` across
  `trace.jsonl` and verify the spend claim themselves. The last line's
  `cumulative_cost_usd` states the project's total spend directly.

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
`sanitized_prompt`, matching char counts, and real cost fields: each
call's `cost_usd` must be > 0 and < US$0.001 at the configured rates,
and `cumulative_cost_usd` must sum correctly. A dedicated BYOK section
additionally asserts, with an obviously fake key and a stubbed `fetch`
(no network): the simulation path is unchanged while no key is set; the
key string appears nowhere in a recorded entry, the findings, the judge
result, or the exported `trace.jsonl` after a run with the key field set;
`activate()` rejects an empty key and `deactivate()` forgets it; a failed
real call (HTTP 401 and network error) rejects and records nothing in the
trace; and the key is sent only as the `Authorization` header. The suite
regenerates `TESTS.md` with inputs, sanitized outputs, findings,
verdicts, the BYOK results, and the trace produced.

## Layout

| File | Role |
|---|---|
| `index.html` | Single-page UI (plain-language verdict banner) |
| `gate.js` | Deterministic local sanitization gate |
| `ember.js` | Muse Ember call layer (disabled by default) + simulation + BYOK activation |
| `trace.js` | JSONL token trace ledger |
| `app.js` | UI wiring |
| `tests/run-tests.js` | Node test suite → `TESTS.md` |

## Known technical finding (live-run telemetry, Dec 2, 2026)

The labeled-passport preset is cut locally by the gate at zero cost ([REDACTED:PASSPORT]). In 3 live attempts, Muse Ember spent its entire completion budget on reasoning for that line and returned finish_reason "length" with content null — even with the completion cap raised from 24 to 1,200 tokens — so no Ember verdict was recorded for it, and none was fabricated: trace.jsonl contains only the 5 calls that completed. The client parser is hardened against null content and surfaces the raw response shape on such failures.
