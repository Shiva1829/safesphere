# Twilio setup (SMS + voice conference, no DLT)

Twilio documents an *international route* to India that needs no DLT registration (messages come from a
Twilio-chosen number). Trial accounts can only contact numbers you verify in the Twilio console, SMS gets a
"Sent from your Twilio trial account" prefix, and delivery on that route is best-effort.

1. Sign up at https://www.twilio.com/try-twilio and verify your email + phone.
2. Console → get a trial phone number (Phone Numbers → Manage → Buy a number; trial credit pays for it).
3. Console → Phone Numbers → Verified Caller IDs: add every number you will call/text (yours and friends').
4. Console → Account Info: copy **Account SID** and **Auth Token**.
5. Voice geo-permissions: Console → Voice → Settings → Geo permissions → enable **India**.
   SMS geo-permissions: Messaging → Settings → Geo permissions → enable **India**.
6. Render → backend → Environment:
   SMS_PROVIDER=twilio, VOICE_CALL_PROVIDER=twilio, TWILIO_LIVE_CALLS_ENABLED=true,
   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER (+1…),
   TWILIO_PUBLIC_URL=https://<backend>.onrender.com,
   TWILIO_CALLBACK_URL=https://<backend>.onrender.com/api/callbacks/twilio/voice,
   TWILIO_SMS_CALLBACK_URL=https://<backend>.onrender.com/api/callbacks/twilio/sms, NODE_ENV=production.
7. Test: SOS → SMS arrives, your phone + contacts' phones ring, everyone hears the announcement and joins
   conference room SOS-XXXXXXXX (one room per SOS).

Notes: each URL must be the exact public HTTPS address (Twilio signs requests over the URL — a wrong or
different URL gives 403). Full links only (shortened URLs are not allowed for India). The default SMS contains
an emoji, so it is sent as UCS-2 (70 chars/segment) and uses more trial credit; shorten it with SMS_TEMPLATE.
