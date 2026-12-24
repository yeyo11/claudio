---
title: Trabajar en un chat
description: Sigue los pasos de un chat, responde a sus permisos, preguntas y planes, escríbele mientras trabaja, interrúmpelo y retómalo o crea un fork.
order: 20
updated: 2026-12-24
group: work
---

Un chat es una sesión de Claude Code que Claudio ejecuta por ti. Esta guía recorre su página: leer
el trabajo del agente, responderle, reconducirlo a mitad de turno y retomarlo más tarde. Para arrancar el primero, mira [Tu primer chat](/es/guides/getting-started/).

Lo que te pida el agente aparece también en las notificaciones de la campana y en el widget **En
marcha** de Inicio.

## Seguir el trabajo por pasos

La transcripción agrupa las llamadas a herramientas del agente en pasos sobre una línea de tiempo.
Mientras un paso está en curso dice qué hace («Leyendo `CHANGELOG.md`»), y al acabar, qué ha hecho
(«Ha leído 9 archivos · 1 min 40 s»). Solo se mueve el paso vivo; un fallo se queda en rojo. Abre un
paso para ver sus llamadas: un `Edit` muestra su diff, un `Read` el archivo numerado y un `Bash` el
comando y su salida.

- Un turno terminado se pliega en una sola línea, del estilo «Ha cambiado 3 archivos · 7 pasos,
  7 min». Haz clic para abrirlo otra vez. La respuesta del agente nunca se pliega.
- Una barra encima del cuadro lista los subagentes, comandos en segundo plano y workflows que están
  en marcha; cada fila abre su panel.
- La pestaña **Actividad** del inspector lista los comandos del turno.

Para ver una fila por llamada, cambia Ajustes → General → Apariencia → **Trabajo del
agente** a **Lista**. **Pasos** es el valor predeterminado, y la elección se guarda en cada navegador.

## Responder a una petición de permiso

Cuando una llamada necesita tu permiso, su paso dice «Esperando tu permiso» y la petición aparece
bajo la transcripción, con el comando o la ruta exactos que quiere usar:

- **Permitir** deja pasar esa llamada.
- **Permitir y …** aparece cuando el CLI propone algo que recordar junto al permiso, y lo nombra:
  «permitir siempre» una regla, «cambiar a» un modo de permisos o permitir un directorio.
- **Denegar** la rechaza. Antes, escribe el motivo en «¿Por qué no? (se envía al modelo al
  denegar)»: el modelo lo lee y puede buscar otro camino.

Una petición que nadie responde se deniega a los diez minutos. Un permiso sencillo también se
responde con **Permitir** o **Denegar** desde el panel de notificaciones, sin abrir el chat.

## Responder a una pregunta

Cuando el agente llama a `AskUserQuestion`, el panel dice «Claude Code te pregunta» y muestra sus
preguntas de una en una:

1. Elige una opción, o varias donde pone «elige las que quieras». **Otra respuesta…** admite tus
   propias palabras.
2. Muévete con **Siguiente** y **Anterior**, o pulsa **Omitir pregunta**.
3. Pulsa **Responder** cuando termines.

**Rechazar** rechaza todas, con un motivo opcional que lee el modelo.

## Revisar un plan

En el modo de permisos **Plan**, el agente propone antes de actuar. La petición dice «Plan listo para
revisar» y muestra el plan.

- **Aprobar** le deja empezar.
- **Aprobar y aceptar las ediciones** le deja empezar y editar archivos sin preguntar durante el
  resto de la sesión.
- **Seguir planificando** se lo devuelve. Escribe al lado qué debería cambiar; el modelo lo lee.

## Escribir mientras el agente trabaja

Mientras el agente trabaja, el cuadro dice «Deja un mensaje en cola…». Envíalo y queda como una
tarjeta encima del cuadro («Esperando a que acabe el turno»). El agente lo lee en su siguiente paso o al terminar el turno.

Desde la tarjeta puedes:

- **Enviar ahora**: terminar el turno actual para que el agente lea ya lo que espera.
- **Retirarlo al cuadro**, antes de que el agente lo lea, para editarlo.
- **Pasar a segundo plano y entregar**, cuando el mensaje espera detrás de un subagente o un comando
  que ocupa el turno: ese trabajo sigue en segundo plano y el agente lee tu mensaje ya. La otra
  salida es **Interrumpir el turno**, que termina ese trabajo.

Si un mensaje se pierde (el proceso se detuvo antes de leerlo), la tarjeta lo dice y **Devolverlo al
cuadro** te lo recupera. El borrador se guarda en este navegador siete días, y la flecha arriba en un cuadro vacío recupera tus últimos mensajes.

## Interrumpir o detener

- **Interrumpir** aparece junto a **Enviar** mientras el agente trabaja. Termina el turno y deja el
  chat abierto para tu siguiente mensaje. Escape en un cuadro vacío hace lo mismo.
- **Detener**, en el menú ⋯, mata el proceso del chat, y con él lo enviado y aún no leído. Después,
  el chat se puede reanudar.

## Cambiar el modelo o el modo de permisos

Los chips bajo el cuadro (modelo, modo, preset de herramientas, MCP) abren «Cómo se ejecuta este
chat».

1. Elige un modo en **Permisos**: **Preguntar**, **Aceptar ediciones**, **Plan**, **Automático**,
   **No preguntar** o **Sin comprobar permisos**.
2. Escribe un modelo en **Modelo** y pulsa **Aplicar**.

Los dos cambios se aplican al momento al proceso en marcha. El preset de herramientas se fija al
arrancar el chat; al reanudarlo puedes cambiarlo. El menú «+» junto al cuadro (**Añadir y
opciones**) adjunta archivos, lista los **Comandos y skills** y, con dos cuentas o más, pasa el chat
a otra **Cuenta** ([cuentas y límites](/es/guides/accounts-and-limits/)).

## Reanudar un chat

La página **Chats** lista todas las conversaciones de la máquina, también las que empezaron en una
terminal. Un chat que nada retiene se puede reanudar: el cuadro dice «Mensaje para reanudar…» y el
botón, **Reanudar**. Al enviarlo arranca una ejecución nueva de la misma sesión, con todo su
historial. Antes, los chips («Reanudar con») te dejan cambiar el modelo, el modo, el preset o la
selección de MCP.

Si Claudio se reinició mientras el chat trabajaba, un aviso lo dice, y **Reanudar** sigue donde se
cortó el turno.

Un chat abierto en una terminal es de solo lectura aquí, porque dos procesos no deben escribir en él.
Su aviso ofrece **Continuar en una copia**, que es un fork. El chat de una tarea de
orquestación en marcha recibe pistas desde la página de la orquestación
([orquestaciones](/es/guides/orchestrations/)).

## Crear un fork

Un fork es un chat nuevo con todo el historial de este; el original no cambia.

1. Abre el menú ⋯ y pulsa **Crear un fork**.
2. Escribe el primer mensaje de la copia. Sus chips («Crear fork con») fijan el modelo, el modo y las
   herramientas.
3. Pulsa **Crear un fork**.

La copia conserva las herramientas del original salvo que las cambies.
