import { draftKey } from "../live-draft.ts";
import { canonicalSession, parseLiveDraft, type LiveDraft } from "../live-session.ts";
import { readHistory, SESSIONS_KEY } from "../session-repository.ts";
import { effectiveSession, type SessionFacts } from "../method/history.ts";
import { habit } from "../method/metrics.ts";
import { RULES } from "../method/rules.ts";
import { addPosition, adjustPosition, registerSet, startSession } from "../method/session.ts";
import { activeSession, persist, reserve } from "./active.ts";
import { ensure, transaction } from "./storage.ts";
import type { Access, ActiveSession } from "./types.ts";

function convert(source: LiveDraft): ActiveSession {
  let draft = startSession({ sessionId: source.id, startedAt: source.startedAt });
  const original = source.sets;
  for (const [index, set] of original.entries()) {
    const entry = source.plan.find(e => e.exerciseId === set.exerciseId);
    ensure(entry && set.source === "tap", "blocked");
    const id = "v1:" + index;
    draft = addPosition(draft, { slotId: id, ordinal: index + 1, kind: "work", unit: "reps", loadMode: "unknown",
      variant: set.exerciseId, target: { reps: entry.target.reps, weightKg: entry.target.weightKg,
        rir: entry.target.rir, seconds: null, restSec: entry.target.restSec } });
    draft = adjustPosition(draft, id, { weightKg: String(set.weightKg ?? ""), reps: String(set.reps ?? ""),
      rir: String(set.rir ?? "") });
    draft = registerSet(draft, id, set.completedAt, true);
  }
  for (const { exerciseId, target } of source.plan) {
    const count = original.filter(s => s.exerciseId === exerciseId).length;
    for (let i = count; i < target.sets; i++) {
      const ordinal = draft.positions.length + 1;
      draft = addPosition(draft, { slotId: "extra:" + ordinal, ordinal, kind: "work", unit: "reps", loadMode: "unknown",
        variant: exerciseId, target: { reps: target.reps, weightKg: target.weightKg, rir: target.rir,
          seconds: null, restSec: target.restSec } });
    }
  }
  const last = draft.positions.filter(p => p.done && p.variant === source.rest?.exerciseId).at(-1);
  ensure(!source.rest || last, "blocked");
  draft.rest = source.rest && last ? { afterPositionId: last.positionId, endsAt: source.rest.endsAt } : null;
  const next = draft.positions.find(p => p.state === "pending") ?? last;
  return { rev: 0, draft, selection: next ? { positionId: next.positionId } : null, openRestAfter: null };
}

/** Puente de solo lectura. El original y el registro provisional sobreviven a un corte.
 * Solo una segunda transacción, que relee la copia y el origen, publica el activo. */
export async function adopt(access: Access) {
  ensure(access.current(), "stale");
  const storage = access.previous?.();
  ensure(storage, "unavailable");
  const key = draftKey(access.owner);
  const raw = storage.getItem(key);
  const live = raw === null ? null : parseLiveDraft(raw);
  ensure(raw === null || live?.scope === access.owner, "blocked");
  const history = access.owner === "local" ? readHistory(storage) : null;
  ensure(!history?.corrupt, "blocked");
  const unchanged = () => {
    ensure(access.current(), "stale");
    ensure(storage.getItem(key) === raw && (!history || history.raw === storage.getItem(SESSIONS_KEY)),
      "conflict", "revision_conflict");
  };
  await transaction(access, "readwrite", async rows => {
    unchanged();
    const marker = await rows.get("previous");
    if (marker) ensure(marker.raw === raw, "conflict", "revision_conflict");
    else if (raw !== null) await rows.put("previous", { raw, phase: "staged" });
    if (history) {
      for (const value of Object.values(history.sessions)) {
        const stored = await rows.get("facts", value.id);
        const facts: SessionFacts = stored ?? { sessionId: value.id, rev: 1, provenance: "legacy" };
        if (facts.v1) ensure(canonicalSession(facts.v1) === canonicalSession(value), "conflict", "session_conflict");
        const next = { ...facts, v1: value, voided: facts.voided || value.status === "voided" };
        const read = effectiveSession(next);
        ensure(read.state !== "incomplete", "blocked");
        if (!stored?.v1 || stored.voided !== next.voided) {
          await rows.put("facts", next, value.id);
          await rows.invalidateActivity();
        }
      }
    }
    unchanged();
  });
  return transaction(access, "readwrite", async rows => {
    unchanged();
    if (history) {
      for (const value of Object.values(history.sessions)) {
        const copied = await rows.get("facts", value.id);
        ensure(copied?.v1 && JSON.stringify(copied.v1) === JSON.stringify(value), "blocked");
      }
      if (!await rows.get("offered") &&
        habit((await rows.all("facts")).map(effectiveSession)).count >= RULES["rir.invitation"].value.day) {
        await rows.put("offered", { opId: null });
      }
    }
    if (raw === null || !live) return "none" as const;
    const marker = await rows.get("previous");
    ensure(marker && marker.raw === raw, "blocked");
    if (marker.phase === "adopted") return "adopted" as const;
    if (live.status === "finishing") {
      // v1 no tiene opId ni ámbito de deduplicación. Nunca convertirlo en otra orden.
      await rows.put("previous", { raw, phase: "finishing" });
      return "finishing" as const;
    }
    ensure(!await activeSession(rows) && !await rows.get("session", live.id) && !await rows.get("facts", live.id),
      "conflict", "session_conflict");
    const active = convert(live);
    await reserve(rows, active.draft.start, "active", null);
    const saved = await persist(rows, active);
    ensure(JSON.stringify(await activeSession(rows)) === JSON.stringify(saved), "blocked");
    unchanged();
    await rows.put("previous", { raw, phase: "adopted" });
    return "active" as const;
  });
}
