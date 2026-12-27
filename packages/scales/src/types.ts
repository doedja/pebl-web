export type ScaleQuestionType =
  | 'likert'
  | 'multi'
  | 'multiselect'
  | 'vas'
  | 'short'
  | 'long'
  | 'inst'
  | 'consent';

export interface ScaleInfo {
  name: string;
  code: string;
  abbreviation?: string;
  description: string;
  citation?: string;
  license?: string;
  version: string;
  url?: string;
  category?: string;
}

export interface ScaleParameterDef {
  type: 'boolean' | 'number' | 'string';
  default: boolean | number | string;
  description: string;
}

export interface ScaleLikertOptions {
  points: number;
  min?: number; // default: -1 => auto (0..1 for 2 pts, 1..N for >=3)
  max?: number;
  question_head?: string; // translation key
  labels: string[]; // translation keys
}

export interface ScaleDimension {
  id: string;
  name: string;
  abbreviation?: string;
  description?: string;
  scoring?: 'mean' | 'sum' | 'min' | 'max' | 'count';
  transform?: 'none' | 'sus_0_100' | 'percent';
  enabled_param?: string | null;
}

export interface ScaleShowIf {
  question_id: string;
  equals?: string | number | boolean;
  not_equals?: string | number | boolean;
  gt?: number;
  lt?: number;
}

export interface ScaleQuestion {
  id: string;
  type: ScaleQuestionType;
  text_key: string; // references translation dictionary
  description_key?: string;
  required?: boolean;
  dimensions?: string[];
  reverse?: boolean;
  // Override range for likert / vas
  points?: number;
  min?: number;
  max?: number;
  step?: number;
  labels?: string[]; // translation keys (for likert/multi/multiselect or vas [left, right])
  options?: Array<{ value: string | number; label_key: string }>;
  // Consent gate
  accept_key?: string;
  decline_key?: string;
  show_if?: ScaleShowIf;
}

export interface ScaleComputedVar {
  id: string;
  name: string;
  expression: string; // e.g. "mean(COI, POE)" or "(total - 10) * 2.5"
}

export interface ScaleDefinition {
  scale_info: ScaleInfo;
  parameters?: Record<string, ScaleParameterDef>;
  likert_options?: ScaleLikertOptions;
  dimensions?: ScaleDimension[];
  questions: ScaleQuestion[];
  computed?: ScaleComputedVar[];
}

export interface ScaleTranslation {
  lang: string;
  strings: Record<string, string>;
}

export interface OpenScalePackage {
  definition: ScaleDefinition;
  translations: Record<string, Record<string, string>>; // lang -> key -> text
}

export type ScaleResponseValue = string | number | string[] | boolean | null;

export interface ScaleSubmission {
  id: string;
  scaleCode: string;
  scaleName: string;
  subjectNum: string;
  language: string;
  completedAt: string;
  durationMs: number;
  declined?: boolean;
  responses: Record<string, ScaleResponseValue>;
  scores: ScaleScoreResult;
}

export interface ScaleDimensionScore {
  id: string;
  name: string;
  abbreviation?: string;
  rawSum: number;
  mean: number;
  transformedScore: number;
  itemCount: number;
  answeredCount: number;
}

export interface ScaleScoreResult {
  dimensions: Record<string, ScaleDimensionScore>;
  itemScores: Record<string, number>;
  computed: Record<string, number>;
  totalSum: number;
  totalMean: number;
  scoringErrors?: string[];
}
