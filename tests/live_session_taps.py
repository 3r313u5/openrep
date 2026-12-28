"""Regresión de sesión móvil. Ejecutar contra la app local sin base de datos.

    python tests/live_session_taps.py http://127.0.0.1:PUERTO [--chromium RUTA]

Requiere Playwright para Python y Chromium ya disponibles. Cada caso usa un perfil
aislado y solo se permite tráfico al origen local indicado.
"""

import argparse
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


DRAFT = "openrep.live.v1:local"
HISTORY = "openrep.sessions.v1"
NOW = datetime(2026, 12, 28, 12, tzinfo=timezone.utc)
SIZES = [(390, 844), (390, 784), (360, 721), (412, 825), (430, 862), (320, 568)]
CASES = ("volver", "volver-descanso", "saltar", "listo", "registrar-saltar", "registrar-ampliar")
FIRST_EXERCISE = [(390, 664), (360, 721), (360, 740), (375, 667)]
NEXT_EXERCISE = [(412, 915), (430, 932)]


def button(page, name):
    return page.get_by_role("button", name=name, exact=True)


def primary(page):
    return page.locator("[data-live-set-button]")


def read(page, key=DRAFT):
    return page.evaluate("k => JSON.parse(localStorage.getItem(k))", key)


def start(browser, args, size, state=None):
    width, height = size
    ctx = browser.new_context(
        viewport={"width": width, "height": height}, has_touch=True, is_mobile=True,
        locale="es-ES", timezone_id="Europe/Madrid", storage_state=state,
    )
    ctx.route("**/*", lambda route: route.continue_()
              if route.request.url.startswith(args.url + "/") else route.abort())
    page = ctx.new_page()
    page.set_default_timeout(4000)
    page.clock.install(time=NOW - timedelta(seconds=30))
    page.clock.pause_at(NOW)
    # Medimos los clics antes de React, incluido el segundo si ya apunta a otro botón.
    page.add_init_script("""window.hits = [];
      document.addEventListener('click', e => {
        const b = e.target.closest('button');
        window.hits.push([b?.getAttribute('aria-label') || b?.innerText || '-',
          e.clientX, e.clientY, performance.now(), e.isTrusted, e.detail]);
      }, true);""")
    page.goto(args.url + "/#entrenamiento")
    if state:
        primary(page).wait_for()
        page.locator(".s2s-screen").evaluate("el => el.scrollIntoView()")
    return page


def examples(browser, args):
    page = start(browser, args, SIZES[0])
    button(page, "Empezar sesión").tap()
    form = page.locator(".live-picker")
    form.locator("select").select_option("press_banca")
    for field, value in zip(form.locator("input").all(), ("4", "8", "60")):
        field.fill(value)
        field.blur()
    button(page, "Añadir a la sesión").tap()
    primary(page).wait_for()
    empty = page.context.storage_state()
    primary(page).tap()
    assert len(read(page)["sets"]) == 1 and read(page)["rest"]
    resting = page.context.storage_state()
    page.context.close()
    return empty, resting


def twice(page, target, delay, fx=0.5, fy=0.5):
    source = target.evaluate("el => el.getAttribute('aria-label') || el.innerText")
    rect = target.bounding_box()
    x = round(rect["x"] + fx * rect["width"])
    y = round(rect["y"] + fy * rect["height"])
    # Se reutilizan las coordenadas físicas, nunca el locator del primer toque.
    page.touchscreen.tap(x, y)
    first = read(page)
    page.clock.fast_forward(delay)
    page.touchscreen.tap(x, y)
    hits = page.evaluate("window.hits.slice(-2)")
    assert len(hits) == 2 and all(h[4] and h[5] > 0 for h in hits), hits
    assert hits[0][0] == source, hits
    # Chromium puede redondear un píxel al convertir la coordenada táctil a CSS.
    assert all(abs(h[1] - x) <= 1 and abs(h[2] - y) <= 1 for h in hits), hits
    assert hits[1][3] - hits[0][3] == delay, hits
    label = " → ".join(h[0].split(" de Press")[0] for h in hits)
    print(f"({x},{y}) {label}", end=" ")
    return first, read(page), hits[1][0]


