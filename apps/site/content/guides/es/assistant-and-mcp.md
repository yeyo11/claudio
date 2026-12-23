---
title: Pregunta al asistente y deja que un chat maneje Claudio
description: Pregúntale al asistente de Claudio cómo va tu trabajo, aprueba cada cambio que haga y activa el servidor MCP de Claudio en cualquier chat para leerlo y manejarlo.
order: 120
updated: 2026-12-24
group: work
---

El asistente de Claudio es un chat que conoce Claudio. Responde a preguntas como "¿cómo va HARBOR-12?" o "¿cuánto he gastado hoy?" leyendo el propio Claudio, y puede cambiar cosas, pero solo cuando le das permiso para cada cambio.

Lo hace a través del servidor MCP propio de Claudio, que se llama `claudio`. Ese servidor también lo puedes activar en cualquier otro chat de Claude Code, de modo que un agente que trabaja en harbor-api puede consultar su tablero o lanzar una orquestación sin salir de la conversación.

## Pregúntale al asistente

1. Abre **Asistente** en la barra lateral, debajo de **Inicio**. En el móvil es la primera fila de **Más**. También lo tienes en la paleta de comandos.
2. Escribe una pregunta en el cuadro o elige una de las cuatro sugerencias de **Para empezar**: **Estado del tablero**, **Orquestaciones**, **Flujo y equipo** o **Uso y límites**. Una sugerencia solo rellena el cuadro.
3. Si tienes un proyecto seleccionado, el cuadro indica "Con harbor-api como contexto". Pulsa la × de al lado para preguntar por todo.
4. Los chips de modelo y esfuerzo abren las opciones del chat. El modelo es `sonnet` salvo que lo cambies.
5. Pulsa **Enviar**. La conversación se abre como un chat.

El saludo lo dibuja Claudio y no cuesta nada. El chat en sí es un chat normal de Claude Code: aparece en Chats con su primera pregunta, cuenta en Uso y puedes volver a él. Bajo las sugerencias, **Recientes** muestra las últimas conversaciones, y **Ver todas** abre Chats filtrado por ellas.

## Qué lee y qué te pregunta antes

Leer no necesita permiso. El asistente puede consultar tus proyectos, tableros y tareas con sus criterios e historial, hitos, orquestaciones con sus planes y plantillas, chats con su transcripción, el equipo y sus ejecuciones del flujo, el diario, los documentos, la memoria, el uso, las cuentas y las programaciones.

Cada cambio es una petición de permiso en el chat que enseña la herramienta y su entrada exacta. Tú pulsas **Permitir** o **Denegar**. No existe "permitir siempre": el siguiente cambio vuelve a preguntar. Si lo deniegas, o si nadie responde, todo queda como estaba. Los cambios que puede proponer son:

- crear, editar, mover y comentar tareas, y marcar sus criterios de aceptación;
- planificar, lanzar, detener, reanudar, verificar y relanzar orquestaciones, y reintentar, saltar o mandar una pista a una de sus tareas;
- iniciar, escribir, detener y reanudar chats, y hacerles un fork;
- crear, cambiar, ejecutar y eliminar programaciones;
- aceptar o descartar las propuestas del asistente de proyecto.

Lo que no puede hacer, respondas lo que respondas:

- mover una tarjeta a Hecho, que siempre es cosa tuya;
- cambiar ajustes, cuentas, permisos o seguridad;
- iniciar un chat o una orquestación con más de lo predeterminado en la app: ni modo de permisos, ni lista de herramientas, ni guardas propias;
- detener, interrumpir o escribir a su propio chat;
- ejecutar comandos, leer archivos del disco o navegar por la web. No tiene herramientas integradas, solo las de Claudio.

Cuando cambia una tarea, su historial lo registra a él como agente, no a ti.

## El asistente de proyecto es otra cosa

La cabecera de cada proyecto tiene su propio botón **Asistente**, que abre el **Asistente de proyecto**. Ese lee los archivos de un proyecto, solo en lectura, y te propone un equipo, recursos y las primeras tareas. Cada propuesta tiene su **Aceptar** y su **Descartar**, y no se escribe nada antes de aceptar. Lo tienes explicado en [Proyectos y el tablero](/es/guides/projects-and-the-board/).

## Activa el servidor de Claudio en cualquier chat

En un chat que ya está en marcha:

1. Abre el menú **+** del cuadro de mensaje.
2. Busca la fila **Claudio** ("Edita proyectos, tareas, chats y orquestaciones") y actívala.

Al iniciar un chat nuevo, reanudarlo o hacerle un fork, la misma opción es el interruptor **Servidor de Claudio** de sus opciones. La elección se mantiene en los procesos siguientes del chat.

Con el servidor activado, el chat tiene todas las herramientas de Claudio:

- **Las lecturas** van permitidas de antemano, así que nunca preguntan.
- **Los cambios** siguen el modo de permisos del chat, como cualquier otra herramienta MCP. En **Preguntar**, cada uno es una petición de permiso. Con **Sin comprobar permisos** se aplican sin preguntar, y la fila lo avisa bajo el interruptor. Es intencionado: el chat ya tiene su propio token para la API de Claudio, y el servidor no le da nada que ese token no permita.
- **Tus propias acciones sobre orquestaciones** pasan a estar disponibles en ese chat, y solo ahí: eliminar una orquestación, volver a integrar las ramas de sus tareas, subir su rama y abrir una pull request, aceptar una revisión bloqueada o incompleta, dejar que siga pasado el tope de gasto de hoy, enviar o descartar la propuesta del supervisor para un worker, quitar sus worktrees, guardar su workflow, y crear, cambiar o eliminar plantillas de orquestación. La API se las niega al asistente, a los workers y a cualquier chat que no tenga el interruptor activado.

El interruptor no aparece en el chat del propio asistente, que ya tiene el servidor, ni al iniciar un chat desde una tarea; ese chat puede activarlo cuando ya esté en marcha. Si ya tienes un servidor MCP propio llamado `claudio`, la fila te lo dice y no toca el tuyo.

El servidor solo habla con el Claudio que inició el chat, en la dirección de `CLAUDIO_API_URL` y con el token del propio chat. Cada cambio que hace queda como una fila en el [registro de auditoría](/es/guides/safety/#el-registro-de-auditoria), igual que cualquier otra escritura.

## Límites

- El asistente responde con lo que devuelve la API de Claudio. Una respuesta muy grande se recorta para que quepa, y al asistente se le dice cómo pedir la página siguiente.
- Ningún cambio va permitido de antemano, así que una serie larga de cambios supone una serie larga de peticiones de permiso.
- Con **Sin comprobar permisos** en un chat con el servidor activado, ese chat puede lanzar, detener y eliminar orquestaciones sin preguntar. Usa **Preguntar** en un chat que no estés vigilando.

Los controles del chat en los que se apoyan estos pasos, como los modos de permisos y el cuadro de mensaje, están en [Chats](/es/guides/chats/).
