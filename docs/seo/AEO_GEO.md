# Answer Engine Optimisation (AEO) & Generative Engine Optimisation (GEO)

## 1. Scope and realistic expectations
AEO/GEO describes practices intended to make information useful, discoverable, interpretable and attributable in answer engines and generative search experiences. The terms are not standardised ranking disciplines with a universal score. No agency can guarantee citation, mention, answer inclusion or traffic.

Google's current public guidance states that foundational SEO practices remain relevant for its AI search experiences; pages need to meet normal technical eligibility and quality expectations. Bing documents that its search crawling/indexing foundations also support Copilot grounding/citations. Other platforms have distinct retrieval and crawler behaviour.

## 2. Content that can be retrieved and cited
- Publish accessible, crawlable pages with useful internal links.
- Make the central answer explicit, accurate and easy to locate.
- Provide sufficient context so statements are not misleading when extracted.
- Use descriptive headings and clear section boundaries.
- Define uncommon terms and acronyms.
- State dates, geographic scope, units, qualifications and limitations.
- Attribute claims and link to original evidence.
- Distinguish facts, estimates, opinions and recommendations.
- Provide original research, firsthand experience, transparent methodology, case studies or data where genuinely available.
- Maintain stable URLs and update facts when they change.
- Keep important information in text, not exclusively in images, scripts or gated interactions.
- Ensure brand identity, authorship and contact details are consistent.

## 3. Answer-ready page design
For relevant informational sections:
1. State the direct answer in a concise opening.
2. Explain the reasoning and context.
3. Provide steps, conditions or examples.
4. State exceptions, caveats and when professional help is needed.
5. Cite authoritative sources.
6. Link to the relevant service/product or deeper guide without forcing a sales pitch.

Use question headings when they match real user language. Do not turn every heading into a question. Do not add FAQs just to chase rich results; FAQ rich-result availability is limited and changes over time.

## 4. Entity clarity
Establish consistent entity descriptions for:
- Organisation/brand and legal identity
- People and authors, where relevant
- Products and services
- Physical locations and genuine service areas
- Named methods, credentials, projects and original resources

Use accurate About, Contact, author, service, product and policy pages. Link relevant profiles and authoritative references. Do not invent a knowledge panel strategy, Wikidata entry, awards or third-party endorsements.

## 5. Crawler controls
Review robots.txt, CDN/WAF rules, authentication, rate limits, user-agent handling and server responses. Distinguish:
- Search/indexing crawlers
- AI search/retrieval crawlers
- Model-training crawlers
- User-triggered fetchers and other agents

For OpenAI, OAI-SearchBot relates to ChatGPT search discovery; GPTBot relates to potential model-training crawling. Their controls are independent. Review current provider documentation and business/privacy requirements before changing access. Allowing a crawler does not guarantee retrieval or citation. Blocking one does not necessarily remove content already available elsewhere.

Do not assume every AI system uses the same user agent or honours every robots directive identically. Verify provider-specific current documentation.

## 6. AI-generated content quality
AI may assist research, outlines, transformation and editing. Human review must verify every material factual claim, source, statistic, price, legal statement, author credential, schema property and image alt text. Add genuine expertise and value. Do not publish bulk pages with little original value, fabricated first-hand experience or unreviewed hallucinations.

## 7. Measurement methodology
Build a controlled prompt/query set:
- Real audience questions and buying scenarios
- Different intent stages and locations
- Brand and non-brand queries
- Competitor comparisons only when relevant
- Multiple runs/dates to observe variability

Record platform, product/mode, date/time, locale, language, exact prompt, output, cited domains/URLs, brand mention, citation position/context, factual correctness and whether the source page was actually cited. Do not present a handful of manual prompts as statistically representative.

Track:
- Referral traffic from identifiable AI platforms
- Landing pages, engaged sessions and conversions
- Server logs/user-agent visits where reliably identified
- Search Console/Bing performance where available
- Citation/mention observations from a repeatable sample
- Qualified leads/revenue, not mentions alone

Do not imply that direct traffic, unattributed traffic or bot visits prove AI citations.

## 8. Technical checks
- Verify relevant AI/search bots are not unintentionally blocked by robots, CDN or WAF.
- Ensure page content is accessible and readable.
- Check rendered text and stable URLs.
- Confirm page indexing eligibility where platform documentation requires it.
- Ensure citations and structured data point to accurate, visible content.
- Monitor bot access without exposing personal data or over-interpreting user agents.

## 9. Disallowed GEO myths
Do not claim that:
- A specific word count guarantees citations.
- Repeating an answer in a special format guarantees retrieval.
- FAQ schema or HowTo schema guarantees AI answers.
- llms.txt is a universal requirement or ranking factor.
- A proprietary “AI score” predicts citations without validated methodology.
- Keyword stuffing, fake authority pages or mass-produced Q&A pages improve trust.
- One platform's crawler setting controls every AI system.
