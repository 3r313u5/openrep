# OpenRep

Seguimiento semanal de **volumen de entrenamiento** y **pilares de salud**, en una sola pantalla y sin cuenta: los datos se quedan en tu navegador.

OpenRep es una demo pública de micro-producto: [← Portfolio](https://portfolio.51.170.62.89.sslip.io).

## Qué hace

- **Mapa corporal interactivo.** Dos siluetas SVG propias (frontal y trasera) con los 15 grupos musculares. Cada zona se colorea según su volumen relativo al máximo de la semana y se puede seleccionar con ratón, dedo o teclado.
- **Inspector del músculo.** Ajustes rápidos (`+0,5`, `+1`, `+2`, `+3`, `−0,5`), «Poner a 0», «Sin dato» y entrada numérica validada.
- **Sesión rápida.** *Empuje*, *Tirón*, *Pierna* o *Full Body*: un reparto de series editable que se suma a la semana en un clic.
- **Salud y recuperación.** Seis pilares (Sueño, Nutrición, Hidratación, Pasos, Movilidad, Energía / Recuperación) de 0 a 10, valor actual frente a meta, con radar y barras.
- **Semanas.** Anterior / actual / siguiente y selector de fecha; cualquier día se normaliza al lunes ISO de su semana según el reloj de `Europe/Madrid`.
- **Datos demo.** «Cargar semana demo» rellena la semana con datos genéricos inventados; «Empezar en blanco» la vacía. Hay un «Deshacer» para el último cambio.
- **Tema oscuro (por defecto) y claro**, sin parpadeo al cargar.

## La regla del dominio: `null !== 0`

| Valor  | Significado                         | En el mapa                |
| ------ | ----------------------------------- | ------------------------- |
| `null` | Sin registrar: nadie lo ha anotado  | Trama y borde discontinuo |
| `0`    | Cero explícito: descanso anotado    | Gris sólido               |
| `> 0`  | Series efectivas (pasos de 0,5)     | Escala de cinco tramos    |

El modelo nunca convierte un valor en otro: ni al validar, ni al guardar, ni al sumar una sesión. Por eso el total de una semana vacía es «—» y no `0`, restar sobre «sin dato» no crea un cero, y un valor inválido (`7.3`, `-1`, `"abc"`) se rechaza en vez de redondearse.

## Puesta en marcha

Requiere Node.js 22.6 o superior (los tests usan `--experimental-strip-types`).

```bash
npm install
npm run dev      # http://localhost:3000
```

| Comando            | Qué hace                                                    |
| ------------------ | ----------------------------------------------------------- |
| `npm run dev`      | Servidor de desarrollo                                      |
| `npm test`         | Tests de dominio, persistencia, mapa y contraste (`node:test`) |
| `npx tsc --noEmit` | Comprobación de tipos                                       |
| `npx eslint src`   | Lint                                                        |
| `npm run build`    | Build de producción (`output: "standalone"`)                |

### Docker

```bash
docker build -t openrep .
docker run --rm -p 3000:3000 openrep
```

## Arquitectura

```
src/
├─ lib/                       Dominio y persistencia (sin React)
│  ├─ training-model.ts       Catálogos, semanas, validación, resúmenes, sesiones, demo
│  ├─ storage.ts              loadTraining / saveTraining y contrato TrainingRepository
│  ├─ training-store.ts       Almacén observable para useSyncExternalStore
│  ├─ training-model.test.ts  Batería principal
│  ├─ body-map.test.ts        Cobertura y geometría de las zonas del mapa
│  └─ contrast.test.ts        Contraste AA de la paleta en ambos temas
├─ components/                Interfaz
│  ├─ OpenRepApp.tsx          Composición y acciones (único punto que elige repositorio)
│  ├─ BodyMap.tsx             Siluetas SVG, leyenda y lista de grupos
│  ├─ body-map-paths.ts       Geometría del maniquí (solo datos)
│  ├─ MuscleInspector.tsx     Ajustes rápidos y entrada directa
│  ├─ QuickSession.tsx        Registrador de sesión rápida
│  ├─ BalancePanel.tsx        Seis pilares de salud y radar
│  ├─ WeekBar.tsx             Navegación de semanas, demo / en blanco, estado de guardado
│  └─ Header.tsx, ThemeToggle.tsx, TechPanel.tsx, SummaryStats.tsx, Stepper.tsx
└─ app/                       layout.tsx, page.tsx, globals.css (tokens de ambos temas)
```

### Persistencia: `TrainingRepository`

```ts
interface TrainingRepository {
  load(): Promise<LoadResult>;
  save(weeks: Weeks, options?: SaveOptions): Promise<SaveResult>;
}

interface SaveOptions {
  overwrite?: boolean;              // confirmación explícita para sustituir datos dañados
  dirtyWeeks?: readonly string[];   // semanas modificadas en esta sesión
}

type SaveResult =
  | { ok: true; weeks: Weeks }      // todo lo que ha quedado guardado
  | { ok: false; reason: "blocked" | "unavailable" | "backup-failed" };
```

La interfaz solo conoce este contrato. Hoy lo implementa `localStorage` bajo la clave `openrep.v2`:

```json
{ "version": 2, "weeks": { "2026-11-30": { "volume": { "pectoral": 12, "abs": 0, "biceps": null }, "goals": { "sueno": { "current": 6, "target": 8 } } } } }
```

**Varias pestañas.** Un guardado normal no vuelca todo lo que hay en memoria: relee `openrep.v2`, escribe encima solo las semanas modificadas en esa pestaña (`dirtyWeeks`) y devuelve la unión, de modo que una pestaña nunca borra las semanas que otra acaba de guardar. Además, el almacén escucha el evento `storage` y se pone al día cuando otra pestaña cambia la clave. Si dos pestañas editan la misma semana, gana la última escritura de esa semana.

**Datos dañados.** Si el JSON guardado no se puede leer (incluida una clave `openrep.v2` vacía), o contiene valores, semanas o claves que el modelo no reconoce, OpenRep muestra un aviso y el repositorio **se bloquea**: no sobrescribe ni borra nada. Puedes seguir editando en memoria; solo al pulsar «Guardar y sustituir» se escribe, y antes se guarda una copia del contenido original en `openrep.v2.backup` y se comprueba que coincide. Si esa copia no se puede crear (por ejemplo, por falta de espacio), la sustitución se cancela y el original queda intacto. La protección vive en el repositorio, no en los componentes, así que ninguna pantalla puede saltársela por descuido.

**Migración desde `openrep.v1`.** La versión anterior guardaba seis objetivos de equilibrio (Descanso, Ocio, Trabajo, Ejercicio, Relaciones, Proyectos propios) bajo `openrep.v1`. Mientras no exista `openrep.v2`, OpenRep lee esa clave y trae las series tal cual, con `null` y `0` intactos. Los valores de los objetivos antiguos no se trasladan, porque no tienen un pilar equivalente, y un aviso lo explica. El primer cambio se guarda en `openrep.v2`; `openrep.v1` nunca se escribe ni se borra, así que hace de copia de lo anterior. Por eso el formato anterior nunca bloquea el guardado, ni siquiera si está dañado.

### Evolución planificada

El contrato ya es asíncrono, de modo que cambiar de almacenamiento no toca ni el modelo ni los componentes:

1. **PostgreSQL**: una fila por usuario, semana y grupo, con columnas que admiten `NULL` para conservar la semántica `null !== 0`.
2. **Redis**: caché de los resúmenes semanales y límite de peticiones.
3. **Auth**: sesión por usuario; el repositorio pasa a llamar a una API.

## Accesibilidad y diseño

- **Mapa navegable por teclado.** Cada zona es un `role="button"` con `aria-pressed` y un nombre que incluye sus series («Pectoral: 13 series», «Aductores: 0 series (descanso explícito)», «Abductores: sin dato»). Tab para recorrer, Enter o Espacio para seleccionar. La lista «Los 15 grupos» ofrece lo mismo con botones grandes.
- **El color no es el único canal.** «Sin registrar» usa trama y borde discontinuo, y la escala es monótona en luminosidad.
- **Contraste ≥ 4.5:1** en todos los textos y estados de los dos temas. No es una promesa: `contrast.test.ts` lee los tokens de `globals.css`, compone las capas translúcidas y falla si alguna combinación baja del umbral.
- **Tema sin errores de hidratación.** Un script síncrono fija `data-theme` en `<html>` antes del primer pintado y el conmutador lee ese atributo con `useSyncExternalStore`.
- **`prefers-reduced-motion`** desactiva las transiciones, y no hay desbordamiento horizontal en móvil (390 × 844).
- **Sin runtime 3D.** El maniquí es SVG dibujado a mano: unos pocos kB, nítido a cualquier tamaño.

## Stack

Next.js 16 (App Router, salida `standalone`) · React 19 · TypeScript · Tailwind CSS 4 · `node:test`.
Tipografías: Space Grotesk, Plus Jakarta Sans y JetBrains Mono vía `next/font/google`.

## Privacidad

OpenRep no tiene servidor de datos, cuentas ni analítica. Todo lo que registras se guarda únicamente en el `localStorage` de tu navegador. La semana demo es genérica e inventada.
