---
title: Lanzar chats y orquestaciones según un horario
description: Arranca un chat o una orquestación según un horario, decide qué pasa si se solapan y entiende qué franjas se omiten y por qué.
order: 130
updated: 2026-12-24
group: work
---

Una programación arranca un chat o una orquestación según un horario: cada día laborable a las 09:00, cada lunes, cada 15 minutos. Claudio guarda el historial de cada franja, con lo que lanzó o con el motivo por el que no lanzó nada.

También explica el otro trabajo programado: los turnos que el agente de un chat se programa solo, dentro del proceso de Claude Code de ese chat.

## Crear una programación

1. Abre **Programaciones** en la barra lateral y pulsa **Nueva programación**. Si aún no tienes ninguna, la página ofrece **Plantillas** para empezar: **Cada mañana**, **Cada lunes**, **Cada 15 min**.
2. Ponle un **Nombre**.
3. En **Cuándo**, elige una **Repetición**: **Cada pocos minutos**, **Cada hora**, **Cada día**, **Cada día laborable**, **Cada semana**, **Cada mes** o **Expresión personalizada**, y rellena la hora y el minuto que pida.
4. Deja **Zona horaria** en **La zona horaria del servidor** o elige otra.
5. Decide **Si la última ejecución sigue en marcha** (lo ves más abajo).
6. En **Qué lanzar**, elige **Un chat** y escribe su **Prompt**, o **Una orquestación** con su **Objetivo** y sus **Tareas**. **A partir de una orquestación existente** rellena las tareas con un grafo que ya se ejecutó. Indica el **Directorio de trabajo**, el **Modelo** y el **Modo de permisos**.
7. Pulsa **Crear la programación**.

El asistente de Claudio también puede crear, cambiar o lanzar programaciones con las herramientas MCP de Claudio; lo tienes en [la guía del asistente y el MCP](/es/guides/assistant-and-mcp/).

## Leer el horario

La **Expresión cron** se construye con los campos de arriba; elige **Expresión personalizada** para escribir tú sus cinco campos (minuto, hora, día del mes, mes, día de la semana). Debajo, Claudio la traduce a palabras en el idioma de la página: `0 9 * * 1-5` se lee «A las 09:00, de lunes a viernes». También muestra las próximas veces que se disparará, en la zona elegida. Si la expresión no vale, dice «Esto no es una expresión cron válida».

Con **Cada mes**, un mes que no tenga el día elegido se omite.

## Si la última ejecución sigue en marcha

Puede llegar una franja mientras la ejecución anterior sigue trabajando. Tú eliges qué pasa:

- **Iniciar igualmente** (lo predeterminado): cada franja lanza su propia ejecución.
- **Omitir**: la franja no lanza nada y queda registrada como **Solapada**.
- **Encolar**: la franja espera y arranca cuando acaba la ejecución anterior. Solo espera una; una franja más reciente ocupa su lugar.

Si eliges una de las dos últimas, la tarjeta lo indica con **Omite solapes** o **Encola solapes**.

## Nadie aprueba permisos

Cuando se dispara una programación no hay nadie delante del teclado, así que se deniega cualquier permiso que su modo no permita ya. El modo predeterminado es **Aceptar ediciones**: las ediciones pasan y el resto de herramientas que necesitan aprobación se deniegan. Con **Preguntar** se deniega casi todo, y el formulario te avisa. Elige el modo que necesita la tarea: lo que permita se ejecutará sin nadie mirando.

## Historial y Ejecutar ahora

Cada tarjeta muestra el horario en palabras, la **Próxima ejecución** con su fecha y la **Última ejecución**. Su interruptor activa y desactiva la programación; mientras está desactivada, la tarjeta dice **En pausa: no se disparará hasta que la actives**. Al volver a activarla, el reloj empieza de cero: las horas en que estuvo apagada no cuentan como franjas perdidas.

**Historial de ejecuciones** lista cada franja con su **Resultado**: **Lanzada**, **Solapada**, **En cola**, **Omitida** o **Fallida**, con el motivo si no arrancó, y un enlace para **Abrir el chat** o **Abrir la orquestación**. **Ejecutar ahora** la lanza al momento, diga lo que diga el horario, y aparece como **Ejecutada a mano**. Al eliminar una programación se borra su historial; los chats y las orquestaciones que lanzó se conservan.

## Cuando Claudio no está en marcha

Las programaciones las dispara el propio servidor de Claudio. Si no está en marcha cuando le toca a una franja (la máquina está apagada o suspendida, o cerraste Claudio), esa franja queda como **Omitida** cuando Claudio vuelve, y no se lanza nada tarde. Una caída larga ocupa una sola fila.

En la app de escritorio, cerrar la ventana deja en marcha el servidor y el icono de la bandeja, así que las programaciones siguen disparándose. Salir de la app detiene el servidor, salvo que haya chats u orquestaciones en marcha y elijas **Seguir en segundo plano**; entonces el servidor se detiene dos minutos después de que acabe el último trabajo en marcha. Una programación activada no cuenta como trabajo en marcha.

## Límites, gasto y reglas de proyecto

- **Límites de uso.** Un chat programado que llega al límite de su cuenta pasa a otra cuenta o espera al reinicio, como cualquier chat, mientras **Cambiar al llegar al límite** esté activado. Más en [Cuentas y límites](/es/guides/accounts-and-limits/).
- **Tope de gasto diario.** Cuando el gasto de hoy llega al tope, cada franja se omite con ese motivo, y **Ejecutar ahora** se rechaza hasta medianoche o hasta que subas el tope. Lo explica [Gasto, uso y la máquina](/es/guides/spend-usage-and-machine/#poner-un-tope-de-gasto-diario).
- **Reglas de proyecto.** Si ninguna cuenta que permita la regla del proyecto tiene margen, la franja se omite y queda registrada; la siguiente se decide de nuevo.
- **Una máquina llena.** Un chat programado al que se le niega sitio (todas las ejecuciones ocupadas o poca memoria) espera hasta 30 minutos; después, su franja queda como **Fallida**.

## Turnos que un chat se programa solo

El agente de un chat puede programar sus propios turnos con la herramienta `CronCreate` de Claude Code, o el siguiente turno de un `/loop`. Claude Code guarda esos trabajos dentro del proceso del chat, y solo se disparan mientras ese proceso sigue vivo. Claudio los muestra en una barra encima del compositor, **Turnos programados**, con cada prompt, si va **Una vez**, es **Periódico** o es una **Reactivación del bucle**, y la próxima hora.

- Claudio mantiene vivo el proceso del chat para ellos hasta 24 horas después de tu último mensaje (`CLAUDIO_SCHEDULED_KEEP_MS`). Escribir en el chat lo amplía. Un turno programado para más tarde aparece como **Después del límite de actividad: puede no ejecutarse**.
- **Cancelar** le pide al agente que borre el trabajo, lo que cuesta un turno corto.
- La transcripción marca cada **Tarea programada ejecutada** o **Tarea programada perdida**.
- Los workers de una orquestación y las ejecuciones del flujo arrancan con `CLAUDE_CODE_DISABLE_CRON=1`, así que no pueden programar turnos.

Para algo a más de un día vista, usa una programación de la página **Programaciones**: arranca un chat nuevo a su hora y no deja ningún proceso esperando.
