---
title: Protege Claudio y entra desde el móvil
description: Configura las guardas de los agentes, decide quién puede abrir Claudio, usa el modo solo lectura y el registro de auditoría, y entra desde el móvil con seguridad.
order: 150
updated: 2026-12-24
group: safe
---

Casi todo esto está en Ajustes, **Acceso y seguridad**: lo que frena a un agente, quién abre Claudio y cómo llegar desde el móvil sin salir a internet.

## Guardas en las ejecuciones de agentes

Las guardas son reglas fijas que revisan cada llamada a una herramienta antes de ejecutarla, en cualquier modo de permisos, **Sin comprobar permisos** incluido. No decide ningún modelo: el agente lee el motivo.

| Regla | Qué bloquea |
| --- | --- |
| **Integridad** | Escrituras en la propia guarda y líneas de comando que no sabe leer |
| **Sin saltarse comprobaciones** | `--no-verify` y la configuración de git que desactiva los hooks |
| **Sin push** | `git push` y los comandos de `gh` o `glab` que crean o fusionan |
| **Sin comandos destructivos** | Push forzados, `reset --hard` y borrados recursivos fuera del worktree |
| **Sin secretos en archivos** | Escribir un token, una clave o una contraseña en un archivo |
| **Proteger la configuración de lint y CI** | Editar configuraciones de lint, formato y CI existentes. Viene desactivada |

Dónde actúan:

- **Activadas de forma predeterminada** en workers, correctores, integración y etapas del flujo: el interruptor **Workers de orquestación y flujo**.
- **A elección** en tus chats, por proyecto: pestaña **Ajustes** del proyecto, **Guardas en los chats de este proyecto**.
- **Por orquestación**, la fila **Guardas** del formulario de lanzamiento las desactiva, todas o regla a regla, en ese grafo.

La sección **Guardas** tiene además **Solo observar** (registra sin bloquear, ante un falso positivo), **Archivos protegidos**, **Probar un comando** (consulta a la guarda sin ejecutar nada) y **Bloqueos recientes**. Un cambio vale desde el siguiente proceso que arranque Claudio. Un chat con guardas lleva la etiqueta **Guardas**, y un bloqueo sale en su transcripción como «Guardia: bloqueado».

Las guardas frenan errores, no son un sandbox. El aislamiento real lo dan el contenedor, la cuenta de usuario y el worktree.

## Decide quién puede abrir Claudio

En **Acceso**, el **Modo de autenticación** puede ser:

- **Ninguno**: cualquiera que llegue al puerto usa Claudio. Es lo predeterminado en la app de escritorio y desde el código, que escuchan solo en `127.0.0.1`.
- **Token**: cada petición lleva un token bearer.
- **OIDC**: cada petición lleva un JWT de tu proveedor de identidad, comprobado con el **Emisor** y la **Audiencia** que indiques. Claudio solo lo valida; no inicia la sesión de nadie.

En Docker es al revés: un contenedor sin variables de autenticación crea un token de propietario al arrancar por primera vez y activa **Token**. Lo imprime una vez en `docker logs claudio` y lo guarda en `/data/first-run-token` hasta su primer uso.

Para activar un token:

1. En **Token**, pulsa **Generar un token**, o **Usar mi propio token…** para uno de 24 caracteres como mínimo.
2. Cópialo: Claudio solo guarda un hash y no lo vuelve a enseñar.
3. Elige **Token**, pulsa **Guardar el acceso** y confirma con **Activarlo**.

**Rotar el token** lo sustituye al momento para todos. Tras diez credenciales erróneas, una dirección espera desde 1 segundo, el doble cada vez, hasta un minuto. Si pierdes el token, reinicia el servidor con un valor nuevo en `CLAUDIO_AUTH_TOKEN` y `CLAUDIO_AUTH_TOKEN_RESET=1`.

Claudio no termina TLS: antes de publicar el puerto, pon delante un proxy con TLS y añade su nombre en **Hosts permitidos** (o en `CLAUDIO_ALLOWED_HOSTS`); cualquier otro nombre se rechaza.

## Modo solo lectura

El **Modo solo lectura**, en **Acceso**, rechaza toda escritura salvo responder a una petición de permiso, para desbloquear un chat que alguien está viendo. Sirve para enseñar Claudio sin que lo toquen. `CLAUDIO_READ_ONLY` lo fija donde se despliega Claudio.

## El registro de auditoría

El **Registro de auditoría** recoge cada petición que cambió algo, la más nueva primero: **Cuándo**, **Quién**, **Petición**, **Resultado** y **Qué hizo**, en tu idioma. **Ver todo el registro** lo abre con filtros por ruta, método y estado (`404`, o una clase como `4xx`). El cuerpo de las peticiones, que lleva prompts y secretos, no se guarda nunca. Las escrituras rechazadas antes de identificar a quien llama van aparte, en **Rechazadas antes de identificar**, para que inundar el puerto no expulse las reales.

## Entra desde el móvil

Los dos caminos exigen **Token** u **OIDC**.

### Por Tailscale

Es el camino para el móvil: con su dirección HTTPS se instala la app y llegan las notificaciones.

1. Instala Tailscale en esta máquina y en el móvil, con sesión en la misma tailnet, MagicDNS y certificados HTTPS activados.
2. Ve a **Acceso remoto** y pulsa **Abrir el túnel**. El estado pasa por abriendo y comprobando hasta abierto.
3. Escanea el QR, o abre `https://<machine>.<tailnet>.ts.net:8444` en el móvil, e inicia sesión con tu token una vez.

**Abrir el túnel al arrancar Claudio** viene desactivado y **Puerto en el nombre de la tailnet** cambia el 8444. Solo llegan los dispositivos de tu tailnet. Si Tailscale no lo permite, ejecuta una vez `sudo tailscale set --operator=$USER`.

### En la red local

En la tarjeta **En la red local**, **Escuchar en la red local** sirve Claudio en `https://<address>:8791` con un certificado autofirmado. La app de escritorio escucha ahí en cuanto activas un token u OIDC. Desde el código empieza apagado; en Docker sigue así salvo que quien lo ejecuta ponga `CLAUDIO_LAN=on`. **Interfaces** está en **Todas**, lo que incluye el wifi de una cafetería: elige las direcciones que quieras. El navegador del móvil avisa del certificado (compara antes la **Huella del certificado**) y ahí no ofrece app ni notificaciones.

### Instala la app en el móvil

Abre Claudio por Tailscale y ve a Ajustes, **General**, **Instalar**: en Android, pulsa **Instalar Claudio**; en un iPhone, toca Compartir y después Añadir a pantalla de inicio en Safari. Para avisos con la app cerrada, activa **Enviar también a este dispositivo** en **Notificaciones**; en un iPhone, hazlo desde la app instalada.

## Límites

- Una credencial para todo el que la tenga: no hay cuentas ni permisos por persona.
- Las notificaciones push necesitan un origen seguro: en una dirección `http://` normal no hay push ni copia de la app en caché.
- Por el túnel, los inicios de sesión fallidos comparten espera: un intento desde otro dispositivo de la tailnet puede frenar a tu móvil. Y los hosts de código no pueden entregar webhooks por ahí.

Vincular tus propios dispositivos está en [Personas y dispositivos](/es/guides/people-and-devices/).
