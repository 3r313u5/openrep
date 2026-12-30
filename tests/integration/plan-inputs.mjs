// RC-20. La referencia de Perfil puede quedar atrás aunque se conserve la revisión del borrador.
import assert from "node:assert/strict";
import { local, origin, same } from "./return.mjs";
import { protectedRows, reload, retain } from "./conflicts.mjs";

const planId = "concurrent";
const root = "/api/v2/plans/" + planId;
const profile = p => p.evaluate(() => read(records.profile()));
const draft = p => p.evaluate(id => read(records.draft(id)), planId);
const plan = p => p.evaluate(() => current());
const answers = p => p.evaluate(() => read(records.interview()));
const path = r => new URL(r.url()).pathname;

async function advanceProfile(a) {
  return a.evaluate(async () => {
    const { data, rev } = await read(records.profile());
    const detail = data.detail === "simple" ? "detailed" : "simple";
    return confirm(records.saveProfile({ ...data, detail }, rev));
  });
}

async function prepare(control, kind) {
  const a = await control.page(), b = await control.page(await control.profile());
  const editing = kind === "draft", initialRev = editing ? 2 : 5;
  const initial = await a.evaluate(async ({ planId, initialRev }) => {
    const { input } = structuredClone(rc.draftReview);
    await confirm(records.saveProfile(input.profile, 0));
    const base = { ...asDraft(input.base), planId, baseVersion: 0, weeklyFrequency: 1 };
    base.days[0].weekday = 1;
    const initial = await accept(base);
    const copy = { ...input.draft, planId, weeklyFrequency: 2 };
    copy.days[0].weekday = 2;
    for (let rev = 1; rev < initialRev; rev++) await confirm(records.saveDraft(copy, rev));
    for (let rev = 0; rev < 6; rev++) await confirm(records.saveInterview({ step: "goals", answers: {
      schedule: { state: "answered", value: { kind: "fixed_days", weekdays: [1 + rev % 2] } },
    } }, rev));
    return initial;
  }, { planId, initialRev });
  // Un intento independiente de la misma visita conserva su propio enlace.
  const earlier = await answers(b);
  await a.evaluate(async () => confirm(records.saveInterview({ step: "goals", answers: {
    schedule: { state: "answered", value: { kind: "fixed_days", weekdays: [3] } },
  } }, 6)));
  const other = await b.evaluate(doc => read(records.saveInterview(doc.data, doc.rev)), earlier);
  assert.deepEqual([earlier.rev, other.state, other.failure.code], [6, "conflict", "revision_conflict"]);
  const interview = await answers(b), seen = await draft(b);
  assert.deepEqual([interview.rev, seen.rev, seen.data.origin, seen.data.profileRev, (await profile(b)).rev],
    [7, initialRev, "method", 1, 1]);
  assert.deepEqual(await plan(b), initial);
  const localData = await b.evaluate(({ initial, seen, editing }) => {
    if (!editing) return buildPlanReview(initial.data, seen.data, seen.rev, "proposal-renewed").proposal;
    const data = seen.data, list = data.days[0].slots;
    list.push({ ...list[0], slotId: "militar-5", ordinal: list.length + 1, variant: "press_militar",
      target: { ...list[0].target, weightKg: 32.5, reps: 8, restSec: 105 } });
    return data;
  }, { initial, seen, editing });
  const url = root + (editing ? "/draft" : "/proposals");
  const method = editing ? "PUT" : "POST";
  if (editing) {
    await advanceProfile(a);
    // El guardado del caso 112 se hizo tras consultar las entradas, incluido Perfil 2.
    assert.deepEqual(await draft(b), seen);
    assert.deepEqual(await answers(b), interview);
    assert.equal((await profile(b)).rev, 2);
    assert.deepEqual(await plan(b), initial);
  } else {
    await b.route(new URL(url, b.url()).href, async route => {
      await advanceProfile(a);
      await advanceProfile(a);
      await route.continue();
    }, { times: 1 });
  }
  const [op, response] = await Promise.all([
    b.evaluate(({ editing, localData, rev }) => read(editing ? records.saveDraft(localData, rev) : records.propose(localData)),
      { editing, localData, rev: seen.rev }),
    b.waitForResponse(r => r.request().method() === method && path(r) === url),
  ]);
  assert.equal(response.status(), 409);
  const error = await response.json();
  assert.ok(typeof error.error === "string" && !error.receipt);
  assert.deepEqual([error.code, op.state, op.failure.code, op.canRetry],
    ["revision_conflict", "conflict", "revision_conflict", false]);
  const keep = await retain(b, op, other);
  await reload(b);
  await keep(op, other);
  const [held, links] = protectedRows(await local(b), op);
  const { envelope } = held;
  assert.equal(envelope.owner, "u:" + control.id);
  assert.equal(envelope.body, response.request().postData());
  assert.deepEqual([envelope.command.opId, envelope.command.baseRev, envelope.command.data],
    [op.opId, editing ? seen.rev : 0, localData]);
  assert.ok(envelope.command.dedupScope && !held.repeated);
  assert.equal(links[0][0][2], editing ? "/plans/concurrent/draft" : "/plans/concurrent/proposals/proposal-renewed");
  assert.deepEqual(await draft(b), seen);
  assert.deepEqual(await plan(b), initial);
  assert.deepEqual(await answers(b), interview);
  const live = await profile(b);
  assert.equal(live.rev, editing ? 2 : 3);
  assert.equal(control.writes.filter(w => w.path === url && w.status === 409).length, 1);
  const x = { control, a, b, op, other, keep, initial, seen, live, interview, localData, envelope, editing,
    proof: held.conflict?.firstRevision, unrelated: protectedRows(await local(b), other) };
  const writes = control.writes.length;
  assert.equal((await b.evaluate(item => operations.retry(item), op)).ok, false);
  assert.equal(control.writes.length, writes);
  return x;
}

