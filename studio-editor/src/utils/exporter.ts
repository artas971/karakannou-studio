import { renderKaraokeFrame } from '../engine/canvasRenderer';
import { getBlob } from '../storage/db';
import type { KaraokeProject } from '../types/karaoke';
import { getStudioHost } from './studioHost';

/**
 * Extracts normalized amplitude peaks (0..1) from an audio/video Blob
 * for crisp interactive waveform visualization on the timeline.
 */
export async function extractWaveformPeaks(
  blob: Blob,
  bucketCount = 400,
): Promise<{ peaks: number[]; durationSec: number }> {
  const arrayBuffer = await blob.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();

  try {
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    const channelData = audioBuffer.getChannelData(0);
    const blockSize = Math.max(1, Math.floor(channelData.length / bucketCount));
    const peaks: number[] = [];

    for (let i = 0; i < bucketCount; i++) {
      const start = i * blockSize;
      const end = Math.min(channelData.length, start + blockSize);
      let max = 0;
      for (let j = start; j < end; j += 4) {
        const abs = Math.abs(channelData[j]);
        if (abs > max) max = abs;
      }
      peaks.push(max);
    }

    const globalMax = Math.max(0.01, ...peaks);
    return {
      peaks: peaks.map((p) => Math.min(1, p / globalMax)),
      durationSec: audioBuffer.duration,
    };
  } finally {
    await ctx.close();
  }
}

export interface ExportProgress {
  phase: 'preparing' | 'recording' | 'transcoding' | 'done';
  progressPct: number;
  message: string;
}

/**
 * Renders the karaoke project into a 60fps video using a dedicated offscreen Canvas
 * + MediaRecorder, then converts it to H.264 MP4 via the local Vite FFmpeg endpoint.
 * Falls back cleanly to downloading the .webm if FFmpeg transcoding is unavailable.
 */
