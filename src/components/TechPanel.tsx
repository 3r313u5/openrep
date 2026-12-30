import { ChevronDown } from "lucide-react";

const CONTRACT = `interface TrainingRepository {
  load(): Promise<LoadResult>;
  save(weeks: Weeks, options?: SaveOptions): Promise<SaveResult>;
}`;

function Card({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  return (
    <article className="min-w-0 rounded-2xl border border-[color:var(--panel-border)] p-[min(1rem,5vw)]">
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

      <div className="grid gap-3 px-[min(1rem,5vw)] pb-4 sm:px-5 sm:pb-5 md:grid-cols-2">
        <Card title="Método actual en Hoy, Plan y Perfil">
          <p>
            El navegador guarda tu actividad de invitado en <code className="code">IndexedDB</code>.
            Con o sin cuenta, también guarda ahí el borrador de sesión y los cambios pendientes.
          </p>
          <p>
            La API del método (<code className="code">/api/v2</code>) separa los permisos de
            lectura y escritura. Guardar en el servidor requiere conexión y el permiso de
            escritura activo tanto en el servidor como en tu cuenta.
          </p>
          <p>
            Iniciar sesión no copia tus datos de invitado. Con escritura activa, en «Traer datos
            de este navegador» eliges qué registros compatibles copiar y confirmas la selección.
            Los originales se conservan.
          </p>
        </Card>

        <Card title="Cuentas y servidor">
          <ul className="list-disc space-y-1.5 pl-[min(1.25rem,7vw)]">
            <li>
              <strong className="font-semibold text-fg">PostgreSQL</strong> separa los datos por
              cuenta. Sin base de datos solo hay modo invitado.
            </li>
            <li>
              El token de sesión viaja en una cookie <code className="code">HttpOnly</code>.
              En cada petición autenticada, el servidor comprueba su huella en la base de datos,
              sin caché de sesión.
            </li>
            <li>
              <strong className="font-semibold text-fg">Redis o Valkey</strong> cuentan los
              intentos de acceso y mantienen una copia de la cuota semanal consumida. Si no se
              configuran, se usa la memoria del proceso.
            </li>
          </ul>
        </Card>

        <Card title="Mapa muscular de Perfil">
          <p>
            «Realizada» muestra por defecto el volumen de las sesiones de los últimos siete días.
            «Planificada» muestra el de la rutina. Se excluyen las aproximaciones y las
            anotaciones manuales del registro semanal.
          </p>
          <p>
            Puedes tocar el mapa, recorrer los 15 grupos con «Anterior» y «Siguiente» o elegir
            uno en «Ver todos los músculos». Las etiquetas distinguen «0 series», «Sin datos»
            y «Sin clasificar».
          </p>
        </Card>

        <Card title="Historial y correcciones">
          <p>
            En Perfil → Historial puedes corregir una serie hecha si tienes permiso de escritura
            y la sesión no tiene cambios pendientes. El método comprueba las versiones de la sesión
            y de la serie y conserva el cierre original.
          </p>
          <p>
            Si falta la confirmación del servidor, «Comprobar ahora» consulta el recibo sin
            repetir el envío.
          </p>
          <p>
            En el registro anterior, «Sesiones de esta semana» solo permite anular sesiones.
          </p>
        </Card>

        <Card title="Registro semanal anterior">
          <p>
            <code className="code">TrainingRepository</code> gestiona las anotaciones semanales.
            Como invitado las guardas en <code className="code">localStorage</code> con la clave{" "}
            <code className="code">openrep.v2</code>. Con cuenta se consultan en{" "}
            <code className="code">/api/weeks</code> y son de solo lectura si tienes acceso al método.
          </p>
          <pre className="num whitespace-pre-wrap break-words rounded-xl border border-[color:var(--panel-border)] bg-[color:var(--field-bg)] p-[min(0.75rem,4vw)] text-xs leading-relaxed text-fg">
            <code>{CONTRACT}</code>
          </pre>
          <p>
            El guardado habitual solo actualiza las semanas modificadas. Si los datos locales
            están dañados, se bloquea. «Guardar y sustituir» crea y verifica una copia del original
            antes de reemplazarlo.
          </p>
        </Card>

        <Card title="Mapa del registro semanal">
          <p>
            En cada músculo, <code className="code">null</code> significa «sin registrar»
            (trama) y <code className="code">0</code>, «descanso anotado» (gris). Las series
            se muestran en color. El total de una semana vacía es «—».
          </p>
          <p>
            Los dos SVG, de frente y de espalda, reflejan media silueta para dibujar el cuerpo.
            Tab recorre las zonas principales y Enter o Espacio seleccionan la zona. Cada una
            anuncia el músculo y sus series. También puedes usar la lista «Los 15 grupos».
          </p>
          <p>
            Las pruebas de <code className="code">node:test</code> comprueban el contraste AA de
            los textos en ambos temas.
          </p>
        </Card>
      </div>
    </details>
  );
}
