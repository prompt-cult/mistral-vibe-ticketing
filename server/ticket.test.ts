// ticket.test.ts — the split-tool contract: one tool per action, per-tool
// required schemas, and the {code, message, corrected_call} envelope on
// validation and handler failures. Exercised with bun:test against isolated
// scratch databases.
import { test, expect, beforeAll } from "bun:test"
import { Database } from "bun:sqlite"
import { existsSync, mkdirSync, mkdtempSync } from "node:fs"
import { join } from "node:path"
import plugin from "../plugin.json" with { type: "json" }
import {
  executeAdd,
  executeGet,
  executeList,
  executeComment,
  executeStatus,
  executeDelete,
  executeRules,
  executeHelp,
  parseEnvelope,
  TicketStore,
  ticketDbPath,
  legacyTicketDbPath,
  migrateLegacyDatabase,
  ADD_INPUT,
  GET_INPUT,
  LIST_INPUT,
  COMMENT_INPUT,
  STATUS_INPUT,
  DELETE_INPUT,
  ADD_JTD,
  GET_JTD,
  LIST_JTD,
  COMMENT_JTD,
  STATUS_JTD,
  DELETE_JTD,
  jtdValidateAdd,
  jtdValidateGet,
  jtdValidateList,
  jtdValidateComment,
  jtdValidateStatus,
  jtdValidateDelete,
  jtdValidateNone,
} from "./ticket"

beforeAll(() => {
  mkdirSync(".tmp", { recursive: true })
  process.env.TICKET_DB_HOME = mkdtempSync(join(".tmp", "ticket-test-"))
})

function envelope(content: string) {
  const e = parseEnvelope(content)
  expect(e).not.toBeNull()
  return e!
}

async function add(todo: string, rollout_id: string, md_content?: string) {
  const res = await executeAdd({ todo, rollout_id, md_content: md_content ?? "test specification" }, { sessionID: rollout_id })
  return JSON.parse(res.content)
}

// ─── The schemas make misuse unrepresentable ────────────────────────────────

test("each tool's schema declares its required params and rejects junk keys", () => {
  expect(ADD_INPUT.required).toEqual(["rollout_id", "todo", "md_content"])
  expect(ADD_INPUT.additionalProperties).toBe(false)
  expect(GET_INPUT.required).toEqual(["id"])
  expect(GET_INPUT.additionalProperties).toBe(false)
  // list: the session id unless all=true forces a search of every session.
  expect(LIST_INPUT.oneOf).toEqual([{ required: ["rollout_id"] }, { required: ["all"] }])
  expect(LIST_INPUT.additionalProperties).toBe(false)
  expect(COMMENT_INPUT.required).toEqual(["id", "content"])
  expect(COMMENT_INPUT.additionalProperties).toBe(false)
  expect(COMMENT_INPUT.properties.content.maxLength).toBe(1000)
  expect(STATUS_INPUT.required).toEqual(["id", "rollout_id", "status"])
  expect(STATUS_INPUT.additionalProperties).toBe(false)
  expect(DELETE_INPUT.required).toEqual(["id", "rollout_id"])
  expect(DELETE_INPUT.additionalProperties).toBe(false)
  expect(DELETE_INPUT.properties.content.maxLength).toBe(1000)
})

// ─── The envelope: every failure path, and the verbatim-re-emit acceptance ──

test("the missing-rollout_id envelope self-heals: corrected_call carries the REAL owner session id; re-emit verbatim succeeds", async () => {
  const created = await add("self-heal test", "ses_ownerX")
  // The call arrives without the owner session id.
  const e1 = envelope((await executeStatus({ id: created.id, status: "completed" }, { sessionID: "ses_delegatee" })).content)
  expect(e1.code).toBe("E_STATUS_MISSING_ROLLOUT_ID")
  expect(e1.message).toContain("ticket_status requires 'rollout_id'")
  expect(e1.corrected_call.rollout_id).toBe("ses_ownerX")
  expect(e1.corrected_call.id).toBe(created.id)
  expect(e1.corrected_call.status).toBe("completed")
  // ACCEPTANCE: re-emit corrected_call verbatim — the call succeeds.
  const retry = await executeStatus(e1.corrected_call, { sessionID: "ses_delegatee" })
  const row = JSON.parse(retry.content)
  expect(row.status).toBe("completed")
  expect(row.last_actor).toBe("ses_delegatee")
})

