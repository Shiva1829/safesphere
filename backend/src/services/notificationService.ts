import nodemailer from 'nodemailer';
import crypto from 'crypto';
import NotificationLog from '../models/NotificationLog';
import TrackingToken from '../models/TrackingToken';
import mongoose from 'mongoose';

// ─── Transport ────────────────────────────────────────────────────────────────

const createTransport = () => {
  const { EMAIL_HOST, EMAIL_PORT, EMAIL_SECURE, EMAIL_USER, EMAIL_PASS } = process.env;

  if (!EMAIL_HOST || !EMAIL_USER || !EMAIL_PASS) {
    console.warn('[Email] Email provider not configured. Notifications will be logged but not sent.');
    return null;
  }

  return nodemailer.createTransport({
    host: EMAIL_HOST,
    port: parseInt(EMAIL_PORT || '587'),
    secure: EMAIL_SECURE === 'true',
    auth: { user: EMAIL_USER, pass: EMAIL_PASS },
  });
};

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] as string);

export const sendVoiceCallConsentEmail = async (options: {
  to: string;
  contactName: string;
  confirmationUrl: string;
}): Promise<void> => {
  const transporter = createTransport();
  if (!transporter) throw new Error('Email provider is not configured.');

  const safeName = escapeHtml(options.contactName);
  const safeConfirmationUrl = escapeHtml(options.confirmationUrl);
  await transporter.sendMail({
    from: process.env.EMAIL_FROM || 'SafeSphere <noreply@safesphere.app>',
    to: options.to,
    subject: 'SafeSphere emergency voice-call consent request',
    html: `<p>Hello ${safeName},</p>
      <p>A SafeSphere user has requested your permission to call you by voice during an emergency.</p>
      <p>No voice calls will be made to you unless you explicitly confirm consent.</p>
      <p><a href="${safeConfirmationUrl}">Review this request</a></p>
      <p>The link expires in 48 hours. If you did not expect this request, you can decline it on the review page.</p>`,
    text: `Hello ${options.contactName},\n\nA SafeSphere user has requested your permission to call you by voice during an emergency. No voice calls will be made to you unless you explicitly confirm consent.\n\nReview this request: ${options.confirmationUrl}\n\nThe link expires in 48 hours. If you did not expect this request, you can decline it on the review page.`,
  });
};

/** Simple Google Maps URL — needs no API key. */
export const googleMapsUrl = (lat: number, lng: number): string =>
  `https://www.google.com/maps?q=${lat},${lng}`;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface LocationInfo {
  lat: number;
  lng: number;
  accuracy?: number;
  capturedAt: Date;
  address?: string;           // reverse-geocoded, may be absent
  freshness: 'current' | 'last_known' | 'unavailable';
}

export interface JourneyInfo {
  journeyId: string;
  originLabel?: string;
  destinationLabel?: string;
  startTime?: Date;
  expectedArrival?: Date;
  status: string;
  latestLocation?: { lat: number; lng: number };
  latestLocationTime?: Date;
}

interface NotifyContactsOptions {
  ownerId: string;
  contacts: Array<{ name: string; email?: string; phone?: string }>;
  subject: string;
  htmlBody: string;
  textBody: string;
  notificationType: 'sos_alert' | 'missed_checkin' | 'journey_update';
  relatedIncidentId?: string;
  relatedJourneyId?: string;
}

// ─── Core send function (unchanged from original) ─────────────────────────────

