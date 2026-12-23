# mistral-vibe-ticketing — design

## Purpose

`mistral-vibe-ticketing` is a Mistral Vibe plugin that gives agents a persistent,
cross-session ticket store. The repository root is the installable plugin: a
manifest, a stdio MCP server, a post-tool hook, and an agent skill.

## Runtime components

- `mcp.json` starts `server/index.ts` with Bun. The server implements the MCP
  `initialize`, `tools/list`, and `tools/call` methods over stdio.
- `server/ticket.ts` defines the ticket tools, their JSON Schemas, RFC 8927
  validators, structured error envelopes, and contract text.
- `server/ticket-store.ts` owns the SQLite schema and all ticket persistence.
- `server/session-id.ts` implements the two-step session-id probe against Vibe's
  local session logs.
- `ai.mistral.vibe/hooks.toml` registers `server/sync-hook.ts` as a fail-open
  post-tool hook for todo updates.
- `skills/ticketing/SKILL.md` tells agents how to discover the tools, create and
  delegate tickets, recover session state, and use soft deletion.

## Data model

The store uses one SQLite database per user. Inside Vibe, both the MCP server
and hooks receive the same `PLUGIN_DATA` directory, so the database lives at:

```text
~/.vibe/plugin-data/…/ticketing/ticket.db
```

Vibe may insert a content-hash directory under `plugin-data`; both the MCP
server and hooks receive the same resolved `PLUGIN_DATA` path. On first use, a
database at the former default location is copied into `PLUGIN_DATA` with
SQLite `VACUUM INTO`; the source remains untouched. Direct non-Vibe runs honor
`TICKET_DB_HOME`, then fall back to:

```text
~/.config/mistral-vibe/mistral-vibe-ticketing/ticket.db
```

The database contains:

- `ticket`: immutable identity and non-null body fields plus guarded mutable `rollout_id`,
  `status`, `last_actor`, `updated_at`, and `deleted_at` fields.
- `ticket_comment`: append-only comments with a ticket id, timestamp, content,
  and optional author session id.

The store enables WAL mode. Table creation and schema upgrades are idempotent.
The soft-delete upgrade checks `PRAGMA table_info(ticket)` and adds
`deleted_at TEXT` when an older database lacks it. The column is nullable:
`NULL` means active and a timestamp means soft-deleted.

## Tool contract

Each action has its own tool. Misuse is rejected by both the harness-facing
JSON Schema and the runtime RFC 8927 validator. Failures return:

```json
{
  "code": "E_…",
  "message": "…",
  "corrected_call": {}
}
```

`corrected_call` contains safe values that can be re-emitted after filling any
`<fill: …>` placeholder.

Ticket bodies are immutable. Comments are append-only and limited to 1000
characters. Status changes and soft deletion require the ticket owner's
`rollout_id`. Ownership transfers use a conditional update that changes
`rollout_id` only when it matches `from_session_id`; stale transfers do not
change the row. Soft deletion sets `deleted_at`; it never removes the ticket or
its comments. Default listings hide soft-deleted rows, and
`include_deleted=true` reveals them for audit.

## Session identity and the todo mirror

`rollout_id` is the session id. Vibe passes its session id to hooks, but the MCP
server does not receive that id automatically. Agents can discover it with
`session_id_write_marker` followed by `session_id_find_marker`. The probe resolves
the Vibe home from `VIBE_HOME` when present, otherwise from the root of the
injected `PLUGIN_DATA` path, so isolated Vibe homes never fall back to the real
user log tree.

The todo mirror reads the hook's `session_id` and updates only tickets owned by
that id. It parses todo content beginning with `N:`, `N.`, or a similar numbered
prefix. Missing tickets, owner mismatches, invalid statuses, and soft-deleted
rows are skipped. Hook failures never block a todo update.

## Installation and releases

`install.sh` supports global and project-scope installs. It stages only runtime
files before replacing the destination, so failed copies do not destroy an
existing installation.

CI runs the complete test suite and an installer smoke test. Releases are cut
from `main` by the release workflow, which reruns the suite, validates the
requested version against `plugin.json`, and publishes an immutable
`vX.Y.Z-<shortsha>` tag.

## Boundaries

- The SQLite file is private to the current user; the tools are its API.
- The session-id probe reads Vibe session logs only and never writes to them.
- The plugin has no runtime package dependencies and fetches nothing at install
  or startup.
- The todo mirror is an optimization, not a correctness boundary: explicit
  ticket tools remain authoritative.