test("the non-owner refusal envelope self-heals the same way: corrected_call names the owner; verbatim re-emit succeeds", async () => {
  const created = await add("refusal test", "ses_ownerY")
  const e1 = envelope(
    (await executeStatus({ id: created.id, rollout_id: "ses_wrong", status: "superseded" }, { sessionID: "ses_delegatee" })).content,
  )
  expect(e1.code).toBe("E_STATUS_REFUSED")
  expect(e1.message).toContain("refused")
  expect(e1.message).toContain("ses_ownerY")
  expect(e1.corrected_call.rollout_id).toBe("ses_ownerY")
  const retry = JSON.parse((await executeStatus(e1.corrected_call, { sessionID: "ses_delegatee" })).content)
  expect(retry.status).toBe("superseded")
})

test("every validation failure returns {code, message, corrected_call}; each missing param has its stable code", async () => {
  const created = await add("envelope test", "ses_ownerZ")

  const addNoTodo = envelope((await executeAdd({ rollout_id: "ses_x", md_content: "body" }, {})).content)
  expect(addNoTodo.code).toBe("E_ADD_MISSING_TODO")
  expect(addNoTodo.corrected_call.todo).toContain("<fill:")
  const addNoOwner = envelope((await executeAdd({ todo: "x", md_content: "body" }, {})).content)
  expect(addNoOwner.code).toBe("E_ADD_MISSING_ROLLOUT_ID")

  const getNoId = envelope((await executeGet({}, {})).content)
  expect(getNoId.code).toBe("E_GET_MISSING_ID")
  const getMissing = envelope((await executeGet({ id: 424242 }, {})).content)
  expect(getMissing.code).toBe("E_NO_TICKET")

  const listBare = envelope((await executeList({}, {})).content)
  expect(listBare.code).toBe("E_LIST_MISSING_ROLLOUT_ID")
  expect(listBare.message).toContain("all=true")

  const cmtNoId = envelope((await executeComment({ content: "done" }, {})).content)
  expect(cmtNoId.code).toBe("E_COMMENT_MISSING_ID")
  const cmtNoContent = envelope((await executeComment({ id: created.id }, {})).content)
  expect(cmtNoContent.code).toBe("E_COMMENT_MISSING_CONTENT")
  const cmtMissing = envelope((await executeComment({ id: 424242, content: "x" }, {})).content)
  expect(cmtMissing.code).toBe("E_NO_TICKET")

  const stNoId = envelope((await executeStatus({ rollout_id: "s", status: "pending" }, {})).content)
  expect(stNoId.code).toBe("E_STATUS_MISSING_ID")
  const stNoStatus = envelope((await executeStatus({ id: created.id, rollout_id: "ses_ownerZ" }, {})).content)
  expect(stNoStatus.code).toBe("E_STATUS_MISSING_STATUS")
  const stBad = envelope(
    (await executeStatus({ id: created.id, rollout_id: "ses_ownerZ", status: "bogus" }, {})).content,
  )
  expect(stBad.code).toBe("E_STATUS_BAD_STATUS")
  expect(stBad.message).toContain("is not one of the legal values")

  // every message carries the one-help-call hint
  for (const e of [addNoTodo, getNoId, listBare, cmtNoId, stNoStatus, stBad])
    expect(e.message).toContain("ticket_help")
})

test("validation errors return safe corrected_call values and optional-property failures keep their stable codes", async () => {
  const created = await add("corrected call test", "ses_corrected")
  const badGet = envelope((await executeGet({ id: "seven" }, {})).content)
  expect(badGet.code).toBe("E_GET_BAD_ID")
  expect(badGet.corrected_call.id).toContain("<fill:")

  const badListStatus = envelope((await executeList({ rollout_id: "ses_corrected", status: "bogus" }, {})).content)
  expect(badListStatus.code).toBe("E_LIST_BAD_STATUS")
  expect(badListStatus.corrected_call).toEqual({ rollout_id: "ses_corrected" })

  const bothScopes = envelope((await executeList({ rollout_id: "ses_corrected", all: true }, {})).content)
  expect(bothScopes.code).toBe("E_LIST_BAD_SCOPE")
  expect(bothScopes.corrected_call).toEqual({ rollout_id: "ses_corrected" })

  const badDeleteReason = envelope((await executeDelete({ id: created.id, rollout_id: "ses_corrected", content: 7 }, {})).content)
  expect(badDeleteReason.code).toBe("E_DELETE_BAD_CONTENT")
  expect(badDeleteReason.corrected_call).toEqual({ id: created.id, rollout_id: "ses_corrected" })
})

