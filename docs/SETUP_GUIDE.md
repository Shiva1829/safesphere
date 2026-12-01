# SafeSphere SOS — Step-by-step: from this ZIP to a working emergency system

What you get after following this guide: press **SOS** (website or Android app) → trusted contacts receive an
**SMS + e-mail** with your location, a **Google Maps link** and a **live tracking link**, and **Exotel calls you and
your contacts into one conference call** that plays an emergency announcement. It keeps working with your laptop
off, because the backend runs on a cloud server.

> **Be honest with yourself about what is and isn't verified.** The code compiles, the website builds and 57 backend
> tests pass. It has **not** been run against a real Exotel account, a real phone, or a real Android device — I had
> no access to those. Follow Part 8 (testing) with your own consenting test numbers before trusting it.

---

## Which websites/services you need

| # | Service | Needed for | Cost / note |
|---|---|---|---|
| 1 | **Exotel** (exotel.com) | SMS, voice calls, conference | Paid. KYC verification takes days — **start first** |
| 2 | **DLT portal** of your telecom (Jio TrueConnect / Airtel / Vi / BSNL) | Registering your SMS sender + template (India law) | Needed before Exotel will deliver SMS to Indian numbers. Exotel guides you |
| 3 | **MongoDB Atlas** (mongodb.com/atlas) | Database | Free tier is fine to start |
| 4 | **Render** (render.com) + **GitHub** | Hosting backend + website 24×7 | Backend must be a paid instance ("Starter"); free ones sleep |
| 5 | **Android Studio** (developer.android.com/studio) | Build the Android app | Free |
| 6 | **Gmail App Password** (or any SMTP) | E-mail alerts | Free |
| 7 | **Google Maps** | Map *links* | **No account/key needed** — we use `https://www.google.com/maps?q=lat,lng` |
| 8 | Firebase (optional) | Push notifications | **Not implemented** — not required for SOS to work |

---

## Part 1 — Run it on your computer first (15 min)

1. Install Node.js 18+.
2. In MongoDB Atlas create a free cluster → *Database Access*: add a user → *Network Access*: allow your IP
   (use `0.0.0.0/0` while testing) → *Connect → Drivers*: copy the connection string.
3. Backend:
   ```bash
   cd backend
   cp .env.example .env        # Windows: copy .env.example .env
   # edit .env: MONGODB_URI, JWT_SECRET (32+ random chars), FRONTEND_URL=http://localhost:3000
   npm install
   npm run dev
   ```
   Check http://localhost:10000/api/health.
4. Website (second terminal): `cd frontend && cp .env.example .env && npm install && npm run dev`
5. Register, add a contact (use **+91…** format for phone and email), set **your own phone number in Settings**
   (the conference needs it), press SOS. With the default `mock` provider calls are **simulated** and SMS shows
   "failed – provider disabled" — that proves the flow; real delivery comes in Part 4.

## Part 2 — Put the code on GitHub
`git init && git add . && git commit -m "SafeSphere"` → create a **private** GitHub repo → push.
(`.env` files are git-ignored; never commit secrets.)

## Part 3 — Deploy to Render (so it runs without npm run dev / npm start)
1. Render → **New → Blueprint** → pick your repo. It reads `render.yaml` and creates `safesphere-backend`
   (Node web service, **Starter** plan) and `safesphere-web` (static site).
2. Fill the prompted env vars: `MONGODB_URI`, `FRONTEND_URL` (the web URL Render gives, `https://….onrender.com`),
   `VITE_API_URL` (the backend URL), e-mail vars. Leave Exotel vars blank for now.
3. In Atlas *Network Access* allow Render's outbound IPs (simplest: `0.0.0.0/0` + strong DB password).
4. Open `https://<backend>.onrender.com/api/health` → `{"status":"ok"}`. Open the website URL, register, log in.
   Now nothing depends on your laptop.

