import { describe, expect, it } from 'vitest';
import { ASSESSMENT_DECISIONS, ASSESSMENT_DECISION_LABELS, EVIDENCE_PREFIX_SOURCES } from '@mp/shared';

describe('strategise vocabulary', () => {
  it('links every evidence prefix the strategy engine can cite back to the stage it came from', () => {
    for (const prefix of ['E', 'F', 'N', 'K', 'T', 'R', 'A', 'W', 'P']) {
      expect(EVIDENCE_PREFIX_SOURCES[prefix], prefix).toMatchObject({ label: expect.any(String), href: expect.stringMatching(/^\//) });
    }
  });

  it('has a plain-language label for every assessment decision', () => {
    for (const d of ASSESSMENT_DECISIONS) expect(ASSESSMENT_DECISION_LABELS[d].length).toBeGreaterThan(3);
  });
});
