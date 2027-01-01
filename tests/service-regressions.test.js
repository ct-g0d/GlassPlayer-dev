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
  assert.equal(addFilesCalls[0].opts.quiet, true, "diff import must run quietly in the background without blocking startup");
  assert.ok(savedManifests.length >= 1, "manifest must be persisted after hydration");
}

function testImportRunsWithoutBlockingModalAndSerifAvoidsSimSun() {
  const libSrc = source("src/services/library-runtime.js");
  assert.doesNotMatch(libSrc, /Updating the Resonance Boost user model/, "import progress modal copy must not appear during imports");
  assert.doesNotMatch(libSrc, /rescanModalMode="importRunning"/, "imports must not open the blocking rescan modal");

  const settingsSrc = source("src/ui/settings-view.js");
  assert.doesNotMatch(settingsSrc, /importDone|importError/, "import Done/Error modal states and Enter shortcut must be removed");
  assert.match(settingsSrc, /GP_FONT_SERIF_STACKS[\s\S]*Noto Serif SC[\s\S]*STSong/, "serif fallback must prioritize vector CJK serif fonts");
  assert.doesNotMatch(settingsSrc, /GP_FONT_SERIF_STACKS[\s\S]*SimSun/, "serif fallback must not fall back to pixelated SimSun bitmaps");
}

function testHistoryNameSyncUnifiesAndPreservesDistinctTracks() {
  const history = source("src/services/history-service.js");
  const shared = source("src/ui/shared-controls.js");
  const code = [
    section(shared, "  function parseName(", "\n  function escapeHtml"),
    section(shared, "  function trackKey(", "\n  function todayKey"),
    section(history, "  let historyStoreCache=null", "\n  function flushHistory")
  ].join("\n");

  const initialStore = {
    songs: {
      // Case 1: Both canonical gpsid (stale name) AND legacy artist||title entry (substring artist + undated totalSeconds)
      "gpsid:v1:gem-fullstop": {
        artist: "G.E.M. 鄧紫棋",
        title: "句号 - Full Stop",
        playCount: 2,
        totalSeconds: 460,
        daily: {"2026-08-01": 460},
        dailyPlays: {"2026-08-01": 2},
        identity: {spectrumId: "gpsid:v1:gem-fullstop", artistAliases: ["G.E.M. 鄧紫棋"], titleAliases: ["句号 - Full Stop"]}
      },
      "G.E.M.||句号 - Full Stop": {
        artist: "G.E.M.",
        title: "句号 - Full Stop",
        playCount: 1,
        totalSeconds: 290
      },
      // Case 2: Legacy cross-script artist rename ("Eason Chan" -> "陈奕迅") with unique title alongside gpsid
      "gpsid:v1:eason-transfer": {
        artist: "陳奕迅",
        title: "愛情轉移",
        playCount: 3,
        totalSeconds: 780,
        daily: {"2026-08-02": 780},
        dailyPlays: {"2026-08-02": 3}
      },
      "Eason Chan||愛情轉移": {
        artist: "Eason Chan",
        title: "愛情轉移",
        playCount: 2,
        totalSeconds: 520,
        daily: {"2026-07-08": 520}
      },
      // Case 3: Migrated legacyContentKey + stale title
      "gpsid:v1:old-key": {
        artist: "David Tao",
        title: "普通朋友 - Regular friends",
        playCount: 4,
        totalSeconds: 1000,
        daily: {"2026-07-09": 1000},
        dailyPlays: {"2026-07-09": 4}
      },
      // Case 4: Distinct versions of the same song in playlist MUST stay separate
      "gpsid:v1:shots-orig": {
        artist: "Imagine Dragons",
        title: "Shots",
        playCount: 5,
        totalSeconds: 1100,
        daily: {"2026-08-03": 1100},
        dailyPlays: {"2026-08-03": 5}
      },
      "gpsid:v1:shots-remix": {
        artist: "Imagine Dragons",
        title: "Shots (Broiler Remix) (feat. Broiler)",
        playCount: 3,
        totalSeconds: 650,
        daily: {"2026-08-04": 650},
        dailyPlays: {"2026-08-04": 3}
      },
      // Case 5: Ambiguous legacy title shared by two different artists MUST NOT falsely merge
      "Unknown||Happier": {
        artist: "Some Cover Artist",
        title: "Happier",
        playCount: 1,
        totalSeconds: 200,
        daily: {"2026-07-10": 200}
      },
      "gpsid:v1:happier-m": {
        artist: "Marshmello",
        title: "Happier",
        playCount: 2,
        totalSeconds: 420,
        daily: {"2026-08-05": 420},
        dailyPlays: {"2026-08-05": 2}
      },
      "gpsid:v1:happier-e": {
        artist: "Ed Sheeran",
        title: "Happier",
        playCount: 2,
        totalSeconds: 410,
        daily: {"2026-08-06": 410},
        dailyPlays: {"2026-08-06": 2}
      }
    },
    daily: {}
  };

  let persistedRaw = JSON.stringify(initialStore);
  let persistedCount = 0;
  let invalidated = 0;
  const playlist = [
    {
      spectrumId: "gpsid:v1:gem-fullstop",
      artist: "邓紫棋",
      title: "句号",
      album: "摩天动物园",
      genre: "Mandopop",
      duration: 234,
      name: "邓紫棋 - 句号.flac",
      identityLinks: {artistAliases: ["G.E.M. 鄧紫棋", "邓紫棋"], titleAliases: ["句号 - Full Stop", "句号"]},
      metadataVersions: {before: {metadata: {artist: "G.E.M. 鄧紫棋", title: "句号 - Full Stop"}}}
    },
    {
      spectrumId: "gpsid:v1:eason-transfer",
      artist: "陈奕迅",
      title: "愛情轉移",
      album: "认了吧",
      genre: "Mandopop",
      duration: 260,
      name: "陈奕迅 - 愛情轉移.flac"
    },
    {
      spectrumId: "gpsid:v1:new-key",
      legacyContentKeys: ["gpsid:v1:old-key"],
      artist: "陶喆",
      title: "普通朋友",
      album: "I'm O.K.",
      genre: "R&B",
      duration: 255,
      name: "陶喆 - 普通朋友.flac"
    },
    {spectrumId: "gpsid:v1:shots-orig", artist: "Imagine Dragons", title: "Shots", duration: 232, name: "Imagine Dragons - Shots.flac"},
    {spectrumId: "gpsid:v1:shots-remix", artist: "Imagine Dragons", title: "Shots (Broiler Remix) (feat. Broiler)", duration: 191, name: "Imagine Dragons - Shots (Broiler Remix) (feat. Broiler).flac"},
    {spectrumId: "gpsid:v1:happier-m", artist: "Marshmello", title: "Happier", duration: 214, name: "Marshmello - Happier.flac"},
    {spectrumId: "gpsid:v1:happier-e", artist: "Ed Sheeran", title: "Happier", duration: 207, name: "Ed Sheeran - Happier.flac"}
  ];

  const sandbox = {
    Array, Date, Map, Math, Number, Object, Set, String, JSON,
    window: {},
    clearTimeout() {}, setTimeout: () => 1,
    GPBrowserStorage: {
      getLocal: () => persistedRaw,
      setLocal: (_k, v) => { persistedRaw = v; persistedCount++; }
    },
    historyRenderedSignatures: new Map(),
    scheduleVisibleHistoryRefresh() {},
    invalidateHistoryTrackIndex() { invalidated++; },
    scheduleHistoryRender() {},
    $: () => null,
    playlist
  };
  vm.runInNewContext(`${code}\nglobalThis.sync=syncHistoryMetadataForPlaylist;`, sandbox, {filename: "history-sync.js"});

  sandbox.sync();
  const synced = JSON.parse(persistedRaw);

  assert.equal(persistedCount, 1, "sync must persist unified history immediately");
  assert.equal(invalidated, 1, "sync must invalidate the history track index");

  // Case 1: merged and renamed to unified name, preserving undated legacy seconds
  assert.equal(synced.songs["G.E.M.||句号 - Full Stop"], undefined, "legacy duplicate key must be merged and removed");
  assert.equal(synced.songs["gpsid:v1:gem-fullstop"].artist, "邓紫棋");
  assert.equal(synced.songs["gpsid:v1:gem-fullstop"].title, "句号");
  assert.equal(synced.songs["gpsid:v1:gem-fullstop"].playCount, 3);
  assert.equal(synced.songs["gpsid:v1:gem-fullstop"].totalSeconds, 750);
  assert.equal(synced.songs["gpsid:v1:gem-fullstop"].legacyUndatedSeconds, 290, "undated legacy seconds must survive merge");

  // Case 2: cross-script legacy artist merged into canonical gpsid and renamed
  assert.equal(synced.songs["Eason Chan||愛情轉移"], undefined, "cross-script legacy entry with unique title must merge");
  assert.equal(synced.songs["gpsid:v1:eason-transfer"].artist, "陈奕迅");
  assert.equal(synced.songs["gpsid:v1:eason-transfer"].playCount, 5);
  assert.equal(synced.songs["gpsid:v1:eason-transfer"].daily["2026-07-08"], 520);
  assert.equal(synced.songs["gpsid:v1:eason-transfer"].daily["2026-08-02"], 780);

  // Case 3: legacyContentKey migrated to new key and unified name
  assert.equal(synced.songs["gpsid:v1:old-key"], undefined, "old contentKey must migrate to new key");
  assert.equal(synced.songs["gpsid:v1:new-key"].artist, "陶喆");
  assert.equal(synced.songs["gpsid:v1:new-key"].title, "普通朋友");
  assert.equal(synced.songs["gpsid:v1:new-key"].playCount, 4);

  // Case 4: distinct versions remain intact and unmerged
  assert.equal(synced.songs["gpsid:v1:shots-orig"].playCount, 5);
  assert.equal(synced.songs["gpsid:v1:shots-remix"].playCount, 3);

  // Case 5: ambiguous legacy title does NOT merge into either Happier track
  assert.ok(synced.songs["Unknown||Happier"], "ambiguous legacy entry must not be merged into an unrelated artist");
  assert.equal(synced.songs["gpsid:v1:happier-m"].playCount, 2);
  assert.equal(synced.songs["gpsid:v1:happier-e"].playCount, 2);

  // Case 6: Future rename workflow — Traditional file played under old gpsid, then renamed/re-tagged to Simplified with new gpsid
  const renameStore = {
    songs: {
      "gpsid:v1:old-bike": {
        artist: "陳奕迅",
        title: "單車",
        duration: 212,
        playCount: 5,
        totalSeconds: 1200,
        daily: {"2026-12-30": 1200},
        dailyPlays: {"2026-12-30": 5}
      },
      "gpsid:v1:new-bike": {
        artist: "陈奕迅",
        title: "单车",
        duration: 212,
        playCount: 2,
        totalSeconds: 600,
        daily: {"2026-12-31": 600},
        dailyPlays: {"2026-12-31": 2}
      },
      "gpsid:v1:old-tao": {
        artist: "David Tao",
        title: "普通朋友 - Regular friends",
        duration: 255,
        playCount: 3,
        totalSeconds: 765,
        daily: {"2026-12-30": 765},
        dailyPlays: {"2026-12-30": 3}
      },
      "gpsid:v1:lxl-gem": {
        artist: "G.E.M. 鄧紫棋",
        title: "李香蘭",
        duration: 280,
        playCount: 1,
        totalSeconds: 280,
        daily: {"2026-12-30": 280},
        dailyPlays: {"2026-12-30": 1}
      },
      "gpsid:v1:lxl-jacky": {
        artist: "Jacky Cheung",
        title: "李香蘭",
        duration: 396,
        playCount: 2,
        totalSeconds: 792,
        daily: {"2026-12-30": 792},
        dailyPlays: {"2026-12-30": 2}
      }
    },
    daily: {}
  };
  let renamePersisted = JSON.stringify(renameStore);
  const renameSandbox = {
    Array, Date, Map, Math, Number, Object, Set, String, JSON,
    window: {},
    clearTimeout() {}, setTimeout: () => 1,
    GPBrowserStorage: {
      getLocal: () => renamePersisted,
      setLocal: (_k, v) => { renamePersisted = v; }
    },
    historyRenderedSignatures: new Map(),
    scheduleVisibleHistoryRefresh() {},
    invalidateHistoryTrackIndex() {},
    scheduleHistoryRender() {},
    $: () => null,
    playlist: [
      {spectrumId: "gpsid:v1:new-bike", artist: "陈奕迅", title: "单车", duration: 212, name: "陈奕迅 - 单车.flac"},
      {spectrumId: "gpsid:v1:new-tao", artist: "陶喆", title: "普通朋友", duration: 255, name: "陶喆 - 普通朋友.flac"},
      {spectrumId: "gpsid:v1:lxl-gem-new", artist: "邓紫棋", title: "李香兰", duration: 280, name: "邓紫棋 - 李香兰.flac"},
      {spectrumId: "gpsid:v1:lxl-jacky-new", artist: "张学友", title: "李香兰", duration: 396, name: "张学友 - 李香兰.flac"}
    ]
  };
  vm.runInNewContext(`${code}\nglobalThis.sync=syncHistoryMetadataForPlaylist;`, renameSandbox, {filename: "history-rename-sync.js"});
  renameSandbox.sync();
  const unified = JSON.parse(renamePersisted);
  assert.equal(unified.songs["gpsid:v1:old-bike"], undefined, "orphaned Traditional gpsid must merge into renamed Simplified gpsid");
  assert.equal(unified.songs["gpsid:v1:new-bike"].artist, "陈奕迅");
  assert.equal(unified.songs["gpsid:v1:new-bike"].title, "单车");
  assert.equal(unified.songs["gpsid:v1:new-bike"].totalSeconds, 1800);
  assert.equal(unified.songs["gpsid:v1:new-bike"].playCount, 7);
  assert.equal(unified.songs["gpsid:v1:old-tao"], undefined, "English artist + subtitle gpsid must merge into Simplified track");
  assert.equal(unified.songs["gpsid:v1:new-tao"].artist, "陶喆");
  assert.equal(unified.songs["gpsid:v1:new-tao"].totalSeconds, 765);
  assert.equal(unified.songs["gpsid:v1:lxl-gem-new"].totalSeconds, 280, "G.E.M. cover of 李香兰 merges only into 邓紫棋");
  assert.equal(unified.songs["gpsid:v1:lxl-jacky-new"].totalSeconds, 792, "Jacky Cheung cover of 李香兰 merges only into 张学友");
}

