# Changelog

All notable changes follow Semantic Versioning.

## 1.1.0 - 2026-12-31

- **Branch a chat from the row menu.** **Branch chat** (sv: *Förgrena
  chatten*) forks the selected chat through the app's own
  `session.branch_stored` RPC — the same call the app's "Branch from here"
  makes — and opens the branch directly. The whole history is copied; the
  original is untouched, and a repeated attempt reuses one idempotency key so
  a lost reply never makes two branches.
- **Branches are drawn under their parent, like threads in Discord.** A branch
  row is indented with a small elbow under the chat it came from, at any
  depth. It always belongs to its parent's section: a pinned parent carries
  its branches in **Pinned**, and a branch that waits for an answer lifts the
  whole tree to **Needs you**. A tree sorts by its freshest member, so a new
  branch lifts the conversation instead of leaving the parent behind. Pinning
  a branch pins the parent conversation. `/new` and the daily rotation
  (`_reset_from`) are not branches, and a branch whose parent is outside the
  window is drawn as a root.
- **The list carries the branch link.** `/sessions` now projects
  `parent_session_id`, `_branched_from` and `_reset_from`, and wire v2 appends
  them as the columns `n`, `b`, `r` (earlier columns keep their index). An
  older backend simply yields no nesting.
- **Rename a chat from the row menu.** **Rename…** (sv: *Byt namn…*) turns the
  row into a text field in place and writes through the app's fenced
  `session.mutate` with operation `rename`, with the row's `runtime_revision`
  (wire column `x`) as the fence. A stale revision gets one retry at the
  owner's named revision; an unchanged title sends nothing.
- **Docs.** Five screenshots, all cut to clean row boundaries and drawn as the
  same card (rounded corners, hairline border, soft shadow): the session list,
  Needs you, recent rows, the branch drawn under its parent, and the view
  menu.

## 1.0.2 - 2026-12-25

