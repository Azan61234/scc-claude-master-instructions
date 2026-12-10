# Technical SEO — Detailed Execution Standard

## 1. Discovery and crawl setup
Record domain variants, protocol, preferred host, sitemap locations, robots.txt, CMS/framework, CDN, authentication constraints, crawl scope, user agent, rendering mode, rate limits and crawl date. Crawl desktop and mobile/rendered views where useful. Exclude staging, private, search-result and infinite URL spaces unless specifically under investigation.

## 2. Status codes and redirects
- Important indexable pages should normally return 200.
- Use 301/308 for permanent moves and 302/307 for temporary moves when appropriate.
- Avoid redirect chains, loops and irrelevant redirects to the homepage.
- Removed content should return an accurate 404/410 or redirect to a genuinely equivalent replacement.
- Detect soft 404s, internal links to redirects, broken assets and mixed protocol links.
- Create a one-to-one legacy URL mapping for migrations and monitor old URLs after launch.

## 3. Crawlability and indexability
For each URL determine:
- Is it discoverable through crawlable links or sitemap?
- Can the intended crawler fetch it?
- Does the server return the expected response?
- Is rendering successful?
- Is a noindex directive present in HTML or HTTP headers?
- Is robots.txt blocking crawling?
- Is canonical consistent with intended indexation?
- Does the URL appear in the index or URL Inspection evidence?
- Is the page useful and unique enough to warrant indexation?

Keep these states separate: discovered, crawled, rendered, indexed, eligible, ranking and receiving clicks. One does not prove another.

## 4. Robots and sitemap
- Validate robots.txt syntax and user-agent-specific rules.
- Do not block critical CSS/JS or pages whose content must be rendered.
- Do not use robots.txt to deindex a URL; use appropriate noindex/access control.
- Ensure XML sitemaps contain canonical, indexable, successful URLs only.
- Split large sitemaps where required and use sitemap indexes appropriately.
- Use accurate lastmod values based on meaningful changes; never update every URL artificially.
- Submit sitemap through webmaster tools and monitor processing/errors.
- Remove redirected, noindex, canonicalised-away, 404 and non-canonical URLs.

## 5. Canonicalisation and duplication
Inspect:
- www/non-www and HTTP/HTTPS
- trailing slash and case variants
- query parameters, tracking codes, filters and sorting
- printer/amp/mobile variants if any
- pagination and syndicated content
- product variants and category paths
- trailing index files and duplicate CMS routes

Canonical tags are hints, not absolute commands. Align redirects, internal links, sitemap URLs, hreflang and canonicals. Never canonicalise unrelated pages simply to consolidate them.

## 6. Architecture and internal links
- Keep navigation understandable and crawlable.
- Important commercial pages should have meaningful internal links.
- Use descriptive anchor text naturally; avoid repetitive exact-match anchors.
- Build topic hubs and contextual links where they help users.
- Find orphan pages and excessive click depth.
- Do not create giant footer link blocks solely for keywords.
- Breadcrumbs should reflect real hierarchy and help navigation.

## 7. JavaScript and rendering
Check server response, rendered DOM and rendered text. Ensure primary content, links, titles, metadata, canonical and structured data are available to search systems. Test client-side routing, hydration, lazy-loaded content, infinite scroll, blocked resources and interaction-dependent content. Provide crawlable pagination or links where necessary. Follow framework-specific SEO documentation.

## 8. Mobile and performance
Measure representative templates and real-user data when available. Review LCP, INP and CLS, image sizing, font loading, script cost, third-party tags, caching, compression, server response, layout shifts and mobile usability. Do not treat a single Lighthouse score as proof of ranking performance. Record field vs lab data, sample size, device and test conditions.

## 9. International SEO

For Arabic, multilingual and RTL projects, also load [International, Arabic & RTL SEO](INTERNATIONAL_AND_ARABIC_SEO.md).
When targeting multiple languages/regions:
- Use separate, crawlable URLs for language variants where appropriate.
- Implement reciprocal, valid hreflang clusters and self-references.
- Use correct language/region codes and canonical relationships.
- Provide visible language selectors.
- Avoid automatic forced redirects that prevent users/crawlers from accessing variants.
- Translate meaning, service facts, currency, legal notices and local references—not only keywords.
- Ensure every hreflang target is indexable and returns successfully.

## 10. Security and site integrity
Check HTTPS, mixed content, malware warnings, hacked pages, injected links, spam URLs, exposed staging sites, accidental indexation of private content, unsafe file uploads and unexpected redirects. Escalate security incidents before SEO clean-up.

## 11. Migration protocol
Before a redesign/domain/CMS migration:
1. Crawl and export old URLs.
2. Record organic landing pages, backlinks and conversions.
3. Map each old URL to the closest relevant new URL.
4. Preserve content and metadata where appropriate.
5. Prepare redirects, canonicals, internal links, sitemaps and hreflang.
6. Test staging with authentication and noindex controls.
7. Obtain launch approval.
8. Validate live status, redirects, canonicals, robots, sitemap and analytics.
9. Monitor Search Console, logs, traffic and conversions closely.
10. Fix unexpected 404s, loops, lost content and indexation issues.

## 12. Technical issue record
For every issue include ID, affected URL/template, evidence, expected behaviour, actual behaviour, impact, severity, scale, root cause if known, fix, owner, effort, dependencies, rollback and verification method.
