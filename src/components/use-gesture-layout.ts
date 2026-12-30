"use client";

import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEventHandler, type PointerEvent as ReactPointerEvent, type PointerEventHandler } from "react";

function control(target: EventTarget | null) {
  return target instanceof Element
    ? target.closest("button, a[href], input, select, textarea, label, summary, [role=button]")
    : null;
}

type Origin = { element: Element; associated: HTMLElement | null };
type Press = { origin: Origin | null; writes: boolean; release: (() => void) | null };

// La raíz y el contenedor que aplaza su disposición observan el mismo pointerdown.
const presses = new WeakMap<PointerEvent, Press>();

function begin(event: ReactPointerEvent<HTMLElement>) {
  if (!event.isPrimary || event.button !== 0) return null;
  const element = control(event.target);
  if (!element || !event.currentTarget.contains(element)) return null;
  const existing = presses.get(event.nativeEvent);
  if (existing) return existing;
  const associated = element instanceof HTMLLabelElement ? element.control : null;
  const press: Press = {
    origin: { element, associated },
    writes: element.hasAttribute("data-requires-write") || !!associated?.hasAttribute("data-requires-write"),
    release: null,
  };
  presses.set(event.nativeEvent, press);
  follow(press, event.pointerId, event.pointerType);
  return press;
}

// La visita puede terminar con el dedo aún apoyado. Una vez invalidado el origen,
// solo queda descartar los eventos de compatibilidad de esa misma pulsación.
export function useGestureScope() {
  const current = useRef<Press | null>(null);
  const space = useRef<"down" | "cancelled" | null>(null);
  const leave = useCallback(() => {
    if (current.current) current.current.origin = null;
    if (space.current) space.current = "cancelled";
  }, []);
  const revokeWrite = useCallback(() => {
    if (current.current?.writes) current.current.origin = null;
    if (space.current) space.current = "cancelled";
  }, []);
  const onPointerDownCapture: PointerEventHandler<HTMLElement> = event => {
    if (event.isPrimary && event.button === 0) current.current = begin(event);
  };
  // Espacio activa el botón al soltar. Cancelar su acción nativa antes del clic
  // conserva Intro, las activaciones sin puntero y el siguiente gesto válido.
  const onKeyDownCapture: KeyboardEventHandler<HTMLElement> = event => {
    if (event.key !== " " || event.repeat) return;
    const origin = control(event.target);
    space.current = origin?.hasAttribute("data-requires-write")
      ? origin.matches(":disabled, [aria-disabled=true]") ? "cancelled" : "down"
      : null;
  };
  const onKeyUpCapture: KeyboardEventHandler<HTMLElement> = event => {
    if (event.key !== " ") return;
    if (space.current === "cancelled" && control(event.target)?.hasAttribute("data-requires-write")) {
      event.preventDefault();
    }
    space.current = null;
  };
  return { leave, revokeWrite, onPointerDownCapture, onKeyDownCapture, onKeyUpCapture };
}

// Una microtarea de captura puede ejecutarse antes del burbujeo del evento nativo.
function afterDispatch(run: () => void) {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    run();
  };
  port2.postMessage(null);
  port2.close();
}