- **Bulk archive never touches pinned or running sessions.** A pinned session
  (the user's own choice to keep it) and a session with a live turn lease are
  left out of every cleanup sweep, including one quiet for more than five
  minutes; the sweep also no longer unpins the rows it archives. The count, the
  category menu and the confirmation all use the same rule.
- **The tab no longer opens itself after an update.** A hidden tab stays hidden
  across updates and the pane is only opened by an explicit command (⌘⇧E, the
  command palette or the zone menu).

## 1.0.1 - 2026-12-25

- Documentation: the README has a Requirements section and
  `docs/catalog-entry.yaml` is pinned to the release commit. No code changed
  from 1.0.0.

## 1.0.0 - 2026-12-16

- **Produktnamnet är nu SessionView överallt**: paketet heter `session-view`
  (tidigare namn), desktop-halvan, backend-rutten och panelen visar
  SessionView. Inga gamla namn kvar i UI, manifest eller dokumentation.
- **Omslagsbilden följer med paketet** (`assets/cover.png`) och visas i
  README och katalogposten.
- Innehållet är 0.9.9 oförändrat: sidläget per vy, ärlig kvarvarande-räkning
  och det kompakta pollsvar som ryms i plugin-hostens pipe.

## 0.9.9 - 2026-12-15

- **Sidläget är nyckat per vy.** `extraPages` och `nextOffset` delades mellan
  huvudlistan och cron-listan: efter en huvud-sida (offset 100) började första
  cron-sidan på 100, så cron-raderna 50–99 hämtades aldrig, och cron-sidor låg
  kvar i den sammanslagna listan när vyn byttes tillbaka. Varje vy har nu sitt
  eget fack — egna sidor, egen nästa offset och sitt eget `limit`-fönster (500
  respektive 200) — och en vy man återvänder till har kvar sina sidor.
- **`remaining` räknar unika id:n mot den aktiva vyens `recents_total`.** Gamla
  revisionen räknade rå sidlängd mot *huvudlistans* total, så en cron-visning
  visade fel kvarvarande siffra, och dubbletter (sidor som överlappar när listan
  skiftar) lät knappen stanna med en ofullständig lista som såg fullständig ut.
- **Sidfönstret växer inte med pin-listan.** `rows` kapar aldrig pinnade rader,
  så ett svar växte med antalet pinnade mot plugin-hostens 16 KB-pipe (marginalen
  var ~2,5 KB). Varje pinnad rad utöver budgeten (12) tas nu från recents i
  stället (`pageRows`, golv 10): summan — och därmed svarets storlek — står
  stilla upp till 52 pinnade rader. Pollfönstret är orörd: att kapa det medan
  man sidar öppnar ett gap mellan pollens slut och nästa sida. Pollen växer
  därför fortfarande en rad per ny pinnad; en backend-begränsning av pinnade,
  med ärlig räkning, är nästa steg om pin-listan når 26+.
- **Testet som saknades.** En panel-session går huvudvy → visa fler → cron →
  visa fler → tillbaka → fram igen genom panelens riktiga klick, med riktiga
  hooks som överlever renderingarna. Den fallerar på 0.9.8: gamla revisionen
  frågar om cron-sidan vid offset 100 (cron-raderna 50–99 når aldrig), cron-vyns
  `remaining` räknar med huvudlistans total (37 i stället för 25) och en
  överlappande sida försvinner ur kvarvarande-räkningen.

## 0.9.8 - 2026-12-15

- **Pollsvaret är 3,1× mindre, och panelen frågar om ett fönster.** 503 rader var
  264 KB JSON per poll; plugin-värden läser sitt svar en byte i taget på en
  obuffrad pipe, och under GIL-tryck kunde en sådan rad ta minuter. Gatewayen
  svarade då 504 efter 60 s trots att plugin-hosten redan hade räknat klart.
  Rutten svarar nu i en kompakt form (`wire=2`): en kolumnrad som huvud och en
  positionell array per session i stället för 18 fältnamn per rad (113 KB rena
  namn), `preview` bara när den är panelens reservrubrik, och kanban/flaggor som
  små heltal. 503 rader blev 84 KB. Panelen frågar dessutom om ett fönster på
  50 rader (10,5 KB body, 13,8 KB frame) och hämtar fler i egna sidor med
  **Visa fler** — samma tak, nästa offset — eftersom plugin-hostens stdout är en
  16 KB-pipe: ett större svar blockerar barnets `write()`, och när föräldern ger
  upp efter 60 s står plugin-hosten still för alla plugins tills den dör. Pinnade
  rader följer
  alltid med hela, och `limit`/`offset` räknar fortfarande över hela 500-raders­
  fönstret, så inget urval ändras — bara hur mycket som skickas. Ett svar i den
  gamla formen går rakt igenom panelen, så halvorna kan uppdateras i valfri
  ordning.

## 0.9.7 - 2026-12-14

- **Produktnamnet tillbaka i Inställningar.** Desktop-halvan heter `SessionView`
  igen. Raderna paras ihop med paketet via markören `.hermes-package.json`, inte
  via namnet — att döpa halvan till paketets interna namn tog bort produktnamnet
  utan att lösa dubbletten. Rätt väg är att installera paketet på samma maskin
  som Desktop, så publicerar Hermes halvan med markör och de två raderna blir en.
- README och katalogpost följer med i samma svep.

## 0.9.6 - 2026-12-14

- **Sektionerna går att fälla ihop.** Vänsterklick på `Needs you`, `Pinned`
  eller `Recent` fäller sektionen; chevronen visar läget och antalet står kvar.
  Högerklick öppnar fortfarande vyns meny. Fällningen sparas per maskin
  (`hermes.desktop.session-view.collapsed.v1`), som filtren — det är en
  layoutvana, inte data.
- **Ett namn i Inställningar.** Desktop-halvan hette `SessionView` medan paketet
  heter `session-view`, och eftersom raderna paras ihop på namn såg det ut som
  två plugins. Halvan heter nu samma sak som paketet; flikens text kommer
  fortfarande från i18n och är oförändrad.

## 0.9.5 - 2026-12-14

- **Kategorin Kanban räknas nu.** Backend skickar `kanban` som `{open, running,
  waiting}`, och `Number(objekt)` är NaN — kategorin hade därför aldrig några
  rader. `hasKanban()` läser båda formerna, och testfixturen använder backendens
  objektform så felet inte kan smyga tillbaka.
- **Städningsracet tätt.** Confirm- och error-grenarna skriver bara om den
  pågående städningen fortfarande är deras egen token, och en ny städning avbryter
  den föregående räkningen i stället för att låta den skriva klart.
- **Inga hårdkodade profilnamn.** Den kuraterade namnlistan (nio profiler från
  utvecklarens maskin) är borttagen; `profileLabel` använder versal + resten, så
  ingen annan användares profiler får fel etikett.
- **`mån` följer språket.** Åldern över 30 dagar läses ur `ageMonth` (mo/mån) i
  stället för hårdkodad svenska.
- **Cron-städningen kontrollerar källan.** `cleanupTargets` kräver
  `source === 'cron'` för cron-fönstren, inte bara serverns filter.
- **Backend-ytan tajtare.** `offset` har tak (10 000), och kärnans felmeddelanden
  projiceras så absoluta `state.db`-sökvägar aldrig når panelen. Dashboard-halvan
  kastar inte längre om bryggan saknas — backend-rutten mounts ändå.
- **Verifieraren jämför även Desktop-halvans `VERSION`-konstant**, så
  engångshealen inte kan desynka från paketet.
- **Publik yta:** neutrala exempel i `AGENTS.md`, README och CHANGELOG (inga
  interna sökvägar, launchd-etiketter eller profilnamn), och `.gitignore` täcker
  `.env`, `.venv`, `node_modules` och loggar.

## Unreleased

## 0.9.4 - 2026-12-14

- **Paketerad för publicering.** MIT-licens, engelsk `label` och beskrivning i
  `plugin.yaml` och `dashboard/manifest.json` (Marknadsplatsen är engelsk-first;
  panelens egna språk sv/en är oförändrat), `homepage`, `tags` och
  `requires_hermes: ">=1.0.3"` — det bygget exponerar `revealPane`,
  `paneVisibility` och `dock`-placeringen som panelen använder. README är
  omskriven på engelska med en Disclosure-sektion (läser, skriver, nätverk,
  credentials, kompatibilitetsrisk) och omslagsbilden `assets/cover.png`
  (1200×600) ligger i repot.
- **Enhetlig paketlayout: Desktop-halvan flyttad till `desktop/plugin.js`.**
  Hermes publicerar `desktop/` i paketet till `<root>/desktop-plugins/<namn>/`
  vid installation; med den gamla sökvägen (`desktop-plugins/session-view/`)
  hade en kataloginstallation gett backend men ingen synlig panel. Installern,
  verifieraren och testerna pekar på den nya sökvägen.
- `docs/catalog-entry.yaml` är katalogposten som ska skickas som PR till
  `NousResearch/hermes-agent` → `plugin-catalog/session-view.yaml`.

## 0.9.3 - 2026-12-14

- **Arkivera en hel kategori i ett svep.** Vy-menyn har en ny undermeny
  "Arkivera en kategori" som listar de källfamiljer som faktiskt finns i
  listan — cron, desktop, cli, discord, photon, api, webhook — plus `Kanban`
  för de sessioner som har kort. Antalet per kategori står bredvid, och
  ingenting arkiveras förrän bekräftelsen i panelen. Kategorin filtreras i
  `cleanupTargets`, inte i API-anropet: familjen `cli` består av flera råa
  källor (`cli`, `local`, `tui`) som ett `sources=`-filter inte fångar. En rad
  som arbetar just nu lämnas alltid utanför, i varje kategori.
- **⌘⇧E växlar mellan chatten och panelen.** Tangenten var kopplad till
  `revealPane`, som bara visar; nu läser den `host.paneVisibility` — sant
  endast när panelen är den aktiva fliken — och går tillbaka till appens
  chattlista när panelen redan står framme. Kommandopalettens rad behåller
  `revealPane`: ett "gå till" ska inte gömma det man söker.
- Nya tester låser familjemappningen (`local`/`tui` → `cli`), kanban-kategorin,
  att en aktiv rad aldrig arkiveras och att menyn räknar varje familj en gång.

## 0.9.2 - 2026-12-13

- **⌘⇧E visar panelen direkt i stället för bakom appens Chats.** Panelen
  adopterades som en egen vänsterkolumn bredvid appens sessionspanel, och
  `host.revealPane` frontar bara inom panelens egen grupp — därför hände
  ingenting förrän Chats fälldes manuellt. Registreringen bär nu
  `dock: { pane: 'sessions', pos: 'center', enforce: true }`, så fliken
  landar i appens egen sessionsgrupp och reveal byter aktiv flik. `enforce`
  behövs eftersom bara saknade paneler adopteras: ett redan sparat
  layoutläge hade annars behållit den gamla placeringen. Ingen app-ändring,
  ingen panel vi inte äger rörs.
- `VERSION` i desktop-halvan följer nu samma version som paketet, så
  engångs-healen visar fliken en gång efter uppdateringen.

## 0.9.1 - 2026-12-11

- **Panelen fungerar igen mot nuvarande Hermes-kärna.** Kärnan ändrade
  `get_profiles_sessions` den 7 december: rutten tar `request` som första
  parameter och svarar en serialiserad `Response` med ETag i stället för en
  dict. Backend anropade den med bara nyckelord och fick
  `TypeError: missing 1 required positional argument: 'request'`, vilket
  panelen såg som `500 Session aggregation failed: TypeError`.
  `dashboard/plugin_api.py` anropar nu rutten genom en liten adapter som
  skickar `request=None` när kärnan kräver den (ingen request finns att matcha
  i en anropslös väg), läser tillbaka JSON-kroppen och löser upp kärnans
  `Query(...)`-defaults, så ett oupplöst `Query`-objekt aldrig når kärnans
  jämförelser. Båda kärnformerna fungerar; ingen kärnändring krävs.
- Två regressionstester låser formerna: request-först med ETag-body, och
  upplösta query-defaults. `tests/test_desktop_plugin.mjs` säger nu till om
  `--experimental-vm-modules` saknas i stället för att falla på
  `vm.SyntheticModule is not a constructor`.

## 0.9.0 - 2026-11-28

- **Sessioner som behöver dig hamnar överst**: en session som väntar på ett svar
  eller beslut, eller som har ett kanban-kort som står på dig, flyttas till en
  egen sektion `Behöver dig` ovanför de pinnade. Raden får en varm botten och en
  etikett med ordet `Svar krävs` — inte bara statuspricken — och tooltipen säger
  varför. En rad visas alltid en gång: sektionen tar över raden i stället för att
  duplicera den.
- **Arbetar och Tyst syns på raden**: en session som håller en tur visar
  `Arbetar` med en snurra; en tur som varit tyst i fem minuter visar `Tyst 12m`
  i stället för att se ut som att den jobbar. Status kommer från gatewayns
  levande `session.active_list` och faller tillbaka på turens lease på disk, så
  den gäller alla profiler och inte bara det här fönstret.
- **Kort och underagenter räknas**: radens tredje linje visar `4 kort` (gul när
  något av dem väntar på beslut) och `2 agenter` när underagenter arbetar åt
  sessionen. Raden blir bara högre när det finns något att räkna.
- Backend berikar varje rad med `turn`, `subagents` och `kanban`
  (`open`/`running`/`waiting`) i `dashboard/enrich.py`: leases och
  underagentsträd läses ur profilens `state.db`, kort ur alla kanban-brädor.
  500 rader kostar cirka 25 ms, och varje källa är frivillig — saknas den får
  raden en definierad tom form i stället för ett halvfyllt fält.

## 0.8.0 - 2026-11-28

- **Fokuserad session markeras i listan**: den session som är öppen i det här
  fönstret får en tonad botten i temaaccenten, en fast vänsterkant och fetare
  titel, plus `aria-current`. Markeringen följer fönstrets fokus live via
  `host.state.focusedStoredSessionId` (reserv: `activeSessionId`), så den flyttar
  sig när du byter session i sidomenyn eller i en ny flik. Radens tooltip säger
  att det är sessionen du har öppen.
- **Listan följer fokus**: när en annan session öppnas scrollar panelen fram
  dess rad, men bara om raden ligger utanför det synliga fältet och bara en
  gång per fokusbyte — en lista man själv scrollat i stannar där den är.
- `scripts/install-desktop.sh --client` installerar Desktop-halvan på en
  klientmaskin som kör Desktop mot en gateway på annan host och därför
  saknar lokal profilhome. Bara profilhome-kontrollen hoppas över: host,
  användare, ren `main` på exakt revision, privat remote, `verify.sh` och
  hash-återläsning gäller oförändrat.

## 0.7.0 - 2026-11-28

- **Bulk-arkivering av cron-körningar**: vyns meny har tre poster som arkiverar
  cron från i dag, de senaste 7 dagarna eller de senaste 30 dagarna. Städningen
  sveper hela listan i sidor (inte bara det som syns) och visar exakt antal i en
  bekräftelserad ovanför listan innan något arkiveras. Arkiveringen går genom
  appens egen dörr `session.archive`, en rad i taget, och en misslyckad rad
  stoppar inte resten; kvittot säger hur många som arkiverades och hur många som
  inte gick. En session som arbetar just nu lämnas alltid utanför.
- **Bulk-arkivering av tomma sessioner**: sessioner som startats men aldrig fick
  ett meddelande. De hittas genom att svepa med `min_messages=0` och
  `include_cron=1` (en cron-körning utan meddelanden är också en tom tråd), och
  kräver därför ett svep över hela listan: räkningen tar cirka tio sekunder i en
  aktiv profil och visas med sidoräknare medan den pågår. Uppmätt hösten 2026:
  199 tomma trådar på fem sidor i en profil med några tusen sessioner.
- **Filtrera på en plattform från raden**: radmenyn har **Visa bara \<plattform\>**
  som filtrerar listan till radens plattformsfamilj, och samma val igen släpper
  filtret. Plattformsfiltret i vyns meny finns kvar oförändrat.
- `/sessions` tar emot `min_messages` (0–100, standard 1). Med 0 returneras även
  sessioner utan meddelanden, vilket är det enda sättet att räkna tomma trådar
  korrekt. Parametern har egen cache-rad.
- Arkiveringen är sekventiell med flit: samma profil kan få många skrivningar i
  rad, och en serie undviker låskonflikter i profilens `state.db`. Raderna
  lämnar listan direkt när de är arkiverade.

## 0.6.0 - 2026-11-28

- SessionView kan filtrera listan på **plattform**: en kryssruta per
  plattformsfamilj i vyns meny (Discord, Mail, Terminal, Verktyg, Kanban, …),
  med antal rader per familj. Kryssen är en allow-list — allt är ikryssat som
  standard, och att klicka bort en plattform materialiserar de övriga, så ett
  enda klick blir ett riktigt undantag. `cli`/`tui`/`local` räknas som
  Terminal och `gui` som Desktop, så familjen blir en kryssruta och inte tre.
- **Cron-körningar** kan visas med egen kryssruta, avstängd som standard. Cron
  hämtas då i ett eget, mindre fönster (200 rader) via backendens nya
  `sources`-filter, så cron-rader aldrig konkurrerar ut konversationerna ur
  panelens 500-radsfönster. Cron blir samtidigt en egen plattform i
  plattformsfiltret och kan kombineras med det.
- Plattformslistan byggs av raderna som faktiskt finns, aldrig av en statisk
  katalog: en plattform som inte förekommer erbjuds inte, och en ny dyker upp
  så fort den finns i listan.
- Flera källor har fått namn, ikon och färg i noteringen: ACP, A2A, Botrum,
  Buzz, Subagent och Codex visades tidigare som gissad titel-case-text.
- Vyns aktiva filter syns i chipen även när det är ett plattformsfilter
  (`Desktop, Mail` eller `3 plattformar`), och räknaren visar `visade/total`.
- `/sessions` tar emot `sources` som ett kommaseparerat källfilter. Värdet
  saneras mot `sessions.source`-formatet, dubbletter tas bort och taket är 12
  källor; ett uttryckligt källfilter ersätter cron-undantaget. Källfiltret har
  egen cache-rad, så cron-fönstret och huvudlistan aldrig delar svar.

## 0.5.0 - 2026-11-26

- SessionView har fått en vy-meny på högerklick i panelhuvudet och på båda
  sektionsrubrikerna (Pinnade och Senaste): **Visa endast oläst**, **Visa endast
  i dag**, sortering (**Senaste först**, **Äldsta först**, **Olästa först**) och
  **Rensa filter**. Valen sparas per maskin, så listan öppnar i samma vy nästa
  gång.
- Ett aktivt filter syns som en chip i panelhuvudet, räknaren visar
  `visade/total` och ett klick på chipen rensar vyn. Matchar inget visas
  "Inga sessioner matchar filtret." med en rensa-knapp.
- Olästa rader får fetare titel, så olästfiltret går att läsa av även utan
  filtret påslaget. Åldern, statuspricken och plattformsikonen är oförändrade.
- Filtret gäller bara det som redan hämtats; backend, hämtningsfönster och
  pollintervall är oförändrade. "I dag" betyder dagens datum lokalt för radens
  senaste aktivitet.

## 0.4.4 - 2026-11-26

- Pinnade rader har ingen pin-knapp på högersidan längre: sektionen säger redan
  att raden är pinnad, och knappen krockade med långa titlar. Titeln får den
  frigjorda platsen. Avpinna finns kvar i radmenyn (högerklick), och opinnade
  rader behåller hover-knappen för snabb pinning.
- Pinnade rader behåller plattformsikon och plattformsfärg; ett test låser nu
  både den egenskapen och att ingen pin-knapp renderas på en pinnad rad.

## 0.4.3 - 2026-11-25

- Cmd/Ctrl-click a session row opens it in a new tab. The row menu now has
  "Öppna i ny flik" and "Öppna i eget fönster" before pin, move and archive.
- Platform icons are about 15% larger.
- An active session appends "Arbetar" to the under-title note; the native
  SessionStatusDot remains the primary status.

## 0.4.2 - 2026-11-24

- Uppstartshealen försöker tre gånger (400 ms, 1,5 s, 4 s) i stället för en:
  vid uppstart registreras panelen innan layouten adopterat den, så ett enda
  tidigt försök kunde bränna versionflaggan och lämna fliken borta hela
  sessionen. Flaggningsnyckeln är bumpad till v2 så healen körs en gång nu.

## 0.4.1 - 2026-11-24

- Panelen visar sig själv en gång per version. En sparad döljning från en
  tidigare installation kan därför inte lämna fliken borta efter en uppdatering,
  och en döljning användaren gör efteråt respekteras tills nästa version.

## 0.4.0 - 2026-11-24

- Pluginen heter nu **SessionView** (synligt namn, flik och panelrubrik);
  plugin-id, repo och backend-prefix är oförändrade så installerade kopior och
  sparade layout-träd fortsätter att peka rätt.
- Panelen kan öppnas med tangentbord: ⌘⇧E visar fliken, fäller upp zonen och
  adopterar panelen igen. Kommandot går genom `host.revealPane` med panelens
  scoped-id, vilket också rensar en sparad stängning eller hideOnly-döljning —
  en maskin där fliken dolts kan alltså alltid ta tillbaka den.
- Samma kommando ligger i kommandopaletten (⌘K → SessionView) med live-kombon
  som ledtråd, så fliken går att hitta även utan att kunna kommandot.
- Kombon är ombindbar i Inställningar → Tangentbord.

## 0.3.0 - 2026-11-23

- Panelen är tvåspråkig: svenska och engelska registreras som `ctx.i18n`-bundles
  och följer appens språk, inklusive flikens etikett och menyerna.
- Fliken är `hideOnly`: ingen stängknapp, den visas/döljs via zonens meny eller
  appens ⌘K-rad för hideOnly-flikar och kan alltid tas tillbaka. `collapsible`
  så att den följer sidomenyns kollaps i smala fönster i stället för att bli kvar.
- Panelen har ett eget märke (tre rader, pinnad överst) i fliken och i
  panelhuvudet, plus `assets/icon.svg` och `assets/mark.svg` för repo/produkt.
- Pin-fel visar nu en läsbar notis i stället för att bara rulla tillbaka raden.

## 0.2.0 - 2026-11-23

- Raden visar senaste aktivitet EN gång: den högra tidskolumnen är borta,
  kvar är noteringen under titeln.
- Plattformsikonen har en egen färg per plattformsfamilj (Discord, Telegram,
  Mail, Cron, Terminal, …), vald för att läsas på både ljus och mörk bakgrund.
- Raden inleds med appens egen `SessionStatusDot`, keyad på radens stored-id:
  samma arbetar/pausad/väntar-på-dig/finished-unread-prick som sidomenyns
  sessioner, i stället för en egen statusfärg.
- Högerklick på en rad ger samma sorts meny som sidomenyns sessioner: pinna/
  avpinna, flytta till projekt (profilens projekt via `projects.list` +
  `session.workspace.move`) och arkivera (`session.archive`). Arkiverade rader
  lämnar listan direkt och en misslyckad arkivering tar tillbaka raden.

## 0.1.0 - 2026-11-22

- Panel i vänsterzonen (flik bredvid Sessions) med en platt lista: pinnade
  sessioner överst, sedan alla andra, sorterat på senaste aktivitet.
- Raden visar titel plus noteringen agent · plattform · ålder, med
  ursprungsplattform för handoff-sessioner.
- Pin/unpin via appens egen `host.sessions.pin`; klick öppnar sessionen och
  soft-swappar profil.
- Backend `/sessions` läser samma korsprofil-lista som sidomenyn
  (`order=recent`, `profile=all`) med kort TTL-cache och `fresh=1` för
  användarinitierade omladdningar.
- Polling bara medan fliken är synlig.
