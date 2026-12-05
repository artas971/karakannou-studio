import { saveBlob } from '../storage/db';
import type { KaraokeLine } from '../types/karaoke';
import { getStudioHost } from './studioHost';
import { separateVocalsInBrowser } from './vocalRemover';

export interface AiStatusResponse {
  available: boolean;
  provider?: 'gemini' | 'local' | 'none';
  geminiConfigured?: boolean;
  geminiMasked?: string | null;
  localPythonAvailable?: boolean;
  engines: ('gemini' | 'browser-dsp' | 'demucs' | 'dsp-fast')[];
  models: string[];
}

export interface AiProcessConfig {
  mode: 'full' | 'separate-only' | 'sync-only';
  provider?: 'auto' | 'gemini' | 'local';
  sepEngine: 'demucs' | 'dsp-fast' | 'browser-dsp';
  whisperModel: 'tiny' | 'base' | 'small' | 'medium' | 'large-v3';
  language: 'auto' | 'fr' | 'en' | 'es' | 'ja' | 'ko';
  referenceLyrics?: string;
  fileName?: string;
  durationSec?: number;
}

export interface AiProgressEvent {
  pct: number;
  stage: string;
}

export interface AiProcessOutput {
  durationSec: number;
  detectedLanguage: string;
  hasStems: boolean;
  instrumentalBlobId?: string;
  vocalsBlobId?: string;
  lines: KaraokeLine[];
}

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export async function fetchAiStatus(): Promise<AiStatusResponse> {
  try {
    const { apiBase } = getStudioHost();
    const res = await fetch(`${apiBase}/ai-status`);
    if (!res.ok) {
      return {
        available: false,
        provider: 'none',
        geminiConfigured: false,
        geminiMasked: null,
        localPythonAvailable: false,
        engines: ['browser-dsp'],
        models: [],
      };
    }
    return (await res.json()) as AiStatusResponse;
  } catch {
    return {
      available: false,
      provider: 'none',
      geminiConfigured: false,
      geminiMasked: null,
      localPythonAvailable: false,
      engines: ['browser-dsp'],
      models: [],
    };
  }
}

export async function saveGeminiApiKey(
  apiKey: string,
): Promise<{ configured: boolean; masked: string | null }> {
  const { apiBase, csrfToken } = getStudioHost();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;

  const res = await fetch(`${apiBase}/gemini-key`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ apiKey: apiKey.trim() }),
  });
  const data = (await res.json().catch(() => null)) as
    | { configured?: boolean; masked?: string | null; error?: string }
    | null;
  if (!res.ok) {
    throw new Error(data?.error || `Impossible d’enregistrer la clé (HTTP ${res.status}).`);
  }
  return {
    configured: Boolean(data?.configured),
    masked: data?.masked ?? null,
  };
}

export async function clearGeminiApiKey(): Promise<void> {
  const { apiBase, csrfToken } = getStudioHost();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
  await fetch(`${apiBase}/gemini-key`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ clear: true }),
  });
}

