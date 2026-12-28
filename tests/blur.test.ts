import { describe, expect, it } from 'vitest';
import { BLUR_LEVELS, blurRadiusForLevel } from '../src/media/backgroundBlur';

describe('camera background blur levels', () => {
  it('exposes off, light, and strong options', () => {
    expect(BLUR_LEVELS.map((level) => level.id)).toEqual(['off', 'light', 'strong']);
  });

  it('maps stronger levels to a larger blur radius', () => {
    expect(blurRadiusForLevel('off')).toBe(0);
    expect(blurRadiusForLevel('light')).toBeGreaterThan(0);
    expect(blurRadiusForLevel('strong')).toBeGreaterThan(blurRadiusForLevel('light'));
  });
});
