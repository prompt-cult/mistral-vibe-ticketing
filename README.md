# mistral-vibe-ticketing

Persistent tickets for [Mistral Vibe](https://github.com/mistralai/mistral-vibe)
agents, backed by one local SQLite database.

`mistral-vibe-ticketing` gives every Vibe session a shared, resumable record of
work across sessions and repositories. Each ticket keeps a stable specification,
append-only progress notes, and an explicit status, so agents can resume and
delegate without reconstructing context from chat history.

[Documentation](https://prompt-cult.github.io/mistral-vibe-ticketing/) ·
[Issues](https://github.com/prompt-cult/mistral-vibe-ticketing/issues) ·
[Releases](https://github.com/prompt-cult/mistral-vibe-ticketing/releases)

## Table of contents

- [Features](#features)
- [Quick start](#quick-start)
- [Usage](#usage)
- [Tools](#tools)
- [Ticket data and upgrades](#ticket-data-and-upgrades)
- [Session identity and todo mirroring](#session-identity-and-todo-mirroring)
- [Development](#development)
- [Project layout](#project-layout)
- [Documentation and community](#documentation-and-community)
- [License](#license)

## Features

- **One shared store.** A per-user SQLite database outside every repository keeps
  tickets available across sessions, projects, and worktrees.
- **Stable ticket history.** Ticket bodies are immutable and comments are
  append-only.
- **Explicit lifecycle.** Track `pending`, `in_progress`, `completed`,
  `cancelled`, and `superseded` statuses.
- **Soft delete.** Deleted tickets disappear from default listings but retain
  their rows, comments, and audit metadata.
- **Todo mirroring.** Numbered todo items update matching ticket statuses when
  the owning session id matches.
- **Session-id probe.** A two-step marker probe discovers the exact id Vibe
  assigns to the current session.
- **Recoverable errors.** Ticket and probe validation failures return structured
  errors with a complete `corrected_call`.
- **No runtime package dependencies.** The server uses Bun's built-in SQLite
  support and fetches nothing at install or startup.

## Quick start

Requires [Mistral Vibe](https://github.com/mistralai/mistral-vibe) and
[Bun](https://bun.sh) on `PATH`.

1. Check that Bun is available:

   ```sh
   command -v bun
   ```

2. Install from a checkout of this repository:

   ```sh
   ./install.sh                  # global: ~/.vibe/plugins/ticketing/
   ```

   Or install into the current target repository:

   ```sh
   /path/to/mistral-vibe-ticketing/install.sh --project
   ```

   The project installer writes to `.vibe/plugins/ticketing/` in the current
   directory.

3. Run `/reload` in Vibe, or start a new session.

Both install modes replace the destination with a clean copy of the runtime
files. The installer does not copy `.git`, `.tmp`, or project-local `.vibe`
state.

## Usage

Ask Vibe to create a ticket in plain language:

```text
> Create a ticket for the authentication refactor. Write the implementation
> plan once, add the ticket number to my todo list, and record progress in
> comments as you work.
```

The agent discovers the plugin through Vibe's normal tool search, uses the
session-id probe when needed, and creates a numbered ticket with `ticket_add`.
The immutable `md_content` specification is required at creation. The ticket
number becomes the prefix of a top-level todo item, such as
`12: authentication refactor`.

In a later session, ask the agent to list or read that ticket and continue from
its body and comments. Call `ticket_help` for the authoritative in-session
contract.

The TypeScript group name for discovered tools can vary by Vibe version; use
the group returned by tool discovery.

## Tools

The plugin exposes eleven MCP tools:

| Tool | Purpose |
| --- | --- |
| `ticket_add` | Create a numbered ticket and write its immutable `md_content` body once. |
| `ticket_get` | Read one ticket and its comments in chronological order. |
| `ticket_list` | List one session's tickets or all tickets, with status and deletion filters. |
| `ticket_comment` | Append a short note of up to 1,000 characters; the author session is recorded when available. |
| `ticket_status` | Change a ticket's status using the owner's `rollout_id`. |
| `ticket_adopt` | Transfer ownership only when `from_session_id` matches the current `rollout_id`. |
| `ticket_delete` | Soft-delete a ticket using the owner's `rollout_id`, optionally appending a reason. |
| `ticket_rules` | Read the delegation rules for subagents. |
| `ticket_help` | Load the complete ticket contract and recovery guidance. |
| `session_id_write_marker` | Mint a marker and return the command that writes it to the current Vibe journal. |
| `session_id_find_marker` | Search Vibe session logs and return the session id associated with the marker. |

`rollout_id` is the Vibe session id. `ticket_add` and `ticket_list` take the
caller's session id; `ticket_status` and `ticket_delete` take the ticket owner's
session id.

Validation failures return `{code, message, corrected_call}`. Fill any
`<fill: …>` placeholder in `corrected_call` and re-emit it to recover.
`ticket_help` also reports the installed plugin version.

## Ticket data and upgrades

Inside Vibe, the default database is:

```text
~/.vibe/plugin-data/…/ticketing/ticket.db
```

Vibe may insert a content-hash directory under `plugin-data`; both the MCP
server and todo hook receive the same resolved `PLUGIN_DATA` path. On the first
Vibe open, an existing database at the former default location is copied into
the plugin data directory; the original file is left untouched as a backup.

For direct non-Vibe runs, set `TICKET_DB_HOME` to override the directory. Without
it, the former location remains the default:

```text
~/.config/mistral-vibe/mistral-vibe-ticketing/ticket.db
```

The database is private to the current user and shared by all of that user's
sessions and repositories. SQLite write-ahead logging is enabled.

Opening the store creates missing tables and applies idempotent schema upgrades.
The fresh ticket schema requires `md_content` to be non-null.

Ticket lifecycle rules:

- The body is written once. After creation, `rollout_id` can change only through
  `ticket_adopt` when the expected current owner matches. Status and deletion
  metadata change only through their guarded operations.
- Comments are append-only.
- `ticket_delete` sets `deleted_at`; it never removes the ticket or its comments.
- Default listings hide soft-deleted tickets. Pass `include_deleted=true` to
  `ticket_list` to audit them.
- There is no hard delete.

To upgrade a database created before `md_content` became required, move the
existing database aside, install the latest release to create a fresh database,
then copy only the desired data into the fresh database manually. This is an
operator-managed move and copy; the plugin does not migrate or preserve old
rows automatically.

## Session identity and todo mirroring

Vibe passes a session id to hooks but does not automatically pass one to the MCP
server. Discover the current session id with the two-step probe:

```text
session_id_write_marker({})
# Run the returned command_line in this Vibe session.
session_id_find_marker({ uuid, ts })
```

Use the returned `session_id` as `rollout_id`. The lookup step reads Vibe's
local session logs and does not modify them.

The todo mirror watches top-level numbered items such as `N: descriptive name`.
When Vibe flushes the todo list, the plugin updates matching ticket statuses for
the hook-reported session only. Missing tickets, owner mismatches, invalid
statuses, and soft-deleted rows are skipped. Hook failures never block a todo
update.

A hand-picked session id works for explicit tool calls, but automatic mirroring
requires an exact match with the id reported by the hook. The mirror is an
optimization; explicit ticket tools remain authoritative.

## Development

Requires [Bun](https://bun.sh). From the repository root, run the test suite with:

```sh
mkdir -p .tmp
bun test server/
```

Tests use isolated fixture databases and session logs under `.tmp/`; they do not
read or write the real ticket database or real Vibe session logs. There is no
dependency installation step.

## Project layout

Vibe loads the plugin manifest, starts the MCP server over stdio with Bun, and
invokes the post-tool hook when todo state changes.

```text
plugin.json                 Agent Plugins 1.0 manifest and Vibe extension
mcp.json                    stdio MCP server definition
install.sh                  global or project-scope installer
ai.mistral.vibe/hooks.toml  todo mirror registration
server/
  index.ts                  MCP stdio JSON-RPC entry point
  ticket.ts                 ticket tools, schemas, validation, and contract text
  ticket-store.ts           SQLite store and schema upgrades
  session-id.ts             session-id probe tools
  sync-hook.ts              fail-open todo mirror hook
  *.test.ts                 contract, store, and session-id tests
skills/ticketing/SKILL.md   agent workflow and delegation rules
site/                       project documentation site
DESIGN.md                   architecture and data-model notes
SECURITY.md                 vulnerability reporting policy
LICENSE                     MIT license
```

## Documentation and community

- [Project documentation](https://prompt-cult.github.io/mistral-vibe-ticketing/)
- [Design notes](DESIGN.md)
- [Agent workflow](skills/ticketing/SKILL.md)
- [Security policy](SECURITY.md)
- [GitHub Issues](https://github.com/prompt-cult/mistral-vibe-ticketing/issues)
- [Releases](https://github.com/prompt-cult/mistral-vibe-ticketing/releases)

Use GitHub Issues for bug reports and feature requests. Report security
vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE).
