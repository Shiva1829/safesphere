// ─── Core Types ───────────────────────────────────────────────────────────────

export interface User {
  id: string;
  name: string;
  email: string;
  phone?: string;
  profileSettings: {
    defaultCheckInInterval: number;
    defaultGracePeriod: number;
    shareLocationOnSOS: boolean;
  };
  notificationPreferences: {
    emailAlerts: boolean;
    missedCheckInAlert: boolean;
    sosAlert: boolean;
  };
  createdAt: string;
}

export interface TrustedContact {
  _id: string;
  name: string;
  email?: string;
  phone?: string;
  relationship?: string;
  priority: number;
  isActive: boolean;
  smsEnabled?: boolean;
  voiceCallConsent: boolean;
  voiceCallConsentAt?: string;
  voiceCallConsentRevokedAt?: string;
  voiceCallConsentDeclinedAt?: string;
  voiceCallConsentRequestedAt?: string;
  verificationStatus: 'unverified' | 'pending' | 'verified';
  createdAt: string;
}

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface JourneyRoute {
  id: string;
  routeIndex: number;
  distanceMeters: number;
  durationSeconds: number;
  geometry: Coordinates[];
}

export interface Journey {
  _id: string;
  origin: { coordinates: Coordinates; label: string };
  destination: { coordinates: Coordinates; label: string };
  startTime?: string;
  expectedArrival?: string;
  actualCompletion?: string;
  status: 'planned' | 'active' | 'completed' | 'cancelled';
  checkInConfig: {
    intervalMinutes: number;
    gracePeriodMinutes: number;
    deadlineTime?: string;
  };
  latestLocation?: Coordinates;
  selectedRoute?: JourneyRoute;
  missedCheckInAlertSent: boolean;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CheckIn {
  _id: string;
  journey: string;
  checkInTime: string;
  status: 'on_time' | 'late' | 'missed';
  notes?: string;
  location?: Coordinates;
  createdAt: string;
}

export interface Incident {
  _id: string;
  journey?: string | Journey;
  incidentType: 'sos' | 'unsafe_feeling' | 'route_deviation' | 'other';
  locationSnapshot?: {
    lat: number;
    lng: number;
    accuracy?: number;
    capturedAt: string;
  };
  status: 'open' | 'acknowledged' | 'resolved' | 'cancelled';
  notificationStatus: {
    attempted: boolean;
    contactsNotified: number;
    contactsFailed: number;
    lastAttemptTime?: string;
  };
  resolutionTime?: string;
  notes?: string;
  triggerSource?: 'web' | 'android' | 'voice' | 'api';
  createdAt: string;
  updatedAt: string;
}

/** GET /api/incidents/:id/status — drives the live emergency dashboard. */
export interface NotificationRow {
  id: string;
  name: string;
  to: string;
  status: string;
  error?: string;
  detail?: string;
  retryCount: number;
  at: string;
}

export interface ConferenceParticipant {
  name: string;
  phone: string;
  status: string;
  joinedAt?: string;
  retries?: number;
  error?: string;
}

export interface EmergencyStatus {
  incident: { id: string; status: string; createdAt: string; resolvedAt?: string; triggerSource?: string };
  location: { lat: number; lng: number; accuracy?: number; capturedAt: string; googleMapsUrl: string } | null;
  tracking: { active: boolean; activeLinks: number; lastUpdated: string | null };
  smsViaPhone?: boolean;
  sms: NotificationRow[];
  email: NotificationRow[];
  voice: NotificationRow[];
  call: {
    mode: 'sequential' | 'conference';
    status: string;
    provider: string;
    failureReason?: string;
    conference?: {
      roomId: string;
      activeParticipants: number;
      everConnected: boolean;
      announcementPlayedAt?: string;
      replayCount: number;
    };
    participants?: ConferenceParticipant[];
  } | null;
}

export interface SafetySignal {
  key: 'checkIn' | 'eta' | 'gps' | 'movement' | 'connectivity';
  label: string;
  available: boolean;
  concern: number | null;
  status: string;
  reason: string;
  observedAt?: string;
}

export interface JourneySafetyAssessment {
  journeyId: string;
  journeyStatus: string;
  score: number | null;
  band: 'low' | 'moderate' | 'high' | 'critical' | 'unavailable';
  confidence: number;
  weights: Record<SafetySignal['key'], number>;
  signals: SafetySignal[];
  reasons: string[];
  evaluatedAt: string;
  lastHeartbeatAt?: string;
}

export interface SafetyAnalyticsOverview {
  evaluatedAt: string;
  overall: { score: number; band: JourneySafetyAssessment['band']; confidence: number; journeyId: string } | null;
  activeJourneys: JourneySafetyAssessment[];
  openIncidentCount: number;
  recentAlertCount: number;
  scoreTrend: Array<{ date: string; score: number; confidence: number }>;
  detectionEvents: Array<{
    id: string;
    journeyId: string;
    signal: SafetySignal['key'] | 'overall';
    level: 'moderate' | 'high' | 'critical';
    concern: number;
    message: string;
    detectedAt: string;
  }>;
  detectionTrend: Array<{ date: string; count: number }>;
  journeyDurations: Array<{ journeyId: string; destination: string; plannedMinutes: number | null; actualMinutes: number | null }>;
  timeline: Array<{ id: string; kind: 'detection' | 'incident' | 'checkIn'; title: string; detail: string; journeyId?: string; at: string }>;
  incidents: Array<{
    id: string;
    journeyId?: string;
    incidentType: Incident['incidentType'];
    status: Incident['status'];
    createdAt: string;
    resolutionTime?: string;
    notificationStatus: Incident['notificationStatus'];
  }>;
  notifications: Array<{
    id: string;
    incidentId?: string;
    journeyId?: string;
    type: string;
    channel: 'email' | 'sms';
    status: 'pending' | 'sent' | 'delivered' | 'failed';
    attemptTime: string;
  }>;
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  pages: number;
}

export interface ApiResponse<T> {
  success: boolean;
  message?: string;
  data?: T;
}
