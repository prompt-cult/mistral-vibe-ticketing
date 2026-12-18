---
name: ticketing
description: Use for multi-step or long-lived engineering work — create a ticket to get a ticket number, add a numbered todo item, delegate tickets (with their numbers) to subagents. Tickets survive across sessions and repos.
---

# Ticketing (Mistral Vibe)

Plugin and skill version: 1.3.3

A ticket has an immutable body and an append-only comment stream. Status and
soft-delete metadata are the only mutable fields. The todo list is ephemeral
ordering; inside Vibe the database is one SQLite file in Vibe's per-plugin data
directory (`~/.vibe/plugin-data/…/ticketing/ticket.db`; Vibe may insert a
content-hash directory), shared by all sessions for the current user. Direct
non-Vibe runs use `TICKET_DB_HOME` when set, otherwise
`~/.config/mistral-vibe/mistral-vibe-ticketing/ticket.db`.

## How to reach the tools

The tools live on the plugin's MCP stdio server, not in Vibe's built-in toolset.

1. Use `search_tool_functions` with a query such as `ticket_add ticket help`.
   Find `ticket_add`, `ticket_get`, `ticket_list`, `ticket_comment`,
   `ticket_status`, `ticket_delete`, `ticket_rules`, and `ticket_help`.
2. Use `search_tool_functions` on the exact name before first use.
3. Call the discovered function through `run_typescript`. Examples below use
   `mcp_ticketing`; if discovery returns another group name, use that group.

If the tools are missing after installation, ask the user to run `/reload` or
start a new session. Do not silently skip ticketing.

`ticket_help` prints the full contract. `ticket_rules` prints the delegatee
banner.

## Session id

Vibe passes a session id to hooks but does not automatically pass one to the
MCP server. Discover it with:

```text
session_id_write_marker({})
# run the returned command_line in this session
session_id_find_marker({ uuid, ts })
```

Use the returned `session_id` as `rollout_id` on every call that accepts it. If the probe is
unavailable, a readable hand-picked id such as `vibe-<date>-<topic>` works for
explicit tool calls, but the todo mirror only updates tickets when the id
exactly matches the hook-reported session id.

## Args cheat sheet

```text
ticket_add({ rollout_id, todo, md_content })                 // returns N
ticket_get({ id: N })                                        // row + comments
ticket_list({ rollout_id }) or ({ all: true })               // status and include_deleted are optional filters
ticket_comment({ id: N, content })                           // one short note, at most 1000 chars
ticket_status({ id: N, rollout_id: OWNER, status })
ticket_delete({ id: N, rollout_id: OWNER, content? })         // soft-delete with an optional reason
ticket_rules({})
ticket_help({})
```

Statuses: `pending | in_progress | completed | cancelled | superseded`.
Errors return `{code, message, corrected_call}`. Fill any `<fill: …>` value in
`corrected_call` and re-emit it.

## Flow

1. Create one ticket per top-level todo item with `ticket_add`. Write the full
   spec in `md_content` once; the body cannot be rewritten.
2. Append `N: <descriptive name>` to the end of the todo list. Move it earlier
   only when the user explicitly changes priority.
3. Append short go/no-go comments as work progresses. Long reports belong in
   the final response, not in comments.
4. Close the todo item to mirror completion, or call `ticket_status` with the
   owner's `rollout_id`. To supersede a ticket, set its status and name the
   replacement ticket in a comment.
5. Use `ticket_delete` only when the row should disappear from default listings.
   It sets `deleted_at`, preserves the row and comments, and is owner-gated.
   Use `ticket_list({ rollout_id, include_deleted: true })` to audit deleted
   tickets.

## One-to-one rule

One-to-one: every top-level todo item IS one ticket, and every ticket is one top-level todo item - never a monolithic ticket spanning many steps, never a todo item without its ticket number.

## Delegation

1. The orchestrator creates a self-contained ticket and gives the subagent only
   its number and the owner's `rollout_id`.
2. The subagent's first two calls are reads: `ticket_get id=N`, then
   `ticket_rules`. It reads first and starts work without a prerequisite write.
3. The subagent reports with short comments and marks its assigned work done.
   It does not commit, branch, push, open PRs, or monitor CI unless the
   orchestrator explicitly delegates that responsibility.
4. The orchestrator reviews the diff, runs the tests, and handles commits and
   releases.

### Agent pipelining (advanced, advisory)

Subagents hold their own `compact_context` tool: a child can compact its own
history when its turn ends. There is no parent-side tool to compact a child,
and no cross-agent compaction — the orchestrator can only ask.

Optional strategy for a large, subject-adjacent ticket: instead of spawning a
fresh agent, send an idle subagent whose context is *close* to the work a
self-compact request with a short preservation brief (what the summary must
keep: design decisions, terminology, pinned surprises, staging state). It
compacts when its turn ends, its context shrinks, the orchestrator's is
untouched; then hand it the next ticket number as usual. This warms the
context and can improve accuracy where the blast radius justifies it, at the
cost of orchestrator-side cache misses. For a smallish, tightly specifiable
ticket, a fresh agent with a direct briefing is usually cheaper than priming.
This is a trade-off, never a requirement.

## Never

- Do not read or modify the SQLite file directly; use the tools.
- Do not rewrite a ticket body or hard-delete a ticket.
- Do not put long reports in comments.
- Do not retry the same failing call repeatedly; use `corrected_call` and stop
  if the same error persists.
