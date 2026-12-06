const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const source = relative => fs.readFileSync(path.join(root, relative), "utf8");

function section(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  assert.notEqual(from, -1, `missing source section: ${start}`);
  assert.notEqual(to, -1, `missing source section end: ${end}`);
  return text.slice(from, to);
}

function queueHarness(playMode, random = () => 0) {
  const runtime = source("src/services/queue-runtime.js");
  const code = [
    `const playlist=[{id:8},{id:1},{id:0},{id:2},{id:9}];`,
    `let playQueue=[9,1],manualQueueActive=false,playingQueuedTrack=false,queueResumeIndex=null;`,
    `let currentIndex=0,pendingSelectionSource=null;const playModeValue=${JSON.stringify(playMode)};let playMode=playModeValue;`,
    `const loaded=[];function collectionTrackIndices(){return [1,2,3];}function collectionDisplayName(){return "Test";}`,
    `function tr(chinese,english){return english;}function showToast(){}function beginQueuedPlayback(){playingQueuedTrack=true;}`,
    `function loadTrack(index,autoplay){loaded.push({index,autoplay});currentIndex=index;}function renderMiniQueue(){}`,
    `Math.random=${random.toString()};`,
    section(runtime, "  function playCollectionNow(){", "\n  function setLibraryCollectionMode"),
    section(runtime, "  function takeNextQueuedIndex(){", "\n  function beginQueuedPlayback"),
    `globalThis.runCollection=playCollectionNow;globalThis.takeNext=takeNextQueuedIndex;globalThis.state=()=>({playQueue,manualQueueActive,playingQueuedTrack,pendingSelectionSource,currentIndex,loaded});`
  ].join("\n");
  const sandbox = {Math: Object.create(Math)};
  vm.runInNewContext(code, sandbox, {filename: "queue-runtime.js"});
  return sandbox;
}

function testCollectionConsumesSelectedTrackAndKeepsQueueMode() {
  const sequential = queueHarness("sequential");
  sequential.runCollection();
  const state = sequential.state();
  assert.deepEqual(Array.from(state.loaded, item => item.index), [1], "the selected first collection song starts immediately");
  assert.deepEqual(Array.from(state.playQueue), [9, 0, 2], "preexisting queue order is kept, selected track is consumed, and track id zero is retained");
  assert.deepEqual([sequential.takeNext(), sequential.takeNext(), sequential.takeNext()], [4, 2, 3], "sequential mode drains existing songs then remaining collection songs once");

  const shuffled = queueHarness("shuffle", () => 0.999);
  shuffled.runCollection();
  assert.deepEqual(Array.from(shuffled.state().playQueue), [9, 0, 2], "shuffle queue keeps existing songs and excludes the already playing first song");
  assert.deepEqual([shuffled.takeNext(), shuffled.takeNext()], [3, 2], "shuffle mode still chooses from the remaining queue randomly");
}

function testLegacyUndatedSecondsStayInAllTimeTotals() {
  const history = source("src/services/history-service.js");
  const code = [
    section(history, "  function sumSongInRange(", "\n  function sumPlayCountInRange"),
    section(history, "  function dayKeyInRange(", "\n  function sumPlayCountRange")
  ].join("\n");
  const sandbox = {};
  vm.runInNewContext(`${code}\nglobalThis.allTime=sumSongInRange;globalThis.songRange=sumSongRange;`, sandbox, {filename: "history-service.js"});

  const entry = {daily: {"2020-01-01": 30}, legacyUndatedSeconds: 90, totalSeconds: 120};
  assert.equal(sandbox.allTime(entry, Infinity, new Date("2020-01-01T12:00:00")), 120, "all-time total includes dated and legacy undated seconds");
  assert.equal(sandbox.songRange(entry, null), 120, "null range includes legacy undated seconds");
  assert.equal(sandbox.songRange({totalSeconds: 90}, null), 90, "unmigrated legacy totals remain visible");
  assert.equal(sandbox.songRange(entry), 120, "omitted range also means all time");
  assert.equal(sandbox.songRange(entry, {start: new Date("2020-01-01T00:00:00"), end: new Date("2020-01-02T00:00:00")}), 30, "finite calendar ranges remain limited to dated seconds");
}

function testNaturalEndPauseWaitsForEnded() {
  const playback = source("src/services/pip-runtime.js");
  assert.match(playback, /if\(d\.ended\|\|crossfading\)\{if\(d\.ended\)deferNativeEndPause\(d\);setPlaybackVisualState\(false\);syncTraditionalPiP\(\);return;\}/, "natural-end pause must defer state clearing until ended advances the queue");
}

