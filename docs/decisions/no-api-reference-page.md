---
created_at: 2026-12-21T08:30:00Z
updated_at: 2026-12-21T08:30:00Z
tags:
    - decision
    - api
    - openapi
    - removal
---
# Decision: the app ships no API reference page

Taken by the owner on 2026-12-21.

## Context

Claudio served an interactive API reference (Scalar) at `/docs`, linked from the foot of the sidebar,
the phone's More sheet and the command palette. Few people who use the app read it, it took a permanent
place in the navigation, and its packages weighed about 22 MB in every install and image.

## Decision

- The links, the `/docs` page and `@scalar/fastify-api-reference` are removed.
- **`/openapi.json` stays**, guarded as before. It is generated from the shared types, tests read it, it
  costs next to nothing to serve, and any OpenAPI viewer can open it.
- The documentation for people, the API's included, belongs to a landing page still to be made. It can
  be built from that same document, so nothing is lost by taking the page out of the app.

`/docs` now answers what any unknown address of the app does.

## Rejected

- **Hiding only the link.** The weight would stay for a page nobody could find.
- **Loading the viewer from a CDN.** The app makes no request to third parties for its own pages.

## Related

[[rest-api.md]] · [[decisions/openapi-components-verbatim.md]] · [[securing.md]] · [[pwa.md]] · [[ui.md]]