## Part 4 — Exotel setup (SMS + calls + conference)
Full detail in **docs/EXOTEL_SETUP.md**. Summary:
1. Create account, finish KYC, buy/assign an **ExoPhone** (virtual number).
2. Dashboard → API settings: copy **Account SID, API Key, API Token**.
3. **SMS (India):** register your entity, a **header/sender** and an SMS **template** on the DLT portal; give the
   Entity ID / Template ID to Exotel. Put the same text in `EXOTEL_SMS_TEMPLATE`.
4. **Conference flow:** in App Bazaar create a call flow = *Greeting applet* (announcement text) → *Conference*
   applet. Copy its URL `http://my.exotel.com/<SID>/exoml/start_voice/<FLOW_ID>`.
5. In Render, set the Exotel env vars from `.env.example`, then switch on:
   `VOICE_CALL_PROVIDER=exotel`, `EXOTEL_LIVE_CALLS_ENABLED=true`, `EXOTEL_SMS_ENABLED=true`
   (Exotel calls only work with `NODE_ENV=production`, which Render sets).
6. Exotel account may need **outbound calling permission** enabled by Exotel support — ask them.

## Part 5 — Contacts must consent to calls
Website → Contacts → *Request voice-call consent*: the contact gets an e-mail link and must **Confirm**. Only
consenting contacts are called. SMS/e-mail alerts go to all active contacts (tick *Send emergency SMS*).

## Part 6 — Build the Android app
1. Open the `android-app` folder in **Android Studio** (it downloads Gradle and generates the wrapper itself).
2. In `app/build.gradle.kts` replace `DEFAULT_API_URL` with your Render backend URL.
3. Plug in a phone (USB debugging on) → **Run ▶**.
4. In the app: log in with the same account → **Turn ON notification SOS button** → allow Location
   ("**Allow all the time**"), Notifications. Now a persistent notification with an **🚨 SOS** button exists even
   when the app is closed; the in-app SOS button has a 5-second cancel countdown.
5. **Phone battery settings:** exclude the app from battery optimisation (Settings → Apps → SafeSphere SOS →
   Battery → Unrestricted). Some brands (Xiaomi, Oppo, Vivo, Samsung) kill background apps unless you do this.
6. To ship an APK: *Build → Generate Signed Bundle / APK*.

## Part 7 — What happens when SOS is pressed
1. Incident created with GPS (if GPS is denied, SOS still goes out and contacts are told location is unavailable).
2. **In parallel**, none waiting for another: SMS to every contact · e-mail to every contact · Exotel dials you and
   every consenting contact into the conference (each hears the announcement when they answer).
3. Phone keeps posting GPS every ~10 s (Android service) / 15 s (website tab open); contacts' tracking page updates.
4. Failures: SMS retried (1, 2, 4 min); busy/no-answer legs redialled (2×, 45 s apart); everything logged.
5. Press **Resolved / I'm safe**: tracking links are revoked, no more redials.
   Dashboard shows all statuses live (SOS page and Dashboard).

## Part 8 — Test before real use (use your own and friends' *consenting* numbers)
See **docs/TEST_CASES.md**. Minimum: SMS arrives → Maps link opens → tracking link shows moving dot → call
rings you and a contact → you can talk to each other → announcement plays → close the website, trigger from
Android → turn the laptop off, trigger again.

## Known limits (please read)
- **Phone off / no signal / app force-stopped / permissions revoked → no SOS.** Android may stop background apps;
  test on your phone. The OS doesn't allow a hardware power-button trigger without special accessibility hacks, so
  triggers are: in-app button and the notification button.
- **One shared conference room.** A static Exotel conference room puts everyone who joins into the same room. Fine
  for one emergency at a time; with many users, ask Exotel for per-call rooms before scaling.
- **Replaying the announcement mid-call** isn't possible through Exotel's public API; "Replay alert" redials people
  who are *not* on the call so they hear it as they join.
- Browser tracking stops if the browser tab closes — that is why the Android app exists.
- E-mail via Gmail can be slow/limited; SMS and calls are the fast channels.
- Tracking links expire in 24 h and are revoked on resolve; they are personal — contacts shouldn't forward them.
- SafeSphere doesn't call the police. Always show 112 / 100 / 108 / 1091 to users (it does).
