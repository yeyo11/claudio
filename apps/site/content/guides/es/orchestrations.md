---
title: Lanzar una orquestación
description: Reparte un objetivo en tareas, ejecútalas como agentes en paralelo, cada una en su worktree, comprueba la rama fusionada y abre una sola pull request.
order: 30
updated: 2026-12-24
group: work
---

Una orquestación es un grafo de tareas, cada una con su propio worker de Claude Code. Las de ramas
distintas del grafo avanzan a la vez, y la que depende de otra arranca con su resultado. Al final,
Claudio fusiona las ramas en una sola, puede comprobarla y revisarla, y te ofrece una pull request.

Abre **Orquestaciones** en la barra lateral y pulsa **Nueva orquestación**.

## Planificar el grafo

Con **Plan automático**, un agente planificador divide tu objetivo en tareas que editas antes de
lanzarlas. Con **Manual**, las escribes tú.

1. Escribe el **Objetivo**, por ejemplo "Limitar las peticiones al login de harbor-api".
2. Elige el **Directorio de trabajo** (un proyecto, o el espacio de trabajo del wrapper si lo dejas
   vacío) y, si quieres, un **Modelo**.
3. Ajusta el **Máximo de tareas** (5 de forma predeterminada, hasta 12) y pulsa **Generar el plan**.
   El planificador es un chat más: **seguir al agente** lo abre.
4. Las tareas del plan rellenan el formulario. **Volver a planificar** lo pide otra vez.

Los planes se guardan: los ya generados aparecen con **Cargar**, y uno perdido al cerrar una pestaña
no se paga dos veces.

### Editar el plan

Cada tarea tiene **Id**, **Nombre**, **Modelo**, **Prompt** y **Depende de**. **Añadir una tarea** suma
una y **Quitar la tarea** la elimina. Debajo de la lista, una línea como "3 etapas en serie · core →
web → docs" muestra la cadena de dependencias más larga, que marca cuánto dura la fase de tareas. Por
encima de cuatro etapas, una nota neutra sugiere cómo acortarla; nunca impide lanzar. Hay más
consejos, en inglés, en
[Writing an orchestration graph](https://github.com/yeyo11/claudio/blob/main/docs/orchestrations.md).

Revisa también la **Concurrencia** (3 agentes en paralelo) y los **Intentos por tarea** (2; después
decides tú). El motor, los worktrees, los permisos, los límites y la verificación están en **Opciones
avanzadas**. **Lanzar N tareas** pone el grafo en marcha y
**Guardar como plantilla** lo guarda para otro objetivo.

## Etapas y motor

El motor **Grafo** ejecuta cada tarea como un proceso propio de Claude Code; el motor **Workflow**,
como subagentes de una sola sesión. Este último es más barato, pero todas las tareas trabajan en el
directorio del proyecto sin worktrees, así que encaja con tareas que leen, analizan o revisan.

En la página del grafo, **Pasos** lo sigue por etapas, integración, verificación, síntesis y pull
request; **Grafo** lo muestra como tablero por etapas. El nombre de una tarea abre su chat al lado, y
**Enviar una pista** añade una línea a lo que hace un worker sin detenerlo.

## Un worktree por tarea

**Dar a cada tarea su propio worktree de git y su rama** viene activado con el motor de grafo: los
workers no se pisan ni tocan el checkout desde el que se ejecuta Claudio. El directorio tiene que ser
un repositorio git.

Cuando todas las tareas terminan, sus ramas se fusionan en una rama de integración,
`claudio/<nombre>-<id>`; si hay conflictos, se encarga un agente integrador. Después, **Quitar los
worktrees** borra los directorios y conserva todas las ramas.

## La verificación y el agente de arreglo

**Verificar la rama de integración** viene desactivado, y solo aparece con el motor de grafo y los
worktrees activados. Los workers pasan el typecheck y los tests unitarios; lo lento se ejecuta una sola
vez aquí, sobre la rama fusionada.

1. En **Comprobaciones**, escribe un comando por línea; se ejecutan en orden. Una línea que empieza
   por `& ` va a la vez que la de arriba.
2. El **Paso de instalación** es **Detectado por el lockfile** (pnpm, npm o yarn), o bien **Un
   comando propio** o **Ninguno**.
3. **Lanzar un agente que arregle lo que falle** viene activado, con 2 **Intentos del agente** por
   comando que falla. Puedes elegir el **Modelo del agente** y un **Límite de coste del agente (USD)**.
4. **Hacer fallar el grafo si fallan las comprobaciones** viene desactivado: los fallos solo se
   informan. Si lo activas, el grafo termina como fallido y no se ofrece pull request.

## La puerta de revisión

**Revisar la rama integrada antes de que pueda pasar** está dentro de la verificación y viene
desactivado. Cuando las comprobaciones pasan, unos revisores leen el diff de la rama de integración
mirando corrección (siempre), pruebas, seguridad (**Automática**, **Siempre** o **Desactivada**) y
convenciones. Un verificador aparte revisa cada hallazgo crítico o alto, y solo bloquea uno así si queda
confirmado o dudoso; el resto es informativo.

Una revisión bloqueante pasa a un agente de arreglo y se repiten comprobaciones y revisión, hasta 2
**Rondas de arreglo**. El **Presupuesto de la revisión (US$)** es de 5 para toda la puerta y el
**Presupuesto por ejecución (US$)**, de 1; los revisores usan tu cuenta.

Si no pasa, retiene la pull request. La tarjeta de verificación ofrece **Reintentar
la revisión** o **Aceptar de todos modos** con un motivo por escrito, que un commit nuevo anula. Una
revisión que no pudo terminar solo se acepta tras un reintento que también acabe incompleto.

## La pull request final

Con la integración fusionada y las comprobaciones terminadas, la tarjeta de integración ofrece
**Subir y abrir la PR** (MR en GitLab). Claudio sube la rama a origin y abre la petición con el CLI
`gh` o `glab` con sesión en esa máquina, siempre porque lo pides tú. La sección **Alojamiento del
código** de la pestaña **Ajustes** del proyecto dice si está listo.

Después Claudio la sigue: su CI, **Arreglar los checks** (nada se sube hasta que pulsas **Subir el
arreglo**) y una tarjeta para elegir el método y fusionar. Para leer antes el diff, mira
[Revisar los cambios](/es/guides/reviewing-changes/).

## Si una tarea falla o Claudio se reinicia

Una tarea que agota sus intentos te deja el grafo esperando. Su tarjeta ofrece **Reintentar** (otra
ejecución del mismo chat, avisado de lo que falló), **Reintento limpio** (un chat nuevo en un worktree
nuevo desde el commit base) y **Descartar la rama** (se abandona con todo lo que depende de ella).

Un reinicio no detiene un grafo: las tareas interrumpidas siguen en sus chats cuando Claudio vuelve, y
un workflow se reanuda desde su caché. Uno que ya estaba integrando o escribiendo la síntesis espera a
que pulses **Reanudar**. Un grafo terminado puede **Repetir** una tarea con lo que depende de ella, o
**Editar y relanzar** como orquestación nueva.

También puedes lanzarlo desde el tablero:
[Proyectos y el tablero](/es/guides/projects-and-the-board/#del-tablero-a-una-orquestacion).
