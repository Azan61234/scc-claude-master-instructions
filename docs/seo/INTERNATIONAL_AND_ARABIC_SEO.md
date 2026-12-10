# International, Arabic & RTL SEO Standards

## Market and language strategy
- Define target country/region, audience, language, dialect, search engines, currency, service availability and conversion path before keyword research.
- Use native-language research and review; do not translate English keywords literally and assume search intent is equivalent.
- Decide whether content requires Modern Standard Arabic (MSA), a regional dialect, English or a deliberate bilingual experience. Match audience and query intent.
- Use separate, crawlable URLs for distinct language/region variants where appropriate. Choose a consistent structure (subdirectory, subdomain or country domain) based on operations and maintainability.
- Implement reciprocal hreflang annotations with valid language/region codes, self-references and indexable canonical targets. Do not use hreflang as a substitute for translation or localisation.
- Use visible language selectors and allow users/crawlers to reach every variant; avoid forced IP/language redirects.

## Arabic content and query research
- Research Arabic queries in native script and actual regional vocabulary. Record MSA and relevant dialect variants separately.
- Account for spelling variation, hamza forms, alif/yaa variants, taa marbuta, Arabic/Western numerals, transliteration and mixed Arabic-English terms. Normalise only for analysis; preserve natural user-facing spelling.
- Map each query to the intent and language of the page. Avoid stuffing alternate spellings or transliterations into copy.
- Localise service names, examples, currency, measurements, dates, contact details, legal notices and trust signals.
- Use a fluent native-language editor for meaning, cultural suitability and factual review. Machine translation alone is not publication approval.

## RTL implementation and QA
- Set the correct document language and direction, e.g. `<html lang="ar" dir="rtl">`, for Arabic-first pages.
- Prefer CSS logical properties (`margin-inline-start`, `padding-inline-end`, `text-align: start`) over hard-coded left/right values.
- Use `dir="auto"` for user-generated or mixed-direction snippets when appropriate. Isolate Latin URLs, email addresses, phone numbers, SKUs and code with `bdi` or `dir="ltr"` to prevent bidi corruption.
- Test punctuation, parentheses, numbers, currency, phone numbers, forms, validation messages, menus, tables, breadcrumbs, icons, carousels and mixed Arabic/English text.
- Do not mirror logos, brand marks, product imagery, maps or directional symbols automatically. Mirror only interface controls whose meaning requires it.
- Check Arabic-capable fonts, glyph coverage, line height, wrapping, ligatures, weights and fallback behaviour across target devices.
- Ensure accessible reading order and keyboard focus order; visual RTL alignment must not reverse semantic DOM order incorrectly.

## Metadata, schema and technical controls
- Write natural, unique titles and descriptions in the page language. Keep brand and service names consistent.
- Use valid language-specific visible content and accurate structured data. Schema values must match the page language/content and actual business facts.
- Keep canonicals self-referential per language URL unless a documented reason dictates otherwise. Do not canonicalise all translations to the default language.
- Validate hreflang clusters, sitemap entries, redirects, rendered HTML, structured data and mobile RTL behaviour after changes.
- Monitor Search Console properties and performance by country, page and query language where data permits.

## Acceptance checklist
- [ ] Target market, language and dialect documented.
- [ ] Native keyword and intent research completed.
- [ ] Human native-language review completed.
- [ ] URL, canonical and hreflang implementation validated.
- [ ] RTL layout, mixed-direction text and accessibility tested on mobile and desktop.
- [ ] Metadata and structured data match visible page content.
- [ ] Conversion, forms, phone/email links and analytics tested.