test("a comment over 1000 chars is E_COMMENT_TOO_LONG with the channel-naming message; 1000 exactly lands", async () => {
  const created = await add("cap test", "ses_cap")
  const e1 = envelope((await executeComment({ id: created.id, content: "x".repeat(1001) }, {})).content)
  expect(e1.code).toBe("E_COMMENT_TOO_LONG")
  expect(e1.message).toContain("1000 chars max")
  expect(e1.message).toContain("gist")
  const ok1000 = await executeComment({ id: created.id, content: "y".repeat(1000) }, { sessionID: "ses_cap" })
  expect(JSON.parse(ok1000.content).ticket_id).toBe(created.id)
})

// ─── The happy paths ────────────────────────────────────────────────────────

test("add persists the body once; comments append one at a time; get renders both", async () => {
  const created = await add("happy path", "ses_happy", "# the spec, written once")
  expect(created.id).toBeGreaterThan(0)
  expect(created.ticket.status).toBe("pending")
  for (const text of ["done", "blocked on env"]) {
    const c = JSON.parse((await executeComment({ id: created.id, content: text }, { sessionID: "ses_commenter" })).content)
    expect(c.ticket_id).toBe(created.id)
    expect(c.author_rollout_id).toBe("ses_commenter")
  }
  const got = (await executeGet({ id: created.id }, { sessionID: "ses_anyone" })).content
  expect(got).toContain('"md_content": "# the spec, written once"')
  expect(got).toContain("--- comments (chronological) ---")
  expect(got.indexOf("done")).toBeLessThan(got.indexOf("blocked on env"))
})

test("list: one session by id, status filter combines, all=true lists every session", async () => {
  await add("list a", "ses_listA")
  await add("list b", "ses_listB")
  const mine = JSON.parse((await executeList({ rollout_id: "ses_listA" }, {})).content)
  expect(mine.length).toBeGreaterThan(0)
  expect(mine.every((r: { rollout_id: string }) => r.rollout_id === "ses_listA")).toBe(true)
  const minePending = JSON.parse((await executeList({ rollout_id: "ses_listA", status: "pending" }, {})).content)
  expect((minePending as any[]).every((r) => r.status === "pending")).toBe(true)
  const everyone = JSON.parse((await executeList({ all: true }, {})).content)
  expect((everyone as any[]).some((r) => r.rollout_id === "ses_listA")).toBe(true)
  expect((everyone as any[]).some((r) => r.rollout_id === "ses_listB")).toBe(true)
})

// ─── The contract text ──────────────────────────────────────────────────────

test("help states the whole contract: tools, doctrine, envelope; no action strings", async () => {
  const content = (await executeHelp()).content
  for (const tool of ["ticket_add", "ticket_get", "ticket_list", "ticket_comment", "ticket_status", "ticket_delete", "ticket_rules", "ticket_help"]) {
    expect(content).toContain(tool)
  }
  expect(content).toContain("rollout_id IS the session id")
  expect(content).toContain("You MUST know your own session id")
  expect(content).toContain("NAME the session id the delegatee must use")
  expect(content).toContain("Too simple to get wrong")
  expect(content).toContain("corrected_call")
  expect(content).toContain(`Version: ${plugin.version}`)
  expect(content).toContain("IMMUTABLE body")
  expect(content).toContain("one id, no other")
  expect(content).toContain("One-to-one: every top-level todo item IS one ticket")
  expect(content).toContain("There is no hard delete")
})

