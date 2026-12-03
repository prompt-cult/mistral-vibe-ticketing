import { test, expect, beforeAll } from "bun:test"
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

test("MCP tools/list exposes all ten tools and ticket_help runs over stdio", async () => {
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
    "ticket_delete",
    "ticket_rules",
    "ticket_help",
    "session_id_write_marker",
    "session_id_find_marker",
  ])
  expect(responses[1].result.content[0].text).toContain("ticket_delete")
  expect(responses[1].result.content[0].text).toContain("One-to-one:")
})
