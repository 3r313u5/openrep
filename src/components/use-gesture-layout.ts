"use client";

import { useLayoutEffect, useRef, useState, type PointerEventHandler } from "react";

function control(target: EventTarget | null) {
  return target instanceof Element
    ? target.closest("button, a[href], input, select, textarea, label, summary, [role=button]")
    : null;
}

type Press = { origin: Element | null; release: (() => void) | null };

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
  const disabled = press.origin?.matches(":disabled, [aria-disabled=true]");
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
    const outside = !press.origin?.contains(document.elementFromPoint(e.clientX, e.clientY));
    const missed = (target: EventTarget | null) => outside || !press.origin || control(target) !== press.origin;
    // Tras un toque, mousedown puede enfocar otro campo antes del clic. Un puntero
    // nuevo ya habría cancelado este seguimiento en pointerdown.
    if (pointerType === "touch") {
      document.addEventListener("mousedown", mouse => {
        if (mouse.isTrusted && mouse.button === 0 && mouse.detail && missed(mouse.target)) mouse.preventDefault();
      }, options);
    }
    document.addEventListener("click", click => {
      if (!click.isTrusted || !click.detail || click.pointerId !== pointerId || click.pointerType !== pointerType) return;
      if (disabled || missed(click.target)) {
        click.preventDefault();
        click.stopPropagation();
      }
      // El destino ya está decidido. Permitir que termine su manejador antes de pintar.
      requestAnimationFrame(finish);
    }, options);

    // Perder la captura al levantar el dedo no cancela el toque. El clic de
    // compatibilidad puede llegar mucho después, incluso tras varias pinturas.
    // Fuera o en disabled nativo no hay activación válida que esperar. Permitir
    // el repintado y proteger únicamente el puntero si el navegador lo redirige.
    if (outside || press.origin?.matches(":disabled")) requestAnimationFrame(release);
    document.addEventListener("keydown", release, options);
    if (pointerType === "touch") {
      window.addEventListener("touchend", touch => {
        if (!touch.isTrusted || control(touch.target) !== press.origin) return;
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
    if (!event.isPrimary || event.button !== 0) return;
    const origin = control(event.target);
    if (!origin || !event.currentTarget.contains(origin)) return;
    setHeld(true);
    const press: Press = {
      origin,
      release() {
        if (current.current !== press) return;
        current.current = null;
        setHeld(false);
      },
    };
    current.current = press;
    follow(press, event.pointerId, event.pointerType);
  };

  return { held, onPointerDownCapture };
}