test("the rules banner opens with the division of labour, immutability, no-prereq, and the envelope recovery", async () => {
  const content = (await executeRules()).content
  expect(content.indexOf("WHO YOU ARE")).toBeLessThan(content.indexOf("No commit, no push"))
  expect(content).toContain("you are the DELEGATEE")
  expect(content).toContain("THE TICKET IS IMMUTABLE")
  expect(content).toContain("NO write to the ticket")
  expect(content).toContain("prerequisite for starting work")
  expect(content).toContain("No commit, no push")
  expect(content).toContain("ticket_get id=N")
  expect(content).toContain("ticket_status with the OWNER's session id")
  expect(content).toContain("re-emit corrected_call verbatim")
  expect(content).toContain("STOP calling it")
})

// ─── The RFC 8927 validators gate every handler ─────────────────────────────

test("the RFC 8927 validators: the legal set is exact — unit level", () => {
  // add: all three fields required, null is rejected, junk rejected
  expect(jtdValidateAdd({ rollout_id: "s", todo: "t" })).toEqual([{ instancePath: "", schemaPath: "/properties/md_content" }])
  expect(jtdValidateAdd({ rollout_id: "s", todo: "t", md_content: "m" })).toEqual([])
  expect(jtdValidateAdd({ rollout_id: "s", todo: "t", md_content: null })).toEqual([{ instancePath: "/md_content", schemaPath: "/properties/md_content/type" }])
  expect(jtdValidateAdd({ rollout_id: "s", todo: "t", md_content: "m", junk: 1 })).toEqual([{ instancePath: "/junk", schemaPath: "" }])
  expect(jtdValidateAdd({ rollout_id: "s", md_content: "m" })).toEqual([{ instancePath: "", schemaPath: "/properties/todo" }])
  expect(jtdValidateAdd({ rollout_id: 7, todo: "t", md_content: "m" })).toEqual([{ instancePath: "/rollout_id", schemaPath: "/properties/rollout_id/type" }])
  expect(jtdValidateAdd(null)).toEqual([{ instancePath: "", schemaPath: "/properties" }])
  // get: id required, uint32
  expect(jtdValidateGet({ id: 5 })).toEqual([])
  expect(jtdValidateGet({ id: -1 })).toEqual([{ instancePath: "/id", schemaPath: "/properties/id/type" }])
  expect(jtdValidateGet({ id: 1.5 })).toEqual([{ instancePath: "/id", schemaPath: "/properties/id/type" }])
  // list: all optional individually
  expect(jtdValidateList({})).toEqual([])
  expect(jtdValidateList({ rollout_id: "s", status: "pending", all: true })).toEqual([])
  expect(jtdValidateList({ status: "bogus" }))[0]
  expect(jtdValidateList({ status: "bogus" })[0].schemaPath).toBe("/optionalProperties/status/enum")
  // comment: id+content required
  expect(jtdValidateComment({ id: 1, content: "done" })).toEqual([])
  expect(jtdValidateComment({ content: "done" })[0].schemaPath).toBe("/properties/id")
  // status: id+rollout_id+status required, status enum enforced
  expect(jtdValidateStatus({ id: 1, rollout_id: "s", status: "superseded" })).toEqual([])
  expect(jtdValidateStatus({ id: 1, rollout_id: "s", status: "bogus" })[0].schemaPath).toBe("/properties/status/enum")
  expect(jtdValidateStatus({ id: 1, status: "pending" })[0].schemaPath).toBe("/properties/rollout_id")
  // delete: id+rollout_id required, optional reason, junk rejected
  expect(jtdValidateDelete({ id: 1, rollout_id: "s" })).toEqual([])
  expect(jtdValidateDelete({ id: 1, rollout_id: "s", content: "retired" })).toEqual([])
  expect(jtdValidateDelete({ id: 1, rollout_id: "s", content: 7 })[0].schemaPath).toBe("/optionalProperties/content/type")
  expect(jtdValidateDelete({ id: 1, rollout_id: "s", junk: true })[0].schemaPath).toBe("")
  // none: rules/help take no params at all
  expect(jtdValidateNone({})).toEqual([])
  expect(jtdValidateNone({ junk: 1 })).toEqual([{ instancePath: "/junk", schemaPath: "" }])
  // an explicitly-undefined required key is absent in JSON semantics
  expect(jtdValidateAdd({ rollout_id: "s", todo: "t", md_content: undefined })).toEqual([{ instancePath: "", schemaPath: "/properties/md_content" }])
  expect(jtdValidateStatus({ id: undefined, rollout_id: "s", status: "pending" })[0].schemaPath).toBe("/properties/id")
})

