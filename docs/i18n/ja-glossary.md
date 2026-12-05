# Japanese (日本語) glossary

The single source of truth for how rabble's own vocabulary is rendered in
Japanese. The web app's `messages/ja.json` uses these words; the Android
(#498) and iOS (#499) issues use them too, so a term is never chosen twice.

Preference order: the word Japanese live-audio users already know (checked
against Bluecast's own posts, `@bluecast.app`, the Japanese live-audio app
that shuts down 2026-12-31) over a literal translation, and a loanword
(katakana) over a native coinage when that's what the genre already uses.

**The translation below is machine-written (this issue's PR). A native
speaker's review is still pending** — treat every term here as provisional
until someone fluent signs off on it.

| Term (English) | Japanese | Reading | Why |
|---|---|---|---|
| show | 番組 | ばんぐみ | The scheduled, named audio event a host creates — "program" is the natural word for a radio-like show, distinct from the live act of broadcasting it (see *on air* below). |
| station | ステーション | すてーしょん | A rabble-specific grouping (like a channel or a community's home), with no exact native equivalent in this genre; the katakana loanword reads as a place you tune into, matching "station" in English. |
| stage | ステージ | すてーじ | The on-air speaker area. Established in Japanese live-audio/Clubhouse-style apps; a native coinage would be unfamiliar. |
| host | ホスト | ほすと | Standard across Japanese live-audio apps (Twitter/X Spaces, Clubhouse clones). |
| co-host | 共同ホスト | きょうどうほすと | Compositional: 共同 ("joint/shared") + ホスト. Keeps "host" recognizable rather than inventing a separate word. |
| speaker | スピーカー | すぴーかー | Standard loanword; distinct from リスナー (listener) below. |
| listener | リスナー | りすなー | Matches Bluecast's own usage (`@bluecast.app` posts). |
| on air | 配信中 | はいしんちゅう | "Currently broadcasting" — Bluecast's posts use 配信 for the act of streaming; 中 marks it as in progress. Reserved for the live/on-air state, not the noun *show* (番組, above). |
| go live | 配信を始める | はいしんをはじめる | "Start broadcasting" — the host's action that starts a show, built on the same 配信 root as *on air* and *replay* so the three stay visibly related. |
| replay | アーカイブ | あーかいぶ | Matches Bluecast's own usage for a show's recording. |
| raise hand | 挙手する | きょしゅする | The standard word for "raise hand" in Japanese video/voice apps (Zoom, Clubhouse-style). |
| reaction | リアクション | りあくしょん | Standard loanword, matches Bluesky/Twitter-adjacent usage. |
| tip | 投げ銭 | なげせん | The established term for tipping a live streamer in Japan (literally "thrown money"), used across Japanese live-streaming platforms — not a literal translation of "tip". |
| remind me | リマインドする | りまいんどする | Short, button-sized loanword; a literal "知らせてください" reads as a full sentence, too long for a toggle label. |
| follow | フォローする | ふぉろーする | Same word Bluesky/X already uses; rabble is a Bluesky-integrated app, so this is what the audience already types. |
| Plus / Pro | Plus / Pro | — | Product/plan names, kept in Latin script and untranslated, the same way the "Rabble" brand name is — not yet shipped in the web app as of this issue, but reserved here so Android/iOS/future billing work doesn't invent a second name. |
| moderator | モデレーター | もでれーたー | Standard loanword for the role across moderated platforms; reserved here (issue #459) so the Android/iOS follow-up issues don't invent a second name. |

## Conventions beyond single terms

- Dates and times are never hand-translated: they're formatted with `Intl`
  in the active locale (`src/lib/format.ts`), so a show's start time reads
  as `12月4日(木) 21:00`, not a word-for-word rendering of the English string.
- Error codes an API client parses (not shown to a person) stay English;
  only the message shown to a person is translated.
- User-written text (show titles and descriptions, profile names and bios)
  is never translated — only the app's own interface strings are.
- The brand name "Rabble" is never translated or transliterated.