function testNeuralFlowShuffleAvoidsWhiplashAndRespectsSkipRepulsion() {
  const genreSrc = source("src/data/genre-relations.js");
  const neuralSrc = source("src/services/neural-runtime.js");
  let seed = 42;
  const seededRandom = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
  const button = {style: {}, addEventListener() {}};
  const recommendList = {style: {}, innerHTML: "", insertAdjacentHTML() {}, querySelectorAll() { return []; }};
  const playlist = [
    {id: "eason-10", spectrumId: "eason-10", artist: "陈奕迅", title: "十年", album: "七", genre: "Mandopop", energy: 24, bpm: 72, bpmConfidence: 85, mood: "calm", year: "2003", mfcc: {mean: [-210, 82, 18, 12, 5, 3, 2, 1, 0, 0, 0, 0, 0], spectralCentroid: 0.16, spectralFlux: 0.14, dynamicRangeDb: 6.5, bassRatio: 0.25, midRatio: 0.58, highRatio: 0.17}},
    {id: "gaga-abra", spectrumId: "gaga-abra", artist: "Lady Gaga", title: "Abracadabra", album: "MAYHEM", genre: "Dance-Pop", energy: 92, bpm: 126, bpmConfidence: 95, mood: "intense", year: "2025", mfcc: {mean: [-45, 32, -28, 22, -16, 14, -10, 9, -7, 6, -5, 4, -3], spectralCentroid: 0.44, spectralFlux: 0.68, dynamicRangeDb: 1.8, bassRatio: 0.48, midRatio: 0.24, highRatio: 0.28}},
    {id: "mao-1", spectrumId: "mao-1", artist: "毛不易", title: "消愁", album: "平凡的一天", genre: "Mandopop", energy: 28, bpm: 76, bpmConfidence: 80, mood: "smooth", year: "2018", mfcc: {mean: [-198, 78, 15, 10, 4, 2, 1, 1, 0, 0, 0, 0, 0], spectralCentroid: 0.18, spectralFlux: 0.17, dynamicRangeDb: 6.1, bassRatio: 0.24, midRatio: 0.60, highRatio: 0.16}},
    {id: "xue-1", spectrumId: "xue-1", artist: "薛之谦", title: "演员", album: "绅士", genre: "Mandopop", energy: 31, bpm: 74, bpmConfidence: 82, mood: "smooth", year: "2015", mfcc: {mean: [-192, 74, 14, 11, 5, 3, 2, 1, 0, 0, 0, 0, 0], spectralCentroid: 0.19, spectralFlux: 0.19, dynamicRangeDb: 5.8, bassRatio: 0.26, midRatio: 0.56, highRatio: 0.18}},
    {id: "adele-1", spectrumId: "adele-1", artist: "Adele", title: "Someone Like You", album: "21", genre: "Soul", energy: 30, bpm: 68, bpmConfidence: 86, mood: "calm", year: "2011", mfcc: {mean: [-202, 80, 16, 13, 6, 3, 2, 1, 0, 0, 0, 0, 0], spectralCentroid: 0.17, spectralFlux: 0.15, dynamicRangeDb: 6.4, bassRatio: 0.22, midRatio: 0.62, highRatio: 0.16}},
    {id: "walker-1", spectrumId: "walker-1", artist: "Alan Walker", title: "Faded", album: "Different World", genre: "Dance", energy: 86, bpm: 128, bpmConfidence: 92, mood: "driving", year: "2018", mfcc: {mean: [-55, 36, -24, 18, -14, 12, -9, 7, -6, 5, -4, 3, -2], spectralCentroid: 0.41, spectralFlux: 0.62, dynamicRangeDb: 2.2, bassRatio: 0.45, midRatio: 0.27, highRatio: 0.28}},
    {id: "ed-1", spectrumId: "ed-1", artist: "Ed Sheeran", title: "Photograph", album: "x", genre: "Singer-Songwriter", energy: 46, bpm: 108, bpmConfidence: 80, mood: "balanced", year: "2014", mfcc: {mean: [-140, 62, 6, 8, 1, 1, 0, 0, 0, 0, 0, 0, 0], spectralCentroid: 0.24, spectralFlux: 0.28, dynamicRangeDb: 4.9, bassRatio: 0.29, midRatio: 0.50, highRatio: 0.21}},
    {id: "gaga-ballad", spectrumId: "gaga-ballad", artist: "Lady Gaga", title: "Always Remember Us This Way", album: "A Star Is Born", genre: "Dance-Pop", inferredGenre: "Ballad", energy: 34, bpm: 78, bpmConfidence: 78, mood: "smooth", year: "2018", mfcc: {mean: [-188, 72, 12, 10, 4, 2, 1, 1, 0, 0, 0, 0, 0], spectralCentroid: 0.20, spectralFlux: 0.18, dynamicRangeDb: 5.7, bassRatio: 0.24, midRatio: 0.58, highRatio: 0.18}}
  ];
  const mathProxy = Object.create(Math);
  mathProxy.random = seededRandom;
  const sandbox = {
    Array, Date, Map, Math: mathProxy, Number, Object, Promise, Set, String,
    console,
    GP: {utils: {clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v))}},
    GPDatabase: {async getBehaviorEvents() { return []; }, async saveUserModel() {}, async saveRecommendations() {}, async getUserModel() { return null; }, async addBehaviorEvent() {}},
    audio: {paused: true, ended: false, currentTime: 0, duration: 200, playbackRate: 1},
    playlist,
    currentIndex: 0,
    shuffleTimeline: [0],
    shuffleTimelineCursor: 0,
    trackKey: t => t.id,
    yieldToInputPriority: async () => {},
    performance: {now: () => 0},
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1,
    $: s => s === "#recommendList" ? recommendList : button,
    trackRowHTML: () => "", wireRows() {}, bindMicroMotion() {}, renderMiniQueue() {}, showToast() {},
    tr: (_zh, en) => en,
    takeNextQueuedIndex: () => null, beginQueuedPlayback() {}, loadTrack() {}, incrementPlayCount() {},
    playQueue: [], manualQueueActive: false, playingQueuedTrack: false, queueResumeIndex: null
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(`${genreSrc}\n${neuralSrc}\nglobalThis.__api={genreRelations:GP.genreRelations,weightedPickIndex,anchorFlowSession,updateFlowSession,recordBehaviorEvent,flowSession,setModel:m=>{neuralModel=m;}};`, sandbox, {filename: "neural-flow.js"});

  const api = sandbox.__api;
  assert.ok(api.genreRelations.similarity("Mandopop", "Dance-Pop") <= 0.30, "Mandopop and Dance-Pop must no longer collapse into the same Pop node");
  assert.ok(api.genreRelations.similarity("Mandopop", "Ballad") >= 0.80, "Mandopop and Ballad should stay strongly related");
  assert.equal(api.genreRelations.resolve("Music"), null, "Generic Music tag must not resolve to a specific genre");
  assert.equal(api.genreRelations.resolve("Dubstep")?.id, "electronic", "Dubstep must resolve to electronic, not reggae");
  assert.equal(api.genreRelations.resolve("Contemporary Classical")?.id, "classical", "Contemporary Classical must resolve to classical, not ballad");
  assert.equal(api.genreRelations.resolve("Chinese Folk")?.id, "folk", "Chinese Folk must resolve to folk");

  // Even when Abracadabra is heavily favored in Listening DNA, finishing 十年 must not cliff-jump into it.
  api.setModel({
    mature: true, confidence: 0.9,
    preference: {artist: {"Lady Gaga": 10, "Alan Walker": 8}, album: {"MAYHEM": 8}, genre: {"Dance-Pop": 10, "Dance": 8}, timeGenre: {}, bpm: 120, energy: 0.7, mfcc: []},
    lastPlayed: {}, trackEvidence: {}
  });
  api.anchorFlowSession(playlist[0], "manual");
  api.updateFlowSession("complete", playlist[0], {selectionSource: "shuffle"});

  let whiplashHits = 0, smoothHits = 0;
  for (let i = 0; i < 300; i++) {
    const pick = api.weightedPickIndex(0);
    if (pick === 1 || pick === 5) whiplashHits++;
    if (pick === 2 || pick === 3 || pick === 4 || pick === 7) smoothHits++;
  }
  assert.equal(whiplashHits, 0, "high-energy Dance-Pop/EDM must stay out of the immediate post-ballad Top-P corridor");
  assert.ok(smoothHits >= 250, `expected smooth ballad follow-ups to dominate, got ${smoothHits}/300`);

  // Early skip via recordBehaviorEvent must update flowSession SYNCHRONOUSLY before IndexedDB resolves.
  const tempBefore = api.flowSession.temperature;
  api.recordBehaviorEvent("skip", playlist[1], {progressRatio: 0.04});
  assert.equal(api.flowSession.repulsions.length, 1, "early skip must push a repulsion entry synchronously before DB await");
  assert.ok(api.flowSession.temperature > tempBefore, "early skip must raise sampling temperature synchronously");

  // Same-atmosphere cross-language bridge (十年 -> Adele Someone Like You) must not be penalized for language switch,
  // and a 30-song arc should be initialized with span 30 heading toward contrasting arousal.
  api.anchorFlowSession(playlist[0], "manual");
  assert.equal(api.flowSession.arc?.span, 30, "session atmosphere arc must span 30 songs");
  assert.ok(api.flowSession.arc.targetArousal > api.flowSession.arc.startArousal, "starting from a calm ballad must arc gradually upward");
  let crossLangBalladHits = 0;
  for (let i = 0; i < 300; i++) {
    if (api.weightedPickIndex(0) === 4) crossLangBalladHits++;
  }
  assert.ok(crossLangBalladHits >= 20, `expected same-atmosphere English ballad (Adele) to flow freely after 十年, got ${crossLangBalladHits}/300`);
}

