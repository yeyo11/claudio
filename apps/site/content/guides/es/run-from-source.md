---
title: Ejecutar Claudio desde el código fuente
description: Clona el repositorio, instálalo con pnpm y arranca la API y la interfaz web en tu máquina.
order: 90
updated: 2026-12-24
---

Ejecutar desde el código fuente es la forma de probar un cambio en el propio Claudio, o de usarlo en
un sistema para el que no hay app de escritorio. Las demás formas de instalarlo están en la
[página de instalación](/es/install/).

## Qué necesitas

- Node 22 o posterior
- pnpm 10
- Claude Code, con la sesión iniciada, como `claude` en tu `PATH`

## Clonar y arrancar

```bash
git clone https://github.com/yeyo11/claudio && cd claudio
pnpm install
pnpm dev          # API on :8797, UI on :5181
```

La API escucha en el puerto 8797 y la interfaz web en el 5181. Abre la interfaz en un navegador de
la misma máquina.

## Antes de abrir el puerto a otros

Una instalación desde el código fuente tiene la autenticación desactivada hasta que la activas. Es
lo correcto para un puerto ligado a `127.0.0.1` y un error para cualquier otro: con `mode: none`,
cualquiera que llegue al puerto puede empezar un chat con tu cuenta y leer todas las transcripciones
de la máquina. Usa un token u OIDC, y pon delante un proxy que termine TLS, antes de publicar el
puerto.
