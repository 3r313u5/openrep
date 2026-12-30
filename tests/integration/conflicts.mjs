// Salida del 409 desde el navegador que perdió la escritura. Solo el cliente modifica IndexedDB.
import assert from "node:assert/strict";
import { local, origin, same } from "./return.mjs";

const row = (rows, type, key) => rows.find(([[, t, k]]) => t === type && k === key)?.[1];
const pending = p => p.evaluate(() => state().pending);
const detail = (p, id) => p.evaluate(id => read(records.session(id)), id);
const ticket = op => "/api/v2/" + (op.frozen ? "closures/" : "operations/") + encodeURIComponent(op.opId);

export async function reload(p) {
  await p.reload();
  await p.waitForFunction(() => window.ready);
}

// Revisar las reservas además de la vista. Una operación ajena debe conservar incluso los bytes.
export function protectedRows(rows, op) {
  const saved = row(rows, "operation", op.opId);
  assert.ok(saved && !saved.receipt && saved.view.rev === op.rev && saved.view.state === op.state);
  const links = rows.filter(([[, type], value]) => type === "inflight" && value === op.opId);
  assert.equal(links.length, 1);
  if (!op.frozen) return [saved, links];
  const { sessionId, occurrenceId } = op.frozen.start;
  const hold = row(rows, "session", sessionId);
  assert.equal(hold?.opId, op.opId);
  if (occurrenceId) assert.deepEqual(row(rows, "occurrence", occurrenceId), hold);
  same(saved.envelope.command.data, op.frozen, "Cierre local distinto");
  return [saved, links, hold];
}

export async function retain(p, ...ops) {
  const initial = await local(p);
  const before = ops.map(op => protectedRows(initial, op));
  return async (...kept) => {
    const rows = await local(p), visible = await pending(p);
    for (const [i, op] of ops.entries()) {
      if (kept.includes(op)) {
        same(protectedRows(rows, op), before[i], "Operación o enlace modificado");
        same(visible.find(o => o.opId === op.opId), op, "Pendiente alterado");
      } else {
        assert.ok(!visible.some(o => o.opId === op.opId));
        assert.ok(!row(rows, "operation", op.opId));
        assert.ok(!rows.some(([[, t], v]) => t === "inflight" ? v === op.opId :
          (t === "session" || t === "occurrence") && v.opId === op.opId));
      }
    }
  };
}

// La instancia de comparación nunca sale de la visita para volver como argumento clonado.
export async function action(p, op, choice, failure = false) {
  const requests = [];
  const track = r => requests.push([r.method(), new URL(r.url())]);
  p.on("request", track);
  let result;
  try {
    result = await p.evaluate(async ({ opId, rev, choice }) => {
      const visit = client, token = window.actionToken = {};
      const current = () => client === visit && visit.current() && window.actionToken === token;
      const previous = window.comparison;
      delete window.comparison;
      try {
        if (choice && (previous?.opId !== opId || previous.rev !== rev || !previous.choices.includes(choice)))
          throw Error("Elección no ofrecida para esta operación");
        const reply = choice ? await client.operations.resolve(previous, choice, current)
          : await client.operations.compare({ opId, rev }, current);
        if (reply.ok) window.comparison = choice ? reply.value.comparison : reply.value;
        return reply;
      } finally { delete window.actionToken; }
    }, { opId: op.opId, rev: op.rev, choice });
  } finally { p.off("request", track); }
  assert.ok(requests.every(([m]) => m === "GET"));
  if (failure) return assert.equal(result.ok, false);
  assert.ok(result.ok, result.reason);
  assert.ok(requests.some(([, url]) => url.pathname === ticket(op)), "Falta la lectura del propio recibo");
  const resource = op.frozen ? "/history" : op.kind === "PUT /profile" ? "/profile"
    : "/plans/concurrent/proposals/" + encodeURIComponent(op.resourceId);
  assert.ok(requests.some(([, url]) => url.pathname === "/api/v2" + resource &&
    (!op.frozen || url.searchParams.get("occurrenceId") === op.frozen.start.occurrenceId)), "Falta releer el destino");
  if (op.kind === "POST /plans/{planId}/decisions") {
    for (const path of ["/plans/current", "/plans/concurrent/draft"])
      assert.ok(requests.some(([, url]) => url.pathname === "/api/v2" + path), "Falta contrastar " + path);
  }
  const comparison = choice ? result.value.comparison : result.value;
  if (comparison) {
    for (const key of ["kind", "opId", "rev", "resourceId"]) assert.equal(comparison[key], op[key]);
    assert.ok(comparison.choices.includes("account"));
  }
  return result.value;
}

