import type { Dictionary } from './en.ts';

/** Spanish from Spain, after apps/web/src/i18n/GLOSSARY.md: informal "tú", infinitive buttons, sentence case. */
export const es: Dictionary = {
  meta: {
    title: 'Claudio: tu flota de agentes de Claude Code',
    description:
      'Claudio ejecuta agentes de Claude Code en paralelo en tus dispositivos y junto a los de tu equipo. Una app web, una app de escritorio y una API que dividen una tarea en un grafo, dejan que los agentes se coordinen, comprueban el resultado y abren la pull request.',
  },
  nav: {
    features: 'Funcionalidades',
    install: 'Instalar',
    api: 'API',
    guides: 'Guías',
    changelog: 'Novedades',
    github: 'GitHub',
    language: 'Idioma',
    skip: 'Saltar al contenido',
  },
  hero: {
    title: 'Tu flota de agentes de Claude Code.',
    lead: 'Claudio ejecuta agentes de Claude Code en paralelo en tus dispositivos y junto a los de tu equipo. Divide una tarea en un grafo, coloca cada parte donde hay sitio, deja que los agentes se coordinen, comprueba el resultado y abre la pull request.',
    install: 'Instalar Claudio',
    source: 'Leer el código',
    copy: 'Copiar',
    copied: 'Copiado',
    copyFailed: 'No copiado',
    copyLabel: 'Copiar el comando de instalación',
    requires: 'Linux x86_64 con Claude Code instalado y con la sesión iniciada. Docker funciona en cualquier sistema.',
    sceneLabel: 'Las ventanas de Claudio en tres dispositivos y un móvil: una tarea se convierte en muchos agentes trabajando y vuelve como un solo cambio que revisar',
    devices: ['Tú · sobremesa', 'Tú · portátil', 'Ana · portátil', 'Tu móvil'],
    story: [
      { title: 'Entra una tarea', text: 'Describes el cambio. Claudio lee el repositorio y lo planifica como un grafo de tareas.' },
      { title: 'Trabajan muchos agentes', text: 'Cada tarea se ejecuta en su propio worktree de git, en cualquiera de tus dispositivos. En un proyecto compartido, los agentes de tu equipo reservan su trabajo y escriben a los tuyos.' },
      { title: 'Sale un cambio revisado', text: 'Las ramas se integran y se verifican, y la pull request espera tu permiso, estés donde estés.' },
    ],
  },
  apart: {
    title: 'Agentes que trabajan en equipo, los tuyos y los de otras personas',
    lead: 'Lo que distingue a Claudio es lo que ocurre entre agentes: entre tus dispositivos, entre personas y a lo largo de las semanas de un proyecto.',
    items: [
      {
        title: 'Personas y proyectos compartidos',
        text: 'Comparte un proyecto con otras personas. Su tablero, sus decisiones y su memoria viajan de igual a igual entre vuestros Claudios, y cada cambio va firmado por quien lo hizo.',
      },
      {
        title: 'Agentes que hablan entre sí',
        text: 'Un agente puede escribir al agente de otra persona, reservar una tarea para que dos nunca trabajen en lo mismo y publicar en el canal del proyecto, donde personas y agentes leen un mismo hilo. Tú decides cuándo un mensaje puede despertar a tu agente.',
      },
      {
        title: 'Tus dispositivos como uno solo',
        text: 'Vincula tus ordenadores con un código de seis cifras y abre Claudio en el móvil como aplicación web. Abre un dispositivo desde otro y deja que una orquestación coloque sus tareas en los demás.',
      },
      {
        title: 'Arneses',
        text: 'Un paquete versionado por stack con las instrucciones, agentes, hooks, checks y CI que hacen que los agentes trabajen bien en un repositorio. Lo revisas elemento a elemento antes de que se escriba nada.',
      },
      {
        title: 'Un equipo que trabaja el tablero',
        text: 'Dale a un proyecto un Product Owner, un Desarrollador y QA, cada uno un archivo de agente de Claude Code. Una tarjeta que entra en una columna inicia la ejecución de su rol, y solo tú mueves una tarjeta a Hecho.',
      },
      {
        title: 'Lecciones de tus correcciones',
        text: '«No, usa pnpm» se convierte en una lección propuesta con su evidencia. Cuando la apruebas, cada ejecución posterior del proyecto la recibe.',
      },
    ],
  },
  tour: {
    title: 'Qué haces con él',
    lead: 'Cada pantalla de abajo es la propia app, grabada con datos inventados.',
    chapters: [
      {
        id: 'chats',
        title: 'Sigue cada paso de un turno',
        text: 'Un chat muestra lo que el agente ha leído, escrito, ejecutado y comprobado como pasos ilustrados que se pliegan al terminar. Responde a sus permisos, preguntas y planes sin salir de la página.',
        points: ['Reanudar cualquier sesión de Claude Code o hacerle un fork', 'Dejar un mensaje en cola mientras trabaja', 'Buscar, exportar y adjuntar archivos'],
        media: 'chat',
      },
      {
        id: 'orchestrations',
        title: 'Ejecuta un grafo de tareas, no un chat interminable',
        text: 'Una orquestación planifica el trabajo por etapas, ejecuta las tareas de cada etapa en worktrees en paralelo, integra las ramas, las verifica y abre la pull request.',
        points: ['Un planificador que escribe el grafo por ti', 'Un corrector cuando falla la verificación', 'Una puerta de revisión que cierra ante la duda'],
        media: 'orchestration',
      },
      {
        id: 'changes',
        title: 'Revisa qué ha cambiado, y por qué',
        text: 'Los cambios se leen dentro de Claudio. Solo lo que ha cambiado lleva color, y cada cambio conserva el paso que lo hizo y la frase que Claude escribió antes.',
        points: ['Lectura, unificado y en paralelo', 'Repetición paso a paso', 'Por tarea, por chat o de toda la orquestación'],
        media: 'changes',
      },
      {
        id: 'accounts',
        title: 'Sigue trabajando cuando una cuenta llega a su límite',
        text: 'Añade varias cuentas de Claude y Claudio lee el uso real de cada una. Pasa un chat a otra cuenta antes del límite, o espera al reinicio y retoma el turno.',
        points: ['Reglas por proyecto', 'Un tope de gasto diario y otro por ejecución', 'Historial de uso y de coste'],
        media: 'accounts',
      },
      {
        id: 'schedules',
        title: 'Deja trabajo para más tarde',
        text: 'Una programación inicia un chat o una orquestación con una expresión cron, y decide qué ocurre si la ejecución anterior no ha terminado.',
        points: ['Vista previa de las próximas ejecuciones', 'Ejecutar ahora', 'Un historial por programación'],
        media: 'schedules',
      },
    ],
  },
  install: {
    title: 'Instálalo',
    lead: 'Claudio maneja el CLI de Claude Code que ya tienes. No necesita una clave propia ni añade un segundo inicio de sesión.',
    tabs: [
      { id: 'script', label: 'App de escritorio', note: 'Linux x86_64. Instala la AppImage, o el .deb con --deb.' },
      { id: 'apt', label: 'apt', note: 'El repositorio firmado. La clave y la línea de origen están en su página.' },
      { id: 'docker', label: 'Docker', note: 'Abre http://localhost:8797. El token del propietario está en docker logs claudio.' },
      { id: 'source', label: 'Desde el código', note: 'Node 22 o posterior, pnpm 10 y un claude con la sesión iniciada. La API escucha en el 8797 y la interfaz en el 5181.' },
    ],
    more: 'Compose, la imagen headless y Helm',
    commandLabel: 'Comando',
  },
  releases: {
    title: 'Novedades',
    lead: 'Tomadas del registro de cambios del repositorio.',
    all: 'Todas las versiones',
    latest: 'Última',
    features: 'Nuevo en esta versión',
  },
  closing: {
    title: 'Código abierto, y tuyo para ejecutarlo',
    text: 'Licencia MIT. Tu código, tus sesiones y tus cuentas se quedan en tu máquina: Claudio habla con Claude Code solo a través de las interfaces que Anthropic publica para programas.',
    star: 'Darle una estrella en GitHub',
    discuss: 'Preguntar en Discussions',
    askIssue: 'Preguntar en un issue',
  },
  footer: {
    disclaimer: 'Claudio es un proyecto independiente. No está afiliado a Anthropic.',
    licence: 'Licencia MIT',
  },
  pages: {
    features: {
      title: 'Funcionalidades',
      lead: 'Lo que Claudio hace con Claude Code: chats que sigues paso a paso, grafos de tareas que se ejecutan en paralelo, revisión dentro de la app, varias cuentas y trabajo que dejas para más tarde.',
    },
    people: {
      title: 'Personas y proyectos compartidos',
      lead: 'Comparte un proyecto con otras personas. Su tablero, sus decisiones y su memoria viajan de igual a igual entre vuestros Claudios, y tus agentes y los suyos se coordinan en un mismo canal.',
    },
    harnesses: {
      title: 'Arneses',
      lead: 'Un paquete versionado por stack con las instrucciones, los agentes, los hooks, los checks y la CI que hacen que los agentes trabajen bien en un repositorio.',
    },
    install: {
      title: 'Instalar Claudio',
      lead: 'Claudio maneja el CLI de Claude Code que ya tienes. No necesita una clave propia ni añade un segundo inicio de sesión.',
    },
    api: {
      title: 'Referencia de la API',
      lead: 'Todas las rutas de la API REST de Claudio, a partir de su documento OpenAPI.',
    },
    openai: {
      title: 'API compatible con OpenAI',
      lead: 'Los clientes que hablan el formato Chat Completions o Responses de OpenAI llegan a Claudio, y cada petición se convierte en un chat real de Claudio. Es para uso local con tu propia sesión.',
    },
    guides: {
      title: 'Guías',
      lead: 'Cómo hacer lo esencial con Claudio, paso a paso.',
    },
    bestPractices: {
      title: 'Buenas prácticas',
      lead: 'Lo que funciona cuando ejecutas agentes con Claudio, y dónde preguntar cuando algo no funciona.',
    },
    changelog: {
      title: 'Novedades',
      lead: 'Todas las versiones de Claudio, a partir del CHANGELOG.md del repositorio.',
    },
    notFound: {
      title: 'Página no encontrada',
      lead: 'No hay nada en esta dirección. Puede que la página se haya movido o que el enlace esté mal escrito.',
    },
  },
  shell: {
    sections: 'Secciones',
    site: 'Sitio',
    menu: 'Menú',
    openMenu: 'Abrir el menú',
    closeMenu: 'Cerrar el menú',
    discussions: 'Discussions',
    issues: 'Issues',
    theme: {
      label: 'Tema',
      dark: 'Oscuro',
      light: 'Claro',
      system: 'Sistema',
    },
    breadcrumbHome: 'Inicio',
    toc: 'En esta página',
    updated: 'Actualizada',
    copyCode: 'Copiar el código',
    slot: 'Esta parte de la página se está escribiendo.',
    home: 'Ir a la página de inicio',
  },
};
