---
title: Personas, dispositivos y proyectos compartidos
description: Vincula tus instalaciones de Claudio como un solo conjunto de dispositivos, comparte el tablero de un proyecto con otras personas y gestiona sus miembros.
order: 80
updated: 2026-12-24
group: with-others
---

Cada instalación de Claudio es un dispositivo. Te creas en uno, vinculas los demás y se reconocen sin pegar nada: abres las páginas de uno desde otro, ves todos sus chats juntos y tu configuración de Claude Code te sigue. Además puedes compartir el tablero de un proyecto con otras personas, cada una con su clon y su Claudio.

Todo funciona con `claudio-mesh`, que viene con Claudio. Vincular y compartir se firman con tu **clave personal**, y cada firma espera tu confirmación en pantalla.

## Antes de empezar

El `.deb` y la AppImage de escritorio y la imagen de Docker ya traen `claudio-mesh`. Desde el código, hay que compilarlo e indicarlo con `CLAUDIO_MESH_BIN`, y dar al almacén una clave en `CLAUDIO_SECRET_KEY`. Los binarios de Linux arm64 y macOS arm64 solo se publican sueltos en la release, sin paquete. Si falta algo, **Tú** en la barra lateral aparece **no disponible** y su página dice por qué, con **Volver a comprobar** cuando sirve.

## Crearte en el primer dispositivo

1. Abre **Tú** y elige **Crearme aquí**.
2. Rellena **Tu nombre** y **Nombre de este dispositivo**, y pulsa **Crear**.
3. En **Guarda tu archivo de recuperación**, escribe una frase de paso de 12 caracteres como mínimo, elige **Descargar el archivo** y confirma con **Crear el archivo**.

Claudio no guarda copia de `claudio-recovery.json`. Si pierdes todos tus dispositivos, es tu única vuelta: **Recuperar con un archivo** en una instalación nueva.

## Vincular otro dispositivo con el código de seis cifras

1. En un dispositivo que tenga tu clave personal, abre **Tú** y elige **Vincular un dispositivo**. Verás un QR, **Copiar el código** y una cuenta atrás.
2. En el dispositivo nuevo, en **Tú**, elige **Vincular a mi otro Claudio**, rellena **Nombre de este dispositivo** y **Código de tu otro Claudio**, y pulsa **Vincular**. Te mostrará seis cifras.
3. En el primer dispositivo aparece la petición. Elige **Aprobar** y escribe las seis cifras. Tres códigos erróneos rechazan la petición.
4. **Puede vincular y revocar dispositivos** viene desactivado. Actívalo solo si debe recibir tu clave personal.
5. **Siguiente** muestra qué se lleva el dispositivo nuevo: **Plugins y servidores MCP** y **Ajustes de Claude Code y de Claudio**, los dos activados. Los **Secretos** se activan uno a uno, más tarde, en el dispositivo nuevo.
6. Pulsa **Aprobar** y luego **Vincular** en **Confirmar con tu clave personal**. Sin confirmar, la firma caduca a los 90 segundos sin cambiar nada.

El «⋯» de cada dispositivo tiene **Cambiar el nombre** y **Revocar**. Revocar es definitivo: esa máquina, si vuelve, entra como dispositivo nuevo.

## Tus dispositivos como uno solo

- **El selector de dispositivos**, la primera miga de la barra superior, lista todos tus dispositivos con su estado. Al elegir uno, se cargan sus páginas; la barra de estado ofrece **Volver a** este.
- **Chats** y **Orquestaciones** tienen **Este dispositivo · Todos mis dispositivos**. Con **Guardar aquí los chats de mis otros dispositivos** activado (lo está de forma predeterminada en un sobremesa o un portátil), el chat de un dispositivo apagado se abre como copia de solo lectura, y **Continuar aquí** lo sigue como chat nuevo.
- **La campana** reúne las peticiones de permiso bajo **En tus otros dispositivos**, con **Permitir** y **Denegar**.
- **Actualizar todos mis dispositivos** dice qué hará cada uno antes de empezar. **Mantener mis dispositivos al día** lo lanza cada hora; viene desactivado y nunca instala una versión anterior.
- **Lo que te sigue a** este dispositivo lista tus plugins, definiciones MCP, archivos de usuario y ajustes. Los inicios de sesión de las cuentas de Claude nunca viajan.

> Para llegar a otro dispositivo, este Claudio necesita autenticación. Con **Modo de autenticación** en **Ninguno** (Ajustes → **Acceso y seguridad**), sus páginas, las listas, la campana y las copias se rechazan: «este Claudio no pide inicio de sesión: protégelo con un token».

## Compartir un proyecto con otras personas

Hace falta un repositorio de git con remoto (`upstream`, si no `origin`, si no el único) y un dispositivo con tu clave personal.

1. Abre la pestaña **Personas** del proyecto y elige **Compartir este proyecto**. Confirma con **Firmar**.
2. Maya, ya creada en su página **Tú**, te manda cómo identificarla: el código de **Copiar la petición** (en **Proyectos** → **Unirse a un proyecto compartido**) o su id de persona, de **Copiar tu id de persona**.
3. Elige **Invitar** y luego **Pegar su petición** o **Pegar su id de persona**. Pon **Nombre** y **Rol**: **Miembro** ve y cambia el tablero, **Lector** solo lo ve. Pulsa **Crear la invitación** y confirma con **Firmar**.
4. Pásasela como **Texto** o **QR**. Solo le sirve a Maya y caduca en 7 días.
5. Maya añade su clon en **Proyectos**, pega la invitación en **Unirse a un proyecto compartido** y elige **Abrir la invitación**. Escoge **Tu copia del repositorio**, ve qué tareas suyas se compartirán y pulsa **Unirme**.
6. Claudio le pregunta cómo le llegan las tareas: **A mano**, **Con el flujo** o **Con un agente**. **Más tarde** lo deja para Ajustes → **Compartir**.

## Miembros, roles y salir del proyecto

En la pestaña **Personas**, el propietario ve a cada miembro con sus dispositivos, las invitaciones pendientes con **Retirar** y, por miembro, un selector de rol con **Quitar del proyecto**. A quien quitas conserva sus tareas, pero lo que cambie deja de contar.

Los demás tienen **Salir del proyecto**. Salir es por dispositivo: las tareas se quedan aquí como propias, y sigues siendo miembro en tus otros dispositivos hasta que el propietario te quite. El propietario no puede salir.

En los Ajustes del proyecto, **Compartir** recoge la **Política de entrada** del propietario y tu propia **Mi entrada**.

## Qué viaja entre personas

| Viaja a todos los miembros | Se queda en tu dispositivo |
| --- | --- |
| Tipo, título, descripción, estado y orden | El número y la clave de la tarea |
| Prioridad, etiquetas, responsables, criterios de aceptación | Los roles del equipo entre los responsables |
| Épica, hito, relaciones de bloqueo, comentarios | Enlaces, worktrees, ramas y pull requests |
| Decisiones y notas del diario, el canal, las reservas | Tus chats y sus transcripciones |

El tablero viaja cifrado en refs de git bajo `refs/claudio/v1/` del remoto, que un clon normal no descarga, y en directo entre dispositivos encendidos. Solo una persona mueve una tarea a Hecho, y las tareas compartidas nunca se borran. Cómo trabajan juntos los agentes lo cuenta [agentes que se coordinan](/es/guides/agents-that-coordinate/).