const resolved = { status: "resolved", active: null };

export async function documents(control, a, b, decision, draft, plan) {
  const { writes } = control;
  assert.equal(decision.state, "conflict");
  assert.equal(decision.kind, "POST /plans/{planId}/decisions");
  assert.equal(writes.at(-1).status, 409);
  const seen = await a.evaluate(() => read(records.profile()));
  const winner = { ...seen.data, level: "advanced", detail: "simple" };
  const mine = { ...seen.data, level: "beginner", detail: "detailed" };
  await b.evaluate(async data => confirm(records.saveProfile(data, (await read(records.profile())).rev)), winner);
  const op = await a.evaluate(([data, rev]) => read(records.saveProfile(data, rev)), [mine, seen.rev]);
  assert.equal(writes.at(-1).status, 409);
  assert.equal(op.failure.code, "revision_conflict");
  assert.equal(op.state, "conflict");
  const keep = await retain(a, op, decision), count = writes.length;
  await reload(a);
  await keep(op, decision);
  const latest = await a.evaluate(() => read(records.profile()));
  assert.deepEqual([latest.rev, latest.data], [seen.rev + 1, winner]);
  const edited = { ...latest.data, detail: "detailed" };
  const blocked = await a.evaluate(([data, rev]) => records.saveProfile(data, rev), [edited, latest.rev]);
  assert.equal(blocked.code, "operation_conflict");
  const proposal = await a.evaluate(id => read(records.proposal("concurrent", id)), decision.resourceId);
  assert.equal(proposal.data.proposalId, decision.resourceId);
  assert.equal(writes.length, count);
  const review = await action(a, op);
  assert.deepEqual([review.local, review.baseRev, review.current], [mine, seen.rev, latest]);
  await keep(op, decision);
  assert.deepEqual(await action(a, op, "edit"), resolved);
  await keep(decision);
  assert.deepEqual(await a.evaluate(() => read(records.profile())), latest);
  assert.equal(writes.length, count);
  const [valid, update] = await Promise.all([
    a.evaluate(([data, rev]) => read(records.saveProfile(data, rev)), [edited, latest.rev]),
    a.waitForRequest(r => r.method() === "PUT" && new URL(r.url()).pathname === "/api/v2/profile"),
  ]);
  assert.deepEqual([update.postDataJSON().opId, update.postDataJSON().baseRev], [valid.opId, latest.rev]);
  assert.equal(valid.state, "confirmed");
  assert.notEqual(valid.opId, op.opId);
  const after = await a.evaluate(() => read(records.profile()));
  assert.deepEqual([after.rev, after.data], [latest.rev + 1, edited]);
  await keep(decision);
  // La decisión tiene su propia revisión y depende de un borrador que ya avanzó.
  assert.equal(row(await local(a), "operation", decision.opId).conflict.currentRev, draft.rev);
  assert.deepEqual([proposal.rev, proposal.data.draftRev, draft.rev, plan.rev], [1, 4, 5, 3]);
  await a.route("**/api/v2/profile", route => route.abort(), { times: 1 });
  const pendingEdit = await a.evaluate(({ data, rev }) => read(records.saveProfile({ ...data, detail: "simple" }, rev)), after);
  assert.equal(pendingEdit.state, "uncertain");
  const preserve = await retain(a, pendingEdit);
  const comparison = await action(a, decision);
  assert.deepEqual(comparison.current, proposal);
  assert.equal(comparison.baseRev, proposal.rev);
  assert.deepEqual(comparison.local, row(await local(a), "operation", decision.opId).envelope.command.data);
  assert.deepEqual(await action(a, decision, "account"), resolved);
  await keep();
  await reload(a);
  assert.deepEqual(await a.evaluate(() => current()), plan);
  assert.deepEqual(await a.evaluate(() => read(records.draft("concurrent"))), draft);
  assert.deepEqual(writes.slice(count), [{ path: "/api/v2/profile", status: 200 }]);
  await preserve(pendingEdit);
  assert.deepEqual(await a.evaluate(() => read(records.profile())), after);
  // El control de Perfil también avanzó una entrada del borrador de método.
  // Solo un guardado explícito puede volver a vincularlo al perfil vigente.
  assert.equal(draft.data.profileRev, seen.rev);
  const updated = { ...draft.data, profileRev: after.rev };
  const renewed = await a.evaluate(([data, rev]) => read(records.saveDraft(data, rev)), [updated, draft.rev]);
  assert.equal(renewed.state, "confirmed");
  assert.notEqual(renewed.opId, decision.opId);
  const currentDraft = await a.evaluate(() => read(records.draft("concurrent")));
  assert.deepEqual(currentDraft, { rev: draft.rev + 1, data: updated });
  await preserve(pendingEdit);
  // Con la versión vigente se puede volver a decidir. Descartar todos los cambios
  // deja el plan intacto y solo avanza la nueva propuesta.
  const fresh = await a.evaluate(async () => {
    const doc = await current(), d = await read(records.draft("concurrent"));
    const { proposal } = buildPlanReview(doc.data, d.data, d.rev, "proposal-renewed");
    await confirm(records.propose(proposal));
    const seen = await read(records.proposal("concurrent", proposal.proposalId));
    const decisions = seen.data.changes.map(({ changeId }) => ({ changeId, decision: "rejected" }));
    return read(records.decide({ base: doc.data.plan, proposalId: proposal.proposalId, decisions }, seen.rev));
  });
  assert.equal(fresh.state, "confirmed");
  assert.notEqual(fresh.opId, decision.opId);
  assert.notEqual(fresh.resourceId, decision.resourceId);
  const saved = await a.evaluate(id => read(records.proposal("concurrent", id)), fresh.resourceId);
  assert.deepEqual([saved.rev, saved.data.draftRev], [2, currentDraft.rev]);
  assert.ok(saved.data.changes.length && saved.data.changes.every(c => c.decision === "rejected"));
  assert.deepEqual(await a.evaluate(id => read(records.proposal("concurrent", id)), decision.resourceId), proposal);
  assert.deepEqual(await a.evaluate(() => current()), plan);
  assert.deepEqual(await a.evaluate(() => read(records.draft("concurrent"))), currentDraft);
  assert.deepEqual(writes.slice(count + 1), ["draft", "proposals", "decisions"].map(kind => ({
    path: "/api/v2/plans/concurrent/" + kind, status: 200,
  })));
  await preserve(pendingEdit);
}

