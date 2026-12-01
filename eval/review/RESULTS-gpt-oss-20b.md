# Eval del Reviewer y de QA (specs 008 y 009)

Generado 2026-12-01T18:40:17.534Z · perfil gpt-oss-20b · Developer openai/gpt-oss-20b · Reviewer openai/gpt-oss-20b · QA openai/gpt-oss-20b · una corrida por caso y modo.

| Caso | Sin ayuda | Con Reviewer | Con QA | Veredictos | QA por corrida | Tokens (sin / rev / qa) |
|---|---|---|---|---|---|---|
| legacy-mover | ❌ 1/4 | 💥 https://api.groq.com/openai/v1 → 413
{"e | 💥 https://api.groq.com/openai/v1 → 429: lí | request_changes | — | 4363 / 0 / 0 |
| paridad-is-odd | ✅ 4/4 | — | — | — | — | 52942 / — / — |
| sum-extendido | ✅ 6/6 | — | — | — | — | 25295 / — / — |

**sin-reviewer:** 2/3 pasan los tests ocultos · 82600 tokens · 546 s

**con-reviewer:** 0/0 pasan los tests ocultos · 0 tokens · 0 s

**con-qa:** 0/0 pasan los tests ocultos · 0 tokens · 0 s
