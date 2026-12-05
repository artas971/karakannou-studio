import React, { useEffect, useRef, useState } from 'react';
import { ZoomIn, ZoomOut, Lock, Unlock } from 'lucide-react';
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

interface DragState {
  lineId: string;
  wordId: string;
  mode: 'move' | 'resize-left' | 'resize-right';
  startX: number;
  origStart: number;
  origEnd: number;
}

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
  const [drag, setDrag] = useState<DragState | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const safeDuration = Math.max(10, durationSec);
  const totalWidth = Math.max(760, Math.ceil(safeDuration * pxPerSec));

  // Auto-follow playhead
  useEffect(() => {
    if (!autoScroll || !scrollRef.current || drag) return;
    const container = scrollRef.current;
    const playheadX = currentTime * pxPerSec;
    const viewLeft = container.scrollLeft;
    const viewRight = viewLeft + container.clientWidth;
    if (playheadX > viewRight - 90 || playheadX < viewLeft + 40) {
      container.scrollLeft = Math.max(0, playheadX - container.clientWidth * 0.25);
    }
  }, [currentTime, pxPerSec, autoScroll, drag]);

  // Draw waveform canvas
  useEffect(() => {
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    canvas.width = totalWidth;
    canvas.height = 68;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, totalWidth, 68);
    ctx.fillStyle = 'rgba(7, 11, 20, 0.9)';
    ctx.fillRect(0, 0, totalWidth, 68);

    // Subtle second grid ticks
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    for (let s = 0; s <= safeDuration; s++) {
      const x = s * pxPerSec;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 68);
      ctx.stroke();
    }

    if (peaks.length === 0) {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.beginPath();
      ctx.moveTo(0, 34);
      ctx.lineTo(totalWidth, 34);
      ctx.stroke();
      return;
    }

    const barWidth = Math.max(2, totalWidth / peaks.length - 1);
    const grad = ctx.createLinearGradient(0, 0, 0, 68);
    grad.addColorStop(0, '#38bdf8');
    grad.addColorStop(0.5, '#a855f7');
    grad.addColorStop(1, '#38bdf8');
    ctx.fillStyle = grad;

    peaks.forEach((amp, i) => {
      const x = (i / peaks.length) * totalWidth;
      const h = Math.max(3, amp * 58);
      const y = (68 - h) / 2;
      ctx.fillRect(x, y, barWidth, h);
    });
  }, [peaks, totalWidth, pxPerSec, safeDuration]);

  // Global mouse drag handler for word timing adjustments
  useEffect(() => {
    if (!drag) return;

    const handleMove = (ev: MouseEvent) => {
      const deltaSec = (ev.clientX - drag.startX) / pxPerSec;
      const nextLines = lines.map((line) => {
        if (line.id !== drag.lineId) return line;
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

  const handleRulerOrWaveClick = (ev: React.MouseEvent<HTMLDivElement>) => {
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
    <div className="timeline-dock">
      {/* Toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 12px',
          borderBottom: '1px solid rgba(148, 163, 184, 0.14)',
          background: 'rgba(7, 11, 20, 0.7)',
          fontSize: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <strong style={{ color: '#e2e8f0' }}>Timeline Précision &amp; Forme d’Onde</strong>
          <span style={{ color: '#64748b', fontSize: 11 }}>
            Glissez un mot pour le déplacer ou étirez ses bords au millième de seconde
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setAutoScroll((v) => !v)}
            title="Suivre automatiquement la lecture"
          >
            {autoScroll ? <Lock size={13} /> : <Unlock size={13} />}
            Suivi lecture
          </button>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            onClick={() => setPxPerSec((z) => Math.max(40, z - 20))}
            title="Dézoomer"
          >
            <ZoomOut size={14} />
          </button>
          <span style={{ fontSize: 11, color: '#94a3b8', minWidth: 46, textAlign: 'center' }}>
            {pxPerSec}px/s
          </span>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            onClick={() => setPxPerSec((z) => Math.min(260, z + 20))}
            title="Zoomer"
          >
            <ZoomIn size={14} />
          </button>
        </div>
      </div>

      {/* Scrollable tracks */}
      <div
        ref={scrollRef}
        style={{
          flex: 1,
          overflowX: 'auto',
          overflowY: 'hidden',
          position: 'relative',
          userSelect: 'none',
        }}
      >
        <div style={{ width: totalWidth, height: '100%', position: 'relative' }}>
          {/* Ruler */}
          <div
            onClick={handleRulerOrWaveClick}
            style={{
              height: 24,
              borderBottom: '1px solid rgba(148, 163, 184, 0.16)',
              background: 'rgba(15, 23, 42, 0.9)',
              position: 'relative',
              cursor: 'pointer',
            }}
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
                  lineHeight: '24px',
                  color: '#94a3b8',
                }}
              >
                {formatSec(s)}
              </div>
            ))}
          </div>

          {/* Lines & Draggable Words Track */}
          <div
            style={{
              height: 82,
              position: 'relative',
              background: 'rgba(13, 19, 34, 0.92)',
              borderBottom: '1px solid rgba(148, 163, 184, 0.12)',
            }}
          >
            {lines.map((line, lIdx) => {
              const color = getLineTrackColor(line.singer);
              const isSelected = line.id === selectedLineId;
              const laneTop = lIdx % 2 === 0 ? 6 : 42;
              const lineLeft = line.startTime * pxPerSec;
              const lineWidth = Math.max(24, (line.endTime - line.startTime) * pxPerSec);

              return (
                <React.Fragment key={line.id}>
                  {/* Line backdrop */}
                  <div
                    onClick={() => onSelectLine(line.id)}
                    style={{
                      position: 'absolute',
                      left: lineLeft,
                      top: laneTop,
                      width: lineWidth,
                      height: 32,
                      borderRadius: 7,
                      background: isSelected ? `${color}30` : `${color}18`,
                      border: `1px solid ${isSelected ? color : `${color}55`}`,
                      cursor: 'pointer',
                    }}
                  />

                  {/* Individual word blocks */}
                  {line.words.map((w) => {
                    const left = w.startTime * pxPerSec;
                    const width = Math.max(18, (w.endTime - w.startTime) * pxPerSec);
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
                          height: 26,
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
                        {/* Left resize handle */}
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
                        {/* Right resize handle */}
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

          {/* Audio Waveform */}
          <div
            onClick={handleRulerOrWaveClick}
            style={{ height: 68, position: 'relative', cursor: 'pointer' }}
          >
            <canvas ref={waveCanvasRef} style={{ display: 'block' }} />
          </div>

          {/* Playhead vertical cursor */}
          <div
            style={{
              position: 'absolute',
              left: currentTime * pxPerSec,
              top: 0,
              bottom: 0,
              width: 2,
              background: '#f43f5e',
              boxShadow: '0 0 10px rgba(244, 63, 94, 0.8)',
              pointerEvents: 'none',
              zIndex: 10,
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