// El segundo cierre no llegó al servidor. Solo su comprobación explícita puede habilitar el reintento.
async function companion(p) {
  await p.route("**/api/v2/closures", route => route.abort(), { times: 1 });
  const op = await p.evaluate(async () => {
    const doc = await current();
    return read(session.close(await work({ data: doc.data, occurrences: doc.occurrences.slice(1) }), {}));
  });
  assert.ok(op.frozen.start.occurrenceId);
  assert.equal(op.state, "uncertain");
  assert.equal(op.canRetry, false);
  return op;
}

export async function retire(control, p, loser, winner) {
  const other = await companion(p), keep = await retain(p, loser, other);
  const cut = await origin(control), count = control.writes.length;
  await reload(p);
  await keep(loser, other);
  // Controles sobre la observación, sin alterar la base local del navegador.
  const rows = await local(p);
  const missing = rows.filter(([[, t, k]]) => t !== "operation" || k !== loser.opId);
  assert.throws(() => protectedRows(missing, loser), assert.AssertionError);
  const moved = structuredClone(rows);
  moved.find(([[, t], v]) => t === "inflight" && v === other.opId)[1] = loser.opId;
  assert.throws(() => protectedRows(moved, other), assert.AssertionError);
  const seen = await action(p, loser);
  assert.deepEqual(seen.current, await detail(p, winner.sessionId));
  assert.ok(seen.choices.includes("free"));
  const active = await p.evaluate(async () => {
    const d = await read(session.edit(await work(), { type: "add", slot: slots[1] }));
    return read(session.edit(d, { type: "adjust", id: "s2", adjustment: { weightKg: "62," },
      selection: { positionId: "s2", field: "weightKg", start: 3, end: 3 } }));
  });
  assert.ok(active.draft.rest && active.draft.positions[1].adjustment.weightKg === "62,");
  await action(p, loser, "free", true); // Se ocupó el hueco después de comparar.
  await keep(loser, other);
  await action(p, loser);
  assert.deepEqual(await action(p, loser, "account"), resolved);
  await reload(p);
  await keep(other);
  assert.deepEqual(await p.evaluate(() => state().active), active);
  await occupied(p, loser, "completed");
  assert.equal((await p.evaluate(item => operations.retry(item), other)).ok, false);
  const [checked, response] = await Promise.all([
    p.evaluate(id => check(id), other.opId),
    p.waitForResponse(r => r.request().method() === "GET" && new URL(r.url()).pathname === ticket(other)),
  ]);
  const lookup = await response.json();
  assert.deepEqual([lookup.opId, lookup.status, checked.canRetry], [other.opId, "absent", true]);
  assert.equal(control.writes.length, count);
  same(await origin(control), cut, "Efecto remoto al conservar la sesión de cuenta");
}

