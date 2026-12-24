---
title: Tu primer chat
description: Supera la primera pantalla, elige la carpeta en la que trabaja Claude Code y arranca un chat que puedes seguir, responder y retomar.
order: 10
updated: 2026-12-24
group: start
---

Esta guía te lleva de una instalación recién hecha a un chat en marcha: el asistente del primer
arranque, la carpeta del chat, la página Nuevo chat y la del propio chat. Si aún no tienes Claudio
instalado, empieza por la [página de instalación](/es/install/).

Claudio maneja Claude Code a través de su propio CLI, así que cada chat es una sesión real de Claude
Code: lee y escribe archivos en la carpeta que le indiques.

## Antes de empezar

Necesitas Claude Code y una cuenta de Claude.

- **La app de escritorio** ejecuta, como tu usuario, el `claude` que tengas en el `PATH`, con la
  sesión que ya tienes iniciada en `~/.claude`. Si `claude` te funciona en la terminal, ya está.
- **La imagen de Docker** lleva el CLI dentro, y la sesión la inicias desde el asistente.

La app de escritorio arranca los chats nuevos en el modo **Aceptar ediciones**: las ediciones se
aplican y lo demás que necesite permiso te lo pregunta. La imagen de Docker los
arranca en **Sin comprobar permisos**, porque el contenedor hace de frontera. El valor predeterminado
está en Ajustes → Ejecuciones y gasto → Ejecuciones → **Modo de permisos predeterminado**.

## El asistente de configuración

Al arrancar por primera vez, Claudio muestra un asistente en lugar de la app. Cada paso tiene
**Omitir**, y la cabecera tiene **Omitir la configuración**.

1. **Acceso** («Quién puede abrir Claudio»): **Ninguno** o **Token**. Con Ninguno, cualquiera que
   llegue al puerto puede usar Claudio: vale en tu ordenador, no en una red.
2. **Agentes** («Inicia sesión en tus agentes»): Claude Code con su estado. Si no tiene la sesión
   iniciada, pulsa **Iniciar sesión** y elige **Cuenta de Claude** (abres el enlace, apruebas y pegas
   el código que te enseña la página) o **Clave de API**. Una clave de API se cobra a su cuenta de la
   API, no a tu suscripción.
3. **Código y tareas**: GitHub, GitLab y YouTrack, todo opcional.
4. **Listo** («Claudio está listo»): un resumen de lo que has configurado. Pulsa **Empezar a usar
   Claudio**.

Terminado u omitido, el asistente no vuelve. Lo que configura sigue en Ajustes →
Acceso y seguridad, Ajustes → Claude Code y Ajustes → Conexiones.

## Elige la carpeta del proyecto

Claude Code lee y escribe en la carpeta del chat. Puedes importarla como proyecto o indicársela a un
solo chat.

**Importar un proyecto.** Un proyecto reúne los chats, los worktrees y los ajustes de una carpeta.
Si aún no tienes ninguno, Inicio dice **Aún no hay ningún proyecto**; pulsa **Importar tu primer
proyecto**.

1. En Proyectos, bajo «Empieza por los repositorios en los que ya trabajas», salen los repositorios
   donde más ha trabajado Claude Code. Pulsa **Importar** junto a uno, o **Nuevo proyecto**.
2. En el asistente del proyecto, elige **Local** y un **Directorio**, o una **URL de git** que se
   clona en el espacio de trabajo. Un directorio local vacío crea una carpeta nueva allí.
3. Elige una plantilla. **Simple** es un nombre y un directorio sin módulos, suficiente para chatear.
4. Pulsa **Crear proyecto**.

Los chats que ya se ejecutaron en esa carpeta, desde Claudio o desde una terminal, pasan al
proyecto. Mientras tengas un proyecto elegido en la barra superior, Nuevo chat arranca en su carpeta.

**O sáltate los proyectos.** En Nuevo chat puedes escribir cualquier ruta como **Directorio de
trabajo**. Si lo dejas vacío, el chat se ejecuta en la carpeta de trabajo del propio Claudio.

## Arranca el chat

1. Pulsa **Nuevo chat** en la barra superior (en el móvil, el botón con degradado de la barra de
   pestañas).
2. Escribe lo que quieres en el cuadro, o usa una sugerencia de **Para empezar**. Arrastra o pega
   archivos para adjuntarlos, y empieza con `/` para elegir un slash command o una skill.
3. La línea bajo el cuadro indica la carpeta del chat. Los chips de al lado (carpeta, modelo, modo
   de permisos) abren las opciones: **Directorio de trabajo**, **Modelo**, **Effort**, **Modo de permisos**, **Cuenta** (si tienes más de una), **Añadir al
   system prompt** y las herramientas. Si no tocas nada, valen los predeterminados.
4. Pulsa **Empezar**, o `Ctrl/⌘ Enter`. En esta página, Enter a secas hace un salto de línea.

Ojo con un interruptor de las opciones: «Responder desde el panel a las peticiones de permiso,
preguntas y planes». Viene activado; desactivado, se deniega todo lo que te preguntaría.

## Qué vas a ver

Claudio abre la página del chat, titulada con tu primer prompt.

- **La cabecera**: el título, una píldora con el estado (**Trabajando**, **Esperándote**,
  **Inactivo**) y el menú ⋯ con **Exportar Markdown**, **Crear un fork** y **Copiar el id del
  chat**.
- **La transcripción**: tu mensaje y, después, el trabajo del agente como pasos en una línea de
  tiempo, cada uno con sus llamadas a herramientas, y una línea con lo que hace el agente ahora.
- **Una petición para ti.** Cuando el agente necesita un permiso, te hace una pregunta o te propone
  un plan, la petición aparece bajo la transcripción y el chat pasa a **Esperándote**. La
  [guía de chats](/es/guides/chats/#responder-a-una-peticion-de-permiso) explica cada caso.
- **El cuadro** de abajo, con chips para el modelo, el modo de permisos, el preset de herramientas y
  MCP. Mientras el agente trabaja puedes seguir escribiendo: el mensaje espera su turno.
- **El inspector** en el borde derecho (en una ventana estrecha, tras **Mostrar detalles**), con
  **Resumen**, **Actividad**, **Cambios** y **Entorno**. Cambios lista los archivos que ha tocado el
  chat y lleva a [la pantalla de revisión](/es/guides/reviewing-changes/).

El chat sale en **En directo**, en la barra lateral, mientras trabaja, y luego en **Chats**. Puedes cerrar la pestaña: el chat sigue ejecutándose en el servidor.

## Si algo no aparece

- **«No se ha encontrado ningún agente»** en Inicio: Claudio busca Claude Code en tu `PATH`.
  Instálalo y Claudio lo detecta solo.
- **Claude Code no tiene la sesión iniciada**: iníciala desde Ajustes → Claude Code.
- **No sale la lista al escribir `/`**: sale del último chat arrancado en esa carpeta, así que una
  carpeta nueva no tiene. Un comando escrito entero funciona igual.

## Por dónde seguir

- [Chats](/es/guides/chats/): permisos, preguntas, planes, mensajes en cola, reanudar y crear un fork.
- [Revisar los cambios](/es/guides/reviewing-changes/): qué ha cambiado el chat, archivo por archivo.
- [Proyectos y el tablero](/es/guides/projects-and-the-board/): tareas, y chats que nacen de ellas.
- [Cuentas y límites](/es/guides/accounts-and-limits/): más de una cuenta de Claude.
