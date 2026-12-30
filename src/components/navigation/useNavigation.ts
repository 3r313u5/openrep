import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Detail } from "./destination";

export type View = "Hoy" | "Plan" | "Perfil" | "Sesión";
type Position = { top: number; id?: string; label?: string; start?: number | null; end?: number | null };
type Page = { key: string; view: View; target?: string; position?: Position; draftId?: string; detail?: Detail };
type BindBack = (close: () => void) => () => void;

const fragments: Record<string, View> = {
  entrenamiento: "Sesión", "live-history-title": "Sesión", "session-title": "Plan",
  "exercises-title": "Plan", "calc-title": "Plan", "map-title": "Perfil", "inspector-title": "Perfil",
  "balance-title": "Perfil", "week-title": "Perfil", "legend-title": "Perfil", "groups-title": "Perfil",
  "logged-title": "Plan", "loads-title": "Plan", inicio: "Hoy",
};

function visit(view: View, target?: string, detail?: Detail): Page {
  return { key: crypto.randomUUID(), view, target, detail };
}

function initialPage(): Page {
  const target = location.hash.slice(1);
  return Object.hasOwn(fragments, target) ? visit(fragments[target], target) : visit("Hoy");
}

function capture(focus = document.activeElement): Position {
  const field = focus instanceof HTMLInputElement || focus instanceof HTMLTextAreaElement ? focus : null;
  return { top: window.scrollY, id: focus?.id, start: field?.selectionStart, end: field?.selectionEnd,
    label: focus?.matches("main button, main a") ? focus.getAttribute("aria-label") ?? focus.textContent : undefined };
}

function focusVisit(page: Page) {
  const old = page.position;
  // La comparación y el ejercicio recuperado enfocan su propio título en Sesión.
  if (!old && page.view === "Sesión" &&
      (page.target === "comparar-cierre" || page.target === "libre-recuperada")) return;
  const region = document.querySelector("main");
  if (!region) return;
  const start = document.activeElement;
  const place = () => {
    const target = page.target && document.getElementById(page.target);
    const origin = (old?.id && document.getElementById(old.id)) || (old?.label &&
      Array.from(region.querySelectorAll<HTMLElement>("button,a")).find(item =>
        (item.getAttribute("aria-label") ?? item.textContent) === old.label && item.getClientRects().length));
    const heading = region.querySelector<HTMLElement>("[data-view-title], #perfil-titulo, h2");
    if (page.target && !target && region.getAttribute("aria-busy") === "true") return false;
    const element = origin || target || heading;
    if (!element || !element.getClientRects().length) return false;
    if (!element.matches("a,button,input,textarea,select,[tabindex]")) element.tabIndex = -1;
    if (document.activeElement !== element) element.focus({ preventScroll: true });
    if (origin && old && (origin instanceof HTMLInputElement || origin instanceof HTMLTextAreaElement) &&
        old.start != null && old.end != null) origin.setSelectionRange(old.start, old.end);
    if (target && !origin) target.scrollIntoView({ block: "start", behavior: "instant" });
    else window.scrollTo({ top: origin && old ? old.top : 0, behavior: "instant" });
    if (origin) origin.scrollIntoView({ block: "nearest", behavior: "instant" });
    return true;
  };
  if (place()) return;
  // El resumen y algunos encabezados solo existen tras verificar la lectura.
  const observer = new MutationObserver(() => {
    if ((document.activeElement !== start && document.activeElement !== document.body) || place()) observer.disconnect();
  });
  observer.observe(region, { subtree: true, childList: true });
  return () => observer.disconnect();
}

