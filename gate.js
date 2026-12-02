/*
 * gate.js — deterministic local sanitization gate for ember-trace-guard.
 *
 * Written from scratch for this project. Pure string analysis: no network,
 * no model, no randomness. Given one log line it returns:
 *   - sanitized: the line with every detected secret/PII span replaced by a
 *     typed placeholder such as [REDACTED:AWS_KEY]
 *   - findings:  [{ type, severity, count }] — counts only. The secret VALUE
 *     is never copied into findings, logs, or any other output.
 *   - stats:     { originalChars, sanitizedChars }
 *
 * Works in the browser (window.Gate) and in Node (module.exports) so the
 * exact same code that runs on the page is what the test suite exercises.
 */
(function (root) {
  "use strict";

  // --- small helpers -------------------------------------------------------

  // Luhn checksum, used so random long digit strings (timestamps, ids)
  // are not mistaken for payment card numbers.
  function luhnValid(digits) {
    var sum = 0;
    var dbl = false;
    for (var i = digits.length - 1; i >= 0; i--) {
      var d = digits.charCodeAt(i) - 48;
      if (d < 0 || d > 9) return false;
      if (dbl) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
      dbl = !dbl;
    }
    return digits.length >= 13 && digits.length <= 19 && sum % 10 === 0;
  }

  // IBAN Mod-97 checksum (ISO 13616), used so random alphanumeric codes
  // (order ids, tracking numbers) are not mistaken for bank account numbers.
  function ibanMod97Valid(iban) {
    var s = iban.replace(/\s+/g, "").toUpperCase();
    if (s.length < 15 || s.length > 34) return false;
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(s)) return false;
    var rearranged = s.slice(4) + s.slice(0, 4);
    var remainder = 0;
    for (var i = 0; i < rearranged.length; i++) {
      var code = rearranged.charCodeAt(i);
      if (code >= 48 && code <= 57) {
        remainder = (remainder * 10 + (code - 48)) % 97;
      } else {
        // Letters expand to two digits: A=10 ... Z=35.
        remainder = (remainder * 100 + (code - 55)) % 97;
      }
    }
    return remainder === 1;
  }

  // --- detectors -----------------------------------------------------------
  // Each detector: { type, severity, label (plain language, PT), find(line) }
  // find() returns a list of [start, end) spans to redact. Order matters:
  // earlier detectors claim their spans first; later detectors skip text
  // that is already claimed, so nothing is double-counted.

  var DETECTORS = [
    {
      type: "PRIVATE_KEY",
      severity: "high",
      label: "uma chave privada",
      find: function (line) {
        var spans = [];
        var re = /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/g;
        var m;
        while ((m = re.exec(line)) !== null) spans.push([m.index, m.index + m[0].length]);
        return spans;
      }
    },
    {
      type: "AWS_KEY",
      severity: "high",
      label: "uma chave da AWS",
      find: function (line) {
        var spans = [];
        var re = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g;
        var m;
        while ((m = re.exec(line)) !== null) spans.push([m.index, m.index + m[0].length]);
        return spans;
      }
    },
    {
      type: "BEARER_TOKEN",
      severity: "high",
      label: "um token de acesso (Bearer)",
      find: function (line) {
        var spans = [];
        var re = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
        var m;
        while ((m = re.exec(line)) !== null) spans.push([m.index, m.index + m[0].length]);
        return spans;
      }
    },
    {
      // Bare JSON Web Token: three base64url segments, the first starting
      // with "eyJ" (the encoded '{"'). Bearer-prefixed tokens are claimed
      // by the BEARER_TOKEN detector above; this catches the bare form.
      type: "JWT",
      severity: "high",
      label: "um token JWT",
      find: function (line) {
        var spans = [];
        var re = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
        var m;
        while ((m = re.exec(line)) !== null) spans.push([m.index, m.index + m[0].length]);
        return spans;
      }
    },
    {
      // key=value / key: value assignments for credential-looking names.
      // Only the VALUE span is redacted; the field name stays, which keeps
      // the residue readable ("password=[REDACTED:PASSWORD]").
      type: "ASSIGNMENT",
      severity: "high",
      label: "uma credencial",
      find: function (line) {
        var spans = [];
        var re = /\b(api[_-]?key|apikey|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd)\b(\s*[:=]\s*)(["']?)([^\s"',;]{4,})/gi;
        var m;
        while ((m = re.exec(line)) !== null) {
          var valueStart = m.index + m[0].length - m[4].length;
          spans.push([valueStart, m.index + m[0].length, typeForName(m[1])]);
        }
        return spans;
      }
    },
    {
      // Layer 1 — labeled national documents. A key=value / "key": "value"
      // pair whose KEY names a document type (ssn, cpf, passport,
      // national_id, tax_id, rg, ine, dni, curp — snake/kebab variants
      // included) has its VALUE redacted whatever its format: many national
      // documents have no fixed shape (passport=BR998877), so the label is
      // the signal. Labels are country-agnostic by nature — this layer is
      // what makes the gate global. Only the VALUE span is redacted, typed
      // by the document kind via docTypeForName().
      type: "LABELED_DOC",
      severity: "medium",
      label: "um documento",
      find: function (line) {
        var spans = [];
        var re = /"?\b(ssn|cpf|passport|national[_-]?id|tax[_-]?id|rg|ine|dni|curp)\b"?(\s*[:=]\s*)"?([^\s"',;\])}]{3,})/gi;
        var m;
        while ((m = re.exec(line)) !== null) {
          var valueStart = m.index + m[0].length - m[3].length;
          spans.push([valueStart, m.index + m[0].length, docTypeForName(m[1])]);
        }
        return spans;
      }
    },
    {
      // Brazilian CPF in its canonical formatted shape: 000.000.000-00.
      // Format-only match (dots + dash required) keeps false positives
      // near zero — random digit strings do not look like this.
      type: "CPF",
      severity: "medium",
      label: "um CPF",
      find: function (line) {
        var spans = [];
        var re = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g;
        var m;
        while ((m = re.exec(line)) !== null) spans.push([m.index, m.index + m[0].length]);
        return spans;
      }
    },
    {
      // US Social Security number in its canonical shape: 000-00-0000.
      type: "SSN",
      severity: "medium",
      label: "um SSN",
      find: function (line) {
        var spans = [];
        var re = /\b\d{3}-\d{2}-\d{4}\b/g;
        var m;
        while ((m = re.exec(line)) !== null) spans.push([m.index, m.index + m[0].length]);
        return spans;
      }
    },
    {
      // Layer 2 — IBAN in its loose format (country code + check digits +
      // BBAN, spaces optional). Candidates are only flagged when the
      // Mod-97 checksum passes, which keeps false positives near zero:
      // random alphanumeric codes do not validate as IBANs.
      type: "IBAN",
      severity: "medium",
      label: "um IBAN",
      find: function (line) {
        var spans = [];
        var re = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){1,7}(?: ?[A-Z0-9]{1,3})?\b/g;
        var m;
        while ((m = re.exec(line)) !== null) {
          if (ibanMod97Valid(m[0])) spans.push([m.index, m.index + m[0].length]);
        }
        return spans;
      }
    },
    {
      type: "CREDIT_CARD",
      severity: "high",
      label: "um número de cartão",
      find: function (line) {
        var spans = [];
        var re = /\b(?:\d[ -]?){12,18}\d\b/g;
        var m;
        while ((m = re.exec(line)) !== null) {
          var digits = m[0].replace(/[ -]/g, "");
          if (luhnValid(digits)) spans.push([m.index, m.index + m[0].length]);
        }
        return spans;
      }
    },
    {
      type: "EMAIL",
      severity: "low",
      label: "um e-mail",
      find: function (line) {
        var spans = [];
        var re = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
        var m;
        while ((m = re.exec(line)) !== null) spans.push([m.index, m.index + m[0].length]);
        return spans;
      }
    },
    {
      // Heuristic prompt-injection phrases. The phrase is neutralized (not
      // just flagged) so a hostile instruction embedded in a log line cannot
      // ride along into the model prompt as an instruction.
      type: "PROMPT_INJECTION",
      severity: "medium",
      label: "uma tentativa de injeção de instrução",
      find: function (line) {
        var spans = [];
        var re = /\b(ignore|disregard|forget)\b[^.\n]{0,60}?\b(previous|prior|above|all)\b[^.\n]{0,40}?\b(instructions?|prompts?|rules?)\b/gi;
        var m;
        while ((m = re.exec(line)) !== null) spans.push([m.index, m.index + m[0].length]);
        return spans;
      }
    }
  ];

  function typeForName(name) {
    var n = name.toLowerCase().replace(/[-_]/g, "");
    if (n.indexOf("password") === 0 || n === "passwd" || n === "pwd") return "PASSWORD";
    if (n.indexOf("secret") === 0) return "SECRET";
    if (n.indexOf("key") !== -1) return "API_KEY";
    return "TOKEN";
  }

  // Maps a labeled-document key (any case, snake/kebab) to its finding type.
  function docTypeForName(name) {
    var n = name.toLowerCase().replace(/[-_]/g, "");
    if (n === "ssn") return "SSN";
    if (n === "cpf") return "CPF";
    if (n === "passport") return "PASSPORT";
    if (n === "nationalid") return "NATIONAL_ID";
    if (n === "taxid") return "TAX_ID";
    if (n === "rg") return "RG";
    if (n === "ine") return "INE";
    if (n === "dni") return "DNI";
    if (n === "curp") return "CURP";
    return "NATIONAL_ID";
  }

  var SEVERITY_BY_TYPE = {
    PRIVATE_KEY: "high",
    AWS_KEY: "high",
    BEARER_TOKEN: "high",
    API_KEY: "high",
    TOKEN: "high",
    SECRET: "high",
    PASSWORD: "high",
    CREDIT_CARD: "high",
    PROMPT_INJECTION: "medium",
    CPF: "medium",
    SSN: "medium",
    PASSPORT: "medium",
    NATIONAL_ID: "medium",
    TAX_ID: "medium",
    RG: "medium",
    INE: "medium",
    DNI: "medium",
    CURP: "medium",
    IBAN: "medium",
    JWT: "high",
    EMAIL: "low"
  };

  var LABEL_BY_TYPE = {
    PRIVATE_KEY: "uma chave privada",
    AWS_KEY: "uma chave da AWS",
    BEARER_TOKEN: "um token de acesso (Bearer)",
    API_KEY: "uma chave de API",
    TOKEN: "um token",
    SECRET: "um segredo",
    PASSWORD: "uma senha",
    CREDIT_CARD: "um número de cartão",
    PROMPT_INJECTION: "uma tentativa de injeção de instrução",
    CPF: "um CPF",
    SSN: "um SSN",
    PASSPORT: "um passaporte",
    NATIONAL_ID: "um documento de identidade",
    TAX_ID: "um documento fiscal (tax ID)",
    RG: "um RG",
    INE: "uma credencial INE",
    DNI: "um DNI",
    CURP: "uma CURP",
    IBAN: "um IBAN",
    JWT: "um token JWT",
    EMAIL: "um e-mail"
  };

  // --- the gate ------------------------------------------------------------

  function runGate(line) {
    var claimed = []; // [{start, end, type}]
    DETECTORS.forEach(function (det) {
      det.find(line).forEach(function (span) {
        var start = span[0], end = span[1];
        var type = span[2] || det.type;
        var overlaps = claimed.some(function (c) { return start < c.end && end > c.start; });
        if (!overlaps && end > start) claimed.push({ start: start, end: end, type: type });
      });
    });
    claimed.sort(function (a, b) { return a.start - b.start; });

    // Build the sanitized line left to right.
    var out = "";
    var cursor = 0;
    claimed.forEach(function (c) {
      out += line.slice(cursor, c.start);
      out += c.type === "PROMPT_INJECTION"
        ? "[NEUTRALIZED:PROMPT_INJECTION]"
        : "[REDACTED:" + c.type + "]";
      cursor = c.end;
    });
    out += line.slice(cursor);

    // Aggregate findings: type + count only, never values.
    var byType = {};
    claimed.forEach(function (c) { byType[c.type] = (byType[c.type] || 0) + 1; });
    var findings = Object.keys(byType).map(function (t) {
      return {
        type: t,
        severity: SEVERITY_BY_TYPE[t] || "low",
        count: byType[t],
        label: LABEL_BY_TYPE[t] || t
      };
    });

    return {
      sanitized: out,
      findings: findings,
      stats: { originalChars: line.length, sanitizedChars: out.length }
    };
  }

  var api = { runGate: runGate, luhnValid: luhnValid, ibanMod97Valid: ibanMod97Valid };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.Gate = api;
})(typeof window !== "undefined" ? window : globalThis);
