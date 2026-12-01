# SafeSphere — Project Flow, Architecture aur Tech Stack

> **Is document ka purpose:** SafeSphere project ka problem statement, current implementation, end-to-end user flow, architecture, tech stack aur important limitations ek jagah samajhna.
>
> **Accuracy note:** Yeh guide repository ke current source code aur `.env.example` files ko padhkar banayi gayi hai. “Current implementation” ka matlab wahi hai jo code abhi karta hai; future ideas ko implemented feature nahi maana gaya hai.

## 1. SafeSphere kya hai?

SafeSphere ek web-based personal journey-safety application hai. User apni trip/journey plan aur start kar sakta hai, trusted contacts set kar sakta hai, journey ke dauran check-in kar sakta hai, aur emergency mein SOS bhej sakta hai. App GPS freshness, check-in timing, ETA, movement aur device heartbeat jaise signals se **rules-based safety concern score** banata hai.

### Problem statement

Akeli ya uncertain travel ke dauran kisi user ke trusted contacts ko yeh maloom na ho sakta hai ki user apni planned journey par theek se progress kar raha hai ya nahi. Missed check-in, expected arrival se delay, GPS update ka rukna, ya unusual long stop jaise signs ko manually notice karna mushkil hota hai. Emergency mein location aur contact details jaldi share karna bhi challenging ho sakta hai.

### Is project ka solution

Current code is problem ko in capabilities se address karta hai:

1. **Journey planning:** start/destination, route alternatives, ETA aur journey status.
2. **Check-in monitoring:** configured interval aur grace period ke baad missed check-in detection.
3. **Location monitoring:** browser geolocation se latest journey location; trusted contacts ko incident-specific tracking link.
4. **Concern assessment:** check-in, ETA, GPS accuracy, movement aur heartbeat ke available signals ka weighted score.
5. **SOS aur alerts:** manual SOS se incident create hota hai; configured email service ke through trusted contacts notify hote hain.
6. **Escalation:** confirmed voice-call consent wale trusted contacts ko voice call campaign; default mein mock provider, production setup par Exotel possible.
7. **Nearby help:** police, hospital, pharmacy, fire station aur clinic search.
8. **History/analytics:** journeys, incidents, check-ins, safety assessment trend aur detection history.

**Important:** Concern score ek deterministic heuristic hai, machine-learning prediction nahi aur kisi vyakti ke actual danger ka proof nahi. SafeSphere emergency services ko dispatch nahi karta. Life-threatening emergency mein local emergency service ko seedha call karein.

## 2. High-level architecture

```text
Browser (React + TypeScript + Vite)
  ├─ Pages, routing, auth state, maps, browser geolocation
  ├─ Axios API client (JWT bearer token + HTTP-only cookie)
  └─ Public tracking / consent pages (limited, token-gated flows)
                    │ HTTP / JSON
                    ▼
Backend API (Node.js + Express + TypeScript)
  ├─ Security middleware, validation, authentication, rate limits
  ├─ Routes → services → Mongoose models
  ├─ Two-minute in-process safety/check-in/call-campaign scheduler
  └─ External integrations: SMTP, Exotel (optional), OSM/Overpass,
     Photon, Nominatim, OSRM and map tile providers
                    │
                    ▼
MongoDB Atlas (Mongoose)
  ├─ Users, contacts, journeys, check-ins, location samples
  ├─ Incidents, tracking tokens, notification logs
  └─ Safety assessments/events and voice-call campaigns
```

Yeh frontend/backend directories wala single repository layout hai, lekin root-level npm workspace/script nahi dikhta. Backend aur frontend ke apne `package.json` hain. Backend MongoDB se connect hue bina start nahi hota.

## 3. Tech stack

