import assert from "node:assert/strict";
import test from "node:test";
import type { NextApiRequest, NextApiResponse } from "next";
import { seedDemo } from "../src/lib/regulatory/demo";
import type { Actor, AuditEvent } from "../src/lib/regulatory/workflow";

/** The HTTP boundary uses a synthetic Auth/RPC double. PostgreSQL grants and constraints run separately in SQL CI. */
test("production API verifies identity, scopes data, rejects role abuse, and signs only verified tenant output", async () => {
  const environment = {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    REGULATORY_DOWNLOAD_SECRET: process.env.REGULATORY_DOWNLOAD_SECRET,
  };
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://db.test.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= "synthetic-test-only";
  process.env.REGULATORY_DOWNLOAD_SECRET = "synthetic-012345678901234567890123456789";
  const { supabaseAdmin } = await import("../src/lib/supabase-admin");
  const { default: handler } = await import("../src/pages/api/regulatory/index");
  const realAuth = supabaseAdmin.auth.getUser;
  const realRpc = supabaseAdmin.rpc;
  const db = { state: await seedDemo(new Date().toISOString()), revision: 0, head: null as string | null };
  const events: AuditEvent[] = [];
  const users: Record<string, Actor> = {
    edit: { id: "editor", role: "editor", grants: { manual: "edit" } },
    review: { id: "approver", role: "reviewer", grants: { manual: "approve" } },
    fellow: { id: "fellow", role: "reviewer", grants: { manual: "approve" } },
    view: { id: "reader", role: "viewer", grants: { checklist: "view" } },
  };
  supabaseAdmin.auth.getUser = (async (token: string) => users[token] ?
    { data: { user: users[token] }, error: null } : { error: { message: "invalid" } }) as typeof realAuth;
  supabaseAdmin.rpc = (async (name: string, args: Record<string, unknown>) => {
    const actor = Object.values(users).find(member => member.id === args.p_actor);
    if (args.p_org !== "test-org" || !actor) return { error: { code: "42501" } };
    if (name === "regulatory_read_v2") return { data: { role: actor.role, grants: actor.grants, snapshot: db }, error: null };
    if (name === "regulatory_commit_v2") {
      if (args.p_revision !== db.revision) return { data: false, error: null };
      db.state = args.p_state as typeof db.state;
      const event = args.p_event as AuditEvent;
      db.head = event.event_hash;
      db.revision++;
      events.push(event);
      return { data: true, error: null };
    }
    if (name === "regulatory_audit_v2") return { data: events.map((event, index) => ({ event, revision: index + 1 })) };
    throw new Error("Unexpected RPC");
  }) as unknown as typeof realRpc;

  async function request(token: string, body: Record<string, unknown>, org = "test-org", ticket?: string) {
    const reply: { status: number; result: any; headers: Record<string, string> } = { status: 0, result: undefined, headers: {} };
    const response = {
      setHeader(name: string, value: string) { reply.headers[name] = value; },
      status(value: number) { reply.status = value; return this; },
      json(value: unknown) { reply.result = value; },
      send(value: unknown) { reply.result = value; },
    };
    await handler({
      body, headers: { "content-type": "application/json", authorization: "Bearer " + token, "x-regulatory-org": org },
      method: "POST", query: ticket ? { ticket } : {},
    } as unknown as NextApiRequest, response as unknown as NextApiResponse);
    return reply;
  }

  try {
    assert.equal((await request("wrong", { action: "view" })).status, 401);
    assert.equal((await request("edit", { action: "view" }, "other-org")).status, 403);
    const created = await request("edit", { action: "analyze", before: "demo-old", after: "demo-new" });
    assert.equal(created.status, 200);
    const direct = created.result.results.find((item: { kind: string }) => item.kind === "DIRECT_IMPACT");
    const drafted = await request("edit", { action: "propose", runId: created.result.runId,
      changeId: direct.changeId, segmentId: direct.segmentId });
    assert.equal(drafted.status, 200);
    const proposalId = drafted.result.proposalId;
    const authorView = await request("edit", { action: "view" });
    const decisionHash = authorView.result.proposals[0].decisionHash;
    const approval = { action: "review", proposalId, decision: "approve", reason: "確認", confirmed: true, decisionHash };
    assert.equal((await request("edit", approval)).status, 403);
    assert.equal((await request("review", { action: "apply", proposalId })).status, 409);
    const restricted = await request("view", { action: "view" });
    assert.ok(!JSON.stringify(restricted.result).includes("点検業務マニュアル"));
    assert.equal(restricted.result.proposals.length, 0);
    assert.equal((await request("view", { action: "verify", proposalId })).status, 404);
    assert.equal((await request("review", approval)).status, 200);
    assert.equal((await request("review", { action: "apply", proposalId })).status, 200);
    const link = await request("review", { action: "download_link", proposalId });
    assert.equal(link.status, 200);
    const url = new URL(link.result.url, "https://test.invalid");
    const ticket = url.searchParams.get("ticket")!;
    assert.equal((await request("fellow", link.result.body, "test-org", ticket)).status, 403);
    const downloaded = await request("review", link.result.body, "test-org", ticket);
    assert.equal(downloaded.status, 200);
    assert.match(downloaded.result.toString(), /60日間保存する/);
    assert.match(downloaded.headers["Cache-Control"], /no-store/);
    users.review.grants = {};
    assert.equal((await request("review", link.result.body, "test-org", ticket)).status, 404);
    const audit = await request("fellow", { action: "audit", format: "json" });
    const exported = JSON.parse(audit.result);
    assert.ok(exported.verified && exported.projected);
    assert.ok(!audit.result.includes("60日間保存"));
  } finally {
    supabaseAdmin.auth.getUser = realAuth;
    supabaseAdmin.rpc = realRpc;
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