/** Solo claves opacas en el navegador. La selección y las capas viven en este acceso. */
export function useNavigation(accessCurrent: () => boolean, draftId?: string) {
  const [page, setPage] = useState(initialPage);
  const pages = useRef(new Map<string, Page>());
  const active = useRef<Page | null>(page);
  const removingLayer = useRef<{ navigate?: () => void } | null>(null);
  const fieldExit = useRef<Position | null>(null);
  const layers = useRef(new Set<() => void>());
  const current = useCallback(() => active.current === page, [page]);

  // Una entrada auxiliar por visita. Tras cada Atrás, la capa decide si queda otra,
  // si hay un paso anterior o si debe conservarse una edición que no pudo guardarse.
  const sync = useCallback(() => {
    if (!current() || history.state?.visit !== page.key) return;
    if (layers.current.size && !history.state.layer) history.pushState({ visit: page.key, layer: true }, "");
    else if (!layers.current.size && history.state.layer && !removingLayer.current) {
      removingLayer.current = {};
      history.back();
    }
  }, [page.key, current]);
  const bindBack = useCallback<BindBack>(close => {
    const stack = layers.current;
    stack.add(close);
    queueMicrotask(sync);
    return () => {
      stack.delete(close);
      queueMicrotask(sync);
    };
  }, [sync]);

  useLayoutEffect(() => {
    const previous = history.scrollRestoration;
    history.scrollRestoration = "manual";
    return () => { history.scrollRestoration = previous; active.current = null; };
  }, []);
  useLayoutEffect(() => {
    active.current = page;
    removingLayer.current = null;
    pages.current.set(page.key, page);
    if (history.state?.visit !== page.key) history.replaceState({ visit: page.key }, "");
    fieldExit.current = null;
    return focusVisit(page);
  }, [page]);

  useLayoutEffect(() => {
    if (page.view !== "Hoy") return;
    const region = document.querySelector("main");
    if (!region) return;
    // Hoy retira las acciones de relectura y de historial al resolver el aviso.
    const recover = (event: FocusEvent) => {
      const button = event.target;
      if (event.relatedTarget || !(button instanceof HTMLButtonElement) || button.closest("dialog")) return;
      queueMicrotask(() => {
        if (current() && accessCurrent() && region.isConnected && !button.isConnected &&
            document.activeElement === document.body && !document.querySelector("dialog[open]")) {
          region.querySelector<HTMLElement>("[data-view-title]")?.focus();
        }
      });
    };
    region.addEventListener("focusout", recover);
    return () => region.removeEventListener("focusout", recover);
  }, [page.view, current, accessCurrent]);

  useLayoutEffect(() => {
    const departing = (event: FocusEvent) => {
      const field = event.target;
      fieldExit.current = field instanceof HTMLInputElement && event.relatedTarget instanceof Element &&
        event.relatedTarget.closest("[data-navigate], .primary-nav, .s2s-header") ? capture(field) : null;
    };
    const pop = (event: PopStateEvent) => {
      if (!current()) return;
      if (page.key === event.state?.visit) {
        if (removingLayer.current) {
          const { navigate } = removingLayer.current;
          removingLayer.current = null;
          if (navigate) navigate();
          else sync();
          return;
        }
        if (!event.state.layer) {
          const close = Array.from(layers.current).at(-1);
          if (close) { close(); requestAnimationFrame(sync); }
        } else if (!layers.current.size) history.replaceState({ visit: page.key }, "");
        return;
      }
      const saved = pages.current.get(event.state?.visit);
      const next = !event.state?.visit ? initialPage() :
        !saved || (saved.draftId && saved.draftId !== draftId) ? visit("Hoy") : { ...saved };
      // El aviso de retirada se anuncia en la llegada, nunca al restaurar la visita.
      if (next.target === "copia-retirada") next.target = undefined;
      pages.current.set(page.key, { ...page, position: capture() });
      active.current = next;
      setPage(next);
    };
    const guide = page.view === "Sesión" ? document.querySelector("#entrenamiento") : null;
    let detach: (() => void) | undefined;
    const observer = new MutationObserver(() => {
      const open = guide?.querySelector<HTMLButtonElement>("[data-guide-toggle][aria-expanded=true]");
      if (open && !detach) detach = bindBack(() => open.click());
      if (!open && detach) { detach(); detach = undefined; }
    });
    if (guide) observer.observe(guide, { subtree: true, attributes: true, attributeFilter: ["aria-expanded"] });
    document.addEventListener("focusout", departing);
    window.addEventListener("popstate", pop);
    return () => {
      observer.disconnect();
      detach?.();
      document.removeEventListener("focusout", departing);
      window.removeEventListener("popstate", pop);
    };
  }, [page, current, draftId, sync, bindBack]);

  function go(view: View, target?: string, detail?: Detail) {
    if (!current() || !accessCurrent()) return;
    // Al crear el activo puede desaparecer antes su selector. Esperar al popstate
    // de esa capa evita que el Atrás ya solicitado deshaga la visita nueva.
    if (removingLayer.current) {
      removingLayer.current.navigate ??= () => go(view, target, detail);
      return;
    }
    const next = visit(view, target, detail);
    const previous: Page = { ...page, position: fieldExit.current ?? capture() };
    if (page.view === "Sesión" && !page.detail && !page.target) previous.draftId = draftId;
    // Un cierre reemplaza la pantalla de entrenamiento. Atrás nunca lo vuelve a abrir.
    pages.current.set(page.key, page.view === "Sesión" && (detail || page.detail)
      ? { key: page.key, view: "Hoy" } : previous);
    const replace = history.state?.layer || page.view === "Sesión" && (view === "Sesión" || page.detail);
    active.current = next;
    if (replace) history.replaceState({ visit: next.key }, "", location.pathname);
    else history.pushState({ visit: next.key }, "", location.pathname);
    setPage(next);
  }
  return { view: page.view, target: page.target, detail: page.detail, go, current, bindBack, key: page.key };
}
