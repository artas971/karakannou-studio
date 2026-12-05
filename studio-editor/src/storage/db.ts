import type {
  DiagnosticIssue,
  KaraokeLine,
  KaraokePlaylist,
  KaraokeProject,
  ProjectDiagnostic,
} from '../types/karaoke';

const DB_NAME = 'karaflow-studio-db';
const DB_VERSION = 1;

interface StoreSchema {
  projects: KaraokeProject;
  playlists: KaraokePlaylist;
  blobs: { id: string; blob: Blob };
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) {
        db.createObjectStore('projects', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('playlists')) {
        db.createObjectStore('playlists', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('blobs')) {
        db.createObjectStore('blobs', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getAllFromStore<K extends keyof StoreSchema>(
  storeName: K,
): Promise<StoreSchema[K][]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result as StoreSchema[K][]);
    req.onerror = () => reject(req.error);
  });
}

async function putInStore<K extends keyof StoreSchema>(
  storeName: K,
  value: StoreSchema[K],
): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.put(value);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function deleteFromStore(
  storeName: keyof StoreSchema,
  id: string,
): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function getAllProjects(): Promise<KaraokeProject[]> {
  const list = await getAllFromStore('projects');
  return list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function saveProject(project: KaraokeProject): Promise<void> {
  await putInStore('projects', {
    ...project,
    updatedAt: new Date().toISOString(),
  });
}

export async function deleteProject(id: string): Promise<void> {
  await deleteFromStore('projects', id);
}

export async function getAllPlaylists(): Promise<KaraokePlaylist[]> {
  const list = await getAllFromStore('playlists');
  return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function savePlaylist(playlist: KaraokePlaylist): Promise<void> {
  await putInStore('playlists', playlist);
}

export async function deletePlaylist(id: string): Promise<void> {
  await deleteFromStore('playlists', id);
}

export async function saveBlob(id: string, blob: Blob): Promise<void> {
  await putInStore('blobs', { id, blob });
}

export async function getBlob(id: string): Promise<Blob | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('blobs', 'readonly');
    const store = tx.objectStore('blobs');
    const req = store.get(id);
    req.onsuccess = () => {
      const record = req.result as { id: string; blob: Blob } | undefined;
      resolve(record ? record.blob : null);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteBlob(id: string): Promise<void> {
  await deleteFromStore('blobs', id);
}

export function recomputeLineBounds(lines: KaraokeLine[]): KaraokeLine[] {
  return lines.map((line) => {
    if (line.words.length === 0) return line;
    const sortedWords = [...line.words].sort((a, b) => a.startTime - b.startTime);
    const startTime = sortedWords[0].startTime;
    const endTime = sortedWords[sortedWords.length - 1].endTime;
    return {
      ...line,
      words: sortedWords,
      startTime,
      endTime: Math.max(startTime + 0.1, endTime),
    };
  });
}

export function diagnoseProject(project: KaraokeProject): ProjectDiagnostic {
  const issues: DiagnosticIssue[] = [];
  let unsyncedWordsCount = 0;
  let overlapsCount = 0;
  let longLinesCount = 0;
  const openNotesCount = project.notes.filter((n) => !n.resolved).length;

  const missingMedia =
    (project.mediaType === 'video' && !project.videoBlobId) ||
    (project.mediaType !== 'video' && !project.audioBlobId);

  if (missingMedia) {
    issues.push({
      severity: 'error',
      code: 'MISSING_MEDIA',
      message: 'Fichier média audio ou vidéo manquant.',
    });
  }

  if (project.lines.length === 0) {
    issues.push({
      severity: 'error',
      code: 'NO_LYRICS',
      message: 'Aucune parole n’a encore été ajoutée.',
    });
  }

  project.lines.forEach((line, idx) => {
    const text = line.words.map((w) => w.text).join(' ');
    if (text.length > 45) {
      longLinesCount += 1;
      issues.push({
        severity: 'warning',
        code: 'LINE_TOO_LONG',
        lineIndex: idx,
        message: `Ligne ${idx + 1} trop longue (${text.length} car.) pour un écran de salle.`,
      });
    }

    line.words.forEach((word) => {
      if (word.endTime <= word.startTime || word.startTime < 0) {
        unsyncedWordsCount += 1;
      }
    });

    if (idx > 0) {
      const prev = project.lines[idx - 1];
      if (line.startTime < prev.endTime - 0.04) {
        overlapsCount += 1;
        issues.push({
          severity: 'warning',
          code: 'LINE_OVERLAP',
          lineIndex: idx,
          message: `Chevauchement entre la ligne ${idx} et la ligne ${idx + 1}.`,
        });
      }
    }
  });

  if (unsyncedWordsCount > 0) {
    issues.push({
      severity: 'error',
      code: 'UNSYNCED_WORDS',
      message: `${unsyncedWordsCount} mot(s) ont un timing invalide ou non calé.`,
    });
  }

  if (openNotesCount > 0) {
    issues.push({
      severity: 'info',
      code: 'OPEN_NOTES',
      message: `${openNotesCount} note(s) de maintenance ouverte(s) à vérifier.`,
    });
  }

  let score = 100;
  if (missingMedia) score -= 25;
  if (project.lines.length === 0) score -= 35;
  score -= Math.min(30, unsyncedWordsCount * 5);
  score -= Math.min(25, overlapsCount * 8);
  score -= Math.min(15, longLinesCount * 4);
  score -= Math.min(20, openNotesCount * 7);

  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    issues,
    unsyncedWordsCount,
    overlapsCount,
    longLinesCount,
    openNotesCount,
  };
}

export function shiftProjectTiming(
  project: KaraokeProject,
  offsetMs: number,
  fromTimeSec = 0,
): KaraokeProject {
  const deltaSec = offsetMs / 1000;
  const shiftedLines = project.lines.map((line) => {
    if (line.startTime < fromTimeSec) return line;
    const words = line.words.map((w) => ({
      ...w,
      startTime: Math.max(0, Number((w.startTime + deltaSec).toFixed(3))),
      endTime: Math.max(0.08, Number((w.endTime + deltaSec).toFixed(3))),
    }));
    return {
      ...line,
      words,
      startTime: words[0]?.startTime ?? Math.max(0, line.startTime + deltaSec),
      endTime:
        words[words.length - 1]?.endTime ??
        Math.max(0.1, line.endTime + deltaSec),
    };
  });

  return {
    ...project,
    lines: recomputeLineBounds(shiftedLines),
    updatedAt: new Date().toISOString(),
  };
}

export function autoFixOverlaps(project: KaraokeProject): KaraokeProject {
  const fixed = recomputeLineBounds(project.lines).sort(
    (a, b) => a.startTime - b.startTime,
  );

  for (let i = 0; i < fixed.length; i++) {
    const line = fixed[i];
    const words = [...line.words];
    for (let w = 0; w < words.length; w++) {
      if (words[w].endTime <= words[w].startTime) {
        words[w] = { ...words[w], endTime: Number((words[w].startTime + 0.35).toFixed(3)) };
      }
      if (w > 0 && words[w].startTime < words[w - 1].endTime) {
        const mid = Number(((words[w - 1].endTime + words[w].startTime) / 2).toFixed(3));
        words[w - 1] = {
          ...words[w - 1],
          endTime: Math.max(words[w - 1].startTime + 0.08, mid),
        };
        words[w] = {
          ...words[w],
          startTime: words[w - 1].endTime,
          endTime: Math.max(words[w - 1].endTime + 0.1, words[w].endTime),
        };
      }
    }
    fixed[i] = {
      ...line,
      words,
      startTime: words[0]?.startTime ?? line.startTime,
      endTime: words[words.length - 1]?.endTime ?? line.endTime,
    };

    if (i > 0 && fixed[i].startTime < fixed[i - 1].endTime) {
      const prev = fixed[i - 1];
      const clampedEnd = Math.max(prev.startTime + 0.2, fixed[i].startTime - 0.04);
      const prevWords = prev.words.map((w) => ({
        ...w,
        endTime: Math.min(w.endTime, clampedEnd),
        startTime: Math.min(w.startTime, clampedEnd - 0.08),
      }));
      fixed[i - 1] = {
        ...prev,
        words: prevWords,
        endTime: clampedEnd,
      };
    }
  }

  return {
    ...project,
    lines: fixed,
    updatedAt: new Date().toISOString(),
  };
}

export function exportProjectJson(project: KaraokeProject): string {
  return JSON.stringify(project, null, 2);
}

export function parseImportedProjectJson(raw: string): KaraokeProject | null {
  try {
    const parsed = JSON.parse(raw) as Partial<KaraokeProject>;
    if (!parsed || typeof parsed.title !== 'string' || !Array.isArray(parsed.lines)) {
      return null;
    }
    const now = new Date().toISOString();
    return {
      ...parsed,
      id: parsed.id || `proj-${Date.now()}`,
      title: parsed.title,
      artist: parsed.artist || 'Artiste inconnu',
      createdAt: parsed.createdAt || now,
      updatedAt: now,
      durationSec: typeof parsed.durationSec === 'number' ? parsed.durationSec : 30,
      mediaType: parsed.mediaType || 'audio-images',
      slides: Array.isArray(parsed.slides) ? parsed.slides : [],
      lines: parsed.lines,
      status: parsed.status || 'draft',
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      revisions: Array.isArray(parsed.revisions) ? parsed.revisions : [],
      style: parsed.style!,
    };
  } catch {
    return null;
  }
}
