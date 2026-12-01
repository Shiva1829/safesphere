import mongoose, { Document, Schema } from 'mongoose';

export interface INotificationLog extends Document {
  owner: mongoose.Types.ObjectId;
  relatedIncident?: mongoose.Types.ObjectId;
  relatedJourney?: mongoose.Types.ObjectId;
  channel: 'email' | 'sms' | 'voice';
  recipientName: string;
  recipientAddress: string; // email or phone (hashed in production)
  notificationType: 'sos_alert' | 'missed_checkin' | 'journey_update';
  status: 'pending' | 'initiated' | 'ringing' | 'connected' | 'sent' | 'delivered' | 'failed' | 'cancelled';
  providerMessageId?: string;
  attemptTime: Date;
  errorMessage?: string; // No secrets, no stack traces
  /** Provider-reported detail (e.g. Exotel DetailedStatus). */
  deliveryDetail?: string;
  /** Number of automatic retries already made for this notification. */
  retryCount: number;
  nextRetryAt?: Date;
  /** Set once a failed notification has been superseded by a retry, so it is not retried twice. */
  retried?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const notificationLogSchema = new Schema<INotificationLog>(
  {
    owner: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    relatedIncident: {
      type: Schema.Types.ObjectId,
      ref: 'Incident',
    },
    relatedJourney: {
      type: Schema.Types.ObjectId,
      ref: 'Journey',
    },
    channel: {
      type: String,
      enum: ['email', 'sms', 'voice'],
      required: true,
    },
    recipientName: {
      type: String,
      required: true,
      trim: true,
    },
    recipientAddress: {
      type: String,
      required: true,
      trim: true,
    },
    notificationType: {
      type: String,
      enum: ['sos_alert', 'missed_checkin', 'journey_update'],
      required: true,
    },
    status: {
      type: String,
      enum: ['pending', 'initiated', 'ringing', 'connected', 'sent', 'delivered', 'failed', 'cancelled'],
      default: 'pending',
    },
    providerMessageId: { type: String },
    attemptTime: { type: Date, default: Date.now },
    errorMessage: { type: String, maxlength: 500 },
    deliveryDetail: { type: String, maxlength: 200 },
    retryCount: { type: Number, default: 0 },
    nextRetryAt: { type: Date },
    retried: { type: Boolean, default: false },
  },
  { timestamps: true }
);

notificationLogSchema.index({ owner: 1, attemptTime: -1 });
notificationLogSchema.index({ relatedIncident: 1 });
notificationLogSchema.index({ channel: 1, status: 1, retried: 1, nextRetryAt: 1 });

export default mongoose.model<INotificationLog>('NotificationLog', notificationLogSchema);
