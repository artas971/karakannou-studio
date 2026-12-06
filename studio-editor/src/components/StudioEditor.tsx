import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  Film,
  Image as ImageIcon,
  Maximize2,
  Music,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
  Upload,
  Volume2,
  Wand2,
  Wrench,
} from 'lucide-react';
import { renderKaraokeFrame } from '../engine/canvasRenderer';
import {
  autoFixOverlaps,
  diagnoseProject,
  getBlob,
  recomputeLineBounds,
  saveBlob,
  shiftProjectTiming,
} from '../storage/db';
import type {
  BackgroundSlide,
  KaraokeLine,
  KaraokeProject,
  ProjectStatus,
  SingerRole,
  VocalIntent,
} from '../types/karaoke';
import {
  clearGeminiApiKey,
  fetchAiStatus,
  processMediaWithAi,
  saveGeminiApiKey,
  type AiProcessConfig,
  type AiProgressEvent,
  type AiStatusResponse,
} from '../utils/aiClient';
import { parseRawLyricsToLines, uid } from '../utils/demoGenerator';
import {
  exportProjectVideo60fps,
  extractWaveformPeaks,
  type ExportProgress,
} from '../utils/exporter';
import {
  getStudioHost,
  publishProjectToCatalog,
  type PublishSongResult,
} from '../utils/studioHost';
import { StyleInspector } from './StyleInspector';
import { TimelineWaveform } from './TimelineWaveform';

interface StudioEditorProps {
  project: KaraokeProject;
  onSaveProject: (project: KaraokeProject) => Promise<void>;
}

function fileToCompressedDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxW = 1280;
        const maxH = 720;
        const ratio = Math.min(1, maxW / img.width, maxH / img.height);
        const w = Math.round(img.width * ratio);
        const h = Math.round(img.height * ratio);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(c.toDataURL('image/jpeg', 0.86));
      };
      img.onerror = () => resolve(String(reader.result));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export const StudioEditor: React.FC<StudioEditorProps> = ({
  project,
  onSaveProject,
}) => {
  const [draft, setDraft] = useState<KaraokeProject>(project);
  const [leftTab, setLeftTab] = useState<'media' | 'lyrics' | 'ai' | 'maintenance'>('lyrics');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<0.5 | 0.75 | 1>(1);
  const [selectedLineId, setSelectedLineId] = useState<string | null>(
    project.lines[0]?.id ?? null,
  );
  const [rawLyricsInput, setRawLyricsInput] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [videoDecodeError, setVideoDecodeError] = useState(false);
  const [instrumentalUrl, setInstrumentalUrl] = useState<string | null>(null);
  const [vocalsUrl, setVocalsUrl] = useState<string | null>(null);
  const [waveformPeaks, setWaveformPeaks] = useState<number[]>([]);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [exportState, setExportState] = useState<ExportProgress | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishNotice, setPublishNotice] = useState<{
    ok: boolean;
    message: string;
    song?: PublishSongResult;
  } | null>(null);
  const studioHost = useMemo(() => getStudioHost(), []);

  // AI Automation state
  const [aiStatus, setAiStatus] = useState<AiStatusResponse>({
    available: false,
    provider: 'none',
    geminiConfigured: false,
    geminiMasked: null,
    localPythonAvailable: false,
    engines: ['browser-dsp'],
    models: [],
  });
  const aiAvailable = aiStatus.available;
  const [geminiKeyInput, setGeminiKeyInput] = useState('');
  const [geminiSaving, setGeminiSaving] = useState(false);
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [autoRunAiOnImport, setAutoRunAiOnImport] = useState(true);
  const [aiConfig, setAiConfig] = useState<Omit<AiProcessConfig, 'fileName'>>({
    mode: 'full',
    sepEngine: 'browser-dsp',
    whisperModel: 'small',
    language: 'auto',
    referenceLyrics: '',
  });
  const [aiProgress, setAiProgress] = useState<AiProgressEvent | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiDetectedInfo, setAiDetectedInfo] = useState<string | null>(null);

  // Tap-to-Sync state
  const [tapMode, setTapMode] = useState(false);
  const [tapCursor, setTapCursor] = useState<{ lineIdx: number; wordIdx: number }>({
    lineIdx: 0,
    wordIdx: 0,
  });
  const [isTapHeld, setIsTapHeld] = useState(false);
  const tapStartRef = useRef<number | null>(null);

  // Maintenance inline state
  const [newNoteText, setNewNoteText] = useState('');
  const [revisionLabel, setRevisionLabel] = useState('');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasBoxRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const instrumentalAudioRef = useRef<HTMLAudioElement | null>(null);
  const vocalsAudioRef = useRef<HTMLAudioElement | null>(null);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const draftRef = useRef(draft);
  const timeRef = useRef(currentTime);

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    timeRef.current = currentTime;
  }, [currentTime]);

  // Reset local draft when switching active project
  useEffect(() => {
    setDraft(project);
    setSelectedLineId(project.lines[0]?.id ?? null);
    setIsPlaying(false);
    setCurrentTime(0);
    setTapCursor({ lineIdx: 0, wordIdx: 0 });
  }, [project]);

  // Check Google Gemini & local AI worker availability
  const refreshAiStatus = useCallback(async () => {
    const st = await fetchAiStatus();
    setAiStatus(st);
    if (!st.localPythonAvailable) {
      setAiConfig((c) => (c.sepEngine === 'demucs' ? { ...c, sepEngine: 'browser-dsp' } : c));
    }
  }, []);

  useEffect(() => {
    void refreshAiStatus();
  }, [refreshAiStatus]);

  // Load media Blob + AI stems from IndexedDB and compute waveform
  useEffect(() => {
    let active = true;
    const urls: string[] = [];

    const loadMedia = async () => {
      const blobId = draft.mediaType === 'video' ? draft.videoBlobId : draft.audioBlobId;
      let mainBlob: Blob | null = null;
      if (blobId) {
        mainBlob = await getBlob(blobId);
        if (active && mainBlob) {
          const u = URL.createObjectURL(mainBlob);
          urls.push(u);
          setVideoDecodeError(false);
          setMediaUrl(u);
        } else if (active) {
          setMediaUrl(null);
        }
      } else if (active) {
        setMediaUrl(null);
      }

      if (draft.instrumentalBlobId) {
        const ib = await getBlob(draft.instrumentalBlobId);
        if (active && ib) {
          const iu = URL.createObjectURL(ib);
          urls.push(iu);
          setInstrumentalUrl(iu);
        } else if (active) {
          setInstrumentalUrl(null);
        }
      } else if (active) {
        setInstrumentalUrl(null);
      }

      let vocBlob: Blob | null = null;
      if (draft.vocalsBlobId) {
        vocBlob = await getBlob(draft.vocalsBlobId);
        if (active && vocBlob) {
          const vu = URL.createObjectURL(vocBlob);
          urls.push(vu);
          setVocalsUrl(vu);
        } else if (active) {
          setVocalsUrl(null);
        }
      } else if (active) {
        setVocalsUrl(null);
      }

      const peakSource = vocBlob || mainBlob;
      if (!peakSource) {
        if (active) setWaveformPeaks([]);
        return;
      }

      try {
        const { peaks } = await extractWaveformPeaks(peakSource, 380);
        if (active) setWaveformPeaks(peaks);
      } catch {
        if (active) setWaveformPeaks([]);
      }
    };

    void loadMedia();

    return () => {
      active = false;
      for (const u of urls) URL.revokeObjectURL(u);
    };
  }, [draft.mediaType, draft.videoBlobId, draft.audioBlobId, draft.instrumentalBlobId, draft.vocalsBlobId]);

  // Sync playbackRate & vocal guide volume on active HTMLMediaElements
  useEffect(() => {
    const els = [
      videoRef.current,
      audioRef.current,
      instrumentalAudioRef.current,
      vocalsAudioRef.current,
    ];
    for (const el of els) {
      if (el) el.playbackRate = playbackRate;
    }
    if (vocalsAudioRef.current) {
      vocalsAudioRef.current.volume = draft.vocalGuideVolume ?? 0;
    }
  }, [playbackRate, draft.mediaType, draft.vocalGuideVolume, mediaUrl, instrumentalUrl, vocalsUrl]);

  // 60 fps animation loop driving Canvas & clock
  useEffect(() => {
    let rafId = 0;
    let lastWall = performance.now();

    const loop = (now: number) => {
      const dt = (now - lastWall) / 1000;
      lastWall = now;

      const proj = draftRef.current;
      const clockEl =
        instrumentalUrl && instrumentalAudioRef.current
          ? instrumentalAudioRef.current
          : proj.mediaType === 'video'
            ? videoRef.current
            : audioRef.current;

      let nextT = timeRef.current;
      if (isPlaying) {
        if (clockEl && (mediaUrl || instrumentalUrl)) {
          nextT = clockEl.currentTime;
          if (clockEl.ended) {
            setIsPlaying(false);
          }
        } else {
          nextT = timeRef.current + dt * playbackRate;
          if (nextT >= proj.durationSec) {
            nextT = proj.durationSec;
            setIsPlaying(false);
          }
        }
        timeRef.current = nextT;
        setCurrentTime(nextT);
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          renderKaraokeFrame({
            ctx,
            width: 1280,
            height: 720,
            currentTime: nextT,
            project: proj,
            videoEl: videoRef.current,
            imageCache: imageCacheRef.current,
            transparentVideoBg: Boolean(proj.mediaType === 'video' && mediaUrl && !videoDecodeError),
          });
        }
      }

      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, mediaUrl, instrumentalUrl, playbackRate, videoDecodeError]);

  const getActiveMediaElements = useCallback(() => {
    const list: HTMLMediaElement[] = [];
    if (draft.mediaType === 'video' && videoRef.current && mediaUrl) {
      list.push(videoRef.current);
    }
    if (instrumentalUrl && instrumentalAudioRef.current) {
      list.push(instrumentalAudioRef.current);
    } else if (draft.mediaType !== 'video' && audioRef.current && mediaUrl) {
      list.push(audioRef.current);
    }
    if (vocalsUrl && vocalsAudioRef.current) {
      list.push(vocalsAudioRef.current);
    }
    return list;
  }, [draft.mediaType, instrumentalUrl, mediaUrl, vocalsUrl]);

  const handleTogglePlay = useCallback(async () => {
    const mediaEls = getActiveMediaElements();
    if (isPlaying) {
      for (const el of mediaEls) el.pause();
      setIsPlaying(false);
    } else {
      if (mediaEls.length > 0) {
        const restart = timeRef.current >= draft.durationSec - 0.1;
        const targetT = restart ? 0 : timeRef.current;
        if (restart) setCurrentTime(0);
        for (const el of mediaEls) {
          el.currentTime = targetT;
          el.playbackRate = playbackRate;
          try {
            await el.play();
          } catch {
            // ignore autoplay error
          }
        }
      } else if (timeRef.current >= draft.durationSec - 0.1) {
        setCurrentTime(0);
      }
      setIsPlaying(true);
    }
  }, [draft.durationSec, getActiveMediaElements, isPlaying, playbackRate]);

  const handleSeek = useCallback(
    (t: number) => {
      const clamped = Math.max(0, Math.min(draft.durationSec, t));
      timeRef.current = clamped;
      setCurrentTime(clamped);
      for (const el of getActiveMediaElements()) {
        el.currentTime = clamped;
      }
    },
    [draft.durationSec, getActiveMediaElements],
  );

  // Tap-to-Sync Start / End mechanics
  const beginTap = useCallback(() => {
    if (!tapMode || isTapHeld) return;
    const lines = draftRef.current.lines;
    const targetLine = lines[tapCursor.lineIdx];
    if (!targetLine || !targetLine.words[tapCursor.wordIdx]) return;
    tapStartRef.current = timeRef.current;
    setIsTapHeld(true);
  }, [isTapHeld, tapCursor.lineIdx, tapCursor.wordIdx, tapMode]);

  const endTap = useCallback(() => {
    if (!tapMode || tapStartRef.current === null) return;
    const start = tapStartRef.current;
    const end = Math.max(start + 0.16, timeRef.current);
    tapStartRef.current = null;
    setIsTapHeld(false);

    setDraft((prev) => {
      const nextLines = prev.lines.map((line, lIdx) => {
        if (lIdx !== tapCursor.lineIdx) return line;
        const words = line.words.map((w, wIdx) =>
          wIdx === tapCursor.wordIdx
            ? {
                ...w,
                startTime: Number(start.toFixed(3)),
                endTime: Number(end.toFixed(3)),
              }
            : w,
        );
        return {
          ...line,
          words,
          startTime: words[0]?.startTime ?? line.startTime,
          endTime: words[words.length - 1]?.endTime ?? line.endTime,
        };
      });
      return { ...prev, lines: nextLines, updatedAt: new Date().toISOString() };
    });

    // Advance cursor to next word or next line
    const currentLines = draftRef.current.lines;
    const line = currentLines[tapCursor.lineIdx];
    if (line && tapCursor.wordIdx + 1 < line.words.length) {
      setTapCursor({ lineIdx: tapCursor.lineIdx, wordIdx: tapCursor.wordIdx + 1 });
    } else if (tapCursor.lineIdx + 1 < currentLines.length) {
      setTapCursor({ lineIdx: tapCursor.lineIdx + 1, wordIdx: 0 });
      setSelectedLineId(currentLines[tapCursor.lineIdx + 1].id);
    } else {
      setTapMode(false);
    }
  }, [tapCursor.lineIdx, tapCursor.wordIdx, tapMode]);

  // Global keyboard listener for Spacebar in Tap-to-Sync or Play/Pause
  useEffect(() => {
    const isTypingInField = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName.toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select';
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.code !== 'Space' || isTypingInField(ev.target)) return;
      ev.preventDefault();
      if (ev.repeat) return;
      if (tapMode) {
        beginTap();
      } else {
        void handleTogglePlay();
      }
    };

    const onKeyUp = (ev: KeyboardEvent) => {
      if (ev.code !== 'Space' || isTypingInField(ev.target)) return;
      if (tapMode) {
        ev.preventDefault();
        endTap();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [beginTap, endTap, handleTogglePlay, tapMode]);

  const handleSave = async () => {
    await onSaveProject(draft);
    setSaveFeedback('Sauvegardé !');
    setTimeout(() => setSaveFeedback(null), 2200);
  };

  const runAiPipeline = async (
    sourceBlob: Blob,
    fileName: string,
    overrideProject?: KaraokeProject,
  ) => {
    setAiError(null);
    setAiDetectedInfo(null);
    setAiProgress({ pct: 2, stage: 'Initialisation du moteur IA...' });

    try {
      const baseForDur = overrideProject ?? draftRef.current;
      const res = await processMediaWithAi(
        sourceBlob,
        { ...aiConfig, fileName, durationSec: baseForDur.durationSec },
        (p) => setAiProgress(p),
        aiStatus,
      );

      const base = overrideProject ?? draftRef.current;
      const nextLines =
        aiConfig.mode === 'separate-only' ? base.lines : res.lines;

      const updated: KaraokeProject = {
        ...base,
        durationSec: res.durationSec || base.durationSec,
        instrumentalBlobId: res.instrumentalBlobId ?? base.instrumentalBlobId,
        vocalsBlobId: res.vocalsBlobId ?? base.vocalsBlobId,
        vocalGuideVolume: res.instrumentalBlobId ? 0 : base.vocalGuideVolume,
        aiGenerated: true,
        lines: nextLines,
        status: nextLines.length > 0 ? 'ready' : base.status,
        revisions: [
          {
            id: uid('rev'),
            createdAt: new Date().toISOString(),
            label: `Génération IA (${aiConfig.sepEngine}, ${aiConfig.whisperModel})`,
            linesSnapshot: nextLines,
            styleSnapshot: base.style,
          },
          ...base.revisions,
        ],
        updatedAt: new Date().toISOString(),
      };

      setDraft(updated);
      setSelectedLineId(updated.lines[0]?.id ?? null);
      setTapCursor({ lineIdx: 0, wordIdx: 0 });
      await onSaveProject(updated);
      setAiDetectedInfo(
        `Terminé : ${updated.lines.length} ligne(s) • langue ${res.detectedLanguage.toUpperCase()}`,
      );
      setTimeout(() => setAiProgress(null), 2000);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Erreur lors du traitement IA');
      setAiProgress(null);
    }
  };

  const handleMagicAiImport = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;

    const isVideo =
      file.type.startsWith('video/') ||
      /\.(mp4|webm|mov|mkv|avi)$/i.test(file.name);
    const blobId = uid(isVideo ? 'vid' : 'aud');
    await saveBlob(blobId, file);

    const tempUrl = URL.createObjectURL(file);
    const probeEl = document.createElement(isVideo ? 'video' : 'audio');
    probeEl.preload = 'metadata';
    probeEl.src = tempUrl;
    const dur = await new Promise<number>((resolve) => {
      probeEl.onloadedmetadata = () =>
        resolve(Number.isFinite(probeEl.duration) ? probeEl.duration : 60);
      probeEl.onerror = () => resolve(60);
    });
    URL.revokeObjectURL(tempUrl);

    const cleanTitle = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
    const updatedBase: KaraokeProject = {
      ...draftRef.current,
      title:
        draftRef.current.title === 'Nouveau Karaoké' && cleanTitle
          ? cleanTitle
          : draftRef.current.title,
      mediaType: isVideo ? 'video' : 'audio-images',
      mediaFileName: file.name,
      videoBlobId: isVideo ? blobId : undefined,
      audioBlobId: isVideo ? undefined : blobId,
      instrumentalBlobId: undefined,
      vocalsBlobId: undefined,
      durationSec: Math.max(5, Math.round(dur * 10) / 10),
    };
    setDraft(updatedBase);
    setLeftTab('ai');
    await runAiPipeline(file, file.name, updatedBase);
  };

  // Media Uploads
  const handleVideoUpload = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    const blobId = uid('vid');
    await saveBlob(blobId, file);

    // Probe video duration cleanly
    const tempUrl = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.src = tempUrl;
    const dur = await new Promise<number>((resolve) => {
      v.onloadedmetadata = () => resolve(Number.isFinite(v.duration) ? v.duration : 60);
      v.onerror = () => resolve(60);
    });
    URL.revokeObjectURL(tempUrl);

    const nextProj: KaraokeProject = {
      ...draftRef.current,
      mediaType: 'video',
      mediaFileName: file.name,
      videoBlobId: blobId,
      instrumentalBlobId: undefined,
      vocalsBlobId: undefined,
      durationSec: Math.max(10, Math.round(dur * 10) / 10),
    };
    setDraft(nextProj);

    if (autoRunAiOnImport && aiAvailable) {
      setLeftTab('ai');
      await runAiPipeline(file, file.name, nextProj);
    }
  };

  const handleAudioUpload = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    const blobId = uid('aud');
    await saveBlob(blobId, file);

    const tempUrl = URL.createObjectURL(file);
    const a = document.createElement('audio');
    a.preload = 'metadata';
    a.src = tempUrl;
    const dur = await new Promise<number>((resolve) => {
      a.onloadedmetadata = () => resolve(Number.isFinite(a.duration) ? a.duration : 60);
      a.onerror = () => resolve(60);
    });
    URL.revokeObjectURL(tempUrl);

    const safeDur = Math.max(10, Math.round(dur * 10) / 10);
    const nextProj: KaraokeProject = {
      ...draftRef.current,
      mediaType: 'audio-images',
      mediaFileName: file.name,
      audioBlobId: blobId,
      instrumentalBlobId: undefined,
      vocalsBlobId: undefined,
      durationSec: safeDur,
    };
    setDraft(nextProj);

    if (autoRunAiOnImport && aiAvailable) {
      setLeftTab('ai');
      await runAiPipeline(file, file.name, nextProj);
    }
  };

  const handleImagesUpload = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(ev.target.files ?? []);
    if (files.length === 0) return;

    const newSlides: BackgroundSlide[] = [];
    for (const file of files) {
      const dataUrl = await fileToCompressedDataUrl(file);
      newSlides.push({
        id: uid('slide'),
        name: file.name,
        dataUrl,
        startTime: 0,
        endTime: draft.durationSec,
        kenBurns: true,
      });
    }

    setDraft((prev) => {
      const combined = [...prev.slides, ...newSlides];
      const slice = prev.durationSec / Math.max(1, combined.length);
      const distributed = combined.map((s, idx) => ({
        ...s,
        startTime: Number((idx * slice).toFixed(2)),
        endTime: Number(((idx + 1) * slice).toFixed(2)),
      }));
      return {
        ...prev,
        mediaType: prev.mediaType === 'video' ? 'audio-images' : prev.mediaType,
        slides: distributed,
      };
    });
  };

  const distributeSlidesEvenly = () => {
    setDraft((prev) => {
      if (prev.slides.length === 0) return prev;
      const slice = prev.durationSec / prev.slides.length;
      return {
        ...prev,
        slides: prev.slides.map((s, idx) => ({
          ...s,
          startTime: Number((idx * slice).toFixed(2)),
          endTime: Number(((idx + 1) * slice).toFixed(2)),
        })),
      };
    });
  };

  // Lyrics Management
  const handleGenerateFromRawLyrics = () => {
    if (!rawLyricsInput.trim()) return;
    const generated = parseRawLyricsToLines(rawLyricsInput, 2.0, 0.42);
    setDraft((prev) => ({
      ...prev,
      lines: generated,
    }));
    setSelectedLineId(generated[0]?.id ?? null);
    setTapCursor({ lineIdx: 0, wordIdx: 0 });
    setShowPasteBox(false);
    setRawLyricsInput('');
  };

  const updateLineText = (lineId: string, newText: string) => {
    setDraft((prev) => {
      const nextLines = prev.lines.map((line) => {
        if (line.id !== lineId) return line;
        const tokens = newText.trim().split(/\s+/).filter(Boolean);
        if (tokens.length === 0) return line;
        const totalDur = Math.max(0.5, line.endTime - line.startTime);
        const perWord = totalDur / tokens.length;
        const words = tokens.map((txt, idx) => {
          const existing = line.words[idx];
          if (existing && tokens.length === line.words.length) {
            return { ...existing, text: txt };
          }
          const start = Number((line.startTime + idx * perWord).toFixed(3));
          const end = Number((start + Math.max(0.15, perWord - 0.04)).toFixed(3));
          return { id: existing?.id ?? uid('w'), text: txt, startTime: start, endTime: end };
        });
        return {
          ...line,
          words,
          startTime: words[0].startTime,
          endTime: words[words.length - 1].endTime,
        };
      });
      return { ...prev, lines: nextLines };
    });
  };

  const addBlankLine = () => {
    const lastEnd = draft.lines[draft.lines.length - 1]?.endTime ?? 1.5;
    const start = Math.min(draft.durationSec - 2, Number((lastEnd + 0.6).toFixed(2)));
    const newLine: KaraokeLine = {
      id: uid('line'),
      singer: 'solo',
      intent: 'normal',
      startTime: start,
      endTime: start + 1.8,
      words: [
        { id: uid('w'), text: 'Nouvelle', startTime: start, endTime: start + 0.8 },
        { id: uid('w'), text: 'ligne', startTime: start + 0.85, endTime: start + 1.8 },
      ],
    };
    setDraft((prev) => ({ ...prev, lines: [...prev.lines, newLine] }));
    setSelectedLineId(newLine.id);
  };

  const diagnostic = useMemo(() => diagnoseProject(draft), [draft]);

  const handlePublishToCatalog = async () => {
    setPublishing(true);
    setPublishNotice(null);
    try {
      await onSaveProject(draft);
      const published = await publishProjectToCatalog(draft);
      setPublishNotice({
        ok: true,
        message: `« ${published.title} » est publié dans le catalogue KarakAnnou !`,
        song: published,
      });
    } catch (err) {
      setPublishNotice({
        ok: false,
        message: err instanceof Error ? err.message : 'Erreur lors de la publication.',
      });
    } finally {
      setPublishing(false);
    }
  };

  const handleExportMp4 = async () => {
    setIsPlaying(false);
    if (audioRef.current) audioRef.current.pause();
    if (videoRef.current) videoRef.current.pause();

    try {
      await exportProjectVideo60fps(draft, mediaUrl, (progress) => {
        setExportState(progress);
      });
      setTimeout(() => setExportState(null), 2500);
    } catch (err) {
      setExportState({
        phase: 'done',
        progressPct: 100,
        message: err instanceof Error ? err.message : 'Erreur export',
      });
      setTimeout(() => setExportState(null), 3500);
    }
  };

  const activeTapLine = draft.lines[tapCursor.lineIdx];
  const activeTapWord = activeTapLine?.words[tapCursor.wordIdx];

  const formatTime = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    const ms = Math.floor((sec % 1) * 10);
    return `${m}:${s.toString().padStart(2, '0')}.${ms}`;
  };

  return (
    <div className="studio-layout">
      {draft.mediaType !== 'video' && mediaUrl && !instrumentalUrl && (
        <audio
          ref={audioRef}
          src={mediaUrl}
          style={{ display: 'none' }}
          onEnded={() => setIsPlaying(false)}
        />
      )}
      {instrumentalUrl && (
        <audio
          ref={instrumentalAudioRef}
          src={instrumentalUrl}
          style={{ display: 'none' }}
          onEnded={() => setIsPlaying(false)}
        />
      )}
      {vocalsUrl && (
        <audio
          ref={vocalsAudioRef}
          src={vocalsUrl}
          style={{ display: 'none' }}
        />
      )}

      {/* LEFT SIDEBAR: Media, Lyrics, AI, Maintenance */}
      <div className="studio-sidebar">
        <div className="panel-tabs">
          <button
            type="button"
            className={`panel-tab ${leftTab === 'media' ? 'active' : ''}`}
            onClick={() => setLeftTab('media')}
          >
            <Film size={12} /> Médias
          </button>
          <button
            type="button"
            className={`panel-tab ${leftTab === 'lyrics' ? 'active' : ''}`}
            onClick={() => setLeftTab('lyrics')}
          >
            <Music size={12} /> Paroles
          </button>
          <button
            type="button"
            className={`panel-tab ${leftTab === 'ai' ? 'active' : ''}`}
            onClick={() => setLeftTab('ai')}
          >
            <Wand2 size={12} /> IA
          </button>
          <button
            type="button"
            className={`panel-tab ${leftTab === 'maintenance' ? 'active' : ''}`}
            onClick={() => setLeftTab('maintenance')}
          >
            <Wrench size={12} /> {diagnostic.score}%
          </button>
        </div>

        <div className="panel-scroll">
          {leftTab === 'media' && (
            <>
              <div
                className="card"
                style={{
                  borderColor: 'rgba(168, 85, 247, 0.45)',
                  background: 'linear-gradient(135deg, rgba(168,85,247,0.14), rgba(34,211,238,0.1))',
                }}
              >
                <div className="section-label">Import Magique IA (1 Clic)</div>
                <label className="btn btn-primary" style={{ width: '100%' }}>
                  <Wand2 size={14} /> MP3 / MP4 → Karaoké IA Auto
                  <input
                    type="file"
                    accept="audio/*,video/*"
                    style={{ display: 'none' }}
                    onChange={handleMagicAiImport}
                  />
                </label>
                <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 6, lineHeight: 1.35 }}>
                  Sépare la voix de l’instrumental et cale les paroles automatiquement.
                </div>
              </div>

              <div className="card">
                <div className="section-label">1. Source Audio ou Clip Vidéo</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <label className="btn btn-cyan" style={{ width: '100%' }}>
                    <Film size={14} /> Importer un Clip Vidéo (.mp4, .webm)
                    <input
                      type="file"
                      accept="video/*"
                      style={{ display: 'none' }}
                      onChange={handleVideoUpload}
                    />
                  </label>

                  <label className="btn" style={{ width: '100%' }}>
                    <Upload size={14} /> Importer Audio Seul (.mp3, .wav)
                    <input
                      type="file"
                      accept="audio/*"
                      style={{ display: 'none' }}
                      onChange={handleAudioUpload}
                    />
                  </label>

                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                      fontSize: 11.5,
                      color: '#cbd5e1',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={autoRunAiOnImport}
                      onChange={(e) => setAutoRunAiOnImport(e.target.checked)}
                    />
                    Lancer l’IA automatiquement à l’import
                  </label>

                  <div style={{ fontSize: 11.5, color: '#94a3b8' }}>
                    Média actuel :{' '}
                    <strong style={{ color: '#e2e8f0' }}>
                      {draft.mediaFileName || 'Synthèse démo'}
                    </strong>{' '}
                    ({draft.durationSec.toFixed(1)}s)
                  </div>
                </div>
              </div>

              <div className="card">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 8,
                  }}
                >
                  <div className="section-label" style={{ marginBottom: 0 }}>
                    2. Images d’arrière-plan ({draft.slides.length})
                  </div>
                  {draft.slides.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={distributeSlidesEvenly}
                      title="Répartir équitablement sur toute la chanson"
                    >
                      Répartir
                    </button>
                  )}
                </div>

                <label className="btn btn-primary" style={{ width: '100%', marginBottom: 10 }}>
                  <ImageIcon size={14} /> Ajouter une ou plusieurs Images
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    style={{ display: 'none' }}
                    onChange={handleImagesUpload}
                  />
                </label>

                {draft.mediaType === 'video' && (
                  <div
                    style={{
                      fontSize: 11,
                      color: '#fbbf24',
                      marginBottom: 8,
                      lineHeight: 1.35,
                    }}
                  >
                    Mode Clip Vidéo actif : les images seront utilisées si vous importez un
                    audio seul.
                  </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {draft.slides.map((slide, sIdx) => (
                    <div
                      key={slide.id}
                      style={{
                        display: 'flex',
                        gap: 8,
                        alignItems: 'center',
                        background: 'rgba(7, 11, 20, 0.7)',
                        padding: 6,
                        borderRadius: 8,
                        border: '1px solid rgba(148,163,184,0.14)',
                      }}
                    >
                      <img
                        src={slide.dataUrl}
                        alt={slide.name}
                        style={{
                          width: 56,
                          height: 36,
                          objectFit: 'cover',
                          borderRadius: 5,
                          flexShrink: 0,
                        }}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {sIdx + 1}. {slide.name}
                        </div>
                        <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginTop: 4 }}>
                          <input
                            type="number"
                            step="0.5"
                            className="input"
                            style={{ padding: '2px 5px', fontSize: 11, width: 54 }}
                            value={slide.startTime}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setDraft((prev) => ({
                                ...prev,
                                slides: prev.slides.map((sl) =>
                                  sl.id === slide.id ? { ...sl, startTime: val } : sl,
                                ),
                              }));
                            }}
                          />
                          <span style={{ fontSize: 10, color: '#64748b' }}>→</span>
                          <input
                            type="number"
                            step="0.5"
                            className="input"
                            style={{ padding: '2px 5px', fontSize: 11, width: 54 }}
                            value={slide.endTime}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setDraft((prev) => ({
                                ...prev,
                                slides: prev.slides.map((sl) =>
                                  sl.id === slide.id ? { ...sl, endTime: val } : sl,
                                ),
                              }));
                            }}
                          />
                          <label
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              fontSize: 10,
                              color: '#94a3b8',
                              cursor: 'pointer',
                            }}
                            title="Zoom lent Ken Burns"
                          >
                            <input
                              type="checkbox"
                              checked={slide.kenBurns}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  slides: prev.slides.map((sl) =>
                                    sl.id === slide.id ? { ...sl, kenBurns: e.target.checked } : sl,
                                  ),
                                }))
                              }
                            />
                            Zoom
                          </label>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-danger btn-icon btn-sm"
                        onClick={() =>
                          setDraft((prev) => ({
                            ...prev,
                            slides: prev.slides.filter((sl) => sl.id !== slide.id),
                          }))
                        }
                        title="Retirer cette image"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {leftTab === 'lyrics' && (
            <>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: 1 }}
                  onClick={() => setShowPasteBox((v) => !v)}
                >
                  <Sparkles size={13} /> Coller Paroles Brutes
                </button>
                <button type="button" className="btn" onClick={addBlankLine}>
                  <Plus size={14} /> Ligne
                </button>
              </div>

              {showPasteBox && (
                <div className="card" style={{ borderColor: 'rgba(168,85,247,0.4)' }}>
                  <div style={{ fontSize: 11, color: '#cbd5e1', marginBottom: 6 }}>
                    Collez vos paroles (tags optionnels : <code>[C1]</code>, <code>[C2]</code>,{' '}
                    <code>[Duo]</code>, <code>[Fort]</code>, <code>[Doux]</code>,{' '}
                    <code>[Tenue]</code>) :
                  </div>
                  <textarea
                    className="textarea"
                    rows={5}
                    placeholder={'[C1] Quand la musique commence\n[C2] [Doux] Tout le monde chante ensemble'}
                    value={rawLyricsInput}
                    onChange={(e) => setRawLyricsInput(e.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ flex: 1 }}
                      onClick={handleGenerateFromRawLyrics}
                    >
                      Découper &amp; Générer les lignes
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setShowPasteBox(false)}
                    >
                      Annuler
                    </button>
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {draft.lines.map((line, lIdx) => {
                  const isSelected = line.id === selectedLineId;
                  const lineText = line.words.map((w) => w.text).join(' ');
                  const isActiveNow =
                    currentTime >= line.startTime && currentTime <= line.endTime;

                  return (
                    <div
                      key={line.id}
                      className="card"
                      onClick={() => setSelectedLineId(line.id)}
                      style={{
                        padding: 9,
                        borderColor: isActiveNow
                          ? '#facc15'
                          : isSelected
                            ? '#a855f7'
                            : 'rgba(148,163,184,0.16)',
                        background: isSelected ? 'rgba(168,85,247,0.1)' : undefined,
                        cursor: 'pointer',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          marginBottom: 6,
                          fontSize: 11,
                          color: '#94a3b8',
                        }}
                      >
                        <span>
                          Ligne {lIdx + 1} •{' '}
                          <strong style={{ color: '#e2e8f0' }}>
                            {line.startTime.toFixed(1)}s → {line.endTime.toFixed(1)}s
                          </strong>
                        </span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            style={{ padding: '2px 6px', fontSize: 10.5 }}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              handleSeek(Math.max(0, line.startTime - 1.2));
                              setTapCursor({ lineIdx: lIdx, wordIdx: 0 });
                              setTapMode(true);
                            }}
                            title="Caler en Tap-to-Sync à partir de cette ligne"
                          >
                            <Target size={11} /> Caler ici
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            style={{ padding: '2px 5px' }}
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setDraft((prev) => ({
                                ...prev,
                                lines: prev.lines.filter((l) => l.id !== line.id),
                              }));
                            }}
                            title="Supprimer cette ligne"
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      </div>

                      <input
                        className="input"
                        value={lineText}
                        onChange={(e) => updateLineText(line.id, e.target.value)}
                        style={{ marginBottom: 6, fontWeight: 600 }}
                      />

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                        <select
                          className="select"
                          style={{ fontSize: 11, padding: '4px 6px' }}
                          value={line.singer}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              lines: prev.lines.map((l) =>
                                l.id === line.id
                                  ? { ...l, singer: e.target.value as SingerRole }
                                  : l,
                              ),
                            }))
                          }
                        >
                          <option value="solo">🎤 Solo</option>
                          <option value="singer1">🔵 Chanteur 1</option>
                          <option value="singer2">🌸 Chanteur 2</option>
                          <option value="both">⭐ Ensemble / Duo</option>
                        </select>

                        <select
                          className="select"
                          style={{ fontSize: 11, padding: '4px 6px' }}
                          value={line.intent}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              lines: prev.lines.map((l) =>
                                l.id === line.id
                                  ? { ...l, intent: e.target.value as VocalIntent }
                                  : l,
                              ),
                            }))
                          }
                        >
                          <option value="normal">Chant normal</option>
                          <option value="powerful">🔥 Puissant / Fort</option>
                          <option value="soft">🌙 Doux / Murmuré</option>
                          <option value="sustained">〰️ Note tenue</option>
                          <option value="fast">⚡ Rapide / Rythmé</option>
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {leftTab === 'ai' && (
            <>
              <div className="card">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 8,
                  }}
                >
                  <div className="section-label" style={{ marginBottom: 0 }}>
                    Moteur IA Karaoké
                  </div>
                  <span
                    className={`badge ${aiAvailable ? 'badge-ready' : 'badge-fix'}`}
                  >
                    {aiStatus.geminiConfigured
                      ? aiStatus.geminiKeyKind === 'vertex'
                        ? '🟢 Google Vertex AI prêt'
                        : '🟢 Google Gemini IA prêt'
                      : aiStatus.localPythonAvailable
                        ? '🟢 IA Locale (Demucs + Whisper)'
                        : '⚙️ Clé Google requise'}
                  </span>
                </div>

                {/* Private Google Gemini / Vertex AI API key card (saved locally in var/gemini.key, never in Git) */}
                {studioHost.embedded && (
                  <div
                    style={{
                      marginBottom: 10,
                      padding: 9,
                      borderRadius: 9,
                      background: 'rgba(15, 23, 42, 0.72)',
                      border: '1px solid rgba(56, 189, 248, 0.28)',
                      fontSize: 11.5,
                    }}
                  >
                    {aiStatus.geminiConfigured && !showKeyForm ? (
                      <div style={{ display: 'grid', gap: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <span style={{ color: '#7dd3fc' }}>
                            {aiStatus.geminiKeyKind === 'vertex' ? 'Clé Vertex AI :' : 'Clé Google active :'}{' '}
                            <strong>{aiStatus.geminiMasked}</strong>
                          </span>
                          <div style={{ display: 'flex', gap: 4 }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              style={{ padding: '3px 7px', fontSize: 10.5 }}
                              onClick={() => setShowKeyForm(true)}
                            >
                              Changer
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              style={{ padding: '3px 7px', fontSize: 10.5 }}
                              onClick={async () => {
                                await clearGeminiApiKey();
                                await refreshAiStatus();
                              }}
                            >
                              Retirer
                            </button>
                          </div>
                        </div>
                        {aiStatus.geminiKeyKind === 'unknown' &&
                          aiStatus.geminiMasked?.startsWith('AQ') &&
                          !aiStatus.geminiMasked?.startsWith('AQ.') && (
                            <div
                              style={{
                                padding: '6px 8px',
                                borderRadius: 7,
                                background: 'rgba(245, 158, 11, 0.16)',
                                border: '1px solid rgba(245, 158, 11, 0.4)',
                                color: '#fde68a',
                                fontSize: 11,
                                lineHeight: 1.35,
                              }}
                            >
                              ⚠️ Il manque le point après <strong>AQ</strong> (ex : <code>AQ.Ab...</code>).
                              Clique sur <strong>Changer</strong> et recolle ta clé Vertex AI en entier.
                            </div>
                          )}
                      </div>
                    ) : (
                      <div style={{ display: 'grid', gap: 6 }}>
                        <div style={{ color: '#cbd5e1', fontWeight: 600 }}>
                          Activer l’IA Google (AI Studio <code>AIza...</code> ou Vertex AI <code>AQ.Ab...</code>)
                        </div>
                        <div style={{ display: 'flex', gap: 5 }}>
                          <input
                            type="password"
                            className="input"
                            placeholder="Coller la clé (AIza... ou AQ.Ab...)"
                            value={geminiKeyInput}
                            onChange={(e) => setGeminiKeyInput(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn-cyan btn-sm"
                            disabled={geminiSaving || !geminiKeyInput.trim()}
                            onClick={async () => {
                              setGeminiSaving(true);
                              setAiError(null);
                              try {
                                await saveGeminiApiKey(geminiKeyInput);
                                setGeminiKeyInput('');
                                setShowKeyForm(false);
                                await refreshAiStatus();
                                setAiDetectedInfo('Clé API Google activée ! Vous pouvez tester de A à Z.');
                              } catch (err) {
                                setAiError(err instanceof Error ? err.message : 'Clé invalide.');
                              } finally {
                                setGeminiSaving(false);
                              }
                            }}
                          >
                            Activer
                          </button>
                        </div>
                        <label
                          className="btn btn-sm"
                          style={{ width: '100%', cursor: 'pointer' }}
                          title="Importer un fichier .txt contenant la clé API Google (AIza... ou AQ.Ab...)"
                        >
                          <Upload size={12} /> Importer un fichier clé (.txt)
                          <input
                            type="file"
                            accept=".txt,.key"
                            style={{ display: 'none' }}
                            onChange={async (ev) => {
                              const f = ev.target.files?.[0];
                              ev.target.value = '';
                              if (!f) return;
                              setGeminiSaving(true);
                              setAiError(null);
                              try {
                                const txt = (await f.text()).trim();
                                await saveGeminiApiKey(txt);
                                setShowKeyForm(false);
                                await refreshAiStatus();
                                setAiDetectedInfo('Fichier clé Google importé et activé !');
                              } catch (err) {
                                setAiError(err instanceof Error ? err.message : 'Fichier clé invalide.');
                              } finally {
                                setGeminiSaving(false);
                              }
                            }}
                          />
                        </label>
                      </div>
                    )}
                  </div>
                )}

                <label className="btn btn-primary" style={{ width: '100%' }}>
                  <Wand2 size={14} /> Import Magique 1-Clic (MP3 / MP4 jusqu’à 500 Mo)
                  <input
                    type="file"
                    accept="audio/*,video/*"
                    style={{ display: 'none' }}
                    onChange={handleMagicAiImport}
                  />
                </label>

                {aiProgress && (
                  <div
                    style={{
                      marginTop: 10,
                      padding: 9,
                      borderRadius: 8,
                      background: 'rgba(168,85,247,0.14)',
                      border: '1px solid rgba(168,85,247,0.4)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 11.5,
                        marginBottom: 6,
                      }}
                    >
                      <span>{aiProgress.stage}</span>
                      <strong>{aiProgress.pct}%</strong>
                    </div>
                    <div
                      style={{
                        width: '100%',
                        height: 7,
                        background: '#090d16',
                        borderRadius: 999,
                      }}
                    >
                      <div
                        style={{
                          width: `${aiProgress.pct}%`,
                          height: '100%',
                          borderRadius: 999,
                          background: 'linear-gradient(90deg, #a855f7, #22d3ee)',
                          transition: 'width 0.2s ease',
                        }}
                      />
                    </div>
                  </div>
                )}

                {aiError && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: 8,
                      borderRadius: 8,
                      background: 'rgba(244,63,94,0.14)',
                      color: '#fda4af',
                      fontSize: 11.5,
                    }}
                  >
                    {aiError}
                  </div>
                )}

                {aiDetectedInfo && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: 8,
                      borderRadius: 8,
                      background: 'rgba(16,185,129,0.14)',
                      color: '#34d399',
                      fontSize: 11.5,
                    }}
                  >
                    {aiDetectedInfo}
                  </div>
                )}
              </div>

              <div className="card">
                <div className="section-label">Paramètres du Traitement IA</div>

                <div className="field-row">
                  <span className="field-label">Tâche</span>
                  <select
                    className="select"
                    style={{ width: 165 }}
                    value={aiConfig.mode}
                    onChange={(e) =>
                      setAiConfig((c) => ({
                        ...c,
                        mode: e.target.value as AiProcessConfig['mode'],
                      }))
                    }
                  >
                    <option value="full">Séparation + Synchro</option>
                    <option value="separate-only">Séparation Voix/Instru</option>
                    <option value="sync-only">Synchro Paroles seule</option>
                  </select>
                </div>

                <div className="field-row">
                  <span className="field-label">Séparation</span>
                  <select
                    className="select"
                    style={{ width: 165 }}
                    value={aiConfig.sepEngine}
                    onChange={(e) =>
                      setAiConfig((c) => ({
                        ...c,
                        sepEngine: e.target.value as AiProcessConfig['sepEngine'],
                      }))
                    }
                  >
                    <option value="browser-dsp">Réduction Vocale Rapide (Navigateur)</option>
                    {aiStatus.localPythonAvailable && (
                      <option value="demucs">Hybrid Demucs (Local Studio)</option>
                    )}
                    {aiStatus.localPythonAvailable && (
                      <option value="dsp-fast">Filtre Python (&lt; 2s)</option>
                    )}
                  </select>
                </div>

                <div className="field-row">
                  <span className="field-label">Modèle Paroles</span>
                  <select
                    className="select"
                    style={{ width: 165 }}
                    value={aiConfig.whisperModel}
                    onChange={(e) =>
                      setAiConfig((c) => ({
                        ...c,
                        whisperModel: e.target.value as AiProcessConfig['whisperModel'],
                      }))
                    }
                  >
                    <option value="tiny">Tiny (Ultra-rapide)</option>
                    <option value="base">Base (Rapide)</option>
                    <option value="small">Small (Recommandé)</option>
                    <option value="medium">Medium (Précis)</option>
                    <option value="large-v3">Large-v3 (Max)</option>
                  </select>
                </div>

                <div className="field-row">
                  <span className="field-label">Langue</span>
                  <select
                    className="select"
                    style={{ width: 165 }}
                    value={aiConfig.language}
                    onChange={(e) =>
                      setAiConfig((c) => ({
                        ...c,
                        language: e.target.value as AiProcessConfig['language'],
                      }))
                    }
                  >
                    <option value="auto">Auto-détection</option>
                    <option value="fr">Français</option>
                    <option value="en">Anglais</option>
                    <option value="es">Espagnol</option>
                    <option value="ja">Japonais</option>
                    <option value="ko">Coréen</option>
                  </select>
                </div>

                <div style={{ marginTop: 8 }}>
                  <div className="field-label" style={{ marginBottom: 4 }}>
                    Paroles officielles (optionnel)
                    <span className="field-hint">
                      Si vide, l’IA transcrit les paroles automatiquement.
                    </span>
                  </div>
                  <textarea
                    className="textarea"
                    rows={4}
                    placeholder={'Collez le texte exact ici (tags [C1], [C2], [Duo] acceptés)...'}
                    value={aiConfig.referenceLyrics}
                    onChange={(e) =>
                      setAiConfig((c) => ({ ...c, referenceLyrics: e.target.value }))
                    }
                  />
                </div>

                <button
                  type="button"
                  className="btn btn-cyan"
                  style={{ width: '100%', marginTop: 10 }}
                  disabled={(!aiAvailable && aiConfig.mode !== 'separate-only') || aiProgress !== null}
                  onClick={async () => {
                    const bId =
                      draft.mediaType === 'video' ? draft.videoBlobId : draft.audioBlobId;
                    if (!bId) {
                      setAiError('Importez d’abord un fichier audio ou vidéo.');
                      return;
                    }
                    const blob = await getBlob(bId);
                    if (!blob) {
                      setAiError('Média source introuvable.');
                      return;
                    }
                    await runAiPipeline(blob, draft.mediaFileName || 'audio.mp3');
                  }}
                >
                  <Sparkles size={14} /> Traiter le média actuel par IA
                </button>
              </div>
            </>
          )}

          {leftTab === 'maintenance' && (
            <>
              <div className="card">
                <div className="section-label">Diagnostic Qualité &amp; Timing</div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 10,
                  }}
                >
                  <span style={{ fontSize: 24, fontWeight: 800, color: diagnostic.score >= 85 ? '#34d399' : '#fbbf24' }}>
                    {diagnostic.score}%
                  </span>
                  <button
                    type="button"
                    className="btn btn-cyan btn-sm"
                    onClick={() => setDraft((prev) => autoFixOverlaps(prev))}
                  >
                    <SlidersHorizontal size={13} /> Auto-réparer timing
                  </button>
                </div>

                {diagnostic.issues.length === 0 ? (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', color: '#34d399', fontSize: 12 }}>
                    <CheckCircle2 size={15} /> Aucun défaut détecté, prêt pour la salle !
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {diagnostic.issues.map((iss, idx) => (
                      <div
                        key={idx}
                        style={{
                          display: 'flex',
                          gap: 6,
                          fontSize: 11.5,
                          color: iss.severity === 'error' ? '#fda4af' : '#fde68a',
                          background: 'rgba(7,11,20,0.6)',
                          padding: '6px 8px',
                          borderRadius: 7,
                        }}
                      >
                        <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
                        <span>{iss.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="card">
                <div className="section-label">Recalage Global (Offset)</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                  {[-500, -100, 100, 500].map((ms) => (
                    <button
                      key={ms}
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setDraft((prev) => shiftProjectTiming(prev, ms))}
                    >
                      {ms > 0 ? `+${ms}` : ms}ms
                    </button>
                  ))}
                </div>
              </div>

              <div className="card">
                <div className="section-label">Sauvegarder une Version (Snapshot)</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="input"
                    placeholder="Ex : Timing refrain corrigé"
                    value={revisionLabel}
                    onChange={(e) => setRevisionLabel(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      const label = revisionLabel.trim() || `Version ${draft.revisions.length + 1}`;
                      setDraft((prev) => ({
                        ...prev,
                        revisions: [
                          {
                            id: uid('rev'),
                            createdAt: new Date().toISOString(),
                            label,
                            linesSnapshot: prev.lines,
                            styleSnapshot: prev.style,
                          },
                          ...prev.revisions,
                        ],
                      }));
                      setRevisionLabel('');
                    }}
                  >
                    Créer
                  </button>
                </div>
              </div>

              <div className="card">
                <div className="section-label">Notes de Retouche ({draft.notes.length})</div>
                <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                  <input
                    className="input"
                    placeholder={`Note à ${currentTime.toFixed(1)}s...`}
                    value={newNoteText}
                    onChange={(e) => setNewNoteText(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      if (!newNoteText.trim()) return;
                      setDraft((prev) => ({
                        ...prev,
                        notes: [
                          {
                            id: uid('note'),
                            createdAt: new Date().toISOString(),
                            timestampSec: Number(currentTime.toFixed(1)),
                            message: newNoteText.trim(),
                            resolved: false,
                          },
                          ...prev.notes,
                        ],
                      }));
                      setNewNoteText('');
                    }}
                  >
                    Ajouter
                  </button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {draft.notes.map((n) => (
                    <div
                      key={n.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 11.5,
                        background: 'rgba(7,11,20,0.65)',
                        padding: '6px 8px',
                        borderRadius: 7,
                        opacity: n.resolved ? 0.5 : 1,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={n.resolved}
                        onChange={(e) =>
                          setDraft((prev) => ({
                            ...prev,
                            notes: prev.notes.map((item) =>
                              item.id === n.id
                                ? { ...item, resolved: e.target.checked }
                                : item,
                            ),
                          }))
                        }
                      />
                      <span
                        style={{ flex: 1, cursor: n.timestampSec !== undefined ? 'pointer' : 'default' }}
                        onClick={() => {
                          if (n.timestampSec !== undefined) handleSeek(n.timestampSec);
                        }}
                      >
                        {n.timestampSec !== undefined && (
                          <strong style={{ color: '#38bdf8' }}>[{n.timestampSec}s] </strong>
                        )}
                        {n.message}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* CENTER: Header, 60fps Canvas Monitor, Tap-to-Sync, Timeline */}
      <div className="studio-center">
        {/* Project Header */}
        <div className="project-header-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 340px', minWidth: 0 }}>
            <input
              className="input"
              style={{ flex: '1.4 1 160px', minWidth: 140, fontWeight: 700 }}
              value={draft.title}
              onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
              placeholder="Titre du karaoké"
            />
            <input
              className="input"
              style={{ flex: '1 1 110px', minWidth: 95 }}
              value={draft.artist}
              onChange={(e) => setDraft((prev) => ({ ...prev, artist: e.target.value }))}
              placeholder="Artiste"
            />
            <select
              className="select"
              style={{ width: 142, flexShrink: 0 }}
              value={draft.status}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, status: e.target.value as ProjectStatus }))
              }
            >
              <option value="draft">📝 Brouillon</option>
              <option value="needs-fix">⚠️ À améliorer</option>
              <option value="ready">⭐ Prêt Soirée</option>
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={handleSave}>
              <Save size={13} /> {saveFeedback || 'Enregistrer'}
            </button>
            {studioHost.embedded && studioHost.canPublish && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ background: '#d9513c', borderColor: '#d9513c', color: '#ffffff' }}
                onClick={handlePublishToCatalog}
                disabled={publishing || exportState !== null}
              >
                <Upload size={13} /> {publishing ? 'Publication…' : 'Publier dans KarakAnnou'}
              </button>
            )}
            <button
              type="button"
              className="btn btn-gold btn-sm"
              onClick={handleExportMp4}
              disabled={exportState !== null}
            >
              <Download size={13} /> Exporter MP4 60fps
            </button>
          </div>
        </div>

        {/* Publish feedback banner */}
        {publishNotice && (
          <div
            style={{
              margin: '8px 14px 0',
              padding: '9px 14px',
              borderRadius: 10,
              background: publishNotice.ok
                ? 'rgba(16, 185, 129, 0.16)'
                : 'rgba(239, 68, 68, 0.16)',
              border: publishNotice.ok
                ? '1px solid rgba(16, 185, 129, 0.45)'
                : '1px solid rgba(239, 68, 68, 0.45)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              fontSize: 12.5,
            }}
          >
            <span>{publishNotice.message}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {publishNotice.song && (
                <a
                  href={publishNotice.song.url}
                  className="btn btn-primary btn-sm"
                  style={{ textDecoration: 'none' }}
                >
                  Chanter dans KarakAnnou &rarr;
                </a>
              )}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setPublishNotice(null)}
              >
                Fermer
              </button>
            </div>
          </div>
        )}

        {/* Export progress banner */}
        {exportState && (
          <div
            style={{
              margin: '8px 14px 0',
              padding: '8px 12px',
              borderRadius: 10,
              background: 'rgba(16, 185, 129, 0.14)',
              border: '1px solid rgba(16, 185, 129, 0.4)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              fontSize: 12.5,
            }}
          >
            <span>{exportState.message}</span>
            <div style={{ width: 180, height: 8, background: '#0f172a', borderRadius: 999 }}>
              <div
                style={{
                  width: `${exportState.progressPct}%`,
                  height: '100%',
                  borderRadius: 999,
                  background: 'linear-gradient(90deg, #10b981, #22d3ee)',
                  transition: 'width 0.2s ease',
                }}
              />
            </div>
          </div>
        )}

        {/* Canvas Monitor & Transport */}
        <div className="monitor-stage">
          <div className="canvas-stage-wrap">
            <div ref={canvasBoxRef} className="canvas-frame">
              <span className="canvas-live-badge">
                {draft.mediaType === 'video' && mediaUrl
                  ? videoDecodeError
                    ? '⚠️ Codec vidéo non décodé (convertir en MP4 H.264)'
                    : '🎬 Aperçu Vidéo + Sous-titres en direct'
                  : '🎤 Aperçu Karaoké + Sous-titres en direct'}
              </span>
              {draft.mediaType === 'video' && mediaUrl && (
                <video
                  ref={videoRef}
                  src={mediaUrl}
                  muted={Boolean(instrumentalUrl)}
                  playsInline
                  preload="auto"
                  onLoadedData={() => {
                    setVideoDecodeError(false);
                    if (videoRef.current && videoRef.current.currentTime === 0) {
                      try {
                        videoRef.current.currentTime = 0.05;
                      } catch {
                        // ignore initial seek error
                      }
                    }
                  }}
                  onError={() => setVideoDecodeError(true)}
                  onEnded={() => setIsPlaying(false)}
                  style={{
                    filter: draft.style.bgBlurPx > 0 ? `blur(${draft.style.bgBlurPx}px)` : undefined,
                    transform: draft.style.bgBlurPx > 0 ? 'scale(1.04)' : undefined,
                  }}
                />
              )}
              <canvas ref={canvasRef} width={1280} height={720} />
            </div>
          </div>

          <div className="transport-bar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm btn-icon"
                onClick={() => handleSeek(0)}
                title="Revenir au début"
              >
                <RotateCcw size={14} />
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ minWidth: 94 }}
                onClick={() => void handleTogglePlay()}
              >
                {isPlaying ? <Pause size={14} /> : <Play size={14} />}
                {isPlaying ? 'Pause' : 'Lire'}
              </button>
              <span
                style={{
                  fontVariantNumeric: 'tabular-nums',
                  fontSize: 12.5,
                  fontWeight: 700,
                  marginLeft: 6,
                  color: '#e2e8f0',
                }}
              >
                {formatTime(currentTime)} / {formatTime(draft.durationSec)}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, maxWidth: 260 }}>
              <input
                type="range"
                style={{ width: '100%' }}
                min={0}
                max={draft.durationSec}
                step={0.05}
                value={currentTime}
                onChange={(e) => handleSeek(Number(e.target.value))}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {vocalsUrl && (
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11,
                    color: '#38bdf8',
                    marginRight: 4,
                  }}
                  title="Régler le volume de la voix isolée par IA"
                >
                  <Volume2 size={13} />
                  Voix {Math.round((draft.vocalGuideVolume ?? 0) * 100)}%
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    style={{ width: 62 }}
                    value={draft.vocalGuideVolume ?? 0}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        vocalGuideVolume: Number(e.target.value),
                      }))
                    }
                  />
                </label>
              )}
              <span style={{ fontSize: 11, color: '#94a3b8', marginRight: 2 }}>Vitesse :</span>
              {([0.5, 0.75, 1] as const).map((rate) => (
                <button
                  key={rate}
                  type="button"
                  className={`btn btn-sm ${playbackRate === rate ? 'btn-cyan' : ''}`}
                  style={{ padding: '4px 7px', fontSize: 11 }}
                  onClick={() => setPlaybackRate(rate)}
                >
                  {rate}x
                </button>
              ))}
              <button
                type="button"
                className="btn btn-sm btn-icon"
                onClick={() => canvasBoxRef.current?.requestFullscreen?.()}
                title="Plein écran moniteur"
              >
                <Maximize2 size={13} />
              </button>
            </div>
          </div>
        </div>

        {/* Fun Tap-to-Sync Banner */}
        <div className="tap-sync-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className={`btn btn-sm ${tapMode ? 'btn-gold' : 'btn-primary'}`}
              onClick={() => setTapMode((v) => !v)}
            >
              <Target size={14} />
              {tapMode ? 'Tap-to-Sync ACTIF (Arrêter)' : 'Activer Tap-to-Sync (Espace)'}
            </button>

            {tapMode && activeTapWord ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                <span style={{ color: '#94a3b8' }}>Mot à caler :</span>
                <span
                  style={{
                    padding: '3px 10px',
                    borderRadius: 8,
                    background: isTapHeld ? '#facc15' : 'rgba(168, 85, 247, 0.35)',
                    color: isTapHeld ? '#090d16' : '#ffffff',
                    fontWeight: 800,
                    fontSize: 14,
                  }}
                >
                  {activeTapWord.text}
                </span>
                <span style={{ fontSize: 11, color: '#94a3b8' }}>
                  (Maintenez <strong>Espace</strong> ou le bouton pendant le chant)
                </span>
              </div>
            ) : (
              <span style={{ fontSize: 12, color: '#cbd5e1' }}>
                Astuce : activez <strong>Tap-to-Sync</strong> et tapez la barre Espace en rythme
                pour caler les mots à la volée.
              </span>
            )}
          </div>

          {tapMode && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  if (tapCursor.wordIdx > 0) {
                    setTapCursor({ ...tapCursor, wordIdx: tapCursor.wordIdx - 1 });
                  } else if (tapCursor.lineIdx > 0) {
                    const prevLine = draft.lines[tapCursor.lineIdx - 1];
                    setTapCursor({
                      lineIdx: tapCursor.lineIdx - 1,
                      wordIdx: Math.max(0, prevLine.words.length - 1),
                    });
                  }
                }}
                title="Revenir au mot précédent"
              >
                <ArrowUp size={12} /> Mot préc.
              </button>
              <button
                type="button"
                className={`btn btn-sm ${isTapHeld ? 'btn-gold' : 'btn-cyan'}`}
                onMouseDown={beginTap}
                onMouseUp={endTap}
                onTouchStart={beginTap}
                onTouchEnd={endTap}
              >
                <ArrowDown size={12} /> Taper / Maintenir
              </button>
            </div>
          )}
        </div>

        {/* Interactive Waveform Timeline */}
        <TimelineWaveform
          durationSec={draft.durationSec}
          currentTime={currentTime}
          peaks={waveformPeaks}
          lines={draft.lines}
          selectedLineId={selectedLineId}
          onSeek={handleSeek}
          onSelectLine={setSelectedLineId}
          onUpdateLines={(nextLines) =>
            setDraft((prev) => ({
              ...prev,
              lines: recomputeLineBounds(nextLines),
            }))
          }
        />
      </div>

      {/* RIGHT INSPECTOR: Simple vs Précis */}
      <StyleInspector
        style={draft.style}
        onChange={(nextStyle) => setDraft((prev) => ({ ...prev, style: nextStyle }))}
      />
    </div>
  );
};
