<p align="center"><img src="docs/cover.png" alt="Faro" width="100%"></p>

# Faro

Asistente de IA integrado en un CRM inmobiliario: el equipo pregunta en lenguaje natural por clientes, activos y tareas, y Faro contesta consultando la base de datos con los permisos de quien pregunta.

![Licencia MIT](https://img.shields.io/badge/licencia-MIT-38bdf8)
![Node.js 22](https://img.shields.io/badge/Node.js-22.5%2B-339933)
![Claude Agent SDK](https://img.shields.io/badge/Claude-Agent%20SDK-0f172a)
![Estado](https://img.shields.io/badge/estado-funcional-38bdf8)

Desarrollado para una empresa del sector inmobiliario (anonimizada). Esta versión pública lleva una base de datos de demo con datos inventados y un modo demo que funciona sin ninguna clave.

## Qué hace

- **Chat con herramientas sobre la base de datos.** El agente (Claude Agent SDK) tiene servidores MCP propios: consultar tablas, resumen de negocio, documentación interna, borradores de correo y exportación a Excel. Respuestas en streaming por SSE.
- **Filtro inteligente de activos.** «Lo que ha entrado este mes con más de un 30 % de descuento» se convierte en una SELECT de solo lectura. Antes del modelo va un RAG (BM25 en memoria) con fichas de tablas y ejemplos ya resueltos, y las búsquedas que salen bien se guardan como ejemplos nuevos.
- **Permisos por rol que no dependen del modelo.** Cada consulta va con la identidad del usuario (RLS de Postgres en producción, RLS emulada en SQLite en la demo). La contabilidad solo la ve quien tiene el permiso y nadie tiene Bash, Write ni Edit.
- **Datos de terceros tapados en origen.** Un gestor nunca ve quién es el propietario de un activo: nombres, correos y teléfonos se tapan en lo que devuelven las herramientas, en los documentos de contexto y en los adjuntos, antes de que el modelo los lea.
- **Acciones solo con confirmación.** Correos y tareas salen como tarjetas con botón; nada se envía hasta que la persona lo confirma.
- **Conversaciones que viven en el servidor.** Se guardan según se generan, con cola por conversación: recargar la página o perder la conexión no pierde la respuesta.

## Capturas

Todas son de la demo real (motor de reglas + SQLite con datos inventados), hechas con Playwright por `scripts/capturas.py`.

| | |
|---|---|
| ![Filtro inteligente y chat](docs/screenshots/01-admin-filtro-y-chat.png) | ![Ficha, recomendación y tareas](docs/screenshots/02-ficha-recomendacion-tareas.png) |
| Administración: filtro de lenguaje natural a SQL (con la SELECT y el RAG usados) y chat | Ficha abierta: recomendación y tareas que se crean al confirmar |
| ![Propietario oculto](docs/screenshots/03-gestor-propietario-oculto.png) | ![Permisos, RAG y Excel](docs/screenshots/04-gestor-permisos-rag-excel.png) |
| Gestor: el propietario no se revela y el correo sale sin destinatario visible | Gestor: contabilidad denegada, respuesta citando la documentación y Excel descargable |
| ![Correo confirmado](docs/screenshots/05-borrador-correo-confirmado.png) | |
| Borrador de correo a un cliente, confirmado con un botón | |

## Arquitectura

```mermaid
flowchart LR
    UI["Interfaz web<br/>(public/index.html)"] -- "SSE /api/chat" --> S["server.mjs<br/>HTTP de Node"]
    UI -- "/api/filtro" --> F["Filtro inteligente<br/>lib/filtro.mjs"]
    S --> C["Conversaciones<br/>cola por conversación"]
    C --> A["Turno<br/>lib/agent.mjs"]
    A --> P["Permisos por rol<br/>+ ocultación"]
    A --> M{"Motor"}
    M -- "con clave" --> CL["Claude Agent SDK"]
    M -- "sin clave" --> D["Motor demo<br/>(reglas)"]
    CL --> H["Herramientas MCP<br/>faro-db · faro-negocio · faro-docs<br/>faro-correo · faro-ficheros"]
    D --> H
    F --> R["RAG BM25<br/>fichas de tablas + ejemplos"]
    F --> SQL["SQL de solo lectura"]
    H --> O[("Origen de datos<br/>SQLite demo | Supabase RLS")]
    SQL --> O
    H -. "borradores cortos" .-> L["IA local compatible OpenAI<br/>(Haiku de respaldo)"]
```

- **server.mjs**: HTTP de Node sin framework. Sirve la interfaz de demostración y la API que usaría la aplicación web donde va integrado (con secreto compartido opcional `x-faro-secret`).
- **lib/agent.mjs**: prepara cada turno (perfil, permisos, ocultación, herramientas) y se lo pasa al motor.
- **lib/motor/**: `claude.mjs` (Agent SDK con las herramientas como servidores MCP en proceso, sesiones reanudables) y `demo.mjs` (reglas de intención que llaman a las mismas herramientas).
- **lib/herramientas/**: cada herramienta se define una vez (nombre, esquema zod, función) y sirve a los dos motores.
- **lib/datos/**: `sqlite.mjs` (demo, con RLS emulada mediante CTE) y `supabase.mjs` (consultas firmadas con el token del usuario).
- **lib/filtro.mjs + lib/rag.mjs**: filtro de lenguaje natural a SQL con recuperación BM25 y aprendizaje de ejemplos.
- **lib/ia-local.mjs**: textos cortos con un modelo local (semáforo de una petición a la vez) y Claude Haiku de respaldo.

## Tecnologías

- Node.js 22.5+ (módulos ES, `node:sqlite`, `node:test`), sin framework web
- Claude Agent SDK con servidores MCP en proceso, zod para los esquemas de las herramientas
- SQLite (demo) y Supabase / Postgres con Row Level Security (producción)
- RAG con BM25 propio en memoria, sin base vectorial
- exceljs para los ficheros descargables
- Cualquier servidor compatible con la API de OpenAI para la IA local (llama.cpp, Ollama, LM Studio)
- HTML + JavaScript sin dependencias en la interfaz; Playwright para las capturas

## Puesta en marcha

Requisitos: Node.js 22.5 o superior (usa el módulo `node:sqlite`).

```bash
git clone https://github.com/pau-olive/faro-asistente-ia.git
cd faro-asistente-ia
npm install
npm run demo        # crea data/demo.db con datos inventados, genera el conocimiento del RAG y arranca
```

Abre http://127.0.0.1:8790 y elige con qué usuario entrar (dos de administración y tres gestores). Sin ninguna variable de entorno arranca en **modo demo**: motor de reglas en lugar del modelo y SQLite en lugar de Postgres.

Tests:

```bash
npm test            # crea su propia base temporal; no toca data/
```

### Con Claude

```bash
cp .env.example .env
# rellena ANTHROPIC_API_KEY (o CLAUDE_CODE_OAUTH_TOKEN)
npm start
```

Con credencial, el motor pasa solo a `claude` (se puede forzar con `FARO_MOTOR`). El filtro inteligente también usa entonces el modelo en lugar de las reglas.

### Con Supabase

1. Ejecuta [`docs/supabase.sql`](docs/supabase.sql) en el editor SQL del proyecto: tablas, políticas RLS y la función `faro_sql_consulta` (SECURITY INVOKER, solo SELECT, 500 filas).
2. `cp docs/schema.example.json data/schema.json` (o genéralo desde `information_schema`).
3. En `.env`: `FARO_DATOS=supabase`, `SUPABASE_URL` y `SUPABASE_ANON_KEY`. El rol de cada usuario va en `app_metadata.role` (`admin` o `gestor`) y el permiso de contabilidad en `app_metadata.ve_contabilidad`.

Las llamadas a la API llevan entonces en `userToken` el access token de Supabase del usuario.

### IA local (opcional)

`FARO_LOCAL_LLM=on` y `FARO_LOCAL_LLM_URL` apuntando a un servidor compatible con OpenAI. Si no responde, se usa Claude Haiku y, sin credencial, una plantilla.

## Uso

En el chat (modo demo, con los usuarios de ejemplo):

- «¿Cómo va la captación de clientes?» -> resumen de negocio con cifras reales de la base.
- «Viviendas en Valencia por menos de 150.000» -> tabla de activos.
- Con una ficha abierta: «¿Qué hago con este activo?» -> recomendación y tareas para confirmar.
- Como gestor: «¿De quién es este activo?» -> se niega y explica por qué; «Resumen de la contabilidad» -> denegado.
- «¿Qué es un NPL?» -> respuesta desde la documentación interna, citando el fichero.
- «Pásame en Excel los locales de Barcelona» -> enlace de descarga a un .xlsx real.

Por API:

```bash
# usuarios de la demo y sus tokens
curl -s http://127.0.0.1:8790/api/demo/usuarios

# filtro inteligente
curl -s -X POST http://127.0.0.1:8790/api/filtro \
  -d '{"userToken":"demo:u-gestor-jorge","texto":"viviendas libres de menos de 150000 euros"}'
# -> {"ids":[...],"explicacion":"Activos tipo Vivienda, precio hasta 150.000 €, libres.","sql":"SELECT a.id FROM activos a WHERE ...","rag":{...}}

# chat (SSE)
curl -sN -X POST http://127.0.0.1:8790/api/chat \
  -d '{"userToken":"demo:u-gestor-jorge","message":"pisos disponibles en Valencia"}'
```

## Estructura del repositorio

```
server.mjs                 servidor HTTP y API
lib/
  agent.mjs                turno del asistente: contexto, permisos, motor
  permisos.mjs             herramientas y tablas según el rol
  ocultar.mjs              tapado de datos de terceros
  conversaciones.mjs       conversaciones en disco y cola por conversación
  filtro.mjs, rag.mjs      filtro de lenguaje natural a SQL con RAG BM25
  ia-local.mjs             textos cortos con modelo local y respaldo
  context.mjs              documentos de contexto por usuario
  motor/                   claude.mjs (Agent SDK) y demo.mjs (reglas)
  herramientas/            faro-db, faro-negocio, faro-docs, faro-correo, faro-ficheros
  datos/                   sqlite.mjs (demo) y supabase.mjs
conocimiento/              reglas y ejemplos del filtro, documentación interna de ejemplo
public/                    interfaz web de demostración
scripts/                   seed-demo.mjs, gen-conocimiento.mjs, capturas.py
docs/                      supabase.sql, schema.example.json, portada y capturas
test/                      pruebas con node:test
```

## Decisiones técnicas

- **Los permisos no se le piden al modelo, se le quitan.** El rol llega verificado por el origen de datos, nunca del cuerpo de la petición. Las herramientas peligrosas de Claude Code no se ofrecen (con `bypassPermissions`, `allowedTools` no basta: hay que no listarlas en `tools`) y cada consulta va con la identidad del usuario, así que el asistente no puede enseñar nada que esa persona no vería entrando a la aplicación.
- **Ocultar en origen, no en la salida.** Limpiar el texto que llega al navegador no basta: si el nombre del propietario entra en el contexto, el modelo lo puede parafrasear de formas que ningún filtro reconoce. Por eso se tapa en lo que devuelven las herramientas, en los documentos y en los adjuntos, con patrones que ignoran tildes y mayúsculas.
- **El filtro devuelve la SELECT, no los ids.** El agente explora con SQL de solo lectura y al final entrega la consulta, que se ejecuta en el servidor con los permisos del usuario. Así los ids no pueden ser inventados y la consulta que funciona se guarda como ejemplo para el RAG.
- **RAG con BM25 y sin base vectorial.** Para unas decenas de documentos y ejemplos, un índice BM25 en memoria que se recarga al cambiar el fichero es más rápido, más barato y se explica solo. Las fichas de tablas se generan de la propia base con los valores reales de cada columna.
- **Un modo demo que ejercita el código de verdad.** El motor demo no es un mock de la API: llama a las mismas herramientas que Claude, así que en la demo se ven funcionando los permisos, la RLS emulada (un CTE con el nombre de la tabla la «tapa» en cualquier consulta), la ocultación, el RAG y la exportación a Excel.

## Estado y siguientes pasos

Funcional. La versión original estuvo en producción integrada en el CRM de la empresa; esta versión pública es una reescritura anonimizada con origen de datos intercambiable y modo demo.

- El esquema de Supabase (`docs/supabase.sql`) y la función `faro_sql_consulta` se han probado en un Postgres 16 local con un esquema `auth` simulado, no contra un proyecto de Supabase real.
- El envío real de correos y la creación de tareas dependen de la aplicación anfitriona: aquí `/api/confirmar` los registra en `data/confirmaciones.jsonl`.
- El motor demo reconoce una docena de tipos de pregunta; para lenguaje libre de verdad hace falta el motor Claude.
- Pendiente: tests del motor Claude con un modelo simulado y una interfaz en inglés (el prompt ya admite `locale: 'en'`).

## Licencia

MIT. Ver [LICENSE](LICENSE).

## Autor

Pau Olivé - https://pau-olive.github.io - https://github.com/pau-olive
