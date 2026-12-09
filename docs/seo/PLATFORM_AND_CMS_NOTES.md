# Platform & CMS Implementation Notes

These are implementation guardrails, not a substitute for the current official platform documentation.

## WordPress
- Inspect theme, child theme, plugins, page builder, cache/CDN, permalink rules and hosting.
- Identify the single source controlling titles, descriptions, canonicals, robots, XML sitemaps and schema. Avoid duplicate SEO plugins or overlapping schema generators.
- Review indexation for categories, tags, author archives, date archives, attachment pages, search pages, pagination and custom post types.
- Confirm staging is protected and production indexation is correct.
- Check redirects before changing slugs/permalinks.
- Test cache purge and rendered output after updates.
- Use a child theme or maintainable custom plugin/snippet rather than editing vendor files.
- Back up database/files before bulk metadata, permalink, redirect or template changes.

## Shopify
- Review product, collection, page, blog, variant and filter URL patterns.
- Inspect canonical tags, pagination, faceted navigation, duplicate collection paths and app-generated content.
- Avoid indexing thin filter combinations without distinct value.
- Ensure product availability, price, currency and variant data match structured data and visible page.
- Review theme rendering, app scripts, checkout tracking and redirects.
- Do not change product handles at scale without a redirect map.

## WooCommerce
- Review product/category/tag archives, attributes, variations, filters and pagination.
- Check product schema source conflicts between WooCommerce, SEO plugin and theme.
- Ensure price, stock, currency, shipping and product identifiers are accurate.
- Keep cart, checkout, account and internal search pages out of indexation where appropriate.
- Test product variations and canonical behaviour.

## JavaScript frameworks / headless
- Decide SSR/SSG/ISR/CSR per route and freshness needs.
- Ensure critical content and metadata render for crawlers and users.
- Use stable canonical URLs, server status codes and crawlable links.
- Test hydration, client navigation, pagination and dynamic content.
- Avoid metadata that changes only after user interaction.
- Validate generated sitemap, robots and structured data at deployment.

## CMS implementation sign-off
For every change record the system, plugin/theme/version, file/config touched, staging URL, test evidence, rollback and production approval status.
