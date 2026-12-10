# Changelog

## 1.5.6 (The request timeout covers the response body)

Bug fix. `LOB_REQUEST_TIMEOUT_MS` now bounds the whole request, from sending
it to reading the last byte of the response body.

- `fetch()` resolves as soon as the response headers arrive, and the client
  cleared its timeout timer at that point, before reading the body. A server
  that sent headers and then stalled the body left the call waiting forever
  instead of failing with `LobTimeoutError`. For a billable create that meant
  the caller never learned the outcome at all.
- The timer now stays armed until the body has been read and is cleared on
  every path: success, an HTTP error, a failed connection and a failed body
  read. A stall in either phase surfaces as the same `LobTimeoutError` (path
  and configured ms), which the dispatch verdict already reports as
  `indeterminate`. 1.5.0's note that the timeout fires "including during the
  response-body read" is true from this release on.
- Unchanged: request routing, the idempotency-key assertion, error mapping
  (`LobApiError` with status, code and request id), JSON parsing and the
  dispatch verdicts.
- `tests/unit/body-read-timeout.test.ts` runs the client against a fake server
  on 127.0.0.1: a body that stalls after its headers, a server that never
  answers, a complete response, an HTTP error, a connection dropped mid-body
  and a refused connection.

## 1.5.5 (zod 4 and MCP SDK 1.32.2)

Dependency update. zod 3 has no release patched for GHSA-mrhx-c7xc-m3w5, so
zod is now `^4.6.7`, and the MCP SDK floor is `^1.32.2`.

- Request bodies: for the same tool arguments, every request sent to Lob is
  byte-for-byte what 1.5.4 sent, defaults and omitted fields included.
- Two kinds of input that were accepted are now refused before anything is
  sent: a number that is not finite (JSON `1e999`, which was sent as `null`),
  and an integer outside +-(2^53 - 1), such as a `quantity` or a
  `check_number` (JSON had already rounded it, so the number sent was not the
  number given).
- Tool surface: the same 78 tools with the same names, descriptions, required
  fields, enums and string bounds. The input schemas inline repeated parts
  instead of using `$ref`, drop the top-level `additionalProperties: false`
  (unknown keys were and still are stripped), state `propertyNames` on record
  fields, publish the email pattern that was already enforced, and give
  integer fields the safe-integer range.
- Refusals use zod 4's wording. A refused `to` or `from` address, a creative's
  `from` and a letter's `return_envelope` say what to change (for example
  `address_line1: Invalid input: expected string, received undefined`), where
  zod 4 alone says only `Invalid input`. `tests/unit/union-error.test.ts` pins
  that wording.

## 1.5.4 (Proof-wait hardening)

Follow-up to 1.5.3's proof wait, from a review of that release.

- A `429` or `408` on a poll is retried like a timeout or a `5xx`; only other
  `4xx` statuses end the wait at once. In 1.5.3 the rate limit the polling can
  itself provoke ended the wait and returned no url.
- A poll answer that is not an object carrying this proof's id is skipped, so
  an empty or non-JSON `200` can no longer throw and lose the preview's token.
- A proof that is already final without a url when created gets the same
  `render_note` as one that settles that way while polling.
- A wait under one second is reported in ms rather than as "0 s".
- README: `lob_resource_proofs_create` is listed among the tools that wait, with
  a note to keep the wait inside the client's tool-call timeout.

## 1.5.3 (Previews wait for the rendered proof)

`lob_postcards_preview`, `lob_letters_preview` and `lob_self_mailers_preview`
now return the RENDERED proof. Lob answers `POST /resource_proofs` at once
with `status: "processing"`, `url: null` and no thumbnails, and renders the
PDF a few seconds later; the previews used to return that first answer, so a
client saw no proof URL, and calling the preview again only created another
proof that had not rendered yet.

### Changed

- The three previews poll `GET /resource_proofs/{id}` (test key, never
  billed) once a second until the status leaves `processing`, for up to
  `LOB_PROOF_WAIT_MS` (new, default `30000`; `0` returns at once). A poll
  that fails is retried rather than failing the preview, because the proof
  already exists and the confirmation token is still worth issuing.
