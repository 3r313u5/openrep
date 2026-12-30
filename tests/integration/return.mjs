// RC-18. Un único titular atraviesa la pausa, la conciliación y la siguiente escritura.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const same = (a, b, label) => assert.ok(isDeepStrictEqual(a, b), label);
const envelope = (list, op) => list.find(([[, type, key]]) => type === "operation" && key === op.opId)[1].envelope;
const reservations = list => list.toSorted((x, y) => x.occurrenceId.localeCompare(y.occurrenceId));
const path = "/api/v2/closures";
const refresh = page => page.evaluate(() => read(client.refresh()));

async function local(page) {
  return page.evaluate(async () => {
    const result = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const db = await result(indexedDB.open("openrep.method"));
    try {
      const table = db.transaction("records").objectStore("records");
      const [keys, values] = await Promise.all([result(table.getAllKeys()), result(table.getAll())]);
      return keys.map((k, i) => [k, values[i]]).filter(([k]) => k[0] === "u:" + window.user.id);
    } finally { db.close(); }
  });
}

async function origin({ db, id }) {
  const rows = sql => db.query(sql, [id]);
  const [account] = await rows("SELECT user_id,cut,receipt_count,dedup_scope FROM method_accounts WHERE user_id=$1");
  const receipts = await rows("SELECT * FROM method_receipts WHERE user_id=$1 ORDER BY op_id");
  const sessions = await rows("SELECT s.*, c.original, to_jsonb(w) AS projection, " +
    "(SELECT jsonb_agg(t ORDER BY t.position) FROM workout_sets t WHERE t.user_id=s.user_id AND t.session_id=s.id) AS sets " +
    "FROM method_sessions s " +
    "LEFT JOIN method_closures c ON s.user_id=c.user_id AND s.id=c.session_id " +
    "LEFT JOIN workout_sessions w ON s.user_id=w.user_id AND s.id=w.id WHERE s.user_id=$1 ORDER BY s.id");
  const stable = {
    corrections: await rows("SELECT * FROM method_corrections WHERE user_id=$1 ORDER BY session_id,rev"),
    versions: await rows("SELECT * FROM method_versions WHERE user_id=$1 ORDER BY plan_id,version"),
    agenda: await rows("SELECT * FROM method_agenda WHERE user_id=$1 ORDER BY occurrence_id"),
  };
  assert.equal(account.user_id, id);
  assert.equal(receipts.length, account.receipt_count);
  return { account, receipts, sessions, stable };
}

// Conservar todas las claves ajenas al cierre. Un efecto nuevo también actualiza la agenda y el historial.
function checkLocalDelta(from, to, op, created) {
  const id = op.resourceId, slot = op.frozen.start.occurrenceId;
  const changed = new Set(["counter:agenda", "operation:" + op.opId, "session:" + id, "occurrence:" + slot,
    "inflight:/sessions/" + id]);
  const owner = "u:" + from.view.owner;
  const get = (type, key) => to.rows.find(([[u, t, k]]) => u === owner && t === type && k === key)?.[1];
  const expected = structuredClone(from.rows);
  if (created) {
    for (const key of ["counter:activity", "counter:cut", "consumed:" + slot,
      "floor:/sessions/" + id, "pointer:" + id, "sessionOccurrence:" + id]) changed.add(key);
    // Solo la lectura de la nueva ocupación actualiza la marca de agenda de este titular.
    const prior = (type, key) => expected.find(([[u, t, k]]) => u === owner && t === type && k === key);
    const entry = prior("current", "")[1].agenda.states.find(o => o.occurrenceId === slot);
    assert.equal(entry.status, "available");
    entry.status = "completed";
    assert.equal(get("consumed", slot), entry.status);
    assert.equal(get("sessionOccurrence", id), slot);
    const agenda = get("counter", "agenda");
    assert.ok(Number.isSafeInteger(agenda) && agenda > prior("counter", "agenda")[1]);
    assert.equal(get("counter", "observedAgenda"), agenda, "Marca de agenda desfasada");
    prior("counter", "observedAgenda")[1] = agenda;
  }
  const unaffected = list => list.filter(([[, type, key]]) => !changed.has(type + ":" + key));
  same(unaffected(expected), unaffected(to.rows), "Cambio local ajeno al cierre");
  assert.equal(get("inflight", "/sessions/" + id), undefined);
  assert.equal(get("session", id).phase, "completed");
  assert.deepEqual(get("occurrence", slot), get("session", id));
  const saved = get("operation", op.opId);
  assert.equal(saved.view.state, "confirmed");
  assert.equal(saved.receipt.fingerprint, to.server.receipts.find(r => r.op_id === op.opId).fingerprint);
}

