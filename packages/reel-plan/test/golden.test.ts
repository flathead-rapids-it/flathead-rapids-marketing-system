import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { plan } from '../src';
import { makeGrid, slideshow, video } from './helpers';

const grid = makeGrid({ drops: [8_000] });

// One golden JSON per style and kind. Run with UPDATE_GOLDEN=1 to rewrite them, then read the diff.
const dir = join(__dirname, 'golden');
const cases = {
  'slideshow-calm': () => slideshow('calm', {}, grid),
  'slideshow-punchy': () => slideshow('punchy', { length: { target_ms: 24_000 } }, grid),
  'slideshow-hype': () => slideshow('hype', { length: { target_ms: 20_000 } }, grid),
  'video-calm': () => video('calm', {}, grid),
  'video-punchy': () => video('punchy', {}, grid),
  'video-hype': () => video('hype', {}, grid),
};

describe('golden plans', () => {
  for (const [name, make] of Object.entries(cases)) {
    it(name, () => {
      const got = plan(make());
      const file = join(dir, `${name}.json`);
      if (process.env.UPDATE_GOLDEN || !existsSync(file)) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, JSON.stringify(got, null, 2) + '\n');
      }
      expect(got).toEqual(JSON.parse(readFileSync(file, 'utf8')));
      expect(got.errors).toEqual([]);
    });
  }
});