- A proof still rendering at the limit comes back with `render_pending: true`
  and a `render_note` naming `lob_resource_proofs_get` and the proof id. A 4xx
  on a poll ends the wait at once (it will not change on retry), and a proof
  that settles in a status other than `completed` without a url carries a
  `render_note` saying so.
- `lob_resource_proofs_create` waits the same way.

## 1.5.2 (Version reporting)

The MCP `serverInfo.version` and the outbound `User-Agent` now read the
package version from `package.json` when the server loads, so they can no
longer drift from the version that was published. 1.5.0 and 1.5.1 reported
1.4.0 in both places, because `src/version.ts` held a hand-maintained string.
`tests/unit/version.test.ts` pins the two together. No other change.

## 1.5.1 — 2026-08-17 (Documentation wording)

Doc-comment and changelog wording only. No functional change.

## 1.5.0 — 2026-08-17 (Exportable billable classification + shared flag parsing)

No behaviour change to the server's own gates - this release exists so a layer
in front of this server cannot disagree with them. A proxy enforcing its own
spend limit has to answer two questions this server had only answered privately:
is live mode on, and which tools cost money. Anything that re-implements those
answers will eventually disagree with this server, and the disagreement is
silent.

### Added

- **`src/env-flags.ts`** — `parseBool` (moved out of `env.ts`, behaviour
  unchanged) plus `isExplicitlyDisabled`, the vocabulary a fail-closed caller
  needs. A caller that re-implements the parse as `=== "true"` reads `1`,
  `TRUE`, `yes`, `on` and `" true"` as OFF while this server goes fully live, so
  its own guard never arms. One exported predicate removes the class of bug. `tests/unit/env-flags.test.ts` proves truthy ⟹ not-disabled across the
  spelling matrix.
- **`src/safety/billable.ts`** — `BILLABLE_TOOLS`, `BILLABLE_TOOL_NAMES` and
  `isBillableToolName()`: the same set `BILLABLE_POST_PATHS` describes, keyed by
  TOOL NAME so a layer that only sees the MCP wire can use it. A hand-copied
  list drifts: the inventory-order tools are billable without being mail, and
  are the two most easily left out of one.
- **`BILLABLE_POST_PATHS` is now exported** from `src/lob/client.ts` so the
  correspondence between paths and tools is machine-checkable.
- **A dispatch verdict on every error result.** `classifyErrorDispatch()` and
  `LOB_DISPATCH_META_KEY` (`src/lob/errors.ts`); `registerTool` attaches
  `_meta["com.lob.mcp/dispatch"]` = `"not_sent"` | `"indeterminate"` to any
  `isError` result. `not_sent` is a proof (one of our own pre-network guards,
  or a 4xx from Lob); everything else - a timeout, a 5xx, an unrecognised error
  - is `indeterminate`, because this server aborts its own request at
  `LOB_REQUEST_TIMEOUT_MS` **including during the response-body read**, so a
  create Lob has already accepted, billed and printed can surface here as an
  error. A caller that treats every error as "nothing was sent" will undercount
  spend exactly when Lob is slow. `tests/unit/dispatch.test.ts`.

### Changed

- **`buildPreviewCommit()` asserts its `baseName` is a known billable resource**
  and throws at registration time otherwise. A new billable tool that skips
  `BILLABLE_TOOLS` now fails at server boot instead of shipping invisible to
  external spend limits. `tests/unit/billable.test.ts` checks the paths/tools
  correspondence in both directions.

## 1.4.0 — 2026-07-16 (Fail-closed live-mutation gate)

A `live_` key present in the environment with `LOB_LIVE_MODE` unset (the
cautious-default posture) could reach the LIVE account for **state-changing**
operations. The 1.3.0 read/commit split routed everything that was not a
billable create through `effectiveReadMode` — which goes live whenever a live
key is configured — so deletes, cancels, updates, and non-billable creates hit
the live account even though the server believed it was in test mode. Only the
six billable mail-piece creates were gated by `LOB_LIVE_MODE`.

