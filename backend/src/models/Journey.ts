import mongoose, { Document, Schema } from 'mongoose';

export interface ICoordinates {
  lat: number;
  lng: number;
}

export interface ICheckInConfig {
  intervalMinutes: number;
  gracePeriodMinutes: number;
  deadlineTime?: Date;
}

export interface IJourneyRoute {
  id: string;
  routeIndex: number;
  distanceMeters: number;
  durationSeconds: number;
  geometry: ICoordinates[];
}

export interface IJourney extends Document {
  owner: mongoose.Types.ObjectId;
  origin: {
    coordinates: ICoordinates;
    label: string;
  };
  destination: {
    coordinates: ICoordinates;
    label: string;
  };
  startTime?: Date;
  expectedArrival?: Date;
  actualCompletion?: Date;
  status: 'planned' | 'active' | 'completed' | 'cancelled';
  checkInConfig: ICheckInConfig;
  selectedRoute?: IJourneyRoute;
  latestLocation?: ICoordinates;
  latestLocationAccuracy?: number;
  latestLocationTime?: Date;
  missedCheckInAlertSent: boolean;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const journeyRouteSchema = new Schema<IJourneyRoute>(
  {
    id: { type: String, required: true },
    routeIndex: { type: Number, required: true, min: 0 },
    distanceMeters: { type: Number, required: true, min: 0 },
    durationSeconds: { type: Number, required: true, min: 0 },
    geometry: {
      type: [{
        lat: { type: Number, required: true, min: -90, max: 90 },
        lng: { type: Number, required: true, min: -180, max: 180 },
      }],
      required: true,
      validate: {
        validator: (points: ICoordinates[]) =>
          Array.isArray(points) && points.length >= 2 && points.length <= 1000,
        message: 'Route geometry must contain between 2 and 1000 coordinate points.',
      },
    },
  },
  { _id: false }
);

const journeySchema = new Schema<IJourney>(
  {
    owner: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    origin: {
      coordinates: {
        lat: { type: Number, required: true },
        lng: { type: Number, required: true },
      },
      label: { type: String, required: true, trim: true },
    },
    destination: {
      coordinates: {
        lat: { type: Number, required: true },
        lng: { type: Number, required: true },
      },
      label: { type: String, required: true, trim: true },
    },
    startTime: { type: Date },
    expectedArrival: { type: Date },
    actualCompletion: { type: Date },
    status: {
      type: String,
      enum: ['planned', 'active', 'completed', 'cancelled'],
      default: 'planned',
      index: true,
    },
    checkInConfig: {
      intervalMinutes: { type: Number, default: 30, min: 5, max: 480 },
      gracePeriodMinutes: { type: Number, default: 10, min: 1, max: 60 },
      deadlineTime: { type: Date },
    },
    selectedRoute: { type: journeyRouteSchema, required: false },
    latestLocation: {
      lat: { type: Number },
      lng: { type: Number },
    },
    latestLocationAccuracy: { type: Number, min: 0 },
    latestLocationTime: { type: Date },
    missedCheckInAlertSent: { type: Boolean, default: false },
    notes: { type: String, trim: true, maxlength: 500 },
  },
  { timestamps: true }
);

journeySchema.index({ owner: 1, status: 1 });
journeySchema.index({ owner: 1, createdAt: -1 });

export default mongoose.model<IJourney>('Journey', journeySchema);