export const notifyTrustedContacts = async (
  options: NotifyContactsOptions
): Promise<{ notified: number; failed: number }> => {
  const transporter = createTransport();
  let notified = 0;
  let failed = 0;

  for (const contact of options.contacts) {
    if (!contact.email) continue; // Skip contacts without email

    const logEntry = new NotificationLog({
      owner: new mongoose.Types.ObjectId(options.ownerId),
      relatedIncident: options.relatedIncidentId
        ? new mongoose.Types.ObjectId(options.relatedIncidentId)
        : undefined,
      relatedJourney: options.relatedJourneyId
        ? new mongoose.Types.ObjectId(options.relatedJourneyId)
        : undefined,
      channel: 'email',
      recipientName: contact.name,
      recipientAddress: contact.email,
      notificationType: options.notificationType,
      status: 'pending',
      attemptTime: new Date(),
    });

    if (!transporter) {
      logEntry.status = 'failed';
      logEntry.errorMessage = 'Email provider not configured on server.';
      await logEntry.save();
      console.warn(`[Notification] Would have emailed ${contact.name} <${contact.email}> — provider not configured.`);
      failed++;
      continue;
    }

    try {
      const info = await transporter.sendMail({
        from: process.env.EMAIL_FROM || 'SafeSphere <noreply@safesphere.app>',
        to: contact.email,
        subject: options.subject,
        html: options.htmlBody,
        text: options.textBody,
      });

      logEntry.status = 'sent';
      logEntry.providerMessageId = info.messageId;
      await logEntry.save();
      notified++;
      console.info(`[Notification] Email sent to ${contact.name}: ${info.messageId}`);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Unknown email error';
      logEntry.status = 'failed';
      logEntry.errorMessage = errorMsg.substring(0, 500);
      await logEntry.save();
      failed++;
      console.error(`[Notification] Failed to email ${contact.name}:`, errorMsg);
    }
  }

  return { notified, failed };
};

// ─── Token generation for secure tracking links ───────────────────────────────

/**
 * Generates a cryptographically secure tracking token for one contact.
 * Returns the raw token (sent in the email link) — the hash is stored in DB.
 * Tokens expire in 24 hours and are scoped to one incident + journey + contact.
 */
export const generateTrackingToken = async (params: {
  incidentId: string;
  journeyId?: string;
  ownerId: string;
  contactName: string;
  contactEmail?: string;
  contactPhone?: string;
  expiryHours?: number;
}): Promise<string> => {
  const rawToken = crypto.randomBytes(40).toString('hex'); // 80 hex chars, 320 bits
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + (params.expiryHours ?? 24) * 60 * 60 * 1000);

  await TrackingToken.create({
    tokenHash,
    incident: new mongoose.Types.ObjectId(params.incidentId),
    journey: params.journeyId ? new mongoose.Types.ObjectId(params.journeyId) : undefined,
    owner: new mongoose.Types.ObjectId(params.ownerId),
    contactName: params.contactName,
    contactEmail: params.contactEmail,
    contactPhone: params.contactPhone,
    expiresAt,
  });

  return rawToken;
};

/**
 * Validates a raw token from a tracking link request.
 * Returns the token document if valid, null if expired/revoked/not found.
 */
export const validateTrackingToken = async (rawToken: string) => {
  if (!rawToken || rawToken.length < 40) return null;
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const doc = await TrackingToken.findOne({ tokenHash });
  if (!doc) return null;
  if (doc.revoked) return null;
  if (doc.expiresAt < new Date()) return null;
  return doc;
};

// ─── SOS Email template (upgraded) ───────────────────────────────────────────

export interface SOSEmailOptions {
  userName: string;
  incidentId: string;
  timestamp: string;
  location?: LocationInfo;
  journey?: JourneyInfo;
  trackingUrl?: string;   // secure tracking page link (per-contact token URL)
}

/**
 * Build the rich SOS email. All coordinate-derived URLs use REAL validated
 * coordinates only. If location is unavailable, the email clearly says so —
 * it does not invent coordinates or display a fake map.
 */
export const buildSOSEmailTemplate = (
  userNameOrOptions: string | SOSEmailOptions,
  locationStrLegacy?: string,
  incidentIdLegacy?: string,
  timestampLegacy?: string
): { html: string; text: string } => {

  // ── Legacy call-site compatibility (old 4-arg signature) ──────────────────
  if (typeof userNameOrOptions === 'string') {
    const userName = userNameOrOptions;
    const locationStr = locationStrLegacy ?? 'Location not available';
    const incidentId = incidentIdLegacy ?? '';
    const timestamp = timestampLegacy ?? new Date().toLocaleString();
    return buildLegacySOSEmail(userName, locationStr, incidentId, timestamp);
  }

  // ── Rich call-site (new SOSEmailOptions) ──────────────────────────────────
  const opts = userNameOrOptions;
  return buildRichSOSEmail(opts);
};

// ─── Rich SOS email builder ───────────────────────────────────────────────────

