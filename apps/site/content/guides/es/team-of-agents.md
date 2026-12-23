---
title: Un equipo de agentes en el tablero
description: Dale a un proyecto un equipo de agentes de Claude Code y activa el flujo por columna para que refinen, implementen y verifiquen mientras tú apruebas.
order: 70
updated: 2026-12-24
group: work
---

Con el módulo Equipo activado, un proyecto tiene un equipo de agentes con roles como Product Owner,
Arquitecto, Desarrollador o QA. Con el **flujo por columna** activado, una tarjeta que
entra en una columna pone en marcha al rol que responde de ella: el Product Owner la refina, el
Desarrollador la implementa y QA la verifica. Los agentes mueven tarjetas, pero solo tú pasas una a
Hecho, y nada de lo que aprenden queda escrito sin tu visto bueno.

El flujo necesita los módulos **Equipo** y **Tablero** activados (pestaña **Ajustes** del proyecto); el
tablero se explica en [Proyectos y el tablero](/es/guides/projects-and-the-board/).

## Montar el equipo

Abre la pestaña **Equipo** del proyecto. Un equipo vacío te da tres opciones:

- **Usar el de la plantilla**: los roles de la plantilla. Software profesional trae
  Product Owner, Arquitecto, Desarrollador y QA; Investigación o documentación trae Investigador,
  Redactor técnico y Revisor.
- **Pedir propuesta**: el asistente lee el proyecto y propone un equipo.
- **Añadir miembro**: un rol, su modelo y su archivo de agente.

Cada miembro es un archivo de agente en `.claude/agents/` más su rol, su modelo, su
**Responsabilidad**, las rutas de **Puede escribir en** y sus **Comandos de shell**. El archivo
es tuyo: Claudio solo escribe uno donde no lo hay, y nunca sobrescribe uno que hayas editado (el
miembro lo indica con "archivo editado"). **Más roles** añade los opcionales de la plantilla, como el
Cazador de fallos silenciosos.

Con el equipo de la plantilla, cada columna recibe su rol y el flujo queda desactivado.

## Activar el flujo

1. En la pestaña **Equipo**, pasa a **Flujo**.
2. En **Quién responde de cada columna**, revisa el rol de cada una.
3. Activa **Flujo automático** y pulsa **Guardar el flujo**.
4. Si ya hay tarjetas esperando en columnas con responsable, Claudio te pregunta. **Ponerlas en
   marcha** encola una ejecución por tarjeta, en el orden del tablero; **Solo las nuevas** las deja
   quietas.

Desactivar el flujo, Equipo o Tablero vacía la cola y detiene lo que esté en marcha.

## Qué pasa en cada columna

| Columna | Quién actúa | Qué hace | Si termina bien |
| --- | --- | --- | --- |
| **Backlog** | Product Owner | Completa la descripción y los criterios de aceptación | La pasa a **Por hacer** |
| **Por hacer** | Product Owner | Comprueba que nada la bloquea | Se queda: la mueves tú o la orquestas |
| **En curso** | Desarrollador | Implementa en el worktree de la tarea, en `claudio-task/<clave>` | La pasa a **En revisión** |
| **En revisión** | QA | Comprueba cada criterio contra el worktree | Espera tu aprobación |
| **Hecho** | Tú | Nadie más mueve una tarjeta aquí | |

Una ejecución empieza cuando una tarjeta entra en una columna: la mueves tú, es nueva o el flujo la
pasa al siguiente rol. Si la mueve un chat o una orquestación que trabaja en ella, no arranca nada, y
las épicas nunca se ejecutan.

El Arquitecto no responde de ninguna columna: se le consulta desde un chat. La tarjeta muestra el rol
y su paso: Refinando, Comprobando, Implementando, Verificando.

## Qué es automático y qué te toca a ti

Automático:

- arrancar al rol de cada columna, hasta el límite de ejecuciones a la vez;
- los movimientos de la tabla;
- devolver una tarjeta: si QA encuentra un criterio sin cumplir, la tarjeta vuelve a **En curso** con
  su comentario y se reanuda el mismo chat del Desarrollador. La tarjeta muestra "rebote 1 de 3".

Te toca a ti:

- activar el flujo y poner en marcha las tarjetas que ya esperaban;
- todo paso a **Hecho**: **Aprobar y pasar a Hecho**, o **Aprobar y abrir PR** en un proyecto con el
  alojamiento del código listo, que sube la rama y abre la pull request. Al fusionarla, la tarjeta pasa
  a Hecho;
- una tarjeta sin rebotes, que te espera con **Aprobar y pasar a Hecho** y **Volver a En curso**;
- un criterio que ninguna ejecución puede cumplir (abrir una pull request, por ejemplo), que QA te deja
  para que lo compruebes;
- reintentar una ejecución fallida con **Reintentar**;
- cada propuesta de memoria.

Tu movimiento siempre gana: empieza otra ronda y pone a cero los rebotes. Ninguna ejecución puede
hacer `git push`; la única subida es la de Claudio, tras tu aprobación.

## Límites y gasto

El flujo gasta por su cuenta, así que su tarjeta **Límites** tiene tres ajustes:

- **Rebotes como máximo**: 3 si el equipo viene de la plantilla, hasta 20.
- **Ejecuciones a la vez** en el proyecto: 2 de forma predeterminada, de 1 a 10.
- **Coste por ejecución**: vacío (sin límite) de forma predeterminada. Si una ejecución lo alcanza,
  el CLI la para, falla y lo dice en su tarjeta.

**Dos rondas sin mejora** vigila una tarjeta que QA devuelve dos veces con los mismos criterios sin
cumplir: **Observar** (lo predeterminado) solo lo anota, **Parar** hace que te espere y
**Desactivado** no hace nada.

## Memoria, diario y lecciones

Los miembros no tienen memoria propia. Una ejecución puede proponer una entrada para `CLAUDE.md`, la
memoria del CLI o el diario del proyecto, y la propuesta espera en **Propuestas**, en la pestaña
**Memoria**, hasta que la apruebas, la editas o la descartas. El diario recoge las tareas que llegan a
Hecho y las decisiones que añades, y cada ejecución recibe sus entradas más recientes.

Las lecciones salen de tus correcciones ("no, usa pnpm"). Buscarlas viene desactivado: activa el punto
de decisión **Buscar lecciones en tus correcciones** en Ajustes → **Decisiones** → **Puntos de
decisión**, o usa **Buscar lecciones** en el menú de un chat. Cada lección espera en la pestaña
Memoria y, cuando la apruebas, las ejecuciones del proyecto la reciben.

## Ejecuciones fallidas y reinicios

Una ejecución fallida no mueve nada. Su tarjeta explica el motivo (llegó al límite de coste, ninguna
cuenta tenía cupo, se detuvo su chat) y ofrece **Reintentar** mientras la tarjeta siga en
esa columna. La sección **Actividad** de la pestaña Equipo lista todas las ejecuciones, con filtros
para en marcha, fallidas y devueltas.

Una ejecución cortada por un reinicio sigue en su chat, como mucho dos veces. Si topa con un límite de
uso, pasa a una cuenta con cupo o espera al restablecimiento.
