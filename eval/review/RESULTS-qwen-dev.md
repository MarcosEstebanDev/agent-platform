# Eval del Reviewer (spec 008)

Generado 2026-11-30T17:31:21.585Z · perfil qwen-dev · Developer qwen2.5-coder:7b · Reviewer openai/gpt-oss-120b · una corrida por caso y modo.

| Caso | Sin Reviewer | Con Reviewer | Veredictos | Tokens (sin → con) |
|---|---|---|---|---|
| average | ❌ 0/1 | ❌ 0/1 | — | 6739 → 1171 |
| clamp | ❌ 0/1 | ❌ 0/1 | request_changes → request_changes | 4787 → 25370 |
| divide | ❌ 0/1 | ❌ 0/1 | request_changes → sin-veredicto | 1244 → 19244 |
| duration | ❌ 0/1 | ❌ 0/1 | request_changes → request_changes | 1565 → 26169 |
| palindrome | ❌ 0/1 | ❌ 0/1 | — | 5127 → 1174 |
| slugify | ❌ 0/1 | ❌ 0/1 | request_changes → request_changes | 2275 → 28838 |

**sin-reviewer:** 0/6 pasan los tests ocultos · 21737 tokens · 373 s

**con-reviewer:** 0/6 pasan los tests ocultos · 101966 tokens · 768 s