### Added (fail-closed mutation gate)

- **`classifyOperation(method, path)`** (now exported from `src/lob/client.ts`)
  sorts every request into one of four operation kinds:
  - `preview` — `/resource_proofs` (any method): always the test key, never
    refused. This also fixes proof get/update, which previously leaked to the
    live key.
  - `commit` — the six billable mail-piece / inventory-order POSTs: gated by
    `effectiveCommitMode` (test unless `LOB_LIVE_MODE=true`). Unchanged.
  - `read` — GETs plus pure-lookup POSTs (address verification, autocompletion,
    identity validation): `effectiveReadMode` (live whenever a live key is
    configured). Unchanged.
  - `mutation` — the DEFAULT arm: deletes, cancels, updates, and non-billable
    creates. **Refused before any network call unless `LOB_LIVE_MODE=true`**
    (new error code `LOB_LIVE_MODE_REQUIRED`), and routed to the live key when
    live mode is on. Because `mutation` is the default, a newly added
    state-changing tool is fail-closed automatically — it cannot fall through
    to the read key.
- An explicit `keyMode` still overrides which KEY is used, but **cannot bypass**
  the mutation gate: the refusal runs before key selection.

### Changed

- The startup banner, MCP `instructions`, and the `env.ts` / `client.ts`
  doc-comments, README, and CLAUDE.md were updated to describe the four
  operation classes and the fail-closed gate.
- The "reads have no billing risk" wording was corrected to "no state-change or
  physical-mail risk" — address verifications are metered lookups but carry no
  live-account or mail risk.

### Behavior change (deliberate)

- In a test-only or cautious-analytics deployment, a flow that depends on a
  mutating SETUP step can no longer be exercised end-to-end. Check sends need a
  verified bank account, and buckslip/card orders need the asset created first;
  those create/verify calls are mutations and are now refused in test mode. The
  billable order/send itself still runs as a $0 test send, so plain letter,
  postcard, and self-mailer sends are unaffected. Do not "fix" this by routing
  mutations to the test key — that reopens the hole this release closes.

## 1.3.0 — 2026-04-30 (Read/commit key split + count-idiom hints)

Two unrelated UX bugs surfaced from the same real-world session:

1. **Asking "how many letters last week?" stalled the bot.** The list-tool
   descriptions did not point the model at `include: ['total_count']`, so it
   tried to paginate to count — on a high-volume account that is hundreds or
   thousands of pages, minutes of wall time, and an exhausted context window.
2. **Even when the count came back, it was the wrong account.** Reads were
   gated by `LOB_LIVE_MODE` alongside billable commits, so the cautious-default
   config (live key set, `LOB_LIVE_MODE` unset) returned test-account noise
   for every analytics question.

### Changed (read vs. commit key split)

- **`LobEnv.effectiveMode` is removed.** Replaced by two independent fields:
  - `effectiveCommitMode` — `"live"` only when both `LOB_LIVE_API_KEY` AND
    `LOB_LIVE_MODE=true` are set. Same gate as before; the safety contract on
    billable mail-piece sends and inventory orders is **unchanged**.
  - `effectiveReadMode` — `"live"` whenever `LOB_LIVE_API_KEY` is configured,
    regardless of `LOB_LIVE_MODE`. Reads have no billing risk and analytics
    questions are about real-account data.
- **`LobClient.request()` picks the default key by operation kind**, not by a
  global toggle. POSTs to billable paths (`/postcards`, `/letters`,
  `/self_mailers`, `/checks`, `/buckslips/{id}/orders`, `/cards/{id}/orders`)
  default to `effectiveCommitMode`; everything else defaults to
  `effectiveReadMode`. Explicit `keyMode: "test" | "live"` overrides still win
  (previews keep their explicit `keyMode: "test"`).
- **New escape hatch `LOB_READS_USE_TEST=true`** forces reads back onto the
  test key for users who want test responses despite a live key being mounted
  (uncommon — relevant for dev environments).
- **Boot banner now prints two lines** — one per mode — and surfaces an info
  message when commits and reads are split (the new typical config).