async function seed(page) {
  return page.evaluate(async () => {
    const draft = asDraft((await accept()).data);
    draft.days[0].name = "Editado";
    const plan = await accept(draft);
    const first = await confirm(session.close(await work(plan), {}));
    await correct(first.sessionId);
    const gone = await confirm(session.close(await work(), {}));
    await confirm(records.voidSession(gone.sessionId, 1));
    const empty = await confirm(session.close(await read(session.start()), { confirmEmpty: true }));
    let active = await read(session.start());
    for (const base of slots.slice(0, 2)) {
      const slot = { ...base, variant: "plancha", unit: "seconds", loadMode: "bodyweight",
        target: { reps: null, weightKg: null, rir: null, seconds: 30, restSec: 90 } };
      active = await read(session.edit(active, { type: "add", slot }));
      active = await read(session.edit(active, { type: "register", id: slot.slotId, rirVisible: false }));
    }
    const timed = await confirm(session.close(active, {}));
    return { plan, ids: [first, gone, empty, timed].map(item => item.sessionId) };
  });
}

// El mismo cliente v2 en dos visitas. El lector de retorno solo tiene permiso de lectura.
async function inventory(account, page, ids, writable) {
  const view = await page.evaluate(async ids => {
    const history = await read(records.history());
    const details = [];
    for (const id of ids) details.push(await read(records.session(id)));
    const previous = await read(records.version({ planId: "plan", version: 1 }));
    const plan = await current(), habit = await read(records.habit());
    const { readable, writable, pending, active } = state();
    return { owner: window.user.id, readable, writable, pending, active, history, details, previous, plan, habit,
      totals: details.map(item => item.data && sessionTotals(item.data)) };
  }, ids);
  assert.equal(view.owner, account.id);
  assert.equal(view.readable, true);
  assert.equal(view.writable, writable);
  delete view.writable;
  const server = await origin(account);
  assert.deepEqual(view.history.items.map(x => x.sessionId).sort(), server.sessions.map(x => x.id));
  assert.equal(view.history.nextCursor, null);
  for (const item of view.details) assert.deepEqual(view.history.items.find(x => x.sessionId === item.sessionId), item);
  return { view, server, rows: await local(page) };
}

async function lookup(p, op, status, scope, sameScope = true) {
  const [result, response] = await Promise.all([
    p.evaluate(id => check(id), op.opId),
    p.waitForResponse(r => new URL(r.url()).pathname === path + "/" + op.opId && r.request().method() === "GET"),
  ]);
  const body = await response.json();
  assert.equal(response.status(), 200);
  assert.deepEqual([body.opId, body.status, body.dedupScope, body.retryAllowed], [op.opId, status, scope, status === "absent"]);
  assert.equal(result.canRetry, body.retryAllowed && sameScope);
  assert.equal(result.state, status === "recorded" ? "confirmed" : "uncertain");
  return result;
}

async function observe(context, writes, id) {
  const attempts = [], requests = [], start = writes.length;
  // Contar fetch antes del transporte, incluso si se corta antes del manejador.
  await context.exposeFunction("attempt", (owner, body) => { attempts.push({ owner, body }); });
  await context.addInitScript(() => {
    const send = window.fetch;
    window.fetch = async (url, init) => {
      if (init?.method === "POST" && url === "/api/v2/closures") await window.attempt(init.headers["X-OpenRep-User"], init.body);
      return send(url, init);
    };
  });
  context.on("request", r => {
    if (r.method() === "POST" && new URL(r.url()).pathname === path) requests.push(r.postDataBuffer());
  });
  return (rows, ops) => {
    assert.equal(attempts.length, ops.length);
    assert.equal(requests.length, ops.length);
    for (const [i, op] of ops.entries()) {
      const { body } = envelope(rows, op);
      assert.equal(attempts[i].owner, id);
      assert.ok(attempts[i].body === body && requests[i].equals(Buffer.from(body)), "Orden o bytes distintos");
    }
    // El primer intento de la ausente se corta antes del servidor.
    assert.deepEqual(writes.slice(start), Array(ops.length - 1).fill({ path, status: 200 }));
  };
}

async function awake(p, enabled, scope) {
  const response = p.waitForResponse(r => new URL(r.url()).pathname === "/api/v2/capabilities");
  await p.reload();
  const flags = await (await response).json();
  assert.deepEqual([flags.methodReadable, flags.methodEnabled, flags.dedupScope], [true, enabled, scope]);
  await p.waitForFunction(() => window.ready);
  await p.evaluate(async () => {
    dispatchEvent(new Event("online"));
    dispatchEvent(new Event("pageshow"));
    document.dispatchEvent(new Event("visibilitychange"));
    await read(client.refresh());
  });
}

