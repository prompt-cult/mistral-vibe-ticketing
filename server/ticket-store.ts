import { Database } from "bun:sqlite"
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { homedir } from "node:os"

export const STAMP: string = Date.now().toString(36)

const STATUS = ["pending", "in_progress", "completed", "cancelled", "superseded"] as const
export type TicketStatus = (typeof STATUS)[number]
export const STATUSES: ReadonlySet<string> = new Set<string>(STATUS)

export interface TicketRow {
  id: number
  created_at: string
  updated_at: string
  todo: string
  status: TicketStatus
  rollout_id: string
  last_actor: string | null
  md_content: string | null
  deleted_at: string | null
}

export interface TicketComment {
  id: number
  ticket_id: number
  created_at: string
  content: string
  author_rollout_id: string | null
}

export interface AddInput {
  rollout_id: string
  todo: string
  md_content?: string
}

export interface SetStatusInput {
  rollout_id: string
  status: TicketStatus
  last_actor?: string | null
}

export interface AdoptInput {
  from_session_id: string
  to_session_id: string
}

export interface DeleteInput {
  rollout_id: string
  last_actor?: string | null
  content?: string
  authorRolloutId?: string | null
}

export interface ListFilter {
  rollout_id?: string
  status?: TicketStatus
  all?: boolean
  include_deleted?: boolean
}

export function legacyTicketDbPath(): string {
  return join(process.env.HOME ?? homedir(), ".config", "mistral-vibe", "mistral-vibe-ticketing", "ticket.db")
}

export function ticketDbPath(): string {
  // Vibe injects PLUGIN_DATA into both MCP servers and hooks. It must win over
  // TICKET_DB_HOME here because only hooks inherit the host environment.
  if (process.env.PLUGIN_DATA) return join(process.env.PLUGIN_DATA, "ticket.db")
  if (process.env.TICKET_DB_HOME) return join(process.env.TICKET_DB_HOME, "ticket.db")
  return legacyTicketDbPath()
}

export function migrateLegacyDatabase(source: string, target: string): boolean {
  if (source === target || !existsSync(source) || existsSync(target)) return false
  mkdirSync(dirname(target), { recursive: true })
  const temporary = `${target}.migrating.${process.pid}`
  rmSync(temporary, { force: true })
  const db = new Database(source)
  try {
    const escapedTemporary = temporary.replaceAll("'", "''")
    db.exec(`VACUUM INTO '${escapedTemporary}'`)
    if (existsSync(target)) {
      rmSync(temporary, { force: true })
      return false
    }
    renameSync(temporary, target)
  } catch (error) {
    rmSync(temporary, { force: true })
    // A concurrent Vibe process may have completed the same copy first.
    if (!existsSync(target)) throw error
  } finally {
    db.close()
  }
  return true
}

export class TicketStore {
  private db: Database