def tap_after_guard(page, delay):
    # El toque rechazado no alarga el bloqueo. A los 600 ms desde el primero
    # el nuevo control debe funcionar en el mismo punto.
    page.clock.fast_forward(600 - delay)
    _, x, y, *_ = page.evaluate("window.hits.at(-1)")
    page.touchscreen.tap(x, y)
    return read(page)


def check_pair(page, case, delay):
    if case == "listo":
        page.clock.fast_forward(91_000)
    before = read(page)
    if case.startswith("volver"):
        button(page, "Técnica y músculos").tap()
        returning = button(page, f"Volver a la serie {len(before['sets']) + 1}")
        first, after, hit = twice(page, returning, delay)
        assert hit.startswith("Deshacer" if before["sets"] else "Registrar"), hit
        assert first == before == after, "La vuelta a la serie alteró el borrador"
    elif case in ("saltar", "listo"):
        first, after, hit = twice(page, button(page, case.capitalize()), delay, 0.4, 0.35)
        assert hit.startswith("Registrar"), hit
        assert first["rest"] is None and first["sets"] == before["sets"] and first == after, (
            "Cerrar el descanso registró otra serie"
        )
    else:
        skip = case == "registrar-saltar"
        first, after, hit = twice(page, primary(page), delay, 0.86 if skip else 0.60, 0.8)
        assert hit.startswith("Saltar" if skip else "Añadir 15"), hit
        assert len(first["sets"]) == 1 and first["rest"] and first == after, (
            "Se canceló o amplió el descanso recién iniciado"
        )
    assert not read(page, HISTORY)
    assert len(after["sets"]) == (0 if case == "volver" else 1)
    assert len(after["sets"]) == page.locator(".s2s-sets li[data-done]").count()
    print(f"series={len(after['sets'])}, descanso={bool(after['rest'])}", end=" ")

    released = tap_after_guard(page, delay)
    if case == "volver-descanso":
        assert not released["sets"] and released["rest"] is None
        page.clock.fast_forward(600)
        primary(page).tap()
    elif case == "registrar-saltar":
        assert released["sets"] == after["sets"] and released["rest"] is None
    elif case == "registrar-ampliar":
        assert released["sets"] == after["sets"]
        end = datetime.fromisoformat(after["rest"]["endsAt"])
        assert datetime.fromisoformat(released["rest"]["endsAt"]) == end + timedelta(seconds=15)
    else:
        assert len(released["sets"]) == len(after["sets"]) + 1 and released["rest"]
    expected = 2 if case in ("saltar", "listo") else 1
    assert [(s["weightKg"], s["reps"]) for s in read(page)["sets"]] == [(60, 8)] * expected
    finish(page)
    print(f"600ms OK, historial={expected}")


def entry_cases(empty, resting, quick):
    for size in FIRST_EXERCISE[:1] if quick else FIRST_EXERCISE:
        yield size, "primero", None
    for size in NEXT_EXERCISE[:1] if quick else NEXT_EXERCISE:
        yield size, "segundo", resting
        yield size, "segundo-descanso", resting
    for case in ("lista", "actual", "antigua", "plegar"):
        for state in (empty, resting):
            yield SIZES[0], case, state
    yield SIZES[0], "quitar", empty
    yield SIZES[0], "portada", empty
    yield SIZES[0], "portada-saltar", resting
    yield SIZES[0], "portada-ampliar", resting


def select_exercise(page, first):
    if first:
        button(page, "Empezar sesión").tap()
    else:
        page.locator(".s2s-routine").tap()
        button(page, "Añadir ejercicio").tap()
    page.locator(".live-picker select").select_option("press_banca" if first else "sentadilla")
    return button(page, "Añadir a la sesión")


