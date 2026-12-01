import mongoose, { Document, Schema } from 'mongoose';

/**
 * TrackingToken — cryptographically secure, time-limited access token for
 * trusted contacts to view a journey's live location.
 *
 * Security design:
 *  • The raw token is NEVER stored — only its SHA-256 hash.
 *  • Each token is scoped to one incident + one journey + one contact.
 *  • Tokens expire automatically (TTL index on expiresAt).
 *  • Individual tokens can be revoked via the `revoked` flag.
 */
export interface ITrackingToken extends Document {
  tokenHash: string;            // SHA-256(rawToken), hex-encoded
  incident: mongoose.Types.ObjectId;
  journey?: mongoose.Types.ObjectId;
  owner: mongoose.Types.ObjectId; // journey/incident owner
  contactName: string;          // display only — not used for auth
  contactEmail?: string;        // display only — not used for auth (SMS-only contacts have none)
  contactPhone?: string;        // display only — not used for auth
  expiresAt: Date;
  revoked: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const trackingTokenSchema = new Schema<ITrackingToken>(
  {
    tokenHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    incident: {
      type: Schema.Types.ObjectId,
      ref: 'Incident',
      required: true,
      index: true,
    },
    journey: {
      type: Schema.Types.ObjectId,
      ref: 'Journey',
    },
    owner: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    contactName: { type: String, required: true, trim: true },
    contactEmail: { type: String, trim: true, lowercase: true },
    contactPhone: { type: String, trim: true },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    revoked: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true }
);

// TTL index — MongoDB auto-deletes expired documents (background cleanup);
// the `revoked` flag handles explicit mid-life revocation.
trackingTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model<ITrackingToken>('TrackingToken', trackingTokenSchema);
