import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ListMusic,
  Maximize2,
  Pause,
  Play,
  Plus,
  Shuffle,
  SkipForward,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { renderKaraokeFrame } from '../engine/canvasRenderer';
import { diagnoseProject, getBlob } from '../storage/db';
import type { KaraokePlaylist, KaraokeProject } from '../types/karaoke';
import { uid } from '../utils/demoGenerator';

interface PlaylistManagerProps {
  playlists: KaraokePlaylist[];
  projects: KaraokeProject[];
  onSavePlaylist: (pl: KaraokePlaylist) => Promise<void>;
  onDeletePlaylist: (id: string) => Promise<void>;
  onFlagMaintenanceNote: (
    projectId: string,
    timestampSec: number,
    message: string,
  ) => Promise<void>;
}

const PLAYLIST_COLORS = ['#ec4899', '#a855f7', '#06b6d4', '#f59e0b', '#10b981'];

export const PlaylistManager: React.FC<PlaylistManagerProps> = ({
  playlists,
  projects,
  onSavePlaylist,
  onDeletePlaylist,
  onFlagMaintenanceNote,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(playlists[0]?.id ?? null);
  const [newName, setNewName] = useState('');
  const [searchCatalog, setSearchCatalog] = useState('');

  // Live Player State
  const [livePlaylist, setLivePlaylist] = useState<KaraokePlaylist | null>(null);
  const [liveIndex, setLiveIndex] = useState(0);
  const [liveIsPlaying, setLiveIsPlaying] = useState(false);
  const [liveTime, setLiveTime] = useState(0);
  const [intermissionRemaining, setIntermissionRemaining] = useState<number | null>(null);
  const [liveMediaUrl, setLiveMediaUrl] = useState<string | null>(null);
  const [liveInstUrl, setLiveInstUrl] = useState<string | null>(null);
  const [liveVocalsUrl, setLiveVocalsUrl] = useState<string | null>(null);
  const [liveVocalVol, setLiveVocalVol] = useState(0);
  const [flagText, setFlagText] = useState('');
  const [showFlagInput, setShowFlagInput] = useState(false);
  const [flagFeedback, setFlagFeedback] = useState<string | null>(null);

  const liveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const liveContainerRef = useRef<HTMLDivElement | null>(null);
  const liveAudioRef = useRef<HTMLAudioElement | null>(null);
  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const liveInstRef = useRef<HTMLAudioElement | null>(null);
  const liveVocalsRef = useRef<HTMLAudioElement | null>(null);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const liveTimeRef = useRef(0);

  useEffect(() => {
    if (!selectedId && playlists.length > 0) {
      setSelectedId(playlists[0].id);
    }
  }, [playlists, selectedId]);

  const activePlaylist = playlists.find((p) => p.id === selectedId) ?? playlists[0] ?? null;

  const projectMap = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  );

  const playlistItems = useMemo(() => {
    if (!activePlaylist) return [];
    return activePlaylist.projectIds
      .map((id) => projectMap.get(id))
      .filter((p): p is KaraokeProject => Boolean(p));
  }, [activePlaylist, projectMap]);

  const totalDuration = useMemo(
    () => playlistItems.reduce((acc, p) => acc + p.durationSec, 0),
    [playlistItems],
  );

  const filteredCatalog = useMemo(() => {
    const q = searchCatalog.trim().toLowerCase();
    return projects.filter(
      (p) =>
        !q ||
        p.title.toLowerCase().includes(q) ||
        p.artist.toLowerCase().includes(q),
    );
  }, [projects, searchCatalog]);

  const createPlaylist = async () => {
    const name = newName.trim() || `Playlist Soirée ${playlists.length + 1}`;
    const pl: KaraokePlaylist = {
      id: uid('pl'),
      name,
      description: 'Créée dans KarakAnnou Studio',
      color: PLAYLIST_COLORS[playlists.length % PLAYLIST_COLORS.length],
      createdAt: new Date().toISOString(),
      projectIds: [],
      intermissionSec: 5,
    };
    await onSavePlaylist(pl);
    setSelectedId(pl.id);
    setNewName('');
  };

  const generateSmartReadyPlaylist = async () => {
    const readyIds = projects
      .filter((p) => p.status === 'ready' || diagnoseProject(p).score >= 85)
      .map((p) => p.id);
    const ids = readyIds.length > 0 ? readyIds : projects.map((p) => p.id);
    const pl: KaraokePlaylist = {
      id: uid('pl'),
      name: `Sélection Auto Prêts (${ids.length})`,
      description: 'Générée automatiquement avec les karaokés validés.',
      color: '#10b981',
      createdAt: new Date().toISOString(),
      projectIds: ids,
      intermissionSec: 5,
    };
    await onSavePlaylist(pl);
    setSelectedId(pl.id);
  };

  // Current project inside Live Player
  const currentLiveProject: KaraokeProject | null = useMemo(() => {
    if (!livePlaylist) return null;
    const id = livePlaylist.projectIds[liveIndex];
    return id ? projectMap.get(id) ?? null : null;
  }, [liveIndex, livePlaylist, projectMap]);

  // Load media & AI stems for Live Player
  useEffect(() => {
    let active = true;
    const urls: string[] = [];

    const load = async () => {
      if (!currentLiveProject) {
        setLiveMediaUrl(null);
        setLiveInstUrl(null);
        setLiveVocalsUrl(null);
        return;
      }
      setLiveVocalVol(currentLiveProject.vocalGuideVolume ?? 0);

      const blobId =
        currentLiveProject.mediaType === 'video'
          ? currentLiveProject.videoBlobId
          : currentLiveProject.audioBlobId;
      if (blobId) {
        const blob = await getBlob(blobId);
        if (active && blob) {
          const u = URL.createObjectURL(blob);
          urls.push(u);
          setLiveMediaUrl(u);
        }
      } else {
        setLiveMediaUrl(null);
      }

      if (currentLiveProject.instrumentalBlobId) {
        const ib = await getBlob(currentLiveProject.instrumentalBlobId);
        if (active && ib) {
          const iu = URL.createObjectURL(ib);
          urls.push(iu);
          setLiveInstUrl(iu);
        }
      } else {
        setLiveInstUrl(null);
      }

      if (currentLiveProject.vocalsBlobId) {
        const vb = await getBlob(currentLiveProject.vocalsBlobId);
        if (active && vb) {
          const vu = URL.createObjectURL(vb);
          urls.push(vu);
          setLiveVocalsUrl(vu);
        }
      } else {
        setLiveVocalsUrl(null);
      }

      if (active) {
        liveTimeRef.current = 0;
        setLiveTime(0);
      }
    };

    void load();
    return () => {
      active = false;
      for (const u of urls) URL.revokeObjectURL(u);
    };
  }, [currentLiveProject]);

  // Sync live vocal guide volume
  useEffect(() => {
    if (liveVocalsRef.current) {
      liveVocalsRef.current.volume = liveVocalVol;
    }
  }, [liveVocalVol, liveVocalsUrl]);

  // Intermission countdown timer
  useEffect(() => {
    if (intermissionRemaining === null) return;
    if (intermissionRemaining <= 0) {
      setIntermissionRemaining(null);
      setLiveIsPlaying(true);
      const els = [
        liveInstRef.current,
        liveVocalsRef.current,
        currentLiveProject?.mediaType === 'video'
          ? liveVideoRef.current
          : liveInstUrl
            ? null
            : liveAudioRef.current,
      ].filter((e): e is HTMLAudioElement | HTMLVideoElement => Boolean(e));
      for (const el of els) {
        el.currentTime = 0;
        void el.play().catch(() => {});
      }
      return;
    }
    const timer = setTimeout(() => {
      setIntermissionRemaining((r) => (r !== null ? r - 1 : null));
    }, 1000);
    return () => clearTimeout(timer);
  }, [currentLiveProject?.mediaType, intermissionRemaining, liveInstUrl]);

  // Live Player 60fps Canvas Loop
  useEffect(() => {
    if (!livePlaylist || !currentLiveProject) return;
    let rafId = 0;
    let lastWall = performance.now();

    const advanceToNextTrack = () => {
      if (liveIndex + 1 < livePlaylist.projectIds.length) {
        setLiveIsPlaying(false);
        setLiveIndex((i) => i + 1);
        liveTimeRef.current = 0;
        setLiveTime(0);
        setIntermissionRemaining(livePlaylist.intermissionSec);
      } else {
        setLiveIsPlaying(false);
      }
    };

    const tick = (now: number) => {
      const dt = (now - lastWall) / 1000;
      lastWall = now;

      const mediaEl =
        liveInstUrl && liveInstRef.current
          ? liveInstRef.current
          : currentLiveProject.mediaType === 'video'
            ? liveVideoRef.current
            : liveAudioRef.current;

      let t = liveTimeRef.current;
      if (liveIsPlaying && intermissionRemaining === null) {
        if (mediaEl && (liveMediaUrl || liveInstUrl)) {
          if (mediaEl.paused && t < 0.05) {
            void mediaEl.play().catch(() => {});
            if (liveInstUrl && liveVideoRef.current?.paused) {
              void liveVideoRef.current.play().catch(() => {});
            }
            if (liveVocalsRef.current?.paused) {
              void liveVocalsRef.current.play().catch(() => {});
            }
          }
          t = mediaEl.currentTime;
          if (mediaEl.ended || t >= currentLiveProject.durationSec) {
            advanceToNextTrack();
          }
        } else {
          t += dt;
          if (t >= currentLiveProject.durationSec) {
            advanceToNextTrack();
          }
        }
        liveTimeRef.current = t;
        setLiveTime(t);
      }

      const canvas = liveCanvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          renderKaraokeFrame({
            ctx,
            width: 1280,
            height: 720,
            currentTime: t,
            project: currentLiveProject,
            videoEl: liveVideoRef.current,
            imageCache: imageCacheRef.current,
          });
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    currentLiveProject,
    intermissionRemaining,
    liveIndex,
    liveIsPlaying,
    liveMediaUrl,
    livePlaylist,
  ]);

  const startLivePlaylist = (pl: KaraokePlaylist, startIdx = 0) => {
    if (pl.projectIds.length === 0) return;
    setLivePlaylist(pl);
    setLiveIndex(startIdx);
    liveTimeRef.current = 0;
    setLiveTime(0);
    setIntermissionRemaining(null);
    setLiveIsPlaying(true);
  };

  const formatMmSs = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div className="page-container">
      <div className="playlist-split">
        {/* Left: Playlists List */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>
              <ListMusic size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />
              Playlists Soirée
            </h2>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="input"
              placeholder="Nom nouvelle playlist..."
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <button type="button" className="btn btn-primary btn-sm" onClick={createPlaylist}>
              <Plus size={14} /> Créer
            </button>
          </div>

          <button
            type="button"
            className="btn btn-cyan btn-sm"
            onClick={generateSmartReadyPlaylist}
          >
            <Sparkles size={13} /> Générer Playlist « Titres Prêts »
          </button>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto' }}>
            {playlists.map((pl) => {
              const isSelected = activePlaylist?.id === pl.id;
              return (
                <div
                  key={pl.id}
                  onClick={() => setSelectedId(pl.id)}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: isSelected ? 'rgba(168, 85, 247, 0.16)' : 'rgba(7, 11, 20, 0.7)',
                    border: `1px solid ${isSelected ? '#a855f7' : 'rgba(148,163,184,0.16)'}`,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                    <span
                      style={{
                        width: 10,
                        height: 28,
                        borderRadius: 4,
                        background: pl.color,
                      }}
                    />
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 700 }}>{pl.name}</div>
                      <div style={{ fontSize: 11, color: '#94a3b8' }}>
                        {pl.projectIds.length} titre(s) • Pause {pl.intermissionSec}s
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm btn-icon"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void onDeletePlaylist(pl.id);
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Active Playlist Builder & Catalog Picker */}
        {activePlaylist ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
            {/* Playlist Header Bar */}
            <div
              className="card"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 12,
              }}
            >
              <div>
                <input
                  className="input"
                  style={{ fontSize: 17, fontWeight: 800, maxWidth: 320, marginBottom: 4 }}
                  value={activePlaylist.name}
                  onChange={(e) =>
                    void onSavePlaylist({ ...activePlaylist, name: e.target.value })
                  }
                />
                <div style={{ fontSize: 12, color: '#94a3b8' }}>
                  {playlistItems.length} karaoké(s) • Durée totale :{' '}
                  <strong>{formatMmSs(totalDuration)}</strong>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <label style={{ fontSize: 12, color: '#cbd5e1', display: 'flex', alignItems: 'center', gap: 6 }}>
                  Annonce entre titres :
                  <select
                    className="select"
                    style={{ width: 82 }}
                    value={activePlaylist.intermissionSec}
                    onChange={(e) =>
                      void onSavePlaylist({
                        ...activePlaylist,
                        intermissionSec: Number(e.target.value),
                      })
                    }
                  >
                    {[0, 3, 5, 8, 12].map((s) => (
                      <option key={s} value={s}>
                        {s}s
                      </option>
                    ))}
                  </select>
                </label>

                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={activePlaylist.projectIds.length < 2}
                  onClick={() => {
                    const shuffled = [...activePlaylist.projectIds].sort(
                      () => Math.random() - 0.5,
                    );
                    void onSavePlaylist({ ...activePlaylist, projectIds: shuffled });
                  }}
                >
                  <Shuffle size={13} /> Mélanger
                </button>

                <button
                  type="button"
                  className="btn btn-gold"
                  disabled={playlistItems.length === 0}
                  onClick={() => startLivePlaylist(activePlaylist, 0)}
                >
                  <Play size={15} /> Lancer le Live Soirée
                </button>
              </div>
            </div>

            {/* Queue + Catalog Picker */}
            <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: 14, flex: 1 }}>
              {/* Playlist Queue */}
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="section-label">Ordre de Passage ({playlistItems.length})</div>
                {playlistItems.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: '#64748b', padding: 14 }}>
                    Ajoutez des karaokés depuis votre bibliothèque à droite pour composer la
                    soirée.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {playlistItems.map((item, idx) => (
                      <div
                        key={`${item.id}-${idx}`}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '8px 10px',
                          borderRadius: 9,
                          background: 'rgba(7,11,20,0.72)',
                          border: '1px solid rgba(148,163,184,0.14)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span
                            style={{
                              width: 24,
                              height: 24,
                              borderRadius: 6,
                              display: 'grid',
                              placeItems: 'center',
                              background: 'rgba(168,85,247,0.2)',
                              fontWeight: 800,
                              fontSize: 12,
                            }}
                          >
                            {idx + 1}
                          </span>
                          <div>
                            <div style={{ fontSize: 13, fontWeight: 700 }}>{item.title}</div>
                            <div style={{ fontSize: 11, color: '#94a3b8' }}>
                              {item.artist} • {formatMmSs(item.durationSec)}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-icon"
                            disabled={idx === 0}
                            onClick={() => {
                              const next = [...activePlaylist.projectIds];
                              [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                              void onSavePlaylist({ ...activePlaylist, projectIds: next });
                            }}
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-icon"
                            disabled={idx === playlistItems.length - 1}
                            onClick={() => {
                              const next = [...activePlaylist.projectIds];
                              [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                              void onSavePlaylist({ ...activePlaylist, projectIds: next });
                            }}
                          >
                            <ArrowDown size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-cyan btn-sm btn-icon"
                            title="Démarrer à partir de ce titre"
                            onClick={() => startLivePlaylist(activePlaylist, idx)}
                          >
                            <Play size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm btn-icon"
                            onClick={() => {
                              const next = activePlaylist.projectIds.filter((_, i) => i !== idx);
                              void onSavePlaylist({ ...activePlaylist, projectIds: next });
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Catalog to Pick From */}
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="section-label">Ajouter depuis mes Karaokés</div>
                <input
                  className="input"
                  placeholder="Filtrer par titre ou artiste..."
                  value={searchCatalog}
                  onChange={(e) => setSearchCatalog(e.target.value)}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {filteredCatalog.map((proj) => {
                    const diag = diagnoseProject(proj);
                    return (
                      <div
                        key={proj.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '7px 10px',
                          borderRadius: 8,
                          background: 'rgba(7,11,20,0.65)',
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 12.5,
                              fontWeight: 700,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {proj.title}
                          </div>
                          <div style={{ fontSize: 11, color: '#94a3b8' }}>
                            {proj.artist} • Santé {diag.score}%
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() =>
                            void onSavePlaylist({
                              ...activePlaylist,
                              projectIds: [...activePlaylist.projectIds, proj.id],
                            })
                          }
                        >
                          <Plus size={12} /> Ajouter
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="card">Créez votre première playlist à gauche pour démarrer.</div>
        )}
      </div>

      {/* LIVE PLAYLIST OVERLAY PLAYER */}
      {livePlaylist && currentLiveProject && (
        <div ref={liveContainerRef} className="live-player-overlay">
          {currentLiveProject.mediaType === 'video' && liveMediaUrl && (
            <video
              ref={liveVideoRef}
              src={liveMediaUrl}
              muted={Boolean(liveInstUrl)}
              playsInline
              style={{ display: 'none' }}
            />
          )}
          {currentLiveProject.mediaType !== 'video' && liveMediaUrl && !liveInstUrl && (
            <audio ref={liveAudioRef} src={liveMediaUrl} style={{ display: 'none' }} />
          )}
          {liveInstUrl && (
            <audio ref={liveInstRef} src={liveInstUrl} style={{ display: 'none' }} />
          )}
          {liveVocalsUrl && (
            <audio ref={liveVocalsRef} src={liveVocalsUrl} style={{ display: 'none' }} />
          )}

          {/* Top Live Bar */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '10px 18px',
              background: 'rgba(13, 19, 34, 0.92)',
              borderBottom: '1px solid rgba(148,163,184,0.18)',
            }}
          >
            <div>
              <strong style={{ fontSize: 15 }}>{livePlaylist.name}</strong>
              <span style={{ fontSize: 12.5, color: '#94a3b8', marginLeft: 10 }}>
                Piste {liveIndex + 1}/{livePlaylist.projectIds.length} :{' '}
                <strong style={{ color: '#facc15' }}>{currentLiveProject.title}</strong> —{' '}
                {currentLiveProject.artist}
              </span>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowFlagInput((v) => !v)}
                title="Noter un défaut à corriger après la soirée"
              >
                <Wrench size={13} /> Signaler une retouche ({liveTime.toFixed(1)}s)
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => liveContainerRef.current?.requestFullscreen?.()}
              >
                <Maximize2 size={13} /> Plein écran
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => {
                  setLiveIsPlaying(false);
                  liveAudioRef.current?.pause();
                  liveVideoRef.current?.pause();
                  liveInstRef.current?.pause();
                  liveVocalsRef.current?.pause();
                  setLivePlaylist(null);
                }}
              >
                <X size={14} /> Quitter Live
              </button>
            </div>
          </div>

          {showFlagInput && (
            <div
              style={{
                padding: '8px 18px',
                background: 'rgba(245, 158, 11, 0.14)',
                borderBottom: '1px solid rgba(245, 158, 11, 0.4)',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <input
                className="input"
                style={{ maxWidth: 460 }}
                placeholder={`Décrire le point à améliorer à ${liveTime.toFixed(1)}s (ex: parole trop rapide)...`}
                value={flagText}
                onChange={(e) => setFlagText(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-gold btn-sm"
                onClick={async () => {
                  await onFlagMaintenanceNote(
                    currentLiveProject.id,
                    Number(liveTime.toFixed(1)),
                    flagText.trim() || 'Vérifier le timing à cet instant',
                  );
                  setFlagText('');
                  setShowFlagInput(false);
                  setFlagFeedback('Ticket ajouté dans Maintenance !');
                  setTimeout(() => setFlagFeedback(null), 2500);
                }}
              >
                Enregistrer ticket
              </button>
            </div>
          )}

          {flagFeedback && (
            <div
              style={{
                position: 'absolute',
                top: 64,
                right: 24,
                zIndex: 80,
                padding: '8px 14px',
                borderRadius: 10,
                background: '#10b981',
                color: '#020617',
                fontWeight: 700,
                fontSize: 12.5,
              }}
            >
              {flagFeedback}
            </div>
          )}

          {/* Stage Canvas or Intermission Screen */}
          <div
            style={{
              flex: 1,
              position: 'relative',
              display: 'grid',
              placeItems: 'center',
              padding: 16,
              overflow: 'hidden',
            }}
          >
            <canvas
              ref={liveCanvasRef}
              width={1280}
              height={720}
              style={{
                maxWidth: '100%',
                maxHeight: '100%',
                aspectRatio: '16/9',
                borderRadius: 12,
                boxShadow: '0 24px 64px rgba(0,0,0,0.7)',
              }}
            />

            {intermissionRemaining !== null && (
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  background: 'rgba(2, 6, 23, 0.88)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 14,
                  textAlign: 'center',
                }}
              >
                <div style={{ fontSize: 13, letterSpacing: '0.12em', color: '#22d3ee', fontWeight: 700 }}>
                  PROCHAIN KARAOKÉ DANS {intermissionRemaining}S
                </div>
                <div style={{ fontSize: 38, fontWeight: 900, color: '#facc15' }}>
                  {currentLiveProject.title}
                </div>
                <div style={{ fontSize: 20, color: '#cbd5e1' }}>
                  {currentLiveProject.artist}
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setIntermissionRemaining(0)}
                >
                  <Play size={15} /> Lancer immédiatement
                </button>
              </div>
            )}
          </div>

          {/* Bottom Controls */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 14,
              padding: '10px 18px',
              background: 'rgba(13, 19, 34, 0.92)',
              borderTop: '1px solid rgba(148,163,184,0.18)',
            }}
          >
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                const els = [
                  liveInstRef.current,
                  liveVocalsRef.current,
                  currentLiveProject.mediaType === 'video'
                    ? liveVideoRef.current
                    : liveInstUrl
                      ? null
                      : liveAudioRef.current,
                ].filter((e): e is HTMLAudioElement | HTMLVideoElement => Boolean(e));

                if (liveIsPlaying) {
                  for (const el of els) el.pause();
                  setLiveIsPlaying(false);
                } else {
                  for (const el of els) void el.play().catch(() => {});
                  setLiveIsPlaying(true);
                }
              }}
            >
              {liveIsPlaying ? <Pause size={15} /> : <Play size={15} />}
              {liveIsPlaying ? 'Pause' : 'Reprendre'}
            </button>

            <span style={{ fontVariantNumeric: 'tabular-nums', fontSize: 13 }}>
              {formatMmSs(liveTime)} / {formatMmSs(currentLiveProject.durationSec)}
            </span>

            {liveVocalsUrl && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#cbd5e1' }}>
                Voix guide ({Math.round(liveVocalVol * 100)}%)
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={liveVocalVol}
                  onChange={(e) => setLiveVocalVol(Number(e.target.value))}
                  style={{ width: 90 }}
                />
              </label>
            )}

            <button
              type="button"
              className="btn btn-cyan"
              disabled={liveIndex + 1 >= livePlaylist.projectIds.length}
              onClick={() => {
                liveAudioRef.current?.pause();
                liveVideoRef.current?.pause();
                liveInstRef.current?.pause();
                liveVocalsRef.current?.pause();
                setLiveIndex((i) => i + 1);
                liveTimeRef.current = 0;
                setLiveTime(0);
                setIntermissionRemaining(null);
                setLiveIsPlaying(true);
              }}
            >
              <SkipForward size={15} /> Titre suivant
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
