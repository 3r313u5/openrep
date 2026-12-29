import { useLayoutEffect, useRef, useState } from "react";

export type View = "Hoy" | "Plan" | "Perfil" | "Sesión";
type Position = { top: number; focus: HTMLElement | null; start?: number | null; end?: number | null };
type Page = { view: View; target?: string; position?: Position; draftId?: string };

const fragments: Record<string, View> = {
  entrenamiento: "Sesión", "live-history-title": "Sesión", "session-title": "Plan",
  "exercises-title": "Plan", "calc-title": "Plan", "map-title": "Perfil", "inspector-title": "Perfil",
  "balance-title": "Perfil", "week-title": "Perfil", "legend-title": "Perfil", "groups-title": "Perfil",
  "logged-title": "Plan", "loads-title": "Plan", inicio: "Hoy",
};

function initialPage(): Page {
  const target = location.hash.slice(1);
  return Object.hasOwn(fragments, target) ? { view: fragments[target], target } : { view: "Hoy" };
}

/** En el historial solo viaja una clave opaca. Las referencias DOM caducan con el Workspace. */
export function useNavigation(draftId?: string) {
  const [page, setPage] = useState(initialPage);
  const active = useRef("");
  const fieldExit = useRef<Position | null>(null);
  const pages = useRef(new Map<string, Page>());
  const positions = useRef(new Map<View, Position>());

  useLayoutEffect(() => {
    const previous = history.scrollRestoration;
    history.scrollRestoration = "manual";
    const key = crypto.randomUUID();
    history.replaceState({ visit: key }, "");
    active.current = key;
    pages.current.set(key, initialPage());
    return () => { history.scrollRestoration = previous; };
  }, []);

  useLayoutEffect(() => {
    const origin = page.position;
    const target = page.target && document.getElementById(page.target);
    const heading = document.querySelector<HTMLElement>("[data-view-title]");
    if (origin && origin.focus?.isConnected && origin.focus.getClientRects().length) {
      origin.focus.focus({ preventScroll: true });
      if (origin.focus instanceof HTMLInputElement && origin.start != null && origin.end != null) {
        origin.focus.setSelectionRange(origin.start, origin.end);
      }
      window.scrollTo({ top: origin.top, behavior: "instant" });
      // Tras cambiar orientación, zoom o teclado, la posición anterior puede ocultar el foco.
      const bounds = origin.focus.getBoundingClientRect();
      if (bounds.bottom <= 0 || bounds.top >= window.innerHeight) {
        origin.focus.scrollIntoView({ block: "nearest", behavior: "instant" });
      }
    } else {
      const element = target || heading;
      if (element && !element.hasAttribute("tabindex")) element.setAttribute("tabindex", "-1");
      element?.focus({ preventScroll: true });
      if (target) target.scrollIntoView();
      else window.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [page]);

  useLayoutEffect(() => {
    const capture = () => {
      const focus = document.activeElement;
      const field = focus instanceof HTMLInputElement ? focus : null;
      const position = { top: window.scrollY, focus: focus instanceof HTMLElement ? focus : null,
        start: field?.selectionStart, end: field?.selectionEnd };
      positions.current.set(page.view, position);
      return position;
    };
    const departing = (event: FocusEvent) => {
      const field = event.target;
      fieldExit.current = field instanceof HTMLInputElement && event.relatedTarget instanceof Element &&
        event.relatedTarget.closest("[data-navigate], .primary-nav, .s2s-header")
        ? { top: window.scrollY, focus: field, start: field.selectionStart, end: field.selectionEnd }
        : null;
    };
    const pop = (event: PopStateEvent) => {
      if (document.querySelector("dialog[open]")) return;
      const guide = document.querySelector<HTMLButtonElement>("[data-guide-toggle][aria-expanded=true]");
      if (page.view === "Sesión" && guide && !event.state?.guide && active.current === event.state?.visit) {
        guide.click();
        return;
      }
      if (page.view === "Sesión" && event.state?.guide && active.current === event.state?.visit) {
        document.querySelector<HTMLButtonElement>("[data-guide-toggle][aria-expanded=false]")?.click();
        return;
      }
      if (active.current === event.state?.visit) return;
      const previous = pages.current.get(active.current);
      if (previous) {
        previous.position = capture();
        if (previous.view === "Sesión" && !previous.target) previous.draftId = draftId;
      }
      active.current = event.state?.visit;
      const saved = pages.current.get(event.state?.visit);
      if ((saved?.draftId && saved.draftId !== draftId) || (!saved && event.state?.visit)) {
        setPage({ view: "Hoy" });
      } else setPage(saved ? { ...saved } : initialPage());
    };
    const guide = page.view === "Sesión" ? document.querySelector("#entrenamiento") : null;
    const observer = new MutationObserver(() => {
      const open = guide?.querySelector("[data-guide-toggle][aria-expanded=true]");
      if (open && !history.state?.guide) history.pushState({ visit: history.state?.visit, guide: true }, "");
      else if (!open && history.state?.guide) history.back();
    });
    if (guide) observer.observe(guide, { subtree: true, attributes: true, attributeFilter: ["aria-expanded"] });
    document.addEventListener("focusout", departing);
    window.addEventListener("popstate", pop);
    return () => {
      observer.disconnect();
      document.removeEventListener("focusout", departing);
      window.removeEventListener("popstate", pop);
    };
  }, [page, draftId]);

  function go(view: View, target?: string) {
    const focus = document.activeElement;
    const position = fieldExit.current ?? { top: window.scrollY, focus: focus instanceof HTMLElement ? focus : null };
    fieldExit.current = null;
    const previous = pages.current.get(active.current);
    if (previous) {
      previous.position = position;
      if (previous.view === "Sesión" && !previous.target) previous.draftId = draftId;
    }
    positions.current.set(page.view, position);
    const next = { view, target, position: target ? undefined : positions.current.get(view) };
    const key = crypto.randomUUID();
    pages.current.set(key, next);
    active.current = key;
    if (history.state?.modal) history.replaceState({ visit: key }, "", location.pathname);
    else history.pushState({ visit: key }, "", location.pathname);
    setPage(next);
  }
  return { view: page.view, target: page.target, go };
}
