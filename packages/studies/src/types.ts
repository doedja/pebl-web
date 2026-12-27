import type { OpenScalePackage } from '@pebl-web/scales';

export interface ParameterVariant {
  id: string;
  name: string;
  values: Record<string, string | number | boolean>;
}

export interface StudyTestEntry {
  test_name: string;
  test_path: string;
  included: boolean;
  variants: ParameterVariant[];
  lsl_enabled?: boolean;
  lsl_stream_name?: string;
}

export type ChainItemType = 'instruction' | 'consent' | 'test' | 'scale' | 'completion';

export interface ChainItem {
  id: string;
  item_type: ChainItemType;
  title: string;
  content?: string;
  test_name?: string;
  scale_code?: string;
  param_variant?: string;
  language?: string;
  lsl_enabled?: boolean;
  lsl_stream_name?: string;
}

export interface ChainDefinition {
  chain_name: string;
  description: string;
  items: ChainItem[];
}

export interface HubUploadConfig {
  enabled: boolean;
  study_id?: string;
  study_name?: string;
  hub_url: string;
  upload_token: string;
  auto_upload: boolean;
  require_subject_code: boolean;
  data_patterns?: string[];
}

export interface StudyInfo {
  id: string;
  study_name: string;
  description: string;
  version: number;
  created_date: string;
  modified_date: string;
  author: string;
  study_token: string;
  tests: StudyTestEntry[];
  chains: ChainDefinition[];
  scales?: OpenScalePackage[];
  upload?: HubUploadConfig;
}
