import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Layers, Lock, Unlock, ZoomIn, ZoomOut } from 'lucide-react';
import type { KaraokeLine, KaraokeWord } from '../types/karaoke';

interface TimelineWaveformProps {
  durationSec: number;
  currentTime: number;
  peaks: number[];
  lines: KaraokeLine[];
  selectedLineId: string | null;
  onSeek: (timeSec: number) => void;
  onSelectLine: (lineId: string) => void;
  onUpdateLines: (nextLines: KaraokeLine[]) => void;
}

type TrackMode = '4-lanes' | 'per-line' | 'by-singer';

interface DragState {
  lineId: string;
  wordId?: string;
  mode: 'move' | 'move-line' | 'resize-left' | 'resize-right';
  startX: number;
  origStart: number;
  origEnd: number;
  origWords?: { id: string; startTime: number; endTime: number }[];
}

const LANE_HEIGHT = 36;
const LABEL_WIDTH = 76;

function getLineTrackColor(singer: KaraokeLine['singer']): string {
  switch (singer) {
    case 'singer1':
      return '#0ea5e9';
    case 'singer2':
      return '#ec4899';
    case 'both':
      return '#eab308';
    default:
      return '#8b5cf6';
  }
}

export const TimelineWaveform: React.FC<TimelineWaveformProps> = ({
  durationSec,
  currentTime,
  peaks,
  lines,
  selectedLineId,
  onSeek,
  onSelectLine,
  onUpdateLines,
}) => {
  const [pxPerSec, setPxPerSec] = useState(90);
  const [autoScroll, setAutoScroll] = useState(true);
  const [trackMode, setTrackMode] = useState<TrackMode>('4-lanes');
  const [expanded, setExpanded] = useState(false);
  const [drag, setDrag] = useState<DragState | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const safeDuration = Math.max(10, durationSec);
  const trackWidth = Math.max(760, Math.ceil(safeDuration * pxPerSec));

  // Build lane definitions & assign each line to a lane index
  const { lanes, lineLaneIndex } = useMemo(() => {
    if (trackMode === 'per-line') {
      const l = Math.max(4, lines.length);
      const laneDefs = Array.from({ length: l }, (_, idx) => {
        const target = lines[idx];
        return {
          key: target ? target.id : `empty-${idx}`,
          label: `Ligne ${idx + 1}`,
          color: target ? getLineTrackColor(target.singer) : '#64748b',
          seekTo: target?.startTime,
          lineId: target?.id,
        };
      });
      const map = new Map<string, number>();
      lines.forEach((line, idx) => map.set(line.id, idx));
      return { lanes: laneDefs, lineLaneIndex: map };
    }

    if (trackMode === 'by-singer') {
      const laneDefs = [
        { key: 'solo', label: 'Solo', color: '#8b5cf6', seekTo: undefined as number | undefined, lineId: undefined as string | undefined },
        { key: 'singer1', label: 'Chant. 1', color: '#0ea5e9', seekTo: undefined, lineId: undefined },
        { key: 'singer2', label: 'Chant. 2', color: '#ec4899', seekTo: undefined, lineId: undefined },
        { key: 'both', label: 'Duo / Tous', color: '#eab308', seekTo: undefined, lineId: undefined },
      ];
      const map = new Map<string, number>();
      lines.forEach((line) => {
        const idx =
          line.singer === 'singer1' ? 1 : line.singer === 'singer2' ? 2 : line.singer === 'both' ? 3 : 0;
        map.set(line.id, idx);
      });
      return { lanes: laneDefs, lineLaneIndex: map };
    }

    // Default: 4-lanes staggered tracks (zero collision across consecutive/overlapping phrases)
    const laneDefs = [0, 1, 2, 3].map((i) => ({
      key: `lane-${i}`,
      label: `Piste ${i + 1}`,
      color: ['#a855f7', '#38bdf8', '#f472b6', '#facc15'][i],
      seekTo: undefined as number | undefined,
      lineId: undefined as string | undefined,
    }));
    const map = new Map<string, number>();
    lines.forEach((line, idx) => map.set(line.id, idx % 4));
    return { lanes: laneDefs, lineLaneIndex: map };
  }, [lines, trackMode]);

  const tracksAreaHeight = Math.max(4 * LANE_HEIGHT, lanes.length * LANE_HEIGHT);

  // Auto-follow playhead horizontally
  useEffect(() => {
    if (!autoScroll || !scrollRef.current || drag) return;
    const container = scrollRef.current;
    const playheadX = LABEL_WIDTH + currentTime * pxPerSec;
    const viewLeft = container.scrollLeft;
    const viewRight = viewLeft + container.clientWidth;
    if (playheadX > viewRight - 90 || playheadX < viewLeft + LABEL_WIDTH + 40) {
      container.scrollLeft = Math.max(0, playheadX - container.clientWidth * 0.3);
    }
  }, [currentTime, pxPerSec, autoScroll, drag]);

  // Draw audio waveform canvas
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    canvas.width = trackWidth;
    canvas.height = 56;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, trackWidth, 56);
    ctx.fillStyle = 'rgba(7, 11, 20, 0.92)';
    ctx.fillRect(0, 0, trackWidth, 56);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    for (let s = 0; s <= safeDuration; s++) {
      const x = s * pxPerSec;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 56);
      ctx.stroke();
    }

    if (peaks.length === 0) {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.beginPath();
      ctx.moveTo(0, 28);
      ctx.lineTo(trackWidth, 28);
      ctx.stroke();
      return;
    }

    const barWidth = Math.max(2, trackWidth / peaks.length - 1);
    const grad = ctx.createLinearGradient(0, 0, 0, 56);
    grad.addColorStop(0, '#38bdf8');
    grad.addColorStop(0.5, '#a855f7');
    grad.addColorStop(1, '#38bdf8');
    ctx.fillStyle = grad;

    peaks.forEach((amp, i) => {
      const x = (i / peaks.length) * trackWidth;
      const h = Math.max(3, amp * 48);
      const y = (56 - h) / 2;
      ctx.fillRect(x, y, barWidth, h);
    });
  }, [peaks, trackWidth, pxPerSec, safeDuration]);

  // Global mouse drag handler for word or full-line timing adjustments
  useEffect(() => {
    if (!drag) return;

    const handleMove = (ev: MouseEvent) => {
      const deltaSec = (ev.clientX - drag.startX) / pxPerSec;
      const nextLines = lines.map((line) => {
        if (line.id !== drag.lineId) return line;

        if (drag.mode === 'move-line' && drag.origWords) {
          const minShift = -Math.min(...drag.origWords.map((w) => w.startTime));
          const appliedDelta = Math.max(minShift, deltaSec);
          const shifted: KaraokeWord[] = line.words.map((w) => {
            const orig = drag.origWords?.find((o) => o.id === w.id);
            if (!orig) return w;
            return {
              ...w,
              startTime: Number(Math.max(0, orig.startTime + appliedDelta).toFixed(3)),
              endTime: Number(Math.max(0.08, orig.endTime + appliedDelta).toFixed(3)),
            };
          });
          return {
            ...line,
            words: shifted,
            startTime: shifted[0]?.startTime ?? line.startTime,
            endTime: shifted[shifted.length - 1]?.endTime ?? line.endTime,
          };
        }

        const words: KaraokeWord[] = line.words.map((w) => {
          if (w.id !== drag.wordId) return w;
          if (drag.mode === 'move') {
            const dur = drag.origEnd - drag.origStart;
            const nextStart = Math.max(0, Number((drag.origStart + deltaSec).toFixed(3)));
            return {
              ...w,
              startTime: nextStart,
              endTime: Number((nextStart + dur).toFixed(3)),
            };
          }
          if (drag.mode === 'resize-left') {
            const nextStart = Math.max(
              0,
              Math.min(drag.origEnd - 0.08, Number((drag.origStart + deltaSec).toFixed(3))),
            );
            return { ...w, startTime: nextStart };
          }
          const nextEnd = Math.max(
            drag.origStart + 0.08,
            Number((drag.origEnd + deltaSec).toFixed(3)),
          );
          return { ...w, endTime: nextEnd };
        });

        const sorted = [...words].sort((a, b) => a.startTime - b.startTime);
        return {
          ...line,
          words: sorted,
          startTime: sorted[0]?.startTime ?? line.startTime,
          endTime: sorted[sorted.length - 1]?.endTime ?? line.endTime,
        };
      });

      onUpdateLines(nextLines);
    };

    const handleUp = () => setDrag(null);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [drag, lines, onUpdateLines, pxPerSec]);

  const handleTrackSeekClick = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (drag) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const t = Math.max(0, Math.min(safeDuration, x / pxPerSec));
    onSeek(Number(t.toFixed(3)));
  };

  const formatSec = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}:${sec.toString().padStart(2, '0')}`;
  };

  const rulerTicks: number[] = [];
  const step = pxPerSec >= 110 ? 2 : 5;
  for (let s = 0; s <= safeDuration; s += step) {
    rulerTicks.push(s);
  }

  return (
    <div className={`timeline-dock ${expanded ? 'is-expanded' : ''}`}>
      {/* Toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '5px 12px',
          borderBottom: '1px solid rgba(148, 163, 184, 0.14)',
          background: 'rgba(7, 11, 20, 0.78)',
          fontSize: 12,
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <strong style={{ color: '#e2e8f0' }}>Timeline Multi-Lignes &amp; Forme d’Onde</strong>
          <span style={{ color: '#64748b', fontSize: 11 }}>
            Glissez une phrase ou un mot • étirez les bords pour ajuster
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Layers size={13} style={{ color: '#38bdf8' }} />
            <select
              className="select"
              aria-label="Mode d’affichage des pistes"
              style={{ width: 152, padding: '4px 7px', fontSize: 11.5 }}
              value={trackMode}
              onChange={(e) => setTrackMode(e.target.value as TrackMode)}
            >
              <option value="4-lanes">4 pistes alternées</option>
              <option value="per-line">1 piste par phrase ({lines.length})</option>
              <option value="by-singer">Pistes par chanteur</option>
            </select>
          </div>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? 'Réduire la timeline' : 'Agrandir la timeline pour voir plus de lignes'}
          >
            {expanded ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
            {expanded ? 'Réduire' : 'Agrandir'}
          </button>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setAutoScroll((v) => !v)}
            title="Suivre automatiquement la lecture"
          >
            {autoScroll ? <Lock size={12} /> : <Unlock size={12} />}
            Suivi
          </button>

          <button
            type="button"
            className="btn btn-sm btn-icon"
            onClick={() => setPxPerSec((z) => Math.max(40, z - 20))}
            title="Dézoomer"
          >
            <ZoomOut size={13} />
          </button>
          <span style={{ fontSize: 11, color: '#94a3b8', minWidth: 42, textAlign: 'center' }}>
            {pxPerSec}px
          </span>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            onClick={() => setPxPerSec((z) => Math.min(260, z + 20))}
            title="Zoomer"
          >
            <ZoomIn size={13} />
          </button>
        </div>
      </div>

      {/* Scrollable multi-track viewport (horizontal + vertical) */}
      <div
        ref={scrollRef}
        style={{
          flex: 1,
          overflowX: 'auto',
          overflowY: 'auto',
          position: 'relative',
          userSelect: 'none',
        }}
      >
        <div style={{ width: LABEL_WIDTH + trackWidth, position: 'relative' }}>
          {/* Sticky Ruler Row */}
          <div
            style={{
              display: 'flex',
              height: 22,
              position: 'sticky',
              top: 0,
              zIndex: 15,
              borderBottom: '1px solid rgba(148, 163, 184, 0.18)',
              background: '#0f172a',
            }}
          >
            <div
              style={{
                width: LABEL_WIDTH,
                flexShrink: 0,
                position: 'sticky',
                left: 0,
                zIndex: 16,
                background: '#0b1220',
                borderRight: '1px solid rgba(148, 163, 184, 0.2)',
                fontSize: 10,
                fontWeight: 700,
                color: '#64748b',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              TEMPS
            </div>
            <div
              onClick={handleTrackSeekClick}
              style={{ width: trackWidth, height: 22, position: 'relative', cursor: 'pointer' }}
            >
              {rulerTicks.map((s) => (
                <div
                  key={s}
                  style={{
                    position: 'absolute',
                    left: s * pxPerSec,
                    top: 0,
                    bottom: 0,
                    borderLeft: '1px solid rgba(148, 163, 184, 0.25)',
                    paddingLeft: 4,
                    fontSize: 10,
                    lineHeight: '22px',
                    color: '#94a3b8',
                  }}
                >
                  {formatSec(s)}
                </div>
              ))}
            </div>
          </div>

          {/* Multi-Line Lyrics Tracks Section */}
          <div style={{ display: 'flex', position: 'relative' }}>
            {/* Sticky Left Track Labels */}
            <div
              style={{
                width: LABEL_WIDTH,
                flexShrink: 0,
                position: 'sticky',
                left: 0,
                zIndex: 12,
                background: '#0b1220',
                borderRight: '1px solid rgba(148, 163, 184, 0.2)',
              }}
            >
              {lanes.map((lane) => {
                const isRowSelected = lane.lineId && lane.lineId === selectedLineId;
                return (
                  <div
                    key={lane.key}
                    onClick={() => {
                      if (lane.lineId) onSelectLine(lane.lineId);
                      if (typeof lane.seekTo === 'number') onSeek(lane.seekTo);
                    }}
                    style={{
                      height: LANE_HEIGHT,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '0 8px',
                      fontSize: 10.5,
                      fontWeight: 700,
                      color: isRowSelected ? '#ffffff' : '#94a3b8',
                      background: isRowSelected ? 'rgba(168, 85, 247, 0.22)' : 'transparent',
                      borderBottom: '1px solid rgba(148, 163, 184, 0.1)',
                      cursor: lane.lineId ? 'pointer' : 'default',
                      overflow: 'hidden',
                      whiteSpace: 'nowrap',
                    }}
                    title={lane.lineId ? 'Cliquer pour aller à cette phrase' : lane.label}
                  >
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: lane.color,
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{lane.label}</span>
                  </div>
                );
              })}
            </div>

            {/* Multi-Lane Tracks Grid + Blocks */}
            <div
              onClick={handleTrackSeekClick}
              style={{
                width: trackWidth,
                height: tracksAreaHeight,
                position: 'relative',
                background: 'rgba(13, 19, 34, 0.94)',
                cursor: 'pointer',
              }}
            >
              {/* Alternating horizontal lane guides */}
              {lanes.map((lane, i) => (
                <div
                  key={`bg-${lane.key}`}
                  style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    top: i * LANE_HEIGHT,
                    height: LANE_HEIGHT,
                    background: i % 2 === 1 ? 'rgba(255, 255, 255, 0.022)' : 'transparent',
                    borderBottom: '1px solid rgba(148, 163, 184, 0.1)',
                    pointerEvents: 'none',
                  }}
                />
              ))}

              {/* Lines & Draggable Words */}
              {lines.map((line) => {
                const color = getLineTrackColor(line.singer);
                const isSelected = line.id === selectedLineId;
                const laneIdx = lineLaneIndex.get(line.id) ?? 0;
                const laneTop = laneIdx * LANE_HEIGHT + 3;
                const lineLeft = line.startTime * pxPerSec;
                const lineWidth = Math.max(28, (line.endTime - line.startTime) * pxPerSec);

                return (
                  <React.Fragment key={line.id}>
                    {/* Draggable Line Backdrop (moves whole phrase) */}
                    <div
                      onMouseDown={(ev) => {
                        ev.stopPropagation();
                        onSelectLine(line.id);
                        setDrag({
                          lineId: line.id,
                          mode: 'move-line',
                          startX: ev.clientX,
                          origStart: line.startTime,
                          origEnd: line.endTime,
                          origWords: line.words.map((w) => ({
                            id: w.id,
                            startTime: w.startTime,
                            endTime: w.endTime,
                          })),
                        });
                      }}
                      title="Glisser la bordure pour déplacer toute la phrase"
                      style={{
                        position: 'absolute',
                        left: lineLeft,
                        top: laneTop,
                        width: lineWidth,
                        height: LANE_HEIGHT - 6,
                        borderRadius: 7,
                        background: isSelected ? `${color}34` : `${color}1a`,
                        border: `1px solid ${isSelected ? color : `${color}55`}`,
                        cursor: 'grab',
                      }}
                    />

                    {/* Individual Draggable & Resizable Word Blocks */}
                    {line.words.map((w) => {
                      const left = w.startTime * pxPerSec;
                      const width = Math.max(20, (w.endTime - w.startTime) * pxPerSec);
                      const isActiveNow = currentTime >= w.startTime && currentTime <= w.endTime;

                      return (
                        <div
                          key={w.id}
                          onMouseDown={(ev) => {
                            ev.stopPropagation();
                            onSelectLine(line.id);
                            setDrag({
                              lineId: line.id,
                              wordId: w.id,
                              mode: 'move',
                              startX: ev.clientX,
                              origStart: w.startTime,
                              origEnd: w.endTime,
                            });
                          }}
                          title={`${w.text} (${w.startTime.toFixed(2)}s → ${w.endTime.toFixed(2)}s)`}
                          style={{
                            position: 'absolute',
                            left,
                            top: laneTop + 3,
                            width,
                            height: LANE_HEIGHT - 12,
                            borderRadius: 5,
                            background: isActiveNow ? '#facc15' : color,
                            color: isActiveNow ? '#090d16' : '#ffffff',
                            fontSize: 11,
                            fontWeight: 700,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: '0 6px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            cursor: 'grab',
                            boxShadow: isActiveNow
                              ? '0 0 12px rgba(250, 204, 21, 0.7)'
                              : '0 1px 4px rgba(0,0,0,0.4)',
                          }}
                        >
                          <div
                            onMouseDown={(ev) => {
                              ev.stopPropagation();
                              onSelectLine(line.id);
                              setDrag({
                                lineId: line.id,
                                wordId: w.id,
                                mode: 'resize-left',
                                startX: ev.clientX,
                                origStart: w.startTime,
                                origEnd: w.endTime,
                              });
                            }}
                            style={{
                              position: 'absolute',
                              left: 0,
                              top: 0,
                              bottom: 0,
                              width: 5,
                              cursor: 'ew-resize',
                              background: 'rgba(255,255,255,0.28)',
                            }}
                          />
                          <span style={{ pointerEvents: 'none' }}>{w.text}</span>
                          <div
                            onMouseDown={(ev) => {
                              ev.stopPropagation();
                              onSelectLine(line.id);
                              setDrag({
                                lineId: line.id,
                                wordId: w.id,
                                mode: 'resize-right',
                                startX: ev.clientX,
                                origStart: w.startTime,
                                origEnd: w.endTime,
                              });
                            }}
                            style={{
                              position: 'absolute',
                              right: 0,
                              top: 0,
                              bottom: 0,
                              width: 5,
                              cursor: 'ew-resize',
                              background: 'rgba(255,255,255,0.28)',
                            }}
                          />
                        </div>
                      );
                    })}
                  </React.Fragment>
                );
              })}
            </div>
          </div>

          {/* Sticky Bottom Audio Waveform Track */}
          <div
            style={{
              display: 'flex',
              height: 56,
              position: 'sticky',
              bottom: 0,
              zIndex: 14,
              borderTop: '1px solid rgba(148, 163, 184, 0.18)',
              background: '#070b14',
            }}
          >
            <div
              style={{
                width: LABEL_WIDTH,
                flexShrink: 0,
                position: 'sticky',
                left: 0,
                zIndex: 16,
                background: '#0b1220',
                borderRight: '1px solid rgba(148, 163, 184, 0.2)',
                fontSize: 10,
                fontWeight: 700,
                color: '#38bdf8',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              AUDIO
            </div>
            <div
              onClick={handleTrackSeekClick}
              style={{ width: trackWidth, height: 56, position: 'relative', cursor: 'pointer' }}
            >
              <canvas ref={waveCanvasRef} style={{ display: 'block' }} />
            </div>
          </div>

          {/* Global Vertical Playhead Cursor */}
          <div
            style={{
              position: 'absolute',
              left: LABEL_WIDTH + currentTime * pxPerSec,
              top: 0,
              bottom: 0,
              width: 2,
              background: '#f43f5e',
              boxShadow: '0 0 10px rgba(244, 63, 94, 0.8)',
              pointerEvents: 'none',
              zIndex: 20,
            }}
          >
            <div
              style={{
                width: 10,
                height: 10,
                borderRadius: '50%',
                background: '#f43f5e',
                marginLeft: -4,
                marginTop: 2,
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
