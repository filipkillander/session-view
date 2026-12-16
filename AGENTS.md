# SessionView plugin repository

This repository is the only source-editing surface for `session-view`. Installed
copies under a Hermes profile are runtime outputs, never source.

Before editing or installing:

1. Prove the current host and OS user.
2. Prove this exact Git root, a synchronized clean `main`, revision, version and
   changelog.
3. Keep the local Desktop host and any separate gateway host distinct.
4. Run `scripts/verify.sh` before commit or installation.
5. Install the Desktop half with `hermes plugins install`, which publishes
   `desktop/` into the app-level `desktop-plugins/<name>/`, or from a checkout
   with `scripts/install-desktop.sh`.
6. Install the backend only through `hermes plugins`; never copy it into a
   profile or edit enabled-plugin configuration directly.

Do not restart Desktop or a Hermes service, change credentials, or trigger an
external/physical action without the separately required approval.

## Efter installation

Desktop-halvan laddas om av appens egen filbevakare på
`~/.hermes/desktop-plugins/`; kommandot ⌘K → "Reload desktop plugins" tvingar
fram samma sak.

Backend-halvan monteras som `/api/plugins/session-view/`. Var den serveras beror
på installationen: när gateway-processen hostar Webapp-ytan tar den upp rutten
vid sin egen plugin-omladdning, medan en separat dashboard-tjänst måste startas
om. Bevisa alltid med rutten själv efteråt: `turn`, `subagents` och `kanban` ska
finnas på raderna, inte bara ett 200-svar.