test("the RFC 8927 sets and the harness-facing JSON Schema declare the same legal params", () => {
  expect(Object.keys(ADD_JTD.properties).sort()).toEqual(ADD_INPUT.required.slice().sort())
  expect(Object.keys(GET_JTD.properties).sort()).toEqual(GET_INPUT.required.slice().sort())
  expect(Object.keys(COMMENT_JTD.properties).sort()).toEqual(COMMENT_INPUT.required.slice().sort())
  expect(Object.keys(STATUS_JTD.properties).sort()).toEqual(STATUS_INPUT.required.slice().sort())
  expect(Object.keys(DELETE_JTD.properties).sort()).toEqual(DELETE_INPUT.required.slice().sort())
  expect(Object.keys(DELETE_JTD.optionalProperties!).sort()).toEqual(["content"])
  expect(Object.keys(ADD_JTD.properties).sort()).toEqual(["md_content", "rollout_id", "todo"])
  expect(Object.keys(LIST_JTD.optionalProperties!).sort()).toEqual(Object.keys(LIST_INPUT.properties).sort())
  expect(STATUS_JTD.properties.status.enum).toEqual(["pending", "in_progress", "completed", "cancelled", "superseded"])
  expect(COMMENT_INPUT.properties.content.maxLength).toBe(1000)
})

test("GREEN TARGET: a junk parameter is rejected before the store — E_ADD_EXTRA_PROPERTY, zero side effects", async () => {
  const before = JSON.parse((await executeList({ all: true }, {})).content).length
  // 'before' is the historic junk param models used to inject
  const e = envelope((await executeAdd({ rollout_id: "ses_junk", todo: "t", md_content: "body", before: "2020-01-01" }, {})).content)
  expect(e.code).toBe("E_ADD_EXTRA_PROPERTY")
  expect(e.message).toContain("'before' is not a legal parameter")
  const after = JSON.parse((await executeList({ all: true }, {})).content).length
  expect(after).toBe(before) // rejected BEFORE the store: nothing was created
})

test("GREEN TARGET: a wrong-typed id is rejected by JTD — E_GET_BAD_ID / E_COMMENT_BAD_ID", async () => {
  const e1 = envelope((await executeGet({ id: "seven" }, {})).content)
  expect(e1.code).toBe("E_GET_BAD_ID")
  expect(e1.message).toContain("wrong type")
  const e2 = envelope((await executeComment({ id: "seven", content: "x" }, {})).content)
  expect(e2.code).toBe("E_COMMENT_BAD_ID")
})

test("GREEN TARGET: a bogus status is rejected by the JTD enum — E_STATUS_BAD_STATUS with the legal values; corrected_call re-emitted verbatim succeeds", async () => {
  const created = await add("enum gate test", "ses_enum")
  const e = envelope((await executeStatus({ id: created.id, rollout_id: "ses_enum", status: "bogus" }, {})).content)
  expect(e.code).toBe("E_STATUS_BAD_STATUS")
  expect(e.message).toContain("is not one of the legal values")
  expect(e.message).toContain("pending|in_progress|completed|cancelled|superseded")
  // corrected_call is legal: verbatim re-emit succeeds
  const retry = JSON.parse((await executeStatus(e.corrected_call, { sessionID: "ses_enum" })).content)
  expect(retry.status).toBe("pending")
})

test("GREEN TARGET: a missing required param is rejected by JTD with the stable code — E_STATUS_MISSING_STATUS", async () => {
  const created = await add("jtd missing test", "ses_jtdm")
  const e = envelope((await executeStatus({ id: created.id, rollout_id: "ses_jtdm" }, {})).content)
  expect(e.code).toBe("E_STATUS_MISSING_STATUS")
  expect(e.message).toContain("ticket_status requires 'status'")
})