- **Wizard prompt clarified**: "Enable LIVE COMMITS now?" instead of "Enable
  live mode now?" The label tracks what the toggle actually controls.

### Changed (description hints for analytical questions)

- Every list-tool description now leads with the count idiom: pass
  `include: ['total_count']` with `limit: 1` to answer "how many?" in one call
  instead of paginating. Filter lists are enumerated inline. Three endpoints
  that don't support `include[]=total_count` (`/webhooks`,
  `/buckslips/{id}/orders`, `/cards/{id}/orders`) get an honest "not supported"
  caveat verified against Lob's live API.
- `listParamsSchema.include` and `dateFilterSchema` descriptions reinforce the
  same pattern at the parameter level.

### Tests

- **+14 unit tests** — env split (5 new in `env.test.ts`), method-based key
  routing (12 new in `idempotency.test.ts` covering: GET → live, billable POST
  → test, non-billable mutate POST → live, DELETE → live, PATCH → live,
  verifications POST → live, explicit `keyMode: "test"` override, the
  `LOB_READS_USE_TEST` opt-out, full-live mode parity).
- Total unit suite: 183 → 197.
- Integration smoke (22/22) and stdio smoke (78 tools, 23 resources)
  unchanged and passing.

### Migration

- **Most users: nothing to do.** Test-only deployments and full-live
  (`LOB_LIVE_MODE=true`) deployments behave identically.
- **Live key configured without `LOB_LIVE_MODE`**: read tools now query the
  live account. This is almost certainly what you wanted (you set a live key);
  it removes the "why am I getting test-account counts?" footgun. To preserve
  the prior behavior, set `LOB_READS_USE_TEST=true`.
- Internal callers of `env.effectiveMode` need to switch to `effectiveCommitMode`
  (for billing-gated logic) or `effectiveReadMode` (for read-side logic).

### Internal

- `src/version.ts` SERVER_VERSION is bumped to `1.3.0` (was stale at `1.1.0`
  in the 1.2 release — bumped now to match `package.json`).

## 1.2.0 — 2026-04-30 (Templates payload + timeout release)

A real-world MCP timeout was traced to `lob_templates_list` returning the full
HTML body of every template. On a busy account this can run to tens of MB per
call, which blows past MCP tool-call budgets and LLM context windows. 1.2 fixes
the symptom (timeout) and the root cause (payload size), and adds the search
tool the model needed in the first place.

### Added

- **`lob_templates_search(description_contains, metadata, limit, max_pages)`** —
  case-insensitive substring match across template descriptions plus optional
  Lob metadata filter. Pages through `/templates` server-side and returns slim
  matches with `pages_searched`, `truncated`, and `more_available` flags. Fixes
  the "I know the template by name but not by `tmpl_…` id" UX hole.
- **Per-request HTTP timeout** in `LobClient` via `AbortController`, default
  30 s, configurable via `LOB_REQUEST_TIMEOUT_MS`. Surfaces as a new
  `LobTimeoutError` whose `formatErrorForTool` message points the caller at the
  env knob. Each request gets its own controller — a slow request cannot abort
  siblings.

### Changed

- **`lob_templates_list` and `lob_template_versions_list` are slim by default.**
  They now strip `published_version.html` and drop the historical `versions[]`
  array (replaced with `version_count`) before returning. In verification
  against an account with many large templates this shrank the default
  `limit=100` payload by more than two orders of magnitude, while preserving
  everything the model needs to choose a template — id, description, metadata,
  dates, `merge_variables.keys`. Pass `include_html: true` to get the full
  HTML, or call `lob_templates_get(id)` for the single full record. Tool count:
  **77 → 78**.
- **List-response size guard.** Every `_list` tool response is capped at 1.5 MB
  of JSON; oversized responses throw a clear error pointing at `limit`,
  `include_html`, or `lob_templates_search`. Belt-and-suspenders for
  pathological accounts.

### Tests

