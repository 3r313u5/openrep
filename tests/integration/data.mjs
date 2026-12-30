import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { INTEGRATION_CASES } from "../../src/lib/method/reference-cases.fixtures.ts";
import { launch } from "./runtime.mjs";
import { roundTrip } from "./return.mjs";
import { dispute, documents, recover, retire } from "./conflicts.mjs";
import { closureCollision, profileCollision } from "./collisions.mjs";
import { planInputs } from "./plan-inputs.mjs";

const closures = p => new URL("/api/v2/closures", p.url()).href;
const close = (p, doc) => p.evaluate(async plan => read(session.close(await work(plan), {})), doc);
const checkOp = (p, op) => p.evaluate(id => check(id), op.opId);
const snapshot = p => p.evaluate(() => state());
async function lost(p, doc) {
  // Ejecutar la transacción completa y cortar únicamente la entrega al navegador.
  await p.route(closures(p), async route => {
    const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
    assert.equal(response.status(), 200);
    await route.abort();
  }, { times: 1 });
  const op = await close(p, doc);
  assert.equal(op.state, "uncertain");
  assert.ok(op.frozen && !op.canRetry);
  return op;
}

async function correction({ page, db, id }, expected) {
  const p = await page();
  const result = await p.evaluate(async () => {
    const first = await confirm(session.close(await work(await accept()), {}));
    await correct(first.sessionId);
    const second = await read(records.session(first.sessionId));
    await confirm(session.close(await read(session.start()), { confirmEmpty: true }));
    await confirm(records.voidSession(second.sessionId, second.rev));
    const { items } = await read(records.history());
    return { first, second, days: (await read(records.habit())).count,
      sets: items.map(r => r.data && sessionTotals(r.data).workSets), totals: sessionTotals(second.data) };
  });
  const set = r => r.data.closure.positions[0].done;
  assert.equal(set(result.first).weightKg, expected.previousWeightKg);
  assert.equal(set(result.second).completedAt, set(result.first).completedAt);
  assert.equal(set(result.second).rev, expected.setRev);
  assert.equal(result.second.rev, expected.sessionRev);
  assert.deepEqual(result.totals, expected.totals);
  assert.equal(result.days, 1);
  assert.equal(result.sets.length, 2);
  assert.ok(result.sets.includes(null) && result.sets.includes(0));
  const rows = await db.query("SELECT content_rev,status FROM method_sessions WHERE user_id=$1 AND id=$2", [id, result.first.sessionId]);
  assert.deepEqual(rows, [{ content_rev: 2, status: "voided" }]);
}

async function uncertain({ page, writes, db, id }, expected) {
  const a = await page();
  const op = await lost(a);
  await a.route("**/closures/*", route => route.fulfill({ status: 500, json: {} }), { times: 1 });
  assert.equal((await checkOp(a, op)).state, "uncertain");
  await a.reload();
  await a.waitForFunction(() => window.ready);
  await a.evaluate(async () => {
    dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    await client.refresh();
  });
  const b = await page();
  for (const p of [a, b]) assert.deepEqual((await snapshot(p)).pending.map(o => o.frozen), [op.frozen]);
  assert.equal((await checkOp(b, op)).state, expected.receiptRecovered.at(-1).state);
  assert.deepEqual(writes, [{ path: "/api/v2/closures", status: 200 }]);

  // Fallo anterior al servidor. Solo una ausencia verificada permite el mismo envío manual.
  for (const allowed of [true, false]) {
    const attempts = [];
    await a.route(closures(a), route => {
      attempts.push(route.request().postData());
      return attempts.length === 1 ? route.abort() : route.continue();
    });
    const missing = await close(a);
    assert.equal(missing.state, "uncertain");
    const seen = await checkOp(a, missing);
    assert.equal(seen.canRetry, true);
    // Perder la garantía entre la consulta y el gesto debe impedir la segunda petición.
    if (!allowed) await db.query("UPDATE method_accounts SET receipt_count=receipt_count+1 WHERE user_id=$1", [id]);
    const retry = await a.evaluate(item => operations.retry(item), seen);
    if (allowed) {
      assert.equal(retry.value.state, "confirmed");
      assert.equal(attempts.length, expected.absentWithGuarantee.at(-1).wireSends);
      assert.equal(attempts[0], attempts[1]);
    } else {
      assert.equal(retry.ok, false);
      assert.equal(attempts.length, expected.absentWithoutGuarantee.at(-1).wireSends);
      assert.deepEqual((await snapshot(a)).pending[0].frozen, missing.frozen);
    }
    await a.unroute(closures(a));
  }
  assert.equal(writes.length, 2);
}

