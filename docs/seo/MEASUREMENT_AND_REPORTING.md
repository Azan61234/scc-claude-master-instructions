# SEO Measurement, Analytics & Reporting

## 1. Measurement design
Define business outcomes before choosing SEO metrics. Map each journey:
search impression → click → landing page → meaningful engagement → lead/order → qualified outcome/revenue.

## 2. Core sources
- Google Search Console: search visibility, queries, pages, clicks, impressions, CTR, average position, indexing and enhancements.
- Bing Webmaster Tools: Bing search performance, crawl/index diagnostics and available AI/grounding insights.
- GA4 or equivalent: sessions, landing pages, events, key events and ecommerce.
- CRM/call tracking/booking/order system: lead quality, sales, revenue and offline outcomes.
- Server/CDN logs: crawler requests, status codes, response times and access patterns.
- GBP performance: profile interactions and local discovery metrics where available.

Record access limitations, retention, consent, sampling, attribution and data latency.

## 3. Metric definitions
- **Impressions:** reported appearances under the platform's reporting definition; not necessarily unique people or demand.
- **Clicks:** clicks reported by the search platform; not equivalent to sessions.
- **CTR:** clicks divided by impressions for the same filters and grouping.
- **Average position:** aggregated position metric; highly affected by query/page/device/country mix.
- **Organic sessions:** analytics sessions attributed to organic sources under the analytics platform's attribution rules.
- **Conversions/key events:** only meaningful if events are correctly configured and deduplicated.
- **Qualified leads/revenue:** reconcile with CRM or transaction systems where possible.

Never compare mismatched date ranges, filters, search types or attribution definitions.

## 4. Segmentation
Report by:
- Brand vs non-brand
- Query cluster and intent
- Landing page/template
- Country, region and language
- Device
- New vs returning users where meaningful
- Local vs non-local intent
- Product/service category
- Organic vs paid vs referral
- Lead type, quality and revenue where available

## 5. Diagnostic patterns
- Impressions rise, clicks flat: inspect ranking mix, SERP layout, intent and CTR.
- Clicks rise, leads flat: inspect landing-page relevance, UX, tracking and lead quality.
- Position improves, clicks decline: inspect query mix, seasonality and SERP features before concluding loss.
- Indexed pages decline: inspect canonical/noindex/robots/status changes and Search Console evidence.
- Organic sessions disagree with clicks: check consent, analytics tags, redirects, attribution and time zones.
These are diagnostic hypotheses, not automatic conclusions.

## 6. Reporting cadence
- Weekly: critical errors, releases, indexation incidents and priority actions.
- Monthly: query/page trends, conversions, content progress and roadmap.
- Quarterly: strategy, market changes, technical debt, topical authority and commercial ROI.

## 7. Report template
Include date range, comparison, sources, filters, methodology, executive summary, outcomes, wins/losses, pages/queries, technical health, conversion/revenue, work completed, limitations, recommendations, owners and next review date.

## 8. Experiments
For tests document hypothesis, target pages, change, expected metric, guardrails, sample/time considerations, start/end dates and decision rule. Avoid claiming causation from uncontrolled before/after changes. Record concurrent releases, seasonality, algorithm updates and market events.
