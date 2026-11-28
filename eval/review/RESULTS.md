# Eval del Reviewer (spec 008)

Generado 2026-11-28T20:45:02.918Z · modelo openai/gpt-oss-120b · una corrida por caso y modo.

| Caso | Sin Reviewer | Con Reviewer | Veredictos | Tokens (sin → con) |
|---|---|---|---|---|
| average | ✅ 3/3 | ✅ 3/3 | approve | 11325 → 19936 |
| clamp | ✅ 3/3 | ✅ 3/3 | approve | 11189 → 17465 |
| divide | ✅ 4/4 | ✅ 4/4 | approve | 11415 → 15859 |
| duration | ✅ 3/3 | ✅ 3/3 | approve | 15115 → 17470 |
| palindrome | ✅ 3/3 | ✅ 3/3 | approve | 10446 → 19138 |
| slugify | 💥 https://api.groq.com/openai/v1 → 429: lí | 💥 https://api.groq.com/openai/v1 → 429: lí | — | 0 → 0 |

**sin-reviewer:** 5/5 pasan los tests ocultos · 59490 tokens · 275 s

**con-reviewer:** 5/5 pasan los tests ocultos · 89868 tokens · 499 s