function buildRichSOSEmail(opts: SOSEmailOptions): { html: string; text: string } {
  const { userName, incidentId, timestamp, location, journey, trackingUrl } = opts;

  // ── Location block ──────────────────────────────────────────────────────
  const hasCoords = location && location.freshness !== 'unavailable';
  const lat = hasCoords ? location!.lat : null;
  const lng = hasCoords ? location!.lng : null;

  const mapUrl = (lat !== null && lng !== null)
    ? googleMapsUrl(lat, lng)
    : null;

  const coordStr = (lat !== null && lng !== null)
    ? `${lat.toFixed(6)}, ${lng.toFixed(6)}`
    : null;

  const freshnessLabel = location?.freshness === 'current'
    ? '✅ Fresh location (within last 60 seconds)'
    : location?.freshness === 'last_known'
    ? '⚠️ Last known location (may not be current position)'
    : '❌ Location unavailable';

  const freshnessColor = location?.freshness === 'current'
    ? '#00c853'
    : location?.freshness === 'last_known'
    ? '#ff8f00'
    : '#e53935';

  const locationUpdated = location?.capturedAt
    ? new Date(location.capturedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
    : 'Unknown';

  // ── Map button HTML ─────────────────────────────────────────────────────
  const mapButtonHtml = mapUrl
    ? `
      <div style="text-align:center; margin: 20px 0;">
        <a href="${mapUrl}" target="_blank" rel="noopener noreferrer"
           style="display:inline-block; background:#1565c0; color:#fff; text-decoration:none;
                  padding:12px 28px; border-radius:8px; font-weight:700; font-size:15px;
                  letter-spacing:0.3px;">
          🗺️ View Current Location on Map
        </a>
        <div style="margin-top:8px; font-size:11px; color:#888;">
          Opens Google Maps at the SOS location
        </div>
      </div>`
    : `
      <div style="background:#fff3e0; border-left:4px solid #ff8f00; padding:12px 16px;
                  border-radius:4px; margin:16px 0; color:#bf360c;">
        <strong>⚠️ Map unavailable</strong> — GPS coordinates were not obtained at the time of the SOS alert.
      </div>`;

  // ── Tracking button HTML ────────────────────────────────────────────────
  const trackingButtonHtml = trackingUrl
    ? `
      <div style="text-align:center; margin:20px 0;">
        <a href="${trackingUrl}" target="_blank" rel="noopener noreferrer"
           style="display:inline-block; background:#c62828; color:#fff; text-decoration:none;
                  padding:12px 28px; border-radius:8px; font-weight:700; font-size:15px;
                  letter-spacing:0.3px;">
          📡 Track Live Journey
        </a>
        <div style="margin-top:8px; font-size:11px; color:#888;">
          Secure link — expires in 24 hours · Access limited to authorised contacts
        </div>
      </div>`
    : '';

  // ── Journey section HTML ────────────────────────────────────────────────
  const journeyHtml = journey
    ? `
      <div style="margin:24px 0 0 0;">
        <div style="background:#e3f2fd; border-left:4px solid #1565c0; padding:14px 16px; border-radius:4px;">
          <div style="font-weight:700; font-size:14px; color:#0d47a1; margin-bottom:10px;">
            🗺️ JOURNEY INFORMATION
          </div>
          <table style="width:100%; border-collapse:collapse; font-size:13px;">
            ${journey.originLabel ? `
            <tr>
              <td style="padding:5px 8px; color:#555; width:38%;">Starting point:</td>
              <td style="padding:5px 8px; color:#212121; font-weight:600;">${journey.originLabel}</td>
            </tr>` : ''}
            ${journey.destinationLabel ? `
            <tr>
              <td style="padding:5px 8px; color:#555;">Destination:</td>
              <td style="padding:5px 8px; color:#212121; font-weight:600;">${journey.destinationLabel}</td>
            </tr>` : ''}
            ${journey.startTime ? `
            <tr>
              <td style="padding:5px 8px; color:#555;">Journey started:</td>
              <td style="padding:5px 8px; color:#212121;">${new Date(journey.startTime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</td>
            </tr>` : ''}
            ${journey.expectedArrival ? `
            <tr>
              <td style="padding:5px 8px; color:#555;">Expected arrival:</td>
              <td style="padding:5px 8px; color:#212121;">${new Date(journey.expectedArrival).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</td>
            </tr>` : ''}
            <tr>
              <td style="padding:5px 8px; color:#555;">Journey status:</td>
              <td style="padding:5px 8px; color:#b71c1c; font-weight:700; text-transform:uppercase;">⚠️ EMERGENCY</td>
            </tr>
          </table>
        </div>
      </div>`
    : '';

  // ── Full HTML ───────────────────────────────────────────────────────────
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>SafeSphere SOS Alert</title></head>
<body style="margin:0; padding:0; background:#f5f5f5; font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:620px; margin:20px auto; background:#fff; border-radius:10px;
              overflow:hidden; box-shadow:0 2px 12px rgba(0,0,0,0.12);">

    <!-- Header -->
    <div style="background:linear-gradient(135deg,#b71c1c,#e53935); padding:28px 24px; text-align:center;">
      <div style="font-size:36px; margin-bottom:8px;">🚨</div>
      <h1 style="color:#fff; margin:0; font-size:24px; font-weight:800; letter-spacing:0.5px;">
        SOS ALERT — SafeSphere
      </h1>
      <div style="color:rgba(255,255,255,0.85); font-size:13px; margin-top:6px;">
        Emergency notification • Immediate attention required
      </div>
    </div>

    <!-- Body -->
    <div style="padding:28px 24px;">

      <!-- Who -->
      <div style="background:#fce4e4; border:1.5px solid #ef9a9a; border-radius:8px;
                  padding:16px 20px; margin-bottom:24px; text-align:center;">
        <div style="font-size:18px; font-weight:800; color:#b71c1c;">
          ${userName} needs help!
        </div>
        <div style="color:#c62828; font-size:14px; margin-top:4px;">
          ${userName} has activated an SOS alert. Please check their location and try to contact them immediately.
        </div>
      </div>

      <!-- Emergency details -->
      <div style="margin-bottom:20px;">
        <div style="font-weight:700; font-size:13px; color:#b71c1c; text-transform:uppercase;
                    letter-spacing:1px; margin-bottom:10px; border-bottom:2px solid #ffcdd2;
                    padding-bottom:6px;">
          🚨 EMERGENCY DETAILS
        </div>
        <table style="width:100%; border-collapse:collapse; font-size:13px;">
          <tr>
            <td style="padding:7px 10px; background:#fafafa; border-radius:4px; color:#555; width:38%;">
              <strong>User name:</strong>
            </td>
            <td style="padding:7px 10px; color:#212121; font-weight:600;">${userName}</td>
          </tr>
          <tr>
            <td style="padding:7px 10px; color:#555;"><strong>SOS activated at:</strong></td>
            <td style="padding:7px 10px; color:#212121;">${timestamp}</td>
          </tr>
          <tr>
            <td style="padding:7px 10px; background:#fafafa; border-radius:4px; color:#555;">
              <strong>Incident status:</strong>
            </td>
            <td style="padding:7px 10px; color:#b71c1c; font-weight:700;">OPEN — Active Emergency</td>
          </tr>
          <tr>
            <td style="padding:7px 10px; color:#555;"><strong>Incident ID:</strong></td>
            <td style="padding:7px 10px; font-family:monospace; font-size:12px; color:#444;">${incidentId}</td>
          </tr>
        </table>
      </div>

      <!-- Location -->
      <div style="margin-bottom:20px;">
        <div style="font-weight:700; font-size:13px; color:#1565c0; text-transform:uppercase;
                    letter-spacing:1px; margin-bottom:10px; border-bottom:2px solid #bbdefb;
                    padding-bottom:6px;">
          📍 CURRENT LOCATION
        </div>

        ${hasCoords ? `
        <table style="width:100%; border-collapse:collapse; font-size:13px;">
          ${location!.address ? `
          <tr>
            <td style="padding:7px 10px; background:#fafafa; border-radius:4px; color:#555; width:38%;">
              <strong>Address:</strong>
            </td>
            <td style="padding:7px 10px; color:#212121; font-weight:600;">${location!.address}</td>
          </tr>` : ''}
          <tr>
            <td style="padding:7px 10px; color:#555;"><strong>Latitude:</strong></td>
            <td style="padding:7px 10px; color:#212121; font-family:monospace;">${lat!.toFixed(6)}</td>
          </tr>
          <tr>
            <td style="padding:7px 10px; background:#fafafa; border-radius:4px; color:#555;">
              <strong>Longitude:</strong>
            </td>
            <td style="padding:7px 10px; color:#212121; font-family:monospace;">${lng!.toFixed(6)}</td>
          </tr>
          ${location!.accuracy ? `
          <tr>
            <td style="padding:7px 10px; color:#555;"><strong>GPS accuracy:</strong></td>
            <td style="padding:7px 10px; color:#212121;">±${location!.accuracy.toFixed(0)} metres</td>
          </tr>` : ''}
          <tr>
            <td style="padding:7px 10px; background:#fafafa; border-radius:4px; color:#555;">
              <strong>Last updated:</strong>
            </td>
            <td style="padding:7px 10px; color:#212121;">${locationUpdated}</td>
          </tr>
          <tr>
            <td style="padding:7px 10px; color:#555;"><strong>Location status:</strong></td>
            <td style="padding:7px 10px; font-weight:700; color:${freshnessColor};">${freshnessLabel}</td>
          </tr>
        </table>
        ` : `
        <div style="background:#fff3e0; border:1.5px solid #ffe0b2; border-radius:8px;
                    padding:14px 18px; color:#bf360c; font-size:13px;">
          <strong>⚠️ Location currently unavailable</strong><br>
          GPS coordinates were not available when the SOS was activated. This may be because
          location permission was denied, the device was offline, or GPS had not yet acquired a
          signal. Please contact ${userName} directly or notify emergency services.
        </div>
        `}
      </div>

      <!-- Map button -->
      ${mapButtonHtml}

      <!-- Journey -->
      ${journeyHtml}

      <!-- Tracking button -->
      ${trackingButtonHtml}

      <!-- Emergency instructions -->
      <div style="background:#fff8e1; border-left:4px solid #ffc107; padding:14px 18px;
                  border-radius:4px; margin:24px 0 16px 0; font-size:13px; color:#5d4037;">
        <strong>⚠️ What to do now:</strong><br>
        <ol style="margin:8px 0 0 0; padding-left:18px; line-height:1.8;">
          <li>Try to call or message <strong>${userName}</strong> immediately.</li>
          <li>If unreachable, use the map link above to view their last known location.</li>
          <li>If you believe they are in danger, contact emergency services.</li>
        </ol>
      </div>

      <!-- Emergency numbers -->
      <div style="text-align:center; padding:14px; background:#f5f5f5; border-radius:8px;
                  font-size:13px; color:#555; margin-bottom:8px;">
        <strong>Emergency Numbers (India):</strong><br>
        Police: <strong>112</strong> &nbsp;·&nbsp; Ambulance: <strong>108</strong>
        &nbsp;·&nbsp; Women Helpline: <strong>1091</strong>
      </div>

      <p style="color:#999; font-size:11px; text-align:center; margin-top:16px;">
        This alert was automatically sent by SafeSphere. Do not reply to this email.<br>
        The tracking link above is personal and time-limited. Do not share it with others.
      </p>
    </div>
  </div>
</body>
</html>`;

  // ── Plain-text fallback ─────────────────────────────────────────────────
  const text = [
    `SOS ALERT — SafeSphere`,
    ``,
    `${userName} has activated an SOS alert and needs assistance.`,
    ``,
    `EMERGENCY DETAILS`,
    `User name      : ${userName}`,
    `SOS activated  : ${timestamp}`,
    `Incident status: OPEN`,
    `Incident ID    : ${incidentId}`,
    ``,
    `CURRENT LOCATION`,
    hasCoords
      ? [
          location!.address ? `Address        : ${location!.address}` : null,
          `Latitude       : ${lat!.toFixed(6)}`,
          `Longitude      : ${lng!.toFixed(6)}`,
          location!.accuracy ? `GPS accuracy   : ±${location!.accuracy.toFixed(0)} m` : null,
          `Last updated   : ${locationUpdated}`,
          `Status         : ${freshnessLabel}`,
          ``,
          mapUrl ? `Google Maps    : ${mapUrl}` : null,
        ].filter(Boolean).join('\n')
      : 'Location currently unavailable — GPS coordinates were not obtained.',
    ``,
    journey
      ? [
          `JOURNEY INFORMATION`,
          journey.originLabel ? `Origin         : ${journey.originLabel}` : null,
          journey.destinationLabel ? `Destination    : ${journey.destinationLabel}` : null,
          journey.startTime ? `Started        : ${new Date(journey.startTime).toLocaleString()}` : null,
          journey.expectedArrival ? `Expected ETA   : ${new Date(journey.expectedArrival).toLocaleString()}` : null,
          `Journey status : EMERGENCY`,
          ``,
        ].filter(Boolean).join('\n')
      : null,
    trackingUrl ? `LIVE TRACKING  : ${trackingUrl}` : null,
    ``,
    `Please contact ${userName} immediately.`,
    `Emergency services — Police: 112 | Ambulance: 108 | Women Helpline: 1091`,
    ``,
    `This alert was sent by SafeSphere. Do not reply to this email.`,
    trackingUrl ? `The tracking link is personal and time-limited. Do not share it.` : null,
  ].filter((l) => l !== null && l !== undefined).join('\n');

  return { html, text };
}

// ─── Legacy SOS email (preserved for backward compatibility) ──────────────────

function buildLegacySOSEmail(
  userName: string,
  locationStr: string,
  incidentId: string,
  timestamp: string
): { html: string; text: string } {
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #f9f9f9; border-radius: 8px; overflow: hidden;">
      <div style="background: #dc3545; padding: 20px; text-align: center;">
        <h1 style="color: white; margin: 0;">🚨 SOS ALERT — SafeSphere</h1>
      </div>
      <div style="padding: 24px;">
        <p style="font-size: 16px; color: #333;">
          <strong>${userName}</strong> has activated an SOS alert and needs assistance.
        </p>
        <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
          <tr>
            <td style="padding: 8px; background: #f0f0f0; font-weight: bold; border-radius: 4px;">Time:</td>
            <td style="padding: 8px;">${timestamp}</td>
          </tr>
          <tr>
            <td style="padding: 8px; background: #f0f0f0; font-weight: bold; border-radius: 4px;">Location:</td>
            <td style="padding: 8px;">${locationStr}</td>
          </tr>
          <tr>
            <td style="padding: 8px; background: #f0f0f0; font-weight: bold; border-radius: 4px;">Incident ID:</td>
            <td style="padding: 8px; font-family: monospace;">${incidentId}</td>
          </tr>
        </table>
        <div style="background: #fff3cd; border-left: 4px solid #ffc107; padding: 12px; margin: 16px 0; border-radius: 4px;">
          <strong>Important:</strong> Please try to contact ${userName} immediately and, if necessary, contact local emergency services (Police: 100, Ambulance: 108) to verify their safety.
        </div>
        <p style="color: #666; font-size: 13px;">This alert was sent by SafeSphere. Do not reply to this email.</p>
      </div>
    </div>
  `;

  const text = `SOS ALERT — SafeSphere\n\n${userName} has activated an SOS alert.\n\nTime: ${timestamp}\nLocation: ${locationStr}\nIncident ID: ${incidentId}\n\nPlease contact ${userName} immediately. If necessary, contact local emergency services (Police: 100, Ambulance: 108).`;

  return { html, text };
}

// ─── Missed check-in template (unchanged) ─────────────────────────────────────

export const buildMissedCheckInTemplate = (
  userName: string,
  journeyDestination: string,
  expectedArrival: string,
  journeyId: string
): { html: string; text: string } => {
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #f9f9f9; border-radius: 8px; overflow: hidden;">
      <div style="background: #fd7e14; padding: 20px; text-align: center;">
        <h1 style="color: white; margin: 0;">⚠️ Missed Check-In — SafeSphere</h1>
      </div>
      <div style="padding: 24px;">
        <p style="font-size: 16px; color: #333;">
          <strong>${userName}</strong> missed a scheduled check-in during their journey.
        </p>
        <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
          <tr>
            <td style="padding: 8px; background: #f0f0f0; font-weight: bold;">Destination:</td>
            <td style="padding: 8px;">${journeyDestination}</td>
          </tr>
          <tr>
            <td style="padding: 8px; background: #f0f0f0; font-weight: bold;">Expected Arrival:</td>
            <td style="padding: 8px;">${expectedArrival}</td>
          </tr>
          <tr>
            <td style="padding: 8px; background: #f0f0f0; font-weight: bold;">Journey ID:</td>
            <td style="padding: 8px; font-family: monospace;">${journeyId}</td>
          </tr>
        </table>
        <p>Please try to contact ${userName} to confirm their safety.</p>
        <p style="color: #666; font-size: 13px;">Sent by SafeSphere.</p>
      </div>
    </div>
  `;

  const text = `Missed Check-In — SafeSphere\n\n${userName} missed a scheduled check-in.\n\nDestination: ${journeyDestination}\nExpected Arrival: ${expectedArrival}\nJourney ID: ${journeyId}\n\nPlease contact ${userName} to confirm their safety.`;

  return { html, text };
};
