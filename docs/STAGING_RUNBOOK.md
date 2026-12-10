# PorteroQR staging runbook

Estado: preparación local. Este documento no representa autorización para crear servicios, hacer push o desplegar. Todos los valores de ejemplo son nombres o placeholders, nunca secretos.

## Atlas staging confirmado

- Proyecto Atlas: `PorteroQR-Staging`.
- Cluster: `porteroqr-staging`, Free, AWS N. Virginia (`us-east-1`).
- Usuario de base: `porteroqr_staging_user`, con `readWrite` exclusivamente sobre `porteroqr_staging`.
- Network Access: por ahora sólo está permitida la IP pública actual del usuario. La URI está guardada en privado y no se copia a Git, documentación ni chat.
- Antes de que Render pueda conectar, agregar sus CIDRs de salida de Ohio a Atlas. Mantener la IP actual durante la preparación local/seed si se necesita acceso desde esa computadora; quitarla luego si ya no hace falta. Nunca usar `0.0.0.0/0`.
- Atlas Free ejecuta actualmente MongoDB 8.0 y tiene límites de sandbox (0,5 GB, límites de throughput y pausa tras 30 días sin conexiones). La aplicación se probó localmente con MongoDB 7; la compatibilidad funcional con Atlas/MongoDB 8, incluidas transacciones usadas por eliminación de cuentas, sigue pendiente del smoke test staging.

## Objetivo y límites

- API Render `videoporteroqr-back-staging`, branch `staging`, una instancia Starter (Blueprint plan ID `0.5c-512mb`), sin autoscaling y con Auto-Deploy apagado al inicio.
- Node `24.14.1`, instalación reproducible `npm ci`, arranque `node index.js`, health check `/health`.
- MongoDB Atlas independiente y datos sintéticos. Nunca copiar ni importar datos de producción.
- Socket.IO V2 únicamente (`LEGACY_SOCKET_PROTOCOL_ENABLED=false`), HTTPS/WSS y CORS limitado a los orígenes de prueba.
- Web visitante y app móvil conectadas solamente a staging.

Producción usa Node `24.14.1` / npm `11.11.0`, según comprobación manual del runtime de Render. El backend fija Node mediante `.node-version` y `NODE_VERSION`; Render da precedencia a `NODE_VERSION`, así que los dos deben mantenerse iguales. Render cambió su default para servicios creados desde 2026-12-09 a Node `24.24.0`, por lo que no se debe depender del default. El entorno local reportado por esta máquina es Node `22.14.0` / npm `11.21.3`; ejecutar la validación de runtime con Node 24 y npm 11.11.0 antes de promover.

## Inventario de variables

### Backend Render staging