| Layer | Technology / packages | Project mein role |
|---|---|---|
| Frontend | React 18, TypeScript, Vite 5 | Single-page web application |
| Frontend navigation | React Router 6 | Public, protected aur tracking routes |
| API client | Axios | JSON requests, credentials, JWT header, session-expiry handling |
| Forms/validation | React Hook Form, Zod, `@hookform/resolvers` | Forms aur validation support |
| UI | Bootstrap 5, Bootstrap Icons, `react-hot-toast`, custom CSS | Layout, controls, icons, alerts |
| Maps | Leaflet, `leaflet.markercluster` | Journey, tracking aur nearby-help maps |
| Backend | Node.js, Express 4, TypeScript 5.5 | REST API and server process |
| Database | MongoDB Atlas + Mongoose 8 | Persistent application data |
| Validation | Zod | Request payload/query validation in routes |
| Authentication | `jsonwebtoken`, `bcryptjs`, `cookie-parser` | JWT auth, password hashing, cookie support |
| API protection | Helmet, CORS, `express-rate-limit` | HTTP headers, origin policy, request limiting |
| Email | Nodemailer | SMTP-based consent and trusted-contact emails |
| Voice calls | Mock provider / Exotel provider | Consent-based voice-call campaign handling |
| Tests | Node built-in test runner | Backend scoring, analytics, voice and utility tests |

### Mapping / location providers used in code

- **OSRM public routing service:** road-route alternatives for Safe Route.
- **Nominatim:** address search and best-effort SOS reverse geocoding.
- **Overpass API and Photon:** nearby place discovery with provider fallbacks/cache.
- **Google map tile endpoints / CARTO / OpenStreetMap:** map display layers in UI.
- Frontend `.env.example` mein `VITE_GOOGLE_MAPS_API_KEY` diya hai; current Safe Route implementation public tile/routing/geocoding URLs use karta hai. Key ka hona apne aap mein har page par Google Maps API integration ka proof nahi hai.

External public providers ki availability, rate limits, coverage aur terms par map/search features depend karte hain.

## 4. Codebase map

### Frontend

- [`frontend/src/main.tsx`](frontend/src/main.tsx) — React app entry point.
- [`frontend/src/App.tsx`](frontend/src/App.tsx) — routes, auth guards, app layout aur toast provider.
- [`frontend/src/api/client.ts`](frontend/src/api/client.ts) — Axios configuration; backend URL, bearer token aur 401 session-expiry behavior.
- [`frontend/src/context/AuthContext.tsx`](frontend/src/context/AuthContext.tsx) — login/register/logout aur session restore.
- [`frontend/src/components/AppLayout.tsx`](frontend/src/components/AppLayout.tsx) — authenticated app shell/navigation.
- [`frontend/src/pages/`](frontend/src/pages/) — landing/login/register, dashboard, Safe Route, SafeHer, SilentSOS, contacts, nearby help, history, settings, tracking aur voice-consent pages.
- [`frontend/src/types/index.ts`](frontend/src/types/index.ts) — frontend domain/API types.

### Backend

- [`backend/src/server.ts`](backend/src/server.ts) — Express setup, middleware, API route registration, DB connection aur recurring scheduler.
- [`backend/src/routes/`](backend/src/routes/) — auth, users, contacts, journeys, incidents, tracking, nearby help, analytics aur voice callbacks ke HTTP handlers.
- [`backend/src/middleware/auth.ts`](backend/src/middleware/auth.ts) — JWT/header/cookie se authenticated user resolve karta hai.
- [`backend/src/middleware/errorHandler.ts`](backend/src/middleware/errorHandler.ts) — common API error responses.
- [`backend/src/services/safetyScoring.ts`](backend/src/services/safetyScoring.ts) — signal weights, concern functions aur weighted score/band calculation.
- [`backend/src/services/safetyAnalytics.ts`](backend/src/services/safetyAnalytics.ts) — signals assemble/persist karna, assessment history, detection events aur safety incidents.
- [`backend/src/services/notificationService.ts`](backend/src/services/notificationService.ts) — SMTP notifications, email templates, secure tracking-token generation.
- [`backend/src/services/voiceCallService.ts`](backend/src/services/voiceCallService.ts) — eligible contacts, campaign/attempt processing, callbacks aur provider selection.
- [`backend/src/services/voiceCallProviders/`](backend/src/services/voiceCallProviders/) — mock aur Exotel adapters.
- [`backend/src/models/`](backend/src/models/) — Mongoose schemas/entities.

## 5. User-facing flows

### A. Account aur authenticated API flow

1. User register/login karta hai.
2. Backend input validate karta hai; password `bcryptjs` se hash hota hai; login par password compare hota hai.
3. Backend JWT issue karta hai, HTTP-only `token` cookie set karta hai aur response body mein token bhi bhejta hai.
4. Frontend token ko `localStorage` ke `ss_token` key mein rakhta hai; Axios requests mein `Authorization: Bearer ...` bhejta hai aur cookies bhi include karta hai.
5. Protected APIs par `protect` middleware JWT verify karke user database se load karta hai.
6. Expired/invalid authenticated API response par Axios token/user clear karke React navigation ko login par bhejta hai.