def entry_target(page, case):
    # Los dos selectores y la portada se prueban sin desplazar la página a mano.
    # Las opciones de la lista pueden estar a cualquier altura al desplazarse.
    fx, fy = 0.5, 0.5
    hit_expected = "Registrar"
    if case == "primero" or case.startswith("segundo"):
        if case == "segundo":
            button(page, "Saltar").tap()
            page.clock.fast_forward(600)
        target = select_exercise(page, case == "primero")
    elif case.startswith("portada"):
        button(page, "Set2Sweat · Ver portada").tap()
        target = button(page, "Ver entrenamiento")
        if case == "portada-saltar":
            fx, fy, hit_expected = 0.86, 0.8, "Saltar"
        elif case == "portada-ampliar":
            fx, fy, hit_expected = 0.60, 0.8, "Añadir 15"
    else:
        rect = primary(page).bounding_box()
        y = rect["y"] + rect["height"] / 2
        if case == "antigua":
            page.clock.fast_forward(13 * 3_600_000)
            page.reload()
            target = button(page, "Seguir con ella")
        elif case == "plegar":
            target = button(page, "Técnica y músculos")
            target.tap()
        else:
            select_exercise(page, False).tap()
            page.clock.fast_forward(600)
            if case == "quitar":
                target = button(page, "Quitar Sentadilla con barra")
                hit_expected = "Quitar Press de banca"
            else:
                target = page.locator(".live-plan-btn").nth(0 if case == "lista" else 1)
        if case in ("lista", "plegar") and read(page)["rest"]:
            hit_expected = "Deshacer registro"
        target.evaluate("""(el, y) => {
            const b = el.getBoundingClientRect();
            window.scrollBy(0, b.top + b.height / 2 - y);
        }""", y)
    return target, fx, fy, hit_expected


def check_entry(page, case, delay=150):
    target, fx, fy, hit_expected = entry_target(page, case)
    before = read(page)
    first, after, hit = twice(page, target, delay, fx, fy)
    assert hit.startswith(hit_expected), hit
    assert first == after and not read(page, HISTORY), "El segundo toque alteró la sesión"
    assert {**after, "plan": before["plan"]} == before, "Cambiaron las series o el descanso"
    if case == "primero" or case.startswith("segundo"):
        assert after["plan"][:-1] == before["plan"]
        assert after["plan"][-1]["exerciseId"] == ("press_banca" if case == "primero" else "sentadilla")
    elif case == "quitar":
        assert after["plan"] == before["plan"][:-1]
    else:
        assert after["plan"] == before["plan"]
    print(f"ejercicios={len(after['plan'])}, series={len(after['sets'])}, descanso={bool(after['rest'])}", end=" ")
    released = tap_after_guard(page, delay)
    if hit_expected == "Registrar":
        assert len(released["sets"]) == len(after["sets"]) + 1 and released["rest"]
        exercise = "sentadilla" if case.startswith("segundo") or case == "actual" else "press_banca"
        assert released["sets"][-1]["exerciseId"] == released["rest"]["exerciseId"] == exercise
    elif hit_expected == "Deshacer registro":
        assert not released["sets"] and not released["rest"]
    elif case == "quitar":
        assert not released["plan"]
    elif case == "portada-saltar":
        assert released["rest"] is None
    else:
        end = datetime.fromisoformat(after["rest"]["endsAt"])
        assert datetime.fromisoformat(released["rest"]["endsAt"]) == end + timedelta(seconds=15)
    if released["sets"]:
        finish(page)
    print("600ms OK")


def finish(page):
    sets = read(page)["sets"]
    count = len(sets)
    button(page, f"Terminar sesión ({count} {'serie' if count == 1 else 'series'})").tap()
    page.locator(".live-history-item").wait_for()
    history = list(read(page, HISTORY)["sessions"].values())
    assert read(page) is None and len(history) == 1 and history[0]["sets"] == sets


def check_fast_controls(page):
    button(page, "Técnica y músculos").tap()
    button(page, "Volver a la serie 1").tap()
    for _ in range(2):
        button(page, "Sumar 2,5 a Peso").tap()
        button(page, "Sumar 1 a Repeticiones").tap()
    # El teclado no hereda las coordenadas del último toque.
    primary(page).press("Enter")
    saved = read(page)
    assert [(s["weightKg"], s["reps"]) for s in saved["sets"]] == [(65, 10)]
    end = datetime.fromisoformat(saved["rest"]["endsAt"])
    for _ in range(2):
        button(page, "Añadir 15 segundos al descanso").tap()
    assert datetime.fromisoformat(read(page)["rest"]["endsAt"]) == end + timedelta(seconds=30)
    button(page, "Saltar").press("Space")
    expect(primary(page)).to_be_focused()
    page.keyboard.press("Enter")
    assert len(read(page)["sets"]) == 2
    finish(page)
    print("Peso y repeticiones rápidos, teclado, foco y dos ampliaciones intencionadas OK.")