function testCollectionShuffleAndTimelineRemapOnRemove() {
  const playback = source("src/services/playback-runtime.js");
  assert.match(playback, /if\(playMode === "shuffle" && overrideQueue\.length > 1\)\{ pendingSelectionSource="shuffle";loadTrack\(nextShuffleIndex\(currentIndex, overrideQueue\), true\); return; \}/, "nextTrack must shuffle within overrideQueue when shuffle mode is active");
  assert.match(playback, /function nextShuffleIndex\(baseIndex=currentIndex,pool=null\)/, "nextShuffleIndex must accept an optional pool for collection-scoped shuffle");

  const queueSrc = source("src/services/queue-runtime.js");
  const remapBlock = section(queueSrc, "    if(Array.isArray(shuffleTimeline)&&shuffleTimeline.length){", "\n    for(let i=playQueue.length-1");
  const sandbox = {idx: 1, shuffleTimeline: [0, 1, 3, 4], shuffleTimelineCursor: 2, shuffleHistory: []};
  vm.runInNewContext(remapBlock, sandbox);
  assert.deepEqual(Array.from(sandbox.shuffleTimeline), [0, 2, 3], "removing track 1 must drop index 1 and decrement indices > 1");
  assert.equal(sandbox.shuffleTimelineCursor, 1, "cursor must continue pointing at the same track (former index 3 -> now 2)");
}