// Las instancias que confirman una elección no se serializan de vuelta al cliente.
async function act({ b, op }, step, data) {
  return b.evaluate(async ({ opId, rev, step, data }) => {
    const visit = client, token = window.inputAction = {};
    const current = () => client === visit && visit.current() && window.inputAction === token;
    try {
      const prior = window.inputReview;
      if (step === "compare") {
        const response = await visit.operations.compare({ opId, rev }, current);
        window.inputReview = response.ok ? response.value : undefined;
        return response;
      }
      const choice = step === "replace" ? "edit" : step;
      if (prior?.opId !== opId || prior.rev !== rev || !prior.choices.includes(choice))
        throw Error("Falta la elección en la comparación de esta visita");
      delete window.inputReview;
      const response = step === "replace" ? await visit.operations.replaceDraft(prior, data, current)
        : await visit.operations.resolve(prior, choice, current);
      if (response.ok && response.value.status === "changed") window.inputReview = response.value.comparison;
      return response;
    } finally { delete window.inputAction; }
  }, { opId: op.opId, rev: op.rev, step, data });
}

// La consulta del propio recibo y las entradas se repiten incluso al confirmar una elección.
async function inspect(x, step = "compare", data) {
  const { b, op, other, keep, control, envelope, editing, localData } = x;
  const before = await origin(control), count = control.writes.length, seen = [];
  const record = r => seen.push(r);
  let beforePut;
  const sending = r => {
    if (r.method() === "PUT" && path(r) === root + "/draft") beforePut ??= seen.slice();
  };
  b.on("response", record);
  b.on("request", sending);
  const reply = await act(x, step, data).finally(() => {
    b.off("response", record);
    b.off("request", sending);
  });
  assert.ok(reply.ok, op.kind + " · " + step + " · " + reply.reason);
  assert.ok(x.proof && x.proof.owner === envelope.owner && x.proof.generation === envelope.accessGeneration &&
    x.proof.fingerprint === envelope.fingerprint, "Falta la procedencia del primer rechazo tras recargar");
  const value = reply.value, sent = value.status === "submitted";
  const result = step === "compare" ? value : value.comparison;
  assert.equal(!!beforePut, sent);
  if (!sent) {
    assert.ok(seen.every(r => r.request().method() === "GET"));
    assert.equal(control.writes.length, count);
    same(await origin(control), before, "La comparación o retirada tuvo efecto en la cuenta");
    if (value.status === "resolved") await keep(other);
    else await keep(op, other);
  }
  const lookup = (url, status = 200) => {
    const found = (beforePut ?? seen).find(r => path(r) === "/api/v2" + url && r.request().method() === "GET");
    assert.equal(found?.status(), status, "Falta releer " + url);
    return found.json();
  };
  const proof = await lookup("/operations/" + encodeURIComponent(op.opId));
  assert.deepEqual([proof.status, proof.opId, proof.retryAllowed, proof.receipt], ["absent", op.opId, true, null]);
  assert.ok(!proof.current && proof.dedupScope === envelope.command.dedupScope &&
    proof.dedupScope === before.account.dedup_scope);
  const pointer = await lookup("/plans/current");
  assert.deepEqual([pointer.rev, pointer.data], [x.initial.rev, x.initial.data]);
  const currentDraft = await lookup("/plans/concurrent/draft");
  assert.deepEqual([currentDraft.data.planId, currentDraft.data.baseVersion], [planId, pointer.data.plan.version]);
  if (!sent) assert.deepEqual(currentDraft, await draft(x.a));
  assert.deepEqual(await lookup("/profile"), await profile(x.a));
  if (editing) assert.deepEqual(await lookup("/interview"), x.interview);
  else assert.equal((await lookup("/plans/concurrent/proposals/" + op.resourceId, 404)).code, "not_found");
  if (step === "compare" || value.status === "changed") {
    assert.ok(result, "La elección requiere una comparación nueva");
    for (const key of ["kind", "opId", "rev", "resourceId"]) assert.equal(result[key], op[key]);
    assert.deepEqual(result.local, localData);
    assert.equal(result.baseRev, envelope.command.baseRev);
    assert.ok(result.choices.includes("account"));
    if (editing) {
      assert.ok(result.choices.includes("edit"));
      assert.deepEqual([result.current.rev, result.current.data], [currentDraft.rev, currentDraft.data]);
    }
  }
  return value;
}

