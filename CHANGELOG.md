# Changelog

All notable changes follow Semantic Versioning.

## Unreleased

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
