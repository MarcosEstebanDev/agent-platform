# Eval del Reviewer y de QA (specs 008 y 009)

Generado 2026-12-01T15:24:48.031Z · perfil groq · Developer openai/gpt-oss-120b · Reviewer — · QA openai/gpt-oss-120b · una corrida por caso y modo.

| Caso | Sin ayuda | Con Reviewer | Con QA | Veredictos | QA por corrida | Tokens (sin / rev / qa) |
|---|---|---|---|---|---|---|
| average | ✅ 3/3 | ✅ 3/3 | — | approve | — | 11325 / 19936 / — |
| clamp | ✅ 3/3 | ✅ 3/3 | — | approve | — | 11189 / 17465 / — |
| csv | ✅ 7/7 | — | ✅ 7/7 | — | 8/8 | 39650 / — / 19808 |
| divide | ✅ 4/4 | ✅ 4/4 | — | approve | — | 11415 / 15859 / — |
| duration | ✅ 3/3 | ✅ 3/3 | — | approve | — | 15115 / 17470 / — |
| palindrome | ✅ 3/3 | ✅ 3/3 | — | approve | — | 10446 / 19138 / — |
| roman | ✅ 5/5 | — | ✅ 5/5 | — | 6/6 | 41016 / — / 31559 |
| semver | ✅ 8/8 | — | ✅ 8/8 | — | 8/8 | 34376 / — / 30227 |
| slugify | 💥 https://api.groq.com/openai/v1 → 429: lí | 💥 https://api.groq.com/openai/v1 → 429: lí | — | — | — | 0 / 0 / — |

**sin-reviewer:** 8/8 pasan los tests ocultos · 174532 tokens · 1078 s

**con-reviewer:** 5/5 pasan los tests ocultos · 89868 tokens · 499 s

**con-qa:** 3/3 pasan los tests ocultos · 81594 tokens · 546 s
