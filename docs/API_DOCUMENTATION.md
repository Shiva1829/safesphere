# SafeSphere SOS API

Auth: `Authorization: Bearer <JWT>` (from `POST /api/auth/login` → `token`) unless marked *public*.
The old `/api/...` routes keep working; `/api/v1/...` are the SRS-named aliases.

## Emergency
| Method | Path | Purpose |
|---|---|---|
| POST | `/api/incidents` or `/api/v1/incidents/sos` | Activate SOS. Body `{ incidentType:"sos", triggerSource:"web"|"android"|"voice", location:{lat,lng,accuracy?} }`. Returns **immediately** (201); SMS, e-mail, calls run in background. Idempotent: an already-open SOS returns `200 {alreadyActive:true}` |
| POST | `/api/incidents/:id/location` or `/api/v1/incidents/:id/location` | Push GPS `{lat,lng,accuracy?,capturedAt?,source?}` (≤30/min). Stored as latest + capped history (1000) |
| GET | `/api/incidents/:id/status` or `/api/v1/…/status` | Dashboard data: location + Google Maps URL, tracking, SMS/e-mail/voice rows, call/conference participants |
| POST | `/api/incidents/:id/notify` or `/api/v1/incidents/:id/notify` | Re-send SMS/e-mail, resume calls |
| PATCH | `/api/incidents/:id/status` `{status}` | `acknowledged` / `resolved` / `cancelled` (resolve/cancel revokes tracking links and stops redials) |
| POST | `/api/v1/incidents/:id/resolve` | Shortcut for resolved |

## Voice
| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/voice-calls/emergency` `{incidentId}` | (Re)start emergency calls |
| POST | `/api/v1/voice-calls/conference` `{incidentId}` | Create conference / bring missing participants in |
| POST | `/api/v1/voice-calls/replay-alert` `{incidentId}` | Redial participants not on the call so they hear the announcement |
| POST | `/api/v1/voice-calls/callback` or `/api/callbacks/exotel/voice` | *Exotel* call status (signed CustomField) |
| POST | `/api/callbacks/exotel/sms` | *Exotel* SMS delivery receipts (signed CustomField) |

## Tracking (public, token = credential)
| Method | Path |
|---|---|
| GET | `/api/track/:incidentId?token=` · `/location?token=` · `/history?token=` |
| GET | `/api/v1/tracking/:token` · `/location` · `/history` |
Invalid/expired/revoked → generic `401`. Location returns the **newest** of: device push, journey GPS, SOS snapshot,
plus `googleMapsUrl`, `lastUpdated`, `trackingActive`.

### Deviation from the SRS
SRS proposes `POST /api/v1/tracking/:token/location` for the *phone* to submit GPS. A tracking token is a
**read-only link given to contacts**; letting it write location would let any contact spoof the victim's position.
So location submission uses the owner's JWT (`/incidents/:id/location`).

## Data model changes
`Incident`: `latestLocation`, `locationHistory[]`, `triggerSource` · `TrustedContact`: `smsEnabled` ·
`TrackingToken`: optional `contactEmail`, `contactPhone` · `NotificationLog`: `retryCount`, `nextRetryAt`,
`deliveryDetail`, `retried` · `VoiceCallCampaign`: `mode`, `conference{roomId,userLeg,announcementPlayedAt,
replayCount,activeParticipants,everConnected}`, per-leg `retryCount/nextRetryAt/joinedAt`. No new collections.
