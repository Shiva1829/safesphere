import mongoose, { Document, Schema } from 'mongoose';

export interface ICheckIn extends Document {
  owner: mongoose.Types.ObjectId;
  journey: mongoose.Types.ObjectId;
  checkInTime: Date;
  status: 'on_time' | 'late' | 'missed';
  notes?: string;
  location?: {
    lat: number;
    lng: number;
  };
  createdAt: Date;
  updatedAt: Date;
}

const checkInSchema = new Schema<ICheckIn>(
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
      required: true,
      index: true,
    },
    checkInTime: {
      type: Date,
      required: true,
      default: Date.now,
    },
    status: {
      type: String,
      enum: ['on_time', 'late', 'missed'],
      default: 'on_time',
    },
    notes: {
      type: String,
      trim: true,
      maxlength: 300,
    },
    location: {
      lat: { type: Number },
      lng: { type: Number },
    },
  },
  { timestamps: true }
);

checkInSchema.index({ journey: 1, checkInTime: -1 });

export default mongoose.model<ICheckIn>('CheckIn', checkInSchema);
