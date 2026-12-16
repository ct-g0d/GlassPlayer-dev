'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function jsFilesIn(relDir) {
  const dir = path.join(ROOT, relDir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => path.join(relDir, f));
}

test('SOURCE_ORDER.txt lists existing, unique, non-ESM source fragments', () => {
  const entries = read('SOURCE_ORDER.txt')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  assert.ok(entries.length > 0, 'SOURCE_ORDER.txt must not be empty');
  assert.equal(new Set(entries).size, entries.length, 'SOURCE_ORDER.txt contains duplicate entries');

  for (const rel of entries) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `SOURCE_ORDER.txt references missing file: ${rel}`);
    const code = stripComments(read(rel));
    assert.doesNotMatch(code, /^\s*(?:import|export)\s/m, `${rel} must not use ES module syntax (file:// classic build)`);
  }
});

test('src/core stays pure: no DOM queries, storage, or Web Audio access', () => {
  for (const rel of jsFilesIn('src/core')) {
    const code = stripComments(read(rel));
    assert.doesNotMatch(
      code,
      /\b(?:indexedDB|localStorage|AudioContext|createBiquadFilter|createGain)\b|document\.querySelector|document\.getElementById/,
      `${rel} violates Core purity boundary`
    );
  }
});

test('src/ui never accesses IndexedDB or Web Audio nodes directly', () => {
  for (const rel of jsFilesIn('src/ui')) {
    const code = stripComments(read(rel));
    assert.doesNotMatch(
      code,
      /\b(?:indexedDB|createBiquadFilter|createGain)\b|new\s+(?:window\.)?AudioContext/,
      `${rel} violates UI boundary (must route through services/ports)`
    );
  }
});

test('src/engines never opens IndexedDB or localStorage directly', () => {
  for (const rel of jsFilesIn('src/engines')) {
    const code = stripComments(read(rel));
    assert.doesNotMatch(
      code,
      /\bindexedDB\.open\b|\blocalStorage\b/,
      `${rel} violates Engine boundary (must use storage adapter port)`
    );
  }
});

test('singleton runtime invariants hold in build/app.js and index.html', () => {
  const build = read('build/app.js');
  const index = read('index.html');

  assert.equal((build.match(/window\.GPModules\s*\?\?=/g) || []).length, 1, 'exactly one GPModules registry expected');
  assert.equal((build.match(/const deckA = new Audio\(\)/g) || []).length, 1, 'exactly one deckA expected');
  assert.equal((build.match(/const deckB = new Audio\(\)/g) || []).length, 1, 'exactly one deckB expected');
  assert.doesNotMatch(build, /\bwindow\.currentIndex\b/, 'legacy window.currentIndex global is forbidden');
  assert.doesNotMatch(index, /<script\s+src="\.\/app\.js"/, 'index.html must load build/app.js, never legacy root app.js');
  assert.match(index, /<script\s+src="\.\/build\/app\.js/, 'index.html must load ./build/app.js');
});

test('visual motion modules avoid fixed 60Hz setInterval frame loops', () => {
  const motionFiles = [
    'src/ui/shared-controls.js',
    'src/ui/player-visuals.js',
    'src/ui/changelog-view.js',
    'src/services/playback-runtime.js',
    'src/services/pip-runtime.js',
    'src/services/queue-runtime.js',
    'src/engines/spatial-engine.js'
  ];
  for (const rel of motionFiles) {
    const code = stripComments(read(rel));
    assert.doesNotMatch(code, /\bsetInterval\s*\(|1000\s*\/\s*60|16\.6(?:6+)?/, `${rel} must use rAF/CSS/WAAPI, not fixed 60Hz timers`);
  }
});
