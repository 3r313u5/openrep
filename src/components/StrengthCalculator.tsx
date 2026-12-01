"use client";

import { useId, useState } from "react";

import {
  LOAD_MAX_KG,
  RELIABLE_REPS_TO_FAILURE,
  REPS_MAX,
  RIR_MAX,
  estimateOneRepMax,
  fractionOfOneRepMax,
  loadForReps,
  repsToFailure,
  roundLoadDown,
  rpeFromRir,
} from "@/lib/training-exercises";

import { Stepper } from "./Stepper";

const TARGET_REPS = [1, 3, 5, 8, 10, 12] as const;

/** «93,3»: un decimal como mucho y coma decimal. `null` se enseña como raya. */
const kg = (value: number | null) =>
  value === null ? "—" : String(Math.round(value * 10) / 10).replace(".", ",");
const percent = (fraction: number | null) =>
  fraction === null ? "—" : `${Math.round(fraction * 100)} %`;

/** Peso tecleado: admite coma decimal. `null` si está vacío o no es un número. */
function parseWeight(text: string): number | null {
  const trimmed = text.trim().replace(",", ".");
  return /^\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : null;
}

/**
 * Calculadora de intensidad. No guarda nada: estima el 1RM a partir de una serie y propone
 * cargas para otros objetivos. Todo el cálculo vive en `training-exercises.ts`.
 */
export function StrengthCalculator() {
  const [weightText, setWeightText] = useState("70");
  const [reps, setReps] = useState(8);
  const [rir, setRir] = useState(2);
  const [targetRir, setTargetRir] = useState(2);
  const weightId = useId();
  const helpId = useId();

  const weight = parseWeight(weightText);
  const oneRepMax = estimateOneRepMax(weight, reps, rir);
  const invalid = weightText.trim() !== "" && oneRepMax === null;
  const toFailure = repsToFailure(reps, rir);
  const unreliable = toFailure !== null && toFailure > RELIABLE_REPS_TO_FAILURE;

  return (
    <section aria-labelledby="calc-title" className="panel p-4 sm:p-6">
      <p className="label">Calculadora de intensidad</p>
      <h2 id="calc-title" className="mt-1 text-xl font-semibold">
        1RM estimado y cargas por RIR
      </h2>
      <p className="mt-2 text-sm text-fg-soft">
        Apunta una serie real y cuántas repeticiones te quedaban en reserva (RIR). No se guarda
        nada.
      </p>

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor={weightId} className="label block">
            Peso (kg)
          </label>
          <input
            id={weightId}
            className="field num mt-2"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={weightText}
            aria-invalid={invalid}
            aria-describedby={helpId}
            onChange={(event) => setWeightText(event.target.value)}
          />
        </div>
        <div>
          <span className="label block">Repeticiones</span>
          <div className="mt-2">
            <Stepper
              name="repeticiones de la serie"
              value={reps}
              max={REPS_MAX}
              step={1}
              onChange={(value) => setReps(Math.max(1, value ?? 1))}
            />
          </div>
        </div>
        <div>
          <span className="label block">RIR</span>
          <div className="mt-2">
            <Stepper
              name="repeticiones en reserva de la serie"
              value={rir}
              max={RIR_MAX}
              step={0.5}
              onChange={(value) => setRir(value ?? 0)}
            />
          </div>
        </div>
      </div>
      <p
        id={helpId}
        role={invalid ? "alert" : undefined}
        className={`mt-2 text-xs ${invalid ? "text-danger" : "text-fg-soft"}`}
      >
        {invalid
          ? `Escribe un peso mayor que 0 y de ${LOAD_MAX_KG} kg como mucho.`
          : "RIR 0 es llegar al fallo; RIR 2 es parar cuando aún podrías hacer dos más."}
      </p>

      <dl className="mt-4 grid grid-cols-3 gap-3" aria-live="polite">
        <div className="min-w-0 rounded-2xl border border-[color:var(--panel-border)] p-3">
          <dt className="label">1RM estimado</dt>
          <dd className="num mt-1 text-2xl font-medium leading-none">
            {kg(oneRepMax)}
            {oneRepMax !== null && <span className="text-sm text-fg-soft"> kg</span>}
          </dd>
        </div>
        <div className="min-w-0 rounded-2xl border border-[color:var(--panel-border)] p-3">
          <dt className="label">Esa serie</dt>
          <dd className="num mt-1 text-2xl font-medium leading-none">
            {oneRepMax === null ? "—" : percent(fractionOfOneRepMax(reps, rir))}
          </dd>
        </div>
        <div className="min-w-0 rounded-2xl border border-[color:var(--panel-border)] p-3">
          <dt className="label">RPE</dt>
          <dd className="num mt-1 text-2xl font-medium leading-none">
            {String(rpeFromRir(rir) ?? "—").replace(".", ",")}
          </dd>
        </div>
      </dl>

      <div className="mt-5 border-t border-[color:var(--panel-border)] pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="label" id="loads-title">
            Cargas orientativas
          </p>
          <div className="flex items-center gap-2">
            <span className="label">RIR objetivo</span>
            <Stepper
              name="RIR objetivo"
              value={targetRir}
              max={RIR_MAX}
              step={0.5}
              onChange={(value) => setTargetRir(value ?? 0)}
            />
          </div>
        </div>
        <table aria-labelledby="loads-title" className="num mt-3 w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-fg-soft">
              <th scope="col" className="pb-1 font-medium">
                Reps
              </th>
              <th scope="col" className="pb-1 text-right font-medium">
                % 1RM
              </th>
              <th scope="col" className="pb-1 text-right font-medium">
                Carga
              </th>
              <th scope="col" className="pb-1 text-right font-medium">
                A 2,5 kg
              </th>
            </tr>
          </thead>
          <tbody>
            {TARGET_REPS.map((target) => {
              const load = oneRepMax === null ? null : loadForReps(oneRepMax, target, targetRir);
              return (
                <tr key={target} className="border-t border-[color:var(--panel-border)]">
                  <th scope="row" className="py-1.5 text-left font-medium">
                    {target}
                  </th>
                  <td className="py-1.5 text-right text-fg-soft">
                    {load === null ? "—" : percent(fractionOfOneRepMax(target, targetRir))}
                  </td>
                  <td className="py-1.5 text-right text-fg-soft">{kg(load)}</td>
                  <td className="py-1.5 text-right font-semibold">
                    {kg(load === null ? null : roundLoadDown(load))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="mt-3 text-xs leading-snug text-fg-soft">
        Estimación con la fórmula de Epley, redondeada siempre hacia abajo. Es una referencia, no
        una prueba de 1RM.
        {unreliable &&
          ` Con más de ${RELIABLE_REPS_TO_FAILURE} repeticiones hasta el fallo la estimación pierde fiabilidad.`}
      </p>
    </section>
  );
}
