# Elbi GradeSim for UPLB AMIS

Bring your UPLB AMIS grades and classes to [Elbi GradeSim](https://gradesim.uplb.tools) and [Room TBA](https://room-tba.uplb.tools). The extension pulls your records while you use AMIS and keeps all data in your browser.

Not affiliated with UP. Unofficial estimate. INC and DRP grades can differ from official records. Always check with the OUR.

## Get it

- [Chrome Web Store](https://chromewebstore.google.com/detail/elbi-gradesim-uplb-gwa-ca/mlhklblbhkikcmobmmajckjcbmdinldb) (also works in Brave)
- [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/elbi-gradesim/), desktop and Android
- [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/elbi-gradesim-uplb-gwa-/ebiakebpglddgmkdehdjiadnjgkmgnga)

You can also use the web app at [gradesim.uplb.tools](https://gradesim.uplb.tools) directly by importing a file or typing grades by hand.

## What it does

- Syncs your AMIS grades to the Elbi GradeSim web app for GWA and honors tracking
- Opens the curriculum planner for 30+ UPLB degree programs and GradeSim Wrapped on [gradesim.uplb.tools](https://gradesim.uplb.tools)
- Adds an inline schedule planner inside AMIS so you can compare sections while browsing classes
- Refreshes your current classes and professors in [Room TBA](https://room-tba.uplb.tools) from your AMIS session
- Shows a quick GWA summary in the toolbar popup with links to GradeSim and Room TBA

## Privacy

Your data stays in your browser. The extension calls the AMIS API with your own logged-in session and stores only the fields it needs in `chrome.storage.local`. It sends nothing to any server and runs no analytics. It passes grades to Elbi GradeSim or class data to Room TBA only when you trigger a sync there. Full policy at [gradesim.uplb.tools/privacy](https://gradesim.uplb.tools/privacy/).

## Build from source

```sh
bash extension/build.sh all       # chrome, firefox and opera
bash extension/build.sh firefox   # one target; edge is an alias for chrome
for t in extension/*.test.js; do node "$t"; done
```

Load `extension/dist/<browser>/` as an unpacked extension in developer mode. See [CONTRIBUTING.md](CONTRIBUTING.md) for the branch flow.

## Repository

```text
extension/
  src/         popup, content and background scripts, curriculum data
  manifests/   one manifest per browser
  icons/       16, 32, 48 and 128 px icons
  build.sh     copies src and the right manifest into dist/<browser>/
  *.test.js    node self-checks
scratch/       curriculum pipeline (checklist PDFs, parsers, prerequisite graphs)
```

The web app lives in [uplbtools/gradesim-website](https://github.com/uplbtools/gradesim-website).

## License

MIT