def check_entry_keyboard(browser, args):
    for keyboard_first in (True, False):
        page = start(browser, args, FIRST_EXERCISE[0])
        add = select_exercise(page, True)
        if keyboard_first:
            add.press("Enter")
            primary(page).tap()
        else:
            add.tap()
            primary(page).press("Space")
        assert len(read(page)["sets"]) == 1 and read(page)["rest"]
        finish(page)
        page.context.close()
    print("Añadir con Intro y registrar al tacto, y añadir al tacto y registrar con espacio OK.")


def check_write_failure(page, screenshots):
    page.locator(".s2s-weight input").fill("62,5")
    button(page, "Sumar 1 a Repeticiones").tap()
    before = read(page)
    page.evaluate("""draftKey => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === draftKey) {
          Storage.prototype.setItem = original;
          throw new DOMException('Prueba local', 'QuotaExceededError');
        }
        original.call(this, key, value);
      };
    }""", DRAFT)
    primary(page).tap()
    warning = page.get_by_role("alert").filter(has_text="No se ha podido guardar el borrador")
    warning.wait_for()
    if screenshots:
        page.screenshot(path=screenshots / "aviso-borrador.png")
    print("Aviso", warning.bounding_box(), "botón", primary(page).bounding_box())
    expect(warning).to_be_in_viewport(ratio=1, timeout=1000)
    expect(primary(page)).to_be_in_viewport(ratio=1, timeout=1000)
    assert read(page) == before and not read(page, HISTORY)
    page.clock.fast_forward(700)
    primary(page).tap()
    expect(warning).not_to_be_visible()
    saved = read(page)
    assert [(s["weightKg"], s["reps"]) for s in saved["sets"]] == [(62.5, 9)]
    assert saved["rest"]
    if screenshots:
        page.screenshot(path=screenshots / "reintento-borrador.png")
    page.clock.fast_forward(700)
    button(page, "Saltar").tap()
    finish(page)
    print("Reintento e historial correctos con una única serie editada.")


def tap_cases(empty, resting, quick):
    timings = [(size, 150) for size in SIZES] + [(SIZES[0], ms) for ms in (40, 100, 250, 400)]
    for size, delay in timings[:1] if quick else timings:
        for case in CASES:
            state = empty if case == "volver" or case.startswith("registrar") else resting
            yield size, delay, case, state, check_pair
    for size, case, state in entry_cases(empty, resting, quick):
        yield size, 150, case, state, check_entry


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", type=lambda value: value.rstrip("/"))
    parser.add_argument("--chromium")
    parser.add_argument("--screenshots", type=Path)
    parser.add_argument("--quick", action="store_true")
    args = parser.parse_args()
    url = urlparse(args.url)
    if url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost") or url.path or url.username:
        parser.error("Se requiere el origen local del servidor de pruebas.")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=args.chromium)
        empty, resting = examples(browser, args)
        failed = 0
        for size, delay, case, state, check in tap_cases(empty, resting, args.quick):
            page = start(browser, args, size, state)
            try:
                print(f"{size[0]}×{size[1]} {delay}ms {case}", end=" ", flush=True)
                check(page, case, delay)
            except AssertionError as err:
                failed += 1
                print("FALLO", err)
            finally:
                page.context.close()
        print(f"Fallos en dobles toques: {failed}")
        check_entry_keyboard(browser, args)
        page = start(browser, args, SIZES[0], empty)
        check_fast_controls(page)
        page.context.close()
        page = start(browser, args, SIZES[0], empty)
        check_write_failure(page, args.screenshots)
        browser.close()
        assert failed == 0


if __name__ == "__main__":
    main()
