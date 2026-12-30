// RC-14 y RC-20. La clave está ocupada cuando llega el primer envío real de este navegador.
import assert from "node:assert/strict";
import { action, protectedRows, reload, retain } from "./conflicts.mjs";
import { local, origin, same } from "./return.mjs";

const profile = p => p.evaluate(() => read(records.profile()));
const save = (p, data, rev) => p.evaluate(([data, rev]) => read(records.saveProfile(data, rev)), [data, rev]);
const path = r => new URL(r.url()).pathname;

async function occupy(p, other, resource, submit, inconsistent = false) {
  const target = "/api/v2/" + resource;
  const requests = [];
  const collect = r => { if (path(r) === target && r.method() !== "GET") requests.push(r); };
  p.on("request", collect);
  let prior;
  await p.route(new URL(target, p.url()).href, async route => {
    const { opId, dedupScope } = route.request().postDataJSON();
    prior = await other.evaluate(async ({ opId, dedupScope, resource }) => {
      const closure = resource === "closures";
      const data = closure ? rc.draftReview.input.profile : { step: "goals", answers: { schedule: {
        state: "answered", value: { kind: "fixed_days", weekdays: [2] } } } };
      const response = await fetch("/api/v2/" + (closure ? "profile" : "interview"), {
        method: "PUT", headers: { "Content-Type": "application/json", "X-OpenRep-Client": "2", "X-OpenRep-User": user.id },
        body: JSON.stringify({ opId, dedupScope, baseRev: 0, nonce: crypto.randomUUID().replaceAll("-", ""), data }),
      });
      return { status: response.status, body: await response.json() };
    }, { opId, dedupScope, resource });
    // Único negativo inducido aquí: entregar el 200 de la otra orden sin enviar la nuestra a P2.
    if (inconsistent) return route.fulfill({ status: prior.status, json: prior.body });
    await route.continue();
  }, { times: 1 });
  const [op, response] = await Promise.all([submit(), p.waitForResponse(r => path(r) === target && r.request().method() !== "GET")]);
  p.off("request", collect);
  assert.equal(requests.length, 1);
  assert.equal(response.status(), inconsistent ? 200 : 409);
  if (!inconsistent) assert.equal((await response.json()).code, "operation_conflict");
  assert.deepEqual([prior.status, prior.body.outcome], [200, "created"]);
  const receipt = prior.body.receipt;
  assert.equal(receipt.kind, resource === "closures" ? "PUT /profile" : "PUT /interview");
  assert.deepEqual([op.state, op.failure.code, op.canRetry], ["conflict", "operation_conflict", false]);
  const keep = await retain(p, op);
  await reload(p);
  await keep(op);
  const [{ envelope, conflict }] = protectedRows(await local(p), op);
  const scope = envelope.command.dedupScope;
  assert.ok(scope && receipt.opId === op.opId && receipt.fingerprint !== envelope.fingerprint);
  assert.ok(requests[0].postDataBuffer().equals(Buffer.from(envelope.body)));
  assert.equal(conflict?.firstCollision, inconsistent ? undefined : envelope.fingerprint);
  return { op, keep, receipt, scope };
}

// Exigir la secuencia completa en ambas llamadas, sin consultar el destino del recibo ajeno.
async function inspect(p, { op, receipt, scope }, choice, blocked = false) {
  const responses = [];
  const record = r => responses.push(r);
  p.on("response", record);
  let result;
  try { result = await action(p, op, choice, blocked); }
  finally { p.off("response", record); }
  const suffix = encodeURIComponent(op.opId);
  const expected = [["/operations/" + suffix, 200]];
  const start = op.frozen?.start;
  if (start) {
    expected.unshift(["/closures/" + suffix, 409]);
    expected.push(["/history", start.occurrenceId ? 200 : 404]);
    assert.equal((await responses[0].json()).code, "operation_conflict");
    const detail = responses.at(-1), url = new URL(detail.url());
    const selector = start.occurrenceId ? "occurrenceId" : "sessionId";
    assert.deepEqual([...url.searchParams], [[selector, start[selector]]]);
    assert.equal(await detail.headerValue("X-OpenRep-Occurrence"), start.occurrenceId ? encodeURIComponent(start.occurrenceId) : null);
    if (blocked) assert.equal((await detail.json()).code, "not_found");
  } else if (!blocked) expected.push(["/profile", 200]);
  assert.deepEqual(responses.map(r => [path(r).slice("/api/v2".length), r.status()]), expected);
  const body = await responses[start ? 1 : 0].json();
  assert.deepEqual(body, { opId: op.opId, status: "recorded", receipt, dedupScope: scope, retryAllowed: false });
  return result;
}

