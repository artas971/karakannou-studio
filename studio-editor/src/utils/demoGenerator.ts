import { DEFAULT_STYLE, STYLE_PRESETS } from '../presets/stylePresets';
import { saveBlob } from '../storage/db';
import type {
  BackgroundSlide,
  KaraokeLine,
  KaraokePlaylist,
  KaraokeProject,
  KaraokeWord,
  SingerRole,
  VocalIntent,
} from '../types/karaoke';

export function uid(prefix = 'id'): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}-${Date.now().toString(36)}`;
}

function createSlideImageDataUrl(
  title: string,
  subtitle: string,
  palette: [string, string, string],
  variant: 'neon' | 'spotlight' | 'duo',
): string {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const grad = ctx.createLinearGradient(0, 0, 1280, 720);
  grad.addColorStop(0, palette[0]);
  grad.addColorStop(0.55, palette[1]);
  grad.addColorStop(1, palette[2]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1280, 720);

  // Subtle decorative stage glows
  for (let i = 0; i < 6; i++) {
    const x = 180 + i * 210;
    const y = variant === 'duo' ? (i % 2 === 0 ? 220 : 480) : 140 + (i % 3) * 160;
    const rad = ctx.createRadialGradient(x, y, 10, x, y, 260);
    rad.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
    rad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = rad;
    ctx.beginPath();
    ctx.arc(x, y, 260, 0, Math.PI * 2);
    ctx.fill();
  }

  // Horizon floor grid lines for concert feel
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1.5;
  for (let y = 460; y <= 720; y += 34) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(1280, y);
    ctx.stroke();
  }

  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.font = '700 22px Outfit, sans-serif';
  ctx.fillText(title.toUpperCase(), 48, 60);
  ctx.font = '500 16px Outfit, sans-serif';
  ctx.fillText(subtitle, 48, 86);

  return canvas.toDataURL('image/jpeg', 0.85);
}

/**
 * Generates a musical backing track as an authentic playable WAV Blob.
 * Uses simple FM-warm chords, a walking bass, and soft rhythmic pulse.
 */
export function synthesizeBackingWav(
  durationSec: number,
  bpm: number,
  chordsMidi: number[][],
): Blob {
  const sampleRate = 22050;
  const totalSamples = Math.floor(durationSec * sampleRate);
  const buffer = new ArrayBuffer(44 + totalSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + totalSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, totalSamples * 2, true);

  const midiToFreq = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
  const beatSec = 60 / bpm;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const beatIndex = Math.floor(t / beatSec);
    const beatPhase = (t % beatSec) / beatSec;
    const barIndex = Math.floor(beatIndex / 4);
    const chord = chordsMidi[barIndex % chordsMidi.length];

    // Warm electric-piano chord pad
    let pad = 0;
    for (const note of chord) {
      const f = midiToFreq(note);
      pad += Math.sin(2 * Math.PI * f * t) * 0.14 + Math.sin(4 * Math.PI * f * t) * 0.03;
    }
    const barPhase = (t % (beatSec * 4)) / (beatSec * 4);
    const padEnv = Math.min(1, barPhase * 12) * (1 - 0.35 * barPhase);
    pad *= padEnv;

    // Gentle bass pulse on each beat
    const bassFreq = midiToFreq(chord[0] - 12);
    const bassEnv = Math.exp(-beatPhase * 4.5);
    const bass = Math.sin(2 * Math.PI * bassFreq * t) * bassEnv * 0.28;

    // Soft rhythmic click / hi-hat texture on off-beats
    const kickEnv = Math.exp(-beatPhase * 28);
    const kick = Math.sin(2 * Math.PI * (65 + 90 * kickEnv) * t) * kickEnv * 0.18;

    // Fade in/out edges
    const edgeFade =
      Math.min(1, t / 0.4) * Math.min(1, Math.max(0, (durationSec - t) / 0.8));

    const sample = Math.max(-0.92, Math.min(0.92, (pad + bass + kick) * edgeFade));
    view.setInt16(44 + i * 2, Math.round(sample * 32767), true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function buildTimedLine(
  wordsText: string[],
  startTime: number,
  wordDurations: number[],
  singer: SingerRole = 'solo',
  intent: VocalIntent = 'normal',
  gapBetweenWords = 0.04,
): KaraokeLine {
  let cursor = startTime;
  const words: KaraokeWord[] = wordsText.map((text, idx) => {
    const dur = wordDurations[idx] ?? 0.45;
    const wStart = Number(cursor.toFixed(3));
    const wEnd = Number((cursor + dur).toFixed(3));
    cursor = wEnd + gapBetweenWords;
    return {
      id: uid('w'),
      text,
      startTime: wStart,
      endTime: wEnd,
    };
  });

  return {
    id: uid('line'),
    words,
    singer,
    intent,
    startTime: words[0].startTime,
    endTime: words[words.length - 1].endTime,
  };
}

/**
 * Parses pasted lyrics text into structured KaraokeLines.
 * Supports optional prefixes: [C1], [C2], [Duo], [Fort], [Doux], [Tenue], [Rapide]
 */
export function parseRawLyricsToLines(
  rawText: string,
  startAtSec = 2,
  defaultWordDur = 0.42,
): KaraokeLine[] {
  const rawLines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const lines: KaraokeLine[] = [];
  let cursor = startAtSec;

  for (const raw of rawLines) {
    let singer: SingerRole = 'solo';
    let intent: VocalIntent = 'normal';
    let clean = raw;

    if (/\[c1\]|\[chanteur\s*1\]/i.test(clean)) singer = 'singer1';
    if (/\[c2\]|\[chanteur\s*2\]/i.test(clean)) singer = 'singer2';
    if (/\[duo\]|\[ensemble\]|\[tous\]/i.test(clean)) singer = 'both';

    if (/\[fort\]|\[puissant\]/i.test(clean)) intent = 'powerful';
    if (/\[doux\]|\[murmure\]/i.test(clean)) intent = 'soft';
    if (/\[tenue\]|\[long\]/i.test(clean)) intent = 'sustained';
    if (/\[rapide\]|\[rap\]/i.test(clean)) intent = 'fast';

    clean = clean.replace(/\[[^\]]+\]/g, '').trim();
    if (!clean) continue;

    // Auto-split overly long lines (> 44 chars) into balanced chunks
    const tokens = clean.split(/\s+/);
    const chunks: string[][] = [];
    let currentChunk: string[] = [];
    let currentLen = 0;

    for (const token of tokens) {
      if (currentChunk.length > 0 && currentLen + token.length + 1 > 44) {
        chunks.push(currentChunk);
        currentChunk = [token];
        currentLen = token.length;
      } else {
        currentChunk.push(token);
        currentLen += token.length + 1;
      }
    }
    if (currentChunk.length > 0) chunks.push(currentChunk);

    for (const chunk of chunks) {
      const durations = chunk.map(() => defaultWordDur);
      const line = buildTimedLine(chunk, cursor, durations, singer, intent, 0.05);
      lines.push(line);
      cursor = line.endTime + 0.55;
    }
  }

  return lines;
}

export async function seedDemoDataIfEmpty(): Promise<{
  projects: KaraokeProject[];
  playlists: KaraokePlaylist[];
}> {
  const now = new Date().toISOString();

  // Demo 1: Solo + Neon Box + Long sustained note + Instrumental bridge countdown
  const wav1 = synthesizeBackingWav(26, 100, [
    [60, 64, 67, 71], // Cmaj7
    [57, 60, 64, 67], // Am7
    [53, 57, 60, 64], // Fmaj7
    [55, 59, 62, 67], // G6
  ]);
  const blob1Id = 'demo-audio-neon-night';
  await saveBlob(blob1Id, wav1);

  const slides1: BackgroundSlide[] = [
    {
      id: uid('slide'),
      name: 'Scène Néon Intro',
      dataUrl: createSlideImageDataUrl(
        'KarakAnnou Live Stage',
        'Ambiance Néon Violet',
        ['#0F172A', '#3B0764', '#0E7490'],
        'neon',
      ),
      startTime: 0,
      endTime: 13,
      kenBurns: true,
    },
    {
      id: uid('slide'),
      name: 'Final Scène Dorée',
      dataUrl: createSlideImageDataUrl(
        'KarakAnnou Spotlight',
        'Refrain & Lumière',
        ['#1E1B4B', '#701A75', '#B45309'],
        'spotlight',
      ),
      startTime: 13,
      endTime: 26,
      kenBurns: true,
    },
  ];

  const lines1: KaraokeLine[] = [
    buildTimedLine(
      ['Les', 'lumières', 's’allument', 'dans', 'la', 'salle'],
      3.5,
      [0.35, 0.55, 0.6, 0.35, 0.25, 0.9],
      'solo',
      'soft',
    ),
    buildTimedLine(
      ['Prends', 'le', 'micro', 'et', 'laisse', 'toi', 'porter'],
      7.2,
      [0.42, 0.28, 0.55, 0.28, 0.45, 0.35, 1.3],
      'solo',
      'sustained',
    ),
    // 5s instrumental gap here to demonstrate automatic countdown 3-2-1 / dots!
    buildTimedLine(
      ['Ce', 'soir', 'on', 'chante', 'jusqu’au', 'matin'],
      16.2,
      [0.35, 0.55, 0.35, 0.65, 0.55, 1.4],
      'solo',
      'powerful',
    ),
    buildTimedLine(
      ['Chaque', 'note', 'brille', 'sous', 'les', 'néons'],
      20.6,
      [0.45, 0.45, 0.6, 0.35, 0.3, 1.5],
      'solo',
      'sustained',
    ),
  ];

  const proj1: KaraokeProject = {
    id: 'demo-proj-neon',
    title: 'Nuit de Néon (Démo)',
    artist: 'KarakAnnou Studio',
    createdAt: now,
    updatedAt: now,
    durationSec: 26,
    mediaType: 'audio-images',
    mediaFileName: 'nuit-de-neon-demo.wav',
    audioBlobId: blob1Id,
    slides: slides1,
    lines: lines1,
    style: { ...STYLE_PRESETS[1].style },
    status: 'ready',
    notes: [],
    revisions: [
      {
        id: uid('rev'),
        createdAt: now,
        label: 'Version initiale prête pour soirée',
        linesSnapshot: lines1,
        styleSnapshot: { ...STYLE_PRESETS[1].style },
      },
    ],
  };

  // Demo 2: Duet Bar Demo with 1 open maintenance note to showcase maintenance tab
  const wav2 = synthesizeBackingWav(24, 112, [
    [62, 65, 69, 72], // Dm7
    [55, 59, 62, 65], // G7
    [60, 64, 67, 71], // Cmaj7
    [57, 60, 64, 69], // Am9
  ]);
  const blob2Id = 'demo-audio-duet-bar';
  await saveBlob(blob2Id, wav2);

  const slides2: BackgroundSlide[] = [
    {
      id: uid('slide'),
      name: 'Scène Duo Bar',
      dataUrl: createSlideImageDataUrl(
        'Duo Karaoké Box',
        'Bleu & Rose',
        ['#082F49', '#311042', '#831843'],
        'duo',
      ),
      startTime: 0,
      endTime: 24,
      kenBurns: true,
    },
  ];

  const lines2: KaraokeLine[] = [
    buildTimedLine(
      ['Quand', 'tu', 'lances', 'la', 'mélodie'],
      2.8,
      [0.38, 0.28, 0.5, 0.28, 0.95],
      'singer1',
      'normal',
    ),
    buildTimedLine(
      ['Je', 'réponds', 'en', 'harmonie'],
      6.2,
      [0.32, 0.65, 0.35, 1.05],
      'singer2',
      'soft',
    ),
    buildTimedLine(
      ['Et', 'toute', 'la', 'salle', 'reprend', 'en', 'chœur'],
      10.2,
      [0.28, 0.45, 0.25, 0.55, 0.52, 0.3, 1.2],
      'both',
      'powerful',
    ),
    buildTimedLine(
      ['Un', 'tempo', 'parfait', 'pour', 'la', 'fête'],
      16.4,
      [0.3, 0.55, 0.55, 0.32, 0.28, 1.3],
      'both',
      'sustained',
    ),
  ];

  const proj2: KaraokeProject = {
    id: 'demo-proj-duet',
    title: 'Chante avec Moi (Démo Duo)',
    artist: 'Studio Duo',
    createdAt: now,
    updatedAt: now,
    durationSec: 24,
    mediaType: 'audio-images',
    mediaFileName: 'chante-avec-moi-duo.wav',
    audioBlobId: blob2Id,
    slides: slides2,
    lines: lines2,
    style: { ...STYLE_PRESETS[4].style },
    status: 'needs-fix',
    notes: [
      {
        id: uid('note'),
        createdAt: now,
        timestampSec: 16.4,
        message: 'Vérifier le départ du refrain Duo à 16.4s sur les enceintes du bar.',
        resolved: false,
      },
    ],
    revisions: [
      {
        id: uid('rev'),
        createdAt: now,
        label: 'Premier calage Duo',
        linesSnapshot: lines2,
        styleSnapshot: { ...DEFAULT_STYLE, ...STYLE_PRESETS[4].style },
      },
    ],
  };

  const demoPlaylist: KaraokePlaylist = {
    id: 'demo-playlist-bar',
    name: 'Soirée Ouverture Karaoke Box',
    description: 'Sélection prête à tester pour enchaîner Solo et Duo en plein écran.',
    color: '#EC4899',
    createdAt: now,
    projectIds: [proj1.id, proj2.id],
    intermissionSec: 5,
  };

  return {
    projects: [proj1, proj2],
    playlists: [demoPlaylist],
  };
}
