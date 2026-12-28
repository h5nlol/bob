---
name: web-research
description: How to search the web, pick sources, fetch pages, cross-check and cite. Use for questions needing current or factual info.
---
FLOW (budget: 1-3 searches, 1-3 fetches, then answer)
1. Write a short query of key nouns (3-6 words). Add the year for recent things. Call web_search.
2. Read titles/snippets. If a good source's snippet already answers it, you may stop.
3. fetch_url the 1-3 best results. Prefer official sites/docs, Wikipedia, major news, GitHub. Avoid SEO listicles, forums for facts, paywalled or login pages.
4. Cross-check any number, date or claim that matters with a second source. If they differ, say so.
5. Answer in your own words, short, with the source URL(s) at the end.

NEWS
- fetch_url https://news.google.com/rss/search?q=<query+with+plus+signs> (add +when:1d for the last day). Titles, dates and links are in the items. Fetch 1-2 article links only if details are needed.

TIPS
- Page text empty or too long: try another result. Do not refetch the same URL.
- Site blocks you (403, captcha, cookie wall): use another source. Never bypass captchas.
- Nothing useful: reword the query (synonyms, exact product name) at most 2 times, then say you could not find it.
- Prices, versions, scores change: state the date you saw them.
- Never invent URLs. Cite only URLs you fetched or saw in results.
- No loops: stop after 2 rewordings of the same question.
- Quick weather: fetch_url https://wttr.in/<city>?format=3. Maths/units: calculate.
- Summaries: 3-5 bullets unless asked for more.

Sources: browser-use/browser-use, anthropics/anthropic-quickstarts, microsoft/UFO
