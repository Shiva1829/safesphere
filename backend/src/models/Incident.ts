import mongoose, { Document, Schema } from 'mongoose';

export interface IIncident extends Document {
  owner: mongoose.Types.ObjectId;
  journey?: mongoose.Types.ObjectId;
  incidentType: 'sos' | 'unsafe_feeling' | 'route_deviation' | 'safety_incident' | 'other';
  source: 'manual' | 'safety';
  sourceKey?: string;
  acknowledgementDeadlineAt?: Date;
  voiceCallCampaignRequested: boolean;
  createdAt: Date;
  locationSnapshot?: {
    lat: number;
    lng: number;
    accuracy?: number;
    capturedAt: Date;
  };
  status: 'open' | 'acknowledged' | 'resolved' | 'cancelled';
  notificationStatus: {
    attempted: boolean;
    contactsNotified: number;
    contactsFailed: number;
    lastAttemptTime?: Date;
  };
  /** Most recent GPS fix pushed by the user's device while the emergency is active. */
  latestLocation?: {
    lat: number;
    lng: number;
    accuracy?: number;
    capturedAt: Date;
    source?: 'web' | 'android' | 'journey';
  };
  /** Rolling location history (capped) for the tracking page / audit. */
  locationHistory: Array<{
    lat: number;
    lng: number;
    accuracy?: number;
    capturedAt: Date;
    source?: 'web' | 'android' | 'journey';
  }>;
  /** Where the SOS was activated from. */
  triggerSource: 'web' | 'android' | 'voice' | 'api';
  resolutionTime?: Date;
  notes?: string;
  updatedAt: Date;
}

const incidentSchema = new Schema<IIncident>(
  {
    owner: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    journey: {
      type: Schema.Types.ObjectId,
      ref: 'Journey',
    },
    incidentType: {
      type: String,
      enum: ['sos', 'unsafe_feeling', 'route_deviation', 'safety_incident', 'other'],
      default: 'sos',
    },
    source: {
      type: String,
      enum: ['manual', 'safety'],
      default: 'manual',
      required: true,
    },
    sourceKey: { type: String, unique: true, sparse: true },
    acknowledgementDeadlineAt: { type: Date },
    voiceCallCampaignRequested: { type: Boolean, default: false },
    locationSnapshot: {
      lat: { type: Number },
      lng: { type: Number },
      accuracy: { type: Number },
      capturedAt: { type: Date },
    },
    status: {
      type: String,
      enum: ['open', 'acknowledged', 'resolved', 'cancelled'],
      default: 'open',
      index: true,
    },
    notificationStatus: {
      attempted: { type: Boolean, default: false },
      contactsNotified: { type: Number, default: 0 },
      contactsFailed: { type: Number, default: 0 },
      lastAttemptTime: { type: Date },
    },
    latestLocation: {
      lat: { type: Number },
      lng: { type: Number },
      accuracy: { type: Number },
      capturedAt: { type: Date },
      source: { type: String, enum: ['web', 'android', 'journey'] },
    },
    locationHistory: {
      type: [{
        _id: false,
        lat: { type: Number, required: true },
        lng: { type: Number, required: true },
        accuracy: { type: Number },
        capturedAt: { type: Date, required: true },
        source: { type: String, enum: ['web', 'android', 'journey'] },
      }],
      default: [],
    },
    triggerSource: {
      type: String,
      enum: ['web', 'android', 'voice', 'api'],
      default: 'web',
    },
    resolutionTime: { type: Date },
    notes: { type: String, trim: true, maxlength: 500 },
  },
  { timestamps: true }
);

incidentSchema.index({ owner: 1, createdAt: -1 });
incidentSchema.index({ owner: 1, status: 1 });
incidentSchema.index({ journey: 1, status: 1, source: 1 });

export default mongoose.model<IIncident>('Incident', incidentSchema);