test("the todowrite mirror is unchanged: flushing 'N: …' closes ticket N for the flushing session only", async () => {
  const created = await add("mirror test", "ses_mirror")
  const store = new TicketStore(ticketDbPath())
  const changed = store.syncStatuses([{ content: `${created.id}: mirror`, status: "completed" }], "ses_mirror")
  expect(changed).toEqual([created.id])
  const row = JSON.parse((await executeGet({ id: created.id }, {})).content)
  expect(row.status).toBe("completed")
  // scoped: another session's flush never touches it
  const changed2 = store.syncStatuses([{ content: `${created.id}: mirror`, status: "in_progress" }], "ses_other")
  expect(changed2).toEqual([])
  store.close()
})

test("soft-delete is owner-gated and atomic, hides by default, and is idempotent", async () => {
  const created = await add("softdel test", "ses_sd")
  const store = new TicketStore(ticketDbPath())

  const refused = envelope((await executeDelete({ id: created.id, rollout_id: "ses_wrong", content: "must not land" }, { sessionID: "ses_x" })).content)
  expect(refused.code).toBe("E_DELETE_REFUSED")
  expect(store.get(created.id)?.deleted_at).toBeNull()
  expect(store.getComments(created.id)).toEqual([])

  const tooLong = envelope((await executeDelete({ id: created.id, rollout_id: "ses_sd", content: "x".repeat(1001) }, { sessionID: "ses_sd" })).content)
  expect(tooLong.code).toBe("E_DELETE_TOO_LONG")
  expect(store.get(created.id)?.deleted_at).toBeNull()
  expect(store.getComments(created.id)).toEqual([])

  const deleted = JSON.parse((await executeDelete({ id: created.id, rollout_id: "ses_sd", content: "done, retiring" }, { sessionID: "ses_sd" })).content)
  expect(deleted.deleted_at).toBeTruthy()
  expect(store.getComments(created.id).map((comment) => comment.content)).toEqual(["done, retiring"])
  expect(store.getComments(created.id)[0].author_rollout_id).toBe("ses_sd")

  const hidden = JSON.parse((await executeList({ rollout_id: "ses_sd" }, {})).content)
  expect(hidden.some((r: { id: number }) => r.id === created.id)).toBe(false)
  const shown = JSON.parse((await executeList({ rollout_id: "ses_sd", include_deleted: true }, {})).content)
  expect(shown.some((r: { id: number }) => r.id === created.id)).toBe(true)

  expect(store.syncStatuses([{ content: `${created.id}: softdel test`, status: "completed" }], "ses_sd")).toEqual([])
  expect(store.get(created.id)?.status).toBe("pending")

  const again = JSON.parse((await executeDelete({ id: created.id, rollout_id: "ses_sd", content: "again" }, { sessionID: "ses_sd" })).content)
  expect(again.deleted_at).toBe(deleted.deleted_at)
  expect(store.getComments(created.id).map((comment) => comment.content)).toEqual(["done, retiring"])
  store.close()
})

test("Vibe PLUGIN_DATA is authoritative and direct runs still honor TICKET_DB_HOME", () => {
  const previousPluginData = process.env.PLUGIN_DATA
  const previousTicketDbHome = process.env.TICKET_DB_HOME
  try {
    process.env.PLUGIN_DATA = "/vibe/plugin-data/ticketing"
    process.env.TICKET_DB_HOME = "/direct/ticket-home"
    expect(ticketDbPath()).toBe("/vibe/plugin-data/ticketing/ticket.db")

    delete process.env.PLUGIN_DATA
    expect(ticketDbPath()).toBe("/direct/ticket-home/ticket.db")

    delete process.env.TICKET_DB_HOME
    expect(ticketDbPath()).toBe(legacyTicketDbPath())
  } finally {
    if (previousPluginData === undefined) delete process.env.PLUGIN_DATA
    else process.env.PLUGIN_DATA = previousPluginData
    if (previousTicketDbHome === undefined) delete process.env.TICKET_DB_HOME
    else process.env.TICKET_DB_HOME = previousTicketDbHome
  }
})

