# Alla sessioner plugin repository

This private repository is the only source-editing surface for `all-sessions`.
Installed copies under a Hermes profile are runtime outputs, never source.

Canonical checkout: `/Users/os/repository/hda-plugins/all-sessions`.

Before editing or installing:

1. Prove current host and OS user.
2. Prove this exact Git root, synchronized clean `main`, revision, version,
   changelog, and private remote.
3. Keep the local Desktop profile and any remote gateway profile separate.
4. Run `scripts/verify.sh` before commit or installation.
5. Install Desktop code only through `scripts/install-desktop.sh`.
6. Install the backend only through `hermes plugins`; never copy it into a
   profile or edit enabled-plugin configuration directly.

Do not restart Desktop or a Hermes service, change credentials/gateways, or
trigger an external/physical action without the separately required approval.

## Efter installation

Desktop-halvan laddas om av appens egen filbevakare på
`~/.hermes/desktop-plugins/`; kommandot ⌘K → "Reload desktop plugins" tvingar
fram samma sak.

Backend-halvan monteras som `/api/plugins/all-sessions/` av dashboard-tjänsten
(`ai.hermes.dashboard-lumi`, port 9119), inte av gatewayn. En ändring i
`dashboard/` blir därför live med en omstart av just den tjänsten:

    launchctl kickstart -k gui/$(id -u)/ai.hermes.dashboard-lumi

Gatewayn behöver inte startas om för plugin-rutter, och en full
`restart-hermes-kmros` kostar 20 till 30 minuters drain av live-sessioner i onödan.
Bevisa alltid med rutten själv efteråt: `turn`, `subagents` och `kanban` ska
finnas på raderna, inte bara ett 200-svar.
