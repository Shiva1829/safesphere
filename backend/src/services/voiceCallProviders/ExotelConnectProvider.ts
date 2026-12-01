import https from 'node:https';
import type {
  ProviderCallStatusResult,
  StartCallInput,
  StartCallResult,
  VoiceCallProvider,
} from '../voiceCallService';

export class ExotelCallOutcomeUnknownError extends Error {
  readonly outcomeUnknown = true;
}

const publicHttpsUrl = (value: string): URL => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Exotel callback URL must be a public HTTPS URL.');
  }
  const hostname = url.hostname.toLowerCase();
  if (url.protocol !== 'https:'
    || hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname === '0.0.0.0'
    || hostname.startsWith('127.')
    || hostname === '[::1]') {
    throw new Error('Exotel callback URL must be a public HTTPS URL.');
  }
  return url;
};

const readConfiguration = () => {
  const accountSid = process.env.EXOTEL_ACCOUNT_SID?.trim();
  const apiKey = process.env.EXOTEL_API_KEY?.trim();
  const apiToken = process.env.EXOTEL_API_TOKEN?.trim();
  const callerId = process.env.EXOTEL_EXOPHONE?.trim();
  const callbackUrl = process.env.EXOTEL_CALLBACK_URL?.trim();
  if (!accountSid || !apiKey || !apiToken || !callerId || !callbackUrl) {
    throw new Error(
      'Exotel calling requires EXOTEL_ACCOUNT_SID, EXOTEL_API_KEY, EXOTEL_API_TOKEN, EXOTEL_EXOPHONE and EXOTEL_CALLBACK_URL.'
    );
  }
  if (!/^\+\d{7,15}$/.test(callerId)) {
    throw new Error('EXOTEL_EXOPHONE must be configured in E.164 format.');
  }

  const callback = publicHttpsUrl(callbackUrl);
  const hostValue = process.env.EXOTEL_API_HOST?.trim() || 'https://api.in.exotel.com';
  let apiHost: URL;
  try {
    apiHost = new URL(hostValue);
  } catch {
    throw new Error('EXOTEL_API_HOST must be an HTTPS Exotel regional API host.');
  }
  if (apiHost.protocol !== 'https:'
    || !['api.in.exotel.com', 'api.exotel.com'].includes(apiHost.hostname.toLowerCase())
    || apiHost.username
    || apiHost.password
    || apiHost.search
    || apiHost.hash) {
    throw new Error('EXOTEL_API_HOST must be api.in.exotel.com or api.exotel.com over HTTPS.');
  }

  return { accountSid, apiKey, apiToken, callerId, callback, apiHost };
};

