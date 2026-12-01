# Acceptance tests (run with consenting test numbers)

Automated (run `cd backend && npm test`): 57 tests — leg state machine, retries, SMS template/signing, DLT config,
E.164 normalisation, call-mode selection, plus the original suite. These do **not** touch Exotel or a database.

Manual — tick each:
| # | Test | Expected |
|---|---|---|
| 1 | Press SOS (website) | Incident created; status panel appears within seconds |
| 2 | GPS on | Coordinates + accuracy shown; SMS has Maps link |
| 3 | GPS denied | SOS still sent; contacts told location unavailable; warning visible |
| 4 | SOS pressed | SMS arrives on every contact with SMS enabled (check dashboard row = delivered) |
| 5 | Tap Maps link in SMS | Google Maps opens at the point |
| 6 | Tap tracking link | Name, live map, "last updated"; no login needed |
| 7 | Walk/drive with phone | Tracking dot moves (web: tab open, 15 s; Android: 10 s) |
| 8 | Exotel mode | Your phone rings; answer → announcement plays |
| 9 | 2nd contact answers | Joins same conference; dashboard "In conference now: 3" |
| 10 | Talk | Everyone hears everyone |
| 11 | Contact doesn't answer | Redialled up to 2×; shown as no-answer after |
| 12 | "Replay alert / redial missing" | Missing people are called, hear announcement |
| 13 | Close website, use Android notification SOS | Alert + tracking work |
| 14 | Turn laptop off, press SOS in Android | Works (cloud backend) |
| 15 | Airplane mode, press SOS, restore | Alert goes out when network returns (retries every 5 s) |
| 16 | Press Resolved | Tracking link now 401; no more calls; status = resolved |
| 17 | Press SOS twice quickly | One incident only (idempotent) |
| 18 | Wrong/expired tracking token | Generic "invalid or expired" |
| 19 | Reboot phone | Notification SOS button returns (if armed; some phones block it) |
| 20 | Force-stop app | Expect SOS NOT to work — know this limit |
