# MOTI Tips — Stock Fundamental Analysis Implementation Plan

## Goal

Add a research-first Fundamental Analysis workspace to the existing MOTI Tips module. A user can search an NSE/BSE-listed company, inspect verified financial and ownership metrics, understand material risks in Marathi, and save the company to a watchlist.

This feature is informational. It must not present a score as a buy/sell instruction or imply guaranteed returns.

## Current application context

- Frontend: React 19 + TypeScript + Vite.
- Existing screen: `src/views/MotiTipsView.tsx`.
- Existing navigation already exposes the `motiTips` tab.
- Backend: Express in `server.ts`; the app also has Cloudflare-related modules.
- Existing MOTI Tips functionality is primarily a technical scanner / watchlist / investment ledger. Fundamental analysis should be added as a clearly separated tab or sub-view, without changing the current scanner behavior.
- Do not put provider API secrets in browser code or localStorage.

## User experience

### MOTI Tips sections

1. **Technical Scanner** — keep the current screen and behavior.
2. **Fundamental Analysis** — new search and company report.
3. **Fundamental Watchlist** — saved symbols and changed-metric alerts (later phase).

### Search flow

- Search by NSE symbol, BSE code, or company name.
- Show exchange, symbol, company name, sector, market-cap category, and latest available financial period.
- Disambiguate duplicate company names and exchange listings.
- Show a clear data timestamp and source for every data group.
- If a metric is missing or stale, show “डेटा उपलब्ध नाही” / “डेटा जुना आहे”; never silently fill with estimates.

### Company report

**A. Overview**
- Market cap, price (if a licensed/current quote source is connected), 52-week range, sector, listing exchange.
- Market-cap band should be derived from a configurable classification table and labelled with its effective date. Do not hard-code a universal small/mid/large-cap definition.

**B. Growth**
- Revenue and operating-profit growth: quarterly, annual, and 3-year / 5-year CAGR where enough history exists.
- PAT growth, with exceptional items and other income separately visible.
- Flag inconsistent or negative growth rather than forcing a positive score.

**C. Profitability and efficiency**
- ROE, ROCE, operating margin, net margin.
- Show formula, period, and whether values are consolidated or standalone.
- For banks/NBFCs, use sector-appropriate metrics instead of treating industrial-company ratios as universal.

**D. Balance sheet and cash flow**
- Debt/equity, interest coverage, net debt where available.
- Operating cash flow, free cash flow, and cash conversion.
- Flag profit growth that is not supported by operating cash flow.

**E. Promoter and governance**
- Promoter holding, change in holding, pledged percentage, and change in pledge.
- Separate “pledge as % of promoter holding” from “pledged shares as % of total equity”; label the denominator explicitly.
- Show source and reporting date; flag missing or delayed disclosures.

**F. Valuation**
- P/E, P/B, EV/EBITDA and dividend yield where meaningful.
- Compare with sector peers only when peer data uses compatible periods and accounting bases.
- Low P/E or P/B must never be treated as proof that a stock is cheap; add an earnings-quality and risk context.

**G. Risk panel**
- Concentration / liquidity warning for very small market caps or low trading value, if reliable volume data exists.
- High promoter pledge, deteriorating cash flow, rising leverage, falling margins, repeated losses, auditor qualifications, and related-party / governance disclosures where data is available.
- Each alert must state the observed metric, threshold/rule, period, and source.

## Scoring model (explainable, versioned)

Initial proposed weights (must be calibrated and reviewed before public use):

| Category | Weight |
| --- | ---: |
| Growth and consistency | 20 |
| Profitability and returns | 15 |
| Debt and interest servicing | 15 |
| Cash-flow quality | 15 |
| Promoter / governance | 15 |
| Valuation context | 10 |
| Business / sector quality | 10 |
| **Total** | **100** |

Rules:
- Score only when required data coverage is sufficient; otherwise show “Insufficient data” with coverage percentage.
- Keep sector-specific scoring profiles (e.g. banks, NBFCs, insurers, manufacturing, IT).
- Penalize missing / stale disclosures through a visible data-quality indicator, not by silently treating missing values as zero.
- Display category contributions and plain-language reasons so the score is auditable.
- Version the scoring rules (e.g. `fundamental-v1`) and store the version with every saved analysis.
- Use separate outputs: Fundamental Quality Score and Risk Flags. Do not compress every risk into one opaque number.
- Never label a score “safe”, “guaranteed”, “sure shot”, or an automatic buy/sell signal.

## Data architecture

### Provider abstraction

Create a provider interface so the application is not locked to one vendor:

- `searchCompanies(query)`
- `getCompanyProfile(exchange, symbol)`
- `getFinancialStatements(companyId, periods)`
- `getRatios(companyId, period)`
- `getShareholding(companyId, period)`
- `getCorporateActions(companyId, from, to)`
- `getQuote(companyId)` (only if the provider contract permits current quotes)

