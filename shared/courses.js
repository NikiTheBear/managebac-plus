// The collector can identify explicit programme markers without knowing the
// student's settings. The workbench supplies the fallback for unmarked names.
export const TRACK_LABELS = {
  ap: 'AP', preap: 'PreAP', dd: 'DD', cncc: 'CNCC',
  alevel: 'A-Level', as: 'AS', igcse: 'IGCSE',
  ib_hl: 'IB HL', ib_sl: 'IB SL', ib_dp: 'IB DP', ib_core: 'IB 核心',
};

export function classifyCourse(rawName = '', profileId = '', knownCode = '') {
  const clean = String(rawName || '').replace(/\s+/g, ' ').trim();
  const codePattern = /\s*[-–—]\s*((?:[A-Z]{2,8}|A2)\d+[A-Z0-9]*)\b/i;
  const gradePattern = /\s*\((?:Grade|Year)\s*(\d+)\)/i;
  const code = (clean.match(codePattern)?.[1] || String(knownCode || '')).toUpperCase();
  const grade = clean.match(gradePattern)?.[1];
  const displayName = clean.replace(codePattern, '').replace(gradePattern, '')
    .replace(/^([A-Za-z]+)\s+\1\s+/i, '$1 ').trim() || clean;
  const name = displayName.replace(/[‐‑–—]/g, '-').replace(/_/g, ' ');
  const ibCode = /^(?:IB|DP|HL|SL)/.test(code);
  let track;
  if (/\b(?:TOK|CAS|EE|Theory of Knowledge|Extended Essay|Creativity,? Action,? (?:and )?Service|Creativity,? Activity,? (?:and )?Service)\b|知识论|拓展论文/i.test(name)
    || (ibCode && /(?:TOK|CAS|EE)\d*$/.test(code))) {
    track = 'ib_core';
  } else if (/\b(?:(?:IBDP|IB|DP)[ -]?)?(?:HL[12]?|Higher Level)\b/i.test(name) || (ibCode && /HL/.test(code))) {
    track = 'ib_hl';
  } else if (/\b(?:(?:IBDP|IB|DP)[ -]?)?(?:SL[12]?|Standard Level)\b/i.test(name) || (ibCode && /SL/.test(code))) {
    track = 'ib_sl';
  } else if (/\b(?:IB(?:[ -]?DP)?|DP)(?:[12]|1[012])?\b/i.test(name) || ibCode) {
    track = 'ib_dp';
  } else if (/\b(?:I?GCSE|IG)\b/i.test(name) || /^(?:I?GCSE|IG)/.test(code)) {
    track = 'igcse';
  } else if (/\b(?:I?AS[ -]?Level|IAS)\b/i.test(name) || /\bAS(?:1[012])?\b(?!\s+(?:A|AN|THE)\b)/.test(name)
    || /^(?:IAS|AS)\d/.test(code)) {
    track = 'as';
  } else if (/\b(?:I?A[ -]?Levels?|IAL|AL(?:1[012])?|A2)\b/i.test(name) || /^(?:IAL|AL|A2)/.test(code)) {
    track = 'alevel';
  } else if (/\bPre[- ]?AP\b/i.test(name)) {
    track = 'preap';
  } else if (/^AP/.test(code) || /\bAP\b/i.test(name)) {
    track = 'ap';
  } else if (/^DD/.test(code)) {
    track = 'dd';
  } else if (/^CNCC/.test(code)) {
    track = 'cncc';
  }
  const explicit = Boolean(track);
  track ||= profileId === 'ibdp-newui' ? 'ib_dp' : profileId === 'alevel-classic' ? 'alevel' : 'cncc';
  return {
    displayName, code, gradeLevel: grade ? 'G' + grade : '',
    track, trackLabel: TRACK_LABELS[track], explicit, defaultBonus: 0,
    includeInGpa: track !== 'ib_core' && !/\bPE\b|Physical Education|体育|Self\s*Study|Grade\s*\d+\s*SS|Study\s*Hall/i.test(name),
  };
}

export function resolveCourse(course, profileId) {
  const meta = classifyCourse(course.rawName || course.name, profileId, course.code);
  // Earlier collectors sent CNCC for every unrecognised class. A fallback
  // assigned by a previous programme must also follow a programme change.
  const inferred = !meta.explicit && (!course.track || course.track === 'cncc' || course.trackInferred === true);
  return { ...meta, track: meta.explicit || inferred ? meta.track : course.track, inferred };
}

export function courseTrack(course, profileId) {
  return resolveCourse(course, profileId).track;
}
