import { useCallback, useEffect, useRef, useState } from 'react';

export type VoicePermissionStatus =
  | 'idle'
  | 'requesting'
  | 'granted'
  | 'denied'
  | 'unavailable';

export type VoiceSOSStage =
  | 'off'
  | 'waiting'
  | 'first_hello'
  | 'triggered'
  | 'error';

interface UseVoiceSOSOptions {
  onTriggered: () => void;
}

export const containsStandaloneHello = (text: string): boolean =>
  /\bhello\b/i.test(text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim());

export const normalizeVoiceText = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function useVoiceSOS({ onTriggered }: UseVoiceSOSOptions) {
  const [permissionStatus, setPermissionStatus] = useState<VoicePermissionStatus>('idle');
  const [stage, setStage] = useState<VoiceSOSStage>('off');
  const [isListening, setIsListening] = useState(false);
  const [countdown, setCountdown] = useState(5);
  const [recognizedText, setRecognizedText] = useState('');
  const [error, setError] = useState('');

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const enabledRef = useRef(false);
  const mountedRef = useRef(true);
  const triggeredRef = useRef(false);
  const intentionallyStoppedRef = useRef(false);
  const firstHelloAtRef = useRef<number | null>(null);
  const firstHelloTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFinalResultRef = useRef<{ text: string; at: number } | null>(null);
  const onTriggeredRef = useRef(onTriggered);

  useEffect(() => {
    onTriggeredRef.current = onTriggered;
  }, [onTriggered]);

  const clearFirstHelloTimer = useCallback(() => {
    if (firstHelloTimerRef.current) {
      clearInterval(firstHelloTimerRef.current);
      firstHelloTimerRef.current = null;
    }
  }, []);

  const resetDetection = useCallback(() => {
    clearFirstHelloTimer();
    firstHelloAtRef.current = null;
    setCountdown(5);
  }, [clearFirstHelloTimer]);

  const stopRecognition = useCallback(() => {
    intentionallyStoppedRef.current = true;
    enabledRef.current = false;
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const recognition = recognitionRef.current;
    if (recognition) {
      recognition.onend = null;
      recognition.abort();
    }
    recognitionRef.current = null;
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    setIsListening(false);
  }, []);

  const disable = useCallback(() => {
    stopRecognition();
    resetDetection();
    triggeredRef.current = false;
    lastFinalResultRef.current = null;
    setRecognizedText('');
    setError('');
    setStage('off');
  }, [resetDetection, stopRecognition]);

  const startRecognition = useCallback(() => {
    if (!enabledRef.current || !recognitionRef.current || triggeredRef.current) return;

    try {
      intentionallyStoppedRef.current = false;
      recognitionRef.current.start();
    } catch (startError) {
      const message = startError instanceof Error ? startError.message : '';
      if (!message.toLowerCase().includes('already started')) {
        setError('Speech recognition could not start. Please retry.');
        setStage('error');
      }
    }
  }, []);

  const enable = useCallback(async () => {
    if (enabledRef.current) return;

    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      setPermissionStatus('unavailable');
      setError('Voice recognition is not supported by this browser. Use Chrome or Edge on HTTPS or localhost.');
      setStage('error');
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setPermissionStatus('unavailable');
      setError('Microphone access is unavailable in this browser context.');
      setStage('error');
      return;
    }

    setPermissionStatus('requesting');
    setError('');
    setStage('waiting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mediaStreamRef.current = stream;
      stream.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
      setPermissionStatus('granted');
    } catch (permissionError) {
      const name = permissionError instanceof DOMException ? permissionError.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setPermissionStatus('denied');
        setError('Microphone permission was denied. Allow microphone access in browser settings and retry.');
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        setPermissionStatus('unavailable');
        setError('No usable microphone device was found.');
      } else {
        setPermissionStatus('denied');
        setError('Microphone permission could not be obtained.');
      }
      setStage('error');
      return;
    }

    enabledRef.current = true;
    triggeredRef.current = false;
    intentionallyStoppedRef.current = false;
    resetDetection();
    setRecognizedText('');
    setStage('waiting');

    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = 'en-IN';
    recognition.maxAlternatives = 1;
    recognitionRef.current = recognition;

    recognition.onaudiostart = () => {
      if (mountedRef.current) setIsListening(true);
    };

    recognition.onresult = (event) => {
      if (!enabledRef.current || triggeredRef.current) return;

      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result.isFinal) continue;

        const rawText = result[0]?.transcript ?? '';
        const normalized = normalizeVoiceText(rawText);
        if (!normalized) continue;
        setRecognizedText(normalized);

        const now = Date.now();
        const duplicate = lastFinalResultRef.current
          && lastFinalResultRef.current.text === normalized
          && now - lastFinalResultRef.current.at < 250;
        lastFinalResultRef.current = { text: normalized, at: now };
        if (duplicate) continue;

        // containsStandaloneHello counts a phrase with repeated Hello words as one utterance.
        if (!containsStandaloneHello(normalized)) continue;

        if (firstHelloAtRef.current === null) {
          firstHelloAtRef.current = now;
          setCountdown(5);
          setStage('first_hello');
          clearFirstHelloTimer();
          firstHelloTimerRef.current = setInterval(() => {
            if (firstHelloAtRef.current === null) return;
            const remaining = Math.max(
              0,
              5 - Math.floor((Date.now() - firstHelloAtRef.current) / 1000)
            );
            setCountdown(remaining);
            if (remaining === 0) {
              clearFirstHelloTimer();
              firstHelloAtRef.current = null;
              setCountdown(5);
              setStage('waiting');
            }
          }, 200);
          continue;
        }

        if (now - firstHelloAtRef.current <= 5000) {
          triggeredRef.current = true;
          enabledRef.current = false;
          clearFirstHelloTimer();
          setCountdown(0);
          setStage('triggered');
          recognition.stop();
          setIsListening(false);
          onTriggeredRef.current();
        }
      }
    };

    recognition.onerror = (event) => {
      if (!mountedRef.current) return;
      if (event.error === 'no-speech' || event.error === 'aborted') return;

      const messages: Record<string, string> = {
        'audio-capture': 'Microphone capture failed or the microphone is unavailable.',
        'not-allowed': 'Microphone or speech recognition permission was denied.',
        'service-not-allowed': 'Browser speech recognition service permission was denied.',
        network: 'Speech recognition network service is unavailable.',
      };
      setError(messages[event.error] || `Speech recognition error: ${event.error}.`);
      setStage('error');
      enabledRef.current = false;
      setIsListening(false);
    };

    recognition.onend = () => {
      if (!mountedRef.current || intentionallyStoppedRef.current || triggeredRef.current) {
        setIsListening(false);
        return;
      }
      if (!enabledRef.current) {
        setIsListening(false);
        return;
      }
      restartTimerRef.current = setTimeout(() => {
        if (mountedRef.current && enabledRef.current && !triggeredRef.current) {
          startRecognition();
        }
      }, 250);
    };

    startRecognition();
  }, [clearFirstHelloTimer, resetDetection, startRecognition]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopRecognition();
      resetDetection();
    };
  }, [resetDetection, stopRecognition]);

  return {
    enable,
    disable,
    permissionStatus,
    stage,
    isListening,
    countdown,
    recognizedText,
    error,
  };
}
