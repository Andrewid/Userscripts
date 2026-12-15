# BFF.fm Seek & Chapter Bar

Adds a floating seek and chapter bar, delta skip buttons, clickable playlist timestamps, and a toggle control near the player bar on [BFF.fm](https://bff.fm) archive broadcasts.

## Features
* **Floating Seek & Chapter Bar (`#bff-custom-seek-bar`):** Displays `HH:MM:SS` playback progress (`elapsed / total`), delta skip buttons (`-30s`, `-10s`, `+15s`, `+30s`, `+60s`), and clickable track chapters extracted from the broadcast tracklist, positioned with left clearance (`left: 44px`) so it doesn't overlap the toggle button.
* **Broadcast-ID Stream Locking:** Tracks active `/broadcasts/<id>` streams so chapters stay locked to the currently playing archive broadcast while browsing other broadcast pages, updating when you click **Play Broadcast** or the sticky player switches to a new broadcast.
* **Deferred Clickable Playlist Timestamps:** Binds click-to-seek directly onto `.TracklistItem-timestamp` elements (`0′00″`, `20′27″`, `31′49″`, etc.) only once playback/binding matches that broadcast, while keeping the playlist layout intact.
* **Active Track Highlighting:** Highlights and underlines the currently playing track's timestamp once playback starts (without highlighting tracks before playback begins).
* **Closeable Bar & Toggle Button:** Hide the bar with `×` and reopen it anytime via `#bff-seek-toggle-btn` near the player controls, with automatic cleanup when no active audio stream is present.

## Installation & Hosting
Install using a userscript manager such as [Violentmonkey](https://chromewebstore.google.com/detail/violentmonkey/jinjaccalgkegednnccohejagnlnfdag) from any of the following locations:
* **Greasy Fork:** [BFF.fm Seek & Chapter Bar](https://greasyfork.org/en/scripts/609886-bff-fm-seek-chapter-bar)
* **GitHub:** Hosted in this repository

## Notes & Limitations
* **Exact-second seeking:** Archive streams do not expose a direct, clean seek-to-second interface, so chapter and delta jumps step via the player's skip controls and archive caption clock (`.MusicPlayer-archiveMode .SourceInfo-caption`).
* **Landing slightly early:** Because seeking relies on fixed skip steps and asynchronous player/caption updates, jumping forward to a track can occasionally land a few seconds before the cue—often catching the lead-in or transition before the song starts.

## License
`AGPL-3.0-or-later` — Copyright (c) 2026, Drubuntu (`https://openuserjs.org/users/Drubuntu`)
