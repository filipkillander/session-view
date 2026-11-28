<p align="center">
  <img src="assets/icon.svg" alt="" width="104" height="104">
</p>

<h1 align="center">SessionView</h1>

<p align="center">
  One flat session list in the Hermes Desktop sidebar: every agent, every
  platform, one list. Den som behöver dig överst, sedan pinnade, sedan senaste
  aktivitet.
</p>

**English.** The Hermes sidebar splits conversations by project, by messaging
platform and by gateway profile. This pane removes the split: sessions that need
you first, then pinned, then everything else by last activity — with a word for
what each row is doing (`Needs you`, `Working`, `Quiet 12m`), counts for open
kanban cards and running subagents, a colour per platform, and a right-click menu
for pin, move-to-project and archive.
The UI follows the app's language (Swedish and English ship in the plugin).

**Svenska.** En platt sessionlista i Hermes Desktop-sidomenyn: sessioner som
väntar på dig överst, sedan pinnade, sedan alla andra sorterade på senaste
aktivitet, med agent + plattform + ålder under titeln och etiketter för
`Svar krävs`, `Arbetar`, `Tyst 12m`, `4 kort` och `2 agenter`. Panelen skriver bara genom appens egna
dörrar (pin-store, `session.archive`, `session.workspace.move`).

## Öppna panelen

- **⌘⇧E** visar SessionView (ombindbar i Inställningar → Tangentbord).
- **⌘K → SessionView** gör samma sak och visar kombon.
- Zonens meny visar/döljer fliken; kommandot tar alltid tillbaka den.

Fliken är `hideOnly` och dess synlighet sparas per maskin. Kommandot går genom
`host.revealPane` med panelens scoped-id (`all-sessions:list`), som rensar både
en sparad stängning och en sparad döljning innan panelen adopteras igen.

## Architecture

- Desktop source: `desktop-plugins/all-sessions/plugin.js` — en pane med
  `placement: 'left'`, alltså en flik i vänsterzonen bredvid Sessions. Fliken är
  `hideOnly`: ingen stängknapp, den visas/döljs och kan alltid tas tillbaka.
- Backend source: `dashboard/` (hidden Dashboard-plugin) med två rutter:
  `/health` och `/sessions`.
- `/sessions` läser samma korsprofil-lista som sidomenyn använder
  (`GET /api/profiles/sessions` med `order=recent`, `profile=all`), och
  projicerar raderna till de fält panelen renderar. Inget skrivs i backend.
  `sources=<id[,id]>` begränsar svaret till de källorna; panelen använder det för
  sitt eget cron-fönster. `min_messages=0` tar även med sessioner utan
  meddelanden, vilket städningen behöver för att räkna tomma trådar.
- Varje rad berikas med `turn` (`working`/`stalled`/`null`), `subagents` och
  `kanban` (`open`/`running`/`waiting`) i `dashboard/enrich.py`: turens lease och
  underagentsträdet läses ur profilens `state.db`, korten ur alla
  kanban-brädor. 500 rader kostar cirka 25 ms. Källorna är frivilliga — saknas
  en får raden en definierad tom form, aldrig ett halvt fält.
- Panelen skriver pin/unpin via `host.sessions.pin` (samma store som radens
  ⇧-klick), samt arkivering och projektflytt via gateway-RPC:erna
  `session.archive` respektive `session.workspace.move` — samma anrop som
  appens egen radmeny gör.

Desktop-halvan och gateway-halvan kan ligga på olika maskiner. Lös varje mål
för sig.

## Beteende

- **Behöver dig** först: sessioner som väntar på ett svar eller beslut, eller
  som har ett kanban-kort som står på dig. Sektionen tar över raden — en rad
  visas alltid en gång, även om den också är pinnad.
- Sedan pinnade (även pinnade som ligger utanför sidomenyns fönster), därefter
  alla andra med nyaste aktivitet överst.
