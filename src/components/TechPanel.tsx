import { ChevronDown } from "lucide-react";

const CONTRACT = `interface TrainingRepository {
  load(): Promise<LoadResult>;
  save(weeks: Weeks, options?: SaveOptions): Promise<SaveResult>;
}`;

function Card({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  return (
    <article className="min-w-0 rounded-2xl border border-[color:var(--panel-border)] p-4">
      <h3 className="text-base font-semibold">{title}</h3>
      <div className="mt-2 space-y-2 text-sm leading-relaxed text-fg-soft">{children}</div>
    </article>
  );
}

/** Acordeón nativo (<details>): funciona sin JavaScript y el navegador gestiona teclado y estado. */
export function TechPanel({ version }: { version: string }) {
  return (
    <details className="tech panel">
      <summary className="flex items-center justify-between gap-3 rounded-[1.25rem] px-4 py-3 sm:px-5">
        <span>
          <span className="label block">Panel técnico</span>
          <span className="font-display mt-0.5 block text-base font-semibold">
            Set2Sweat {version}
          </span>
        </span>
        <ChevronDown aria-hidden className="tech-chevron h-5 w-5 flex-none text-fg-soft" />
      </summary>

      <div className="grid gap-3 px-4 pb-4 sm:px-5 sm:pb-5 md:grid-cols-2">
        <Card
          title={
            <>
              <code className="code">null !== 0</code> como regla de dominio
            </>
          }
        >
          <p>
            «Sin registrar» y «cero» son datos distintos. <code className="code">null</code> es
            «nadie lo ha anotado»; <code className="code">0</code> es «descanso anotado». El modelo
            nunca convierte uno en otro: ni al validar, ni al guardar, ni al sumar una sesión.
          </p>
          <p>
            Por eso el total de una semana vacía es «—» y no 0, y el mapa pinta tres estados:
            trama discontinua, gris sólido y escala de color.
          </p>
        </Card>

        <Card title="SVG accesible, sin runtime 3D">
          <p>
            El maniquí son dos SVG dibujados a mano: media silueta reflejada y 15 zonas. No hay
            WebGL ni librería 3D que descargar; pesa unos pocos kB y se imprime nítido a cualquier
            tamaño.
          </p>
          <p>
            Cada zona es un <code className="code">role=&quot;button&quot;</code> con{" "}
            <code className="code">aria-pressed</code> y un nombre que incluye sus series. Se
            recorre con Tab y se activa con Enter o Espacio; la lista de grupos ofrece lo mismo
            sin depender de la puntería.
          </p>
        </Card>

        <Card
          title={
            <>
              Contrato <code className="code">TrainingRepository</code>
            </>
          }
        >
          <pre className="num whitespace-pre-wrap break-words rounded-xl border border-[color:var(--panel-border)] bg-[color:var(--field-bg)] p-3 text-xs leading-relaxed text-fg">
            <code>{CONTRACT}</code>
          </pre>
          <p>
            La interfaz solo conoce este contrato. Lo cumplen dos repositorios: sin cuenta,{" "}
            <code className="code">localStorage</code> (clave{" "}
            <code className="code">openrep.v2</code>); con sesión iniciada, la API de la cuenta.
            Cada guardado solo escribe las semanas que has tocado, así que dos pestañas no se
            pisan. Si lo guardado en el navegador está dañado, el repositorio se bloquea: avisa y
            no escribe nada hasta que pulsas «Guardar y sustituir», y antes conserva una copia
            verificada del original.
          </p>
        </Card>

        <Card title="Cuentas y servidor">
          <ul className="list-disc space-y-1.5 pl-5">
            <li>
              <strong className="font-semibold text-fg">PostgreSQL</strong>: una fila por cuenta,
              semana y grupo. «Sin dato» es que no hay fila y el <code className="code">0</code>{" "}
              se guarda como <code className="code">0</code>: la misma semántica que en el
              navegador.
            </li>
            <li>
              <strong className="font-semibold text-fg">Sesiones</strong>: un token opaco en una
              cookie <code className="code">HttpOnly</code>. La base guarda solo su huella y cada
              petición se valida contra PostgreSQL, sin caché de sesión.
            </li>
            <li>
              <strong className="font-semibold text-fg">Redis</strong>: freno de intentos de acceso
              y reflejo de la cuota semanal. Si falta, se usa la memoria del proceso.
            </li>
          </ul>
          <p>
            Un despliegue sin base de datos configurada funciona entero en modo local: no ofrece
            cuentas y nada sale del navegador.
          </p>
          <p>
            Dominio puro en TypeScript con tests en <code className="code">node:test</code>, que
            también verifican el contraste AA de la paleta en ambos temas.
          </p>
        </Card>
      </div>
    </details>
  );
}
