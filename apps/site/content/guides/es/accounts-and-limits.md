---
title: Trabajar con varias cuentas de Claude
description: Añade varias cuentas de Claude, mira cuánto llevas de cada límite y deja que un chat cambie de cuenta antes o al llegar a un límite.
order: 50
updated: 2026-12-24
group: work
---

Claudio puede trabajar con varias cuentas de Claude. Cada una tiene su propio directorio de configuración (su `CLAUDE_CONFIG_DIR`), y Claudio elige una para cada proceso de Claude Code que arranca. Si una cuenta se acerca a su límite de uso, el trabajo nuevo empieza en otra; si un turno choca con el límite, sigue en el mismo chat en otra cuenta con margen.

Todo está en la página **Cuentas**, en la barra lateral. Claudio solo usa lo que el CLI de Claude Code ofrece a los programas y nunca lee las credenciales de una cuenta.

## Qué es una cuenta

- **La cuenta predeterminada** es la sesión del propio CLI: `~/.claude`, o `CLAUDE_CONFIG_DIR` si está definido. Sale la primera, no se puede quitar y aparece cuando tiene credencial.
- **Cada cuenta que añades** vive en su propio directorio, dentro de la carpeta de datos de Claudio. De entrada es **Compartida**: usa los ajustes, el `CLAUDE.md`, los agentes, las skills y los hooks de la predeterminada. **Usar su propia configuración…**, en el menú de su tarjeta, la hace **Propia**.
- **El historial siempre se comparte**: una conversación puede seguir en otra cuenta.

## Añadir una cuenta

1. Abre **Cuentas** y pulsa **Añadir una cuenta**.
2. En **Tipo**, elige **Cuenta de Claude** (una suscripción) o **Clave de API**.
3. En una cuenta de Claude, **Alias** y **Correo** son opcionales. Pulsa **Iniciar sesión**.
4. Sigue **Abre esta página e inicia sesión** y después **Aprueba el acceso para Claude Code**. Si la página muestra un código porque el navegador no pudo abrirse solo, pégalo en **Código** y pulsa **Enviar código**.
5. Para una clave de API, ponle un **Alias** (obligatorio), pega la clave en **Clave de API** y pulsa **Añadir cuenta**. La clave no se vuelve a mostrar.

Si inicias sesión con una cuenta que ya está, no se añade nada: cierra antes la sesión de claude.ai en el navegador o usa otro perfil. Una cuenta cuya sesión no se ha podido renovar muestra **Sesión caducada** y **Volver a iniciar sesión**, y queda fuera de la rotación hasta entonces.

## Leer el uso

Cada tarjeta dibuja una barra por ventana: **5 horas**, **7 días** y **7 días · modelo** si el plan tiene un límite semanal para un modelo. Son neutras por debajo del 60 %, de aviso desde el 60 % y de error desde el 75 % o al agotarse. La tarjeta nombra el plan (**Max**, **Pro**, **Team**, **Enterprise**, **Clave de API**) y el origen de la lectura: una ejecución, el CLI o su caché.

Cada turno trae una lectura. Una cuenta en reposo está tan al día como su última lectura: pulsa **Actualizar**, o abre **Cuentas** si la última tiene más de 10 minutos, y Claudio pregunta al CLI sin gastar tokens. Una clave de API no tiene límites que leer. **Historial de uso** dibuja cada cuenta en 24 horas, 7 días o 30 días.

## Cambiar antes de llegar al límite

La tarjeta **Cambio de cuenta** decide adónde va el trabajo nuevo:

- **Umbral** (90 % de forma predeterminada): desde ese porcentaje de su ventana de 5 horas o de 7 días, la cuenta se da por llena y el trabajo nuevo la evita.
- **Siguiente cuenta**: **La menos usada** (la predeterminada) o **En orden**, con el orden de **El orden en que se toman las cuentas**.
- **Usar esta cuenta**, en una tarjeta, la marca como **Preferida**: el trabajo nuevo empieza ahí mientras tenga margen.
- **Apartar**, en una tarjeta, la saca de la rotación hasta **Volver a la rotación**.

Se elige al lanzar un proceso del CLI: un chat nuevo, una tarea de una orquestación o un chat cuyo proceso había terminado. Un proceso en marcha conserva su cuenta.

## Al llegar al límite, el turno sigue en otra cuenta

Con **Cambiar al llegar al límite** activado (lo predeterminado), el turno que choca con el límite sigue en el mismo chat en una cuenta con margen. Tu mensaje no se reenvía, porque la sesión ya lo tiene; la transcripción dice «Al llegar al límite de uso, movido a» y la cuenta.

Si ninguna tiene margen, el chat espera al reinicio más cercano y sigue solo. La espera dice cuándo se reanuda y ofrece **Dejar de esperar** y **Ejecutar ahora**; escribir en el chat también la termina. Las tareas de una orquestación siempre esperan así. Con el ajuste desactivado, el chat muestra **Esperar al reinicio** y **Cambiar de cuenta**. Todo queda en **Cambios y esperas**.

Los **Créditos de uso** de un plan solo se gastan si lo permites por cuenta en esa tarjeta (**Nunca**, lo predeterminado, **Como último recurso**, **Permitidos**).

## Fijar un chat a una cuenta

En **Nuevo chat**, el campo **Cuenta** aparece con dos cuentas o más. Déjalo en **Automática** o elige una para fijar el chat. Un chat fijado se queda en su cuenta mientras pueda trabajar; al llegar al límite cambia como cualquier otro.

## Cambiar la cuenta de un chat

1. En el compositor, abre **Añadir y opciones** (el botón «+») y elige **Cuenta**.
2. Elige una cuenta. La que no puede tomar el chat dice por qué: **Agotada hasta las** una hora, **Sesión caducada**, **Sin sesión**, **Desactivada** o «No ofrece» el modelo del chat.

Un chat en reposo cambia al momento. Uno que trabaja cambia **Al terminar este turno**, y **Cancelar el cambio** lo deshace; el trabajo en segundo plano también hace esperar al cambio. La transcripción dice «Cuenta cambiada a» y la cuenta. Esto no fija el chat: la rotación aún puede moverlo al llegar a un límite.

## Modelos por cuenta

La lista de modelos de cada cuenta sale del CLI, sin gastar tokens: es lo que ofrece ese plan. El selector de modelo del chat muestra la de su cuenta. Un chat solo pasa a una cuenta que ofrezca el modelo que pidió; uno con `default` puede ir a cualquiera.

Si ninguna cuenta con margen ofrece su modelo, el chat espera. La tarjeta **Modelos de reserva** guarda los sustitutos que aceptas, pero en esta versión la elección de cuenta no los aplica: el chat sigue esperando.

## Reglas por proyecto

Un proyecto puede limitar qué cuentas trabajan en él: pestaña **Ajustes**, tarjeta **Cuentas**, **Añadir una regla**. Ahí eliges **Cuentas permitidas**, **Cuenta preferida**, **Reserva** y **Quedarse en una misma configuración**. Más en [Proyectos y el tablero](/es/guides/projects-and-the-board/).

## Lo que no hace

- Un proceso de `claude` en marcha nunca cambia de cuenta; lo hace el siguiente que se lance.
- Nada consulta periódicamente el uso de una cuenta en reposo.

El gasto en dinero está en [Gasto, uso y la máquina](/es/guides/spend-usage-and-machine/).