export async function processMediaWithAi(
  mediaBlob: Blob,
  config: AiProcessConfig,
  onProgress: (p: AiProgressEvent) => void,
  statusHint?: AiStatusResponse,
): Promise<AiProcessOutput> {
  const status = statusHint ?? (await fetchAiStatus());
  const useBrowserSep =
    config.sepEngine === 'browser-dsp' ||
    !status.localPythonAvailable ||
    status.provider === 'gemini';

  let browserInstBlobId: string | undefined;
  let browserVocBlobId: string | undefined;
  let browserDur = config.durationSec || 30;

  // Step 1: Fast browser DSP vocal separation (works offline on every PC without Python/Demucs!)
  if ((config.mode === 'full' || config.mode === 'separate-only') && useBrowserSep) {
    onProgress({ pct: 6, stage: 'Réduction vocale stéréo (navigateur, sans Python)...' });
    try {
      const sep = await separateVocalsInBrowser(mediaBlob);
      browserDur = sep.durationSec || browserDur;
      browserInstBlobId = `dsp-inst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      browserVocBlobId = `dsp-voc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      await saveBlob(browserInstBlobId, sep.instrumentalBlob);
      await saveBlob(browserVocBlobId, sep.vocalsBlob);

      if (config.mode === 'separate-only') {
        onProgress({ pct: 100, stage: 'Piste instrumentale générée avec succès !' });
        return {
          durationSec: browserDur,
          detectedLanguage: config.language === 'auto' ? 'fr' : config.language,
          hasStems: true,
          instrumentalBlobId: browserInstBlobId,
          vocalsBlobId: browserVocBlobId,
          lines: [],
        };
      }
    } catch {
      if (config.mode === 'separate-only') {
        throw new Error('Impossible de décoder l’audio dans le navigateur pour la séparation vocale.');
      }
    }
  }

  // Step 2: AI Transcription & Word-Level Alignment (Google Gemini PHP API or local Python Whisper)
  const extMatch = config.fileName?.match(/\.([a-z0-9]+)$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : mediaBlob.type.includes('video') ? 'mp4' : 'mp3';

  const headerPayload = encodeBase64Utf8(
    JSON.stringify({
      mode: config.mode,
      provider: config.provider || (status.geminiConfigured ? 'gemini' : 'auto'),
      sepEngine: config.sepEngine,
      whisperModel: config.whisperModel,
      language: config.language,
      referenceLyrics: config.referenceLyrics || '',
      ext,
      durationSec: browserDur,
    }),
  );

  onProgress({
    pct: 12,
    stage: status.geminiConfigured
      ? 'Envoi vers Google Gemini pour synchronisation des paroles...'
      : 'Envoi du fichier au moteur IA...',
  });

  const { apiBase, csrfToken } = getStudioHost();
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'x-ai-config': headerPayload,
  };
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;

  const resp = await fetch(`${apiBase}/ai-process`, {
    method: 'POST',
    headers,
    body: mediaBlob,
  });

  if (!resp.ok || !resp.body) {
    const errJson = (await resp.json().catch(() => null)) as { message?: string; error?: string } | null;
    throw new Error(errJson?.message || errJson?.error || `Erreur serveur IA (HTTP ${resp.status})`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: {
    durationSec: number;
    detectedLanguage: string;
    hasStems: boolean;
    instrumentalToken?: string;
    vocalsToken?: string;
    lines: KaraokeLine[];
  } | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let nlIndex = buffer.indexOf('\n');
    while (nlIndex !== -1) {
      const line = buffer.slice(0, nlIndex).trim();
      buffer = buffer.slice(nlIndex + 1);
      if (line) {
        const msg = JSON.parse(line) as {
          type: 'progress' | 'result' | 'error';
          pct?: number;
          stage?: string;
          message?: string;
          durationSec?: number;
          detectedLanguage?: string;
          hasStems?: boolean;
          instrumentalToken?: string;
          vocalsToken?: string;
          lines?: KaraokeLine[];
        };
        if (msg.type === 'progress') {
          onProgress({
            pct: msg.pct ?? 20,
            stage: msg.stage || 'Traitement IA en cours...',
          });
        } else if (msg.type === 'error') {
          throw new Error(msg.message || 'Erreur inconnue du moteur IA');
        } else if (msg.type === 'result') {
          finalResult = {
            durationSec: msg.durationSec ?? browserDur,
            detectedLanguage: msg.detectedLanguage ?? 'fr',
            hasStems: Boolean(msg.hasStems),
            instrumentalToken: msg.instrumentalToken,
            vocalsToken: msg.vocalsToken,
            lines: msg.lines ?? [],
          };
        }
      }
      nlIndex = buffer.indexOf('\n');
    }
  }

  if (!finalResult) {
    throw new Error('Le moteur IA s’est arrêté sans renvoyer de résultat.');
  }

  let instrumentalBlobId: string | undefined = browserInstBlobId;
  let vocalsBlobId: string | undefined = browserVocBlobId;

  if (finalResult.instrumentalToken) {
    onProgress({ pct: 97, stage: 'Enregistrement de la piste instrumentale...' });
    const r = await fetch(`${apiBase}/ai-artifact?token=${encodeURIComponent(finalResult.instrumentalToken)}`);
    if (r.ok) {
      const b = await r.blob();
      instrumentalBlobId = `ai-inst-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await saveBlob(instrumentalBlobId, b);
    }
  }

  if (finalResult.vocalsToken) {
    onProgress({ pct: 99, stage: 'Enregistrement de la voix guide isolée...' });
    const r = await fetch(`${apiBase}/ai-artifact?token=${encodeURIComponent(finalResult.vocalsToken)}`);
    if (r.ok) {
      const b = await r.blob();
      vocalsBlobId = `ai-voc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await saveBlob(vocalsBlobId, b);
    }
  }

  onProgress({ pct: 100, stage: 'Karaoké généré par IA avec succès !' });

  return {
    durationSec: finalResult.durationSec || browserDur,
    detectedLanguage: finalResult.detectedLanguage,
    hasStems: Boolean(instrumentalBlobId || finalResult.hasStems),
    instrumentalBlobId,
    vocalsBlobId,
    lines: finalResult.lines,
  };
}