- **47 new unit tests** across `timeout.test.ts` (11), `timeout-stress.test.ts`
  (7), `templates-slim.test.ts` (12), `templates-tools.test.ts` (7), and
  `templates-search.test.ts` (10). The stress suite exercises 100-200 concurrent
  requests with mixed delays, sequential repeats with no progressive slowdown,
  uniform timeout across resource paths, and bounded timer accounting.
  Total unit suite: 136 → 183.
- **Live verification harness** `tests/live-templates-verify.mjs` exercises the
  slim default, `include_html` size-guard trip, search-by-description, and the
  timeout fast-path against Lob's real test API. 6/6 pass.
- Integration smoke updated to expect 78 tools (was 77). 22/22 still pass.

### Internal

- New `src/tools/templates-slim.ts` — pure helpers (`slimTemplate`,
  `slimTemplateVersion`, `slimTemplateList`, `slimTemplateVersionList`) so the
  shape transform is unit-testable independently of the tool layer.
- New `LobTimeoutError` class in `src/lob/errors.ts` with custom
  `formatErrorForTool` branch.

## 1.1.0 — 2026-04-29 (Design specs release)

The 1.0 hardening release verified the preview/commit + dual-key + idempotency
path end-to-end with a real test postcard. That postcard's back-side body text
was clipped by Lob's auto-stamped address block — the model had no way to know
about the 3.2835″×2.375″ ink-free zone. 1.1 makes the spec discoverable so
this won't happen again.

### Added

- **12 JSON design-spec resources** at `lob://specs/{mail_type}/{variant}.json`
  covering postcards (4x6, 6x9, 6x11), letters (standard_no10, flat_9x12,
  legal_8.5x14, custom_envelope), self-mailers (6x18_bifold, 11x9_bifold),
  checks (standard), buckslips (standard), and cards (standard). Each spec
  includes dimensions in inches, bleed, safe area, surface descriptions, no-print
  zones with anchor + offset semantics, file-format requirements (PDF/X-1a, CMYK,
  300 DPI, ≤5 MB, embedded fonts), critical_constraints[] strings the model can
  paraphrase into design briefs, and references to Lob's source URL.
- **11 bundled PDF template resources** at `lob://specs/{mail_type}/{variant}.pdf`
  served as base64 blobs from `build/specs/pdfs/`. No external fetch — the
  templates ship with the npm package. Refreshable via
  `scripts/download-spec-pdfs.mjs`. (No PDF for `card/standard` — Lob does not
  publish a standalone card template; the JSON spec covers dimensions.)
- **`lob_design_specs_get(mail_type, variant)` fallback tool** — returns the
  same JSON inline. For hosts that under-implement MCP resources.
- **Inline `design_spec` field in every `*_preview` response.** The model has
  the no-print-zone coordinates in scope when reviewing a Lob proof, so it can
  self-audit before committing.
- `scripts/download-spec-pdfs.mjs` and `scripts/copy-spec-pdfs.mjs` build
  helpers — the build step now packs the PDFs into `build/specs/pdfs/`.

### Tests

- **89 new unit tests** covering: every (mail_type, variant) combo via
  `findSpec`, every PDF resource's file presence and PDF magic-number, every
  fallback-tool data-path lookup, dot-to-underscore filename mapping, and
  bundle cache behavior. Total unit suite: 47 → 136.
- **Integration smoke extended** from 11 → 22 checks against Lob's live test
  API: every JSON URI read, every PDF URI read, every fallback tool variant
  invocation, plus the inline `design_spec` field on postcard and check
  previews. The bug-driver dimensions (3.2835×2.375 back zone on 4x6) are
  asserted explicitly.

### Internal

- Tool count: 76 → 77. Resources: 0 → 23. Total exposed primitives: 76 → 100.

### Future work

- A `lob_design_lint(mail_type, variant, asset_url)` tool that fetches a
  candidate design and validates dimensions, asset reachability, font
  embedding, and no-print-zone overlap.
- MCP prompts for guided design briefs (parameterized).
- Spec for the cards standalone PDF template once Lob publishes one.

## 1.0.0 — 2026-04-29 (Hardening release)

The first stable release. Adds a layered safety harness so an LLM cannot
inadvertently produce expensive or unwanted physical mail.

### Breaking changes