async function occupied(p, loser, status) {
  const doc = await p.evaluate(() => current());
  const id = loser.frozen.start.occurrenceId;
  assert.equal(doc.agenda.states.find(o => o.occurrenceId === id).status, status);
  assert.ok(!doc.reservations.some(o => o.occurrenceId === id));
}

export async function dispute(a, b) {
  assert.ok(await a.evaluate(async () => {
    const { createMethodClient } = await import("/src/lib/method-client/client.ts");
    const guest = createMethodClient({ owner: "local", generation: 1, current: () => true, legacyBlocked: () => false });
    await read(guest.refresh());
    return guest.getSnapshot().guest && guest.operations === null;
  }));
  const doc = await a.evaluate(() => accept());
  await a.evaluate(doc => work(doc), doc);
  await b.evaluate(async () => {
    const active = await read(session.start(planned(await current())));
    const id = active.draft.positions[0].positionId;
    const edited = await read(session.edit(active, { type: "adjust", id, adjustment: { weightKg: "55", rir: "2" } }));
    await read(session.edit(edited, { type: "register", id, rirVisible: true }));
  });
  const finish = p => p.evaluate(() => read(session.close(state().active, {})));
  const winner = await finish(a), loser = await finish(b);
  assert.equal(winner.state, "confirmed");
  assert.equal(loser.state, "conflict");
  assert.equal(loser.failure.code, "occurrence_conflict");
  assert.equal(loser.frozen.positions[0].done.rir, 2);
  assert.deepEqual([winner.current.data.closure, loser.frozen].map(c => c.positions[0].done.weightKg), [60, 55]);
  return { winner, loser };
}

export async function get(p, path) {
  return p.evaluate(async path => {
    const r = await fetch("/api/v2/" + path, { headers: { "X-OpenRep-Client": "2", "X-OpenRep-User": user.id } });
    return { status: r.status, link: r.headers.get("X-OpenRep-Occurrence"), cache: r.headers.get("Cache-Control"),
      body: await r.json() };
  }, path);
}

async function linked(p, slot, sessionId) {
  const result = await get(p, "history?occurrenceId=" + encodeURIComponent(slot));
  assert.equal(result.status, 200);
  assert.equal(result.link, encodeURIComponent(slot));
  assert.match(result.cache, /no-store/);
  const actual = await detail(p, sessionId);
  assert.deepEqual(result.body, actual);
  return actual;
}

async function badLink(p, op, link, choice) {
  const value = encodeURIComponent(op.frozen.start.occurrenceId);
  let intercepted;
  await p.route("**/history?occurrenceId=*", async route => {
    const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
    const headers = response.headers(), key = "x-openrep-occurrence";
    intercepted = [response.status(), headers[key]];
    if (link === null) delete headers[key];
    else headers[key] = link;
    await route.fulfill({ status: response.status(), headers, body: await response.body() });
  }, { times: 1 });
  await action(p, op, choice, true);
  assert.deepEqual(intercepted, [200, value]);
}

