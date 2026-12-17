# Hypothesis campaigns

How the campaign engine works. [HYPOTHESIS-DEMO.md](HYPOTHESIS-DEMO.md) is a script for showing it.

## The engine

**Hypothesis campaigns** (`/campaign`, MCP `campaign_*`) — this tool as the referee for an AI
hypothesis generator. **`lib/hypothesis.ts`** (pure, browser-safe): a hypothesis is a document
plus ONE declared primary result and a direction; `withSplit` restricts it to one half;
`extractPrimary` reads the deciding number; campaign-wide BH and the replication rule.
**`lib/campaign.ts`**: the Postgres ledger (`db/migrations/0002_campaigns.sql`) and the procedure
(feasibility from cohort sizes only → lock → discovery half → one correction → survivors on the
validation half). **The campaign engine never calls a model**: hypotheses are written by the
researcher's AI assistant through the campaign page's tools — WebMCP plus `window.cohortLab`
(`app/campaign/agent-tools.ts`), whether that assistant is Claude in Chrome or the app's own
chat sidebar, which drives the same tools — or by any MCP client. Do not add a model call to
the campaign code. The held-out half is the
engine's `split` leaf (`lib/cohort2.ts`): a salted hash of the patient id inside ClickHouse,
salt pinned by `test/cohort.test.ts` — changing it reshuffles every reported result.
**A locked campaign is immutable at the database level** (triggers); never work around them in
application code.