- **`LOB_API_KEY` is replaced** by `LOB_TEST_API_KEY` (always required) and
  `LOB_LIVE_API_KEY` (optional, only needed to send real mail).
  - A `test_…` value in `LOB_API_KEY` is silently accepted as the test key
    (soft fallback for smooth migration).
  - A `live_…` value in `LOB_API_KEY` is rejected with a migration error —
    set `LOB_TEST_API_KEY` and `LOB_LIVE_API_KEY` explicitly.
- **`lob_*_create` (postcards, letters, self_mailers, checks,
  buckslip_orders, card_orders) now requires a `confirmation_token`** from the
  matching `lob_*_preview` tool when running in live mode. Set
  `LOB_REQUIRE_CONFIRMATION=false` to opt out (preserves old behavior, loses
  payload-binding safety).
- **Live mode requires `LOB_LIVE_MODE=true` AND a `LOB_LIVE_API_KEY`.** A live
  key alone no longer enables live mail.

### Added

- Six `lob_*_preview` tools: postcards, letters, self_mailers, checks,
  buckslip_orders, card_orders. Tool count: **76** (was 70).
  - Postcards / letters / self-mailers: real Lob proof PDFs via
    `/resource_proofs`.
  - Checks / inventory orders: textual preview (Lob has no proof endpoint for
    these). Token still binds the payload.
- Dual-key configuration model: previews always use the test key, commits use
  the live key only when `LOB_LIVE_MODE=true`.
- Pluggable `TokenStore` interface with an in-memory default; payload-hash
  binding so committing a different payload than was previewed is rejected
  with `LOB_TOKEN_PAYLOAD_MISMATCH`.
- Mandatory idempotency on every billable POST. Auto-generated when omitted;
  deterministic from the confirmation token when present (`lob-mcp-${token}`)
  so retries de-dupe at Lob automatically.
- `LOB_MAX_PIECES_PER_RUN` exact piece-count cap. Counter resets on restart.
- Narrow elicitation (off by default):
  - `LOB_REQUIRE_ELICITATION_FOR_CHECKS_OVER_USD` — fires an MCP elicitation
    form when a check `amount` exceeds the threshold.
  - `LOB_REQUIRE_ELICITATION_FOR_BULK_OVER_PIECES` — same for buckslip / card
    inventory orders. Fail-closed when the host doesn't support elicitation.
- Complete tool annotation matrix: every tool sets `readOnlyHint`,
  `destructiveHint`, `idempotentHint`, and `openWorldHint`.
- `lob-mcp init` interactive setup wizard. Prompts for keys + caps; emits
  paste-ready Claude Desktop JSON and `claude mcp add` one-liners.
- Boot-time banner reflecting the full safety posture under each env
  combination.
- New `LobMcpError` taxonomy with codes: `LOB_TOKEN_REQUIRED`,
  `LOB_TOKEN_NOT_FOUND`, `LOB_TOKEN_EXPIRED`, `LOB_TOKEN_PAYLOAD_MISMATCH`,
  `LOB_PIECE_CAP_EXCEEDED`, `LOB_CONFIRMATION_DECLINED`. Each surfaces a
  `Next:` step the model can follow.
- Unit test suite via `node:test` + `tsx` (`npm test`). 47 unit tests + an
  integration smoke (`tests/integration.mjs`) that exercises preview/commit
  end-to-end against Lob's real test API.

### Migration from 0.x

1. **Rename your env var.** `LOB_API_KEY` → `LOB_TEST_API_KEY` (when the value
   begins with `test_`). If you were using a live key in `LOB_API_KEY`, set
   `LOB_LIVE_API_KEY` separately.
2. **To send live mail**, also set `LOB_LIVE_MODE=true`.
3. **To preserve the old single-step flow** (no token gate), set
   `LOB_REQUIRE_CONFIRMATION=false`. Not recommended.
4. **(Recommended)** Run `npx lob-mcp init` for a generated config snippet.

### Removed

- `LOB_API_KEY` is no longer the canonical env var (soft-fallback only for
  `test_` values).

## 0.1.4 and earlier

See git history.
