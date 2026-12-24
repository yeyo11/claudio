import type { InstallCopy } from '../install/copy.ts';

/**
 * El texto de la página de instalación, en español de España (apps/web/src/i18n/GLOSSARY.md).
 * Los comandos no se traducen: están en `src/install/ways.ts`.
 */
export const installCopy: InstallCopy = {
  toc: 'En esta página',
  need: {
    title: 'Lo que necesitas antes',
    items: [
      {
        title: 'La app de escritorio',
        text: 'Linux en x86_64: no hay una versión para arm64. Claude Code instalado y con la sesión iniciada en la misma máquina. Claudio usa ese acceso y tu `~/.claude`, y nunca te pide un token.',
      },
      {
        title: 'Desde el código fuente',
        text: 'El mismo Claude Code, con la sesión iniciada y en tu `PATH`, más Node 22 o posterior y pnpm 10.',
      },
      {
        title: 'Docker, Compose y Kubernetes',
        text: 'En la máquina solo hace falta Docker, o el clúster. La imagen lleva Claude Code, fijado en la versión para la que se escribió Claudio, y `gh` y `glab` a su lado. Inicias sesión en Claude desde la app cuando ya funciona.',
      },
      {
        title: 'macOS y Windows',
        text: 'No hay app para macOS ni para Windows. Docker es el camino: ejecuta la imagen y abre Claudio en el navegador.',
      },
    ],
    claudeCode: '¿Aún no tienes Claude Code? Esta es la línea del propio instalador. Ejecuta `claude` una vez después para iniciar sesión.',
  },
  choose: {
    title: '¿Dónde debe ejecutarse?',
    items: [
      { way: 'script', label: 'En mi escritorio Linux', text: 'La app de escritorio, con un solo comando. Usa tu propio acceso a Claude Code.' },
      { way: 'docker', label: 'En un servidor, o en otro sistema operativo, con Docker', text: 'Un contenedor con todo dentro. Compose y un proxy TLS vienen más abajo.' },
      { way: 'headless', label: 'Junto a un proyecto, solo como su API', text: 'La imagen headless: sin app web, con un tope de gasto diario, una por proyecto.' },
      { way: 'helm', label: 'En Kubernetes', text: 'El chart de Helm del repositorio.' },
      { way: 'source', label: 'Para trastear con él', text: 'Un clon con la API y la app web en modo watch.' },
    ],
  },
  rows: {
    runs: 'Qué deja en marcha',
    open: 'Cómo abrirlo',
    update: 'Cómo actualizarlo',
    remove: 'Cómo quitarlo',
    details: 'Todos los detalles',
  },
  ways: {
    script: {
      title: 'El script de una línea',
      intro:
        'Descarga la última versión y elige el formato que le va a tu sistema: la AppImage en `~/.local`, donde no pide contraseña, o el `.deb` a través del repositorio apt firmado en los Debian y Ubuntu que restringen el sandbox de la AppImage, como Ubuntu 24.04 y posteriores. Si el sistema ya tiene el paquete, ejecutarlo otra vez lo actualiza en vez de instalar una segunda copia. La AppImage se comprueba contra el manifiesto firmado de la versión antes de instalarse.',
      captions: {
        main: 'Instalar la última versión.',
        version: 'Una versión distinta de la última, por su etiqueta; sustituye `vX.Y.Z`. Las opciones del script van después de `bash -s --`.',
        appimage: 'La AppImage, esté donde esté.',
        deb: 'El `.deb` a través del repositorio apt, esté donde esté.',
      },
      runs: 'Nada. La app arranca cuando la abres, y deja una entrada en el menú y un comando `claudio`.',
      open: 'Desde el menú de aplicaciones, o ejecutando `claudio`. La ventana arranca su propio servidor, que escucha solo en esta máquina.',
      update:
        'Desde Ajustes → General → Actualizaciones, o desde el menú «Help → Check for updates…» de la app, que muestra sus menús en inglés. La mayoría de las versiones actualizan Claudio sin contraseña y sin reemplazar la app. En el `.deb`, apt actualiza la app.',
      remove: 'El mismo script con `--uninstall` quita la AppImage, su entrada de menú y su enlace, y el paquete si se instaló el `.deb`. Tus datos en `~/.config/Claudio` y `~/Claudio` se quedan.',
    },
    appimage: {
      title: 'La AppImage a mano',
      intro:
        'Cada versión lleva un `Claudio-<version>-x86_64.AppImage` en su página de releases de GitHub. Se monta solo con FUSE, que necesita `/dev/fuse` y `fusermount3`, presentes en los escritorios actuales; sin FUSE, ejecútalo con `--appimage-extract-and-run`. Ubuntu 24.04 y posteriores restringen los espacios de nombres de usuario sin privilegios, y el sandbox de Chromium no puede arrancar dentro de una AppImage en una carpeta de usuario: usa el `.deb`. Claudio nunca arranca sin el sandbox.',
      captions: { main: 'Haz el archivo ejecutable y lánzalo.' },
      runs: 'Nada: el archivo es la app.',
      open: 'Vuelve a ejecutar el archivo, o apunta un lanzador a él.',
      update:
        'La app se actualiza sola desde Ajustes → General → Actualizaciones y reemplaza el archivo en su sitio. Una copia descargada con el nombre de una versión se sustituye por un archivo con el nombre de la versión nueva, así que hay que apuntar a él el lanzador o el acceso directo.',
      remove: 'Borra el archivo. Tus datos en `~/.config/Claudio` y `~/Claudio` se quedan.',
    },
    deb: {
      title: 'El .deb a mano',
      intro:
        'Para Debian y Ubuntu en amd64. Se instala en `/opt/Claudio`, crea el enlace `/usr/bin/claudio` y añade una entrada de lanzador. El paquete también registra una vez el repositorio apt de Claudio, y desde entonces apt mantiene la app al día; define `CLAUDIO_APT_REPO=off` en `/etc/default/claudio`, o en el entorno de la instalación, para evitarlo. Puede que apt termine con un aviso de que la descarga se hizo «unsandboxed as root»: es inofensivo, y instalar desde `/tmp` lo evita.',
      captions: { main: 'Instala el `.deb` que has descargado de la versión.' },
      runs: 'Nada: el paquete instala la app y un lanzador.',
      open: 'Desde el menú de aplicaciones, o ejecutando `claudio`.',
      update: 'apt instala las versiones nuevas junto con el resto de actualizaciones del sistema. Claudio también se actualiza desde Ajustes → General → Actualizaciones, sin contraseña.',
      remove: '`apt remove` quita el paquete y la fuente de apt que registró; `apt purge` quita además `/etc/default/claudio`. Tus datos en `~/.config/Claudio` y `~/Claudio` se quedan.',
    },
    apt: {
      title: 'El repositorio apt firmado',
      intro:
        'Añade el repositorio tú mismo si prefieres ver cada paso a ejecutar un script. Está firmado, y su clave solo es de confianza para este repositorio (`Signed-By`), nunca a través de `/etc/apt/trusted.gpg.d`. Los mismos tres pasos están en la página del propio repositorio.',
      captions: {
        key: 'Descarga la clave e imprime su huella. Debe ser {fingerprint} (Ed25519).',
        source: 'Guarda esto como `/etc/apt/sources.list.d/claudio.sources`.',
        install: 'Instala.',
      },
      runs: 'Nada.',
      open: 'Desde el menú de aplicaciones, o ejecutando `claudio`.',
      update: 'A partir de ahí, el actualizador del sistema instala las versiones nuevas de la app de escritorio junto con sus otras actualizaciones.',
      remove: 'Esto quita también la fuente de apt.',
    },
    docker: {
      title: 'Docker',
      intro:
        'La imagen es `ghcr.io/yeyo11/claudio`, para amd64, con `latest`, una etiqueta por versión y `edge` desde `main`. Lleva Claude Code dentro, así que no hace falta ninguna variable de Claude. Nombra los tres volúmenes: un comando que nombre menos arranca igualmente, pero al reemplazar el contenedor para actualizar empezarías de nuevo con volúmenes vacíos.',
      captions: { main: 'Ejecuta la imagen publicada.' },
      runs: 'Un contenedor, que se reinicia salvo que lo pares. El puerto se publica solo en `127.0.0.1`. Un contenedor al que no se le dice cómo autenticarse crea un token de propietario en su primer arranque.',
      open: 'Abre `http://localhost:8797`, entra con el token de propietario que sale de `docker logs claudio` y después inicia sesión en Claude en el asistente de configuración.',
      update:
        'La app puede actualizarse sola dentro de un contenedor: Ajustes → General → Actualizaciones descarga un paquete firmado del servidor y reinicia sobre él, sin hacer pull. Una versión que necesita una imagen más nueva lo dice. A mano, descarga la imagen y reemplaza el contenedor; después ejecuta el mismo comando de arriba. No añadas nunca `-v` a `docker rm`: borra también los volúmenes anónimos.',
      remove: 'Para y elimina el contenedor. Los tres volúmenes conservan tus chats, ajustes y proyectos hasta que los borres tú.',
    },
    compose: {
      title: 'Docker Compose',
      intro:
        'Desde un clon del repositorio. El archivo de compose construye la imagen en tu máquina y publica Claudio en `127.0.0.1:8797`; no hay que rellenar nada en `.env` para empezar. Define `COMPOSE_PROJECT_NAME` en `.env` antes del primer arranque, para que los datos sigan al nombre y no a la carpeta desde la que lo lanzaste. El perfil `tls` añade Caddy en los puertos 80 y 443 por delante, para llegar a Claudio desde otra máquina.',
      captions: {
        main: 'Clónalo, copia los ajustes y arranca solo Claudio.',
        env: 'Antes del perfil `tls`, activa la autenticación y nombra tu host en `.env`. El proxy cifra, pero no autentica. Detrás de un proxy, un host no permitido responde `421` a todas las llamadas.',
        tls: 'Arráncalo con el proxy. Un nombre real en `CLAUDIO_DOMAIN` obtiene un certificado de Let’s Encrypt; con `localhost`, Caddy crea uno con su propia autoridad, suficiente para probarlo.',
      },
      runs: 'Claudio, que se reinicia salvo que lo pares. Con el perfil `tls`, también Caddy, con sus certificados en un volumen.',
      open: 'Abre `http://localhost:8797`, o tu dominio por HTTPS con el perfil `tls`. Si no has definido un token en `.env`, el token de propietario sale de `docker compose logs claudio`.',
      update: 'La app también puede actualizarse sola aquí, desde Ajustes → General → Actualizaciones. Desde el clon:',
      remove:
        'El propio comando down de Compose elimina los contenedores. Los volúmenes con nombre, `claudio_wrapper-data` y `claudio_claude-config` según el nombre de la carpeta, conservan los datos hasta que los borres, y tus proyectos siguen en la carpeta `workspace` junto al archivo de compose.',
    },
    headless: {
      title: 'La imagen headless',
      intro:
        'Para cuando Claudio es el backend de IA de un proyecto y no la app de una persona. El mismo servidor responde solo a la API que llama un programa así: chats, `/v1`, workspaces, el inicio de sesión y las sondas. No hay app web, ni terminal, ni túnel, ni actualización desde la app, y cada chat está confinado. Ejecuta una por proyecto, cada una con sus propios volúmenes. No arranca sin `CLAUDIO_DAILY_SPEND_CAP_USD`, y un chat que no indica presupuesto recibe 1 USD.',
      captions: {
        compose: 'Añádela al compose del proyecto, con un token propio y el tope de gasto que exige. Sustituye `<version>` por una versión.',
        login: 'Inicia sesión en la cuenta de Claude, una sola vez. Imprime la página que hay que abrir, lee el código sin mostrarlo y espera a que termine el inicio de sesión.',
      },
      runs: 'La API en el puerto 8797 del servicio `claudio`. `GET /api/ready` responde `200` cuando puede aceptar trabajo, y `503` con el motivo cuando no. Un chat inactivo durante 30 días se borra, junto con el archivo de sesión del CLI.',
      open: 'No hay nada que abrir. Tu programa llama a `http://claudio:8797` con el token. `claudio status` dice si el servidor puede aceptar trabajo.',
      update: 'La imagen es la versión, y una nueva es una etiqueta nueva. Cambia la etiqueta y ejecuta:',
      remove: 'Baja el servicio. Los dos volúmenes guardan el inicio de sesión de Claude y los datos; bórralos para quitar ambos.',
    },
    helm: {
      title: 'Helm',
      intro:
        'El chart de `deploy/helm/claudio` es un Deployment con una réplica, un Service y un PersistentVolumeClaim para los datos, la configuración de la cuenta y el workspace. No lo escales: la base SQLite la comparten la API y los procesos del CLI que arranca. No hay plantilla de Ingress. Trae la tuya y pon el nombre de host que dé al pod en `CLAUDIO_ALLOWED_HOSTS` mediante el `env` del chart.',
      captions: { main: 'Desde un clon del repositorio: crea la clave que sella las credenciales, instala el chart y lee el token de propietario del log.' },
      runs: 'Un pod y su Service, en el puerto 8797. `auth.mode` vale `auto` de forma predeterminada, así que el primer arranque crea el token de propietario.',
      open: 'Redirige el Service a tu máquina y abre `http://localhost:8797`.',
      update: 'Sube `image.tag` a una versión, no a `latest`, y ejecuta `helm upgrade`. El claim lo conserva todo.',
      remove: '`helm uninstall` quita la release y conserva el claim, así que la configuración de la cuenta y las transcripciones se quedan hasta que lo borres.',
    },
    source: {
      title: 'Desde el código fuente',
      intro: 'Para trastear con Claudio. Necesita Node 22 o posterior, pnpm 10 y un `claude` con la sesión iniciada en tu `PATH`. La autenticación está desactivada hasta que la actives.',
      captions: { main: 'Clónalo y arranca los dos servidores en modo watch.' },
      runs: 'La API en el puerto 8797 y la app web en el 5181, en esa terminal, hasta que los pares.',
      open: 'Abre `http://localhost:5181`.',
      update: 'Haz pull e instala lo que haya cambiado.',
      remove: 'Borra el clon.',
    },
  },
  after: {
    title: 'Después de instalar',
    signin: {
      title: 'Iniciar sesión en Claude',
      paragraphs: [
        'La primera vez que abres Claudio, el asistente de configuración dice si encuentra Claude Code y si tiene la sesión iniciada, e inicia la que falte. En el escritorio y desde el código fuente usa el acceso que ya tienes.',
        'En un contenedor, elige Cuenta de Claude: el asistente abre un enlace, lo apruebas y pegas el código que muestra la página. Es el mismo `claude auth login` que ejecutarías en tu propia máquina. Una clave de API de pago por uso es la otra opción. En la imagen headless, `claudio login` hace lo mismo desde una terminal.',
      ],
    },
    token: {
      title: 'El token de propietario de un contenedor',
      paragraphs: [
        'Un contenedor sin ninguna variable de autenticación crea un token de propietario en su primer arranque y lo imprime una sola vez en su log: `docker logs claudio`, `docker compose logs claudio` o `kubectl logs deploy/claudio`. También se guarda en `/data/first-run-token` hasta la primera petición que autentica. Pégalo en la pantalla de acceso.',
        'La app de escritorio y una instalación desde el código fuente arrancan con la autenticación desactivada. Es lo correcto mientras el puerto esté ligado a `127.0.0.1` y lo incorrecto para cualquier otra cosa: antes de publicar el puerto, activa un token en Ajustes → Acceso y seguridad y pon por delante un proxy con TLS.',
      ],
    },
    phone: {
      title: 'Desde un móvil',
      paragraphs: [
        'Un móvil solo puede instalar Claudio como app y recibir notificaciones push desde un origen seguro, `https://` o `localhost`. El camino que no necesita dominio es Tailscale: con él en esta máquina y en el móvil, Ajustes → Acceso y seguridad → Acceso remoto sirve Claudio en tu tailnet en `https://<machine>.<tailnet>.ts.net:8444`, con un código QR. Activa antes la autenticación, porque no se abre sin ella. Solo llegan los dispositivos de tu tailnet. Un nombre público con TLS por delante, como el que da el perfil `tls` de Compose, también sirve.',
        'Claudio también puede escuchar en la red local, en la misma pestaña de Acceso remoto, con un certificado autofirmado propio. El móvil lo avisa, y en esa dirección no hay app instalable ni push.',
        'Para instalarla, abre Claudio en el móvil. En Android, pulsa Instalar Claudio en Ajustes → General → Instalar, o usa el menú del navegador. En un iPhone o un iPad, toca Compartir en Safari y después Añadir a pantalla de inicio.',
      ],
    },
    next: {
      title: 'Adónde ir después',
      text: 'Empieza un chat nuevo en un directorio e impórtalo como proyecto para tener su panel, su tablero de tareas y su equipo.',
      guides: 'Las guías',
      api: 'La referencia de la API',
    },
    docs: 'En el repositorio:',
  },
};
