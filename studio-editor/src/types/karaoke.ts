export type SingerRole = 'solo' | 'singer1' | 'singer2' | 'both';

export type VocalIntent = 'normal' | 'powerful' | 'soft' | 'sustained' | 'fast';

export type LayoutMode =
  | 'classic-2line'
  | 'teleprompter-scroll'
  | 'focus-single'
  | 'duet-split';

export type EntryAnimation = 'fade' | 'slide-up' | 'pop' | 'curtain' | 'instant';

export type ExitAnimation =
  | 'fade'
  | 'float-up'
  | 'shrink-blur'
  | 'swipe-left'
  | 'word-vanish'
  | 'instant';

export type GuideMode =
  | 'wipe'
  | 'bouncing-ball'
  | 'word-pop'
  | 'laser-underline'
  | 'wipe-and-ball';

export type CountdownMode = 'dots' | 'numbers' | 'bar' | 'none';

export interface KaraokeWord {
  id: string;
  text: string;
  startTime: number;
  endTime: number;
}

export interface KaraokeLine {
  id: string;
  words: KaraokeWord[];
  singer: SingerRole;
  intent: VocalIntent;
  startTime: number;
  endTime: number;
}

export interface BackgroundSlide {
  id: string;
  name: string;
  dataUrl: string;
  startTime: number;
  endTime: number;
  kenBurns: boolean;
}

export interface KaraokeStyleConfig {
  layoutMode: LayoutMode;
  entryAnimation: EntryAnimation;
  entryDurationMs: number;
  exitAnimation: ExitAnimation;
  exitDurationMs: number;

  preRollSec: number;
  postRollSec: number;

  guideMode: GuideMode;
  countdownMode: CountdownMode;
  countdownGapSec: number;
  showDurationBar: boolean;
  showIntentBadges: boolean;

  upcomingColor: string;
  upcomingLineOpacity: number;
  upcomingWordOpacity: number;

  activeColor: string;
  singer1Color: string;
  singer2Color: string;
  bothColor: string;

  sungColor: string;
  sungWordOpacity: number;

  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  letterSpacing: number;

  strokeColor: string;
  strokeWidth: number;
  glowColor: string;
  glowIntensity: number;

  boxBgColor: string;
  boxBgOpacity: number;

  bgDimOpacity: number;
  bgBlurPx: number;
  verticalPositionPct: number;
  showSafeArea: boolean;
}

export interface MaintenanceNote {
  id: string;
  createdAt: string;
  timestampSec?: number;
  message: string;
  resolved: boolean;
}

export interface ProjectRevision {
  id: string;
  createdAt: string;
  label: string;
  linesSnapshot: KaraokeLine[];
  styleSnapshot: KaraokeStyleConfig;
}

export type ProjectStatus = 'draft' | 'needs-fix' | 'ready';

export interface KaraokeProject {
  id: string;
  title: string;
  artist: string;
  createdAt: string;
  updatedAt: string;
  durationSec: number;
  mediaType: 'video' | 'audio-images' | 'demo-synth';
  mediaFileName?: string;
  videoBlobId?: string;
  audioBlobId?: string;
  instrumentalBlobId?: string;
  vocalsBlobId?: string;
  vocalGuideVolume?: number;
  aiGenerated?: boolean;
  slides: BackgroundSlide[];
  lines: KaraokeLine[];
  style: KaraokeStyleConfig;
  status: ProjectStatus;
  notes: MaintenanceNote[];
  revisions: ProjectRevision[];
}

export interface KaraokePlaylist {
  id: string;
  name: string;
  description: string;
  color: string;
  createdAt: string;
  projectIds: string[];
  intermissionSec: number;
}

export interface DiagnosticIssue {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  lineIndex?: number;
}

export interface ProjectDiagnostic {
  score: number;
  issues: DiagnosticIssue[];
  unsyncedWordsCount: number;
  overlapsCount: number;
  longLinesCount: number;
  openNotesCount: number;
}