function testHistoryCompareLabelFollowsSelectedRange() {
  const html = source("index.html");
  assert.match(html, /id="historyCompareLabel"/, "history comparison card label must have a targetable id");

  const history = source("src/services/history-service.js");
  const code = [
    section(history, "  const HISTORY_COMPARE_LABELS=", "\n  function renderHistoryComparison"),
    section(history, "  function renderHistoryComparison(", "\n  function renderHistoryRanking"),
    section(history, "  function calendarHistoryRange(", "\n  function sumPlayCountRange"),
    section(history, "  const historyRenderedSignatures=", "\n  let historyModeRenderFrame=")
  ].join("\n");

  const labelEl = {textContent: "昨日对比", dataset: {}};
  const compareEl = {textContent: "", innerHTML: "", className: ""};
  const statNumberEl = {textContent: ""};
  const topSongEl = {textContent: ""};
  const topArtistEl = {textContent: ""};
  const topListEl = {innerHTML: "", dataset: {}};
  let activeRange = "day";
  const sandbox = {
    Array, Date, Map, Math, Number, Object, Set, String,
    uiLanguage: "en",
    historyStoreRevision: 1,
    lastVisibleHistoryRefreshAt: 0,
    playlist: [],
    GP: {
      i18n: {
        setText(el, zh, en) {
          el.dataset.trZh = zh;
          el.dataset.trEn = en;
          el.textContent = sandbox.uiLanguage === "zh" ? zh : en;
        }
      }
    },
    tr: (zh, en) => sandbox.uiLanguage === "zh" ? zh : en,
    fmtDuration: sec => `${Math.round(sec)}s`,
    loadHistoryStore: () => ({songs: {}, daily: {"2026-11-10": 600, "2026-12-10": 900}}),
    sumSongInRange: () => 0,
    renderHistoryRanking() {},
    setBatchedScrollHTML() {},
    updateGlider() {},
    requestAnimationFrame: () => 1,
    $: sel => ({
      "#historyCompareLabel": labelEl,
      "#historyCompare": compareEl,
      "#statNumber": statNumberEl,
      "#historyStatTopSong": topSongEl,
      "#historyStatTopArtist": topArtistEl,
      "#topList": topListEl,
      "#historyModeSeg button.active": {dataset: {historyMode: "time"}},
      "#rangeSeg button.active": {dataset: {r: activeRange}},
      ".view.active": {dataset: {view: "history"}}
    })[sel] || null,
    $$: () => []
  };
  vm.runInNewContext(`${code}\nglobalThis.renderHistory=renderHistory;globalThis.setChosen=()=>{historyOpeningRangeChosen=true;};`, sandbox, {filename: "history-range-label.js"});
  sandbox.setChosen();

  const expected = {
    day: ["昨日对比", "Compared with Yesterday"],
    week: ["上周对比", "Compared with Last Week"],
    month: ["上月对比", "Compared with Last Month"],
    year: ["去年对比", "Compared with Last Year"],
    all: ["累计趋势", "Overall Trend"]
  };
  for (const [range, [zh, en]] of Object.entries(expected)) {
    activeRange = range;
    sandbox.uiLanguage = "en";
    sandbox.renderHistory();
    assert.equal(labelEl.textContent, en, `EN label for ${range} must match selected range`);
    assert.equal(labelEl.dataset.trZh, zh);
    assert.equal(labelEl.dataset.trEn, en);

    sandbox.uiLanguage = "zh";
    sandbox.renderHistory();
    assert.equal(labelEl.textContent, zh, `ZH label for ${range} must match selected range`);
  }
}