  constructor(dbPath?: string) {
    const resolvedPath = dbPath ?? ticketDbPath()
    if (dbPath === undefined && process.env.PLUGIN_DATA) {
      migrateLegacyDatabase(legacyTicketDbPath(), resolvedPath)
    }
    mkdirSync(dirname(resolvedPath), { recursive: true })
    this.db = new Database(resolvedPath)
    this.db.exec("PRAGMA journal_mode = WAL;")
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ticket (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        todo TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        rollout_id TEXT NOT NULL,
        last_actor TEXT,
        md_content TEXT,
        deleted_at TEXT
      );
      CREATE TABLE IF NOT EXISTS ticket_comment (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        content TEXT NOT NULL CHECK (length(content) <= 1000),
        author_rollout_id TEXT,
        FOREIGN KEY (ticket_id) REFERENCES ticket(id)
      );
    `)
    const ticketColumns = this.db.query("PRAGMA table_info(ticket)").all() as Array<{ name: string }>
    if (!ticketColumns.some((column) => column.name === "deleted_at")) {
      try {
        this.db.exec("ALTER TABLE ticket ADD COLUMN deleted_at TEXT")
      } catch (error) {
        // Another Vibe process may have upgraded the same database between
        // the check and the ALTER. Accept only that race; rethrow real errors.
        const current = this.db.query("PRAGMA table_info(ticket)").all() as Array<{ name: string }>
        if (!current.some((column) => column.name === "deleted_at")) throw error
      }
    }
  }

  private now(): string {
    return new Date().toISOString()
  }

  private assertStatus(status?: string) {
    if (status !== undefined && !STATUSES.has(status))
      throw new Error(`status must be one of ${[...STATUSES].join("|")}, got "${status}"`)
  }

  private assertOwner(row: TicketRow, rolloutId: string, action: string) {
    if (row.rollout_id !== rolloutId)
      throw new Error(
        `${action} refused: ticket ${row.id} belongs to rollout "${row.rollout_id}", not "${rolloutId}"`,
      )
  }

  add(input: AddInput): TicketRow {
    if (!input.todo) throw new Error("add requires 'todo' (the one-line summary)")
    if (!input.rollout_id) throw new Error("add requires 'rollout_id' (your session id)")
    const ts = this.now()
    this.db.run(
      `INSERT INTO ticket (created_at, updated_at, todo, status, rollout_id, last_actor, md_content)
       VALUES (?, ?, ?, 'pending', ?, NULL, ?)`,
      [ts, ts, input.todo, input.rollout_id, input.md_content ?? null],
    )
    return this.get(Number((this.db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id))!
  }

  get(id: number): TicketRow | undefined {
    return (
      (this.db
        .query("SELECT id, created_at, updated_at, todo, status, rollout_id, last_actor, md_content, deleted_at FROM ticket WHERE id = ?")
        .get(id) as TicketRow | null) ?? undefined
    )
  }

  list(filter: ListFilter = {}): TicketRow[] {
    const where: string[] = []
    const params: string[] = []
    if (!filter.all && filter.rollout_id !== undefined) {
      where.push("rollout_id = ?")
      params.push(filter.rollout_id)
    }
    if (filter.status !== undefined) {
      where.push("status = ?")
      params.push(filter.status)
    }
    if (!filter.include_deleted) {
      where.push("deleted_at IS NULL")
    }
    const sql = `SELECT id, created_at, updated_at, todo, status, rollout_id, last_actor, md_content, deleted_at FROM ticket ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id`
    return this.db.query(sql).all(...params) as TicketRow[]
  }

  setStatus(id: number, input: SetStatusInput): TicketRow | undefined {
    this.assertStatus(input.status)
    const current = this.get(id)
    if (!current) return undefined
    this.assertOwner(current, input.rollout_id, "set_status")
    this.db.run(
      `UPDATE ticket SET status = ?, last_actor = ?, updated_at = ? WHERE id = ?`,
      [input.status, input.last_actor ?? current.last_actor, this.now(), id],
    )
    return this.get(id)
  }

  adopt(id: number, input: AdoptInput): TicketRow | undefined {
    if (!input.from_session_id) throw new Error("adopt requires 'from_session_id' (the current owner session id)")
    if (!input.to_session_id) throw new Error("adopt requires 'to_session_id' (the new owner session id)")
    const result = this.db.run(
      "UPDATE ticket SET rollout_id = ? WHERE id = ? AND rollout_id = ?",
      [input.to_session_id, id, input.from_session_id],
    )
    if (result.changes === 0) {
      const current = this.get(id)
      if (!current) return undefined
      throw new Error(`adopt refused: ticket ${id} is no longer owned by from_session_id`)
    }
    return this.get(id)
  }

  delete(id: number, input: DeleteInput): TicketRow | undefined {
    const current = this.get(id)
    if (!current) return undefined
    this.assertOwner(current, input.rollout_id, "delete")
    if (current.deleted_at) return current
    const ts = this.now()
    this.db.exec("BEGIN")
    try {
      this.db.run(
        `UPDATE ticket SET deleted_at = ?, last_actor = ?, updated_at = ? WHERE id = ?`,
        [ts, input.last_actor ?? current.last_actor, ts, id],
      )
      if (input.content) {
        this.db.run(
          `INSERT INTO ticket_comment (ticket_id, created_at, content, author_rollout_id)
           VALUES (?, ?, ?, ?)`,
          [id, ts, input.content, input.authorRolloutId ?? null],
        )
      }
      this.db.exec("COMMIT")
    } catch (error) {
      this.db.exec("ROLLBACK")
      throw error
    }
    return this.get(id)
  }

  syncStatuses(items: Array<{ content?: unknown; status?: unknown }>, rolloutId: string): number[] {
    if (!rolloutId) throw new Error("syncStatuses requires the flushing session's rollout id")
    const changed: number[] = []
    for (const item of items) {
      if (typeof item?.content !== "string" || typeof item?.status !== "string") continue
      if (!STATUSES.has(item.status)) continue
      const m = item.content.match(/^\s*(\d+)\s*[.:)\]-]/)
      if (!m) continue
      const row = this.get(Number(m[1]))
      if (!row || row.rollout_id !== rolloutId || row.status === item.status) continue
      if (row.deleted_at) continue
      this.setStatus(row.id, { rollout_id: rolloutId, status: item.status })
      changed.push(row.id)
    }
    return changed
  }

  appendComment(ticketId: number, content: string, authorRolloutId?: string | null): TicketComment {
    const row = this.get(ticketId)
    if (!row) throw new Error(`no ticket with number ${ticketId}`)
    const ts = this.now()
    this.db.run(
      `INSERT INTO ticket_comment (ticket_id, created_at, content, author_rollout_id)
       VALUES (?, ?, ?, ?)`,
      [ticketId, ts, content, authorRolloutId ?? null],
    )
    return this.db
      .query("SELECT id, ticket_id, created_at, content, author_rollout_id FROM ticket_comment WHERE id = ?")
      .get(Number((this.db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id)) as TicketComment
  }

  getComments(ticketId: number): TicketComment[] {
    return this.db
      .query("SELECT id, ticket_id, created_at, content, author_rollout_id FROM ticket_comment WHERE ticket_id = ? ORDER BY created_at, id")
      .all(ticketId) as TicketComment[]
  }

  close() {
    this.db.close()
  }
}