Relevant files: [`auth.ts`](backend/src/routes/auth.ts), [`auth.ts`](backend/src/middleware/auth.ts), [`AuthContext.tsx`](frontend/src/context/AuthContext.tsx), [`client.ts`](frontend/src/api/client.ts).

### B. Safe Route → active journey → SafeHer

1. Safe Route page current browser GPS le sakta hai ya user address enter kar sakta hai.
2. Address ke liye Nominatim aur driving route alternatives ke liye OSRM public endpoint use hota hai. UI shortest-distance route ko default select karta hai; user alternative chun sakta hai.
3. Frontend route geometry, origin/destination, ETA aur user ke default check-in settings ke saath `POST /api/journeys` karta hai.
4. Uske baad `POST /api/journeys/:id/start` se journey `planned` se `active` hoti hai.
5. SafeHer page active journey load karta hai, configured check-in countdown dikhata hai, aur page open/permission available hone par browser geolocation ko lagbhag 30 second ke interval par backend bhejta hai.
6. User “I’m Safe” check-in kar sakta hai, ya journey complete kar sakta hai. Completion par final assessment persist hota hai.
7. Browser page/tab band ho, GPS permission na ho, device offline ho, ya location service unavailable ho to browser-based location update ruk sakta hai. Current implementation native mobile background tracking/service worker ka substitute nahi hai.

Relevant files: [`SafeRoutePage.tsx`](frontend/src/pages/SafeRoutePage.tsx), [`SafeHerPage.tsx`](frontend/src/pages/SafeHerPage.tsx), [`journeys.ts`](backend/src/routes/journeys.ts), [`Journey.ts`](backend/src/models/Journey.ts).

### C. Missed check-in alert

1. Active journeys ko backend ka scheduler har **2 minute** mein check karta hai.
2. Agar expected arrival aur configured grace period pass ho, ya last check-in/start reference se configured interval + grace period pass ho, journey par missed-check-in alert flag set hota hai.
3. Trusted contacts ko SMTP configured hone par email bheja jata hai; har notification ka result `NotificationLog` mein record hota hai.
4. User agli check-in kare to journey ka missed-alert flag reset hota hai.

Missed check-in ka email alert aur critical safety incident/call escalation alag flows hain. Notification preferences schema mein defined hain, lekin har preference har delivery path par apply hoti hai, yeh maan kar nahi chalna chahiye.

### D. Manual SOS → trusted contacts → secure tracking

1. SilentSOS page UI par 5-second cancel countdown dikhata hai aur location pehle se request karne ki koshish karta hai.
2. SOS submit location ke bina bhi ho sakta hai. Backend duplicate open manual SOS ko detect karta hai aur same active incident return kar sakta hai.
3. Backend incident create karta hai aur us waqt active journey ho to usse link karta hai. Location available ho to incident snapshot save hota hai.
4. Har email-enabled trusted contact ke liye scoped tracking token banta hai. Raw token email link mein jata hai; database mein SHA-256 hash store hota hai. Default token validity 24 ghante hai.
5. SMTP configured ho to SOS email mein incident/location/journey context aur contact-specific tracking link diya jata hai; send success/failure log hota hai.
6. Public `/track/:incidentId` page JWT ke bina khulta hai, par API par token required hai. Location endpoint lagbhag 30 second poll hota hai; valid active journey location ko incident snapshot par priority milti hai.
7. Owner incident ko acknowledge/resolve/cancel kar sakta hai; authenticated revoke endpoint incident ke tracking tokens revoke karta hai.

Tracking ko tabhi live samjhein jab journey, location permission, browser page aur network updates chal rahe hon. Warna contact ko last available SOS snapshot dikh sakta hai.

### E. Safety concern score aur automatic escalation

`server.ts` ka recurring process lagbhag har **2 minute** mein active journeys ko assess karta hai. Assessment `safetyAnalytics.ts` mein in signals se banta hai:

| Signal | Default weight | Concern ka basis |
|---|---:|---|
| Check-in | 30% | Last valid check-in ke baad configured interval aur grace period se kitna aage nikla |
| ETA | 25% | Expected arrival cross hone ke baad delay; default concern window 30 min |
| GPS quality | 20% | GPS horizontal accuracy; 25 m tak zero concern, phir 250 m par 100 tak linear |
| Movement | 15% | Recent accurate GPS samples ke basis par stationary rehne ka duration |
| Connectivity / heartbeat | 10% | Latest location update ki age; fresh 2 min, lost boundary default 10 min |

Defaults [`backend/.env.example`](backend/.env.example) mein documented hain. Configured weights internally normalize hokar 100% bante hain. Missing/stale signal ko score mein zero-risk nahi maana jata: woh unavailable hota hai, aur available-weight coverage ke proportion se **confidence** ghatti hai. Score available signals ke weighted average ka 0–100 concern scale hai; confidence score se alag hai.

Default bands: `low` < 25, `moderate` ≥ 25, `high` ≥ 50, `critical` ≥ 75. Threshold values valid order mein na hon to default thresholds use hote hain. Score na ban sake to band `unavailable` hai.

Assessment snapshots aur threshold-crossing detection events persist hote hain. `critical` assessment se safety-origin incident create ho sakta hai. Is incident ka acknowledgement window default **2 minutes** hai; due incident ko voice-call campaign sweeper pick karta hai. Campaign callable tab hota hai jab safety incident ab bhi open ho aur acknowledgement time pass ho gaya ho. Manual SOS ek alag, direct voice-call campaign flow hai.

**Score ka intended use:** explainable monitoring signal aur escalation input. Yeh calibrated statistical probability, diagnosis, guarantee, ya emergency authority nahi.

Relevant files: [`safetyScoring.ts`](backend/src/services/safetyScoring.ts), [`safetyAnalytics.ts`](backend/src/services/safetyAnalytics.ts), [`SafetyAssessment.ts`](backend/src/models/SafetyAssessment.ts), [`SafetyDetectionEvent.ts`](backend/src/models/SafetyDetectionEvent.ts), [`voiceCallService.ts`](backend/src/services/voiceCallService.ts).

### F. Voice-call consent aur provider behavior

- Voice calls ke liye contact active hona, valid phone number aur explicit `voiceCallConsent` required hai.
- Consent request email mein 48-hour token link diya jata hai; contact confirm/decline kar sakta hai. Stored consent token hash hota hai.
- Contact ka phone/email badalne par existing voice-call consent invalidate hota hai.
- Default `VOICE_CALL_PROVIDER=mock`; mock calls simulate hote hain, real phone call nahi karte.
- Exotel live calls ke liye production environment aur `EXOTEL_LIVE_CALLS_ENABLED=true` ke saath valid Exotel settings/permissions chahiye. Non-production mein requested Exotel provider mock par fallback karta hai.
- Campaign contacts priority order mein attempt hote hain. Incident close/acknowledge hone par campaign cancel ho sakta hai. Exotel callbacks signed/custom-field validation se process hote hain.

Sirf UI par “voice-call” feature hona real call delivery ki guarantee nahi: valid configuration, provider permissions, user phone aur consenting contact zaroori hain.

### G. Nearby Help

Authenticated user ki coordinates ke around police, hospital, pharmacy, fire station ya clinic search hota hai. Backend Photon aur multiple Overpass providers use karta hai, distance calculate/sort karta hai, short-lived in-memory cache rakhta hai aur provider fail hone par recent cached results de sakta hai. Results ko long-term database mein save nahi kiya jata. UI Leaflet map par places dikhata hai.

Relevant files: [`nearbyHelp.ts`](backend/src/routes/nearbyHelp.ts), [`NearbyHelpPage.tsx`](frontend/src/pages/NearbyHelpPage.tsx).

## 6. Main data entities

| Model | Kya store karta hai |
|---|---|
| `User` | Identity, password hash, phone, profile settings aur notification preference fields |
| `TrustedContact` | Owner ke contacts, priority/activity aur voice consent lifecycle |
| `Journey` | Start/destination, route, ETA, status, check-in config aur latest location |
| `CheckIn` | Journey/user ke timestamped safety check-in records |
| `JourneyLocationSample` | Journey ke timestamped GPS accuracy/location samples; expiry metadata |
| `Incident` | Manual SOS ya safety-generated incident, status, location snapshot aur notification summary |
| `TrackingToken` | Incident/contact scoped token hash, expiry aur revocation state |
| `NotificationLog` | Email/voice notification attempts aur delivery status |
| `SafetyAssessment` | Score, band, confidence, weights, signal reasons aur evaluation time |
| `SafetyDetectionEvent` | Signal-level moderate/high/critical threshold event |
| `VoiceCallCampaign` | Incident-based call campaign aur contact-wise attempts |