- Raden inleds med appens egen statusprick (`SessionStatusDot`): arbetar,
  tystnad, väntar på dig, klar-osedd eller inaktiv — samma prick som sidomenyns
  sessioner.
- Plattformsikonen är cirka 15 % större och har en egen färg per plattformsfamilj (Discord, Telegram,
  Mail, Cron, Terminal, Desktop, Web, …).
- Under titeln står noteringen `Agent · Plattform · Ålder` (`Lumi · Discord ·
  2h`). Det är radens enda tidsangivelse. Handoff-sessioner visar
  ursprungsplattformen.
- Radens etikett säger vad sessionen gör, inte bara vilken färg pricken har:
  `Svar krävs` (fylld, varm — det enda som kräver dig), `Arbetar` med snurra,
  eller `Tyst 12m` när en tur varit stilla i fem minuter. Statusen kommer från
  gatewayns `session.active_list` och faller tillbaka på turens lease på disk.
- Tredje linjen räknar det som pågår: `4 kort` (gul när något av korten väntar
  på beslut) och `2 agenter` för underagenter som arbetar åt sessionen. Inget
  att räkna, ingen extra rad.
- Klick öppnar sessionen och soft-swappar till dess profil vid behov.
  Cmd/Ctrl-klick öppnar i en ny flik. Radmenyn har **Öppna i ny flik** och
  **Öppna i eget fönster**.
- Sessionen som är öppen i det här fönstret är märkt: tonad botten i
  temaaccenten, en fast vänsterkant, fetare titel och `aria-current`. Märkningen
  följer fönstrets fokus live, och listan scrollar fram raden när fokus flyttas
  till en session som ligger utanför det synliga fältet.
- Hovring visar en pin-knapp; pinnade rader visar den alltid.
- Högerklick (eller menytangenten) ger radmenyn: pinna/avpinna, flytta till
  projekt (profilens projekt via `projects.list`), **Visa bara \<plattform\>**
  och arkivera. Arkiverad rad lämnar listan direkt; en misslyckad arkivering tar
  tillbaka den. **Visa bara** filtrerar listan till radens plattformsfamilj;
  samma val igen släpper filtret.
- Panelen pollar bara medan fliken är synlig (20 s), och hämtar om direkt när
  den blir synlig igen. Den levande statusen har en egen, snabbare hämtning
  (5 s) så att en fråga syns inom några sekunder.
- Cron-körningar är undantagna som standard (`include_cron=0`) eftersom de har
  en egen yta i sidomenyn. Krysset **Visa cron-körningar** hämtar dem i ett eget
  fönster (`sources=cron`, 200 rader) i stället för att fylla 500-radsfönstret.

### Filter och sortering

Ett högerklick (eller menytangenten) i panelhuvudet eller på sektionsrubrikerna
**Pinnade** och **Senaste** öppnar listans vy-meny:

- **Visa endast oläst**: bara sessioner med olästa svar.
- **Visa endast i dag**: bara sessioner vars senaste aktivitet är dagens datum,
  lokalt.
- **Visa cron-körningar**: tar in cron-körningarna i listan (av som standard).
- **Plattformar**: en kryssruta per plattformsfamilj som finns i listan, med
  antal rader. **Alla plattformar** längst upp släpper filtret.
- **Sortera**: Senaste först (standard), Äldsta först eller Olästa först.
- **Rensa filter**: tillbaka till standardvyn.

Plattformskryssen är en allow-list: allt är ikryssat som standard, och att
klicka bort en plattform visar de övriga. `cli`/`tui`/`local` räknas som
**Terminal** och `gui` som **Desktop**, så en familj blir en kryssruta i stället
för tre. Listan byggs av raderna som faktiskt finns — en plattform som inte
förekommer erbjuds inte.

Cron-körningar hämtas **aldrig** i samma fönster som konversationerna: de är
hundratals per dygn och skulle tränga ut varje riktig tråd ur 500-radsfönstret.
Krysset **Visa cron-körningar** slår i stället på en egen, mindre hämtning
(200 rader, `sources=cron`) som slås ihop med listan och sorteras in på senaste
aktivitet. Då blir **Cron** också en egen plattform i filtret.

