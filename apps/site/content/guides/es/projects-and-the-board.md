---
title: Proyectos y el tablero
description: Convierte un directorio en proyecto, activa su tablero y sigue sus tareas por cinco columnas mientras los chats y las orquestaciones trabajan en ellas.
order: 60
updated: 2026-12-24
group: work
---

Un proyecto es un directorio que Claudio conoce, normalmente un repositorio git: agrupa sus chats, sus
worktrees y su coste. Si activas su módulo Tablero, además tiene un tablero de tareas, lo que el
proyecto necesita que se haga, repartido en cinco columnas fijas. Los chats y las orquestaciones que
trabajan en una tarea la van moviendo, pero la última palabra es tuya.

## Crear o importar un proyecto

1. Abre **Proyectos** y pulsa **Nuevo proyecto**.
2. Indica de dónde sale: un directorio local, una **URL de git** para clonar, o ningún directorio, y
   entonces se crea uno nuevo en el espacio de trabajo.
3. Elige una plantilla. **Simple** es un nombre y un directorio, sin módulos; **Software profesional**
   activa todos los módulos con un equipo de cuatro roles; **Biblioteca o paquete**, **Investigación o
   documentación** y **Personalizada** quedan en medio.
4. Revisa los módulos que ha preseleccionado la plantilla y el **Prefijo de clave** del resumen. Para
   harbor-api es `HA`, así que las tareas se llamarán `HA-1`, `HA-2`…
5. Pulsa **Crear proyecto**. **Proponer equipo, recursos y tareas** viene activado en todas las
   plantillas menos Simple: el asistente del proyecto lo lee y te propone un equipo y unas primeras
   tareas, que aceptas una a una. No se escribe nada hasta que aceptas.

La primera vez, la página de proyectos te sugiere los directorios con más chats. Un directorio
importado antes de que existieran los módulos los tiene todos desactivados.

## Módulos

Un proyecto tiene cuatro módulos: **Tablero**, **Equipo**, **Documentos** y **Memoria compartida**. Se
activan y desactivan en la pestaña **Ajustes** del proyecto, en **Módulos**. Desactivar uno lo oculta y
conserva sus datos; al volver a activarlo, todo reaparece. **Tablero**, **Equipo**, **Documentos** y
**Memoria** son pestañas de la página del proyecto que solo existen mientras su módulo está activado.
Del equipo se habla en [Un equipo de agentes](/es/guides/team-of-agents/).

## El tablero y sus columnas

Abre **Tareas** en la barra lateral, o la pestaña **Tablero** de un proyecto. Las columnas son
**Backlog**, **Por hacer**, **En curso**, **En revisión** y **Hecho**. Son fijas, igual que los tipos
(**Épica**, **Historia**, **Tarea**, **Bug**) y las prioridades (**Baja**, **Media**, **Alta**,
**Urgente**). No hay fechas, estimaciones ni sprints.

Una columna puede tener un límite, que se fija en la pestaña **Ajustes** del proyecto, en **Límites del
tablero**. Pasarse no está prohibido: el movimiento se hace y la columna avisa en color de aviso con
«Sobre el límite: 4 de 3». Las épicas nunca cuentan para el límite. **Hecho** enseña sus tarjetas más
recientes y termina en **Mostrar N más**.

Para mover una tarjeta, arrástrala. Con el teclado, Espacio la coge, las flechas la llevan, Espacio la
suelta y Escape la devuelve a su sitio. Una tarjeta abre su tarea en un panel junto al tablero; **Abrir
como página** le da una página propia.

### Tareas

Pulsa **Nueva tarea** (o `N`, o el `+` de una columna) y rellena tipo, título, descripción, columna,
prioridad, responsable, épica, hito, etiquetas y criterios de aceptación. Las relaciones (**Bloquea**,
**Bloqueada por**) se añaden cuando la tarea ya existe. La página de una tarea muestra además los chats
y orquestaciones que han trabajado en ella, los cambios de su rama con **Revisar los cambios**, y su
actividad y comentarios.

Otras formas de crear tareas:

- **Crear una tarea con este mensaje**, en el menú de un mensaje de chat, lo lleva a **Backlog**.
- **Sugerir tareas**, en el tablero, pide al asistente del proyecto que lo lea y proponga tareas, cada
  una con su motivo; solo se crean en **Backlog** las que incluyes.
- **Importar issues** trae issues de GitHub Issues, GitLab Issues o YouTrack, cuando la pestaña
  **Ajustes** del proyecto tiene un tracker en **Incidencias**.

## Filtros y vistas

La barra de herramientas tiene una búsqueda (`/` la enfoca) y un chip por filtro: **Tipo**,
**Prioridad**, **Etiqueta**, **Responsable**, **Épica** e **Hito**, y además **Proyecto** cuando el
selector de proyecto de la barra superior está en Todos los proyectos. Un chip activo lleva una ✕ para
quitarlo, y si nada coincide, el tablero ofrece **Quitar los filtros**.

Los filtros se guardan en la dirección, así que puedes compartir un tablero filtrado, y también en el
navegador, por proyecto: cuando vuelves, el tablero está como lo dejaste. Cada proyecto, y Todos los
proyectos, guarda los suyos.

El selector junto a la barra cambia la vista:

- **Tablero**, las columnas;
- **Lista**, las tareas agrupadas por columna, una por fila;
- **Hitos**, los hitos con su progreso, abiertos y cerrados, sin fechas.

Con Todos los proyectos, cada tarjeta dice de qué proyecto es y ninguna columna muestra límite.

## Trabajar en una tarea

**Trabajar en ella**, en la página de una tarea, abre las opciones de un chat nuevo y arranca un chat
sobre la tarea en su propio worktree, en la rama `claudio-task/<clave>`. No se puede con una épica ni
con una tarea en **Hecho**, y mientras un chat trabaja en ella el botón pasa a **Abrir su chat**.

A partir de ahí la tarea se mueve sola: a **En curso** cuando empieza un turno de su chat y a **En
revisión** cuando un turno termina bien. Esos movimientos siguen tres reglas: solo van hacia delante,
nunca sacan una tarea de **Hecho**, y si la has movido tú desde que empezó el turno, gana tu movimiento.

**Mover a Hecho** es tu aprobación; ningún agente lleva una tarea ahí. En un proyecto con el
alojamiento del código listo (`gh` o `glab` con sesión iniciada), una tarea en **En revisión** puede
usar **Abrir PR**: Claudio hace commit de lo pendiente, fusiona la rama predeterminada en la de la
tarea, la sube y abre la pull request. Cuando se fusiona, la tarea pasa sola a **Hecho**.

## Del tablero a una orquestación

1. Pulsa **Seleccionar** y elige las tareas. Las épicas, las tareas hechas y las de otro proyecto no se
   pueden elegir, y cada una dice por qué.
2. Pulsa **Orquestar**. Se abre el formulario de orquestación con un nodo por tarea, y el nodo de una
   tarea bloqueada espera al de la tarea que la bloquea.
3. Si una tarea que bloquea a otra se queda fuera de la selección, aparece un aviso antes de lanzar,
   porque el grafo no puede esperarla. Lanza como en
   [Lanzar una orquestación](/es/guides/orchestrations/#planificar-el-grafo).

Mientras un nodo trabaja, su tarjeta lleva la franja en directo y dice qué está haciendo el agente.
