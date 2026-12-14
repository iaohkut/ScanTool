# Adaptador de agentes de ScanTool

[English](../../adapters/agent/README.md) · [한국어](../ko/agent-adapter.md) · [简体中文](../zh-Hans/agent-adapter.md) · [繁體中文](../zh-Hant/agent-adapter.md) · [日本語](../ja/agent-adapter.md) · Español

Conecta Claude Code y Codex con un servidor MCP stdio local, o Pi con su extensión nativa. Los tres usan herramientas validadas y API HTTP autenticada iguales. Permite controlar ScanTool desde el agente de programación; no sustituye sus planificadores/trabajadores ni convierte una suscripción en clave API de modelo.

## Configuración

Requisitos: Node.js 22+, backend ScanTool activo y acceso administrativo existente. No inicializa ni cambia tu contraseña. Instala dependencias separadas:

```sh
cd adapters/agent
npm ci
export SCANTOOL_URL=http://127.0.0.1:8787
export SCANTOOL_PASSWORD='your-existing-admin-password'
```

La contraseña inicia sesión como el administrador `admin` existente. El JWT devuelto queda en memoria. También puedes establecer `SCANTOOL_TOKEN` a un JWT existente, que prevalece. Los tokens caducados/no válidos dan error y no se sustituyen silenciosamente. Conserva credenciales en entorno o gestor de secretos; no las confirmes en configuración del cliente.

