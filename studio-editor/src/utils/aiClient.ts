import { saveBlob } from '../storage/db';
import type { KaraokeLine } from '../types/karaoke';
import { getStudioHost } from './studioHost';

export interface AiStatusResponse {
  available: boolean;
  engines: ('demucs' | 'dsp-fast')[];
  models: string[];
}

export interface AiProcessConfig {
  mode: 'full' | 'separate-only' | 'sync-only';
  sepEngine: 'demucs' | 'dsp-fast';
  whisperModel: 'tiny' | 'base' | 'small' | 'medium' | 'large-v3';
  language: 'auto' | 'fr' | 'en' | 'es' | 'ja' | 'ko';
  referenceLyrics?: string;
  fileName?: string;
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
      return { available: false, engines: [], models: [] };
    }
    return (await res.json()) as AiStatusResponse;
  } catch {
    return { available: false, engines: [], models: [] };
  }
}

export async function processMediaWithAi(
  mediaBlob: Blob,
  config: AiProcessConfig,
  onProgress: (p: AiProgressEvent) => void,
): Promise<AiProcessOutput> {
  const extMatch = config.fileName?.match(/\.([a-z0-9]+)$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : mediaBlob.type.includes('video') ? 'mp4' : 'mp3';

  const headerPayload = encodeBase64Utf8(
    JSON.stringify({
      mode: config.mode,
      sepEngine: config.sepEngine,
      whisperModel: config.whisperModel,
      language: config.language,
      referenceLyrics: config.referenceLyrics || '',
      ext,
    }),
  );

  onProgress({ pct: 2, stage: 'Envoi du fichier au moteur IA local...' });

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
    throw new Error(`Erreur serveur IA (HTTP ${resp.status})`);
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
            pct: msg.pct ?? 10,
            stage: msg.stage || 'Traitement IA en cours...',
          });
        } else if (msg.type === 'error') {
          throw new Error(msg.message || 'Erreur inconnue du moteur IA');
        } else if (msg.type === 'result') {
          finalResult = {
            durationSec: msg.durationSec ?? 30,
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

  let instrumentalBlobId: string | undefined;
  let vocalsBlobId: string | undefined;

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
    durationSec: finalResult.durationSec,
    detectedLanguage: finalResult.detectedLanguage,
    hasStems: finalResult.hasStems,
    instrumentalBlobId,
    vocalsBlobId,
    lines: finalResult.lines,
  };
}