Provider selection must be based on licensing, permitted redistribution, coverage, refresh frequency, and cost. Do not scrape Screener/NSE/BSE pages or bypass rate limits / access controls. Use official exchange disclosures and a licensed market-data provider where required.

### Backend endpoints (proposed)

- `GET /api/fundamentals/search?q=`
- `GET /api/fundamentals/company/:exchange/:symbol`
- `GET /api/fundamentals/company/:exchange/:symbol/financials`
- `GET /api/fundamentals/company/:exchange/:symbol/shareholding`
- `GET /api/fundamentals/company/:exchange/:symbol/analysis`

Backend requirements:
- Validate and normalize exchange and symbol.
- Apply provider timeouts, bounded retries, and rate limits.
- Cache by company + period + provider version; expose `asOf`, `periodEnd`, `source`, and `stale` metadata.
- Validate numeric fields and reject malformed provider responses.
- Keep API keys in server environment variables / secret store.
- Never send provider credentials to the client.
- Return structured “unavailable” states instead of fake or stale values.

### Suggested normalized data model

- `Company`: id, exchange, symbol, name, sector, industry, identifiers.
- `FinancialPeriod`: companyId, periodType, periodEnd, basis (consolidated/standalone), currency.
- `FinancialMetric`: periodId, metricKey, value, unit, source, reportedAt.
- `ShareholdingSnapshot`: companyId, periodEnd, promoterPct, pledgedPromoterPct, pledgedEquityPct, source.
- `AnalysisSnapshot`: companyId, asOf, scoringVersion, qualityScore, coveragePct, categoryScores, riskFlags, sourceRefs.
- `WatchlistItem`: userId, companyId, createdAt, alertPreferences.

For the first release, use the repository's existing persistence conventions after reviewing the current storage and Cloudflare schema. Do not add a second database without a migration plan.

## Frontend components

Proposed components under `src/components/fundamentals/`:
- `CompanySearch.tsx`
- `FundamentalOverviewCards.tsx`
- `FinancialTrendTable.tsx`
- `ProfitabilityPanel.tsx`
- `BalanceSheetCashFlowPanel.tsx`
- `PromoterGovernancePanel.tsx`
- `ValuationPanel.tsx`
- `RiskFlagsPanel.tsx`
- `FundamentalScoreCard.tsx`
- `DataSourceStamp.tsx`

Proposed service:
- `src/services/fundamentalsService.ts` — typed client for backend endpoints.

Keep components mobile-first and consistent with the existing dark MOTI Finova design. Use accessible labels, loading states, empty states, retry states, and visible stale-data notices.

## Delivery phases

### Phase 0 — data-source and schema decision
- Inspect current Cloudflare / storage architecture.
- Choose a licensed source and confirm permitted use.
- Define field mapping, refresh policy, and source attribution.
- Add fixtures for unit tests.

### Phase 1 — search + company profile
- Add Fundamental Analysis tab inside MOTI Tips.
- Implement company search, disambiguation, profile, and data timestamps.
- No scoring until the data is validated.

### Phase 2 — financial statements and ratios
- Add annual / quarterly trends, ROE, ROCE, margins, leverage, and cash flow.
- Clearly distinguish consolidated from standalone data.
- Add sector-specific metric visibility.

### Phase 3 — promoter / governance and risk flags
- Add holding and pledge snapshots.
- Add explainable rules and source-linked alerts.
- Add tests for denominators, stale data, and missing disclosures.

### Phase 4 — explainable scoring
- Add versioned score engine, coverage indicator, category contributions, and sector profiles.
- Validate scores against a manually reviewed company sample before enabling by default.

### Phase 5 — watchlist and alerts
- Save companies to watchlist.
- Alert only on material, source-confirmed changes.
- Add notification preferences and deduplication.

## Test plan

- Unit tests for CAGR, margins, ROE, ROCE, debt/equity, interest coverage, cash conversion, and score normalization.
- Edge cases: zero / negative denominator, missing periods, restated results, split / bonus-adjusted data, stale data, duplicate symbols, and consolidated vs standalone mismatch.
- Sector tests for banks / NBFCs vs non-financial companies.
- API tests for provider timeout, rate limiting, malformed responses, and cache behavior.
- UI tests for search, empty results, stale data, missing metrics, and mobile layout.
- No fabricated sample data in production paths.

## Acceptance criteria for first usable release

1. User can search a listed company by symbol or name.
2. Report identifies exchange, company, sector, period, source, and data freshness.
3. At least three years of financial trend data is shown when provider coverage allows.
4. Promoter pledge denominator is explicit.
5. Missing / stale values are visibly marked.
6. Risk flags include reasons and source timestamps.
7. Score is hidden when coverage is insufficient and is never presented as a buy/sell recommendation.
8. Existing Technical Scanner, watchlist, and ledger behavior remains unchanged.

## Open implementation dependency

The first coding milestone should not begin until a data provider and its licensing / API access are confirmed. The UI and scoring engine can be developed against typed fixtures, but live company analysis must not be represented as real until a verified provider is connected.
