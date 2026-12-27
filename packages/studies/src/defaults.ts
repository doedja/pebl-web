import type { StudyInfo } from './types.js';

export const STARTER_STUDIES: StudyInfo[] = [
  {
    id: 'starter-attention-rt',
    study_name: 'Attention & Reaction Time Battery',
    description:
      'Starter multi-stage protocol combining informed consent, Simple Reaction Time, Eriksen Flanker task, and post-task NASA-TLX workload assessment.',
    version: 1,
    created_date: '2026-05-01T09:00:00Z',
    modified_date: '2026-05-01T09:00:00Z',
    author: 'PEBL Web Starter',
    study_token: '',
    tests: [
      {
        test_name: 'srt',
        test_path: 'tests/srt',
        included: true,
        variants: [
          {
            id: 'quick-demo',
            name: 'Quick Demo (10 trials)',
            values: { blocks: 1, blocklength: 10, delayMin: 250, delayMax: 1500, delayStep: 250 },
          },
        ],
        lsl_enabled: false,
        lsl_stream_name: 'PEBL_SRT',
      },
      {
        test_name: 'flanker',
        test_path: 'tests/flanker',
        included: true,
        variants: [
          {
            id: 'quick-demo',
            name: 'Short Session',
            values: { numreps: 3, practicereps: 1, fixationtime: 400, timeout: 1000, iti: 500 },
          },
        ],
        lsl_enabled: false,
        lsl_stream_name: 'PEBL_Flanker',
      },
    ],
    chains: [
      {
        chain_name: 'main-session',
        description: 'Full attention session: Consent -> Simple RT -> Flanker -> NASA-TLX -> Completion',
        items: [
          {
            id: 'c1',
            item_type: 'instruction',
            title: 'Welcome to the Session',
            content:
              'This brief session takes approximately 3 minutes. You will complete two short reaction-time tasks followed by a brief workload questionnaire.\n\nEnsure you are in a quiet environment and ready to use your keyboard.',
          },
          {
            id: 'c2',
            item_type: 'consent',
            title: 'Informed Consent',
            scale_code: 'demo-nimh',
            language: 'en',
          },
          {
            id: 'c3',
            item_type: 'test',
            title: 'Simple Reaction Time',
            test_name: 'srt',
            param_variant: 'quick-demo',
            language: 'en',
          },
          {
            id: 'c4',
            item_type: 'test',
            title: 'Eriksen Flanker Task',
            test_name: 'flanker',
            param_variant: 'quick-demo',
            language: 'en',
          },
          {
            id: 'c5',
            item_type: 'scale',
            title: 'NASA Task Load Index',
            scale_code: 'tlx',
            language: 'en',
          },
          {
            id: 'c6',
            item_type: 'completion',
            title: 'Session Complete',
            content:
              'Thank you for participating. Your trial data and questionnaire responses have been saved to the local Data Workbench.',
          },
        ],
      },
    ],
  },
  {
    id: 'starter-executive-usability',
    study_name: 'Executive Function & Usability',
    description:
      'Compact executive control study pairing Color Stroop interference, Go/No-Go inhibition, and System Usability Scale (SUS).',
    version: 1,
    created_date: '2026-05-01T09:00:00Z',
    modified_date: '2026-05-01T09:00:00Z',
    author: 'PEBL Web Starter',
    study_token: '',
    tests: [
      {
        test_name: 'stroop-color',
        test_path: 'tests/stroop-color',
        included: true,
        variants: [
          {
            id: 'short',
            name: 'Short Run',
            values: {
              usepreset: 0,
              custompractrials: 2,
              customtrials: 6,
              practicethreshold: 0,
              maxpracticerounds: 1,
              GiveFeedback: 1,
            },
          },
        ],
      },
      {
        test_name: 'gonogo',
        test_path: 'tests/gonogo',
        included: true,
        variants: [
          {
            id: 'short',
            name: 'Short Run',
            values: { reps: 3, isi: 800 },
          },
        ],
      },
    ],
    chains: [
      {
        chain_name: 'exec-chain',
        description: 'Executive session with Stroop, Go/No-Go, and SUS survey',
        items: [
          {
            id: 'e1',
            item_type: 'consent',
            title: 'Informed Consent',
            scale_code: 'demo-nimh',
            language: 'en',
          },
          {
            id: 'e2',
            item_type: 'test',
            title: 'Color Stroop',
            test_name: 'stroop-color',
            param_variant: 'short',
            language: 'en',
          },
          {
            id: 'e3',
            item_type: 'test',
            title: 'Go/No-Go Task',
            test_name: 'gonogo',
            param_variant: 'short',
            language: 'en',
          },
          {
            id: 'e4',
            item_type: 'scale',
            title: 'System Usability Scale',
            scale_code: 'sus',
            language: 'en',
          },
          {
            id: 'e5',
            item_type: 'completion',
            title: 'Finished',
            content: 'Thank you for completing the Executive Function & Usability battery.',
          },
        ],
      },
    ],
  },
];
