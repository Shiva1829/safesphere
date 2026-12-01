import { NextFunction, Request, Response } from 'express';
import { ApiError } from '../middleware/errorHandler';
import {
  ExotelCallbackPayload,
  handleExotelCallback,
} from '../services/voiceCallService';

export const exotelVoiceCallCallback = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const payload = req.body as ExotelCallbackPayload | undefined;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    next(new ApiError('Invalid Exotel callback payload.', 400));
    return;
  }

  try {
    await handleExotelCallback(payload);
    res.status(200).end();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Invalid Exotel callback')) {
      next(new ApiError('Invalid Exotel callback authentication.', 403));
      return;
    }
    if (error instanceof Error && error.message.startsWith('Exotel callback does not match')) {
      next(new ApiError('Exotel callback does not match an active call.', 403));
      return;
    }
    if (error instanceof Error && error.message.startsWith('Exotel callback is missing')) {
      next(new ApiError('Exotel callback is missing required fields.', 400));
      return;
    }
    if (error instanceof Error && error.message.startsWith('Malformed Exotel callback')) {
      next(new ApiError('Malformed Exotel callback payload.', 400));
      return;
    }
    next(error);
  }
};