async function identities(control, expected, t) {
  const { page, profile, writes, db, id } = control;
  const a = await page(), b = await page(await profile());
  const doc = await a.evaluate(() => accept());
  const [one, two] = await Promise.all([a, b].map(p => p.evaluate(doc => work(doc), doc)));
  assert.notEqual(one.draft.start.sessionId, two.draft.start.sessionId);
  const updated = await b.evaluate(async () => {
    const next = asDraft((await current()).data);
    next.days[0].weekday = 1;
    next.weeklyFrequency = 1;
    return accept(next);
  });
  assert.equal(updated.occurrences[0].occurrenceId, doc.occurrences[0].occurrenceId);
  const pair = await Promise.all([a, b].map(p => p.evaluate(() => read(session.close(state().active, {})))));
  const winner = pair.findIndex(o => o.state === "confirmed");
  assert.notEqual(winner, -1);
  const loser = pair[1 - winner];
  assert.equal(loser.failure.code, expected.refused[0].code);
  assert.equal(loser.state, expected.refused[0].state);
  // La proyección v1 numera la serie al congelar el cierre.
  assert.deepEqual(loser.frozen.positions[0].done, { ...[one, two][1 - winner].draft.positions[0].done, v1Index: 0 });
  assert.deepEqual(writes.filter(e => e.path === "/api/v2/closures").map(e => e.status).sort(), [200, 409]);
  const count = writes.length;
  const again = await [a, b][1 - winner].evaluate(v => session.start(planned(v)), updated);
  assert.equal(again.ok, expected.restart.allowed);
  assert.equal(writes.length - count, expected.restart.wireSends);
  const free = [await close(a), await close(a)];
  assert.equal(new Set(free.map(o => o.current.sessionId)).size, 2);
  assert.deepEqual(await a.evaluate(async () => (await read(records.habit())).dates), expected.habitDates);
  const rows = await db.query("SELECT occurrence_id FROM method_sessions WHERE user_id=$1", [id]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(r => r.occurrence_id).filter(Boolean), [doc.occurrences[0].occurrenceId]);
  await retire(control, [a, b][1 - winner], loser, pair[winner].current);
  const second = await runtime.account(t);
  const x = await second.page(), y = await second.page(await second.profile());
  await recover(second, x, y, await dispute(x, y), { stranger: a });
  for (const planned of [false, true]) await closureCollision(await runtime.account(t), planned);
}

