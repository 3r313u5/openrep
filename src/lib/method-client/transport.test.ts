import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { closeSession, startSession } from "../method/session.ts";
import { HttpFailure, lookup, makeEnvelope, receipt, segment, transport, verifyEnvelope } from "./transport.ts";
import type { Access } from "./types.ts";

const access: Access = { owner: "u:A", generation: 1, current: () => true, legacyBlocked: () => false };
const instant = "2026-12-29T22:55:00Z";
const id = "550e8400-e29b-41d4-a716-446655440000";
const draft = startSession({ sessionId: id, startedAt: instant });
const data = closeSession(draft, { closedAt: instant, confirmEmpty: true });

test("el lector de Plan distingue las respuestas precisas de un error parcial o de otra clase", async t => {
  const port = transport(access);
  const rejection = { code: "revision_conflict", error: "Revisa los datos" };
  const opaque = { code: "not_found", error: "No encontrado" };
  let response: Response;
  t.mock.method(globalThis, "fetch", async (url: string) => url.endsWith("/capabilities") ?
    Response.json({ minClient: 2, methodReadable: true, methodEnabled: true, dedupScope: "ámbito" }) : response);
  await port.capabilities();
  for (const [status, body, expected] of [
    [409, rejection, "revision_conflict"], [409, { ...rejection, currentRev: 2 }, "revision_conflict"],
    [409, { code: rejection.code }, undefined], [409, { ...rejection, currentRev: -1 }, undefined],
    [409, { ...rejection, receipt: null }, undefined], [404, opaque, "not_found"],
    [404, { code: "missing", error: opaque.error }, undefined], [404, rejection, undefined],
  ] as const) {
    response = Response.json(body, { status });
    await assert.rejects(port.request("test", "/api/v2/plans/p/proposals/a"),
      error => error instanceof HttpFailure && error.planError === expected);
  }
});

test("el sobre fija titular, bytes UTF-8 y ruta, sin transmitir la generación ni el titular", async () => {
  const e = await makeEnvelope(access, { kind: "POST /closures", data, baseRev: 0, id }, "ámbito");
  assert.equal(e.owner, access.owner);
  assert.equal(e.path, "/api/v2/closures");
  assert.equal(e.fingerprint, createHash("sha256").update("POST\n/api/v2/closures\n" + e.body).digest("hex"));
  assert.match(e.command.nonce, /^[0-9a-f]{32}$/);
  assert.deepEqual(Object.keys(JSON.parse(e.body)), ["opId", "baseRev", "dedupScope", "nonce", "data"]);
  await verifyEnvelope({ ...access, generation: 3 }, e);
  await assert.rejects(verifyEnvelope({ ...access, owner: "u:B" }, e));
  await assert.rejects(verifyEnvelope(access, { ...e, body: e.body + " " }));
  await assert.rejects(verifyEnvelope(access, { ...e, path: "/api/v2/profile" }));
  await assert.rejects(makeEnvelope(access, { kind: "POST /closures", data, baseRev: 0, id: "ajena" }, "ámbito"));
  for (const unsafe of ["..", ".", "a/b", "a?b", "a#b", ""]) assert.throws(() => segment(unsafe));
});

test("RC-13 exige consulta completa por operación, sesión y acuse que coincida con el cuerpo", async () => {
  const e = await makeEnvelope(access, { kind: "POST /closures", data, baseRev: 0, id }, "scope");
  const opId = e.command.opId;
  const absent = { opId, dedupScope: "scope", status: "absent", receipt: null, retryAllowed: true };
  assert.throws(() => lookup(absent, e));
  assert.throws(() => lookup({ ...absent, current: null, status: "unknown" }, e));
  assert.throws(() => lookup({ ...absent, current: { sessionId: "otra", rev: 1, state: "completed" } }, e));
  assert.equal(lookup({ ...absent, current: null }, e).retryAllowed, true);
  const proof = { opId, kind: e.kind, resourceId: id, appliedRev: 1, fingerprint: e.fingerprint };
  for (const patch of [{ opId: "otra" }, { kind: "PUT /profile" }, { resourceId: "otro" },
    { appliedRev: 0 }, { fingerprint: "" }]) assert.throws(() => receipt({ ...proof, ...patch }, e));
  const result = lookup({ ...absent, status: "recorded", retryAllowed: false, receipt: proof,
    current: { sessionId: id, rev: 3, state: "voided" } }, e);
  assert.equal(result.current?.rev, 3);
  assert.equal(result.receipt?.appliedRev, 1);
});

test("las capacidades no se infieren y una petición invalidada antes del envío no llega a fetch", async t => {
  let generation = 1;
  const port = transport({ ...access, current: () => generation === 1 });
  const spy = t.mock.method(globalThis, "fetch", async () => Response.json({ minClient: 2, methodEnabled: true }));
  await port.capabilities();
  assert.equal(port.scope(), null);
  assert.equal(port.readable(), false);
  await assert.rejects(port.request("late", "/api/v2/profile", undefined, async () => {
    generation = 3;
    return true;
  }));
  assert.equal(spy.mock.callCount(), 1);
});

test("RC-18 · la base condiciona el envío, no la recepción del acuse de esa misma escritura", async t => {
  const port = transport(access);
  const e = await makeEnvelope(access, { kind: "POST /closures", data, baseRev: 0, id }, "scope");
  const proof = { opId: e.command.opId, kind: e.kind, resourceId: id, appliedRev: 1, fingerprint: e.fingerprint };
  let observed = 0;
  const phases: string[] = [];
  const spy = t.mock.method(globalThis, "fetch", async (path: string) => {
    if (path.endsWith("capabilities"))
      return Response.json({ minClient: 2, methodEnabled: true, methodReadable: true, dedupScope: "scope" });
    observed = 3;
    return Response.json({ outcome: "existing", receipt: proof });
  });
  await port.capabilities();
  const guard = async (phase: "write" | "verify") => {
    phases.push(phase);
    return phase !== "write" || observed === e.command.baseRev;
  };
  const reply = await port.request("op", e.path, e, guard);
  assert.deepEqual(receipt(reply.receipt, e), proof);
  assert.deepEqual(phases, ["write", "verify"]);
  await assert.rejects(port.request("op", e.path, e, guard));
  assert.equal(spy.mock.callCount(), 2);
  assert.throws(() => receipt({ ...proof, appliedRev: 3 }, e));
  assert.throws(() => receipt({ ...proof, outcome: "existing" }, e));
  assert.throws(() => lookup({ opId: proof.opId, status: "recorded", retryAllowed: false,
    current: null, receipt: proof, dedupScope: "scope", outcome: "created" }, e));
});

test("RC-18 · una respuesta retenida todavía exige la misma visita y la misma operación", async t => {
  let valid = true;
  const port = transport({ ...access, current: () => valid });
  const e = await makeEnvelope(access, { kind: "POST /closures", data, baseRev: 0, id }, "scope");
  const spy = t.mock.method(globalThis, "fetch", async (path: string) => {
    if (path.endsWith("capabilities"))
      return Response.json({ minClient: 2, methodEnabled: true, methodReadable: true, dedupScope: "scope" });
    return Response.json({ outcome: "created" });
  });
  await port.capabilities();
  await assert.rejects(port.request("op", e.path, e, async phase => phase === "write"));
  await assert.rejects(port.request("op", e.path, e, async phase => {
    if (phase === "verify") valid = false;
    return true;
  }));
  assert.equal(spy.mock.callCount(), 3);
});
