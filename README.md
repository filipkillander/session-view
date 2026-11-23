# Alla sessioner

En platt sessionlista i Hermes Desktop-sidomenyn: pinnade sessioner överst,
sedan alla andra, sorterade på senaste aktivitet och med agent + plattform +
ålder som liten notering under titeln.

Sidomenyn delar i dag upp sessioner per projekt, per meddelandeplattform
(Discord, Telegram, …) och per gateway-profil. Den här panelen tar bort den
uppdelningen: en lista, alla agenter, alla plattformar.

## Architecture

- Desktop source: `desktop-plugins/all-sessions/plugin.js` — en pane med
  `placement: 'left'`, alltså en flik i vänsterzonen bredvid Sessions.
- Backend source: `dashboard/` (hidden Dashboard-plugin) med två rutter:
  `/health` och `/sessions`.
- `/sessions` läser samma korsprofil-lista som sidomenyn använder
  (`GET /api/profiles/sessions` med `order=recent`, `profile=all`), och
  projicerar raderna till de fält panelen renderar. Inget skrivs i backend.
- Panelen skriver bara pin/unpin, och det går genom appens egen
  `host.sessions.pin` — samma store som radens ⇧-klick.

Desktop-halvan och gateway-halvan kan ligga på olika maskiner. Lös varje mål
för sig.

## Beteende

- Pinnade sessioner först (även pinnade som ligger utanför sidomenyns fönster).
- Därefter alla andra, nyaste aktivitet överst.
- Raden inleds med appens egen statusprick (`SessionStatusDot`) och en
  plattformsikon med egen färg per plattformsfamilj.
- Under titeln står noteringen `Agent · Plattform · Ålder` (`Lumi · Discord ·
  2h`). Det är radens enda tidsangivelse. Handoff-sessioner visar
  ursprungsplattformen.
- Klick öppnar sessionen och soft-swappar till dess profil vid behov.
- Hovring visar en pin-knapp; pinnade rader visar den alltid.
- Högerklick (eller menytangenten) ger radmenyn: pinna/avpinna, flytta till
  projekt och arkivera. Samma skrivvägar som appens egna radmeny använder.
- Panelen pollar bara medan fliken är synlig (20 s), och hämtar om direkt när
  den blir synlig igen.
- Cron-körningar är undantagna som standard (`include_cron=0`) eftersom de har
  en egen yta i sidomenyn.

## Verify

```bash
scripts/verify.sh
```

Verifieraren är isolerad: den kontrollerar pluginsyntax, backend-kontraktet
(projektion, sortering, felvägar) och Desktop-renderingen mot stubbar. Inga
nätverks- eller runtime-anrop.

## Desktop install

Run from a clean, committed, privately pushed `main` checkout on the exact
Desktop host:

```bash
scripts/install-desktop.sh \
  --expect-host "$(hostname)" \
  --expect-user "$(id -un)" \
  --profile lumi \
  --expect-revision "$(git rev-parse HEAD)" \
  --expect-remote "filipkillander/all-sessions"
```

The installer resolves the active local Desktop profile, preserves one
`.previous` rollback, reruns source verification, and verifies the installed
hash. It writes into the Desktop's own plugin root
(`$HERMES_HOME/desktop-plugins`, override with `HERMES_DESKTOP_PLUGINS_ROOT`).
Pass the secret-free GitHub `OWNER/REPOSITORY` identity, never a remote URL
containing credentials. Restarting Hermes Desktop is a separate runtime action
(⌘R reloads desktop plugins).

## Backend install

```bash
hermes plugins install filipkillander/all-sessions --ref <40-char sha> --enable
```

Install from the exact private repository through the canonical
`hermes plugins install ... --enable` path. Do not copy the backend or edit
profile configuration manually.

`/sessions` importerar `get_profiles_sessions` från
`hermes_cli.web_routers.profiles` lazy, inuti routen. Om en framtida
Hermes-release flyttar eller byter den funktionen misslyckas bara den rutten,
med ett läsbart 503-svar; panelen laddar fortfarande och visar felet.