async function outOfOrder({ page, profile, writes }, expected) {
  const a = await page(), b = await page();
  const first = await lost(a), second = await lost(a);
  const active = await a.evaluate(async () => {
    const d = await read(session.edit(await work(), { type: "add", slot: slots[1] }));
    return read(session.edit(d, { type: "adjust", id: "s2", adjustment: { weightKg: "62," },
      selection: { positionId: "s2", field: "weightKg", start: 3, end: 3 } }));
  });
  assert.ok(active.draft.rest && active.draft.positions[0].done);
  assert.equal(active.draft.positions[1].adjustment.weightKg, "62,");
  assert.equal(active.selection.start, 3);
  const remote = await page(await profile());
  await remote.evaluate(async id => {
    const seen = await read(records.session(id));
    await confirm(records.voidSession(id, seen.rev));
  }, first.resourceId);
  const before = writes.length;
  for (const [i, op] of [second, first].entries()) {
    await b.waitForFunction(id => state().pending.some(o => o.opId === id), op.opId);
    const done = await checkOp(b, op);
    const step = expected.steps[i];
    assert.equal(done.state, step.state);
    assert.equal(done.current.sessionId, op.resourceId);
    assert.equal(done.current.state, step.read.state);
    assert.equal(done.current.rev, step.read.rev);
    assert.equal(done.current.data?.closure.positions.filter(pos => pos.done).length ?? 0, step.countedWorkSets);
    await a.waitForFunction(n => state().pending.length === n, 1 - i);
    assert.deepEqual((await snapshot(a)).active, active);
    assert.equal(writes.length, before);
  }
}

async function revision({ page, profile, writes }, expected) {
  const a = await page(), b = await page(await profile());
  const first = await lost(a);
  const older = await b.evaluate(async id => {
    await correct(id);
    const row = await read(records.session(id));
    await confirm(records.voidSession(id, row.rev));
    return row;
  }, first.resourceId);
  assert.equal(older.rev, 2);
  const count = writes.length;
  for (const [op, detail, scenario] of [
    [first, older, expected.voidedLater],
    [await lost(a), null, expected.incompleteDetail],
  ]) {
    const body = detail ?? { sessionId: op.resourceId, state: "incomplete", data: null, rev: 1 };
    await a.route("**/api/v2/history?*", r => r.fulfill({ json: body }), { times: 1 });
    const protectedCopy = await checkOp(a, op);
    assert.equal(protectedCopy.state, scenario.steps[0].state);
    assert.ok(!protectedCopy.canRetry && !protectedCopy.current);
    assert.deepEqual(protectedCopy.frozen, op.frozen);
    const done = await checkOp(a, op);
    assert.equal(done.state, scenario.steps[1].state);
    assert.equal(done.current.rev, scenario.knownRevAfterLookup);
    assert.equal(done.current.state, scenario.steps[1].read.state);
  }
  assert.equal(writes.length, count + 1);
}

