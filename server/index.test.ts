import { test, expect, beforeAll } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdirSync, mkdtempSync } from "node:fs"
import { join } from "node:path"
import plugin from "../plugin.json" with { type: "json" }

let dbHome = ""

beforeAll(() => {
  mkdirSync(".tmp", { recursive: true })
  dbHome = mkdtempSync(join(".tmp", "mcp-test-"))
})

async function rpc(input: unknown[]) {
  const lines = input.map((message) => JSON.stringify(message)).join("\n") + "\n"
  const proc = Bun.spawn(["bun", "run", "server/index.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, TICKET_DB_HOME: dbHome },
    stdin: new Response(lines),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    proc.stdout.text(),
    proc.stderr.text(),
    proc.exited,
  ])
  expect(stderr).toBe("")
  expect(exitCode).toBe(0)
  return stdout.trim().split("\n").map((line) => JSON.parse(line))
}

test("MCP initialize reports the manifest version", async () => {
  const [response] = await rpc([{ jsonrpc: "2.0", id: 1, method: "initialize" }])
  expect(response.result.serverInfo).toEqual({ name: "ticketing", version: plugin.version })
})

test("MCP tools/list exposes all eleven tools and ticket_help runs over stdio", async () => {
  const responses = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ticket_help", arguments: {} } },
  ])
  expect(responses[0].result.tools.map((tool: { name: string }) => tool.name)).toEqual([
    "ticket_add",
    "ticket_get",
    "ticket_list",
    "ticket_comment",
    "ticket_status",
    "ticket_adopt",
    "ticket_delete",
    "ticket_rules",
    "ticket_help",
    "session_id_write_marker",
    "session_id_find_marker",
  ])
  expect(responses[1].result.content[0].text).toContain("ticket_delete")
  expect(responses[1].result.content[0].text).toContain("One-to-one:")
})

test("MCP ticket_adopt atomically transfers ownership and refuses a stale owner", async () => {
  const responses = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ticket_add", arguments: { rollout_id: "ses_before", todo: "adoption test", md_content: "keep body" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ticket_adopt", arguments: { id: 1, from_session_id: "ses_before", to_session_id: "ses_after" } } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ticket_adopt", arguments: { id: 1, from_session_id: "ses_before", to_session_id: "ses_wrong" } } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "ticket_get", arguments: { id: 1 } } },
  ])
  const added = JSON.parse(responses[0].result.content[0].text)
  const adopted = JSON.parse(responses[1].result.content[0].text)
  const refused = JSON.parse(responses[2].result.content[0].text)
  const after = JSON.parse(responses[3].result.content[0].text)
  expect(adopted.rollout_id).toBe("ses_after")
  expect(refused.code).toBe("E_ADOPT_REFUSED")
  expect(after.rollout_id).toBe("ses_after")
  expect(after.md_content).toBe("keep body")
  expect(after.id).toBe(added.id)
})

test("MCP ticket_add requires non-null md_content and fresh schema enforces NOT NULL", async () => {
  const responses = await rpc([
    { jsonrpc: "2.0", id: 1, method: "tools/list" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ticket_add", arguments: { rollout_id: "ses_spec", todo: "omitted body" } } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ticket_add", arguments: { rollout_id: "ses_spec", todo: "null body", md_content: null } } },
  ])
  const addTool = responses[0].result.tools.find((tool: { name: string }) => tool.name === "ticket_add")
  expect(addTool.inputSchema.required).toContain("md_content")
  for (const response of responses.slice(1)) {
    const error = JSON.parse(response.result.content[0].text)
    expect(error.code).toMatch(/^E_ADD_/)
  }
  const db = new Database(join(dbHome, "ticket.db"), { readonly: true })
  try {
    const column = db.query("PRAGMA table_info(ticket)").all().find((row: any) => row.name === "md_content") as { notnull: number } | undefined
    expect(column?.notnull).toBe(1)
  } finally {
    db.close()
  }
})