Voice-call mock test campaigns ke liye alag `MockVoiceCallTestCampaign` model bhi hai.

## 7. API surface ka overview

Backend routes `http://localhost:10000` par (default) hain; frontend API base `VITE_API_URL` se set hota hai.

| Area | Main paths | Access |
|---|---|---|
| Health | `GET /api/health` | Public |
| Auth | `/api/auth/register`, `/login`, `/logout`, `/me` | Login/register public; baaki protected |
| User | `/api/users/me` aur profile/password operations | Protected |
| Contacts | `/api/contacts` aur consent/voice test actions | Protected, consent confirmation token-based |
| Journeys | `/api/journeys` aur `/:id` start/check-in/location/complete/cancel actions | Protected |
| Incidents | `/api/incidents` aur `/:id/status` | Protected; create rate-limited |
| Tracking | `/api/track/:incidentId` aur `/location` | Public route, high-entropy token required |
| Tracking revoke | `/api/track/:incidentId/revoke` | Owner JWT required |
| Analytics | `/api/analytics/overview`, `/trends`, `/events`, `/incidents`, `/journeys/:id` | Protected |
| Nearby help | `/api/nearby-help` | Protected and rate-limited |
| Voice callbacks | `/api/callbacks/exotel/voice` | Provider callback validation |

Request schemas/ownership checks endpoint-specific hain; complete contract ke liye route file aur frontend API call dono dekhein.

## 8. Security, privacy aur reliability notes

- Passwords plaintext mein store nahi hote; bcrypt hash store hota hai.
- JWT bearer token aur HTTP-only cookie dono supported hain. Frontend localStorage token use karta hai, isliye browser-side XSS safety hygiene important hai.
- Protected routes owner identity token se derive karte hain; journey/contact/incident queries owner-scoped hoti hain.
- Auth, SOS, consent, tracking, nearby-help aur general requests par rate limits lage hue hain.
- Tracking token high-entropy random value hai; backend hash store karta hai, expiry/revocation enforce karta hai aur invalid/expired/revoked links ke liye generic denial response deta hai.
- GPS coordinates sensitive personal data hain. User ko location permissions aur tracking link sharing ko carefully manage karna chahiye; owner revoke kar sakta hai.
- Production HTTP request logging request bodies log nahi karta. Third-party mapping/geocoding requests ko user location mil sakti hai; un providers ki privacy/retention policy project ke control mein nahi.
- Map, GPS, email, SMTP aur voice providers ki failure alag-alag ho sakti hai. Contact notification status log hota hai, lekin service interruption mein delivery guarantee nahi.
- SOS UI khud emergency services ke liye direct dispatch nahi karta; UI explicitly user ko official emergency numbers call karne ko kehta hai.

## 9. Local setup aur run

Prerequisites: compatible Node.js/npm aur reachable MongoDB instance (project example MongoDB Atlas URI use karta hai).

### Backend

1. `backend/.env.example` ko copy karke `backend/.env` banayein.
2. `MONGODB_URI`, long random `JWT_SECRET`, `FRONTEND_URL` aur zarurat ke SMTP settings fill karein. `.env` ko commit/share na karein.
3. Terminal mein:

   ```powershell
   cd backend
   npm install
   npm run dev
   ```

Default backend port `10000`; health check `http://localhost:10000/api/health`.

### Frontend

`frontend/.env.example` ke mutabik `VITE_API_URL=http://localhost:10000` set karein, phir:

```powershell
cd frontend
npm install
npm run dev
```

Vite ka dev URL terminal mein print hota hai (aam taur par `http://localhost:5173`). CORS allowlist mein localhost:5173 included hai.

### Build aur backend tests

```powershell
# backend directory ke andar
npm run build
npm test

# frontend directory ke andar
npm run build
```