function follow(press: Press, pointerId: number, pointerType: string) {
  const inactive = ":disabled, [aria-disabled=true]";
  const disabled = press.origin?.element.matches(inactive) || press.origin?.associated?.matches(inactive);
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  function release() {
    const notify = press.release;
    press.origin = null;
    press.release = null;
    notify?.();
  }
  function finish() {
    controller.abort();
    release();
  }

  document.addEventListener("pointercancel", e => {
    if (e.pointerId === pointerId) finish();
  }, options);
  document.addEventListener("pointerup", e => {
    if (e.pointerId !== pointerId) return;
    // La captura táctil implícita conserva e.target aun al soltar fuera.
    const outside = !press.origin?.element.contains(document.elementFromPoint(e.clientX, e.clientY));
    const missed = (target: EventTarget | null, forwarded = false) => {
      if (outside || !press.origin?.element.isConnected) return true;
      const { element, associated } = press.origin;
      if (element instanceof HTMLLabelElement &&
          (disabled || element.control !== associated || associated?.matches(inactive))) return true;
      return forwarded ? !associated || target !== associated : control(target) !== element;
    };
    // Tras un toque, mousedown puede enfocar otro campo antes del clic. Un puntero
    // nuevo ya habría cancelado este seguimiento en pointerdown.
    if (pointerType === "touch") {
      document.addEventListener("mousedown", mouse => {
        if (mouse.isTrusted && mouse.button === 0 && mouse.detail && missed(mouse.target)) mouse.preventDefault();
      }, options);
    }
    // Tras el clic en una etiqueta, el navegador puede activar una vez su
    // control con el mismo puntero. La asociación debe seguir siendo la inicial.
    let phase: "origin" | "forward" | "done" = "origin";
    const samePointer = (click: PointerEvent) =>
      click.isTrusted && click.detail > 0 && click.pointerId === pointerId && click.pointerType === pointerType;
    // Next delega la captura de React en document. Descartar antes de que
    // un gesto invalidado consuma la protección contra pulsaciones repetidas.
    window.addEventListener("click", click => {
      if (!samePointer(click)) return;
      if (disabled || phase === "done" || missed(click.target, phase === "forward")) {
        phase = "done";
        click.preventDefault();
        click.stopPropagation();
      } else {
        phase = phase === "origin" && press.origin?.element instanceof HTMLLabelElement ? "forward" : "done";
      }
      // El destino ya está decidido. Permitir que termine su manejador antes de pintar.
      requestAnimationFrame(finish);
    }, options);
    if (press.origin?.element instanceof HTMLLabelElement) {
      // Un manejador puede sustituir el control durante el primer clic.
      // Evitar también el foco nativo, que precede al clic derivado.
      window.addEventListener("click", click => {
        if (phase === "forward" && samePointer(click) && missed(click.target)) click.preventDefault();
      }, { signal: controller.signal });
    }

    // Perder la captura al levantar el dedo no cancela el toque. El clic de
    // compatibilidad puede llegar mucho después, incluso tras varias pinturas.
    // Fuera o en disabled nativo no hay activación válida que esperar. Permitir
    // el repintado y proteger únicamente el puntero si el navegador lo redirige.
    if (outside || press.origin?.element.matches(":disabled")) requestAnimationFrame(release);
    document.addEventListener("keydown", release, options);
    if (pointerType === "touch") {
      window.addEventListener("touchend", touch => {
        if (!touch.isTrusted || control(touch.target) !== press.origin?.element) return;
        // Leer la cancelación tras todo el despacho, incluso si se detuvo el
        // burbujeo. La tarea pertenece solo a este gesto y nunca decide un clic.
        afterDispatch(() => {
          if (!controller.signal.aborted && touch.defaultPrevented) finish();
        });
      }, { ...options, once: true, passive: true });
    }
  }, options);
  document.addEventListener("pointerdown", e => {
    if (!e.isPrimary) return;
    controller.abort();
    // Dejar que el nuevo pointerdown tome el relevo sin mover su destino.
    afterDispatch(release);
  }, options);
  document.addEventListener("contextmenu", finish, options);
  window.addEventListener("blur", finish, { signal: controller.signal });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) finish();
  }, options);
}

// Aplazar solo la disposición que sustituye una espera, nunca el acceso ni la vigencia de los datos.
export function useGestureLayout() {
  const [held, setHeld] = useState(false);
  const current = useRef<Press | null>(null);

  useLayoutEffect(() => () => {
    // Si cambia la vista bajo el dedo, la nueva no debe recibir el clic de la anterior.
    // Hasta soltar basta la identidad del puntero, sin conservar nodos ni estado de la visita.
    if (current.current) {
      current.current.origin = null;
      current.current.release = null;
      current.current = null;
    }
  }, []);

  const onPointerDownCapture: PointerEventHandler<HTMLElement> = event => {
    const press = begin(event);
    if (!press) return;
    setHeld(true);
    press.release = () => {
      if (current.current !== press) return;
      current.current = null;
      setHeld(false);
    };
    current.current = press;
  };

  return { held, onPointerDownCapture };
}
