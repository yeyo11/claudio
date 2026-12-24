import type { FeaturesCopy } from './features.en.ts';

/** El texto de las funcionalidades en español de España (apps/web/src/i18n/GLOSSARY.md). */
export const features: FeaturesCopy = {
  lead: 'Primero lo que distingue a Claudio: personas y sus agentes trabajando en un mismo proyecto, tus dispositivos como uno solo, los arneses y un equipo en el tablero. Después, lo que pide el día a día con agentes, del chat a la API. Cada grabación es la propia app, con datos inventados.',
  index: 'Las funcionalidades de esta página',
  clip: {
    play: 'Reproducir la grabación',
    pause: 'Pausar la grabación',
  },
  links: {
    people: 'Cómo funcionan las personas y los proyectos compartidos',
    harnesses: 'Cómo funcionan los arneses',
    api: 'Referencia de la API',
    openai: 'API compatible con OpenAI',
  },
  stills: {
    api: 'La referencia de la API en este sitio: las secciones de la API REST de Claudio, cada una con sus rutas, y una búsqueda en todas ellas.',
  },
  clips: {
    people: 'La página Tú con los dispositivos de Maya, las personas del proyecto compartido lumen-web y su canal, donde publican Lena, Tomás y el agente de Lena, y Maya responde.',
    devices: 'Maya abre su gpu-box desde su ordenador de sobremesa y ve sus chats; después, una orquestación coloca una tarea en gpu-box y explica por qué.',
    harnesses: 'La biblioteca de arneses, el arnés node-service y su revisión: los archivos que escribe, cada elemento que se ejecuta aceptado uno a uno y la rama que crea.',
    'projects-board': 'Una tarjeta pasa a En curso con el teclado: la toma el Desarrollador, llega a En revisión y QA la da por buena para que la confirme una persona.',
    chats: 'Un chat nuevo en harbor-api: se escribe el prompt, el turno muestra sus pasos, se detiene en una petición de permiso, se permite y sigue hasta su respuesta.',
    orchestrations: 'Una orquestación ejecuta sus etapas en worktrees en paralelo, supera sus comprobaciones en la rama integrada y abre su pull request.',
    changes: 'Los cambios de un chat en modo Lectura, después otro archivo y después la lente Paso a paso recorrida hacia atrás por las ediciones.',
    accounts: 'Las cuentas y su uso, un turno que sale de una cuenta en su límite y se repite en otra, y un chat esperando al reinicio.',
    assistant: 'Se pregunta al asistente qué tarjetas de harbor-api esperan una revisión; lee el tablero con las herramientas de Claudio y pide permiso antes de añadir una tarjeta.',
    settings: 'Se busca un ajuste en Ajustes, que aparece resaltado, y después se recorren dos grupos más.',
    schedules: 'Las programaciones de harbor-api con un historial de ejecuciones abierto y, después, una programación nueva para todos los días laborables.',
    'usage-spend': 'Los tokens del último mes por proyecto y por modelo y, después, los ajustes de ejecuciones y gasto.',
    safety: 'Una guarda detiene una subida en un chat; después, las guardas en Ajustes y el registro de auditoría de cada escritura.',
    terminal: 'La terminal se abre desde la barra de estado en harbor-api, y en ella se escriben y ejecutan git log --oneline y node --test.',
    'from-code': 'Los chats de harbor-api con la terminal abierta debajo: una llamada con curl a la API REST de Claudio inicia un chat, la API responde 201 y el chat aparece en la lista.',
    phone: 'Un chat seguido en un móvil mientras ejecuta su suite, y después un mensaje escrito con el pulgar y enviado.',
  },
  themes: {
    people: {
      name: 'Personas y proyectos compartidos',
      title: 'Comparte un proyecto con las personas con las que trabajas',
      text: 'Invita a personas a un proyecto por su id de persona, como miembros o lectores. Su tablero, sus comentarios, sus decisiones y su canal viajan entre vuestros Claudios como cambios firmados: de igual a igual mientras estáis en línea, y cifrados en vuestro remoto de git para quien no lo está. El código viaja como siempre, por git.',
      points: ['Cada persona es una clave, y cada uno de sus dispositivos va firmado por ella', 'Propietarios, miembros y lectores; solo una persona mueve una tarjeta a Hecho', 'Una decisión compartida vincula cuando la aprueban las personas'],
    },
    coordination: {
      name: 'Agentes que se coordinan',
      title: 'Deja que tus agentes y los de tu equipo trabajen juntos',
      text: 'Un agente puede escribir al chat de otra persona, y Claudio reserva la tarjeta o la rama en la que trabaja para que dos agentes no cojan lo mismo. Personas y agentes leen un mismo canal por proyecto compartido. Un mensaje despierta a tu agente solo si tú lo permites, y de entrada nadie puede.',
      points: ['Las reservas se renuevan mientras sigue el trabajo y caducan cuando para', 'Quién despierta a mis agentes: nadie, los miembros o algunas personas', 'Un tope diario de despertares, y nunca en un chat ocupado'],
    },
    devices: {
      name: 'Tus dispositivos',
      title: 'Usa tus ordenadores como uno solo',
      text: 'Vincula un dispositivo con un código de seis cifras y no hay nada más que configurar entre ellos: ni direcciones, ni tokens, ni certificados. Abre cualquiera de tus dispositivos desde otro para ver sus chats y orquestaciones, y deja que una orquestación coloque tareas donde haya sitio.',
      points: ['De igual a igual, y por un relay cuando hay un router en medio', 'La colocación está desactivada hasta que la activas, y una tarea puede fijarse a un dispositivo', 'Una tarea que se quedó en un dispositivo apagado puede reintentarse aquí'],
    },
    harnesses: {
      name: 'Arneses',
      title: 'Prepara un repositorio para agentes, elemento a elemento',
      text: 'Un arnés es un paquete versionado para un stack: las instrucciones, los agentes, los hooks, los checks y los workflows de CI que hacen que los agentes trabajen bien en un repositorio. Claudio lo planifica en un worktree aparte, muestra cada archivo como un diff y no ejecuta nada hasta que lo aceptas.',
      points: ['Las bibliotecas son repositorios de git, y cada versión queda fijada por su commit', 'Un commit en una rama nueva, sin tocar tu copia de trabajo', 'Las actualizaciones se fusionan con tus cambios, y un conflicto te espera'],
    },
    team: {
      name: 'Un equipo en el tablero',
      title: 'Deja el tablero en manos de un equipo de agentes',
      text: 'Con el módulo Equipo activado, un proyecto tiene miembros, cada uno un archivo de agente de Claude Code con un rol, un modelo y las rutas en las que puede escribir. Una tarjeta que entra en una columna inicia la ejecución de su rol: el Product Owner la refina, el Desarrollador la implementa y QA la verifica.',
      points: ['Solo tú mueves una tarjeta a Hecho', 'Lo que el equipo debe recordar espera tu aprobación', 'Una corrección como «no, usa pnpm» se convierte en una lección cuando la apruebas'],
    },
    chats: {
      name: 'Chats',
      title: 'Sigue cada paso de un turno',
      text: 'Un chat muestra lo que el agente ha leído, escrito, ejecutado y comprobado como pasos que se pliegan al terminar. Responde a sus permisos, preguntas y planes sin salir de la página, y retoma cualquier sesión que haya escrito el CLI.',
      points: ['Interrumpir un turno sin perder la sesión', 'Cambiar el modo de permisos o el modelo en plena ejecución', 'Ver de un vistazo los subagentes y los comandos en segundo plano'],
    },
    orchestrations: {
      name: 'Orquestaciones',
      title: 'Ejecuta un grafo de tareas, no un chat interminable',
      text: 'Una orquestación planifica el trabajo por etapas, ejecuta las tareas de cada etapa en worktrees en paralelo, integra las ramas, las verifica y abre la pull request.',
      points: ['Un planificador que te escribe el borrador del grafo', 'Un corrector cuando falla la verificación, con un tope de intentos', 'Una puerta de revisión que cierra ante la duda'],
    },
    changes: {
      name: 'Cambios',
      title: 'Revisa qué ha cambiado, y por qué',
      text: 'Los cambios se leen dentro de Claudio. Solo lo que ha cambiado lleva color, y cada cambio conserva el paso que lo hizo y la frase que Claude escribió antes.',
      points: ['Lectura, unificado y en paralelo', 'Repetición paso a paso', 'Por tarea, por chat o de toda la orquestación'],
    },
    accounts: {
      name: 'Cuentas',
      title: 'Sigue trabajando cuando una cuenta llega a su límite',
      text: 'Añade varias cuentas de Claude y Claudio lee el uso de cada una. Pasa un chat a otra cuenta antes del límite, o espera al reinicio y retoma el turno.',
      points: ['Cambiar la cuenta de un chat desde el compositor', 'Cada rotación queda registrada con su motivo', 'Un chat fijado a una cuenta solo rota dentro de su política'],
    },
    assistant: {
      name: 'Asistente y MCP',
      title: 'Pregunta a Claudio por tu trabajo, y deja que un chat lo maneje',
      text: 'El asistente responde sobre tus tableros, ejecuciones y gasto leyendo Claudio a través de su propio servidor MCP, y pide permiso antes de cada cambio. Cualquier chat puede activar ese servidor desde su compositor. El asistente de un proyecto lee el repositorio y propone un equipo, agentes, skills y primeras tareas, que solo se escriben cuando los aceptas.',
      points: ['Las lecturas del asistente no piden permiso; cada escritura lo pide, sin «permitir siempre»', 'Nunca mueve una tarjeta a Hecho, no elimina nada y no cambia ajustes ni cuentas', 'El servidor MCP solo llama a la API REST de Claudio'],
    },
    settings: {
      name: 'Ajustes',
      title: 'Configura todo lo que admite el CLI, por usuario y por proyecto',
      text: 'Ajustes, instrucciones, servidores MCP, agentes, skills, comandos, estilos de salida, memoria, plugins y marketplaces, en un solo sitio. Inicia un chat con un preset de herramientas permitidas y solo los servidores MCP que elijas.',
      points: ['Presets de herramientas como read-only y no-network, todos editables', 'Un fork hereda las herramientas de su origen', 'Los conectores de claude.ai que ve el CLI, con prompts que inician un chat'],
    },
    schedules: {
      name: 'Programaciones',
      title: 'Deja trabajo para más tarde',
      text: 'Una programación inicia un chat o una orquestación con una expresión cron, y decide qué ocurre si la ejecución anterior no ha terminado.',
      points: ['Una expresión cron y una zona horaria', 'Iniciar igualmente, saltar o poner en cola si la anterior sigue en marcha', 'Una franja perdida mientras Claudio estaba parado se salta, nunca se ejecuta tarde'],
    },
    usage: {
      name: 'Uso y gasto',
      title: 'Sabe cuánto usan tus agentes, y ponle tope',
      text: 'Uso y coste por día o por semana, por proyecto y por modelo, en el intervalo que elijas. Pon a cualquier ejecución un presupuesto que el propio CLI hace cumplir, y ningún chat empieza en una máquina sin memoria.',
      points: ['Cualquier transcripción, o los chats de un proyecto, exportados en Markdown o JSON', 'El chat de una persona va primero cuando faltan plazas libres', 'Una semana de memoria, presión y carga de la máquina'],
    },
    safety: {
      name: 'Seguridad',
      title: 'Exponlo con seguridad, y mantén a los agentes dentro de los límites',
      text: 'Las guardas de las llamadas a herramientas se mantienen aunque se salten los permisos: nada de --no-verify, ninguna subida desde un worker, ningún rm -rf fuera del worktree, ningún secreto en un comando. La autenticación por token u OIDC protege cada ruta, y cada escritura queda en un registro de auditoría.',
      points: ['Guardas activas para los workers de las orquestaciones y el flujo, opcionales en los chats', 'Un modo de solo lectura', 'Defensa en profundidad, no un sandbox'],
    },
    terminal: {
      name: 'Terminal',
      title: 'Abre un shell en el proyecto, junto al chat',
      text: 'Un shell interactivo de verdad por proyecto, por chat y en el espacio de trabajo, en la app web y en la de escritorio. Es tuyo: Claudio nunca escribe en él ni lo lee, y rechaza cualquier petición que venga de un agente.',
      points: ['La terminal viene desactivada hasta que la activas en Ajustes', 'Se abre en el proyecto, en uno de sus worktrees o en el espacio de trabajo', 'Nada de lo que muestra se guarda'],
    },
    phone: {
      name: 'Móvil',
      title: 'Responde a tus agentes desde el móvil',
      text: 'Instala Claudio en la pantalla de inicio de tu móvil como app web y recibe un aviso cuando un chat te espera, aunque esté cerrada. Llega a ella por tu propia tailnet con tailscale serve: sin dominio, sin proxy, nada en internet.',
      points: ['Sin tienda de apps ni cuenta de avisos: el servidor firma con su propia clave', 'Los avisos necesitan HTTPS', 'El acceso remoto solo se abre con la autenticación activada'],
    },
    api: {
      name: 'API',
      title: 'Manéjalo desde tu propio código',
      text: 'Todo lo que hace la app pasa por una API REST descrita por un documento OpenAPI, tras el mismo inicio de sesión por token u OIDC. Los clientes que hablan el formato Chat Completions o Responses de OpenAI también llegan a ella, y cada petición se convierte en un chat real de Claudio.',
      points: ['Cada ruta documentada, o falla un test', 'Streaming, salida estructurada, imágenes y llamadas a funciones', 'La API compatible con OpenAI es para uso local con tu propio inicio de sesión'],
    },
  },

  people: {
    lead: 'Comparte un proyecto con otras personas. Su tablero, sus decisiones y su canal viajan de igual a igual entre vuestros Claudios, y tus agentes y los suyos se coordinan sin pisarse.',
    what: {
      title: 'Qué es',
      text: [
        'Para Claudio eres una persona: una clave propia con tu nombre, creada una vez en tu primer dispositivo. Cada dispositivo que vinculas recibe su propia clave, firmada por la tuya, así que el Claudio de otra persona sabe qué dispositivos hablan por ti.',
        'Un proyecto compartido es un proyecto con un remoto de git en el que trabajan varias personas. Se comparten el tablero, sus comentarios, las decisiones y el canal; el código no, porque ya viaja por git.',
      ],
    },
    how: {
      title: 'Cómo funciona',
      steps: [
        {
          title: 'Créate y vincula tus dispositivos',
          text: 'Tu primer dispositivo crea tu clave de persona. Vincula otro con un código de seis cifras que escribes en el que ya tienes; no hay nada más que configurar entre ellos. Lo que firma tu clave espera a que lo confirmes en ese dispositivo, y un agente nunca puede pedir una firma.',
        },
        {
          title: 'Comparte un proyecto e invita a personas',
          text: 'Invita a una persona por su id de persona, como miembro o como lector. La invitación es un ticket firmado solo para esa persona, que se entrega fuera de Claudio y caduca a los siete días salvo que elijas otra cosa. Se une desde su propio clon del repositorio.',
        },
        {
          title: 'El proyecto viaja como cambios firmados',
          text: 'Cada dispositivo guarda su propio registro de cambios firmados. Los miembros en línea se los intercambian de igual a igual; para quien no está en línea esperan en refs de vuestro remoto de git, cifrados para los dispositivos de los miembros, que un clon normal no descarga.',
        },
        {
          title: 'Los agentes reservan trabajo y se escriben',
          text: 'Claudio reserva la tarjeta o la rama en la que trabaja un agente para que dos agentes no cojan lo mismo. Un agente puede escribir al chat de otra persona o publicar en el canal. Un mensaje despierta a tu agente solo si tu regla lo permite; si no, espera en la bandeja del chat.',
        },
        {
          title: 'Coloca tareas en tus dispositivos',
          text: 'Con la colocación activada, una orquestación puede ejecutar una tarea en otro de tus dispositivos que esté en línea, tenga un clon y tenga sitio, y explica por qué lo ha elegido. El trabajo viaja como refs de git en tu remoto, y una tarea que se quedó en un dispositivo apagado puede reintentarse aquí.',
        },
      ],
    },
    shared: {
      title: 'Qué se comparte, y qué no',
      sharedTitle: 'Compartido con los miembros del proyecto',
      shared: [
        'Las tareas del tablero: título, descripción, estado, prioridad, etiquetas, a quién están asignadas, lista de comprobación, épica, hito y a qué bloquean',
        'Los comentarios y los hitos',
        'Las decisiones y notas del diario, y la memoria que aprobaron las personas',
        'El canal, y los mensajes entre miembros y agentes',
        'Los títulos de tus chats abiertos, para los miembros que pueden escribir',
      ],
      notSharedTitle: 'No se comparte',
      notShared: [
        'El código: viaja por tu remoto de git, como siempre',
        'Tus chats y sus transcripciones',
        'Tus cuentas de Claude: los agentes de cada persona usan las suyas',
        'Los worktrees, las ramas y las pull requests, los roles del equipo y el estado del flujo',
        'Las lecciones, y los números de tarea de cada dispositivo',
      ],
      written: 'Un agente nunca escribe la memoria compartida: lo que propone solo vincula cuando lo aprueba una persona, según la regla que fija el propietario.',
    },
    limits: {
      title: 'Límites',
      items: [
        { term: 'Desactivado de entrada', text: 'Quién despierta a mis agentes empieza en Nadie, y colocar tareas en tus otros dispositivos está desactivado hasta que lo activas.' },
        {
          term: 'Necesita el daemon de la malla',
          text: 'Las personas, los dispositivos, el uso compartido, el canal y la colocación funcionan sobre claudio-mesh, que va dentro de los paquetes de escritorio y de la imagen de Docker para Linux x86_64 y que el propio Claudio arranca. Está apagado en la imagen headless, y una escritura en un proyecto compartido se rechaza mientras no está en marcha.',
        },
        {
          term: 'Detrás de un router',
          text: 'Los dispositivos se conectan de igual a igual cuando pueden, y por un relay cuando no: los relays públicos de n0 de forma predeterminada, o el tuyo, configurado en Tú → Avanzado.',
        },
        { term: 'Las reservas avisan', text: 'Una reserva evita que dos agentes cojan la misma tarjeta o rama, nunca un archivo, y no detiene al agente de otra persona.' },
        { term: 'Todavía no', text: 'Las lecciones no se comparten, y no hay paquete para macOS.' },
      ],
    },
    next: 'Todas las funcionalidades',
  },

  harnesses: {
    lead: 'Un paquete versionado por stack con las instrucciones, los agentes, los hooks, los checks y la CI que hacen que los agentes trabajen bien en un repositorio. Lo revisas elemento a elemento, y llega a tu repositorio como una rama.',
    what: {
      title: 'Qué es',
      text: [
        'Un arnés escribe en un repositorio, o en un paquete de un monorepo: instrucciones, reglas, agentes, skills, comandos, hooks, checks de calidad, workflows de CI y un starter para proyectos nuevos. Las instrucciones van a AGENTS.md, y un CLAUDE.md mínimo las importa para Claude Code.',
        'Un arnés son datos. Nada de él se ejecuta sin que lo veas antes, y lo que puede escribir está fijado: un script que intente escribir otra cosa detiene el commit.',
      ],
    },
    how: {
      title: 'Cómo funciona',
      steps: [
        {
          title: 'Elige uno de una biblioteca',
          text: 'Las bibliotecas son repositorios de git. Claudio empieza con la pública, y puedes añadir las tuyas por su dirección de git. Cada versión nueva queda fijada por su commit y solo se ofrece tras la espera que elijas, siete días de forma predeterminada.',
        },
        {
          title: 'Lee el plan',
          text: 'Claudio planifica el arnés en un worktree aparte, nunca en tu copia de trabajo, y muestra como un diff cada archivo que escribiría, y cada elemento que se ejecuta con lo que toca.',
        },
        {
          title: 'Acepta o deja fuera lo que se ejecuta',
          text: 'Cada elemento que se ejecuta necesita tu respuesta, y nada viene marcado: el silencio nunca es consentimiento. Los scripts se ejecutan solo con sus argumentos, con un límite de tiempo y sin tokens ni claves en su entorno.',
        },
        {
          title: 'Recibe una rama',
          text: 'Claudio escribe un commit en una rama nueva, con los hooks de git desactivados, y elimina el worktree. Tú fusionas la rama o abres una pull request.',
        },
        {
          title: 'Mantenlo al día',
          text: 'Una actualización se fusiona con los cambios que hiciste en los archivos del arnés, y un conflicto detiene la rama hasta que eliges. Un elemento que dejaste fuera sigue fuera hasta que cambie su contenido.',
        },
      ],
    },
    shared: {
      title: 'Qué escribe, y qué no',
      sharedTitle: 'Se escribe, en una rama propia',
      shared: [
        'AGENTS.md, y un CLAUDE.md que lo importa',
        'Los hooks, agentes, comandos y ajustes de .claude/',
        'Checks de calidad y workflows de CI',
        'harnessed.lock.json, que registra lo aplicado y lo que dejaste fuera',
      ],
      notSharedTitle: 'Nunca se escribe',
      notShared: [
        'Nada en tu copia de trabajo: la rama espera a que la fusiones',
        '.mcp.json, variables de entorno ni un apiKeyHelper en los ajustes de las herramientas',
        'Tokens ni claves, que nunca llegan a los scripts de un arnés',
        'Servidores MCP ni plugins, que los arneses no llevan',
      ],
      written: 'Un chat no puede aplicar un arnés: cada ruta que lo escribe rechaza el token de un chat. Los checks de un arnés también pueden verificar una orquestación.',
    },
    limits: {
      title: 'Límites',
      items: [
        { term: 'Dos destinos', text: 'Un arnés escribe para AGENTS.md y para Claude Code.' },
        { term: 'Un plan dura una hora', text: 'Un plan se guarda en memoria durante una hora y se pierde si Claudio se reinicia; se vuelve a hacer desde la biblioteca.' },
        { term: 'Starters', text: 'En el asistente de Nuevo proyecto, la revisión de un starter no puede dejar elementos fuera.' },
        { term: 'Bibliotecas', text: 'Como mucho veinte bibliotecas, y la pública no se puede quitar.' },
      ],
    },
    library: 'La biblioteca pública',
    next: 'Todas las funcionalidades',
  },
};