test("legacy database migration copies committed rows and leaves the source in place", () => {
  const dir = mkdtempSync(join(".tmp", "ticket-migrate-"))
  const source = join(dir, "legacy", "ticket.db")
  const target = join(dir, "plugin-data", "ticket.db")
  mkdirSync(join(dir, "legacy"), { recursive: true })
  const legacy = new Database(source)
  legacy.exec("CREATE TABLE ticket (id INTEGER PRIMARY KEY, todo TEXT NOT NULL)")
  legacy.run("INSERT INTO ticket (id, todo) VALUES (?, ?)", [1, "preserve me"])
  legacy.close()

  expect(migrateLegacyDatabase(source, target)).toBe(true)
  expect(existsSync(source)).toBe(true)
  const migrated = new Database(target)
  expect(migrated.query("SELECT todo FROM ticket WHERE id = 1").get()).toEqual({ todo: "preserve me" })
  migrated.close()
  expect(migrateLegacyDatabase(source, target)).toBe(false)
})

test("opening a Vibe store migrates the former default database into PLUGIN_DATA", () => {
  const previousHome = process.env.HOME
  const previousPluginData = process.env.PLUGIN_DATA
  const previousTicketDbHome = process.env.TICKET_DB_HOME
  const home = mkdtempSync(join(".tmp", "ticket-vibe-home-"))
  try {
    process.env.HOME = home
    process.env.PLUGIN_DATA = join(home, ".vibe", "plugin-data", "ticketing")
    delete process.env.TICKET_DB_HOME
    const source = legacyTicketDbPath()
    mkdirSync(join(home, ".config", "mistral-vibe", "mistral-vibe-ticketing"), { recursive: true })
    const legacy = new Database(source)
    legacy.exec(`
      CREATE TABLE ticket (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        todo TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        rollout_id TEXT NOT NULL,
        last_actor TEXT,
        md_content TEXT
      );
      CREATE TABLE ticket_comment (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        content TEXT NOT NULL,
        author_rollout_id TEXT
      );
    `)
    legacy.run("INSERT INTO ticket (created_at, updated_at, todo, rollout_id, md_content) VALUES (?, ?, ?, ?, ?)", [
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z",
      "legacy vibe ticket",
      "legacy-session",
      "legacy body",
    ])
    legacy.close()

    const store = new TicketStore()
    expect(store.get(1)).toMatchObject({ todo: "legacy vibe ticket", deleted_at: null })
    expect(ticketDbPath()).toBe(join(home, ".vibe", "plugin-data", "ticketing", "ticket.db"))
    expect(existsSync(source)).toBe(true)
    store.close()
  } finally {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    if (previousPluginData === undefined) delete process.env.PLUGIN_DATA
    else process.env.PLUGIN_DATA = previousPluginData
    if (previousTicketDbHome === undefined) delete process.env.TICKET_DB_HOME
    else process.env.TICKET_DB_HOME = previousTicketDbHome
  }
})

test("opening a pre-soft-delete database adds deleted_at without losing rows or comments", () => {
  const dir = mkdtempSync(join(".tmp", "ticket-upgrade-"))
  const path = join(dir, "ticket.db")
  const legacy = new Database(path)
  legacy.exec(`
    CREATE TABLE ticket (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      todo TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      rollout_id TEXT NOT NULL,
      last_actor TEXT,
      md_content TEXT
    );
    CREATE TABLE ticket_comment (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      content TEXT NOT NULL CHECK (length(content) <= 1000),
      author_rollout_id TEXT,
      FOREIGN KEY (ticket_id) REFERENCES ticket(id)
    );
  `)
  legacy.run("INSERT INTO ticket (created_at, updated_at, todo, status, rollout_id, md_content) VALUES (?, ?, ?, ?, ?, ?)", [
    "2026-01-01T00:00:00.000Z",
    "2026-01-01T00:00:00.000Z",
    "legacy row",
    "pending",
    "ses_legacy",
    "keep me",
  ])
  legacy.run("INSERT INTO ticket_comment (ticket_id, created_at, content) VALUES (?, ?, ?)", [1, "2026-01-01T00:00:00.000Z", "keep comment"])
  legacy.close()

  const upgraded = new TicketStore(path)
  expect(upgraded.get(1)).toMatchObject({ todo: "legacy row", md_content: "keep me", deleted_at: null })
  expect(upgraded.getComments(1)[0].content).toBe("keep comment")
  expect(upgraded.list({ rollout_id: "ses_legacy" }).map((row) => row.id)).toEqual([1])
  upgraded.close()

  const reopened = new TicketStore(path)
  expect(reopened.get(1)?.deleted_at).toBeNull()
  reopened.close()
})
