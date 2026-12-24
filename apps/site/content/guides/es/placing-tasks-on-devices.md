---
title: Repartir tareas entre tus dispositivos
description: Deja que una orquestación ejecute parte de sus tareas en tus otros dispositivos, fija una tarea en uno y recupérala si ese dispositivo se apaga.
order: 100
updated: 2026-12-24
group: with-others
---

Una orquestación lanzada en un dispositivo tuyo puede ejecutar parte de sus tareas en otro: el sobremesa parado mientras el portátil va a tope, por ejemplo. Claudio elige el dispositivo con más hueco, le pasa la tarea y trae el resultado a la rama de la tarea aquí, donde el grafo sigue como si se hubiera ejecutado en local.

Viene desactivado y solo mueve tareas entre dispositivos de la misma persona. Los dispositivos de otras personas nunca ejecutan tus tareas.

## Qué necesitas

- Dos o más [dispositivos vinculados](/es/guides/people-and-devices/#vincular-otro-dispositivo-con-el-codigo-de-seis-cifras), encendidos y con versiones compatibles.
- El mismo repositorio añadido como proyecto en cada dispositivo, con un remoto `origin`. La rama viaja por `origin`; un proyecto cuyo remoto se llama de otra forma no se reparte.
- El motor **Grafo** con **Dar a cada tarea su propio worktree de git y su rama** activado. Los grafos **Workflow**, los grafos sin worktrees y las tareas con su propio directorio de trabajo se ejecutan siempre aquí.
- **El dispositivo que recibe tiene que aceptar tareas.** Cada dispositivo tiene un único ajuste de reparto, desactivado de forma predeterminada, que decide a la vez si reparte tareas y si las acepta. Todavía no hay interruptor en la aplicación: en el dispositivo que debe aceptarlas, envía `PUT /api/me/placement` con `{ "enabled": true }` a su propia API, con tu sesión (lo tienes en la [referencia de la API](/es/api/)). Otro dispositivo no puede cambiarlo por ti, y un chat tampoco.

## Elegir dónde se ejecutan las tareas de un grafo

1. Abre **Nueva orquestación**, elige **Grafo** como **Motor** y activa **Dar a cada tarea su propio worktree de git y su rama**.
2. En **Dónde se ejecutan las tareas**, elige **Solo aquí** o **En mis dispositivos**. Parte del ajuste de este dispositivo y se guarda con el grafo: al relanzarlo, reanudarlo o usarlo de plantilla, se mantiene.
3. Lanza el grafo.

**Dónde se ejecutan las tareas** solo aparece en un dispositivo vinculado que tenga al menos otro dispositivo.

## Cómo elige Claudio el dispositivo

Para cada tarea, Claudio compara este dispositivo con el resto. Uno solo es candidato si está encendido, atiende peticiones, tiene una versión compatible, tiene un clon del repositorio, acepta tareas y le quedan una plaza libre y 512 MiB de memoria libres. Su hueco es una puntuación hecha con las plazas libres, el margen de CPU y la memoria libre. Este dispositivo sale con ventaja, porque mover una tarea obliga a subir y traer la rama y a crear un worktree, así que solo se va si otro tiene claramente más hueco. Claudio pregunta a tres dispositivos como mucho.

Un proyecto cuyo `origin` puede leer cualquiera sin iniciar sesión nunca se reparte solo: el punto de partida de la tarea y su resultado se suben ahí (más abajo). Solo una tarea fijada lo manda a otro dispositivo.

## Fijar una tarea en un dispositivo

En el editor de la tarea, **Ejecutar en** ofrece **Automático**, **Este dispositivo** y cada uno de tus dispositivos; uno apagado aparece con «apagado» y no se puede elegir. Fijar es una condición: si ese dispositivo no puede con la tarea, la tarea falla y dice por qué, y nunca se va a otro. Un dispositivo lleno acepta la tarea fijada, que espera allí una plaza libre.

Fijar necesita el reparto activo para ese grafo: el ajuste de este dispositivo activado, o **En mis dispositivos** elegido al lanzar. Con **Solo aquí** y el ajuste desactivado, la tarea fijada falla diciendo que el reparto está desactivado.

## Seguir una tarea en otro dispositivo

Una tarea que se ha ido muestra la marca del dispositivo en su fila y en su nodo, con «Se ejecuta en» o, si está fijada, «Fijada en» y un candado. En el cuerpo de la tarea, el desplegable **Por qué** seguido del nombre del dispositivo dice en qué punto está («En marcha en …», «Terminada en …; trayendo aquí su resultado.») y cómo le fue a cada dispositivo: «Elegido», «menos hueco», «sin clon del repositorio», «sin hueco libre», «apagado», «no acepta tareas».

El chat de la tarea corre en el otro dispositivo. Ábrelo con el selector de dispositivos: allí la orquestación sale en la lista normal con «desde» y el nombre de este. El coste de la tarea cuenta en el total del grafo aquí y en el gasto del dispositivo que la ejecutó. Si detienes el grafo aquí, la tarea se detiene allí.

## Cuando un dispositivo se apaga

Si el dispositivo se apaga, se revoca o deja de responder a mitad de tarea, la tarea queda interrumpida: «Interrumpida · … se apagó a mitad de la tarea.» Claudio nunca la relanza por su cuenta, porque el dispositivo puede volver con el trabajo hecho, y las tareas que dependen de ella esperan. **Reintentar aquí** la ejecuta en este dispositivo, en su worktree, desde el mismo punto de partida.

Una tarea que falla del todo en el otro dispositivo falla también aquí, con el nombre del dispositivo en el motivo. Al reintentarla se vuelve a repartir.

## Qué pasa por tu remoto de git

Claudio sube el punto de partida de la tarea (el commit del que salió el grafo, con el trabajo de sus dependencias fusionado) a `refs/claudio/placement/<id>/base` en `origin`, y el otro dispositivo sube su resultado a `refs/claudio/placement/<id>/result`. Los dos refs se borran al terminar la tarea. No son ramas, así que ni un clon normal, ni la lista de ramas, ni la CI los ven. Claudio sube con tus propias credenciales de git y sin ejecutar hooks; los agentes nunca suben nada.

Borrar un ref no retira lo que apuntaba: un host puede seguir sirviendo un commit por su id durante mucho tiempo. Por eso una tarea sin fijar de un proyecto público se queda aquí, y fijarla publica su trabajo, commits sin subir incluidos.

Otros límites:

- Una tarea repartida se ejecuta con las guardas del dispositivo que la recibe, más lo que el grafo endurezca; un grafo nunca relaja las guardas de otro dispositivo.
- Un grafo lanzado por un chat, o desde otro dispositivo, nunca se reparte ni puede fijar tareas.
- Un dispositivo puede tener como mucho 8 grafos repartidos en marcha o esperando en otro.
- Se aplica el tope de gasto diario del dispositivo que recibe.
- El reparto se ha probado entre dispositivos de una misma máquina con un repositorio local, todavía no contra GitHub ni GitLab.

Sobre grafos y worktrees, mira [orquestaciones](/es/guides/orchestrations/).
