import { getBlob } from '../storage/db';
import type { KaraokeLine, KaraokeProject } from '../types/karaoke';

export interface StudioHostConfig {
  embedded: boolean;
  apiBase: string;
  csrfToken: string;
  canPublish: boolean;
  isAdmin: boolean;
  returnUrl: string;
  adminUrl: string;
}

export function getStudioHost(): StudioHostConfig {
  const root = document.getElementById('studio-root');
  if (!root) {
    return {
      embedded: false,
      apiBase: '/api',
      csrfToken: '',
      canPublish: false,
      isAdmin: false,
      returnUrl: '/catalogue',
      adminUrl: '/admin',
    };
  }
  return {
    embedded: true,
    apiBase: (root.dataset.apiBase || '/studio/api').replace(/\/$/, ''),
    csrfToken: root.dataset.csrf || '',
    canPublish: root.dataset.canPublish === '1',
    isAdmin: root.dataset.isAdmin === '1',
    returnUrl: root.dataset.returnUrl || '/catalogue',
    adminUrl: root.dataset.adminUrl || '/admin',
  };
}

export function linesToLrc(lines: KaraokeLine[]): string {
  const sorted = [...lines].sort((a, b) => a.startTime - b.startTime);
  const out: string[] = [];
  for (const line of sorted) {
    const text = line.words
      .map((w) => w.text.trim())
      .filter(Boolean)
      .join(' ')
      .trim();
    if (!text) continue;
    const t = Math.max(0, line.startTime);
    const mins = Math.floor(t / 60);
    const secs = t % 60;
    const wholeSecs = Math.floor(secs);
    const centis = Math.min(99, Math.round((secs - wholeSecs) * 100));
    const tag = `[${String(mins).padStart(2, '0')}:${String(wholeSecs).padStart(2, '0')}.${String(centis).padStart(2, '0')}]`;
    out.push(`${tag} ${text}`);
  }
  return out.join('\n');
}

export interface PublishSongResult {
  id: number;
  slug: string;
  title: string;
  url: string;
}

export async function publishProjectToCatalog(
  project: KaraokeProject,
): Promise<PublishSongResult> {
  const host = getStudioHost();
  if (!host.embedded || !host.canPublish) {
    throw new Error('La publication directe dans KarakAnnou nécessite un compte autorisé.');
  }

  const blobId = project.instrumentalBlobId || project.audioBlobId || project.videoBlobId;
  if (!blobId) {
    throw new Error(
      'Importe d’abord un fichier audio (MP3/WAV) ou vidéo (MP4) dans l’onglet Média avant de publier.',
    );
  }

  const blob = await getBlob(blobId);
  if (!blob) {
    throw new Error('Fichier média introuvable dans le stockage local du studio.');
  }

  const mime = (blob.type || '').toLowerCase();
  let ext = 'wav';
  if (mime.includes('mpeg') || mime.includes('mp3')) ext = 'mp3';
  else if (mime.includes('mp4')) ext = 'mp4';
  else if (mime.includes('wav')) ext = 'wav';
  else if (project.mediaFileName) {
    const m = project.mediaFileName.match(/\.(mp3|wav|mp4)$/i);
    if (m) ext = m[1].toLowerCase();
  }

  const safeFile = new File([blob], `studio-track.${ext}`, {
    type: blob.type || (ext === 'mp3' ? 'audio/mpeg' : ext === 'mp4' ? 'video/mp4' : 'audio/wav'),
  });

  const form = new FormData();
  form.append('_token', host.csrfToken);
  form.append('title', (project.title || 'Nouveau Karaoké').trim().slice(0, 120));
  form.append('artist', (project.artist || 'Studio KarakAnnou').trim().slice(0, 100));
  form.append('duration', String(Math.max(1, Math.round(project.durationSec || 30))));
  form.append('lyrics', linesToLrc(project.lines));
  form.append('media', safeFile);

  const resp = await fetch(`${host.apiBase}/publier`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'X-CSRF-Token': host.csrfToken,
    },
    body: form,
  });

  const data = (await resp.json().catch(() => null)) as
    | (PublishSongResult & { error?: string })
    | null;

  if (!resp.ok || !data || !data.slug) {
    throw new Error(data?.error || `Échec de la publication (HTTP ${resp.status}).`);
  }

  return {
    id: data.id,
    slug: data.slug,
    title: data.title,
    url: data.url || `/chanter/${data.slug}`,
  };
}
