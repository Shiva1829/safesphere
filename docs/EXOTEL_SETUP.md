# Exotel setup (what to click, what to paste)

> I could not log in to Exotel, so applet names/menus below follow Exotel's public documentation and may differ
> slightly on your account. When in doubt, ask Exotel support — they answer quickly for paying customers.
> References: developer.exotel.com (Send SMS, Connect Number to Call Flow), support.exotel.com (Conference / Huddle app).

## 1. Credentials
Dashboard → **API Settings**: Account **SID**, **API Key**, **API Token**. Region host:
India `api.in.exotel.com` (default), Singapore `api.exotel.com`. Put in env as `EXOTEL_*`.
The token is also used (HMAC) to sign callback ids — never expose it.

## 2. ExoPhone
Buy/assign a virtual number. Put in `EXOTEL_EXOPHONE` as `+91…`. It is the caller-ID people see.
Ask Exotel to enable **outbound calling** to mobile numbers and (if needed) the **transactional/trans** call type.

## 3. SMS (India — DLT is mandatory)
1. On your operator's DLT portal register: **Entity** (your company/project), **Header** (6-char sender, e.g.
   `SAFSPH`), and a **Content template** (type: service/transactional). Example template (variables are `{#var#}`):
   `SOS ALERT! {#var#} needs immediate help. Time: {#var#}. Location: {#var#} Live tracking: {#var#} - SafeSphere`
2. Give Entity ID / Header / Template ID to Exotel (dashboard → SMS → DLT).
3. Env: `EXOTEL_DLT_ENTITY_ID`, `EXOTEL_DLT_TEMPLATE_ID`, `EXOTEL_SMS_SENDER`,
   `EXOTEL_SMS_TEMPLATE` (**identical text** with `{name} {time} {maps} {track}` in place of the `{#var#}`s),
   `EXOTEL_SMS_CALLBACK_URL=https://<backend>/api/callbacks/exotel/sms`, `EXOTEL_SMS_ENABLED=true`.
4. If the SMS text doesn't match the DLT template, operators drop it. Long URLs may exceed a variable's length limit
   on some templates; ask Exotel about URL shortening (paid) if messages fail with a template mismatch.
5. SMS status callbacks update the dashboard (sent → delivered / failed). Failed ones are retried 3 times.

## 4. Conference flow
Exotel has no "create room" REST call. A conference is built as a **call flow**:
1. App Bazaar → create a **new flow**: **Greeting** applet → **Conference** applet (the Exotel "Huddle"/conference app;
   ask Exotel to enable it for your account, ≤15 participants recommended).
2. Greeting text (use text-to-speech or upload audio):
   > Emergency alert from SafeSphere. An emergency S O S has been activated. The person may be in danger and needs
   > immediate assistance. Their location is in the emergency S M S and tracking link. Please stay connected and
   > coordinate help.
3. Save, then copy the flow id (App Bazaar → My Apps). URL format (required by the code):
   `http://my.exotel.com/<ACCOUNT_SID>/exoml/start_voice/<FLOW_ID>` → `EXOTEL_CONFERENCE_FLOW_URL`.
4. How SafeSphere uses it: for each participant it calls `POST /v1/Accounts/<SID>/Calls/connect` with
   `From=<participant>`, `Url=<flow>`, `CallerId=<ExoPhone>`, status callbacks to `EXOTEL_CALLBACK_URL`.
   Each person who answers hears the greeting and is placed in the same conference.
5. `VOICE_CALL_MODE=sequential` falls back to the original behaviour: your phone is bridged to one contact at a time
   (no flow needed).

## 5. Callbacks
Exotel must reach your backend over **public HTTPS**: voice `…/api/callbacks/exotel/voice`, SMS
`…/api/callbacks/exotel/sms`. They carry a signed `CustomField`; unsigned requests get 403.

## 6. Go-live checklist
- [ ] Test numbers are yours/consenting friends. Exotel may bill per call/SMS and per conference minute.
- [ ] `VOICE_CALL_PROVIDER=exotel`, `EXOTEL_LIVE_CALLS_ENABLED=true`, `NODE_ENV=production`.
- [ ] Your phone number saved in the app Settings (needed to place you into the call), contacts have +91 numbers.
- [ ] Contacts confirmed voice-call consent.
- [ ] Do **not** put real emergency numbers (100/112) as contacts for testing.
