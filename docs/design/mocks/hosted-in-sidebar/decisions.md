# Hosted orchestrators in the sidebar: decisions

One line per review round: what was asked, what changed, in which version. The mock-review skill
keeps this; the build reads it with the approved version.

- Review 1 (v1, 29 November 2026): Johan picked **A Mixed** (WQ330) and **On** as the default of
  the per-server "Show in the sidebar" switch (WQ331). B Server section and C Own window are
  dropped; C's launcher stays as the first build step, opening today's site window.
- v2 (29 November 2026): develops A alone. It adds a hover state (the row's whole state, as a
  machine's hover says it) and a menu state (Open, Open in its own window, the server in
  Settings, Hide it from the sidebar). While the machine starts, the Workers tab says its workers
  show once the machine is up, in place of rows. A Settings board draws the switch, on.
