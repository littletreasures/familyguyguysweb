export const GLOSSARY_TAGS = [
  'General',
  'Dud/Stud/Pud',
  "Gagger's Gold",
  'Structurehead Cap',
  'Oof of the Ep',
  'Stewie Gay Watch',
  'Lore',
  'Continuity Error',
  'Mentat Moment',
  'Chubtext',
] as const;

export type GlossaryTag = (typeof GLOSSARY_TAGS)[number];

export const CORE_HOSTS = ['Jason', 'Collin', 'Tyler'] as const;
export type CoreHost = (typeof CORE_HOSTS)[number];

export type PrepEpisodeStatus = 'open' | 'locked' | 'recorded' | 'archived';

export interface PlotAct {
  title: string;
  start_sec: number;
  end_sec: number;
  summary_md: string;
}

export interface PrepEpisode {
  id: string;
  code: string;
  title: string;
  air_date: string | null;
  writers: string | null;
  recording_at: string | null;
  imessage_chat_key: string;
  guest_name: string | null;
  vtt_raw: string;
  plot_acts_json: PlotAct[];
  status: PrepEpisodeStatus;
  created_at?: string;
  updated_at?: string;
}

export interface PrepEpisodeInput {
  id?: string | null;
  code: string;
  title: string;
  air_date?: string | null;
  writers?: string | null;
  recording_at?: string | null;
  imessage_chat_key?: string;
  guest_name?: string | null;
  vtt_raw?: string;
  plot_acts_json?: PlotAct[];
  status?: PrepEpisodeStatus;
}

export interface PrepClip {
  id: string;
  episode_id: string;
  submitter_name: string;
  timestamp_sec: number;
  timestamp_display: string;
  title: string;
  context_note: string;
  glossary_tag: string;
  hide_tag_from_others: boolean;
  is_active: boolean;
  is_backup: boolean;
  created_at: string;
}

export interface PrepClipInput {
  episode_id: string;
  submitter_name: string;
  timestamp_sec: number;
  timestamp_display: string;
  title: string;
  context_note?: string;
  glossary_tag?: string;
  hide_tag_from_others?: boolean;
  is_active?: boolean;
  is_backup?: boolean;
}

export interface VttCue {
  index: number;
  startSec: number;
  endSec: number;
  timestampDisplay: string;
  text: string;
}

export interface VttSearchResult {
  cue: VttCue;
  before: VttCue[];
  after: VttCue[];
  suggestedTitle: string;
  score: number;
}

export interface SelectedTranscriptCue {
  timestampSec: number;
  timestampDisplay: string;
  suggestedTitle: string;
  matchedLine: string;
}

export interface OverlapInfo {
  otherClipId: string;
  otherSubmitter: string;
  otherTitle: string;
  otherTimestampSec: number;
  diffSec: number;
  isBothActive: boolean;
}

export interface ParsedObsidianCue {
  submitter_name: string;
  timestamp_sec: number;
  timestamp_display: string;
  title: string;
  context_note: string;
  glossary_tag: GlossaryTag;
  hide_tag_from_others: boolean;
  is_active: boolean;
  is_backup: boolean;
}

export interface SameHostDuplicateInfo {
  otherClipId: string;
  otherTitle: string;
  otherTimestampSec: number;
  otherIsActive: boolean;
  diffSec: number;
}

export interface SubmitWarningResult {
  sameHostDuplicates: PrepClip[];
  activeConflictsForBackup: PrepClip[];
}

export interface ActBucket {
  actIndex: number;
  act: PlotAct;
  clips: PrepClip[];
}

export interface HostCountEntry {
  name: string;
  active: number;
  backup: number;
  total: number;
  isCoreHost: boolean;
}

export interface HostCountSummary {
  totalActive: number;
  totalBackup: number;
  totalAll: number;
  hosts: HostCountEntry[];
  summaryLine: string;
}

export type PrepViewMode = 'hub' | 'submit' | 'dashboard';

export interface PrepRouteParams {
  view: PrepViewMode;
  code: string | null;
  isGuest: boolean;
}