const sendConnectRequest = (
  input: StartCallInput
): Promise<StartCallResult> => {
  const { accountSid, apiKey, apiToken, callerId, callback, apiHost } = readConfiguration();
  if (!/^\+\d{7,15}$/.test(input.from) || (!input.flowUrl && !/^\+\d{7,15}$/.test(input.to))) {
    throw new Error('Exotel From and To numbers must be in E.164 format.');
  }
  if (!input.customField) throw new Error('Exotel callback authentication is not configured.');

  // Conference legs call ONE participant (From) and then run an Exotel call flow (Url)
  // that plays the announcement and joins the conference bridge. Normal legs bridge From -> To.
  if (input.flowUrl && !/^https?:\/\/my\.exotel\.com\/[^\s]+\/exoml\/start_voice\/\d+$/.test(input.flowUrl)) {
    throw new Error('EXOTEL_CONFERENCE_FLOW_URL must look like http://my.exotel.com/<sid>/exoml/start_voice/<app_id>.');
  }
  const form = new URLSearchParams({
    From: input.from,
    ...(input.flowUrl
      ? { Url: input.flowUrl, CallType: 'trans', TimeLimit: String(input.timeLimitSeconds ?? 3600), TimeOut: '45' }
      : { To: input.to }),
    CallerId: callerId,
    StatusCallback: callback.toString(),
    StatusCallbackEvents: 'terminal,answered',
    StatusCallbackContentType: 'application/json',
    CustomField: input.customField,
  }).toString();
  const path = `/v1/Accounts/${encodeURIComponent(accountSid)}/Calls/connect`;

  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        protocol: apiHost.protocol,
        hostname: apiHost.hostname,
        port: apiHost.port || 443,
        method: 'POST',
        path,
        auth: `${apiKey}:${apiToken}`,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(form),
        },
        timeout: 10_000,
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
          if (body.length > 32_768) request.destroy(new ExotelCallOutcomeUnknownError('Exotel response exceeded the size limit.'));
        });
        response.on('end', () => {
          const statusCode = response.statusCode || 0;
          if (statusCode < 200 || statusCode >= 300) {
            const message = `Exotel call request failed with HTTP ${statusCode || 'unknown'}.`;
            reject(statusCode >= 500 ? new ExotelCallOutcomeUnknownError(message) : new Error(message));
            return;
          }

          let parsed: unknown;
          try {
            parsed = JSON.parse(body);
          } catch {
            reject(new ExotelCallOutcomeUnknownError('Exotel returned an invalid call response.'));
            return;
          }
          const responseObject = parsed as {
            Call?: { Sid?: string; Status?: string };
            CallSid?: string;
            Status?: string;
          };
          const providerCallId = responseObject.Call?.Sid || responseObject.CallSid;
          if (!providerCallId) {
            reject(new ExotelCallOutcomeUnknownError('Exotel response did not contain a call identifier.'));
            return;
          }
          resolve({
            providerCallId,
            status: responseObject.Call?.Status === 'in-progress' || responseObject.Status === 'in-progress'
              ? 'in-progress'
              : 'initiated',
          });
        });
      }
    );

    request.on('timeout', () => request.destroy(new ExotelCallOutcomeUnknownError('Exotel call request timed out.')));
    request.on('error', () => reject(new ExotelCallOutcomeUnknownError('Unable to initiate an Exotel call.')));
    request.end(form);
  });
};

export default class ExotelConnectProvider implements VoiceCallProvider {
  readonly name = 'exotel' as const;

  async startCall(input: StartCallInput): Promise<StartCallResult> {
    if (process.env.NODE_ENV !== 'production' || process.env.EXOTEL_LIVE_CALLS_ENABLED !== 'true') {
      throw new Error('Live Exotel calling is disabled outside explicitly enabled production.');
    }
    return sendConnectRequest(input);
  }

  async getCallStatus(providerCallId: string): Promise<ProviderCallStatusResult> {
    const { accountSid, apiKey, apiToken, apiHost } = readConfiguration();
    const path = `/v1/Accounts/${encodeURIComponent(accountSid)}/Calls/${encodeURIComponent(providerCallId)}.json?details=true`;

    return new Promise((resolve, reject) => {
      const request = https.request(
        {
          protocol: apiHost.protocol,
          hostname: apiHost.hostname,
          port: apiHost.port || 443,
          method: 'GET',
          path,
          auth: `${apiKey}:${apiToken}`,
          headers: { Accept: 'application/json' },
          timeout: 10_000,
        },
        (response) => {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => {
            body += chunk;
            if (body.length > 32_768) request.destroy(new Error('Exotel response exceeded the size limit.'));
          });
          response.on('end', () => {
            const statusCode = response.statusCode || 0;
            if (statusCode < 200 || statusCode >= 300) {
              reject(new Error(`Exotel call-status lookup failed with HTTP ${statusCode || 'unknown'}.`));
              return;
            }

            let parsed: unknown;
            try {
              parsed = JSON.parse(body);
            } catch {
              reject(new Error('Exotel returned an invalid call-status response.'));
              return;
            }
            const responseObject = parsed as {
              Call?: {
                Sid?: string;
                Status?: string;
                Details?: { ConversationDuration?: number | string };
              };
            };
            const call = responseObject.Call;
            if (!call?.Sid || !call.Status) {
              reject(new Error('Exotel call-status response is missing required fields.'));
              return;
            }
            const duration = Number(call.Details?.ConversationDuration);
            resolve({
              providerCallId: call.Sid,
              status: call.Status,
              ...(Number.isFinite(duration) ? { conversationDuration: duration } : {}),
            });
          });
        }
      );

      request.on('timeout', () => request.destroy(new Error('Exotel call-status lookup timed out.')));
      request.on('error', () => reject(new Error('Unable to retrieve Exotel call status.')));
      request.end();
    });
  }
}