function checkSeed(before, ids, active, holds, recorded, absent) {
  const { server, view } = before;
  const scope = server.account.dedup_scope;
  assert.ok(scope);
  assert.deepEqual([view.previous.data.plan.version, view.plan.data.plan.version], [1, 2]);
  assert.deepEqual([view.details[0].rev, view.totals[0].tonnageKg], [2, 625]);
  assert.deepEqual([view.details[1].state, view.details[1].data], ["voided", null]);
  assert.deepEqual([view.details[2].data.closure.mode, view.totals[2].workSets, view.totals[2].tonnageKg], ["empty", 0, 0]);
  assert.deepEqual([view.totals[3].workSeconds, view.totals[3].workSets, view.totals[3].tonnageKg], [60, 2, null]);
  assert.deepEqual(view.habit.dates, ["2026-12-03"]);
  assert.equal(view.habit.count, 1);
  assert.deepEqual(server.stable.versions.map(v => v.data), [view.previous.data, view.plan.data]);
  assert.deepEqual(server.sessions.filter(s => ids.slice(2).includes(s.id)).map(s => s.projection), [null, null]);
  assert.deepEqual(view.active, active);
  assert.deepEqual(reservations(view.plan.reservations), reservations(holds));
  assert.deepEqual(view.pending.map(o => o.opId).sort(), [recorded.opId, absent.opId].sort());
}

function delivery(before, source, op, count) {
  const { rows, server: { account: { user_id: id, dedup_scope: scope } } } = before;
  const e = envelope(rows, op);
  assert.deepEqual([e.owner, e.command.opId, e.command.dedupScope], ["u:" + id, op.opId, scope]);
  assert.deepEqual(e.command.data, op.frozen);
  assert.equal(e.fingerprint, createHash("sha256").update("POST\n" + path + "\n" + e.body).digest("hex"));
  const receipt = source.receipts.filter(r => r.op_id === op.opId);
  const effect = source.sessions.filter(r => r.id === op.resourceId);
  assert.equal(receipt.length, count);
  assert.equal(effect.length, count);
  if (count) {
    assert.deepEqual([receipt[0].resource_id, receipt[0].applied_rev, receipt[0].fingerprint], [op.resourceId, 1, e.fingerprint]);
    assert.deepEqual(effect[0].original, op.frozen);
  }
}

function checkEffect(before, remaining, after, absent, confirmed, holds) {
  const { view, server } = before;
  checkLocalDelta(remaining, after, absent, true);
  delivery(before, after.server, absent, 1);
  const { account: stamp, receipts, sessions, stable } = after.server;
  assert.equal(stamp.dedup_scope, server.account.dedup_scope);
  assert.equal(Number(stamp.cut), Number(server.account.cut) + 1);
  assert.equal(stamp.receipt_count, server.account.receipt_count + 1);
  same(receipts.filter(x => x.op_id !== absent.opId), server.receipts, "Recibos previos");
  same(sessions.filter(x => x.id !== absent.resourceId), server.sessions, "Sesiones previas");
  same(stable, server.stable, "Correcciones, versiones y agenda previas");
  const expected = structuredClone(view);
  expected.pending = [];
  expected.plan.reservations = holds.slice(2);
  expected.plan.agenda.states.find(o => o.occurrenceId === absent.frozen.start.occurrenceId).status = "completed";
  expected.history.items.push(confirmed);
  const order = (x, y) => x.sessionId.localeCompare(y.sessionId);
  expected.history.items.sort(order);
  assert.deepEqual({ ...after.view, history: { ...after.view.history, items: after.view.history.items.toSorted(order) } }, expected);
}

