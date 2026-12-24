---
title: Vigilar el gasto, el uso y la máquina
description: Mira cuánto cuestan tus chats, pon un tope al gasto del día, limita lo que puede gastar una ejecución y comprueba si la máquina admite otro chat.
order: 140
updated: 2026-12-24
group: safe
---

Claudio lleva tres tipos de cifras: lo que ha costado el trabajo, cuánto llevas del límite de uso de cada cuenta de Claude y lo que le queda a la máquina donde corre. Aquí verás dónde está cada una, qué topes puedes poner y qué pasa al alcanzarlos.

Cada coste es el que informa el CLI de Claude Code en cada ejecución. En una cuenta de suscripción es lo que costaría ese mismo uso en la API, no lo que pagas.

## Dónde están las cifras

- **Inicio**: las cifras **Gasto de hoy** y **Límite de 5 h**, y los widgets **Límites**, **Uso de hoy** y **Máquina**.
- **La barra de estado**: «hoy» con el coste del día, la cuenta en la que empiezan los chats nuevos con su límite y, si pones un tope diario, **tope diario** con el porcentaje gastado.
- **Uso**, en la barra lateral: el coste a lo largo del tiempo.
- **Cuentas**, en la barra lateral: las ventanas de uso de cada cuenta. Lo tienes en [Cuentas y límites](/es/guides/accounts-and-limits/#leer-el-uso).

## La página Uso

1. Abre **Uso** en la barra lateral.
2. Elige un **Rango**: **7 días**, **30 días** (el predeterminado), **90 días**, **Todo** o **Personalizado**, con **Desde** y **Hasta**.
3. Lee las cifras **Coste**, **Tokens** y **Chats**, y el **Día con más uso** o la **Semana con más uso**.
4. Bajo la gráfica, **Qué mostrar** cambia entre coste, tokens y chats, y **Agrupar por** entre **Día** y **Semana**. **Ver tabla** enseña las cifras en una tabla.
5. **Por proyecto** y **Por modelo** reparten el gasto.

Un coste cuenta el día en que acabó su ejecución, en la zona horaria del servidor, y las semanas empiezan en lunes. Un chat iniciado desde una terminal solo informa de tokens: su coste falta, no vale cero. Los costes registrados antes del 13 de noviembre de 2026 están inflados en las sesiones reanudadas.

## Poner un tope de gasto diario

El tope viene desactivado.

1. Abre **Ajustes**, luego **Ejecuciones y gasto** y la sección **Tope de gasto diario**.
2. Activa **Limitar el gasto diario**.
3. Escribe el **Tope por día, en USD** y pulsa **Guardar**.

El tope decide si puede empezar trabajo nuevo; nunca detiene lo que está en marcha. Cuando el gasto de hoy lo alcanza:

- El trabajo automático espera al día siguiente, que empieza a medianoche en la zona horaria del servidor: tareas de orquestaciones, ejecuciones del flujo y franjas de las programaciones.
- Un chat que inicias o en el que escribes te pregunta antes, con **Has alcanzado el tope de gasto diario**. **Enviar igualmente** sigue adelante y hoy no se te vuelve a preguntar por ese chat. Una orquestación que espera ofrece **Seguir hoy de todos modos**.
- Lo que ya estaba en marcha puede acabar por encima del tope, y el exceso se muestra.

Recibes un aviso al 75 % del tope y otro al alcanzarlo. La variable de entorno `CLAUDIO_DAILY_SPEND_CAP_USD` fija el tope en lugar de Ajustes, y un Claudio headless la necesita.

## Límites de coste de una ejecución

- **Orquestaciones**: cada tarea tiene **Límite de tiempo (minutos)** y **Límite de coste (USD)**, y **Límites predeterminados de cada tarea** los fija para todo el grafo. El límite de coste se pasa al CLI como `--max-budget-usd`, así que es el propio CLI el que corta la ejecución. Lo explica [Orquestaciones](/es/guides/orchestrations/).
- **Una tarea sin límite de tiempo** recibe 180 minutos (`CLAUDIO_TASK_MAX_MINUTES`; `0` lo desactiva).
- **Chats**: el formulario de **Nuevo chat** no tiene campo de presupuesto. Un chat iniciado con la [API REST](/es/api/) puede llevar `maxBudgetUsd`.

## Qué admite la máquina

Claudio arranca un proceso de Claude Code por chat, y cada uno puede lanzar compilaciones, tests o navegadores. Antes de empezar un chat, Claudio lee la memoria de la máquina y lo rechaza si:

- la memoria disponible baja de 2048 MB (`CLAUDIO_ADMIT_MEMORY_FLOOR_MB`), o
- la presión de memoria llega al 20 % o más (`CLAUDIO_ADMIT_MEMORY_PRESSURE`).

Una CPU ocupada nunca rechaza un chat. Una tarea de una orquestación rechazada espera a que haya memoria en vez de fallar, y si se rechaza el chat de una persona, las tareas le ceden la siguiente plaza libre durante 20 segundos.

El widget **Máquina** de Inicio muestra la **Memoria** libre sobre el total, la **Presión de memoria** como **Baja**, **Subiendo** o **Alta**, los **Chats nuevos** como **Admite chats** o **No admite chats** con la cifra que lo impide, y los chats en marcha con su memoria residente.

El otro límite es cuántos chats a la vez: **Ajustes**, **Ejecuciones y gasto**, sección **Ejecuciones**, campo **Ejecuciones a la vez** (8 de forma predeterminada, de 1 a 64). Por encima, un chat nuevo se rechaza y los workers de una orquestación esperan plaza.

Lo que un agente lanza dentro de su chat no tiene tope: la comprobación de memoria actúa antes de que empiece el chat, no mientras trabaja. Detener un chat también termina los procesos que lanzó.

## La máquina a lo largo del tiempo

Abre **Ajustes**, luego **Ejecuciones y gasto** y después **Máquina**. **Ahora** muestra la lectura actual. **Historial** dibuja **Memoria en uso**, **Presión** (memoria, CPU y disco, con la línea a partir de la cual no se inicia ningún chat) y **Carga, 1 minuto** frente al número de núcleos, en un **Periodo** de **1 hora**, **6 horas**, **24 horas** o **7 días**. **Chats por memoria** lista cada chat en marcha con sus procesos, su memoria y su tiempo de CPU.

El servidor lee la máquina una vez por minuto y guarda una semana; cada punto muestra el peor minuto de su tramo. Una máquina sin `/proc` no guarda lecturas y admite chats como si no faltara nada.

## Trabajo que sobrevive a un reinicio

Con los procesos aparcados, el proceso de Claude Code de cada chat corre aparte del servidor de Claudio. Un reinicio o una actualización del servidor lo deja en marcha y el siguiente arranque lo recupera, así que un turno a medias acaba en el mismo proceso. Vienen activados en el `.deb` de la app de escritorio y desactivados en el resto (el contenedor, la AppImage, una instalación desde el código); `CLAUDIO_PARKED_PROCESSES=on` los activa.

Sin ellos, un reinicio detiene los procesos de los chats, y un chat cortado a mitad de turno sigue en una ejecución nueva cuando Claudio vuelve. Un chat recuperado cuenta para **Ejecuciones a la vez** y para la comprobación de memoria como cualquier chat en marcha. En la app de escritorio, salir con **Detener todo y salir** detiene todos los chats para siempre, aparcados o no. Cómo sigue un chat tras un reinicio lo tienes en [Chats](/es/guides/chats/).