Vyn sparas per maskin (`hermes.desktop.all-sessions.view.v1` i localStorage) och
gäller när panelen öppnas igen. Ett aktivt filter syns som chip i panelhuvudet,
räknaren visar `visade/total`, och ett klick på chipen rensar vyn. Filtret arbetar
på de rader som redan hämtats — det ändrar inget i backend, hämtningsfönstret
eller pollintervallet, med ett undantag: cron-krysset styr om cron-fönstret
hämtas alls. Olästa rader har fetare titel även utan filter.

### Bulk-arkivering och städning

Vyns meny har fyra städposter:

- **Arkivera cron från i dag**, **… från 7 dagar**, **… från 30 dagar**: cron-körningar
  med minst ett meddelande, fönsterfiltrerade på senaste aktivitet. "I dag" räknas
  från lokal midnatt, inte 24 timmar bakåt.
- **Arkivera tomma sessioner**: sessioner som startats men aldrig fick ett
  meddelande (`message_count = 0`), i alla profiler och alla källor, även cron.

Ett klick **räknar** först: panelen sveper hela listan i 500-radssidor med
`fresh=1` (inte bara det som syns), högst 12 sidor, och visar en bekräftelserad
ovanför listan med exakt antal. Ingenting arkiveras förrän du trycker
**Arkivera** i den raden. Under arbetet visas hur många som blivit klara, och
**Avbryt** stoppar mellan två rader. Kvittot säger hur många som arkiverades och
hur många som inte gick, och stängs av sig själv efter sex sekunder.

Två saker att veta:

- Sessioner som arbetar just nu lämnas alltid utanför. Att arkivera en pågående
  körning gömmer den under fötterna på sig själv.
- Arkivering är **inte** radering. Meddelandena ligger kvar; raden flyttas bara
  ur listan och går att hitta igen via arkivet. Arkiveringen går genom appens
  egen dörr `session.archive`, en rad i taget, så en serie på hundratals rader
  inte låser profilens `state.db`.

Räkningen av tomma sessioner sveper allt och tar därför cirka tio sekunder i en
profil med några tusen sessioner. Det är ett medvetet byte: en snabb räkning på
bara det som syns skulle ge fel antal i bekräftelsen.

### Om fliken försvinner

Fliken har ingen stängknapp. Är den dold: öppna kommandopaletten (⌘K) och kör
raden för fliken (appen registrerar en visa/dölj-rad för varje `hideOnly`-flik),
eller använd zonens meny för flikar. Är pluginets Desktop-halva avstängd i
Inställningar → Plugins: slå på den igen och kör `Reload desktop plugins` i
paletten (eller ⌘R).

## Verify

```bash
scripts/verify.sh
```

Verifieraren är isolerad: den kontrollerar pluginsyntax, backend-kontraktet
(projektion, sortering, felvägar) och Desktop-renderingen mot stubbar — inklusive
att åldern bara renderas en gång, att båda språkbundlarna finns och att
arkiv/flytt går via rätt RPC. Inga nätverks- eller runtime-anrop.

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

### Klientmaskin (Desktop mot en gateway på annan host)

En klient som MBP kör Desktop mot en gateway på en annan maskin och har därför
ingen lokal profilhome för den profilen. Desktop läser ändå alltid sina plugins
från app-roten, som är profiloberoende. Installera därför med `--client`, som
hoppar över bara profilhome-kontrollen; host, användare, ren `main` på exakt
revision, privat remote, `scripts/verify.sh` och hash-återläsning gäller
oförändrat:

```bash
scripts/install-desktop.sh --client \
  --expect-host "$(hostname)" \
  --expect-user "$(id -un)" \
  --expect-revision "$(git rev-parse HEAD)" \
  --expect-remote "filipkillander/all-sessions"
```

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