async function readable(control, expected, t) {
  const { page, enabled, writes } = control;
  const a = await page(), b = await page();
  await a.route(closures(a), r => r.abort(), { times: 1 });
  const absent = await close(a);
  assert.equal(absent.state, "uncertain");
  const received = Promise.withResolvers(), release = Promise.withResolvers();
  await a.route(closures(a), async route => {
    const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
    received.resolve(response.status());
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  const sending = close(a);
  try {
    assert.equal(await received.promise, 200);
    assert.equal(await b.evaluate(async () => (await read(records.history())).items.length), 1);
    await enabled(false);
    await Promise.all([a, b].map(p => p.evaluate(() => read(client.refresh()))));
    const s = await snapshot(a);
    assert.ok(s.readable && !s.writable);
    assert.equal((await a.evaluate(() => session.start())).ok, false);
    const observed = await checkOp(b, absent);
    assert.equal(observed.canRetry, expected.absentWhileDisabled[0].retryOffered);
    assert.equal((await b.evaluate(item => operations.retry(item), observed)).ok, false);
  } finally { release.resolve(); }
  const done = await sending;
  assert.equal(done.state, expected.lateResponse.at(-1).state);
  assert.equal(done.current.rev, 1);
  assert.deepEqual((await snapshot(a)).pending.map(o => o.frozen), [absent.frozen]);
  assert.equal((await snapshot(a)).writable, expected.writersEnabled);
  assert.deepEqual(writes, [{ path: "/api/v2/closures", status: 200 }]);

  // La primera identidad conserva su pendiente mientras otra realiza la vuelta completa.
  await roundTrip(await runtime.account(t), control, a, { close, lost });
}

async function review(control, expected, t) {
  const { page, profile } = control;
  const a = await page(), b = await page(await profile());
  for (const concurrent of [false, true]) {
    const original = await a.evaluate(async key => {
      const { input } = structuredClone(rc.draftReview);
      if (!(await read(records.profile())).data) await confirm(records.saveProfile(input.profile, 0));
      const base = { ...asDraft(input.base), planId: key, baseVersion: 0, weeklyFrequency: 1 };
      base.days[0].weekday = 1;
      const doc = await accept(base);
      await confirm(records.saveInterview({ step: "goals", answers: { schedule: {
        state: "answered", value: { kind: "fixed_days", weekdays: [2] } } } }, (await read(records.interview())).rev));
      const draft = { ...input.draft, planId: key, weeklyFrequency: 2 };
      draft.days[0].weekday = 2;
      for (let rev = 1; rev < input.draftRev; rev++) await confirm(records.saveDraft(draft, rev));
      const seen = await read(records.draft(key));
      if (seen.rev !== input.draftRev) throw Error("La propuesta no parte de la revisión de referencia");
      const proposal = buildPlanReview(doc.data, seen.data, seen.rev, "proposal-" + key);
      await confirm(records.propose(proposal.proposal));
      const decisions = proposal.proposal.changes.map(({ changeId }) => ({
        changeId, decision: proposal.changes[changeId].kind === "time" ? "rejected" : "accepted",
      }));
      window.decision = { base: doc.data.plan, proposalId: proposal.proposal.proposalId, decisions };
      return doc;
    }, concurrent ? "concurrent" : "partial");
    if (concurrent) await b.evaluate(async () => {
      const d = await read(records.draft("concurrent"));
      d.data.days[0].name = "Otra edición";
      await confirm(records.saveDraft(d.data, d.rev));
    });
    const result = await a.evaluate(() => records.decide(window.decision, 1));
    const now = await a.evaluate(() => current());
    if (concurrent) {
      assert.equal(result.value?.failure?.code ?? result.code, "revision_conflict");
      assert.deepEqual(now, original);
      const draft = await a.evaluate(() => read(records.draft("concurrent")));
      assert.equal(draft.rev, expected.draftChangedElsewhere.draftRevAfter);
      assert.equal(draft.data.days[0].name, "Otra edición");
      await documents(control, a, b, result.value, draft, original);
    } else {
      assert.equal(result.value.state, "confirmed");
      assert.equal(now.data.plan.version, expected.acceptTwo.newVersion);
      assert.deepEqual(now.data.days[0].slots, expected.acceptTwo.days[0].slots);
      assert.deepEqual(now.data.timeBudget, expected.acceptTwo.timeBudget);
      assert.deepEqual([now.data.weeklyFrequency, now.data.days[0].weekday], [1, 1]);
      assert.deepEqual(now.occurrences.map(o => o.occurrenceId), original.occurrences.map(o => o.occurrenceId));
    }
  }
  for (const inconsistent of [false, true]) await profileCollision(await runtime.account(t), inconsistent);
  for (const kind of ["proposal", "proposal-changed", "draft"]) await planInputs(await runtime.account(t), kind);
}

const cases = { "RC-06": correction, "RC-13": uncertain, "RC-14": identities, "RC-16": outOfOrder,
  "RC-17": revision, "RC-18": readable, "RC-20": review };
assert.deepEqual(Object.keys(cases), INTEGRATION_CASES.map(c => c.id));
const selected = new Set(process.argv.slice(2));
for (const id of selected) assert.ok(Object.hasOwn(cases, id), "Caso desconocido: " + id);

let runtime;
before(async () => { runtime = await launch(); });
after(async () => {
  await runtime?.close();
  if (runtime) assert.deepEqual(runtime.errors, []);
});
for (const { id, title, expected } of INTEGRATION_CASES) {
  if (selected.size && !selected.has(id)) continue;
  test(id + " · " + title, { timeout: 30000 }, async t => cases[id](await runtime.account(t), expected, t));
}
