import type {
  KaraokeLine,
  KaraokeProject,
  KaraokeStyleConfig,
  KaraokeWord,
  SingerRole,
} from '../types/karaoke';

export interface RenderFrameOptions {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  currentTime: number;
  project: KaraokeProject;
  videoEl?: HTMLVideoElement | null;
  imageCache: Map<string, HTMLImageElement>;
  /** When true, leave the canvas background transparent so the native <video> layered underneath renders directly. */
  transparentVideoBg?: boolean;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function easeOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return 1 - Math.pow(1 - x, 3);
}

function easeInCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * x;
}

function easeOutBack(t: number): number {
  const x = clamp(t, 0, 1);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return `rgba(15, 23, 42, ${alpha})`;
}

function getOrLoadImage(
  url: string,
  cache: Map<string, HTMLImageElement>,
): HTMLImageElement | null {
  if (!url) return null;
  const existing = cache.get(url);
  if (existing) {
    return existing.complete && existing.naturalWidth > 0 ? existing : null;
  }
  const img = new Image();
  img.src = url;
  cache.set(url, img);
  return img.complete && img.naturalWidth > 0 ? img : null;
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLVideoElement,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  zoom = 1,
): void {
  if (srcW <= 0 || srcH <= 0) return;
  const scale = Math.max(dstW / srcW, dstH / srcH) * zoom;
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const dx = (dstW - drawW) / 2;
  const dy = (dstH - drawH) / 2;
  ctx.drawImage(source, dx, dy, drawW, drawH);
}

function getSingerColor(singer: SingerRole, style: KaraokeStyleConfig): string {
  switch (singer) {
    case 'singer1':
      return style.singer1Color;
    case 'singer2':
      return style.singer2Color;
    case 'both':
      return style.bothColor;
    default:
      return style.activeColor;
  }
}

function getSingerLabel(singer: SingerRole): string | null {
  switch (singer) {
    case 'singer1':
      return 'Chanteur 1';
    case 'singer2':
      return 'Chanteur 2';
    case 'both':
      return 'Ensemble / Duo';
    default:
      return null;
  }
}

