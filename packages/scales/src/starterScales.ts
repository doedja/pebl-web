import type { OpenScalePackage } from './types.js';

export const STARTER_SCALES: OpenScalePackage[] = [
  {
    definition: {
      scale_info: {
        name: 'Informed Consent Template (NIMH)',
        code: 'demo-nimh',
        abbreviation: 'Consent',
        description:
          'Standard research informed consent gate template aligned with PEBL 2.4 DEMO-NIMH consent workflow. Declining cleanly exits a study chain.',
        citation: 'PEBL 2.4 OpenScales Reference Template',
        license: 'CC0-1.0',
        version: '1.0',
        category: 'Consent',
      },
      questions: [
        {
          id: 'consent_1',
          type: 'consent',
          text_key: 'consent_body',
          required: true,
          accept_key: 'accept_label',
          decline_key: 'decline_label',
        },
      ],
    },
    translations: {
      en: {
        consent_body:
          'You are invited to participate in a browser-based cognitive research session.\n\nAll trial timing and responses are processed locally in your browser unless the study explicitly enables upload to a research server. Participation is voluntary, and you may withdraw at any time without penalty.\n\nBy selecting "I Consent & Continue", you confirm that you have read this information and agree to proceed.',
        accept_label: 'I Consent & Continue',
        decline_label: 'Decline & Exit Session',
      },
      es: {
        consent_body:
          'Le invitamos a participar en una sesion de investigacion cognitiva en el navegador.\n\nTodos los tiempos de respuesta y datos se procesan localmente en su navegador salvo que el estudio habilite la subida a un servidor de investigacion. La participacion es voluntaria y puede retirarse en cualquier momento.\n\nAl seleccionar "Acepto y continuar", confirma que ha leido esta informacion y desea continuar.',
        accept_label: 'Acepto y continuar',
        decline_label: 'Rechazar y salir',
      },
    },
  },
  {
    definition: {
      scale_info: {
        name: 'System Usability Scale',
        code: 'sus',
        abbreviation: 'SUS',
        description:
          'A reliable 10-item questionnaire for assessing perceived usability of software and experimental interfaces (0-100 composite score).',
        citation: 'Brooke, J. (1996). SUS: A quick and dirty usability scale.',
        license: 'Public Domain',
        version: '1.0',
        category: 'Usability',
      },
      likert_options: {
        points: 5,
        min: 1,
        max: 5,
        question_head: 'q_head',
        labels: ['l1', 'l2', 'l3', 'l4', 'l5'],
      },
      dimensions: [
        {
          id: 'SUS',
          name: 'System Usability Score (0-100)',
          abbreviation: 'SUS',
          scoring: 'sum',
          transform: 'sus_0_100',
        },
      ],
      questions: [
        { id: 'sus1', type: 'likert', text_key: 'q1', required: true, dimensions: ['SUS'] },
        { id: 'sus2', type: 'likert', text_key: 'q2', required: true, dimensions: ['SUS'], reverse: true },
        { id: 'sus3', type: 'likert', text_key: 'q3', required: true, dimensions: ['SUS'] },
        { id: 'sus4', type: 'likert', text_key: 'q4', required: true, dimensions: ['SUS'], reverse: true },
        { id: 'sus5', type: 'likert', text_key: 'q5', required: true, dimensions: ['SUS'] },
        { id: 'sus6', type: 'likert', text_key: 'q6', required: true, dimensions: ['SUS'], reverse: true },
        { id: 'sus7', type: 'likert', text_key: 'q7', required: true, dimensions: ['SUS'] },
        { id: 'sus8', type: 'likert', text_key: 'q8', required: true, dimensions: ['SUS'], reverse: true },
        { id: 'sus9', type: 'likert', text_key: 'q9', required: true, dimensions: ['SUS'] },
        { id: 'sus10', type: 'likert', text_key: 'q10', required: true, dimensions: ['SUS'], reverse: true },
      ],
    },
    translations: {
      en: {
        q_head: 'Indicate how strongly you agree or disagree with each statement.',
        l1: 'Strongly disagree',
        l2: 'Disagree',
        l3: 'Neutral',
        l4: 'Agree',
        l5: 'Strongly agree',
        q1: 'I think that I would like to use this system frequently.',
        q2: 'I found the system unnecessarily complex.',
        q3: 'I thought the system was easy to use.',
        q4: 'I think that I would need the support of a technical person to be able to use this system.',
        q5: 'I found the various functions in this system were well integrated.',
        q6: 'I thought there was too much inconsistency in this system.',
        q7: 'I would imagine that most people would learn to use this system very quickly.',
        q8: 'I found the system very cumbersome to use.',
        q9: 'I felt very confident using the system.',
        q10: 'I needed to learn a lot of things before I could get going with this system.',
      },
    },
  },
  {
    definition: {
      scale_info: {
        name: 'NASA Task Load Index',
        code: 'tlx',
        abbreviation: 'NASA-TLX',
        description:
          'Six-dimension subjective workload assessment measuring mental, physical, and temporal demand, performance, effort, and frustration.',
        citation: 'Hart, S. G., & Staveland, L. E. (1988). Development of NASA-TLX.',
        license: 'Public Domain',
        version: '1.0',
        category: 'Workload',
      },
      dimensions: [
        { id: 'RTLX', name: 'Raw Mean Workload (0-100)', abbreviation: 'RTLX', scoring: 'mean' },
      ],
      questions: [
        { id: 'tlx_mental', type: 'vas', text_key: 'mental', min: 0, max: 100, step: 5, required: true, labels: ['low', 'high'], dimensions: ['RTLX'] },
        { id: 'tlx_physical', type: 'vas', text_key: 'physical', min: 0, max: 100, step: 5, required: true, labels: ['low', 'high'], dimensions: ['RTLX'] },
        { id: 'tlx_temporal', type: 'vas', text_key: 'temporal', min: 0, max: 100, step: 5, required: true, labels: ['low', 'high'], dimensions: ['RTLX'] },
        { id: 'tlx_performance', type: 'vas', text_key: 'performance', min: 0, max: 100, step: 5, required: true, labels: ['perf_low', 'perf_high'], dimensions: ['RTLX'] },
        { id: 'tlx_effort', type: 'vas', text_key: 'effort', min: 0, max: 100, step: 5, required: true, labels: ['low', 'high'], dimensions: ['RTLX'] },
        { id: 'tlx_frustration', type: 'vas', text_key: 'frustration', min: 0, max: 100, step: 5, required: true, labels: ['low', 'high'], dimensions: ['RTLX'] },
      ],
    },
    translations: {
      en: {
        low: 'Very Low',
        high: 'Very High',
        perf_low: 'Perfect',
        perf_high: 'Failure',
        mental: 'Mental Demand: How mentally demanding was the task?',
        physical: 'Physical Demand: How physically demanding was the task?',
        temporal: 'Temporal Demand: How hurried or rushed was the pace of the task?',
        performance: 'Performance: How successful were you in accomplishing what you were asked to do?',
        effort: 'Effort: How hard did you have to work to accomplish your level of performance?',
        frustration: 'Frustration: How insecure, discouraged, irritated, stressed, and annoyed were you?',
      },
    },
  },
  {
    definition: {
      scale_info: {
        name: 'Short Grit Scale (Grit-S)',
        code: 'grit',
        abbreviation: 'Grit-S',
        description:
          '8-item measure of trait-level perseverance and passion for long-term goals across Consistency of Interest and Perseverance of Effort subscales.',
        citation: 'Duckworth, A. L., & Quinn, P. D. (2009). Development and validation of the Short Grit Scale.',
        license: 'Research Use',
        version: '1.0',
        category: 'Personality',
      },
      likert_options: {
        points: 5,
        min: 1,
        max: 5,
        question_head: 'q_head',
        labels: ['l1', 'l2', 'l3', 'l4', 'l5'],
      },
      dimensions: [
        { id: 'COI', name: 'Consistency of Interest', abbreviation: 'COI', scoring: 'mean' },
        { id: 'POE', name: 'Perseverance of Effort', abbreviation: 'POE', scoring: 'mean' },
      ],
      computed: [{ id: 'GRIT_TOTAL', name: 'Overall Grit Score', expression: 'mean(COI, POE)' }],
      questions: [
        { id: 'g1', type: 'likert', text_key: 'q1', required: true, dimensions: ['COI'], reverse: true },
        { id: 'g2', type: 'likert', text_key: 'q2', required: true, dimensions: ['POE'] },
        { id: 'g3', type: 'likert', text_key: 'q3', required: true, dimensions: ['COI'], reverse: true },
        { id: 'g4', type: 'likert', text_key: 'q4', required: true, dimensions: ['POE'] },
        { id: 'g5', type: 'likert', text_key: 'q5', required: true, dimensions: ['COI'], reverse: true },
        { id: 'g6', type: 'likert', text_key: 'q6', required: true, dimensions: ['POE'] },
        { id: 'g7', type: 'likert', text_key: 'q7', required: true, dimensions: ['COI'], reverse: true },
        { id: 'g8', type: 'likert', text_key: 'q8', required: true, dimensions: ['POE'] },
      ],
    },
    translations: {
      en: {
        q_head: 'Please respond honestly to each statement about how you approach long-term goals.',
        l1: 'Not like me at all',
        l2: 'Not much like me',
        l3: 'Somewhat like me',
        l4: 'Mostly like me',
        l5: 'Very much like me',
        q1: 'New ideas and projects sometimes distract me from previous ones.',
        q2: 'Setbacks do not discourage me.',
        q3: 'I have been obsessed with a certain idea or project for a short time but later lost interest.',
        q4: 'I am a hard worker.',
        q5: 'I often set a goal but later choose to pursue a different one.',
        q6: 'I have difficulty maintaining my focus on projects that take more than a few months to complete.',
        q7: 'I finish whatever I begin.',
        q8: 'I am diligent.',
      },
    },
  },
  {
    definition: {
      scale_info: {
        name: 'Perceived Stress Scale (PSS-10)',
        code: 'pss10',
        abbreviation: 'PSS-10',
        description:
          'Classic 10-item psychological instrument measuring the degree to which situations in life during the past month are appraised as stressful (0-40 sum score).',
        citation: 'Cohen, S., Kamarck, T., & Mermelstein, R. (1983). A global measure of perceived stress.',
        license: 'Research Use',
        version: '1.0',
        category: 'Clinical / Health',
      },
      likert_options: {
        points: 5,
        min: 0,
        max: 4,
        question_head: 'q_head',
        labels: ['l0', 'l1', 'l2', 'l3', 'l4'],
      },
      dimensions: [
        { id: 'PSS', name: 'Total Perceived Stress (0-40)', abbreviation: 'PSS', scoring: 'sum' },
      ],
      questions: [
        { id: 'p1', type: 'likert', text_key: 'q1', required: true, dimensions: ['PSS'] },
        { id: 'p2', type: 'likert', text_key: 'q2', required: true, dimensions: ['PSS'] },
        { id: 'p3', type: 'likert', text_key: 'q3', required: true, dimensions: ['PSS'] },
        { id: 'p4', type: 'likert', text_key: 'q4', required: true, dimensions: ['PSS'], reverse: true },
        { id: 'p5', type: 'likert', text_key: 'q5', required: true, dimensions: ['PSS'], reverse: true },
        { id: 'p6', type: 'likert', text_key: 'q6', required: true, dimensions: ['PSS'] },
        { id: 'p7', type: 'likert', text_key: 'q7', required: true, dimensions: ['PSS'], reverse: true },
        { id: 'p8', type: 'likert', text_key: 'q8', required: true, dimensions: ['PSS'], reverse: true },
        { id: 'p9', type: 'likert', text_key: 'q9', required: true, dimensions: ['PSS'] },
        { id: 'p10', type: 'likert', text_key: 'q10', required: true, dimensions: ['PSS'] },
      ],
    },
    translations: {
      en: {
        q_head: 'In the last month, how often have you experienced the following?',
        l0: 'Never',
        l1: 'Almost never',
        l2: 'Sometimes',
        l3: 'Fairly often',
        l4: 'Very often',
        q1: 'Been upset because of something that happened unexpectedly?',
        q2: 'Felt that you were unable to control the important things in your life?',
        q3: 'Felt nervous and stressed?',
        q4: 'Felt confident about your ability to handle your personal problems?',
        q5: 'Felt that things were going your way?',
        q6: 'Found that you could not cope with all the things that you had to do?',
        q7: 'Been able to control irritations in your life?',
        q8: 'Felt that you were on top of things?',
        q9: 'Been angered because of things that were outside of your control?',
        q10: 'Felt difficulties were piling up so high that you could not overcome them?',
      },
    },
  },
];