export async function recover(control, a, b, { winner, loser }, { alreadyVoided = false, stranger } = {}) {
  const other = await companion(b), keep = await retain(b, loser, other);
  const id = winner.resourceId, slot = loser.frozen.start.occurrenceId;
  const before = await origin(control), count = control.writes.length;
  assert.notEqual(other.frozen.start.occurrenceId, slot);
  assert.equal(before.sessions.length, 1);
  assert.equal(before.receipts.filter(r => r.kind === "POST /closures").length, 1);
  await reload(b);
  await keep(loser, other);
  assert.equal((await b.evaluate(item => operations.retry(item), loser)).ok, false);
  if (stranger) {
    const path = "history?occurrenceId=" + encodeURIComponent(slot);
    const foreign = await get(stranger, path), missing = await get(b, "history?occurrenceId=" + encodeURIComponent(other.frozen.start.occurrenceId));
    assert.deepEqual([foreign.status, foreign.link, missing.status, missing.link], [404, null, 404, null]);
    assert.deepEqual(foreign.body, missing.body);
    const mixed = await get(b, path + "&sessionId=" + encodeURIComponent(id));
    assert.deepEqual([mixed.status, mixed.link], [400, null]);
  }
  const read = await linked(b, slot, id);
  const seen = await action(b, loser);
  assert.deepEqual([seen.current, seen.local], [read, loser.frozen]);
  await keep(loser, other);
  same(await origin(control), before, "La comparación alteró el servidor");
  if (!alreadyVoided) {
    assert.equal(read.state, "completed");
    await a.evaluate(item => confirm(records.voidSession(item.sessionId, item.rev)), read);
    const outcome = await action(b, loser, "account");
    assert.equal(outcome.status, "changed");
    assert.deepEqual(outcome.comparison.current, await detail(a, id));
    await keep(loser, other);
  }
  const gone = await linked(b, slot, id), cut = await origin(control);
  assert.deepEqual(gone, { sessionId: id, rev: 2, state: "voided", data: null });
  assert.equal(cut.sessions.filter(s => s.occurrence_id === slot).length, 1);
  assert.deepEqual(cut.receipts.filter(r => r.kind === "POST /closures").map(r => r.op_id), [winner.opId]);
  for (const link of [null, encodeURIComponent(other.frozen.start.occurrenceId)]) {
    await badLink(b, loser, link);
    await keep(loser, other);
    const again = await action(b, loser);
    assert.deepEqual(again.current, gone);
    await badLink(b, loser, link, "account");
    await keep(loser, other);
  }
  // El nuevo borrador debe conservar la hora de inicio incluso si se recupera más tarde.
  await b.clock.setFixedTime(new Date(Date.parse(loser.frozen.start.startedAt) + 60_000));
  const last = await action(b, loser);
  assert.deepEqual(last.current, gone);
  const result = await action(b, loser, "free");
  assert.equal(result.status, "resolved");
  const { active } = result, { start, positions } = active.draft;
  assert.deepEqual(start, { ...loser.frozen.start, sessionId: start.sessionId, occurrenceId: null,
    origin: { kind: "free" }, plannedAtStart: null });
  assert.ok(![id, loser.resourceId].includes(start.sessionId));
  assert.ok(positions.every(x => x.origin === "extra" && x.slotId === null && x.plannedVariant === null));
  const facts = list => list.filter(x => x.done).map(({ variant, unit, loadMode, kind, done, perceived }) => {
    const values = { ...done };
    delete values.v1Index; // La proyección v1 se asigna al congelar el nuevo cierre.
    return { variant, unit, loadMode, kind, values, perceived };
  });
  assert.deepEqual(facts(positions), facts(loser.frozen.positions));
  await reload(b);
  await keep(other);
  assert.deepEqual(await b.evaluate(() => state().active), active);
  await occupied(b, loser, "voided");
  assert.equal(control.writes.length, count + Number(!alreadyVoided));
  same(await origin(control), cut, "Resolver no debe enviar ni reabrir la cita");
  const [fresh, request] = await Promise.all([
    b.evaluate(() => read(session.close(state().active, {}))),
    b.waitForRequest(r => new URL(r.url()).pathname === "/api/v2/closures"),
  ]);
  assert.equal(fresh.state, "confirmed");
  assert.ok(![winner.opId, loser.opId, other.opId].includes(fresh.opId));
  assert.deepEqual([request.postDataJSON().opId, request.postDataJSON().baseRev], [fresh.opId, 0]);
  assert.deepEqual(fresh.current.data.closure.start, start);
  assert.equal(control.writes.length, count + Number(!alreadyVoided) + 1);
  await keep(other);
  await occupied(b, loser, "voided");
  const after = await origin(control);
  assert.equal(after.sessions.length, 2);
  assert.equal(after.receipts.length, cut.receipts.length + 1);
  assert.equal(after.sessions.find(s => s.id === start.sessionId).occurrence_id, null);
  assert.deepEqual(await detail(b, id), gone);
}