async function testStartupManifestHydrationSkipsUnchangedAndImportsDiffOnly() {
  const libSrc = source("src/services/library-runtime.js");
  const hydrateSection = section(libSrc, "  function saveMusicManifestFromPlaylist(){", "\n  let metadataRescanRunning=false;");
  const files = [
    {name: "Eason - 10y.flac", type: "audio/flac", size: 30000, lastModified: 1000, webkitRelativePath: "Music/Eason - 10y.flac", gpUrl: "app://glassplayer/music/Eason%20-%2010y.flac"},
    {name: "Gaga - Abra.flac", type: "audio/flac", size: 40000, lastModified: 2000, webkitRelativePath: "Music/Gaga - Abra.flac", gpUrl: "app://glassplayer/music/Gaga%20-%20Abra.flac"},
    {name: "NewSong.flac", type: "audio/flac", size: 25000, lastModified: 3000, webkitRelativePath: "Music/NewSong.flac", gpUrl: "app://glassplayer/music/NewSong.flac"}
  ];
  const savedManifests = [];
  const addFilesCalls = [];
  const cachedRecords = [
    {contentKey: "k-10y", fileName: "Eason - 10y.flac", fileSize: 30000, fileLastModified: 1000, fileIdentity: "id-10y", metadata: {title: "十年", artist: "陈奕迅", duration: 205, genre: "Mandopop"}, technical: {}, analysis: {energy: 24, bpm: 72, spectrumStatus: "complete", spectrumVersion: "2.1.0"}},
    {contentKey: "k-abra", fileName: "Gaga - Abra.flac", fileSize: 40000, fileLastModified: 2000, fileIdentity: "id-abra", metadata: {title: "Abracadabra", artist: "Lady Gaga", duration: 220, genre: "Dance-Pop"}, technical: {}, analysis: {energy: 92, bpm: 126, spectrumStatus: "complete", spectrumVersion: "2.1.0"}}
  ];
  const makeSandbox = (manifest, inputFiles) => {
    const playlist = [];
    const sandbox = {
      Array, Date, Map, Math, Number, Object, Promise, Set, String, URL,
      GP_FEATURE_SCHEMA_VERSION: 2, GP_SPECTRUM_ALGORITHM_VERSION: "2.1.0",
      playlist, currentIndex: -1, playMode: "shuffle",
      reservedSongIdentities: new Set(), reservedAudioFingerprints: new Set(),
      glassAPI: {music: {
        get: async () => "D:\\Media\\Music",
        getManifest: async () => manifest,
        saveManifest: async payload => { savedManifests.push(payload); return true; }
      }},
      GPDatabase: {
        getAllTrackCaches: async () => cachedRecords,
        getAllTrackFeatures: async () => []
      },
      fileCacheIdentity: f => f.name.includes("10y") ? "id-10y" : f.name.includes("Abra") ? "id-abra" : "id-new",
      trackFromCache: (file, contentKey, url, rec) => ({id: contentKey, name: file.name, title: rec.metadata.title, artist: rec.metadata.artist, url, file, contentKey, genre: rec.metadata.genre, spectrumStatus: rec.analysis.spectrumStatus, spectrumVersion: rec.analysis.spectrumVersion}),
      applyPersistentTrackSnapshot() {},
      applySpectrumRecordToTrack() {},
      songIdentity: (a, t) => `${a}|${t}`,
      insertImportedTracksInLibrary: tracks => playlist.push(...tracks),
      invalidateHistoryTrackIndex() {},
      searchInputSafe: () => "",
      renderLibraryIncrementally: async () => {},
      loadTrack(idx) { sandbox.currentIndex = idx; },
      renderMiniQueue: async () => {},
      syncHistoryMetadataForPlaylist() {},
      persistHistoryStoreNow() {},
      refreshUserModel: async () => {},
      finalizeDailyMixForImport: async () => {},
      updateAmbient: async () => {},
      applyAdaptiveAccent: async () => {},
      updateTrackInfoCard() {},
      queueSpectrumAnalysis() {},
      addFiles: async (list, opts) => { addFilesCalls.push({names: list.map(f => f.name), opts}); }
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(`${hydrateSection}\nglobalThis.__hydrate=hydrateStartupLibrary;`, sandbox, {filename: "library-runtime.js"});
    return sandbox.__hydrate(inputFiles, {pickTrack: true}).then(() => sandbox);
  };

  // Case 1: All files match saved manifest -> zero addFiles calls, all hydrated instantly.
  const manifest = {
    version: 1, folder: "D:\\Media\\Music",
    entries: {
      "Music/Eason - 10y.flac": {size: 30000, lastModified: 1000, contentKey: "k-10y"},
      "Music/Gaga - Abra.flac": {size: 40000, lastModified: 2000, contentKey: "k-abra"}
    }
  };
  const sb1 = await makeSandbox(manifest, files.slice(0, 2));
  assert.equal(sb1.playlist.length, 2, "unchanged files must hydrate directly from manifest + cache");
  assert.equal(addFilesCalls.length, 0, "unchanged startup must not trigger addFiles or the import modal");

  // Case 2: 1 unchanged + 1 modified (size changed) + 1 new -> only modified & new go to addFiles with quiet:false.
  const modifiedGaga = {...files[1], size: 40500};
  const sb2 = await makeSandbox(manifest, [files[0], modifiedGaga, files[2]]);
  assert.equal(sb2.playlist.length, 1, "only the 1 unchanged track hydrates immediately");
  assert.equal(addFilesCalls.length, 1, "diff files must route through addFiles");
  assert.deepEqual(Array.from(addFilesCalls[0].names), ["Gaga - Abra.flac", "NewSong.flac"], "only modified and new files should be imported");
  assert.equal(addFilesCalls[0].opts.quiet, false, "diff import must show the manual-style loading screen");
  assert.ok(savedManifests.length >= 1, "manifest must be persisted after hydration");
}

(async () => {
  testCollectionConsumesSelectedTrackAndKeepsQueueMode();
  testLegacyUndatedSecondsStayInAllTimeTotals();
  testNaturalEndPauseWaitsForEnded();
  testNeuralFlowShuffleAvoidsWhiplashAndRespectsSkipRepulsion();
  testCollectionShuffleAndTimelineRemapOnRemove();
  await testStartupManifestHydrationSkipsUnchangedAndImportsDiffOnly();
  console.log("PASS service regression tests");
})().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
