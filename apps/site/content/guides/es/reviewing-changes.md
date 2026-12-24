---
title: Revisar los cambios
description: Lee lo que ha cambiado un chat, una tarea de una orquestación o una rama de integración, archivo a archivo o edición a edición, con el motivo de cada cambio.
order: 40
updated: 2026-12-24
group: work
---

Claudio tiene una pantalla para revisar lo que ha cambiado un agente sin salir de la app, sin abrir
un editor ni copiar un comando. Sirve para un chat, una tarea de una orquestación, la rama de
integración o la rama de una tarea del tablero. Solo lleva color lo que ha cambiado: la sintaxis va
apagada y cada línea cambiada lleva un carril fino.

## Abrir la pantalla de revisión

Las demás pantallas muestran un resumen compacto de los cambios. Desde ahí, pulsa **Revisar los
cambios**:

- **Un chat**: la pestaña **Cambios** del inspector.
- **Una tarea de una orquestación**: su panel de trabajo, en la página de la orquestación.
- **La rama de integración**: la tarjeta «Lo que cambia la rama de integración».
- **Una tarea del tablero**: los cambios de su rama, en la página de la tarea.

Mientras el agente trabaja, la pantalla dice «se actualiza solo».

## Resultado y Paso a paso

La pantalla tiene dos vistas, en «Qué ver».

- **Resultado** es el cambio neto respecto a la base de la rama, archivo a archivo. Necesita una rama
  con la que comparar: un chat con su propio worktree (como el que arranca **Trabajar en ella** desde
  una tarea), una tarea de orquestación con su worktree, la rama de una tarea o la de integración.
- **Paso a paso**, para un chat o una tarea de orquestación, repite en orden cada edición del agente
  (`Edit`, `Write` y similares) con su parche. Las lee de la transcripción, así que funciona también
  fuera de git.

Un chat que trabaja fuera de un worktree de git se abre en Paso a paso, y la pantalla explica por qué
no hay Resultado. Las ediciones de los subagentes de un chat no salen en Paso a paso.

## Elegir qué trabajo

En Resultado, el menú bajo el título («Qué trabajo») acota lo que comparas:

- **Todo el trabajo**: todo desde la base. Es la opción predeterminada.
- **Commits**: un commit de la rama.
- **Sin commit todavía**: lo que está en disco sin commit.

La cabecera muestra la rama, su base, los recuentos y una huella con un segmento por archivo.

## Lectura, Unificado o Lado a lado

Cada archivo se dibuja en uno de tres modos; `m` pasa de uno a otro.

- **Lectura**, el modo predeterminado: el archivo como queda. Lo nuevo lleva el carril, y lo quitado se pliega
  en una pastilla como `−2`; haz clic en ella, o pulsa `o`, para abrirlo.
- **Unificado**: el antes y el después intercalados, con los dos números de línea.
- **Lado a lado**: el antes y el después enfrentados. Necesita unos 1.100 píxeles de ancho para el
  diff, y no se ofrece para un archivo solo añadido o solo borrado, ni en el móvil.

El modo se recuerda en este navegador. Un diff de más de 5.000 líneas se muestra solo por bloques.

## Moverse por los archivos

El mapa de la izquierda lista los archivos por directorio, con su estado y su `+/−`, y marca lo que
no tiene commit y lo que Claude Code está editando ahora.

- **Visto** marca un archivo como revisado. Se guarda solo en este navegador, y un archivo que vuelve
  a cambiar deja de estar visto.
- El carril de bloques dibuja el archivo a escala, con una marca por bloque de cambios.

| Tecla | Qué hace |
| --- | --- |
| `j` / `k` | Bloque siguiente o anterior |
| `n` / `p` | Archivo siguiente o anterior |
| `v` | Marcar como visto y pasar al siguiente |
| `m` | Cambiar de modo |
| `o` | Abrir o plegar lo quitado del bloque |
| `[` | Mostrar u ocultar los archivos |
| `/` | Filtrar archivos |
| `←` / `→` | Paso anterior o siguiente, en Paso a paso |

## El porqué de cada cambio

- En Resultado, un archivo que editó un chat o una tarea lleva «Por qué ha cambiado este archivo»: lo
  que escribió el agente antes del último paso que lo tocó, con **Ver los pasos**. Si no explica el
  cambio, la línea lo dice.
- En Paso a paso, cada edición muestra «Lo que escribió Claude Code justo antes de esta edición», y
  **Ver en la conversación** abre el chat en ese punto. **Ver los pasos de** filtra por archivo, y
  **Ver cómo quedó** salta a ese archivo en Resultado.
- Un paso arriesgado lleva **Riesgo alto** o **Riesgo medio** con sus motivos, como **Irreversible**
  o **Fuera del directorio de trabajo**.

En el chat, los archivos que editó un paso aparecen debajo como chips que abren ese paso aquí.

## Comentarios de la pull request

Si la rama de integración o la de una tarea tiene una pull request (o merge request) abierta, sus
hilos de revisión de GitHub o GitLab aparecen junto a sus líneas. Puedes **Responder**, **Resolver**
o **Reabrir** cada hilo. Los resueltos salen plegados, y los de un commit anterior, como
desactualizados.

En la rama de una tarea también puedes escribir tu propia revisión:

1. Pulsa en una línea: su botón dice **Añadir una nota en la línea N**.
2. Escribe la nota, o pulsa **Sugerir un cambio** para proponer las líneas que la sustituyen, y
   después **Añadir a la revisión**. Solo la ves tú hasta que la envías.
3. En la página de la tarea, el bloque **Tu revisión** reúne las notas. Pulsa **Enviar revisión** y
   elige **Comentar** o, en GitLab, **Comentar y aprobar**.

No se ofrece pedir cambios; en GitHub, aprobar se hace en el propio GitHub (**Abrir en GitHub**).
**Atender con un agente**, en la página de la tarea, le pasa a un agente los hilos sin resolver.

En la rama de integración de una orquestación con la revisión activada, el mapa cuenta los hallazgos
de cada archivo.

## Qué puedes hacer desde aquí

La pantalla es de lectura: no prepara, revierte ni hace commits. Ofrece:

- **Copiar el parche** de todo el ámbito; por archivo, **Copiar la ruta** o **Copiar el diff de este
  archivo**.
- Volver al chat, a la tarea o a la orquestación para pedir un arreglo, interrumpir o mandar una
  pista ([chats](/es/guides/chats/), [orquestaciones](/es/guides/orchestrations/)).

La dirección guarda el archivo, el modo, el ámbito y el paso, así que un enlace abre la misma vista.