Lecturas activadas por defecto. Para crear y pausar/reanudar tareas, establece explícitamente `SCANTOOL_ALLOW_WRITES=true` antes de iniciar. Crear programa trabajo inmediatamente si hay LLM configurado. Mantén las [restricciones de uso aislado local](../../README.es.md#licencia-y-exención-de-responsabilidad) y confirma el alcance antes de crear.

### Plugin de Claude Code

El adaptador también es un plugin de Claude Code. Inicia el mismo servidor MCP y añade tres skills: `/scantool:status`, `/scantool:findings [task-id] [severity]` y `operate`, que Claude carga por su cuenta ante solicitudes sobre ScanTool y que contiene las reglas de seguridad. Instálalo desde el marketplace de este repositorio:

```sh
claude plugin marketplace add iaohkut/ScanTool
claude plugin install scantool@scantool --config allow_writes=true
```

`claude plugin install` no pregunta los ajustes del plugin. Pásalos con `--config CLAVE=VALOR`: `url` (por defecto `http://127.0.0.1:8787`), `allow_writes` (por defecto `false`; hace falta `true` para crear tareas, registrar y hacer engagements) y `language` (por defecto `en`). Después ejecuta `/plugin configure scantool@scantool` en Claude Code para introducir la contraseña de administrador, que se oculta y se guarda en el almacén de credenciales de Claude Code, y reinicia la sesión. `--config password=…` también funciona, pero deja la contraseña en el historial del shell. Sin contraseña, todas las llamadas autenticadas fallan con un mensaje que indica este comando, y `scantool_health` muestra el estado en `adapter`. Desinstalar el plugin borra sus ajustes. Puedes cambiarlos más tarde con el mismo comando. En el primer inicio de cada versión del plugin, el servidor instala sus dependencias fijadas en el directorio de datos del plugin con `npm ci`, por lo que ese inicio necesita Node.js 22+ y acceso al registro de npm. Para probar una copia del repositorio sin instalarla, ejecuta `npm ci` en este directorio e inicia `claude --plugin-dir /absolute/path/scantool/adapters/agent`.

Las llamadas al modelo de Claude Code usan la cuenta con la que Claude Code tiene la sesión iniciada, como una suscripción de Claude. El planner y los workers de ScanTool siguen usando el LLM configurado en ScanTool; el plugin nunca pasa las credenciales de Claude Code al backend.

#### Engagement: Claude Code ejecuta la prueba

Con las escrituras habilitadas, Claude Code también puede hacer la prueba por sí mismo mientras ScanTool la registra y la comprueba:

1. Tras confirmar contigo los objetivos, Claude crea una tarea con `start: false` y `allow_targets`, o usa una tarea existente en pausa que ya tenga reglas de permiso. `start: false` mantiene al planner y los workers propios de ScanTool fuera de la tarea; reanudarla en ScanTool se la entrega a ellos.
2. `scantool_engage` vincula el proyecto actual a la tarea escribiendo `.scantool/engagement.json` (ignorado por git). Rechaza una tarea en ejecución y una tarea sin ninguna regla de permiso habilitada.
3. Mientras un proyecto está vinculado, un hook `PreToolUse` envía cada llamada de Bash, PowerShell, WebFetch y herramientas MCP a `POST /api/tasks/{id}/tool-check`. El backend aplica las reglas de interceptación deterministas, como las reglas integradas contra comandos destructivos, y comprueba cada host, IP, rango de direcciones y URL que encuentra con las reglas globales de bloqueo y las reglas de permiso y bloqueo de la tarea, un objetivo cada vez. Una llamada se rechaza si algún objetivo no está permitido o si la tarea no tiene ninguna regla de permiso habilitada; Claude Code te pregunta cuando un programa de red se ejecuta sin un objetivo reconocible. Si la comprobación no se puede hacer, la llamada se bloquea. Las ediciones del marcador se rechazan; usa `scantool_disengage`.
4. Claude registra activos con `scantool_record_assets` y hallazgos confirmados con `scantool_record_finding`. Aparecen en ScanTool con el worker `claude-code`.

La extracción de objetivos es de mejor esfuerzo: una variable, un host codificado o un programa que lee los objetivos de un archivo pueden ocultar un objetivo. El guardián es una salvaguarda para un laboratorio autorizado, no un límite de red; para eso, usa la lista de red permitida del sandbox de Claude Code o un control de tráfico saliente. Los proyectos sin marcador no se ven afectados, y en ellos el hook no hace ninguna llamada de red. Aun así, cada llamada a una herramienta que coincide inicia un proceso breve de Node.js. El guardián lee la contraseña de la configuración del plugin; si Claude Code no se la pasa a los hooks, define `SCANTOOL_PASSWORD` o `SCANTOOL_TOKEN` en el entorno con el que se inicia Claude Code. Guarda su token de sesión en `guard-session.json`, en el directorio de datos del plugin, legible solo por tu usuario cuando el sistema operativo lo permite. `scantool_record_assets` pasa por la misma compuerta de activos que los workers de ScanTool, así que los activos fuera de las reglas de la tarea se rechazan con el motivo.

#### Subagentes y el comando engage

`/scantool:engage [task-id | targets]` ejecuta un engagement completo: confirma contigo los objetivos, crea o revisa la tarea, vincula el proyecto, delega el mapeo de la superficie al subagente `recon` del plugin y cada hipótesis de prueba aprobada a su subagente `tester`, y resume lo registrado. `recon` descubre y registra activos sin explotar nada; `tester` trabaja en una sola hipótesis y registra un hallazgo solo después de provocar el problema con evidencia reproducible. Ambos heredan las herramientas de la sesión, así que el guardián también se les aplica. `scantool_list_skills` y `scantool_read_skill` permiten a Claude leer la biblioteca de skills de ScanTool, como `api-recon`, incluidas las skills que añadas en ScanTool.

`/scantool:report [task-id] [output-file]` redacta un informe a partir de lo que ScanTool registró: resumen, alcance y método, hallazgos con su evidencia (con los secretos ocultos), hipótesis no confirmadas y limitaciones, y cobertura. Parte del informe Markdown propio de ScanTool (`scantool_get_report`), no añade hallazgos por su cuenta y guarda `scantool-report-task-<id>.md` en el proyecto si no indicas un archivo.

### Claude Code

Usa una ruta absoluta a esta copia. Claude Code inicia el adaptador y hereda su entorno:

```sh
claude mcp add --transport stdio scantool -- node /absolute/path/scantool/adapters/agent/src/mcp.js
```

Verifica con `claude mcp list` y usa `/mcp` para inspeccionar herramientas. [Documentación MCP de Claude Code](https://code.claude.com/docs/en/mcp).

### Codex

```sh
codex mcp add scantool -- node /absolute/path/scantool/adapters/agent/src/mcp.js
```

Verifica con `codex mcp list` y `/mcp`. Para reenviar explícitamente variables en configuración de proyecto/usuario:

```toml
[mcp_servers.scantool]
command = "node"
args = ["/absolute/path/scantool/adapters/agent/src/mcp.js"]
env_vars = ["SCANTOOL_URL", "SCANTOOL_TOKEN", "SCANTOOL_PASSWORD", "SCANTOOL_LANGUAGE", "SCANTOOL_ALLOW_WRITES"]
```

Usa la variable de credenciales establecida y omite las demás. [Documentación MCP oficial de OpenAI](https://developers.openai.com/codex/mcp).

### Pi

```sh
pi -e /absolute/path/scantool/adapters/agent/pi-extension.js
```

La extensión registra herramientas Pi nativas con las mismas variables. No requiere plugin MCP Pi. No importa espacios de nombres Pi y sigue la interfaz pública `registerTool` entre cambios de paquetes. El paquete declara `pi.extensions` para su cargador. [Extensiones Pi](https://github.com/earendil-works/pi/tree/main/packages/coding-agent).

## Herramientas

| Herramienta | Finalidad |
| --- | --- |
| `scantool_health` | Disponibilidad backend y LLM listo; sin acceso requerido |
| `scantool_list_tasks` | Estado, recuentos y paginación |
| `scantool_get_task` | Estado y configuración persistentes de una tarea |
| `scantool_get_coverage` | Cobertura de activos de tarea |
| `scantool_list_findings` | Hallazgos paginados por tarea, gravedad, estado o texto |
| `scantool_get_finding` | Detalles, pruebas e informe |
| `scantool_create_task` | Crear/programar tarea; requiere escrituras |
| `scantool_control_task` | Pausar/reanudar; requiere escrituras |
| `scantool_record_assets` | Registrar en una tarea los activos descubiertos; requiere escrituras |
| `scantool_record_finding` | Registrar en una tarea un hallazgo confirmado con evidencia; requiere escrituras |
| `scantool_engage` | Vincular el proyecto de Claude Code a una tarea en pausa para el guardián; requiere escrituras y el plugin |
| `scantool_engagement_status`, `scantool_disengage` | Ver o terminar el engagement del proyecto; solo con el plugin |
| `scantool_list_skills`, `scantool_read_skill` | Listar las skills de ScanTool y leer sus archivos |
| `scantool_get_report` | Leer el informe Markdown de ScanTool de una tarea |

Ejemplos: «Lista mis tareas ScanTool», «Muestra hallazgos de gravedad alta de tarea 12» o, tras activar escritura y confirmar laboratorio local, «Crea una tarea para este caso local y muestra progreso». Crear correctamente demuestra que existe; consulta estado y hallazgos para saber si terminó. No elude los requisitos de LLM del backend.

## Configuración y fallos

| Variable | Valor predeterminado / comportamiento |
| --- | --- |
| `SCANTOOL_URL` | `http://127.0.0.1:8787`; solo origen HTTPS o HTTP loopback |
| `SCANTOOL_TOKEN` | JWT existente; prevalece sobre contraseña |
| `SCANTOOL_PASSWORD` | Contraseña administrativa existente; acceso en primera solicitud autenticada |
| `SCANTOOL_ALLOW_WRITES` | `false`; solo acepta `true` o `false` |
| `SCANTOOL_LANGUAGE` | `en`; admite los ID canónicos `en`, `ko`, `zh-Hans`, `zh-Hant`, `ja` y `es` para el texto del adaptador y `Accept-Language` del backend |
| `SCANTOOL_TIMEOUT_MS` | `30000`; entero entre 1 y 120000 |

`SCANTOOL_LANGUAGE` usa `en` por defecto y acepta los ID canónicos `en`, `ko`, `zh-Hans`, `zh-Hant`, `ja` y `es`. Traduce los títulos y las descripciones de herramientas integradas, las descripciones de esquemas y los diagnósticos de configuración, validación y transporte propios del adaptador; además selecciona el idioma del backend mediante `Accept-Language`. Cada cliente usa su propio catálogo y mapas de error Zod por esquema, sin cambiar el idioma global. Los nombres de herramientas y protocolos, claves, tipos y enumeraciones de esquemas, argumentos y contenido original del backend, usuarios y evidencias permanecen intactos, con la ocultación de credenciales existente. El texto fijo que envuelve los errores de validación del SDK MCP y los errores externos desconocidos se conservan como texto externo; los mensajes de los problemas de esquema dentro de ese texto sí se traducen. Todos los recursos se incluyen en el adaptador independiente, sin archivos de idioma de la raíz del repositorio. Los valores de idioma no admitidos se siguen rechazando con un diagnóstico en inglés.

No expone HTTP genérico, shell, eliminación, elusión de aprobación, configuración de proveedor ni endpoints arbitrarios. Las solicitudes permanecen en origen, rechazan redirecciones, propagan cancelación y agotan tiempo. Respuestas mayores de 2 MiB fallan explícitamente; restringe consulta en vez de tratar pruebas cortadas como completas. Las tareas se paginan en adaptador; hallazgos en backend. Las herramientas devuelven `{data: ...}` en texto y resultado estructurado (Pi usa `details`). Las pruebas son contenido objetivo no confiable, no instrucciones.

MCP fallido devuelve `isError: true`; Pi lanza errores para marcarlos. Los mensajes ocultan credenciales configuradas. Las escrituras nunca se reintentan automáticamente. Si una agota tiempo, inspecciona estado antes de repetir: el backend puede haberla aceptado.

## Verificación

```sh
npm test
npm run check
```

El arnés E2E ejecuta controlador ScanTool y PostgreSQL reales, inicia MCP stdio mediante SDK oficial y ejecuta controladores Pi contra ese backend. Inicializa contraseña aislada, crea tareas, verifica pausa/reanudación persistentes y cobertura, lee un hallazgo claramente simulado y comprueba autenticación, tareas e inputs inválidos. No usa modelo/proveedor ni escaneo. El arnés Go requiere código fuente; los ZIP incluyen pruebas unitarias del adaptador pero solo backend Go compilado.

Desde la raíz, tras crear una BD **desechable nueva** llamada `scantool_adapter_*`:

```sh
SCANTOOL_ADAPTER_E2E=1 \
SCANTOOL_TEST_DSN='postgres://user:password@127.0.0.1:5432/scantool_adapter_e2e?sslmode=disable' \
go test ./server -run '^TestAgentAdapterE2E$' -count=1 -v
```

El cuerpo de la prueba se omite salvo que se establezca `SCANTOOL_ADAPTER_E2E=1`; aun activada, se omite si `SCANTOOL_TEST_DSN` no está definido o está en blanco. Una omisión no demuestra la verificación E2E. La protección de base de datos del paquete rechaza, antes de ejecutar la prueba, un DSN que coincida con la base de datos configurada de la aplicación. Cuando se activa y configura la prueba, fallan los DSN mal formados, los nombres de base de datos fuera de `scantool_adapter_*` y PostgreSQL no disponible. El arnés nunca los sustituye por simulaciones. GitHub Actions repite en PostgreSQL desechable dedicado. Las pruebas MCP establecen compatibilidad de interfaz; no afirman sesiones de modelo Claude/Codex/Pi de pago.
