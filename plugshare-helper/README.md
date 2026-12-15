# Plugshare helper

Filters and calculates true effective `$/kWh` rates on [PlugShare](https://www.plugshare.com/) using ChargePoint account status, Level 2 vs. DC tier pricing, session/flat fees, charger kW speed, and expected session duration.

## Features

- **Effective `$/kWh` Rate Badge:** Evaluates per-kWh, hourly, and per-minute rates alongside flat/session fees (amortized across `Charger kW × Duration (hrs)`) and renders a color-coded pass/fail badge (`✅` / `❌`) next to the station title.
- **ChargePoint Account & Charger Tier Toggles:** Includes a **ChargePoint account** checkbox (`$0.25` vs. `$0.49` L2 / `$0.49` vs. `$0.99` DC fees) and an **L2 / DC** toggle with idle-fee filtering.
- **Map Result Filtering:** Intercepts `/locations` API payloads to hide stations confirmed above your `$/kWh` threshold while preserving unverified/unknown stations for inspection.
- **Auto-Calc & Manual Recalculation (`🔄`):** Automatically parses unverified stations when the **Station Details** modal opens and provides inline `🔄` buttons to recalculate on demand.
- **Collapsible Settings Drawer:** Compact bottom-left control panel (`☰` / `✕`) with persistent `localStorage` settings and a built-in changelog.

## Installation

Install using a userscript manager such as [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) via the raw GitHub link:

- [Install `plugshare-helper.user.js`](https://raw.githubusercontent.com/Andrewid/Userscripts/main/plugshare-helper/plugshare-helper.user.js)

## License

AGPL-3.0-or-later — Copyright (c) 2026, Drubuntu (https://openuserjs.org/users/Drubuntu)
