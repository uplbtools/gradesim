# Elbi GradeSim extension

Source for the Elbi GradeSim browser extension. Start with the [main README](../README.md) for what it does and where to install it.

![Elbi GradeSim](icons/icon128.png)

## How grades get in

`src/content.js` runs on `amis.uplb.edu.ph`. When the page loads it reads the AMIS login token from the page's `localStorage` and calls `https://api-amis.uplb.edu.ph/api/students/grades?summarize=true` once. It saves the result to `chrome.storage.local`:

| Key | Meaning |
| --- | --- |
| `gradesData` | `{ student_grades: { <termId>: { term, values: [...] } } }` with only id, grade, unit_taken, section, status, course code and title, and grade term |
| `fetchedAt` | Time of the last good fetch, in ms |
| `lastError` | `'not-logged-in'`, `'amis-error'` or `null` |
| `enlisted` | `{ <termId>: [[course code, section, type]] }` for the sem in session and the one being enlisted, from `/api/students/enlistments`. Bookmarked classes are left out |
| `amisInstructors` | `{ term, fetchedAt, names, classes }`, the compact AMIS class list and instructor names used by the planner and Room TBA handoff |
| `amisClassRefresh` | `{ state, term, at, count?, pages?, ms?, error? }`, the small progress record the planner reads to show refresh status |
| `amisClassMeta` | `{ term, fetchedAt, count, pages }`, a small pointer that lets AMIS reuse the class cache without reading the full list |

It skips the automatic fetch when `fetchedAt` is under an hour old. The popup's Refresh button sends `{ type: 'FETCH_GRADES', force: true }` to the open AMIS tab, which fetches right away and replies with `{ ok, lastError, fetchedAt }`.

Other keys: `selectedProgram`, `selectedTracks`, `selectedSpecializations` (program code to specialization key), `excludedCourses`, `substitutions`, `customCourseStatus`, `removals` (`<termId>:<code>` to `pass` or `fail` for a 4.00), `plannerPins`, `plannerPetitions`, `plannerOptions`, `theme`, `termsAccepted`, `newGrades` (grades AMIS added or changed since the popup last opened, shown as the toolbar badge). Export JSON writes all of them plus `schemaVersion`. Import restores all of them except `termsAccepted`, `lastError` and `newGrades`. `{ type: 'CLEAR_DATA' }` to the background script clears everything.

## Permissions

| Permission | Why |
| --- | --- |
| `storage` | Keeps grades and settings on your device |
| `amis.uplb.edu.ph` | Runs the content script on AMIS and lets the popup find the AMIS tab for Refresh |
| `api-amis.uplb.edu.ph` | Lets the content scripts call the grades API and the background worker fetch the class list without CORS restrictions |
| `externally_connectable` / `bridge.js` | Lets gradesim.uplb.tools (including the AMIS frame) read grades and save planner choices back to local storage |

## Build and test

```sh
bash build.sh all
for t in *.test.js; do node "$t"; done
npx -y web-ext@8 lint -s dist/firefox
```

Load `dist/chrome` (Chrome, Edge, Brave, Opera) or `dist/firefox` as an unpacked extension.

To test the unpacked Chrome extension with simulated AMIS pages, run `node tests/amis-apply.browser.cjs` after building. Make Playwright available to Node and install its Chromium browser or set `CHROMIUM_PATH` to a Chromium executable. The test uses a fresh profile, intercepts the site and API requests, and checks for duplicate Add requests, term mismatches and closed tabs.

To test the Room TBA interface as well, start its dev server on localhost port 4321 and run `node tests/planner-native.browser.cjs`. The test checks ten simulated bookmarks, one Apply button, tab closure, and enlistment protection in a temporary profile. Use `node tests/enrollment-lock.browser.cjs` to check persistence after clearing data and restarting Chromium.

## Curriculum data

Programs live in `src/curriculum.js` and the AMIS course catalog in `src/catalog.js`. `curriculum.js` is edited by hand now, because the generators in `../scratch/` predate tracks and specializations.

## Planners in AMIS

