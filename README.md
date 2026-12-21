# Fund NAV feed

Independent, on-demand publication of fund NAVs from the Fidelity and Vanguard public data sources, using GitHub-hosted Ubuntu runners. ISINs are supplied by the caller. The service resolves Vanguard's internal product identifier from its official catalog and verifies the returned ISIN and currency using its GraphQL API. It supports the share classes available from those providers and returns their actual currency.

## Read a NAV by ISIN

```text
GET https://raw.githubusercontent.com/jdev7/fund-nav-feed/main/nav/<ISIN>.json
```

The cached snapshot is publicly readable. To read the most recent published revision without relying on the raw CDN, use the GitHub API:

```text
GET https://api.github.com/repos/jdev7/fund-nav-feed/contents/nav/<ISIN>.json?ref=main
Accept: application/vnd.github.raw+json
```

The snapshot contains `isin`, `runId`, `runAttempt`, `completedAt`, `status`, `quote`, and `attempts`. The `quote` object has `price`, `currency`, `asOf` (valuation date), `retrievedAt` (successful provider retrieval), and `source`. It is `null` until a valid quotation is found. Status is `ok`, `unavailable`, `older`, or `currency_mismatch`. Failed or regressing responses preserve the last valid quote and timestamp. Consumers must assess freshness from the quote itself and verify the currency they require. A 404 means the ISIN has not been published yet.

## Refresh on demand

GitHub Actions is a job runner. The workflow is manual, with no scheduled runs. From GitHub, select **Actions → Refresh official NAV → Run workflow** on `main` and enter an ISIN, or use:

```bash
gh workflow run refresh-nav.yml --repo jdev7/fund-nav-feed --ref main -f isins=IE0007987708
```

For an API client:

```http
POST /repos/jdev7/fund-nav-feed/actions/workflows/refresh-nav.yml/dispatches
Authorization: Bearer <repository-scoped-token>
Content-Type: application/json

{"ref":"main","inputs":{"isins":"IE0007987708"}}
```

Supply a fine-grained token limited to this repository with **Actions: Read and write** and **Contents: Read-only**. The `isins` input accepts a single ISIN or a comma-separated batch of up to ten. The dispatch API returns the run ID. Poll `GET /repos/jdev7/fund-nav-feed/actions/runs/{run_id}` until the run completes. The workflow publishes all requested JSON files in one commit before reporting completion. Read the file for each requested ISIN and match its `runId` and `runAttempt` to the completed run; a later run may already have published a newer snapshot. Keep the existing quote visible while the workflow is running and bound the client's wait. If a timeout occurs, the client can retrieve the result on a subsequent request.

Only public ISINs and quotations are submitted to the workflow; no spreadsheet credentials or financial holdings are required. The ephemeral built-in `GITHUB_TOKEN` writes only to this repository. Requests and results in this public repository are publicly visible.

GitHub-hosted standard runners in public repositories have no included-compute charge. The runner is only allocated when a workflow is requested. [Workflow API](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event) · [Billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)

## Code and tests

- `providers.mjs` retrieves and validates official data, using regional fallback and dynamic Vanguard catalog lookup.
- `refresh.mjs` validates input, invokes the providers and preserves prior quotes in the corresponding per-ISIN snapshots.
- `.github/workflows/refresh-nav.yml` orchestrates checkout, fetch and publication. It contains no provider code or configured ISINs.
- `node --test refresh.test.mjs` verifies input validation, catalog extraction and preservation of valid quotes on failures or regressing dates.

Sources: [Vanguard product catalog (Spain)](https://www.es.vanguard/profesionales/producto), [Vanguard product catalog (Ireland)](https://www.ie.vanguard/products), [Fidelity Spain](https://www.fondosfidelity.es/).