Backend `npm test` pehle TypeScript build karta hai, phir `backend/tests/*.test.cjs` run karta hai. Frontend ke package scripts mein alag test command defined nahi hai.

## 10. Configuration quick reference

Common settings (actual values local `.env` mein hi rakhein):

- `MONGODB_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `PORT`, `NODE_ENV`, `FRONTEND_URL`
- SMTP: `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_SECURE`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_FROM`
- Voice: `VOICE_CALL_PROVIDER`, `EXOTEL_LIVE_CALLS_ENABLED`, Exotel account/API/phone/callback settings
- Concern scoring weights: `SAFETY_WEIGHT_CHECKIN`, `SAFETY_WEIGHT_ETA`, `SAFETY_WEIGHT_GPS`, `SAFETY_WEIGHT_MOVEMENT`, `SAFETY_WEIGHT_CONNECTIVITY`
- Concern bands: `SAFETY_MODERATE_THRESHOLD`, `SAFETY_HIGH_THRESHOLD`, `SAFETY_CRITICAL_THRESHOLD`
- Freshness/windows: `SAFETY_ETA_CONCERN_WINDOW_MINUTES`, `SAFETY_GPS_FRESH_MINUTES`, `SAFETY_HEARTBEAT_FRESH_MINUTES`, `SAFETY_HEARTBEAT_LOST_MINUTES`, `SAFETY_MOVEMENT_FRESH_MINUTES`, `SAFETY_STOP_RADIUS_METERS`, `SAFETY_STOP_CONCERN_MINUTES`, `SAFETY_STOP_MAX_CONCERN_MINUTES`, `SAFETY_ASSESSMENT_INTERVAL_MINUTES`, `SAFETY_INCIDENT_ACK_WINDOW_MINUTES`
- Frontend: `VITE_API_URL`; `.env.example` mein `VITE_GOOGLE_MAPS_API_KEY` placeholder bhi hai.

Scoring config ke exact defaults aur examples [`backend/.env.example`](backend/.env.example) mein hain. Credentials/secrets ko documentation, source control, screenshots ya public logs mein paste na karein.

## 11. Current boundaries / samajhne layak caveats

1. **Browser-based monitoring:** active SafeHer page location updates bhejta hai. Tab close/background throttling/permission denial se GPS heartbeat ruk sakti hai.
2. **Heuristic, not verified risk prediction:** weights aur thresholds configurable engineering rules hain; source mein calibrated real-world model ya safety guarantee nahi hai.
3. **External service dependency:** routing/geocoding/tiles/nearby search external public services par nirbhar hain; outage, stale response, coverage gap aur rate limit possible hain.
4. **Delivery dependency:** trusted contacts ko email ke liye SMTP configuration chahiye. Mock voice provider real call nahi karta; real Exotel call ke liye production configuration aur provider authorization zaroori hai.
5. **No emergency dispatch:** app contacts ko alert/escalation support deta hai; police/ambulance/fire services ko automatically dispatch karne ka code nahi dikhta.
6. **Storage/retention:** location samples aur assessment/event data MongoDB mein store hote hain; tracking tokens ke liye expiry/TTL hai. Account deletion aur data-retention behavior samajhne ke liye [`users.ts`](backend/src/routes/users.ts) aur model indexes/schema dekhein.
7. **No claim of complete preference enforcement:** model mein SMS aur notification preference fields hain, lekin current notification service path primarily SMTP email aur configured voice provider use karta hai.

## 12. Useful starting points for future code reading

Feature samajhne ke liye yeh order useful rahega:

1. UI flow: [`App.tsx`](frontend/src/App.tsx) → relevant `frontend/src/pages/*.tsx`.
2. Request: [`client.ts`](frontend/src/api/client.ts) → matching `backend/src/server.ts` route registration.
3. Business logic: matching `backend/src/routes/*.ts` → `backend/src/services/*.ts`.
4. Persistence: matching `backend/src/models/*.ts`.
5. Behavior tests: [`backend/tests/`](backend/tests/).

Dashboard risk score aur confidence ke liye [`DashboardPage.tsx`](frontend/src/pages/DashboardPage.tsx) dekhein; backend analytics endpoints ka logic [`analytics.ts`](backend/src/routes/analytics.ts) aur [`safetyAnalytics.ts`](backend/src/services/safetyAnalytics.ts) mein hai.
