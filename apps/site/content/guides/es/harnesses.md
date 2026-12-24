---
title: Prepara un repositorio con un arnés
description: Explora las bibliotecas de arneses, revisa un arnés punto por punto antes de que escriba, aplícalo en una rama nueva o crea un proyecto desde un starter.
order: 110
updated: 2026-12-24
group: work
---

Un arnés es un paquete versionado, pensado para un stack concreto, que deja en un repositorio lo que ayuda a un agente a trabajar bien en él: instrucciones, reglas, agentes, skills, comandos, hooks, checks, flujos de CI y, en algunos casos, un starter que crea el proyecto desde cero. Todo queda en git, a la vista de tu equipo y de cualquier herramienta.

Antes de nada, Claudio te enseña cada archivo que escribe el arnés y todo lo que hace ejecutar, te pregunta por cada cosa ejecutable por separado y escribe en una rama nueva. Tu copia de trabajo no se toca nunca.

## De dónde salen los arneses

Abre **Arneses** en la barra lateral (en el móvil, dentro de **Más**). Cada arnés de cada biblioteca configurada es una tarjeta, y puedes filtrar por texto, **Stack** y **Biblioteca**.

Una instalación nueva lee una sola biblioteca, la pública, en `https://github.com/yeyo11/harnessed-library`. Sus arneses llevan la marca **Revisado**: entraron por pull request y su CI revisó permisos, texto oculto y calidad. Un arnés de una biblioteca que hayas añadido tú aparece como **Privado**, y nadie lo ha revisado por ti.

Para añadir una biblioteca propia, como la de Northwind Labs:

1. Ve a Ajustes, **Extensiones**, **Arneses**.
2. Escribe el repositorio en **Dirección git** y pulsa **Añadir biblioteca**. Claudio la descarga con tu propio git, sin guardar credenciales; si no puede leerla, te avisa junto al campo.
3. Elige cuántos días espera una versión nueva antes de ofrecerse: 7 de forma predeterminada, de 0 a 365. Bájalo solo en una biblioteca tuya: la espera da margen para descubrir una versión mala.

La biblioteca pública no se puede quitar. Si quitas otra, lo que aplicaste desde ella se queda en tus repositorios.

## Lee un arnés antes de usarlo

La página de un arnés enseña, por este orden:

- **Qué ejecuta y qué toca**: hooks, scripts, flujos de CI, dependencias y ajustes de herramientas, sacados de su `permissions.json`.
- **Calidad medida**: las mismas tareas con el arnés y sin él. Si la diferencia cae dentro del ruido, verás «Sin diferencia medible».
- **Qué trae** (sus **Checks**, **Parámetros** y **Starter**) o su **README**.
- El comando para aplicarlo fuera de Claudio, con **Copiar el comando**, y sus **Versiones**.

Desde ahí, **Aplicar a un proyecto** te lleva a la pestaña **Arneses** del proyecto, y **Crear proyecto** (solo en un arnés con starter) abre el asistente de proyecto nuevo con él.

## Aplica un arnés a un proyecto

El proyecto tiene que ser un repositorio git con al menos un commit.

1. Abre el proyecto y su pestaña **Arneses**. Verás la raíz del repositorio y, en un monorepo, cada paquete del workspace. Un arnés que encaja lo indica con **Encaja** y el motivo.
2. Pulsa **Aplicar aquí** (o **Aplicar en la raíz**). La revisión se abre en tres pasos.
3. **Qué cambia**: cada archivo con su diff y la parte que le corresponde al arnés (**entero**, **sección**, **extiende**, **solo la primera vez** o **claves**). Si un archivo ya existe o lo has editado tú, responde en **Necesita tu respuesta**: **Conservar el mío**, **Usar el del arnés**, **Editar**, **Reemplazar** o **Adoptar**.
4. **Qué se ejecuta y qué toca**: cada cosa ejecutable por separado, con su texto exacto y su sha256. Nada viene aceptado ni dejado fuera: responde **Aceptar** o **Dejar fuera** a cada una. Lo que dejas fuera se lleva lo que solo existe para ello, que aparece debajo, y Claudio recalcula el plan.
5. **Rama y confirmar**: la rama de la que sale, el mensaje del commit, lo que entra y lo que se queda fuera. Pulsa **Crear rama**, que no se activa hasta que todo tenga respuesta.

**Rama creada** confirma un commit en una rama nueva llamada `harnessed/…`; tu copia de trabajo sigue sin cambios. Fusiónala o abre una pull request con ella, como con cualquier rama.

Lee el texto de cada hook antes de aceptarlo: Claude Code ejecuta un hook en cada sesión, y los chats y orquestaciones de Claudio no piden confianza a la carpeta. Un script de aplicación se ejecuta una vez, en un worktree temporal, sin credenciales y con límite de tiempo.

Un plan se guarda una hora. Si caduca, si el servidor se reinicia o si el repositorio cambia mientras lees, Claudio calcula un plan nuevo y lo revisas otra vez. En un mismo proyecto solo escribe una operación de arnés a la vez.

## Mantén el arnés al día

Cada arnés de la pestaña **Arneses** muestra su estado: **Al día**, el número de la versión nueva seguido de **disponible**, **Cambios locales** o **Revocado**.

- **Revisar actualización** pasa por los mismos tres pasos. Tus ediciones se fusionan con la versión nueva; si chocan en la misma línea, la revisión te pregunta antes de escribir nada.
- **Ver cambios** enseña lo que has cambiado a mano desde que se aplicó.
- **Quitar…** también pasa por la revisión y también escribe en una rama.

Lo que dejaste fuera no cuenta como cambio local: una actualización lo deja fuera otra vez y solo pregunta si cambia su texto. El registro de lo aplicado es `harnessed.lock.json`, en la raíz del repositorio: lo escribe cada rama de arnés, así que no lo edites a mano.

## Crea un proyecto desde un starter

1. Pulsa **Nuevo proyecto** y ve al paso **Arnés**.
2. Elige **Con arnés** y escoge uno en **Arnés del que partir**. Ponle nombre al proyecto: el asistente te enseña el comando exacto que ejecutaría el starter en esa carpeta.
3. Acepta el comando con su propio interruptor. **Crear proyecto** espera a que lo hagas.
4. Pulsa **Crear proyecto**. El starter se ejecuta y después una revisión te enseña lo que escribe el arnés y lo que se ejecuta. Aquí hay que aceptar todo.
5. Confirma. Claudio escribe el arnés, hace el primer commit e importa el proyecto.

Si sales cuando el starter ya se ha ejecutado, su carpeta se queda; no se ha escrito nada más.

## Usa sus checks para verificar el trabajo de los agentes

Los checks de un arnés son comandos que deja configurados, como `pnpm lint` o `pnpm typecheck`, y la pestaña **Arneses** los reúne en **Checks que configuran**. **Usar para verificar** abre una orquestación nueva con ellos ya puestos como verificación; no se verifica nada hasta que la lances. En [Orquestaciones](/es/guides/orchestrations/) tienes qué hace la verificación.