export async function roundTrip(account, control, other, { close, lost }) {
  const { db, id, page, writes } = account;
  assert.notEqual(control.id, id);
  const witness = async () => hash([await origin(control), await local(other)]);
  const untouched = await witness();
  const a = await page(), context = a.context();
  const { plan, ids } = await seed(a);
  const pick = i => ({ data: plan.data, occurrences: [plan.occurrences[i]] });
  const [posted, missing, live] = plan.occurrences.slice(1, 4).map(o => o.occurrenceId);
  const traffic = await observe(context, writes, id);
  const b = await page();
  const recorded = await lost(b, pick(1));
  await b.route(new URL(path, b.url()).href, route => route.abort(), { times: 1 });
  const absent = await close(b, pick(2));
  assert.equal(absent.state, "uncertain");
  const active = await b.evaluate(async doc => read(session.edit(await work(doc), { type: "adjust", id: "s2",
    adjustment: { weightKg: "62," }, selection: { positionId: "s2", field: "weightKg", start: 3, end: 3 } })), pick(3));
  assert.ok(active.draft.rest && active.draft.positions[0].done);
  assert.equal(active.draft.positions[1].adjustment.weightKg, "62,");
  assert.equal(active.selection.start, 3);

  // No quedan promesas de escritura abiertas. Tomar el corte después de drenar ambas operaciones.
  await a.reload();
  await a.waitForFunction(() => window.ready);
  const cut = (p, writable) => inventory(account, p, ids, writable);
  const before = await cut(a, true);
  const { server, view, rows } = before;
  const scope = server.account.dedup_scope;
  const holds = [{ occurrenceId: posted, phase: "pending" }, { occurrenceId: missing, phase: "pending" },
    { occurrenceId: live, phase: "active" }];
  checkSeed(before, ids, active, holds, recorded, absent);
  delivery(before, server, recorded, 1);
  delivery(before, server, absent, 0);

  const enabled = value => db.query("UPDATE method_accounts SET enabled=$2 WHERE user_id=$1", [id, value]);
  const resume = async (original, candidate) => {
    same(original, candidate, "Discrepancia de retorno");
    await enabled(true);
    await awake(a, true, scope);
    const resumed = await cut(a, true);
    same(resumed, candidate, "Cambio al reactivar");
    return resumed;
  };
  await enabled(false);
  await Promise.all([refresh(a), awake(b, false, scope)]);
  const edit = await b.evaluate(() => session.edit(state().active, { type: "adjust", id: "s2", adjustment: { weightKg: "63" } }));
  assert.equal(edit.reason, "blocked");
  const paused = await cut(b, false);
  same(before, paused, "Corte incompatible");
  // Freno del procedimiento de retorno, no una función de la aplicación.
  const altered = structuredClone(paused);
  altered.view.previous.rev++;
  await assert.rejects(resume(before, altered), /Discrepancia de retorno/);
  await refresh(b);
  same(await cut(b, false), before, "La discrepancia alteró las copias");
  const resumed = await resume(before, paused);
  traffic(rows, [recorded, absent]);

  const seen = await lookup(a, recorded, "recorded", scope);
  assert.deepEqual(seen.current, view.history.items.find(item => item.sessionId === recorded.resourceId));
  const remaining = await cut(a, true);
  checkLocalDelta(before, remaining, recorded, false);
  same(remaining.server, server, "La conciliación escribió en origen");
  assert.deepEqual(remaining.view.pending, view.pending.filter(op => op.opId === absent.opId));
  assert.deepEqual(reservations(remaining.view.plan.reservations), reservations(holds.slice(1)));
  assert.deepEqual(remaining.view.active, active);
  const retry = item => a.evaluate(op => operations.retry(op), item);
  assert.equal((await retry(absent)).ok, false);
  const ticket = await lookup(a, absent, "absent", scope);
  // Retirar solo la garantía sintética entre la lectura y el gesto.
  const coverage = value => db.query("UPDATE method_accounts SET dedup_scope=$2 WHERE user_id=$1", [id, value]);
  await coverage(null);
  assert.equal((await retry(ticket)).ok, false);
  const unknown = await lookup(a, absent, "unknown", null);
  assert.equal((await retry(unknown)).ok, false);
  assert.deepEqual(unknown.frozen, absent.frozen);
  assert.deepEqual((await a.evaluate(() => current())).reservations, remaining.view.plan.reservations);
  // Incluso con retryAllowed, un ámbito distinto no cubre la orden original.
  const changedScope = randomUUID();
  await coverage(changedScope);
  await refresh(a);
  const mismatch = await lookup(a, absent, "absent", changedScope, false);
  assert.equal((await retry(mismatch)).ok, false);
  same(envelope(await local(a), absent), envelope(rows, absent), "Orden sin cobertura");
  assert.deepEqual((await a.evaluate(() => current())).reservations, remaining.view.plan.reservations);
  traffic(rows, [recorded, absent]);
  await coverage(scope);
  await refresh(a);
  same(await origin(account), server, "Efecto sin gesto autorizado");
  const eligible = await lookup(a, absent, "absent", scope);
  const manual = await retry(eligible);
  assert.equal(manual.value?.state, "confirmed");
  assert.equal(manual.value.current.sessionId, absent.resourceId);

  const after = await cut(a, true);
  checkEffect(before, remaining, after, absent, manual.value.current, holds);
  await enabled(false);
  await Promise.all([refresh(a), awake(b, false, scope)]);
  const reread = await cut(b, false);
  const final = await resume(after, reread);
  traffic(rows, [recorded, absent, absent]);
  assert.equal(await witness(), untouched);
  for (const [step, s] of Object.entries({ before, paused, resumed, remaining, after, reread, final })) {
    console.log("RC-18", JSON.stringify({ step, cut: s.server.account.cut, receipts: s.server.receipts.length,
      sessions: s.server.sessions.length, pending: s.view.pending.length, holds: s.view.plan.reservations.length,
      server: hash(s.server), view: hash(s.view), local: hash(s.rows) }));
  }
}

export { local, origin, same };
