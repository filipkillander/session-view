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
