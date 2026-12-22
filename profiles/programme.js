import { TRACK_LABELS, classifyCourse } from '../shared/courses.js';

// Keep the existing reference scales and the editable percentage tables in sync.
export function withProgrammeRules(profile, trackColors) {
  const scale = profile.gradingScale;
  const tracks = Object.fromEntries(Object.entries(trackColors).map(([key, color]) => [key, {
    label: TRACK_LABELS[key], color, bonus: 0, defaultCredits: 1, includeInGpa: key !== 'ib_core',
  }]));
  const defaultGpaRules = {
    profileId: profile.id, name: scale.name + ' · 参考换算', maxGpa: scale.maxGpa,
    rounding: 'round', roundToIntegerAtHalf: false, precision: 2, gpaPrecision: 3,
    weightingMode: 'none', noBonusOnFail: true, capWeightedGpa: false,
    defaultTargetLabel: scale.defaultTargetLabel, tracks,
    excludePatterns: ['\\bPE\\b', '体育', 'Advisory', 'Homeroom', 'Self\\s*Study', 'Grade\\s*\\d+\\s*SS', 'Study\\s*Hall'],
    bands: scale.bands.map(({ label, min, gpa, color }) => ({
      label, minPercent: min, unweightedGpa: gpa, color, weightedByTrack: {},
    })),
    trackScales: {},
  };
  return { ...profile, defaultGpaRules, classifyCourse: (name) => classifyCourse(name, profile.id) };
}
