"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

export type Theme = "dark" | "light" | "system";

/** Misma clave y valores que el script síncrono de `layout.tsx`. */
const STORAGE_KEY = "openrep.theme";
const CHANGE_EVENT = "openrep:theme";

const isTheme = (value: unknown): value is Theme => value === "dark" || value === "light" || value === "system";
const LIGHT = "(prefers-color-scheme: light)";

/** La preferencia puede permanecer en automático aunque cambien los colores efectivos. */
function readTheme(): Theme {
  const { themeChoice, theme } = document.documentElement.dataset;
  return isTheme(themeChoice) ? themeChoice : theme === "light" ? "light" : "dark";
}

function applyTheme(choice: Theme) {
  const root = document.documentElement;
  root.dataset.themeChoice = choice;
  root.dataset.theme = choice === "system" ? (window.matchMedia(LIGHT).matches ? "light" : "dark") : choice;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = getComputedStyle(root).getPropertyValue("--workout-top").trim();
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function readStoredTheme(): Theme | null {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isTheme(stored) ? stored : null;
  } catch {
    return null; // almacenamiento bloqueado: el tema vale solo para esta visita
  }
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => window.removeEventListener(CHANGE_EVENT, onChange);
}

/** Una única escucha para toda la visita, incluso con Ajustes cerrado. */
export function useThemeSync() {
  useLayoutEffect(() => {
    const media = window.matchMedia(LIGHT);
    const systemChanged = () => {
      if (readTheme() === "system") applyTheme("system");
    };
    const storageChanged = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) applyTheme(readStoredTheme() ?? "dark");
    };
    applyTheme(readStoredTheme() ?? readTheme());
    window.addEventListener("storage", storageChanged);
    media.addEventListener("change", systemChanged);
    return () => {
      window.removeEventListener("storage", storageChanged);
      media.removeEventListener("change", systemChanged);
    };
  }, []);
}

const OPTIONS = [
  { id: "dark", label: "Oscuro", icon: Moon },
  { id: "light", label: "Claro", icon: Sun },
  { id: "system", label: "Como el sistema", icon: Monitor },
] as const;

/** La selección visual se resuelve en el documento antes de hidratar el control. */
export function ThemeToggle() {
  const theme = useSyncExternalStore<Theme>(subscribe, readTheme, () => "dark");

  const choose = (next: Theme) => {
    applyTheme(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* sin almacenamiento: el cambio ya está aplicado para esta visita */
    }
  };

  return (
    <div
      role="group"
      aria-label="Tema de color"
      className="theme-options flex items-center gap-0.5 rounded-full border border-[color:var(--panel-border)] p-0.5"
    >
      {OPTIONS.map((option) => {
        const Icon = option.icon;
        return (
          <button
            key={option.id}
            type="button"
            data-option={option.id}
            aria-pressed={theme === option.id}
            aria-label={option.id === "system" ? option.label : `Tema ${option.label.toLowerCase()}`}
            onClick={() => choose(option.id)}
            className="theme-btn"
          >
            <Icon aria-hidden className="h-4 w-4" />
            <span className="hidden sm:inline">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