async function testStudyModeIsolationAndInterDefault() {
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.match(indexHtml, /<option value="Inter, 'Segoe UI', Arial, sans-serif" selected>Inter<\/option>/, "Inter should be selected by default in fontSelect");
  assert.match(indexHtml, /class="window-controls"[\s\S]*id="studyModeBtn"[\s\S]*<nav class="sidebar glass">/, "Study Mode toggle button must sit in #appShell top-right outside the cards");
  assert.match(indexHtml, /data-history-mode="study"/, "index.html must include Study Mode segment in Listening History");
  assert.match(indexHtml, /id="launchModeSeg"[\s\S]*data-launch-mode="normal" class="active"[\s\S]*data-launch-mode="study"/, "Settings launch mode must default to normal, never study");

  // Verify settings default font selection prefers Inter and launchMode defaults to normal
  const settingsSrc = source("src/ui/settings-view.js");
  assert.match(settingsSrc, /primaryStackFamily\(option\.value\)==="Inter"/, "Default font helper must select Inter");
  assert.match(settingsSrc, /launchMode=p\.launchMode==="study"\?"study":"normal"/, "Launch mode must default to normal unless explicitly saved as study");
  const appCss = fs.readFileSync(path.join(root, "app.css"), "utf8");
  assert.match(appCss, /\.study-mode-toggle\{\s*position:absolute;\s*top:6px;\s*right:12px;/, "Study Mode button must be positioned at top-right outside panels");
  assert.match(appCss, /\.nav-item\.is-disabled,\.panel-tabs button\.is-disabled/, "Both Library nav and Recommendations tab must grey out cleanly when disabled");
  assert.match(appCss, /\[data-theme="light"\] .*\.history-range-seg/, "History range selector must keep frosted contrast in Light mode");
  assert.match(appCss, /\.history-stat-song\{\s*color:var\(--favorite-answer-contrast/, "Most Played Song must use readable adaptive contrast variable");

  assert.match(indexHtml, /id="studyModeBtn"[^>]*aria-keyshortcuts="Control\+Shift\+S"/, "Study Mode button must advertise Control+Shift+S");
  // Verify Ctrl+Shift+S toggles Study Mode everywhere, Ctrl+S focuses/blurs Library search in normal mode,
  // and Study Mode blocks library/search shortcuts while keeping transport hotkeys enabled
  const queueSrc = source("src/services/queue-runtime.js");
  let keyListener = null;
  let toggledStudy = 0;
  let switchedViews = [];
  let enqueued = 0;
  let searchFocused = 0, searchSelected = 0, searchBlurred = 0;
  const searchEl = {
    focus() { searchFocused++; shortcutSandbox.document.activeElement = searchEl; },
    select() { searchSelected++; },
    blur() { searchBlurred++; shortcutSandbox.document.activeElement = null; }
  };
  const activeViewEl = { dataset: { view: "library" } };
  const shortcutSection = queueSrc.slice(queueSrc.indexOf("  const VIEW_SHORTCUTS="));
  const shortcutSandbox = {
    studyModeActive: true,
    rescanModalMode: "closed",
    $: sel => sel === ".view.active" ? activeViewEl : sel === "#search" ? searchEl : null,
    switchPrimaryView: v => switchedViews.push(v),
    searchInputSafe: () => "song",
    rankedLibrarySearch: () => ({ indices: [0] }),
    collectionTrackIndices: () => [0],
    enqueueSearchResults: () => { enqueued++; },
    enqueueTrack: () => { enqueued++; },
    window: { GP: { commands: { toggleStudyMode: () => { toggledStudy++; } } } },
    document: { activeElement: null, addEventListener: (ev, fn) => { if (ev === "keydown") keyListener = fn; } }
  };
  vm.runInNewContext(shortcutSection, shortcutSandbox);
  keyListener({ ctrlKey: true, shiftKey: false, key: "s", preventDefault() {} });
  keyListener({ ctrlKey: true, shiftKey: true, key: "S", preventDefault() {} });
  keyListener({ ctrlKey: true, shiftKey: false, key: "2", preventDefault() {} });
  keyListener({ ctrlKey: true, shiftKey: false, key: "a", preventDefault() {} });
  keyListener({ ctrlKey: true, shiftKey: false, key: "3", preventDefault() {} });
  assert.equal(toggledStudy, 1, "Ctrl+Shift+S must toggle Study Mode");
  assert.equal(searchFocused, 0, "Ctrl+S must stay disabled in Study Mode");
  assert.deepEqual(switchedViews, ["history"], "Ctrl+2 must stay disabled in Study Mode while Ctrl+3 remains active");
  assert.equal(enqueued, 0, "Library search shortcuts must stay disabled in Study Mode");
  shortcutSandbox.studyModeActive = false;
  activeViewEl.dataset.view = "player";
  keyListener({ ctrlKey: true, shiftKey: false, key: "s", preventDefault() {} });
  assert.equal(searchFocused, 0, "Ctrl+S must not focus search outside Library view");
  keyListener({ ctrlKey: true, shiftKey: true, key: "s", preventDefault() {} });
  assert.equal(toggledStudy, 2, "Ctrl+Shift+S must toggle Study Mode from normal mode in any view");
  activeViewEl.dataset.view = "library";
  keyListener({ ctrlKey: true, shiftKey: false, key: "s", preventDefault() {} });
  assert.equal(searchFocused, 1, "Ctrl+S must focus search bar in Library view");
  assert.equal(searchSelected, 1, "Ctrl+S must select existing text in search bar");
  keyListener({ ctrlKey: true, shiftKey: false, key: "s", preventDefault() {} });
  assert.equal(searchBlurred, 1, "Ctrl+S again must blur search bar when already focused");
  assert.doesNotMatch(source("src/services/pip-runtime.js"), /studyModeActive/, "F9/F10/F11/Space transport shortcuts must stay unrestricted in Study Mode");

  // 1. file-adapter study folder contract
  let studyFactory = null;
  const adapterSandbox = {
    location: { origin: "app://glassplayer" },
    globalThis: { glassAPI: { study: { choose: async () => "D:\\StudyAudio", scan: async () => ({ path: "D:\\StudyAudio", name: "StudyAudio", files: [{ rel: "Session 01.opus", name: "Session 01.opus", size: 1200, lastModified: 100 }] }) } } },
    GPModules: { register: (_name, fn) => { studyFactory = fn; } },
    AbortError: Error
  };
  vm.runInNewContext(source("src/adapters/browser/file-adapter.js"), adapterSandbox);
  const adapter = studyFactory({ storage: {} });
  assert.equal(adapter.hasNativeStudyFolder(), true);
  const studyFiles = await adapter.restoreRememberedStudyFolder();
  assert.equal(studyFiles.length, 1);
  assert.equal(studyFiles[0].gpUrl, "app://glassplayer/study/Session%2001.opus");

  // 2. Fast Study track builder (~80 hours = 1,600 tracks without blocking)
  const libSrc = source("src/services/library-runtime.js");
  const startBuild = libSrc.indexOf("  async function buildStudyTracksFromFiles(");
  const endBuild = libSrc.indexOf("  async function hydrateStartupLibrary(");
  const libSandbox = {
    idCounter: 0,
    tr: (zh) => zh,
    parseName: (name) => ({ artist: "Study", title: name.replace(/\.[^/.]+$/, "") }),
    yieldToInputPriority: async () => {}
  };
  vm.runInNewContext(libSrc.slice(startBuild, endBuild), libSandbox);
  const mockLargeFolder = Array.from({ length: 1600 }, (_, i) => ({
    name: `LoFi Focus Track ${i + 1}.mp3`,
    webkitRelativePath: `StudyFolder/LoFi Focus Track ${i + 1}.mp3`,
    gpUrl: `app://glassplayer/study/LoFi%20Focus%20Track%20${i + 1}.mp3`
  }));
  const builtStudyTracks = await libSandbox.buildStudyTracksFromFiles(mockLargeFolder);
  assert.equal(builtStudyTracks.length, 1600);
  assert.equal(builtStudyTracks[0].isStudyTrack, true);
  assert.equal(builtStudyTracks[0].duration, 0);

  // 3. History isolation & Study duration rendering
  const historySource = source("src/services/history-service.js");
  const flushBlockStart = historySource.indexOf("  function flushHistory(");
  const flushBlockEnd = historySource.indexOf("  function sumSongInRange(");
  const studyRenderStart = historySource.indexOf("  function formatPeriodComparison(");
  const studyRenderEnd = historySource.indexOf("  function renderListeningData(");
  let storedHistory = null;
  let renderedStudyHtml = "";
  const historySandbox = {
    playlist: [{ id: 1, title: "Pomodoro Drift", artist: "Calm" }],
    currentIndex: 0,
    listeningKey: "Calm||Pomodoro Drift",
    lastTimeMark: 10,
    studyModeActive: true,
    uiLanguage: "en",
    audio: { currentTime: 14 },
    tr: (_zh, en) => en,
    todayKey: () => "2026-12-18",
    historyDay: (offset) => new Date(Date.UTC(2026, 11, 18 - offset)),
    fmtDuration: (sec) => `${Math.round(sec)}s`,
    escapeHtml: (s) => String(s),
    calendarHistoryRange: () => ({ start: new Date("2026-12-18T00:00:00Z"), end: new Date("2026-12-19T00:00:00Z") }),
    sumDailyRange: (daily, range) => Object.entries(daily || {}).reduce((s, [k, v]) => s + (!range || k === "2026-12-18" ? v : 0), 0),
    dayKeyInRange: (k, r) => !r || k === "2026-12-18",
    monotoneCurvePath: () => "M0 0 L10 0",
    HISTORY_COMPARE_LABELS: { day: ["昨日对比", "Compared with Yesterday"] },
    $: (sel) => sel === "#studyHistoryShell" ? { id: "studyHistoryShell" } : null,
    setBatchedScrollHTML: (_el, html) => { renderedStudyHtml = html; },
    loadHistoryStore: () => storedHistory || { songs: {}, daily: {} },
    ensureSongEntry: () => { throw new Error("Study Mode must not create song history entries"); },
    saveHistoryStore: (s) => { storedHistory = s; },
    trackKey: (t) => `${t.artist}||${t.title}`
  };
  vm.runInNewContext(`${historySource.slice(flushBlockStart, flushBlockEnd)}\n${historySource.slice(studyRenderStart, studyRenderEnd)}`, historySandbox);
  historySandbox.flushHistory(true);
  historySandbox.incrementPlayCount();
  assert.equal(Object.keys(storedHistory.songs || {}).length, 0, "Study Mode must never write songs history");
  assert.equal(Object.keys(storedHistory.daily || {}).length, 0, "Study Mode must never write normal daily listening history");
  assert.equal(storedHistory.study.totalSeconds, 4, "Study Mode must record elapsed duration in store.study");
  assert.equal(storedHistory.study.daily["2026-12-18"], 4);
  historySandbox.renderStudyHistory(storedHistory, "day");
  assert.match(renderedStudyHtml, /studyStatNumber[^>]*>4s</, "Study history pane must render total study duration");
  assert.doesNotMatch(renderedStudyHtml, /Pomodoro Drift/, "Study history pane must not list track names");

  // 4. Neural runtime isolation & uniform shuffle in Study Mode
  const neuralSrc = source("src/services/neural-runtime.js");
  let recordedDbEvents = 0;
  const pickStart = neuralSrc.indexOf("  function weightedPickIndex(");
  const pickEnd = neuralSrc.indexOf("\n  function ", pickStart + 30);
  const behaviorStart = neuralSrc.indexOf("  async function recordBehaviorEvent(");
  const behaviorEnd = neuralSrc.indexOf("  function mapAdd(");
  const neuralSandbox = {
    studyModeActive: true,
    playlist: [{ id: 1 }, { id: 2 }, { id: 3 }],
    uniformPick: (arr) => arr[arr.length - 1],
    GPDatabase: { addBehaviorEvent: async () => { recordedDbEvents++; } },
    trackFeatureSnapshot: () => ({ spectrumId: "sp-1" })
  };
  vm.runInNewContext(`${neuralSrc.slice(behaviorStart, behaviorEnd)}\n${neuralSrc.slice(pickStart, pickEnd)}`, neuralSandbox);
  assert.equal(await neuralSandbox.recordBehaviorEvent("complete", { id: 1 }), null);
  assert.equal(recordedDbEvents, 0, "Study Mode must not emit Resonance Boost behavior events");
  assert.equal(neuralSandbox.weightedPickIndex(0), 2, "Study Mode must shuffle uniformly without neural scoring");
}

async function testPlayAudioDoesNotSkipPausedMidSongWhenQueued() {
  const playback = source("src/services/playback-runtime.js");
  const playSection = section(playback, "  function playAudio(){", "\n  function pauseAudio(){");
  const loaded = [];
  let tookQueue = 0;
  let audioPlayCalls = 0;
  const deck = {
    src: "app://glassplayer/music/a.flac",
    paused: true,
    ended: false,
    currentTime: 92.4,
    play() { audioPlayCalls++; this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; }
  };
  const sandbox = {
    playlist: [{ id: 1, title: "A" }, { id: 2, title: "B" }],
    playQueue: [2],
    currentIndex: 0,
    playMode: "sequential",
    manualQueueActive: true,
    playingQueuedTrack: false,
    pendingSelectionSource: null,
    pendingAutoPlayOnReady: false,
    playbackIntentToken: 0,
    pendingPlayToken: 0,
    wantsPlayback: false,
    pauseCommitTimer: 0,
    pauseEnvelopeToken: 0,
    firstPlaybackQueueAlignment: false,
    queueAlignOnNextPlayback: false,
    audio: deck,
    audioCtx: { state: "running", currentTime: 1, resume: () => Promise.resolve() },
    masterGain: { gain: { cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} } },
    clearNativeEndPause() {},
    cancelAudioCtxIdleSuspend() {},
    ensureAudioCtx() {},
    takeNextQueuedIndex() { tookQueue++; return 1; },
    beginQueuedPlayback() { sandbox.playingQueuedTrack = true; },
    loadTrack(idx) { loaded.push(idx); },
    ensureTrackMediaURL: t => t.url || "app://glassplayer/music/a.flac",
    positionCurrentQueueRow() {},
    resetBehaviorMediaClock() {},
    syncMediaSessionMetadata() {},
    setPlaybackVisualState() {},
    syncMediaSession() {},
    $: () => ({ value: "0.7" })
  };
  vm.runInNewContext(`${playSection}\nglobalThis.play=playAudio;globalThis.resetQueued=()=>{playingQueuedTrack=false;};`, sandbox, { filename: "playback-runtime.js" });

  // Mid-song paused track + newly queued song must resume current track instead of skipping
  sandbox.play();
  await Promise.resolve();
  assert.equal(tookQueue, 0, "playAudio must not pop the manual queue while a track is paused mid-song");
  assert.deepEqual(loaded, [], "playAudio must not skip a paused mid-song track");
  assert.equal(audioPlayCalls, 1, "playAudio must resume the current audio deck");

  // Once the track has ended, playAudio may advance into the queued track
  deck.ended = true;
  deck.paused = true;
  sandbox.play();
  assert.equal(tookQueue, 1, "playAudio should start queued track when current track has ended");
  assert.deepEqual(loaded, [1]);

  // At 0:00 before playback has started, playAudio may start the queued track
  sandbox.resetQueued();
  deck.ended = false;
  deck.currentTime = 0;
  sandbox.play();
  assert.equal(tookQueue, 2, "playAudio should start queued track when current track is still at 0:00");
  assert.deepEqual(loaded, [1, 1]);
}

async function testStudyTrackCoverExtractionUpdatesUIOnce() {
  const libSrc = source("src/services/library-runtime.js");
  const start = libSrc.indexOf("  const studyCoverPromises=new WeakMap();");
  assert.notEqual(start, -1, "missing study cover helpers");
  let extracts = 0, artUpdates = 0, metaUpdates = 0, ambientUpdates = 0, accentUpdates = 0;
  const thumbNode = { tagName: "DIV", replacedWith: null, replaceWith(node) { this.replacedWith = node; } };
  const rowNode = { querySelector: sel => sel === ".track-thumb" ? thumbNode : null };
  const track = { id: 10, isStudyTrack: true, file: { name: "001 - Deep Focus.m4a" }, coverUrl: null, thumbUrl: null };
  const sandbox = {
    WeakMap, Promise, Array,
    playlist: [track],
    currentIndex: 0,
    studyModeActive: true,
    document: {
      pictureInPictureElement: null,
      querySelectorAll: sel => sel === '#miniQueueList .queue-default-item[data-idx="0"]' ? [rowNode] : [],
      createElement: tag => ({ tagName: tag.toUpperCase(), className: "", loading: "", decoding: "", src: "" })
    },
    extractEmbeddedCover: async () => { extracts++; return "blob:study-cover-1"; },
    updateArtDisplay: () => { artUpdates++; },
    syncMediaSessionMetadata: () => { metaUpdates++; },
    updateAmbient: () => { ambientUpdates++; },
    applyAdaptiveAccent: () => { accentUpdates++; },
    yieldToInputPriority: async () => {}
  };
  vm.runInNewContext(`${libSrc.slice(start)}\nglobalThis.ensure=ensureStudyTrackCover;globalThis.hydrate=hydrateStudyCovers;`, sandbox, { filename: "study-cover.js" });
  const first = await sandbox.ensure(track);
  const second = await sandbox.ensure(track);
  await sandbox.hydrate([track]);
  assert.equal(first, "blob:study-cover-1");
  assert.equal(second, "blob:study-cover-1");
  assert.equal(extracts, 1, "study cover must only be extracted once per track");
  assert.equal(track.coverUrl, "blob:study-cover-1");
  assert.equal(track.thumbUrl, null, "study cover must not fabricate a resized 192x192 thumbUrl");
  assert.equal(thumbNode.replacedWith?.src, "blob:study-cover-1", "queue row placeholder must swap to extracted cover img");
  assert.equal(artUpdates, 1);
  assert.equal(metaUpdates, 1);
  assert.equal(ambientUpdates, 1);
  assert.equal(accentUpdates, 1);
}

function testLibrarySortByDateAddedOrdersNewestFirstAndPrefersBirthtime() {
  const mainSrc = source("main.cjs");
  assert.match(mainSrc, /const addedAt = Number\.isFinite\(s\.birthtimeMs\) && s\.birthtimeMs > 0 \? Math\.round\(s\.birthtimeMs\) : Math\.round\(s\.mtimeMs\);/, "main.cjs scanMusicFolder must expose birthtimeMs as addedAt with mtimeMs fallback");

  const fileAdapterSrc = source("src/adapters/browser/file-adapter.js");
  assert.match(fileAdapterSrc, /const addedAt=Number\.isFinite\(entry\.addedAt\)&&entry\.addedAt>0\?entry\.addedAt:entry\.lastModified;/, "file-adapter diskFile must forward entry.addedAt");

  const indexSrc = source("index.html");
  assert.match(indexSrc, /<button class="ripple-target" data-sort="added">添加时间<\/button>/, "Library sort popover must expose Date Added option");

  const i18nSrc = source("src/data/i18n.js");
  assert.match(i18nSrc, /"排序：添加时间":"Sort: Date Added","添加时间":"Date Added"/, "Date Added sort strings must be translated in i18n.js");

  const libSrc = source("src/services/library-runtime.js");
  const resolveBlock = section(libSrc, "  function resolveTrackAddedAt(file,record){", "\n  function applyPersistentTrackSnapshot");
  const queueSrc = source("src/services/queue-runtime.js");
  const sortBlock = section(queueSrc, "  function trackAddedTimestamp(track){", "\n  function render(filterText){");

  const playlist = [
    { id: "old-edited", artist: "Avicii", title: "Wake Me Up", addedAt: 1000, fileLastModified: 9000 },
    { id: "tie-first", artist: "Bruno Mars", title: "Marry You", addedAt: 5000, fileLastModified: 5000 },
    { id: "tie-second", artist: "C418", title: "Sweden", addedAt: 5000, fileLastModified: 5000 },
    { id: "newest", artist: "Carpenters", title: "Yesterday Once More", addedAt: 8000, fileLastModified: 8000 }
  ];
  const sandbox = { Number, playlist, librarySortMode: "added" };
  vm.runInNewContext(`${resolveBlock}\n${sortBlock}\nglobalThis.resolveAdded=resolveTrackAddedAt;globalThis.sortVisible=sortVisibleTrackIndices;globalThis.setSort=m=>{librarySortMode=m;};`, sandbox, { filename: "sort-date-added.js" });

  // Birthtime (file.addedAt) must win over later cachedAt/lastModified from tag edits.
  assert.equal(sandbox.resolveAdded({ addedAt: 1723184434000, lastModified: 1798286234000 }, { cachedAt: 1798000000000 }), 1723184434000, "file.addedAt must take precedence over cachedAt and lastModified");
  assert.equal(sandbox.resolveAdded({ lastModified: 1700000000000 }, { cachedAt: 1790000000000 }), 1790000000000, "browser imports without file.addedAt should fall back to cachedAt");
  assert.equal(sandbox.resolveAdded({ lastModified: 1700000000000 }, null), 1700000000000, "uncached browser files should fall back to lastModified");

  // Date Added sorts newest first, preserving original order on ties, ignoring clobbered fileLastModified.
  assert.deepEqual(Array.from(sandbox.sortVisible([0, 1, 2, 3])), [3, 1, 2, 0], "added sort must order newest first and tie-break by original index");

  // Original order leaves indices untouched.
  sandbox.setSort("original");
  assert.deepEqual(Array.from(sandbox.sortVisible([0, 1, 2, 3])), [0, 1, 2, 3]);

  // Settings persistence must save and validate librarySortMode.
  const audioSrc = source("src/engines/audio-engine.js");
  assert.match(audioSrc, /const VALID_LIBRARY_SORT_MODES = \["original", "artist", "title", "added", "plays-desc", "plays-asc"\];/, "VALID_LIBRARY_SORT_MODES must list all supported sort modes");
  const settingsSrc = source("src/ui/settings-view.js");
  assert.match(settingsSrc, /launchMode,\s*librarySortMode,/, "savePrefs must persist librarySortMode");
  assert.match(settingsSrc, /librarySortMode=VALID_LIBRARY_SORT_MODES\.includes\(p\.librarySortMode\)\?p\.librarySortMode:"original";/, "loadPrefs must restore and validate librarySortMode");
}

function testLibraryPlayCountSortAndLiveSyncRefresh() {
  const indexSrc = source("index.html");
  assert.match(indexSrc, /<button class="ripple-target" data-sort="plays-desc">播放次数（高→低）<\/button>/, "Library sort popover must expose high-to-low play count option");
  assert.match(indexSrc, /<button class="ripple-target" data-sort="plays-asc">播放次数（低→高）<\/button>/, "Library sort popover must expose low-to-high play count option");

  const i18nSrc = source("src/data/i18n.js");
  assert.match(i18nSrc, /"排序：播放 高→低":"Sort: Plays High–Low","排序：播放 低→高":"Sort: Plays Low–High","播放次数（高→低）":"Plays: High–Low","播放次数（低→高）":"Plays: Low–High"/, "Play count sort labels must be translated in i18n.js");

  const historySrc = source("src/services/history-service.js");
  assert.match(historySrc, /entry\.dailyPlays\[day\]=\(entry\.dailyPlays\[day\]\|\|0\)\+1;\s*saveHistoryStore\(store\);\s*if\(\$\("\.view\[data-view=\\"library\\"\]"\)\?\.classList\.contains\("active"\)&&typeof syncLibraryPlayCountsUI==="function"\)syncLibraryPlayCountsUI\(\);/, "incrementPlayCount must refresh visible Library play counts");
  assert.match(historySrc, /window\.addEventListener\("gp:disk-history-synced",\(\)=>\{[\s\S]*?syncHistoryMetadataForPlaylist\(\);[\s\S]*?syncLibraryPlayCountsUI\(\);[\s\S]*?\}\);/, "gp:disk-history-synced must reconcile metadata and refresh visible Library play counts");

  const sharedSrc = source("src/ui/shared-controls.js");
  assert.match(sharedSrc, /if\(viewName==="library"\)requestAnimationFrame\(\(\)=>\{if\(typeof syncLibraryPlayCountsUI==="function"\)syncLibraryPlayCountsUI\(\);if\(typeof GPDataVault!=="undefined"&&typeof GPDataVault\.checkDiskLocalSync==="function"\)void GPDataVault\.checkDiskLocalSync\(false\);\}\);/, "switching to Library must refresh stale play counts and check disk history sync");

  const queueSrc = source("src/services/queue-runtime.js");
  const sortBlock = section(queueSrc, "  function trackAddedTimestamp(track){", "\n  function render(filterText){");

  const playlist = [
    { id: "a", artist: "Alpha", title: "Zero Plays" },
    { id: "b", artist: "Beta", title: "Most Played" },
    { id: "c", artist: "Gamma", title: "Tie First" },
    { id: "d", artist: "Delta", title: "Tie Second" }
  ];
  const counts = new Map([["a", 0], ["b", 12], ["c", 3], ["d", 3]]);
  const cells = playlist.map((_t, idx) => ({ textContent: "0", idx }));
  const rows = cells.map((cell, idx) => ({
    dataset: { idx: String(idx) },
    querySelector: sel => sel === ".track-plays" ? cell : null
  }));
  let renders = 0;
  const sandbox = {
    Map, Number, String, playlist,
    librarySortMode: "plays-desc",
    libraryRenderedHistoryRevision: 0,
    historyStoreRevision: 1,
    getLibraryPlayCounts: () => counts,
    searchInputSafe: () => "",
    render: () => { renders++; sandbox.libraryRenderedHistoryRevision = sandbox.historyStoreRevision; },
    $: sel => sel === "#trackList" ? { querySelectorAll: () => rows } : null
  };
  vm.runInNewContext(`${sortBlock}\nglobalThis.sortVisible=sortVisibleTrackIndices;globalThis.syncCounts=syncLibraryPlayCountsUI;globalThis.setSort=m=>{librarySortMode=m;};globalThis.bumpRev=()=>{historyStoreRevision+=1;};`, sandbox, { filename: "playcount-sort-sync.js" });

  // Play count descending: 12, 3 (idx 2), 3 (idx 3), 0
  assert.deepEqual(Array.from(sandbox.sortVisible([0, 1, 2, 3], counts)), [1, 2, 3, 0], "plays-desc must rank highest play count first with original-order tie-breaking");

  // Play count ascending: 0, 3 (idx 2), 3 (idx 3), 12
  sandbox.setSort("plays-asc");
  assert.deepEqual(Array.from(sandbox.sortVisible([0, 1, 2, 3], counts)), [0, 2, 3, 1], "plays-asc must rank lowest play count first with original-order tie-breaking");

  // When sorted by play count and history revision advances, syncLibraryPlayCountsUI must re-render so row order updates.
  assert.equal(sandbox.syncCounts(), true);
  assert.equal(renders, 1, "play-count sort mode must trigger full render when history changes");
  assert.equal(sandbox.syncCounts(), false, "repeated sync with unchanged history revision must be a no-op");

  // When sorted by original/date-added and a track play count updates (e.g. from disk sync or local play),
  // syncLibraryPlayCountsUI must patch .track-plays in place without rebuilding the DOM.
  sandbox.setSort("original");
  counts.set("a", 1);
  sandbox.bumpRev();
  assert.equal(sandbox.syncCounts(), true);
  assert.equal(renders, 1, "non-play-count sort mode must patch .track-plays in place without re-rendering");
  assert.deepEqual(cells.map(c => c.textContent), ["1", "12", "3", "3"], "in-place sync must update all Library row play count cells");

  assert.doesNotMatch(historySrc, /ctNodeDeviceCard|renderCtNodeDevicesCard|refreshCtNodeDevices/, "Listening by Device card must stay removed from Listening History");
  assert.match(historySrc, /async function ctNodeFlushOutbox/, "background 30m CT Node sync outbox must remain intact");
}

async function testLargeLibraryScaleGuardsAndVersion822() {
  // 1. Active version stays on 8.2.2 (Gen 8) while Gen 9 CT Music lives in changelog only
  const mainSrc = source("src/bootstrap/main.js");
  const bionicSrc = source("src/engines/bionic-engine.js");
  const i18nSrc = source("src/data/i18n.js");
  const indexSrc = source("index.html");
  const releasesSrc = source("src/data/releases.js");
  assert.match(mainSrc, /generation:8,version:"8\.2\.2"/, "main.js facade must report Gen 8 / 8.2.2");
  assert.match(bionicSrc, /generation:8,\s*version:"8\.2\.2"/, "bionic-engine.js must report Gen 8 / 8.2.2");
  assert.match(indexSrc, /版本 8\.2\.2/, "Settings About card must show 8.2.2");
  assert.match(indexSrc, /当前版本 8\.2\.2 — QUIET DISK/, "Changelog badge must show 8.2.2 — QUIET DISK");
  assert.match(indexSrc, /build\/app\.js\?v=8\.2\.2-r1/, "index.html must cache-bust build/app.js for 8.2.2");
  assert.match(i18nSrc, /"当前版本 8\.2\.2 — QUIET DISK":"Current Version 8\.2\.2 — QUIET DISK"/, "i18n must translate 8.2.2 header");
  assert.doesNotMatch(releasesSrc, /8\.1\.2 — CLEAN HISTORY|8\.1\.2 CLEAN HISTORY\.txt/, "stale 8.1.2 export labels must be updated");
  assert.match(releasesSrc, /const activeVersion=String\(window\.GP\?\.version\|\|"8\.2\.2"\)/, "renderChangelog must derive active selection from GP.version (8.2.2)");
  assert.match(releasesSrc, /const activeIndex=releases\.findIndex\(r=>r\.version===activeVersion\);/, "renderChangelog must select 8.2.2 by default, not Gen 9");
  for (const ver of ["9.0.0", "9.1.0", "9.2.0", "9.3.0", "9.4.0", "8.2.2", "8.2.1", "8.2.0"]) {
    assert.match(releasesSrc, new RegExp(`version:"${ver.replace(/\./g, "\\.")}"`), `releases.js must contain ${ver}`);
  }
  assert.match(releasesSrc, /Gen 9 · CT Music/, "changelog tree must label Gen 9 as CT Music");

  // 1b. 8.2.2 QUIET DISK regression checks: no 32ms stall kill-switch, no trackCache coverBlob rewrite in drainSpectrumQueue, cached rememberedFolder in main.cjs
  const playbackSrc = source("src/services/playback-runtime.js");
  assert.match(playbackSrc, /if\(deck\.ended&&wantsPlayback\)\{onEnded\(\);return;\}/, "deferNativeEndPause must advance directly if deck.ended is already true");
  assert.match(playbackSrc, /\},2500\);/, "deferNativeEndPause grace window must survive >32ms disk/GC stalls");
  assert.match(playbackSrc, /abortBackgroundSpectrumRead\(\)/, "starting playback or loading a track must abort in-flight background spectrum reads");
  const mainCjsSrc = source("main.cjs");
  assert.match(mainCjsSrc, /const rememberedFolderCache = \{ music: undefined, study: undefined \};/, "main.cjs must cache rememberedFolder to avoid sync disk reads on every Range request");
  const libDiskSrc = source("src/services/library-runtime.js");
  assert.doesNotMatch(section(libDiskSrc, "  function drainSpectrumQueue(){", "\n  function queueSpectrumAnalysis("), /persistCompleteTrackSnapshot\(/, "drainSpectrumQueue must not rewrite multi-MB trackCache coverBlob rows");
  assert.doesNotMatch(section(libDiskSrc, "  function waitForSpectrumWorkSlot(){", "\n  function drainSpectrumQueue("), /if\(importRunning\)\{yieldToInputPriority/, "background spectrum must never bypass playback checks during imports");

  // 2. Storage, neural, audio & library scale invariants
  const storageSrc = source("src/adapters/browser/storage-adapter.js");
  assert.match(storageSrc, /getBehaviorEventsByType\(type\)/, "GPDatabase must expose indexed behavior lookup by type");
  assert.match(storageSrc, /getRecentBehaviorEvents\(minTimestamp=0,limit=12000\)/, "GPDatabase must expose cursor-bounded recent behavior query");
  assert.match(storageSrc, /iterateTrackCaches\(onRow\)/, "GPDatabase must expose cursor iteration for trackCache");
  assert.doesNotMatch(section(storageSrc, "    async function localIsEmpty(){", "\n    async function pullFromDisk"), /getAll\("trackCache"\),adapter\(\)\.getAll\("behaviorEvents"\)/, "localIsEmpty must use count(), not full getAll()");

  const neuralSrc = source("src/services/neural-runtime.js");
  assert.match(neuralSrc, /GPDatabase\.getRecentBehaviorEvents\(cutoff,12000\)/, "buildUserPreferenceModel must bound reads with reverse timestamp cursor");

  const audioSrc = source("src/engines/audio-engine.js");
  assert.doesNotMatch(audioSrc, /Math\.max\(\.\.\.playlist\.map/, "trackNormalizationDb must loop instead of spreading large playlists");

  const libSrc = source("src/services/library-runtime.js");
  assert.match(libSrc, /const FILE_PROBE_PREFIX_CACHE_MAX=512\*1024;/, "fileProbeChunkCache prefix cache must be capped");
  assert.match(libSrc, /releaseFileProbeCache\(file\)/, "addFiles and rescanTrackMetadata must release fileProbeChunkCache");
  assert.doesNotMatch(section(libSrc, "  async function addFiles(", "\n  function saveMusicManifestFromPlaylist"), /mapWithConcurrency\(tracks,\d+,preloadTrackArtwork\)/, "addFiles must not eagerly decode all imported track artworks");
  assert.match(libSrc, /const spectrumPendingQueue=\[\];/, "spectrum analysis must use a flat queue instead of recursive promise chaining");

  // 3. LRU artwork cache bounds and eviction behavior
  const lruStart = libSrc.indexOf("  const MAX_CACHED_THUMB_URLS=180;");
  const lruEnd = libSrc.indexOf("\n  function stripCachedRecordBlobs");
  const retired = [];
  const lruTracks = Array.from({ length: 200 }, (_, i) => ({ id: i, contentKey: `k-${i}`, hasThumb: true, hasCover: true, thumbUrl: null, coverUrl: null }));
  const lruSandbox = {
    Map, Set, Promise, Array, Blob: class FakeBlob {},
    playlist: lruTracks, currentIndex: 0,
    URL: { createObjectURL: () => `blob:art-${retired.length}-${Math.random().toString(36).slice(2, 6)}` },
    retireArtworkUrl: url => retired.push(url),
    GPDatabase: { getTrackCache: async () => ({ thumbBlob: new lruSandbox.Blob(), coverBlob: new lruSandbox.Blob() }) },
    ensureStudyTrackCover: async () => null,
    requestAnimationFrame: () => 1
  };
  vm.runInNewContext(`${libSrc.slice(lruStart, lruEnd)}\nglobalThis.ensureArt=ensureTrackArtwork;\nglobalThis.thumbCache=thumbUrlCache;`, lruSandbox, { filename: "artwork-lru.js" });
  for (let i = 0; i < 200; i++) await lruSandbox.ensureArt(lruTracks[i], "thumb");
  assert.equal(lruSandbox.thumbCache.size, 180, "thumbnail LRU cache must stay capped at 180 URLs");
  assert.equal(retired.length, 20, "oldest 20 thumbnail URLs must be retired on eviction");
  assert.ok(lruTracks[0].thumbUrl, "currently active track thumbnail must never be evicted");
  assert.equal(lruTracks[1].thumbUrl, null, "evicted non-active track must clear thumbUrl so it re-hydrates cleanly");

  // 4. Virtual windowing on 3,476 tracks renders <= 40 rows and clamps on search shrink
  const queueSrc = source("src/services/queue-runtime.js");
  assert.match(queueSrc, /GPDatabase\.getBehaviorEventsByType\("like"\)/, "refreshLikedKeys must query the indexed like events");
  const virtStart = queueSrc.indexOf("  const LIB_VIRTUAL_OVERSCAN_ROWS=10");
  const virtEnd = queueSrc.indexOf("\n  function render(filterText){");
  let insertedCount = 0;
  const makeSpacer = name => ({ dataset: { vspacer: name }, style: {}, insertAdjacentHTML(_pos, html) { insertedCount = (html.match(/class="library-row"/g) || []).length; } });
  const topSpacer = makeSpacer("top"), bottomSpacer = makeSpacer("bottom");
  const listEl = {
    clientHeight: 700, scrollTop: 50000,
    querySelector: sel => sel.includes("'top'") ? topSpacer : sel.includes("'bottom'") ? bottomSpacer : null,
    querySelectorAll: () => [],
    prepend() {}, append() {}
  };
  const bigPlaylist = Array.from({ length: 3476 }, (_, i) => ({ id: i + 1, title: `Track ${i}`, artist: `Artist ${i % 100}` }));
  const virtSandbox = {
    Map, Set, Math, Number, String, Array, window: { innerWidth: 1440, innerHeight: 900 },
    playlist: bigPlaylist, libraryGridView: false,
    getComputedStyle: () => ({ zoom: "1", rowGap: "0", gridTemplateColumns: "" }),
    $: sel => sel === "#trackList" ? listEl : null,
    trackRowHTML: (t, idx) => `<div class="library-row" data-idx="${idx}">${t.title}</div>`,
    scheduleVisibleArtworkHydration() {}
  };
  vm.runInNewContext(`${queueSrc.slice(virtStart, virtEnd)}\nglobalThis.vstate=libraryVirtualState;\nglobalThis.paint=paintLibraryWindow;`, virtSandbox, { filename: "virtual-library.js" });
  virtSandbox.vstate.indices = bigPlaylist.map((_, i) => i);
  virtSandbox.vstate.playCounts = new Map();
  virtSandbox.paint(true);
  assert.ok(insertedCount > 0 && insertedCount <= 40, `virtual window must render <= 40 rows for 3,476 tracks (got ${insertedCount})`);
  // Search shrinks 3,476 -> 3 while scrollTop is still stale at 50000: clamp must still display all 3 rows!
  virtSandbox.vstate.indices = [0, 1, 2];
  virtSandbox.vstate.start = -1;
  virtSandbox.paint(true);
  assert.equal(insertedCount, 3, "virtual window must clamp startRow when filtered results shrink below stale scrollTop");

  // 5. History lookup index keeps 3,476-track sync & play-count lookup O(N) fast
  const historySrc = source("src/services/history-service.js");
  const sharedSrc = source("src/ui/shared-controls.js");
  const perfCode = [
    section(sharedSrc, "  function parseName(", "\n  function escapeHtml"),
    section(sharedSrc, "  function trackKey(", "\n  function todayKey"),
    section(historySrc, "  let historyStoreCache=null", "\n  function flushHistory"),
    section(historySrc, "  function sumPlayCountInRange(", "\n  setInterval(flushHistory"),
    section(historySrc, "  function dayKeyInRange(", "\n  let historyTrackIndex=null;")
  ].join("\n");
  const scalePlaylist = Array.from({ length: 3476 }, (_, i) => ({
    id: i + 1, spectrumId: `gpsid:v1:t-${i}`, artist: `Artist ${i % 80}`, title: `Song ${i}`, duration: 210, name: `Artist ${i % 80} - Song ${i}.flac`
  }));
  const scaleSongs = {};
  for (let i = 0; i < 3476; i++) {
    scaleSongs[`gpsid:v1:t-${i}`] = { artist: `Artist ${i % 80}`, title: `Song ${i}`, duration: 210, playCount: i % 5, totalSeconds: 210 * (i % 5), daily: { "2026-12-30": 210 }, dailyPlays: { "2026-12-30": i % 5 }, legacyUndatedPlayCount: 0 };
  }
  const perfRaw = JSON.stringify({ songs: scaleSongs, daily: {} });
  const perfSandbox = {
    Array, Date, Map, Math, Number, Object, Set, String, JSON,
    window: {}, clearTimeout() {}, setTimeout: () => 1,
    GPBrowserStorage: { getLocal: () => perfRaw, setLocal() {} },
    historyRenderedSignatures: new Map(), scheduleVisibleHistoryRefresh() {}, invalidateHistoryTrackIndex() {}, scheduleHistoryRender() {},
    $: () => null, playlist: scalePlaylist
  };
  vm.runInNewContext(`${perfCode}\nglobalThis.sync=syncHistoryMetadataForPlaylist;\nglobalThis.counts=getLibraryPlayCounts;`, perfSandbox, { filename: "history-scale.js" });
  const t0 = performance.now();
  perfSandbox.sync();
  const cMap = perfSandbox.counts();
  const elapsedMs = performance.now() - t0;
  assert.equal(cMap.size, 3476);
  assert.ok(elapsedMs < 1500, `3,476-track history sync + play-count lookup must stay fast (took ${elapsedMs.toFixed(1)}ms)`);
}

async function testPulseEngine821BpmGenreFillerAndMultiPocketRadio() {
  // 1. Spectrum Engine 3.0 synthetic BPM verification (house 124 BPM must not halve to 62; slow 74 BPM must not triple to 222)
  const libSrc = source("src/services/library-runtime.js");
  const specBlock = section(libSrc, "  const gpFftTableCache=new Map();", "\n  async function buildSpectrumEnvelope");
  const specSandbox = {
    Map, Math, Number, String, Array, Float32Array, Float64Array, Uint32Array, Object,
    yieldSpectrumTask: async () => {}
  };
  vm.runInNewContext(`${specBlock}\nglobalThis.analyzeRhythm=analyzeRhythmAndArousal;`, specSandbox, { filename: "spectrum-30.js" });

  function makeBeatBuffer(bpm, durationSec = 26, sr = 22050, percAmp = 0.85, padAmp = 0.15) {
    const len = Math.floor(durationSec * sr);
    const data = new Float32Array(len);
    const period = sr * 60 / bpm;
    for (let i = 0; i < len; i++) {
      const phaseInBeat = i % period;
      const env = phaseInBeat < sr * 0.06 ? Math.exp(-phaseInBeat / (sr * 0.015)) : 0;
      const kick = Math.sin(2 * Math.PI * (65 + 90 * env) * (phaseInBeat / sr)) * env * percAmp;
      const pad = Math.sin(2 * Math.PI * 220 * (i / sr)) * padAmp;
      data[i] = kick + pad;
    }
    return { sampleRate: sr, numberOfChannels: 1, length: len, duration: durationSec, getChannelData: () => data };
  }

  const houseRes = await specSandbox.analyzeRhythm(makeBeatBuffer(124, 26, 22050, 0.9, 0.08), "Dance & DJ/House");
  assert.ok(houseRes.bpm >= 122 && houseRes.bpm <= 126, `124 BPM house track must detect ~124 BPM, not half-time (got ${houseRes.bpm})`);
  assert.ok(houseRes.confidence >= 40, `steady house beat must have solid confidence (got ${houseRes.confidence})`);

  const balladRes = await specSandbox.analyzeRhythm(makeBeatBuffer(74, 26, 22050, 0.35, 0.40), "Mandopop / Ballad");
  assert.ok(balladRes.bpm >= 71 && balladRes.bpm <= 77, `74 BPM ballad must detect ~74 BPM, never tripled to 200 (got ${balladRes.bpm})`);
  assert.ok(balladRes.energy < houseRes.energy, `ballad energy (${balladRes.energy}) must stay lower than house energy (${houseRes.energy})`);

  // 2. Multi-label genre relations + filler/seasonal role classifier + multi-pocket 45/35/20 radio
  const genreSrc = source("src/data/genre-relations.js");
  const neuralSrc = source("src/services/neural-runtime.js");
  const nowTs = Date.now();

  const playlist = [];
  // 8 familiar Cantopop ballads (pocket 1)
  for (let i = 0; i < 8; i++) {
    playlist.push({ id: `fam-c-${i}`, spectrumId: `fam-c-${i}`, artist: `CantoArtist ${i}`, title: `Ballad ${i}`, album: `CAlbum ${i}`, genre: "Mandopop / Cantopop", bpm: 78, bpmConfidence: 80, energy: 32, mood: "smooth", duration: 240, playCount: 5, liked: true, mfcc: { mean: [-75, 8, 3, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0], spectralCentroid: 0.10, bassRatio: 0.48, midRatio: 0.42, highRatio: 0.10, spectralFlux: 0.25, dynamicRangeDb: 6.5 } });
  }
  // 8 familiar House/Dance tracks (pocket 2)
  for (let i = 0; i < 8; i++) {
    playlist.push({ id: `fam-h-${i}`, spectrumId: `fam-h-${i}`, artist: `HouseDJ ${i}`, title: `Club ${i}`, album: `HAlbum ${i}`, genre: "Dance & DJ/House", bpm: 124, bpmConfidence: 95, energy: 78, mood: "driving", duration: 205, playCount: 4, liked: true, mfcc: { mean: [-55, 14, -4, 5, 2, 1, 0, 0, 0, 0, 0, 0, 0], spectralCentroid: 0.26, bassRatio: 0.58, midRatio: 0.22, highRatio: 0.20, spectralFlux: 0.58, dynamicRangeDb: 2.8 } });
  }
  // 12 unplayed taste-matched discoveries
  for (let i = 0; i < 12; i++) {
    playlist.push({ id: `disc-${i}`, spectrumId: `disc-${i}`, artist: `NewCanto ${i}`, title: `Unheard Ballad ${i}`, album: `NewAlb ${i}`, genre: "Mandopop / Ballad", bpm: 80, bpmConfidence: 76, energy: 34, mood: "smooth", duration: 235, playCount: 0, mfcc: { mean: [-74, 8, 3, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0], spectralCentroid: 0.11, bassRatio: 0.47, midRatio: 0.43, highRatio: 0.10, spectralFlux: 0.24, dynamicRangeDb: 6.2 } });
  }
  // 8 unplayed frontier tracks
  for (let i = 0; i < 8; i++) {
    playlist.push({ id: `front-${i}`, spectrumId: `front-${i}`, artist: `IndieNew ${i}`, title: `Frontier ${i}`, album: `FAlb ${i}`, genre: "Indie Pop", bpm: 96, bpmConfidence: 70, energy: 46, mood: "balanced", duration: 220, playCount: 0, mfcc: { mean: [-66, 10, 1, 3, 1, 0, 0, 0, 0, 0, 0, 0, 0], spectralCentroid: 0.16, bassRatio: 0.40, midRatio: 0.45, highRatio: 0.15, spectralFlux: 0.34, dynamicRangeDb: 5.0 } });
  }
  // Album filler, short clip, demo, and Holiday tracks
  const fillerTracks = [
    { id: "fill-intro", spectrumId: "fill-intro", artist: "Alan Walker", title: "Intro", album: "DW", genre: "EDM", bpm: 120, energy: 30, duration: 95, playCount: 0 },
    { id: "fill-short", spectrumId: "fill-short", artist: "Glass Animals", title: "((home movie: 1994))", album: "DL", genre: "Indie Pop", bpm: 90, energy: 25, duration: 14, playCount: 0 },
    { id: "fill-demo", spectrumId: "fill-demo", artist: "AGA", title: "Wonderful U (Demo Version)", album: "G", genre: "Cantopop", bpm: 78, energy: 30, duration: 210, playCount: 0 },
    { id: "fill-holiday", spectrumId: "fill-holiday", artist: "Mariah", title: "All I Want For Christmas", album: "Xmas", genre: "Holiday", bpm: 150, energy: 65, duration: 241, playCount: 0 },
    { id: "fill-loved", spectrumId: "fill-loved", artist: "M83", title: "Intro", album: "HUWD", genre: "Electronic", bpm: 112, energy: 45, duration: 262, playCount: 4, liked: true }
  ];
  playlist.push(...fillerTracks);

  // Build synthetic mature behavior history across 10 days for pockets 1 & 2
  const behaviorEvents = [];
  for (let d = 0; d < 10; d++) {
    const ts = nowTs - d * 86400000 - 3600000;
    for (let i = 0; i < 8; i++) {
      behaviorEvents.push({ id: `ev-c-${d}-${i}`, type: "complete", timestamp: ts, spectrumId: `fam-c-${i}`, signal: 1.35, context: { selectionSource: "manual" } });
      behaviorEvents.push({ id: `ev-h-${d}-${i}`, type: "complete", timestamp: ts + 60000, spectrumId: `fam-h-${i}`, signal: 1.35, context: { selectionSource: "manual" } });
    }
  }

  const noopEl = { style: {}, innerHTML: "", addEventListener() {}, querySelectorAll: () => [] };
  const sandbox = {
    Array, Date, Map, Math, Number, Object, Set, String, Float64Array, Int32Array, Promise,
    performance: { now: () => 0 },
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1,
    console,
    GP: { utils: { clamp: (v, a, b) => Math.max(a, Math.min(b, v)) } },
    GPDatabase: {
      addBehaviorEvent: async () => {},
      getRecentBehaviorEvents: async () => behaviorEvents,
      saveUserModel: async () => {},
      getUserModel: async () => null,
      saveRecommendations: async () => {}
    },
    yieldToInputPriority: async () => {},
    playlist, currentIndex: 0, shuffleTimeline: [], shuffleTimelineCursor: -1,
    playQueue: [], manualQueueActive: false, playingQueuedTrack: false, queueResumeIndex: null,
    audio: { paused: true, ended: false, currentTime: 0, duration: 240, playbackRate: 1 },
    $: () => noopEl, bindMicroMotion() {}, tr: (z) => z, showToast() {}, renderMiniQueue() {},
    trackKey: t => t.id, trackRowHTML: () => "", wireRows() {}, incrementPlayCount() {},
    takeNextQueuedIndex: () => null, beginQueuedPlayback() {}, loadTrack() {}
  };
  vm.runInNewContext(`${genreSrc}\n${neuralSrc}\nglobalThis.__n3={gr:GP.genreRelations,scorers:GP.neuralScorers,buildModel:buildUserPreferenceModel,setModel:m=>{neuralModel=m;},pick:weightedPickIndex,daily:generateDailyMix,anchor:anchorFlowSession,updateFlow:updateFlowSession,flowSession};`, sandbox, { filename: "neural-30.js" });

  const n3 = sandbox.__n3;
  // Multi-label genre check
  const multi = n3.gr.resolveAll("Dance & DJ/House");
  assert.equal(multi.length, 2, "Dance & DJ/House must preserve both canonical genres");
  assert.equal(n3.gr.resolve("Holiday")?.id, "holiday", "Holiday must resolve cleanly");

  const model = await n3.buildModel();
  n3.setModel(model);
  assert.equal(model.mature, true, "built model must reach maturity");
  assert.ok(Array.isArray(model.preference.pockets) && model.preference.pockets.length >= 2, `multi-pocket clustering must separate distinct taste pockets (got ${model.preference.pockets?.length})`);
  assert.ok(model.preference.genre.cpop > 0 && model.preference.genre.house > 0, "multi-label genre accumulation must populate canonical cpop and house buckets");

  // Filler & seasonal classification (test in July so Holiday is out of season)
  const july = new Date("2027-07-15T12:00:00Z");
  assert.equal(n3.scorers.classifyTrackRole(fillerTracks[0], model, july).role, "filler", "Intro must classify as filler");
  assert.equal(n3.scorers.classifyTrackRole(fillerTracks[1], model, july).role, "filler", "14s home movie must classify as filler");
  assert.equal(n3.scorers.classifyTrackRole(fillerTracks[2], model, july).role, "alt_version", "Demo Version must classify as alt_version");
  assert.equal(n3.scorers.classifyTrackRole(fillerTracks[3], model, july).role, "seasonal", "Holiday track in July must classify as seasonal");
  assert.equal(n3.scorers.classifyTrackRole(fillerTracks[4], model, july).role, "standard", "Liked/replayed Intro must be auto-exempted");

  // Daily Mix must exclude unloved fillers & Demos
  const mix = n3.daily(10);
  assert.equal(mix.length, 10, "Daily Mix must return 10 tracks");
  const mixIds = new Set(mix.map(i => playlist[i].id));
  assert.ok(!mixIds.has("fill-intro") && !mixIds.has("fill-short") && !mixIds.has("fill-demo"), "Daily Mix must exclude unloved fillers and demos");

  // Modular surface scorers must return non-empty ranked outputs
  const discovered = n3.scorers.scoreDiscoverNewTracks(10);
  assert.ok(discovered.length >= 8 && discovered.every(x => !x.track.id.startsWith("fam-") && !x.track.id.startsWith("fill-")), "Discover New Tracks scorer must return unplayed non-filler songs");
  assert.ok(n3.scorers.scoreRecommendedArtists(8).length >= 5, "Recommended Artists scorer must rank artists");

  // Review regression checks: empty genre similarity === 0, Rhythm & Blues -> r&b, finiteNumber(null) preserves genre prior
  assert.equal(n3.gr.similarity("", ""), 0, "empty genre similarity must be 0");
  assert.equal(n3.gr.resolve("Rhythm & Blues")?.id, "r&b", "Rhythm & Blues must resolve to r&b, not blues");

  // 3. 3,500-track scale speed guard (weightedPickIndex, generateDailyMix, and neuralScorers must stay sub-250ms)
  const bigGenres = ["Mandopop", "Cantopop", "Pop", "Dance & DJ/House", "Indie Pop", "Alternative Rock", "Folk", "R&B", "Hip-Hop", "Soundtracks"];
  const bigPlaylist = Array.from({ length: 3500 }, (_, i) => ({
    id: `big-${i}`, spectrumId: `big-${i}`, artist: `Artist ${i % 400}`, title: i % 80 === 0 ? "Intro" : `Track ${i}`,
    album: `Album ${i % 600}`, genre: bigGenres[i % bigGenres.length],
    bpm: i < 700 ? 78 + (i % 60) : null, bpmConfidence: i < 700 ? 80 : null,
    energy: i < 700 ? 30 + (i % 55) : null, mood: i < 700 ? "smooth" : null, duration: i % 80 === 0 ? 45 : 220,
    mfcc: i < 700 ? { mean: [-70, 9, 2, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0], spectralCentroid: 0.14, bassRatio: 0.45, midRatio: 0.40, highRatio: 0.15, spectralFlux: 0.3, dynamicRangeDb: 5.5 } : null
  }));
  const bigPlayCounts = new Map();
  const likedIds = new Set(["big-0", "big-80"]); // big-80 is a liked Intro -> must be exempt
  for (let i = 0; i < 600; i++) bigPlayCounts.set(`big-${i}`, 3);
  const bigSandbox = {
    Array, Date, Map, Math, Number, Object, Set, String, WeakMap, Float64Array, Int32Array, Promise,
    performance: { now: () => performance.now() },
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1,
    console,
    GP: { utils: { clamp: (v, a, b) => Math.max(a, Math.min(b, v)) }, performance: { spectrum: { completed: 0 } } },
    GP_SPECTRUM_ALGORITHM_VERSION: "3.0.0",
    GPDatabase: { addBehaviorEvent: async () => {}, getRecentBehaviorEvents: async () => [], saveUserModel: async () => {}, getUserModel: async () => null, saveRecommendations: async () => {} },
    yieldToInputPriority: async () => {},
    isLikedTrack: t => likedIds.has(t.id),
    getLibraryPlayCounts: () => bigPlayCounts,
    playlist: bigPlaylist, currentIndex: 0, shuffleTimeline: [], shuffleTimelineCursor: -1,
    playQueue: [], manualQueueActive: false, playingQueuedTrack: false, queueResumeIndex: null,
    audio: { paused: true, ended: false, currentTime: 0, duration: 220, playbackRate: 1 },
    $: () => noopEl, bindMicroMotion() {}, tr: (z) => z, showToast() {}, renderMiniQueue() {},
    trackKey: t => t.id, trackRowHTML: () => "", wireRows() {}, incrementPlayCount() {},
    takeNextQueuedIndex: () => null, beginQueuedPlayback() {}, loadTrack() {}
  };
  vm.runInNewContext(`${genreSrc}\n${neuralSrc}\nglobalThis.__big={setModel:m=>{neuralModel=m;},pick:weightedPickIndex,daily:generateDailyMix,anchor:anchorFlowSession,scorers:GP.neuralScorers,vibe:trackVibeProfile};`, bigSandbox, { filename: "neural-3500-scale.js" });
  bigSandbox.__big.setModel(model);
  bigSandbox.__big.anchor(bigPlaylist[0], "manual");
  // Unanalyzed track (energy:null) must fall back to genre arousal prior (0.42..0.84), never 0
  const unanalyzedVibe = bigSandbox.__big.vibe(bigPlaylist[2003]); // Dance & DJ/House, energy: null
  assert.ok(unanalyzedVibe.arousal > 0.7, `unanalyzed Dance/House track must use genre arousal prior, not 0 (got ${unanalyzedVibe.arousal})`);
  // Liked Intro via isLikedTrack must be auto-exempted even without track.liked field
  assert.equal(bigSandbox.__big.scorers.classifyTrackRole(bigPlaylist[80], model, july, bigPlayCounts).role, "standard", "isLikedTrack must exempt liked Intro");
  assert.equal(bigSandbox.__big.scorers.radioBucketForTrack(bigPlaylist[1], bigSandbox.__big.vibe(bigPlaylist[1]), model, "evening", { playCountsMap: bigPlayCounts }), "familiar", "getLibraryPlayCounts must classify played track as familiar");

  const tPick0 = performance.now();
  const pickedIdx = bigSandbox.__big.pick(0);
  const pickMs = performance.now() - tPick0;
  const tDaily0 = performance.now();
  const bigMix = bigSandbox.__big.daily(10);
  const dailyMs = performance.now() - tDaily0;
  const tDisc0 = performance.now();
  const bigDisc = bigSandbox.__big.scorers.scoreDiscoverNewTracks(20);
  const discMs = performance.now() - tDisc0;
  assert.ok(Number.isInteger(pickedIdx) && pickedIdx !== 0);
  assert.equal(bigMix.length, 10);
  assert.equal(bigDisc.length, 20);
  assert.ok(pickMs < 350, `3,500-track weightedPickIndex must stay fast (took ${pickMs.toFixed(1)}ms)`);
  assert.ok(dailyMs < 450, `3,500-track generateDailyMix must stay fast (took ${dailyMs.toFixed(1)}ms)`);
  assert.ok(discMs < 300, `3,500-track scoreDiscoverNewTracks must stay fast (took ${discMs.toFixed(1)}ms)`);
  console.log(`3,500-track Neural 3.0 timings: pick=${pickMs.toFixed(1)}ms, dailyMix=${dailyMs.toFixed(1)}ms, discover=${discMs.toFixed(1)}ms`);
}

(async () => {
  testCollectionConsumesSelectedTrackAndKeepsQueueMode();
  testLegacyUndatedSecondsStayInAllTimeTotals();
  testNaturalEndPauseWaitsForEnded();
  testNeuralFlowShuffleAvoidsWhiplashAndRespectsSkipRepulsion();
  testCollectionShuffleAndTimelineRemapOnRemove();
  testHistoryNameSyncUnifiesAndPreservesDistinctTracks();
  testHistoryCompareLabelFollowsSelectedRange();
  await testStartupManifestHydrationSkipsUnchangedAndImportsDiffOnly();
  testImportRunsWithoutBlockingModalAndSerifAvoidsSimSun();
  await testStudyModeIsolationAndInterDefault();
  await testPlayAudioDoesNotSkipPausedMidSongWhenQueued();
  await testStudyTrackCoverExtractionUpdatesUIOnce();
  testLibrarySortByDateAddedOrdersNewestFirstAndPrefersBirthtime();
  testLibraryPlayCountSortAndLiveSyncRefresh();
  await testLargeLibraryScaleGuardsAndVersion822();
  await testPulseEngine821BpmGenreFillerAndMultiPocketRadio();
  console.log("PASS service regression tests");
})().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