| Nombre | Finalidad | Obligatoria |
| --- | --- | --- |
| `NODE_VERSION` | Fijar Node del servicio en `24.14.1` | Sí |
| `NODE_ENV` | Ejecutar configuración de producción en staging | Sí (`production`) |
| `PORTEROQR_ENVIRONMENT` | Activa validaciones y bloqueos de staging | Sí (`staging`) |
| `PORT` | Puerto HTTP; lo asigna Render | Sí, provista por plataforma |
| `MONGO_URI` | Atlas staging, DB terminada en `_staging` | Sí |
| `JWT_SECRET` | Firma de tokens, secreto exclusivo | Sí |
| `OTP_SECRET` | Firma OTP, secreto independiente de JWT y producción | Sí |
| `LEGACY_SOCKET_PROTOCOL_ENABLED` | Deshabilita el protocolo V1 | Sí (`false`) |
| `APP_PUBLIC_URL` | Origen HTTPS de la API staging usado en enlaces | Sí |
| `ANON_WEB_APP_URL` | Origen HTTPS de la web visitante staging | Sí |
| `ALLOWED_ORIGINS` | Lista separada por comas de orígenes HTTPS permitidos en Express y Socket.IO; incluir la web visitante staging | Sí |
| `NODEMAILER_USER`, `NODEMAILER_PASSWORD` | Cuenta SMTP de pruebas separada | Sí; no usar credenciales productivas |
| `NODEMAILER_BYPASS_ENABLED` | Evita omitir OTP por configuración | Sí (`false`) |
| `STAGING_EMAIL_ALLOWLIST` | Direcciones de QA autorizadas para recibir mensajes | Sí; lista explícita |
| `STAGING_PUSH_ENABLED` | Habilita push controlado; mantener apagado inicialmente | Sí (`false`) |
| `STAGING_PUSH_TOKEN_ALLOWLIST` | Tokens Expo de dispositivos de prueba permitidos | Sólo al habilitar push |
| `EXPO_PUSH_API` | URL del servicio Expo Push; por defecto usa endpoint público de Expo | Opcional |
| `CHAT_SESSION_TIMEOUT_MS` | Timeout de sesión de chat | Opcional; default del código |
| `LOG_TIME_ZONE` | Zona horaria de logs | Opcional |
| `ADMIN_BOOTSTRAP_ENABLED` | Habilita una única creación inicial de admin, protegida por transacción y marcador persistente | Opcional; default `false` |
| `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Datos de bootstrap inicial cuando `ADMIN_BOOTSTRAP_ENABLED=true` | Sólo entonces; cuenta ficticia y contraseña exclusiva |

`MONGODB_TEST_URI` es sólo para pruebas locales de integración y no va en Render. `STAGING_SEED_PASSWORD` es sólo para la ejecución local del seed y no se agrega a Render. El archivo `.env.staging.example` contiene espacios vacíos deliberados; mantener los valores reales en el gestor seguro correspondiente. Nunca copiar `.env` de producción.

### Web visitante staging (Render Static Site)

| Nombre | Finalidad | Obligatoria |
| --- | --- | --- |
| `VITE_DEPLOYMENT_ENV` | Marcador de configuración staging validado por la app | Sí (`staging`) |
| `VITE_BACKEND_URL` | API staging HTTPS | Sí |
| `VITE_SOCKET_URL` | Socket.IO staging por HTTPS/WSS; mismo host de API si no hay origen dedicado | Sí |
| `VITE_LOG_ENABLED` | Mantener logs de aplicación desactivados | Sí (`false`) |

Las variables `VITE_*` quedan incorporadas al bundle público; nunca poner secretos, tokens ni credenciales ahí.

### EAS Preview / TestFlight

Configurar el entorno EAS remoto `preview` sólo cuando se autorice esa tarea. Nombres esperados: `EXPO_PUBLIC_DEPLOYMENT_ENV=staging`, `EXPO_PUBLIC_BACKEND_URL` (HTTPS staging), `EXPO_PUBLIC_SOCKET_URL` (HTTPS/WSS staging), `EXPO_PUBLIC_LOG_ENABLED=false`. No duplicar secretos del backend en EAS. El perfil `testflight` usa el entorno EAS `preview`; `production` mantiene su ambiente separado e intacto.

## Guardas y datos sintéticos

- Al iniciar con `PORTEROQR_ENVIRONMENT=staging`, el backend exige `NODE_ENV=production`, V1 deshabilitado, host Atlas con etiqueta `staging`, DB `_staging`, URLs HTTPS con hostname staging, CORS explícito, secretos JWT/OTP independientes de al menos 32 caracteres, credenciales SMTP dedicadas, bypass de mail apagado y allowlist no vacía.
- El envío de email falla cerrado si un destinatario no está en `STAGING_EMAIL_ALLOWLIST`. Las notificaciones push no se envían por defecto; si QA autoriza probarlas, se filtran por tokens exactos en `STAGING_PUSH_TOKEN_ALLOWLIST`.
- `npm run seed:staging` rechaza el entorno salvo marcador staging, host staging y DB `_staging`; se conecta sólo después de validar y vuelve a comprobar el nombre de base conectada. Crea/reutiliza fixtures ficticios para roles `host`, `admin`, `plate_manager`, `technician`, un QR, un reclamo, una conversación V2 y un mensaje.
- La contraseña del seed (`STAGING_SEED_PASSWORD`, mínimo 20 caracteres) es sólo local, compartida por las cuentas fixture y debe cambiarse/descartarse luego de pruebas. No ejecutar contra una DB remota hasta que se apruebe la creación de staging y se confirme visualmente el hostname y base de datos.
- La suite unitaria verifica que el seed rechace producción y sólo acepte un destino staging. No se ejecutó su escritura contra Atlas ni contra otra base; la primera ejecución de escritura queda para el staging aislado, después de autorización. No ejecutarlo contra producción bajo ninguna circunstancia.

## Terminar el acceso de Atlas para Render (paso futuro autorizado)

1. No crear otro proyecto ni cluster: el proyecto, cluster y usuario detallados arriba ya existen.
2. Crear primero el servicio Render staging con Auto-Deploy Off y variables en Dashboard; antes del primer deploy, abrir el detalle del servicio y leer **Connect → Outbound** para copiar los CIDRs regionales de Ohio. Este paso es de sólo lectura.
3. En Atlas Network Access agregar esos CIDRs exactos y mantener temporalmente la IP pública actual ya autorizada. Render usa rangos compartidos regionales que pueden cambiar; si rotan, revisar otra vez la pestaña Outbound. No añadir `0.0.0.0/0`.
4. Verificar en Atlas el usuario `porteroqr_staging_user`: rol `readWrite` sólo para `porteroqr_staging`. No elevarlo ni reutilizarlo en otras bases.
5. Configurar la URI guardada de forma privada únicamente como el secreto `MONGO_URI` del servicio Render, con base `porteroqr_staging`. No imprimirla, ponerla en Git o usarla en EAS. La operación de copiar el valor se realiza manualmente en Render.
6. Después de autorización para el primer deploy, comprobar `/health`, una operación transaccional sintética, los índices requeridos por la aplicación y flujos de QR/conversación. No importar backups, dumps ni exports de producción.

## Crear API staging en Render (paso futuro autorizado)

1. Usar la branch local `staging` preparada en los tres repos; publicar a GitHub sólo después de revisar y autorizar un push específico. No tocar `main`: Production despliega al recibir commits ahí.
2. En Render Dashboard crear un **New → Web Service** independiente `videoporteroqr-back-staging`, seleccionar el repo del backend y branch `staging`; Ohio, Starter (0.5 CPU/512 MB; Blueprint ID `0.5c-512mb`), una instancia, autoscaling apagado, Auto-Deploy desactivado. Build Command `npm ci`; Start Command `node index.js`; Node `24.14.1`; Health Check Path `/health`.
3. Añadir variables no sensibles de plantilla y secretos por separado en Render Dashboard (inventario anterior). Aún no disparar el primer deploy; obtener los rangos desde el servicio recién creado → **Connect → Outbound** y agregarlos a Atlas Network Access.
4. Sólo después de confirmar URI/DB staging, secretos nuevos, CORS exacto, V1 false, SMTP separado y allowlists, autorizar el primer deploy manual. No poner secretos en Blueprint YAML. El template local usa `sync: false` para no incluirlos.
5. Confirmar que `/health` devuelve únicamente `{ "status": "ok" }` y 200 con Mongo preparado, y 503 `{ "status": "unavailable" }` si Mongo no está listo; no muestra host, URI ni error interno. Un health check de Render no valida rutas de negocio.
6. Revisar Socket.IO: aceptar handshake con `protocolVersion: 2` y rechazar V1. Mantener una sola instancia porque presencia y salas son locales al proceso.

Render Starter para el servicio de API cuesta actualmente USD 7/mes (0.5 CPU, 512 MB), igual que la instancia Starter de producción. La Static Site visitante no tiene costo de instancia. Atlas Free cuesta USD 0 con límites de sandbox; confirmar disponibilidad regional y límites desde el panel antes de depender de él.

## Web visitante y aplicación móvil

- Crear Static Site separado `videoporteroqr-web-staging`, branch `staging`, build `npm ci && npm run build:staging`, publish `dist`, Auto-Deploy apagado inicialmente. Completar `VITE_BACKEND_URL` y `VITE_SOCKET_URL` únicamente con URLs staging HTTPS. Revisar rutas SPA/rewrites en Render si el deep link del QR necesita fallback a `index.html`.
- Validar: QR sintético → sesión visitante V2 → OTP por allowlist → conversación y mensajes → desconexión/reconexión → eliminación de cuenta externa en staging → CORS sólo para orígenes aprobados. Eliminar datos sintéticos tras validar.
- `preview`: distribución interna EAS para instalación QA; `testflight`: distribución `store` usando EAS environment `preview`; `production`: ambiente productivo existente. El perfil TestFlight no debe heredar URLs ni secretos Production.
- Mantener Expo SDK 54, imagen `sdk-54`, bundle id `com.albieroseguridad.porteroqr`, Project ID existente, credenciales/APNs existentes, `doorbell.wav`, `appVersionSource: remote` y `autoIncrement`. No modificar el contador ahora. Antes de build, consultar otra vez el remoto; el último valor confirmado era 3, pero no asumir que sigue igual. Usar `eas build -p ios --profile testflight` sólo tras aprobación expresa, no durante preparación.

## Email y push controlados

- Email: SMTP/dominio/cuenta de pruebas con inboxes propios expresamente autorizados. Agregar únicamente esas direcciones a `STAGING_EMAIL_ALLOWLIST`; la regla de backend deniega el resto. Revisar remitente, límites, logs redactados y que no exista un proveedor con alias que reenvíe a personal real.
- Push: mantener desactivado hasta tener build instalada en dispositivos de QA autorizados. Registrar sólo los Expo push tokens de esos dispositivos. En una etapa aprobada, habilitar `STAGING_PUSH_ENABLED=true` y allowlist exacta; confirmar proyecto Expo y que el token proviene del build staging. No usar tokens de clientes ni cuentas reales. Volver a `false` al finalizar la prueba.

## Validación local previa a crear servicios

Desde backend en PowerShell:

```powershell
node --version
npm --version
$env:MONGODB_TEST_URI='mongodb://127.0.0.1:27019/porteroqr_it_test?directConnection=true'
npx --yes --package=node@24.14.1 --package=npm@11.11.0 -c 'node --version && npm --version && npm ci'
npx --yes --package=node@24.14.1 --package=npm@11.11.0 -c 'npm ls --all'
npx --yes --package=node@24.14.1 --package=npm@11.11.0 -c 'node --test test/security.test.js test/staging-safety.test.js'
npx --yes --package=node@24.14.1 --package=npm@11.11.0 -c 'node --test test/integration.test.js'
npx --yes --package=node@24.14.1 --package=npm@11.11.0 -c 'node --check index.js'
git diff --check
```

El comando de integración debe apuntar sólo al contenedor local autorizado `porteroqr-mongo-test` y DB `porteroqr_it_test`; no reemplazar URI por Atlas o Render.

Web visitante: `npm ls --all`, `npx tsc --noEmit`; con URLs staging ficticias HTTPS y únicamente cuando se autorice la validación del artefacto web, `npm run build:staging`. La preparación no despliega la web.

Móvil: comprobar `eas.json` parseable, `npx expo install --check`, Expo Doctor, configuración resuelta para `preview` y `testflight` con URLs staging dummy HTTPS; probar que una URL de producción en dichos perfiles falla. Una exportación Metro local no es build EAS. No compilar aquí.

## Resultados ejecutados (2026-12-10)

- FNM `1.39.0` identifica Node `24.14.1`. `fnm env --use-on-cd` no pudo crear su symlink de multishell en el perfil sandbox de esta sesión; seleccioné la instalación de FNM directamente para los procesos y comprobé Node `24.14.1` / npm `11.11.0` antes de las validaciones.
- Backend `npm ci` pasó (234 paquetes instalados). npm mostró su resumen automático de 3 vulnerabilidades altas; no ejecuté `npm audit fix` ni hice cambios de dependencias en esta fase.
- Las pruebas unitarias/seguridad pasaron 23/23 y la integración real pasó 7/7 contra sólo `127.0.0.1:27019/porteroqr_it_test` en `porteroqr-mongo-test`. Se ejecutaron con CWD `C:\Windows\Temp`, sin `.env`, variables de DB/JWT de prueba y Dotenv reportó cero claves cargadas; por eso las credenciales del `.env` productivo restaurado no llegaron a esas pruebas.
- Web visitante: `npm run build:staging` pasó con Node 24 y endpoints HTTPS ficticios bajo `.invalid`; no se usó ninguna URL real.
- Móvil: `EXPO_NO_DOTENV=1`, perfil `testflight` para iOS y `preview` para Android, con endpoints ficticios staging. Metro exportó iOS (1.308 módulos) y Android (1.306 módulos) correctamente. Son exports JavaScript locales; no son builds nativos/EAS.
- La carga del URI para la prueba Atlas fue explícita mediante Node `--env-file=.env.staging`, en un proceso sin variables heredadas sensibles y sin importar `config/env.js` (que llama `dotenv.config()` y carga `.env` por defecto). El template privado `.env.staging` sólo declara `MONGO_URI`; su valor no se mostró.
- La conexión Atlas no llegó a completar handshake: el cliente devolvió `ECONNREFUSED` antes de leer `buildInfo`/`hello` o abrir la transacción. No se ejecutó ninguna escritura ni borrado; por lo tanto, versión, replica set y transacciones Atlas siguen **sin verificar**. No modificar la allowlist ni continuar con el despliegue hasta resolver conectividad y repetir únicamente esta prueba de lectura.
- No se iniciaron seeds, builds EAS, servicios Render, commits ni pushes. Las ramas locales siguen en `staging` y `main` permanece en su commit base.

## Orden de despliegue luego de una aprobación separada

1. Confirmar branch `staging` revisado, versiones Node/npm, smoke tests y salvaguardas aprobadas.
2. Crear Atlas aislado, usuario de privilegios mínimos y allowlist restringida.
3. Crear Render API staging con Auto-Deploy off y variables independientes; primera deploy manual sólo tras autorización. Confirmar /health, V2, CORS y sin envíos externos.
4. Sembrar fixtures sintéticos tras confirmar el destino y validar login/roles/QR.
5. Crear web visitante staging y verificar QR, sesión, OTP, conversación y reconexión.
6. Completar EAS Preview variables de staging. Instalar profile `preview` internamente y probar App ↔ visitante ↔ backend.
7. Probar email sólo a allowlist y push sólo a tokens de dispositivos autorizados.
8. Resolver hallazgos de staging, borrar o resetear fixtures, confirmar versión/build number remoto iOS y después solicitar aprobación independiente para build TestFlight.

## Costos y decisiones pendientes

- Render staging API: USD 7/mes estimado, Starter; workspace Pro ya existente no se vuelve a sumar aquí. Static Site: USD 0 de instancia; considerar costo de dominio externo si se desea uno, aunque `onrender.com` incluye HTTPS administrado.
- Atlas Free: USD 0; capacidad de sandbox, 0.5 GB y puede pausar luego de 30 días inactivo. Si hace falta un tier dedicado, obtener autorización de costo antes de crear.
- EAS/Apple: usar cuentas existentes; no se estima consumo de build porque no se iniciará ni se conoce el saldo/plan actual. No hay compras autorizadas.
- Pendiente: URLs reales staging, usuario e inbox SMTP, test device/token, CIDRs salientes Render de la nueva instancia, secretos nuevos y confirmación de región Atlas/Free.

## Gate

**NO-GO para creación remota, despliegue y build en esta etapa.** La configuración local está preparada; se necesita aprobación explícita posterior para crear recursos, establecer secretos, ejecutar seed remoto y desplegar. La prueba EAS TestFlight requiere además confirmar el contador remoto inmediatamente antes del build y autorización de build separada.

La compilación web y los exports JS locales pasaron, pero el estado global sigue **NO-GO para commit/push a staging** hasta que Atlas acepte la conexión y se confirmen la versión MongoDB, réplica y operación transaccional de sólo lectura.

## Verificación de cierre solicitada (2026-12-10)

- El usuario confirmó manualmente `CONEXION STAGING OK` mediante `ping` con `MongoClient`, cargando `.env.staging`; confirmó el host `porteroqr-staging.0dfomoj.mongodb.net`, la base `porteroqr_staging`, el usuario dedicado y que `.env` de producción permanece intacto. No se guardaron valores de conexión en este documento.
- En esta sesión repetí el probe con `dns.setServers(['8.8.8.8','8.8.4.4'])` limitado al proceso Node y validación previa del host/base/usuario esperados. La conexión expiró con `ETIMEOUT` antes de completar handshake. No se alcanzaron a ejecutar `ping`, `buildInfo`, `hello`, una lectura transaccional ni operación alguna sobre documentos. La versión de MongoDB, el nombre del replica set y soporte transaccional quedan pendientes de una ejecución que logre conectar.
- La comprobación local directa de `validateStagingEnvironment` aceptó la configuración de staging (URI obtenida sólo de `.env.staging` más valores sintéticos para el resto de requisitos) y rechazó una URI de base `porteroqr_prod`. El arranque en modo staging exige `NODE_ENV=production`, `LEGACY_SOCKET_PROTOCOL_ENABLED=false`, URI y base de staging, secretos JWT/OTP independientes, HTTPS en URLs/orígenes, allowlist de email, SMTP propio y controles explícitos de push. No se cargó el `.env` de producción durante esta comprobación.
- `npm audit --omit=dev --json` no pudo alcanzar `registry.npmjs.org` (`getaddrinfo ENOTFOUND`). No se obtuvo un informe de advisories, por lo que esta ejecución no confirma si las tres vulnerabilidades altas conocidas siguen limitadas a desarrollo. No se actualizaron dependencias.
- Los tres repositorios continúan en sus ramas locales `staging`; cada `HEAD` coincide con el `main` local correspondiente y `git diff --check` pasó. El aviso LF/CRLF de un archivo móvil no produjo un error. No se crearon commits ni se ejecutaron pushes.

**Estado de preparación:** las validaciones locales previas siguen aprobadas, pero el probe técnico de Atlas y la consulta actual de npm audit no quedaron verificadas desde este entorno. No avanzar con tareas que dependan de la lectura transaccional de Atlas hasta que esa prueba termine correctamente. La conectividad manual confirmada por el usuario sí acredita que un `ping` básico funcionó desde su PowerShell, pero no sustituye la prueba de versión/topología/transacción solicitada aquí.

## Cierre de validaciones manuales aceptadas (2026-12-10)

**Evidencia ejecutada manualmente por el usuario en PowerShell (no ejecutada por Codex):**

- Atlas staging: conexión OK; MongoDB `8.0.40-patch-1d3ae863dea`; replica set `atlas-8s7z09-shard-0`; sesiones disponibles; lectura transaccional OK y transacción abortada. El probe usó exclusivamente `.env.staging`, validó usuario/host/base y aplicó Google DNS dentro del proceso Node. No hubo escrituras. Esto completa la verificación Atlas pendiente; no se incorpora `dns.setServers()` al backend.
- npm: `npm audit --omit=dev` reportó cero vulnerabilidades; `npm audit` reportó tres altas de desarrollo por la cadena `socket.io-client → engine.io-client → ws`, advisory `GHSA-37g9-w4hg-h9qr`. La solución automática ofrecida degrada Socket.IO Client a `4.2.0`; se descarta por incompatibilidad y no se ejecutó ningún `npm audit fix`. Queda registrada como deuda técnica de desarrollo; no se modifican dependencias.

**Comprobación de automatizaciones realizada por Codex:**

- En el dashboard de Render, dentro del proyecto revisado sólo se observó el servicio `videoporteroqr-back` en `Production`, conectado a `219WD/videoporteroqr-back`, rama `main`, con Auto-Deploy. No se observó un servicio Render de staging. Los `render.yaml` locales del backend y web especifican `branch: staging` y Auto-Deploy apagado para los futuros servicios.
- Los workflows del móvil se activan con `workflow_dispatch`; no hay un trigger de push que genere un build al subir `staging`.
- `git ls-remote --heads origin main staging` confirmó en los tres repositorios que `main` remoto coincide con el `main` local (backend `d90fe4e`, web `72e1a80`, móvil `4ad005f`) y que todavía no hay ramas remotas `staging`. No hay refs staging remotas existentes que puedan activar un despliegue. Los workflows del móvil son manuales. Los comandos de publicación se limitan a `git push -u origin staging`, sin force ni referencias a `main`.

**Gate actualizado:** validaciones Atlas y producción-dependency-audit aceptadas con la evidencia manual anterior. GO para commits y pushes exclusivamente a `staging`. Mantener Auto-Deploy de Production ligado a `main`; la creación de servicios staging sigue pendiente y no se ejecuta en esta etapa.
# Cierre de hardening local previo al release 1.0.3 (2026-12-10)

Esta sección resume el hardening validado en las ramas `staging` antes de crear los commits. En esa etapa no se hicieron merges, pushes, builds EAS, envíos a tiendas ni cambios remotos.

## Controles incorporados

- El bootstrap del administrador requiere habilitación explícita. Si encuentra un administrador global existente, lo conserva sin cambiar contraseña, nombre, rol ni verificaciones y deja un marcador persistente. No promueve una cuenta existente ni recrea una cuenta después de revocación/eliminación. La inicialización usa una transacción y un marcador único para evitar carreras. `ADMIN_PASSWORD` no se retiró de Render; mantenerla sin cambios hasta el despliegue aprobado y retirar su valor almacenado sólo después de confirmar el inicio de sesión existente y que el bootstrap quedó deshabilitado.
- Producción requiere sus marcadores de entorno, Atlas productivo exacto (`albieroseguridadportero.hloyyqq.mongodb.net` / `albiero`), V1 deshabilitado, JWT/OTP independientes, SMTP configurado, OTP bypass apagado y URLs/orígenes públicos HTTPS con los orígenes de app y visitante incluidos. Staging requiere el host/base Atlas de staging, orígenes HTTPS de staging, secretos propios y allowlist de correo. Los fallos se producen durante la carga de configuración, antes de conectar MongoDB o iniciar el seed.
- Nodemailer Gmail usa puerto 587, `secure: false` y STARTTLS obligatorio (`requireTLS: true`), con validación TLS predeterminada. No existe bypass de verificación de certificado.
- Móvil, web visitante y backoffice restringen sus builds de tienda/producción al origen productivo aprobado. Móvil conserva preview aislado, `sdk-54`, versión `1.0.3`, versionado remoto, `autoIncrement`, IDs y App Store Connect ID existentes.

## Validaciones observadas en esta sesión

- Backend: 40/40 pruebas unitarias/seguridad y 9/9 pruebas de integración contra exclusivamente `127.0.0.1:27019/porteroqr_it_test` en el contenedor autorizado `porteroqr-mongo-test`. La suite incluyó health 200/503, autorización de versiones, Socket.IO V2, aislamiento del protocolo anterior, QR, conversaciones y eliminación de cuentas. `node --check` y `git diff --check` pasaron. Los logs de prueba no imprimieron valores de entorno.
- npm audit de producción: esta ejecución no pudo consultar `registry.npmjs.org` (`ENOTFOUND`); no se modificaron dependencias. La evidencia manual más reciente del usuario sigue siendo `npm audit --omit=dev: 0 vulnerabilidades` y tres altas de desarrollo `GHSA-37g9-w4hg-h9qr` en la cadena de Socket.IO Client; queda como deuda de desarrollo.
- Web visitante: las cuatro pruebas de selección/rechazo de endpoints pasaron y `npm run build` completó TypeScript y Vite.
- Backoffice: las tres pruebas de selección/rechazo de endpoints pasaron y `npm run build` completó TypeScript y Vite.
- Móvil: TypeScript pasó; las dos pruebas específicas de endpoint de tienda pasaron. `expo install --check` informó dependencias al día usando el mapa SDK local, aunque avisó que no pudo validar el endpoint de versiones por falta de red. Expo Doctor no está disponible localmente y la descarga necesaria no pudo resolverse en esta sesión.
- Móvil: la configuración calculada para `testflight` confirmó versión `1.0.3`, Bundle ID/package existente, `appVersionSource: remote`, auto-incremento, entorno EAS `production` y ASC App ID `6820197095`. Las exportaciones JavaScript locales iOS y Android pasaron (1.310 y 1.308 módulos, respectivamente); son exports locales, no builds nativos ni EAS.
- La imagen EAS `sdk-54` figura actualmente como macOS Sequoia con Xcode 26.0 e incluye SDK iOS 26, cumpliendo el requisito vigente de Apple de Xcode 26+ y SDK iOS 26+ para uploads desde el 28 de abril de 2026. Reconfirmar la imagen justo antes del futuro build, porque Expo puede actualizar aliases.
- `npm ci` aislado no quedó validado en esta sesión anterior: npm terminó con `Exit handler never called!` durante una ejecución sin conectividad fiable. No se tocaron `package.json` ni lockfiles.

## Evidencia manual que sigue siendo del usuario

- Atlas staging respondió en MongoDB `8.0.40-patch-1d3ae863dea`, replica set `atlas-8s7z09-shard-0`; sesiones y una transacción de sólo lectura fueron confirmadas por el usuario. Este dato no se volvió a consultar en esta sesión.
- Los hashes remotos de `main` y `staging` de los cuatro repositorios fueron confirmados por el usuario en GitHub. No se consultaron aquí por limitaciones de conectividad.

## Estado

Estado posterior a esta revisión: el hardening quedó comprometido en las ramas `staging` de los cuatro repositorios. El push de móvil a `origin/staging` fue aceptado; los pushes de backend, visitante y backoffice siguen pendientes porque GitHub no resolvió su DNS en este entorno. No hubo merges a `main`, builds EAS, envíos a tiendas ni cambios en producción, Atlas, Render, Vercel, certificados o contadores. La autorización de compilación es independiente; antes de compilar, completar los pushes pendientes y reconfirmar sus hashes remotos.