function getIntentBadge(intent: KaraokeLine['intent']): { icon: string; label: string } | null {
  switch (intent) {
    case 'powerful':
      return { icon: '🔥', label: 'Puissant' };
    case 'soft':
      return { icon: '🌙', label: 'Doux' };
    case 'sustained':
      return { icon: '〰️', label: 'Tenue' };
    case 'fast':
      return { icon: '⚡', label: 'Rapide' };
    default:
      return null;
  }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

interface PositionedWord {
  word: KaraokeWord;
  x: number;
  y: number;
  width: number;
  rowIndex: number;
}

interface LineLayoutMetrics {
  positionedWords: PositionedWord[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  rowCount: number;
}

function layoutWordsForLine(
  ctx: CanvasRenderingContext2D,
  words: KaraokeWord[],
  centerX: number,
  centerY: number,
  maxWidth: number,
  fontSize: number,
  letterSpacing: number,
  align: 'center' | 'left' | 'right',
): LineLayoutMetrics {
  const spaceW = Math.max(fontSize * 0.28, ctx.measureText(' ').width + letterSpacing);
  const measured = words.map((w) => ({
    word: w,
    width: ctx.measureText(w.text).width + Math.max(0, w.text.length - 1) * letterSpacing,
  }));

  const rows: { items: { word: KaraokeWord; width: number }[]; totalWidth: number }[] = [];
  let currentRow: { word: KaraokeWord; width: number }[] = [];
  let currentWidth = 0;

  for (const item of measured) {
    const nextWidth = currentRow.length === 0 ? item.width : currentWidth + spaceW + item.width;
    if (currentRow.length > 0 && nextWidth > maxWidth) {
      rows.push({ items: currentRow, totalWidth: currentWidth });
      currentRow = [item];
      currentWidth = item.width;
    } else {
      currentRow.push(item);
      currentWidth = nextWidth;
    }
  }
  if (currentRow.length > 0) {
    rows.push({ items: currentRow, totalWidth: currentWidth });
  }

  const lineHeight = fontSize * 1.24;
  const totalBlockHeight = rows.length * lineHeight;
  const topY = centerY - totalBlockHeight / 2 + fontSize * 0.52;

  const positionedWords: PositionedWord[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  rows.forEach((row, rIdx) => {
    const rowY = topY + rIdx * lineHeight;
    let cursorX = centerX - row.totalWidth / 2;
    if (align === 'left') {
      cursorX = centerX - maxWidth * 0.48;
    } else if (align === 'right') {
      cursorX = centerX + maxWidth * 0.48 - row.totalWidth;
    }

    row.items.forEach((item) => {
      positionedWords.push({
        word: item.word,
        x: cursorX,
        y: rowY,
        width: item.width,
        rowIndex: rIdx,
      });
      minX = Math.min(minX, cursorX);
      maxX = Math.max(maxX, cursorX + item.width);
      minY = Math.min(minY, rowY - fontSize * 0.65);
      maxY = Math.max(maxY, rowY + fontSize * 0.42);
      cursorX += item.width + spaceW;
    });
  });

  if (positionedWords.length === 0) {
    minX = centerX - 40;
    maxX = centerX + 40;
    minY = centerY - fontSize * 0.5;
    maxY = centerY + fontSize * 0.5;
  }

  return {
    positionedWords,
    minX,
    maxX,
    minY,
    maxY,
    rowCount: rows.length,
  };
}

function drawTextWithSpacing(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  letterSpacing: number,
  strokeWidth: number,
): void {
  if (Math.abs(letterSpacing) < 0.2) {
    if (strokeWidth > 0) ctx.strokeText(text, x, y);
    ctx.fillText(text, x, y);
    return;
  }

  let cursor = x;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (strokeWidth > 0) ctx.strokeText(ch, cursor, y);
    ctx.fillText(ch, cursor, y);
    cursor += ctx.measureText(ch).width + letterSpacing;
  }
}

interface DrawLineArgs {
  ctx: CanvasRenderingContext2D;
  line: KaraokeLine;
  t: number;
  centerX: number;
  centerY: number;
  maxWidth: number;
  scaleFactor?: number;
  extraAlpha?: number;
  badgeTag?: string | null;
  align?: 'center' | 'left' | 'right';
  style: KaraokeStyleConfig;
}

function drawSingleLine({
  ctx,
  line,
  t,
  centerX,
  centerY,
  maxWidth,
  scaleFactor = 1,
  extraAlpha = 1,
  badgeTag = null,
  align = 'center',
  style,
}: DrawLineArgs): void {
  if (line.words.length === 0) return;

  const enterStart = line.startTime - style.preRollSec;
  const enterEnd = enterStart + Math.max(0.05, style.entryDurationMs / 1000);
  const exitEnd = line.endTime + style.postRollSec;
  const exitStart = Math.max(line.endTime, exitEnd - style.exitDurationMs / 1000);

  let animAlpha = 1;
  let animOffsetX = 0;
  let animOffsetY = 0;
  let animScale = scaleFactor;
  let animBlur = 0;
  let curtainRatio = 1;

  // Entry animation
  if (t < enterEnd && style.entryAnimation !== 'instant') {
    const p = clamp((t - enterStart) / Math.max(0.05, enterEnd - enterStart), 0, 1);
    const e = easeOutCubic(p);
    if (style.entryAnimation === 'fade') {
      animAlpha *= e;
    } else if (style.entryAnimation === 'slide-up') {
      animAlpha *= e;
      animOffsetY += (1 - e) * 28;
    } else if (style.entryAnimation === 'pop') {
      animAlpha *= e;
      animScale *= 0.82 + 0.18 * easeOutBack(p);
    } else if (style.entryAnimation === 'curtain') {
      animAlpha *= 0.35 + 0.65 * e;
      curtainRatio = e;
    }
  }

  // Exit animation
  if (t > exitStart) {
    const p = clamp((t - exitStart) / Math.max(0.05, exitEnd - exitStart), 0, 1);
    const e = easeInCubic(p);
    if (style.exitAnimation === 'instant') {
      if (p > 0.1) animAlpha = 0;
    } else if (style.exitAnimation === 'fade' || style.exitAnimation === 'word-vanish') {
      animAlpha *= 1 - e;
    } else if (style.exitAnimation === 'float-up') {
      animAlpha *= 1 - e;
      animOffsetY -= e * 34;
    } else if (style.exitAnimation === 'shrink-blur') {
      animAlpha *= 1 - e;
      animScale *= 1 - 0.22 * e;
      animBlur += e * 8;
    } else if (style.exitAnimation === 'swipe-left') {
      animAlpha *= 1 - e;
      animOffsetX -= e * 140;
    }
  }

  const finalAlpha = clamp(animAlpha * extraAlpha, 0, 1);
  if (finalAlpha <= 0.01) return;

  const isLineUpcoming = t < line.startTime;
  const isLineSung = t > line.endTime;
  const isLineActive = !isLineUpcoming && !isLineSung;

  const fontSize = Math.round(style.fontSize * animScale);
  const italicPrefix = line.intent === 'soft' ? 'italic ' : '';
  const fontWeight = line.intent === 'powerful' ? Math.min(900, style.fontWeight + 100) : style.fontWeight;
  const fontString = `${italicPrefix}${fontWeight} ${fontSize}px ${style.fontFamily}`;

  ctx.save();
  ctx.font = fontString;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  if (animBlur > 0.2) {
    ctx.filter = `blur(${animBlur.toFixed(1)}px)`;
  }

  const metrics = layoutWordsForLine(
    ctx,
    line.words,
    centerX + animOffsetX,
    centerY + animOffsetY,
    maxWidth,
    fontSize,
    style.letterSpacing * animScale,
    align,
  );

  // Curtain entry clip if enabled
  if (curtainRatio < 0.999) {
    const totalW = metrics.maxX - metrics.minX + 60;
    const clipW = totalW * curtainRatio;
    ctx.beginPath();
    ctx.rect(metrics.minX - 30, metrics.minY - 50, clipW, metrics.maxY - metrics.minY + 110);
    ctx.clip();
  }

  // Optional background pill behind line
  if (style.boxBgOpacity > 0.01) {
    const padX = 24;
    const padY = 12;
    ctx.save();
    ctx.globalAlpha = finalAlpha * (isLineUpcoming ? Math.max(0.4, style.upcomingLineOpacity) : 1);
    ctx.fillStyle = hexToRgba(style.boxBgColor, style.boxBgOpacity);
    drawRoundedRect(
      ctx,
      metrics.minX - padX,
      metrics.minY - padY,
      metrics.maxX - metrics.minX + padX * 2,
      metrics.maxY - metrics.minY + padY * 2,
      16,
    );
    ctx.fill();
    ctx.restore();
  }

  // Optional role / intent / status pill above the line
  const singerLabel = style.layoutMode === 'duet-split' ? getSingerLabel(line.singer) : null;
  const intentBadge = style.showIntentBadges ? getIntentBadge(line.intent) : null;
  const pillParts: string[] = [];
  if (badgeTag) pillParts.push(badgeTag);
  if (singerLabel) pillParts.push(`🎤 ${singerLabel}`);
  if (intentBadge) pillParts.push(`${intentBadge.icon} ${intentBadge.label}`);

  const highlightColor = getSingerColor(line.singer, style);

  if (pillParts.length > 0) {
    const pillText = pillParts.join(' • ');
    ctx.save();
    ctx.font = `700 13px Outfit, sans-serif`;
    const pillW = ctx.measureText(pillText).width + 20;
    const pillH = 22;
    const pillX =
      align === 'left'
        ? metrics.minX
        : align === 'right'
          ? metrics.maxX - pillW
          : (metrics.minX + metrics.maxX) / 2 - pillW / 2;
    const pillY = metrics.minY - 30;
    ctx.globalAlpha = finalAlpha * (isLineActive ? 0.96 : 0.72);
    ctx.fillStyle = isLineActive
      ? hexToRgba(highlightColor, 0.25)
      : 'rgba(15, 23, 42, 0.72)';
    drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 11);
    ctx.fill();
    ctx.strokeStyle = isLineActive ? highlightColor : 'rgba(148, 163, 184, 0.4)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = isLineActive ? highlightColor : '#E2E8F0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(pillText, pillX + pillW / 2, pillY + pillH / 2 + 0.5);
    ctx.restore();
    ctx.font = fontString;
  }

  const baseStroke = style.strokeWidth * animScale;
  ctx.strokeStyle = style.strokeColor;
  ctx.lineWidth = baseStroke;

  // Draw each word according to its exact temporal state
  let activeWordIndex = -1;
  let activeWordProgress = 0;

  metrics.positionedWords.forEach((pw, idx) => {
    const w = pw.word;
    const isWordUpcoming = t < w.startTime;
    const isWordActive = t >= w.startTime && t <= w.endTime;
    const isWordSung = t > w.endTime;

    if (isWordActive) {
      activeWordIndex = idx;
      activeWordProgress = clamp(
        (t - w.startTime) / Math.max(0.05, w.endTime - w.startTime),
        0,
        1,
      );
    }

    let wordAlpha = finalAlpha;
    if (isLineUpcoming) {
      wordAlpha *= style.upcomingLineOpacity;
    } else if (isWordUpcoming) {
      wordAlpha *= style.upcomingWordOpacity;
    } else if (isWordSung) {
      wordAlpha *= style.sungWordOpacity;
      if (style.exitAnimation === 'word-vanish') {
        const elapsedSinceSung = t - w.endTime;
        const vanishAlpha = 1 - clamp(elapsedSinceSung / 0.38, 0, 1);
        wordAlpha *= vanishAlpha;
      }
    }

    if (wordAlpha <= 0.01) return;

    if (isWordUpcoming || isWordSung) {
      ctx.save();
      ctx.globalAlpha = wordAlpha;
      ctx.fillStyle = isWordSung ? style.sungColor : style.upcomingColor;
      drawTextWithSpacing(
        ctx,
        w.text,
        pw.x,
        pw.y,
        style.letterSpacing * animScale,
        baseStroke,
      );
      ctx.restore();
      return;
    }

    // Active word rendering according to guideMode
    const p = activeWordProgress;
    const guide = style.guideMode;

    if (guide === 'wipe' || guide === 'wipe-and-ball') {
      // 1) Base upcoming text
      ctx.save();
      ctx.globalAlpha = finalAlpha * style.upcomingWordOpacity;
      ctx.fillStyle = style.upcomingColor;
      drawTextWithSpacing(
        ctx,
        w.text,
        pw.x,
        pw.y,
        style.letterSpacing * animScale,
        baseStroke,
      );
      ctx.restore();

      // 2) Progressive horizontal clip highlight
      ctx.save();
      ctx.globalAlpha = finalAlpha;
      const clipPad = 8;
      ctx.beginPath();
      ctx.rect(
        pw.x - clipPad,
        pw.y - fontSize,
        (pw.width + clipPad * 2) * p,
        fontSize * 2.2,
      );
      ctx.clip();
      ctx.shadowColor = style.glowColor;
      ctx.shadowBlur = style.glowIntensity + (line.intent === 'powerful' ? 8 : 0);
      ctx.fillStyle = highlightColor;
      drawTextWithSpacing(
        ctx,
        w.text,
        pw.x,
        pw.y,
        style.letterSpacing * animScale,
        baseStroke,
      );
      ctx.restore();
    } else if (guide === 'word-pop') {
      const popScale = 1 + 0.14 * Math.sin(p * Math.PI);
      const cx = pw.x + pw.width / 2;
      const cy = pw.y;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(popScale, popScale);
      ctx.translate(-cx, -cy);
      ctx.globalAlpha = finalAlpha;
      ctx.shadowColor = style.glowColor;
      ctx.shadowBlur = style.glowIntensity + 6;
      ctx.fillStyle = highlightColor;
      drawTextWithSpacing(
        ctx,
        w.text,
        pw.x,
        pw.y,
        style.letterSpacing * animScale,
        baseStroke,
      );
      ctx.restore();
    } else if (guide === 'laser-underline') {
      ctx.save();
      ctx.globalAlpha = finalAlpha;
      ctx.shadowColor = style.glowColor;
      ctx.shadowBlur = style.glowIntensity;
      ctx.fillStyle = highlightColor;
      drawTextWithSpacing(
        ctx,
        w.text,
        pw.x,
        pw.y,
        style.letterSpacing * animScale,
        baseStroke,
      );
      // Progressive laser bar under active word
      const barY = pw.y + fontSize * 0.56;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
      drawRoundedRect(ctx, pw.x, barY, pw.width, 5, 2.5);
      ctx.fill();
      ctx.fillStyle = highlightColor;
      drawRoundedRect(ctx, pw.x, barY, Math.max(4, pw.width * p), 5, 2.5);
      ctx.fill();
      ctx.restore();
    } else {
      // 'bouncing-ball' base word highlight
      ctx.save();
      ctx.globalAlpha = finalAlpha;
      ctx.shadowColor = style.glowColor;
      ctx.shadowBlur = style.glowIntensity;
      ctx.fillStyle = highlightColor;
      drawTextWithSpacing(
        ctx,
        w.text,
        pw.x,
        pw.y,
        style.letterSpacing * animScale,
        baseStroke,
      );
      ctx.restore();
    }

    // Breath / sustain duration indicator for long held notes (>= 0.8s)
    const wordDur = w.endTime - w.startTime;
    if (style.showDurationBar && wordDur >= 0.8) {
      ctx.save();
      ctx.globalAlpha = finalAlpha * 0.92;
      const barY = pw.y + fontSize * 0.62;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      drawRoundedRect(ctx, pw.x, barY, pw.width, 6, 3);
      ctx.fill();
      ctx.fillStyle = highlightColor;
      ctx.shadowColor = style.glowColor;
      ctx.shadowBlur = 8;
      drawRoundedRect(ctx, pw.x, barY, Math.max(4, pw.width * p), 6, 3);
      ctx.fill();
      ctx.restore();
    }
  });

  // Draw bouncing ball if enabled and line is active or about to enter
  if (
    (style.guideMode === 'bouncing-ball' || style.guideMode === 'wipe-and-ball') &&
    metrics.positionedWords.length > 0 &&
    t >= line.startTime - 0.55 &&
    t <= line.endTime + 0.15
  ) {
    let ballX = metrics.positionedWords[0].x + metrics.positionedWords[0].width / 2;
    let ballY = metrics.positionedWords[0].y - fontSize * 0.85;

    if (t < line.startTime) {
      const preP = clamp((t - (line.startTime - 0.55)) / 0.55, 0, 1);
      ballX = metrics.positionedWords[0].x + metrics.positionedWords[0].width / 2;
      ballY =
        metrics.positionedWords[0].y -
        fontSize * 0.85 -
        Math.sin(preP * Math.PI * 0.5) * 18 -
        (1 - preP) * 32;
    } else if (activeWordIndex >= 0) {
      const cur = metrics.positionedWords[activeWordIndex];
      const next = metrics.positionedWords[activeWordIndex + 1];
      const startCx = cur.x + cur.width / 2;
      const endCx = next ? next.x + next.width / 2 : cur.x + cur.width * 0.85;
      const baseTop = cur.y - fontSize * 0.82;
      const endTop = next ? next.y - fontSize * 0.82 : baseTop;

      ballX = startCx + (endCx - startCx) * activeWordProgress;
      const linearY = baseTop + (endTop - baseTop) * activeWordProgress;
      const bounceArc = Math.sin(activeWordProgress * Math.PI) * (fontSize * 0.72);
      ballY = linearY - bounceArc;
    } else {
      // Between two words in the same line
      let prevIdx = 0;
      for (let i = 0; i < metrics.positionedWords.length; i++) {
        if (metrics.positionedWords[i].word.endTime <= t) prevIdx = i;
      }
      const prev = metrics.positionedWords[prevIdx];
      const next = metrics.positionedWords[prevIdx + 1] ?? prev;
      const gapDur = Math.max(0.05, next.word.startTime - prev.word.endTime);
      const gapP = clamp((t - prev.word.endTime) / gapDur, 0, 1);
      const x1 = prev.x + prev.width / 2;
      const x2 = next.x + next.width / 2;
      const y1 = prev.y - fontSize * 0.82;
      const y2 = next.y - fontSize * 0.82;
      ballX = x1 + (x2 - x1) * gapP;
      ballY = y1 + (y2 - y1) * gapP - Math.sin(gapP * Math.PI) * (fontSize * 0.52);
    }

    ctx.save();
    ctx.globalAlpha = finalAlpha;
    ctx.shadowColor = highlightColor;
    ctx.shadowBlur = 18;
    ctx.fillStyle = highlightColor;
    ctx.beginPath();
    ctx.arc(ballX, ballY, Math.max(7, fontSize * 0.18), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(ballX - 2, ballY - 2, Math.max(3, fontSize * 0.07), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
}

function drawCountdownIndicator(
  ctx: CanvasRenderingContext2D,
  t: number,
  lines: KaraokeLine[],
  centerX: number,
  anchorY: number,
  style: KaraokeStyleConfig,
): void {
  if (style.countdownMode === 'none' || lines.length === 0) return;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prevEnd = i === 0 ? 0 : lines[i - 1].endTime;
    const gap = line.startTime - prevEnd;
    const threshold = i === 0 ? 1.8 : style.countdownGapSec;
    if (gap < threshold) continue;

    const countdownWindow = Math.min(3.6, Math.max(2.0, gap * 0.65));
    const windowStart = line.startTime - countdownWindow;
    if (t >= windowStart && t < line.startTime) {
      const remaining = line.startTime - t;
      const progress = clamp((t - windowStart) / countdownWindow, 0, 1);
      const color = getSingerColor(line.singer, style);

      ctx.save();
      if (style.countdownMode === 'dots') {
        const totalDots = 4;
        const litDots = Math.min(totalDots, Math.floor(progress * totalDots) + 1);
        const spacing = 28;
        const startX = centerX - ((totalDots - 1) * spacing) / 2;

        for (let d = 0; d < totalDots; d++) {
          const active = d < litDots;
          ctx.beginPath();
          ctx.arc(startX + d * spacing, anchorY, active ? 8 : 6, 0, Math.PI * 2);
          ctx.fillStyle = active ? color : 'rgba(255, 255, 255, 0.25)';
          if (active) {
            ctx.shadowColor = color;
            ctx.shadowBlur = 12;
          } else {
            ctx.shadowBlur = 0;
          }
          ctx.fill();
        }
      } else if (style.countdownMode === 'numbers') {
        const countNum = Math.max(1, Math.ceil((remaining / countdownWindow) * 3));
        const subPhase = ((remaining / countdownWindow) * 3) % 1;
        const pulse = 1 + 0.18 * subPhase;
        ctx.translate(centerX, anchorY);
        ctx.scale(pulse, pulse);
        ctx.fillStyle = color;
        ctx.shadowColor = color;
        ctx.shadowBlur = 16;
        ctx.font = '800 32px Outfit, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(countNum), 0, 0);
      } else if (style.countdownMode === 'bar') {
        const barW = 220;
        const barH = 10;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
        drawRoundedRect(ctx, centerX - barW / 2, anchorY - barH / 2, barW, barH, 5);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.shadowColor = color;
        ctx.shadowBlur = 12;
        drawRoundedRect(
          ctx,
          centerX - barW / 2,
          anchorY - barH / 2,
          Math.max(8, barW * (1 - progress)),
          barH,
          5,
        );
        ctx.fill();
      }
      ctx.restore();
      break;
    }
  }
}

export function renderKaraokeFrame({
  ctx,
  width,
  height,
  currentTime,
  project,
  videoEl,
  imageCache,
  transparentVideoBg = false,
}: RenderFrameOptions): void {
  const style = project.style;
  ctx.clearRect(0, 0, width, height);

  // 1. Background rendering (Video or Slideshow or Ambient Stage)
  ctx.save();
  if (style.bgBlurPx > 0) {
    ctx.filter = `blur(${style.bgBlurPx}px)`;
  }

  let drewBackground = false;
  if (project.mediaType === 'video' && transparentVideoBg) {
    drewBackground = true;
  } else if (project.mediaType === 'video' && videoEl && videoEl.readyState >= 2) {
    drawCoverImage(
      ctx,
      videoEl,
      videoEl.videoWidth || width,
      videoEl.videoHeight || height,
      width,
      height,
      style.bgBlurPx > 0 ? 1.04 : 1,
    );
    drewBackground = true;
  } else if (project.slides.length > 0) {
    const activeSlideIdx = project.slides.findIndex(
      (s) => currentTime >= s.startTime && currentTime <= s.endTime,
    );
    const slide =
      activeSlideIdx >= 0
        ? project.slides[activeSlideIdx]
        : project.slides[project.slides.length - 1];
    const img = getOrLoadImage(slide.dataUrl, imageCache);
    if (img) {
      const slideDur = Math.max(1, slide.endTime - slide.startTime);
      const slideProgress = clamp((currentTime - slide.startTime) / slideDur, 0, 1);
      const kenZoom = slide.kenBurns ? 1 + slideProgress * 0.08 : 1;
      drawCoverImage(
        ctx,
        img,
        img.naturalWidth,
        img.naturalHeight,
        width,
        height,
        kenZoom,
      );
      drewBackground = true;
    }
  }

  if (!drewBackground) {
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#090D1F');
    grad.addColorStop(0.5, '#1E1B4B');
    grad.addColorStop(1, '#0F172A');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.restore();

  // Dimmer overlay for readability
  if (style.bgDimOpacity > 0) {
    ctx.fillStyle = `rgba(2, 6, 23, ${clamp(style.bgDimOpacity, 0, 0.92)})`;
    ctx.fillRect(0, 0, width, height);
  }

  // Optional TV Safe Area Overlay
  if (style.showSafeArea) {
    ctx.save();
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 2;
    ctx.strokeRect(width * 0.06, height * 0.07, width * 0.88, height * 0.86);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.8)';
    ctx.font = '600 12px Outfit, sans-serif';
    ctx.fillText('ZONE DE SÉCURITÉ TV (6%)', width * 0.06 + 10, height * 0.07 + 18);
    ctx.restore();
  }

  const lines = [...project.lines].sort((a, b) => a.startTime - b.startTime);

  // Intro title card if there's breathing room at start
  const firstStart = lines[0]?.startTime ?? project.durationSec;
  if (firstStart >= 2.2 && currentTime < Math.min(firstStart - 0.5, 3.4)) {
    const fadeIn = easeOutCubic(clamp(currentTime / 0.5, 0, 1));
    const fadeOut = 1 - easeInCubic(clamp((currentTime - (Math.min(firstStart - 0.5, 3.4) - 0.6)) / 0.6, 0, 1));
    ctx.save();
    ctx.globalAlpha = clamp(fadeIn * fadeOut, 0, 1);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = style.activeColor;
    ctx.shadowColor = style.glowColor;
    ctx.shadowBlur = 18;
    ctx.font = `800 44px ${style.fontFamily}`;
    ctx.fillText(project.title, width / 2, height * 0.36);
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#E2E8F0';
    ctx.font = `500 24px Outfit, sans-serif`;
    ctx.fillText(project.artist, width / 2, height * 0.44);
    ctx.restore();
  }

  if (lines.length === 0) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(226, 232, 240, 0.65)';
    ctx.font = '600 22px Outfit, sans-serif';
    ctx.fillText('Collez des paroles dans le panneau de gauche pour commencer', width / 2, height / 2);
    ctx.restore();
    return;
  }

  const centerX = width / 2;
  const baseCenterY = (height * style.verticalPositionPct) / 100;
  const maxWidth = width * 0.84;

  // Countdown anchor right above the lyrics area
  const countdownAnchorY = clamp(baseCenterY - style.fontSize * 2.15, 56, height - 180);
  drawCountdownIndicator(ctx, currentTime, lines, centerX, countdownAnchorY, style);

  // Render lines according to selected layoutMode
  if (style.layoutMode === 'classic-2line' || style.layoutMode === 'duet-split') {
    const rowGap = style.fontSize * 1.95;
    const slotYs = [baseCenterY - rowGap / 2, baseCenterY + rowGap / 2];

    for (let slot = 0; slot < 2; slot++) {
      // Pick the best visible line assigned to this slot (even -> 0, odd -> 1)
      const candidates = lines
        .map((line, idx) => ({ line, idx }))
        .filter(({ line, idx }) => {
          if (idx % 2 !== slot) return false;
          return (
            currentTime >= line.startTime - style.preRollSec &&
            currentTime <= line.endTime + style.postRollSec
          );
        });

      if (candidates.length === 0) continue;
      // Prefer active > upcoming > sung
      const chosen =
        candidates.find(
          ({ line }) => currentTime >= line.startTime && currentTime <= line.endTime,
        ) ??
        candidates.find(({ line }) => currentTime < line.startTime) ??
        candidates[candidates.length - 1];

      const { line } = chosen;
      const isUpcoming = currentTime < line.startTime;
      const align =
        style.layoutMode === 'duet-split'
          ? line.singer === 'singer1'
            ? 'left'
            : line.singer === 'singer2'
              ? 'right'
              : 'center'
          : 'center';

      drawSingleLine({
        ctx,
        line,
        t: currentTime,
        centerX,
        centerY: slotYs[slot],
        maxWidth,
        scaleFactor: isUpcoming ? 0.92 : 1,
        badgeTag: isUpcoming ? 'À suivre' : null,
        align,
        style,
      });
    }
  } else if (style.layoutMode === 'focus-single') {
    let activeIdx = lines.findIndex(
      (l) => currentTime >= l.startTime && currentTime <= l.endTime,
    );
    if (activeIdx === -1) {
      activeIdx = lines.findIndex(
        (l) => currentTime >= l.startTime - style.preRollSec && currentTime < l.startTime,
      );
    }
    if (activeIdx === -1) {
      activeIdx = lines.findIndex(
        (l) => currentTime > l.endTime && currentTime <= l.endTime + style.postRollSec,
      );
    }

    if (activeIdx >= 0) {
      const mainLine = lines[activeIdx];
      const nextLine = lines[activeIdx + 1];

      drawSingleLine({
        ctx,
        line: mainLine,
        t: currentTime,
        centerX,
        centerY: baseCenterY - style.fontSize * 0.45,
        maxWidth,
        scaleFactor: 1.08,
        style,
      });

      if (nextLine && currentTime >= nextLine.startTime - style.preRollSec - 1.5) {
        drawSingleLine({
          ctx,
          line: nextLine,
          t: currentTime,
          centerX,
          centerY: baseCenterY + style.fontSize * 1.45,
          maxWidth,
          scaleFactor: 0.74,
          extraAlpha: 0.85,
          badgeTag: 'Plus tard',
          style,
        });
      }
    }
  } else {
    // 'teleprompter-scroll'
    let anchorIdx = lines.findIndex(
      (l) => currentTime >= l.startTime && currentTime <= l.endTime,
    );
    if (anchorIdx === -1) {
      anchorIdx = lines.findIndex((l) => currentTime < l.startTime);
    }
    if (anchorIdx === -1) {
      anchorIdx = lines.length - 1;
    }

    // Smoothly interpolate vertical scroll around transitions
    let smoothAnchor = anchorIdx;
    const anchorLine = lines[anchorIdx];
    const prevLine = lines[anchorIdx - 1];
    if (prevLine && currentTime < anchorLine.startTime && currentTime > prevLine.endTime) {
      const gap = Math.max(0.2, anchorLine.startTime - prevLine.endTime);
      const transDur = Math.min(0.45, gap);
      const transStart = anchorLine.startTime - transDur;
      if (currentTime < transStart) {
        smoothAnchor = anchorIdx - 1;
      } else {
        const p = easeOutCubic((currentTime - transStart) / transDur);
        smoothAnchor = anchorIdx - 1 + p;
      }
    }

    const stepY = style.fontSize * 1.65;
    for (let i = Math.max(0, anchorIdx - 2); i <= Math.min(lines.length - 1, anchorIdx + 2); i++) {
      const line = lines[i];
      if (
        currentTime < line.startTime - Math.max(style.preRollSec, 4.0) ||
        currentTime > line.endTime + Math.max(style.postRollSec, 1.4)
      ) {
        continue;
      }
      const dist = i - smoothAnchor;
      const y = baseCenterY + dist * stepY;
      if (y < 40 || y > height - 40) continue;

      const isCurrent = i === anchorIdx && currentTime >= line.startTime && currentTime <= line.endTime;
      const distScale = isCurrent ? 1.0 : Math.max(0.76, 1 - Math.abs(dist) * 0.14);
      const distAlpha = isCurrent ? 1 : Math.max(0.28, 1 - Math.abs(dist) * 0.25);

      drawSingleLine({
        ctx,
        line,
        t: currentTime,
        centerX,
        centerY: y,
        maxWidth,
        scaleFactor: distScale,
        extraAlpha: distAlpha,
        style,
      });
    }
  }
}