async function checkpoint(control) {
  const { db, id, writes } = control;
  const view = async () => [writes.length, await origin(control),
    await db.query("SELECT * FROM method_documents WHERE user_id=$1 ORDER BY kind,id", [id])];
  const before = await view();
  return async () => same(await view(), before, "La comparación o la decisión escribió en la cuenta");
}

export async function profileCollision(control, inconsistent) {
  const p = await control.page(), other = await control.page(await control.profile());
  const original = await p.evaluate(() => ({ ...rc.draftReview.input.profile, level: "advanced", detail: "simple" }));
  assert.equal((await save(p, original, 0)).state, "confirmed");
  const mine = { ...original, level: "beginner" };
  const pair = await occupy(p, other, "profile", () => save(p, mine, 1), inconsistent);
  const { op, keep } = pair, unchanged = await checkpoint(control);
  const seen = await inspect(p, pair, undefined, inconsistent);
  await keep(op);
  await unchanged();
  if (inconsistent) return;
  assert.deepEqual([seen.local, seen.current], [mine, { rev: 1, data: original }]);
  assert.deepEqual(await inspect(p, pair, "edit"), { status: "resolved", active: null });
  await keep();
  await unchanged();
  assert.deepEqual(await profile(p), seen.current);
  const next = { ...seen.current.data, detail: "detailed" };
  const receipt = async () => (await origin(control)).receipts.find(r => r.op_id === op.opId);
  const before = await receipt();
  assert.equal(before.fingerprint, pair.receipt.fingerprint);
  const count = control.writes.length;
  const [saved, update] = await Promise.all([
    save(p, next, seen.current.rev),
    p.waitForRequest(r => path(r) === "/api/v2/profile" && r.method() === "PUT"),
  ]);
  assert.deepEqual(control.writes.slice(count), [{ path: "/api/v2/profile", status: 200 }]);
  assert.deepEqual([update.postDataJSON().opId, update.postDataJSON().baseRev], [saved.opId, seen.current.rev]);
  assert.equal(saved.state, "confirmed");
  assert.notEqual(saved.opId, op.opId);
  assert.deepEqual(await profile(p), { rev: 2, data: next });
  assert.deepEqual(await receipt(), before);
}

export async function closureCollision(control, planned) {
  const p = await control.page(), other = await control.page(await control.profile());
  const doc = planned ? await other.evaluate(() => accept()) : undefined;
  await p.evaluate(d => work(d), doc);
  const winner = planned ? await other.evaluate(async d => confirm(session.close(await work(d), {})), doc) : null;
  const pair = await occupy(p, other, "closures", () => p.evaluate(() => read(session.close(state().active, {}))));
  const { op, keep } = pair, unchanged = await checkpoint(control);
  const seen = await inspect(p, pair, undefined, !planned);
  await keep(op);
  assert.equal((await p.evaluate(o => operations.retry(o), op)).ok, false);
  if (planned) {
    assert.deepEqual([seen.local, seen.current], [op.frozen, winner]);
    assert.notEqual(winner.sessionId, op.resourceId);
    assert.deepEqual(await inspect(p, pair, "account"), { status: "resolved", active: null });
    await keep();
    const current = await p.evaluate(() => window.current());
    assert.deepEqual(current.reservations, []);
    assert.equal(current.agenda.states.find(o => o.occurrenceId === op.frozen.start.occurrenceId).status, "completed");
  } else {
    await reload(p);
    await keep(op);
  }
  await unchanged();
}
