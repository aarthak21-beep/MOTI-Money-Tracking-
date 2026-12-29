# MOTI Tips — Fundamental Data Provider Evaluation

Date reviewed: 2026-12-29

## Recommendation

Use a provider-neutral backend adapter. For the first private integration spike, evaluate DalalOS first because its documented NSE/BSE coverage explicitly includes financial statements, quarterly shareholding, promoter pledge, corporate filings, and response metadata (`source`, `as_of`, `stale`). Do not treat this evaluation as approval for public display or production redistribution.

## Candidate comparison

| Provider | Documented strengths | Important limits / checks |
| --- | --- | --- |
| DalalOS | NSE/BSE financials, shareholding, promoter pledge, filings, corporate actions, EOD prices; REST and MCP; source/as-of/stale metadata. | Free REST tier is described as integration testing. Public display rights are restricted; Business+ public display is limited to filings data. Confirm written rights for any MOTI deployment and displayed fields. EOD only; no live ticks. |
| Upstox Company Fundamentals API | Profile, balance sheet, cash flow, income statement, share holdings, ratios, corporate actions, competitors; consolidated and standalone statement support. | Requires developer app/auth and ISIN mapping. Current documentation does not list promoter pledge in the announced fundamentals endpoints; verify access, rate limits, and display rights before selection. |
| Fincrux | NSE/BSE financials, quarterly results, P&L, balance sheet, cash flow, ratios, shareholding, historical market data; Node SDK; free Hobby plan. | Free Hobby plan is limited to 5 API calls/day. Public redistribution/display rights and detailed pledge coverage need written confirmation before using in MOTI. |

## Useful source links

- DalalOS API overview: https://dalalos.in/data-api
- DalalOS pricing and display rights: https://dalalos.in/pricing
- Upstox Fundamentals API: https://upstox.com/developer/api-documentation/fundamentals/
- Fincrux API and coverage: https://fincrux.org/
- Fincrux pricing: https://fincrux.org/pricing

## Decision gates before production

1. Confirm whether MOTI is strictly a private, single-user tool or a public/multi-user product.
2. Obtain the provider's written confirmation of the intended use, user count, caching, retention, and display/redistribution rights.
3. Confirm that promoter pledge is available with an explicit denominator and filing period.
4. Confirm historical annual and quarterly financial coverage for small-cap and micro-cap companies, not only large caps.
5. Verify consolidated vs standalone statement behavior, restatements, stale-data metadata, and corporate-action adjustments.
6. Confirm rate limits, pricing, API-key rotation, support, and service availability.

## Implementation approach

- Keep provider credentials on the server / Cloudflare secret store only.
- Implement a typed provider adapter and normalized internal schema.
- Add contract tests with sanitized fixtures before live credentials are available.
- Cache by company, period, basis, and provider version; preserve source and timestamp metadata.
- Never fabricate data when an endpoint is unavailable.
- Hide any metric the selected provider does not supply; show a clear unavailable label.
- Do not show a Fundamental Score unless required metrics and data freshness meet the configured coverage threshold.
- Do not make a buy/sell recommendation from the score.

## Current status

Provider is shortlisted, not yet approved for production. No API key has been connected. Next engineering step: implement the provider-neutral backend contract and a Fundamental Analysis UI shell using explicit unavailable/loading states. Live values must remain disabled until licensing, credentials, and data mapping are verified.