export async function exportProjectVideo60fps(
  project: KaraokeProject,
  mediaUrl: string | null,
  onProgress: (p: ExportProgress) => void,
): Promise<{ filename: string; format: 'mp4' | 'webm' }> {
  onProgress({
    phase: 'preparing',
    progressPct: 5,
    message: 'Préparation du moteur de rendu 60 fps...',
  });

  const width = 1280;
  const height = 720;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D indisponible');

  const imageCache = new Map<string, HTMLImageElement>();
  // Preload slide images
  await Promise.all(
    project.slides.map(
      (s) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          img.onload = () => {
            imageCache.set(s.dataUrl, img);
            resolve();
          };
          img.onerror = () => resolve();
          img.src = s.dataUrl;
        }),
    ),
  );

  let mediaEl: HTMLVideoElement | HTMLAudioElement | null = null;
  let videoEl: HTMLVideoElement | null = null;
  let instEl: HTMLAudioElement | null = null;
  let vocEl: HTMLAudioElement | null = null;
  const extraUrls: string[] = [];

  if (project.instrumentalBlobId) {
    const instBlob = await getBlob(project.instrumentalBlobId);
    if (instBlob) {
      const u = URL.createObjectURL(instBlob);
      extraUrls.push(u);
      instEl = document.createElement('audio');
      instEl.src = u;
      instEl.crossOrigin = 'anonymous';
    }
  }

  if (project.vocalsBlobId) {
    const vocBlob = await getBlob(project.vocalsBlobId);
    if (vocBlob) {
      const u = URL.createObjectURL(vocBlob);
      extraUrls.push(u);
      vocEl = document.createElement('audio');
      vocEl.src = u;
      vocEl.crossOrigin = 'anonymous';
    }
  }

  if (mediaUrl) {
    if (project.mediaType === 'video') {
      videoEl = document.createElement('video');
      videoEl.src = mediaUrl;
      videoEl.crossOrigin = 'anonymous';
      videoEl.playsInline = true;
      if (instEl) videoEl.muted = true;
      mediaEl = videoEl;
    } else if (!instEl) {
      const audioEl = document.createElement('audio');
      audioEl.src = mediaUrl;
      audioEl.crossOrigin = 'anonymous';
      mediaEl = audioEl;
    }
  }

  const masterClockEl = instEl || mediaEl;
  const toLoad = [mediaEl, instEl, vocEl].filter(
    (el): el is HTMLVideoElement | HTMLAudioElement => Boolean(el),
  );
  await Promise.all(
    toLoad.map(
      (el) =>
        new Promise<void>((resolve, reject) => {
          if (el.readyState >= 1) return resolve();
          el.onloadedmetadata = () => resolve();
          el.onerror = () => reject(new Error('Impossible de charger le média source'));
        }),
    ),
  );

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  const dest = audioCtx.createMediaStreamDestination();
  let hasAudioTrack = false;

  if (instEl) {
    const instNode = audioCtx.createMediaElementSource(instEl);
    instNode.connect(dest);
    hasAudioTrack = true;
  } else if (mediaEl) {
    const srcNode = audioCtx.createMediaElementSource(mediaEl);
    srcNode.connect(dest);
    hasAudioTrack = true;
  }

  if (vocEl) {
    const vocNode = audioCtx.createMediaElementSource(vocEl);
    const vocGain = audioCtx.createGain();
    vocGain.gain.value = project.vocalGuideVolume ?? 0;
    vocNode.connect(vocGain);
    vocGain.connect(dest);
    hasAudioTrack = true;
  }

  const canvasStream = canvas.captureStream(60);
  const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
  if (hasAudioTrack) {
    tracks.push(...dest.stream.getAudioTracks());
  }
  const combinedStream = new MediaStream(tracks);

  const mimeCandidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  const mimeType =
    mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';

  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: 6_500_000,
    audioBitsPerSecond: 192_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };

  const totalDur = Math.max(1, project.durationSec);
  const startWall = performance.now();

  recorder.start(250);
  for (const el of toLoad) {
    el.currentTime = 0;
    await el.play();
  }

  await new Promise<void>((resolve) => {
    let rafId = 0;
    const tick = () => {
      const t = masterClockEl ? masterClockEl.currentTime : (performance.now() - startWall) / 1000;
      renderKaraokeFrame({
        ctx,
        width,
        height,
        currentTime: t,
        project,
        videoEl,
        imageCache,
      });

      const pct = Math.min(72, Math.round(10 + (t / totalDur) * 62));
      onProgress({
        phase: 'recording',
        progressPct: pct,
        message: `Capture 60 fps en cours (${t.toFixed(1)}s / ${totalDur.toFixed(1)}s)...`,
      });

      const finished = masterClockEl ? masterClockEl.ended || t >= totalDur : t >= totalDur;
      if (finished) {
        cancelAnimationFrame(rafId);
        resolve();
        return;
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  });

  for (const el of toLoad) {
    el.pause();
  }
  for (const u of extraUrls) {
    URL.revokeObjectURL(u);
  }

  const webmBlob = await new Promise<Blob>((resolve) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: mimeType }));
    };
    recorder.stop();
  });

  await audioCtx.close();

  onProgress({
    phase: 'transcoding',
    progressPct: 80,
    message: 'Encodage MP4 H.264 60 fps via FFmpeg local...',
  });

  const safeSlug = project.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-|-$/g, '') || 'karaoke';

  try {
    const { apiBase, csrfToken } = getStudioHost();
    const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' };
    if (csrfToken) headers['X-CSRF-Token'] = csrfToken;

    const resp = await fetch(`${apiBase}/export-mp4`, {
      method: 'POST',
      headers,
      body: webmBlob,
    });

    if (resp.ok) {
      const mp4Blob = await resp.blob();
      triggerDownload(mp4Blob, `${safeSlug}-60fps.mp4`);
      onProgress({
        phase: 'done',
        progressPct: 100,
        message: 'Export MP4 60 fps terminé !',
      });
      return { filename: `${safeSlug}-60fps.mp4`, format: 'mp4' };
    }
  } catch {
    // Fallback to WebM below
  }

  triggerDownload(webmBlob, `${safeSlug}-60fps.webm`);
  onProgress({
    phase: 'done',
    progressPct: 100,
    message: 'Export WebM 60 fps terminé (mode navigateur).',
  });
  return { filename: `${safeSlug}-60fps.webm`, format: 'webm' };
}

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