**Enlistment protection.** Once GradeSim sees an Enlisted, Enrolled or Finalized class in Active Enlistment or the active or upcoming term's AMIS response, it stops scheduling Apply actions and disables Apply to AMIS for the entire extension profile. A single protected class is enough, even in a list with bookmarks. Actions already sent to AMIS may still finish. Local planning and grade refresh remain available.

GradeSim saves only a boolean for this lock (`amisEnrollmentLocked` in extension storage). It survives restarts, account switches and Clear my data. It does not follow an account to other browsers or installations.

While you're logged into AMIS, press **Open planner** to open a two-tab dialog inside AMIS with GradeSim's **Course planner** (`https://gradesim.uplb.tools/amis-planner/`) and Room TBA's **Class schedule** (`https://room-tba.uplb.tools/amis-planner`). The extension remembers your last opened tab in `amisPlannerTab` (defaulting to the Course planner) and keeps both planners linked so courses move between them without leaving the dialog. Planning doesn't enlist or drop classes.

Grades never cross `postMessage` through AMIS: the embedded GradeSim planner reads `gradesData` directly from extension storage via `externally_connectable` (Chromium) or `bridge.js` (`all_frames: true` on Firefox) and syncs planner edits (`GRADESIM_SAVE_PLAN`) back to local storage. The Room TBA bridge carries the term, course and section details, program, encoded plan, class offerings, login status and Apply progress. It never sends the AMIS token or instructor names to the planner page.

Use the **Apply to AMIS** button beside Undo and Redo in Room TBA. GradeSim supplies **Refresh classes from AMIS** and passes the confirmed request to AMIS. It does not add a second Apply button or cover the planner with a waiting screen. After updating GradeSim, reload both Room TBA and AMIS to remove the old toolbar from existing tabs.

If you need to sign in, Room TBA shows an **Open AMIS** button. You can keep editing the plan. Choosing **Open AMIS** or **Apply to AMIS** opens the AMIS sign-in tab or brings it back into focus. GradeSim shows a reminder in that tab to sign in with UPmail, return to Room TBA and choose **Apply to AMIS**. Signing in never submits a plan.

After confirmation, GradeSim opens a separate enrollment tab and checks the enrollment term. It keeps matching bookmarks, removes the others and uses the AMIS search form to find the requested sections across result pages. While AMIS confirms one bookmark, GradeSim can search for the next course. If a section is unavailable, GradeSim continues with the other courses and lists any missing sections after checking Active Enlistment. It stops if it finds enlisted courses. Keep both tabs open until the planner reports the result. If Apply stops or a tab closes, check Active Enlistment before retrying. Some changes may already have taken effect.

When testing with a localhost build, the browser may ask about local network access. If the embedded schedule is still loading after eight seconds, use **open Room TBA in a new tab** to open the same schedule directly.

After an extension update, the standalone Room TBA planner checks the connection and may refresh once to reconnect if your plans are saved. If the planner is embedded in AMIS and asks you to reconnect, refresh the AMIS tab and reopen the planner. GradeSim never resends a lost Apply message automatically. If the connection drops after confirmation, check Active Enlistment before applying again.

For localhost development, run `node build-local.cjs` after building Chrome. Load the unpacked `GradeSim-Local` directory under your home folder, or use the reload icon on its existing Chrome entry. This development build only connects to the planner at `http://localhost:4321` and uses a fourth version component to distinguish it from the base build.

GradeSim reads instructor display names that AMIS makes available to your session. It respects hidden faculty rows. On Room TBA, press **Refresh classes from AMIS** with an AMIS tab open. Names are shown for an hour after a fetch. A failed refresh keeps the last good list, and a logout clears it. Names stay in extension storage and extension-rendered display slots. They aren't added to account-synced notes, share links, calendar exports or timetable images. The AMIS token is passed to the extension's background worker for the request and is never written to storage.

The Room TBA content script runs on `https://room-tba.uplb.tools/*`, including the AMIS planner frame. Both `/amis-planner` routes allow framing only by `https://amis.uplb.edu.ph`. An **Open in a new tab** link is available if your browser blocks embedding.