async function proposal(x, changes) {
  const { a, b, control, op, other, keep, seen, initial } = x;
  const start = control.writes.length;
  await inspect(x);
  const updated = { ...seen.data, profileRev: x.live.rev };
  if (changes) {
    // Cada avance invalida la elección anterior, incluso si sigue sin existir la propuesta.
    await advanceProfile(a);
    assert.equal((await inspect(x, "account")).status, "changed");
    updated.profileRev = (await profile(a)).rev;
    await a.evaluate(([data, rev]) => confirm(records.saveDraft(data, rev)), [updated, seen.rev]);
    assert.equal((await inspect(x, "account")).status, "changed");
    await reload(b);
    await keep(op, other);
    await inspect(x);
  }
  assert.deepEqual(await inspect(x, "account"), { status: "resolved", active: null });
  await reload(b);
  await keep(other);
  assert.deepEqual(await plan(b), initial);
  if (!changes) {
    // B retira primero el alta rechazada. Actualizar el borrador es una acción posterior.
    assert.equal(control.writes.length, start);
    assert.deepEqual(await draft(b), seen);
    assert.deepEqual([seen.rev, seen.data.profileRev, updated.profileRev], [5, 1, 3]);
    const saved = await b.evaluate(([data, rev]) => read(records.saveDraft(data, rev)), [updated, seen.rev]);
    assert.equal(saved.state, "confirmed");
    assert.ok(![op.opId, other.opId].includes(saved.opId));
    assert.deepEqual(control.writes.slice(start), [{ path: root + "/draft", status: 200 }]);
    await keep(other);
  }
  assert.deepEqual(await draft(b), { rev: seen.rev + 1, data: updated });
  const count = control.writes.length;
  const fresh = await b.evaluate(async () => {
    const doc = await current(), d = await read(records.draft("concurrent"));
    const { proposal } = buildPlanReview(doc.data, d.data, d.rev, "proposal-after-409");
    const created = await read(records.propose(proposal));
    if (created.state !== "confirmed") throw Error("Alta sin confirmar");
    const { proposalId } = proposal;
    const saved = await read(records.proposal("concurrent", proposalId));
    const decisions = saved.data.changes.map(({ changeId }) => ({ changeId, decision: "rejected" }));
    const decided = await read(records.decide({ base: doc.data.plan, proposalId, decisions }, saved.rev));
    return { created, decided, doc: await read(records.proposal("concurrent", proposalId)) };
  });
  assert.equal(new Set([op.opId, other.opId, fresh.created.opId, fresh.decided.opId]).size, 4);
  assert.notEqual(fresh.created.resourceId, op.resourceId);
  assert.deepEqual([fresh.decided.state, fresh.doc.rev, fresh.doc.data.draftRev], ["confirmed", 2, seen.rev + 1]);
  assert.ok(fresh.doc.data.changes.length && fresh.doc.data.changes.every(c => c.decision === "rejected"));
  assert.deepEqual(control.writes.slice(count), ["proposals", "decisions"].map(p => ({ path: root + "/" + p, status: 200 })));
  await keep(other);
}

// La orden y el enlace ya deben estar en IndexedDB antes de que el PUT llegue al servidor.
function handoff(x, rows, body, data, baseRev) {
  const { op, other, envelope } = x, { opId } = JSON.parse(body);
  assert.ok(opId && opId !== op.opId && opId !== other.opId);
  const saved = rows.find(([[, t, k]]) => t === "operation" && k === opId)?.[1];
  assert.ok(saved && !saved.receipt && saved.view.opId === opId);
  const [next, links] = protectedRows(rows, saved.view);
  assert.equal(links[0][0][2], "/plans/concurrent/draft");
  assert.equal(next.envelope.body, body);
  for (const key of ["owner", "accessGeneration", "kind", "resourceId", "verb", "path"])
    assert.equal(next.envelope[key], envelope[key]);
  const cmd = next.envelope.command;
  assert.deepEqual([cmd.opId, cmd.baseRev, cmd.data], [opId, baseRev, data]);
  assert.ok(cmd.dedupScope === envelope.command.dedupScope && next.envelope.fingerprint !== envelope.fingerprint);
  assert.ok(!rows.some(([[, t, k], v]) => (t === "operation" && k === op.opId) || (t === "inflight" && v === op.opId)));
  same(protectedRows(rows, other), x.unrelated, "Se tocó la otra escritura durante el relevo");
  return opId;
}

async function editor(x) {
  const { b, op, other, keep } = x;
  await inspect(x);
  // Entrar en el editor conserva la comparación, la orden original y su enlace.
  await reload(b);
  await keep(op, other);
  await inspect(x);
  const count = x.control.writes.length;
  assert.equal((await act(x, "edit")).ok, false, "resolve(edit) retiró el borrador de método");
  await keep(op, other);
  assert.equal(x.control.writes.length, count);
  await inspect(x);
}

async function replace(x) {
  const { a, b, control, localData, live, seen, other, keep } = x;
  await editor(x);
  await advanceProfile(a);
  assert.equal((await inspect(x, "replace", { ...localData, profileRev: live.rev })).status, "changed");
  const data = { ...localData, profileRev: (await profile(a)).rev };
  const remote = structuredClone(seen.data);
  remote.profileRev = data.profileRev;
  remote.days[0].name = "Edición independiente de A";
  await a.evaluate(([copy, rev]) => confirm(records.saveDraft(copy, rev)), [remote, seen.rev]);
  const changed = await inspect(x, "replace", data);
  assert.equal(changed.status, "changed");
  assert.deepEqual(changed.comparison.current, { rev: seen.rev + 1, data: remote });
  const count = control.writes.length, attempts = [];
  const endpoint = new URL(root + "/draft", b.url()).href;
  const track = async route => {
    const req = route.request();
    try {
      if (req.method() === "PUT") attempts.push([await local(b), req.postData()]);
    } finally { await route.continue(); }
  };
  await b.route(endpoint, track);
  const result = await inspect(x, "replace", data).finally(() => b.unroute(endpoint, track));
  assert.equal(result.status, "submitted");
  assert.equal(attempts.length, 1);
  const id = handoff(x, ...attempts[0], data, seen.rev + 1);
  assert.deepEqual([result.operation.opId, result.operation.state], [id, "confirmed"]);
  assert.equal((await origin(control)).receipts.filter(r => r.op_id === id).length, 1);
  assert.deepEqual(control.writes.slice(count), [{ path: root + "/draft", status: 200 }]);
  await reload(b);
  await keep(other);
  assert.deepEqual(await draft(b), { rev: seen.rev + 2, data });
  assert.deepEqual(await draft(a), await draft(b));
}

export async function planInputs(control, kind) {
  const x = await prepare(control, kind);
  if (x.editing) await replace(x);
  else await proposal(x, kind === "proposal-changed");
  assert.deepEqual(await plan(x.b), x.initial);
  assert.deepEqual(await answers(x.b), x.interview);
  assert.ok(!(await origin(control)).receipts.some(r => r.op_id === x.op.opId || r.op_id === x.other.opId));
}
