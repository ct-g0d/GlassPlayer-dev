
(function(){
  "use strict";

  const syncNativeFocus = (focused) => document.body.classList.toggle("gp-window-focused", Boolean(focused));
  syncNativeFocus(document.hasFocus());
  window.addEventListener("focus", () => syncNativeFocus(true));
  window.addEventListener("blur", () => syncNativeFocus(false));
  window.macxWindow?.onFocus?.(syncNativeFocus);

  const onDisk = location.protocol.startsWith("http") || location.protocol === "app:" || location.protocol === "nexus:" || location.protocol === "file:" || Boolean(window.macxWindow || window.electronAPI || window.__ELECTRON__ || window.glassAPI);

  /* ================= state ================= */
  const playlist = [];
  const playQueue = [];             // stable track ids; manual queue has priority over play mode
  const reservedSongIdentities = new Set();
  const reservedAudioFingerprints = new Set();
  let manualQueueActive = false;
  let playingQueuedTrack = false;
  let queueResumeIndex = null;
  let librarySortMode = "original";
  let queueDragFrom = null;
  let queueDragState = null;
  let queueDragFrame = 0;
  let queueSuppressClick = false;
  let currentIndex = -1;
  let isPlaying = false;
  let wantsPlayback = false;
  let playbackIntentToken = 0;
  let pendingPlayToken = 0;
  let playMode = "sequential";      // sequential | shuffle | repeatOne
  let shuffleHistory = []; // compatibility mirror; navigation uses the bounded timeline below
  let shuffleTimeline = [];
  let shuffleTimelineCursor = -1;
  let idCounter = 0;
  let coverDisplayMode = "rotate";  // rotate | static
  let bgMode = "glow";              // glow | color | blur
  let uiLanguage = "zh";
  let ambientToken = 0;
  let soundPanelActive = false;

  const deckA = new Audio(); deckA.preload = "metadata";
  const deckB = new Audio(); deckB.preload = "metadata";
  const decks = [deckA, deckB];
  let activeIdx = 0;
  let audio = decks[activeIdx]; // always points at the currently "active" deck; reassigned on crossfade swap

  let audioCtx = null, mixBus = null, masterGain = null, outputLimiterBypass = null, analyser = null;
  const deckGains = [null, null];
  function ensureAudioCtx(){
    if(audioCtx) { if(audioCtx.state === "suspended") audioCtx.resume(); return; }
    audioCtx = new (window.AudioContext||window.webkitAudioContext)({ latencyHint: "playback" });
    mixBus = audioCtx.createGain();
    masterGain = audioCtx.createGain();
    masterGain.gain.value = parseFloat($("#vol").value)||0.7;
    /* Spatial Engine 1.1 performs peak safety inside each active Spatial Bus.
       The shared master path stays compressor-free so true bypass is identical
       to the pre-Spatial post-EQ signal. */
    outputLimiterBypass = audioCtx.createGain();outputLimiterBypass.gain.value=1;
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = .72;
    const eqChain = buildEQFilters();
    const spatial = ensureSpatialEngine();
    mixBus.connect(eqChain[0]);
    eqChain[eqChain.length-1].connect(spatial.input);
    spatial.output.connect(outputLimiterBypass);outputLimiterBypass.connect(masterGain);
    masterGain.connect(analyser);
    analyser.connect(audioCtx.destination);
    decks.forEach((d,i) => {
      const src = audioCtx.createMediaElementSource(d);
      const gain = audioCtx.createGain();
      gain.gain.value = i === activeIdx ? 1 : 0;
      src.connect(gain); gain.connect(mixBus);
      deckGains[i] = gain;
    });
  }
  let miniEqFrame=0,miniEqLastPaint=0,miniEqData=null,miniEqLevels=[.18,.18,.18,.18];
  function drawMiniEq(levels=miniEqLevels){
    const canvas=$("#miniEq");if(!canvas)return;
    const rect=canvas.getBoundingClientRect(),dpr=Math.max(1,window.devicePixelRatio||1);
    const width=Math.max(1,Math.round(rect.width*dpr)),height=Math.max(1,Math.round(rect.height*dpr));
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
    const ctx=canvas.getContext("2d");if(!ctx)return;ctx.clearRect(0,0,width,height);
    let barWidth=Math.max(1,Math.round(width/6)),gap=Math.max(1,Math.floor((width-barWidth*4)/3));
    while(barWidth*4+gap*3>width&&barWidth>1)barWidth--;
    const total=barWidth*4+gap*3,startX=Math.floor((width-total)/2),color=getComputedStyle(canvas).color;
    ctx.fillStyle=color;
    levels.forEach((level,index)=>{
      const barHeight=Math.max(barWidth,Math.round(Math.max(.16,Math.min(1,level))*height)),x=startX+index*(barWidth+gap),y=height-barHeight,radius=Math.min(barWidth/2,barHeight/2);
      ctx.beginPath();if(typeof ctx.roundRect==="function")ctx.roundRect(x,y,barWidth,barHeight,radius);else ctx.rect(x,y,barWidth,barHeight);ctx.fill();
    });
  }
  function paintMiniEq(timestamp=performance.now()){
    miniEqFrame=0;if(!isPlaying||!analyser||document.hidden){resetMiniEq();return;}
    if(timestamp-miniEqLastPaint<28){miniEqFrame=requestAnimationFrame(paintMiniEq);return;}
    miniEqLastPaint=timestamp;miniEqData=miniEqData&&miniEqData.length===analyser.frequencyBinCount?miniEqData:new Uint8Array(analyser.frequencyBinCount);analyser.getByteFrequencyData(miniEqData);
    const sampleRate=audioCtx?.sampleRate||48000,nyquist=sampleRate/2,bands=[[45,250],[250,1000],[1000,4000],[4000,Math.min(16000,nyquist)]];
    bands.forEach((range,index)=>{const from=Math.max(0,Math.floor(range[0]/nyquist*miniEqData.length)),to=Math.max(from+1,Math.ceil(range[1]/nyquist*miniEqData.length));let total=0,count=0;for(let i=from;i<Math.min(to,miniEqData.length);i++){total+=miniEqData[i];count++;}const level=count?total/count/255:0,target=.16+Math.pow(level,.78)*.84;miniEqLevels[index]+= (target-miniEqLevels[index])*.48;});
    drawMiniEq();
    miniEqFrame=requestAnimationFrame(paintMiniEq);
  }
  function resetMiniEq(){if(miniEqFrame)cancelAnimationFrame(miniEqFrame);miniEqFrame=0;miniEqLastPaint=0;miniEqLevels=[.18,.18,.18,.18];drawMiniEq();}
  function syncMiniEqMeter(){if(isPlaying&&!document.hidden){if(!miniEqFrame)miniEqFrame=requestAnimationFrame(paintMiniEq);}else resetMiniEq();}
  document.addEventListener("visibilitychange",syncMiniEqMeter);
  window.addEventListener("resize",()=>requestAnimationFrame(()=>{drawMiniEq();syncMiniEqMeter();}),{passive:true});

  let crossfadeEnabled = false;
  let crossfadeSeconds = 3;
  let crossfading = false;
  let crossfadeSwapTimer = null;

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  /* ================= GP Gen 4 architecture / Harmonic Lake =================
     The single-file build keeps the exact 3.5.3 UI runtime. These contracts are
     deliberately adapter-based so the same Core/UI code can move to Electron
     Lake later by replacing storage/indexeddb with storage/sqlite only. */
  const GP_FEATURE_SCHEMA_VERSION = 4;
  const GP_TRACK_CACHE_SCHEMA_VERSION = 7;
  const GP_RECOGNITION_SCHEMA_VERSION = 2;
  const GP_SPECTRUM_ALGORITHM_VERSION = "2.1.0";

  /* /src/storage/indexeddb.js */
  class GPIndexedDBAdapter{
    constructor(options){
      const config=options||{};
      this.name=config.name||"glass-player-gen4";
      this.version=config.version||5;
      this._openPromise=null;
    }
    open(){
      if(this._openPromise)return this._openPromise;
      this._openPromise=new Promise((resolve,reject)=>{
        if(!window.indexedDB){reject(new Error("IndexedDB unavailable"));return;}
        const request=window.indexedDB.open(this.name,this.version);
        request.onupgradeneeded=()=>{
          const db=request.result;
          if(!db.objectStoreNames.contains("trackFeatures")){
            const store=db.createObjectStore("trackFeatures",{keyPath:"contentKey"});
            store.createIndex("analyzedAt","analyzedAt",{unique:false});
            store.createIndex("schemaVersion","schemaVersion",{unique:false});
          }
          if(!db.objectStoreNames.contains("behaviorEvents")){
            const store=db.createObjectStore("behaviorEvents",{keyPath:"id",autoIncrement:true});
            store.createIndex("contentKey","contentKey",{unique:false});
            store.createIndex("timestamp","timestamp",{unique:false});
            store.createIndex("type","type",{unique:false});
          }
          if(!db.objectStoreNames.contains("userModel"))db.createObjectStore("userModel",{keyPath:"id"});
          if(!db.objectStoreNames.contains("recommendations"))db.createObjectStore("recommendations",{keyPath:"id"});
          if(!db.objectStoreNames.contains("trackCache")){
            const store=db.createObjectStore("trackCache",{keyPath:"contentKey"});
            store.createIndex("cachedAt","cachedAt",{unique:false});
            store.createIndex("fileName","fileName",{unique:false});
            store.createIndex("fileSize","fileSize",{unique:false});
            store.createIndex("fileIdentity","fileIdentity",{unique:false});
            store.createIndex("audioEssenceKey","audioEssenceKey",{unique:false});
            store.createIndex("spectrumId","spectrumId",{unique:false});
            store.createIndex("anchorHead","recognition.anchorHead",{unique:false});
            store.createIndex("anchorMiddle","recognition.anchorMiddle",{unique:false});
            store.createIndex("anchorTail","recognition.anchorTail",{unique:false});
            store.createIndex("flacPcmMd5","recognition.flacPcmMd5",{unique:false});
          }else{
            const store=request.transaction.objectStore("trackCache");
            if(!store.indexNames.contains("fileIdentity"))store.createIndex("fileIdentity","fileIdentity",{unique:false});
            if(!store.indexNames.contains("audioEssenceKey"))store.createIndex("audioEssenceKey","audioEssenceKey",{unique:false});
            if(!store.indexNames.contains("spectrumId"))store.createIndex("spectrumId","spectrumId",{unique:false});
            if(!store.indexNames.contains("anchorHead"))store.createIndex("anchorHead","recognition.anchorHead",{unique:false});
            if(!store.indexNames.contains("anchorMiddle"))store.createIndex("anchorMiddle","recognition.anchorMiddle",{unique:false});
            if(!store.indexNames.contains("anchorTail"))store.createIndex("anchorTail","recognition.anchorTail",{unique:false});
            if(!store.indexNames.contains("flacPcmMd5"))store.createIndex("flacPcmMd5","recognition.flacPcmMd5",{unique:false});
          }
        };
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>{this._openPromise=null;reject(request.error||new Error("IndexedDB open failed"));};
        request.onblocked=()=>{this._openPromise=null;reject(new Error("IndexedDB upgrade blocked"));};
      });
      return this._openPromise;
    }
    async run(storeName,mode,operation){
      const db=await this.open();
      return new Promise((resolve,reject)=>{
        const transaction=db.transaction(storeName,mode);
        const store=transaction.objectStore(storeName);
        let request;
        try{request=operation(store);}catch(error){reject(error);return;}
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error||new Error("IndexedDB request failed"));
        transaction.onabort=()=>reject(transaction.error||new Error("IndexedDB transaction aborted"));
      });
    }
    get(storeName,key){return this.run(storeName,"readonly",store=>store.get(key));}
    getByIndex(storeName,indexName,key){return this.run(storeName,"readonly",store=>store.index(indexName).get(key));}
    getAll(storeName){return this.run(storeName,"readonly",store=>store.getAll());}
    put(storeName,value){return this.run(storeName,"readwrite",store=>store.put(value));}
    delete(storeName,key){return this.run(storeName,"readwrite",store=>store.delete(key));}
    clear(storeName){return this.run(storeName,"readwrite",store=>store.clear());}
  }

  /* /src/core/database.js */
  const GPDatabase={
    adapter:null,
    use(adapter){this.adapter=adapter;return this;},
    requireAdapter(){if(!this.adapter)throw new Error("GP storage adapter is not configured");return this.adapter;},
    getTrackFeatures(contentKey){return this.requireAdapter().get("trackFeatures",contentKey);},
    saveTrackFeatures(record){return this.requireAdapter().put("trackFeatures",record);},
    deleteTrackFeatures(contentKey){return this.requireAdapter().delete("trackFeatures",contentKey);},
    getTrackCache(contentKey){return this.requireAdapter().get("trackCache",contentKey);},
    getTrackCacheByFileIdentity(fileIdentity){return this.requireAdapter().getByIndex("trackCache","fileIdentity",fileIdentity);},
    getTrackCacheByEssenceKey(audioEssenceKey){return this.requireAdapter().getByIndex("trackCache","audioEssenceKey",audioEssenceKey);},
    getTrackCacheBySpectrumId(spectrumId){return this.requireAdapter().getByIndex("trackCache","spectrumId",spectrumId);},
    getTrackCacheByRecognitionIndex(indexName,value){return value?this.requireAdapter().getByIndex("trackCache",indexName,value):Promise.resolve(null);},
    addTrackCache(record){return this.requireAdapter().run("trackCache","readwrite",store=>store.add(record));},
    saveTrackCache(record){return this.requireAdapter().put("trackCache",record);},
    addBehaviorEvent(event){return this.requireAdapter().put("behaviorEvents",event);},
    getBehaviorEvents(){return this.requireAdapter().getAll("behaviorEvents");},
    saveUserModel(model){return this.requireAdapter().put("userModel",model);},
    getUserModel(id){return this.requireAdapter().get("userModel",id||"default");},
    saveRecommendations(record){return this.requireAdapter().put("recommendations",record);},
    getRecommendations(id){return this.requireAdapter().get("recommendations",id||"daily");}
  };

  /* /src/core/analyzer.js */
  const GPAnalyzer={
    schemaVersion:GP_FEATURE_SCHEMA_VERSION,
    database:GPDatabase,
    async readCached(contentKey){
      if(!contentKey)return null;
      const record=await this.database.getTrackFeatures(contentKey);
      return record&&record.schemaVersion===this.schemaVersion&&record.spectrumVersion===GP_SPECTRUM_ALGORITHM_VERSION&&record.spectrumStatus==="complete"?record:null;
    },
    createFeatureRecord(track,features){
      const data=features||{};
      return {
        contentKey:track.contentKey,
        spectrumId:track.spectrumId||track.audioEssenceKey||track.contentKey,
        audioEssenceKey:track.audioEssenceKey||track.spectrumId||track.contentKey,
        recognitionSchemaVersion:GP_RECOGNITION_SCHEMA_VERSION,
        metadata:{name:track.name||"",title:track.title||"",artist:track.artist||"",duration:Number(track.duration)||0,genre:track.genre||null,genreSource:track.genreSource||null},
        mfcc:data.mfcc&&Array.isArray(data.mfcc.mean)?{
          mean:data.mfcc.mean.slice(0,13),stdev:Array.isArray(data.mfcc.stdev)?data.mfcc.stdev.slice(0,13):[],frames:Number(data.mfcc.frames)||0,
          sampleRate:Number(data.mfcc.sampleRate)||22050,frameSize:Number(data.mfcc.frameSize)||1024,nMels:Number(data.mfcc.nMels)||40,nMfcc:Number(data.mfcc.nMfcc)||13,
          spectralCentroid:Number.isFinite(data.mfcc.spectralCentroid)?data.mfcc.spectralCentroid:null,
          spectralFlatness:Number.isFinite(data.mfcc.spectralFlatness)?data.mfcc.spectralFlatness:null,
          spectralRolloff:Number.isFinite(data.mfcc.spectralRolloff)?data.mfcc.spectralRolloff:null,
          spectralBandwidth:Number.isFinite(data.mfcc.spectralBandwidth)?data.mfcc.spectralBandwidth:null,
          zeroCrossingRate:Number.isFinite(data.mfcc.zeroCrossingRate)?data.mfcc.zeroCrossingRate:null,
          bassRatio:Number.isFinite(data.mfcc.bassRatio)?data.mfcc.bassRatio:null,midRatio:Number.isFinite(data.mfcc.midRatio)?data.mfcc.midRatio:null,
          highRatio:Number.isFinite(data.mfcc.highRatio)?data.mfcc.highRatio:null,spectralFlux:Number.isFinite(data.mfcc.spectralFlux)?data.mfcc.spectralFlux:null,
          crestFactor:Number.isFinite(data.mfcc.crestFactor)?data.mfcc.crestFactor:null,dynamicRangeDb:Number.isFinite(data.mfcc.dynamicRangeDb)?data.mfcc.dynamicRangeDb:null,
          mfccDelta:Number.isFinite(data.mfcc.mfccDelta)?data.mfcc.mfccDelta:null
        }:null,
        mfccSummary:data.mfccSummary||null,
        mood:data.mood||null,
        inferredGenre:data.inferredGenre||null,
        genreSecondary:data.genreSecondary||null,
        genreScores:Array.isArray(data.genreScores)?data.genreScores.slice(0,3):null,
        genreConfidence:Number.isFinite(data.genreConfidence)?data.genreConfidence:null,
        genreSource:data.genreSource||null,
        energy:Number.isFinite(data.energy)?data.energy:null,
        energyDb:Number.isFinite(data.energyDb)?data.energyDb:null,
        loudnessDb:Number.isFinite(data.loudnessDb)?data.loudnessDb:null,
        bpm:Number.isFinite(data.bpm)?data.bpm:null,
        bpmConfidence:Number.isFinite(data.bpmConfidence)?data.bpmConfidence:null,
        sampleRate:Number.isFinite(data.sampleRate)?data.sampleRate:null,
        channels:Number.isFinite(data.channels)?data.channels:null,
        peaks:Array.isArray(data.peaks)?data.peaks.slice(0,160):null,
        spectrumVersion:data.spectrumVersion||null,
        spectrumStatus:data.spectrumStatus||null,
        schemaVersion:this.schemaVersion,
        analyzedAt:Date.now()
      };
    },
    save(track,features){
      if(!track||!track.contentKey)return Promise.reject(new Error("Track contentKey is required"));
      return this.database.saveTrackFeatures(this.createFeatureRecord(track,features));
    },
    async saveSpectrum(track,features){
      if(!track||!track.contentKey)throw new Error("Track contentKey is required");
      const existing=await this.database.getTrackFeatures(track.contentKey).catch(()=>null);
      return this.database.saveTrackFeatures(this.createFeatureRecord(track,Object.assign({},existing||{},features||{},{spectrumVersion:GP_SPECTRUM_ALGORITHM_VERSION,spectrumStatus:"complete"})));
    },
    analyze(track){
      return analyzeTrackSpectrum(track);
    }
  };

  /* /src/core/audio.js — compatibility bridge; the proven 3.5.3 runtime stays authoritative. */
  const GPAudioCore={
    runtime:null,
    bindRuntime(runtime){this.runtime=Object.freeze(Object.assign({},runtime));return this;},
    getState(){return this.runtime&&this.runtime.getState?this.runtime.getState():null;},
    play(){return this.runtime&&this.runtime.play?this.runtime.play():undefined;},
    pause(){return this.runtime&&this.runtime.pause?this.runtime.pause():undefined;},
    toggle(){return this.runtime&&this.runtime.toggle?this.runtime.toggle():undefined;},
    loadTrack(index,autoplay){return this.runtime&&this.runtime.loadTrack?this.runtime.loadTrack(index,autoplay):undefined;},
    next(){return this.runtime&&this.runtime.next?this.runtime.next():undefined;},
    previous(){return this.runtime&&this.runtime.previous?this.runtime.previous():undefined;}
  };

  /* /src/ui/galaxy.js and /src/ui/timeline.js — module boundaries only, no Beta UI mutation. */
  const GPUIModules={
    galaxy:{status:"reserved",mount:null},
    timeline:{status:"reserved",mount:null}
  };

  const gpIndexedDB=new GPIndexedDBAdapter();
  GPDatabase.use(gpIndexedDB);
  const GP=window.GP={
    generation:6,
    version:"6.3.0",
    architecture:"Harmonic Lake",
    engines:{core:"GP Core 3.0",fusion:"GP Fusion Engine 2.0",motion:"GP Motion Engine 3.1",spatial:"GP Spatial Engine 1.1",spectrum:"GP Spectrum Engine 2.0",recognition:"GP Spectrum ID 1.0",neural:"GP Neural Engine 2.0 — Resonance Boost"},
    paths:{core:["audio.js","database.js","analyzer.js","recognition.js"],ui:["galaxy.js","timeline.js"],storage:["indexeddb.js"]},
    core:{audio:GPAudioCore,database:GPDatabase,analyzer:GPAnalyzer},
    ui:GPUIModules,
    storage:{adapter:gpIndexedDB,indexeddb:GPIndexedDBAdapter},
    performance:{lastImport:null,libraryRenderCommits:0,spectrum:{queued:0,completed:0,cacheHits:0,failed:0}},
    future:{architecture:"Electron Lake",storageAdapter:"storage/sqlite.js",delivery:"EXE"}
  };

  const UI_EN={
    "播放器":"Player","歌单":"Library","听歌历史":"Listening History","设置":"Settings","更新日志":"Changelog",
    "播放队列":"Queue","音效":"Sound","每日推荐":"Daily Mix","清空":"Clear","接下来播放":"Up Next",
    "添加文件":"Add Files","添加文件夹":"Add Folder","搜索歌曲或歌手":"Search songs or artists",
    "排序：原始顺序":"Sort: Original","原始顺序":"Original order","歌手 A–Z":"Artist A–Z","歌名 A–Z":"Title A–Z",
    "今天":"Today","本周":"This Week","本月":"This Month","本年":"This Year","全部":"All","听歌时间":"Listening Time","最近最爱":"Recent Favorites","听歌数据":"Listening Data",
    "听歌时长排行 Top 50":"Top 50 Listening Time","选定时间段内的听歌时长":"Listening time in selected range",
    "外观":"Appearance","界面语言 / Language":"Interface Language","外观模式":"Appearance Mode","浅色":"Light","深色":"Dark","自动":"Auto",
    "主题色":"Accent Color","背景效果":"Background Effect","灵动光晕":"Ambient Glow","封面取色":"Cover Color","封面虚化":"Blurred Cover",
    "播放行为":"Playback","专辑封面显示方式":"Album Art Display","随唱片旋转":"Rotate with Disc","静态展示":"Static Cover",
    "交叉淡入淡出 Crossfade":"Crossfade","切歌时平滑过渡，而不是硬切":"Smooth transitions between songs","时长":"Duration",
    "文字":"Typography","字体":"Font","字体大小":"Font Size","字体粗细":"Font Weight","细":"Light","粗":"Bold",
    "均衡器 EQ":"Equalizer","原始":"Flat","低音增强":"Bass Boost","人声增强":"Vocal Boost","高音明亮":"Bright Treble","自定义":"Custom",
    "显示器音响":"Monitor Speakers","显示器音响靠墙补偿：削减低频和低中频闷感，补回人声清晰度与空气感":"Wall-proximity compensation for monitor speakers: reduces bass and low-mid muddiness while restoring vocal clarity and air.",
    "暂停":"Pause","关闭":"Off","播完暂停":"Stop After Song","未选择歌曲":"No Song Selected","拖入或导入音乐开始播放":"Drop or import music to begin",
    "歌单顺序":"Library Order","手动播放列表":"Manual Queue","从播放队列移除":"Remove from queue","拖拽排序":"Drag to reorder",
    "下一首播放":"Play Next","加入播放队列":"Add to Queue","从歌单移除":"Remove from Library","生成推荐歌单":"Generate Mix","播放推荐":"Play Mix","播放推荐歌单":"Play Daily Mix",
    "0 分钟":"0 minutes","0 首等待":"0 queued","0 首歌":"0 songs","15 分钟后":"After 15 minutes","30 分钟后":"After 30 minutes","45 分钟后":"After 45 minutes","60 分钟后":"After 60 minutes",
    "Aa 你好，世界 Glass Player 123":"Aa Hello, World — Glass Player 123","New York（衬线）":"New York (Serif)","中文":"Chinese",
    "UI 主题色跟随当前歌曲封面":"Match UI accent to current cover","按你的跳过/听完习惯 + 语言/风格自动调权重":"Weighted by skips, completions, language and genre",
    "比特率":"Bitrate","播放":"Play","播客":"Podcast","播完这首后暂停":"Stop after this song","取消定时":"Cancel Timer","采样率":"Sample Rate","声道":"Channels","格式":"Format","文件信息":"File Information","响度":"Loudness","风格":"Genre","能量":"Energy","分析中…":"Analyzing…","未检测到":"Not detected",
    "电子":"Electronic","古典":"Classical","歌曲名称 A–Z":"Song Title A–Z","歌手名称 A–Z":"Artist Name A–Z","顺序播放":"Sequential",
    "界面配色":"Interface Color","开启后会自动识别当前浅色/深色模式，从封面提取主色并调整饱和度与明度，确保按钮和文字始终清晰可读，不会出现看不清的配色。":"Extracts a readable accent from the current cover and adapts it for light or dark mode.",
    "灵动光晕：使用主题色的流动光斑；封面取色：从当前歌曲封面提取主色作为背景色块；封面虚化：将封面放大模糊铺满背景，类似 Apple Music 动态背景。":"Ambient Glow uses animated accent blobs; Cover Color extracts a dominant color; Blurred Cover fills the background with a softened album image.",
    "可变字体会获得最平滑的粗细变化；普通字体会自动匹配最接近的字重。":"Variable fonts provide the smoothest weight changes; standard fonts use the closest available weight.",
    "还没有音乐":"No music yet","点击上方按钮导入，或直接把歌曲/文件夹拖进窗口":"Import above, or drop songs and folders into the window","封面会自动从 MP3/FLAC/M4A 中识别":"Artwork is read automatically from MP3, FLAC and M4A files",
    "歌曲文件不会保存到磁盘外，刷新页面需要重新导入；听歌记录会保留。":"Audio files never leave your device. Reimport after refresh; listening history is retained.",
    "松开鼠标以添加音乐":"Release to add music","睡眠定时":"Snooze","选择字体":"Choose Font","听歌记录":"Listening History","当前版本 6.3.0":"Current Version 6.3.0","版本 3.0":"Ver. 3.0","导出日志":"Export Log","打开悬浮播放器":"Open Floating Player",
    "音乐库数据":"Library Data","重新扫描全部歌曲":"Rescan All Songs","重新读取当前导入歌曲的 Genre、文件名信息、时长与封面；保留 Spectrum ID、MFCC、Energy、BPM 和收听历史。":"Reread Genre, filename metadata, duration and artwork from imported songs while preserving Spectrum ID, MFCC, Energy, BPM and listening history.",
    "重新扫描全部歌曲？":"Rescan all songs?","将从当前导入的音频文件重新读取 Genre、文件名信息、时长和封面，并覆盖缓存中的旧 metadata。Spectrum ID、MFCC、Energy、BPM 与收听历史不会改变。":"The current audio files will be reread for Genre, filename metadata, duration and artwork, replacing stale cached metadata. Spectrum ID, MFCC, Energy, BPM and listening history will remain unchanged.","取消":"Cancel","开始扫描":"Start Scan",
    "精选字体":"Curated Fonts","未知艺人":"Unknown Artist","未知":"Unknown","计算中…":"Calculating…","解码中…":"Decoding…","单声道":"Mono","立体声":"Stereo","版本列表":"Version List",
    "Poly Sync 40 补偿：补低频并压低人声凸起的中频":"Poly Sync 40 compensation: restore bass and reduce forward vocal mids",
    "Bose QC35 补偿：收低频、补中高频空气感":"Bose QC35 compensation: reduce bass and add upper-mid/high air",
    "Bose QC Earbuds 2024 补偿：收窄 150-400Hz 并提亮高频":"Bose QC Earbuds 2024 compensation: tighten 150–400 Hz and brighten treble"
  };
  Object.assign(UI_EN,{
    "空间音效":"Spatial Audio","空间音效开关":"Spatial Audio toggle","了解空间音效":"About Spatial Audio","声音":"Sound","设备":"Devices",
    "桌面音响":"Desktop Speakers","监听音箱":"Studio Monitors","宽阔舞台":"Wide Stage",
    "前置双耳":"Front Binaural","现场大厅":"Live Hall","影院":"Cinema","梦境":"Dreamscape"
  });
  const i18nTextOriginal=new WeakMap();
  const i18nAttrOriginal=new WeakMap();
  function tr(zh,en){return uiLanguage==="en"?en:zh;}
  function translateTree(root){
    if(!root)return;
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode(node){return /\S/.test(node.nodeValue||"")&&!["SCRIPT","STYLE"].includes(node.parentElement?.tagName)?NodeFilter.FILTER_ACCEPT:NodeFilter.FILTER_REJECT;}});
    const nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
    nodes.forEach(node=>{if(!i18nTextOriginal.has(node))i18nTextOriginal.set(node,node.nodeValue);const original=i18nTextOriginal.get(node),key=original.trim(),replacement=uiLanguage==="en"?UI_EN[key]:key;if(uiLanguage==="en"&&replacement)node.nodeValue=original.replace(key,replacement);else node.nodeValue=original;});
    root.querySelectorAll?.("[placeholder],[title],[aria-label]").forEach(el=>{
      if(!i18nAttrOriginal.has(el))i18nAttrOriginal.set(el,{placeholder:el.getAttribute("placeholder"),title:el.getAttribute("title"),aria:el.getAttribute("aria-label")});
      const values=i18nAttrOriginal.get(el);[["placeholder",values.placeholder],["title",values.title],["aria-label",values.aria]].forEach(([attr,value])=>{if(value!==null)el.setAttribute(attr,uiLanguage==="en"?(UI_EN[value]||value):value);});
    });
  }
  function applyLanguage(){
    document.documentElement.lang=uiLanguage==="en"?"en":"zh-CN";
    $$("#languageSeg button").forEach(button=>button.classList.toggle("active",button.dataset.lang===uiLanguage));
    if(typeof render==="function")render(searchInputSafe());
    if(typeof syncSortUI==="function")syncSortUI();
    if(typeof renderMiniQueue==="function")renderMiniQueue();
    if(typeof renderChangelog==="function")renderChangelog();
    if(typeof renderHistory==="function")renderHistory();
    if(typeof updateTrackInfoCard==="function"&&currentIndex>=0)updateTrackInfoCard(playlist[currentIndex]);
    translateTree(document.body);
    if(typeof renderSpatialInfo==="function")renderSpatialInfo();
    if(typeof syncTraditionalPiP==="function")syncTraditionalPiP(true);
    if(currentIndex===-1){setNowPlayingTitle(tr("未选择歌曲","No Song Selected"));$("#nowArtist").textContent=tr("拖入或导入音乐开始播放","Drop or import music to begin");}
  }

  /* ================= built-in changelog ================= */
  const RELEASES = [
    {
      version:"Unreleased", date:"待定", kind:"ideas",
      summary:"GP Gen 6–8 产品路线：依次实现音乐时间机器、音乐银河和基于 MFCC + BPM 的智能随机/每日推荐；Electron Lake 与 EXE 迁移正式顺延至 Gen 9+。",
      sections:[
        {title:"Generation Roadmap & Navigation",items:[
          "Gen 6–8 将继续运行于 Harmonic Lake HTML 架构；左侧侧边栏会在“设置”上方依次加入“音乐时间机器”和“音乐银河”两个入口。",
          "这些按钮与界面目前只记录为路线，不在 5.4.1 创建占位页面或未完成交互。"
        ]},
        {title:"Gen 6 — 音乐时间机器",items:[
          "歌曲文件导入后读取 metadata，从中提取年份、艺人和专辑，并生成可横向拖拽的音乐时间轴。",
          "时间轴以年份为主坐标，例如 2000 / 2010 / 2020；歌曲和艺人落在对应年份附近，可通过左右拖拽浏览整个音乐库的时间跨度。",
          "基础记录采用 { title, artist, year }，例如《十年》/ 陈奕迅 / 2003；专辑作为补充展示与聚合字段。"
        ]},
        {title:"Gen 7 — 音乐银河",items:[
          "把每首歌曲映射为星空中的一个略带雾感的发光点；MFCC 音色距离较近的歌曲在二维空间中彼此靠近，并结合 BPM 与 Genre 形成音乐星系和风格聚类。",
          "歌曲特征经过距离计算和二维降维后交给 Canvas/WebGL 绘制；不同区域上方以轻微发光的边缘字体标注星系名称或风格。",
          "Hover或点击只显示精简歌曲信息。指针移动速度过快时暂停hover解析，避免高速扫过大量星点造成卡顿。",
          "视觉目标是高度还原真实银河：星点保持柔和、朦胧和层次感，不把音乐库画成普通散点图。"
        ]},
        {title:"Gen 8 — Galaxy-Aware Recommendation",items:[
          "使用音乐银河缓存的 MFCC + BPM 距离重度优化随机播放与每日推荐，使单个推荐歌单在风格、音色和 tempo 上保持合理连贯。",
          "算法仍需保留新鲜度、多样性与随机性，不能因为声学距离接近而无限重复同一艺人或同一小型星系。",
          "MFCC、BPM、二维坐标和聚类结果继续写入 IndexedDB，歌曲未变化时不重复分析。"
        ]},
        {title:"Gen 9+ — Electron Lake",items:[
          "Electron Lake、SQLite和从单文件HTML迁移为桌面EXE的计划由原Gen 5+正式推迟至Gen 9及以后。",
          "届时仍保持 Core / UI / Storage 边界，以 storage/sqlite.js 替换 storage/indexeddb.js，避免重写播放器界面、Neural模型和上层业务。"
        ]}
      ]
    },
    {
      version:"6.3.0", date:"2026-07-22", kind:"minor",
      summary:"HARMONIC UPDATE：GP Core 3.0 将 Glass Player 从单体 HTML 物理拆分为 index.html、app.css 与 app.js，为后续开发建立清晰文件边界，同时保持现有播放逻辑、数据结构、界面层叠与执行时机不变。",
      sections:[
        {title:"GP Core 3.0 — Physical Separation",items:[
          "原有唯一主 style 内容按原始顺序完整迁移到 app.css；所有 selector、覆盖规则与层叠先后保持不变。",
          "原有主 script 内容按原始顺序完整迁移到 app.js；最外层 IIFE、strict mode、脚本在 body 末尾的执行位置与同步加载时机全部保留。",
          "index.html 仅以普通 stylesheet link 和非 module、非 defer、非 async 的 script 标签连接两个外部文件，不进行模块化、重构、重命名或格式化。"
        ]},
        {title:"Harmonic Baseline",items:[
          "完整的 Glass Player 6.2.2 单文件版本以不可修改基准保存在 original/Glass Player 6.2.2.html，可用于逐字符回拼和后续回归核对。",
          "双 Deck、Crossfade、EQ、GP Spatial Engine、PiP、Queue、Shuffle timeline、Spectrum ID、MFCC、BPM、Energy、听歌记录、推荐、Motion Engine、SSE、主题与语言均保持原有实现。",
          "localStorage key、IndexedDB 名称与版本、object store、index、schema、metadata、behaviorEvents、userModel、recommendations 与 trackCache 未迁移、未改名、未清理。"
        ]},
        {title:"Zero-Logic Contract",items:[
          "本次更新不包含性能优化、旧代码清理、重复 CSS 合并或架构模块化；除 6.3.0 发布信息与本条更新日志外，不改变任何运行逻辑。",
          "拆分产物通过原件哈希、CSS/JavaScript 内容顺序、IIFE 边界、脚本语法、外链位置与资源路径检查。"
        ]}
      ]
    },
    {
      version:"6.2.2", date:"2026-07-20", kind:"patch",
      summary:"HOTFIX BUILD：GP Spatial Engine 1.1 将八种空间状态重构为完全固定、可预测的调音，并以 400ms equal-power A/B Bus 切换消除播放中的声场漂移、音色跳变和音量呼吸。",
      sections:[
        {title:"GP Spatial Engine 1.1 — Static Presets",items:[
          "彻底移除播放过程中的 Correlation 定时器、100ms 参数刷新、动态 Width、动态 Reflection / Reverb / Chorus / HRTF 保护、Haas 与自动 Makeup Gain。Genre、BPM、MFCC、Energy、播放/暂停、切歌、Seek 和 Crossfade 均不会触发空间参数更新。",
          "Desktop Speakers、Studio Monitors、Wide Stage、Front Binaural、Live Hall、Cinema 与 Dreamscape 全部使用发布时固定参数；关闭开关构成第八种 No Spatial Audio 状态。",
          "同一模式播放期间 Low Side、Mid/High Width、Crossfeed、HRTF、四路 Reflection、Side Reverb、Chorus、Pre Gain 与 Output Trim 不会自行变化。"
        ]},
        {title:"400ms Equal-Power A/B Bus",items:[
          "Spatial Engine 预建两套轻量 Bus。正常播放只有当前 Bus 接入；用户主动切换模式时，未使用 Bus 写入全部固定参数并从 0 淡入，旧 Bus 同时以 equal-power 曲线从 1 淡出。",
          "400ms 结束后旧 Bus 输入立即断开，Dreamscape 之外的 Chorus LFO 停止。连续快速选择会只保留最后一个待切换模式，不会在半途重写仍可听见的 Bus。",
          "暂停、恢复、Seek、切歌与双 Deck Crossfade 不重建 Bus、不重新淡入空间模式，也不改变当前参数。"
        ]},
        {title:"True Bypass & Stable Output",items:[
          "No Spatial Audio 直接使用原有 post-EQ Dry Master 路径；两套 Spatial Bus 输入完全断开，HRTF、Reflection、Convolver、Width 与 Chorus 不再获得音频，Chorus LFO 同步停止。",
          "每套 Spatial Bus 使用固定 0.72 Pre Gain 与每模式固定 Output Trim，不存在实时峰值追踪、自动响度补偿或动态增益。",
          "常驻 Master Compressor 已移除。每套 Bus 末端仅保留 threshold -1dB、knee 0、ratio 12、attack 0.003、release 0.06 的轻量峰值安全器；原始 Dry 路径完全绕过它。"
        ]},
        {title:"Deterministic Space",items:[
          "所有模式彻底移除 Haas。Desktop / Studio 只以极轻 Crossfeed 为主且关闭 HRTF；Front 以 HRTF 为主；Wide 主要依靠静态 M/S Width；Hall / Cinema 只使用有限 Reflection 与 Side Reverb；只有 Dreamscape 运行 0.18Hz、1ms Depth 的轻 Chorus。",
          "四路 Early Reflection 固定为 8ms/-0.55、13ms/+0.45、21ms/-0.35、31ms/+0.65，内部 Gain 永不随机变化。",
          "0.55s、0.60s 与 0.75s IR 缓存在引擎初始化时以固定种子一次性生成并由两套 Bus 永久复用；不随歌曲、模式切换、主题或播放状态重新生成。"
        ]},
        {title:"UI & Preference Hotfix",items:[
          "空间开关现在记住上一次选择。关闭后再打开会恢复原模式，不再强制跳回 Desktop Speakers。现有七按钮布局、开关、设置存储键与中英文名称保持不变。",
          "倒感叹号说明弹窗提升到页面顶层定位，绕过 Sound 滚动 sector 的嵌套合成限制；它现在直接采样最终页面背景并继续复用 Snooze 的玻璃材质和 Motion 生命周期。",
          "EQ、Crossfade、Spectrum、MFCC、BPM、Energy、Queue、推荐、行为模型与听歌记录没有改动，也不会因本次更新重新分析或迁移。"
        ]}
      ]
    },
    {
      version:"6.2.1", date:"2026-07-20", kind:"patch",
      summary:"HOTFIX BUILD：修复空间音效说明弹窗未真正接入 GP Motion Engine 公共玻璃材质的问题。",
      sections:[
        {title:"Spatial Popover Glass",items:[
          "倒感叹号说明弹窗现在直接复用 Snooze、歌单排序与字体选择器的 gp-popover 底层契约，不再维护独立的背景模糊方案。",
          "弹窗统一使用当前主题计算出的半透明表面、8px contextual blur、低强度饱和度、边框与阴影；深浅主题和封面背景变化时会同步更新。",
          "保留原有七条空间模式说明、100ms hover 响应和点击立即显示逻辑，不改动 Spatial Audio Graph、模式参数或用户音频数据。"
        ]}
      ]
    },
    {
      version:"6.2.0", date:"2026-07-20", kind:"minor",
      summary:"AUDIO UPDATE：引入 GP Spatial Engine 1.0，在现有双 Deck、Crossfade 与 EQ 之后加入单实例、低负荷、相位受保护的七模式空间声场。",
      sections:[
        {title:"GP Spatial Engine 1.0",items:[
          "公共音频链更新为 Crossfade Output → Existing EQ → Spatial Engine → Limiter → Master Gain；继续只使用原来的 AudioContext 和两只 Deck，不创建第二套播放、Spectrum、MFCC、BPM 或 Energy 运行时。",
          "所有 Panner、Delay、Filter、Convolver、Gain 与相位检测节点首次播放时只创建一次。模式切换只用 120ms AudioParam Ramp 改变参数，不断线、不重建 Audio Graph。",
          "空间开关关闭时同时绕过 Spatial Wet Bus 与空间输出 Limiter，恢复真正的 EQ 后原始双声道直通；不会用变响制造更沉浸的错觉。"
        ]},
        {title:"Seven Spatial Modes",items:[
          "加入桌面音响、监听音箱、宽阔舞台、前置双耳、现场大厅、影院与梦境七种固定方案，分别侧重自然前置、准确中央、左右宽度、头外定位、厅堂距离、影院深度与漂浮氛围。",
          "低频使用 120Hz Mid / Side 约束，中频与高频分段扩宽；Crossfeed、并行 HRTF、四路早期反射、Side-only 短混响以及受限 Chorus / Haas 按模式组合。",
          "开关开启默认选择桌面音响；关闭时隐藏选择滑块但保留七个入口，直接点击任一模式会在原位置淡入滑块并同步开启。"
        ]},
        {title:"Phase & Output Protection",items:[
          "播放且页面可见时最多每 100ms 计算一次左右相关性；相关性降低时平滑收窄 High Side、Reflection 与 Reverb，负相关时关闭 Haas / Chorus 并强制低频 Side 归零。",
          "暂停或关闭 Spatial 后停止检测；隐藏页面时检测最高降至每秒两次。四条 Reflection 与一次生成的 0.9 秒 Stereo IR 是固定上限。",
          "轻模式预留约 -3dB、强模式约 -4.5dB 的内部叠加余量，并以 -2dB / 20:1 Limiter 保护峰值。"
        ]},
        {title:"Sound UI & Motion",items:[
          "EQ 重排为声音与设备两组；通用音色和针对 QC35、QC Earbuds、Poly Sync 40、靠墙显示器音响的设备补偿不再混在同一行。",
          "空间音效位于 EQ 与响度之间。倒感叹号按钮立即播放上下分离再无抽搐回弹的动效，hover 100ms 或点击直接显示七条通俗短说明。",
          "通用 segmented 底层增加按钮间距和文字两侧安全余量，滑块继续依据当前按钮的真实尺寸定位，不强制统一宽度。",
          "选择滑块改为单段连续位移与宽度插值，取消中途拉伸和二次落位；连续切换会从当前视觉位置平滑接续。关闭空间音频会立即清除旧模式的滑块、强调文字和按压残影。",
          "顺序、随机与单曲循环的图标在固定 22px 画布内只做原位 opacity 淡出/淡入，消除路径替换时的上下抽搐。页面与 sector 的 Fade 生命周期统一公开为 GP.motion 底层接口。"
        ]},
        {title:"Traditional PiP Clarity",items:[
          "Blurred Cover 小窗背景改为复用主界面约 58px 的柔化尺度并向画布外扩采样，不再清晰显示封面细节或露出模糊边缘。",
          "封面绘制边界与前景几何对齐到实际设备像素，改善小尺寸窗口的封面和文字锐度，同时保持固定 1080p 轨道、静态背景缓存与 60fps 动态前景。"
        ]}
      ]
    },
    {
      version:"6.1.0", date:"2026-07-20", kind:"minor",
      summary:"SNOW LEOPARD 2.0：在功能、视觉和本地用户数据完全不变的前提下，清理长期迭代留下的不可达旧实现，缩小单文件体积并降低首次解析负担。",
      sections:[
        {title:"Dead Runtime Removal",items:[
          "移除已被传统视频画中画完全替代的旧 Document PiP 文档、样式、队列镜像与同步生命周期；当前传统 PiP 的 1080p 固定画布、60fps 前景和静态背景缓存保持不变。",
          "移除 return 之后永远不会执行的旧侧边栏 WAAPI 动画分支，以及没有调用者的早期动效辅助函数。"
        ]},
        {title:"Parser & History Consolidation",items:[
          "移除已经被统一 metadata 管线替代的独立 ID3 / FLAC Genre 旧解析器；实际导入、重新扫描、封面与文件信息读取继续使用当前完整解析路径。",
          "移除已经被 5.9.0 索引化听歌记录渲染器替代的 renderHistoryLegacy；现行听歌统计、喜好、时段模型和可视化逻辑不变。"
        ]},
        {title:"User Data Safety Contract",items:[
          "不清空、不迁移也不重命名任何 localStorage 或 IndexedDB 数据库、对象仓库与键；听歌记录、behaviorEvents、userModel、recommendations 和历史身份映射全部保留。",
          "Spectrum ID、MFCC、BPM、Energy、Genre、文件快照和重新扫描前后 identity 兼容路径全部保留；已经分析过的歌曲不会因为本次精简而重新分析。"
        ]},
        {title:"Zero Visual Change",items:[
          "保留全部现行 CSS 与层叠覆盖关系，不合并可能改变优先级的重复 selector；SSE、玻璃材质、响应式布局和 Motion Engine 的最终视觉输出不变。",
          "本次只删除经引用审计确认不可达的旧 JavaScript，当前播放、导入、Queue、历史、设置、更新日志和传统 PiP 的用户路径不变。"
        ]}
      ]
    },
    {
      version:"6.0.4", date:"2026-07-20", kind:"patch",
      summary:"HOTFIX BUILD：固定传统 PiP 视频轨道尺寸，消除缩放时窗口自放大与右边界抽搐，并将静态背景与高帧率动态内容彻底分层。",
      sections:[
        {title:"Stable PiP Geometry",items:[
          "视频轨道在整个 PiP 生命周期内固定为 1920 × 1080；拖动窗口只连续调整内部封面与文字比例，不再改变 Canvas 固有分辨率或触发 Edge 重设窗口大小。",
          "移除 440px、320px 等离散布局跳点，改为依据小窗宽度连续插值封面尺寸、位置和字号，右边界不再跨阈值突然位移。"
        ]},
        {title:"Layered Rendering",items:[
          "背景、封面取色与 Blurred Cover 缓存为静态层，仅在歌曲、主题、Accent 或背景模式变化时重建；高成本背景滤镜不进入逐帧循环。",
          "前景封面、歌名、播放进度、时间和播放状态在独立动态层合成，视频流从 3fps 恢复为最高 60fps。",
          "固定 1080p 超采样源为小尺寸窗口提供稳定清晰度，同时避免 4K 背景每帧重绘导致播放卡顿。"
        ]},
        {title:"Title Marquee",items:[
          "歌名能够完整显示时保持静止；超出可用宽度时先停顿 1.1 秒，再以恒定速度连续循环滚动。",
          "滚动尾部保留间距并接回下一轮标题，不截断为省略号；更换歌曲、字体、粗细或窗口宽度后重新从歌名开头计时。"
        ]}
      ]
    },
    {
      version:"6.0.3", date:"2026-07-20", kind:"patch",
      summary:"HOTFIX BUILD：修复传统 PiP 在暂停时冻结设置画面的问题，并为小尺寸窗口加入清晰度优先的紧凑构图与低负荷渲染策略。",
      sections:[
        {title:"True Live Synchronization",items:[
          "传统 PiP 视频处于暂停时，主题、背景、字体、字号、粗细或 Accent 改动会短暂推送一帧更新后恢复暂停，不会启动主音频，也不需要重新打开小窗。",
          "PiP 窗口尺寸变化被直接监听；缩放结束后按照真实宽高重新选择构图和像素输出。"
        ]},
        {title:"Compact Clarity",items:[
          "小尺寸 PiP 自动放大封面、歌名与歌手字号，减少次要说明占用，避免把完整桌面构图整体压缩成模糊缩略图。",
          "封面缺失时只保留干净的半透明封面底板，彻底移除封面中心的圆点占位符。",
          "Blurred Cover 在紧凑尺寸下降低模糊半径，前景原始封面始终不参与背景滤镜。"
        ]},
        {title:"Playback-First Performance",items:[
          "Canvas 分辨率按 PiP 窗口实际物理尺寸进行约 2.15 倍超采样：小窗从 1600px 起步，只有真正放大时才逐级提升至 4K。",
          "视频流限制为 3fps，播放进度画面最多约每 480ms 重绘一次；主题和字体等用户操作仍即时刷新，避免 4K 背景滤镜持续争抢 GPU。"
        ]}
      ]
    },
    {
      version:"6.0.2", date:"2026-07-20", kind:"patch",
      summary:"HOTFIX BUILD：重构传统 PiP 的实时设置同步、背景分层与像素输出，使主题、字体和背景调整无需关闭小窗即可生效。",
      sections:[
        {title:"Live Settings Sync",items:[
          "深色/浅色/自动主题、Accent、背景模式、界面语言、字体、字体大小和字体粗细统一进入 PiP 重绘信号；设置变化在当前小窗内直接更新，不再要求重新打开。",
          "自适应封面 Accent 异步完成后也会单独触发同步；同一动画帧内的连续设置更新会合并为一次绘制。"
        ]},
        {title:"Distinct Background Modes",items:[
          "灵动光晕使用克制的 Accent 光斑；封面取色使用封面提取的三色空间渐变；封面虚化才绘制真实封面背景，三种模式不再被同一层模糊覆盖。",
          "移除视频画面外围的玻璃面板描边与封闭边界，让封面、文字和背景直接组成一张完整画面。"
        ]},
        {title:"Adaptive High Resolution",items:[
          "PiP Canvas 按屏幕物理像素自动选择 1920、2K 至最高 3840 × 2160 输出；4K 屏幕不再继续使用固定 1280 × 720 视频源。",
          "高清缩放在设计坐标层统一完成，前景封面保持原始 coverUrl、高质量采样且不应用背景模糊；文字阴影模糊被移除，字体边缘更清楚。"
        ]}
      ]
    },
    {
      version:"6.0.1", date:"2026-07-20", kind:"patch",
      summary:"HOTFIX BUILD：悬浮播放器由 Document PiP 改为传统视频画中画，移除文件来源地址栏，并以高清画布重新输出封面与播放信息。",
      sections:[
        {title:"Borderless Video PiP",items:[
          "停用带页面来源栏的 Document Picture-in-Picture 路径，改用 Edge 原生视频画中画外壳；悬浮窗不再显示 file 地址栏。",
          "上一首、播放/暂停与下一首继续通过浏览器原生 PiP 控件和现有 Media Session 接口控制 GP，音频、Web Audio 与 Spectrum 分析仍只运行一份。"
        ]},
        {title:"High-Resolution Visual Surface",items:[
          "使用 1280 × 720 高分辨率 Canvas 生成 PiP 视频画面，前景封面优先读取原始 coverUrl，不再把低分辨率 thumbUrl 放大为主封面。",
          "画面同步当前封面、歌名、歌手、进度、播放状态、深浅色、Accent、字体与字体粗细；只有画面或播放状态变化时才重绘。"
        ]},
        {title:"Lifecycle Hotfix",items:[
          "关闭 PiP 后立即停止临时 Canvas 视频轨道、移除隐藏 Video/Canvas 并断开主题观察器，避免后台持续绘制或占用 GPU。",
          "不支持传统画中画、权限被拒绝或创建失败时继续使用 GP 玻璃弹窗说明真实原因。"
        ]}
      ]
    },
    {
      version:"6.0.0", date:"2026-07-20", kind:"major",
      summary:"ACCESSIBILITY UPDATE：Glass Player 进入 Gen 6，以原生 Document Picture-in-Picture 带来真正置顶、可缩放且与主播放器双向同步的悬浮播放器。",
      sections:[
        {title:"GP Core 2.3 — Multi-Document Runtime",items:[
          "主页面继续作为唯一音频源；悬浮窗不复制 Audio、Web Audio、Spectrum 分析或播放状态，只调用现有上一首、播放/暂停、下一首与歌曲选择接口。",
          "当前歌曲、封面、进度、播放状态、主题、Accent、字体、粗细、语言和队列通过轻量同步层投射到同源 PiP 文档。",
          "窗口关闭、页面退出或浏览器拒绝创建时完整释放 Observer、Resize 计时器和临时引用，不残留第二套运行时。"
        ]},
        {title:"GP Fusion Engine 2.0 — Floating Player",items:[
          "Snooze 右侧加入无文字圆形悬浮播放器入口；两个错位圆角窗口组成图标，整组控制仍以 Snooze + PiP 的组合宽度保持居中。",
          "Document PiP 窗口由 Edge 保持在其他窗口上方，可由用户拖动位置并调整大小；上次宽高会作为下一次打开时的建议尺寸。",
          "静态封面、歌名、歌手、进度和上一首/播放/下一首构成核心界面；足够宽且足够高时才显示最多 5–8 首精简 Up Next，避免队列挤压播放器。",
          "不支持 API、页面环境未开放、权限拒绝或窗口创建失败时显示正式玻璃弹窗，并给出 secure、protocol 或浏览器错误信息。"
        ]},
        {title:"GP Motion Engine 3.1 — Responsive PiP Motion",items:[
          "入口图标 hover 300ms 后或点击时触发：后层窗口向右上、前层窗口向左下分离，再沿稳定曲线弹回原位。",
          "PiP 播放按钮与上一首/下一首沿用主播放器的圆形层级、Accent 状态和 500ms 微交互，不产生结束帧抽搐。",
          "窗口按真实宽高切换极小、紧凑、纵向、标准、超宽低高和大型队列布局；很窄但很长时封面转为上方静态展示，很宽但很矮时使用低高度横向布局。",
          "背景直接复用当前 Glow、封面取色或 Blurred Cover 状态与主题变量，不重新提取封面颜色，也不启动第二套动态背景。"
        ]}
      ]
    },
    {
      version:"5.9.0", date:"2026-07-20", kind:"minor",
      summary:"HOTFIX BUILD：重构听歌记录的数据读取路径，统一五个听歌时段，并确保喜好、时段结论和统计数据随新记录可靠刷新。",
      sections:[
        {title:"History Performance",items:[
          "Spectrum ID、旧歌曲键与歌手/歌名别名在进入听歌记录前一次性建立索引；排行榜、最近最爱和洞察不再为每一条历史记录反复遍历整个歌单。",
          "Top 50 行启用浏览器原生的屏外内容跳过，未进入可视区域的歌曲不再持续参与布局和绘制；封面继续按需解码，界面结构与视觉保持不变。",
          "排行榜、最近最爱与听歌数据进行批量 DOM 提交；提交期间跳过 SSE 的中间 Mutation 测量，内容稳定后只重新测量一次。"
        ]},
        {title:"Reliable Preference Refresh",items:[
          "听歌历史每次写入仍立即更新内存版本；当听歌记录页处于可见状态时，界面最多每 30 秒在空闲帧刷新一次，避免每 8 秒全量重绘。",
          "最爱歌曲、艺人、专辑、Genre、听歌时段、排行榜、图表与洞察都以同一历史版本签名失效，不会继续显示旧结论。",
          "Neural 长期偏好仍由有效行为触发，并限制为最多每分钟重建一次；缓存模型超过六小时或模型版本变化时会自动重建。"
        ]},
        {title:"Five Listening Periods",items:[
          "深夜 22:00–04:59、清晨 05:00–09:59、午间 10:00–14:59、下午 15:00–17:59、晚间 18:00–21:59。",
          "听歌记录的时段结论与 Neural Engine 的时间情境使用同一个底层时段函数；旧行为事件会在本版本首次模型重建时按新边界重新归类。"
        ]}
      ]
    },
    {
      version:"5.8.6", date:"2026-07-18", kind:"patch",
      summary:"HOTFIX BUILD：重新平衡播放器封面、上下安全留白与独立播放模式按钮间距，并把拖动圆点收紧为可透视滑轴的 Accent 玻璃材质。",
      sections:[
        {title:"Responsive Player Spacing",items:[
          "完整恢复 5.8.1 及更早版本的播放器内部排版参数：较大的内边距、190–330px 唱片范围以及歌曲信息到进度条的独立间距。",
          "随机播放、上一首、播放和下一首重新作为四项完整控制组居中，与参考截图保持相同的横向节奏。",
          "唱片、歌曲信息、进度、播放控制、音量和 Snooze 作为一个整体按播放器高度垂直居中，顶部与底部自然形成近似对称的空间。"
        ]},
        {title:"Transparent Accent Range Thumb",items:[
          "拖动圆点由 18px 收紧至 15px，仅比默认圆点大 1px，并继续保留当前 Accent 色相。",
          "显著降低玻璃填充与背景模糊，使滑轴直线能够真实穿透圆点显示；松手后仍立即恢复默认实心 Accent 圆点。"
        ]},
        {title:"Paused Turntable Seam Repair",items:[
          "空唱盘由带角向切线的环形高光改为连续径向亚克力明暗，暂停在任意旋转角度都不会再从圆心射出斜向亮条。",
          "唱针杆的 1px 外边框改为内部亚像素轮廓，避免 Edge 缩放时把斜边重采样成突兀白条；唱针造型、角度与运动时序保持不变。"
        ]}
      ]
    },
    {
      version:"5.8.5", date:"2026-07-18", kind:"patch",
      summary:"HOTFIX BUILD：重新校准播放器封面与底部交互区的垂直分配，修正播放控制行的真实视觉中心，并恢复滑轴圆点正确的默认与拖动状态。",
      sections:[
        {title:"Player Geometry Correction",items:[
          "封面在左侧播放器 sector 内明确下移，同时继续按 sector 的实际宽高自适应缩放；底部进度、控制、音量与 Snooze 仍固定在安全边距内。",
          "上一首、播放与下一首组成真正居中的三按钮主轴；播放模式按钮退出主轴排版并独立定位，其文字标签不再把整行图标向上或向右推偏。"
        ]},
        {title:"Range Thumb State Repair",items:[
          "未操作时恢复清晰的 Accent 实心圆点；只有鼠标按住并拖动期间才替换为保留同一 Accent 色相的半透明玻璃圆点。",
          "松开、取消拖动、在控件外松开或失去焦点都会立即销毁临时玻璃层；鼠标移走后不再残留错误的选中状态。"
        ]}
      ]
    },
    {
      version:"5.8.4", date:"2026-07-18", kind:"patch",
      summary:"HOTFIX BUILD：重做播放进度右侧四频段显示和设置滑轴选中材质，并重新分配播放器左区的封面与底部交互空间。",
      sections:[
        {title:"Pixel-Exact Spectrum Meter",items:[
          "四频段指示由四个 2.5px CSS 元素改为单一高 DPI Canvas；每次按实际显示尺寸与 devicePixelRatio 计算整数物理像素。",
          "四根柱在任何页面自适应缩放、Edge 缩放和 DPI 组合下共享同一个整数宽度与间距，并在窗口变化时重新居中绘制；四频段响度逻辑保持不变。"
        ]},
        {title:"Persistent Range Glass",items:[
          "时长、字体大小和字体粗细滑轴在聚焦或拖动期间持续保留真正的玻璃圆点，不再在鼠标松开时立即退回黑色 Accent 原生圆点。",
          "失焦后的原生圆点也使用独立半透明渐变、轻边框与阴影；深色背景下仍可辨认，但不会成为实心黑块。"
        ]},
        {title:"Responsive Player Rebalance",items:[
          "进度、播放控制、音量和 Snooze 组成固定的底部交互栈并贴近播放器底部安全边距，上方空间交还给封面与歌曲信息。",
          "唱片和静态封面按左侧 sector 自身宽度、高度和剩余控制区空间共同缩放；全屏时放大，窄窗或矮窗时按比例缩小，始终保持正方形与边框余量。"
        ]}
      ]
    },
    {
      version:"5.8.3", date:"2026-07-18", kind:"patch",
      summary:"HOTFIX BUILD：清除播放器相邻 sector 的错误阴影叠色，修复设置滑轴的实心圆点，并以可靠的测量与分阶段运动重写长歌名滚动。",
      sections:[
        {title:"Player Surface Repair",items:[
          "移除播放器左右两个玻璃 sector 各自向外扩散的阴影，只保留固定内边框；中央间隙和四个外角不再因双重投影形成与实时背景不同的暗色区域。",
          "播放器布局、玻璃透明度、圆角、主题色和内部内容保持不变。"
        ]},
        {title:"Range Glass Foundation",items:[
          "时长、字体大小和字体粗细滑轴在拖动时强制隐藏原生实心圆点的背景、边框、阴影与缩放，只显示独立覆盖的玻璃圆点。",
          "浅色与深色模式分别使用明确的低透明度表面、轻边框与 9px 背景模糊；滑轴圆点继续与弹窗材质分离。"
        ]},
        {title:"Deterministic Title Marquee",items:[
          "每次选歌后先显示歌名开头并短暂停顿；只有真实溢出的标题才建立双副本滚动轨道。滚动全程保持同一速度，并按当前页面缩放比例换算，使全屏与缩小窗口的肉眼速度一致。",
          "副本间距增至 88px，起点与完整一圈后的终点使用同一 14px 内边距；测量和位移统一使用缩放前 CSS 坐标，修复自适应缩放导致的欠移动、前抽和终点偏离。",
          "选歌、首次导入长标题、字体加载、进入播放页和窗口尺寸变化都会生成新的测量版本；旧动画立即取消，隐藏状态下持续重试而不会漏触发。"
        ]}
      ]
    },
    {
      version:"5.8.2", date:"2026-07-18", kind:"patch",
      summary:"HOTFIX BUILD：修复播放器响应式边界、Queue 更新抽搐、选择遮罩与标题滚动，重新分离弹窗和滑动圆点材质，并消除缩放时的字体毛刺与重影。",
      sections:[
        {title:"Player Geometry & Queue",items:[
          "播放器左右区域改为可收缩网格，右栏、Queue 内容和长歌名不再撑宽整个播放器；当前歌曲切换时复用现有 Queue 行，只更新播放状态和位置，避免右边界重建抽搐。",
          "唱片与静态封面按可用宽度、高度及边框余量共同缩放，在非全屏 Edge 窗口中保持居中且不贴边、不溢出。",
          "Sound 与其他分段选择器加入尺寸和字体加载监听，窗口缩放、页面缩放或字体变化后立即重测遮罩几何。"
        ]},
        {title:"Motion & Typography",items:[
          "页面、面板、Queue、EQ、播放模式和弹窗的淡入淡出按同一比例压缩时长，完整保留原有运动曲线与阶段。",
          "移除整页文字容器的强制 GPU 位图层和人工文字描边；窗口适配缩放对齐设备像素步进，改善特定缩放比例下的字体毛刺、重影和闪烁。",
          "长标题只在真实溢出时滚动；统一起止位置，增加副本间空白，并在完整一圈末端平滑减速后停顿，避免尾字残留和突然跳回。"
        ]},
        {title:"Glass Controls",items:[
          "字体弹窗移至页面级玻璃层，真实复用 Snooze 的表面、模糊、边框和阴影，避免设置面板嵌套合成改变材质。",
          "滑动圆点建立独立的高透明材质变量，不再套用较实的弹窗表面；四频段指示器重做为等宽、等距网格。"
        ]}
      ]
    },
    {
      version:"5.8.1", date:"2026-07-18", kind:"patch",
      summary:"HOTFIX BUILD：重新校准 FINAL PANTHER REFORM 的切换时序、播放动效与玻璃控件，修复首击延迟、错误标题滚动及唱片/唱针不同步。",
      sections:[
        {title:"Motion Timing Repair",items:[
          "主页面、播放器右栏、听歌记录与更新日志统一改为完整淡出、短暂露出真实背景、再淡入；不再使用过快的交叠切换。",
          "播放器右侧 Queue / Sound / Daily Mix 的滑块在点击当下立即响应，内容提交只认最后一次选择，修复需要二次点击及落后一个状态的问题。",
          "EQ 选中材质拥有独立退场、背景停顿和新按钮入场动画，不再只切换 active 状态。"
        ]},
        {title:"Playback Motion Repair",items:[
          "Daily Mix 的播放三角形先收缩，再在恢复放大的同时释放三角形雾粒脉冲；主侧边栏 Play 在原有圆形与三角脉冲基础上加入三角形预收缩。",
          "唱片使用 720ms 有限减速曲线，并与唱针返回使用同一开始时刻和结束时刻；移除渐近停止与唱针末端抽搐。",
          "上一首/下一首缩短至 300ms，并将蓄力与撞击提前到动画前段，消除视觉响应延迟；四频段指示重新分配间距。"
        ]},
        {title:"Typography & Glass Controls",items:[
          "标题只有在自然文字宽度真实超过容器时才滚动；溢出标题使用双副本无缝循环，以更快速度完整滚动一圈，并在与起点重合后停顿。",
          "字体弹窗强制复用 Snooze / Sort 的同一背景、模糊、边框与阴影变量。",
          "进度与设置滑动轴在拖动时隐藏原生圆点，改用独立的 Snooze 材质玻璃圆点；空唱片移除音乐符号，只保留玻璃拟物轴芯。"
        ]}
      ]
    },
    {
      version:"5.8.0", date:"2026-07-18", kind:"minor",
      summary:"FINAL PANTHER REFORM：完成 Queue、页面切换、播放动效与设置交互的系统级收尾，并将重叠淡入淡出升级为 GP Motion Engine 3.1。",
      sections:[
        {title:"GP Motion Engine 3.1 — Overlap Bridge",items:[
          "主侧边栏、播放器右栏、听歌记录、更新日志与 EQ 统一使用透明度重叠桥接；旧内容尚未完全淡出时新内容已开始淡入，缩短响应等待且不改变落位几何。",
          "清空 Queue 使用相同淡入淡出底层，并在提交帧直接定位当前歌曲，不再从歌单顶部平滑滚动。",
          "播放模式图标与 EQ 选中态采用相同的交叠淡出/淡入节奏；字体选择弹窗接入 Snooze 的标准玻璃材质。"
        ]},
        {title:"Queue & Playback Reliability",items:[
          "Queue 通过 Spectrum ID / 稳定音频身份统一阻止重复歌曲；再次加入时明确提示“已经在播放队列中”。",
          "顺序、随机和单曲循环状态均使用 Accent；清空手动 Queue 后立即恢复正常播放队列及当前歌曲位置。",
          "唱片暂停改为物理减速并保留最终角度，消除瞬停后的反向抽搐；长歌名加入单次滚动、停顿与循环显示。"
        ]},
        {title:"Control & Settings Polish",items:[
          "上一首/下一首在按下瞬间响应：三角形先反向蓄力，再回弹触及竖条；影子距离收敛，四条实时频段指示改为等距。",
          "每日推荐的播放三角形复用播放语义脉冲，文字保持静止；静态封面略微放大并上移至唱片中心。",
          "设置开关支持点击与横向拖动；所有横向滑动轴校正圆心，并在拖动时使用选中滑块同款玻璃状态；左上角 Logo 允许完整溢出，避免底部裁剪。"
        ]}
      ]
    },
    {
      version:"5.7.0", date:"2026-07-18", kind:"minor",
      summary:"FOUNDATION UPDATE：GP Core 2.2 与 GP Motion Engine 3.0 将界面能力升级为可声明、可组合、可自动挂载的 UI 底层；新页面可以通过统一 Class 接入 SSE、选择滑块、弹窗材质、按压反馈和页面生命周期。",
      sections:[
        {title:"GP Core 2.2 — Declarative UI Registry",items:[
          "新增 GP.ui 注册中心，统一提供 register、mount、refresh 与 observe 生命周期；每个组件只挂载一次，并通过幂等状态防止重复事件和重复 Observer。",
          "MutationObserver 以动画帧批处理动态加入的 DOM。未来页面或异步生成组件只要使用已知 Class / data contract，就会自动完成初始化，不需要继续扩大固定 ID 数组。",
          "公开 GP.ui.switchView、GP.ui.transitionSector 与 GP.ui.setPopover 接口，同时保留 Galaxy、Timeline 模块边界和现有播放业务调用方式。"
        ]},
        {title:"GP Motion Engine 3.0 — Class-composed Motion",items:[
          "gp-sse / data-gp-sse 自动接入 Harmonic Reform Shell / Viewport、滚动端点检测、ResizeObserver 与内容变化重测量；自有表面和共享 Panel 两种模式继续保持相同视觉。",
          "gp-segmented / data-gp-glider 自动生成并重测选择滑块；gp-action 自动获得全局按住—释放反馈；gp-popover 自动复用 Snooze 的玻璃材质和统一进出生命周期。",
          "gp-adaptive-title 与 gp-context-control 为未来页面提供局部背景可读性和控制层取色入口；页面切换和 Sector 切换仍只改变透明度，不触碰几何落位。"
        ]},
        {title:"Zero-regression Compatibility",items:[
          "5.6.3 的播放器、Library、Queue、Sound、Listening History、Settings、Changelog、主题与响应式排版继续使用原来的 DOM 和视觉参数，只由注册中心接管初始化。",
          "Spectrum ID 仍在导入阶段立即生成；MFCC、BPM、Energy 和 Loudness 继续采用缓存优先的后台分析并写入 IndexedDB。本次更新不改变音频识别算法、推荐权重或播放顺序。"
        ]}
      ]
    },
    {
      version:"5.6.3", date:"2026-07-17", kind:"patch",
      summary:"HOTFIX BUILD：彻底移除页面落位阶段的几何位移，并将每日推荐改为基于 Spectrum ID、Genre、MFCC、BPM 与 Energy 的单一风格簇生成。",
      sections:[
        {title:"Stable View Commit",items:[
          "主页面和可切换 Sector 的进入/退出只改变透明度，不再动画 transform、scale 或文字栅格位置；目标页面先在不可见状态完成高度、缩放和滑块布局，再开始淡入。",
          "动画由真实 animationend 完成收尾，计时器只作为异常兜底，消除动画尾端与静态帧交接时的整体突然位移。"
        ]},
        {title:"Feature-clustered Daily Mix",items:[
          "每日推荐先从已有 Spectrum ID、Genre 与 MFCC 证据选择一个核心风格锚点，再以 MFCC 距离为主要声学近邻依据，并用 BPM、Energy 与用户偏好作次级排序。",
          "已知 Genre 不同的歌曲只有在 MFCC 高度相似时才允许跨簇，避免 Electronic / EDM 与无关唱作流行歌曲交错出现。",
          "导入完成后自动生成；后台 Spectrum 分析补齐 MFCC 后会自动重建。移除手动生成按钮，播放控件改为三角形图标加“播放”。推荐列表不再显示左侧原歌单序号。"
        ]},
        {title:"Queue Interaction Repair",items:[
          "加入手动 Queue 后立即清除歌单操作按钮遗留的按压、光晕和焦点状态，不再留下上一次操作遮罩。",
          "加入 Queue 的三横杠蓄力后只回弹至 5°；手动 Queue 拖拽浮层复用 Snooze 弹窗的背景、模糊、边框与阴影材质。"
        ]}
      ]
    },
    {
      version:"5.6.2", date:"2026-07-17", kind:"patch",
      summary:"HOTFIX BUILD：重建深浅主题与封面 Accent 的往返计算，加入 18:00–05:00 自动深色时段，并稳定页面入场、标题对比、实时四频段波形与列表操作动效。",
      sections:[
        {title:"Theme-safe Accent Pairing",items:[
          "每套手动主题色拥有独立的浅色与深色版本：保持相同色相，深色界面使用更明亮的 Accent，浅色界面使用更沉稳的 Accent。",
          "封面自适应颜色永久从未经加工的原始调色板重新计算；浅色→深色→浅色不再拿上一次加工结果继续计算，也不再读取主题过渡中的临时背景帧。",
          "自动主题固定为 05:00–18:00 浅色、18:00–05:00 深色，并在边界时间自动切换。生成/播放推荐、导入、排序与更新日志操作控件获得较轻的背景协调。"
        ]},
        {title:"Direct Surface Readability",items:[
          "歌单、听歌记录、设置和更新日志标题分别按自身所在坐标估算直接位于其后的封面模糊/色块表面，并独立选择黑色或白色文字。",
          "页面尺寸、主题、背景模式和封面调色板改变后会重新计算，不再把浅色模式一律等同于黑色标题。"
        ]},
        {title:"Motion & Live Spectrum",items:[
          "主页面先完成最终高度布局再开始从左淡入；动画终点与静态帧完全一致，移除落位瞬间的整体抽搐。",
          "进度条右侧四条波形分别读取低频、低中频、中高频和高频的实时 Analyser 响度；暂停或页面隐藏时立即停止绘制。",
          "歌单和每日推荐移除删除叉号；下一首、加入 Queue、手动 Queue 删除和拖拽排序手柄加入 300ms 延迟 Hover 与点击动效。"
        ]}
      ]
    },
    {
      version:"5.6.1", date:"2026-07-17", kind:"patch",
      summary:"HOTFIX BUILD：修复主题往返后的自适应 accent 对比失真，并稳定唱盘旋转与唱针亚克力合成层，同时移除旋转子树中的实时背景采样。",
      sections:[
        {title:"Theme-safe Adaptive Accent",items:[
          "Accent 写入统一经过单一提交函数，同时刷新 --accent、--accent-rgb、--accent-contrast 与唱盘派生色，避免同一次主题切换产生互相覆盖的中间状态。",
          "每首歌曲缓存最近一次封面调色板；浅色/深色切换时先用该调色板立即按新背景重算可读颜色，再由同一请求代次完成异步校验。旧主题结果不能覆盖新主题。",
          "手动与自适应配色都会重新计算黑白前景对比，不再沿用上一个主题的 --accent-contrast。"
        ]},
        {title:"Stable Turntable Composition",items:[
          "唱盘改由一条永久存在的14秒CSS旋转时间线管理；页面切换、主题切换和暂停只改变播放状态，不重建动画，因此角度连续且不会回正或跳帧。",
          "唱盘、轴心与唱针使用同一个稳定派生 accent RGB，主题更新只提交一次颜色，避免透明圆盘先闪亮再跳到最终色。",
          "移除旋转轴心和唱针基座中的实时 backdrop-filter 采样，保留原有渐变、透明度、阴影和饱和视觉；旋转时不再每帧重新采样其后方4K图层，降低3D合成压力。"
        ]}
      ]
    },
    {
      version:"5.6.0", date:"2026-07-17", kind:"minor",
      summary:"PANTHER UPDATE：GP Motion Engine 2.4 与 GP Fusion Engine 1.1 统一修复主题自适应、可回溯随机播放、Queue 拖拽落位和并发通知反馈。",
      sections:[
        {title:"Adaptive Glass & Contrast",items:[
          "浅色模式的添加文件、添加文件夹、排序、听歌记录横栏、导出日志和当前版本控件移除白色内描边；更新日志两个控件统一字号、32px高度与垂直居中。",
          "最近最爱的答案不再退化为纯黑字：系统保留当前 accent 的色相，在真实卡片合成色上动态调整亮度，达到可读对比度。四张卡片和听歌习惯区统一为无侧边色条、无夹层阴影的 accent 玻璃边界。",
          "歌单、听歌记录、设置与更新日志标题在浅色模式下结合封面调色板和背景模式估算真实底色，再智能选择黑色或白色。",
          "主题切换加入异步 accent 请求代次保护；浅色→深色→浅色时，旧主题的封面取色结果不能覆盖新主题计算。唱针轴心圆盘固定在稳定的 accent 亚克力合成层，页面切换不再闪成亮白色。"
        ]},
        {title:"GP Motion Engine 2.4",items:[
          "上一首/下一首扩展为600ms方向动画：三角形先向反方向蓄力，再弹向竖片并平滑归位；残影更清晰但只延伸短距离。",
          "Queue拖拽期间仅目标区间歌曲让位。松手后取消全列表二次FLIP交换，只让被拖歌曲从浮层落入最终位置，并为序号加入轻微淡入缩放。原位置不再残留半透明影子。",
          "歌单与Queue的删除按钮复用下一首/加入Queue的shader；删除、清空均产生明确通知。"
        ]},
        {title:"GP Fusion Engine 1.1",items:[
          "Shuffle使用最多21个位置的有界时间线，保留当前歌曲之前最多20首。上一首只沿历史后退；后退后再按下一首会沿原随机路线前进，不会重新抽取歌曲。",
          "通知系统改为可并发的FIFO视觉栈：新通知从右侧进入并位于底部，旧通知平滑上移；每张通知顶部使用accent进度条显示剩余时间，结束后从右侧退出。",
          "通知生命周期不参与Queue添加判定，连续快速加入歌曲不会等待上一条通知离场。"
        ]}
      ]
    },
    {
      version:"5.5.9", date:"2026-07-17", kind:"patch",
      summary:"HOTFIX BUILD：校正浅色模式的控制层级与自适应 accent，可读性；收紧 Snooze / 前后切歌动效；并修复 queue 添加与清空后的播放状态残留。",
      sections:[
        {title:"Light Mode Contrast",items:[
          "浅色模式下，歌单的添加文件、添加文件夹、排序按钮，听歌记录横栏，以及更新日志的导出日志和当前版本标签获得更明确但仍透明的白色底层。",
          "最近最爱的答案颜色根据当前背景调色板、玻璃合成色与卡片 accent 混色估算结果，在黑色或白色之间自动选择对比度更高的一种。",
          "封面自适应 accent 在 OKLab 中限制过高明度与色度，并把选中滑块自身的半透明 accent 背景纳入对比计算；浅色模式不会再产生过浅、刺眼又难读的选中文字。"
        ]},
        {title:"Motion Refinement",items:[
          "Snooze 的三个 Z 缩短 S 形路径，最终方向由向右30度收敛为垂直偏右15度；横向摆动和旋转幅度降低，使轨迹更温柔并继续保持在按钮边界内。",
          "上一首/下一首取消 hover 触发，只在点击时运行300ms；竖条到达最远点后立即原路收回，残影只移动一小段并在前68%的时间内结束。",
          "全局按钮按下反馈改为按压状态机：pointerdown 到达中间态后保持，只有 pointerup / pointercancel 才执行回弹和淡出，不再按住鼠标时提前跑完。"
        ]},
        {title:"Queue Reliability",items:[
          "普通加入 queue 允许同一歌曲形成多个独立排队项；设为下一首仍保持原逻辑，如果歌曲已经排队就移动到队首。",
          "删除最后一个排队项、清空 queue 或从歌单移除最后一个相关项时，会同时释放 playingQueuedTrack 与 queueResumeIndex，下一首立即恢复当前播放模式，不再被已清空的 queue 接管。"
        ]}
      ]
    },
    {
      version:"5.5.8", date:"2026-07-17", kind:"patch",
      summary:"HOTFIX BUILD：为 Snooze、上一首与下一首补齐语义微动效，并将 Snooze 的玻璃弹窗材质写入 Motion Engine 底层供歌单排序复用。",
      sections:[
        {title:"Snooze & Skip Micro-interactions",items:[
          "睡眠定时按钮加入400ms时钟轻摆与三个依次升起的Z；Z沿S形轨迹向右上约30度淡出，悬停300ms后触发，点击立即重播。英文名称由Sleep Timer统一为Snooze。",
          "上一首与下一首加入400ms方向动画：外侧竖条先向目标方向弹出，再沿原路径拉回；最远点留下的克制残影继续向外淡出。"
        ]},
        {title:"GP Motion Engine — Shared Popover Material",items:[
          "Snooze与歌单排序使用同一gp-motion-popover底层模板、同一透明材质和同一退出清理流程；后续弹窗可直接复用，不再各自维护泛白程度。",
          "弹窗改用更接近当前背景的弱饱和玻璃层，降低不透明度与白色污染，同时保留足够的8px背景模糊和边界分离。"
        ]}
      ]
    },
    {
      version:"5.5.7", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：GP Motion Engine 2.3 将无抽搐的淡出/淡入生命周期写入通用底层，并覆盖更新日志、听歌记录横栏与睡眠时间弹窗。",
      sections:[
        {title:"GP Motion Engine 2.3 — Unified Sector Lifecycle",items:[
          "主页面与所有可切换 sector 统一采用退出、内容提交、进入、稳定落点四阶段生命周期；未来新增页面可直接复用同一底层，不再单独拼接动画。",
          "进入动画在 88% 到 100% 保持最终位置，并在移除动画类后额外保留一帧合成层，消除页面进入末端的抽搐、过冲和闪跳。",
          "连续快速点击会保留最终请求并按完整生命周期落位，避免中途撤销 transform 或 opacity 图层。"
        ]},
        {title:"Changelog & Listening History",items:[
          "更新日志切换版本时，旧内容先淡出、内容在不可见阶段更新，再由新版本说明稳定淡入。",
          "听歌记录的听歌时间、最近最爱与听歌数据三个横栏接入相同动画；统计渲染与 SSE 刷新只在目标 sector 激活后执行。"
        ]},
        {title:"Sleep Timer",items:[
          "睡眠时间弹窗不再从左侧引入，而是从下方轻微上移并淡入；关闭时沿原路径向下淡出。",
          "背景模糊由 10 px / 118% 饱和度回调至 6 px / 110%，在旧版通透感与新版可读性之间取得中和。"
        ]}
      ]
    },
    {
      version:"5.5.6", date:"2026-07-16", kind:"minor",
      summary:"STABALIZATION RELEASE：引入 GP Motion Engine 2.2，把主界面切换升级为与 Harmonic Reform SSE 同级的底层动效系统；完整 panel/sector 统一淡出与淡入，同时保持玻璃、SSE和内部交互层稳定。",
      sections:[
        {title:"GP Motion Engine 2.2 — Primary View Lifecycle",items:[
          "Play、Library、Listening History、Settings与Changelog不再由侧边栏点击代码直接display切换，而是统一进入底层Primary View控制器。",
          "当前完整view以130ms淡出并轻微缩小至99.7%，目标view再以280ms从透明、99.4%比例和3px纵向偏移恢复到完整终态。",
          "动画只合成opacity与transform，不对大型玻璃panel执行实时blur，不移动SSE shell，也不逐项动画内部按钮、歌曲行或图表。"
        ]},
        {title:"Stable Transition Arbitration",items:[
          "快速连续点击时，淡出阶段只保留最后一次目标；淡入阶段先完成当前落位，再自动切换到最后请求的界面，避免动画层中途撤销产生闪烁或抽搐。",
          "重复点击当前侧边栏入口仍可触发对应图标微交互，但主界面不会重新渲染、重新淡入或重算听歌数据。",
          "每次真正完成切换后才统一执行窗口适配、玻璃滑块定位、SSE状态刷新；Listening History只在成为最终目标后安排按需统计。"
        ]},
        {title:"Rendering & Accessibility Contract",items:[
          "转场类只在410ms生命周期内临时启用will-change，结束后立即释放合成提示，避免五个隐藏页面长期占用GPU纹理。",
          "prefers-reduced-motion启用时跳过淡出淡入并直接完成底层视图切换，布局与数据刷新路径保持一致。",
          "GP运行时引擎标识升级为GP Motion Engine 2.2；播放、队列、SSE、背景、主题、metadata缓存和听歌记录格式均不改变。"
        ]}
      ]
    },
    {
      version:"5.5.5", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：彻底移除 Edge 原生黑色焦点圈，修复播放雾光在 SVG 四角被裁成方形的问题，并轻度增强睡眠定时弹窗的背景模糊。",
      sections:[
        {title:"Focus Ring Removal",items:[
          "Glass Player 内所有元素的 :focus 与 :focus-visible 均不再显示 Edge 原生 outline；鼠标、键盘、F10媒体控制或上次点击残留焦点都不会出现黑圈。",
          "同时关闭按钮、输入框、选择框、链接与 tabindex 元素的浏览器 tap highlight，避免系统级黑色轮廓重新覆盖玻璃UI。",
          "播放器自己的 active、accent color、玻璃滑块和点击动效保持不变；只移除浏览器额外绘制的黑色焦点层。"
        ]},
        {title:"Rounded Play Haze",items:[
          "播放圆环脉冲最大尺寸会超出原24×24 SVG视口；旧版在上下左右四个边界被矩形视口裁切，因此雾光在四角附近呈现方形。",
          "侧边栏SVG现在允许脉冲与blur超出视口渲染，圆形雾光和三角雾光完整扩散，不再出现四角切面。",
          "600ms对称放大与原路返回、三倍三角形面积和静态播放图标均保持不变。"
        ]},
        {title:"Sleep Timer Glass",items:[
          "睡眠定时选项弹窗改用更稳定的强玻璃底色，并仅增加10px背景模糊与轻度饱和度融合。",
          "背景穿透感得到收敛，但不使用大面积高强度模糊，不改变弹窗尺寸、选项或点击逻辑。"
        ]}
      ]
    },
    {
      version:"5.5.4", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：修复部分 MP3 歌名与艺人末尾出现 / 且重新扫描无法清除的问题，并重新校准 GP Motion Engine 2.1 的播放、歌单、听歌记录与 hover 节奏。",
      sections:[
        {title:"Metadata Terminator Repair",items:[
          "ID3 文本帧末尾的 NUL 字节现在被识别为字符串终止符并直接移除，不再错误转换成“ / ”。这覆盖 Where Did U Go、部分毛不易、薛之谦、方大同等 MP3 标签表现。",
          "只有位于字符串内部的 NUL 才继续作为多值分隔符转换为“Artist A / Artist B”；FLAC 中真实存在的多个 ARTIST 字段仍按原顺序保留。",
          "Title、Artist、Album、Date 与 Genre 共用同一套尾部分隔符清理，连续斜杠与字段末尾残留斜杠会在写入歌单和 IndexedDB 前统一删除。"
        ]},
        {title:"Rescan & History Synchronization",items:[
          "重新扫描全部歌曲会重新解码当前文件的标签，并用清理后的 Title、Artist 与 Album 覆盖 trackCache 中带斜杠的旧 metadata。",
          "Spectrum ID、MFCC、Energy、BPM、技术信息、播放次数与听歌时长保持不变；刷新后的显示信息通过 Spectrum ID 同步到现有听歌记录。",
          "旧的带斜杠名称仍保留在身份别名中用于安全回接历史，但不再作为歌单、播放器或听歌记录的当前显示名称。"
        ]},
        {title:"Motion Timing Calibration",items:[
          "播放图标与歌单图标动画调整为600ms；听歌记录图标的坐标轴和折线调整为400ms；设置与更新日志保持500ms。",
          "侧边栏 hover 触发门槛由400ms缩短至300ms，移出会取消等待，点击继续立即触发。",
          "动画运行状态统一保留至620ms，确保最长的600ms动画完整结束后再清理，不截断最后一帧。"
        ]}
      ]
    },
    {
      version:"5.5.3", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：统一侧边栏图标动效为500ms，重做播放雾光脉冲的对称回程并稳定SVG描边；同时修复听歌记录缩放布局与响应延迟、设置产品卡边框，以及播放器右侧sector进入动画的末端抽搐。",
      sections:[
        {title:"500ms Motion System",items:[
          "播放、歌单、听歌数据、设置和更新日志五套侧边栏图标动效统一使用500ms完整时间轴；运行class在520ms清理，不提前截断最后一帧。",
          "侧边栏hover改为停留400ms后才触发动效，pointerleave会取消等待；点击仍立即触发并清除hover计时，快速掠过图标不再产生多余动画。",
          "播放三角与外圆脉冲在0–50%沿原路径放大，在50–100%使用镜像关键帧原路缩回，不再在最大尺寸后直接跳回静态状态。",
          "脉冲加入极轻的blur与currentColor drop-shadow，形成柔和雾光边缘；静态播放圆和三角始终保持清晰。"
        ]},
        {title:"Stable SVG Stroke",items:[
          "歌单音符与设置齿轮明确锁定1.8px描边，并使用non-scaling-stroke和geometricPrecision，避免动画期间合成描边变粗、结束时突然闪细。",
          "听歌数据的X/Y轴与现有折线全部在500ms内完成；Y轴继续使用dash trace，不恢复会闪烁的scaleY合成层。",
          "更新日志的第一条文字线先显露一小段并继续展开，第二条随后开始，二者都在同一500ms文档时间轴内完成。"
        ]},
        {title:"Listening History Responsiveness",items:[
          "缩小窗口时，顶部听歌时间/最近最爱/听歌数据控制栏保持fit-content并左对齐，不再被小屏媒体规则强制拉伸至整页宽度。",
          "歌曲身份与历史metadata同步只在导入和手动重新扫描后运行，不再在每次历史标签点击时遍历整个歌单与历史库。",
          "点击历史标签后先立即切换按钮与pane，再把图表、洞察和排行生成延后两个绘制帧，使视觉反馈先于重计算出现；连续快速点击会取消过期渲染任务。"
        ]},
        {title:"Media Key Reliability",items:[
          "Edge 支持 Media Session 时只由系统 Media Session 接管 F10 的播放与暂停，不再让同一次按键同时经过 keydown 与系统媒体事件两条路径。",
          "按下与松开不再分别触发一次状态切换，修复 pause → play → pause 的双触发；不支持 Media Session 的浏览器才启用键盘媒体键回退。"
        ]},
        {title:"Panel & Build Card Polish",items:[
          "设置顶部产品信息卡把玻璃高光限制在卡片内部，并在最上层使用完全不透明的实时accent color绘制完整圆角边框；左、右、上、下四边不再分别混入黑白底色。",
          "播放器右侧Queue、Sound和Daily Mix进入动画统一返回translate3d(0,0,0)，并让panel body持续留在同一合成层；末尾12%保持稳定终态，消除结束瞬间的抽搐。"
        ]}
      ]
    },
    {
      version:"5.5.2", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：重建GP Motion Engine 2.1侧边栏图标触发链，修复播放脉冲不可见以及hover/click互相覆盖的问题；五套动画现在由同一个可重复触发的800ms控制器执行。",
      sections:[
        {title:"Reliable Motion Trigger",items:[
          "删除5.5.1依赖CSS hover状态与SVG克隆的触发链，改为由统一icon-motion-run状态重启纯CSS keyframes；不依赖SVG Web Animations API。",
          "pointerenter与click都会移除、强制提交并重新加入运行状态，不再因为指针仍停留在按钮上而无法重播，也不会在结束后留下fill状态。",
          "静态SVG始终保留在DOM中；动画完成或取消后自动显示精确的原始图标。"
        ]},
        {title:"Play Pulse Visibility & Area",items:[
          "播放脉冲恢复为明确可见的2.6px圆角三角描边，并在原播放三角形的几何中心向外扩散；静态外圆之外同步加入一层低透明度圆形脉冲。",
          "按最终修订要求，最大三角形面积为原图形的3倍；面积随线性尺寸平方变化，因此使用√3，即1.73205081的线性缩放。",
          "脉冲从透明开始，在800ms序列内出现、扩张、短暂停留并回落至完全透明；静态播放三角形全程不消失。"
        ]},
        {title:"True 800ms Graph Trace",items:[
          "听歌数据图标的横轴和纵轴从第0ms同时启动，并在第800ms完成；折线同样从第0ms开始，完整trace耗时调整为1000ms。",
          "折线直接trace现有静态路径M7 15 → L11 11 → L14 14 → L19 8，使用stroke-dashoffset从28降至0，不替换或简化原轨迹。",
          "纵轴改用18单位stroke-dashoffset描画，不再缩放独立合成层，消除第800ms动画结束、图层撤销时的瞬间闪烁。",
          "播放与设置齿轮各自运行完整800ms；歌单音符和更新日志文档按最终修订缩短为500ms，各自的内部描画顺序仍在对应的单一时间轴内完成。"
        ]},
        {title:"Fn / Media Key Separation",items:[
          "浏览器不会暴露Fn为可检测修饰键，Fn+F11只会以普通F11到达网页，因此旧逻辑无法可靠区分全屏操作与下一首。",
          "5.5.2不再拦截原始F9、F10和F11，也删除全屏时对这三个按键的Keyboard Lock；Fn+F11现在完整交还Edge执行全屏。",
          "播放器只响应真正的MediaTrackPrevious、MediaPlayPause和MediaTrackNext系统媒体事件，并继续通过Media Session提供上一首、播放、暂停与下一首。"
        ]}
      ]
    },
    {
      version:"5.5.1", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：恢复经典三柱Glass Player产品图标；将五套侧边栏语义动效统一调整为800ms，并修正播放三角脉冲与听歌数据折线的几何和时间关系。",
      sections:[
        {title:"Product Icon Rollback",items:[
          "侧边栏品牌区、设置产品信息卡和浏览器标签页全部恢复5.4.1使用的经典三柱圆形图标。",
          "外圆仍实时跟随accent color，三柱使用accent contrast；5.5.0引入的单线音符产品Logo不再显示。"
        ]},
        {title:"800ms Motion Timing",items:[
          "播放、歌单音符、听歌数据、设置齿轮和更新日志文档五套动效的完整周期统一为800ms；click触发状态延长到820ms后清理，避免动画尾帧被提前截断。",
          "歌单音符与文档内部仍保持分段顺序，但最后一个子动作会与第800ms的总周期终点准确对齐。"
        ]},
        {title:"Geometry & Trace Corrections",items:[
          "播放按钮外扩三角形改为原三角形面积的2倍。由于面积随线性尺寸平方变化，实际线性缩放采用√2，即1.41421356，而不是5.5.0的1.618。",
          "听歌数据图标的折线直接沿现有d路径 M7 15 → L11 11 → L14 14 → L19 8描画，不生成替代轨迹。",
          "横轴、纵轴和折线全部从第0ms开始，并在同一个第800ms完成；折线trace耗时与axis延长耗时严格相等。"
        ]}
      ]
    },
    {
      version:"5.5.0", date:"2026-07-16", kind:"minor",
      summary:"UI UPDATE — GP Motion Engine 2.1：Glass Player采用全新的动态音符标识，并为全部五个侧边栏图标加入与功能语义一致的轻量微交互；Queue自动定位进一步下移当前播放歌曲，完整避开SSE渐隐区域。",
      sections:[
        {title:"New Glass Player Identity",items:[
          "侧边栏品牌区、设置产品信息卡与浏览器标签页中的旧三柱图标全部替换为新的单线音乐音符标识。",
          "音符始终位于完整圆形载体内；圆形背景继续实时使用当前accent color，音符使用自动计算的accent contrast，兼容浅色、深色与封面取色。",
          "标识使用原生SVG路径，不引入位图背景、额外网络资源或高成本滤镜，因此在4K界面中保持清晰并维持低渲染负荷。"
        ]},
        {title:"GP Motion Engine 2.1 — Semantic Icon Motion",items:[
          "播放图标从原三角形向外扩散一层低透明度三角脉冲，最大比例为约1.618，并在440ms内回归静态形状。",
          "歌单音符按下方共鸣圆、连接杆、上方音符的顺序连续描画；听歌记录从坐标原点同步生成两条轴线和数据折线。",
          "设置齿轮只旋转外部机械结构，中心孔保持绝对静止；更新日志文档从左上方展开，达到约75%时两条文字线同步写入。",
          "五个动效均可由hover或click触发，总时长不超过0.5秒；结束或指针离开后恢复到与原始静态SVG完全一致的状态，并遵守系统Reduce Motion设置。"
        ]},
        {title:"Queue Now Playing Clearance",items:[
          "Library Order仍按原始歌单顺序和原始编号显示，不移动歌曲数据，也不改变手动播放列表与拖拽逻辑。",
          "自动定位时在当前歌曲上方预留超过两个完整歌曲行的空间，使当前项从SSE最浓的边缘继续向下移动，并完整显示封面、标题、艺人、时长与点击区域。",
          "歌单开头仍使用scrollTop 0保护，不会为了预留空间制造空白或破坏第一首歌曲的位置。"
        ]}
      ]
    },
    {
      version:"5.4.1", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：修复默认播放队列自动定位时，当前播放歌曲占据首个SSE遮罩位置的问题；当前歌曲现在固定下移一个完整可视行。同步规划Gen 6–8的时间机器、音乐银河与Galaxy-Aware Recommendation，并将Electron Lake推迟至Gen 9+。",
      sections:[
        {title:"Queue Now Playing Visibility",items:[
          "默认Library Order队列仍保持原歌单顺序与原始位置编号，不移动或重排歌曲数据。",
          "自动定位当前歌曲时，顶部预留一条完整歌曲行加6px间距；上一首可以进入SSE渐隐区，当前播放项落在第二个可视位置并保持完整可读。",
          "歌单第一首仍安全停留在scrollTop 0；手动播放列表、拖拽顺序、下一首优先级和点击播放逻辑不变。"
        ]},
        {title:"Unreleased Roadmap Revision",items:[
          "Gen 6规划音乐时间机器：metadata年份/艺人/专辑驱动的横向可拖拽时间轴。",
          "Gen 7规划音乐银河：MFCC、BPM、Genre距离、二维坐标、Canvas/WebGL银河绘制、星系标签与低负荷hover。",
          "Gen 8规划使用银河的MFCC+BPM缓存优化随机播放和每日推荐，同时保留新鲜度、多样性与随机性。",
          "Electron Lake、SQLite与EXE迁移由Gen 5+顺延至Gen 9+。"
        ]}
      ]
    },
    {
      version:"5.4.0", date:"2026-07-16", kind:"minor",
      summary:"HARMONIC REFORM — GP Core 2.1 / GP Motion Engine 2.0：Soft Scroll Edge 完成架构级重设计。固定 panel shell 保留真实玻璃背景，滚动 viewport 只负责移动内容；完整 sector 在接触裁切边缘时逐渐融入外层 panel，不再叠加任何 blur 横条。",
      sections:[
        {title:"Architecture Reset",items:[
          "物理删除 5.3.3–5.3.10 的全部 SSE 实现，包括 sticky 伪元素、body 级 fixed frame、edge cap、getBoundingClientRect 定位、边界颜色采样、内容副本和 backdrop blur 覆盖层。",
          "5.4.0 只继承播放器功能与数据逻辑；滚动视觉子系统从空白状态重新建立，不在 5.3.10 规则后追加补丁。"
        ]},
        {title:"GP Core 2.1 — Shell / Viewport Separation",items:[
          "每个滚动界面拆分为固定 gp-sse-shell 与透明 gp-sse-viewport：shell 独占 panel 的背景、border、圆角与阴影，viewport 独占滚动。",
          "原本自己同时承担 glass 与滚动的听歌排行、设置、更新日志版本栏和详情栏，启动时会建立独立固定 shell，并把原 glass 表面完整迁移到 shell。",
          "播放队列、音效、每日推荐复用 side-panel；歌单复用 library-panel；最近最爱和听歌数据复用各自 history pane，不创建悬浮外框。"
        ]},
        {title:"GP Motion Engine 2.0 — Whole-Sector Dissolve",items:[
          "mask 作用于整个滚动 viewport 的最终内容画面，因此歌曲行、EQ 区块、设置组、图表和 data-card 会作为完整 sector 一起渐隐，不会出现文字先消失而卡片背景仍停留。",
          "渐隐区域直接露出固定 shell 已经渲染好的真实 panel 背景；没有黑色、白色、主题预设色或额外模糊层覆盖在内容上。",
          "到顶时顶部完整显示，到底时底部完整显示；位于中间时上下两侧独立启用，不可滚动时完全关闭。"
        ]},
        {title:"Frame Contact & Performance",items:[
          "Library 与 side-panel 的旧外边距被迁入 viewport 内部，使移动内容可以一直经过真实外框边缘，而不是在距离 border 数十像素处提前停止。",
          "新系统不读取每帧几何、不创建额外 DOM 副本、不执行大面积 backdrop-filter；普通滚动只更新两个布尔状态，适合高分辨率界面。"
        ]}
      ]
    },
    {
      version:"5.3.9", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：依据 Apple iOS 26 Liquid Glass 与 Scroll Edge Effect 官方设计原则，撤销以颜色盖住内容的 SSE 路径，改为内容透明度溶解与窄幅实时可变模糊共同作用。",
      sections:[
        {title:"Apple Scroll Edge Model",items:[
          "Apple 的 Scroll Edge Effect 用于维持浮动 Liquid Glass UI 与动态滚动内容的层级分离；内容进入边缘时应柔和溶解进背景，而不是出现实色渐变块或发光边缘。",
          "Queue、Sound 与 Listening Data 现在直接对滚动内容应用 alpha dissolve mask：边界像素完全透明，32px 内分五级恢复至完全不透明。",
          "透明内容自然露出 sector 自己的真实背景，因此主题、封面配色、玻璃透明度和相邻背景无需再由 JavaScript 猜测或复制。"
        ]},
        {title:"Variable Blur Layer",items:[
          "在内容溶解之上只保留一层与 viewport 等宽的窄幅实时 backdrop blur，模糊降低为 8px、饱和度为 68%，不包含白色、黑色或主题色填充。",
          "blur 层和 alpha mask 使用相同的顶部/底部启停状态：到顶关闭顶部、到底关闭底部、中间同时开启。",
          "Queue、Sound、Listening Data 每个视图只拥有一个对应边缘效果，不再把外层播放器面板或单独卡片当成第二层 SSE。"
        ]},
        {title:"Geometry & Media Controls",items:[
          "三个核心 SSE 完全采用自身 scroll viewport 的 getBoundingClientRect，frame 宽高、mask 宽高和实际裁切边界保持一致。",
          "功能键继续使用无锁时间戳去抖；Media Session 现在同步播放状态并写入当前歌曲标题、艺人、专辑和封面，使系统媒体按键保持稳定会话。"
        ]}
      ]
    },
    {
      version:"5.3.8", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：按每个滚动 viewport 的真实边界统一重构 SSE，不再针对任何具体文字或控件；恢复正确的上下端启停、精确宽高和边界外侧实时底色，并修复功能键连续控制。",
      sections:[
        {title:"Viewport-Level SSE",items:[
          "SSE 作用对象是 Queue、Sound、Listening Data 以及其他已启用滚动 sector 的完整 viewport；歌曲行、BPM、图表、文字或控件都只是经过边界的普通内容，不存在单项特判。",
          "Queue 与 Sound 不再借用外层播放器面板的宽度和底部位置，Listening Data 也严格采用自身滚动区域矩形，因此 frame 不会比 sector 更宽、更高或延伸到相邻区域。",
          "滚动到顶时关闭顶部 SSE，滚动到底时关闭底部 SSE；位于中间时上下同时显示，不可滚动时全部关闭。"
        ]},
        {title:"Boundary Surface Sampling",items:[
          "顶部从 viewport 上方两像素、底部从 viewport 下方两像素读取实际命中的 DOM 表面背景色，并强制转换为不透明 RGB 起点。",
          "边界起点先覆盖被裁切内容，随后在短距离内释放为实时去饱和 backdrop blur，最后平滑过渡到零模糊和完全清晰。",
          "主题、封面背景或 Ambient 颜色变化后会重新采样全部 SSE 边界；不再依赖固定白色光晕或通用预设颜色。"
        ]},
        {title:"Continuous Playback Keys",items:[
          "移除可能因 keyup 丢失而锁死的 held-key 集合和 700ms 状态锁，改用只过滤系统自动连发的短时间戳去抖。",
          "每次新的 F9/F10/F11 keydown 都能独立触发上一首、播放/暂停和下一首。",
          "播放与暂停事件同步写入 Media Session playbackState，避免系统媒体键执行一次后状态未更新而停止继续派发。"
        ]}
      ]
    },
    {
      version:"5.3.7", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：移除导致 SSE 泛白的人工颜色覆盖，改为直接对边界后方的实时画面去饱和并模糊；同时修复滚动端点硬切与 F9/F10/F11 只能触发一次的问题。",
      sections:[
        {title:"Realtime Boundary Sampling",items:[
          "删除 5.3.6 中由 glass-bg-strong 与 bg-base 混合生成的 frame-opaque 色层；该色层无法等同于屏幕上实际合成后的背景，是深色界面泛白或偏色的根源。",
          "SSE 现在只保留接近完全透明的中性激活层，并通过 backdrop-filter 直接采样边界后方的实时像素。",
          "实时画面先降低至 54% 饱和度，再执行 15px 高斯模糊和轻微对比度收敛；封面取色、主题背景和当前 sector 颜色都会自然参与结果。"
        ]},
        {title:"Persistent Soft Boundary",items:[
          "SSE 被定义为滚动视口边界，而不是剩余滚动方向提示。只要 sector 可以滚动，顶部与底部边缘都会保持启用。",
          "列表到达第一项或最后一项时不再关闭对应模糊层，因此文字、封面和歌曲模块不会在圆角边框处突然被直线裁断。",
          "七段透明 mask 只控制实时模糊的强弱，不再加入白色、黑色或主题预设填充。"
        ]},
        {title:"Reusable Function Keys",items:[
          "F9/F10/F11 改为 window capture 级别处理，同时识别 event.code、event.key 与三种 Media 键名。",
          "按键使用独立 pressed/released 状态，keyup、窗口失焦和页面隐藏都会清理状态。",
          "加入 700ms 安全释放机制；即使 Edge 或系统拦截了某次 keyup，下一次独立按键仍然可以正常控制播放。"
        ]}
      ]
    },
    {
      version:"5.3.6", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：收紧并增强 Queue、Sound 与 Listening Data 的 Soft Scroll Edge，校正唱针物理旋转中心，改善缩放字体渲染，修复 Changelog 滑块适配，并加入 F9/F10/F11 播放控制。",
      sections:[
        {title:"SSE Surface Integration",items:[
          "Soft Scroll Edge 的可见深度缩短至此前约六成，避免模糊区域过度侵入 Queue、Sound 和 Listening Data 的正文空间。",
          "边缘最外侧现在由当前 glass surface 与背景实时混合成完全不透明的连续色面，再在较短距离内释放为清晰内容，形成从 sector 背景自然延伸出的效果。",
          "模糊半径调整为 13px；边缘遮蔽、模糊和透明度使用不同但同步的多段曲线，增加渐变感同时消除末端硬切。",
          "Queue 与 Sound 继续绑定整个播放器侧面 sector 的真实下边界；Listening Data 使用其完整滚动区域而非单张数据卡片。"
        ]},
        {title:"Disk Reader Geometry",items:[
          "唱臂的水平位置、垂直位置和 transform-origin 现在全部由唱针底座直径的一半计算。",
          "唱臂旋转轴精确落在圆形底座中心，不再从底座下方偏移的位置旋转。"
        ]},
        {title:"Typography & Changelog Fit",items:[
          "Edge 窗口自适应由整层 transform texture 缩放改为 Chromium layout zoom，使字体在缩放后重新参与字形栅格化，减少边缘毛糙。",
          "每次窗口适配结束后统一重新测量主导航、横向滑块、Changelog 版本滑块和 SSE；Changelog 列表自身尺寸变化也由 ResizeObserver 独立校正。"
        ]},
        {title:"Playback Function Keys",items:[
          "F9、F10、F11 分别控制上一首、播放/暂停和下一首，并拦截按键长按造成的重复触发。",
          "全屏状态下尝试通过 Keyboard Lock 保留三个功能键；同时接入 Media Session 的上一首、播放、暂停和下一首系统控制。"
        ]}
      ]
    },
    {
      version:"5.3.5", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：修复自适应缩放下 Acrylic Edge Frame 的多处位置、尺寸和圆角比例错位，并重新塑造模糊区域与清晰内容之间的长距离柔和过渡。",
      sections:[
        {title:"Viewport-Accurate Alignment",items:[
          "确认 5.3.4 错位来自坐标系混用：getBoundingClientRect 返回缩放后的视口坐标，而旧 frame 被放进受缩放的局部父容器，导致位置与大小被重复缩放。",
          "所有 Edge Frame 现在直接挂载到页面根层并使用 fixed 视口坐标，位置和尺寸与目标 sector 的最终屏幕矩形一一对应。",
          "圆角和边缘深度根据元素实际缩放比例重新计算；Queue、Sound 与 Library 使用其真实外层面板作为边界，不再出现主体与模糊层大小不一致。"
        ]},
        {title:"Continuous Acrylic Transition",items:[
          "删除边缘处不透明的深色主题混合填充，改用当前玻璃面板的透明 acrylic surface，避免深色主题出现黑色矩形块。",
          "模糊半径提高到 18px，过渡深度扩大约 28%，并用七段 alpha mask 从强模糊逐级衰减至完全清晰。",
          "颜色遮罩同时采用五段低对比度透明梯度；模糊、颜色和透明度在不同位置同步退场，消除原先模糊结束处的硬边界。",
          "隐藏 sector 的 frame 自动关闭，窗口缩放、布局重算与页面切换继续触发重新测量。"
        ]}
      ]
    },
    {
      version:"5.3.4", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：修复主侧边导航滑块点击后从页面顶部重新飞入的问题，并以绑定真实滚动视口的独立 Acrylic Edge Frame 重构 Soft Scroll Edge。",
      sections:[
        {title:"Sidebar Navigation",items:[
          "主导航选中块由 CSS 伪元素改为真实 DOM 元素，位置和尺寸直接从当前按钮读取，不再通过可能离散重置的 CSS 自定义属性间接驱动。",
          "快速连续切换时取消上一段未完成动画，并从当前选择位置执行 FLIP transform；不会再把页面顶部当作新动画起点。",
          "保留轻微放大与自然收尾，动画仅改变 transform，且移动结束立即释放 will-change。"
        ]},
        {title:"Acrylic Edge Frame",items:[
          "废弃位于滚动内容内部的 sticky 伪元素。每个目标 sector 现在拥有一个独立、绝对定位并按真实边界裁切的边缘 frame。",
          "frame 从 getBoundingClientRect 读取真实位置和尺寸，从 computed style 读取实际圆角、深度与主题混合色，因此不会再与外框之间留出空隙。",
          "14px 高斯模糊与多段透明度遮罩由边界向内连续衰减，从完全遮蔽平滑过渡到清晰内容，避免突兀的黑块或白雾断层。",
          "ResizeObserver、窗口缩放、界面切换和 Queue/Sound 切换都会重新对齐 frame；不可见页面的 frame 自动停用。"
        ]}
      ]
    },
    {
      version:"5.3.3", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：修正高分辨率下选择滑块的合成与调度，重做导入阶段比例，并把 Soft Scroll Edge 从悬浮遮罩改为由真实容器边界向内容延伸的自适应渐隐。",
      sections:[
        {title:"Motion Composition",items:[
          "主导航、横向选择器与 Changelog 滑块改用 compositor-only transform 路径；尺寸变化通过 FLIP 比例吸收，不再逐帧动画 left、top、width 或 height。",
          "will-change 只在滑块移动期间启用，动画结束立即释放，避免长期保留额外合成层。",
          "音效波形、每日推荐和听歌记录等较重渲染延后到滑块首帧完成之后，减少点击瞬间与动画争抢主线程。"
        ]},
        {title:"Proportional Import Progress",items:[
          "导入进度重新分配为音频身份识别 35%、IndexedDB 与歌曲信息恢复 55%、提交及界面渲染 10%。",
          "歌曲计数完成时进度停在对应阶段末端，随后明确显示保存与界面更新，不再出现 341/341 后进度条突然补满。",
          "提交、渲染与完成之间主动让出绘制帧，使 Edge 能按顺序呈现 93%、97% 与 100% 状态。"
        ]},
        {title:"Border-Anchored Soft Scroll Edge",items:[
          "移除悬浮在内容内部、与圆角边框之间留缝的白色遮罩；渐隐现在从 Queue、Sound、Library、Top 50、Settings 与 Changelog 各自真实边界向内延伸。",
          "顶部和底部效果分别只在对应方向仍有内容时显示；首次进入可滚动页面即可显示底部边缘，不再要求先滚动一次。",
          "边缘颜色由当前背景与玻璃面板颜色动态混合，深色或低饱和主题仍有足够可见度，同时避免固定白雾。",
          "各容器的实际 padding 被纳入边缘宽度与偏移，圆角贴合 sector 外缘，滚动内容不会穿过边缘与 border 之间的空隙。"
        ]}
      ]
    },
    {
      version:"5.3.2", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：引入 GP Motion Engine 1.3，彻底停止全屏背景的持续移动与实时重合成，降低 2K/4K 高刷新率下的 GPU 3D 压力；同时为曲库导入加入不可误关的分阶段进度条，并阻止重复点击当前横向选项触发无意义刷新。",
      sections:[
        {title:"GP Motion Engine 1.3",items:[
          "Ambient Glow、Cover Color 与 Blurred Cover 全部改为静态呈现：删除色块 Wander 动画、背景位置动画、父背景漂移和 Cover Color 的 JavaScript requestAnimationFrame 循环。",
          "背景仍保留封面配色、模糊封面、色彩饱和度与原有层次；文字、按钮、唱片、封面和边框继续使用浏览器原生 4K 分辨率，没有对前景 UI 做降采样。",
          "只有当前选择的背景模式参与渲染。未启用的 Glow / Blurred Cover 使用 display:none，不再依靠 opacity:0 保留合成层。",
          "静态背景外扩由 20–24% 收敛到 12%，足以覆盖 58px 模糊边缘，同时显著缩小 4K 离屏纹理面积。"
        ]},
        {title:"4K Composition Path",items:[
          "大型 Glass 面板不再对已经高度模糊的背景重复执行全尺寸 backdrop-filter；透明底色、边框、阴影和层级保持不变。",
          "主侧边栏、横向选中滑块与 Changelog 滑块移除 38px backdrop-filter，保留原来的透明色、轮廓和移动动画。",
          "软滚动边缘改为纯渐变与 Mask 淡出，不再在滚动过程中持续进行 15px 背景采样。",
          "唱片旋转、唱针、按钮微交互和滑块 Motion 保留；优化对象只限于高成本的全屏/大面积背景合成。"
        ]},
        {title:"Blocking Import Progress",items:[
          "文件与文件夹导入现在立即打开与“重新扫描”一致的硬控进度弹窗；导入运行期间无法点击遮罩、Escape、取消按钮或背景界面提前关闭。",
          "前 50% 显示 Spectrum ID / 音频身份识别进度，后 50% 显示 IndexedDB 缓存恢复、metadata、封面和时长读取进度。",
          "完成页汇总处理数量、缓存命中、新增和重复跳过数量；发生异常时保留已经成功导入的歌曲并提供明确关闭状态。",
          "Spectrum 后台声学分析仍在列表可用后按原有队列执行，不把首次可播放时间拖到 MFCC、Energy 和 BPM 全部完成之后。"
        ]},
        {title:"Idempotent Segmented Controls",items:[
          "横向选择器增加统一的当前项拦截：再次点击已经选中的 Queue、Sound、Daily Mix、主题、背景、封面模式、时间范围、语言、历史模式或 EQ 预设时不重新渲染页面。",
          "点击其他选项后再返回原选项仍执行正常刷新、数据加载与滑块动画；只消除对当前状态没有任何改变的重复点击。",
          "这一规则避免当前页面被重新写入 DOM、滚动位置重置、音效信息重复读取或选中滑块重复启动。"
        ]}
      ]
    },
    {
      version:"5.3.1", date:"2026-07-16", kind:"patch",
      summary:"HOTFIX BUILD：修复 Changelog 竖向滑块缩放后上下移动越过目标和收尾抽动的问题，更新设置页 Gen 5 产品信息，校正单曲循环数字角标，并新增面向靠墙显示器音响的清晰度补偿 EQ。",
      sections:[
        {title:"Changelog Glider",items:[
          "Changelog 版本滑块取消会改变可见边界的缩放阶段，只保留位置与尺寸的连续插值，避免向上或向下移动时越过目标版本行。",
          "移动曲线改为无过冲的 360ms ease-out；连续快速点击版本时，浏览器直接从当前插值位置前往新目标，不再经历放大、越界、缩回三段互相打架的动画。",
          "竖向滑块继续保持无外发光规则。主导航原有克制缩放不受本次 Changelog 专项修复影响。"
        ]},
        {title:"Product Information & Repeat One",items:[
          "设置页软件名称改为 Glass Player Gen 5，副标题在中文界面显示“版本 3.1”，英文界面显示“Ver. 3.1”。",
          "版本徽章更新为 HOTFIX BUILD，点击后直接进入 5.3.1 对应更新日志。",
          "修复单曲循环右上角数字 1 的容器被脚本切换成 block 后失去居中的问题；角标现在使用固定 14px 网格居中、等宽数字和明确行高。"
        ]},
        {title:"Monitor Speakers EQ",items:[
          "音效预设新增“显示器音响 / Monitor Speakers”，用于显示器内置扬声器或小型桌面扬声器贴近后墙时的通用补偿。",
          "60Hz、150Hz 和 400Hz 分别削减 3.5dB、4dB 和 2.5dB，降低墙面边界增益、箱体共振与低中频堆积造成的沉闷感。",
          "1kHz 至 15kHz 逐步补入 0.5–2.5dB，改善对白、人声轮廓和空气感；该预设只改变实时七段 EQ，不修改歌曲 MFCC、BPM、Energy、Spectrum ID 或缓存分析结果。",
          "这是不依赖具体显示器型号的保守起点。房间、桌面和墙距不同，Custom 仍可在此基础上进一步微调。"
        ]}
      ]
    },
    {
      version:"5.3.0", date:"2026-07-16", kind:"minor",
      summary:"NEURAL INTERLINK UPDATE：GP Neural Engine 2.0 — Resonance Boost 将本地行为采集、长期偏好、会话偏好、探索判断与推荐评分正式连成一条可持续学习的链路；证据不足时继续使用真正的均匀随机，不让未成熟模型干涉播放。",
      sections:[
        {title:"GP Neural Engine 2.0 — Resonance Boost",items:[
          "behaviorEvents 现已持续写入 IndexedDB：快速或接近结尾的跳过、完整播放、重播、拖动进度、主动搜索、从列表选择、加入队列、循环与 Shuffle 切换、播放模式变化，以及按真实媒体推进量结算的实际播放时长。",
          "每条与歌曲相关的事件携带 Spectrum ID 和当时的 MFCC、BPM、Energy、Genre、Artist、Album 特征快照；模型生成时会优先用当前曲库里同 Spectrum ID 的最新标签补全表面信息。",
          "实际播放时长以媒体时间与墙钟时间双重约束累计，跳转、后台停顿和异常时间跃迁不会被当成正常收听；播放中每 30 秒、暂停、隐藏页面和离开页面时都会提交增量检查点。"
        ]},
        {title:"Preference Is Not Recommendation",items:[
          "User Preference Model 只表达长期偏好：Artist、Album、Genre 权重，BPM 与 Energy 中心，MFCC 音色中心、分时段 Genre 倾向、歌曲证据和最近播放时间。",
          "Recommendation Score 是独立的即时层：长期偏好之外同时计算当前时段、会话短期意图、声学相似度、新鲜度、多样性与有限探索奖励，避免高喜欢度歌手被无限重复。",
          "主动搜索、列表点播、加入队列和重播属于强正反馈；完整播放与真实停留为中等正反馈。跳过惩罚按跳过位置动态变化，5 秒级快速跳过远重于播放到 90% 后离开。"
        ]},
        {title:"Evolution, Session & Exploration",items:[
          "长期偏好采用 45 天半衰期，旧兴趣逐渐回到中性，而不是永久累积；当前会话信号以分钟级衰减，只短暂提高同 Artist、Album、Genre 和 MFCC 相似歌曲的概率。",
          "由 Shuffle 或推荐带来的新风格首先进入探索观察：前三次接受和前四次跳过只形成弱证据，不会因一次偶然播放或一次跳过立刻改写长期模型。",
          "主动选择后会短期提高相似歌曲机会，但后续相似推荐必须经过连续反馈才能形成稳定趋势。手动播放队列始终拥有最高优先级，Neural 不会重排用户明确安排的顺序。"
        ]},
        {title:"Confidence Gate & Safe Shuffle",items:[
          "模型成熟需要同时满足至少 20 个有效行为证据、5 个活跃日期和 0.56 置信度；置信度由衰减后的证据量、活跃天数及声学特征覆盖率共同生成。",
          "门槛未通过时，Shuffle 和每日推荐明确走 uniform-random-fallback：候选歌曲等概率抽取，旧版按 Genre/Language 直接乘权的隐藏加权不再参与。",
          "模型成熟后使用有上下限的 weighted random，而不是确定性最高分：推荐权重限制在 0.35–3.4，仍保留随机性、新鲜度和风格多样性，并将每日推荐快照、置信度和模型模式写入 IndexedDB。"
        ]},
        {title:"Motion & Listening History Fixes",items:[
          "主侧边栏、Changelog 版本侧边栏以及后续竖向导航统一禁止外发光和点击光晕；取消独立 stretch 动画，改用单一位移与尺寸插值，消除抵达终点后的抽回与抽搐。",
          "没有可靠日期的旧累计时长不再被迁移成今天的数据。选中的今天、本周、本月或今年确实没有收听记录时，只显示小字“当前无听歌数据”，也不会虚构默认第一首和四分钟。",
          "本版本不删除旧累计总时长，只把无日期数据隔离为 legacyUndatedSeconds，确保它不能污染任何有日期范围的榜单。"
        ]}
      ]
    },
    {
      version:"5.2.0", date:"2026-07-15", kind:"minor",
      summary:"MOTION UPDATE：引入 GP Motion Engine 1.2，统一横向与竖向玻璃滑块的移动、放大和拉伸节奏，降低侧边栏轮廓光；同时恢复基于 Spectrum ID 的改名历史同步，并为每次手动重扫保存前后两版 metadata 身份。",
      sections:[
        {title:"GP Motion Engine 1.2",items:[
          "主导航竖向滑块在移动中采用更克制的横向放大与轻微纵向拉长，抵达前自然回落；不再出现过强的纵向膨胀。",
          "Changelog 版本滑块改用与主导航一致的 430ms 缓动、CSS 位移与伸缩节奏，取消显得过快的独立跳跃路径。",
          "横向分段滑块不再拉成长条覆盖整个移动距离，改为连续位移中明显但克制的整体放大，并平滑适配目标按钮宽度。",
          "主导航和 Changelog 滑块的常驻阴影显著减弱；点击只留下可见但温柔的主题色轮廓，不再向外扩散强光。"
        ]},
        {title:"Spectrum Identity Snapshots",items:[
          "每次手动重新扫描后只保留刷新前与刷新后各一版 metadata 身份快照，包括 Title、Artist、Album、Genre、文件身份和时间戳。",
          "快照不复制封面 Blob、MFCC、Energy 或 BPM，因此不会把高成本歌曲缓存扩大一倍。",
          "缓存命中同一 Spectrum ID 后会检查文件名、大小、修改时间和相对路径；表面信息变化时自动刷新标签和封面，声学分析继续直接复用。"
        ]},
        {title:"Renamed History Recovery",items:[
          "恢复 5.1.1 问题 2 的稳定身份同步：历史记录可沿 Spectrum ID、audioEssenceKey、legacyContentKeys、Artist 别名、Title 别名及重扫前后快照回接当前歌曲。",
          "历史合并现在同时保留身份别名，不再只合并播放次数和秒数；成功回接后立即显示当前歌名、歌手、专辑、Genre 与当前封面。",
          "Spectrum ID 引入前且歌名、歌手均已完全改变的孤立旧记录仍不会被冒险猜测合并，避免把私人听歌数据接到错误歌曲。"
        ]},
        {title:"Resonance Boost Confidence",items:[
          "听歌时段尚未达到最低活跃天数或置信度时，只显示“仍在学习你的听歌时段”。",
          "在尚未形成结论的状态下隐藏“Resonance Boost 已形成稳定结论”一行；只有时段结论真实成立后才显示对应置信度说明。"
        ]},
        {title:"Compatibility",items:[
          "5.1.2 恢复的原始听歌时长采集、保存周期与统计算法保持不变；本版本没有重新引入 5.1.1 的问题 1 改动。",
          "玻璃机械轴心、播放、队列、EQ、Spectrum 声学缓存、主题和中英文界面继续兼容。"
        ]}
      ]
    },
    {
      version:"5.1.2", date:"2026-07-15", kind:"patch",
      summary:"HOTFIX BUILD：完整撤回 5.1.1 对听歌时长、周期统计、历史身份和 metadata 刷新的全部修改，恢复 5.1.0 原始行为；仅保留唱片玻璃机械轴心。",
      sections:[
        {title:"Complete History Rollback",items:[
          "听歌时长采集、4–5 秒增量保护、8 秒保存周期、每日记录结构与原有统计口径全部恢复为 5.1.0 实现。",
          "撤回自然周/月/年、后台计时重写、Crossfade 单独结算、旧记录未定日期迁移等 5.1.1 改动，避免现有周听歌时长骤减。",
          "撤回双版本 metadataVersions、titleAliases、导入时自动刷新和新增历史合并路径；本版本不再尝试修复灰色旧历史。"
        ]},
        {title:"Record Spindle",items:[
          "保留 5.1.1 中唯一确认有效的视觉改动：唱片中心黑点改为更小的玻璃机械轴心。",
          "轴心使用与唱针一致的毛玻璃、扁平与轻拟物材质，仍清楚可见但不再遮挡封面中心。"
        ]},
        {title:"Safety",items:[
          "5.1.2 直接基于原始 5.1.0 构建，而不是在 5.1.1 上局部删除，以确保没有残留计时或历史实验代码。",
          "播放、Spectrum 分析、IndexedDB 缓存、队列、EQ、主题与现有 5.1.0 用户数据格式保持不变。"
        ]}
      ]
    },
    {
      version:"5.1.1", date:"2026-07-15", kind:"patch",
      summary:"SPECTRUM ID PATCH（已撤回）：曾尝试重写听歌时长与改名历史恢复，但造成现有周期听歌时长回退，相关实现已在 5.1.2 全部撤销。",
      sections:[
        {title:"Withdrawn",items:[
          "本版本的计时、自然周期、双版本 metadata 快照与历史恢复改动不再作为有效功能。",
          "5.1.2 不继承这些实现，仅在版本历史中保留此条目说明回滚原因。"
        ]}
      ]
    },
    {
      version:"5.1.0", date:"2026-07-15", kind:"patch",
      summary:"HOTFIX BUILD：重新实现与背景自然融合的自适应 Soft Scroll Edge，修复改名歌曲的历史身份迁移，并重排最近最爱、十日趋势图与多条可信听歌洞察。",
      sections:[
        {title:"Adaptive Soft Scroll Edge",items:[
          "移除造成白色蒙层的强玻璃底色，改用透明 backdrop-filter、渐进 mask 与当前卡片背景的低强度动态染色；文字会溶入背景，而不是撞上一条矩形白边。",
          "上下效果完整覆盖滚动区域的全部宽度；专门修复 Grid 容器伪元素只占第一列、导致听歌数据右半边没有 Fade 的问题。",
          "边缘曲率与 Queue、Sound、Library、History、Settings 及 Changelog 各自的容器圆角匹配；效果仍只在用户滚动且对应方向存在内容时出现。"
        ]},
        {title:"Identity-safe Listening History",items:[
          "历史迁移现在会依次检查 Spectrum ID、audioEssenceKey、旧 contentKey、历史条目内的稳定身份、艺人别名及文件名标题，不再只比较当前 Artist + Title。",
          "重新扫描 metadata 前先把旧字符串键绑定到 Spectrum ID；扫描完成后统一刷新 Title、Artist、Album 与 Genre，因此旧听歌时长不会留在灰封面的旧名字下。",
          "历史封面查找共享同一套身份解析路径，可从稳定 ID、旧别名或当前播放列表记录恢复正确封面。"
        ]},
        {title:"Recent Favorites & Listening Data",items:[
          "最爱歌曲、最爱艺人、最爱专辑与最爱风格固定为真正的 2 × 2 矩阵；听歌习惯移到独立横向摘要，不再制造空白格。",
          "四张卡片的答案升级为更醒目的响应式大字，同时保持长歌名与窄窗口下的安全换行。",
          "折线图改为过去十天，取消会压扁坐标文字的非等比缩放，并降低图表高度，使日期轴更紧凑清晰。",
          "洞察窗口会在 4、6、8、12、16 周中根据有效周、有效天数和总时长选择最短可信范围；最多输出五条有关艺人、专辑、歌曲、时长趋势与活跃星期的本地洞察。"
        ]}
      ]
    },
    {
      version:"5.0.0", date:"2026-07-15", kind:"major",
      summary:"NEURAL UPDATE：正式引入 GP Neural Engine 1.0 — Resonance Boost，把播放队列、稳定歌曲身份与本地收听行为连接成第一代个人音乐洞察，同时为所有主要滚动界面加入 iOS 26 风格的柔和边缘玻璃。",
      sections:[
        {title:"GP Neural Engine 1.0 — Resonance Boost",items:[
          "Resonance Boost 将 Spectrum ID 作为歌曲身份，将逐日听歌时长、播放次数、时段分布与当前 metadata 作为本地行为信号；所有推导均在浏览器本地完成。",
          "最近最爱从歌曲、艺人、专辑、Genre 和听歌时段五个维度生成报告；数据量不足时扩大观察窗口，置信度仍不够则明确保持学习状态，绝不编造结论。",
          "听歌数据新增近一周每日时长折线图、过去五周最爱艺人和过去十二个月最爱艺人，并从最近八周生成可读洞察。"
        ]},
        {title:"Liquid Scroll Edges",items:[
          "Queue、Sound、Library、Listening History、Settings，以及 Changelog 的版本列表与正文均加入 soft scroll edge effect。",
          "初始静止状态不显示装饰；用户开始滚动后，内容在上下边界以渐变模糊和透明度过渡进入玻璃层，避免文字被硬切。",
          "效果只在内容确实可以继续向对应方向滚动时启用，并避免上下模糊层叠加。"
        ]},
        {title:"Queue Intelligence",items:[
          "默认队列重新保持 1 到音乐库末尾的固定真实顺序；当前曲目不再被旋转成列表第一项。",
          "切歌时自动把当前曲目定位到边缘玻璃下方，并保留上一首的局部内容作为位置上下文；用户仍可自由滚动到第 1 首或最后一首。",
          "当播放模式为 Shuffle 且首次导入音乐时，起始曲目从整个音乐库随机选择，不再永远停在第 1 首。"
        ]},
        {title:"Listening History Identity",items:[
          "全库重新扫描完成后，历史记录立即按 Spectrum ID 同步最新 Title 与 Artist；改名歌曲不会再显示旧名称。",
          "历史封面也改为优先按 Spectrum ID 关联当前音乐库，Artist 或 Title 改动不会让封面退化为灰色占位图。",
          "新增今天/本周/本月/本年的同期对比，以绿色上箭头或红色下箭头显示相对上一周期的时长变化。"
        ]},
        {title:"Performance Contract",items:[
          "报告只聚合 localStorage 中已经记录的秒数，不解码音频、不重跑 MFCC、Energy 或 BPM，也不触碰播放优先级。",
          "图表使用轻量 SVG 与 CSS，只有 hover 时才显示详细信息；时段统计随正常播放增量写入，不扫描旧文件。",
          "GP Spectrum 缓存、IndexedDB、Spectrum ID、队列拖拽、EQ、主题和现有播放体验保持兼容。"
        ]}
      ]
    },
    {
      version:"4.4.2", date:"2026-07-15", kind:"patch",
      summary:"HOTFIX BUILD：新增全库现存数据重新扫描，在 Spectrum ID 不变的前提下用音频文件里的最新 metadata 覆盖陈旧缓存，并以确认、进度和完成弹窗清楚反馈；MFCC、Energy、BPM 与收听历史完整保留。",
      sections:[
        {title:"Added",items:[
          "设置页新增“重新扫描全部歌曲”按钮，可对当前已导入的整个音乐库执行一次受控 metadata 刷新。",
          "点击后先显示确认弹窗；扫描期间显示实时歌曲计数与进度条；结束后显示更新数、真实 Genre 命中数和失败数。",
          "重新扫描支持从 MP3 ID3 与 FLAC Vorbis Comment 读取 Title、Artist、Album、日期和一个或多个 Genre。"
        ]},
        {title:"Changed",items:[
          "重新扫描会更新文件名、Title、Artist、Album、日期、Genre、时长、封面、缩略图、文件大小和修改时间，并将结果写回现有 trackCache。",
          "文件真实 Genre 会覆盖旧的 spectrum-inference 可见结果；如果文件仍没有 Genre，则继续使用已经缓存的 Spectrum 推断，不重新分析音频。",
          "Artist 改名会追加到同一 Spectrum ID 的 artistAliases；当前 genreIds 会跟随文件真实 Genre 刷新，canonicalArtistId 保持不变。"
        ]},
        {title:"Preserved",items:[
          "Spectrum ID、audioEssenceKey、三枚音频锚点、FLAC PCM MD5 和 legacyContentKeys 全部保持不变。",
          "MFCC、Energy、Loudness、BPM、采样率、声道、波形、氛围、推荐数据与播放历史不会删除、重算或迁移到新歌曲身份。",
          "重新扫描最多同时处理两首歌，完成后只统一刷新一次列表与当前歌曲界面，避免大量重复 render。"
        ]},
        {title:"Fixed",items:[
          "修复同一音频再次导入时因 Spectrum ID 命中 IndexedDB 而永久显示旧 Genre、旧 Artist 或旧封面的缓存遮蔽问题。",
          "修复仅改变文件夹路径、文件名或标签仍无法让 Glass Player 读取最新文件 metadata 的问题。"
        ]}
      ]
    },
    {
      version:"4.4.1", date:"2026-07-15", kind:"patch",
      summary:"SPECTRUM ID UPDATE：将 4.4.0 的音频本体识别正式命名为 GP Spectrum ID 1.0，采用更保守的恢复规则，并为 Artist/Genre/时间维度的个人收听模型建立稳定身份字段；同时完成可永久恢复的 Custom EQ。",
      sections:[
        {title:"GP Spectrum ID 1.0",items:[
          "每首歌获得 gpsid:v1 Spectrum ID；ID 只由容器中真实音频流的长度、前/中/后三枚 SHA-256 锚点以及可用时的 FLAC PCM MD5 组成。",
          "文件名、Title、Artist、Genre、Album、封面、padding 和文件修改时间不进入 Spectrum ID；这些表层信息以后可以独立修改。",
          "audioEssenceKey 继续作为兼容别名，4.4.0 与更早版本的 contentKey 会迁移到 Spectrum ID，不丢失旧识别结果。"
        ]},
        {title:"Conservative Match Policy",items:[
          "完整 Spectrum ID 精确一致或 FLAC PCM MD5 一致时才直接确认同一音频。",
          "锚点容错不再接受任意 2/3：必须音频流长度与结构签名完全一致、中段锚点一致，并且前段或尾段至少再一致一个。",
          "无法满足证据门槛时宁可建立待确认的新身份，也不会仅凭歌名、艺人、码率、时长或 Genre 强行合并。"
        ]},
        {title:"Personal Listening Foundation",items:[
          "track cache 新增 spectrumId 与 identityLinks，预留 canonicalArtistId、artistAliases 和 genreIds；统一艺人名称时可继续绑定原歌曲身份。",
          "播放历史开始优先使用 Spectrum ID，而不是 artist + title 字符串；旧历史会在歌曲再次播放时无损迁移，并保留曾经出现过的 Artist 名称。",
          "为未来 Favorite Artist、按 Artist/Genre/时间统计和高度个人化推荐预留稳定数据关系，本版本暂不添加新的可见页面。"
        ]},
        {title:"Persistent Custom EQ",items:[
          "Custom 按钮现在始终显示，不需要先拖动频段滑块才出现。",
          "手动调整任意频段会立即保存独立的 customEQGains；切换到 Flat、Bass、Vocal 等预设不会覆盖自定义曲线。",
          "以后点击 Custom 会恢复上次保存的七段频率增益；4.4.0 已保存的自定义 eqGains 会自动迁移。"
        ]},
        {title:"Compatibility",items:[
          "GP Spectrum Engine 2.0、Spectrum Algorithm 2.1.0、MFCC、Energy、BPM、Genre 与技术信息读取保持不变。",
          "IndexedDB 升级到数据库 v5、track cache schema v6，并增加 Spectrum ID 索引；旧缓存继续只加不减。",
          "本版本不处理同曲 Live/Studio 多版本消歧，因为当前音乐库不存在这种并存情况；不同音频流仍自然得到不同 Spectrum ID。"
        ]}
      ]
    },
    {
      version:"4.4.0", date:"2026-07-15", kind:"minor",
      summary:"RECOG UPDATE：引入 GP Recognition Engine 1.0，以音频流本体而不是文件名、Artist、Title、Genre、封面或修改时间识别歌曲；旧版 MFCC、Energy、BPM、波形、封面与技术信息会迁移到新的稳定身份。",
      sections:[
        {title:"Audio-Essence Identity",items:[
          "新增 audioEssenceKey：先定位容器中的真实音频数据区，再以音频流长度和三枚独立 SHA-256 锚点生成稳定歌曲身份。修改文件名或 metadata 不会改变该身份。",
          "三枚锚点分别取自音频流前段、中段与尾段；它们不读取 ID3、FLAC Vorbis Comment、MP4 metadata、WAV LIST 标签或封面。",
          "Bitrate、时长、采样率与声道继续保留为技术信息和辅助校验，但不单独充当歌曲主键，避免不同歌曲因参数相同而被误合并。"
        ]},
        {title:"Four-Layer FLAC Recognition",items:[
          "FLAC 除三枚音频流锚点外，额外读取 STREAMINFO 内的 PCM MD5；Artist、Title、Genre、Album、封面和 padding 改动均不会影响该值。",
          "匹配优先级为完整 audioEssenceKey → FLAC PCM MD5 → 三锚点多数票。即使某一锚点因容器异常漂移，另外两枚一致时仍可恢复原歌曲。",
          "当前音乐库的 328 个 FLAC 与 13 个 MP3 均通过三锚点实文件读取测试，并得到 341 个独立音频身份。"
        ]},
        {title:"Container-Aware Recognition",items:[
          "MP3 会跳过 ID3v2、ID3v1 与 APE 标签；FLAC 会跳过全部 metadata block；M4A/MP4 只识别 mdat；WAV 只识别 data chunk。",
          "Ogg/Opus 会越过识别头与评论头，WMA 会定位 ASF Data Object；无法可靠定位音频区的罕见格式会明确标为 unreliable，而不会冒充稳定识别。",
          "导入只读取容器头和最多三段 64KB 音频数据，不为身份识别解码整首歌曲，也不增加播放启动负担。"
        ]},
        {title:"Legacy Cache Migration",items:[
          "IndexedDB 升级到数据库 v4、track cache schema v5，并为 audioEssenceKey、三枚锚点与 FLAC PCM MD5 建立索引。旧记录继续只加不减。",
          "首次用 4.4.0 导入未修改的旧文件时，会通过旧 fileIdentity 找回 4.3.1 记录，再把 MFCC、Energy、Loudness、BPM、采样率、声道、波形、封面与 Genre 结果复制到新身份。",
          "Spectrum Algorithm 仍为 2.1.0、feature schema 仍为 v4，因此身份迁移不会触发声学特征重算；旧 contentKey 作为 legacyContentKeys 保留以便追溯。"
        ]},
        {title:"Future Metadata Safety",items:[
          "为后续批量统一 Artist、写入正式 Genre、修改 Title 与重命名文件预留 recognition 和 legacyContentKeys 字段；metadata 变化与音频身份从此分离。",
          "未来显示信息可被新标签覆盖，但推荐与相似度使用的 MFCC/BPM/Energy 仍绑定 audioEssenceKey，不会因改名丢失。",
          "本版本不改变播放器 UI、动画、播放逻辑或现有 Genre/MFCC 展示；RECOG UPDATE 只替换底层识别与缓存主键体系。"
        ]}
      ]
    },
    {
      version:"4.3.1", date:"2026-07-15", kind:"patch",
      summary:"HOTFIX BUILD：撤销 4.3.0 会将不确定歌曲默认归类为 Pop 的错误设计，重建 Genre 为多特征、多类别评分系统，并重写 MFCC 简短摘要，修复《光辉岁月》被判断为 Pop、Dark · Soft 等明显错误。",
      sections:[
        {title:"Genre Collapse Fix",items:[
          "删除 inferSpectrumProfile 中的默认 Pop 分支；任何类别都必须通过声学证据或明确文本线索获得分数，证据不足时使用 Mixed，而不是伪造 Pop。",
          "分类器同时计算各 Genre 得分、第一名与第二名差距、Top 3 分数及置信度；两个类别接近时允许显示双标签，不再强行隐藏不确定性。",
          "加入固定回归样本：BEYOND /《光辉岁月》必须得到 Rock，MFCC 摘要必须为 Warm · Driving，不允许再次出现 Pop 或 Dark · Soft。"
        ]},
        {title:"Expanded Acoustic Evidence",items:[
          "MFCC 代表帧上限由 72 增加至 120，并继续均匀覆盖整首歌曲；新增数据仍与 Energy/BPM 共用唯一一次音频解码。",
          "除 13 维 MFCC 均值和标准差外，新增频谱滚降、频谱带宽、过零率、低/中/高频能量比例、频谱通量、峰均比、动态范围和 MFCC 帧间变化。",
          "Genre 评分综合 Energy、RMS Loudness、BPM、节奏置信度、MFCC、频段分布、动态与谱变化，不再用单个 centroid/flatness 阈值决定整首歌。"
        ]},
        {title:"Multi-Genre Scoring",items:[
          "独立评分 Pop、Rock、Metal、Electronic、Hip-Hop、R&B/Soul、Jazz、Classical、Ambient、Folk/Country、Soundtrack、Reggae、Blues 与 Mixed。",
          "Rock 强调中频、动态、谱变化、响度和节奏范围；Electronic 强调稳定节拍、能量与频段结构；Classical 与 Ambient 通过动态范围和节奏稳定度进一步区分。",
          "该轻量模型没有冒充 CNN：它是适合单文件 HTML 的可解释评分器。GTZAN 等开源工作也表明 Genre 分类需要标准化后的多维声学特征，而不是仅靠 MFCC 名称或少量阈值。"
        ]},
        {title:"Offline Artist & Title Knowledge",items:[
          "扩充离线艺人/作品线索，覆盖 BEYOND、黄家驹、《光辉岁月》《海阔天空》《真的爱你》以及更多中外 Rock、Metal、Classical、Jazz、Electronic、Hip-Hop、R&B、Ambient、Soundtrack 等艺人。",
          "明确文本线索只为对应类别增加高权重，仍保留声学得分；文件自带真实 Genre 时继续优先使用 metadata，不覆盖用户标签。"
        ]},
        {title:"MFCC Summary Semantics",items:[
          "废除 Dark · Soft 这种将音色明暗直接解释为情绪的组合；音色改用 Bright、Warm、Deep，运动/结构改用 Driving、Dynamic、Punchy、Calm、Smooth、Balanced。",
          "Rock/Metal 作品会优先显示 Driving 或 Dynamic；Soft 标签已完全删除。MFCC 摘要现在描述声音结构，不再假装判断歌曲情感。"
        ]},
        {title:"Cache Migration",items:[
          "Spectrum Algorithm 升级至 2.1.0、feature/track cache 升级至 schema v4；4.3.0 的错误 Genre 和缺失特征会执行一次纠正分析。",
          "纠正后的全部新特征、Top 3 Genre 得分、双标签、摘要与置信度继续永久保存到 IndexedDB；后续启动不重复计算。"
        ]}
      ]
    },
    {
      version:"4.3.0", date:"2026-07-15", kind:"minor",
      summary:"SPECTRUM UPDATE：GP Spectrum Engine 升级至 2.0，在原有 Energy、Loudness 与 BPM 之外加入本地 MFCC 音色分析、超简短声音摘要、氛围判断和缺失 Genre 推断。所有结果只计算一次并永久写入 IndexedDB。",
      sections:[
        {title:"GP Spectrum Engine 2.0",items:[
          "将声学特征缓存升级到 schema v3 与 Spectrum Algorithm 2.0.0；旧版本 Energy/BPM 缓存只会为新增 MFCC 执行一次升级分析，此后直接恢复。",
          "Energy、RMS Loudness、BPM、MFCC、氛围、推断 Genre、置信度、Sample Rate、Channels 与波形继续共用唯一一次 AudioBuffer 解码。",
          "分析仍在首轮歌单渲染后逐首排队，不并发解码多首音频；计算阶段通过 requestIdleCallback 分片让出主线程。"
        ]},
        {title:"MFCC Pipeline",items:[
          "实现 Hann 窗、1024 点 radix-2 FFT、功率谱、40 段 Mel filterbank、log-Mel 与正交 DCT-II，输出 13 维 MFCC。",
          "参数结构参考 librosa 的 Mel spectrogram / MFCC 链路与 Essentia MusicExtractor 的 low-level MFCC 统计方式，但实现为无外部依赖的原生 JavaScript。",
          "每首歌曲最多选择 72 个均匀分布于整首音频的代表帧；保存 13 维均值、标准差、有效帧数、采样率、FFT 大小、Mel 段数、频谱质心和频谱平坦度。"
        ]},
        {title:"Mood & Genre Inference",items:[
          "由 Energy、RMS Loudness、BPM、MFCC 统计、频谱质心和频谱平坦度组合判断明亮/温暖/深沉、平静/有活力/强烈等氛围轮廓。",
          "Genre 推断先检查艺人、歌名和文件名中的明确本地线索，再用声学特征在 Pop、Rock、Electronic、Hip-Hop、R&B/Soul、Jazz、Classical、Ambient、Folk/Country 与 Soundtrack 中选择。",
          "只有文件本身没有 Genre 时才自动补全；推断结果标记为 spectrum-inference 并保存置信度，不覆盖真实 metadata 标签。",
          "该功能是本地启发式分类而非联网识别或预训练模型，因此提供可复现的合理归类，但不声明达到专业音乐分类模型的准确率。"
        ]},
        {title:"Sound UI",items:[
          "在 Energy 与 BPM 下方加入 MFCC 超简短摘要，例如“温暖 · 柔和”或“明亮 · 有活力”；中英文会随界面即时切换。",
          "原本缺失的 Genre 会在分析完成后填入本地推断结果，缓存命中时在第一次列表渲染前直接恢复。"
        ]},
        {title:"Persistent & Future-Ready",items:[
          "trackFeatures 与完整 trackCache 同时保存 MFCC 向量统计、摘要代码、氛围、Genre、来源、置信度和算法版本；移除歌曲仍不删除结果。",
          "未来学习用户喜好或重做推荐算法可以直接读取已缓存特征向量，不需要重新解码整个音乐库；只有明确升级 Spectrum 算法版本时才会执行一次受控迁移。",
          "固定 72 帧 MFCC 上限使新增 FFT/DCT 工作量与歌曲长度解耦，避免重新出现 Snow Leopard Update 之前随歌单规模失控的初始化计算。"
        ]}
      ]
    },
    {
      version:"4.2.1", date:"2026-07-15", kind:"patch",
      summary:"HOTFIX BUILD：将歌曲文件信息、metadata、封面、技术参数、波形、Energy 与 BPM 统一为只读一次的 IndexedDB 完整快照，并彻底移除音效信息栏遗留的重复音频解码；同时重新提高自动封面主题色在背景和玻璃卡片上的可读性。",
      sections:[
        {title:"Complete IndexedDB Song Snapshot",items:[
          "同一 contentKey 的永久歌曲记录现在同时保存文件名、文件大小、MIME 类型、修改时间、相对路径、格式、时长、估算比特率、标题、艺人、Genre、原始封面和缩略图。",
          "首次 Spectrum 分析完成后，同一记录继续写入 Sample Rate、Channels、160 点轻量波形、Energy、Energy dB、BPM、BPM confidence、算法版本与完成状态。",
          "缓存记录升级为 schema v2，并带有 informationComplete 标记；歌曲从当前歌单移除仍不会删除 IndexedDB 中的完整信息。"
        ]},
        {title:"Read Once, Restore Everything",items:[
          "重新启动并再次选择同一文件时，播放器先按 fileIdentity/contentKey 命中缓存，并在首次列表显示前恢复所有可见歌曲信息。",
          "4.2.0 已经生成的 trackFeatures 会在首次命中时自动合并回主 trackCache，完成一次兼容迁移，不需要重新解码音频。",
          "即使 BPM 无法稳定识别，Sample Rate、Channels、Energy 与完成状态仍按真实结果保存；BPM 显示未检测到而不是让整条缓存失效。"
        ]},
        {title:"Duplicate Decode Removal",items:[
          "删除旧 loadWaveformFor() 中独立的 AudioContext、整文件 arrayBuffer 和 decodeAudioData 队列。进入音效页面现在只绘制已缓存波形并更新文字，不再读取音频文件。",
          "整个运行时只保留 GP Spectrum Engine 的唯一一次完整解码；同一解码同时产出技术参数、波形、Energy 和 BPM。",
          "格式、时长和比特率均从持久快照显示，Sample Rate 与 Channels 不再因为切换歌曲或重新进入音效页而出现重复解码。"
        ]},
        {title:"Accent Readability",items:[
          "自动封面主题色的最低对比度提升至 4.5:1，不再只对页面底色检查，而是同时检查页面背景与实际强玻璃卡片的合成表面。",
          "保留 OKLab 封面调和与低色度限制，因此提高可读性依靠亮度方向的动态求解，不会退回预设色，也不会重新制造高饱和荧光色。",
          "保留约 7.5:1 的高对比度保护线，在清楚可读和视觉柔和之间保留明确边界。"
        ]},
        {title:"Compatibility",items:[
          "GP Spectrum Engine 1.0 的 Energy/BPM 算法范围不变；本次修复集中于持久化完整性、重复读取和 Accent 可读性。",
          "播放器布局、Glass UI、动画、播放队列、EQ 与原有操作方式保持不变。"
        ]}
      ]
    },
    {
      version:"4.2.0", date:"2026-07-15", kind:"minor",
      summary:"SPECTRUM UPDATE：引入 GP Spectrum Engine 1.0，为本地歌曲自动检测 Energy 与 BPM，并将结果持久保存到 IndexedDB。已经分析过的同一音频文件在重启并重新导入后直接恢复结果，不再重复解码。",
      sections:[
        {title:"GP Spectrum Engine 1.0",items:[
          "建立独立的歌曲声学特征分析流程；当前正式支持 Energy 与 BPM，分析器版本、完成状态和置信度随歌曲 contentKey 一同记录。",
          "分析任务在歌单首次完成显示后才进入后台队列，并且严格逐首执行，避免多首音频同时解码造成初始化卡顿和瞬时内存峰值。",
          "每首歌曲最多分析 180 秒；长歌曲从第 15 秒开始取样，避开部分作品过长的静音或渐入，同时限制单次计算规模。"
        ]},
        {title:"Energy Detection",items:[
          "以 100 Hz 时间包络抽样音频，在每个时间块内计算多声道 RMS，再由整段均方能量得到响度强度。",
          "RMS 转换为 dB 后映射到 0–100 的 Energy 指标；它描述歌曲整体声能，不使用曲风或文件名作随机猜测。",
          "分析得到的轻量波形峰值可复用到当前会话，避免为同一首歌再启动一次波形解码。"
        ]},
        {title:"BPM Detection",items:[
          "从能量包络的正向变化构造 onset flux，再通过 60–200 BPM 范围内的归一化自相关寻找主要节拍周期。",
          "加入二倍频与三倍频校正，减少 120、180 BPM 被误判为 60 BPM 的半速/三分之一速结果，并保存 BPM confidence。",
          "无稳定节拍或分析时长不足时明确显示未检测到，不伪造一个随机 BPM。"
        ]},
        {title:"Persistent Feature Cache",items:[
          "Energy、原始 dB、BPM、置信度、采样率、声道数、算法版本和完成状态写入 IndexedDB 的 trackFeatures 数据区。",
          "缓存继续采用只加不减的 contentKey 身份：歌曲从当前歌单移除不会删除分析结果；重启后重新选择同一文件即可直接恢复。",
          "特征缓存会在首轮列表渲染前读取，缓存未命中的歌曲才在渲染后排队；单首分析完成只更新正在显示的歌曲信息卡，不重建整个歌单。"
        ]},
        {title:"Sound UI",items:[
          "在音效页歌曲信息栏的 Genre 下方加入 Energy 与 BPM 两行，分析中、未检测到和已完成状态均有明确反馈。",
          "Energy 显示为 0–100，BPM 显示为整数 BPM；中英文界面同步提供对应标签与状态文本。"
        ]},
        {title:"Accent Contrast Hotfix",items:[
          "封面自动取色仍由封面调色板与真实背景动态调和，但主题色与背景的最低对比度从 2.35 提高到 3.25。",
          "继续保留最大对比度限制，避免重新变成刺眼荧光色；结果同时满足可读性下限与视觉柔和上限，而不是改用预设颜色。"
        ]},
        {title:"Scope",items:[
          "本版本没有引入 MFCC，也没有启用基于声学特征的推荐；MFCC 将沿用同一 trackFeatures 持久化契约在后续版本实现。",
          "播放器布局、Glass UI、动画参数、播放队列和音频控制逻辑不因 Spectrum Engine 发生改版。"
        ]}
      ]
    },
    {
      version:"4.1.2", date:"2026-07-15", kind:"patch",
      summary:"HOTFIX BUILD：重做“UI 主题色跟随当前歌曲封面”的颜色算法。主题色不再强制提高饱和度，也不从预设色中挑选，而是由封面多色调色板与当前真实背景色动态调和。",
      sections:[
        {title:"Adaptive Accent Harmony",items:[
          "从封面提取最多 5 个主要颜色，不再只使用出现次数最高的单一色块，降低大片纯色背景误导主题色的概率。",
          "将封面颜色转换到 OKLab 感知色彩空间，根据颜色排名与有效色度计算加权中心，使结果保留每张封面独有的色相关系。",
          "读取页面当前实际 background-color，并在 OKLab 中将封面色彩中心与背景色按比例混合；浅色、深色和自动主题因此会得到不同但协调的结果。",
          "算法只限制最终感知色度上限，不替换成任何预设主题色；灰色封面仍可生成中性色，彩色封面则保留经过柔化的自身色相。"
        ]},
        {title:"Contrast & Comfort",items:[
          "使用真实相对亮度计算主题色与背景的对比度；不足时沿 OKLab 明度轴逐步调整，直到达到最低可辨识阈值。",
          "高饱和红、蓝、黄、绿等颜色会保留来源色相，但降低感知色度，避免按钮、光晕和版本标签出现荧光感。",
          "按钮前景色改由 WCAG 黑白对比度自动选择，避免柔化后的主题色导致图标或文字不清楚。"
        ]},
        {title:"Compatibility",items:[
          "手动 Accent Color 预设保持不变；新算法只在开启 Match UI accent to current cover 时运行。",
          "封面、背景模式、Glass UI、动画和 GP Core 2.0 缓存流程不受影响。"
        ]}
      ]
    },
    {
      version:"4.1.1", date:"2026-07-15", kind:"patch",
      summary:"HOTFIX BUILD：正式为 Snow Leopard 架构修订引入新的引擎版本标识——GP Core 2.0 与 GP Motion Engine 1.1，并统一当前构建、运行时信息和更新日志中的版本定义。",
      sections:[
        {title:"GP Core 2.0",items:[
          "将 4.1.0 建立的 append-only IndexedDB 曲库缓存、有界导入流水线、两级缓存命中与单次 render 提交正式定义为 GP Core 2.0。",
          "Core 2.0 的边界覆盖歌曲身份、metadata、封面缩略图、持久缓存与导入调度；播放文件本身仍由用户授权的本地文件提供。",
          "继续保持 Storage Adapter 契约，为未来 Electron Lake 使用 SQLite 替换 IndexedDB 保留稳定接口。"
        ]},
        {title:"GP Motion Engine 1.1",items:[
          "将 Motion Engine 升级至 1.1，确认现有 Glass 滑块、队列拖拽、唱片、Disk Reader 与设置开关兼容新的单次渲染生命周期。",
          "Motion 1.1 不重新设计视觉风格；它是对 Gen 3 动画系统在 GP Core 2.0 数据流下的兼容性修订。",
          "播放器 CSS、动效参数、响应式布局与交互反馈保持 Snow Leopard Update 的视觉结果。"
        ]},
        {title:"Build Identity",items:[
          "当前版本更新为 Glass Player 4.1.1，构建名称为 HOTFIX BUILD。",
          "版本卡、运行时 window.GP.engines、中英文更新日志与 TXT 导出标题已统一使用新的版本和引擎编号。",
          "4.1.0 SNOW LEOPARD UPDATE 作为完整架构更新保留在历史日志中。"
        ]}
      ]
    },
    {
      version:"4.1.0", date:"2026-07-15", kind:"minor",
      summary:"SNOW LEOPARD UPDATE：不增加新的可见页面，而是重写本地曲库的导入、缓存与渲染链路。歌曲信息和封面进入只增不减的 IndexedDB 缓存；同一文件夹在重启后重新导入时优先零读取命中，并且每批文件只提交一次完整列表渲染。",
      sections:[
        {title:"Architecture — 从预留接口到真实缓存主链路",items:[
          "将 4.0.0 Beta 中仅作为边界预留的 IndexedDB 正式接入歌曲导入流程，新增 trackCache 数据区并将数据库升级至 schema v3。",
          "trackCache 以 contentKey 为永久主键，保存文件身份、基础 metadata、时长、Genre、原始封面 Blob、192px 缩略图 Blob 与缓存时间。",
          "缓存采用 append-only 语义：歌曲从当前歌单移除时只释放本次会话的音频和图片 URL，不删除 IndexedDB 中已经完成的歌曲信息。",
          "数据库门面只提供 getTrackCache、getTrackCacheByFileIdentity 与 addTrackCache，不向播放器业务暴露删除 trackCache 的路径。"
        ]},
        {title:"Two-Level Cache — 重启后的快速命中",items:[
          "第一层使用文件大小、修改时间、类型和文件夹相对路径组成 fileIdentity；重新选择同一文件夹时无需读取音频内容即可命中缓存。",
          "文件被移动、重命名或身份信息变化时，第二层只读取开头、中间和结尾各 64KB，生成 SHA-256 contentKey，再按音频内容恢复原有缓存。",
          "命中缓存后直接恢复 title、artist、duration、genre、封面和缩略图，不再重复解析 ID3、FLAC 或 MP4 metadata。",
          "缓存只保存歌曲信息与图片，不复制整首音频文件；刷新或重启后仍需由用户重新选择本地文件夹，以保持私人本地播放器的权限边界。"
        ]},
        {title:"Import Pipeline — 有界并发而不是全量 Promise.all",items:[
          "文件身份和内容指纹最多并行 4 个任务；真正的 metadata、封面与 Genre 解析最多并行 2 首，避免数十个音频文件同时进入内存。",
          "临时 Audio metadata 探针在得到时长、失败或超时后立即暂停、移除 src 并执行 load()，主动释放媒体资源。",
          "M4A / MP4 不再执行整文件 arrayBuffer()；现在只扫描顶层 Atom 头，定位 moov 后最多读取 32MB metadata 区块。",
          "单个损坏或不支持的文件只回退到文件名信息，不会中断整批导入，也不会迫使已经完成的歌曲重新处理。"
        ]},
        {title:"Rendering Complexity — 删除初始化 O(n²)",items:[
          "旧流程在每首歌曲时长完成和封面完成后分别重建整个歌单与播放队列，导致 n 首歌曲触发约 2n 次 O(n) 列表生成。",
          "4.1.0 在后台完成整批缓存解析后统一提交状态：无论本批加入多少首歌，完整列表只 render 一次。",
          "因此导入阶段的解析工作保持 O(n)，列表渲染提交次数为 O(1)；最终一次生成 n 行仍然是必要的 O(n)，不虚假宣称整个导入为 O(1)。",
          "GP.performance.lastImport 会记录 files、cacheHits、cacheMisses、cacheWrites、duplicates、renderCommits 与 durationMs，便于实际验证每次导入只提交一次渲染。"
        ]},
        {title:"Cover & Memory — 封面只解析一次",items:[
          "首次解析到的原始封面以 Blob 永久缓存，供唱片和静态封面使用；同时生成独立的 192×192 WebP 缩略图供歌单、播放队列和历史排行使用。",
          "36px 列表图片不再迫使 Edge 为每首歌解码完整的大尺寸封面；缩略图启用 lazy loading 与 async decoding。",
          "同一歌曲下次导入时直接从 IndexedDB 恢复两个图片 Blob，不再扫描音频文件，也不再重新生成缩略图。",
          "删除当前歌单歌曲会撤销本次会话创建的 coverUrl、thumbUrl 与 audioUrl，但持久缓存保持不变。"
        ]},
        {title:"On-Demand Audio Analysis — 初始化不再解码整首歌",items:[
          "首次加载歌曲时不再立刻为了响度和声道信息读取并解码整首音频；只有用户打开音效页时才按需启动分析。",
          "音频分析改为单通道顺序队列，快速切歌时过期任务会在读取或解码前退出，避免多首歌曲同时形成 PCM 内存峰值。",
          "移除 decodeAudioData 前的完整 ArrayBuffer 副本，进一步降低单首歌曲分析时的瞬时内存。"
        ]},
        {title:"Compatibility & Storage Rules",items:[
          "播放器布局、Glass UI、动效、播放队列、主题、双 Deck、EQ 与 Crossfade 保持原有交互；Snow Leopard Update 的主要变化位于数据和导入层。",
          "缓存记录默认只增不减；从歌单移除、减少本次导入文件数量或切换文件夹都不会清除历史歌曲信息。",
          "只有用户主动清理 Edge 的网站数据或浏览器拒绝 IndexedDB 时缓存才会丢失；播放器会在存储不可用时安全回退到本次会话解析。",
          "这一缓存接口继续遵循 Storage Adapter 边界，未来 Electron Lake 可以用 SQLite 接管相同职责，而不重写上层导入逻辑。"
        ]}
      ]
    },
    {
      version:"4.0.0 Beta", date:"2026-07-15", kind:"beta",
      summary:"GP Neural 的第一份工程蓝图：Gen 4 将让 Glass Player 从“能够播放与呈现音乐”迈向“能够理解音乐”。本 Beta 先建立可迁移、可缓存、可验证的底层边界；现有播放器 UI、动画、队列与操作手感保持不变。",
      sections:[
        {title:"Beta Mission — 从播放音乐到理解音乐",items:[
          "GP Neural 是 Glass Player Gen 4 的核心方向：以可计算的音频特征取代缺少依据的随机判断，让推荐、聚类与可视化建立在歌曲本身之上。",
          "第一阶段只整理架构与数据契约，不急于把未完成的分析结果暴露给用户；这样可以避免半成品算法污染现有推荐体验。",
          "4.0.0 Beta 的兼容承诺是 Zero-Visual-Change：除版本信息与更新日志外，3.5.3 的 DOM、CSS、布局、主题、动效、队列和播放逻辑均保持原有体验。",
          "Gen 4 继续运行于浏览器形态的 Harmonic Lake；它是未来 Electron Lake 的准备层，而不是提前进行一次高风险的整体重写。"
        ]},
        {title:"Harmonic Lake — Gen 4 模块边界",items:[
          "/src/core/audio.js 作为现有音频运行时的兼容桥梁，继续承接双 Deck、Web Audio、EQ、Crossfade、播放状态与队列调用，不改变上层使用方式。",
          "/src/core/database.js 提供统一的数据访问门面；上层模块只表达“读取或保存什么”，不直接依赖 IndexedDB 的具体语法。",
          "/src/core/analyzer.js 定义 GP Neural 的 cache-first 分析入口、特征记录格式与分析版本，为后续真正接入音频计算保留稳定契约。",
          "/src/storage/indexeddb.js 负责浏览器本地持久化；/src/ui/galaxy.js 与 /src/ui/timeline.js 目前仅保留模块入口，不生成任何新界面。",
          "模块拆分的目标不是增加层级，而是把音频、分析、存储与未来 UI 解耦，使单个模块升级时不牵动整个播放器。"
        ]},
        {title:"IndexedDB — 本地数据基础",items:[
          "数据库采用懒加载策略：页面初始化时不立即打开数据库，只有未来模块真正请求数据时才建立连接，避免为当前用户体验增加无意义的启动负担。",
          "trackFeatures 以 contentKey 标识音频内容，计划保存 metadata、MFCC、Energy、BPM、分析时间与 schemaVersion；同一首歌再次导入时可以优先命中缓存。",
          "behaviorEvents 预留播放完成、跳过、重播、加入队列等行为事件；userModel 用于保存聚合后的偏好，而不是无限堆积原始操作。",
          "recommendations 预留可复现的推荐快照，使推荐来源、生成时间和使用的模型版本能够被检查，而不是每次刷新都得到不可解释的随机结果。",
          "所有数据只保存在本机浏览器存储中；本 Beta 不上传歌曲、音频特征或用户行为。"
        ]},
        {title:"Analysis Pipeline — 计划中的分析链路",items:[
          "目标流程为：导入歌曲 → 生成稳定 contentKey → 查询本地缓存 → 读取 metadata → 解码必要音频片段 → 计算 Energy / BPM / MFCC → 写入 IndexedDB → 提供给推荐与可视化模块。",
          "缓存命中时跳过重复解码与计算，只恢复已验证的特征记录；缓存未命中或 schemaVersion 变化时才重新分析。",
          "分析任务将与首屏播放能力分离：歌曲应先可见、可搜索、可播放，再在后台分批补齐特征，避免初始化音乐库时阻塞 Edge 主线程。",
          "未来会限制并发分析数量、及时释放 AudioBuffer，并以分段任务让出主线程，目标是在保持界面丝滑的同时降低峰值内存。",
          "错误或不支持的音频不会阻止整批导入；失败记录应可单独重试，并明确区分 metadata 成功与音频特征成功。"
        ]},
        {title:"MFCC + Energy + BPM — 三类核心信号",items:[
          "Energy 描述歌曲整体响度、密度与动态强弱，为区分舒缓、饱满或高强度段落提供基础，但不会被简单当作音量旋钮。",
          "BPM 描述主要节拍速度，并需要置信度与半拍/双拍校正，避免把 70 BPM 与 140 BPM 的同源节奏错误分离。",
          "MFCC 描述频谱包络与音色结构，可用于衡量歌曲之间的听感距离；它不是直接输出流派名称的标签器。",
          "三类特征会先标准化再组合为相似度向量，避免单一 BPM 或单一响度支配整个推荐结果。",
          "特征值必须携带分析版本，算法升级后可以选择性重算，而不是让旧数据与新数据无声混用。"
        ]},
        {title:"User Model & Recommendations — 推荐方向",items:[
          "计划中的数据流为：歌曲特征 + 用户行为 → 本地用户模型 → 推荐候选 → 日推歌单与随机播放优化。",
          "播放完成、主动重播与加入队列可形成正向信号；快速跳过只能作为弱负向信号，避免一次误触永久降低歌曲权重。",
          "日推歌单将优先维持相近的风格、音色、Energy 与 Tempo，使一组歌曲具有连续氛围，同时保留少量探索位防止推荐越来越窄。",
          "随机播放不会被直接删除，而会升级为受当前歌曲、用户偏好与近期重复惩罚共同约束的可解释选择。",
          "现有手动播放队列仍拥有最高优先级；GP Neural 不得打乱用户明确安排的下一首顺序。"
        ]},
        {title:"Performance & Cache Strategy — 性能展望",items:[
          "同一音频只分析一次是首要原则：稳定指纹、特征缓存与 schema 版本共同减少重复工作，并直接缩短再次导入音乐库的等待时间。",
          "分析将采用渐进式调度，优先当前歌曲和即将播放的歌曲，其余曲目在空闲时间处理，避免一次性抢占 CPU。",
          "内存策略将限制同时存在的解码缓冲区数量，分析完成后释放大对象，只长期保存紧凑的特征向量和必要统计。",
          "银河和时间机器未来只读取整理后的坐标或特征摘要，不在每一帧重复计算音频距离；鼠标高速移动时也不会强制生成昂贵详情。",
          "性能优化不得通过移除动画、降低交互完整度或改变现有视觉层级来换取，用户可见的丝滑体验是验收条件之一。"
        ]},
        {title:"Electron Lake Readiness — 为 Gen 5+ 铺路",items:[
          "未来桌面版将把 storage/indexeddb.js 替换为 storage/sqlite.js；core/database.js 对外接口保持一致，分析器和 UI 不需要了解底层数据库已经变化。",
          "Electron Lake 的目标是从单 HTML 交付转向 EXE、SQLite 与更稳定的后台分析能力，但迁移本身属于 Gen 5+，不计入本 Beta 的已完成功能。",
          "在 Harmonic Lake 阶段先验证数据结构、缓存规则与模块责任，可以显著降低未来桌面迁移时同时改动 UI、算法和存储的风险。"
        ]},
        {title:"Beta Scope — 已完成与尚未实现",items:[
          "本 Beta 已完成：Core / UI / Storage 模块契约、现有 Audio Runtime 兼容桥、懒加载 IndexedDB schema、特征记录格式，以及对应的实体 /src 目录骨架。",
          "本 Beta 尚未实现：真实 MFCC、Energy、BPM 计算，导入流程中的缓存命中，用户模型，新推荐算法，音乐银河，音乐时间机器，以及 Electron / SQLite。",
          "未实现项目会继续保留为路线图，不以占位接口冒充可用功能；后续每项能力都需要经过正确性、性能与 UI 无回归验证后再进入正式日志。",
          "Beta 的成功标准不是界面看起来更新了，而是未来加入 Neural 能力时不再需要破坏已经成熟的播放器体验。"
        ]}
      ]
    },
    {
      version:"GP Gen 4 Pre-Release Update", date:"2026-07-15", kind:"milestone",
      summary:"一份面向 Gen 4 的完整回顾：Glass Player 的前三代并不是互相取代的三套播放器，而是从“建立可靠核心”、到“融合听歌体验”、再到“形成完整设计语言”的连续积累。GP Core、GP Fusion 与 GP Motion 共同构成今天的 Harmonic Lake。",
      sections:[
        {title:"Why This Retrospective — 为什么在 Gen 4 前回顾",items:[
          "版本号记录改动，Generation 则记录产品能力发生质变的阶段；本篇将 1.x–3.x 的功能清单整理为清晰的产品演进逻辑。",
          "Gen 1 回答“本地播放器能否可靠工作”，Gen 2 回答“多个播放能力能否形成连续体验”，Gen 3 回答“所有界面与交互能否说同一种设计语言”。",
          "3.5.3 FINAL HOTFIX RELEASE 为 3.x 收尾：核心播放、沉浸体验和 Motion 设计语言至此形成稳定基线。",
          "进入 Gen 4 后，前三代引擎不会被替换；GP Neural 将建立在它们之上，为音乐理解、缓存和推荐提供第四层能力。"
        ]},
        {title:"Glass Player Gen 1 — Foundation Generation",items:[
          "Built the foundation of local music experience.",
          "Gen 1 从最基本但不可妥协的本地音乐路径开始：导入文件、识别歌曲、显示资料、搜索音乐库、控制播放，并让所有内容留在用户设备中。",
          "Playback 建立播放 / 暂停、进度、上一首 / 下一首、音量与播放状态；Music Library 让一批离散文件第一次成为可浏览的歌曲集合。",
          "Metadata 与封面读取把文件名提升为歌曲、歌手、专辑等可识别信息；Search 则让本地曲库不再依赖手动翻找。",
          "Basic Glass UI 首次确立半透明面板、柔和层次与封面驱动氛围，为后续完整 Glass 语言留下视觉原点。",
          "这一代的价值不是功能数量，而是建立可信的最短闭环：导入一首歌后，用户能够找到它、理解它并稳定播放它。"
        ]},
        {title:"GP Core 1.0 — Harmonic Lake 的根基",items:[
          "1.x 正式引入 GP Core 1.0，定义播放器的核心职责与浏览器本地运行方式；Harmonic Lake 由此成为 Glass Player 的基础架构名称。",
          "GP Core 负责歌曲对象、播放状态、音乐库、metadata 与界面之间的基本数据流，使核心播放不依赖某一个具体页面。",
          "Core 的版本只在底层职责、运行模型或关键数据流发生架构级变化时提升，不与普通 UI 修复或单个功能版本机械同步。",
          "Gen 1 的局限也由此显现：播放器已经可用，但音效、队列、统计和推荐仍像彼此分离的功能，尚未形成沉浸而连续的听歌过程。"
        ]},
        {title:"Glass Player Gen 2 — Experience Generation",items:[
          "Transformed playback into an immersive experience.",
          "Web Audio Engine 将播放从单纯的媒体控制扩展为可塑的音频链路；EQ、频谱与 Crossfade 开始真正参与听感和过渡。",
          "双 Deck 与 Crossfade 让歌曲切换可以提前准备并平滑衔接，降低停止、切歌和状态竞争带来的割裂感。",
          "Queue 与 Mini Player 把“现在播放什么、接下来播放什么、离开主界面后如何继续控制”连接成同一条操作路径。",
          "Listening Statistics 将播放时长、次数和历史转化为可回看的个人记录；Recommendations 开始尝试根据本地行为组织下一批歌曲。",
          "睡眠定时、每日推荐与播放模式等能力逐步补齐，让播放器从工具转向可以长时间停留的音乐环境。"
        ]},
        {title:"GP Fusion Engine 1.0 — 多段体验的融合",items:[
          "2.x 引入 GP Fusion Engine 1.0；Fusion 的重点不是把功能堆在一起，而是让音频引擎、队列、过渡、统计和推荐共享一致状态。",
          "一次播放行为可以同时更新当前歌曲、队列位置、听歌记录和推荐信号；一次切歌也需要同时处理双 Deck、Crossfade 与界面反馈。",
          "手动队列逐渐成为用户意图的最高优先级，播放模式则在队列结束后恢复，奠定后来 queue-first 行为的基础。",
          "Gen 2 解决了体验割裂，但功能快速增长也暴露出新的问题：不同页面的选择控件、动效、阴影、响应式布局和状态反馈缺少统一标准。"
        ]},
        {title:"Glass Player Gen 3 — Design Generation",items:[
          "Established the complete Glass design language.",
          "Glass UI System 将毛玻璃、光晕、圆角、阴影、前后景层次和 Accent Color 从零散效果整理为统一的视觉体系。",
          "Animations & Micro-interactions 为选择滑块、拖拽队列、开关、按钮、唱片与 Disk Reader 建立连续反馈，让状态变化不再突然闪现。",
          "Dynamic Themes 让 Color Blob、Blurred Cover 与封面取色参与整个界面的氛围，同时处理 Accent Color 的可读性与控制权冲突。",
          "Responsive Layouts 使播放器在 Edge 全屏、普通窗口与缩小窗口中保持完整排版，减少边界挤压、尺寸跳动和依赖浏览器 90% 缩放的问题。",
          "Localization & Product Polish 补齐中英文、字体、字体粗细、更新日志、导出功能、设置版本卡片与大量长期存在的细节问题。"
        ]},
        {title:"GP Motion Engine 1.0 — 交互成为系统",items:[
          "3.x 引入 GP Motion Engine 1.0，把动画从装饰提升为状态表达：滑块告诉用户选择从哪里移动到哪里，拖拽告诉用户歌曲将落入哪个位置。",
          "统一的 stretch → slide → settle 动势应用到侧边栏、分段选择与更新日志，阴影和毛玻璃随移动产生适度反馈，并在终点恢复稳定。",
          "队列拖拽使用明确手柄、圆角浮起卡片、腾位动画与落位回弹；唱片暂停保留角度，Disk Reader 根据真实播放状态接触或移开。",
          "播放按钮与真实 audio 事件同步，避免快速操作后界面显示播放但音频已经停止；Motion 因而同时承担美感与状态可信度。",
          "Gen 3 的最终成果不是动画更多，而是所有可交互界面具有一致的节奏、重量、层次和因果关系。"
        ]},
        {title:"Three Generations, One Product — 三代引擎关系",items:[
          "Gen 1 / GP Core 1.0 提供稳定的本地音乐核心；Gen 2 / GP Fusion Engine 1.0 连接音频与用户旅程；Gen 3 / GP Motion Engine 1.0 统一可见与可感知的交互。",
          "GP Core 决定播放器如何工作，GP Fusion 决定多个能力如何协同，GP Motion 决定协同过程如何被用户看见和理解。",
          "三者共同运行于 Harmonic Lake：Core 是地基，Fusion 是连接层，Motion 是体验层；任何新世代都必须保留已经验证的可靠性。",
          "代际升级不代表删除上一代。Gen 4 的 GP Neural 会消费 Core 提供的歌曲、Fusion 提供的行为与 Motion 保护的体验边界。"
        ]},
        {title:"Handoff to Gen 4 — 交棒给 GP Neural",items:[
          "前三代已经解决“播放什么”和“怎样播放得更好”；Gen 4 开始解决“这些歌曲在声音上为什么相似，以及用户此刻可能想听什么”。",
          "MFCC、Energy 与 BPM 将为歌曲建立可比较的本地特征，用户行为则补充个人偏好，两者结合后才形成推荐依据。",
          "分析结果需要缓存到 IndexedDB，避免每次导入都重新解码整套音乐库；性能、内存和主线程响应将成为 Gen 4 的核心工程指标。",
          "音乐银河、时间机器和更一致的日推歌单属于 GP Neural 的未来表达层，但必须在特征正确、缓存可靠和性能可控之后逐步开放。",
          "Pre-Release Update 在这里结束回顾；4.0.0 Beta 从同一条产品脉络继续向前，同时承诺不以破坏 Gen 3 的成熟 UI 来换取底层升级。"
        ]}
      ]
    },
    {
      version:"3.5.3", date:"2026-07-14", kind:"patch",
      summary:"FINAL HOTFIX RELEASE：完成 3.x 最终交互打磨，统一滑块动势，稳定播放状态，并加入与唱片联动的 Disk Reader。",
      sections:[
        {title:"Added",items:["唱片右上方加入拟物与扁平风格结合的 Disk Reader；播放时接触唱片，暂停时平滑移开。"]},
        {title:"Changed",items:["所有横向和纵向毛玻璃滑块在移动中微微放大，接近终点时开始回落并恢复原尺寸。","设置中的 On/Off 开关改为纯水平连续滑动，移除点击时生硬的整体位移。"]},
        {title:"Fixed",items:["唱片暂停后保留当前旋转角度，恢复播放时从原位置继续。","以真实音频事件和操作序号同步播放状态，修复快速操作后音频已停但按钮仍显示播放的问题。","暂停时同步清理双 Deck Crossfade 状态，避免残留播放任务干扰下一次操作。"]}
      ]
    },
    {
      version:"3.5.2", date:"2026-07-14", kind:"patch",
      summary:"HOTFIX：以实际动画循环重做封面取色背景运动，并恢复左侧栏与更新日志一致的拉伸滑动反馈。",
      sections:[{title:"Fixed",items:["封面取色不再仅依赖难以察觉的 CSS 动画，改由持续动画循环驱动三个独立色块。","修复导航点击后无动画重新测量覆盖滑动过渡的问题。","左侧栏滑块重新加入移动时拉伸、到位后回弹的毛玻璃动画。"]}]
    },
    {
      version:"3.5.1", date:"2026-07-14", kind:"patch",
      summary:"HOTFIX：恢复封面取色背景运动和左侧滑块，修复字体变化后的滑块测量，并消除自适应封面配色与手动主题色之间的冲突。",
      sections:[{title:"Fixed",items:["封面取色的三个色块改为可明显辨认但仍缓慢的独立无规则移动。","左侧栏选中滑块改为侧边栏自身的稳定毛玻璃层，不再依赖动态插入元素。","字体粗细或大小变化后重新测量全部滑块，避免文字宽度变化造成错位。","开启封面自适应主题色时将手动 Accent Color 灰化并禁用；关闭后恢复操作。"]}]
    },
    {
      version:"3.5.0", date:"2026-07-14", kind:"minor",
      summary:"AESTHETIC UPDATE：强化连续调节、首屏毛玻璃选中态与动态环境背景，并加入完整更新日志导出。",
      sections:[
        {title:"Added",items:["更新日志版本列表加入毛玻璃滑块。","可将从 1.0.0 至今的完整更新日志导出为 UTF-8 TXT 文件。","Color Blob 与 Blurred Cover 背景加入多轨、无规则、慢速环境运动。"]},
        {title:"Changed",items:["字体粗细改为真正连续且更明显的视觉变化。","Crossfade 过渡时间改为 0.1 秒级连续调节。","Blurred Cover 以超出视窗的连续色场移动，避免边缘割裂。"]},
        {title:"Fixed",items:["首次打开页面无需点击即可显示当前选中的毛玻璃滑块。","播放历史中的播放次数随中英文界面同步切换。"]}
      ]
    },
    {
      version:"3.4.3", date:"2026-07-14", kind:"patch",
      summary:"修复滑块初始缺失与侧边栏错位，统一轻量阴影，并让字体粗细连续可见。",
      sections:[{title:"Fixed",items:["侧边栏滑块建立明确的左上定位基准。","所有毛玻璃滑块使用统一的轻量主题色阴影。","字体粗细改为 1 级步进、可变字体轴和细微合成描边。","页面首次加载及字体完成加载后主动初始化全部滑块。"]}]
    },
    {
      version:"3.4.2", date:"2026-07-14", kind:"patch",
      summary:"Mini Tweak：补回语言切换滑动效果，统一 EQ 与侧边栏的主题色毛玻璃选中样式。",
      sections:[{title:"Fixed",items:["修复中英文切换时滑块被提前重定位而没有动画。","EQ 预设选中项恢复主题色高亮。","左侧导航改为滑动毛玻璃选中块。"]}]
    },
    {
      version:"3.4.1", date:"2026-07-14", kind:"patch",
      summary:"重点修复分段选择器毛玻璃错位，并补齐英文模式的全部界面与更新日志。",
      sections:[{title:"Fixed",items:["滑块改用组件内部坐标，Edge 缩放和窗口自适应时不再偏移。","英文模式覆盖静态文字、小字说明、按钮属性、运行时提示和更新日志。"]}]
    },
    {
      version:"3.4.0", date:"2026-07-14", kind:"minor",
      summary:"LANG. & UI UPDATE：加入中英文界面、播放列表优先播放规则与高质感滑动选择器。",
      sections:[
        {title:"Added",items:["设置页新增中文与 English 切换，并保存语言偏好。","分段选择器新增带 38px 毛玻璃的伸展滑动指示块。"]},
        {title:"Changed",items:["手动播放列表始终优先于顺序、随机和单曲循环；播放完后恢复用户原播放模式。","点击下一首时，已在列表中的歌曲移动到最前面。"]},
        {title:"Fixed",items:["修复手动播放列表 hover 与拖拽时闪烁抽搐。","修复设置页版本卡片阴影缺失及黑白硬轮廓。"]}
      ]
    },
    {
      version:"3.3.3", date:"2026-07-14", kind:"patch",
      summary:"针对实际播放队列重新修复重复加入和拖拽圆角，并精简字体选择。",
      sections:[
        {title:"Added", items:["重新加入 New York 衬线字体，并为未安装字体提供差异明显的本地备用字体。"]},
        {title:"Changed", items:[
          "字体列表仅保留 Mi Sans、Cascadia Code、Trebuchet MS、Quicksand 与 New York。",
          "拖拽改用独立悬浮副本，不再直接放大滚动容器中的原歌曲行。"
        ]},
        {title:"Fixed", items:[
          "同一歌曲已在手动播放列表中时，下一首和加入播放列表操作都会被拦截并提示。",
          "修复拖拽歌曲显示为直角白色长条的问题。",
          "修复字体选项看起来相同或选择后没有明显变化的问题。"
        ]}
      ]
    },
    {
      version:"3.3.2 RE", date:"2026-07-14", kind:"patch",
      summary:"修订重复导入检查、播放器卡片边框、完整默认队列和字体设置。",
      sections:[
        {title:"Added",items:["加入字体粗细调节，并保存用户选择。"]},
        {title:"Changed",items:["设置页软件信息卡片跟随浅色、深色模式与主题色。","默认歌单顺序取消数量上限，可滚动查看整个歌单。"]},
        {title:"Fixed",items:["加入导入阶段的歌曲身份与音频内容指纹检查。","播放器左右卡片改用稳定内描边，移除反复尺寸观测。"]}
      ]
    },
    {
      version:"3.3.1", date:"2026-07-14", kind:"patch",
      summary:"修复播放队列语义与歌单按钮误播放，并补充排序、反馈提示和带把手的平滑拖拽。",
      sections:[
        {title:"Added", items:[
          "歌单新增原始顺序、歌手名称 A–Z、歌曲名称 A–Z 三种查看方式。",
          "“下一首播放”和“从歌单移除”成功后显示毛玻璃弹出消息。",
          "设置页顶部新增版本卡片，点击 HOTFIX BUILD 可直接打开 3.3.1 更新日志。"
        ]},
        {title:"Changed", items:[
          "默认播放队列继续显示歌曲在原歌单中的位置；首次手动加入后切换为独立播放列表。",
          "队列拖拽入口移到歌曲长条最右侧的三横线把手，拖动时加入抬升、让位和落位动画。"
        ]},
        {title:"Fixed", items:[
          "修复点击加入播放列表时没有入队、反而将歌曲从头播放的问题。",
          "修复手动播放列表与默认歌单位置显示混合的问题。"
        ]}
      ]
    },
    {
      version:"3.3.0", date:"2026-07-14", kind:"minor",
      summary:"加入独立播放队列，让临时点播不再打乱歌单和原有播放模式。",
      sections:[
        {title:"Added", items:[
          "歌单中的每首歌曲新增“下一首播放”和“加入播放队列”操作。",
          "播放器右侧新增真实播放队列，可查看顺序、拖拽排序、点击立即播放、移除单曲或一键清空。",
          "歌曲自然结束、手动下一首和交叉淡入淡出都会优先读取播放队列。"
        ]},
        {title:"Changed", items:[
          "播放队列为空时，继续使用顺序、随机、单曲循环或每日推荐的原有规则。",
          "从歌单删除歌曲时同步清理队列中的对应项目，避免失效条目。"
        ]}
      ]
    },
    {
      version:"3.2.2", date:"2026-07-14", kind:"patch",
      summary:"统一各主界面与侧边栏的上下边框基线，并补齐更新日志版本标签的点击光晕。",
      sections:[
        {title:"Changed", items:[
          "主内容区上下外边距统一为 16px，与侧边栏玻璃边框精确对齐。",
          "提高窗口适配的内部设计高度，缩小普通 Edge 窗口时为播放器内容保留更稳定的纵向空间。"
        ]},
        {title:"Fixed", items:[
          "扩大唱片上方和睡眠定时按钮下方的安全留白，避免内容贴近播放器边框。",
          "为更新日志的全部版本选择标签及当前版本标签加入点击光晕。"
        ]}
      ]
    },
    {
      version:"3.2.1", date:"2026-07-14", kind:"patch",
      summary:"恢复扩散式点击光晕，并集中修复睡眠定时、EQ、字体选择和更新日志入口的视觉问题。",
      sections:[
        {title:"Changed", items:[
          "恢复第一版的外扩散 + 内发光点击反馈，取消边界白条。",
          "光晕改用 4 阶低帧动画与更小的模糊范围，保留观感并降低 Edge 合成负担。",
          "字体选择改为与睡眠定时器一致的自定义毛玻璃弹出菜单。"
        ]},
        {title:"Fixed", items:[
          "光晕动画结束后立即移除 glow-pulse 状态，修复点击过的按钮持续发光。",
          "增加睡眠定时按钮与播放卡片底边之间的安全距离。",
          "EQ 预设改为整齐的四列网格，并恢复每个 EQ 按钮的点击光晕。",
          "修复 Edge 原生字体选择框及下拉列表全白的问题。",
          "修复侧边栏更新日志按钮上方两个角为直角的问题。"
        ]}
      ]
    },
    {
      version:"3.2.0", date:"2026-07-14", kind:"minor",
      summary:"降低 Edge 的视觉特效负担，重做窗口自适应，并加入可按版本浏览的内置更新日志。",
      sections:[
        {title:"Added", items:[
          "侧边栏最底部新增“更新日志”，可以选择 Unreleased 或任意历史版本查看。",
          "新增统一 app shell 缩放器：窗口不足设计尺寸时整套桌面布局按比例缩小。"
        ]},
        {title:"Changed", items:[
          "点击光晕由多层模糊阴影改为短促的粗线框反馈，减少合成与重绘。",
          "降低环境光斑、封面虚化和玻璃面板的模糊半径；缩小窗口时暂停光斑漂移动画。",
          "全屏时自然填充可用空间，非全屏时保持完整双栏排版并自动适配窗口边界。"
        ]},
        {title:"Fixed", items:[
          "修复 Edge 非 F11 状态下界面被窗口边界裁切、需要手动缩放至 90% 的问题。",
          "修复左右栏在临界宽度换行造成的布局跳动。",
          "固定歌曲标题和艺人信息行高，长文本使用省略号，切歌不再改变播放卡片尺寸。",
          "修复首次打开、尚无本地偏好设置时 7 段 EQ 滑块没有生成的问题。"
        ]}
      ]
    },
    {
      version:"3.1.1", date:"2026-07-14", kind:"patch",
      summary:"恢复 16:9 固定布局，收紧 EQ 界面并补充更多实用预设。",
      sections:[
        {title:"Changed", items:["撤回额外安全滚动层与窗口断点实验，恢复锁死外层滚动。","通用与设备 EQ 合并为紧凑 chip 区，设备说明移动到悬停提示。"]},
        {title:"Added", items:["新增古典、电子、播客预设。"]},
        {title:"Fixed", items:["移除额外滚动容器引发的 backdrop-filter 色差接缝。"]}
      ]
    },
    {
      version:"3.1.0", date:"2026-07-13", kind:"minor",
      summary:"加入三款设备专属 EQ，并尝试处理中等窗口宽度的裁切。",
      sections:[
        {title:"Added", items:["新增 Bose QC35、Bose QC Earbuds 2024、Poly Sync 40 补偿曲线。","设备预设可继续手动微调并转为自定义状态。"]},
        {title:"Notes", items:["设备曲线基于常见声音特征，并非厂商官方测量数据。","本版窗口兜底改动在 3.1.1 撤回。"]}
      ]
    },
    {
      version:"3.0.1", date:"2026-07-10", kind:"patch",
      summary:"清理设置界面与原生滚动条的视觉干扰。",
      sections:[
        {title:"Changed", items:["隐藏各界面和字体选择区域突兀的白色滚动条，同时保留滚动能力。"]},
        {title:"Removed", items:["移除“清除听歌记录”和“恢复默认设置”按钮及其事件处理。"]}
      ]
    },
    {
      version:"3.0.0", date:"2026-07-10", kind:"major",
      summary:"重做进度交互、音效系统、设置页和全局视图尺寸管理。",
      sections:[
        {title:"Added", items:["新增真实 7 段 Web Audio EQ、基础预设、响度表和文件信息卡。","字体扩展到近 20 种并加入实时预览。","新增 ResizeObserver 驱动的活动视图尺寸检测。"]},
        {title:"Changed", items:["波形进度条改为 Apple 风格实心细条；可视化页替换为音效页。","每日推荐调整为 10 首，主题色改为更沉稳的方案。","封面取色加入 HSL 可读性约束，各主视图改为内部滚动。"]},
        {title:"Fixed", items:["修复 Edge 非全屏窗口变化时视图显示不完整。","修复系统主题切换后封面配色不刷新。"]}
      ]
    },
    {
      version:"2.2.0", date:"2026-07-09", kind:"minor",
      summary:"加入一套偏 iOS 的播放交互与快捷操作。",
      sections:[
        {title:"Added", items:["侧边栏 mini-player、全屏 Now Playing sheet 与 FLIP 封面过渡。","长按歌曲菜单、收藏、下一首播放插播与弹簧反馈。"]},
        {title:"Notes", items:["桌面鼠标模拟 iOS 手势的体验有限，后续重点转回桌面可用性。"]}
      ]
    },
    {
      version:"2.1.0", date:"2026-07-09", kind:"minor",
      summary:"针对动画、模糊与后台运行进行集中性能优化。",
      sections:[
        {title:"Performance", items:["修复离开播放页后可视化仍在后台运行的循环泄漏。","降低环境光斑、封面背景与玻璃面板的模糊半径。","窗口最小化或切到后台时暂停背景动画与可视化。"]}
      ]
    },
    {version:"2.0.6", date:"2026-07-09", kind:"patch", summary:"缩短每日推荐，降低列表高度与渲染压力。", sections:[{title:"Changed",items:["每日推荐由约 20 首缩短为 12 首。"]}]},
    {version:"2.0.5", date:"2026-07-09", kind:"patch", summary:"使用实测像素固定播放区域高度。", sections:[{title:"Fixed",items:["加载、resize 和重新进入播放页时由 JavaScript 重新测量可用高度。","进一步隔离左侧播放卡片与右侧推荐列表。"]}]},
    {version:"2.0.4", date:"2026-07-09", kind:"patch", summary:"移除导致浏览器高度计算失真的非标准缩放。", sections:[{title:"Fixed",items:["移除 zoom: 0.85，让固定高度和内部滚动在正常坐标系生效。"]}]},
    {version:"2.0.3", date:"2026-07-09", kind:"patch", summary:"修复 flex 子元素拒绝收缩的问题。", sections:[{title:"Fixed",items:["为播放卡片、右侧面板和面板内容补充 min-height: 0。"]}]},
    {version:"2.0.2", date:"2026-07-09", kind:"patch", summary:"修复随机播放总是命中最后一首的边界错误。", sections:[{title:"Fixed",items:["权重无效或出现 NaN 时改用均匀随机兜底，不再固定返回列表末尾。","为权重计算加入无效数值保护。"]}]},
    {version:"2.0.1", date:"2026-07-09", kind:"patch", summary:"限制推荐列表对整个播放页高度的影响。", sections:[{title:"Fixed",items:["播放行改为受控高度，推荐内容过长时仅在右侧面板内部滚动。"]}]},
    {
      version:"2.0.0", date:"2026-07-08", kind:"major",
      summary:"播放核心升级为双通道 Web Audio 架构，并加入本地推荐系统。",
      sections:[
        {title:"Added", items:["实时频谱、睡眠定时、交叉淡入淡出、自适应封面配色与波形拖拽。","本地每日推荐和基于跳过/听完、语言、genre 的加权随机。"]},
        {title:"Changed", items:["播放核心由单一 audio 元素升级为双通道 Web Audio 引擎。"]},
        {title:"Removed", items:["移除歌词界面、LRC 导入、解析、高亮与滚动逻辑。"]}
      ]
    },
    {
      version:"1.2.0", date:"2026-07-08", kind:"minor",
      summary:"重做听歌排行并完善播放器品牌图标。",
      sections:[
        {title:"Added", items:["前三名领奖台与封面，第 4-50 名横向排行。","按歌曲和日期记录实际听歌秒数，新增动态 favicon。"]},
        {title:"Changed", items:["排行榜改为按所选时间范围内的听歌时长排序。"]},
        {title:"Fixed", items:["加固设置标题可见性，并为单曲循环增加数字 1 角标。"]}
      ]
    },
    {version:"1.1.1", date:"2026-07-08", kind:"patch", summary:"完善本地音频元数据与早期交互细节。", sections:[{title:"Added",items:["自动读取 MP3/FLAC 标题、艺人、genre 与内嵌封面。"]},{title:"Changed",items:["缩小播放卡片，移除外部艺人/歌词搜索按钮。"]},{title:"Fixed",items:["修复光晕反馈未明显生效。"]}]},
    {
      version:"1.1.0", date:"2026-07-07", kind:"minor",
      summary:"从单页播放器扩展为带侧边栏的完整桌面音乐应用。",
      sections:[
        {title:"Added", items:["Windows 横屏布局和播放、歌单、听歌记录、设置四个独立视图。","封面静态/旋转模式、ripple 反馈和持久化听歌记录。"]},
        {title:"Changed", items:["顺序、随机、单曲循环与列表循环合并为一个多状态按钮。","音量控制改为长方形滑块。"]}
      ]
    },
    {
      version:"1.0.0", date:"2026-07-07", kind:"major",
      summary:"Glass Player 的首个可用版本。",
      sections:[
        {title:"Added", items:["播放/暂停、上一首/下一首、进度拖拽、音量、静音、随机和循环。","文件、文件夹和拖放导入，按歌名/艺人搜索。","深色/浅色/自动主题、主题色、字体和字体大小设置。","iOS 风格玻璃卡片、动态背景光斑和旋转唱片。"]},
        {title:"Known limitations", items:["刷新后必须重新导入音频文件。","不显示歌词。"]}
      ]
    }
  ];

  const RELEASE_EN={
    "Unreleased":"GP Gen 6–8 roadmap: Music Time Machine, Music Galaxy and MFCC + BPM–aware Shuffle/Daily Mix arrive before Electron Lake; the Electron, SQLite and EXE migration moves to Gen 9+.",
    "6.3.0":"HARMONIC UPDATE introduces GP Core 3.0, physically separating the single-file player into index.html, app.css and app.js without changing playback behavior, data contracts, cascade order or script timing.",
    "6.2.2":"HOTFIX BUILD introduces GP Spatial Engine 1.1: fixed presets, true dry bypass and a 400 ms equal-power A/B bus transition remove dynamic width, image drift, tonal jumps and gain breathing.",
    "6.2.1":"HOTFIX BUILD connects the Spatial Audio information popover to the same adaptive glass material used by Snooze, Library Sort and Font selection.",
    "6.2.0":"AUDIO UPDATE introduces GP Spatial Engine 1.0 with seven reusable, phase-protected sound fields, a reorganized Sound interface and a properly softened yet sharper-foreground traditional PiP.",
    "6.1.0":"SNOW LEOPARD 2.0 removes superseded and unreachable legacy runtime code while preserving every visual, feature, local listening record and learned user-model value.",
    "6.0.4":"HOTFIX BUILD fixes PiP resize feedback, separates cached static rendering from 60fps foreground motion and adds a complete long-title marquee.",
    "6.0.3":"HOTFIX BUILD fixes paused PiP frame synchronization, adds a compact clarity-first layout and scales rendering load from the real floating-window size.",
    "6.0.2":"HOTFIX BUILD adds live PiP settings synchronization, clearly separated background modes and adaptive output up to 3840 × 2160.",
    "6.0.1":"HOTFIX BUILD replaces address-bearing Document PiP with borderless traditional video PiP and rebuilds the floating visual as a sharp 1280 × 720 canvas.",
    "6.0.0":"ACCESSIBILITY UPDATE introduces a native always-on-top Document PiP player with responsive artwork, synchronized controls, adaptive Glass styling and a size-aware Up Next queue.",
    "5.9.0":"HOTFIX BUILD removes repeated full-library history matching, keeps every preference view reliably refreshed and unifies five listening periods.",
    "5.8.6":"HOTFIX BUILD rebalances Player spacing and artwork size, separates Playback Mode from the centered transport axis and makes the active Accent range thumb genuinely see-through.",
    "5.8.5":"HOTFIX BUILD corrects Player vertical geometry, transport-row alignment and the default-versus-dragged range-thumb state.",
    "5.8.4":"HOTFIX BUILD introduces a pixel-exact four-band meter, persistent translucent range glass and a larger responsive cover above a bottom-anchored interaction stack.",
    "5.8.3":"HOTFIX BUILD removes overlapping Player-sector shadows, restores genuinely translucent active range thumbs and replaces title scrolling with a deterministic measured motion cycle.",
    "5.8.2":"HOTFIX BUILD repairs responsive player geometry, Queue stability, selector alignment, title marquee continuity, glass-material separation and zoom-level text raster quality.",
    "5.8.1":"HOTFIX BUILD recalibrates transition timing, EQ selection, playback motion, marquee behavior, popover glass and turntable/needle synchronization.",
    "5.8.0":"FINAL PANTHER REFORM introduces GP Motion Engine 3.1, completing Queue reliability, overlapping view transitions, physical turntable slowdown, marquee titles and drag-capable settings controls.",
    "5.7.0":"FOUNDATION UPDATE introduces GP Core 2.2 and GP Motion Engine 3.0: a declarative UI registry lets future views compose SSE, gliders, popovers, press feedback and stable motion through shared class contracts.",
    "5.6.3":"HOTFIX BUILD removes the final geometric page-settle jump and rebuilds Daily Mix as an automatically generated Spectrum ID, Genre, MFCC, BPM and Energy feature cluster.",
    "5.6.2":"HOTFIX BUILD makes every Accent theme-safe, schedules Auto theme for 05:00–18:00 Light and 18:00–05:00 Dark, stabilizes page entry and adds live four-band progress activity plus list micro-interactions.",
    "5.6.1":"HOTFIX BUILD repairs adaptive-accent contrast after theme round trips and stabilizes the turntable rotation and acrylic composition path without changing its visual design.",
    "5.6.0":"PANTHER UPDATE introduces GP Motion Engine 2.4 and GP Fusion Engine 1.1, unifying adaptive Glass contrast, reversible Shuffle history, stable Queue drag-and-drop and concurrent notifications.",
    "5.5.9":"HOTFIX BUILD improves light-mode surface contrast and adaptive accent readability, refines Snooze and Skip motion, introduces held button feedback and repairs Queue state cleanup.",
    "5.5.8":"HOTFIX BUILD adds semantic Snooze and Skip micro-interactions and moves Snooze glass into a reusable Motion Engine popover material shared by Library Sort.",
    "5.5.7":"HOTFIX BUILD introduces GP Motion Engine 2.3, a reusable anti-twitch sector lifecycle for Changelog, Listening History and the Sleep Timer.",
    "5.5.6":"STABALIZATION RELEASE introduces GP Motion Engine 2.2, a bottom-level primary-view lifecycle that fades complete panels and sectors without disturbing SSE, glass or internal controls.",
    "5.5.5":"HOTFIX BUILD removes Edge's native black focus ring, releases the Play haze from rectangular SVG clipping and gently strengthens Sleep Timer glass blur.",
    "5.5.4":"HOTFIX BUILD removes false trailing slashes from ID3 metadata, makes Rescan repair cached display information and recalibrates Play, Library, Listening History and hover timing.",
    "5.5.3":"HOTFIX BUILD standardizes sidebar motion at 500 ms, rebuilds the Play haze pulse with a symmetric return path, stabilizes SVG strokes and improves Listening History, the Settings build card and right-panel transitions.",
    "5.5.2":"HOTFIX BUILD rebuilds the GP Motion Engine 2.1 trigger path, restores the Play pulse at three times its source area, removes the Listening Data y-axis end flash and applies final per-icon timing.",
    "5.5.1":"HOTFIX BUILD restores the classic three-bar product icon, standardizes all five sidebar micro-interactions at 800 ms, corrects the Play pulse to exactly twice the triangle area and synchronizes graph tracing with axis growth.",
    "5.5.0":"UI UPDATE introduces GP Motion Engine 2.1, a new accent-aware Glass Player note identity, five semantic sidebar icon micro-interactions and additional Queue clearance for Now Playing.",
    "5.4.1":"HOTFIX BUILD keeps Now Playing one full visible row below Queue's top SSE and revises the roadmap around Gen 6 Time Machine, Gen 7 Music Galaxy, Gen 8 galaxy-aware recommendations and Gen 9+ Electron Lake.",
    "5.4.0":"HARMONIC REFORM introduces GP Core 2.1 and GP Motion Engine 2.0. Scroll surfaces are rebuilt as stationary panel shells plus transparent moving viewports, allowing complete sectors to dissolve into the real panel background without blur overlays.",
    "5.3.9":"HOTFIX BUILD rebuilds SSE around Apple's iOS 26 Scroll Edge Effect principles, combining content-opacity dissolution with a narrow live variable blur instead of colored overlays or glow.",
    "5.3.8":"HOTFIX BUILD applies SSE uniformly at real scroll-viewport boundaries, restores correct top/bottom activation and exact geometry, samples the surface immediately outside each boundary and repairs continuous function-key control.",
    "5.3.7":"HOTFIX BUILD removes the artificial SSE color veil, samples and desaturates the live boundary backdrop, keeps both soft edges active at scroll endpoints and makes F9/F10/F11 reusable.",
    "5.3.6":"HOTFIX BUILD compresses and strengthens SSE in Queue, Sound and Listening Data, centers the Disk Reader pivot, improves scaled text rendering, realigns the Changelog selector and adds F9/F10/F11 playback controls.",
    "5.3.5":"HOTFIX BUILD fixes Acrylic Edge Frame position, size and radius mismatches under responsive scaling and replaces the abrupt blur boundary with a longer low-contrast acrylic transition.",
    "5.3.4":"HOTFIX BUILD fixes the sidebar selector restarting from the top and rebuilds Soft Scroll Edge as an Acrylic Edge Frame aligned to each real scrolling viewport.",
    "5.3.3":"HOTFIX BUILD moves selector motion onto compositor-only transforms, makes import progress proportional across identity, data and commit stages, and anchors Soft Scroll Edge directly to each sector boundary.",
    "5.3.2":"HOTFIX BUILD introduces GP Motion Engine 1.3 with fully static ambient backgrounds, a lower-cost 4K composition path, blocking staged import progress and no-op handling for already selected segmented controls.",
    "5.3.1":"HOTFIX BUILD removes Changelog glider overshoot, updates the Settings identity to Glass Player Gen 5 / Ver. 3.1, centers the Repeat One badge and adds a wall-proximity Monitor Speakers EQ.",
    "5.3.0":"NEURAL INTERLINK UPDATE introduces GP Neural Engine 2.0 — Resonance Boost: persistent behavior capture, decayed long-term and session preference models, confidence-gated recommendations, diversity and freshness scoring, plus a true uniform-random fallback before the model is mature.",
    "5.2.0":"MOTION UPDATE introduces GP Motion Engine 1.2, balances horizontal and vertical glass-glider motion, softens navigation glow, restores Spectrum-linked renamed-history synchronization and keeps one before/after metadata identity snapshot per rescan.",
    "5.1.2":"HOTFIX BUILD fully restores the 5.1.0 listening-time, period-statistics and history behavior, withdraws every 5.1.1 history experiment, and retains only the approved glass record spindle.",
    "5.1.1":"SPECTRUM ID PATCH (withdrawn) attempted listening-history and renamed-track recovery changes that were fully rolled back in 5.1.2 after a period-total regression.",
    "5.1.0":"HOTFIX BUILD rebuilds Soft Scroll Edge as an adaptive, full-width background transition, repairs identity-safe history migration, and refines Recent Favorites, ten-day charts and evidence-based listening insights.",
    "5.0.0":"NEURAL UPDATE introduces GP Neural Engine 1.0 — Resonance Boost, local listening insights, identity-safe history, intelligent queue positioning and iOS 26-inspired soft scroll edges.",
    "4.4.2":"HOTFIX BUILD adds a controlled full-library metadata rescan that refreshes stale file data under the same Spectrum ID while preserving every acoustic feature and listening-history record.",
    "4.4.1":"SPECTRUM ID UPDATE formalizes GP Spectrum ID 1.0 with conservative evidence thresholds, stable personalization links and a permanently available, independently persisted Custom EQ curve.",
    "4.4.0":"RECOG UPDATE introduces GP Recognition Engine 1.0, a metadata-independent audio-essence identity with three permanent stream anchors, FLAC PCM MD5 verification and lossless migration of every existing cached feature.",
    "4.3.1":"HOTFIX BUILD removes the collapsing default-Pop classifier, adds multi-feature multi-genre scoring and replaces misleading Dark · Soft summaries with structural timbre and motion labels.",
    "4.3.0":"SPECTRUM UPDATE advances GP Spectrum Engine to 2.0 with persistent local MFCC timbre analysis, compact sound profiles, mood inference and automatic Genre completion.",
    "4.2.1":"HOTFIX BUILD unifies every visible and analyzed song property into a read-once IndexedDB snapshot, removes the legacy duplicate decoder and restores strong cover-accent readability.",
    "4.2.0":"SPECTRUM UPDATE introduces GP Spectrum Engine 1.0 with automatic Energy and BPM detection, persistent feature caching and a stronger minimum accent-to-background contrast.",
    "4.1.2":"HOTFIX BUILD replaces forced saturation with a dynamic OKLab harmony algorithm derived from the cover palette and the actual rendered background color.",
    "4.1.1":"HOTFIX BUILD formalizes the Snow Leopard architecture as GP Core 2.0 and updates the interaction compatibility layer to GP Motion Engine 1.1.",
    "4.1.0":"SNOW LEOPARD UPDATE replaces repeated full-library initialization with an append-only IndexedDB track cache, bounded import workers, one render commit per batch, persistent cover thumbnails and on-demand audio analysis.",
    "4.0.0 Beta":"GP Neural Beta establishes zero-visual-change Core, Analyzer, UI and Storage boundaries plus a lazy IndexedDB contract for future metadata, MFCC, Energy, BPM, behavior, user-model and recommendation data.",
    "GP Gen 4 Pre-Release Update":"Formalized the product generations: Gen 1 Foundation with GP Core 1.0, Gen 2 Experience with GP Fusion Engine 1.0, and Gen 3 Design with GP Motion Engine 1.0.",
    "3.5.3":"FINAL HOTFIX RELEASE polished iOS-inspired glider motion, preserved the record angle on pause, synchronized playback state against real audio events, added an animated Disk Reader and rebuilt settings toggles as smooth horizontal controls.",
    "3.5.2":"HOTFIX rebuilt Cover Color motion with a live animation loop and restored the sidebar indicator's stretch, slide and settle feedback.",
    "3.5.1":"HOTFIX restored visible Cover Color motion and the sidebar glass indicator, realigned indicators after typography changes, and disabled manual accent selection while cover matching is active.",
    "3.5.0":"AESTHETIC UPDATE added continuous typography and crossfade controls, reliable first-frame glass indicators, animated ambient backgrounds, a glass changelog selector and complete TXT export.",
    "3.4.3":"Fixed initial and sidebar indicator positioning, unified lighter glass shadows and made font-weight changes continuously visible.",
    "3.4.2":"Restored the language-switch animation, highlighted the selected EQ preset and added a sliding glass indicator to sidebar navigation.",
    "3.4.1":"Fixed misaligned glass selection indicators and completed English coverage across UI labels, helper text, runtime messages and changelog content.",
    "3.4.0":"Added Chinese and English interface modes, queue-first playback, mode restoration and animated glass selection indicators.",
    "3.3.3":"Prevented duplicate manual-queue entries, rebuilt drag visuals as a rounded floating card and simplified the font list.",
    "3.3.2 RE":"Revised duplicate import checks, stable player borders, full queue rendering and typography controls.",
    "3.3.1":"Added library sorting, queue feedback, manual-queue semantics and handle-based reordering.",
    "3.3.0":"Introduced the independent playback queue with reordering, immediate playback and queue-aware navigation.",
    "3.2.2":"Aligned main-view and sidebar borders and restored glow feedback on changelog version tags.",
    "3.2.1":"Restored the original glow system and fixed spacing, EQ layout, font picker styling and rounded corners.",
    "3.2.0":"Improved responsive window fitting and added the built-in versioned changelog sidebar.",
    "3.1.1":"Polished responsive layout, borders and control spacing for normal Edge windows.",
    "3.1.0":"Expanded audio controls, preferences and visual presentation.",
    "3.0.1":"Fixed layout and interaction regressions introduced by the 3.0 redesign.",
    "3.0.0":"Upgraded progress interaction, real EQ, settings and global view sizing.",
    "2.2.0":"Added iOS-inspired playback interactions, mini player and full-screen now-playing presentation.",
    "2.1.0":"Improved local recommendations, listening behavior weights and playback transitions.",
    "2.0.6":"Reduced Daily Mix length to lower list height and rendering cost.",
    "2.0.5":"Stabilized player height using measured available pixels.",
    "2.0.4":"Removed non-standard page zoom that distorted browser height calculations.",
    "2.0.3":"Fixed flex children refusing to shrink by applying correct minimum heights.",
    "2.0.2":"Fixed weighted shuffle repeatedly selecting the final track.",
    "2.0.1":"Contained long recommendation lists inside the right panel.",
    "2.0.0":"Moved playback to a dual-deck Web Audio engine and added local recommendations, spectrum, sleep timer and crossfade.",
    "1.2.0":"Rebuilt listening rankings with a podium, cover art, date ranges and accurate listening-time totals.",
    "1.1.1":"Improved local audio metadata, embedded artwork and early interaction details.",
    "1.1.0":"Expanded the single-page player into a desktop app with sidebar views and persistent listening history.",
    "1.0.0":"Initial usable release with playback, imports, search, themes, typography and glass visuals."
  };

  const RELEASE_EN_DETAIL={
    "Unreleased":{
      summary:"GP Gen 6–8 remain on Harmonic Lake while introducing Music Time Machine, Music Galaxy and galaxy-aware recommendation. Electron Lake, SQLite and EXE delivery are postponed to Gen 9+.",
      sections:[
        {title:"Generation Roadmap & Navigation",items:["Gen 6–8 continue on the Harmonic Lake HTML architecture. Music Time Machine and Music Galaxy will be added to the left sidebar, in that order, immediately above Settings.","These entries remain roadmap items only; 5.4.1 does not create placeholder pages or unfinished controls."]},
        {title:"Gen 6 — Music Time Machine",items:["Imported files provide metadata from which Year, Artist and Album are extracted to build a horizontally draggable music timeline.","Years such as 2000, 2010 and 2020 form the primary axis; songs and artists appear near their release year and the complete library can be explored by dragging left or right.","The base record uses { title, artist, year }, for example Ten Years / Eason Chan / 2003, with Album available for display and grouping."]},
        {title:"Gen 7 — Music Galaxy",items:["Each song becomes a softly glowing, slightly hazy star. Tracks with similar MFCC timbre stay close in 2D space, while BPM and Genre help form musical galaxies and style clusters.","Feature distances are reduced to two-dimensional coordinates and rendered through Canvas/WebGL. Each cluster receives a restrained glowing edge label showing its galaxy name or style.","Hover or click reveals concise track information. Fast pointer movement temporarily suppresses hover resolution to avoid expensive work while crossing many stars.","The visual target is a convincing layered galaxy rather than a conventional scatter plot."]},
        {title:"Gen 8 — Galaxy-Aware Recommendation",items:["Cached MFCC + BPM distance from Music Galaxy substantially improves Shuffle and Daily Mix so each generated list remains coherent in style, timbre and tempo.","Freshness, diversity and randomness remain independent constraints, preventing one artist or one small cluster from dominating every result.","MFCC, BPM, 2D coordinates and cluster results remain cached in IndexedDB and are not recomputed when the audio file has not changed."]},
        {title:"Gen 9+ — Electron Lake",items:["Electron Lake, SQLite and migration from single-file HTML to desktop EXE move from the former Gen 5+ roadmap to Gen 9 and later.","The Core / UI / Storage boundary remains: storage/sqlite.js can replace storage/indexeddb.js without rewriting the player UI, Neural model or upper product logic."]}
      ]
    },
    "6.3.0":{
      summary:"HARMONIC UPDATE introduces GP Core 3.0: a zero-logic-change physical separation of the original single-file player into index.html, app.css and app.js.",
      sections:[
        {title:"GP Core 3.0 — Physical Separation",items:["The complete main style content moves to app.css in its original order. Every selector, override and cascade boundary remains unchanged.","The complete main script content moves to app.js in its original order. The outer IIFE, strict mode, body-end position and synchronous execution timing are preserved.","index.html links the files with a normal stylesheet link and a non-module, non-defer, non-async script. No modularization, refactor, renaming or formatting is included."]},
        {title:"Harmonic Baseline",items:["The complete Glass Player 6.2.2 single-file build is preserved as the immutable original/Glass Player 6.2.2.html baseline for exact reconstruction and later regression checks.","Dual Deck, Crossfade, EQ, GP Spatial Engine, PiP, Queue, Shuffle timeline, Spectrum ID, MFCC, BPM, Energy, listening history, recommendation, Motion Engine, SSE, themes and localization retain their existing implementations.","localStorage keys, IndexedDB name/version, object stores, indexes, schema, metadata, behaviorEvents, userModel, recommendations and trackCache are not migrated, renamed or cleaned."]},
        {title:"Zero-Logic Contract",items:["This release does not include performance optimization, legacy cleanup, duplicate CSS consolidation or architecture modularization. Apart from 6.3.0 release metadata and this changelog entry, runtime logic is unchanged.","The split is checked against source hashes, CSS/JavaScript ordering, IIFE boundaries, script syntax, external tag placement and relative resource paths."]}
      ]
    },
    "6.2.2":{
      summary:"HOTFIX BUILD introduces GP Spatial Engine 1.1, replacing all playback-driven tuning with fixed presets and a predictable 400 ms A/B transition.",
      sections:[
        {title:"GP Spatial Engine 1.1 — Static Presets",items:["Realtime correlation polling, 100 ms retuning, dynamic Width, adaptive Reflection/Reverb/Chorus/HRTF protection, Haas and automatic Makeup Gain are removed. Genre, BPM, MFCC, Energy, playback state, track changes, Seek and Crossfade cannot alter Spatial parameters.","Desktop Speakers, Studio Monitors, Wide Stage, Front Binaural, Live Hall, Cinema and Dreamscape use release-fixed values. The disabled switch is the eighth state: No Spatial Audio.","Low Side, Mid/High Width, Crossfeed, HRTF, four reflections, Side Reverb, Chorus, Pre Gain and Output Trim remain constant for the full lifetime of a selected mode."]},
        {title:"400 ms Equal-Power A/B Bus",items:["Two lightweight buses are prebuilt. Only the active bus receives audio during normal playback. A user mode change configures the idle bus, fades it from 0 to 1 and fades the old bus from 1 to 0 with equal-power curves.","After 400 ms the old input is physically disconnected and any old Dreamscape LFO is stopped. Rapid repeated selections queue only the latest requested mode instead of rewriting an audible bus midway.","Pause, resume, Seek, track changes and dual-deck Crossfade never rebuild or re-fade the Spatial bus."]},
        {title:"True Bypass & Stable Output",items:["No Spatial Audio uses the original post-EQ Dry Master route. Both Spatial Bus inputs are disconnected, and Width, HRTF, reflections, Convolver and Chorus receive no audio; the Chorus LFO is stopped.","Every bus uses a fixed 0.72 Pre Gain and a fixed per-mode Output Trim. There is no peak-following gain, loudness compensation or dynamic makeup.","The always-on Master compressor is removed. Each Spatial Bus retains only a -1 dB, 12:1, 0-knee, 3 ms attack and 60 ms release peak safety stage; the Dry route bypasses it completely."]},
        {title:"Deterministic Space",items:["Haas is removed from every mode. Desktop and Studio favor restrained Crossfeed with HRTF off; Front favors HRTF; Wide relies mainly on static M/S Width; Hall and Cinema use limited reflections and Side Reverb; only Dreamscape runs a 0.18 Hz, 1 ms-depth Chorus.","The four reflections remain fixed at 8/13/21/31 ms with pans -0.55/+0.45/-0.35/+0.65 and immutable internal gains.","Deterministic 0.55, 0.60 and 0.75 second IRs are generated once at engine initialization from fixed seeds and permanently shared by both buses. They are never regenerated for a track, theme, mode switch or playback event."]},
        {title:"UI & Preference Hotfix",items:["The Spatial switch remembers the last selected mode and restores it when enabled again. The existing seven-button layout, switch, storage keys and localized labels remain unchanged.","The inverted-exclamation popover is promoted to the page layer, escaping the Sound sector's nested compositing context so its shared Snooze glass samples the final page background correctly.","EQ, Crossfade, Spectrum, MFCC, BPM, Energy, Queue, recommendations, behavior modeling and listening history are untouched and receive no migration or reanalysis."]}
      ]
    },
    "6.2.1":{
      summary:"HOTFIX BUILD repairs the Spatial Audio information popover by moving it onto the shared GP Motion Engine glass contract.",
      sections:[
        {title:"Spatial Popover Glass",items:["The inverted-exclamation information panel now directly reuses the gp-popover foundation shared by Snooze, Library Sort and Font selection instead of maintaining an independent blur surface.","Its adaptive translucent surface, contextual 8 px blur, restrained saturation, border and shadow now follow the current theme and background automatically.","All seven descriptions, the 100 ms hover response and immediate click behavior remain unchanged. The Spatial audio graph, mode parameters and local user data are untouched."]}
      ]
    },
    "6.2.0":{
      summary:"AUDIO UPDATE introduces GP Spatial Engine 1.0, widening and moving stereo sound forward without a second playback engine, head tracking or Dolby Atmos claims.",
      sections:[
        {title:"GP Spatial Engine 1.0",items:["The shared chain is now Crossfade Output → Existing EQ → Spatial Engine → Limiter → Master Gain. The original AudioContext and two Decks remain the only playback runtime.","Panner, Delay, Filter, Convolver and Gain nodes are created once. Seven modes use 120 ms AudioParam ramps instead of reconnecting the graph.","Turning Spatial off bypasses both its wet graph and protection limiter for a genuine post-EQ stereo path."]},
        {title:"Seven Spatial Modes",items:["Desktop Speakers, Studio Monitors, Wide Stage, Front Binaural, Live Hall, Cinema and Dreamscape target seven clear listening uses.","A 120 Hz Mid/Side bass guard, multiband width, Crossfeed, parallel HRTF, four early reflections, Side-only reverb and restrained Chorus/Haas are combined per mode.","The switch defaults to Desktop Speakers. While off, the selector remains available without its glider; selecting any mode fades the glider in at that exact position and enables Spatial."]},
        {title:"Phase & Output Protection",items:["Stereo correlation is sampled at most every 100 ms only during playback. High Side and wet depth retreat smoothly as correlation weakens; negative correlation also forces Low Side to zero.","Analysis stops while paused or disabled and falls to no more than twice per second while hidden. Reflection count and the single 0.9-second stereo IR stay fixed.","Internal -3 dB or -4.5 dB headroom plus a -2 dB, 20:1 limiter protects peaks without using loudness as an effect."]},
        {title:"Sound UI & Motion",items:["EQ is reorganized into separate Sound and Device groups. Device compensation for QC35, QC Earbuds, Poly Sync 40 and wall-adjacent monitor speakers is no longer mixed into the general tone row.","Spatial Audio sits between EQ and Loudness. Its inverted-exclamation control animates immediately and reveals seven plain-language descriptions after a 100 ms hover or a click.","The shared segmented-control contract adds slightly more inter-button space and safe text padding while keeping each button naturally sized.","The selector now uses one continuous position-and-width interpolation without a midpoint stretch or second settling step. Rapid changes continue from the live visual position, while turning Spatial off immediately clears its glider, emphasized label and press residue.","Sequential, Shuffle and Repeat One now crossfade in place on a fixed 22 px icon canvas, removing vertical path-swap jitter. View and sector fade lifecycles are exposed through the shared GP.motion contract."]},
        {title:"Traditional PiP Clarity",items:["Blurred Cover now follows the main background's approximately 58 px softness with overscanned sampling, removing readable cover detail and exposed blur edges.","Artwork bounds and foreground geometry snap to device pixels for clearer compact rendering while the fixed 1080p carrier, cached background and 60fps foreground remain intact."]}
      ]
    },
    "6.1.0":{
      summary:"SNOW LEOPARD 2.0 reduces the single-file runtime without changing its interface, behavior or locally learned understanding of the listener.",
      sections:[
        {title:"Dead Runtime Removal",items:["Removed the retired Document PiP document, styling, queue mirror and synchronization lifecycle after traditional video PiP fully superseded it. The current fixed-1080p, 60fps foreground and cached-background implementation remains unchanged.","Removed an unreachable sidebar WAAPI branch after an unconditional return, together with helper functions that had no callers."]},
        {title:"Parser & History Consolidation",items:["Removed standalone legacy ID3 and FLAC Genre parsers already superseded by the unified metadata pipeline. Current import, rescan, artwork and file-information paths remain intact.","Removed renderHistoryLegacy after the indexed 5.9.0 Listening History renderer replaced it. Current statistics, preferences, time-period modeling and visualizations remain unchanged."]},
        {title:"User Data Safety Contract",items:["No localStorage or IndexedDB database, store or key is cleared, migrated or renamed. Listening history, behaviorEvents, userModel, recommendations and identity links are preserved.","Spectrum ID, MFCC, BPM, Energy, Genre, file snapshots and before/after rescan identity compatibility remain intact, so analyzed tracks are not reprocessed because of this release."]},
        {title:"Zero Visual Change",items:["All active CSS and its layered override order are retained. SSE, Glass materials, responsive geometry and final Motion Engine output are unchanged.","Only JavaScript proven unreachable by reference audit was removed; playback, import, Queue, Listening History, Settings, Changelog and traditional PiP keep their existing user paths."]}
      ]
    },
    "6.0.0":{
      summary:"ACCESSIBILITY UPDATE begins Glass Player Gen 6 with an always-on-top, freely resizable Document Picture-in-Picture player synchronized with the existing local playback runtime.",
      sections:[
        {title:"GP Core 2.3 — Multi-Document Runtime",items:["The main page remains the only Audio and Web Audio owner. PiP never duplicates playback, Spectrum analysis or cached track state.","Track, artwork, progress, playback, theme, Accent, typography, language and queue state are projected into the same-origin PiP document through one lightweight synchronization layer.","Closing either context releases observers, resize timers and temporary references without leaving a second runtime behind."]},
        {title:"GP Fusion Engine 2.0 — Floating Player",items:["A text-free circular launcher sits to the right of Snooze while the combined utility group remains centered.","Edge keeps the Document PiP window above other apps; users can drag it and resize it, while the last width and height become the next opening suggestion.","Static artwork, title, artist, progress and Previous/Play/Next form the core. A concise five-to-eight-track Up Next appears only when both width and height can support it.","A native Glass dialog reports unsupported environments, denied permission and request failures instead of silently doing nothing."]},
        {title:"GP Motion Engine 3.1 — Responsive PiP Motion",items:["After a 300 ms hover dwell or on click, the rear window moves upper-right and the front window lower-left before both settle without an end-frame twitch.","PiP controls preserve the Player's circular hierarchy, Accent treatment and restrained 500 ms micro-interactions.","Tiny, compact, portrait, standard, ultra-wide-short and large queue layouts respond to the real PiP width and height. Very narrow tall windows keep artwork above the controls; wide short windows use a low horizontal composition.","Glow, Cover Color and Blurred Cover reuse the current background and theme variables without rerunning color extraction or creating a second ambient animation."]}
      ]
    },
    "6.0.4":{
      summary:"HOTFIX BUILD stabilizes traditional PiP geometry, restores smooth dynamic motion without repeating expensive background work and introduces a complete title marquee.",
      sections:[
        {title:"Stable PiP Geometry",items:["The video track stays at 1920 × 1080 for its entire lifetime. Resizing changes only the internal composition and no longer asks Edge to renegotiate the source dimensions or enlarge the window.","Abrupt 440px and 320px layout breakpoints are replaced by continuous interpolation of artwork size, placement and typography."]},
        {title:"Layered Rendering",items:["Background, Cover Color and Blurred Cover are cached as a static layer and rebuild only when track or appearance state changes; expensive filters never run per frame.","Artwork, title, progress, time and playback state compose in a separate foreground layer, while the video carrier returns from 3fps to a maximum 60fps.","A fixed supersampled 1080p source keeps compact windows sharp without forcing a full 4K background render on every motion frame."]},
        {title:"Title Marquee",items:["Titles that fit remain stationary. Overflowing titles pause for 1.1 seconds, then loop at one constant speed.","A deliberate gap separates the tail from the next copy. Track, font, weight or width changes reset the marquee cleanly to the beginning."]}
      ]
    },
    "6.0.3":{
      summary:"HOTFIX BUILD makes traditional PiP settings genuinely live while paused, sharpens compact layouts and prevents high-resolution rendering from competing with playback.",
      sections:[
        {title:"True Live Synchronization",items:["When the PiP carrier is paused, theme, background, typography or Accent changes briefly push one updated frame and return to pause without starting the main audio or reopening the window.","The real Picture-in-Picture window is observed for resize, allowing composition and pixel density to respond immediately."]},
        {title:"Compact Clarity",items:["Small PiP sizes enlarge artwork, title and artist while removing secondary copy instead of shrinking the full desktop composition into a soft thumbnail.","The center-dot artwork placeholder is removed completely; missing artwork now uses only a clean translucent surface.","Blurred Cover uses a smaller background blur radius in compact layouts, while foreground original artwork remains filter-free."]},
        {title:"Playback-First Performance",items:["Canvas density follows the real PiP window at roughly 2.15x supersampling, starting at 1600px and reaching 4K only for genuinely large floating windows.","The carrier is capped at 3fps and progress rendering at roughly one update per 480ms. Direct setting changes remain immediate without continuous 4K filter work."]}
      ]
    },
    "6.0.2":{
      summary:"HOTFIX BUILD rebuilds traditional PiP synchronization, background rendering and pixel density so visual settings update immediately and 4K displays receive a genuinely higher-resolution source.",
      sections:[
        {title:"Live Settings Sync",items:["Dark, Light and Auto theme, Accent, background mode, language, font family, font size and font weight share one PiP redraw signal and update inside the open window.","Asynchronous adaptive Accent results also trigger a refresh, while multiple setting changes in one animation frame collapse into one render."]},
        {title:"Distinct Background Modes",items:["Ambient Glow uses restrained Accent light fields; Cover Color uses a three-color palette extracted from artwork; only Blurred Cover draws the enlarged artwork background.","The outer glass-panel border and enclosed frame are removed so artwork, typography and background form one uninterrupted composition."]},
        {title:"Adaptive High Resolution",items:["The PiP canvas now follows physical display density from 1920 through 2K up to 3840 × 2160 instead of using one fixed 1280 × 720 source on every monitor.","Foreground artwork keeps the original coverUrl with high-quality sampling and no background filter. Soft text shadowing is removed for cleaner glyph edges."]}
      ]
    },
    "6.0.1":{
      summary:"HOTFIX BUILD replaces Document Picture-in-Picture with traditional video PiP, removing the file-origin bar while retaining synchronized native playback control.",
      sections:[
        {title:"Borderless Video PiP",items:["The address-bearing Document PiP path is disabled in favor of Edge's native video Picture-in-Picture shell, so the floating player no longer shows the local file address bar.","Previous, Play/Pause and Next remain connected through native PiP controls and the existing Media Session handlers; GP still owns one Audio, Web Audio and Spectrum runtime."]},
        {title:"High-Resolution Visual Surface",items:["A 1280 × 720 canvas generates the PiP video frame. Foreground artwork prioritizes the original coverUrl instead of scaling the low-resolution thumbUrl.","Artwork, title, artist, progress, playback state, theme, Accent and typography update together, with redraws limited to meaningful state changes."]},
        {title:"Lifecycle Hotfix",items:["Closing PiP stops the temporary canvas video track, removes hidden media elements and disconnects the theme observer to prevent background GPU work.","Unsupported environments, denied permission and creation failures still report their real cause in the Glass fallback dialog."]}
      ]
    },
    "5.9.0":{
      summary:"HOTFIX BUILD rebuilds Listening History's data path for responsive entry, reliable preference refresh and one shared five-period time model.",
      sections:[
        {title:"History Performance",items:["Spectrum ID, legacy keys and Artist/Title aliases are indexed once, eliminating repeated full-library searches for every history record.","Top 50 rows use native off-screen content skipping while preserving the current markup and appearance.","Rankings, favorites and charts commit DOM in one batch; SSE ignores intermediate mutations and measures once after the content settles."]},
        {title:"Reliable Preference Refresh",items:["Visible Listening History refreshes at most once every 30 seconds in an idle frame when new listening data arrives.","Favorite Song, Artist, Album, Genre, listening period, rankings, charts and insights all invalidate from the same history revision.","The long-term Neural model still rebuilds from meaningful behavior at most once per minute and reloads when stale or version-mismatched."]},
        {title:"Five Listening Periods",items:["Late Night 22:00–04:59; Early Morning 05:00–09:59; Midday 10:00–14:59; Afternoon 15:00–17:59; Evening 18:00–21:59.","Listening History and Neural time context now call the same period function. Existing behavior events are reclassified when the model rebuilds for 5.9.0."]}
      ]
    },
    "5.8.6":{
      summary:"HOTFIX BUILD rebalances Player spacing, artwork size, transport grouping and active range-thumb transparency.",
      sections:[
        {title:"Responsive Player Spacing",items:["The Player restores the exact internal spacing model used by 5.8.1 and earlier: larger panel padding, a 190–330 px record range and an independent metadata-to-progress gap.","Playback Mode, Previous, Play and Next return to one centered four-item control group matching the supplied reference geometry.","Artwork, metadata, progress, transport, volume and Snooze are once again vertically centered as one composition, producing naturally balanced space above and below."]},
        {title:"Transparent Accent Range Thumb",items:["The dragged thumb shrinks from 18 px to 15 px, only one pixel larger than its idle state, while preserving the current Accent hue.","Lower fill opacity and a much lighter backdrop filter allow the range track to remain visibly continuous through the glass thumb. Release still restores the solid idle Accent thumb immediately."]}
        ,{title:"Paused Turntable Seam Repair",items:["The empty turntable replaces angular conic lighting with continuous radial acrylic shading, so no diagonal bright strip can radiate from the center at any paused angle.","The tonearm's one-pixel exterior border is replaced with an internal subpixel contour, preventing Edge scaling from rasterizing its diagonal edge as a white strip while preserving its geometry and timing."]}
      ]
    },
    "5.8.5":{
      summary:"HOTFIX BUILD corrects Player vertical geometry, transport-row alignment and range-thumb interaction state.",
      sections:[
        {title:"Player Geometry Correction",items:["Artwork is moved visibly lower inside the left Player sector while continuing to scale from the sector's real width and height. The bottom interaction stack preserves its safe inset.","Previous, Play and Next now form the genuinely centered transport axis. Playback Mode is independently positioned, so its label can no longer shift the whole row vertically or horizontally."]},
        {title:"Range Thumb State Repair",items:["The idle state returns to a clear solid Accent thumb. A translucent glass thumb retaining the same Accent hue exists only while the pointer is held and dragging.","Pointer release, cancellation, release outside the control and blur all remove the temporary glass layer immediately, preventing a stale selected state after the pointer moves away."]}
      ]
    },
    "5.8.4":{
      summary:"HOTFIX BUILD rebuilds the progress-side spectrum meter, selected range material and Player space distribution.",
      sections:[
        {title:"Pixel-Exact Spectrum Meter",items:["Four independent 2.5 px CSS bars are replaced by one high-DPI Canvas. Integer backing-store geometry is recalculated from the real displayed size and devicePixelRatio.","Every page-fit scale, Edge zoom and DPI combination therefore shares one exact integer bar width and gap. Resize redraws the centered meter while the existing four-band loudness analysis remains unchanged."]},
        {title:"Persistent Range Glass",items:["Duration, Font Size and Font Weight retain the real glass overlay while focused or dragged instead of revealing a black Accent thumb immediately after pointer release.","The unfocused native thumb also receives a translucent gradient, restrained border and shadow, remaining legible on dark surfaces without becoming an opaque black disc."]},
        {title:"Responsive Player Rebalance",items:["Progress, transport, volume and Snooze form a bottom-anchored interaction stack, returning the upper area to artwork and track information.","Record and Static Cover size from the left sector's own width, height and remaining control space. They expand in full screen, shrink proportionally in narrow or short windows, remain square and preserve frame clearance."]}
      ]
    },
    "5.8.3":{
      summary:"HOTFIX BUILD repairs Player surface composition, active range glass and every lifecycle path of the long-title marquee.",
      sections:[
        {title:"Player Surface Repair",items:["Independent exterior shadows are removed from the two adjacent Player glass sectors. Their inner borders remain, while the center gap and four outer corners no longer receive a background-mismatched double shadow.","Player geometry, surface transparency, radii, accent behavior and internal content remain unchanged."]},
        {title:"Range Glass Foundation",items:["Duration, Font Size and Font Weight hide every part of the native solid thumb while dragging, including its fill, border, shadow and active scale. A separate overlay is now the only visible thumb.","Light and Dark modes receive explicit low-alpha surfaces, restrained borders and a 9 px backdrop blur. Range glass remains intentionally separate from popover glass."]},
        {title:"Deterministic Title Marquee",items:["Every new selection shows the title start and holds briefly. Only a measured overflow builds the duplicate track; every moving frame uses one constant perceived speed adjusted for the current responsive page scale.","An 88 px copy gap and a shared 14 px start/end inset make one full cycle geometrically identical. Measurement and transform distance now share pre-zoom CSS coordinates, eliminating compact-window under-travel, forward snaps and displaced endpoints.","Selection, first-import long titles, font readiness, Player entry and resize each create a new measurement revision. Stale animation is cancelled and hidden layouts retry instead of silently losing the marquee."]}
      ]
    },
    "5.8.2":{
      summary:"HOTFIX BUILD closes the geometry, motion and text-raster regressions discovered after 5.8.1.",
      sections:[
        {title:"Player Geometry & Queue",items:["The Player now uses genuinely shrinkable columns. Long titles, Queue content and the right panel can no longer widen the complete Player beyond its border.","Default Queue rows remain mounted while playback advances; only playing state and scroll position change, preventing a full DOM rebuild and right-border twitch.","Record and Static Cover sizing now considers both available width and height, preserving border clearance in a resized Edge window. Segment gliders remeasure after container, zoom or font changes."]},
        {title:"Motion & Typography",items:["Page, panel, Queue, EQ, play-mode and popover fades are proportionally shorter while retaining every original phase and easing path.","Artificial text strokes and forced whole-panel GPU bitmap layers are removed. Device-pixel-aware fit steps keep Edge glyph rasterization stable at fractional window scales.","The title marquee starts and ends at the same inset, inserts a clean blank gap, completes one full loop and decelerates smoothly before its hold."]},
        {title:"Glass Controls",items:["Font Picker is promoted to the page-level glass layer so Snooze surface, blur, border and shadow are reproduced without nested-panel composition.","Range thumbs use a separate, more transparent glass material instead of the denser popover surface. The live four-band display is rebuilt as an equal-width, equal-gap grid."]}
      ]
    },
    "5.8.1":{
      summary:"HOTFIX BUILD repairs the visual and interaction regressions found after FINAL PANTHER REFORM.",
      sections:[
        {title:"Motion Timing Repair",items:["Primary pages, Player panels, Listening History and Changelog now fully fade out, expose the real background for a short beat, then fade the destination in.","Queue / Sound / Daily Mix selection responds on the first click and commits only the latest requested tab, removing the one-step-behind bug.","EQ selection now animates its actual selected material out, holds the background briefly and animates the new material in."]},
        {title:"Playback Motion Repair",items:["Daily Mix Play shrinks before expanding with a foggy triangular pulse. Sidebar Play adds the same anticipation while retaining its existing circle and triangle effects.","Record deceleration and needle return share one 720 ms start and finish boundary, removing asymptotic stopping and the final needle twitch.","Previous and Next respond over 300 ms with earlier anticipation and impact; the four live frequency bars use corrected visual spacing."]},
        {title:"Typography & Glass Controls",items:["Titles scroll only when their natural width truly exceeds the available space. Overflowing titles use two identical copies for a faster seamless loop that pauses only after the second copy reaches the exact starting position.","Font Picker forcefully reuses the same surface, blur, border and shadow variables as Snooze and Sort.","Progress and Settings ranges replace the active native thumb with a real floating Snooze-material glass dot. The empty turntable removes the music-note symbol and keeps only the glass spindle."]}
      ]
    },
    "5.8.0":{
      summary:"FINAL PANTHER REFORM introduces GP Motion Engine 3.1 and closes the Panther cycle with faster transitions, stable Queue identity and more physical playback motion.",
      sections:[
        {title:"GP Motion Engine 3.1 — Overlap Bridge",items:["Sidebar pages, Player panels, Listening History, Changelog and EQ now share an opacity-only overlap bridge. The destination begins entering near the end of the outgoing fade, removing the old dead interval without changing settled geometry.","Clearing Queue uses the same bridge and commits directly at the current track instead of visibly scrolling down from the top.","Play-mode and EQ state changes share the overlapping fade rhythm; the Font picker now uses the standard Snooze glass popover material."]},
        {title:"Queue & Playback Reliability",items:["Queue rejects duplicate audio through Spectrum ID and stable audio identity, and reports that the song is already in the queue.","Sequential, Shuffle and Repeat One remain Accent-aware. Clearing a manual Queue immediately restores Library Order around the current track.","The rotating record now decelerates physically and preserves its angle without a backward twitch. Long titles use a measured marquee pass with a pause before repeating."]},
        {title:"Control & Settings Polish",items:["Previous and Next react on pointer-down: each triangle anticipates away from the bar, rebounds into it and returns with a restrained echo. The four live frequency bars are evenly spaced.","Daily Mix animates only its Play triangle while the label remains still. Static Cover is slightly larger and lifted toward the record center.","Settings toggles support click or horizontal drag. Range thumbs are centered and use the selection-glass treatment while active. The product logo can render outside its SVG box without bottom clipping."]}
      ]
    },
    "5.7.0":{
      summary:"FOUNDATION UPDATE introduces GP Core 2.2 and GP Motion Engine 3.0, turning proven interface behavior into declarative, composable UI infrastructure without changing the current product surface.",
      sections:[
        {title:"GP Core 2.2 — Declarative UI Registry",items:["GP.ui now exposes register, mount, refresh and observe lifecycles. Each component mounts exactly once, preventing duplicate listeners and observers.","A frame-batched MutationObserver discovers dynamically appended views and controls. Known class and data contracts replace the need to extend fixed ID arrays for every future page.","Public switchView, transitionSector and setPopover entry points expose the proven lifecycle while preserving Galaxy, Timeline and the existing playback boundary."]},
        {title:"GP Motion Engine 3.0 — Class-composed Motion",items:["gp-sse and data-gp-sse automatically receive Harmonic Reform shell/viewport preparation, endpoint detection, ResizeObserver and content remeasurement.","gp-segmented and data-gp-glider receive the shared selector; gp-action receives held press feedback; gp-popover receives the Snooze glass material and motion lifecycle.","gp-adaptive-title and gp-context-control provide direct-surface readability for future views. Primary and sector transitions remain opacity-only, preserving final geometry."]},
        {title:"Zero-regression Compatibility",items:["Player, Library, Queue, Sound, Listening History, Settings, Changelog, themes and responsive layout retain the 5.6.3 markup and visual values while the registry assumes initialization duties.","Spectrum ID still runs immediately during import. MFCC, BPM, Energy and Loudness remain cache-first background analysis stored in IndexedDB; recognition, recommendation and playback logic are unchanged."]}
      ]
    },
    "5.6.3":{
      summary:"HOTFIX BUILD commits page geometry before a pure-opacity transition and makes each Daily Mix acoustically coherent before personalization is applied.",
      sections:[
        {title:"Stable View Commit",items:["Primary pages and switchable sectors animate opacity only; transform, scale, zoom and text raster positions remain fixed.","The destination commits height and selector geometry while invisible, then uses animationend for the real lifecycle boundary instead of guessing the settle moment with a timer."]},
        {title:"Feature-clustered Daily Mix",items:["A single feature-rich Spectrum ID becomes the mix anchor. Genre and MFCC dominate similarity, while BPM, Energy and mature user preference refine ordering.","Known cross-Genre tracks are rejected unless MFCC supplies unusually strong acoustic evidence, preventing unrelated Electronic and singer-songwriter Pop from alternating.","Import generates the mix automatically and completed background Spectrum analysis refreshes it. The Generate button and row numbers are removed; Play becomes a triangle plus label."]},
        {title:"Queue Interaction Repair",items:["Adding a track clears residual pressed, glow and focus states from Library actions.","The Queue bars rebound to 5 degrees, and the drag ghost reuses the exact Snooze popover surface, blur, border and shadow material."]}
      ]
    },
    "5.6.2":{
      summary:"HOTFIX BUILD rebuilds theme round trips around canonical Accent sources and polishes direct-surface contrast, stable entry motion and contextual controls.",
      sections:[
        {title:"Theme-safe Accent Pairing",items:["Every manual palette now has a darker Light-theme Accent and a lighter Dark-theme Accent while retaining the same hue identity.","Adaptive cover color always starts from an untouched per-track palette. It never reprocesses the previous theme's output or samples the body's 500 ms transition frame.","Auto uses Light from 05:00 to 18:00 and Dark from 18:00 to 05:00, switching again at the next boundary without reloading."]},
        {title:"Direct Surface Readability",items:["Each primary page title evaluates the cover-derived surface at its own screen position and independently selects black or white.","Daily Mix, import, sort and Changelog controls receive only a restrained surface tint derived from their local background."]},
        {title:"Motion & Live Spectrum",items:["Primary destinations commit their final layout before the left fade begins, eliminating the last-frame page twitch.","The four progress-side bars now represent live low, low-mid, upper-mid and high-frequency loudness; rendering sleeps while playback or the document is inactive.","Library and Daily Mix remove the delete control. Next, Add to Queue, manual Queue Remove and the drag-order handle receive delayed-hover and click micro-interactions."]}
      ]
    },
    "5.6.1":{
      summary:"HOTFIX BUILD repairs theme-safe accent commits and the turntable composition timeline while reducing rotating-layer GPU sampling.",
      sections:[
        {title:"Theme-safe Adaptive Accent",items:["One commit path now updates --accent, --accent-rgb, --accent-contrast and the derived turntable color together.","The last cover palette is cached per track. A theme change immediately recalculates from that palette against the new background, while one generation-checked async request verifies the result; stale theme work cannot overwrite it.","Manual and adaptive colors both recompute the black/white foreground contrast instead of inheriting the previous theme's value."]},
        {title:"Stable Turntable Composition",items:["A persistent 14-second CSS timeline owns record rotation. View switches, theme changes and pause/resume only change its play state, preserving the exact angle.","The record, spindle and reader share one stable derived accent RGB and receive one atomic color update, removing the intermediate bright flash.","Live backdrop sampling is removed from the rotating spindle and reader base while the existing gradients, transparency and shadows remain, preventing per-frame resampling of the 4K background."]}
      ]
    },
    "5.6.0":{
      summary:"PANTHER UPDATE introduces GP Motion Engine 2.4 and GP Fusion Engine 1.1 across adaptive visuals, navigation history, drag motion and feedback.",
      sections:[
        {title:"Adaptive Glass & Contrast",items:["Light-mode toolbar controls lose the accidental white inner stroke; Changelog actions now share one font size and 32 px height.","Recent Favorites preserves the live accent hue and adjusts only its lightness against the composited card tone. Card borders no longer produce side strips or a false shadow between sectors.","Primary view titles choose black or white from the live cover/background tone, while generation tokens prevent stale cover-accent calculations from surviving a rapid theme round trip.","The Disk Reader pivot uses a stable accent-acrylic layer that no longer flashes white during view transitions."]},
        {title:"GP Motion Engine 2.4",items:["Previous and Next use a 600 ms directional sequence with a short anticipation, smooth impact and restrained echo.","Queue rows make room only while dragging. On release, the dragged card lands directly in place; the full list no longer performs a second crossing animation and the source leaves no shadow.","Library and Queue remove controls share the existing action shader and report removal or clearing through notifications."]},
        {title:"GP Fusion Engine 1.1",items:["Shuffle retains a bounded 21-position timeline, preserving up to 20 previous songs. Previous walks backward; Next after a rewind walks forward through the same random path before generating a new choice.","Notifications form a concurrent FIFO visual stack: new messages enter from the right at the bottom, older messages rise, and an accent progress line reports remaining lifetime before a rightward exit.","Notification lifetime is independent from Queue insertion, so rapid additions never wait for an earlier message to finish."]}
      ]
    },
    "5.5.9":{
      summary:"HOTFIX BUILD improves light-mode contrast, makes semantic motion calmer and repairs Queue insertion and cleanup state.",
      sections:[
        {title:"Light Mode Contrast",items:["Add Files, Add Folder, Sort, the Listening History mode bar, Export Log and Current Version receive a whiter but still translucent surface in light mode.","Recent Favorites estimates each card tone from the active backdrop palette, glass composite and accent tint, then selects black or white answer text by the higher contrast ratio.","Adaptive cover accent now caps OKLab lightness and chroma and evaluates readability against its own translucent selection surface, preventing pale or overly conspicuous selected text in light mode."]},
        {title:"Motion Refinement",items:["Snooze shortens the three Z trajectories and changes their final direction from 30 degrees to a gentler 15 degrees right of vertical, with less lateral jitter while remaining inside the button.","Previous and Next no longer animate on hover. Their 300 ms click motion reaches maximum travel and reverses immediately; the echo fades over a much shorter distance and finishes within the first 68 percent.","Every pressable control now holds the feedback animation at its midpoint for as long as the pointer remains down. Release or cancellation completes the return and fade instead of allowing feedback to finish while held."]},
        {title:"Queue Reliability",items:["Add to Queue now permits multiple independent occurrences of the same track. Play Next preserves its existing behavior and moves an already queued track to the front.","Removing the final queued item, clearing Queue or removing the final related library item also releases playingQueuedTrack and queueResumeIndex, so Next immediately follows the active playback mode rather than a cleared Queue context."]}
      ]
    },
    "5.5.8":{
      summary:"HOTFIX BUILD adds semantic Snooze and Skip motion and standardizes Snooze and Library Sort on one reusable Motion Engine popover material.",
      sections:[
        {title:"Snooze & Skip Micro-interactions",items:["Snooze now runs a 400 ms clock sway with three staggered Z marks that follow an S-shaped path and fade about 30 degrees toward the upper right. Hover waits 300 ms; click replays immediately. The English product label is now Snooze instead of Sleep Timer.","Previous and Next receive 400 ms directional motion. The outer bar springs outward and returns along the same path while a restrained echo remains at maximum travel and fades farther in that direction."]},
        {title:"GP Motion Engine — Shared Popover Material",items:["Snooze and Library Sort now use the same gp-motion-popover primitive, translucent material and exit cleanup lifecycle, giving future popovers a reusable baseline.","The surface is mixed from the current glass and page background instead of a strong white glass layer, reducing whitening while retaining an 8 px contextual blur."]}
      ]
    },
    "5.5.7":{
      summary:"HOTFIX BUILD introduces GP Motion Engine 2.3 and moves stable fade transitions into a reusable bottom-level sector lifecycle.",
      sections:[
        {title:"GP Motion Engine 2.3 — Unified Sector Lifecycle",items:["Primary views and switchable sectors now share exit, commit, enter and stable-settle phases, so future pages inherit the anti-twitch behavior automatically.","Entry reaches its final geometry at 88 percent and holds it through completion. The composited layer remains for one additional paint after the animation class is removed, eliminating terminal pops and overshoot.","Rapid input is arbitrated through the shared controller instead of cancelling opacity or transform layers midway."]},
        {title:"Changelog & Listening History",items:["Changelog version details now fade out before their content is replaced and fade back in only after the new release is ready.","Listening Time, Recent Favorites and Listening Data use the same sector transition. Statistics and SSE refresh only after the requested pane becomes active."]},
        {title:"Sleep Timer",items:["The Sleep Timer enters from below and closes along the reverse vertical path instead of arriving from the left.","Backdrop blur is rebalanced from 10 px and 118 percent saturation to 6 px and 110 percent, midway between the earlier transparent surface and the over-blurred revision."]}
      ]
    },
    "5.5.6":{
      summary:"STABALIZATION RELEASE introduces GP Motion Engine 2.2 and embeds complete primary-view transitions into the Harmonic Lake lifecycle.",
      sections:[
        {title:"GP Motion Engine 2.2 — Primary View Lifecycle",items:["Play, Library, Listening History, Settings and Changelog now share one bottom-level Primary View controller instead of switching display directly inside sidebar handlers.","The complete current view fades out over 130 ms to 99.7 percent scale; the destination enters over 280 ms from transparency, 99.4 percent scale and a 3 px vertical offset.","Only opacity and transform are composited. Large glass panels are not blurred, SSE shells remain stationary and internal controls are not animated individually."]},
        {title:"Stable Transition Arbitration",items:["Rapid clicks during exit coalesce to the latest destination. A request during entry waits for the current settle and then continues automatically, preventing interrupted-layer flashes.","Clicking the active navigation item can replay its icon motion but never rerenders or re-enters the current view.","Viewport fitting, selector alignment and SSE refresh run only after a real destination becomes active; Listening History schedules statistics only when it is the final target."]},
        {title:"Rendering Contract",items:["will-change exists only during the 410 ms lifecycle and is released with the transition class, so hidden views do not retain GPU layers.","Reduced Motion switches immediately while preserving the same layout and data refresh path.","Runtime identity advances to GP Motion Engine 2.2 without changing playback, Queue, SSE, themes, metadata cache or listening-history storage."]}
      ]
    },
    "5.5.5":{
      summary:"HOTFIX BUILD removes browser-native focus artifacts and polishes Play motion and Sleep Timer glass.",
      sections:[
        {title:"Focus Ring Removal",items:["All :focus and :focus-visible states suppress Edge's native outline, so mouse, keyboard, F10 media control and retained focus can never produce the black ring.","Browser tap highlight is disabled for buttons, inputs, selects, links and tabindex elements.","Glass Player active states, accent feedback, selectors and click motion remain unchanged."]},
        {title:"Rounded Play Haze",items:["The enlarged Play ring previously exceeded its 24 by 24 SVG viewport and was clipped at four rectangular edges.","Sidebar SVG overflow is now visible, allowing the circular and triangular haze to expand without square corner cuts.","The 600 ms mirrored return, three-times triangle area and static Play artwork remain unchanged."]},
        {title:"Sleep Timer Glass",items:["The Sleep Timer menu uses the stronger glass surface with a restrained 10 px backdrop blur and 118 percent saturation.","The background is less transparent without introducing a heavy fog layer or changing menu interaction."]}
      ]
    },
    "5.5.4":{
      summary:"HOTFIX BUILD repairs ID3 terminator handling and cached metadata refresh while recalibrating GP Motion Engine 2.1 timing.",
      sections:[
        {title:"Metadata Terminator Repair",items:["Trailing NUL bytes in ID3 text frames are now removed as field terminators instead of being converted to a visible slash. This covers the affected Where Did U Go and selected Mao Buyi, Joker Xue and Khalil Fong MP3 files.","Only NUL bytes inside a value remain multi-value separators. Genuine multiple FLAC ARTIST fields continue to display as Artist A / Artist B.","Title, Artist, Album, Date and Genre share the same trailing-separator cleanup before entering the library or IndexedDB."]},
        {title:"Rescan & History Synchronization",items:["Rescan All Songs rereads the current files and overwrites slash-tainted cached metadata with the cleaned Title, Artist and Album.","Spectrum ID, MFCC, Energy, BPM, technical data, play counts and listening time remain unchanged; current display metadata is synchronized to existing history through Spectrum ID.","Old slash-tainted strings remain only as identity aliases for safe history reconnection and are no longer shown as current metadata."]},
        {title:"Motion Timing Calibration",items:["Play and Library use 600 ms; Listening History axes and line use 400 ms; Settings and Changelog remain at 500 ms.","Hover dwell changes from 400 ms to 300 ms, cancels on pointer exit and remains immediate on click.","The shared run state clears at 620 ms so the longest animation retains its final frame."]}
      ]
    },
    "5.5.3":{
      summary:"HOTFIX BUILD refines GP Motion Engine 2.1 with consistent 500 ms icon timing, stable vector rendering and faster, more reliable panel interaction.",
      sections:[
        {title:"500 ms Motion System",items:["Play, Library, Listening Data, Settings and Changelog now use one 500 ms timeline each, with the run state cleared at 520 ms so the final frame is never clipped.","Sidebar hover motion now requires a 400 ms dwell and is cancelled on pointer exit; clicks remain immediate and clear the pending hover timer.","Play expands from 0–50% and follows mirrored keyframes back from 50–100%, eliminating the jump from maximum size to rest.","A restrained blur and current-color shadow give both triangle and outer-ring pulses a soft haze while the static icon remains sharp."]},
        {title:"Stable SVG Stroke",items:["Library and Settings lock their animated strokes to 1.8 px with non-scaling-stroke and geometric precision, preventing a thick animated line from flashing thin at completion.","Listening Data axes and the existing chart trajectory all finish in 500 ms; the y-axis retains its flicker-free dash trace.","The first Changelog text line reveals a short lead segment before continuing, and the second line follows behind within the same 500 ms document timeline."]},
        {title:"Listening History Responsiveness",items:["The top mode control remains fit-content and left-aligned after responsive zoom instead of filling the page width.","Identity-to-history metadata reconciliation now runs after import or manual rescan, not on every history-tab click.","A click updates the selected button and pane first, then schedules rankings, charts and insights two paint frames later. Rapid clicks cancel stale pending renders."]},
        {title:"Media Key Reliability",items:["When Edge supports Media Session, F10 playback and pause are handled only by the system Media Session path instead of being processed by both keydown and the media event.","One physical press can no longer toggle on both press and release, fixing the pause-to-play-to-pause double action. The keyboard media-key path remains only as a fallback for browsers without Media Session."]},
        {title:"Panel & Build Card Polish",items:["The Settings product card now uses one opaque live-accent perimeter above every glass highlight, so its left, right, top and bottom edges keep exactly the same accent colour.","Queue, Sound and Daily Mix end on the same persistent translate3d layer and hold their final state through the last 12% of entry motion, removing the terminal twitch."]}
      ]
    },
    "5.5.2":{
      summary:"HOTFIX BUILD replaces the unreliable hover-and-clone trigger path with repeatable CSS keyframes and corrects the visibility, geometry and timing of sidebar icon motion.",
      sections:[
        {title:"Reliable Motion Trigger",items:["The 5.5.1 combination of hover state and SVG cloning is removed. A single icon-motion-run state restarts pure CSS keyframes without requiring the SVG Web Animations API.","Pointer enter and click both remove, commit and reapply the run state, even while the pointer remains over the button. Static SVG artwork stays in the DOM and returns exactly after completion."]},
        {title:"Play Pulse Visibility & Area",items:["The Play pulse uses a clearly visible 2.6 px rounded triangle outline while the original static triangle remains visible throughout. A restrained circular pulse now expands outside the static outer ring at the same time.","Its maximum area is three times the source triangle. The correct linear scale is √3, or 1.73205081, rather than scale(3).","The Play sequence runs for 800 ms, including appearance, expansion, a short hold and complete fade-out."]},
        {title:"Listening Data Trace",items:["Both axes start together and finish in 800 ms. The chart line starts at the same moment and traces the existing M7 15 → L11 11 → L14 14 → L19 8 path over 1000 ms.","The y-axis now draws through an 18-unit stroke dash rather than a composited scale transform, preventing the final-frame flash when the animation layer is released."]},
        {title:"Final Timing",items:["Play and Settings each run for 800 ms. Library and Changelog each run for 500 ms while retaining their internal draw and unfold order."]},
        {title:"Fn / Media Key Separation",items:["Browsers do not expose Fn as a detectable modifier, so Fn+F11 reaches the page as ordinary F11 and cannot be distinguished reliably.","Raw F9, F10 and F11 interception plus fullscreen Keyboard Lock are removed. Fn+F11 now remains available to Edge fullscreen.","Glass Player responds only to true MediaTrackPrevious, MediaPlayPause and MediaTrackNext events while retaining Media Session transport controls."]}
      ]
    },
    "5.5.1":{
      summary:"HOTFIX BUILD restores the classic Glass Player product icon and corrects the duration and geometry of GP Motion Engine 2.1 sidebar interactions.",
      sections:[
        {title:"Product Icon Rollback",items:["The sidebar brand, Settings product card and browser tab all return to the classic three-bar circular icon from 5.4.1.","The circle continues to follow the live accent color and the three bars use accent contrast. The single-line note introduced in 5.5.0 is no longer displayed as the product mark."]},
        {title:"800 ms Motion Timing",items:["Play, Library note, Listening Data, Settings gear and Changelog document now each complete their full sequence in exactly 800 ms.","Sequenced note and document sub-actions retain their intended order while their final sub-action aligns precisely with the 800 ms endpoint."]},
        {title:"Geometry & Trace Corrections",items:["The Play pulse reaches exactly twice the source triangle area. Because area scales with the square of linear size, the correct linear scale is √2, or 1.41421356.","The Listening Data line traces the existing M7 15 → L11 11 → L14 14 → L19 8 path rather than substituting another trajectory.","Both axes and the chart line start together at 0 ms and finish together at 800 ms, making trace time exactly equal to axis-extension time."]}
      ]
    },
    "5.5.0":{
      summary:"UI UPDATE introduces GP Motion Engine 2.1: a new dynamic music-note identity, five meaning-driven sidebar micro-interactions and a clearer Queue position for Now Playing beyond the SSE fade.",
      sections:[
        {title:"New Glass Player Identity",items:["The former three-bar mark is replaced in the sidebar, Settings product card and browser tab by the new single-line music-note identity.","The note remains inside a complete circular carrier. Its background follows the live accent color and the note uses the calculated accent contrast across light, dark and cover-matched themes.","Native SVG geometry preserves sharp 4K rendering without bitmap backgrounds, network assets or expensive filters."]},
        {title:"GP Motion Engine 2.1 — Semantic Icon Motion",items:["Play emits a restrained triangular pulse to approximately 1.618 times the source triangle before returning within 440 ms.","Library draws its resonance circle, connecting stem and upper note in sequence; Listening History grows both axes from the origin while revealing its data line.","Settings rotates only the outer gear while its center remains stationary; Changelog unfolds from the upper-left and writes both document lines during the final quarter.","Hover and click trigger every sequence. Pointer exit and completion return to the exact original static SVG, and Reduce Motion is respected."]},
        {title:"Queue Now Playing Clearance",items:["Library Order and original track numbers remain unchanged, as do Manual Queue and drag behavior.","Auto-positioning now reserves more than two complete track rows above Now Playing, moving the active item beyond the strongest SSE region while keeping its artwork, metadata and controls fully visible.","Tracks near the beginning still clamp safely to scrollTop 0 without artificial empty space."]}
      ]
    },
    "5.4.1":{
      summary:"HOTFIX BUILD fixes Queue auto-positioning so Now Playing no longer occupies the first row under the top SSE. It also records the Gen 6–8 Time Machine, Music Galaxy and galaxy-aware recommendation roadmap and postpones Electron Lake to Gen 9+.",
      sections:[
        {title:"Queue Now Playing Visibility",items:["Default Library Order preserves the original playlist order and position numbers; no track data is moved or reordered.","Auto-positioning reserves one complete row plus 6 px above Now Playing. The previous track may enter the SSE fade while the active row rests in the second visible position and remains fully readable.","The first library track still clamps safely to scrollTop 0. Manual Queue ordering, drag behavior, queue priority and click-to-play are unchanged."]},
        {title:"Unreleased Roadmap Revision",items:["Gen 6 plans a horizontally draggable Time Machine driven by metadata Year, Artist and Album.","Gen 7 plans Music Galaxy using MFCC, BPM, Genre distance, 2D coordinates, Canvas/WebGL rendering, cluster labels and low-cost hover behavior.","Gen 8 plans galaxy-cached MFCC + BPM improvements for Shuffle and Daily Mix while preserving freshness, diversity and randomness.","Electron Lake, SQLite and EXE migration move from Gen 5+ to Gen 9+."]}
      ]
    },
    "5.4.0":{
      summary:"HARMONIC REFORM introduces GP Core 2.1 and GP Motion Engine 2.0. The Soft Scroll Edge subsystem is redesigned around stationary panel surfaces and moving transparent viewports instead of patching the 5.3.10 overlay architecture.",
      sections:[
        {title:"Architecture Reset",items:["All SSE implementations from 5.3.3 through 5.3.10 are physically removed: sticky pseudo-elements, body-level fixed frames, edge caps, getBoundingClientRect positioning, sampled boundary colours, content clones and backdrop-blur overlays.","5.4.0 retains player features and data logic but rebuilds scroll motion from a clean subsystem rather than appending another compatibility layer."]},
        {title:"GP Core 2.1 — Shell / Viewport Separation",items:["Every scroll surface is divided into a stationary gp-sse-shell and a transparent gp-sse-viewport. The shell exclusively owns panel background, border, radius and shadow; the viewport exclusively owns scrolling.","Listening ranking, Settings and both Changelog columns receive dedicated fixed shells, with their existing glass surface moved intact from the scrolling element to the shell.","Queue, Sound and Daily Mix reuse side-panel; Library reuses library-panel; Favorites and Listening Data reuse their history panes without creating floating frames."]},
        {title:"GP Motion Engine 2.0 — Whole-Sector Dissolve",items:["The mask processes the viewport's final rendered content, so complete song rows, EQ sections, setting groups, charts and data cards dissolve together instead of separating text from card backgrounds.","The disappearing pixels reveal the already-rendered stationary panel surface. No black, white, preset theme colour or separate blur rectangle is placed above the content.","The top edge disables at scroll start, the bottom edge disables at scroll end, both operate independently in the middle, and non-scrollable surfaces remain untouched."]},
        {title:"Frame Contact & Performance",items:["Former Library and side-panel outer spacing moves inside the viewport, allowing moving content to reach the real frame edge before dissolving.","The new system performs no per-frame geometry reads, DOM cloning or large-area backdrop filtering; ordinary scrolling updates only two boolean edge states."]}
      ]
    },
    "5.3.9":{
      summary:"HOTFIX BUILD follows Apple's official iOS 26 Liquid Glass and Scroll Edge Effect model: scrolling content dissolves into its real surface while a narrow live blur maintains separation from floating interface layers.",
      sections:[
        {title:"Apple Scroll Edge Model",items:["Apple's Scroll Edge Effect separates floating Liquid Glass interface from dynamically scrolling content. Content should gently dissolve into the background instead of meeting a solid gradient block or illuminated edge.","Queue, Sound and Listening Data now apply an alpha-dissolve mask directly to scrolling content: boundary pixels are fully transparent and recover through five stages to full opacity within 32 px.","Transparent content naturally exposes the sector's real surface, so theme, cover color, glass transparency and adjacent background no longer need to be guessed or copied by JavaScript."]},
        {title:"Variable Blur Layer",items:["Above the dissolve, a single viewport-width live backdrop pass remains. It uses an 8 px blur and 68% saturation with no white, black or theme-colored fill.","Blur and alpha mask share the same endpoint state: top disables at scroll top, bottom disables at scroll end and both run in the middle.","Queue, Sound and Listening Data each own one edge effect; the outer player panel and individual cards are no longer treated as additional SSE layers."]},
        {title:"Geometry & Media Controls",items:["The three core SSE surfaces use their own scroll viewport getBoundingClientRect geometry, keeping frame, mask and clipping boundaries identical.","Function keys retain lock-free timestamp debounce. Media Session now receives current playback state plus title, artist, album and artwork, preserving a stable system-media session."]}
      ]
    },
    "5.3.8":{
      summary:"HOTFIX BUILD rebuilds SSE around each complete scrolling viewport rather than any particular label or control, restores correct endpoint behavior and dimensions, samples the live surface immediately outside each edge, and makes playback keys continuously reusable.",
      sections:[
        {title:"Viewport-Level SSE",items:["SSE applies to complete Queue, Sound, Listening Data and other enabled scrolling viewports. Song rows, BPM, charts, labels and controls are ordinary content passing through the same boundary, with no item-specific treatment.","Queue and Sound no longer borrow the outer player panel's width or bottom position, and Listening Data uses its own scrolling rectangle, preventing frames from exceeding or entering adjacent sectors.","The top SSE disables at scroll top, the bottom SSE disables at scroll end, both appear in the middle, and neither appears when the sector cannot scroll."]},
        {title:"Boundary Surface Sampling",items:["The top samples the DOM surface two pixels above its viewport and the bottom samples two pixels below, converting the matched surface color into the opaque RGB starting point.","That start first hides clipped content, then releases through a compact live desaturated backdrop blur and finally reaches zero blur and fully clear content.","Theme, cover background and Ambient changes resample every SSE boundary; no fixed white glow or generic preset tint is used."]},
        {title:"Continuous Playback Keys",items:["The held-key set and 700 ms state lock that could become stuck after a swallowed keyup are removed in favor of a short timestamp debounce that filters only automatic repeats.","Every new F9/F10/F11 keydown independently triggers Previous, Play/Pause or Next.","Playback and pause events synchronize Media Session playbackState so operating-system media keys continue dispatching after the first action."]}
      ]
    },
    "5.3.7":{
      summary:"HOTFIX BUILD replaces the whitening SSE color overlay with direct live-boundary sampling, prevents hard clipping at the beginning and end of scrollable sectors, and repairs one-shot playback function keys.",
      sections:[
        {title:"Realtime Boundary Sampling",items:["The frame-opaque layer mixed from glass-bg-strong and bg-base is removed. That synthetic color could not match the already composited pixels on screen and caused white or incorrectly tinted edges.","SSE now uses only a nearly transparent neutral activation surface, allowing backdrop-filter to sample the live pixels directly behind each boundary.","The sampled image is reduced to 54% saturation, blurred by 15 px and given a slight contrast convergence. Cover-derived color, the active theme and the sector's current background therefore participate naturally."]},
        {title:"Persistent Soft Boundary",items:["SSE is now treated as a scroll-viewport boundary rather than a remaining-direction indicator. Both caps stay active whenever the sector is scrollable.","Reaching the first or last item no longer disables the corresponding filter, preventing text, artwork and rows from being cut by a sharp line at the rounded border.","The seven-stop alpha mask controls only live blur strength and introduces no white, black or preset theme fill."]},
        {title:"Reusable Function Keys",items:["F9/F10/F11 now run at window capture level and recognize event.code, event.key and the three Media key names.","Independent pressed/released state is cleared by keyup, window blur and page visibility changes.","A 700 ms safety release ensures the next independent press still works even when Edge or the operating system swallows a keyup event."]}
      ]
    },
    "5.3.6":{
      summary:"HOTFIX BUILD integrates SSE more tightly with Queue, Sound and Listening Data surfaces, corrects Disk Reader physics, preserves sharper glyph rendering under responsive scaling, stabilizes the Changelog selector and adds function-key playback control.",
      sections:[
        {title:"SSE Surface Integration",items:["Visible SSE depth is reduced to roughly sixty percent of the previous implementation so blur no longer consumes excessive Queue, Sound or Listening Data content space.","The outermost edge is now a fully opaque live mix of the current glass surface and background, followed by a compact transition into clear content so the effect appears to extend from the sector itself.","Blur is tuned to 13 px. Separate but synchronized multi-stop curves control occlusion, blur visibility and alpha release, increasing gradient character without a hard terminal line.","Queue and Sound remain bound to the complete side sector's true lower boundary, while Listening Data uses its complete scrolling region rather than an individual data card."]},
        {title:"Disk Reader Geometry",items:["Horizontal placement, vertical placement and transform-origin now derive from the same half-diameter used by the circular pivot base.","The arm therefore rotates through the exact center of the base instead of a displaced point below it."]},
        {title:"Typography & Changelog Fit",items:["Responsive fitting now uses Chromium layout zoom instead of scaling the entire shell as one texture, allowing glyphs to be rasterized at their displayed size and reducing rough text edges.","After every viewport fit, the main navigation, segmented controls, Changelog selector and SSE frames are measured together. A ResizeObserver also corrects the Changelog index whenever its own geometry changes."]},
        {title:"Playback Function Keys",items:["F9, F10 and F11 control Previous, Play/Pause and Next, with held-key repeats suppressed.","Fullscreen attempts to retain these keys through Keyboard Lock, while Media Session handlers expose Previous, Play, Pause and Next to supported system media controls."]}
      ]
    },
    "5.3.5":{
      summary:"HOTFIX BUILD corrects every Acrylic Edge Frame coordinate under responsive scaling and rebuilds the blur-to-clear boundary as a longer, lower-contrast transition without opaque dark blocks.",
      sections:[
        {title:"Viewport-Accurate Alignment",items:["The 5.3.4 mismatch was traced to mixed coordinate systems: getBoundingClientRect returned scaled viewport geometry while the frame was positioned inside an already scaled parent, applying the scale twice.","Every Edge Frame now lives at the page root and uses fixed viewport coordinates matching the sector's final on-screen rectangle exactly.","Border radius and edge depth are recalculated from the effective layout scale. Queue, Sound and Library use their actual outer panel geometry so the content sector and acrylic frame cannot disagree in size."]},
        {title:"Continuous Acrylic Transition",items:["The opaque dark edge tint is removed in favor of the current translucent glass surface, preventing rectangular black patches in dark themes.","Blur increases to 18 px, transition depth grows by roughly 28%, and a seven-stop alpha mask gradually releases the backdrop into fully clear content.","A separate five-stop low-contrast color veil recedes alongside blur and opacity, eliminating the previously visible line where the blurred region ended.","Frames for hidden sectors are disabled automatically, while resize, layout fitting and view changes continue to trigger geometry measurement."]}
      ]
    },
    "5.3.4":{
      summary:"HOTFIX BUILD eliminates the sidebar selector's top-origin jump and replaces the inset sticky Soft Scroll Edge with a separately clipped Acrylic Edge Frame measured from each real scroll sector.",
      sections:[
        {title:"Sidebar Navigation",items:["The main navigation selector is now a real DOM element whose position and size come directly from the active button, replacing a pseudo-element driven indirectly through reset-prone CSS custom properties.","Rapid navigation cancels the previous unfinished motion and performs a transform-only FLIP from the current selection instead of treating the top of the page as a new origin.","The restrained expansion and settle remain, while temporary compositor promotion is released when motion finishes."]},
        {title:"Acrylic Edge Frame",items:["Sticky pseudo-elements inside the scrolling content have been retired. Every target sector receives a separate absolute edge frame clipped to its true outer rectangle.","The frame reads its live rectangle, computed border radius, depth and adaptive surface tint, eliminating the visible gap between the fade and the sector outline.","A narrow 14 px Gaussian blur and multi-stop alpha mask transition continuously from an opaque boundary into fully clear content instead of ending as a black block or fixed white fog.","ResizeObserver, window resizing, view changes and Queue/Sound switching realign the frame, while frames belonging to hidden views are disabled."]}
      ]
    },
    "5.3.3":{
      summary:"HOTFIX BUILD corrects selector animation scheduling, rebuilds import progress around real work stages and replaces the floating white Soft Scroll Edge overlay with a theme-adaptive fade that grows inward from each sector's actual border.",
      sections:[
        {title:"Motion Composition",items:["Main navigation, segmented controls and the Changelog selector now animate compositor-only transforms. FLIP scaling absorbs size differences without animating left, top, width or height on every frame.","will-change is enabled only during movement and released on finish or cancellation, avoiding permanent extra compositor layers.","Waveform, Daily Mix and Listening History rendering is deferred beyond the selector's first animation frame so heavy DOM work does not compete with motion startup."]},
        {title:"Proportional Import Progress",items:["Progress now reserves 35% for audio identity, 55% for IndexedDB and song-data restoration, and 10% for committing and rendering the library.","A completed song count ends its own phase instead of implying the whole import is finished; saving and interface-update states are shown explicitly.","The importer yields paint frames between 93%, 97% and 100%, eliminating the incomplete-bar pause followed by a sudden completion jump."]},
        {title:"Border-Anchored Soft Scroll Edge",items:["The inset rounded white overlay is removed. Queue, Sound, Library, Listening History Top 50, Settings and both Changelog sectors now extend their own boundary color inward over scrolling content.","Top and bottom fades appear only when more content exists in that direction, while the initial bottom edge is available before the first scroll.","Edge tint is dynamically mixed from the current background and glass surface, remaining visible on dark neutral themes without becoming fixed white fog.","Per-sector padding offsets make the fade meet the real rounded outline and prevent content from remaining visible in a gap underneath the border."]}
      ]
    },
    "5.3.2":{
      summary:"HOTFIX BUILD introduces GP Motion Engine 1.3, eliminating continuous full-screen background motion and repeated large-surface backdrop sampling for substantially lower GPU 3D pressure at 2K and 4K. It also adds blocking staged import progress and prevents redundant refreshes when an active segmented option is clicked again.",
      sections:[
        {title:"GP Motion Engine 1.3",items:["Ambient Glow, Cover Color and Blurred Cover are now fully static. Blob wander, parent drift, background-position animation and the Cover Color JavaScript animation-frame loop have been removed.","Cover-derived color, blurred artwork, saturation and visual depth remain. Text, controls, artwork, record and borders still render at native 4K resolution with no foreground downsampling.","Only the selected background mode participates in rendering. Inactive Glow or Blurred Cover layers use display:none instead of retaining compositing layers at zero opacity.","Ambient overscan is reduced from 20–24% to 12%, enough to cover the 58 px blur boundary while reducing 4K offscreen texture area."]},
        {title:"4K Composition Path",items:["Large Glass panels no longer reapply full-size backdrop-filter over an already heavily blurred background; translucent fills, borders, shadows and hierarchy remain intact.","Main navigation, segmented selectors and the Changelog selector remove their 38 px backdrop filters while preserving color, outline and motion.","Soft scroll edges use only gradients and masks instead of continuously sampling a 15 px blurred backdrop while scrolling.","Record rotation, Disk Reader and foreground micro-interactions remain. The optimization is restricted to expensive full-screen and large-area composition."]},
        {title:"Blocking Import Progress",items:["File and folder imports immediately open the same blocking progress surface used by Rescan. It cannot be dismissed through the backdrop, Escape, cancel controls or the underlying UI while work is active.","The first half reports Spectrum ID and audio-identity recognition; the second half reports IndexedDB restoration plus metadata, artwork and duration processing.","Completion summarizes processed songs, cache hits, new records and duplicates. An interrupted import retains songs that were already completed.","Background Spectrum analysis remains queued after the playable library is committed, so MFCC, Energy and BPM do not delay first playback."]},
        {title:"Idempotent Segmented Controls",items:["Clicking an already selected Queue, Sound, Daily Mix, theme, background, cover mode, history range, language, history mode or EQ preset is now a true no-op and does not rebuild the current view.","Switching elsewhere and returning still performs the normal refresh, data load and selector motion.","This prevents redundant DOM replacement, scroll resets, repeated sound-information reads and repeated selector animation."]}
      ]
    },
    "5.3.1":{
      summary:"HOTFIX BUILD fixes Changelog vertical-glider overshoot and settling jitter, refreshes the Gen 5 product identity, centers the Repeat One badge and adds a conservative EQ for monitor speakers placed close to a wall.",
      sections:[
        {title:"Changelog Glider",items:["The Changelog selector no longer scales its visible bounds while travelling. Position and size interpolate continuously without moving past the destination row.","Motion now uses a non-overshooting 360 ms ease-out. Rapid version changes continue from the current interpolated position instead of competing through enlarge, overshoot and shrink phases.","Vertical selectors remain free of external glow; the main navigation's restrained motion is unchanged."]},
        {title:"Product Information & Repeat One",items:["Settings now identifies the product as Glass Player Gen 5 with Ver. 3.1 in English and 版本 3.1 in Chinese.","The release badge reads HOTFIX BUILD and opens the 5.3.1 release notes.","Repeat One's number badge now retains a fixed 14 px grid, explicit line height and tabular numeral centering instead of being changed to block layout at runtime."]},
        {title:"Monitor Speakers EQ",items:["Sound adds Monitor Speakers for built-in display speakers or small desktop speakers positioned close to a rear wall.","60 Hz, 150 Hz and 400 Hz are reduced by 3.5 dB, 4 dB and 2.5 dB to reduce boundary gain, cabinet resonance and muddy low mids.","The 1 kHz–15 kHz bands receive a restrained 0.5–2.5 dB lift for clearer speech, vocals and air. This affects only the live seven-band EQ and never rewrites MFCC, BPM, Energy, Spectrum ID or cached analysis.","It is a conservative model-independent starting point; Custom remains available for room- and monitor-specific adjustment."]}
      ]
    },
    "5.3.0":{
      summary:"NEURAL INTERLINK UPDATE connects local behavior capture, long-term preference, session intent, exploration evidence and recommendation scoring through GP Neural Engine 2.0 — Resonance Boost. Until the evidence gate is passed, playback remains genuinely uniform-random.",
      sections:[
        {title:"GP Neural Engine 2.0 — Resonance Boost",items:["behaviorEvents now continuously persists skips, completed plays, replays, seeks, searches, explicit library selections, queue additions, loop and Shuffle toggles, mode changes and real listened duration.","Track events carry Spectrum ID plus MFCC, BPM, Energy, Genre, Artist and Album snapshots; the current library can refresh surface metadata by the same Spectrum ID without changing acoustic identity.","Listened seconds are constrained by both media-time and wall-time progress. Periodic, pause, hidden-page and exit checkpoints exclude seeks, background pauses and abnormal jumps."]},
        {title:"Preference Is Not Recommendation",items:["The User Preference Model stores decayed Artist, Album and Genre weights, BPM and Energy centers, an MFCC centroid, time-slot tendencies, per-track evidence and last-played time.","Recommendation Score is a separate contextual layer combining long-term preference, current session intent, time match, acoustic similarity, freshness, diversity and controlled exploration.","Search selection, direct selection, queue addition and replay are strong signals; completion and real dwell are medium signals. Skip penalty is dynamic, so a five-second skip is far more negative than leaving after 90%."]},
        {title:"Evolution, Session & Exploration",items:["Long-term preference uses a 45-day half-life. Session intent decays over minutes and can temporarily favor related Artist, Album, Genre and MFCC without rewriting long-term taste.","Shuffle and recommendation discoveries remain weak evidence for the first three accepted plays and first four skips, preventing one unusual session or one rejected follow-up from changing the stable model.","The manual queue retains absolute priority and is never reordered by Neural scoring."]},
        {title:"Confidence Gate & Safe Shuffle",items:["Maturity requires at least 20 effective behavior events, five active dates and 0.56 confidence based on decayed evidence, active days and acoustic-feature coverage.","Before maturity, Shuffle and Daily Mix explicitly use uniform-random-fallback; the legacy hidden Genre/Language multiplier no longer participates.","After maturity, bounded weighted random retains chance while adding freshness and diversity. Recommendation weights stay between 0.35 and 3.4, and Daily Mix snapshots store model confidence and selection mode in IndexedDB."]},
        {title:"Motion & Listening History Fixes",items:["Main and Changelog vertical gliders, including future vertical navigation, no longer use glow or an independent stretch animation. A single size-and-position interpolation removes the end-of-motion snap.","Undated legacy totals are never fabricated as today's activity. A selected period with no reliable data shows a small No listening data for this period message and no invented top song.","Undated totals are retained as legacyUndatedSeconds but excluded from date-range rankings."]}
      ]
    },
    "5.2.0":{
      summary:"MOTION UPDATE introduces GP Motion Engine 1.2 with balanced glass-glider scale, stretch and timing, while restoring Spectrum-linked renamed-history synchronization and retaining one before/after metadata identity snapshot for every manual rescan.",
      sections:[
        {title:"GP Motion Engine 1.2",items:["The main vertical navigation glider now combines restrained horizontal scale with a subtle vertical stretch and settles naturally before arrival.","The Changelog version glider now shares the main navigation's 430 ms easing and CSS motion instead of using a faster-looking independent jump path.","Horizontal segmented gliders emphasize visible in-motion scale without stretching across the entire travel distance, smoothly interpolating toward the target width.","Navigation and Changelog resting shadows are substantially softer, and clicks leave only a gentle visible accent outline."]},
        {title:"Spectrum Identity Snapshots",items:["Every manual rescan retains exactly one before and one after metadata identity snapshot containing Title, Artist, Album, Genre, file identity and timestamp.","Snapshots do not duplicate artwork blobs, MFCC, Energy or BPM, preventing a second expensive song cache.","A matching Spectrum ID now checks filename, size, modification time and relative path. Changed surface data refreshes automatically while acoustic analysis remains cached."]},
        {title:"Renamed History Recovery",items:["History can reconnect through Spectrum ID, audioEssenceKey, legacy content keys, Artist aliases, Title aliases and the two rescan snapshots.","History merges preserve identity aliases alongside play counts and seconds; a successful match immediately uses the current title, artist, album, Genre and artwork.","Pre-Spectrum orphan records whose Title and Artist both changed are not guessed into a match, preventing incorrect personal-history merges."]},
        {title:"Resonance Boost Confidence",items:["When listening-period evidence is still insufficient, the panel shows only that it is learning your rhythm.","The stable-conclusion line remains hidden until a real period conclusion meets the activity and confidence thresholds."]},
        {title:"Compatibility",items:["The original listening-time collection, save interval and reporting behavior restored in 5.1.2 remain unchanged.","The glass record spindle, playback, queue, EQ, Spectrum analysis cache, themes and localization remain compatible."]}
      ]
    },
    "5.1.2":{
      summary:"HOTFIX BUILD completely rolls listening-time collection, period calculations, history identity and metadata refresh behavior back to the original 5.1.0 implementation. Only the approved glass-mechanical record spindle remains.",
      sections:[
        {title:"Complete History Rollback",items:["The original 5.1.0 listening delta guard, eight-second save interval, daily data structure and reporting behavior are restored unchanged.","Calendar-range rewriting, background-time changes, crossfade-tail accounting, undated legacy migration, metadataVersions, titleAliases and automatic metadata refresh from 5.1.1 are removed.","This release makes no further attempt to repair existing gray historical entries."]},
        {title:"Record Spindle",items:["The harsh black center point is replaced by the smaller approved glass-mechanical spindle.","Its translucent, flat and subtly tactile material matches the Disk Reader while remaining visible without dominating the artwork."]},
        {title:"Safety",items:["5.1.2 is rebuilt directly from the original 5.1.0 file rather than partially deleting code from 5.1.1.","Playback, Spectrum analysis, IndexedDB, queue, EQ, themes and the 5.1.0 user-data format remain unchanged."]}
      ]
    },
    "5.1.1":{
      summary:"SPECTRUM ID PATCH (withdrawn) attempted listening-history and renamed-track recovery changes. Its implementation was fully removed in 5.1.2 after existing weekly totals regressed.",
      sections:[{title:"Withdrawn",items:["The timing, calendar ranges, two-generation metadata snapshots and history recovery changes are no longer active features.","5.1.2 preserves this entry only to document why the release was rolled back."]}]
    },
    "5.1.0":{
      summary:"HOTFIX BUILD replaces the opaque white edge overlay with a background-adaptive graduated blur, restores renamed tracks and artwork through stable identity migration, and rebuilds the personal report around a true 2 × 2 favorites matrix, a compact ten-day chart and multiple evidence-based insights.",
      sections:[
        {title:"Adaptive Soft Scroll Edge",items:["Removed the strong glass fill that produced a white rectangular veil. Transparent backdrop blur, a graduated mask and a low-strength contextual tint now dissolve content into its own surface.","The effect spans the complete width of grid-based history dashboards, fixing the missing fade on the right half.","Queue, Sound, Library, Listening History, Settings and both Changelog surfaces use container-matched curvature and activate only after scrolling when content remains in that direction."]},
        {title:"Identity-safe Listening History",items:["History reconciliation now follows Spectrum ID, audioEssenceKey, legacy content keys, embedded identity records, artist aliases and filename-derived titles instead of relying only on the current Artist + Title string.","Before a metadata rescan changes visible tags, any legacy history key is bound to the stable Spectrum ID; the completed scan then updates Title, Artist, Album and Genre without losing listening time.","Artwork recovery uses the same identity resolver, eliminating stale gray covers when the imported file is still available."]},
        {title:"Recent Favorites & Listening Data",items:["Favorite Song, Artist, Album and Genre now form a true 2 × 2 matrix, while Listening Rhythm lives in a separate summary strip.","Favorite answers use larger responsive typography with safe wrapping for long titles.","The line chart now covers ten days, preserves its aspect ratio so axis labels remain readable, and uses a shorter visual height.","Resonance Boost selects the shortest reliable 4, 6, 8, 12 or 16-week evidence window and produces up to five grounded observations across artists, albums, songs, listening-time movement and active weekdays."]}
      ]
    },
    "5.0.0":{
      summary:"NEURAL UPDATE formally introduces GP Neural Engine 1.0 — Resonance Boost, connecting stable track identity, queue context and private listening behavior into Glass Player's first personal insight layer, while iOS 26-inspired soft glass edges refine every major scroll surface.",
      sections:[
        {title:"GP Neural Engine 1.0 — Resonance Boost",items:["Resonance Boost uses Spectrum ID for identity and locally aggregates daily listening time, plays, current metadata and time-of-day distribution.","Recent Favorites summarizes song, artist, album, Genre and listening period. It expands its observation window when evidence is sparse and stays in a learning state if confidence remains insufficient.","Listening Data adds a seven-day listening line, five weekly favorite-artist bars, twelve monthly favorite-artist bars and a readable eight-week insight."]},
        {title:"Liquid Scroll Edges",items:["Queue, Sound, Library, Listening History, Settings and both Changelog modules now use a soft scroll edge effect.","The resting state remains clean. Once scrolling begins, content dissolves through graduated blur and opacity instead of being cut by a hard boundary.","Each edge activates only when more content exists in that direction, avoiding decorative or stacked blur."]},
        {title:"Queue Intelligence",items:["The default queue preserves the real fixed order from track 1 to the end; the current track is no longer rotated into the first row.","Track changes position the current row just below the soft edge while leaving a partially obscured previous row for context.","When Shuffle is active, a newly imported library receives a random starting point instead of always selecting track 1."]},
        {title:"Listening History Identity",items:["A metadata rescan immediately synchronizes historical Title and Artist by Spectrum ID.","History artwork also resolves by Spectrum ID, so superficial metadata edits no longer produce gray covers.","Today, week, month and year ranges now show a green upward or red downward comparison against the preceding equivalent period."]},
        {title:"Performance Contract",items:["Reports aggregate existing local listening seconds without decoding audio or rerunning MFCC, Energy or BPM.","Charts use lightweight SVG and reveal detailed values only on hover; time-of-day evidence is recorded incrementally during normal playback.","IndexedDB analysis cache, Spectrum ID, queue priority, drag behavior, EQ, themes and playback remain compatible."]}
      ]
    },
    "4.4.2":{
      summary:"HOTFIX BUILD adds a full-library current-data rescan. Fresh file metadata replaces stale IndexedDB values under the same Spectrum ID, with clear confirmation, progress and completion dialogs and zero loss of acoustic analysis or listening history.",
      sections:[
        {title:"Added",items:[
          "Settings now includes Rescan All Songs for a controlled refresh of the currently imported library.",
          "A confirmation dialog explains the exact scope, live progress reports completed songs, and the result dialog lists scans, updates, real-Genre matches and failures.",
          "The rescan reads Title, Artist, Album, date and one or more Genre values from MP3 ID3 and FLAC Vorbis Comment metadata."
        ]},
        {title:"Changed",items:[
          "Filename, Title, Artist, Album, date, Genre, duration, artwork, thumbnail, file size and modification time are merged back into the existing track cache.",
          "A real file Genre replaces the visible spectrum-inference result. Files without Genre continue using their existing cached Spectrum inference without decoding again.",
          "Artist changes append to artistAliases under the same Spectrum ID; current genreIds follows the file Genre while canonicalArtistId is preserved."
        ]},
        {title:"Preserved",items:[
          "Spectrum ID, audioEssenceKey, all three audio anchors, FLAC PCM MD5 and legacyContentKeys remain unchanged.",
          "MFCC, Energy, Loudness, BPM, sample rate, channels, waveform, mood, recommendation data and listening history are neither deleted nor recomputed.",
          "At most two songs are scanned concurrently and the library UI commits one consolidated refresh when the batch finishes."
        ]},
        {title:"Fixed",items:[
          "Fixed stale IndexedDB metadata permanently masking a newly edited Genre, Artist or artwork when the same audio matched an existing Spectrum ID.",
          "Changing a folder path, filename or file tags can now be reflected without creating a second song identity or discarding its learned data."
        ]}
      ]
    },
    "4.4.1":{
      summary:"SPECTRUM ID UPDATE formalizes the audio-essence system as GP Spectrum ID 1.0, makes recovery more conservative, reserves stable Artist/Genre/listening-time relationships and completes persistent Custom EQ behavior.",
      sections:[
        {title:"GP Spectrum ID 1.0",items:[
          "gpsid:v1 is derived only from encoded-audio payload length, head/middle/tail SHA-256 anchors and the FLAC PCM MD5 when available.",
          "Filename, Title, Artist, Genre, Album, artwork, padding and modification time never participate in Spectrum ID.",
          "audioEssenceKey remains a compatibility alias while 4.4.0 and legacy content keys migrate without discarding cached analysis."
        ]},
        {title:"Conservative Matching",items:[
          "A complete Spectrum ID match or FLAC PCM MD5 match is accepted as verified evidence.",
          "Anchor recovery now requires an identical payload structure, the middle anchor, and at least one of the head or tail anchors; arbitrary two-of-three voting is removed.",
          "Insufficient evidence creates an unresolved identity instead of merging by title, artist, bitrate, duration or Genre."
        ]},
        {title:"Personal Listening Foundation",items:[
          "track cache adds spectrumId and identityLinks with reserved canonicalArtistId, artistAliases and genreIds relationships.",
          "Listening history now prefers Spectrum ID over artist + title. A legacy history entry migrates when the track next records listening and preserves earlier Artist aliases.",
          "These relationships prepare Favorite Artist and time-based Artist/Genre statistics without adding a visible feature page yet."
        ]},
        {title:"Persistent Custom EQ",items:[
          "Custom is permanently visible in the Equalizer preset row.",
          "Manual changes immediately update an independent customEQGains curve; selecting a built-in preset no longer destroys it.",
          "Selecting Custom restores all seven saved bands, including migration from a 4.4.0 custom eqGains preference."
        ]},
        {title:"Compatibility",items:[
          "GP Spectrum Engine 2.0, Spectrum Algorithm 2.1.0, MFCC, Energy, BPM, Genre and technical metadata behavior remain intact.",
          "IndexedDB advances to database v5 and track cache schema v6 with a Spectrum ID index. Existing records remain append-only.",
          "No Live-versus-studio disambiguation layer is added because those versions do not coexist in the current library; different audio streams still naturally receive different IDs."
        ]}
      ]
    },
    "4.4.0":{
      summary:"RECOG UPDATE introduces GP Recognition Engine 1.0. Songs are now identified by their audio stream rather than filename, Artist, Title, Genre, artwork or modification time, while every existing MFCC, Energy, BPM, waveform, artwork and technical cache remains reusable.",
      sections:[
        {title:"Audio-Essence Identity",items:[
          "audioEssenceKey locates the real encoded-audio payload, then combines its payload length with three independent SHA-256 anchors from the head, middle and tail of the stream.",
          "The anchors exclude ID3, FLAC comments, MP4 metadata, WAV LIST tags and artwork. Renaming files or editing Artist, Title, Genre, Album or artwork therefore leaves the song identity unchanged.",
          "Bitrate, duration, sample rate and channels remain technical evidence but are not unique enough to serve as a primary song identity."
        ]},
        {title:"FLAC Four-Layer Failsafe",items:[
          "FLAC adds the PCM MD5 stored in STREAMINFO as a fourth authoritative signal beyond the three encoded-stream anchors.",
          "Resolution order is complete audioEssenceKey, FLAC PCM MD5, then a two-of-three anchor vote. One abnormal anchor may drift without discarding the original song cache.",
          "All 328 FLAC and 13 MP3 files in the current library passed real-file three-anchor recognition and produced 341 distinct audio identities."
        ]},
        {title:"Container-Aware Boundaries",items:[
          "MP3 skips ID3v2, ID3v1 and APE tags; FLAC skips every metadata block; MP4/M4A uses mdat; WAV uses the data chunk. Ogg/Opus and WMA receive format-specific header handling.",
          "Identity import reads headers plus at most three 64KB payload samples. It does not decode a full track and does not compete with playback initialization.",
          "Unknown containers are marked unreliable instead of presenting a metadata-sensitive fallback as permanent recognition."
        ]},
        {title:"Lossless Cache Migration",items:[
          "IndexedDB advances to database v4 and track cache schema v5 with indexes for audioEssenceKey, all three anchors and FLAC PCM MD5. Old records remain append-only.",
          "On the first 4.4.0 import of an unchanged legacy file, fileIdentity locates its 4.3.1 record and copies MFCC, Energy, Loudness, BPM, sample rate, channels, waveform, artwork and Genre results to the new identity.",
          "Spectrum Algorithm 2.1.0 and feature schema v4 remain unchanged, so identity migration does not request acoustic reanalysis. The old key remains in legacyContentKeys."
        ]},
        {title:"Metadata-Edit Foundation",items:[
          "recognition and legacyContentKeys prepare future verified Genre writes, canonical Artist naming, Title edits and file renames without changing the underlying track identity.",
          "Future metadata may replace visible inferred labels while MFCC, BPM and Energy stay attached to audioEssenceKey for recommendations and similarity.",
          "No player UI, animation, playback behavior or existing Genre/MFCC presentation changes in this release."
        ]}
      ]
    },
    "4.3.1":{
      summary:"HOTFIX BUILD removes the 4.3.0 design that defaulted uncertain tracks to Pop, rebuilds Genre as multi-feature multi-class scoring, and fixes obvious failures such as BEYOND's Glory Days being labeled Pop with Dark · Soft.",
      sections:[
        {title:"Genre Collapse Fix",items:[
          "The default Pop branch is deleted. Every class must earn acoustic or explicit text evidence; insufficient evidence resolves to Mixed instead of a fabricated Pop label.",
          "The classifier preserves class scores, top-versus-runner-up margin, Top 3 results and confidence. Close classes may display a dual label rather than hiding uncertainty.",
          "A fixed regression requires BEYOND / Glory Days to resolve as Rock with Warm · Driving and forbids Pop or Dark · Soft from returning."
        ]},
        {title:"Expanded Acoustic Evidence",items:[
          "Representative MFCC frames increase from 72 to 120 while remaining distributed across the full track and sharing the one Energy/BPM audio decode.",
          "Beyond 13-dimensional MFCC means and deviations, the cache now includes spectral rolloff, bandwidth, zero-crossing rate, low/mid/high energy ratios, spectral flux, crest factor, dynamic range and frame-to-frame MFCC change.",
          "Genre scoring combines Energy, RMS Loudness, BPM, rhythm confidence, MFCC, band distribution, dynamics and spectral change instead of allowing one centroid/flatness threshold to decide a track."
        ]},
        {title:"Multi-Genre Scoring",items:[
          "Pop, Rock, Metal, Electronic, Hip-Hop, R&B/Soul, Jazz, Classical, Ambient, Folk/Country, Soundtrack, Reggae, Blues and Mixed receive independent scores.",
          "Rock emphasizes midrange, dynamics, spectral change, loudness and tempo range; Electronic emphasizes stable rhythm, energy and band structure; dynamic range and rhythm stability better separate Classical from Ambient.",
          "This lightweight implementation does not pretend to be a CNN. It is an explainable scorer suitable for a standalone HTML player, informed by open GTZAN work showing that genre classification requires standardized multi-dimensional acoustic features."
        ]},
        {title:"Offline Artist & Title Knowledge",items:[
          "The offline clue table now includes BEYOND, Wong Ka Kui, Glory Days, Boundless Oceans Vast Skies and more Chinese and international Rock, Metal, Classical, Jazz, Electronic, Hip-Hop, R&B, Ambient and Soundtrack artists.",
          "Explicit clues add strong weight to their class while acoustic scores remain visible. Real file metadata Genre still wins and is never overwritten."
        ]},
        {title:"MFCC Summary Semantics",items:[
          "Dark · Soft-style combinations are removed. Timbre now uses Bright, Warm or Deep, while motion/structure uses Driving, Dynamic, Punchy, Calm, Smooth or Balanced.",
          "Rock and Metal prefer Driving or Dynamic, and the Soft label is deleted entirely. The summary describes sound structure instead of pretending to infer emotion."
        ]},
        {title:"Cache Migration",items:[
          "Spectrum Algorithm advances to 2.1.0 and feature/track cache to schema v4. Incorrect 4.3.0 Genre and missing descriptors receive one corrective analysis.",
          "All corrected descriptors, Top 3 scores, dual labels, summaries and confidence are permanently stored in IndexedDB and are not recomputed on later launches."
        ]}
      ]
    },
    "4.3.0":{
      summary:"SPECTRUM UPDATE advances GP Spectrum Engine to 2.0. Persistent local MFCC timbre analysis now joins Energy, Loudness and BPM to produce compact sound profiles, mood inference and automatic Genre completion.",
      sections:[
        {title:"GP Spectrum Engine 2.0",items:[
          "Feature storage advances to schema v3 and Spectrum Algorithm 2.0.0. Existing Energy/BPM records receive one controlled MFCC upgrade, then restore directly on every later import.",
          "Energy, RMS Loudness, BPM, MFCC, mood, inferred Genre, confidence, Sample Rate, Channels and waveform share the same single AudioBuffer decode.",
          "Analysis still begins after the initial library render and decodes only one track at a time; requestIdleCallback slices computation around available main-thread time."
        ]},
        {title:"MFCC Pipeline",items:[
          "The native pipeline implements a Hann window, 1024-point radix-2 FFT, power spectrum, 40-band Mel filterbank, log-Mel conversion and orthonormal DCT-II to produce 13 MFCC coefficients.",
          "Its structure follows the Mel spectrogram/MFCC sequence documented by librosa and the low-level MFCC statistics used by Essentia MusicExtractor, implemented in dependency-free JavaScript.",
          "Up to 72 representative frames are spread uniformly across the full track. IndexedDB stores 13-dimensional means and standard deviations, valid-frame count, analysis sample rate, FFT size, Mel count, spectral centroid and spectral flatness."
        ]},
        {title:"Mood & Genre Inference",items:[
          "Energy, RMS Loudness, BPM, MFCC statistics, spectral centroid and spectral flatness combine into bright/warm/dark and calm/energetic/intense atmosphere profiles.",
          "Genre inference first checks explicit local artist, title and filename clues, then selects among Pop, Rock, Electronic, Hip-Hop, R&B/Soul, Jazz, Classical, Ambient, Folk/Country and Soundtrack from acoustic features.",
          "Automatic completion runs only when the file has no Genre. Results are marked spectrum-inference with confidence and never overwrite real metadata tags.",
          "This is a deterministic local heuristic rather than an online lookup or pretrained model: it provides reproducible useful grouping without claiming professional classifier accuracy."
        ]},
        {title:"Sound UI",items:[
          "A compact MFCC summary now appears below Energy and BPM, such as Warm · Soft or Bright · Energetic, and switches instantly with interface language.",
          "Missing Genre is filled when analysis completes and is restored before the first library render on a cache hit."
        ]},
        {title:"Persistent & Future-Ready",items:[
          "Both trackFeatures and the complete trackCache preserve MFCC statistics, summary codes, mood, Genre, source, confidence and algorithm version; removing a song does not delete them.",
          "Future preference learning and recommendation revisions can consume cached feature vectors without decoding the library again. Only an explicit Spectrum algorithm-version upgrade triggers one controlled migration.",
          "The fixed 72-frame MFCC ceiling decouples FFT/DCT work from track duration and prevents a return to the unbounded pre-Snow-Leopard initialization path."
        ]}
      ]
    },
    "4.2.1":{
      summary:"HOTFIX BUILD unifies file data, metadata, artwork, technical parameters, waveform, Energy and BPM into one complete IndexedDB song snapshot. The legacy Sound-view decoder is removed, and adaptive accents now remain readable against both the page and glass surfaces.",
      sections:[
        {title:"Complete IndexedDB Song Snapshot",items:[
          "Each permanent contentKey record now stores filename, size, MIME type, modification time, relative path, format, duration, estimated bitrate, title, artist, Genre, original artwork and thumbnail.",
          "The first Spectrum pass adds Sample Rate, Channels, a lightweight 160-point waveform, Energy, Energy dB, BPM, BPM confidence, algorithm version and completion state to the same record.",
          "Track cache schema advances to v2 with an informationComplete marker. Removing a track from the current library still does not delete its permanent IndexedDB information."
        ]},
        {title:"Read Once, Restore Everything",items:[
          "After restart, selecting the same file first resolves fileIdentity/contentKey and restores every visible property before the initial library render.",
          "Existing 4.2.0 trackFeatures records are merged into the primary trackCache on their first hit, completing a compatibility migration without decoding the audio again.",
          "An undetectable BPM no longer invalidates the record: Sample Rate, Channels, Energy and completion state are retained while BPM explicitly reports Not detected."
        ]},
        {title:"Duplicate Decode Removal",items:[
          "The independent AudioContext, full-file arrayBuffer and decodeAudioData queue have been removed from loadWaveformFor(). Opening Sound now only draws cached waveform data and updates text.",
          "GP Spectrum Engine is the sole full-audio decode path; that one pass produces technical parameters, waveform, Energy and BPM together.",
          "Format, duration and bitrate render from the persistent snapshot, while Sample Rate and Channels no longer re-decode when changing tracks or reopening Sound."
        ]},
        {title:"Accent Readability",items:[
          "Adaptive cover-accent minimum contrast increases to 4.5:1 and is checked against both the page background and the composited strong-glass surface.",
          "OKLab cover harmony and the low-chroma cap remain, so readability is achieved through dynamic lightness correction rather than presets or neon saturation.",
          "A roughly 7.5:1 high-contrast guard remains to preserve a defined balance between clarity and visual softness."
        ]},
        {title:"Compatibility",items:[
          "GP Spectrum Engine 1.0 Energy/BPM detection remains unchanged; this hotfix targets persistence completeness, duplicate reads and accent legibility.",
          "Player layout, Glass UI, animation, queue, EQ and existing controls remain unchanged."
        ]}
      ]
    },
    "4.2.0":{
      summary:"SPECTRUM UPDATE introduces GP Spectrum Engine 1.0. Local tracks now receive real Energy and BPM analysis whose results are stored in IndexedDB and restored after restart without decoding the same audio again.",
      sections:[
        {title:"GP Spectrum Engine 1.0",items:[
          "A dedicated acoustic-feature pipeline now supports Energy and BPM, with an algorithm version, completion state and confidence stored against each track contentKey.",
          "Analysis starts only after the imported library has completed its first render and runs strictly one track at a time, preventing simultaneous decodes from recreating initialization stalls and memory spikes.",
          "Each track is bounded to 180 seconds of analysis; long tracks begin at 15 seconds to avoid unusually long silence or fade-ins while keeping the workload finite."
        ]},
        {title:"Energy Detection",items:[
          "Audio is sampled into a 100 Hz time envelope. Multi-channel RMS is measured per block and combined into an overall mean-square energy value.",
          "RMS is converted to dB and mapped to a 0–100 Energy score. The value comes from decoded audio rather than a genre, filename or randomized estimate.",
          "Lightweight waveform peaks from the same pass are reused for the current session, avoiding a second decode for the same track."
        ]},
        {title:"BPM Detection",items:[
          "Positive envelope changes form an onset-flux signal, and normalized autocorrelation searches for the dominant beat period across 60–200 BPM.",
          "Double- and triple-tempo correction reduces 120 or 180 BPM material being reported as a 60 BPM half- or third-time result; BPM confidence is persisted as well.",
          "Tracks with insufficient duration or no stable pulse report Not detected instead of inventing a random BPM."
        ]},
        {title:"Persistent Feature Cache",items:[
          "Energy, source dB, BPM, confidence, sample rate, channel count, algorithm version and completion state are written to the IndexedDB trackFeatures store.",
          "The append-only contentKey identity remains in effect: removing a track from the current library does not delete its analysis, and reselecting the same file after restart restores it directly.",
          "Feature records are restored before the first list render. Cache misses are queued afterward, and a completed track updates only the visible track information card instead of rebuilding the library."
        ]},
        {title:"Sound UI",items:[
          "Energy and BPM rows now appear directly below Genre in the Sound view, with explicit analyzing, unavailable and completed states.",
          "Energy is shown from 0–100 and tempo as an integer BPM, with complete Chinese and English labels."
        ]},
        {title:"Accent Contrast Hotfix",items:[
          "Cover-derived accents still harmonize the actual cover palette with the rendered background, but minimum accent-to-background contrast increases from 2.35 to 3.25.",
          "The maximum contrast guard remains, preventing a return to harsh neon colors while restoring a clear readability floor without substituting any preset accent."
        ]},
        {title:"Scope",items:[
          "MFCC and acoustic-feature recommendations are not included yet. Future MFCC data will use the same persistent trackFeatures contract.",
          "Player layout, Glass UI, animation parameters, queue behavior and playback controls are unchanged by Spectrum Engine 1.0."
        ]}
      ]
    },
    "4.1.2":{
      summary:"HOTFIX BUILD rebuilds Match UI accent to current cover. The accent is no longer forced to high saturation or selected from presets; it is dynamically harmonized from a multi-color cover palette and the actual current background.",
      sections:[
        {title:"Adaptive Accent Harmony",items:[
          "Up to five dominant cover colors are sampled instead of relying on one top bucket, reducing errors caused by a large flat background in the artwork.",
          "Colors are converted to perceptual OKLab and combined through rank and useful-chroma weighting, preserving the unique hue relationships of each cover.",
          "The algorithm reads the currently rendered background-color and blends it with the cover center in OKLab, producing coordinated but distinct results for light, dark and automatic themes.",
          "Only perceptual chroma is capped. No preset accent replaces the result, so neutral covers remain neutral and colorful covers retain their own softened hue."
        ]},
        {title:"Contrast & Comfort",items:[
          "Real relative luminance measures accent-to-background contrast; insufficient results move progressively along the OKLab lightness axis until the visibility threshold is met.",
          "Highly saturated red, blue, yellow and green artwork keeps its source hue while losing the neon appearance across controls, glow and version labels.",
          "Black or white foreground is selected using WCAG contrast rather than a fixed brightness cutoff."
        ]},
        {title:"Compatibility",items:[
          "Manual Accent Color presets remain unchanged. The new algorithm runs only while Match UI accent to current cover is enabled.",
          "Artwork, background modes, Glass UI, animation and the GP Core 2.0 cache pipeline remain unchanged."
        ]}
      ]
    },
    "4.1.1":{
      summary:"HOTFIX BUILD formally assigns new engine versions to the Snow Leopard architecture: GP Core 2.0 and GP Motion Engine 1.1. Current build identity, runtime metadata and both changelog languages now use the same definitions.",
      sections:[
        {title:"GP Core 2.0",items:[
          "The append-only IndexedDB library cache, bounded import pipeline, two-level cache recovery and single-render commit introduced in 4.1.0 are now formally defined as GP Core 2.0.",
          "Core 2.0 owns track identity, metadata, artwork thumbnails, persistent cache and import scheduling while audio remains supplied by user-authorized local files.",
          "The Storage Adapter contract remains stable for a future Electron Lake transition from IndexedDB to SQLite."
        ]},
        {title:"GP Motion Engine 1.1",items:[
          "Motion Engine advances to 1.1, confirming that Glass selectors, queue dragging, the record, Disk Reader and settings switches remain compatible with the single-render lifecycle.",
          "Motion 1.1 does not redesign the visual language; it is the Gen 3 motion system compatibility revision for the GP Core 2.0 data flow.",
          "CSS, animation timing, responsive layout and interaction feedback retain the Snow Leopard Update visual result."
        ]},
        {title:"Build Identity",items:[
          "The current release is Glass Player 4.1.1 and the build name is HOTFIX BUILD.",
          "The build card, window.GP.engines, Chinese and English release notes, and TXT export title now use the same engine numbering.",
          "4.1.0 SNOW LEOPARD UPDATE remains available as the full architecture release in changelog history."
        ]}
      ]
    },
    "4.1.0":{
      summary:"SNOW LEOPARD UPDATE focuses on internal efficiency rather than adding another visible page. It rewrites local-library import, caching and rendering so that track information and artwork enter an append-only IndexedDB cache, repeated folder imports recover cached data after restart, and each file batch commits the complete list only once.",
      sections:[
        {title:"Architecture — IndexedDB Becomes the Import Backbone",items:[
          "The IndexedDB boundary reserved in 4.0.0 Beta is now connected to the real import path through a new trackCache store and schema v3.",
          "trackCache uses contentKey as a permanent primary key and stores file identity, metadata, duration, Genre, original artwork Blob, a 192px thumbnail Blob and cache time.",
          "The cache is append-only. Removing a track from the current library releases session URLs but never deletes its persistent information.",
          "The database facade intentionally exposes cache reads and addTrackCache without a player-facing track-cache deletion method."
        ]},
        {title:"Two-Level Cache — Fast Recovery After Restart",items:[
          "Level one combines file size, modified time, type and folder-relative path into fileIdentity, allowing the same folder to hit cache without reading audio bytes.",
          "If identity changes, level two reads only 64KB from the beginning, middle and end to calculate a SHA-256 contentKey and recover cache by audio content.",
          "A hit restores title, artist, duration, Genre, artwork and thumbnail without repeating ID3, FLAC or MP4 parsing.",
          "Only track information and images are cached. Audio files are not copied, so users still reselect their local folder after refresh or restart."
        ]},
        {title:"Import Pipeline — Bounded Work",items:[
          "File identity and fingerprint work is limited to four concurrent tasks; metadata, artwork and Genre parsing is limited to two tracks.",
          "Temporary Audio probes pause, remove src and reload immediately after metadata, failure or timeout so their media resources can be released.",
          "M4A / MP4 artwork parsing no longer reads the full media file. It scans top-level Atom headers, locates moov and reads at most a 32MB metadata box.",
          "One unsupported file falls back to filename metadata without stopping the batch or reprocessing completed tracks."
        ]},
        {title:"Rendering Complexity — Removing Initialization O(n²)",items:[
          "The old path rebuilt both full lists after every duration result and every artwork result, producing roughly 2n O(n) list generations for n tracks.",
          "4.1.0 finishes the bounded background batch first and then commits state once, so every imported batch causes exactly one full-library render.",
          "Parsing remains O(n), render-commit count becomes O(1), and the necessary final creation of n visible rows remains honestly O(n).",
          "GP.performance.lastImport records cache hits, misses, writes, duplicates, render commits and duration for direct verification."
        ]},
        {title:"Artwork & Memory",items:[
          "Original artwork is cached once for the record and static-cover views, while a separate 192×192 WebP thumbnail serves the library, queue and history.",
          "Small rows no longer ask Edge to decode full-resolution artwork; thumbnails use lazy loading and asynchronous decoding.",
          "A repeated import restores both Blobs from IndexedDB instead of scanning audio or regenerating the thumbnail.",
          "Session audio, cover and thumbnail URLs are revoked when a track leaves the current library, while persistent cache remains."
        ]},
        {title:"On-Demand Audio Analysis",items:[
          "Loading a track no longer immediately reads and decodes the full audio solely for loudness and channel information.",
          "Analysis starts only when Sound is opened and runs through one sequential queue; stale fast-switch requests exit before heavy work.",
          "The redundant full ArrayBuffer copy before decodeAudioData has been removed."
        ]},
        {title:"Compatibility & Storage Rules",items:[
          "Glass UI, motion, playback queue, themes, Dual Deck, EQ and Crossfade retain their existing interaction behavior.",
          "Removing tracks or importing a smaller folder never clears historical track cache. Only explicit Edge site-data clearing or unavailable IndexedDB removes it.",
          "The same Storage Adapter boundary remains ready for Electron Lake to replace IndexedDB with SQLite without rewriting the upper import flow."
        ]}
      ]
    },
    "4.0.0 Beta":{
      summary:"The first engineering blueprint for GP Neural. Gen 4 begins the move from playing and presenting music to understanding it. This Beta establishes portable, cacheable and testable foundations while preserving the current player UI, motion, queue behavior and interaction feel.",
      sections:[
        {title:"Beta Mission — From Playback to Understanding",items:[
          "GP Neural is the central direction of Glass Player Gen 4: measurable audio features will replace unsupported random assumptions in similarity, clustering and recommendation decisions.",
          "The first phase establishes architecture and data contracts without exposing unfinished analysis results or allowing experimental signals to degrade the existing recommendation experience.",
          "4.0.0 Beta follows a Zero-Visual-Change contract. Apart from version information and release notes, the 3.5.3 DOM, CSS, layout, themes, motion, queue and playback behavior remain intact.",
          "Gen 4 continues on the browser-based Harmonic Lake architecture. It prepares for Electron Lake without starting a high-risk full rewrite."
        ]},
        {title:"Harmonic Lake — Gen 4 Module Boundaries",items:[
          "/src/core/audio.js is a compatibility bridge for the existing dual-deck runtime, Web Audio chain, EQ, crossfade, playback state and queue calls.",
          "/src/core/database.js is the shared data-access facade, allowing upper layers to request records without depending on IndexedDB syntax.",
          "/src/core/analyzer.js defines the cache-first GP Neural entry point, feature-record schema and analysis version contract for later audio computation.",
          "/src/storage/indexeddb.js owns local browser persistence. /src/ui/galaxy.js and /src/ui/timeline.js currently expose module boundaries only and create no new visible UI.",
          "The split is designed to isolate audio, analysis, storage and future visualizations so that one subsystem can evolve without destabilizing the entire player."
        ]},
        {title:"IndexedDB — Local Data Foundation",items:[
          "The database is lazy-loaded and does not open during initial page startup. A connection is created only when a future module actually requests persistent data.",
          "trackFeatures uses contentKey to identify audio and is designed to store metadata, MFCC, Energy, BPM, analysis time and schemaVersion for cache reuse.",
          "behaviorEvents reserves local events such as completion, skipping, replay and queue actions; userModel stores aggregated preferences instead of an unbounded raw-event history.",
          "recommendations reserves reproducible snapshots with generation time and model version, making future results inspectable instead of inexplicably random on every refresh.",
          "Songs, audio features and listening behavior remain on the local device. This Beta does not upload them."
        ]},
        {title:"Analysis Pipeline — Planned Processing Flow",items:[
          "The target flow is import → stable contentKey → cache lookup → metadata read → required audio decode → Energy / BPM / MFCC analysis → IndexedDB save → recommendation and visualization access.",
          "A valid cache hit skips repeated decoding and computation. Missing records or schema-version changes trigger a controlled reanalysis.",
          "Analysis will be separated from first-play readiness: tracks should become visible, searchable and playable before background jobs progressively complete their features.",
          "Future scheduling will cap concurrent analyses, release AudioBuffers promptly and yield between tasks to reduce Edge main-thread stalls and peak memory use.",
          "An unsupported or damaged track must not block the full import batch. Metadata success and feature-analysis success will remain separate states."
        ]},
        {title:"MFCC + Energy + BPM — The Three Core Signals",items:[
          "Energy represents loudness, density and dynamic intensity. It helps separate calm and high-impact material but is not treated as a simple volume control.",
          "BPM represents dominant tempo and requires confidence plus half-time / double-time correction so related 70 BPM and 140 BPM rhythms are not separated incorrectly.",
          "MFCC represents spectral envelope and timbral structure for measuring listening-distance between tracks; it is not a direct genre-label generator.",
          "The three feature families will be normalized before becoming a similarity vector so that one BPM or loudness value cannot dominate every result.",
          "Every record carries an analysis version, enabling selective recomputation after algorithm upgrades without silently mixing incompatible data."
        ]},
        {title:"User Model & Recommendations — Planned Direction",items:[
          "The planned data flow is track features + local behavior → user model → recommendation candidates → Daily Mix and weighted-shuffle improvements.",
          "Completion, intentional replay and queue addition can provide positive signals. A quick skip remains a weak negative signal so one accidental action cannot permanently suppress a track.",
          "Daily Mix will favor coherent timbre, Energy and Tempo while reserving limited exploration slots to prevent the recommendation space from collapsing.",
          "Shuffle remains available but evolves into a choice constrained by the current track, user preferences and recent-repeat penalties.",
          "The manual queue always retains highest priority. GP Neural must never reorder an explicitly arranged next-up sequence."
        ]},
        {title:"Performance & Cache Strategy — Outlook",items:[
          "Analyze the same audio once is the primary rule. Stable fingerprints, cached features and schema versions directly reduce work on repeated library imports.",
          "Progressive scheduling will prioritize the current and next tracks, processing the rest during idle opportunities rather than monopolizing the CPU.",
          "Memory limits will cap simultaneous decode buffers and release large objects after analysis, retaining only compact feature vectors and necessary statistics.",
          "Galaxy and Timeline will consume prepared coordinates or summaries instead of recomputing audio distances every frame; fast pointer motion will not force expensive detail rendering.",
          "Performance gains may not come from removing motion, weakening interaction feedback or reducing the established visual hierarchy. Smooth user experience remains an acceptance requirement."
        ]},
        {title:"Electron Lake Readiness — Gen 5+",items:[
          "A future desktop build can replace storage/indexeddb.js with storage/sqlite.js while preserving the core/database.js interface, leaving Analyzer and UI unaware of the storage-engine change.",
          "Electron Lake targets EXE delivery, SQLite and more reliable background analysis, but the migration belongs to Gen 5+ and is not claimed as a Beta capability.",
          "Validating schemas, cache rules and module responsibilities in Harmonic Lake reduces the risk of changing UI, algorithms and storage simultaneously during the desktop transition."
        ]},
        {title:"Beta Scope — Implemented and Not Yet Implemented",items:[
          "Implemented in this Beta: Core / UI / Storage contracts, the Audio Runtime compatibility bridge, a lazy IndexedDB schema, the feature-record format and the matching physical /src scaffold.",
          "Not yet implemented: real MFCC, Energy or BPM computation; import-time cache hits; the user model; neural recommendations; Music Galaxy; Music Time Machine; Electron; and SQLite.",
          "Planned items remain explicit roadmap work rather than placeholder APIs presented as completed features. Each must pass correctness, performance and UI-regression checks before release.",
          "The Beta succeeds by making future Neural work possible without breaking the mature player experience, not by making the interface merely look newer."
        ]}
      ]
    },
    "GP Gen 4 Pre-Release Update":{
      summary:"A complete retrospective before Gen 4. The first three Glass Player generations are not replacement products; they are a continuous progression from a reliable local core, to a fused listening experience, to a complete design language. GP Core, GP Fusion and GP Motion now form Harmonic Lake together.",
      sections:[
        {title:"Why This Retrospective",items:[
          "Version numbers record changes; Generations record stages where the product itself gains a new class of capability. This retrospective turns the 1.x–3.x feature history into a clear product narrative.",
          "Gen 1 asked whether a local player could work reliably. Gen 2 asked whether separate playback capabilities could become one continuous experience. Gen 3 asked whether every screen and interaction could speak one design language.",
          "3.5.3 FINAL HOTFIX RELEASE closes the 3.x line and establishes a stable baseline for playback, immersive features and the Motion design system.",
          "The earlier engines are not removed in Gen 4. GP Neural adds a fourth layer for music understanding, caching and recommendations."
        ]},
        {title:"Glass Player Gen 1 — Foundation Generation",items:[
          "Built the foundation of local music experience.",
          "Gen 1 began with the essential local path: import files, identify tracks, display information, search the library, control playback and keep content on the user device.",
          "Playback established play / pause, seeking, previous / next, volume and state. Music Library turned disconnected files into a browsable collection.",
          "Metadata and artwork promoted filenames into recognizable titles, artists and albums. Search removed the need to manually scan the library.",
          "Basic Glass UI introduced translucent surfaces, soft depth and cover-driven ambience, creating the visual origin of the later Glass language.",
          "The value of this generation was a trustworthy minimum loop: after importing a track, the user could find it, understand it and play it reliably."
        ]},
        {title:"GP Core 1.0 — The Harmonic Lake Foundation",items:[
          "1.x introduced GP Core 1.0 and defined the responsibilities of the player core and its browser-local operating model. Harmonic Lake became the architecture name.",
          "GP Core owned the basic data flow between track objects, playback state, library, metadata and interface without tying playback to one specific screen.",
          "Core versions advance for architectural changes in responsibilities, runtime model or critical data flow, not for routine UI fixes or individual features.",
          "Gen 1 also exposed the next limitation: audio effects, queueing, statistics and recommendations were useful but still behaved like separate islands."
        ]},
        {title:"Glass Player Gen 2 — Experience Generation",items:[
          "Transformed playback into an immersive experience.",
          "Web Audio expanded playback into a controllable signal chain. EQ, Spectrum and Crossfade began to shape listening and transitions directly.",
          "Dual Deck playback prepared adjacent tracks and enabled smoother handoffs while reducing abrupt stop-and-switch behavior.",
          "Queue and Mini Player connected what is playing now, what plays next and how playback remains controllable away from the main view.",
          "Listening Statistics converted duration, counts and history into personal records; Recommendations began organizing future tracks from local behavior.",
          "Sleep Timer, Daily Mix and playback modes helped turn the player from a utility into an environment designed for longer listening sessions."
        ]},
        {title:"GP Fusion Engine 1.0 — Fusing the Journey",items:[
          "2.x introduced GP Fusion Engine 1.0. Fusion meant more than placing features together: audio, queue, transitions, statistics and recommendations began sharing one coherent state.",
          "One playback action could update the active track, queue position, listening record and recommendation signal; one transition coordinated both Decks, Crossfade and UI feedback.",
          "Manual queue intent evolved toward the highest playback priority, while the selected playback mode resumed after that queue completed.",
          "Gen 2 solved fragmented listening, but rapid growth exposed inconsistent selectors, motion, shadows, responsive behavior and state feedback across screens."
        ]},
        {title:"Glass Player Gen 3 — Design Generation",items:[
          "Established the complete Glass design language.",
          "Glass UI System organized blur, glow, radius, shadows, depth and Accent Color into a consistent visual system instead of isolated effects.",
          "Animations and micro-interactions connected selectors, queue drag, switches, controls, the record and Disk Reader so state no longer changed as an unexplained flash.",
          "Dynamic Themes integrated Color Blob, Blurred Cover and cover-derived color while resolving readability and manual-accent conflicts.",
          "Responsive Layouts kept the complete player usable in full-screen Edge, normal windows and reduced windows without depending on 90% browser zoom.",
          "Localization and product polish completed Chinese / English coverage, typography, weight controls, changelog export, the build card and a long tail of interaction fixes."
        ]},
        {title:"GP Motion Engine 1.0 — Interaction as a System",items:[
          "3.x introduced GP Motion Engine 1.0 and promoted animation from decoration to state communication: selectors show where a choice moved, and drag feedback shows where a track will land.",
          "A shared stretch → slide → settle motion language reached the sidebar, segmented controls and changelog, with restrained shadow and glass feedback during travel.",
          "Queue dragging gained a dedicated handle, rounded lifted card, animated space-making and settle feedback. Record pause preserves its angle while Disk Reader follows real playback state.",
          "Playback controls synchronize against actual audio events, preventing rapid input from leaving a playing icon attached to stopped audio.",
          "The Gen 3 achievement is not simply more animation; it is consistent rhythm, weight, depth and causality across interactive surfaces."
        ]},
        {title:"Three Generations, One Product",items:[
          "Gen 1 / GP Core 1.0 supplies the reliable local-music core; Gen 2 / GP Fusion Engine 1.0 connects the listening journey; Gen 3 / GP Motion Engine 1.0 unifies visible and felt interaction.",
          "Core defines how the player works, Fusion defines how capabilities cooperate, and Motion defines how that cooperation is perceived and understood.",
          "All three run together in Harmonic Lake: Core is the foundation, Fusion the connection layer and Motion the experience layer.",
          "A new Generation does not erase the previous one. GP Neural consumes tracks from Core, behavior from Fusion and protects the experience boundaries established by Motion."
        ]},
        {title:"Handoff to Gen 4 — GP Neural",items:[
          "The first three generations solved what to play and how to play it well. Gen 4 begins addressing why tracks sound similar and what the user may want next.",
          "MFCC, Energy and BPM will create comparable local track features, while behavior adds personal preference; recommendations require both sources.",
          "Feature results must be cached in IndexedDB so that each library import does not decode the entire collection again. Performance, memory and main-thread responsiveness become core Gen 4 metrics.",
          "Music Galaxy, Music Time Machine and more coherent Daily Mixes are future expressions of GP Neural, released only after features, caching and performance are trustworthy.",
          "The retrospective ends here. 4.0.0 Beta continues the same product line while refusing to trade away the mature Gen 3 UI for a foundation update."
        ]}
      ]
    }
  };

  const escapeHTML = (value) => String(value).replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[ch]);
  const verticalGliderTimers=new WeakMap();
  function settleVerticalGlider(host,cssVariable,animate){
    (verticalGliderTimers.get(host)||[]).forEach(clearTimeout);
    if(!animate){host.style.setProperty(cssVariable,"1");verticalGliderTimers.set(host,[]);return;}
    // Position and size use independent interpolation, avoiding transform restarts.
    host.style.setProperty(cssVariable,"1.028 1.052");
    const timers=[
      setTimeout(()=>host.style.setProperty(cssVariable,"1.012 1.018"),185),
      setTimeout(()=>host.style.setProperty(cssVariable,"1"),315)
    ];
    verticalGliderTimers.set(host,timers);
  }
  function updateReleaseGlider(animate=true){
    const list=$("#releaseIndex"),active=list?.querySelector(".release-button.active");if(!list||!active)return;
    let glider=list.querySelector(":scope>.release-glider");if(!glider){glider=document.createElement("div");glider.className="release-glider";list.prepend(glider);}
    const x=active.offsetLeft,y=active.offsetTop,w=active.offsetWidth,h=active.offsetHeight;
    if(!w||!h){list.classList.remove("release-glider-ready");return;}
    const oldY=Number(glider.dataset.y||y);
    if(!animate)glider.classList.add("release-glider-no-motion");
    const oldX=Number(glider.dataset.x||x),oldW=Number(glider.dataset.w||w),oldH=Number(glider.dataset.h||h);
    glider.style.width=`${w}px`;glider.style.height=`${h}px`;glider.style.transform=`translate3d(${x}px,${y}px,0)`;
    glider.classList.remove("release-glider-stretch");
    // Changelog uses position-only motion. Scaling changed its visible bounds
    // and made upward/downward travel appear to overshoot the selected row.
    settleVerticalGlider(glider,"--release-glider-scale",false);
    if(animate&&Math.abs(oldY-y)>.5){
      glider.style.willChange="transform";
      const motion=glider.animate([
        {transform:`translate3d(${oldX}px,${oldY}px,0) scale(${oldW/w},${oldH/h})`},
        {transform:`translate3d(${x}px,${y}px,0) scale(1)`}
      ],{duration:400,easing:"cubic-bezier(.2,.82,.2,1)"});
      motion.onfinish=motion.oncancel=()=>{glider.style.willChange="auto";};
    }
    glider.dataset.x=x;glider.dataset.y=y;glider.dataset.w=w;glider.dataset.h=h;list.classList.add("release-glider-ready");
    if(!animate)requestAnimationFrame(()=>glider.classList.remove("release-glider-no-motion"));
  }
  /* Motion Engine 3.2 sector primitive: fade out, expose the real background
     for a short beat, then fade the committed destination in. */
  const gpSectorMotionStates=new WeakMap();
  function transitionMotionSector(host,getCurrent,commit,animate=true){
    if(!host||typeof commit!=="function")return;
    if(!animate||matchMedia("(prefers-reduced-motion: reduce)").matches){
      const incoming=commit();incoming?.classList.remove("gp-sector-exit","gp-sector-enter");return;
    }
    let state=gpSectorMotionStates.get(host);
    if(!state){state={phase:"idle",pending:null,timer:0,settleTimer:0};gpSectorMotionStates.set(host,state);}
    state.pending={getCurrent,commit};
    if(state.phase!=="idle")return;
    const run=()=>{
      const task=state.pending;if(!task){state.phase="idle";return;}
      state.pending=null;
      const outgoing=task.getCurrent?.();state.phase="exit";
      outgoing?.classList.remove("gp-sector-enter");
      outgoing?.classList.add("gp-motion-stable","gp-sector-exit");
      clearTimeout(state.timer);clearTimeout(state.settleTimer);
      state.timer=setTimeout(()=>{
        outgoing?.classList.remove("gp-sector-exit");
        const incoming=task.commit();
        if(!incoming){state.phase="idle";if(state.pending)run();return;}
        incoming.classList.add("gp-motion-stable","gp-sector-gap");state.phase="gap";
        state.timer=setTimeout(()=>{
          incoming.classList.remove("gp-sector-gap");incoming.classList.add("gp-sector-enter");state.phase="enter";
          state.settleTimer=setTimeout(()=>{
            incoming.style.willChange="opacity";incoming.classList.remove("gp-sector-enter");
            requestAnimationFrame(()=>incoming.style.removeProperty("will-change"));
            state.phase="idle";if(state.pending)run();
          },155);
        },42);
      },130);
    };
    run();
  }
  function selectRelease(index,animate=true){
    const release = RELEASES[index] || RELEASES[1];
    $$(".release-button").forEach((button, i) => button.classList.toggle("active", i === index));
    const english=uiLanguage==="en";
    const englishDetail=english?RELEASE_EN_DETAIL[release.version]:null;
    const displaySummary=english?(englishDetail?.summary||RELEASE_EN[release.version]||"Maintenance and interface improvements."):release.summary;
    const displaySections=english?(englishDetail?.sections||[{title:"Changes",items:[RELEASE_EN[release.version]||"Maintenance and interface improvements."]}]):release.sections;
    const sections = displaySections.map(section => `
      <section class="release-section">
        <h3>${escapeHTML(section.title)}</h3>
        <ul>${section.items.map(item => `<li>${escapeHTML(item)}</li>`).join("")}</ul>
      </section>`).join("");
    const detail=$("#releaseDetail");
    const commit=()=>{detail.innerHTML = `
      <div class="release-kicker">${release.kind === "ideas" ? "IDEA BACKLOG" : "RELEASE NOTES"}</div>
      <div class="release-title-row">
        <h2 class="release-title">${escapeHTML(release.version)}</h2>
        <time class="release-date">${escapeHTML(english&&release.date==="待定"?"TBD":release.date)}</time>
      </div>
      <p class="release-summary">${escapeHTML(displaySummary)}</p>
      ${sections}`;
    detail.scrollTop = 0;return detail;};
    transitionMotionSector(detail,()=>detail,commit,animate);
    requestAnimationFrame(()=>updateReleaseGlider(animate));
  }
  function renderChangelog(){
    const index = $("#releaseIndex");
    index.innerHTML = `<div class="release-index-label">${tr("选择版本","Select Version")}</div>` + RELEASES.map((release, i) => `
      <button class="release-button ripple-target" data-release-index="${i}">
        <strong>${escapeHTML(release.version)}</strong><time>${escapeHTML(uiLanguage==="en"&&release.date==="待定"?"TBD":release.date)}</time>
      </button>`).join("");
    if(!index.dataset.wired){index.addEventListener("click", e => {const button = e.target.closest(".release-button");if(button) selectRelease(Number(button.dataset.releaseIndex),true);});index.dataset.wired="1";}
    selectRelease(1,false);
  }
  function buildChangelogText(){
    const english=uiLanguage==="en";
    const lines=[`Glass Player ${english?"Complete Changelog":"完整更新日志"}`,`${english?"Current Version":"当前版本"}: 6.3.0 — HARMONIC UPDATE`,""];
    RELEASES.forEach(release=>{
      const date=english&&release.date==="待定"?"TBD":release.date;
      const englishDetail=english?RELEASE_EN_DETAIL[release.version]:null;
      const summary=english?(englishDetail?.summary||RELEASE_EN[release.version]||"Maintenance and interface improvements."):release.summary;
      const sections=english?(englishDetail?.sections||[{title:"Changes",items:[RELEASE_EN[release.version]||"Maintenance and interface improvements."]}]):release.sections;
      lines.push(`## ${release.version} (${date})`);
      lines.push(summary,"");
      sections.forEach(section=>{lines.push(`### ${section.title}`);section.items.forEach(item=>lines.push(`- ${item}`));lines.push("");});
    });
    return lines.join("\r\n").trim()+"\r\n";
  }
  function exportChangelog(){
    const blob=new Blob(["\uFEFF",buildChangelogText()],{type:"text/plain;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download="Glass Player Changelog 6.3.0 HARMONIC UPDATE.txt";document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),500);
    showToast(tr("完整更新日志已导出","Complete changelog exported"));
  }
  $("#exportChangelogBtn").addEventListener("click",exportChangelog);

  /* ================= glow feedback ================= */
  const heldPressTargets=new Map();
  const pressReleaseTimers=new WeakMap();
  function releaseHeldPress(pointerId){
    const el=heldPressTargets.get(pointerId);if(!el)return;heldPressTargets.delete(pointerId);
    el.classList.remove("gp-press-held","gp-press-release");void el.offsetWidth;el.classList.add("gp-press-release");
    clearTimeout(pressReleaseTimers.get(el));
    pressReleaseTimers.set(el,setTimeout(()=>{el.classList.remove("gp-press-release");pressReleaseTimers.delete(el);},230));
  }
  document.addEventListener("pointerdown",event=>{
    const el=event.target.closest("button,.ripple-target");if(!el||el.matches(":disabled"))return;
    clearTimeout(pressReleaseTimers.get(el));el.classList.remove("glow-pulse","gp-press-release");el.classList.add("gp-press-held");
    heldPressTargets.set(event.pointerId,el);
  },true);
  window.addEventListener("pointerup",event=>releaseHeldPress(event.pointerId));
  window.addEventListener("pointercancel",event=>releaseHeldPress(event.pointerId));
  /* ================= pause background work when tab is hidden ================= */
  document.addEventListener("visibilitychange", () => {
    document.body.classList.toggle("tab-hidden", document.hidden);
    if(!document.hidden && bgMode==="color" && playlist[currentIndex]?.coverUrl) startCoverColorMotion();
  });

  /* ================= sidebar navigation ================= */
  function updateNavGlider(animate=true){
    const sidebar=$(".sidebar"),active=sidebar?.querySelector(".nav-item.active");if(!sidebar||!active)return;
    const x=active.offsetLeft,y=active.offsetTop,w=active.offsetWidth,h=active.offsetHeight;
    if(!w||!h){sidebar.classList.remove("nav-glider-ready");return;}
    let glider=sidebar.querySelector(":scope>.nav-glider");
    if(!glider){glider=document.createElement("div");glider.className="nav-glider";sidebar.prepend(glider);}
    const oldX=Number(glider.dataset.x||x),oldY=Number(glider.dataset.y||y),oldW=Number(glider.dataset.w||w),oldH=Number(glider.dataset.h||h);
    glider.style.width=`${w}px`;glider.style.height=`${h}px`;glider.style.transform=`translate3d(${x}px,${y}px,0)`;
    if(animate&&(Math.abs(oldY-y)>.5||Math.abs(oldX-x)>.5)){
      glider.getAnimations().forEach(animation=>animation.cancel());
      glider.style.willChange="transform";
      const motion=glider.animate([
        {transform:`translate3d(${oldX}px,${oldY}px,0) scale(${oldW/w},${oldH/h})`},
        {transform:`translate3d(${oldX+(x-oldX)*.62}px,${oldY+(y-oldY)*.62}px,0) scale(1.018,1.028)`,offset:.58},
        {transform:`translate3d(${x}px,${y}px,0) scale(1)`}
      ],{duration:420,easing:"cubic-bezier(.2,.82,.2,1)"});
      motion.onfinish=motion.oncancel=()=>{glider.style.willChange="auto";};
    }
    glider.dataset.x=x;glider.dataset.y=y;glider.dataset.w=w;glider.dataset.h=h;
    sidebar.classList.add("nav-glider-ready");
  }
  /* Shared semantic micro-interaction trigger. Hover requires a deliberate
     300 ms dwell; click always restarts the complete motion immediately. */
  function replayMicroMotion(element,className,duration=400){
    if(!element||matchMedia("(prefers-reduced-motion: reduce)").matches)return;
    element.classList.remove(className);void element.offsetWidth;element.classList.add(className);
    clearTimeout(element._gpMicroResetTimer);
    element._gpMicroResetTimer=setTimeout(()=>element.classList.remove(className),duration+40);
  }
  function bindMicroMotion(element,className,duration=400){
    if(!element)return;
    element.addEventListener("pointerenter",()=>{
      clearTimeout(element._gpMicroHoverTimer);
      element._gpMicroHoverTimer=setTimeout(()=>{element._gpMicroHoverTimer=0;replayMicroMotion(element,className,duration);},300);
    });
    element.addEventListener("pointerleave",()=>{clearTimeout(element._gpMicroHoverTimer);element._gpMicroHoverTimer=0;});
    element.addEventListener("click",()=>{clearTimeout(element._gpMicroHoverTimer);element._gpMicroHoverTimer=0;replayMicroMotion(element,className,duration);});
  }
  function bindImmediateMotion(element,className,duration=300){
    if(!element)return;
    element.addEventListener("pointerdown",event=>{if(event.button===0)replayMicroMotion(element,className,duration);});
  }
  function playSidebarIconMotion(btn){
    if(!btn||matchMedia("(prefers-reduced-motion: reduce)").matches)return;
    /* CSS keyframes are the compatibility source of truth. Removing and
       re-adding this class restarts hover/click motion without SVG WAAPI. */
    btn.classList.remove("icon-motion-run");
    void btn.offsetWidth;
    btn.classList.add("icon-motion-run");
    clearTimeout(btn._iconMotionTimer);
    const resetAfter=620;
    btn._iconMotionTimer=setTimeout(()=>btn.classList.remove("icon-motion-run"),resetAfter);
  }
  const GP_VIEW_EXIT_MS=137,GP_VIEW_GAP_MS=46,GP_VIEW_ENTER_MS=166;
  let gpViewPhase="idle",gpPendingView=null,gpViewExitTimer=0,gpViewEnterTimer=0,gpViewTransitionToken=0;
  function refreshPrimaryViewLayout(viewName){
    requestAnimationFrame(()=>{
      fitActiveView($(`.view[data-view="${viewName}"]`));updateAllGliders(false);updateReleaseGlider(false);updateNavGlider(true);refreshScrollEdgeFrames();updateAdaptiveTextColors();updateContextualControlColors();
      if(viewName==="history")requestAnimationFrame(()=>{scheduleHistoryRender();refreshScrollEdgeFrames();});
      if(viewName==="player")requestAnimationFrame(refreshNowTitleMarquee);
    });
  }
  function switchPrimaryView(viewName){
    const current=$(".view.active"),requested=$(`.view[data-view="${viewName}"]`);
    if(!requested||!current||requested===current)return false;
    gpPendingView=viewName;
    if(matchMedia("(prefers-reduced-motion: reduce)").matches){
      clearTimeout(gpViewExitTimer);clearTimeout(gpViewEnterTimer);gpViewPhase="idle";
      $$(".view").forEach(view=>{view.classList.remove("active","gp-view-exit","gp-view-enter");view.style.removeProperty("will-change");});
      requested.classList.add("active");refreshPrimaryViewLayout(viewName);return true;
    }
    /* Fade the complete outgoing view to the actual app background, hold that
       background briefly, then commit and fade in the destination. */
    if(gpViewPhase==="exit"||gpViewPhase==="enter")return true;
    const transitionToken=++gpViewTransitionToken;
    const destination=$(`.view[data-view="${gpPendingView}"]`)||current;
    gpViewPhase="exit";
    current.classList.remove("gp-view-enter");current.classList.add("gp-view-exit");
    clearTimeout(gpViewExitTimer);clearTimeout(gpViewEnterTimer);
    gpViewExitTimer=setTimeout(()=>{
      if(transitionToken!==gpViewTransitionToken)return;
      current.classList.remove("active","gp-view-exit");gpViewPhase="gap";
      gpViewEnterTimer=setTimeout(()=>{
        if(transitionToken!==gpViewTransitionToken)return;
        destination.style.opacity="0";destination.classList.add("active");fitActiveView(destination);updateAllGliders(false);updateReleaseGlider(false);void destination.offsetWidth;
        destination.classList.add("gp-view-enter");destination.style.removeProperty("opacity");gpViewPhase="enter";refreshPrimaryViewLayout(destination.dataset.view);
        gpViewEnterTimer=setTimeout(()=>{
          if(transitionToken!==gpViewTransitionToken)return;
          destination.classList.remove("gp-view-enter");destination.style.removeProperty("will-change");
          $$(".view").forEach(view=>{if(view!==destination)view.classList.remove("active","gp-view-overlay","gp-view-enter","gp-view-exit");});
          gpViewPhase="idle";const latest=gpPendingView;if(latest&&latest!==destination.dataset.view)switchPrimaryView(latest);
        },GP_VIEW_ENTER_MS+24);
      },GP_VIEW_GAP_MS);
    },GP_VIEW_EXIT_MS+8);
    return true;
  }
  function mountPrimaryNavButton(btn){
    if(!btn||btn.dataset.gpNavMounted==="1")return;btn.dataset.gpNavMounted="1";
    btn.addEventListener("pointerenter",()=>{
      clearTimeout(btn._iconHoverTimer);
      btn._iconHoverTimer=setTimeout(()=>{btn._iconHoverTimer=0;playSidebarIconMotion(btn);},300);
    });
    btn.addEventListener("pointerleave",()=>{clearTimeout(btn._iconHoverTimer);btn._iconHoverTimer=0;});
    btn.addEventListener("click", () => {
      clearTimeout(btn._iconHoverTimer);btn._iconHoverTimer=0;
      playSidebarIconMotion(btn);
      if(btn.classList.contains("active"))return;
      $$(".nav-item").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      switchPrimaryView(btn.dataset.view);
      requestAnimationFrame(()=>updateNavGlider(true));
    });
  }
  $$(".nav-item").forEach(mountPrimaryNavButton);
  $("#buildBadgeBtn").addEventListener("click",()=>{
    const changelogNav=$(".nav-item[data-view='changelog']");
    if(changelogNav)changelogNav.click();
    selectRelease(1);
  });

  /* ================= panel tabs (queue / sound / recommend) ================= */
  const GLIDER_SELECTORS=["#panelTabs","#themeSeg","#bgSeg","#coverSeg","#rangeSeg","#languageSeg","#historyModeSeg","#spatialModeSeg","#eqSoundPresetSeg","#eqDevicePresetSeg"];
  GLIDER_SELECTORS.forEach(selector=>$(selector)?.setAttribute("data-gp-glider",""));
  const NOOP_ACTIVE_SEGMENTS=[...GLIDER_SELECTORS,"#eqPresetSeg",".gp-segmented","[data-gp-glider]"];
  document.addEventListener("click",event=>{
    const group=event.target.closest?.(NOOP_ACTIVE_SEGMENTS.join(","));
    const button=event.target.closest?.("button");
    if(group?.id==="spatialModeSeg"&&!spatialEnabled)return;
    if(group&&button&&group.contains(button)&&button.classList.contains("active")){
      // Clicking the already selected option is a true no-op. Switching away
      // and returning still runs the normal refresh path.
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  },true);
  function updateGlider(group,animate=true){
    if(!group)return;const active=group.querySelector("button.active");if(!active)return;
    let glider=group.querySelector(":scope>.segment-glider");if(!glider){glider=document.createElement("div");glider.className="segment-glider";group.prepend(glider);}
    const x=active.offsetLeft,y=active.offsetTop,w=active.offsetWidth,h=active.offsetHeight;
    if(!w||!h){group.classList.remove("glider-ready");return;}
    const targetKey=[x,y,w,h].join(":");if(glider._gpMotion?.playState==="running"&&glider._gpTargetKey===targetKey)return;
    let oldX=Number(glider.dataset.x||x),oldY=Number(glider.dataset.y||y),oldW=Number(glider.dataset.w||w),oldH=Number(glider.dataset.h||h);
    if(glider._gpMotion?.playState==="running"){
      const groupRect=group.getBoundingClientRect(),gliderRect=glider.getBoundingClientRect(),scaleX=group.offsetWidth?groupRect.width/group.offsetWidth:1,scaleY=group.offsetHeight?groupRect.height/group.offsetHeight:scaleX;
      oldX=(gliderRect.left-groupRect.left)/Math.max(scaleX,.001);oldY=(gliderRect.top-groupRect.top)/Math.max(scaleY,.001);oldW=gliderRect.width/Math.max(scaleX,.001);oldH=gliderRect.height/Math.max(scaleY,.001);
      glider._gpMotion.cancel();glider._gpMotion=null;
    }
    glider.style.width=`${w}px`;glider.style.height=`${h}px`;glider.style.transform=`translate3d(${x}px,${y}px,0)`;glider._gpTargetKey=targetKey;
    if(animate&&(Math.abs(oldX-x)>.5||Math.abs(oldY-y)>.5||Math.abs(oldW-w)>.5||Math.abs(oldH-h)>.5)){
      const spatialOnly=group.id==="spatialModeSeg";
      glider.style.willChange=spatialOnly?"transform,width,height":"transform";
      const frames=spatialOnly?[
        {transform:`translate3d(${oldX}px,${oldY}px,0)`,width:`${oldW}px`,height:`${oldH}px`},
        {transform:`translate3d(${x}px,${y}px,0)`,width:`${w}px`,height:`${h}px`}
      ]:[
        {transform:`translate3d(${oldX}px,${oldY}px,0) scale(${oldW/w},${oldH/h})`},
        {transform:`translate3d(${oldX+(x-oldX)*.58}px,${oldY+(y-oldY)*.58}px,0) scale(${oldW/w*1.045},${oldH/h*1.025})`,offset:.5},
        {transform:`translate3d(${x}px,${y}px,0) scale(1)`}
      ];
      const motion=glider.animate(frames,{duration:spatialOnly?260:310,easing:spatialOnly?"cubic-bezier(.22,.72,.22,1)":"cubic-bezier(.2,.82,.2,1)",fill:"both"});glider._gpMotion=motion;
      motion.onfinish=()=>{if(glider._gpMotion!==motion)return;glider._gpMotion=null;glider.style.willChange="auto";motion.cancel();};
    }
    glider.dataset.x=x;glider.dataset.y=y;glider.dataset.w=w;glider.dataset.h=h;
    group.classList.add("glider-ready");
  }
  function updateAllGliders(animate=true){$$('[data-gp-glider],.gp-segmented').forEach(group=>updateGlider(group,animate));}
  function initializeSelectionGliders(){updateAllGliders(false);updateNavGlider(false);updateReleaseGlider(false);}
  document.addEventListener("click",e=>{const group=e.target.closest?.('[data-gp-glider],.gp-segmented');if(group&&e.target.closest("button"))requestAnimationFrame(()=>updateGlider(group,true));});

  /* GP Core 2.1: the panel shell is stationary; only its viewport moves.
     GP Motion Engine 2.0: complete moving sectors dissolve into that shell. */
  const GP_SCROLL_EDGE_SELECTORS=["#queueBody","#soundBody","#recommendBody","#trackList","#topList","#settingsPanel","#releaseIndex","#releaseDetail","#favoritesGrid","#dataDashboard"];
  const GP_OWN_SURFACE_IDS=new Set(["topList","settingsPanel","releaseIndex","releaseDetail"]);
  const GP_SHARED_SHELLS={queueBody:".side-panel",soundBody:".side-panel",recommendBody:".side-panel",trackList:".library-panel",favoritesGrid:"#historyFavoritesPane",dataDashboard:"#historyDataPane"};
  const gpEdgeUpdateFrames=new WeakMap();
  function prepareScrollSurface(el){
    if(!el)return null;
    let shell=null;
    if(GP_OWN_SURFACE_IDS.has(el.id)||el.matches('[data-gp-sse-shell="own"],.gp-sse-own')){
      if(el.parentElement?.classList.contains("gp-sse-owned-shell"))shell=el.parentElement;
      else{
        shell=document.createElement("div");
        shell.className=`gp-sse-shell gp-sse-owned-shell gp-sse-shell-${el.id}`;
        if(el.classList.contains("glass")){el.classList.remove("glass");shell.classList.add("glass");}
        el.parentNode.insertBefore(shell,el);shell.appendChild(el);
      }
    }else{
      const selector=GP_SHARED_SHELLS[el.id];
      shell=selector?el.closest(selector):el.closest('[data-gp-sse-shell]:not([data-gp-sse-shell="own"]),.gp-panel,.side-panel,.library-panel')||el.parentElement;
      shell?.classList.add("gp-sse-shell",`gp-sse-shell-${el.id}`);
    }
    el.classList.remove("gp-scroll-edge","gp-sse-native","edge-top","edge-bottom");
    el.classList.add("gp-sse-viewport");
    el.dataset.edgeReady="1";
    return shell;
  }
  function updateScrollEdge(el){
    if(!el)return;
    const scrollable=el.scrollHeight>el.clientHeight+3;
    const hasTop=scrollable&&el.scrollTop>1;
    const hasBottom=scrollable&&el.scrollTop+el.clientHeight<el.scrollHeight-1;
    el.classList.toggle("gp-has-top",hasTop);
    el.classList.toggle("gp-has-bottom",hasBottom);
    const shell=el.closest(".gp-sse-shell");
    shell?.classList.toggle(`gp-${el.id}-has-top`,hasTop);
    shell?.classList.toggle(`gp-${el.id}-has-bottom`,hasBottom);
  }
  function scheduleScrollEdgeUpdate(el){
    const old=gpEdgeUpdateFrames.get(el);if(old)cancelAnimationFrame(old);
    gpEdgeUpdateFrames.set(el,requestAnimationFrame(()=>{gpEdgeUpdateFrames.delete(el);updateScrollEdge(el);}));
  }
  function initializeScrollEdges(){
    GP_SCROLL_EDGE_SELECTORS.forEach(selector=>{
      const el=$(selector);if(el)el.setAttribute("data-gp-sse","");
    });
  }
  function mountScrollEdge(el){
    if(!el||el.dataset.gpSseMounted==="1")return;
    el.dataset.gpSseMounted="1";prepareScrollSurface(el);
    el.addEventListener("scroll",()=>updateScrollEdge(el),{passive:true});
    if("ResizeObserver" in window)new ResizeObserver(()=>scheduleScrollEdgeUpdate(el)).observe(el);
    new MutationObserver(()=>{if(el.dataset.gpSseBatch!=="1")scheduleScrollEdgeUpdate(el);}).observe(el,{childList:true,subtree:true});
    requestAnimationFrame(()=>updateScrollEdge(el));
  }
  function refreshScrollEdgeFrames(){$$('[data-gp-sse],.gp-sse').forEach(el=>updateScrollEdge(el));}
  window.addEventListener("resize",()=>requestAnimationFrame(refreshScrollEdgeFrames),{passive:true});
  initializeScrollEdges();

  /* ================= 6.0.0 GP Core 2.3 / Motion Engine 3.1 =================
     Declarative UI registry. A component is mounted once, can be refreshed as
     layout changes, and is discovered automatically when future views append
     matching class/data contracts. Existing 5.6.3 markup remains authoritative. */
  const gpUIComponents=new Map(),gpUIMountState=new WeakMap();
  const gpUIPendingRoots=new Set();let gpUIObserver=null,gpUIMountFrame=0;
  function gpUIComponentTargets(root,selector){
    if(!root||!selector)return[];const targets=[];
    if(root.nodeType===1&&root.matches?.(selector))targets.push(root);
    root.querySelectorAll?.(selector).forEach(element=>targets.push(element));
    return targets;
  }
  const GPUIRegistry={
    version:"3.0",
    contracts:Object.freeze({action:"gp-action",view:"GP.motion.transitionView",sector:"GP.motion.transitionSector",sse:"gp-sse / data-gp-sse",glider:"gp-segmented / data-gp-glider",popover:"gp-popover / data-gp-popover",adaptiveTitle:"gp-adaptive-title",contextControl:"gp-context-control"}),
    register(name,definition){
      if(!name||!definition?.selector||typeof definition.mount!=="function")throw new Error("Invalid GP UI component registration");
      gpUIComponents.set(name,Object.freeze({...definition,name}));return this;
    },
    mount(root=document){
      gpUIComponents.forEach((component,name)=>{
        gpUIComponentTargets(root,component.selector).forEach(element=>{
          let mounted=gpUIMountState.get(element);if(!mounted){mounted=new Set();gpUIMountState.set(element,mounted);}
          if(mounted.has(name))return;mounted.add(name);
          try{component.mount(element,this);}catch(error){mounted.delete(name);console.warn(`GP UI mount failed: ${name}`,error);}
        });
      });return root;
    },
    refresh(root=document,animate=false){
      gpUIComponents.forEach((component,name)=>{
        if(typeof component.refresh!=="function")return;
        gpUIComponentTargets(root,component.selector).forEach(element=>{
          if(gpUIMountState.get(element)?.has(name))component.refresh(element,animate,this);
        });
      });return root;
    },
    observe(root=document.body){
      if(gpUIObserver||!root)return gpUIObserver;
      gpUIObserver=new MutationObserver(records=>{
        records.forEach(record=>record.addedNodes.forEach(node=>{if(node.nodeType===1)gpUIPendingRoots.add(node);}));
        if(!gpUIPendingRoots.size||gpUIMountFrame)return;
        gpUIMountFrame=requestAnimationFrame(()=>{
          gpUIMountFrame=0;const roots=[...gpUIPendingRoots];gpUIPendingRoots.clear();
          roots.forEach(node=>this.mount(node));
        });
      });
      gpUIObserver.observe(root,{childList:true,subtree:true});return gpUIObserver;
    },
    switchView:switchPrimaryView,
    transitionSector:transitionMotionSector,
    setPopover:setMotionPopover
  };
  function mountRangeGlass(element){
    const eligible=element.matches?.("#seek,#crossfadeSlider,#fontSizeSlider,#fontWeightSlider");
    const settingsRange=element.matches?.("#crossfadeSlider,#fontSizeSlider,#fontWeightSlider");
    if(settingsRange)element.classList.add("gp-settings-range");
    let knob=null;
    const position=()=>{
      if(!knob)return;const rect=element.getBoundingClientRect(),min=Number(element.min||0),max=Number(element.max||100),value=Number(element.value||0),pct=max>min?(value-min)/(max-min):0;
      const inset=7,x=rect.left+inset+Math.max(0,Math.min(1,pct))*Math.max(0,rect.width-inset*2),y=rect.top+rect.height/2;
      knob.style.left=`${x}px`;knob.style.top=`${y}px`;
    };
    const ensureKnob=()=>{
      if(!eligible)return;if(!knob){knob=document.createElement("div");knob.className="gp-range-glass-thumb";document.body.appendChild(knob);}
      element.classList.add("gp-range-glass-active");position();
    };
    const clear=()=>{element.classList.remove("dragging","gp-range-glass-active","gp-range-glass-selected");knob?.remove();knob=null;};
    const begin=event=>{element.classList.add("dragging");element.setPointerCapture?.(event.pointerId);ensureKnob();};
    const release=event=>{if(event?.pointerId!=null&&element.hasPointerCapture?.(event.pointerId))element.releasePointerCapture(event.pointerId);clear();};
    element.addEventListener("pointerdown",begin);element.addEventListener("input",position);element.addEventListener("pointermove",position);
    element.addEventListener("pointerup",release);element.addEventListener("pointercancel",release);window.addEventListener("pointerup",release);
    if(settingsRange){element.addEventListener("blur",clear);window.addEventListener("resize",position,{passive:true});document.addEventListener("scroll",position,true);}
  }
  GPUIRegistry
    .register("action",{selector:".gp-action",mount:element=>element.classList.add("ripple-target")})
    .register("primary-nav",{selector:".nav-item[data-view],.gp-nav-item[data-view]",mount:mountPrimaryNavButton})
    .register("range",{selector:'input[type="range"],.gp-range',mount:mountRangeGlass})
    .register("glider",{selector:"[data-gp-glider],.gp-segmented",mount:element=>{
      if(element.classList.contains("gp-segmented"))element.classList.add("segmented");
      requestAnimationFrame(()=>updateGlider(element,false));
      if(!element._gpGliderResizeObserver){
        element._gpGliderResizeObserver=new ResizeObserver(()=>requestAnimationFrame(()=>updateGlider(element,false)));
        element._gpGliderResizeObserver.observe(element);
      }
      document.fonts?.ready?.then(()=>requestAnimationFrame(()=>updateGlider(element,false)));
    },refresh:(element,animate)=>updateGlider(element,animate)})
    .register("sse",{selector:"[data-gp-sse],.gp-sse",mount:mountScrollEdge,refresh:element=>scheduleScrollEdgeUpdate(element)})
    .register("popover",{selector:"[data-gp-popover],.gp-popover",mount:element=>element.classList.add("gp-motion-popover")})
    .register("adaptive-title",{selector:".gp-adaptive-title",mount:()=>{},refresh:element=>{
      const surface=elementSurface(element),black=[17,18,22],white=[250,250,252];
      element.style.color=contrastRatio(black,surface)>=contrastRatio(white,surface)?"rgb(17,18,22)":"rgb(250,250,252)";
    }})
    .register("context-control",{selector:".gp-context-control",mount:()=>{},refresh:element=>{
      const surface=elementSurface(element),light=activeTheme()==="light",tone=mixRgb(surface,[255,255,255],light?.42:.1),accented=mixRgb(tone,currentAccentRgb(),light?.035:.065);
      element.style.setProperty("--context-control-bg",`rgba(${accented.join(",")},${light?.74:.62})`);
      element.style.setProperty("--context-control-border",`rgba(${currentAccentRgb().join(",")},${light?.09:.14})`);
    }});
  GP.ui=Object.assign(GP.ui||{},GPUIModules,{core:GPUIRegistry,mount:root=>GPUIRegistry.mount(root),refresh:(root,animate)=>GPUIRegistry.refresh(root,animate),observe:root=>GPUIRegistry.observe(root),switchView:switchPrimaryView,transitionSector:transitionMotionSector,setPopover:setMotionPopover});
  GP.motion=Object.freeze({version:"3.1",transitionView:switchPrimaryView,transitionSector:transitionMotionSector,setPopover:setMotionPopover});
  function transitionQueueContent(commit){
    const body=$("#queueBody");if(!body||typeof commit!=="function"){commit?.();return;}
    if(matchMedia("(prefers-reduced-motion: reduce)").matches){commit();return;}
    body.getAnimations().forEach(animation=>animation.cancel());
    const out=body.animate([{opacity:1},{opacity:0}],{duration:126,easing:"ease-out",fill:"forwards"});
    out.onfinish=()=>{
      commit();body.getAnimations().forEach(animation=>animation.cancel());body.style.opacity="0";
      setTimeout(()=>{body.style.removeProperty("opacity");body.animate([{opacity:0},{opacity:1}],{duration:155,easing:"cubic-bezier(.18,.74,.2,1)"});},42);
    };
  }
  document.addEventListener("click",event=>{
    const trigger=event.target.closest?.("[data-gp-popover-target]");if(!trigger)return;
    const target=trigger.getAttribute("data-gp-popover-target"),popover=target?(document.querySelector(target)||document.getElementById(target.replace(/^#/,""))):null;
    if(popover){event.stopPropagation();setMotionPopover(popover,!popover.classList.contains("show"));}
  });
  document.addEventListener("click",event=>{
    if(event.target.closest?.("[data-gp-popover-target]"))return;
    $$("[data-gp-popover].show,.gp-popover.show").forEach(popover=>{if(!popover.contains(event.target))setMotionPopover(popover,false);});
  });
  $("#panelTabs").addEventListener("click", (e) => {
    const btn = e.target.closest("button"); if(!btn) return;
    if(btn.classList.contains("active"))return;
    const tab = btn.dataset.tab;
    const bodies={queue:$("#queueBody"),sound:$("#soundBody"),recommend:$("#recommendBody")};
    const host=$("#panelTabs");
    $$("#panelTabs button").forEach(b => b.classList.toggle("active",b===btn));
    requestAnimationFrame(()=>updateGlider(host,true));
    transitionMotionSector(host,()=>Object.values(bodies).find(body=>body.style.display!=="none"),()=>{
      const finalTab=$("#panelTabs button.active")?.dataset.tab||tab;
      Object.entries(bodies).forEach(([key,body])=>{body.style.display=key===finalTab?"block":"none";body.classList.remove("panel-enter");});
      soundPanelActive=finalTab==="sound";
      if(finalTab === "sound"){ensureAudioCtx();if(playlist[currentIndex])loadWaveformFor(playlist[currentIndex]);}
      if(finalTab === "recommend")renderRecommendList();
      requestAnimationFrame(refreshScrollEdgeFrames);return bodies[finalTab];
    },true);
  });

  /* ================= helpers ================= */
  function fmtTime(sec){ if(!isFinite(sec)||sec<0) sec=0; const m=Math.floor(sec/60), s=Math.floor(sec%60).toString().padStart(2,"0"); return `${m}:${s}`; }
  function fmtDuration(totalSec){
    totalSec = Math.round(totalSec||0);
    const h = Math.floor(totalSec/3600), m = Math.floor((totalSec%3600)/60);
    if(h>0) return tr(`${h}小时${m}分钟`,`${h}h ${m}m`);
    if(m>0) return tr(`${m}分钟`,`${m} min`);
    return tr(`${totalSec}秒`,`${totalSec} sec`);
  }
  function hashString(str){ let h=0; for(let i=0;i<str.length;i++){ h=(h*31+str.charCodeAt(i))|0; } return Math.abs(h); }
  function parseName(filename){
    const clean = filename.replace(/\.[^/.]+$/, "");
    if(clean.includes(" - ")){ const [a,...rest]=clean.split(" - "); return {artist:a.trim(), title:rest.join(" - ").trim()}; }
    return {artist:"未知艺人", title:clean};
  }
  function escapeHtml(s){ return s.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
  function trackKey(t){ return t.artist + "||" + t.title; }
  function todayKey(d){ d = d || new Date(); return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"); }
  function hexToRgbArr(hex){ const v=hex.replace("#",""); return [parseInt(v.slice(0,2),16),parseInt(v.slice(2,4),16),parseInt(v.slice(4,6),16)]; }

  /* ================= embedded cover extraction ================= */
  async function extractID3Cover(file){
    let sliceSize = Math.min(file.size, 1*1024*1024);
    let buf = await file.slice(0, sliceSize).arrayBuffer();
    let view = new DataView(buf);
    if(buf.byteLength < 10) return null;
    if(String.fromCharCode(view.getUint8(0),view.getUint8(1),view.getUint8(2)) !== "ID3") return null;
    const majorVer = view.getUint8(3);
    const flags = view.getUint8(5);
    const tagSize = ((view.getUint8(6)&0x7f)<<21)|((view.getUint8(7)&0x7f)<<14)|((view.getUint8(8)&0x7f)<<7)|(view.getUint8(9)&0x7f);
    const tagEnd = 10 + tagSize;
    if(tagEnd > buf.byteLength){
      sliceSize = Math.min(file.size, tagEnd + 16);
      buf = await file.slice(0, sliceSize).arrayBuffer();
      view = new DataView(buf);
    }
    let offset = 10;
    if(flags & 0x40){
      let extSize;
      if(majorVer === 4) extSize = ((view.getUint8(offset)&0x7f)<<21)|((view.getUint8(offset+1)&0x7f)<<14)|((view.getUint8(offset+2)&0x7f)<<7)|(view.getUint8(offset+3)&0x7f);
      else extSize = view.getUint32(offset);
      offset += extSize + (majorVer === 4 ? 0 : 4);
    }
    while(offset < tagEnd - 10 && offset < buf.byteLength - 10){
      let frameId, frameSize;
      if(majorVer >= 3){
        frameId = String.fromCharCode(view.getUint8(offset),view.getUint8(offset+1),view.getUint8(offset+2),view.getUint8(offset+3));
        if(!/^[A-Z0-9]{4}$/.test(frameId)) break;
        frameSize = majorVer === 4
          ? ((view.getUint8(offset+4)&0x7f)<<21)|((view.getUint8(offset+5)&0x7f)<<14)|((view.getUint8(offset+6)&0x7f)<<7)|(view.getUint8(offset+7)&0x7f)
          : view.getUint32(offset+4);
        offset += 10;
      } else {
        frameId = String.fromCharCode(view.getUint8(offset),view.getUint8(offset+1),view.getUint8(offset+2));
        if(!/^[A-Z0-9]{3}$/.test(frameId)) break;
        frameSize = (view.getUint8(offset+3)<<16)|(view.getUint8(offset+4)<<8)|view.getUint8(offset+5);
        offset += 6;
      }
      if(frameSize <= 0) break;
      const frameEnd = offset + frameSize;
      if(frameId === "APIC" || frameId === "PIC"){
        if(frameEnd > buf.byteLength){
          sliceSize = Math.min(file.size, frameEnd + 16);
          buf = await file.slice(0, sliceSize).arrayBuffer();
          view = new DataView(buf);
        }
        let p = offset;
        const encoding = view.getUint8(p); p += 1;
        let mime;
        if(frameId === "APIC"){
          let e = p; while(e < buf.byteLength && view.getUint8(e) !== 0) e++;
          mime = new TextDecoder("latin1").decode(new Uint8Array(buf, p, e-p)); p = e+1;
        } else {
          mime = "image/" + new TextDecoder("latin1").decode(new Uint8Array(buf, p, 3)).toLowerCase(); p += 3;
        }
        p += 1; // picture type byte
        if(encoding === 1 || encoding === 2){
          while(p < buf.byteLength-1 && !(view.getUint8(p)===0 && view.getUint8(p+1)===0)) p += 2;
          p += 2;
        } else {
          while(p < buf.byteLength && view.getUint8(p) !== 0) p += 1;
          p += 1;
        }
        const imgBytes = buf.slice(p, frameEnd);
        if(imgBytes.byteLength < 50) return null;
        return URL.createObjectURL(new Blob([imgBytes], {type: mime || "image/jpeg"}));
      }
      offset = frameEnd;
    }
    return null;
  }

  async function extractFLACCover(file){
    let sliceSize = Math.min(file.size, 2*1024*1024);
    let buf = await file.slice(0, sliceSize).arrayBuffer();
    let view = new DataView(buf);
    if(buf.byteLength < 4 || String.fromCharCode(view.getUint8(0),view.getUint8(1),view.getUint8(2),view.getUint8(3)) !== "fLaC") return null;
    let offset = 4;
    while(offset < buf.byteLength - 4){
      const header = view.getUint8(offset);
      const isLast = (header & 0x80) !== 0;
      const blockType = header & 0x7f;
      const blockSize = (view.getUint8(offset+1)<<16)|(view.getUint8(offset+2)<<8)|view.getUint8(offset+3);
      const blockStart = offset + 4;
      const blockEnd = blockStart + blockSize;
      if(blockType === 6){
        if(blockEnd > buf.byteLength){
          sliceSize = Math.min(file.size, blockEnd + 16);
          buf = await file.slice(0, sliceSize).arrayBuffer();
          view = new DataView(buf);
          if(blockEnd > buf.byteLength) return null;
        }
        let p = blockStart;
        p += 4; // picture type
        const mimeLen = view.getUint32(p); p += 4;
        const mime = new TextDecoder("latin1").decode(new Uint8Array(buf, p, mimeLen)); p += mimeLen;
        const descLen = view.getUint32(p); p += 4; p += descLen;
        p += 16; // width, height, depth, colors
        const dataLen = view.getUint32(p); p += 4;
        if(p + dataLen > buf.byteLength){
          sliceSize = Math.min(file.size, p + dataLen + 8);
          buf = await file.slice(0, sliceSize).arrayBuffer();
          view = new DataView(buf);
        }
        const imgBytes = buf.slice(p, p+dataLen);
        return URL.createObjectURL(new Blob([imgBytes], {type: mime || "image/jpeg"}));
      }
      offset = blockEnd;
      if(isLast) break;
    }
    return null;
  }

  async function extractMP4Cover(file){
    let offset=0,moovBuffer=null,guard=0;
    while(offset+8<=file.size&&guard++<4096){
      const header=await file.slice(offset,Math.min(file.size,offset+16)).arrayBuffer();
      if(header.byteLength<8)break;
      const headerView=new DataView(header);
      let size=headerView.getUint32(0),headerLen=8;
      const type=String.fromCharCode(headerView.getUint8(4),headerView.getUint8(5),headerView.getUint8(6),headerView.getUint8(7));
      if(size===1){if(header.byteLength<16)break;size=Number(headerView.getBigUint64(8));headerLen=16;}
      else if(size===0)size=file.size-offset;
      if(!Number.isFinite(size)||size<headerLen||offset+size>file.size)break;
      if(type==="moov"){
        if(size>32*1024*1024)return null;
        moovBuffer=await file.slice(offset,offset+size).arrayBuffer();break;
      }
      offset+=size;
    }
    if(!moovBuffer)return null;
    const buf=moovBuffer;
    const view=new DataView(buf);
    function walk(start, end, isMeta){
      let offset = start;
      while(offset < end - 8){
        let size = view.getUint32(offset);
        const type = String.fromCharCode(view.getUint8(offset+4),view.getUint8(offset+5),view.getUint8(offset+6),view.getUint8(offset+7));
        let headerLen = 8;
        if(size === 1){ size = Number(view.getBigUint64(offset+8)); headerLen = 16; }
        else if(size === 0){ size = end - offset; }
        if(size <= 0 || offset + size > end) break;
        if(type === "moov" || type === "udta"){
          const found = walk(offset+headerLen, offset+size, false);
          if(found) return found;
        } else if(type === "meta"){
          const found = walk(offset+headerLen+4, offset+size, true); // meta has 4-byte version/flags
          if(found) return found;
        } else if(type === "ilst"){
          const found = walk(offset+headerLen, offset+size, false);
          if(found) return found;
        } else if(type === "covr"){
          let p = offset + headerLen;
          const boxEnd = offset + size;
          while(p < boxEnd - 8){
            const dsize = view.getUint32(p);
            const dtype = String.fromCharCode(view.getUint8(p+4),view.getUint8(p+5),view.getUint8(p+6),view.getUint8(p+7));
            if(dsize <= 0) break;
            if(dtype === "data"){
              const dataFlags = view.getUint32(p+8);
              const dataStart = p+16;
              const dataLen = dsize-16;
              const mime = dataFlags === 14 ? "image/png" : "image/jpeg";
              return {mime, bytes: buf.slice(dataStart, dataStart+dataLen)};
            }
            p += dsize;
          }
        }
        offset += size;
      }
      return null;
    }
    const result = walk(0, buf.byteLength, false);
    if(result){
      return URL.createObjectURL(new Blob([result.bytes], {type: result.mime}));
    }
    return null;
  }

  async function extractEmbeddedCover(file){
    try{
      const name = file.name.toLowerCase();
      if(name.endsWith(".flac")) return await extractFLACCover(file);
      if(name.endsWith(".m4a") || name.endsWith(".mp4") || name.endsWith(".aac")) return await extractMP4Cover(file);
      return await extractID3Cover(file);
    }catch(e){ return null; }
  }

  /* ================= genre tag extraction (ID3 TCON / FLAC VORBIS GENRE) ================= */
  const ID3_GENRES = ["Blues","Classic Rock","Country","Dance","Disco","Funk","Grunge","Hip-Hop","Jazz","Metal","New Age","Oldies","Other","Pop","R&B","Rap","Reggae","Rock","Techno","Industrial","Alternative","Ska","Death Metal","Pranks","Soundtrack","Euro-Techno","Ambient","Trip-Hop","Vocal","Jazz+Funk","Fusion","Trance","Classical","Instrumental","Acid","House","Game","Sound Clip","Gospel","Noise","AlternRock","Bass","Soul","Punk","Space","Meditative","Instrumental Pop","Instrumental Rock","Ethnic","Gothic","Darkwave","Techno-Industrial","Electronic","Pop-Folk","Eurodance","Dream","Southern Rock","Comedy","Cult","Gangsta","Top 40","Christian Rap","Pop/Funk","Jungle","Native US","Cabaret","New Wave","Psychedelic","Rave","Showtunes","Trailer","Lo-Fi","Tribal","Acid Punk","Acid Jazz","Polka","Retro","Musical","Rock & Roll","Hard Rock"];
  function cleanMetadataText(value){
    /* NUL bytes at the ends of ID3 text frames terminate the field. Only NULs
       inside the decoded value represent multiple artists or values. */
    return String(value||"")
      .replace(/^\uFEFF/,"")
      .replace(/^\u0000+|\u0000+$/g,"")
      .replace(/\u0000+/g," / ")
      .replace(/\s*\/\s*\/\s*/g," / ")
      .replace(/(?:\s*\/\s*)+$/g,"")
      .replace(/\s+/g," ")
      .trim();
  }
  function decodeID3Text(bytes,encodingByte){
    const encoding=encodingByte===1?"utf-16":encodingByte===2?"utf-16be":encodingByte===3?"utf-8":"windows-1252";
    try{return cleanMetadataText(new TextDecoder(encoding).decode(bytes));}
    catch(error){return cleanMetadataText(new TextDecoder("latin1").decode(bytes));}
  }
  async function extractID3Metadata(file){
    const result={title:null,artist:null,album:null,date:null,genre:null};
    try{
      const header=await file.slice(0,10).arrayBuffer(),head=new DataView(header);
      if(header.byteLength<10||String.fromCharCode(head.getUint8(0),head.getUint8(1),head.getUint8(2))!=="ID3")return result;
      const major=head.getUint8(3),tagSize=((head.getUint8(6)&0x7f)<<21)|((head.getUint8(7)&0x7f)<<14)|((head.getUint8(8)&0x7f)<<7)|(head.getUint8(9)&0x7f);
      const buffer=await file.slice(0,Math.min(file.size,10+tagSize)).arrayBuffer(),view=new DataView(buffer),tagEnd=Math.min(10+tagSize,buffer.byteLength);
      const frameMap={TIT2:"title",TT2:"title",TPE1:"artist",TP1:"artist",TALB:"album",TAL:"album",TDRC:"date",TYER:"date",TYE:"date",TCON:"genre",TCO:"genre"};
      let offset=10;
      while(offset<tagEnd-6){
        let id,size,headerLength;
        if(major===2){id=String.fromCharCode(view.getUint8(offset),view.getUint8(offset+1),view.getUint8(offset+2));if(!/^[A-Z0-9]{3}$/.test(id))break;size=(view.getUint8(offset+3)<<16)|(view.getUint8(offset+4)<<8)|view.getUint8(offset+5);headerLength=6;}
        else{id=String.fromCharCode(view.getUint8(offset),view.getUint8(offset+1),view.getUint8(offset+2),view.getUint8(offset+3));if(!/^[A-Z0-9]{4}$/.test(id))break;size=major>=4?((view.getUint8(offset+4)&0x7f)<<21)|((view.getUint8(offset+5)&0x7f)<<14)|((view.getUint8(offset+6)&0x7f)<<7)|(view.getUint8(offset+7)&0x7f):view.getUint32(offset+4);headerLength=10;}
        if(size<=0)break;const bodyStart=offset+headerLength,frameEnd=bodyStart+size;if(frameEnd>buffer.byteLength)break;
        const field=frameMap[id];
        if(field&&size>1){
          let value=decodeID3Text(new Uint8Array(buffer,bodyStart+1,size-1),view.getUint8(bodyStart));
          if(field==="genre"){const match=value.match(/^\(?(\d+)\)?$/);if(match)value=ID3_GENRES[Number(match[1])]||value;}
          if(value&&!result[field])result[field]=value;
        }
        offset=frameEnd;
      }
    }catch(error){}
    return result;
  }
  async function extractFLACMetadata(file){
    const result={title:null,artist:null,album:null,date:null,genre:null};
    try{
      const signature=new Uint8Array(await file.slice(0,4).arrayBuffer());
      if(signature.length<4||String.fromCharCode(...signature)!=="fLaC")return result;
      let offset=4;
      while(offset+4<=file.size){
        const header=new Uint8Array(await file.slice(offset,offset+4).arrayBuffer());if(header.length<4)break;
        const isLast=Boolean(header[0]&0x80),type=header[0]&0x7f,size=(header[1]<<16)|(header[2]<<8)|header[3],start=offset+4,end=start+size;
        if(type===4){
          const block=await file.slice(start,Math.min(file.size,end)).arrayBuffer(),view=new DataView(block);if(block.byteLength<8)return result;
          let cursor=0;const vendorLength=view.getUint32(cursor,true);cursor+=4+vendorLength;if(cursor+4>block.byteLength)return result;const count=view.getUint32(cursor,true);cursor+=4;const values={TITLE:[],ARTIST:[],ALBUM:[],DATE:[],YEAR:[],GENRE:[]};
          for(let i=0;i<count&&cursor+4<=block.byteLength;i++){const length=view.getUint32(cursor,true);cursor+=4;if(cursor+length>block.byteLength)break;const text=new TextDecoder("utf-8").decode(new Uint8Array(block,cursor,length));cursor+=length;const eq=text.indexOf("=");if(eq>0){const key=text.slice(0,eq).toUpperCase(),value=cleanMetadataText(text.slice(eq+1));if(value&&values[key])values[key].push(value);}}
          result.title=values.TITLE[0]||null;result.artist=values.ARTIST.join(" / ")||null;result.album=values.ALBUM[0]||null;result.date=values.DATE[0]||values.YEAR[0]||null;result.genre=Array.from(new Set(values.GENRE)).join(" / ")||null;return result;
        }
        offset=end;if(isLast)break;
      }
    }catch(error){}
    return result;
  }
  async function extractFileMetadata(file){
    const name=String(file?.name||"").toLowerCase();
    if(name.endsWith(".flac"))return extractFLACMetadata(file);
    if(name.endsWith(".mp3"))return extractID3Metadata(file);
    return {title:null,artist:null,album:null,date:null,genre:null};
  }
  async function extractGenre(file){return (await extractFileMetadata(file)).genre||null;}
  GP.core.metadata=Object.freeze({extractFileMetadata,extractGenre});

  /* ================= GP Neural Engine 2.0 — Resonance Boost =================
     Preference and recommendation are deliberately separate. Until the model
     passes its evidence/confidence gate, shuffle and Daily Mix remain uniform. */
  const NEURAL_MODEL_VERSION=3;
  const NEURAL_HALF_LIFE_MS=45*86400000;
  const NEURAL_MIN_EVENTS=20;
  const NEURAL_MIN_DAYS=5;
  const NEURAL_MIN_CONFIDENCE=.56;
  const neuralSessionId=`session-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
  let neuralModel=null,neuralBuildTimer=0,lastNeuralBuildAt=0,pendingSelectionSource="automatic";
  let behaviorRuntime={trackId:null,startedAt:0,lastWallAt:0,lastMediaAt:0,listened:0,checkpoint:0,source:"automatic"};
  const sessionPreference={signals:[],recentTrackIds:[],exploration:{}};

  function finiteNumber(value,fallback=null){const n=Number(value);return Number.isFinite(n)?n:fallback;}
  function clamp(value,min,max){return Math.max(min,Math.min(max,value));}
  function listeningPeriodForHour(value){
    const hour=((Number(value)||0)%24+24)%24;
    if(hour>=22||hour<5)return "late";
    if(hour<10)return "morning";
    if(hour<15)return "noon";
    if(hour<18)return "afternoon";
    return "evening";
  }
  function neuralTrackId(track){return track?.spectrumId||track?.audioEssenceKey||track?.contentKey||track?.id||trackKey(track);}
  function cleanMfcc(track){
    const raw=Array.isArray(track?.mfcc?.mean)?track.mfcc.mean:Array.isArray(track?.mfcc)?track.mfcc:[];
    return raw.slice(0,13).map(value=>finiteNumber(value,0));
  }
  function trackFeatureSnapshot(track){
    if(!track)return null;
    const rawEnergy=finiteNumber(track.energy),energy=Number.isFinite(rawEnergy)?(rawEnergy>1?rawEnergy/100:rawEnergy):null;
    return {spectrumId:neuralTrackId(track),artist:track.artist||"",album:track.album||"",genre:track.genre||track.inferredGenre||"Unknown",genreSecondary:track.genreSecondary||null,bpm:finiteNumber(track.bpm),energy,mfcc:cleanMfcc(track)};
  }
  function behaviorSignal(type,context={}){
    if(type==="search_select")return 2.8;
    if(type==="manual_select")return 2.4;
    if(type==="queue_add")return 2.6;
    if(type==="replay")return 2.5;
    if(type==="complete")return 1.35;
    if(type==="listen_duration")return clamp((finiteNumber(context.actualPlaybackSeconds,0)/180)*.65,0,.65);
    if(type==="skip"){
      const ratio=clamp(finiteNumber(context.progressRatio,0),0,1);
      if(ratio<.08)return-2.6;if(ratio<.25)return-1.65;if(ratio<.55)return-.8;if(ratio<.9)return-.2;return 0;
    }
    return 0;
  }
  function scheduleUserModelRefresh(){
    clearTimeout(neuralBuildTimer);
    const delay=Math.max(700,60000-(Date.now()-lastNeuralBuildAt));
    neuralBuildTimer=setTimeout(()=>refreshUserModel(),delay);
  }
  async function recordBehaviorEvent(type,track=null,context={}){
    const features=trackFeatureSnapshot(track);
    const event={id:`${Date.now()}-${Math.random().toString(36).slice(2,10)}`,type,timestamp:Date.now(),sessionId:neuralSessionId,spectrumId:features?.spectrumId||null,features,context:{...context},signal:behaviorSignal(type,context)};
    try{await GPDatabase.addBehaviorEvent(event);}catch(error){console.warn("Behavior event persistence failed",error);}
    if(event.signal&&features){
      sessionPreference.signals.push({timestamp:event.timestamp,signal:event.signal,features});
      if(sessionPreference.signals.length>80)sessionPreference.signals.splice(0,sessionPreference.signals.length-80);
      if(type==="complete"&&context.selectionSource==="shuffle")sessionPreference.exploration[features.genre]=(sessionPreference.exploration[features.genre]||0)+1;
    }
    if(event.signal) scheduleUserModelRefresh();return event;
  }
  function mapAdd(map,key,value){if(!key)return;map[key]=(map[key]||0)+value;}
  function weightedMeanAdd(acc,value,weight){if(!Number.isFinite(value)||weight===0)return;acc.sum+=value*weight;acc.weight+=Math.abs(weight);}
  function modelConfidence(effectiveEvents,activeDays,featureEvents,acousticEvents){
    const evidence=clamp(effectiveEvents/45,0,1),days=clamp(activeDays/10,0,1),features=featureEvents?clamp(acousticEvents/featureEvents,0,1):0;
    return clamp(evidence*.52+days*.28+features*.20,0,1);
  }
  async function buildUserPreferenceModel(){
    let events=[];try{events=await GPDatabase.getBehaviorEvents()||[];}catch(error){return neuralModel;}
    events=events.filter(event=>Date.now()-finiteNumber(event.timestamp,Date.now())<=270*86400000).sort((a,b)=>a.timestamp-b.timestamp).slice(-12000);
    const now=Date.now(),artist={},album={},genre={},timeGenre={},lastPlayed={},trackEvidence={};
    const bpm={sum:0,weight:0},energy={sum:0,weight:0},mfcc={sum:Array(13).fill(0),weight:0};
    const days=new Set(),explorationFeedback={};let effectiveEvents=0,featureEvents=0,acousticEvents=0;
    const byId=new Map(playlist.map(track=>[neuralTrackId(track),track]));
    for(const event of events){
      const live=byId.get(event.spectrumId),features=live?trackFeatureSnapshot(live):event.features;if(!features)continue;
      const raw=finiteNumber(event.signal,behaviorSignal(event.type,event.context||{}));if(!raw)continue;
      const age=Math.max(0,now-finiteNumber(event.timestamp,now)),decay=Math.pow(.5,age/NEURAL_HALF_LIFE_MS);
      let signal=raw*decay;
      const exploratory=["shuffle","recommendation"].includes(event.context?.selectionSource),genreKey=features.genre||"Unknown";
      explorationFeedback[genreKey]=explorationFeedback[genreKey]||{accepted:0,skipped:0};
      if(exploratory&&event.type==="complete"){
        if(explorationFeedback[genreKey].accepted<3)signal*=.28;
        explorationFeedback[genreKey].accepted++;
      }
      if(exploratory&&event.type==="skip"){
        if(explorationFeedback[genreKey].skipped<4)signal*=.18;
        explorationFeedback[genreKey].skipped++;
      }
      effectiveEvents+=Math.min(1,Math.abs(signal));featureEvents++;days.add(new Date(event.timestamp).toISOString().slice(0,10));
      mapAdd(artist,features.artist,signal);mapAdd(album,features.album,signal);mapAdd(genre,features.genre,signal);
      const slot=listeningPeriodForHour(new Date(event.timestamp).getHours());
      timeGenre[slot]=timeGenre[slot]||{};mapAdd(timeGenre[slot],features.genre,signal);
      if(signal>0){
        weightedMeanAdd(bpm,features.bpm,signal);weightedMeanAdd(energy,features.energy,signal);
        if(features.mfcc?.length){for(let i=0;i<13;i++)mfcc.sum[i]+=(features.mfcc[i]||0)*signal;mfcc.weight+=signal;acousticEvents++;}
      }
      const id=features.spectrumId;trackEvidence[id]=trackEvidence[id]||{support:0,skips:0,completes:0};trackEvidence[id].support+=signal;
      if(event.type==="skip")trackEvidence[id].skips++;if(event.type==="complete")trackEvidence[id].completes++;
      if(["complete","skip","listen_duration"].includes(event.type))lastPlayed[id]=Math.max(lastPlayed[id]||0,event.timestamp);
    }
    const confidence=modelConfidence(effectiveEvents,days.size,featureEvents,acousticEvents);
    const model={id:"default",version:NEURAL_MODEL_VERSION,updatedAt:now,confidence,effectiveEvidence:effectiveEvents,activeDays:days.size,mature:effectiveEvents>=NEURAL_MIN_EVENTS&&days.size>=NEURAL_MIN_DAYS&&confidence>=NEURAL_MIN_CONFIDENCE,preference:{artist,album,genre,bpm:bpm.weight?bpm.sum/bpm.weight:null,energy:energy.weight?energy.sum/energy.weight:null,mfcc:mfcc.weight?mfcc.sum.map(v=>v/mfcc.weight):[],timeGenre},lastPlayed,trackEvidence};
    try{await GPDatabase.saveUserModel(model);}catch(error){console.warn("User model persistence failed",error);}return model;
  }
  async function refreshUserModel(){lastNeuralBuildAt=Date.now();neuralModel=await buildUserPreferenceModel()||neuralModel;return neuralModel;}
  function normalizedMapScore(map,key){
    if(!map||!key)return 0;const values=Object.values(map).map(Math.abs),max=Math.max(1,...values);return clamp((map[key]||0)/max,-1,1);
  }
  function mfccSimilarity(a,b){if(!a?.length||!b?.length)return 0;let distance=0;for(let i=0;i<Math.min(a.length,b.length);i++){const scale=Math.max(8,Math.abs(b[i]||0));distance+=Math.abs((a[i]||0)-(b[i]||0))/scale;}return Math.exp(-distance/Math.min(a.length,b.length));}
  function currentSessionScore(features){
    const now=Date.now();let total=0,weight=0;
    for(const item of sessionPreference.signals){const age=now-item.timestamp,decay=Math.exp(-age/(45*60000));if(decay<.02)continue;let sim=0;if(item.features.artist===features.artist)sim+=.3;if(item.features.album===features.album)sim+=.18;if(item.features.genre===features.genre)sim+=.25;sim+=mfccSimilarity(features.mfcc,item.features.mfcc)*.27;total+=item.signal*decay*sim;weight+=decay;}
    return weight?clamp(total/weight,-1,1):0;
  }
  function recommendationScore(track,context={}){
    const model=neuralModel,features=trackFeatureSnapshot(track);if(!model?.mature||!features)return{score:1,parts:{fallback:"uniform"}};
    const p=model.preference,longTerm=normalizedMapScore(p.artist,features.artist)*.30+normalizedMapScore(p.album,features.album)*.13+normalizedMapScore(p.genre,features.genre)*.25;
    const bpmMatch=Number.isFinite(features.bpm)&&Number.isFinite(p.bpm)?Math.exp(-Math.abs(features.bpm-p.bpm)/35):0;
    const energyMatch=Number.isFinite(features.energy)&&Number.isFinite(p.energy)?Math.exp(-Math.abs(features.energy-p.energy)/.3):0;
    const acoustic=mfccSimilarity(features.mfcc,p.mfcc);const slot=listeningPeriodForHour(new Date().getHours());
    const time=normalizedMapScore(p.timeGenre?.[slot],features.genre)*model.confidence;
    const session=currentSessionScore(features),last=model.lastPlayed?.[features.spectrumId]||0,ageHours=(Date.now()-last)/3600000;
    const freshness=last?clamp((ageHours-8)/72,-1,.7):.7;
    const recent=sessionPreference.recentTrackIds.slice(-5).map(id=>playlist.find(t=>neuralTrackId(t)===id)).filter(Boolean);
    const diversity=recent.reduce((penalty,t)=>penalty+(t.artist===features.artist ? .15 : 0)+(t.genre===features.genre ? .08 : 0),0);
    const exploration=model.trackEvidence?.[features.spectrumId]?.support?0:.12;
    const raw=longTerm+acoustic*.12+bpmMatch*.08+energyMatch*.07+time*.12+session*.34+freshness*.20+exploration-diversity;
    return{score:clamp(Math.exp(raw),.35,3.4),parts:{longTerm,acoustic,bpmMatch,energyMatch,time,session,freshness,diversity,exploration}};
  }
  function uniformPick(candidates){return candidates[Math.floor(Math.random()*candidates.length)];}
  function weightedRandom(candidates,weights){const total=weights.reduce((a,b)=>a+b,0);if(!(total>0))return uniformPick(candidates);let r=Math.random()*total;for(let i=0;i<candidates.length;i++){r-=weights[i];if(r<=0)return candidates[i];}return uniformPick(candidates);}
  function weightedPickIndex(excludeIdx,pool){
    const candidates=(pool||playlist.map((_,i)=>i)).filter(i=>i!==excludeIdx);if(!candidates.length)return excludeIdx;
    if(!neuralModel?.mature)return uniformPick(candidates);
    return weightedRandom(candidates,candidates.map(i=>recommendationScore(playlist[i],{surface:"shuffle"}).score));
  }
  function dailyGenreTokens(features){
    const aliases={edm:"electronic",electronica:"electronic",dance:"electronic","r&b":"r&b/soul",soul:"r&b/soul",cantopop:"pop",mandopop:"pop"};
    return [features?.genre,features?.genreSecondary].filter(Boolean).flatMap(value=>String(value).toLowerCase().split(/[\/,;&+|]+/)).map(value=>aliases[value.trim()]||value.trim()).filter(value=>value&&value!=="unknown"&&value!=="mixed");
  }
  function dailyFeatureCompleteness(features){return (features?.spectrumId?1:0)+(features?.mfcc?.length>=8?2:0)+(dailyGenreTokens(features).length?1.5:0)+(Number.isFinite(features?.bpm)?.6:0)+(Number.isFinite(features?.energy)?.4:0);}
  function dailyFeatureSimilarity(anchor,candidate){
    if(!anchor||!candidate)return 0;
    const aGenres=dailyGenreTokens(anchor),bGenres=dailyGenreTokens(candidate),genreKnown=aGenres.length&&bGenres.length;
    const genre=genreKnown?(aGenres.some(value=>bGenres.includes(value))?1:0):.28;
    const mfcc=anchor.mfcc?.length>=8&&candidate.mfcc?.length>=8?mfccSimilarity(candidate.mfcc,anchor.mfcc):null;
    const bpm=Number.isFinite(anchor.bpm)&&Number.isFinite(candidate.bpm)?Math.exp(-Math.abs(anchor.bpm-candidate.bpm)/24):null;
    const energy=Number.isFinite(anchor.energy)&&Number.isFinite(candidate.energy)?Math.exp(-Math.abs(anchor.energy-candidate.energy)/.22):null;
    let score=genre*.54,weight=.54;
    if(mfcc!==null){score+=mfcc*.34;weight+=.34;}if(bpm!==null){score+=bpm*.07;weight+=.07;}if(energy!==null){score+=energy*.04;weight+=.04;}
    if(anchor.spectrumId&&candidate.spectrumId){score+=.01;weight+=.01;}
    score/=weight;
    // A known cross-genre jump is allowed only when MFCC provides unusually
    // strong acoustic evidence. This prevents an EDM cluster from drifting
    // into unrelated singer-songwriter Pop through generic preference weight.
    if(genreKnown&&!genre&&!(mfcc!==null&&mfcc>=.76))score*=.22;
    return clamp(score,0,1);
  }
  function generateDailyMix(count){
    const remaining=playlist.map((track,index)=>({index,features:trackFeatureSnapshot(track),completeness:dailyFeatureCompleteness(trackFeatureSnapshot(track))})).filter(item=>item.index!==currentIndex),picked=[];
    if(!remaining.length)return picked;
    const currentFeatures=currentIndex>=0?trackFeatureSnapshot(playlist[currentIndex]):null;
    let anchor=currentFeatures&&dailyFeatureCompleteness(currentFeatures)>=3?currentFeatures:null;
    if(!anchor){
      const anchorPool=remaining.filter(item=>item.completeness>=2.5),pool=anchorPool.length?anchorPool:remaining;
      const anchorItem=weightedRandom(pool,pool.map(item=>Math.max(.1,item.completeness)*(neuralModel?.mature?recommendationScore(playlist[item.index],{surface:"daily-anchor"}).score:1)));
      anchor=anchorItem.features;
    }
    while(picked.length<Math.min(count,remaining.length)){
      const scored=remaining.map(item=>{
        const anchorScore=dailyFeatureSimilarity(anchor,item.features);
        const clusterScore=picked.length?picked.reduce((sum,index)=>sum+dailyFeatureSimilarity(trackFeatureSnapshot(playlist[index]),item.features),0)/picked.length:anchorScore;
        const coherence=anchorScore*.76+clusterScore*.24,preference=neuralModel?.mature?recommendationScore(playlist[item.index],{surface:"daily"}).score:1;
        return{item,coherence,weight:Math.pow(Math.max(.025,coherence),7)*Math.sqrt(preference)*Math.max(.65,item.completeness/4.5)};
      }).sort((a,b)=>b.coherence-a.coherence);
      const shortlist=scored.slice(0,Math.max(2,Math.ceil(scored.length*.22))),choice=weightedRandom(shortlist,shortlist.map(entry=>entry.weight));
      picked.push(choice.item.index);remaining.splice(remaining.indexOf(choice.item),1);
    }
    GPDatabase.saveRecommendations({id:"daily",generatedAt:Date.now(),modelConfidence:neuralModel?.confidence||0,mode:"feature-clustered",anchorSpectrumId:anchor?.spectrumId||null,tracks:picked.map(i=>neuralTrackId(playlist[i]))}).catch(()=>{});return picked;
  }
  function settleBehaviorProgress(){
    if(!behaviorRuntime.trackId||!audio||audio.paused||audio.ended)return;const now=performance.now(),media=finiteNumber(audio.currentTime,behaviorRuntime.lastMediaAt),mediaDelta=media-behaviorRuntime.lastMediaAt,wallDelta=(now-behaviorRuntime.lastWallAt)/1000;
    if(mediaDelta>0&&mediaDelta<=Math.max(5,wallDelta+1.5))behaviorRuntime.listened+=Math.min(mediaDelta,wallDelta+1.5);behaviorRuntime.lastWallAt=now;behaviorRuntime.lastMediaAt=media;
  }
  function resetBehaviorMediaClock(){behaviorRuntime.lastWallAt=performance.now();behaviorRuntime.lastMediaAt=finiteNumber(audio.currentTime,0);}
  function beginBehaviorTrack(track,source="automatic"){
    behaviorRuntime={trackId:neuralTrackId(track),startedAt:Date.now(),lastWallAt:performance.now(),lastMediaAt:finiteNumber(audio.currentTime,0),listened:0,checkpoint:0,source};sessionPreference.recentTrackIds.push(behaviorRuntime.trackId);if(sessionPreference.recentTrackIds.length>20)sessionPreference.recentTrackIds.shift();pendingSelectionSource="automatic";
  }
  function emitListeningCheckpoint(reason="periodic"){
    settleBehaviorProgress();const t=playlist[currentIndex];if(!t)return;const delta=behaviorRuntime.listened-behaviorRuntime.checkpoint;if(delta<8&&reason==="periodic")return;if(delta>0){behaviorRuntime.checkpoint=behaviorRuntime.listened;recordBehaviorEvent("listen_duration",t,{actualPlaybackSeconds:delta,totalActualPlaybackSeconds:behaviorRuntime.listened,reason,selectionSource:behaviorRuntime.source});}
  }
  function recordSkip(track,context={}){settleBehaviorProgress();const duration=finiteNumber(audio.duration,finiteNumber(track?.duration,0)),position=finiteNumber(audio.currentTime,0),ratio=duration?position/duration:0;recordBehaviorEvent("skip",track,{...context,position,duration,progressRatio:ratio,actualPlaybackSeconds:behaviorRuntime.listened,selectionSource:behaviorRuntime.source});behaviorRuntime.checkpoint=behaviorRuntime.listened;}
  function recordComplete(track,context={}){settleBehaviorProgress();recordBehaviorEvent("complete",track,{...context,duration:finiteNumber(audio.duration,finiteNumber(track?.duration,0)),actualPlaybackSeconds:behaviorRuntime.listened,selectionSource:behaviorRuntime.source});behaviorRuntime.checkpoint=behaviorRuntime.listened;incrementPlayCount();}
  function judgeAndRecordTransition(reason="transition"){const t=playlist[currentIndex];if(!t||!audio.duration)return;const ratio=audio.currentTime/audio.duration;if(ratio>=.9)recordComplete(t,{reason});else recordSkip(t,{reason});}
  setInterval(()=>emitListeningCheckpoint("periodic"),30000);
  setTimeout(async()=>{
    try{const cached=await GPDatabase.getUserModel("default");if(cached?.version===NEURAL_MODEL_VERSION)neuralModel=cached;if(!cached||cached.version!==NEURAL_MODEL_VERSION||Date.now()-cached.updatedAt>6*3600000)scheduleUserModelRefresh();}catch(error){scheduleUserModelRefresh();}
  },0);
  let overrideQueue = null; // array of playlist indices, used by 每日推荐 playback
  let lastMix = null,dailyMixRefreshTimer=0;
  function refreshDailyMix(){
    lastMix=playlist.length>=2?generateDailyMix(10):null;
    $("#playMixBtn").style.display=lastMix?.length?"inline-flex":"none";
    renderRecommendList();
  }
  function scheduleDailyMixRefresh(delay=80){clearTimeout(dailyMixRefreshTimer);dailyMixRefreshTimer=setTimeout(refreshDailyMix,delay);}
  function renderRecommendList(){
    const el = $("#recommendList");
    if(playlist.length < 2){
      el.innerHTML = `<div class="recommend-empty">${tr("歌单里至少要有 2 首歌才能生成推荐","At least 2 songs are required to generate a mix")}</div>`;
      return;
    }
    if(!lastMix){lastMix=generateDailyMix(10);$("#playMixBtn").style.display=lastMix.length?"inline-flex":"none";}
    el.innerHTML = "";
    lastMix.forEach(idx => el.insertAdjacentHTML("beforeend", trackRowHTML(playlist[idx], idx,{showNumber:false,rowClass:"recommend-track"})));
    wireRows(el);
  }
  $("#playMixBtn").addEventListener("click", () => {
    if(!lastMix || !lastMix.length) return;
    replayMicroMotion($("#playMixBtn"),"gp-mix-play-motion",500);
    overrideQueue = lastMix.slice();
    playAt(overrideQueue[0],"recommendation");
  });

  /* ================= ambient wallpaper (3 modes) ================= */
  const accentPalettes = {
    navy:  ["#2C4870","#5C7FA8","#8FA8C4"],
    slate: ["#4A5560","#6B7785","#98A2AC"],
    forest:["#3A5A45","#5C8065","#8AAE8F"],
    wine:  ["#7A3B42","#9C5761","#BF8489"],
    bronze:["#8A6A3C","#AD8A55","#CBAF7C"],
    teal:  ["#2E6B6B","#4E8F8F","#7FB3B3"],
    mono:  ["#000000","#8e8e93","#ffffff"]
  };
  let accentKey = "navy";
  let adaptiveColorOn = false;
  function activeTheme(){return document.body.getAttribute("data-theme")==="dark"?"dark":"light";}
  function themeBaseRgb(theme=activeTheme()){return theme==="dark"?[0,0,0]:[238,240,244];}
  function accentSeedForTheme(key,theme=activeTheme()){
    if(key==="mono")return theme==="dark"?"#ffffff":"#000000";
    return accentPalettes[key]?.[theme==="dark"?1:0]||accentPalettes.navy[theme==="dark"?1:0];
  }
  function setAccent(key,{refreshAmbient=true,persist=true}={}){
    accentKey = key;
    const hexToRgbArray = hex => { const v=hex.replace("#",""); return [parseInt(v.slice(0,2),16),parseInt(v.slice(2,4),16),parseInt(v.slice(4,6),16)]; };
    const primary=accentSeedForTheme(key);
    commitAccentRgb(hexToRgbArray(primary));
    $$(".swatch").forEach(s => s.classList.toggle("active", s.dataset.k===key));
    if(refreshAmbient)updateAmbient();if(persist)savePrefs();
  }
  function srgbToLinear(value){value=Math.max(0,Math.min(255,value))/255;return value<=.04045?value/12.92:Math.pow((value+.055)/1.055,2.4);}
  function linearToSrgb(value){value=Math.max(0,Math.min(1,value));return Math.round(255*(value<=.0031308?12.92*value:1.055*Math.pow(value,1/2.4)-.055));}
  function rgbToOklab(r,g,b){
    r=srgbToLinear(r);g=srgbToLinear(g);b=srgbToLinear(b);
    const l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b);
    const m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b);
    const s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
    return [.2104542553*l+.793617785*m-.0040720468*s,1.9779984951*l-2.428592205*m+.4505937099*s,.0259040371*l+.7827717662*m-.808675766*s];
  }
  function oklabToRgb(L,a,b){
    const l=Math.pow(L+.3963377774*a+.2158037573*b,3);
    const m=Math.pow(L-.1055613458*a-.0638541728*b,3);
    const s=Math.pow(L-.0894841775*a-1.291485548*b,3);
    return [linearToSrgb(4.0767416621*l-3.3077115913*m+.2309699292*s),linearToSrgb(-1.2684380046*l+2.6097574011*m-.3413193965*s),linearToSrgb(-.0041960863*l-.7034186147*m+1.707614701*s)];
  }
  function readCurrentBackgroundRgb(){
    // Theme transitions animate the rendered body color for 500 ms. Accent
    // calculations must use the destination theme, never that transient frame.
    return themeBaseRgb();
  }
  function relativeLuminance([r,g,b]){return .2126*srgbToLinear(r)+.7152*srgbToLinear(g)+.0722*srgbToLinear(b);}
  function contrastRatio(rgbA,rgbB){const a=relativeLuminance(rgbA),b=relativeLuminance(rgbB);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);}
  function mixRgb(base,overlay,alpha){return base.map((value,index)=>Math.round(value*(1-alpha)+overlay[index]*alpha));}
  let lastFavoriteBackdropPalette=null;
  function currentAccentRgb(){const values=getComputedStyle(document.documentElement).getPropertyValue("--accent-rgb").match(/[\d.]+/g);return values?.length>=3?values.slice(0,3).map(Number):[44,72,112];}
  function commitAccentRgb(rgb,{refreshFavorite=true}={}){
    const clean=rgb.slice(0,3).map(value=>Math.max(0,Math.min(255,Math.round(value))));
    const hex="#"+clean.map(value=>value.toString(16).padStart(2,"0")).join("");
    const contrast=contrastRatio([0,0,0],clean)>=contrastRatio([255,255,255],clean)?"#000000":"#ffffff";
    const root=document.documentElement,current=currentAccentRgb(),changed=current.some((value,index)=>Math.round(value)!==clean[index]);
    root.style.setProperty("--accent",hex);root.style.setProperty("--accent-rgb",clean.join(","));root.style.setProperty("--accent-contrast",contrast);root.style.setProperty("--turntable-accent-rgb",clean.join(","));
    if(changed)updateFavicon(hex,contrast);
    requestAnimationFrame(()=>drawMiniEq());
    if(refreshFavorite)updateFavoriteAnswerContrast();
    if(typeof scheduleTraditionalPiPRefresh==="function")scheduleTraditionalPiPRefresh(true);
    return clean;
  }
  function weightedPaletteTone(palette){
    const colors=(palette||[]).filter(color=>Array.isArray(color)&&color.length>=3).slice(0,3);
    if(!colors.length)return readCurrentBackgroundRgb();
    const weights=[.52,.3,.18];let total=0,tone=[0,0,0];
    colors.forEach((color,index)=>{const weight=weights[index]||.12;total+=weight;for(let channel=0;channel<3;channel++)tone[channel]+=Math.max(0,Math.min(255,color[channel]))*weight;});
    return tone.map(value=>Math.round(value/Math.max(total,.01)));
  }
  function readableAccentTint(seed,surface,minimum=4.5){
    if(contrastRatio(seed,surface)>=minimum)return seed.map(Math.round);
    let [L,a,b]=rgbToOklab(...seed),best=seed,bestContrast=contrastRatio(seed,surface);
    const towardLight=contrastRatio([245,245,245],surface)>contrastRatio([16,16,18],surface);
    for(let step=0;step<34;step++){
      L=Math.max(.18,Math.min(.88,L+(towardLight?.022:-.022)));
      const candidate=oklabToRgb(L,a,b),ratio=contrastRatio(candidate,surface);
      if(ratio>bestContrast){best=candidate;bestContrast=ratio;}
      if(ratio>=minimum)break;
    }
    return best.map(value=>Math.max(8,Math.min(247,Math.round(value))));
  }
  function paletteForCurrentSurface(palette=lastFavoriteBackdropPalette){
    const colors=(palette||[]).filter(color=>Array.isArray(color)&&color.length>=3).slice(0,3);
    if(colors.length)return colors;
    return (accentPalettes[accentKey]||accentPalettes.navy).map(hexToRgbArr);
  }
  function visualSurfaceAt(x,y,palette=lastFavoriteBackdropPalette){
    const base=themeBaseRgb(),colors=paletteForCurrentSurface(palette),theme=activeTheme();
    if(bgMode==="blur")return mixRgb(base,weightedPaletteTone(colors),theme==="dark"?.48:.62);
    const points=[[.205,.205],[.845,.405],[.405,.795]],vw=Math.max(1,innerWidth),vh=Math.max(1,innerHeight);
    let surface=base.slice();
    points.forEach((point,index)=>{const dx=x/vw-point[0],dy=y/vh-point[1],distance=Math.hypot(dx,dy),weight=Math.pow(Math.max(0,1-distance/.58),1.7),alpha=weight*(theme==="dark"?.34:.46);surface=mixRgb(surface,colors[index%colors.length],alpha);});
    return surface;
  }
  function elementSurface(element,palette=lastFavoriteBackdropPalette){const rect=element?.getBoundingClientRect?.();return rect?visualSurfaceAt(rect.left+rect.width/2,rect.top+rect.height/2,palette):themeBaseRgb();}
  function updateAdaptiveTextColors(palette=lastFavoriteBackdropPalette){
    const black=[12,12,14],white=[248,248,250];
    $$(".view-header h2").forEach(title=>{const surface=elementSurface(title,palette),color=contrastRatio(white,surface)>=contrastRatio(black,surface)?"#f8f8fa":"#0c0c0e";title.style.color=color;});
  }
  function updateContextualControlColors(palette=lastFavoriteBackdropPalette){
    const selectors="#addFilesBtn,#addFolderBtn,#sortBtn,#playMixBtn,.export-log-btn,.release-tag";
    $$(selectors).forEach(control=>{const surface=elementSurface(control,palette),light=activeTheme()==="light",tone=mixRgb(surface,light?[255,255,255]:[255,255,255],light?.42:.1),accented=mixRgb(tone,currentAccentRgb(),light?.035:.065);control.style.setProperty("--context-control-bg",`rgba(${accented.join(",")},${light?.74:.62})`);control.style.setProperty("--context-control-border",`rgba(${currentAccentRgb().join(",")},${light?.09:.14})`);});
  }
  function updateFavoriteAnswerContrast(palette=lastFavoriteBackdropPalette){
    const colors=(palette||[]).filter(color=>Array.isArray(color)&&color.length>=3).slice(0,3);
    if(colors.length)lastFavoriteBackdropPalette=colors.map(color=>color.slice(0,3));
    const source=colors.length?colors:(lastFavoriteBackdropPalette||[readCurrentBackgroundRgb()]);
    const ambient=weightedPaletteTone(source);
    const base=readCurrentBackgroundRgb(),influence=bgMode==="blur"?.46:(bgMode==="color"?.34:.24);
    const backdrop=mixRgb(base,ambient,influence),glass=mixRgb(backdrop,[255,255,255],.64),cardTone=mixRgb(glass,currentAccentRgb(),.075);
    const answer=readableAccentTint(currentAccentRgb(),cardTone,4.5);
    document.documentElement.style.setProperty("--favorite-answer-contrast",`rgb(${answer.join(",")})`);
    updateAdaptiveTextColors(source);updateContextualControlColors(source);
  }
  function accentContrastSurfaces(backgroundRgb){
    const dark=relativeLuminance(backgroundRgb)<.35;
    return [backgroundRgb,mixRgb(backgroundRgb,dark?[56,56,60]:[255,255,255],dark?.78:.84)];
  }
  function minimumSurfaceContrast(rgb,surfaces){return Math.min(...surfaces.map(surface=>contrastRatio(rgb,surface)));}
  function harmonizeCoverPalette(colors,backgroundRgb){
    const backgroundLab=rgbToOklab(...backgroundRgb);
    let totalWeight=0,coverL=0,coverA=0,coverB=0;
    colors.slice(0,5).forEach((color,index)=>{
      const lab=rgbToOklab(...color.map(value=>Math.max(0,Math.min(255,value))));
      const chroma=Math.hypot(lab[1],lab[2]);
      const weight=(1/(1+index*.72))*(.45+.55*Math.min(1,chroma/.14));
      totalWeight+=weight;coverL+=lab[0]*weight;coverA+=lab[1]*weight;coverB+=lab[2]*weight;
    });
    if(!totalWeight)return null;
    coverL/=totalWeight;coverA/=totalWeight;coverB/=totalWeight;
    // Blend the extracted cover centre with the actual rendered background in OKLab.
    // This preserves a unique cover hue while making it belong to the current theme.
    const backgroundInfluence=.16;
    let L=coverL*(1-backgroundInfluence)+backgroundLab[0]*backgroundInfluence;
    let a=coverA*(1-backgroundInfluence)+backgroundLab[1]*backgroundInfluence;
    let b=coverB*(1-backgroundInfluence)+backgroundLab[2]*backgroundInfluence;
    const chroma=Math.hypot(a,b),chromaCap=.06;
    if(chroma>chromaCap){const scale=chromaCap/chroma;a*=scale;b*=scale;}
    const backgroundIsDark=relativeLuminance(backgroundRgb)<.35;
    const contrastSurfaces=accentContrastSurfaces(backgroundRgb);
    L=backgroundIsDark?Math.max(.58,Math.min(.74,L)):Math.max(.3,Math.min(.54,L));
    const minimumContrast=4.8,maximumContrast=7;
    let rgb=oklabToRgb(L,a,b);
    const readableContrast=value=>Math.min(minimumSurfaceContrast(value,contrastSurfaces),contrastRatio(value,mixRgb(contrastSurfaces[1],value,.12)));
    for(let step=0;step<36&&readableContrast(rgb)<minimumContrast;step++){
      L=Math.max(.25,Math.min(.82,L+(backgroundIsDark?.022:-.022)));
      rgb=oklabToRgb(L,a,b);
    }
    for(let step=0;step<14&&contrastRatio(rgb,backgroundRgb)>maximumContrast;step++){
      const nextL=Math.max(.25,Math.min(.82,L+(backgroundIsDark?-.018:.018)));
      const nextRgb=oklabToRgb(nextL,a,b);
      if(readableContrast(nextRgb)<minimumContrast)break;
      L=nextL;rgb=nextRgb;
    }
    return rgb;
  }
  let adaptiveAccentRequestToken=0;
  let adaptivePaletteCache={trackId:null,colors:null};
  const adaptivePaletteByTrack=new Map();
  function adaptivePaletteKey(track){return track&&(track.spectrumId||track.contentKey||track.id);}
  function refreshAdaptiveAccentForTheme(){
    if(!adaptiveColorOn)return;
    const track=playlist[currentIndex];
    const key=adaptivePaletteKey(track),palette=(key&&adaptivePaletteByTrack.get(key))||(track&&adaptivePaletteCache.trackId===track.id?adaptivePaletteCache.colors:null);
    if(palette?.length){const safe=harmonizeCoverPalette(palette,themeBaseRgb());if(safe)commitAccentRgb(safe);}
    else setAccent(accentKey,{refreshAmbient:false,persist:false});
  }
  async function applyAdaptiveAccent(requestToken=null){
    if(!adaptiveColorOn)return;
    if(requestToken===null)requestToken=++adaptiveAccentRequestToken;
    const themeSnapshot=document.body.getAttribute("data-theme"),t=playlist[currentIndex];
    if(!t||!t.coverUrl){setAccent(accentKey,{refreshAmbient:false,persist:false});return;}
    const colors=await getDominantColors(t.coverUrl,5);
    if(!colors?.length||playlist[currentIndex]!==t||requestToken!==adaptiveAccentRequestToken||document.body.getAttribute("data-theme")!==themeSnapshot)return;
    const canonicalColors=colors.map(color=>color.slice(0,3)),key=adaptivePaletteKey(t);
    adaptivePaletteCache={trackId:t.id,colors:canonicalColors};if(key)adaptivePaletteByTrack.set(key,canonicalColors);
    const harmonized=harmonizeCoverPalette(canonicalColors,themeBaseRgb(themeSnapshot));if(!harmonized)return;
    commitAccentRgb(harmonized,{refreshFavorite:false});updateFavoriteAnswerContrast(colors);
  }
  function updateFavicon(accent, contrast){
    accent = accent || "#0A84FF"; contrast = contrast || "#ffffff";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="${accent}"/><rect x="9" y="13" width="3" height="7" rx="1.5" fill="${contrast}"/><rect x="14.5" y="8" width="3" height="16" rx="1.5" fill="${contrast}"/><rect x="20" y="11" width="3" height="10" rx="1.5" fill="${contrast}"/></svg>`;
    const link = document.getElementById("faviconLink");
    if(link) link.href = "data:image/svg+xml," + encodeURIComponent(svg);
  }
  function getDominantColors(imgUrl, count){
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try{
          const w=40, h=40;
          const canvas = document.createElement("canvas");
          canvas.width=w; canvas.height=h;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img,0,0,w,h);
          const data = ctx.getImageData(0,0,w,h).data;
          const buckets = {};
          for(let i=0;i<data.length;i+=4){
            const r=data[i],g=data[i+1],b=data[i+2],a=data[i+3];
            if(a<128) continue;
            const key = [Math.round(r/24)*24, Math.round(g/24)*24, Math.round(b/24)*24].join(",");
            buckets[key] = (buckets[key]||0)+1;
          }
          let sorted = Object.entries(buckets).sort((a,b)=>b[1]-a[1]).map(e=>e[0].split(",").map(Number));
          if(sorted.length===0){ resolve(null); return; }
          resolve(sorted.slice(0,count));
        }catch(e){ resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = imgUrl;
    });
  }
  let coverColorMotionFrame=0;
  function stopCoverColorMotion(){
    if(coverColorMotionFrame)cancelAnimationFrame(coverColorMotionFrame);coverColorMotionFrame=0;
  }
  function startCoverColorMotion(){
    // GP Motion Engine 1.3: every ambient background remains static.
    stopCoverColorMotion();
  }
  function syncCoverColorMotion(active){
    $("#ambientGlow").classList.remove("cover-color-motion");
    stopCoverColorMotion();
  }
  async function updateAmbient(){
    const myToken = ++ambientToken;
    const track = playlist[currentIndex];
    const cover = track && track.coverUrl;
    const blurLayer = $("#ambientBlur");
    const glowLayer = $("#ambientGlow");
    syncCoverColorMotion(bgMode === "color" && !!cover);

    if(bgMode === "blur"){
      if(cover){
        blurLayer.style.backgroundImage = `url(${cover})`;
        glowLayer.style.display = "none";
        blurLayer.style.display = "block";
        getDominantColors(cover,3).then(colors=>{if(myToken===ambientToken&&colors?.length)updateFavoriteAnswerContrast(colors);});
        requestAnimationFrame(refreshScrollEdgeFrames);
        return;
      } else {
        blurLayer.style.display = "none";
        glowLayer.style.display = "block";
      }
    } else {
      blurLayer.style.display = "none";
      glowLayer.style.display = "block";
    }

    let palette = null;
    if(bgMode === "color" && cover){
      palette = await getDominantColors(cover, 3);
      if(myToken !== ambientToken) return; // stale
    }
    if(!palette){
      const seed = hashString(track ? (track.artist+track.title) : accentKey);
      palette = accentPalettes[accentKey].map(hexToRgbArr);
      updateFavoriteAnswerContrast(palette);
      ["blob1","blob2","blob3"].forEach((id,i) => {
        const c = palette[i%palette.length];
        $("#"+id).style.background = `radial-gradient(circle at 50% 50%, rgb(${c[0]},${c[1]},${c[2]}) 0%, transparent 70%)`;
        $("#"+id).style.filter = `hue-rotate(${(seed+i*40)%60-30}deg)`;
      });
      requestAnimationFrame(refreshScrollEdgeFrames);
      return;
    }
    updateFavoriteAnswerContrast(palette);
    ["blob1","blob2","blob3"].forEach((id,i) => {
      const c = palette[i%palette.length];
      $("#"+id).style.background = `radial-gradient(circle at 50% 50%, rgb(${c[0]},${c[1]},${c[2]}) 0%, transparent 70%)`;
      $("#"+id).style.filter = "";
    });
    requestAnimationFrame(refreshScrollEdgeFrames);
  }

  /* ================= art / cover ================= */
  let discAngle=0,discVelocity=0,discTargetVelocity=0,discRotationFrame=0,discRotationStamp=0,discStopStarted=0,discStopVelocity=0;
  const DISC_CRUISE_VELOCITY=360/14,DISC_SETTLE_MS=720;
  function drawDiscRotation(){const rotor=$("#discRotor");if(rotor)rotor.style.transform=`rotate(${discAngle.toFixed(3)}deg) translateZ(0)`;}
  function runDiscRotation(now){
    const dt=Math.min(.05,Math.max(0,(now-(discRotationStamp||now))/1000));discRotationStamp=now;
    if(discTargetVelocity>0){
      discStopStarted=0;discVelocity+=(discTargetVelocity-discVelocity)*(1-Math.exp(-7.5*dt));
    }else if(discStopStarted){
      const progress=Math.min(1,(now-discStopStarted)/DISC_SETTLE_MS);discVelocity=discStopVelocity*Math.pow(1-progress,2.35);
      if(progress>=1){discVelocity=0;discStopStarted=0;}
    }else discVelocity=0;
    discAngle=(discAngle+discVelocity*dt)%360;drawDiscRotation();
    if(discTargetVelocity>0||discStopStarted)discRotationFrame=requestAnimationFrame(runDiscRotation);
    else{discVelocity=0;discRotationFrame=0;discRotationStamp=0;drawDiscRotation();}
  }
  function syncDiscRotationTimeline(playing){
    if(playing){discTargetVelocity=DISC_CRUISE_VELOCITY;discStopStarted=0;}
    else{discTargetVelocity=0;discStopVelocity=Math.max(0,discVelocity);discStopStarted=discStopVelocity>.001?performance.now():0;}
    if(!discRotationFrame){discRotationStamp=performance.now();discRotationFrame=requestAnimationFrame(runDiscRotation);}
  }
  function resetDiscRotationTimeline(){
    if(discRotationFrame)cancelAnimationFrame(discRotationFrame);
    discRotationFrame=0;discRotationStamp=0;discAngle=0;discVelocity=0;discTargetVelocity=0;discStopStarted=0;discStopVelocity=0;drawDiscRotation();
  }
  let currentNowTitleText="",titleMeasureTimer=0,titleResizeTimer=0,titleMarqueeRevision=0,titleMarqueeAnimation=null,lastTitleLayoutScale=0;
  function stopNowTitleMarquee(){
    clearTimeout(titleMeasureTimer);titleMeasureTimer=0;
    if(titleMarqueeAnimation){titleMarqueeAnimation.cancel();titleMarqueeAnimation=null;}
  }
  function renderNowTitleStart(host){
    host.classList.remove("is-marquee");host.classList.add("marquee-pending");
    const span=document.createElement("span");span.className="track-title-text";span.textContent=currentNowTitleText;
    host.replaceChildren(span);return span;
  }
  function measureNowTitleMarquee(revision,attempt=0){
    if(revision!==titleMarqueeRevision)return;
    const host=$("#nowTitle");if(!host)return;
    let span=host.querySelector(":scope > .track-title-text");
    if(!span)span=renderNowTitleStart(host);
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(revision!==titleMarqueeRevision||!span.isConnected)return;
      const spanRect=span.getBoundingClientRect();
      const layoutScale=Number(getComputedStyle($("#appShell")).zoom)||1;
      /* getBoundingClientRect is post-zoom while CSS transforms use pre-zoom
         CSS pixels. Mixing the two under-travelled by ~30% in compact Edge. */
      const naturalWidth=layoutScale>0?spanRect.width/layoutScale:0,available=host.clientWidth;
      if(layoutScale>0)lastTitleLayoutScale=layoutScale;
      if(available<=1||naturalWidth<=1){
        if(attempt<30)titleMeasureTimer=setTimeout(()=>measureNowTitleMarquee(revision,attempt+1),100);
        return;
      }
      if(naturalWidth<=available-28){host.classList.remove("marquee-pending");return;}
      const track=document.createElement("span");track.className="track-title-marquee-track";
      track.style.setProperty("--title-copy-width",`${naturalWidth.toFixed(3)}px`);
      const copy=span.cloneNode(true);copy.setAttribute("aria-hidden","true");track.append(span,copy);host.replaceChildren(track);
      host.classList.remove("marquee-pending");host.classList.add("is-marquee");
      const gap=parseFloat(getComputedStyle(track).columnGap)||88,distance=naturalWidth+gap;
      /* Keep perceived speed stable after responsive CSS zoom. Movement is
         linear from the first moving frame to the last moving frame. */
      const visibleDistance=distance*layoutScale,initialHold=750,endHold=650;
      const travel=Math.max(3400,visibleDistance/40*1000),total=initialHold+travel+endHold;
      const start=initialHold/total,finish=(initialHold+travel)/total;
      titleMarqueeAnimation=track.animate([
        {transform:"translate3d(0,0,0)",offset:0,easing:"linear"},
        {transform:"translate3d(0,0,0)",offset:start,easing:"linear"},
        {transform:`translate3d(${-distance.toFixed(2)}px,0,0)`,offset:finish,easing:"linear"},
        {transform:`translate3d(${-distance.toFixed(2)}px,0,0)`,offset:1,easing:"linear"}
      ],{duration:total,iterations:Infinity,easing:"linear"});
    }));
  }
  function refreshNowTitleMarquee(){
    const host=$("#nowTitle");if(!host)return;
    stopNowTitleMarquee();const revision=++titleMarqueeRevision;renderNowTitleStart(host);measureNowTitleMarquee(revision);
  }
  function refreshNowTitleMarqueeForScale(){
    const host=$("#nowTitle");if(!host||!host.clientWidth)return;
    const scale=Number(getComputedStyle($("#appShell")).zoom)||1;
    if(!lastTitleLayoutScale||Math.abs(scale-lastTitleLayoutScale)>.002)refreshNowTitleMarquee();
  }
  function setNowPlayingTitle(text){currentNowTitleText=text||"";refreshNowTitleMarquee();}
  window.addEventListener("resize",()=>{clearTimeout(titleResizeTimer);titleResizeTimer=setTimeout(refreshNowTitleMarquee,110);},{passive:true});
  document.fonts?.ready?.then(()=>requestAnimationFrame(refreshNowTitleMarquee));
  function updateArtDisplay(){
    const t = playlist[currentIndex];
    const rotorCover = $("#rotorCover"), staticCover = $("#staticCover"), discIcon = $("#discIcon"), discRotor = $("#discRotor");
    const cover = t && t.coverUrl;
    const staticMode = coverDisplayMode === "static" && !!cover;
    $("#artStage").classList.toggle("static-mode",staticMode);
    if(coverDisplayMode === "static" && cover){
      discRotor.style.visibility = "hidden";
      staticCover.style.display = "block"; staticCover.src = cover;
    } else {
      discRotor.style.visibility = "visible";
      staticCover.style.display = "none";
      if(cover){ rotorCover.style.display="block"; rotorCover.src=cover; discIcon.style.display="none"; }
      else { rotorCover.style.display="none"; discIcon.style.display="flex"; }
    }
    $("#diskReader").classList.toggle("engaged",isPlaying&&!staticMode);
  }
  function searchInputSafe(){ const el = $("#search"); return el ? el.value : ""; }
  function showToast(message){
    const lifetime=3000,toast=document.createElement("div");
    toast.className="toast-msg";toast.textContent=message;toast.style.setProperty("--toast-life",`${lifetime}ms`);
    $("#toastStack").appendChild(toast);
    setTimeout(()=>toast.classList.add("leaving"),lifetime);
    setTimeout(()=>toast.remove(),lifetime+260);
  }

  /* ================= rendering track lists ================= */
  let libraryRenderCommits=0;
  function trackRowHTML(t, idx,options={}){
    const showNumber=options.showNumber!==false,rowClass=options.rowClass?` ${options.rowClass}`:"";
    const thumb=t.thumbUrl||t.coverUrl;
    const cover = thumb ? `<img src="${thumb}" class="track-thumb" loading="lazy" decoding="async">` :
      `<div class="track-thumb"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>`;
    return `
      <div class="track-item ripple-target${idx===currentIndex?' playing':''}${rowClass}" data-idx="${idx}">
        ${showNumber?`<div class="track-num">${idx===currentIndex && isPlaying ? '<svg viewBox="0 0 24 24" fill="currentColor" style="width:13px;height:13px;color:var(--accent);"><path d="M8 5v14l11-7z"/></svg>' : idx+1}</div>`:""}
        ${cover}
        <div class="track-info"><div class="t-title">${escapeHtml(t.title)}</div><div class="t-artist">${escapeHtml(t.artist)}</div></div>
        <div class="track-dur">${t.duration ? fmtTime(t.duration) : "--:--"}</div>
        <div class="track-actions">
          <button class="track-action queue-next ripple-target" data-idx="${idx}" title="下一首播放" aria-label="下一首播放"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path class="list-next-triangle" d="M5 5l10 7-10 7z"/><path class="list-next-echo" d="M19 5v14"/><path class="list-next-bar" d="M19 5v14"/></svg></button>
          <button class="track-action queue-add ripple-target" data-idx="${idx}" title="加入播放队列" aria-label="加入播放队列"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><g class="queue-bars"><path d="M4 6h9M4 12h7M4 18h7"/></g><path class="queue-plus-wave" d="M17 11v8M13 15h8"/><path class="queue-plus" d="M17 11v8M13 15h8"/></svg></button>
        </div>
      </div>`;
  }
  function wireRows(container){
    container.querySelectorAll(".track-item").forEach(item => {
      item.addEventListener("click", (e) => { if(e.target.closest(".track-actions,button")) return; playAt(+item.dataset.idx); });
    });
    container.querySelectorAll(".track-actions button").forEach(btn => btn.addEventListener("pointerdown",e=>e.stopPropagation()));
    container.querySelectorAll(".queue-next").forEach(btn => {
      btn.addEventListener("click", (e) => { e.stopPropagation(); enqueueTrack(+btn.dataset.idx, "next"); });
    });
    container.querySelectorAll(".queue-add").forEach(btn => {
      btn.addEventListener("click", (e) => { e.stopPropagation(); enqueueTrack(+btn.dataset.idx, "end"); });
    });
    container.querySelectorAll(".track-remove").forEach(btn => {
      btn.addEventListener("click", (e) => { e.stopPropagation(); removeTrack(+btn.dataset.idx); });
    });
  }
  const listActionHoverTimers=new WeakMap(),listActionMotionTimers=new WeakMap();
  function runListActionMotion(button){
    if(!button)return;clearTimeout(listActionMotionTimers.get(button));
    button.classList.remove("list-motion-run");void button.offsetWidth;button.classList.add("list-motion-run");
    listActionMotionTimers.set(button,setTimeout(()=>button.classList.remove("list-motion-run"),680));
  }
  document.addEventListener("pointerover",event=>{
    const button=event.target.closest?.(".track-action,.queue-drag-handle");if(!button||button.contains(event.relatedTarget))return;
    clearTimeout(listActionHoverTimers.get(button));listActionHoverTimers.set(button,setTimeout(()=>runListActionMotion(button),300));
  });
  document.addEventListener("pointerout",event=>{
    const button=event.target.closest?.(".track-action,.queue-drag-handle");if(!button||button.contains(event.relatedTarget))return;
    clearTimeout(listActionHoverTimers.get(button));
  });
  document.addEventListener("click",event=>{const button=event.target.closest?.(".track-action,.queue-drag-handle");if(button)runListActionMotion(button);},true);
  function render(filterText){
    libraryRenderCommits++;
    GP.performance.libraryRenderCommits=libraryRenderCommits;
    const q = (filterText||"").trim().toLowerCase();
    const listEl = $("#trackList"), emptyState = $("#emptyState"), listCount = $("#listCount");
    listEl.querySelectorAll(".track-item").forEach(n => n.remove());
    emptyState.style.display = playlist.length === 0 ? "block" : "none";
    const visibleIndices=playlist.map((_,idx)=>idx);
    if(librarySortMode==="artist")visibleIndices.sort((a,b)=>playlist[a].artist.localeCompare(playlist[b].artist,"zh-CN",{sensitivity:"base"})||playlist[a].title.localeCompare(playlist[b].title,"zh-CN"));
    if(librarySortMode==="title")visibleIndices.sort((a,b)=>playlist[a].title.localeCompare(playlist[b].title,"zh-CN",{sensitivity:"base"})||playlist[a].artist.localeCompare(playlist[b].artist,"zh-CN"));
    visibleIndices.forEach(idx => {
      const t=playlist[idx];
      const matches = !q || t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q);
      if(!matches) return;
      listEl.insertAdjacentHTML("beforeend", trackRowHTML(t, idx));
    });
    wireRows(listEl);
    if(listCount) listCount.textContent = tr(`${playlist.length} 首歌`,`${playlist.length} songs`);
    renderMiniQueue();
  }
  const SORT_LABELS={original:["排序：原始顺序","Sort: Original"],artist:["排序：歌手 A–Z","Sort: Artist A–Z"],title:["排序：歌名 A–Z","Sort: Title A–Z"]};
  function syncSortUI(){ $("#sortBtnText").textContent=SORT_LABELS[librarySortMode][uiLanguage==="en"?1:0]; $$("#sortPop button").forEach(button=>button.classList.toggle("active",button.dataset.sort===librarySortMode)); }
  $("#sortBtn").addEventListener("click",e=>{e.stopPropagation();setMotionPopover($("#sortPop"),!$("#sortPop").classList.contains("show"));});
  $("#sortPop").addEventListener("click",e=>{const button=e.target.closest("button");if(!button)return;librarySortMode=button.dataset.sort;syncSortUI();render(searchInputSafe());setMotionPopover($("#sortPop"),false);});
  document.addEventListener("click",e=>{if(!e.target.closest("#sortWrap"))setMotionPopover($("#sortPop"),false);});
  let miniQueueDefaultSignature="";
  function positionCurrentQueueRow(instantPosition=false){
    if(currentIndex<0)return;
    requestAnimationFrame(()=>{
      const body=$("#queueBody"),row=$("#miniQueueList")?.querySelector(`.queue-default-item[data-idx="${currentIndex}"]`);if(!body||!row)return;
      const rowTop=row.offsetTop,context=Math.max(104,row.offsetHeight*2.35+12),targetTop=Math.max(0,rowTop-context);
      if(instantPosition)body.scrollTop=targetTop;else body.scrollTo({top:targetTop,behavior:"smooth"});
    });
  }
  function renderMiniQueue(options={}){
    if(typeof syncTraditionalPiP==="function")queueMicrotask(syncTraditionalPiP);
    const instantPosition=options.instantPosition===true;
    const el = $("#miniQueueList");
    for(let i=playQueue.length-1;i>=0;i--){
      if(playlist.findIndex(track => track.id === playQueue[i]) === -1) playQueue.splice(i,1);
    }
    if(manualQueueActive&&playQueue.length===0)manualQueueActive=false;
    const summaryTitle=$(".queue-summary strong");
    if(!manualQueueActive){
      summaryTitle.textContent=tr("歌单顺序","Library Order");
      $("#queueCount").textContent=tr(`${playlist.length} 首歌`,`${playlist.length} songs`);
      $("#clearQueueBtn").style.display="none";
      const signature=`${playlist.length}:${hashString(playlist.map(track=>`${track.id}|${track.title}|${track.artist}|${track.duration||0}`).join("\u0001"))}`;
      const existingRows=el.querySelectorAll(".queue-default-item");
      if(miniQueueDefaultSignature===signature&&existingRows.length===playlist.length){
        existingRows.forEach(row=>row.classList.toggle("playing",+row.dataset.idx===currentIndex));
        positionCurrentQueueRow(instantPosition);return;
      }
      el.innerHTML="";miniQueueDefaultSignature=signature;
      if(playlist.length===0){el.innerHTML=`<div class="empty-state" style="padding:24px 10px;"><p>${tr("歌单是空的，先去「歌单」页导入音乐吧","Your library is empty. Import music from Library.")}</p></div>`;return;}
      el.insertAdjacentHTML("beforeend",`<div class="queue-default-note">${tr("默认显示歌曲在原歌单中的位置；手动加入后会切换为独立播放列表。","Shows original library positions; manual additions switch to a custom queue.")}</div>`);
      for(let idx=0;idx<playlist.length;idx++){
        const t=playlist[idx];
        const thumb=t.thumbUrl||t.coverUrl;
        const cover=thumb?`<img src="${thumb}" class="track-thumb" loading="lazy" decoding="async">`:`<div class="track-thumb"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>`;
        el.insertAdjacentHTML("beforeend",`<div class="track-item queue-default-item ripple-target${idx===currentIndex?' playing':''}" data-idx="${idx}"><div class="track-num">${idx+1}</div>${cover}<div class="track-info"><div class="t-title">${escapeHtml(t.title)}</div><div class="t-artist">${escapeHtml(t.artist)}</div></div><div class="track-dur">${t.duration?fmtTime(t.duration):"--:--"}</div></div>`);
      }
      el.querySelectorAll(".queue-default-item").forEach(item=>item.addEventListener("click",()=>playAt(+item.dataset.idx)));
      positionCurrentQueueRow(instantPosition);
      return;
    }
    miniQueueDefaultSignature="";el.innerHTML="";
    summaryTitle.textContent=tr("手动播放列表","Manual Queue");
    $("#queueCount").textContent=tr(`${playQueue.length} 首等待`,`${playQueue.length} queued`);
    $("#clearQueueBtn").style.display="block";$("#clearQueueBtn").disabled=false;
    playQueue.forEach((trackId, queuePos) => {
      const idx = playlist.findIndex(track => track.id === trackId);
      if(idx === -1) return;
      const t = playlist[idx];
      const thumb=t.thumbUrl||t.coverUrl;
      const cover = thumb ? `<img src="${thumb}" class="track-thumb" loading="lazy" decoding="async">` :
        `<div class="track-thumb"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>`;
      el.insertAdjacentHTML("beforeend", `
        <div class="track-item queue-item" data-qpos="${queuePos}" data-track-id="${trackId}" data-idx="${idx}">
          <div class="track-num">${queuePos+1}</div>${cover}
          <div class="track-info"><div class="t-title">${escapeHtml(t.title)}</div><div class="t-artist">${escapeHtml(t.artist)}</div></div>
          <div class="track-dur">${t.duration ? fmtTime(t.duration) : "--:--"}</div>
          <button class="track-action track-remove queue-remove ripple-target" data-qpos="${queuePos}" title="从播放队列移除" aria-label="从播放队列移除"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg></button>
          <button class="queue-drag-handle" data-qpos="${queuePos}" title="拖拽排序" aria-label="拖拽排序"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path class="drag-line drag-line-top" d="M5 8h14"/><path class="drag-line drag-line-middle" d="M5 12h14"/><path class="drag-line drag-line-bottom" d="M5 16h14"/></svg></button>
        </div>`);
    });
    el.querySelectorAll(".queue-item").forEach(item => {
      item.addEventListener("click", e => { if(queueSuppressClick || e.target.closest("button")) return; playQueuedAt(+item.dataset.qpos); });
    });
    el.querySelectorAll(".queue-remove").forEach(btn => {
      btn.addEventListener("click", e => { e.stopPropagation(); removeQueuedAt(+btn.dataset.qpos); });
    });
    el.querySelectorAll(".queue-drag-handle").forEach(handle => {
      handle.addEventListener("pointerdown",e=>{
        if(e.pointerType==="mouse"&&e.button!==0)return;
        e.preventDefault();e.stopPropagation();queueDragFrom=+handle.dataset.qpos;
        const rows=$$("#miniQueueList .queue-item");
        queueDragState={
          pointerId:e.pointerId,from:queueDragFrom,startX:e.clientX,startY:e.clientY,lastY:e.clientY,
          active:false,insertionPos:queueDragFrom,
          rowCenters:rows.map(row=>{const rect=row.getBoundingClientRect();return rect.top+rect.height/2;}),
          rowHeight:rows[queueDragFrom]?.offsetHeight||52
        };
        if(handle.setPointerCapture)handle.setPointerCapture(e.pointerId);
      });
    });
  }

  function clearQueueShiftVisuals(){
    $$("#miniQueueList .queue-item").forEach(row => row.classList.remove("queue-shift-up","queue-shift-down","dragging","drag-before","drag-after"));
    $("#miniQueueList").style.removeProperty("--queue-shift-distance");
  }
  function clearQueueDragVisuals(state){
    clearQueueShiftVisuals();
    $("#miniQueueList").classList.remove("queue-dragging");
    $$("#miniQueueList .queue-item").forEach(row=>{row.classList.remove("queue-lifted","queue-drag-source");row.style.removeProperty("--queue-drag-y");});
    if(state&&state.ghost){state.ghost.remove();state.ghost=null;}
  }
  function calculateQueueInsertion(state,clientY){
    const firstAfter=state.rowCenters.findIndex(center=>clientY<center);
    return firstAfter===-1?state.rowCenters.length:firstAfter;
  }
  function paintQueueDrag(){
    queueDragFrame=0;
    const state = queueDragState;
    if(!state||!state.active)return;
    const list = $("#miniQueueList");
    list.classList.add("queue-dragging");
    const source = list.querySelector(`.queue-item[data-qpos="${state.from}"]`);
    state.insertionPos=calculateQueueInsertion(state,state.lastY);
    clearQueueShiftVisuals();
    if(source&&!state.ghost){
      const rect=source.getBoundingClientRect();
      const ghost=source.cloneNode(true);
      ghost.removeAttribute("data-qpos");ghost.classList.remove("queue-lifted","queue-drag-source","queue-shift-up","queue-shift-down");ghost.classList.add("queue-drag-ghost");
      ghost.querySelectorAll("button").forEach(button=>button.setAttribute("tabindex","-1"));
      const shellScale=Math.max(.1,parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale"))||1);
      const ghostWidth=rect.width/shellScale,ghostHeight=rect.height/shellScale;
      Object.assign(ghost.style,{left:`${rect.left-(ghostWidth-rect.width)/2}px`,top:`${rect.top-(ghostHeight-rect.height)/2}px`,width:`${ghostWidth}px`,height:`${ghostHeight}px`});
      document.body.appendChild(ghost);state.ghost=ghost;state.ghostBaseScale=shellScale;
    }
    if(source){source.classList.add("queue-drag-source");list.style.setProperty("--queue-shift-distance",`${state.rowHeight}px`);}
    if(state.ghost)state.ghost.style.transform=`translate3d(0,${state.lastY-state.startY}px,0) scale(${(state.ghostBaseScale||1)*1.035})`;
    const insertion=state.insertionPos;
    $$("#miniQueueList .queue-item").forEach(row=>{const pos=+row.dataset.qpos;if(state.from<insertion&&pos>state.from&&pos<insertion)row.classList.add("queue-shift-up");if(state.from>insertion&&pos>=insertion&&pos<state.from)row.classList.add("queue-shift-down");});
  }
  document.addEventListener("pointermove", e => {
    const state = queueDragState;
    if(!state || state.pointerId !== e.pointerId) return;
    if(!state.active && Math.hypot(e.clientX-state.startX,e.clientY-state.startY) < 6) return;
    state.active = true;state.lastY=e.clientY;
    if(!queueDragFrame)queueDragFrame=requestAnimationFrame(paintQueueDrag);
    e.preventDefault();
  }, {passive:false});
  document.addEventListener("pointerup", e => {
    const state = queueDragState;
    if(!state || state.pointerId !== e.pointerId) return;
    if(queueDragFrame){cancelAnimationFrame(queueDragFrame);queueDragFrame=0;}
    queueDragState = null; queueDragFrom = null;
    if(!state.active){clearQueueDragVisuals(state);return;}
    e.preventDefault();
    queueSuppressClick = true;
    const ghostRect=state.ghost?.getBoundingClientRect()||null;
    moveQueuedTrack(state.from,calculateQueueInsertion(state,e.clientY),ghostRect);
    clearQueueDragVisuals(state);
    setTimeout(() => { queueSuppressClick = false; },0);
  });
  document.addEventListener("pointercancel", e => {
    if(!queueDragState || queueDragState.pointerId !== e.pointerId) return;
    if(queueDragFrame){cancelAnimationFrame(queueDragFrame);queueDragFrame=0;}
    const state=queueDragState;queueDragState = null; queueDragFrom = null; clearQueueDragVisuals(state);
  });

  function enqueueTrack(idx, placement){
    const track = playlist[idx];
    if(!track) return;
    const identity=neuralTrackId(track);
    const existingPos=playQueue.findIndex(trackId=>{
      const queued=playlist.find(item=>item.id===trackId);
      return queued&&(queued.id===track.id||neuralTrackId(queued)===identity);
    });
    if(existingPos!==-1){
      clearLibraryActionResidue();
      showToast(tr(`「${track.title}」已经在播放队列中`,`“${track.title}” is already in the queue`));
      return;
    }
    manualQueueActive=true;
    if(placement === "next") playQueue.unshift(track.id);
    else playQueue.push(track.id);
    recordBehaviorEvent("queue_add",track,{placement:placement||"end",movedExisting:false});
    renderMiniQueue();
    clearLibraryActionResidue();
    showToast(placement==="next"?tr(`已将「${track.title}」设为下一首`,`“${track.title}” will play next`):tr(`已将「${track.title}」加入播放列表`,`Added “${track.title}” to the queue`));
  }
  function clearLibraryActionResidue(){
    const library=$("#trackList");if(!library)return;
    library.querySelectorAll(".gp-press-held,.gp-press-release,.glow-pulse,.list-motion-run").forEach(element=>element.classList.remove("gp-press-held","gp-press-release","glow-pulse","list-motion-run"));
    if(library.contains(document.activeElement))document.activeElement.blur();
  }
  function releaseQueuePlaybackContext(){
    playingQueuedTrack=false;queueResumeIndex=null;
    if(pendingSelectionSource==="queue")pendingSelectionSource="sequential";
  }
  function removeQueuedAt(queuePos){
    if(queuePos < 0 || queuePos >= playQueue.length) return;
    const trackId=playQueue[queuePos],track=playlist.find(item=>item.id===trackId);
    playQueue.splice(queuePos,1);
    if(playQueue.length===0){manualQueueActive=false;releaseQueuePlaybackContext();}
    renderMiniQueue();
    showToast(track?tr(`已从播放队列移除「${track.title}」`,`Removed “${track.title}” from the queue`):tr("已从播放队列移除歌曲","Song removed from the queue"));
  }
  function clearPlayQueue(){
    const removedCount=playQueue.length;
    playQueue.length = 0;
    manualQueueActive=false;
    releaseQueuePlaybackContext();
    transitionQueueContent(()=>renderMiniQueue({instantPosition:true}));
    if(removedCount)showToast(tr(`已清空播放队列（${removedCount} 首）`,`Queue cleared (${removedCount} songs)`));
  }
  function moveQueuedTrack(from, insertionPos, ghostRect=null){
    if(from < 0 || from >= playQueue.length) return;
    const trackId = playQueue.splice(from,1)[0];
    if(from < insertionPos) insertionPos--;
    insertionPos = Math.max(0, Math.min(playQueue.length, insertionPos));
    playQueue.splice(insertionPos,0,trackId);
    renderMiniQueue();
    const dropped=$("#miniQueueList").querySelector(`.queue-item[data-qpos="${insertionPos}"]`);
    if(dropped&&ghostRect){
      const target=dropped.getBoundingClientRect(),dx=ghostRect.left-target.left,dy=ghostRect.top-target.top;
      dropped.animate([{transform:`translate3d(${dx}px,${dy}px,0) scale(1.035)`},{transform:"translate3d(0,0,0) scale(1)"}],{duration:240,easing:"cubic-bezier(.2,.82,.2,1)"});
      dropped.querySelector(".track-num")?.animate([{opacity:.45,transform:"scale(.9)"},{opacity:1,transform:"scale(1)"}],{duration:260,easing:"ease-out"});
    }
  }
  function takeNextQueuedIndex(){
    if(!manualQueueActive)return null;
    while(playQueue.length){
      const trackId = playQueue.shift();
      const idx = playlist.findIndex(track => track.id === trackId);
      if(idx !== -1){if(playQueue.length===0)manualQueueActive=false;renderMiniQueue();return idx;}
    }
    manualQueueActive=false;
    renderMiniQueue();
    return null;
  }
  function beginQueuedPlayback(){
    if(!playingQueuedTrack&&queueResumeIndex===null)queueResumeIndex=currentIndex;
    playingQueuedTrack=true;
  }
  function resumeAfterQueue(){
    if(!playingQueuedTrack)return false;
    const origin=queueResumeIndex;
    playingQueuedTrack=false;queueResumeIndex=null;
    if(origin===null||origin<0||origin>=playlist.length)return false;
    if(playMode==="repeatOne"){pendingSelectionSource="sequential";loadTrack(origin,true);return true;}
    if(playMode==="shuffle"){pendingSelectionSource="shuffle";loadTrack(nextShuffleIndex(origin),true);return true;}
    pendingSelectionSource="sequential";
    loadTrack((origin+1)%playlist.length,true);return true;
  }
  function playQueuedAt(queuePos){
    if(queuePos < 0 || queuePos >= playQueue.length) return;
    const trackId = playQueue.splice(queuePos,1)[0];
    const idx = playlist.findIndex(track => track.id === trackId);
    if(playQueue.length===0)manualQueueActive=false;renderMiniQueue();
    if(idx !== -1){beginQueuedPlayback();playAt(idx,"queue");}
  }
  $("#clearQueueBtn").addEventListener("click", clearPlayQueue);

  function removeTrack(idx){
    const removedTrack = playlist[idx];
    if(!removedTrack) return;
    flushHistory();
    if(idx === currentIndex){
      playbackIntentToken++;pendingPlayToken=0;wantsPlayback=false;decks.forEach(deck=>deck.pause());audio.src="";isPlaying=false;currentIndex=-1;
      $("#discRotor").classList.remove("spinning","paused");resetDiscRotationTimeline();$("#diskReader").classList.remove("engaged");
      setNowPlayingTitle(tr("未选择歌曲","No Song Selected")); $("#nowArtist").textContent = tr("拖入或导入音乐开始播放","Drop or import music to begin");
      seekProgress = 0; drawWaveform();
      updatePlayIcon(); updateArtDisplay(); updateAmbient();
    } else if(idx < currentIndex){ currentIndex--; }
    if(overrideQueue){ overrideQueue = overrideQueue.filter(i => i !== idx).map(i => i > idx ? i-1 : i); if(!overrideQueue.length) overrideQueue = null; }
    for(let i=playQueue.length-1;i>=0;i--){ if(playQueue[i] === removedTrack.id) playQueue.splice(i,1); }
    if(playQueue.length===0){manualQueueActive=false;releaseQueuePlaybackContext();}
    reservedSongIdentities.delete(songIdentity(removedTrack.artist,removedTrack.title));
    if(removedTrack.contentKey)reservedAudioFingerprints.delete(removedTrack.contentKey);
    if(removedTrack.coverUrl) URL.revokeObjectURL(removedTrack.coverUrl);
    if(removedTrack.thumbUrl) URL.revokeObjectURL(removedTrack.thumbUrl);
    URL.revokeObjectURL(removedTrack.url);
    playlist.splice(idx,1);
    invalidateHistoryTrackIndex();
    render(searchInputSafe());
    showToast(tr(`已从歌单移除「${removedTrack.title}」`,`Removed “${removedTrack.title}” from the library`));
  }

  /* ================= adding tracks (with embedded cover + genre) ================= */
  function normalizeSongIdentityPart(value){
    return String(value||"").normalize("NFKC").trim().toLocaleLowerCase().replace(/[‐‑‒–—]/g,"-").replace(/\s+/g," ").replace(/\s*(?:\(\d+\)|\[\d+\]|副本|copy)\s*$/i,"");
  }
  function songIdentity(artist,title){
    return `${normalizeSongIdentityPart(artist)}::${normalizeSongIdentityPart(title)}`;
  }
  const bytesToHex=bytes=>Array.from(bytes,byte=>byte.toString(16).padStart(2,"0")).join("");
  const bytesToAscii=bytes=>String.fromCharCode(...bytes);
  async function sha256Hex(value){
    const bytes=value instanceof Uint8Array?value:new TextEncoder().encode(String(value));
    return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));
  }
  async function readFileBytes(file,start,length){
    const safeStart=Math.max(0,Math.min(file.size,Math.floor(start)||0));
    const safeEnd=Math.max(safeStart,Math.min(file.size,safeStart+Math.max(0,Math.floor(length)||0)));
    return new Uint8Array(await file.slice(safeStart,safeEnd).arrayBuffer());
  }
  function uint32be(bytes,offset=0){return ((bytes[offset]||0)*0x1000000)+((bytes[offset+1]||0)<<16)+((bytes[offset+2]||0)<<8)+(bytes[offset+3]||0);}
  function uint32le(bytes,offset=0){return ((bytes[offset]||0)|((bytes[offset+1]||0)<<8)|((bytes[offset+2]||0)<<16)|((bytes[offset+3]||0)<<24))>>>0;}
  async function detectFlacPayload(file){
    const signature=await readFileBytes(file,0,4);if(bytesToAscii(signature)!=="fLaC")return null;
    let offset=4,flacPcmMd5=null;
    for(let block=0;block<128&&offset+4<=file.size;block++){
      const header=await readFileBytes(file,offset,4);if(header.length<4)break;
      const isLast=Boolean(header[0]&0x80),type=header[0]&0x7f,size=(header[1]<<16)|(header[2]<<8)|header[3];
      if(type===0&&size>=34){const streamInfo=await readFileBytes(file,offset+4,34);if(streamInfo.length===34){const md5=streamInfo.slice(18,34);if(md5.some(Boolean))flacPcmMd5=bytesToHex(md5);}}
      offset+=4+size;if(isLast)return {start:offset,end:file.size,format:"flac",flacPcmMd5,reliable:true};
    }
    return null;
  }
  async function detectMp3Payload(file){
    let start=0,end=file.size;
    const header=await readFileBytes(file,0,10);
    if(header.length===10&&bytesToAscii(header.slice(0,3))==="ID3"){
      const tagSize=((header[6]&0x7f)<<21)|((header[7]&0x7f)<<14)|((header[8]&0x7f)<<7)|(header[9]&0x7f);
      start=Math.min(end,10+tagSize+((header[5]&0x10)?10:0));
    }
    const id3v1=await readFileBytes(file,Math.max(start,end-128),128);
    if(id3v1.length===128&&bytesToAscii(id3v1.slice(0,3))==="TAG")end-=128;
    const apeFooter=await readFileBytes(file,Math.max(start,end-32),32);
    if(apeFooter.length===32&&bytesToAscii(apeFooter.slice(0,8))==="APETAGEX"){
      const apeSize=uint32le(apeFooter,12);if(apeSize>0&&apeSize<=end-start)end-=apeSize;
    }
    return {start,end:Math.max(start,end),format:"mp3",flacPcmMd5:null,reliable:true};
  }
  async function detectWavPayload(file){
    const header=await readFileBytes(file,0,12);if(header.length<12||bytesToAscii(header.slice(0,4))!=="RIFF"||bytesToAscii(header.slice(8,12))!=="WAVE")return null;
    let offset=12;
    for(let chunk=0;chunk<4096&&offset+8<=file.size;chunk++){
      const chunkHeader=await readFileBytes(file,offset,8);const id=bytesToAscii(chunkHeader.slice(0,4)),size=uint32le(chunkHeader,4);
      if(id==="data")return {start:offset+8,end:Math.min(file.size,offset+8+size),format:"wav",flacPcmMd5:null,reliable:true};
      offset+=8+size+(size&1);
    }
    return null;
  }
  async function detectMp4Payload(file){
    let offset=0;
    for(let atom=0;atom<4096&&offset+8<=file.size;atom++){
      const header=await readFileBytes(file,offset,16);if(header.length<8)break;
      let size=uint32be(header,0),headerSize=8;const type=bytesToAscii(header.slice(4,8));
      if(size===1&&header.length>=16){const view=new DataView(header.buffer,header.byteOffset,header.byteLength);const large=view.getBigUint64(8);size=Number(large>BigInt(Number.MAX_SAFE_INTEGER)?BigInt(file.size-offset):large);headerSize=16;}
      else if(size===0)size=file.size-offset;
      if(size<headerSize)break;
      if(type==="mdat")return {start:offset+headerSize,end:Math.min(file.size,offset+size),format:"mp4",flacPcmMd5:null,reliable:true};
      offset+=size;
    }
    return null;
  }
  async function detectOggPayload(file){
    let offset=0,headersSeen=0;
    for(let page=0;page<512&&offset+27<=file.size;page++){
      const fixed=await readFileBytes(file,offset,27);if(bytesToAscii(fixed.slice(0,4))!=="OggS")break;
      const segments=fixed[26],laces=await readFileBytes(file,offset+27,segments);let payloadSize=0;laces.forEach(value=>payloadSize+=value);
      const payloadStart=offset+27+segments,pageEnd=payloadStart+payloadSize;
      const probe=await readFileBytes(file,payloadStart,Math.min(payloadSize,64));const marker=bytesToAscii(probe);
      if(marker.includes("vorbis")||marker.startsWith("OpusHead")||marker.startsWith("OpusTags"))headersSeen++;
      else if(headersSeen>=2)return {start:offset,end:file.size,format:"ogg",flacPcmMd5:null,reliable:true};
      offset=pageEnd;
    }
    return null;
  }
  async function detectWmaPayload(file){
    const limit=Math.min(file.size,4*1024*1024),bytes=await readFileBytes(file,0,limit);
    const guid=[0x36,0x26,0xb2,0x75,0x8e,0x66,0xcf,0x11,0xa6,0xd9,0x00,0xaa,0x00,0x62,0xce,0x6c];
    outer:for(let i=0;i<=bytes.length-guid.length;i++){for(let j=0;j<guid.length;j++)if(bytes[i+j]!==guid[j])continue outer;return {start:i+50,end:file.size,format:"wma",flacPcmMd5:null,reliable:true};}
    return null;
  }
  async function detectAudioPayload(file){
    const name=String(file.name||"").toLowerCase();let bounds=null;
    if(name.endsWith(".flac"))bounds=await detectFlacPayload(file);
    else if(name.endsWith(".mp3"))bounds=await detectMp3Payload(file);
    else if(/\.(m4a|mp4)$/i.test(name))bounds=await detectMp4Payload(file);
    else if(/\.wav$/i.test(name))bounds=await detectWavPayload(file);
    else if(/\.(ogg|opus)$/i.test(name))bounds=await detectOggPayload(file);
    else if(/\.wma$/i.test(name))bounds=await detectWmaPayload(file);
    return bounds||{start:0,end:file.size,format:audioFormatFromName(name).toLowerCase()||"audio",flacPcmMd5:null,reliable:false};
  }
  async function recognizeAudioEssence(file){
    const bounds=await detectAudioPayload(file),sampleSize=Math.min(65536,Math.max(1,bounds.end-bounds.start));
    const payloadLength=Math.max(0,bounds.end-bounds.start),maxStart=Math.max(bounds.start,bounds.end-sampleSize);
    const starts=[bounds.start,Math.max(bounds.start,Math.min(maxStart,Math.floor(bounds.start+(payloadLength-sampleSize)/2))),maxStart];
    const samples=await Promise.all(starts.map(start=>readFileBytes(file,start,sampleSize)));
    const [anchorHead,anchorMiddle,anchorTail]=await Promise.all(samples.map(sha256Hex));
    const technicalSignature=`${bounds.format}:${payloadLength}`;
    const combined=await sha256Hex(`${technicalSignature}:${bounds.flacPcmMd5||"-"}:${anchorHead}:${anchorMiddle}:${anchorTail}`),spectrumId=`gpsid:v1:${combined}`;
    return {schemaVersion:GP_RECOGNITION_SCHEMA_VERSION,spectrumId,audioEssenceKey:spectrumId,anchorHead,anchorMiddle,anchorTail,
      flacPcmMd5:bounds.flacPcmMd5||null,technicalSignature,payloadLength,payloadStart:bounds.start,payloadEnd:bounds.end,
      format:bounds.format,reliable:bounds.reliable,matchPolicy:"exact-or-flac-md5-or-middle-plus-one",matchedBy:null,identityConfidence:bounds.reliable?"verified-new":"unreliable"};
  }
  GP.core.recognition=Object.freeze({schemaVersion:GP_RECOGNITION_SCHEMA_VERSION,recognizeAudioEssence,detectAudioPayload});
  function fileCacheIdentity(file){
    return `${file.size}:${file.lastModified||0}:${file.type||""}:${file.webkitRelativePath||file.name}`;
  }
  async function resolveTrackCacheByRecognition(recognition){
    if(!recognition?.spectrumId&&!recognition?.audioEssenceKey)return null;
    const spectrumId=recognition.spectrumId||recognition.audioEssenceKey;
    let record=await GPDatabase.getTrackCache(spectrumId).catch(()=>null);
    if(!record)record=await GPDatabase.getTrackCacheBySpectrumId(spectrumId).catch(()=>null);
    if(!record)record=await GPDatabase.getTrackCacheByEssenceKey(recognition.audioEssenceKey).catch(()=>null);
    if(record)return {record,matchedBy:"spectrumId:exact",identityConfidence:"verified"};
    if(recognition.flacPcmMd5){
      record=await GPDatabase.getTrackCacheByRecognitionIndex("flacPcmMd5",recognition.flacPcmMd5).catch(()=>null);
      if(record)return {record,matchedBy:"flacPcmMd5",identityConfidence:"verified"};
    }
    const matches=await Promise.all([
      GPDatabase.getTrackCacheByRecognitionIndex("anchorHead",recognition.anchorHead).catch(()=>null),
      GPDatabase.getTrackCacheByRecognitionIndex("anchorMiddle",recognition.anchorMiddle).catch(()=>null),
      GPDatabase.getTrackCacheByRecognitionIndex("anchorTail",recognition.anchorTail).catch(()=>null)
    ]);
    const candidates=Array.from(new Map(matches.filter(Boolean).map(candidate=>[candidate.spectrumId||candidate.audioEssenceKey||candidate.contentKey,candidate])).values());
    for(const candidate of candidates){
      const saved=candidate.recognition||{},sameStructure=saved.technicalSignature===recognition.technicalSignature&&Number(saved.payloadLength)===Number(recognition.payloadLength);
      const middle=saved.anchorMiddle===recognition.anchorMiddle,head=saved.anchorHead===recognition.anchorHead,tail=saved.anchorTail===recognition.anchorTail;
      if(sameStructure&&middle&&(head||tail))return {record:candidate,matchedBy:`anchors:middle+${head?"head":"tail"}`,identityConfidence:"conservative-recovery"};
    }
    return null;
  }
  async function migrateLegacyRecognitionCache(legacyRecord,recognition,stats){
    if(!legacyRecord||!recognition?.audioEssenceKey)return legacyRecord;
    const oldKey=legacyRecord.contentKey,newKey=recognition.spectrumId||recognition.audioEssenceKey;
    const legacyKeys=Array.from(new Set([...(legacyRecord.legacyContentKeys||[]),oldKey].filter(key=>key&&key!==newKey)));
    const migrated=Object.assign({},legacyRecord,{contentKey:newKey,spectrumId:newKey,audioEssenceKey:newKey,recognition:Object.assign({},recognition,{matchedBy:"legacy-fileIdentity",identityConfidence:"migration-verified"}),
      legacyContentKeys:legacyKeys,cacheSchemaVersion:GP_TRACK_CACHE_SCHEMA_VERSION,recognitionMigratedAt:Date.now(),updatedAt:Date.now()});
    await GPDatabase.saveTrackCache(migrated);
    if(oldKey&&oldKey!==newKey){
      const oldFeatures=await GPDatabase.getTrackFeatures(oldKey).catch(()=>null);
      if(oldFeatures){await GPDatabase.saveTrackFeatures(Object.assign({},oldFeatures,{contentKey:newKey,spectrumId:newKey,audioEssenceKey:newKey,recognitionSchemaVersion:GP_RECOGNITION_SCHEMA_VERSION,migratedFromContentKey:oldKey}));}
    }
    if(stats)stats.identityMigrations=(stats.identityMigrations||0)+1;
    return migrated;
  }
  async function stampRecognitionCache(record,recognition,matchedBy){
    if(!record||!recognition)return record;
    const key=recognition.spectrumId||recognition.audioEssenceKey,legacyKeys=Array.from(new Set([...(record.legacyContentKeys||[]),record.contentKey].filter(value=>value&&value!==key)));
    const stamped=Object.assign({},record,{contentKey:key,spectrumId:key,audioEssenceKey:key,recognition:Object.assign({},recognition,{matchedBy:matchedBy||recognition.matchedBy||"spectrumId",identityConfidence:recognition.identityConfidence||record.recognition?.identityConfidence||null}),
      legacyContentKeys:legacyKeys,cacheSchemaVersion:GP_TRACK_CACHE_SCHEMA_VERSION,updatedAt:Date.now()});
    await GPDatabase.saveTrackCache(stamped);
    if(record.contentKey&&record.contentKey!==key){
      const oldFeatures=await GPDatabase.getTrackFeatures(record.contentKey).catch(()=>null);
      if(oldFeatures)await GPDatabase.saveTrackFeatures(Object.assign({},oldFeatures,{contentKey:key,spectrumId:key,audioEssenceKey:key,recognitionSchemaVersion:GP_RECOGNITION_SCHEMA_VERSION,migratedFromContentKey:record.contentKey}));
    }
    return stamped;
  }
  async function mapWithConcurrency(items,limit,worker){
    const results=new Array(items.length);let cursor=0;
    const runners=Array.from({length:Math.min(Math.max(1,limit),items.length)},async()=>{
      while(true){
        const index=cursor++;if(index>=items.length)return;
        results[index]=await worker(items[index],index);
      }
    });
    await Promise.all(runners);return results;
  }
  function probeTrackDuration(url){
    return new Promise(resolve=>{
      const probe=new Audio();let settled=false;
      const finish=value=>{
        if(settled)return;settled=true;clearTimeout(timer);
        const duration=Number.isFinite(value)?value:0;
        probe.pause();probe.removeAttribute("src");probe.load();resolve(duration);
      };
      const timer=setTimeout(()=>finish(0),10000);
      probe.preload="metadata";
      probe.addEventListener("loadedmetadata",()=>finish(probe.duration),{once:true});
      probe.addEventListener("error",()=>finish(0),{once:true});
      probe.src=url;
    });
  }
  async function coverURLToBlob(url){
    if(!url)return null;
    try{return await (await fetch(url)).blob();}
    catch(error){return null;}
    finally{URL.revokeObjectURL(url);}
  }
  async function createCoverThumbnailBlob(sourceBlob,size=192){
    if(!sourceBlob)return null;
    try{
      const bitmap=await createImageBitmap(sourceBlob);
      const side=Math.min(bitmap.width,bitmap.height);
      const sx=Math.floor((bitmap.width-side)/2),sy=Math.floor((bitmap.height-side)/2);
      const canvas=document.createElement("canvas");canvas.width=size;canvas.height=size;
      const context=canvas.getContext("2d",{alpha:false});
      context.drawImage(bitmap,sx,sy,side,side,0,0,size,size);bitmap.close?.();
      return await new Promise(resolve=>canvas.toBlob(resolve,"image/webp",.86));
    }catch(error){return null;}
  }
  function audioFormatFromName(name){return String(name||"").split(".").pop()?.toUpperCase()||"";}
  function estimateTrackBitrate(fileSize,duration){return Number(fileSize)>0&&Number(duration)>0?Math.round(Number(fileSize)*8/1000/Number(duration)):null;}
  function applyPersistentTrackSnapshot(track,record){
    if(!track||!record)return track;
    const technical=record.technical||{},analysis=record.analysis||{};
    track.audioEssenceKey=record.audioEssenceKey||track.audioEssenceKey||track.contentKey;
    track.spectrumId=record.spectrumId||track.spectrumId||track.audioEssenceKey||track.contentKey;
    track.recognition=record.recognition||track.recognition||null;
    track.identityLinks=record.identityLinks||track.identityLinks||{spectrumId:track.spectrumId,canonicalArtistId:null,artistAliases:[],titleAliases:[],genreIds:[]};
    track.metadataVersions=record.metadataVersions||track.metadataVersions||null;
    track.legacyContentKeys=Array.isArray(record.legacyContentKeys)?record.legacyContentKeys.slice():[];
    track.format=technical.format||audioFormatFromName(track.name);
    track.fileSize=Number.isFinite(technical.fileSize)?technical.fileSize:(track.file?.size||0);
    track.mimeType=technical.mimeType||track.file?.type||"";
    track.fileLastModified=Number.isFinite(technical.lastModified)?technical.lastModified:(track.file?.lastModified||0);
    track.relativePath=technical.relativePath||track.file?.webkitRelativePath||"";
    track.bitrateKbps=Number.isFinite(technical.bitrateKbps)?technical.bitrateKbps:estimateTrackBitrate(track.fileSize,track.duration);
    track.sampleRate=Number.isFinite(technical.sampleRate)?technical.sampleRate:track.sampleRate;
    track.channels=Number.isFinite(technical.channels)?technical.channels:track.channels;
    if(analysis&&Object.keys(analysis).length)applySpectrumRecordToTrack(track,analysis);
    return track;
  }
  function createPersistentTrackSnapshot(track,existing){
    const previous=existing||{},file=track.file||{},duration=Number(track.duration)||0;
    const sampleRate=Number.isFinite(track.sampleRate)?track.sampleRate:null;
    const channels=Number.isFinite(track.channels)?track.channels:null;
    const energy=Number.isFinite(track.energy)?track.energy:null;
    const energyDb=Number.isFinite(track.energyDb)?track.energyDb:null;
    const bpm=Number.isFinite(track.bpm)?track.bpm:null;
    const bpmConfidence=Number.isFinite(track.bpmConfidence)?track.bpmConfidence:null;
    return Object.assign({},previous,{
      contentKey:track.contentKey,cacheSchemaVersion:GP_TRACK_CACHE_SCHEMA_VERSION,
      spectrumId:track.spectrumId||track.audioEssenceKey||track.contentKey,audioEssenceKey:track.audioEssenceKey||track.spectrumId||track.contentKey,
      recognition:track.recognition||previous.recognition||null,
      identityLinks:Object.assign({spectrumId:track.spectrumId||track.audioEssenceKey||track.contentKey,canonicalArtistId:null,artistAliases:[],titleAliases:[],genreIds:[]},previous.identityLinks||{},track.identityLinks||{},
        {artistAliases:Array.from(new Set([...(previous.identityLinks?.artistAliases||[]),...(track.identityLinks?.artistAliases||[]),track.artist].filter(Boolean))),
         titleAliases:Array.from(new Set([...(previous.identityLinks?.titleAliases||[]),...(track.identityLinks?.titleAliases||[]),track.title].filter(Boolean))),
         genreIds:Array.from(new Set([...(previous.identityLinks?.genreIds||[]),...(track.identityLinks?.genreIds||[]),track.genre].filter(Boolean)))}),
      legacyContentKeys:Array.from(new Set([...(previous.legacyContentKeys||[]),...(track.legacyContentKeys||[])].filter(Boolean))),
      fileName:track.name||file.name||previous.fileName||"",fileSize:Number(file.size)||previous.fileSize||0,
      fileLastModified:Number(file.lastModified)||previous.fileLastModified||0,fileType:file.type||previous.fileType||"",
      relativePath:file.webkitRelativePath||previous.relativePath||"",fileIdentity:fileCacheIdentity(file),
      metadata:{name:track.name||file.name||"",title:track.title||"",artist:track.artist||"",album:track.album||null,date:track.date||null,duration,genre:track.genre||null,genreSource:track.genreSource||null},
      technical:{
        format:audioFormatFromName(track.name||file.name),fileSize:Number(file.size)||0,mimeType:file.type||"",
        lastModified:Number(file.lastModified)||0,relativePath:file.webkitRelativePath||"",duration,
        bitrateKbps:estimateTrackBitrate(file.size,duration),sampleRate,channels
      },
      analysis:{energy,energyDb,loudnessDb:Number.isFinite(track.loudnessDb)?track.loudnessDb:null,bpm,bpmConfidence,sampleRate,channels,
        peaks:Array.isArray(track.peaks)?track.peaks.slice(0,160):null,mfcc:track.mfcc||null,mfccSummary:track.mfccSummary||null,mood:track.mood||null,
        inferredGenre:track.inferredGenre||null,genreSecondary:track.genreSecondary||null,genreScores:Array.isArray(track.genreScores)?track.genreScores.slice(0,3):null,
        genreConfidence:Number.isFinite(track.genreConfidence)?track.genreConfidence:null,genreSource:track.genreSource||null,
        spectrumVersion:track.spectrumVersion||null,spectrumStatus:track.spectrumStatus||null},
      informationComplete:track.spectrumStatus==="complete"&&track.spectrumVersion===GP_SPECTRUM_ALGORITHM_VERSION&&sampleRate!==null&&channels!==null,
      cachedAt:previous.cachedAt||Date.now(),updatedAt:Date.now()
    });
  }
  async function persistCompleteTrackSnapshot(track){
    if(!track?.contentKey)return;
    const existing=await GPDatabase.getTrackCache(track.contentKey).catch(()=>null);
    await GPDatabase.saveTrackCache(createPersistentTrackSnapshot(track,existing));
  }
  function applySpectrumRecordToTrack(track,record){
    if(!track||!record)return track;
    track.energy=Number.isFinite(record.energy)?record.energy:null;
    track.energyDb=Number.isFinite(record.energyDb)?record.energyDb:null;
    track.loudnessDb=Number.isFinite(record.loudnessDb)?record.loudnessDb:track.energyDb;
    track.bpm=Number.isFinite(record.bpm)?record.bpm:null;
    track.bpmConfidence=Number.isFinite(record.bpmConfidence)?record.bpmConfidence:null;
    track.sampleRate=Number.isFinite(record.sampleRate)?record.sampleRate:track.sampleRate;
    track.channels=Number.isFinite(record.channels)?record.channels:track.channels;
    track.spectrumStatus=record.spectrumStatus||null;
    track.spectrumVersion=record.spectrumVersion||null;
    track.mfcc=record.mfcc&&Array.isArray(record.mfcc.mean)?record.mfcc:null;
    track.mfccSummary=record.mfccSummary||null;
    track.mood=record.mood||null;
    track.inferredGenre=record.inferredGenre||null;
    track.genreSecondary=record.genreSecondary||null;
    track.genreScores=Array.isArray(record.genreScores)?record.genreScores:null;
    track.genreConfidence=Number.isFinite(record.genreConfidence)?record.genreConfidence:null;
    if((!track.genre||track.genreSource==="spectrum-inference")&&record.inferredGenre){track.genre=record.inferredGenre;track.genreSource="spectrum-inference";}
    if(Array.isArray(record.peaks))track.peaks=record.peaks;
    return track;
  }
  async function restoreSpectrumRecord(track,stats,cacheRecord=null){
    try{
      if(cacheRecord)applyPersistentTrackSnapshot(track,cacheRecord);
      if(track.spectrumStatus==="complete"&&track.spectrumVersion===GP_SPECTRUM_ALGORITHM_VERSION&&Number.isFinite(track.sampleRate)&&Number.isFinite(track.channels)){
        if(stats)stats.featureCacheHits++;GP.performance.spectrum.cacheHits++;return track;
      }
      const record=await GPAnalyzer.readCached(track.contentKey);
      if(record){
        applySpectrumRecordToTrack(track,record);
        await persistCompleteTrackSnapshot(track);
        if(stats)stats.featureCacheHits++;
        GP.performance.spectrum.cacheHits++;
      }else{track.spectrumStatus=null;track.spectrumVersion=null;}
    }catch(error){if(stats)stats.storageErrors++;}
    return track;
  }
  const yieldSpectrumTask=()=>new Promise(resolve=>{
    if("requestIdleCallback" in window)window.requestIdleCallback(()=>resolve(),{timeout:120});
    else setTimeout(resolve,0);
  });
  let spectrumDecodeCtx=null,spectrumAnalysisQueue=Promise.resolve();
  const spectrumQueuedKeys=new Set();
  function ensureSpectrumDecodeCtx(){if(!spectrumDecodeCtx)spectrumDecodeCtx=new (window.AudioContext||window.webkitAudioContext)();return spectrumDecodeCtx;}
  async function buildSpectrumEnvelope(audioBuffer){
    const envelopeRate=100,sampleRate=audioBuffer.sampleRate,channels=audioBuffer.numberOfChannels;
    const startSeconds=audioBuffer.duration>210?15:0;
    const analysisSeconds=Math.max(0,Math.min(180,audioBuffer.duration-startSeconds));
    const startFrame=Math.floor(startSeconds*sampleRate),endFrame=Math.min(audioBuffer.length,Math.floor((startSeconds+analysisSeconds)*sampleRate));
    const blockFrames=Math.max(1,Math.round(sampleRate/envelopeRate));
    const blockCount=Math.max(0,Math.floor((endFrame-startFrame)/blockFrames));
    const envelope=new Float32Array(blockCount),channelData=Array.from({length:channels},(_,index)=>audioBuffer.getChannelData(index));
    let envelopeSquareSum=0;
    for(let block=0;block<blockCount;block++){
      const from=startFrame+block*blockFrames,to=Math.min(endFrame,from+blockFrames);
      const stride=Math.max(1,Math.floor((to-from)/32));let squareSum=0,count=0;
      for(let frame=from;frame<to;frame+=stride){
        for(let channel=0;channel<channels;channel++){const value=channelData[channel][frame]||0;squareSum+=value*value;count++;}
      }
      const rms=Math.sqrt(squareSum/Math.max(1,count));envelope[block]=rms;envelopeSquareSum+=rms*rms;
      if(block>0&&block%500===0)await yieldSpectrumTask();
    }
    const overallRms=Math.sqrt(envelopeSquareSum/Math.max(1,blockCount));
    const energyDb=20*Math.log10(Math.max(overallRms,1e-7));
    const energy=Math.round(Math.max(0,Math.min(100,(energyDb+42)/34*100)));
    const peaks=Array.from({length:160},(_,index)=>{
      const from=Math.floor(index*envelope.length/160),to=Math.max(from+1,Math.floor((index+1)*envelope.length/160));let peak=0;
      for(let i=from;i<to&&i<envelope.length;i++)if(envelope[i]>peak)peak=envelope[i];
      return peak;
    });
    return {envelope,envelopeRate,energy,energyDb,peaks};
  }
  async function detectBpmFromEnvelope(envelope,envelopeRate=100){
    if(!envelope||envelope.length<envelopeRate*8)return {bpm:null,confidence:0};
    const flux=new Float32Array(envelope.length-1);let fluxMean=0;
    for(let i=1;i<envelope.length;i++){const value=Math.max(0,envelope[i]-envelope[i-1]);flux[i-1]=value;fluxMean+=value;}
    fluxMean/=Math.max(1,flux.length);
    const onset=new Float32Array(flux.length);let onsetMean=0,onsetPower=0;
    for(let i=0;i<flux.length;i++){const value=Math.max(0,flux[i]-fluxMean*.85);onset[i]=value;onsetMean+=value;}
    onsetMean/=Math.max(1,onset.length);
    for(let i=0;i<onset.length;i++){onset[i]-=onsetMean;onsetPower+=onset[i]*onset[i];}
    if(onsetPower<1e-8)return {bpm:null,confidence:0};
    const correlationCache=new Map();
    const correlation=lag=>{
      lag=Math.max(1,Math.round(lag));if(correlationCache.has(lag))return correlationCache.get(lag);
      let sum=0,left=0,right=0;
      for(let i=lag;i<onset.length;i++){const a=onset[i],b=onset[i-lag];sum+=a*b;left+=a*a;right+=b*b;}
      const value=sum/Math.sqrt(Math.max(1e-12,left*right));correlationCache.set(lag,value);return value;
    };
    let bestBpm=null,bestScore=-Infinity,runnerUp=-Infinity;
    for(let bpm=60;bpm<=200;bpm++){
      const lag=envelopeRate*60/bpm;
      const score=(correlation(lag)+.34*correlation(lag*2)+.12*correlation(lag/2))*(1-Math.min(.1,Math.abs(bpm-120)*.00065));
      if(score>bestScore){runnerUp=bestScore;bestScore=score;bestBpm=bpm;}else if(score>runnerUp&&Math.abs(bpm-bestBpm)>3)runnerUp=score;
      if(bpm%16===0)await yieldSpectrumTask();
    }
    if(!Number.isFinite(bestScore)||bestScore<.035)return {bpm:null,confidence:0};
    if(bestBpm<=100){
      const baseCorrelation=correlation(envelopeRate*60/bestBpm);
      let correctedBpm=bestBpm;
      for(const factor of [2,3]){
        const candidate=bestBpm*factor;
        if(candidate>200)continue;
        const candidateCorrelation=correlation(envelopeRate*60/candidate);
        const harmonicFloor=factor===3?.55:.9;
        if(candidateCorrelation>=Math.max(.08,baseCorrelation*harmonicFloor))correctedBpm=candidate;
      }
      bestBpm=correctedBpm;
    }
    const separation=Math.max(0,bestScore-Math.max(0,runnerUp));
    const confidence=Math.round(Math.max(1,Math.min(100,(bestScore*.72+separation*.9)*100)));
    return {bpm:bestBpm,confidence};
  }
  function fftPowerSpectrum(frame){
    const size=frame.length,real=new Float64Array(size),imag=new Float64Array(size);
    for(let i=0;i<size;i++)real[i]=frame[i];
    for(let i=1,j=0;i<size;i++){
      let bit=size>>1;for(;j&bit;bit>>=1)j^=bit;j^=bit;
      if(i<j){const swap=real[i];real[i]=real[j];real[j]=swap;}
    }
    for(let length=2;length<=size;length<<=1){
      const angle=-2*Math.PI/length,wrStep=Math.cos(angle),wiStep=Math.sin(angle);
      for(let start=0;start<size;start+=length){
        let wr=1,wi=0;const half=length>>1;
        for(let offset=0;offset<half;offset++){
          const even=start+offset,odd=even+half;
          const oddReal=real[odd]*wr-imag[odd]*wi,oddImag=real[odd]*wi+imag[odd]*wr;
          real[odd]=real[even]-oddReal;imag[odd]=imag[even]-oddImag;real[even]+=oddReal;imag[even]+=oddImag;
          const nextWr=wr*wrStep-wi*wiStep;wi=wr*wiStep+wi*wrStep;wr=nextWr;
        }
      }
    }
    const power=new Float64Array(size/2+1),normalizer=1/(size*size);
    for(let i=0;i<power.length;i++)power[i]=(real[i]*real[i]+imag[i]*imag[i])*normalizer;
    return power;
  }
  function hzToMel(hz){return 2595*Math.log10(1+hz/700);}
  function melToHz(mel){return 700*(Math.pow(10,mel/2595)-1);}
  function createMelFilterBins(sampleRate,fftSize,nMels){
    const minMel=hzToMel(20),maxMel=hzToMel(Math.min(8000,sampleRate*.49)),maxBin=fftSize>>1,bins=[];
    for(let i=0;i<nMels+2;i++){
      const hz=melToHz(minMel+(maxMel-minMel)*i/(nMels+1));
      bins.push(Math.max(0,Math.min(maxBin,Math.floor((fftSize+1)*hz/sampleRate))));
    }
    return bins;
  }
  function mfccFromPower(power,melBins,nMfcc){
    const nMels=melBins.length-2,logMel=new Float64Array(nMels);
    for(let band=0;band<nMels;band++){
      const left=melBins[band],center=Math.max(left+1,melBins[band+1]),right=Math.max(center+1,melBins[band+2]);let energy=0;
      for(let bin=left;bin<center&&bin<power.length;bin++)energy+=power[bin]*(bin-left)/(center-left);
      for(let bin=center;bin<right&&bin<power.length;bin++)energy+=power[bin]*(right-bin)/(right-center);
      logMel[band]=Math.log(Math.max(1e-12,energy));
    }
    const coefficients=new Float64Array(nMfcc);
    for(let coefficient=0;coefficient<nMfcc;coefficient++){
      let sum=0;for(let band=0;band<nMels;band++)sum+=logMel[band]*Math.cos(Math.PI*coefficient*(band+.5)/nMels);
      coefficients[coefficient]=sum*Math.sqrt((coefficient===0?1:2)/nMels);
    }
    return coefficients;
  }
  async function extractMfccFeatures(audioBuffer){
    const targetRate=Math.min(22050,audioBuffer.sampleRate),frameSize=1024,nMels=40,nMfcc=13,maxFrames=120;
    const ratio=audioBuffer.sampleRate/targetRate,sourceFrameLength=Math.max(frameSize,Math.ceil(frameSize*ratio));
    const available=Math.max(0,audioBuffer.length-sourceFrameLength-2),frameCount=Math.max(1,Math.min(maxFrames,Math.floor(audioBuffer.duration*2)||1));
    const channels=Array.from({length:audioBuffer.numberOfChannels},(_,index)=>audioBuffer.getChannelData(index));
    const melBins=createMelFilterBins(targetRate,frameSize,nMels),vectors=[],frameRms=[];
    let centroidTotal=0,flatnessTotal=0,rolloffTotal=0,bandwidthTotal=0,zcrTotal=0,bassTotal=0,midTotal=0,highTotal=0,fluxTotal=0,crestTotal=0,mfccDeltaTotal=0;
    let previousNormalizedPower=null,previousVector=null;
    for(let frameIndex=0;frameIndex<frameCount;frameIndex++){
      const start=Math.floor(available*(frameIndex+.5)/frameCount),frame=new Float64Array(frameSize);let rmsSquare=0,peak=0,zcr=0,previousRaw=0;
      for(let sample=0;sample<frameSize;sample++){
        const sourcePosition=start+sample*ratio,left=Math.floor(sourcePosition),mix=sourcePosition-left;let raw=0;
        for(const channel of channels)raw+=(channel[left]||0)*(1-mix)+(channel[left+1]||0)*mix;
        raw/=Math.max(1,channels.length);if(sample&&((raw>=0)!==(previousRaw>=0)))zcr++;previousRaw=raw;peak=Math.max(peak,Math.abs(raw));rmsSquare+=raw*raw;
        frame[sample]=raw*(.5-.5*Math.cos(2*Math.PI*sample/(frameSize-1)));
      }
      const rms=Math.sqrt(rmsSquare/frameSize);if(rms<1e-5)continue;frameRms.push(rms);zcrTotal+=zcr/(frameSize-1);crestTotal+=peak/Math.max(1e-8,rms);
      const power=fftPowerSpectrum(frame),vector=mfccFromPower(power,melBins,nMfcc);vectors.push(vector);
      let weighted=0,total=0,logTotal=0,positive=0,bass=0,mid=0,high=0;
      for(let bin=1;bin<power.length;bin++){
        const value=Math.max(1e-16,power[bin]),hz=bin*targetRate/frameSize;weighted+=bin*value;total+=value;logTotal+=Math.log(value);positive++;
        if(hz<250)bass+=value;else if(hz<4000)mid+=value;else high+=value;
      }
      const centroidBin=total>0?weighted/total:0;let spread=0,cumulative=0,rolloffBin=0;
      for(let bin=1;bin<power.length;bin++){spread+=(bin-centroidBin)*(bin-centroidBin)*power[bin];cumulative+=power[bin];if(!rolloffBin&&cumulative>=total*.85)rolloffBin=bin;}
      centroidTotal+=centroidBin/(power.length-1);bandwidthTotal+=Math.sqrt(spread/Math.max(1e-16,total))/(power.length-1);rolloffTotal+=rolloffBin/(power.length-1);
      flatnessTotal+=total>0?Math.exp(logTotal/Math.max(1,positive))/(total/Math.max(1,positive)):0;
      bassTotal+=bass/Math.max(1e-16,total);midTotal+=mid/Math.max(1e-16,total);highTotal+=high/Math.max(1e-16,total);
      const normalizedPower=Float64Array.from(power,value=>value/Math.max(1e-16,total));
      if(previousNormalizedPower){let flux=0;for(let bin=1;bin<normalizedPower.length;bin++)flux+=Math.max(0,normalizedPower[bin]-previousNormalizedPower[bin]);fluxTotal+=flux;}
      if(previousVector){let delta=0;for(let i=1;i<vector.length;i++)delta+=Math.abs(vector[i]-previousVector[i]);mfccDeltaTotal+=delta/(vector.length-1);}
      previousNormalizedPower=normalizedPower;previousVector=vector;
      if(frameIndex%5===4)await yieldSpectrumTask();
    }
    if(!vectors.length)return null;
    const mean=new Array(nMfcc).fill(0),stdev=new Array(nMfcc).fill(0),count=vectors.length;
    vectors.forEach(vector=>vector.forEach((value,index)=>mean[index]+=value/count));
    vectors.forEach(vector=>vector.forEach((value,index)=>stdev[index]+=(value-mean[index])*(value-mean[index])/count));
    for(let i=0;i<nMfcc;i++){mean[i]=Math.round(mean[i]*10000)/10000;stdev[i]=Math.round(Math.sqrt(stdev[i])*10000)/10000;}
    const rmsMean=frameRms.reduce((sum,value)=>sum+value,0)/frameRms.length;
    const rmsVariance=frameRms.reduce((sum,value)=>sum+(value-rmsMean)*(value-rmsMean),0)/frameRms.length;
    const round=value=>Math.round(value*10000)/10000,transitions=Math.max(1,count-1);
    return {mean,stdev,frames:count,sampleRate:targetRate,frameSize,nMels,nMfcc,
      spectralCentroid:round(centroidTotal/count),spectralFlatness:round(flatnessTotal/count),spectralRolloff:round(rolloffTotal/count),
      spectralBandwidth:round(bandwidthTotal/count),zeroCrossingRate:round(zcrTotal/count),bassRatio:round(bassTotal/count),midRatio:round(midTotal/count),
      highRatio:round(highTotal/count),spectralFlux:round(fluxTotal/transitions),crestFactor:round(crestTotal/count),
      dynamicRangeDb:round(20*Math.log10(1+Math.sqrt(rmsVariance)/Math.max(1e-8,rmsMean))),mfccDelta:round(mfccDeltaTotal/transitions)};
  }
  const SPECTRUM_TEXT_GENRES=[
    {genre:"Rock",keywords:["beyond","光辉岁月","海阔天空","真的爱你","黄家驹","五月天","崔健","汪峰","黑豹乐队","郑钧","伍佰","queen","the beatles","rolling stones","guns n roses","oasis","coldplay","radiohead","bon jovi","pink floyd","led zeppelin","ac/dc","foo fighters","nirvana","linkin park","摇滚"]},
    {genre:"Metal",keywords:["metallica","iron maiden","black sabbath","slipknot","megadeth","metal","金属"]},
    {genre:"Classical",keywords:["mozart","bach","beethoven","chopin","vivaldi","tchaikovsky","symphony","concerto","sonata","交响","协奏曲","古典"]},
    {genre:"Jazz",keywords:["jazz","miles davis","john coltrane","ella fitzgerald","louis armstrong","爵士"]},
    {genre:"Electronic",keywords:["edm","techno","house","trance","dubstep","avicii","skrillex","alan walker","daft punk","电子","电音"]},
    {genre:"Hip-Hop",keywords:["hip hop","hip-hop","rap","eminem","kendrick lamar","drake","jay-z","说唱","嘻哈"]},
    {genre:"R&B/Soul",keywords:["r&b","rnb","soul","the weeknd","beyonce","alicia keys","灵魂乐"]},
    {genre:"Folk/Country",keywords:["folk","country","bluegrass","johnny cash","民谣","乡村"]},
    {genre:"Ambient",keywords:["ambient","chillout","lofi","lo-fi","brian eno","氛围","白噪音"]},
    {genre:"Soundtrack",keywords:["soundtrack","ost","film score","hans zimmer","久石让","原声","配乐"]},
    {genre:"Reggae",keywords:["reggae","bob marley","雷鬼"]},
    {genre:"Blues",keywords:["blues","b.b. king","muddy waters","蓝调"]},
    {genre:"Pop",keywords:["taylor swift","ariana grande","adele","bruno mars","ed sheeran","harry styles","陈奕迅","邓紫棋","周杰伦","林俊杰","张学友","王菲","流行"]}
  ];
  function triangular(value,center,width){return Math.max(0,1-Math.abs(value-center)/width);}
  function inferSpectrumProfile(track,features){
    const searchable=`${track.artist||""} ${track.title||""} ${track.name||""}`.normalize("NFKC").toLocaleLowerCase();
    const textMatch=SPECTRUM_TEXT_GENRES.find(rule=>rule.keywords.some(keyword=>searchable.includes(keyword)));
    const mfcc=features.mfcc||{},clamp=value=>Math.max(0,Math.min(1,value));
    const hasAcousticEvidence=Array.isArray(mfcc.mean)&&mfcc.mean.length>=13&&Number(mfcc.frames)>0&&Number.isFinite(Number(features.energy))&&Number.isFinite(Number(features.bpm));
    const centroid=Number(mfcc.spectralCentroid)||0,flatness=clamp((Number(mfcc.spectralFlatness)||0)/.22),rolloff=Number(mfcc.spectralRolloff)||0;
    const bandwidth=Number(mfcc.spectralBandwidth)||0,zcr=clamp((Number(mfcc.zeroCrossingRate)||0)/.22),bass=Number(mfcc.bassRatio)||0,mid=Number(mfcc.midRatio)||0,high=Number(mfcc.highRatio)||0;
    const flux=clamp((Number(mfcc.spectralFlux)||0)/.75),dynamic=clamp((Number(mfcc.dynamicRangeDb)||0)/8),mfccDelta=clamp((Number(mfcc.mfccDelta)||0)/10);
    const energy=clamp((Number(features.energy)||0)/100),bpm=Number(features.bpm)||0,rhythm=clamp((Number(features.bpmConfidence)||0)/100),loudness=clamp(((Number(features.loudnessDb??features.energyDb)||-42)+42)/34);
    const scores={Pop:0,Rock:0,Metal:0,Electronic:0,"Hip-Hop":0,"R&B/Soul":0,Jazz:0,Classical:0,Ambient:0,"Folk/Country":0,Soundtrack:0,Reggae:0,Blues:0,Mixed:.35};
    const add=(genre,value)=>{scores[genre]=(scores[genre]||0)+Math.max(0,value);};
    add("Rock",1.3*energy+.8*loudness+.75*mid+.65*flux+.45*zcr+.55*triangular(bpm,125,65));
    add("Metal",1.0*energy+.65*loudness+1.35*high+1.15*zcr+1.0*flatness+.45*triangular(bpm,145,70));
    add("Electronic",1.25*energy+1.05*rhythm+.85*triangular(bpm,128,32)+.55*bass+.5*high+.45*(1-dynamic));
    add("Hip-Hop",.9*energy+1.15*bass+.9*triangular(bpm,90,30)+.7*flux+.35*(1-centroid));
    add("R&B/Soul",.75*energy+1.0*bass+.9*triangular(bpm,92,28)+.6*(1-flatness)+.45*(1-high));
    add("Jazz",.65*(1-Math.abs(energy-.48))+.9*dynamic+.75*(1-flatness)+.6*mfccDelta+.45*triangular(bpm,112,55));
    add("Classical",1.5*dynamic+1.1*(1-flatness)+.8*(1-rhythm)+.7*bandwidth+.55*(1-loudness));
    add("Ambient",1.4*(1-energy)+1.05*(1-rhythm)+.9*(1-flux)+.7*(1-zcr)+.5*(1-rolloff)+.8*(1-dynamic));
    add("Folk/Country",.8*triangular(bpm,105,45)+.75*(1-flatness)+.65*mid+.45*dynamic+.35*(1-high));
    add("Soundtrack",.95*dynamic+.8*(1-rhythm)+.65*bandwidth+.5*(1-flatness)+.4*(1-Math.abs(energy-.5)));
    add("Reggae",1.05*bass+1.0*triangular(bpm,88,24)+.6*rhythm+.45*(1-high));
    add("Blues",.85*mid+.75*triangular(bpm,100,45)+.7*dynamic+.55*(1-flatness));
    add("Pop",.75*triangular(bpm,116,38)+.65*(1-Math.abs(energy-.62))+.55*rhythm+.5*(1-Math.abs(centroid-.24)/.24)+.35*(1-flatness));
    if(textMatch)add(textMatch.genre,5.5);
    const ranked=Object.entries(scores).sort((a,b)=>b[1]-a[1]),top=ranked[0],second=ranked[1],margin=top[1]-second[1];
    const genre=!hasAcousticEvidence||top[1]<1.15?"Mixed":top[0],secondary=genre!=="Mixed"&&margin<.42&&second[0]!=="Mixed"?second[0]:null;
    const confidence=Math.round(Math.min(.96,.38+margin/Math.max(1,top[1])*.36+(textMatch?.genre===genre?.25:0))*100)/100;
    const tone=centroid>=.31?"bright":centroid<=.14?"deep":"warm";
    let motion="balanced";
    if(genre==="Rock"||genre==="Metal"||(genre==="Electronic"&&energy>.55))motion=energy>.38?"driving":"dynamic";
    else if(energy>.74&&flux>.35)motion="intense";
    else if(bass>.42&&flux>.25)motion="punchy";
    else if(dynamic>.48||mfccDelta>.45)motion="dynamic";
    else if(energy<.28&&flux<.25)motion="calm";
    else if(flatness<.2&&high<.16)motion="smooth";
    return {mfccSummary:{tone,motion},mood:motion,inferredGenre:genre,genreSecondary:secondary,
      genreScores:ranked.slice(0,3).map(([name,score])=>({name,score:Math.round(score*100)/100})),genreConfidence:confidence,genreSource:"spectrum-inference"};
  }
  async function analyzeTrackSpectrum(track){
    if(!track?.file)throw new Error("Local audio file is required");
    const arrayBuffer=await track.file.arrayBuffer();
    const audioBuffer=await ensureSpectrumDecodeCtx().decodeAudioData(arrayBuffer);
    const analysis=await buildSpectrumEnvelope(audioBuffer);
    const tempo=await detectBpmFromEnvelope(analysis.envelope,analysis.envelopeRate);
    const mfcc=await extractMfccFeatures(audioBuffer);
    const base={energy:analysis.energy,energyDb:analysis.energyDb,loudnessDb:analysis.energyDb,bpm:tempo.bpm,bpmConfidence:tempo.confidence,mfcc,
      sampleRate:audioBuffer.sampleRate,channels:audioBuffer.numberOfChannels,peaks:analysis.peaks,spectrumVersion:GP_SPECTRUM_ALGORITHM_VERSION,spectrumStatus:"complete"};
    return Object.assign(base,inferSpectrumProfile(track,base));
  }
  function queueSpectrumAnalysis(tracks){
    tracks.forEach(track=>{
      if(!track?.contentKey||track.spectrumStatus==="complete"||spectrumQueuedKeys.has(track.contentKey))return;
      spectrumQueuedKeys.add(track.contentKey);track.spectrumStatus="queued";GP.performance.spectrum.queued++;
      spectrumAnalysisQueue=spectrumAnalysisQueue.then(async()=>{
        track.spectrumStatus="analyzing";if(playlist[currentIndex]===track)updateTrackInfoCard(track);
        try{
          const result=await GPAnalyzer.analyze(track);
          applySpectrumRecordToTrack(track,result);
          await GPAnalyzer.saveSpectrum(track,result);
          await persistCompleteTrackSnapshot(track);
          GP.performance.spectrum.completed++;
        }catch(error){track.spectrumStatus="failed";GP.performance.spectrum.failed++;}
        finally{spectrumQueuedKeys.delete(track.contentKey);if(playlist[currentIndex]===track)updateTrackInfoCard(track);}
      });
    });
    const completedBatch=spectrumAnalysisQueue;
    completedBatch.then(()=>{if(completedBatch===spectrumAnalysisQueue)scheduleDailyMixRefresh(40);});
  }
  function trackFromCache(file,contentKey,url,record,recognition=null){
    const parsed=parseName(file.name),metadata=record?.metadata||{};
    const cachedArtist=cleanMetadataText(metadata.artist),cachedTitle=cleanMetadataText(metadata.title);
    const cachedAlbum=cleanMetadataText(metadata.album),cachedDate=cleanMetadataText(metadata.date),cachedGenre=cleanMetadataText(metadata.genre);
    const coverBlob=record?.coverBlob instanceof Blob?record.coverBlob:null;
    const thumbBlob=record?.thumbBlob instanceof Blob?record.thumbBlob:null;
    return {
      id:idCounter++,name:file.name,artist:cachedArtist||parsed.artist,title:cachedTitle||parsed.title,album:cachedAlbum||null,date:cachedDate||null,url,
      duration:Number(metadata.duration)||0,file,sourceKey:songIdentity(cachedArtist||parsed.artist,cachedTitle||parsed.title),contentKey,
      spectrumId:recognition?.spectrumId||record?.spectrumId||recognition?.audioEssenceKey||record?.audioEssenceKey||contentKey,
      audioEssenceKey:recognition?.audioEssenceKey||record?.audioEssenceKey||contentKey,recognition:recognition||record?.recognition||null,
      identityLinks:record?.identityLinks||null,
      legacyContentKeys:Array.isArray(record?.legacyContentKeys)?record.legacyContentKeys.slice():[],
      coverUrl:coverBlob?URL.createObjectURL(coverBlob):null,thumbUrl:(thumbBlob||coverBlob)?URL.createObjectURL(thumbBlob||coverBlob):null,
      genre:cachedGenre||null,genreSource:metadata.genreSource||(cachedGenre?"metadata":null),format:audioFormatFromName(file.name),fileSize:file.size,mimeType:file.type||"",fileLastModified:file.lastModified||0,
      relativePath:file.webkitRelativePath||"",bitrateKbps:estimateTrackBitrate(file.size,metadata.duration),sampleRate:null,channels:null,
      peaks:null,energy:null,energyDb:null,loudnessDb:null,bpm:null,bpmConfidence:null,mfcc:null,mfccSummary:null,mood:null,inferredGenre:null,genreSecondary:null,genreScores:null,genreConfidence:null,spectrumStatus:null,spectrumVersion:null,cacheHit:true
    };
  }
  async function buildAndCacheTrack(file,contentKey,stats,knownCache,recognition){
    const url=URL.createObjectURL(file);
    try{
      let cached=knownCache||null;
      if(!cached){try{cached=await GPDatabase.getTrackCache(contentKey);}catch(error){stats.storageErrors++;}}
      if(cached?.metadata){
        stats.cacheHits++;
        const track=await restoreSpectrumRecord(trackFromCache(file,contentKey,url,cached,recognition),stats,cached);
        const surfaceChanged=cached.fileName!==file.name||Number(cached.fileSize)!==Number(file.size)||Number(cached.fileLastModified)!==Number(file.lastModified||0)||String(cached.relativePath||"")!==String(file.webkitRelativePath||"");
        if(surfaceChanged)await rescanTrackMetadata(track);
        return track;
      }
      stats.cacheMisses++;
      const parsed=parseName(file.name);
      const duration=await probeTrackDuration(url);
      const coverTempUrl=await extractEmbeddedCover(file);
      const coverBlob=await coverURLToBlob(coverTempUrl);
      const embeddedMetadata=await extractFileMetadata(file);
      const title=embeddedMetadata.title||parsed.title,artist=embeddedMetadata.artist||parsed.artist,genre=embeddedMetadata.genre||null;
      const thumbBlob=await createCoverThumbnailBlob(coverBlob);
      const record={
        contentKey,spectrumId:recognition?.spectrumId||contentKey,audioEssenceKey:recognition?.audioEssenceKey||contentKey,recognition:recognition||null,
        identityLinks:{spectrumId:recognition?.spectrumId||contentKey,canonicalArtistId:null,artistAliases:[artist].filter(Boolean),titleAliases:[title].filter(Boolean),genreIds:[genre].filter(Boolean)},legacyContentKeys:[],
        cacheSchemaVersion:GP_TRACK_CACHE_SCHEMA_VERSION,fileName:file.name,fileSize:file.size,
        fileLastModified:file.lastModified||0,fileType:file.type||"",relativePath:file.webkitRelativePath||"",fileIdentity:fileCacheIdentity(file),
        metadata:{name:file.name,title,artist,album:embeddedMetadata.album||null,date:embeddedMetadata.date||null,duration,genre,genreSource:genre?"metadata":null},
        technical:{format:audioFormatFromName(file.name),fileSize:file.size,mimeType:file.type||"",lastModified:file.lastModified||0,
          relativePath:file.webkitRelativePath||"",duration,bitrateKbps:estimateTrackBitrate(file.size,duration),sampleRate:null,channels:null},
        analysis:{energy:null,energyDb:null,loudnessDb:null,bpm:null,bpmConfidence:null,sampleRate:null,channels:null,peaks:null,mfcc:null,mfccSummary:null,mood:null,inferredGenre:null,genreSecondary:null,genreScores:null,genreConfidence:null,genreSource:null,spectrumVersion:null,spectrumStatus:null},
        informationComplete:false,coverBlob:coverBlob||null,thumbBlob:thumbBlob||null,cachedAt:Date.now(),updatedAt:Date.now()
      };
      try{await GPDatabase.addTrackCache(record);stats.cacheWrites++;}
      catch(error){
        if(error?.name!=="ConstraintError")stats.storageErrors++;
      }
      return restoreSpectrumRecord(trackFromCache(file,contentKey,url,record,recognition),stats,record);
    }catch(error){
      stats.parseErrors++;
      const parsed=parseName(file.name);
      return restoreSpectrumRecord({id:idCounter++,name:file.name,artist:parsed.artist,title:parsed.title,url,duration:0,file,sourceKey:songIdentity(parsed.artist,parsed.title),contentKey,
        spectrumId:recognition?.spectrumId||contentKey,audioEssenceKey:recognition?.audioEssenceKey||contentKey,recognition:recognition||null,
        identityLinks:{spectrumId:recognition?.spectrumId||contentKey,canonicalArtistId:null,artistAliases:[parsed.artist].filter(Boolean),titleAliases:[parsed.title].filter(Boolean),genreIds:[]},legacyContentKeys:[],coverUrl:null,thumbUrl:null,genre:null,genreSource:null,
        format:audioFormatFromName(file.name),fileSize:file.size,mimeType:file.type||"",fileLastModified:file.lastModified||0,relativePath:file.webkitRelativePath||"",bitrateKbps:null,
        sampleRate:null,channels:null,peaks:null,energy:null,energyDb:null,loudnessDb:null,bpm:null,bpmConfidence:null,mfcc:null,mfccSummary:null,mood:null,inferredGenre:null,
        genreSecondary:null,genreScores:null,genreConfidence:null,spectrumStatus:null,spectrumVersion:null,cacheHit:false},stats);
    }
  }
  let importRunning=false;
  function openImportProgress(total){
    importRunning=true;rescanModalMode="importRunning";
    $("#rescanModalTitle").textContent=tr("正在导入音乐","Importing Music");
    $("#rescanModalMessage").textContent=tr(`正在准备识别 ${total} 首歌曲…`,`Preparing to identify ${total} songs…`);
    $("#rescanProgress").classList.add("show");$("#rescanProgressFill").style.width="0%";
    $("#rescanCancelBtn").style.display="none";
    $("#rescanConfirmBtn").disabled=true;$("#rescanConfirmBtn").textContent=tr("导入中…","Importing…");
    $("#rescanModal").classList.add("show");
  }
  function updateImportProgress(percent,completed,total,phase){
    const safe=Math.max(0,Math.min(100,percent));
    $("#rescanProgressFill").style.width=`${safe}%`;
    $("#rescanModalMessage").textContent=phase==="identity"
      ?tr(`正在识别歌曲身份 ${completed} / ${total}…`,`Identifying songs ${completed} / ${total}…`)
      :tr(`正在恢复或读取歌曲信息 ${completed} / ${total}…`,`Restoring or reading song data ${completed} / ${total}…`);
  }
  const yieldImportFrame=()=>new Promise(resolve=>requestAnimationFrame(()=>resolve()));
  function updateImportCommitProgress(percent,phase){
    $("#rescanProgressFill").style.width=`${percent}%`;
    $("#rescanModalMessage").textContent=phase==="render"
      ?tr("正在更新歌单与界面…","Updating library and interface…")
      :tr("正在安全保存导入结果…","Saving imported songs…");
  }
  function finishImportProgress(stats,error=null){
    importRunning=false;rescanModalMode=error?"importError":"importDone";
    $("#rescanProgressFill").style.width="100%";
    $("#rescanModalTitle").textContent=error?tr("导入未完成","Import Incomplete"):tr("导入完成","Import Complete");
    $("#rescanModalMessage").textContent=error
      ?tr("导入过程中出现错误；已经成功加入的歌曲会保留。","An error interrupted the import. Songs already added remain available.")
      :tr(`已处理 ${stats?.files||0} 首歌曲，缓存命中 ${stats?.cacheHits||0} 首，新增 ${stats?.cacheMisses||0} 首${stats?.duplicates?`，跳过重复 ${stats.duplicates} 首`:""}。`,`Processed ${stats?.files||0} songs, restored ${stats?.cacheHits||0} from cache, added ${stats?.cacheMisses||0}${stats?.duplicates?`, and skipped ${stats.duplicates} duplicates`:""}.`);
    $("#rescanConfirmBtn").disabled=false;$("#rescanConfirmBtn").textContent=tr("完成","Done");
  }
  async function addFiles(fileList){
    const all = Array.from(fileList);
    const audioFiles = all.filter(f => f.type.startsWith("audio/") || /\.(mp3|wav|m4a|flac|ogg|aac|wma)$/i.test(f.name));
    if(audioFiles.length === 0) return;
    if(importRunning||metadataRescanRunning)return;
    openImportProgress(audioFiles.length);

    const renderStart=libraryRenderCommits;
    const startedAt=performance.now();
    const stats={files:audioFiles.length,cacheHits:0,cacheMisses:0,cacheWrites:0,featureCacheHits:0,duplicates:0,storageErrors:0,parseErrors:0,
      identityMigrations:0,essenceMatches:0,flacMd5Matches:0,anchorFallbackMatches:0,unreliableIdentities:0,renderCommits:0,durationMs:0};
    playlist.forEach(track=>{reservedSongIdentities.add(songIdentity(track.artist,track.title));if(track.contentKey)reservedAudioFingerprints.add(track.contentKey);});
    const uniqueFiles=[];
    const duplicates=[];
    let identityCompleted=0;
    const candidates=await mapWithConcurrency(audioFiles,4,async file=>{
      const recognition=await recognizeAudioEssence(file);if(!recognition.reliable)stats.unreliableIdentities++;
      let cachedRecord=null,match=null;
      try{match=await resolveTrackCacheByRecognition(recognition);}catch(error){stats.storageErrors++;}
      if(match){
        recognition.identityConfidence=match.identityConfidence||recognition.identityConfidence;
        cachedRecord=await stampRecognitionCache(match.record,recognition,match.matchedBy).catch(()=>match.record);
        if(match.matchedBy==="flacPcmMd5")stats.flacMd5Matches++;
        else if(match.matchedBy.startsWith("anchors:"))stats.anchorFallbackMatches++;
        else stats.essenceMatches++;
      }else{
        let legacyRecord=null;
        try{legacyRecord=await GPDatabase.getTrackCacheByFileIdentity(fileCacheIdentity(file));}catch(error){stats.storageErrors++;}
        if(legacyRecord)cachedRecord=await migrateLegacyRecognitionCache(legacyRecord,recognition,stats).catch(()=>legacyRecord);
      }
      const candidate={file,contentKey:recognition.audioEssenceKey,cachedRecord,recognition};
      identityCompleted++;updateImportProgress(identityCompleted/audioFiles.length*35,identityCompleted,audioFiles.length,"identity");
      return candidate;
    });
    candidates.forEach(({file,contentKey,cachedRecord,recognition})=>{
      const parsed=parseName(file.name);
      const key=songIdentity(parsed.artist,parsed.title);
      if(reservedSongIdentities.has(key)||reservedAudioFingerprints.has(contentKey)){duplicates.push(file);return;}
      reservedSongIdentities.add(key);reservedAudioFingerprints.add(contentKey);uniqueFiles.push({file,contentKey,cachedRecord,recognition});
    });
    if(duplicates.length){
      stats.duplicates=duplicates.length;
      const firstTitle=parseName(duplicates[0].name).title;
      showToast(duplicates.length===1?tr(`「${firstTitle}」已经在歌单中`,`“${firstTitle}” is already in the library`):tr(`${duplicates.length} 首歌曲已经在歌单中，未重复添加`,`${duplicates.length} songs were already in the library and were skipped`));
    }
    if(uniqueFiles.length===0){updateImportCommitProgress(96,"commit");await yieldImportFrame();finishImportProgress(stats);return;}

    let dataCompleted=0;
    const tracks=await mapWithConcurrency(uniqueFiles,2,async ({file,contentKey,cachedRecord,recognition})=>{
      const track=await buildAndCacheTrack(file,contentKey,stats,cachedRecord,recognition);
      dataCompleted++;updateImportProgress(35+dataCompleted/uniqueFiles.length*55,dataCompleted,uniqueFiles.length,"data");
      return track;
    });
    updateImportCommitProgress(93,"commit");await yieldImportFrame();
    tracks.forEach(track=>{playlist.push(track);reservedSongIdentities.add(songIdentity(track.artist,track.title));reservedAudioFingerprints.add(track.contentKey);});
    invalidateHistoryTrackIndex();
    syncHistoryMetadataForPlaylist();
    updateImportCommitProgress(97,"render");await yieldImportFrame();
    if(currentIndex===-1&&playlist.length>0){
      const startIndex=playMode==="shuffle"?Math.floor(Math.random()*playlist.length):0;
      loadTrack(startIndex,false);
    }else render(searchInputSafe());
    stats.renderCommits=libraryRenderCommits-renderStart;
    stats.durationMs=Math.round(performance.now()-startedAt);
    GP.performance.lastImport=Object.freeze({...stats});
    scheduleDailyMixRefresh(40);
    setTimeout(()=>queueSpectrumAnalysis(tracks),0);
    await yieldImportFrame();
    finishImportProgress(stats);
  }

  let metadataRescanRunning=false;
  function replaceTrackArtwork(track,coverBlob,thumbBlob){
    const oldUrls=new Set([track.coverUrl,track.thumbUrl].filter(url=>typeof url==="string"&&url.startsWith("blob:")));
    track.coverUrl=coverBlob?URL.createObjectURL(coverBlob):null;
    track.thumbUrl=(thumbBlob||coverBlob)?URL.createObjectURL(thumbBlob||coverBlob):null;
    oldUrls.forEach(url=>URL.revokeObjectURL(url));
  }
  function metadataVersionSnapshot(metadata,fileInfo={},capturedAt=Date.now()){
    const value=metadata||{};
    return {capturedAt,fileName:fileInfo.fileName||value.name||"",fileIdentity:fileInfo.fileIdentity||null,
      metadata:{name:value.name||"",title:value.title||"",artist:value.artist||"",album:value.album||null,date:value.date||null,genre:value.genre||null,genreSource:value.genreSource||null,duration:Number(value.duration)||0}};
  }
  async function rescanTrackMetadata(track){
    if(!track?.file||!track.contentKey)throw new Error("Local file is unavailable");
    if(typeof bindHistoryIdentityBeforeMetadataChange==="function")bindHistoryIdentityBeforeMetadataChange(track);
    const file=track.file,parsed=parseName(file.name),previous=await GPDatabase.getTrackCache(track.contentKey).catch(()=>null);
    const [embeddedMetadata,duration,coverTempUrl]=await Promise.all([
      extractFileMetadata(file),probeTrackDuration(track.url),extractEmbeddedCover(file)
    ]);
    const rescannedCoverBlob=await coverURLToBlob(coverTempUrl),coverBlob=rescannedCoverBlob||previous?.coverBlob||null;
    const thumbBlob=rescannedCoverBlob?(await createCoverThumbnailBlob(rescannedCoverBlob)):previous?.thumbBlob||coverBlob;
    const title=embeddedMetadata.title||parsed.title,artist=embeddedMetadata.artist||parsed.artist,genre=embeddedMetadata.genre||null;
    const beforeVersion=metadataVersionSnapshot(previous?.metadata||{name:track.name,title:track.title,artist:track.artist,album:track.album,date:track.date,genre:track.genre,duration:track.duration},
      {fileName:previous?.fileName||track.name,fileIdentity:previous?.fileIdentity||fileCacheIdentity(file)});
    const before=JSON.stringify({title:track.title,artist:track.artist,album:track.album||null,date:track.date||null,genre:track.genreSource==="metadata"?track.genre:null,duration:Math.round((track.duration||0)*1000)});
    track.name=file.name;track.title=title;track.artist=artist;track.album=embeddedMetadata.album||null;track.date=embeddedMetadata.date||null;
    track.duration=Number(duration)||Number(previous?.metadata?.duration)||track.duration||0;
    track.genre=genre;track.genreSource=genre?"metadata":null;
    if(!genre&&track.inferredGenre){track.genre=track.inferredGenre;track.genreSource="spectrum-inference";}
    track.sourceKey=songIdentity(artist,title);track.fileSize=file.size;track.fileLastModified=file.lastModified||0;track.mimeType=file.type||"";
    track.relativePath=file.webkitRelativePath||track.relativePath||"";track.format=audioFormatFromName(file.name);track.bitrateKbps=estimateTrackBitrate(file.size,track.duration);
    replaceTrackArtwork(track,coverBlob,thumbBlob);
    const base=previous||createPersistentTrackSnapshot(track,null),spectrumId=track.spectrumId||track.audioEssenceKey||track.contentKey;
    const aliases=Array.from(new Set([...(base.identityLinks?.artistAliases||[]),beforeVersion.metadata.artist,artist].filter(Boolean)));
    const titleAliases=Array.from(new Set([...(base.identityLinks?.titleAliases||[]),beforeVersion.metadata.title,title].filter(Boolean)));
    const afterMetadata={name:file.name,title,artist,album:embeddedMetadata.album||null,date:embeddedMetadata.date||null,duration:track.duration,genre,genreSource:genre?"metadata":null};
    const metadataVersions={before:beforeVersion,after:metadataVersionSnapshot(afterMetadata,{fileName:file.name,fileIdentity:fileCacheIdentity(file)})};
    const record=Object.assign({},base,{
      contentKey:track.contentKey,spectrumId,audioEssenceKey:track.audioEssenceKey||spectrumId,
      fileName:file.name,fileSize:file.size,fileLastModified:file.lastModified||0,fileType:file.type||"",relativePath:file.webkitRelativePath||"",fileIdentity:fileCacheIdentity(file),
      identityLinks:Object.assign({spectrumId,canonicalArtistId:null,artistAliases:[],titleAliases:[],genreIds:[]},base.identityLinks||{},{spectrumId,artistAliases:aliases,titleAliases,genreIds:genre?[genre]:[]}),
      metadata:afterMetadata,metadataVersions,
      technical:Object.assign({},base.technical||{},{format:audioFormatFromName(file.name),fileSize:file.size,mimeType:file.type||"",lastModified:file.lastModified||0,relativePath:file.webkitRelativePath||"",duration:track.duration,bitrateKbps:estimateTrackBitrate(file.size,track.duration)}),
      coverBlob:coverBlob||null,thumbBlob:thumbBlob||null,metadataRescannedAt:Date.now(),updatedAt:Date.now()
    });
    await GPDatabase.saveTrackCache(record);
    track.identityLinks=record.identityLinks;track.metadataVersions=metadataVersions;
    const after=JSON.stringify({title,artist,album:embeddedMetadata.album||null,date:embeddedMetadata.date||null,genre,duration:Math.round(track.duration*1000)});
    return {changed:before!==after,genreFound:Boolean(genre)};
  }
  async function rescanImportedLibrary(onProgress){
    if(metadataRescanRunning)throw new Error("Metadata rescan already running");
    metadataRescanRunning=true;const startedAt=performance.now(),stats={total:playlist.length,scanned:0,changed:0,genreFound:0,failed:0,durationMs:0};
    try{
      await mapWithConcurrency(playlist.slice(),2,async track=>{
        try{const result=await rescanTrackMetadata(track);stats.scanned++;if(result.changed)stats.changed++;if(result.genreFound)stats.genreFound++;}
        catch(error){stats.failed++;}
        onProgress?.(stats.scanned+stats.failed,stats.total,stats);await yieldSpectrumTask();
      });
      reservedSongIdentities.clear();reservedAudioFingerprints.clear();
      playlist.forEach(track=>{reservedSongIdentities.add(songIdentity(track.artist,track.title));if(track.contentKey)reservedAudioFingerprints.add(track.contentKey);});
      invalidateHistoryTrackIndex();
      syncHistoryMetadataForPlaylist();
      render(searchInputSafe());renderMiniQueue();
      scheduleDailyMixRefresh(40);
      if(currentIndex>=0&&playlist[currentIndex]){
        const current=playlist[currentIndex];setNowPlayingTitle(current.title);$("#nowArtist").textContent=current.artist;
        updateTrackInfoCard(current);updateArtDisplay();updateAmbient();applyAdaptiveAccent();
      }
      stats.durationMs=Math.round(performance.now()-startedAt);GP.performance.lastMetadataRescan=Object.freeze({...stats});return stats;
    }finally{metadataRescanRunning=false;}
  }

  /* ================= playback engine ================= */
  let listeningKey = null;
  let lastTimeMark = 0;

  function updateNowPlayingUI(t){
    setNowPlayingTitle(t.title); $("#nowArtist").textContent = t.artist;
    seekProgress = 0; drawWaveform();
    $("#curTime").textContent = "0:00"; $("#durTime").textContent = t.duration ? fmtTime(t.duration) : "0:00";
    updateAmbient(); updateArtDisplay(); render(searchInputSafe()); applyAdaptiveAccent();
    updateTrackInfoCard(t);
    if(soundPanelActive)loadWaveformFor(t);
    if("mediaSession" in navigator&&typeof MediaMetadata!=="undefined"){
      try{navigator.mediaSession.metadata=new MediaMetadata({title:t.title||t.name||"Glass Player",artist:t.artist||"",album:t.album||"",artwork:t.coverUrl?[{src:t.coverUrl}]:[]});}catch(error){}
    }
    if(typeof syncTraditionalPiP==="function")syncTraditionalPiP(true);
  }

  function loadTrack(idx, autoplay){
    if(idx<0 || idx>=playlist.length) return;
    const doCrossfade = crossfadeEnabled && currentIndex !== -1 && autoplay !== false && isPlaying;
    if(doCrossfade){ crossfadeTo(idx); return; }

    flushHistory();
    if(crossfadeSwapTimer){ clearTimeout(crossfadeSwapTimer); crossfadeSwapTimer=null; }
    crossfading = false;
    decks.forEach(d => { if(d !== audio) d.pause(); });
    if(deckGains[activeIdx]){ deckGains[activeIdx].gain.cancelScheduledValues(audioCtx.currentTime); deckGains[activeIdx].gain.value = 1; }

    currentIndex = idx;
    const t = playlist[idx];
    audio.src = t.url;
    lastTimeMark = 0;
    listeningKey = spectrumHistoryKey(t);
    beginBehaviorTrack(t,pendingSelectionSource);
    updateNowPlayingUI(t);
    if(autoplay !== false) playAudio(); else pauseAudio();
  }

  function crossfadeTo(idx){
    ensureAudioCtx();
    flushHistory();
    if(crossfadeSwapTimer){ clearTimeout(crossfadeSwapTimer); crossfadeSwapTimer=null; }
    const fromIdx = activeIdx, toIdx = 1-activeIdx;
    const standby = decks[toIdx];
    const t = playlist[idx];
    standby.src = t.url;
    standby.currentTime = 0;
    const transitionToken=++playbackIntentToken;wantsPlayback=true;pendingPlayToken=transitionToken;
    standby.play().then(()=>{if(pendingPlayToken===transitionToken)pendingPlayToken=0;if(transitionToken!==playbackIntentToken||!wantsPlayback)standby.pause();}).catch(()=>{if(transitionToken===playbackIntentToken){pendingPlayToken=0;pauseAudio();}});
    const now = audioCtx.currentTime, dur = crossfadeSeconds;
    const gFrom = deckGains[fromIdx], gTo = deckGains[toIdx];
    gFrom.gain.cancelScheduledValues(now); gFrom.gain.setValueAtTime(gFrom.gain.value, now); gFrom.gain.linearRampToValueAtTime(0, now+dur);
    gTo.gain.cancelScheduledValues(now); gTo.gain.setValueAtTime(0, now); gTo.gain.linearRampToValueAtTime(1, now+dur);

    crossfading = true;
    const oldDeck = decks[fromIdx];
    activeIdx = toIdx;
    audio = decks[activeIdx];
    currentIndex = idx;
    lastTimeMark = 0;
    listeningKey = spectrumHistoryKey(t);
    beginBehaviorTrack(t,pendingSelectionSource);
    wantsPlayback = true;
    updateNowPlayingUI(t);
    setPlaybackVisualState(true);

    crossfadeSwapTimer = setTimeout(() => {
      oldDeck.pause();
      gFrom.gain.value = 1;
      crossfading = false;
      crossfadeSwapTimer = null;
    }, dur*1000 + 60);
  }

  function maybeTriggerAutoCrossfade(){
    if(!crossfadeEnabled || crossfading || !audio.duration || sleepTimerMode === "end" || (playMode === "repeatOne" && playQueue.length === 0) || (playingQueuedTrack&&playQueue.length===0)) return;
    const remaining = audio.duration - audio.currentTime;
    if(remaining <= crossfadeSeconds && audio.duration > crossfadeSeconds*1.5){
      let nextIdx = takeNextQueuedIndex();
      if(nextIdx!==null){beginQueuedPlayback();pendingSelectionSource="queue";}
      if(overrideQueue){
        if(nextIdx === null){
          const pos = overrideQueue.indexOf(currentIndex);
          nextIdx = (pos !== -1 && pos+1 < overrideQueue.length) ? overrideQueue[pos+1] : null;
          if(nextIdx!==null)pendingSelectionSource="recommendation";
          if(nextIdx === null) overrideQueue = null;
        }
      }
      if(nextIdx === null){pendingSelectionSource=playMode === "shuffle"?"shuffle":"sequential";nextIdx = playMode === "shuffle" ? nextShuffleIndex() : (currentIndex+1) % playlist.length;}
      recordComplete(playlist[currentIndex]);
      crossfadeTo(nextIdx);
    }
  }

  function playAt(idx,sourceOverride=null){
    const chosen=playlist[idx],query=searchInputSafe().trim(),source=sourceOverride||(query?"search_select":"manual_select");
    const eventType=sourceOverride==="queue"?"manual_select":sourceOverride?null:source;
    if(chosen&&eventType)recordBehaviorEvent(eventType,chosen,{query:query||null,surface:sourceOverride||"library"});
    if(chosen)pendingSelectionSource=source;
    if(currentIndex !== -1 && idx !== currentIndex) judgeAndRecordTransition("manual-selection");
    if(playMode === "shuffle" && idx !== currentIndex){
      if(shuffleTimelineCursor<0&&currentIndex>=0){shuffleTimeline=[currentIndex];shuffleTimelineCursor=0;}
      if(shuffleTimelineCursor<shuffleTimeline.length-1)shuffleTimeline.length=shuffleTimelineCursor+1;
      if(shuffleTimeline[shuffleTimeline.length-1]!==idx)shuffleTimeline.push(idx);
      if(shuffleTimeline.length>21)shuffleTimeline.splice(0,shuffleTimeline.length-21);
      shuffleTimelineCursor=shuffleTimeline.length-1;
    }
    if(overrideQueue && overrideQueue.indexOf(idx) === -1) overrideQueue = null;
    loadTrack(idx, true);
  }
  function setPlaybackVisualState(playing,forceRender=false){
    const next=!!playing,changed=isPlaying!==next;isPlaying=next;
    if("mediaSession" in navigator){try{navigator.mediaSession.playbackState=next?"playing":"paused";}catch(error){}}
    /* A later native pause event must not restart the 720 ms stop timeline.
       The record and reader are armed exactly once on the real state edge. */
    if(changed){syncDiscRotationTimeline(next);$("#diskReader").classList.toggle("engaged",next&&coverDisplayMode==="rotate");}
    updatePlayIcon();
    if(changed||forceRender)render(searchInputSafe());
  }
  function playAudio(){
    ensureAudioCtx();
    if(currentIndex === -1){ if(playlist.length) loadTrack(0,true); return; }
    const target=audio,token=++playbackIntentToken;wantsPlayback=true;pendingPlayToken=token;resetBehaviorMediaClock();
    target.play().then(()=>{
      if(pendingPlayToken===token)pendingPlayToken=0;
      if(token!==playbackIntentToken||!wantsPlayback||target!==audio){target.pause();return;}
      setPlaybackVisualState(!target.paused&&!target.ended);
    }).catch(()=>{
      if(token!==playbackIntentToken)return;
      pendingPlayToken=0;wantsPlayback=false;setPlaybackVisualState(false);
    });
  }
  function pauseAudio(){
    settleBehaviorProgress();emitListeningCheckpoint("pause");
    flushHistory();
    playbackIntentToken++;pendingPlayToken=0;wantsPlayback=false;
    if(crossfadeSwapTimer){clearTimeout(crossfadeSwapTimer);crossfadeSwapTimer=null;}
    crossfading=false;decks.forEach(deck=>deck.pause());
    if(audioCtx)deckGains.forEach((gain,index)=>{if(!gain)return;gain.gain.cancelScheduledValues(audioCtx.currentTime);gain.gain.value=index===activeIdx?1:0;});
    setPlaybackVisualState(false);
  }
  function togglePlay(){ (wantsPlayback||(!audio.paused&&!audio.ended)) ? pauseAudio() : playAudio(); }
  function updatePlayIcon(){
    $("#playIcon").innerHTML = isPlaying ? '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>' : '<path d="M8 5v14l11-7z"/>';
    $("#miniEq").classList.toggle("playing", isPlaying);
    syncMiniEqMeter();
    if(typeof syncTraditionalPiP==="function")syncTraditionalPiP();
  }
  function ensureShuffleTimeline(baseIndex=currentIndex){
    if(baseIndex<0)return;
    if(shuffleTimelineCursor<0||shuffleTimeline[shuffleTimelineCursor]!==baseIndex){shuffleTimeline=[baseIndex];shuffleTimelineCursor=0;}
  }
  function nextShuffleIndex(baseIndex=currentIndex){
    ensureShuffleTimeline(baseIndex);
    if(shuffleTimelineCursor>=0&&shuffleTimelineCursor<shuffleTimeline.length-1)return shuffleTimeline[++shuffleTimelineCursor];
    const next=weightedPickIndex(baseIndex);
    shuffleTimeline.push(next);shuffleTimelineCursor=shuffleTimeline.length-1;
    if(shuffleTimeline.length>21){const removed=shuffleTimeline.length-21;shuffleTimeline.splice(0,removed);shuffleTimelineCursor-=removed;}
    shuffleHistory=shuffleTimeline.slice(0,shuffleTimelineCursor);
    return next;
  }
  function previousShuffleIndex(){
    ensureShuffleTimeline();
    if(shuffleTimelineCursor>0){shuffleTimelineCursor--;shuffleHistory=shuffleTimeline.slice(0,shuffleTimelineCursor);return shuffleTimeline[shuffleTimelineCursor];}
    return null;
  }
  function nextTrack(){
    if(playlist.length===0) return;
    judgeAndRecordTransition();
    const queuedIdx = takeNextQueuedIndex();
    if(queuedIdx !== null){ beginQueuedPlayback();pendingSelectionSource="queue";loadTrack(queuedIdx, true); return; }
    if(resumeAfterQueue())return;
    if(overrideQueue){
      const pos = overrideQueue.indexOf(currentIndex);
      if(pos !== -1 && pos+1 < overrideQueue.length){ pendingSelectionSource="recommendation";loadTrack(overrideQueue[pos+1], true); return; }
      overrideQueue = null;
    }
    if(playMode === "shuffle"){pendingSelectionSource="shuffle";loadTrack(nextShuffleIndex(), true); return; }
    let idx = currentIndex+1; if(idx>=playlist.length) idx=0;
    pendingSelectionSource="sequential";
    loadTrack(idx, true);
  }
  function prevTrack(){
    if(playlist.length===0) return;
    if(audio.currentTime>3){settleBehaviorProgress();recordBehaviorEvent("replay",playlist[currentIndex],{position:audio.currentTime,duration:audio.duration,selectionSource:behaviorRuntime.source});audio.currentTime=0;resetBehaviorMediaClock();return;}
    judgeAndRecordTransition();
    if(overrideQueue){
      const pos = overrideQueue.indexOf(currentIndex);
      if(pos > 0){ loadTrack(overrideQueue[pos-1], true); return; }
    }
    if(playMode==="shuffle"){
      const previous=previousShuffleIndex();
      if(previous!==null){pendingSelectionSource="shuffle-history";loadTrack(previous,true);return;}
    }
    let idx = currentIndex-1; if(idx<0) idx = playlist.length-1;
    loadTrack(idx, true);
  }
  function onEnded(){
    if(crossfading) return; // already advanced proactively
    recordComplete(playlist[currentIndex]);
    if(sleepTimerMode === "end"){ pauseAudio(); clearSleepTimer(); return; }
    const queuedIdx = takeNextQueuedIndex();
    if(queuedIdx !== null){ beginQueuedPlayback();pendingSelectionSource="queue";loadTrack(queuedIdx, true); return; }
    if(resumeAfterQueue())return;
    if(playMode === "repeatOne"){recordBehaviorEvent("replay",playlist[currentIndex],{automaticLoop:true,duration:audio.duration});audio.currentTime=0;resetBehaviorMediaClock();playAudio();return;}
    if(overrideQueue){
      const pos = overrideQueue.indexOf(currentIndex);
      if(pos !== -1 && pos+1 < overrideQueue.length){pendingSelectionSource="recommendation";loadTrack(overrideQueue[pos+1], true); return; }
      overrideQueue = null;
    }
    if(playMode === "shuffle"){pendingSelectionSource="shuffle";loadTrack(nextShuffleIndex(), true); return; }
    let idx = currentIndex+1; if(idx>=playlist.length) idx=0;
    pendingSelectionSource="sequential";
    loadTrack(idx, true);
  }

  /* ---- merged play-mode button: sequential -> shuffle -> repeatOne ---- */
  const modeIcons = {
    sequential:'<path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 014-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 01-4 4H3"/>',
    shuffle:'<path d="M16 3h5v5"/><path d="M4 20L21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/>',
    repeatOne:'<path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 014-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 01-4 4H3"/>'
  };
  const modeLabels = { sequential:["顺序播放","Sequential"], shuffle:["随机播放","Shuffle"], repeatOne:["单曲循环","Repeat One"] };
  function setMode(mode){
    const previous=playMode;playMode = mode; shuffleHistory = [];
    shuffleTimeline=currentIndex>=0&&mode==="shuffle"?[currentIndex]:[];shuffleTimelineCursor=shuffleTimeline.length-1;
    $("#modeIcon").innerHTML = modeIcons[mode];
    $("#modeLabel").textContent = modeLabels[mode][uiLanguage==="en"?1:0];
    $("#modeBtn").classList.toggle("active", mode !== "sequential");
    $("#repeatOneBadge").style.display = mode === "repeatOne" ? "grid" : "none";
    savePrefs();
    if(previous!==mode){recordBehaviorEvent("play_mode_change",playlist[currentIndex]||null,{previous,mode});if(previous==="shuffle"||mode==="shuffle")recordBehaviorEvent("shuffle_toggle",playlist[currentIndex]||null,{enabled:mode==="shuffle"});if(previous==="repeatOne"||mode==="repeatOne")recordBehaviorEvent("repeat_toggle",playlist[currentIndex]||null,{enabled:mode==="repeatOne"});}
  }
  let modeSwitchToken=0;
  $("#modeBtn").addEventListener("click", () => {
    const icon=$("#modeIcon"),nextMode=playMode==="sequential" ? "shuffle" : playMode==="shuffle" ? "repeatOne" : "sequential",token=++modeSwitchToken;
    icon.getAnimations().forEach(animation=>animation.cancel());icon.classList.remove("gp-mode-icon-exit","gp-mode-icon-enter");void icon.offsetWidth;icon.classList.add("gp-mode-icon-exit");
    setTimeout(()=>{if(token!==modeSwitchToken)return;setMode(nextMode);icon.classList.remove("gp-mode-icon-exit");void icon.offsetWidth;icon.classList.add("gp-mode-icon-enter");setTimeout(()=>{if(token===modeSwitchToken)icon.classList.remove("gp-mode-icon-enter");},145);},105);
  });

  /* ================= listening history tracking ================= */
  let historyStoreCache=null,historyStoreRevision=0,visibleHistoryRefreshTimer=0,lastVisibleHistoryRefreshAt=0;
  function loadHistoryStore(){
    if(historyStoreCache)return historyStoreCache;
    try{ historyStoreCache=JSON.parse(localStorage.getItem("glassPlayerHistory")) || {songs:{},daily:{}}; }
    catch(e){ historyStoreCache={songs:{},daily:{}}; }
    return historyStoreCache;
  }
  function saveHistoryStore(store){
    historyStoreCache=store;historyStoreRevision+=1;historyRenderedSignatures.clear();
    try{localStorage.setItem("glassPlayerHistory",JSON.stringify(store));}catch(e){}
    scheduleVisibleHistoryRefresh();
  }

  function spectrumHistoryKey(track){return track?.spectrumId||track?.audioEssenceKey||trackKey(track);}
  function bindHistoryIdentityBeforeMetadataChange(track){
    const store=loadHistoryStore(),stable=spectrumHistoryKey(track),legacy=trackKey(track);if(stable===legacy||!store.songs[legacy])return;
    if(store.songs[stable])mergeHistoryEntries(store.songs[stable],store.songs[legacy]);else store.songs[stable]=store.songs[legacy];delete store.songs[legacy];
    ensureSongEntry(store,stable,track);saveHistoryStore(store);
  }
  function normalizeHistoryToken(value){return String(value||"").normalize("NFKC").toLocaleLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g,"").replace(/[\s\p{P}\p{S}]+/gu,"");}
  function historyIdentityCandidates(track){
    const parsed=parseName(track?.name||track?.file?.name||""),versions=track?.metadataVersions||{};
    const artists=new Set([track?.artist,...(track?.identityLinks?.artistAliases||[]),versions.before?.metadata?.artist,versions.after?.metadata?.artist]);
    const titles=new Set([track?.title,parsed?.title,...(track?.identityLinks?.titleAliases||[]),versions.before?.metadata?.title,versions.after?.metadata?.title]);
    return {artists:new Set([...artists].map(normalizeHistoryToken).filter(Boolean)),titles:new Set([...titles].map(normalizeHistoryToken).filter(Boolean))};
  }
  function findHistoryEntryKey(store,track){
    const stable=spectrumHistoryKey(track),legacy=trackKey(track);if(store.songs[stable])return stable;if(store.songs[legacy])return legacy;
    const legacyIds=new Set([stable,track?.spectrumId,track?.audioEssenceKey,track?.contentKey,...(track?.legacyContentKeys||[])].filter(Boolean));
    for(const [key,entry] of Object.entries(store.songs||{})){
      const identity=entry.identity||{};if([identity.spectrumId,identity.audioEssenceKey,entry.spectrumId,...(identity.legacyContentKeys||[])].some(id=>legacyIds.has(id)))return key;
    }
    const candidates=historyIdentityCandidates(track);
    for(const [key,entry] of Object.entries(store.songs||{})){
      const artistTokens=[entry.artist,...(entry.identity?.artistAliases||[])].map(normalizeHistoryToken).filter(Boolean);
      const titleTokens=[entry.title,...(entry.identity?.titleAliases||[])].map(normalizeHistoryToken).filter(Boolean);
      if(titleTokens.some(title=>candidates.titles.has(title))&&artistTokens.some(artist=>candidates.artists.has(artist)))return key;
    }
    return null;
  }
  function mergeHistoryEntries(target,source){
    if(!source||target===source)return target;
    target.playCount=(target.playCount||0)+(source.playCount||0);target.totalSeconds=(target.totalSeconds||0)+(source.totalSeconds||0);
    target.daily=target.daily||{};Object.entries(source.daily||{}).forEach(([day,seconds])=>target.daily[day]=(target.daily[day]||0)+(Number(seconds)||0));
    target.identity=target.identity||{};const sourceIdentity=source.identity||{};
    target.identity.artistAliases=Array.from(new Set([...(target.identity.artistAliases||[]),...(sourceIdentity.artistAliases||[]),source.artist].filter(Boolean)));
    target.identity.titleAliases=Array.from(new Set([...(target.identity.titleAliases||[]),...(sourceIdentity.titleAliases||[]),source.title].filter(Boolean)));
    target.identity.genreSnapshots=Array.from(new Set([...(target.identity.genreSnapshots||[]),...(sourceIdentity.genreSnapshots||[]),source.genre].filter(Boolean)));
    target.identity.spectrumId=target.identity.spectrumId||sourceIdentity.spectrumId||source.spectrumId||null;
    return target;
  }

  function ensureSongEntry(store, key, t){
    const legacyKey=trackKey(t);
    if(key!==legacyKey&&store.songs[legacyKey]){
      if(store.songs[key])mergeHistoryEntries(store.songs[key],store.songs[legacyKey]);else store.songs[key]=store.songs[legacyKey];
      delete store.songs[legacyKey];
    }
    if(!store.songs[key]) store.songs[key] = {artist:t.artist, title:t.title, playCount:0, totalSeconds:0, daily:{}};
    const entry = store.songs[key];
    if(!entry.daily){
      // Legacy totals have no trustworthy date. Never fabricate activity for today.
      entry.daily = {};
      entry.legacyUndatedSeconds = Number(entry.totalSeconds)||0;
    }
    entry.identity=entry.identity||{spectrumId:t.spectrumId||t.audioEssenceKey||null,canonicalArtistId:null,artistAliases:[],titleAliases:[],genreSnapshots:[]};
    entry.identity.spectrumId=t.spectrumId||t.audioEssenceKey||entry.identity.spectrumId||null;
    entry.identity.artistAliases=Array.from(new Set([...(entry.identity.artistAliases||[]),entry.artist,t.artist].filter(Boolean)));
    const versions=t.metadataVersions||{};
    entry.identity.titleAliases=Array.from(new Set([...(entry.identity.titleAliases||[]),entry.title,t.title,...(t.identityLinks?.titleAliases||[]),versions.before?.metadata?.title,versions.after?.metadata?.title].filter(Boolean)));
    entry.identity.genreSnapshots=Array.from(new Set([...(entry.identity.genreSnapshots||[]),t.genre].filter(Boolean)));
    entry.artist=t.artist;entry.title=t.title;entry.album=t.album||entry.album||null;entry.genre=t.genre||entry.genre||null;
    return entry;
  }
  function syncHistoryMetadataForPlaylist(){
    const store=loadHistoryStore();let changed=false;
    playlist.forEach(t=>{
      const key=spectrumHistoryKey(t),sourceKey=findHistoryEntryKey(store,t);if(!sourceKey)return;
      const before=JSON.stringify(store.songs[key]||store.songs[sourceKey]);
      if(sourceKey!==key){if(store.songs[key])mergeHistoryEntries(store.songs[key],store.songs[sourceKey]);else store.songs[key]=store.songs[sourceKey];delete store.songs[sourceKey];changed=true;}
      const entry=ensureSongEntry(store,key,t);
      entry.artist=t.artist;entry.title=t.title;entry.album=t.album||null;entry.genre=t.genre||null;
      if(before!==JSON.stringify(entry))changed=true;
    });
    if(changed)saveHistoryStore(store);
  }
  function flushHistory(){
    if(!listeningKey) return;
    const delta = Math.max(0, audio.currentTime - lastTimeMark);
    lastTimeMark = audio.currentTime;
    if(delta <= 0 || delta > 5) return; // guard against seeks/jumps
    const store = loadHistoryStore();
    const t = playlist[currentIndex];
    if(!t) return;
    const entry = ensureSongEntry(store, listeningKey, t);
    const day = todayKey();
    entry.daily[day] = (entry.daily[day]||0) + delta;
    entry.totalSeconds = (entry.totalSeconds||0) + delta;
    store.daily[day] = (store.daily[day]||0) + delta;
    store.hourly=store.hourly||{};store.hourly[day]=store.hourly[day]||{};
    const hour=String(new Date().getHours()).padStart(2,"0");
    store.hourly[day][hour]=(store.hourly[day][hour]||0)+delta;
    saveHistoryStore(store);
  }
  function incrementPlayCount(){
    if(!listeningKey) return;
    const store = loadHistoryStore();
    const t = playlist[currentIndex];
    if(!t) return;
    const entry = ensureSongEntry(store, listeningKey, t);
    entry.playCount += 1;
    saveHistoryStore(store);
  }
  function sumSongInRange(entry, days, now){
    if(!entry.daily) return days===Infinity?(entry.totalSeconds||0):0;
    if(days === Infinity) return Object.values(entry.daily).reduce((a,b)=>a+b,0);
    let sum = 0;
    for(let i=0;i<days;i++){ const d = new Date(now); d.setDate(d.getDate()-i); sum += entry.daily[todayKey(d)] || 0; }
    return sum;
  }
  setInterval(flushHistory, 8000);
  window.addEventListener("beforeunload",()=>{emitListeningCheckpoint("unload");flushHistory();});
  window.addEventListener("pagehide",()=>emitListeningCheckpoint("pagehide"));
  document.addEventListener("visibilitychange",()=>{if(document.hidden)emitListeningCheckpoint("hidden");else resetBehaviorMediaClock();});

  $("#rangeSeg").addEventListener("click", (e) => {
    const btn = e.target.closest("button"); if(!btn) return;
    $$("#rangeSeg button").forEach(b=>b.classList.remove("active"));
    btn.classList.add("active");
    requestAnimationFrame(()=>updateGlider($("#rangeSeg"),true));
    scheduleHistoryRender();
  });

  function historyDay(offset=0){const d=new Date();d.setHours(12,0,0,0);d.setDate(d.getDate()-offset);return d;}
  function sumDailyOffsets(daily,start,count){let total=0;for(let i=start;i<start+count;i++)total+=Number(daily?.[todayKey(historyDay(i))])||0;return total;}
  let historyTrackIndex=null;
  function invalidateHistoryTrackIndex(){historyTrackIndex=null;historyRenderedSignatures.clear();}
  function getHistoryTrackIndex(){
    if(historyTrackIndex)return historyTrackIndex;
    const byKey=new Map(),byAlias=new Map(),coverByKey=new Map();
    playlist.forEach(track=>{
      const stable=spectrumHistoryKey(track),legacy=trackKey(track),cover=track.thumbUrl||track.coverUrl||null,candidates=historyIdentityCandidates(track);
      byKey.set(stable,track);byKey.set(legacy,track);
      if(cover){coverByKey.set(stable,cover);coverByKey.set(legacy,cover);}
      for(const artist of candidates.artists)for(const title of candidates.titles){
        const aliasKey=artist+"||"+title;
        if(!byAlias.has(aliasKey))byAlias.set(aliasKey,track);
        if(cover&&!coverByKey.has(aliasKey))coverByKey.set(aliasKey,cover);
      }
    });
    historyTrackIndex={byKey,byAlias,coverByKey};return historyTrackIndex;
  }
  function currentTrackForHistory(key,entry){
    const index=getHistoryTrackIndex(),direct=index.byKey.get(key);if(direct)return direct;
    const artists=new Set([entry?.artist,...(entry?.identity?.artistAliases||[])].map(normalizeHistoryToken).filter(Boolean));
    const titles=new Set([entry?.title,...(entry?.identity?.titleAliases||[])].map(normalizeHistoryToken).filter(Boolean));
    for(const artist of artists)for(const title of titles){const match=index.byAlias.get(artist+"||"+title);if(match)return match;}
    return null;
  }
  function setBatchedScrollHTML(element,html){
    if(!element)return;element.dataset.gpSseBatch="1";element.innerHTML=html;
    requestAnimationFrame(()=>{delete element.dataset.gpSseBatch;scheduleScrollEdgeUpdate(element);});
  }
  function renderHistoryComparison(store,range,days,current){
    const el=$("#historyCompare");if(!el)return;
    if(!Number.isFinite(days)){el.textContent=tr("持续积累中","Growing with every listen");el.className="history-compare flat";return;}
    const previous=sumDailyOffsets(store.daily,days,days),diff=current-previous;
    if(Math.abs(diff)<1){el.textContent=tr("与上一周期持平","No change from the previous period");el.className="history-compare flat";return;}
    const up=diff>0,period=uiLanguage==="en"?({day:"yesterday",week:"the previous week",month:"the previous month",year:"last year"}[range]):({day:"昨天",week:"上一周",month:"上一个月",year:"去年"}[range]);
    el.className=`history-compare ${up?"up":"down"}`;
    el.innerHTML=`<span class="compare-arrow">${up?"▲":"▼"}</span>${tr(`相比${period}${up?"增加":"减少"} ${fmtDuration(Math.abs(diff))}`,`${fmtDuration(Math.abs(diff))} ${up?"more":"less"} than ${period}`)}`;
  }
  function renderHistoryRanking(store,days,now){
    const ranked=Object.entries(store.songs||{}).map(([historyKey,s])=>({...s,historyKey,rangeSeconds:sumSongInRange(s,days,now)})).filter(s=>s.rangeSeconds>0).sort((a,b)=>b.rangeSeconds-a.rangeSeconds).slice(0,50);
    const topList=$("#topList");if(!ranked.length){setBatchedScrollHTML(topList,`<div class="empty-state"><p>${tr("这个时间段还没有听歌记录","No listening history for this range")}</p></div>`);return;}
    const historyIndex=getHistoryTrackIndex(),fallback=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
    const coverFor=s=>{const normalized=normalizeHistoryToken(s.artist)+"||"+normalizeHistoryToken(s.title),track=currentTrackForHistory(s.historyKey,s);return historyIndex.coverByKey.get(s.historyKey)||historyIndex.coverByKey.get(normalized)||track?.thumbUrl||track?.coverUrl||null;};
    const top3=ranked.slice(0,3),rest=ranked.slice(3),maxSec=ranked[0].rangeSeconds||1,podiumOrder=[top3[1],top3[0],top3[2]];
    const podium=`<div class="podium">${podiumOrder.map(s=>{if(!s)return `<div class="podium-item podium-empty"></div>`;const rank=s===top3[0]?1:s===top3[1]?2:3,size=rank===1?104:80,cover=coverFor(s);return `<div class="podium-item rank${rank}"><div class="podium-cover-wrap">${cover?`<img src="${cover}" class="podium-cover" style="width:${size}px;height:${size}px" loading="lazy" decoding="async">`:`<div class="podium-cover-fallback" style="width:${size}px;height:${size}px">${fallback}</div>`}<div class="podium-medal">${rank}</div></div><div class="podium-name">${escapeHtml(s.title)}</div><div class="podium-artist">${escapeHtml(s.artist)}</div><div class="podium-time">${fmtDuration(s.rangeSeconds)}</div></div>`;}).join("")}</div>`;
    const rows=rest.map((s,i)=>{const cover=coverFor(s);return `<div class="top-row"><div class="top-rank">${i+4}</div>${cover?`<img src="${cover}" class="track-thumb" loading="lazy" decoding="async">`:`<div class="track-thumb">${fallback}</div>`}<div class="top-info"><div class="t-title">${escapeHtml(s.title)}</div><div class="t-artist">${escapeHtml(s.artist)}</div></div><div class="top-bar-wrap"><div class="top-bar-fill" style="width:${(s.rangeSeconds/maxSec*100).toFixed(0)}%"></div></div><div class="top-meta">${fmtDuration(s.rangeSeconds)} · ${tr(`播放${s.playCount||0}次`,`Played ${s.playCount||0} ${(s.playCount||0)===1?"time":"times"}`)}</div></div>`;}).join("");
    setBatchedScrollHTML(topList,podium+(rows?`<div class="top-divider"></div>${rows}`:""));
  }
  function chooseNeuralWindow(store){
    const candidates=[30,45,21,60];let best={days:60,total:0,active:0,confident:false};
    for(const days of candidates){const total=sumDailyOffsets(store.daily,0,days),active=Array.from({length:days},(_,i)=>store.daily?.[todayKey(historyDay(i))]||0).filter(Boolean).length,confident=total>=3600&&active>=5;const result={days,total,active,confident};if(total>best.total)best=result;if(confident)return result;}
    return best;
  }
  function topAggregate(items,keyFn){const totals=new Map();items.forEach(item=>{const key=keyFn(item);if(key)totals.set(key,(totals.get(key)||0)+item.rangeSeconds);});return [...totals.entries()].sort((a,b)=>b[1]-a[1])[0]||null;}
  function renderRecentFavorites(store){
    const win=chooseNeuralWindow(store),items=Object.entries(store.songs||{}).map(([key,s])=>{const track=currentTrackForHistory(key,s);return {...s,key,track,rangeSeconds:sumSongInRange(s,win.days,new Date())};}).filter(s=>s.rangeSeconds>0);
    const song=[...items].sort((a,b)=>b.rangeSeconds-a.rangeSeconds)[0],artist=topAggregate(items,s=>s.artist),album=topAggregate(items,s=>s.track?.album||s.album),genre=topAggregate(items,s=>s.track?.genre||s.genre);
    const buckets={morning:0,noon:0,afternoon:0,evening:0,late:0};let hourTotal=0,activeHourDays=0;
    for(let i=0;i<win.days;i++){const hours=store.hourly?.[todayKey(historyDay(i))];if(!hours)continue;activeHourDays++;Object.entries(hours).forEach(([h,sec])=>{const key=listeningPeriodForHour(+h);buckets[key]+=Number(sec)||0;hourTotal+=Number(sec)||0;});}
    const period=Object.entries(buckets).sort((a,b)=>b[1]-a[1])[0],periodConfidence=period&&hourTotal?period[1]/hourTotal:0;
    const periodLabels={morning:tr("清晨","Early Morning"),noon:tr("午间","Midday"),afternoon:tr("下午","Afternoon"),evening:tr("晚间","Evening"),late:tr("深夜","Late Night")};
    const habitReady=Boolean(period&&periodConfidence>=.36&&activeHourDays>=3),habit=habitReady?periodLabels[period[0]]:tr("仍在学习你的听歌时段","Still learning your listening rhythm");
    const confidenceText=habitReady?(win.confident?tr("Resonance Boost 已形成稳定结论","Resonance Boost found a stable pattern"):tr("样本较少，结论会随收听继续调整","Limited evidence — this will refine as you listen")):"";
    const card=(label,value)=>`<article class="favorite-card"><div class="favorite-label">${label}</div><div class="favorite-answer"><strong>${escapeHtml(value||tr("等待更多收听记录","Waiting for more listening"))}</strong></div></article>`;
    setBatchedScrollHTML($("#favoritesGrid"),`<div class="favorite-matrix">${card(tr("最爱歌曲","Favorite Song"),song?.title)}${card(tr("最爱艺人","Favorite Artist"),artist?.[0])}${card(tr("最爱专辑","Favorite Album"),album?.[0])}${card(tr("最爱风格","Favorite Genre"),genre?.[0])}</div><article class="favorite-habit-panel"><div><div class="favorite-label">${tr("听歌习惯","Listening Rhythm")}</div>${confidenceText?`<div class="favorite-confidence">${confidenceText}</div>`:""}</div><div class="favorite-answer"><strong>${escapeHtml(habit)}</strong></div></article>`);
  }
  function artistTopForOffsets(store,start,count){
    const totals=new Map();Object.values(store.songs||{}).forEach(s=>{const sec=sumDailyOffsets(s.daily,start,count);if(sec>0)totals.set(s.artist||tr("未知艺人","Unknown Artist"),(totals.get(s.artist)||0)+sec);});return [...totals.entries()].sort((a,b)=>b[1]-a[1])[0]||[tr("暂无","None"),0];
  }
  function artistTopForMonth(store,date){
    const prefix=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-`,totals=new Map();Object.values(store.songs||{}).forEach(s=>{let sec=0;Object.entries(s.daily||{}).forEach(([day,value])=>{if(day.startsWith(prefix))sec+=Number(value)||0;});if(sec>0)totals.set(s.artist||tr("未知艺人","Unknown Artist"),(totals.get(s.artist)||0)+sec);});return [...totals.entries()].sort((a,b)=>b[1]-a[1])[0]||[tr("暂无","None"),0];
  }
  function periodBars(rows){const max=Math.max(1,...rows.map(r=>r.value));return `<div class="period-bars">${rows.map(r=>`<div class="period-row" data-chart-tip="${escapeHtml(`${r.label} · ${r.name} · ${fmtDuration(r.value)}`)}"><span class="period-label">${escapeHtml(r.label)}</span><span class="period-name">${escapeHtml(r.name)}</span><span class="period-track"><span class="period-fill" style="display:block;width:${(r.value/max*100).toFixed(1)}%"></span></span></div>`).join("")}</div>`;}
  function chooseInsightWindow(store){
    const candidates=[4,6,8,12,16];let fallback={weeks:4,activeWeeks:0,activeDays:0,total:0,confident:false};
    for(const weeks of candidates){const total=sumDailyOffsets(store.daily,0,weeks*7),activeDays=Array.from({length:weeks*7},(_,i)=>Number(store.daily?.[todayKey(historyDay(i))])||0).filter(Boolean).length,activeWeeks=Array.from({length:weeks},(_,i)=>sumDailyOffsets(store.daily,i*7,7)).filter(Boolean).length,result={weeks,activeWeeks,activeDays,total,confident:total>=7200&&activeDays>=6&&activeWeeks>=Math.min(3,Math.ceil(weeks*.42))};fallback=result;if(result.confident)return result;}
    return fallback;
  }
  function topHistoryDimension(store,start,count,field){
    const totals=new Map();Object.entries(store.songs||{}).forEach(([key,s])=>{const seconds=sumDailyOffsets(s.daily,start,count),track=currentTrackForHistory(key,s),value=field==="album"?(track?.album||s.album):field==="genre"?(track?.genre||s.genre):field==="song"?(track?.title||s.title):(track?.artist||s.artist);if(seconds>0&&value)totals.set(value,(totals.get(value)||0)+seconds);});
    return [...totals.entries()].sort((a,b)=>b[1]-a[1])[0]||null;
  }
  function buildListeningInsights(store){
    const win=chooseInsightWindow(store),days=win.weeks*7,insights=[],weekly=Array.from({length:win.weeks},(_,i)=>artistTopForOffsets(store,i*7,7)),artistWeeks=new Map();weekly.forEach(([name,value])=>{if(value>0)artistWeeks.set(name,(artistWeeks.get(name)||0)+1);});
    const dominant=[...artistWeeks.entries()].sort((a,b)=>b[1]-a[1])[0],album=topHistoryDimension(store,0,days,"album"),song=topHistoryDimension(store,0,days,"song");
    if(dominant)insights.push(tr(`在可信的 <strong>${win.weeks} 周</strong>观察窗口中，<strong>${escapeHtml(dominant[0])}</strong> 有 <strong>${dominant[1]} 周</strong>成为最爱艺人。`,`Across a reliable <strong>${win.weeks}-week</strong> window, <strong>${escapeHtml(dominant[0])}</strong> was your favorite artist for <strong>${dominant[1]} weeks</strong>.`));
    if(album)insights.push(tr(`这段观察期听得最久的专辑是 <strong>${escapeHtml(album[0])}</strong>，累计 <strong>${fmtDuration(album[1])}</strong>。`,`Your most-listened album in this window was <strong>${escapeHtml(album[0])}</strong> at <strong>${fmtDuration(album[1])}</strong>.`));
    if(song)insights.push(tr(`单曲 <strong>${escapeHtml(song[0])}</strong>获得了最高收听时长：<strong>${fmtDuration(song[1])}</strong>。`,`The song <strong>${escapeHtml(song[0])}</strong> led listening time with <strong>${fmtDuration(song[1])}</strong>.`));
    const previous=sumDailyOffsets(store.daily,days,days);if(win.total>0&&previous>0){const diff=win.total-previous,percent=Math.round(Math.abs(diff)/Math.max(1,previous)*100);insights.push(tr(`总听歌时长较前一个同等窗口<strong>${diff>=0?"增加":"减少"} ${percent}%</strong>，当前为 <strong>${fmtDuration(win.total)}</strong>。`,`Total listening time <strong>${diff>=0?"rose":"fell"} ${percent}%</strong> versus the previous equal window, reaching <strong>${fmtDuration(win.total)}</strong>.`));}
    const weekdays=new Map();for(let i=0;i<days;i++){const d=historyDay(i),seconds=Number(store.daily?.[todayKey(d)])||0;if(seconds){const label=d.toLocaleDateString(uiLanguage==="en"?"en-US":"zh-CN",{weekday:"long"});weekdays.set(label,(weekdays.get(label)||0)+seconds);}}const topDay=[...weekdays.entries()].sort((a,b)=>b[1]-a[1])[0];if(topDay)insights.push(tr(`<strong>${escapeHtml(topDay[0])}</strong>最容易进入听歌状态，累计 <strong>${fmtDuration(topDay[1])}</strong>。`,`You listened most often on <strong>${escapeHtml(topDay[0])}</strong>, totaling <strong>${fmtDuration(topDay[1])}</strong>.`));
    if(!insights.length)insights.push(tr("数据仍不足以形成可信洞察；Resonance Boost 会继续在本地积累证据。","There is not enough evidence for reliable insights yet; Resonance Boost will keep learning locally."));
    return insights.slice(0,5);
  }
  function renderListeningData(store){
    const recent=Array.from({length:10},(_,i)=>{const offset=9-i,d=historyDay(offset);return {label:d.toLocaleDateString(uiLanguage==="en"?"en-US":"zh-CN",{month:"numeric",day:"numeric"}),tip:d.toLocaleDateString(uiLanguage==="en"?"en-US":"zh-CN",{month:"short",day:"numeric",weekday:"short"}),value:Number(store.daily?.[todayKey(d)])||0};}),max=Math.max(1,...recent.map(d=>d.value)),W=720,H=170,padX=30,padTop=20,padBottom=30;
    const points=recent.map((d,i)=>({x:padX+i*(W-padX*2)/9,y:H-padBottom-(d.value/max)*(H-padTop-padBottom),...d})),line=points.map(p=>`${p.x},${p.y}`).join(" "),area=`${padX},${H-padBottom} ${line} ${W-padX},${H-padBottom}`;
    const svg=`<svg class="line-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet"><defs><linearGradient id="historyAreaGradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>${[0,.5,1].map(n=>`<line class="chart-grid" x1="${padX}" y1="${padTop+n*(H-padTop-padBottom)}" x2="${W-padX}" y2="${padTop+n*(H-padTop-padBottom)}"/>`).join("")}<polygon class="chart-area" points="${area}"/><polyline class="chart-line" points="${line}"/>${points.map(p=>`<circle class="chart-dot" cx="${p.x}" cy="${p.y}" r="4.5" data-chart-tip="${escapeHtml(`${p.tip} · ${fmtDuration(p.value)}`)}"/><text class="chart-label" x="${p.x}" y="${H-8}">${escapeHtml(p.label)}</text>`).join("")}</svg>`;
    const weeks=Array.from({length:5},(_,i)=>{const age=4-i,[name,value]=artistTopForOffsets(store,age*7,7);return {label:age===0?tr("本周","This week"):tr(`${age}周前`,`${age}w ago`),name,value};});
    const months=Array.from({length:12},(_,i)=>{const d=new Date();d.setDate(1);d.setMonth(d.getMonth()-(11-i));const [name,value]=artistTopForMonth(store,d);return {label:d.toLocaleDateString(uiLanguage==="en"?"en-US":"zh-CN",{month:"short"}),name,value};});
    const insights=buildListeningInsights(store);
    setBatchedScrollHTML($("#dataDashboard"),`<section class="data-card wide"><h3>${tr("过去十天听歌时间","Listening Time · Last Ten Days")}</h3><div class="data-sub">${tr("悬停数据点查看日期与详细时长","Hover a point for the date and listening time")}</div>${svg}</section><section class="data-card"><h3>${tr("过去五周最爱艺人","Favorite Artists · Five Weeks")}</h3><div class="data-sub">${tr("每周以听歌时长计算","Calculated from weekly listening time")}</div>${periodBars(weeks)}</section><section class="data-card"><h3>${tr("过去十二个月最爱艺人","Favorite Artists · Twelve Months")}</h3><div class="data-sub">${tr("悬停条形查看月份、艺人和时长","Hover a bar for month, artist and time")}</div>${periodBars(months)}</section><section class="data-card wide"><div class="neural-insights">${insights.map(text=>`<div class="neural-insight">${text}</div>`).join("")}</div></section>`);
  }
  const historyRenderedSignatures=new Map();
  function renderHistory(){
    /* Metadata migration already runs after import and manual rescan. Repeating
       the full identity reconciliation on every tab click blocked first paint. */
    const store=loadHistoryStore(),mode=$("#historyModeSeg button.active")?.dataset.historyMode||"time";
    lastVisibleHistoryRefreshAt=Date.now();
    $$(".history-pane").forEach(p=>p.classList.toggle("active",p.id===({time:"historyTimePane",favorites:"historyFavoritesPane",data:"historyDataPane"}[mode])));
    const activeRange=$("#rangeSeg button.active")?.dataset.r||"week";
    const signature=`${historyStoreRevision}|${uiLanguage}|${playlist.length}|${activeRange}`;
    if(historyRenderedSignatures.get(mode)===signature)return;
    historyRenderedSignatures.set(mode,signature);
    if(mode==="favorites"){renderRecentFavorites(store);return;}if(mode==="data"){renderListeningData(store);return;}
    const range=activeRange,days={day:1,week:7,month:30,year:365,all:Infinity}[range],now=new Date();
    const total=Number.isFinite(days)?sumDailyOffsets(store.daily,0,days):Object.values(store.daily||{}).reduce((a,b)=>a+(Number(b)||0),0);
    $("#statNumber").textContent=fmtDuration(total);$("#statCaption").textContent=tr(({day:"今天的听歌时长",week:"本周的听歌时长",month:"本月的听歌时长",year:"今年的听歌时长",all:"累计听歌时长"})[range],({day:"Listening time today",week:"Listening time this week",month:"Listening time this month",year:"Listening time this year",all:"Total listening time"})[range]);
    if(total<=0){const compare=$("#historyCompare"),topList=$("#topList");compare.textContent=tr("当前无听歌数据","No listening data for this period");compare.className="history-compare flat";setBatchedScrollHTML(topList,`<div class="empty-state"><p>${tr("当前无听歌数据","No listening data for this period")}</p></div>`);return;}
    renderHistoryComparison(store,range,days,total);renderHistoryRanking(store,days,now);
  }
  let historyModeRenderFrame=0,historyIdleRender=0,historyFallbackTimer=0;
  function cancelScheduledHistoryRender(){
    if(historyModeRenderFrame){cancelAnimationFrame(historyModeRenderFrame);historyModeRenderFrame=0;}
    if(historyIdleRender&&"cancelIdleCallback" in window){cancelIdleCallback(historyIdleRender);historyIdleRender=0;}
    if(historyFallbackTimer){clearTimeout(historyFallbackTimer);historyFallbackTimer=0;}
  }
  function scheduleHistoryRender(){
    cancelScheduledHistoryRender();
    historyModeRenderFrame=requestAnimationFrame(()=>{
      historyModeRenderFrame=0;
      const run=()=>{historyIdleRender=0;historyFallbackTimer=0;renderHistory();requestAnimationFrame(refreshScrollEdgeFrames);};
      if("requestIdleCallback" in window)historyIdleRender=requestIdleCallback(run,{timeout:180});
      else historyFallbackTimer=setTimeout(run,24);
    });
  }
  function scheduleVisibleHistoryRefresh(){
    const historyView=$(".view[data-view=\"history\"]");
    if(!historyView?.classList.contains("active"))return;
    clearTimeout(visibleHistoryRefreshTimer);
    const delay=Math.max(250,30000-(Date.now()-lastVisibleHistoryRefreshAt));
    visibleHistoryRefreshTimer=setTimeout(()=>{
      visibleHistoryRefreshTimer=0;
      if($(".view[data-view=\"history\"]")?.classList.contains("active"))scheduleHistoryRender();
    },delay);
  }
  $("#historyModeSeg").addEventListener("click",e=>{
    const btn=e.target.closest("button");if(!btn)return;
    $$("#historyModeSeg button").forEach(b=>b.classList.remove("active"));btn.classList.add("active");
    const mode=btn.dataset.historyMode,targetId={time:"historyTimePane",favorites:"historyFavoritesPane",data:"historyDataPane"}[mode];
    requestAnimationFrame(()=>updateGlider($("#historyModeSeg"),true));
    const host=$("#historyModeSeg");
    transitionMotionSector(host,()=>$(".history-pane.active"),()=>{
      let target=null;
      $$(".history-pane").forEach(p=>{const active=p.id===targetId;p.classList.toggle("active",active);if(active)target=p;});
      /* Render while the old pane is already invisible, before the new pane
         begins its entry. A superseded rapid click leaves rendering to the
         final queued target instead of flashing intermediate statistics. */
      if($("#historyModeSeg button.active")?.dataset.historyMode===mode){
        cancelScheduledHistoryRender();renderHistory();
      }
      requestAnimationFrame(refreshScrollEdgeFrames);return target;
    },true);
  });
  document.addEventListener("pointerover",e=>{const target=e.target.closest?.("[data-chart-tip]");if(!target)return;const tip=$("#chartTooltip");tip.textContent=target.dataset.chartTip;tip.classList.add("show");});
  document.addEventListener("pointermove",e=>{const tip=$("#chartTooltip");if(!tip.classList.contains("show"))return;tip.style.left=`${Math.min(innerWidth-tip.offsetWidth-12,e.clientX+14)}px`;tip.style.top=`${Math.min(innerHeight-tip.offsetHeight-12,e.clientY+14)}px`;});
  document.addEventListener("pointerout",e=>{if(e.target.closest?.("[data-chart-tip]"))$("#chartTooltip").classList.remove("show");});

  /* ================= seek bar + track peak/format analysis ================= */
  let seekProgress = 0;
  function loadWaveformFor(t){
    drawWaveform();
    updateTrackInfoCard(t);
  }
  function drawWaveform(){
    if(!audio.duration){ $("#seek").value = 0; $("#seek").style.setProperty("--seek-pct","0%"); return; }
    const pct = seekProgress*100;
    $("#seek").value = Math.round(seekProgress*1000);
    $("#seek").style.setProperty("--seek-pct", pct+"%");
  }
  let seekBehaviorStart=null;
  $("#seek").addEventListener("pointerdown",()=>{seekBehaviorStart=finiteNumber(audio.currentTime,0);settleBehaviorProgress();});
  $("#seek").addEventListener("input", () => {
    if(!audio.duration) return;
    flushHistory();
    const ratio = $("#seek").value/1000;
    audio.currentTime = ratio * audio.duration;
    lastTimeMark = audio.currentTime;
    seekProgress = ratio;
    $("#seek").style.setProperty("--seek-pct", (ratio*100)+"%");
    resetBehaviorMediaClock();
  });
  $("#seek").addEventListener("change",()=>{if(seekBehaviorStart===null)return;const to=finiteNumber(audio.currentTime,0);recordBehaviorEvent("seek",playlist[currentIndex]||null,{from:seekBehaviorStart,to,duration:finiteNumber(audio.duration,0),delta:to-seekBehaviorStart});seekBehaviorStart=null;resetBehaviorMediaClock();});

  /* ================= equalizer (real Web Audio filter chain) ================= */
  const eqBandFreqs = [60, 150, 400, 1000, 2400, 6000, 15000];
  const eqBandLabels = ["60","150","400","1k","2.4k","6k","15k"];
  const eqPresets = {
    flat:  [0,0,0,0,0,0,0],
    bass:  [6,5,3,1,0,-1,-1],
    vocal: [-2,-1,1,3,3,1,-1],
    treble:[-1,-1,0,1,3,5,6],
    classical:[0,0,0,0,1,1.5,2],
    electronic:[6,4,0,-2,-2,3,5],
    podcast:[-6,-3,0,3,4,-2,-6],
    monitor:[-3.5,-4,-2.5,0.5,2,2.5,1],
    qc35:[-2,-1,1,2,1,2,3],
    qcearbuds:[-1,-2,0,1,1,2,2],
    poly:[4,2,-1,-2,-3,1,0]
  };
  let eqGains = eqPresets.flat.slice();
  let customEQGains = eqPresets.flat.slice();
  let eqPresetKey = "flat";
  let eqFilters = [];
  function buildEQFilters(){
    eqFilters = eqBandFreqs.map((freq,i) => {
      const f = audioCtx.createBiquadFilter();
      f.frequency.value = freq;
      f.type = i===0 ? "lowshelf" : i===eqBandFreqs.length-1 ? "highshelf" : "peaking";
      if(f.type === "peaking") f.Q.value = 1.0;
      f.gain.value = eqGains[i] || 0;
      return f;
    });
    for(let i=0;i<eqFilters.length-1;i++) eqFilters[i].connect(eqFilters[i+1]);
    return eqFilters;
  }
  function buildEQUI(){
    const wrap = $("#eqBands");
    wrap.innerHTML = eqBandFreqs.map((f,i) => `
      <div class="eq-band">
        <input type="range" class="eq-slider ripple-target" data-i="${i}" min="-12" max="12" step="0.5" value="${eqGains[i]}">
        <span class="eq-band-label">${eqBandLabels[i]}</span>
      </div>`).join("");
    wrap.querySelectorAll(".eq-slider").forEach(s => {
      s.addEventListener("input", () => {
        const i = +s.dataset.i;
        eqGains[i] = parseFloat(s.value);
        customEQGains = eqGains.slice();
        if(eqFilters[i]) eqFilters[i].gain.value = eqGains[i];
        setEQPresetLabel("custom");
        savePrefs();
      });
    });
  }
  function transitionChoiceState(group,nextButton,commit){
    if(!group||!nextButton||typeof commit!=="function"){commit?.();return;}
    const previous=group.querySelector("button.active");
    if(previous===nextButton){commit();return;}
    if(matchMedia("(prefers-reduced-motion: reduce)").matches){commit();return;}
    const token=(group._gpChoiceToken||0)+1;group._gpChoiceToken=token;
    clearTimeout(group._gpChoiceExitTimer);clearTimeout(group._gpChoiceEnterTimer);
    group.querySelectorAll("button").forEach(button=>button.classList.remove("eq-choice-exit","eq-choice-enter"));
    previous?.classList.add("eq-choice-exit");
    group._gpChoiceExitTimer=setTimeout(()=>{
      if(group._gpChoiceToken!==token)return;
      previous?.classList.remove("eq-choice-exit","active");
      group._gpChoiceEnterTimer=setTimeout(()=>{
        if(group._gpChoiceToken!==token)return;
        commit();nextButton.classList.add("eq-choice-enter");
        setTimeout(()=>{if(group._gpChoiceToken===token)nextButton.classList.remove("eq-choice-enter");},155);
      },30);
    },121);
  }
  function setEQPresetLabel(key){
    eqPresetKey = key;
    $$("#eqPresetSeg button").forEach(b => b.classList.toggle("active", b.dataset.p===key));
    $$("#eqPresetSeg .eq-preset-row").forEach(row=>{row.classList.toggle("has-active",!!row.querySelector("button.active"));requestAnimationFrame(()=>updateGlider(row,true));});
  }
  function applyEQPreset(key){
    if(key!=="custom"&&!eqPresets[key])key="flat";
    eqGains = (key==="custom"?customEQGains:eqPresets[key]).slice();
    eqGains.forEach((v,i) => { if(eqFilters[i]) eqFilters[i].gain.value = v; });
    $$(".eq-slider").forEach((s,i) => s.value = eqGains[i]);
    setEQPresetLabel(key);
    savePrefs();
  }
  $("#eqPresetSeg").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if(!b) return;
    applyEQPreset(b.dataset.p);
  });

  /* ================= GP Spatial Engine 1.1 =================
     Fixed, predictable presets. Playback state, track features, RMS and stereo
     correlation never modify spatial parameters. Only an explicit user mode
     selection can start the 400 ms equal-power A/B bus transition. */
  const SPATIAL_MODES={
    none:{lowSideGain:1,midWidth:1,highWidth:1,crossfeed:null,hrtf:{angle:0,wet:0},reflectionWet:0,reverb:null,chorus:null,outputTrimDb:0},
    desktop:{lowSideGain:.15,midWidth:1.01,highWidth:1.04,crossfeed:{gainDb:-22,delay:.00028,lowpass:900},hrtf:{angle:30,wet:0},reflectionWet:.015,reverb:null,chorus:null,outputTrimDb:-.5},
    studio:{lowSideGain:.10,midWidth:1,highWidth:1.02,crossfeed:{gainDb:-26,delay:.00022,lowpass:1000},hrtf:{angle:25,wet:0},reflectionWet:0,reverb:null,chorus:null,outputTrimDb:-.3},
    wide:{lowSideGain:.05,midWidth:1.05,highWidth:1.10,crossfeed:null,hrtf:{angle:35,wet:.06},reflectionWet:.015,reverb:null,chorus:null,outputTrimDb:-.8},
    front:{lowSideGain:.10,midWidth:1.01,highWidth:1.04,crossfeed:null,hrtf:{angle:28,wet:.22},reflectionWet:.02,reverb:null,chorus:null,outputTrimDb:-1},
    hall:{lowSideGain:0,midWidth:1.03,highWidth:1.08,crossfeed:null,hrtf:{angle:35,wet:.12},reflectionWet:.045,reverb:{wet:.025,decay:.55,highpass:200,lowpass:7500},chorus:null,outputTrimDb:-1.3},
    cinema:{lowSideGain:0,midWidth:1.04,highWidth:1.10,crossfeed:null,hrtf:{angle:42,wet:.20},reflectionWet:.055,reverb:{wet:.035,decay:.60,highpass:180,lowpass:7000},chorus:null,outputTrimDb:-1.6},
    dream:{lowSideGain:.05,midWidth:1.05,highWidth:1.12,crossfeed:null,hrtf:{angle:38,wet:.10},reflectionWet:.025,reverb:{wet:.04,decay:.75,highpass:220,lowpass:8000},chorus:{wet:.012,baseDelay:.012,depth:.001,rate:.18},outputTrimDb:-1.3}
  };
  const SPATIAL_COPY={
    desktop:["桌面音响","把声音自然移到面前，适合长期听。","Desktop Speakers","Moves the sound naturally in front for long listening."],
    studio:["监听音箱","中央更准、染色更少，适合检查人声。","Studio Monitors","Tighter center and minimal colour for checking vocals."],
    wide:["宽阔舞台","主要向左右展开，房间感很轻。","Wide Stage","Expands mainly sideways with little room colour."],
    front:["前置双耳","明显减少脑内感，把声像推向前方。","Front Binaural","Reduces in-head sound and pushes the image forward."],
    hall:["现场大厅","舞台更远，增加演出厅空间和尾音。","Live Hall","Adds concert-hall distance, space and ambience."],
    cinema:["影院","更宽、更远，并增强前后深度。","Cinema","Creates a wider, farther stage with stronger depth."],
    dream:["梦境","柔和漂浮、略带朦胧，适合氛围音乐。","Dreamscape","Soft, floating and hazy for atmospheric music."]
  };
  let spatialEngine=null,spatialEnabled=false,spatialMode="desktop",spatialLastMode="desktop";
  const spatialDbGain=db=>Math.pow(10,db/20);
  const SPATIAL_FADE_SECONDS=.4;
  const SPATIAL_CURVE_STEPS=65;
  const SPATIAL_FADE_OUT=Float32Array.from({length:SPATIAL_CURVE_STEPS},(_,i)=>Math.cos((i/(SPATIAL_CURVE_STEPS-1))*Math.PI/2));
  const SPATIAL_FADE_IN=Float32Array.from({length:SPATIAL_CURVE_STEPS},(_,i)=>Math.sin((i/(SPATIAL_CURVE_STEPS-1))*Math.PI/2));
  function spatialSetFixed(param,value){
    if(!audioCtx||!param)return;const now=audioCtx.currentTime,target=Number.isFinite(value)?value:0;param.cancelScheduledValues(now);param.setValueAtTime(target,now);
  }
  function spatialSetPannerFixed(panner,angle){
    const radians=angle*Math.PI/180,x=Math.sin(radians),z=-Math.cos(radians);
    if(panner.positionX){spatialSetFixed(panner.positionX,x);spatialSetFixed(panner.positionY,0);spatialSetFixed(panner.positionZ,z);}else panner.setPosition(x,0,z);
  }
  function spatialSeededRandom(seed){return()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};}
  function spatialImpulse(context,duration,seed){
    const length=Math.ceil(context.sampleRate*duration),buffer=context.createBuffer(2,length,context.sampleRate);
    for(let channel=0;channel<2;channel++){const random=spatialSeededRandom(seed+channel*2654435761),data=buffer.getChannelData(channel);for(let i=0;i<length;i++){const t=i/Math.max(1,length-1);data[i]=(random()*2-1)*Math.exp(-6.8*t)*(1-.08*t);}}
    return buffer;
  }
  function createSpatialIRBank(context){
    return Object.freeze({"0.55":spatialImpulse(context,.55,0x47505311),"0.60":spatialImpulse(context,.60,0x47505321),"0.75":spatialImpulse(context,.75,0x47505331)});
  }
  function createSpatialBus(c,irBank,engineOutput,index){
    const entry=c.createGain(),split=c.createChannelSplitter(2),msMerge=c.createChannelMerger(2),sum=c.createGain();entry.gain.value=.72;entry.channelCount=2;entry.channelCountMode="explicit";entry.connect(split);
    const mid=c.createGain(),side=c.createGain(),midL=c.createGain(),midR=c.createGain(),sideL=c.createGain(),sideR=c.createGain();midL.gain.value=.5;midR.gain.value=.5;sideL.gain.value=.5;sideR.gain.value=-.5;
    split.connect(midL,0);split.connect(midR,1);midL.connect(mid);midR.connect(mid);split.connect(sideL,0);split.connect(sideR,1);sideL.connect(side);sideR.connect(side);mid.connect(msMerge,0,0);mid.connect(msMerge,0,1);
    const low=c.createBiquadFilter(),midHP=c.createBiquadFilter(),midLP=c.createBiquadFilter(),high=c.createBiquadFilter();low.type="lowpass";low.frequency.value=120;midHP.type="highpass";midHP.frequency.value=120;midLP.type="lowpass";midLP.frequency.value=2500;high.type="highpass";high.frequency.value=2500;side.connect(low);side.connect(midHP);midHP.connect(midLP);side.connect(high);
    const widthNodes={};[["low",low],["mid",midLP],["high",high]].forEach(([key,node])=>{const left=c.createGain(),right=c.createGain();node.connect(left);node.connect(right);left.connect(msMerge,0,0);right.connect(msMerge,0,1);widthNodes[key]=[left,right];});
    const main=c.createGain();msMerge.connect(main);main.connect(sum);
    const crossMerge=c.createChannelMerger(2),cross=[];[[1,0],[0,1]].forEach(([source,target])=>{const filter=c.createBiquadFilter(),delay=c.createDelay(.001),gain=c.createGain();filter.type="lowpass";filter.frequency.value=900;split.connect(filter,source);filter.connect(delay);delay.connect(gain);gain.connect(crossMerge,0,target);cross.push({filter,delay,gain});});crossMerge.connect(sum);
    const pannerL=c.createPanner(),pannerR=c.createPanner(),hrtf=c.createGain();[pannerL,pannerR].forEach(p=>{p.panningModel="HRTF";p.distanceModel="inverse";p.rolloffFactor=0;p.refDistance=1;p.maxDistance=1;});split.connect(pannerL,0);split.connect(pannerR,1);pannerL.connect(hrtf);pannerR.connect(hrtf);hrtf.connect(sum);
    const reflection=c.createGain(),reflectionPaths=[];[[.008,-.55,-20],[.013,.45,-22],[.021,-.35,-25],[.031,.65,-27]].forEach(([seconds,pan,db])=>{const delay=c.createDelay(.04),hp=c.createBiquadFilter(),lp=c.createBiquadFilter(),gain=c.createGain(),panner=c.createStereoPanner();delay.delayTime.value=seconds;hp.type="highpass";hp.frequency.value=180;lp.type="lowpass";lp.frequency.value=6500;gain.gain.value=spatialDbGain(db);panner.pan.value=pan;mid.connect(delay);delay.connect(hp);hp.connect(lp);lp.connect(gain);gain.connect(panner);panner.connect(reflection);reflectionPaths.push({delay,hp,lp,gain,panner});});reflection.connect(sum);
    const reverbHP=c.createBiquadFilter(),convolver=c.createConvolver(),reverbLP=c.createBiquadFilter(),reverb=c.createGain();reverbHP.type="highpass";reverbHP.frequency.value=200;reverbLP.type="lowpass";reverbLP.frequency.value=7500;convolver.normalize=false;convolver.buffer=irBank["0.75"];side.connect(reverbHP);reverbHP.connect(convolver);convolver.connect(reverbLP);reverbLP.connect(reverb);reverb.connect(sum);
    const chorusDelayL=c.createDelay(.02),chorusDelayR=c.createDelay(.02),chorusPanL=c.createStereoPanner(),chorusPanR=c.createStereoPanner(),chorus=c.createGain(),lfoInv=c.createGain(),lfoDepthL=c.createGain(),lfoDepthR=c.createGain();chorusDelayL.delayTime.value=.012;chorusDelayR.delayTime.value=.012;chorusPanL.pan.value=-.72;chorusPanR.pan.value=.72;lfoDepthL.gain.value=.001;lfoDepthR.gain.value=.001;lfoInv.gain.value=-1;high.connect(chorusDelayL);high.connect(chorusDelayR);chorusDelayL.connect(chorusPanL);chorusDelayR.connect(chorusPanR);chorusPanL.connect(chorus);chorusPanR.connect(chorus);lfoInv.connect(lfoDepthR);lfoDepthL.connect(chorusDelayL.delayTime);lfoDepthR.connect(chorusDelayR.delayTime);chorus.connect(sum);
    const outputTrim=c.createGain(),safety=c.createDynamicsCompressor(),outputGain=c.createGain();safety.threshold.value=-1;safety.knee.value=0;safety.ratio.value=12;safety.attack.value=.003;safety.release.value=.06;outputGain.gain.value=0;sum.connect(outputTrim);outputTrim.connect(safety);safety.connect(outputGain);outputGain.connect(engineOutput);
    return{index,entry,main,widthNodes,cross,pannerL,pannerR,hrtf,reflection,reflectionPaths,reverbHP,convolver,reverbLP,reverb,chorus,chorusDelayL,chorusDelayR,lfoInv,lfoDepthL,lfoDepthR,lfo:null,outputTrim,safety,outputGain,inputConnected:false,mode:"none"};
  }
  function stopSpatialChorus(bus){
    if(!bus?.lfo)return;try{bus.lfo.stop();}catch(e){}try{bus.lfo.disconnect();}catch(e){}bus.lfo=null;
  }
  function startSpatialChorus(bus,chorus){
    stopSpatialChorus(bus);if(!chorus||chorus.wet<=0)return;const lfo=audioCtx.createOscillator();lfo.frequency.value=chorus.rate;lfo.connect(bus.lfoDepthL);lfo.connect(bus.lfoInv);lfo.start();bus.lfo=lfo;
  }
  function configureSpatialBus(bus,modeKey){
    const mode=SPATIAL_MODES[modeKey]||SPATIAL_MODES.desktop;stopSpatialChorus(bus);spatialSetFixed(bus.entry.gain,.72);spatialSetFixed(bus.main.gain,1);
    [["low",mode.lowSideGain],["mid",mode.midWidth],["high",mode.highWidth]].forEach(([key,width])=>{spatialSetFixed(bus.widthNodes[key][0].gain,width);spatialSetFixed(bus.widthNodes[key][1].gain,-width);});
    bus.cross.forEach(path=>{spatialSetFixed(path.gain.gain,mode.crossfeed?spatialDbGain(mode.crossfeed.gainDb):0);spatialSetFixed(path.delay.delayTime,mode.crossfeed?.delay||.00028);spatialSetFixed(path.filter.frequency,mode.crossfeed?.lowpass||900);});
    spatialSetPannerFixed(bus.pannerL,-mode.hrtf.angle);spatialSetPannerFixed(bus.pannerR,mode.hrtf.angle);spatialSetFixed(bus.hrtf.gain,mode.hrtf.wet);spatialSetFixed(bus.reflection.gain,mode.reflectionWet);
    const reverb=mode.reverb;spatialSetFixed(bus.reverb.gain,reverb?.wet||0);spatialSetFixed(bus.reverbHP.frequency,reverb?.highpass||200);spatialSetFixed(bus.reverbLP.frequency,reverb?.lowpass||7500);bus.convolver.buffer=spatialEngine.irBank[(reverb?.decay||.75).toFixed(2)]||spatialEngine.irBank["0.75"];
    const chorus=mode.chorus;spatialSetFixed(bus.chorus.gain,chorus?.wet||0);spatialSetFixed(bus.chorusDelayL.delayTime,chorus?.baseDelay||.012);spatialSetFixed(bus.chorusDelayR.delayTime,chorus?.baseDelay||.012);spatialSetFixed(bus.lfoDepthL.gain,chorus?.depth||.001);spatialSetFixed(bus.lfoDepthR.gain,chorus?.depth||.001);if(chorus)startSpatialChorus(bus,chorus);
    spatialSetFixed(bus.outputTrim.gain,spatialDbGain(mode.outputTrimDb));bus.mode=modeKey;
  }
  function connectSpatialBus(engine,bus){if(bus.inputConnected)return;engine.input.connect(bus.entry);bus.inputConnected=true;}
  function disconnectSpatialBus(engine,bus){if(!bus.inputConnected){stopSpatialChorus(bus);return;}try{engine.input.disconnect(bus.entry);}catch(e){}bus.inputConnected=false;stopSpatialChorus(bus);}
  function finishSpatialTransition(engine,target,bus,oldBus){
    if(oldBus){spatialSetFixed(oldBus.outputGain.gain,0);disconnectSpatialBus(engine,oldBus);}if(bus){spatialSetFixed(bus.outputGain.gain,1);engine.activeIndex=bus.index;spatialSetFixed(engine.dry.gain,0);}else{engine.activeIndex=null;spatialSetFixed(engine.dry.gain,1);}engine.transitioning=false;engine.transitionTimer=0;const pending=engine.pendingMode;engine.pendingMode=null;if(pending&&pending!==target)requestSpatialMode(pending);
  }
  function scheduleEqualPower(param,curve,now){param.cancelScheduledValues(now);param.setValueCurveAtTime(curve,now,SPATIAL_FADE_SECONDS);}
  function requestSpatialMode(target,immediate=false){
    const engine=spatialEngine;if(!engine)return;target=target&&target!=="none"&&SPATIAL_MODES[target]?target:"none";
    if(engine.transitioning&&!immediate){engine.pendingMode=target;return;}
    const oldBus=engine.activeIndex==null?null:engine.buses[engine.activeIndex];
    if(target!=="none"&&oldBus?.mode===target&&!engine.transitioning)return;
    clearTimeout(engine.transitionTimer);engine.pendingMode=null;
    if(immediate){engine.buses.forEach(bus=>{spatialSetFixed(bus.outputGain.gain,0);disconnectSpatialBus(engine,bus);});if(target==="none"){engine.activeIndex=null;spatialSetFixed(engine.dry.gain,1);}else{const bus=engine.buses[0];configureSpatialBus(bus,target);connectSpatialBus(engine,bus);spatialSetFixed(bus.outputGain.gain,1);spatialSetFixed(engine.dry.gain,0);engine.activeIndex=0;}return;}
    const now=audioCtx.currentTime;let nextBus=null;if(target!=="none"){nextBus=engine.buses[oldBus?1-oldBus.index:0];disconnectSpatialBus(engine,nextBus);configureSpatialBus(nextBus,target);connectSpatialBus(engine,nextBus);spatialSetFixed(nextBus.outputGain.gain,0);}
    engine.transitioning=true;
    if(oldBus)scheduleEqualPower(oldBus.outputGain.gain,SPATIAL_FADE_OUT,now);else scheduleEqualPower(engine.dry.gain,SPATIAL_FADE_OUT,now);
    if(nextBus)scheduleEqualPower(nextBus.outputGain.gain,SPATIAL_FADE_IN,now);else scheduleEqualPower(engine.dry.gain,SPATIAL_FADE_IN,now);
    engine.transitionTimer=setTimeout(()=>finishSpatialTransition(engine,target,nextBus,oldBus),Math.ceil(SPATIAL_FADE_SECONDS*1000)+24);
  }
  function ensureSpatialEngine(){
    if(spatialEngine)return spatialEngine;const c=audioCtx,input=c.createGain(),output=c.createGain(),dry=c.createGain(),irBank=createSpatialIRBank(c);input.channelCount=2;input.channelCountMode="explicit";input.connect(dry);dry.connect(output);dry.gain.value=spatialEnabled?0:1;
    spatialEngine={input,output,dry,irBank,buses:[],activeIndex:null,transitioning:false,pendingMode:null,transitionTimer:0};spatialEngine.buses=[createSpatialBus(c,irBank,output,0),createSpatialBus(c,irBank,output,1)];requestSpatialMode(spatialEnabled?spatialMode:"none",true);return spatialEngine;
  }
  function applySpatialParameters(immediate=false){if(!spatialEngine)return;requestSpatialMode(spatialEnabled?spatialMode:"none",immediate);}

  /* ================= track info card + loudness meter ================= */
  const INFERRED_GENRE_ZH={Pop:"流行",Rock:"摇滚",Metal:"金属",Electronic:"电子", "Hip-Hop":"嘻哈", "R&B/Soul":"R&B / 灵魂乐",Jazz:"爵士",Classical:"古典",Ambient:"氛围", "Folk/Country":"民谣 / 乡村",Soundtrack:"原声配乐",Reggae:"雷鬼",Blues:"蓝调",Mixed:"混合风格"};
  const MFCC_TONE_LABELS={bright:["明亮","Bright"],deep:["厚重","Deep"],warm:["温暖","Warm"]};
  const MFCC_MOTION_LABELS={driving:["推进感","Driving"],dynamic:["动态丰富","Dynamic"],intense:["强烈","Intense"],punchy:["有冲击力","Punchy"],calm:["平稳","Calm"],smooth:["平滑","Smooth"],balanced:["均衡","Balanced"]};
  function formatTrackGenre(track){
    if(!track?.genre)return tr("未知","Unknown");
    if(track.genreSource!=="spectrum-inference")return track.genre;
    const localize=genre=>uiLanguage!=="en"?(INFERRED_GENRE_ZH[genre]||genre):genre;
    return track.genreSecondary?`${localize(track.genre)} / ${localize(track.genreSecondary)}`:localize(track.genre);
  }
  function formatMfccSummary(track){
    if(!track?.mfccSummary)return "--";
    const tone=MFCC_TONE_LABELS[track.mfccSummary.tone]||[track.mfccSummary.tone,track.mfccSummary.tone];
    const motion=MFCC_MOTION_LABELS[track.mfccSummary.motion||track.mood]||[track.mfccSummary.motion||track.mood||"",track.mfccSummary.motion||track.mood||""];
    const index=uiLanguage==="en"?1:0;return `${tone[index]} · ${motion[index]}`;
  }
  function updateTrackInfoCard(t){
    if(!t){
      ["infoFormat","infoDuration","infoBitrate","infoSampleRate","infoChannels","infoGenre","infoEnergy","infoBpm","infoMfcc"].forEach(id => $("#"+id).textContent = "--");
      $("#loudnessFill").style.width = "0%";
      return;
    }
    const ext = t.format||audioFormatFromName(t.name);
    $("#infoFormat").textContent = ext || tr("未知","Unknown");
    $("#infoDuration").textContent = t.duration ? fmtTime(t.duration) : "--";
    const bitrate = Number.isFinite(t.bitrateKbps)?t.bitrateKbps:estimateTrackBitrate(t.fileSize||t.file?.size,t.duration);
    $("#infoBitrate").textContent = bitrate ? bitrate + tr(" kbps（估算）"," kbps (estimated)") : tr("计算中…","Calculating…");
    const spectrumPending=t.spectrumStatus==="queued"||t.spectrumStatus==="analyzing";
    $("#infoSampleRate").textContent = t.sampleRate ? Math.round(t.sampleRate/1000*10)/10 + " kHz" : spectrumPending?tr("分析中…","Analyzing…"):"--";
    $("#infoChannels").textContent = t.channels ? (t.channels===1?tr("单声道","Mono"):t.channels===2?tr("立体声","Stereo"):t.channels+tr(" 声道"," channels")) : spectrumPending?tr("分析中…","Analyzing…"):"--";
    $("#infoGenre").textContent = formatTrackGenre(t);
    $("#infoEnergy").textContent=Number.isFinite(t.energy)?`${Math.round(t.energy)} / 100`:spectrumPending?tr("分析中…","Analyzing…"):t.spectrumStatus==="complete"?tr("未检测到","Not detected"):"--";
    $("#infoBpm").textContent=Number.isFinite(t.bpm)?`${Math.round(t.bpm)} BPM`:spectrumPending?tr("分析中…","Analyzing…"):t.spectrumStatus==="complete"?tr("未检测到","Not detected"):"--";
    $("#infoMfcc").textContent=Array.isArray(t.mfcc?.mean)?formatMfccSummary(t):spectrumPending?tr("分析中…","Analyzing…"):t.spectrumStatus==="complete"?tr("未检测到","Not detected"):"--";
    updateLoudnessMeter(t);
  }
  function updateLoudnessMeter(t){
    const fill = $("#loudnessFill");
    if(Number.isFinite(t?.energy)){fill.style.width=Math.max(0,Math.min(100,Math.round(t.energy)))+"%";return;}
    if(!t || !t.peaks || !t.peaks.length){ fill.style.width = "0%"; return; }
    const avg = t.peaks.reduce((a,b)=>a+b,0) / t.peaks.length;
    fill.style.width = Math.min(100, Math.round(avg*150)) + "%";
  }

  /* ================= sleep timer ================= */
  let sleepTimerHandle = null, sleepTimerMode = null; // null | 'minutes' | 'end'
  function clearSleepTimer(){
    if(sleepTimerHandle){ clearTimeout(sleepTimerHandle); sleepTimerHandle = null; }
    sleepTimerMode = null;
    $("#sleepBtn").classList.remove("on");
    $("#sleepBtnText").textContent = tr("睡眠定时","Snooze");
    $$("#sleepPop button").forEach(b => b.classList.remove("active"));
  }
  function setSleepMinutes(mins){
    clearSleepTimer();
    sleepTimerMode = "minutes";
    sleepTimerHandle = setTimeout(() => { pauseAudio(); clearSleepTimer(); }, mins*60000);
    $("#sleepBtn").classList.add("on");
    $("#sleepBtnText").textContent = tr(mins + " 分钟后暂停",`Stop in ${mins} minutes`);
  }
  function setSleepAtEnd(){
    clearSleepTimer();
    sleepTimerMode = "end";
    $("#sleepBtn").classList.add("on");
    $("#sleepBtnText").textContent = tr("播完暂停","Stop After Song");
  }
  const gpPopoverTimers=new WeakMap();
  function setMotionPopover(pop,open){
    if(!pop)return;
    clearTimeout(gpPopoverTimers.get(pop));
    if(open){
      pop.classList.remove("gp-popover-exit","show");void pop.offsetWidth;pop.classList.add("show");
      return;
    }
    if(!pop.classList.contains("show"))return;
    pop.classList.remove("show");pop.classList.add("gp-popover-exit");
    const timer=setTimeout(()=>{
      pop.style.willChange="opacity, transform";pop.classList.remove("gp-popover-exit");
      requestAnimationFrame(()=>pop.style.removeProperty("will-change"));
    },88);
    gpPopoverTimers.set(pop,timer);
  }
  function setSleepPopover(open){setMotionPopover($("#sleepPop"),open);}
  $("#sleepBtn").addEventListener("click", (e) => { e.stopPropagation(); setSleepPopover(!$("#sleepPop").classList.contains("show")); });
  document.addEventListener("click", (e) => { if(!e.target.closest(".sleep-wrap")) setSleepPopover(false); });
  $("#sleepPop").addEventListener("click", (e) => {
    const btn = e.target.closest("button"); if(!btn) return;
    const m = btn.dataset.m;
    if(m === "off") clearSleepTimer();
    else if(m === "end") setSleepAtEnd();
    else setSleepMinutes(parseInt(m,10));
    setSleepPopover(false);
  });
  bindMicroMotion($("#sleepBtn"),"gp-snooze-motion",400);

  function showPipSupportModal(message,detail=""){
    $("#pipSupportTitle").textContent=tr("无法打开悬浮播放器","Unable to open floating player");
    $("#pipSupportMessage").textContent=message;
    $("#pipSupportDetail").textContent=detail;
    $("#pipSupportClose").textContent=tr("知道了","OK");
    $("#pipSupportModal").classList.add("show");$("#pipSupportModal").setAttribute("aria-hidden","false");requestAnimationFrame(()=>$("#pipSupportClose").focus());
  }
  function closePipSupportModal(){$("#pipSupportModal").classList.remove("show");$("#pipSupportModal").setAttribute("aria-hidden","true");$("#pipLaunchBtn").focus();}
  $("#pipSupportClose").addEventListener("click",closePipSupportModal);
  $("#pipSupportModal").addEventListener("click",event=>{if(event.target===$("#pipSupportModal"))closePipSupportModal();});
  document.addEventListener("keydown",event=>{if(event.key==="Escape"&&$("#pipSupportModal").classList.contains("show")){event.preventDefault();closePipSupportModal();}});
  /* ================= 6.0.4 Traditional Video Picture-in-Picture =================
     A high-resolution canvas is exposed as a muted video stream. Edge owns the
     borderless always-on-top shell and native transport overlay; GP remains the
     only audio runtime. This deliberately replaces the address-bearing Document
     PiP path without duplicating Audio, Web Audio or Spectrum analysis. */
  let gpVideoPipCanvas=null,gpVideoPipContext=null,gpVideoPipVideo=null,gpVideoPipTrack=null;
  let gpVideoPipCover=null,gpVideoPipCoverSource="",gpVideoPipPalette=null,gpVideoPipTargetPlayback=false,gpVideoPipOpening=false,gpVideoPipFramePulse=false,gpVideoPipThemeObserver=null,gpVideoPipRefreshFrame=0,gpVideoPipWindow=null,gpVideoPipResizeHandler=null,gpVideoPipPulseTimer=0,gpVideoPipLastRender=0;
  let gpVideoPipBackgroundCanvas=null,gpVideoPipBackgroundContext=null,gpVideoPipBackgroundKey="",gpVideoPipMotionFrame=0,gpVideoPipLastMotionFrame=0,gpVideoPipMarqueeKey="",gpVideoPipMarqueeStart=0;
  const GP_VIDEO_PIP_DESIGN_WIDTH=1280,GP_VIDEO_PIP_DESIGN_HEIGHT=720,GP_VIDEO_PIP_WIDTH=1920,GP_VIDEO_PIP_HEIGHT=1080,GP_VIDEO_PIP_BACKGROUND_BLUR=58;
  function configureTraditionalPiPCanvas(){if(!gpVideoPipCanvas)return;if(gpVideoPipCanvas.width!==GP_VIDEO_PIP_WIDTH||gpVideoPipCanvas.height!==GP_VIDEO_PIP_HEIGHT){gpVideoPipCanvas.width=GP_VIDEO_PIP_WIDTH;gpVideoPipCanvas.height=GP_VIDEO_PIP_HEIGHT;gpVideoPipContext=gpVideoPipCanvas.getContext("2d",{alpha:false,desynchronized:true});}if(!gpVideoPipBackgroundCanvas){gpVideoPipBackgroundCanvas=document.createElement("canvas");gpVideoPipBackgroundCanvas.width=GP_VIDEO_PIP_WIDTH;gpVideoPipBackgroundCanvas.height=GP_VIDEO_PIP_HEIGHT;gpVideoPipBackgroundContext=gpVideoPipBackgroundCanvas.getContext("2d",{alpha:false,desynchronized:true});}}
  function scheduleTraditionalPiPRefresh(forceTheme=false){if(!gpVideoPipCanvas)return;cancelAnimationFrame(gpVideoPipRefreshFrame);gpVideoPipRefreshFrame=requestAnimationFrame(()=>{gpVideoPipRefreshFrame=0;syncTraditionalPiP(forceTheme);});}
  function pulseTraditionalPiPFrame(){
    const video=gpVideoPipVideo;if(!video||document.pictureInPictureElement!==video||isPlaying||gpVideoPipFramePulse)return;
    gpVideoPipFramePulse=true;clearTimeout(gpVideoPipPulseTimer);video.play().then(()=>{try{gpVideoPipTrack?.requestFrame?.();}catch(error){}gpVideoPipPulseTimer=setTimeout(()=>{if(document.pictureInPictureElement===video&&!isPlaying&&!video.paused)video.pause();gpVideoPipFramePulse=false;},72);}).catch(()=>{gpVideoPipFramePulse=false;});
  }
  function gpPipCss(name,fallback){return getComputedStyle(document.body).getPropertyValue(name).trim()||fallback;}
  function gpPipRoundedRect(ctx,x,y,width,height,radius){
    const r=Math.max(0,Math.min(radius,width/2,height/2));ctx.beginPath();ctx.moveTo(x+r,y);ctx.arcTo(x+width,y,x+width,y+height,r);ctx.arcTo(x+width,y+height,x,y+height,r);ctx.arcTo(x,y+height,x,y,r);ctx.arcTo(x,y,x+width,y,r);ctx.closePath();
  }
  function gpPipFitText(ctx,text,maxWidth){
    const value=String(text||"");if(ctx.measureText(value).width<=maxWidth)return value;let low=0,high=value.length;while(low<high){const mid=Math.ceil((low+high)/2);if(ctx.measureText(value.slice(0,mid)+"…").width<=maxWidth)low=mid;else high=mid-1;}return value.slice(0,low)+"…";
  }
  function gpPipDrawCover(ctx,image,x,y,size,radius){
    const deviceScale=ctx.getTransform?.().a||1;x=Math.round(x*deviceScale)/deviceScale;y=Math.round(y*deviceScale)/deviceScale;size=Math.round(size*deviceScale)/deviceScale;
    gpPipRoundedRect(ctx,x,y,size,size,radius);ctx.save();ctx.clip();ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";
    const scale=Math.max(size/image.naturalWidth,size/image.naturalHeight),width=image.naturalWidth*scale,height=image.naturalHeight*scale;ctx.drawImage(image,x+(size-width)/2,y+(size-height)/2,width,height);ctx.restore();
  }
  function gpPipLoadCover(source){
    if(source===gpVideoPipCoverSource)return;gpVideoPipCoverSource=source;gpVideoPipCover=null;gpVideoPipPalette=null;if(!source)return;
    const image=new Image();image.decoding="async";image.onload=()=>{if(gpVideoPipCoverSource===source){gpVideoPipCover=image;renderTraditionalPiPFrame(true);gpVideoPipLastRender=performance.now();pulseTraditionalPiPFrame();}};image.onerror=()=>{if(gpVideoPipCoverSource===source)gpVideoPipCover=null;};image.src=source;
    getDominantColors(source,3).then(colors=>{if(gpVideoPipCoverSource===source&&colors?.length){gpVideoPipPalette=colors.map(color=>color.slice(0,3));renderTraditionalPiPFrame(true);gpVideoPipLastRender=performance.now();pulseTraditionalPiPFrame();}});
  }
  function renderTraditionalPiPFrame(forceStatic=false){
    if(!gpVideoPipCanvas||!gpVideoPipContext)return;configureTraditionalPiPCanvas();const ctx=gpVideoPipContext,bgCtx=gpVideoPipBackgroundContext,canvas=gpVideoPipCanvas;
    const width=GP_VIDEO_PIP_DESIGN_WIDTH,height=GP_VIDEO_PIP_DESIGN_HEIGHT,scale=canvas.width/width,track=playlist[currentIndex]||null,dark=activeTheme()==="dark",pipWidth=gpVideoPipWindow?.width||640,compactness=Math.max(0,Math.min(1,(520-pipWidth)/260));
    const bg=gpPipCss("--bg-base",dark?"#111318":"#f1f3f5"),accent=gpPipCss("--accent","#7197c9"),accentRgb=gpPipCss("--accent-rgb","113,151,201"),text=gpPipCss("--text-primary",dark?"#f5f7fa":"#16191d"),secondary=gpPipCss("--text-secondary",dark?"rgba(245,247,250,.72)":"rgba(22,25,29,.66)"),font=gpPipCss("--font-family","system-ui"),weight=gpPipCss("--font-weight","600"),fontScale=Math.max(.85,Math.min(1.35,Number.parseFloat(gpPipCss("--font-scale","1"))||1));
    const paletteSignature=(gpVideoPipPalette||[]).flat().join(","),backgroundKey=[bgMode,dark,bg,accentRgb,gpVideoPipCoverSource,gpVideoPipCover?.complete?1:0,paletteSignature].join("|");
    if(backgroundKey!==gpVideoPipBackgroundKey){
      gpVideoPipBackgroundKey=backgroundKey;bgCtx.setTransform(scale,0,0,scale,0,0);bgCtx.imageSmoothingEnabled=true;bgCtx.imageSmoothingQuality="high";bgCtx.clearRect(0,0,width,height);bgCtx.fillStyle=bg;bgCtx.fillRect(0,0,width,height);
      if(bgMode==="blur"&&gpVideoPipCover?.complete&&gpVideoPipCover.naturalWidth){bgCtx.save();bgCtx.filter=`blur(${GP_VIDEO_PIP_BACKGROUND_BLUR}px) saturate(${dark?1.25:1.38}) brightness(${dark ? 0.48 : 1.02})`;bgCtx.globalAlpha=dark ? 0.88 : 0.72;bgCtx.drawImage(gpVideoPipCover,-96,-96,width+192,height+192);bgCtx.restore();bgCtx.fillStyle=dark?"rgba(4,6,9,.46)":"rgba(255,255,255,.10)";bgCtx.fillRect(0,0,width,height);}
      else{const fallback=currentAccentRgb(),palette=bgMode==="color"&&gpVideoPipPalette?.length?gpVideoPipPalette:[fallback,mixRgb(fallback,dark?[255,255,255]:[0,0,0],.2),mixRgb(fallback,dark?[0,0,0]:[255,255,255],.28)],points=bgMode==="color"?[[.08,.05,.78,.58],[.92,.18,.66,.5],[.48,1,.72,.46]]:[[.14,.12,.58,.34],[.86,.24,.5,.23],[.48,.94,.62,.2]];points.forEach((point,index)=>{const color=palette[index%palette.length],gradient=bgCtx.createRadialGradient(width*point[0],height*point[1],0,width*point[0],height*point[1],width*point[2]);gradient.addColorStop(0,`rgba(${color.join(",")},${dark?point[3]*.72:point[3]})`);gradient.addColorStop(1,"rgba(0,0,0,0)");bgCtx.fillStyle=gradient;bgCtx.fillRect(0,0,width,height);});bgCtx.fillStyle=dark?"rgba(3,5,8,.24)":"rgba(255,255,255,.08)";bgCtx.fillRect(0,0,width,height);}
    }
    ctx.setTransform(1,0,0,1,0,0);ctx.drawImage(gpVideoPipBackgroundCanvas,0,0);ctx.setTransform(scale,0,0,scale,0,0);ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";
    const snap=value=>Math.round(value*scale)/scale,coverSize=snap(492+52*compactness),coverX=snap(82-40*compactness),coverY=snap((height-coverSize)/2),contentX=snap(620+6*compactness),contentWidth=snap(width-contentX-70),titleSize=snap(52+16*compactness),artistSize=snap(29+8*compactness),titleY=snap(267+9*compactness),artistY=snap(319+20*compactness);
    if(gpVideoPipCover?.complete&&gpVideoPipCover.naturalWidth)gpPipDrawCover(ctx,gpVideoPipCover,coverX,coverY,coverSize,34);else{gpPipRoundedRect(ctx,coverX,coverY,coverSize,coverSize,34);ctx.fillStyle=`rgba(${accentRgb},.11)`;ctx.fill();}
    const title=track?.title||tr("未选择歌曲","No Song Selected"),now=performance.now();ctx.save();ctx.fillStyle=text;ctx.font=`${weight} ${titleSize*fontScale}px ${font}`;ctx.textBaseline="alphabetic";const titleWidth=ctx.measureText(title).width,marqueeKey=[track?.id,title,contentWidth,font,weight,fontScale.toFixed(2)].join("|");if(marqueeKey!==gpVideoPipMarqueeKey){gpVideoPipMarqueeKey=marqueeKey;gpVideoPipMarqueeStart=now+1100;}ctx.beginPath();ctx.rect(contentX,titleY-titleSize*1.25,contentWidth,titleSize*1.55);ctx.clip();if(titleWidth<=contentWidth)ctx.fillText(title,contentX,titleY);else if(now<gpVideoPipMarqueeStart)ctx.fillText(title,contentX,titleY);else{const gap=100,travel=titleWidth+gap,offset=((now-gpVideoPipMarqueeStart)*.075)%travel;ctx.fillText(title,contentX-offset,titleY);ctx.fillText(title,contentX-offset+travel,titleY);}ctx.restore();
    ctx.save();ctx.fillStyle=secondary;ctx.font=`${Math.min(600,Number(weight)||500)} ${artistSize*fontScale}px ${font}`;ctx.fillText(gpPipFitText(ctx,track?.artist||tr("导入音乐后开始播放","Import music to begin"),contentWidth),contentX,artistY);
    const duration=Number(audio.duration)||Number(track?.duration)||0,current=Math.min(duration,Number(audio.currentTime)||0),ratio=duration?Math.max(0,Math.min(1,current/duration)):0,barX=contentX,barY=407+14*compactness,barW=width-barX-70;
    gpPipRoundedRect(ctx,barX,barY,barW,8,4);ctx.fillStyle=dark?"rgba(255,255,255,.18)":"rgba(20,28,38,.15)";ctx.fill();if(ratio>0){gpPipRoundedRect(ctx,barX,barY,Math.max(8,barW*ratio),8,4);ctx.fillStyle=accent;ctx.fill();}ctx.fillStyle=secondary;ctx.font=`500 ${21*fontScale}px ${font}`;ctx.fillText(fmtTime(current),barX,barY+43);const end=fmtTime(duration),endWidth=ctx.measureText(end).width;ctx.fillText(end,barX+barW-endWidth,barY+43);ctx.fillStyle=text;ctx.font=`${weight} ${(25+5*compactness)*fontScale}px ${font}`;ctx.fillText(isPlaying?tr("正在播放","Now Playing"):tr("已暂停","Paused"),barX,526+10*compactness);if(compactness<.72){ctx.fillStyle=secondary;ctx.font=`500 ${20*fontScale}px ${font}`;ctx.fillText(tr("使用画中画控制播放","Use Picture-in-Picture controls"),barX,567);}ctx.restore();
    try{gpVideoPipTrack?.requestFrame?.();}catch(error){}
  }
  function runTraditionalPiPMotion(timestamp){
    if(document.pictureInPictureElement!==gpVideoPipVideo)return;if(!gpVideoPipVideo.paused&&timestamp-gpVideoPipLastMotionFrame>=16){gpVideoPipLastMotionFrame=timestamp;renderTraditionalPiPFrame(false);}gpVideoPipMotionFrame=requestAnimationFrame(runTraditionalPiPMotion);
  }
  function ensureTraditionalPiPVideo(){
    if(gpVideoPipVideo)return gpVideoPipVideo;
    gpVideoPipCanvas=document.createElement("canvas");gpVideoPipCanvas.hidden=true;gpVideoPipCanvas.setAttribute("aria-hidden","true");configureTraditionalPiPCanvas();
    const stream=gpVideoPipCanvas.captureStream(60);gpVideoPipTrack=stream.getVideoTracks()[0];gpVideoPipVideo=document.createElement("video");gpVideoPipVideo.hidden=true;gpVideoPipVideo.muted=true;gpVideoPipVideo.playsInline=true;gpVideoPipVideo.disablePictureInPicture=false;gpVideoPipVideo.srcObject=stream;gpVideoPipVideo.setAttribute("aria-hidden","true");document.body.append(gpVideoPipCanvas,gpVideoPipVideo);
    gpVideoPipVideo.addEventListener("play",()=>{if(gpVideoPipOpening||gpVideoPipFramePulse)return;if(!gpVideoPipTargetPlayback){gpVideoPipTargetPlayback=true;if(!isPlaying)playAudio();}});
    gpVideoPipVideo.addEventListener("pause",()=>{if(gpVideoPipFramePulse)return;if(document.pictureInPictureElement===gpVideoPipVideo&&gpVideoPipTargetPlayback){gpVideoPipTargetPlayback=false;if(isPlaying)pauseAudio();}});
    gpVideoPipVideo.addEventListener("enterpictureinpicture",event=>{gpVideoPipWindow=event.pictureInPictureWindow||null;gpVideoPipResizeHandler=()=>scheduleTraditionalPiPRefresh(false);gpVideoPipWindow?.addEventListener("resize",gpVideoPipResizeHandler);$("#pipLaunchBtn").classList.add("active");gpVideoPipOpening=false;syncTraditionalPiP(true);cancelAnimationFrame(gpVideoPipMotionFrame);gpVideoPipLastMotionFrame=0;gpVideoPipMotionFrame=requestAnimationFrame(runTraditionalPiPMotion);});
    gpVideoPipVideo.addEventListener("leavepictureinpicture",cleanupTraditionalPiP,{once:true});
    gpVideoPipThemeObserver=new MutationObserver(()=>scheduleTraditionalPiPRefresh(true));[document.documentElement,document.body,$("#ambientGlow"),$("#ambientBlur"),$("#blob1"),$("#blob2"),$("#blob3")].filter(Boolean).forEach(element=>gpVideoPipThemeObserver.observe(element,{attributes:true,attributeFilter:["style","class","data-theme"]}));
    return gpVideoPipVideo;
  }
  function syncTraditionalPiP(forceTheme=false){
    if(!gpVideoPipCanvas)return;const track=playlist[currentIndex]||null,source=track?.coverUrl||track?.thumbUrl||"",shouldRender=forceTheme||!isPlaying;gpPipLoadCover(source);if(shouldRender){renderTraditionalPiPFrame(forceTheme);gpVideoPipLastRender=performance.now();}
    if(document.pictureInPictureElement===gpVideoPipVideo){gpVideoPipTargetPlayback=!!isPlaying;if(isPlaying&&gpVideoPipVideo.paused)gpVideoPipVideo.play().catch(()=>{});else if(!isPlaying&&!gpVideoPipVideo.paused&&!gpVideoPipFramePulse)gpVideoPipVideo.pause();else if(!isPlaying&&gpVideoPipVideo.paused&&shouldRender)pulseTraditionalPiPFrame();}
  }
  function cleanupTraditionalPiP(){
    gpVideoPipOpening=false;gpVideoPipTargetPlayback=false;gpVideoPipFramePulse=false;gpVideoPipLastRender=0;clearTimeout(gpVideoPipPulseTimer);gpVideoPipPulseTimer=0;cancelAnimationFrame(gpVideoPipRefreshFrame);gpVideoPipRefreshFrame=0;cancelAnimationFrame(gpVideoPipMotionFrame);gpVideoPipMotionFrame=0;gpVideoPipLastMotionFrame=0;gpVideoPipThemeObserver?.disconnect();gpVideoPipThemeObserver=null;if(gpVideoPipWindow&&gpVideoPipResizeHandler)gpVideoPipWindow.removeEventListener("resize",gpVideoPipResizeHandler);gpVideoPipWindow=null;gpVideoPipResizeHandler=null;try{gpVideoPipTrack?.stop();}catch(error){}if(gpVideoPipVideo){gpVideoPipVideo.srcObject=null;gpVideoPipVideo.remove();}gpVideoPipCanvas?.remove();gpVideoPipCanvas=null;gpVideoPipContext=null;gpVideoPipVideo=null;gpVideoPipTrack=null;gpVideoPipCover=null;gpVideoPipCoverSource="";gpVideoPipPalette=null;gpVideoPipBackgroundCanvas=null;gpVideoPipBackgroundContext=null;gpVideoPipBackgroundKey="";gpVideoPipMarqueeKey="";gpVideoPipMarqueeStart=0;$("#pipLaunchBtn").classList.remove("active");
  }
  async function toggleTraditionalPiP(){
    if(document.pictureInPictureElement){await document.exitPictureInPicture().catch(()=>{});return;}
    if(!document.pictureInPictureEnabled||!("requestPictureInPicture" in HTMLVideoElement.prototype)||!("captureStream" in HTMLCanvasElement.prototype)){
      showPipSupportModal(tr("当前 Edge 或页面环境不支持传统视频画中画。","Traditional video Picture-in-Picture is not available in this Edge or page context."),`pictureInPictureEnabled=${!!document.pictureInPictureEnabled} · protocol=${location.protocol}`);return;
    }
    try{
      const video=ensureTraditionalPiPVideo(),track=playlist[currentIndex]||null;gpPipLoadCover(track?.coverUrl||track?.thumbUrl||"");renderTraditionalPiPFrame();gpVideoPipOpening=true;gpVideoPipTargetPlayback=!!isPlaying;await video.play();if(video.readyState<1)await new Promise(resolve=>{const done=()=>resolve();video.addEventListener("loadedmetadata",done,{once:true});setTimeout(done,500);});await video.requestPictureInPicture();gpVideoPipOpening=false;syncTraditionalPiP(true);
    }catch(error){cleanupTraditionalPiP();showPipSupportModal(tr("Edge 拒绝或无法创建视频画中画。请从 GP 的按钮再次尝试。","Edge denied or could not create video Picture-in-Picture. Please try again from the GP button."),`${error?.name||"Error"}: ${error?.message||"Unknown failure"}`);}
  }
  $("#pipLaunchBtn").addEventListener("click",toggleTraditionalPiP);bindMicroMotion($("#pipLaunchBtn"),"gp-pip-motion",500);
  window.addEventListener("resize",()=>{if(gpVideoPipCanvas)scheduleTraditionalPiPRefresh(false);},{passive:true});

  /* ================= audio events (bound to both decks) ================= */
  decks.forEach(d => {
    d.addEventListener("play",()=>{if(d===audio&&wantsPlayback){resetBehaviorMediaClock();setPlaybackVisualState(true);}});
    d.addEventListener("playing",()=>{if(d===audio&&wantsPlayback){resetBehaviorMediaClock();setPlaybackVisualState(true);}});
    d.addEventListener("pause",()=>{
      if(d!==audio)return;
      emitListeningCheckpoint("pause");
      setPlaybackVisualState(false);
      if(!pendingPlayToken)wantsPlayback=false;
    });
    d.addEventListener("error",()=>{
      if(d!==audio)return;
      pendingPlayToken=0;wantsPlayback=false;setPlaybackVisualState(false);
    });
    d.addEventListener("timeupdate", () => {
      if(d !== audio || !audio.duration) return;
      settleBehaviorProgress();
      seekProgress = audio.currentTime/audio.duration;
      drawWaveform();
      if(typeof syncTraditionalPiP==="function")syncTraditionalPiP();
      $("#curTime").textContent = fmtTime(audio.currentTime);
      if(audio.currentTime - lastTimeMark > 4) flushHistory();
      maybeTriggerAutoCrossfade();
    });
    d.addEventListener("loadedmetadata", () => { if(d === audio) $("#durTime").textContent = fmtTime(audio.duration); });
    d.addEventListener("ended", () => { if(d === audio) onEnded(); });
  });

  $("#vol").addEventListener("input", () => {
    ensureAudioCtx();
    const v = parseFloat($("#vol").value);
    masterGain.gain.value = v;
    $("#vol").style.setProperty("--vol-pct", (v*100)+"%");
    updateVolIcon(); savePrefs();
  });
  function currentVolume(){ return masterGain ? masterGain.gain.value : (parseFloat($("#vol").value)||0.7); }
  function updateVolIcon(){
    const v = currentVolume();
    $("#volIcon").innerHTML = v===0 ? '<path d="M11 5L6 9H2v6h4l5 4z"/><path d="M23 9l-6 6M17 9l6 6"/>'
      : v<0.5 ? '<path d="M11 5L6 9H2v6h4l5 4z"/>'
      : '<path d="M11 5L6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 010 7"/>';
  }
  let lastVol = 0.7;
  $("#volIcon").addEventListener("click", () => {
    ensureAudioCtx();
    const v = currentVolume();
    if(v>0){ lastVol=v; masterGain.gain.value=0; } else { masterGain.gain.value = lastVol||0.7; }
    $("#vol").value = masterGain.gain.value; $("#vol").style.setProperty("--vol-pct",(masterGain.gain.value*100)+"%"); updateVolIcon();
  });

  $("#playBtn").addEventListener("click", togglePlay);
  $("#nextBtn").addEventListener("click", nextTrack);
  $("#prevBtn").addEventListener("click", prevTrack);
  bindImmediateMotion($("#nextBtn"),"gp-skip-motion",300);
  bindImmediateMotion($("#prevBtn"),"gp-skip-motion",300);

  /* 5.5.2: browsers do not expose Fn as a modifier. Fn+F11 therefore arrives
     as ordinary F11 and cannot be distinguished from a raw function key.
     Keep browser F-keys browser-owned and respond only to true media events. */
  const functionKeyPlayback={MediaTrackPrevious:prevTrack,MediaPlayPause:togglePlay,MediaTrackNext:nextTrack};
  const playbackKeyActivation=new Map();
  function playbackKeyName(event){return functionKeyPlayback[event.code]?event.code:(functionKeyPlayback[event.key]?event.key:null);}
  function runPlaybackKey(event){
    const key=playbackKeyName(event),action=functionKeyPlayback[key];if(!action)return;
    const target=event.target;
    if(target?.matches?.("input,textarea,select,[contenteditable='true']"))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(event.repeat)return;
    const now=performance.now(),last=playbackKeyActivation.get(key)||-Infinity;
    if(now-last<120)return;
    playbackKeyActivation.set(key,now);action();
  }
  /* Edge exposes the same media press through Media Session. Listening to
     both keydown and Media Session makes press/release toggle twice. Use the
     keyboard route only as a fallback when Media Session is unavailable. */
  if(!("mediaSession" in navigator))window.addEventListener("keydown",runPlaybackKey,true);
  window.addEventListener("blur",()=>playbackKeyActivation.clear());
  document.addEventListener("visibilitychange",()=>{if(document.hidden)playbackKeyActivation.clear();});
  if("mediaSession" in navigator){
    try{
      navigator.mediaSession.setActionHandler("previoustrack",prevTrack);
      navigator.mediaSession.setActionHandler("play",()=>{if(!isPlaying)togglePlay();});
      navigator.mediaSession.setActionHandler("pause",()=>{if(isPlaying)togglePlay();});
      navigator.mediaSession.setActionHandler("nexttrack",nextTrack);
    }catch(error){}
  }
  document.addEventListener("keydown", (e) => {
    if(e.target.tagName === "INPUT") return;
    if(e.code === "Space"){ e.preventDefault(); togglePlay(); }
    if(e.code === "ArrowRight"){ nextTrack(); }
    if(e.code === "ArrowLeft"){ prevTrack(); }
  });

  /* ================= search / import / drag&drop ================= */
  let searchBehaviorTimer=0;
  $("#search").addEventListener("input", () => {
    const query=$("#search").value;render(query);clearTimeout(searchBehaviorTimer);
    if(query.trim())searchBehaviorTimer=setTimeout(()=>{
      const normalized=query.trim().toLocaleLowerCase();
      const resultCount=playlist.filter(t=>[t.title,t.artist,t.album||""].join(" ").toLocaleLowerCase().includes(normalized)).length;
      recordBehaviorEvent("search",null,{query:query.trim(),resultCount});
    },650);
  });
  $("#addFilesBtn").addEventListener("click", () => $("#fileInput").click());
  $("#addFolderBtn").addEventListener("click", () => $("#folderInput").click());
  $("#fileInput").addEventListener("change", (e) => { addFiles(e.target.files).catch(error=>finishImportProgress(null,error)); e.target.value=""; });
  $("#folderInput").addEventListener("change", (e) => { addFiles(e.target.files).catch(error=>finishImportProgress(null,error)); e.target.value=""; });

  let dragCounter = 0;
  window.addEventListener("dragenter", (e) => { if(queueDragFrom !== null) return; e.preventDefault(); dragCounter++; $("#drop-overlay").classList.add("show"); });
  window.addEventListener("dragover", (e) => { if(queueDragFrom !== null) return; e.preventDefault(); });
  window.addEventListener("dragleave", (e) => { if(queueDragFrom !== null) return; e.preventDefault(); dragCounter--; if(dragCounter<=0){ dragCounter=0; $("#drop-overlay").classList.remove("show"); } });
  window.addEventListener("drop", (e) => {
    if(queueDragFrom !== null) return;
    e.preventDefault(); dragCounter=0; $("#drop-overlay").classList.remove("show");
    if(e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files).catch(error=>finishImportProgress(null,error));
  });

  /* ================= settings ================= */
  let rescanModalMode="closed";
  function openRescanConfirmation(){
    rescanModalMode="confirm";
    $("#rescanModalTitle").textContent=tr("重新扫描全部歌曲？","Rescan all songs?");
    $("#rescanModalMessage").textContent=tr(`将重新读取当前导入的 ${playlist.length} 首歌曲，并用文件里的最新 Genre、Title、Artist、Album、日期、时长和封面更新缓存。Spectrum ID、MFCC、Energy、BPM 与收听历史不会改变。`,`The ${playlist.length} currently imported songs will be reread for current Genre, Title, Artist, Album, date, duration and artwork. Spectrum ID, MFCC, Energy, BPM and listening history will not change.`);
    $("#rescanProgress").classList.remove("show");$("#rescanProgressFill").style.width="0%";
    $("#rescanCancelBtn").style.display="";$("#rescanCancelBtn").disabled=false;$("#rescanCancelBtn").textContent=tr("取消","Cancel");
    $("#rescanConfirmBtn").disabled=false;$("#rescanConfirmBtn").textContent=tr("开始扫描","Start Scan");
    $("#rescanModal").classList.add("show");requestAnimationFrame(()=>$("#rescanConfirmBtn").focus());
  }
  function closeRescanModal(){if(metadataRescanRunning||importRunning)return;$("#rescanModal").classList.remove("show");rescanModalMode="closed";}
  async function runMetadataRescanFromModal(){
    if(rescanModalMode==="importDone"||rescanModalMode==="importError"){closeRescanModal();return;}
    if(rescanModalMode==="done"||rescanModalMode==="error"){closeRescanModal();return;}
    if(rescanModalMode!=="confirm"||metadataRescanRunning)return;
    rescanModalMode="running";$("#rescanLibraryBtn").disabled=true;$("#rescanCancelBtn").style.display="none";$("#rescanConfirmBtn").disabled=true;
    $("#rescanModalTitle").textContent=tr("正在重新扫描","Rescanning Library");$("#rescanConfirmBtn").textContent=tr("扫描中…","Scanning…");
    $("#rescanProgress").classList.add("show");$("#rescanProgressFill").style.width="0%";
    try{
      const stats=await rescanImportedLibrary((completed,total)=>{
        $("#rescanProgressFill").style.width=`${total?completed/total*100:0}%`;
        $("#rescanModalMessage").textContent=tr(`正在读取 ${completed} / ${total} 首歌曲的现存数据…`,`Reading current file data: ${completed} / ${total} songs…`);
      });
      rescanModalMode="done";$("#rescanProgressFill").style.width="100%";
      $("#rescanModalTitle").textContent=tr("重新扫描完成","Rescan Complete");
      $("#rescanModalMessage").textContent=tr(`已扫描 ${stats.scanned} 首，更新 ${stats.changed} 首，读取到真实 Genre ${stats.genreFound} 首${stats.failed?`，失败 ${stats.failed} 首`:""}。所有 Spectrum 分析与收听历史均已保留。`,`Scanned ${stats.scanned} songs, updated ${stats.changed}, and found file Genre on ${stats.genreFound}${stats.failed?`; ${stats.failed} failed`:""}. All Spectrum analysis and listening history were preserved.`);
      $("#rescanConfirmBtn").disabled=false;$("#rescanConfirmBtn").textContent=tr("完成","Done");
      showToast(tr("音乐库现存数据已刷新","Current library metadata refreshed"));
    }catch(error){
      rescanModalMode="error";$("#rescanModalTitle").textContent=tr("重新扫描未完成","Rescan Incomplete");
      $("#rescanModalMessage").textContent=tr("扫描过程中出现错误；已经成功写入的歌曲不会回退，声学分析与历史未受影响。","An error interrupted the scan. Completed metadata updates remain saved; acoustic analysis and history were not affected.");
      $("#rescanConfirmBtn").disabled=false;$("#rescanConfirmBtn").textContent=tr("关闭","Close");
    }finally{$("#rescanLibraryBtn").disabled=false;}
  }
  $("#rescanLibraryBtn").addEventListener("click",()=>{if(metadataRescanRunning)return;if(!playlist.length){showToast(tr("请先导入歌曲","Import songs first"));return;}openRescanConfirmation();});
  $("#rescanCancelBtn").addEventListener("click",closeRescanModal);$("#rescanConfirmBtn").addEventListener("click",runMetadataRescanFromModal);
  $("#rescanModal").addEventListener("click",event=>{if(event.target===$("#rescanModal"))closeRescanModal();});
  document.addEventListener("keydown",event=>{if(event.key==="Escape"&&rescanModalMode!=="closed")closeRescanModal();});

  $("#languageSeg").addEventListener("click",e=>{const button=e.target.closest("button");if(!button)return;uiLanguage=button.dataset.lang;applyLanguage();syncSortUI();$("#modeLabel").textContent=modeLabels[playMode][uiLanguage==="en"?1:0];savePrefs();requestAnimationFrame(()=>{GLIDER_SELECTORS.filter(selector=>selector!=="#languageSeg").forEach(selector=>updateGlider($(selector),false));updateGlider($("#languageSeg"),true);updateNavGlider(false);});});
  let themeMode = "auto";
  let autoThemeTimer=0;
  function scheduledAutoTheme(date=new Date()){const hour=date.getHours();return hour>=18||hour<5?"dark":"light";}
  function scheduleAutoThemeBoundary(){
    clearTimeout(autoThemeTimer);if(themeMode!=="auto")return;
    const now=new Date(),next=new Date(now);next.setMinutes(0,0,0);
    if(now.getHours()<5)next.setHours(5);else if(now.getHours()<18)next.setHours(18);else{next.setDate(next.getDate()+1);next.setHours(5);}
    autoThemeTimer=setTimeout(()=>{if(themeMode==="auto")applyTheme();},Math.max(1000,next-now+50));
  }
  function applyTheme(){
    const accentRequestToken=++adaptiveAccentRequestToken;
    const actual = themeMode==="auto" ? scheduledAutoTheme() : themeMode;
    document.body.setAttribute("data-theme", actual);
    $$("#themeSeg button").forEach(b => b.classList.toggle("active", b.dataset.v===themeMode));
    if(adaptiveColorOn){refreshAdaptiveAccentForTheme();applyAdaptiveAccent(accentRequestToken);}
    else setAccent(accentKey,{refreshAmbient:false,persist:false});
    updateFavoriteAnswerContrast();
    updateAdaptiveTextColors();updateContextualControlColors();scheduleAutoThemeBoundary();
    requestAnimationFrame(()=>{refreshScrollEdgeFrames();GPUIRegistry.refresh(document,false);});
  }
  $("#themeSeg").addEventListener("click", (e) => { const b=e.target.closest("button"); if(!b) return; themeMode=b.dataset.v; applyTheme(); updateGlider($("#themeSeg"),true); savePrefs(); });

  $("#coverSeg").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if(!b) return;
    coverDisplayMode = b.dataset.v;
    $$("#coverSeg button").forEach(x=>x.classList.toggle("active", x===b));
    updateArtDisplay(); savePrefs();
  });

  $("#bgSeg").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if(!b) return;
    bgMode = b.dataset.v;
    $$("#bgSeg button").forEach(x=>x.classList.toggle("active", x===b));
    updateAmbient(); savePrefs();
  });

  function setAdaptiveColorEnabled(value){
    adaptiveColorOn = !!value;
    $("#adaptiveColorToggle").classList.toggle("on", adaptiveColorOn);
    syncAccentAvailability();
    if(adaptiveColorOn) applyAdaptiveAccent(); else setAccent(accentKey);
    savePrefs();
  }
  function setCrossfadeEnabled(value){
    crossfadeEnabled = !!value;
    $("#crossfadeToggle").classList.toggle("on", crossfadeEnabled);
    savePrefs();
  }
  function renderSpatialInfo(){
    const english=uiLanguage==="en";$("#spatialInfoList").innerHTML=Object.values(SPATIAL_COPY).map(copy=>`<li><strong>${escapeHTML(copy[english?2:0])}</strong> · ${escapeHTML(copy[english?3:1])}</li>`).join("");
  }
  function syncSpatialUI(animate=false,revealAtSelection=false){
    $("#spatialToggle").classList.toggle("on",spatialEnabled);
    $$("#spatialModeSeg button").forEach(button=>{const selected=spatialEnabled&&button.dataset.spatial===spatialMode;button.classList.toggle("active",selected);button.setAttribute("aria-pressed",String(selected));if(!spatialEnabled)button.classList.remove("gp-press-held","gp-press-release","glow-pulse");});
    const group=$("#spatialModeSeg");renderSpatialInfo();
    const glider=group.querySelector(":scope>.segment-glider");
    if(!spatialEnabled){glider?._gpMotion?.cancel();if(glider){glider._gpMotion=null;glider.getAnimations().forEach(animation=>animation.cancel());}group.classList.remove("spatial-on");return;}
    if(revealAtSelection){group.classList.add("spatial-on");updateGlider(group,false);const revealed=group.querySelector(":scope>.segment-glider");revealed?.animate([{opacity:0},{opacity:1}],{duration:155,easing:"ease-out"});}
    else{group.classList.add("spatial-on");requestAnimationFrame(()=>updateGlider(group,animate));}
  }
  function selectSpatialMode(mode,persist=true){
    if(!SPATIAL_MODES[mode]||mode==="none")mode="desktop";const wasEnabled=spatialEnabled;spatialLastMode=mode;spatialMode=mode;spatialEnabled=true;syncSpatialUI(wasEnabled,!wasEnabled);if(spatialEngine)applySpatialParameters();if(persist)savePrefs();
  }
  function setSpatialEnabled(value){const next=!!value;if(!next&&spatialEnabled)spatialLastMode=spatialMode;spatialEnabled=next;if(spatialEnabled)spatialMode=SPATIAL_MODES[spatialLastMode]&&spatialLastMode!=="none"?spatialLastMode:"desktop";syncSpatialUI(false,spatialEnabled);if(spatialEngine)applySpatialParameters();savePrefs();}
  $("#spatialModeSeg").addEventListener("click",event=>{const button=event.target.closest("button[data-spatial]");if(button)selectSpatialMode(button.dataset.spatial);});
  let spatialInfoHoverTimer=0,spatialInfoHideTimer=0;
  function playSpatialInfoMotion(){const button=$("#spatialInfoBtn");button.classList.remove("info-motion");void button.offsetWidth;button.classList.add("info-motion");clearTimeout(button._motionTimer);button._motionTimer=setTimeout(()=>button.classList.remove("info-motion"),340);}
  function positionSpatialInfoPopover(){const pop=$("#spatialInfoPop"),button=$("#spatialInfoBtn");if(!pop?.classList.contains("show")||!button)return;const anchor=button.getBoundingClientRect(),width=Math.min(310,Math.max(220,innerWidth-24));pop.style.width=`${width}px`;const height=Math.min(pop.scrollHeight,innerHeight-24),left=Math.max(12,Math.min(innerWidth-width-12,anchor.right-width));let top=anchor.bottom+8;if(top+height>innerHeight-12)top=Math.max(12,anchor.top-height-8);pop.style.left=`${Math.round(left)}px`;pop.style.top=`${Math.round(top)}px`;}
  function showSpatialInfo(){clearTimeout(spatialInfoHoverTimer);clearTimeout(spatialInfoHideTimer);renderSpatialInfo();const pop=$("#spatialInfoPop");if(!pop.classList.contains("gp-spatial-info-portal")){document.body.appendChild(pop);pop.classList.add("gp-spatial-info-portal");}setMotionPopover(pop,true);pop.setAttribute("aria-hidden","false");positionSpatialInfoPopover();}
  function hideSpatialInfo(){clearTimeout(spatialInfoHoverTimer);clearTimeout(spatialInfoHideTimer);const pop=$("#spatialInfoPop");setMotionPopover(pop,false);pop.setAttribute("aria-hidden","true");}
  function scheduleSpatialInfoHide(){clearTimeout(spatialInfoHideTimer);spatialInfoHideTimer=setTimeout(hideSpatialInfo,140);}
  $("#spatialInfoBtn").addEventListener("pointerenter",()=>{playSpatialInfoMotion();clearTimeout(spatialInfoHoverTimer);spatialInfoHoverTimer=setTimeout(showSpatialInfo,100);});
  $("#spatialInfoBtn").addEventListener("pointerleave",()=>{clearTimeout(spatialInfoHoverTimer);scheduleSpatialInfoHide();});
  $("#spatialInfoBtn").addEventListener("click",event=>{event.stopPropagation();playSpatialInfoMotion();showSpatialInfo();});
  $("#spatialInfoPop").addEventListener("pointerenter",()=>clearTimeout(spatialInfoHideTimer));
  $("#spatialInfoPop").addEventListener("pointerleave",scheduleSpatialInfoHide);
  document.addEventListener("click",event=>{if(!event.target.closest(".spatial-section")&&!event.target.closest("#spatialInfoPop"))hideSpatialInfo();});
  window.addEventListener("resize",positionSpatialInfoPopover,{passive:true});
  $("#soundBody")?.addEventListener("scroll",positionSpatialInfoPopover,{passive:true});
  function bindDragToggle(button,getValue,setValue){
    if(!button)return;let startX=0,dragging=false,suppressClickUntil=0;
    button.addEventListener("pointerdown",event=>{
      if(event.button!==0)return;startX=event.clientX;dragging=false;button.setPointerCapture?.(event.pointerId);
    });
    button.addEventListener("pointermove",event=>{
      if(!button.hasPointerCapture?.(event.pointerId))return;
      if(Math.abs(event.clientX-startX)>3)dragging=true;
      if(dragging){const rect=button.getBoundingClientRect();button.classList.toggle("on",event.clientX>=rect.left+rect.width/2);}
    });
    button.addEventListener("pointerup",event=>{
      if(!button.hasPointerCapture?.(event.pointerId))return;
      button.releasePointerCapture?.(event.pointerId);
      if(dragging){const rect=button.getBoundingClientRect();setValue(event.clientX>=rect.left+rect.width/2);suppressClickUntil=performance.now()+120;}
      else button.classList.toggle("on",!!getValue());
      dragging=false;
    });
    button.addEventListener("pointercancel",()=>{dragging=false;button.classList.toggle("on",!!getValue());});
    button.addEventListener("click",event=>{if(performance.now()<suppressClickUntil){event.preventDefault();return;}setValue(!getValue());});
  }
  bindDragToggle($("#adaptiveColorToggle"),()=>adaptiveColorOn,setAdaptiveColorEnabled);
  bindDragToggle($("#crossfadeToggle"),()=>crossfadeEnabled,setCrossfadeEnabled);
  bindDragToggle($("#spatialToggle"),()=>spatialEnabled,setSpatialEnabled);
  function formatCrossfadeValue(value){return `${Number(value).toFixed(1)}s`;}
  $("#crossfadeSlider").addEventListener("input", () => {
    crossfadeSeconds = parseFloat($("#crossfadeSlider").value);
    $("#crossfadeValue").textContent = formatCrossfadeValue(crossfadeSeconds);
    savePrefs();
  });

  const swatchWrap = $("#accentSwatches");
  function syncAccentAvailability(){
    const group=$("#accentColorGroup");if(!group)return;
    group.classList.toggle("accent-disabled",adaptiveColorOn);group.setAttribute("aria-disabled",String(adaptiveColorOn));
    $$("#accentSwatches .swatch").forEach(button=>{button.disabled=adaptiveColorOn;button.setAttribute("aria-disabled",String(adaptiveColorOn));});
  }
  Object.keys(accentPalettes).forEach(key => {
    const b = document.createElement("button");
    b.className = "swatch ripple-target"; b.dataset.k = key;
    b.style.background = key === "mono" ? "linear-gradient(135deg, #000000, #ffffff)" : `linear-gradient(135deg, ${accentPalettes[key][0]}, ${accentPalettes[key][1]})`;
    b.addEventListener("click", () => {if(!adaptiveColorOn)setAccent(key);});
    swatchWrap.appendChild(b);
  });

  function syncFontPicker(){
    const select = $("#fontSelect");
    const selected = select.options[select.selectedIndex];
    $("#fontPickerLabel").textContent = selected ? selected.textContent : "选择字体";
    $$("#fontPickerPop .font-picker-option").forEach(button => {
      button.classList.toggle("active", button.dataset.fontValue === select.value);
    });
  }
  function closeFontPicker(){
    setMotionPopover($("#fontPickerPop"),false);
    $("#fontPickerBtn").classList.remove("open");
    $("#fontPickerBtn").setAttribute("aria-expanded", "false");
  }
  function positionFontPickerPortal(){
    const button=$("#fontPickerBtn"),pop=$("#fontPickerPop");
    if(!button||!pop||!pop.classList.contains("gp-font-portal"))return;
    const rect=button.getBoundingClientRect(),margin=10,gap=8;
    pop.style.setProperty("--font-pop-width",`${rect.width}px`);
    const popHeight=Math.min(pop.scrollHeight||320,Math.min(320,window.innerHeight*.55));
    let top=rect.top-popHeight-gap;
    if(top<margin)top=Math.min(window.innerHeight-popHeight-margin,rect.bottom+gap);
    const left=Math.max(margin,Math.min(window.innerWidth-rect.width-margin,rect.left));
    pop.style.left=`${left}px`;pop.style.top=`${Math.max(margin,top)}px`;
  }
  function buildFontPicker(){
    const select = $("#fontSelect");
    const pop = $("#fontPickerPop");
    pop.innerHTML = "";
    Array.from(select.children).forEach(group => {
      if(group.tagName !== "OPTGROUP") return;
      const heading = document.createElement("div");
      heading.className = "font-picker-group";
      heading.textContent = group.label;
      pop.appendChild(heading);
      Array.from(group.children).forEach(option => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "font-picker-option ripple-target";
        button.dataset.fontValue = option.value;
        button.textContent = option.textContent;
        button.style.fontFamily = option.value;
        button.addEventListener("click", e => {
          e.stopPropagation();
          select.value = option.value;
          select.dispatchEvent(new Event("change", {bubbles:true}));
          closeFontPicker();
        });
        pop.appendChild(button);
      });
    });
    $("#fontPickerBtn").addEventListener("click", e => {
      e.stopPropagation();
      const show = !pop.classList.contains("show");
      if(show&&!pop.classList.contains("gp-font-portal")){
        document.body.appendChild(pop);pop.classList.add("gp-font-portal");
      }
      setMotionPopover(pop,show);
      if(show)requestAnimationFrame(positionFontPickerPortal);
      $("#fontPickerBtn").classList.toggle("open", show);
      $("#fontPickerBtn").setAttribute("aria-expanded", String(show));
    });
    document.addEventListener("click", e => { if(!e.target.closest("#fontPicker")&&!e.target.closest("#fontPickerPop")) closeFontPicker(); });
    window.addEventListener("resize",()=>{if(pop.classList.contains("show"))requestAnimationFrame(positionFontPickerPortal);},{passive:true});
    syncFontPicker();
  }
  let typographyGliderFrame=0;
  function realignTypographyGliders(){
    cancelAnimationFrame(typographyGliderFrame);
    typographyGliderFrame=requestAnimationFrame(()=>requestAnimationFrame(()=>{initializeSelectionGliders();fitActiveView();}));
  }
  $("#fontSelect").addEventListener("change", () => {
    document.documentElement.style.setProperty("--font-family", $("#fontSelect").value);
    syncFontPicker();
    savePrefs();
    scheduleViewportFit();
    realignTypographyGliders();
  });
  $("#fontSizeSlider").addEventListener("input", () => { document.documentElement.style.setProperty("--font-scale", $("#fontSizeSlider").value); savePrefs(); scheduleViewportFit(); realignTypographyGliders(); });
  function applyFontWeight(weight){
    weight=Math.max(300,Math.min(800,Number(weight)||450));
    document.documentElement.style.setProperty("--font-weight",weight);
    /* Use the font's real variable/declared weight. Artificial strokes create
       double-sampled edges at fractional Edge zoom levels. */
    document.documentElement.style.setProperty("--font-stroke","0px");
    $("#fontWeightValue").textContent=weight;
  }
  $("#fontWeightSlider").addEventListener("input", () => {
    applyFontWeight($("#fontWeightSlider").value);
    savePrefs();
    realignTypographyGliders();
  });

  function savePrefs(){
    try{
      localStorage.setItem("glassPlayerPrefs", JSON.stringify({
        themeMode, accentKey, coverDisplayMode, bgMode, uiLanguage,
        font: $("#fontSelect").value, fontScale: $("#fontSizeSlider").value, fontWeight: $("#fontWeightSlider").value,
        volume: currentVolume(), playMode,
        crossfadeEnabled, crossfadeSeconds, adaptiveColorOn, spatialEnabled, spatialMode, spatialLastMode,
        eqPresetKey, eqGains, customEQGains
      }));
    }catch(e){}
    if(typeof scheduleTraditionalPiPRefresh==="function")scheduleTraditionalPiPRefresh(true);
  }
  function loadPrefs(){
    let p; try{ p = JSON.parse(localStorage.getItem("glassPlayerPrefs")); }catch(e){}
    if(!p) p = {};
    uiLanguage = p.uiLanguage === "en" ? "en" : "zh";
    themeMode = p.themeMode || "auto";
    coverDisplayMode = p.coverDisplayMode || "rotate";
    bgMode = p.bgMode || "glow";
    $$("#coverSeg button").forEach(b => b.classList.toggle("active", b.dataset.v===coverDisplayMode));
    $$("#bgSeg button").forEach(b => b.classList.toggle("active", b.dataset.v===bgMode));
    const fontOptions=Array.from($("#fontSelect").options);
    if(p.font&&fontOptions.some(option=>option.value===p.font))$("#fontSelect").value=p.font;
    else $("#fontSelect").selectedIndex=0;
    document.documentElement.style.setProperty("--font-family", $("#fontSelect").value);
    $("#fontSizeSlider").value = p.fontScale || 1;
    document.documentElement.style.setProperty("--font-scale", $("#fontSizeSlider").value);
    $("#fontWeightSlider").value=p.fontWeight||450;
    applyFontWeight($("#fontWeightSlider").value);
    const savedVolume = p.volume !== undefined ? p.volume : 0.7;
    $("#vol").value = savedVolume; $("#vol").style.setProperty("--vol-pct",(savedVolume*100)+"%");
    if(masterGain) masterGain.gain.value = savedVolume; // if audio ctx already exists, apply immediately
    crossfadeEnabled = !!p.crossfadeEnabled;
    $("#crossfadeToggle").classList.toggle("on", crossfadeEnabled);
    crossfadeSeconds = p.crossfadeSeconds || 3;
    $("#crossfadeSlider").value = crossfadeSeconds;
    $("#crossfadeValue").textContent = formatCrossfadeValue(crossfadeSeconds);
    spatialMode=SPATIAL_MODES[p.spatialMode]&&p.spatialMode!=="none"?p.spatialMode:"desktop";
    spatialLastMode=SPATIAL_MODES[p.spatialLastMode]&&p.spatialLastMode!=="none"?p.spatialLastMode:spatialMode;
    spatialEnabled=!!p.spatialEnabled;
    syncSpatialUI(false);
    adaptiveColorOn = !!p.adaptiveColorOn;
    $("#adaptiveColorToggle").classList.toggle("on", adaptiveColorOn);
    syncAccentAvailability();
    const validSavedGains=values=>Array.isArray(values)&&values.length===7&&values.every(value=>Number.isFinite(Number(value)));
    customEQGains=validSavedGains(p.customEQGains)?p.customEQGains.map(Number):p.eqPresetKey==="custom"&&validSavedGains(p.eqGains)?p.eqGains.map(Number):eqPresets.flat.slice();
    eqPresetKey=p.eqPresetKey==="custom"||eqPresets[p.eqPresetKey]?p.eqPresetKey:"flat";
    eqGains=(eqPresetKey==="custom"?customEQGains:eqPresets[eqPresetKey]).slice();
    buildEQUI();
    setEQPresetLabel(eqPresetKey);
    setMode(p.playMode || "sequential");
    setAccent(p.accentKey || "navy");
    applyTheme(); updateVolIcon();
  }

  /* ================= stable Edge window fitting ================= */
  const APP_MIN_WIDTH = 1040;
  const APP_MIN_HEIGHT = 800;
  const initialFrameRatio=(window.outerWidth&&window.innerWidth)?window.outerWidth/window.innerWidth:1;
  let viewportFitFrame = 0;

  function fitActiveView(view=null){
    const mainArea = $(".main-area");
    const activeView = view || $(".view.active:not(.gp-view-overlay)") || $(".view.active");
    if(!mainArea || !activeView) return;
    const target = activeView.querySelector(".view-fill") || activeView.querySelector(".player-layout");
    if(!target) return;
    const style = getComputedStyle(mainArea);
    const verticalPadding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    const available = mainArea.clientHeight - verticalPadding;
    const nextHeight=Math.floor(Math.max(520,available));
    const currentHeight=parseFloat(target.style.height)||0;
    if(Math.abs(currentHeight-nextHeight)>=1)target.style.height=nextHeight+"px";
  }

  function applyViewportFit(){
    viewportFitFrame = 0;
    const viewport = window.visualViewport;
    const width = Math.max(320, Math.round(viewport ? viewport.width : window.innerWidth));
    const height = Math.max(320, Math.round(viewport ? viewport.height : window.innerHeight));
    const currentFrameRatio=(window.outerWidth&&window.innerWidth)?window.outerWidth/window.innerWidth:initialFrameRatio;
    const pageZoom=Math.max(.75,Math.min(2,currentFrameRatio/initialFrameRatio));
    const rawScale = Math.min(1, (width*pageZoom) / APP_MIN_WIDTH, (height*pageZoom) / APP_MIN_HEIGHT);
    /* Snap fit zoom to a device-pixel-aware raster step. Tiny continuously
       changing fractions force Chromium to resample glyphs onto half pixels. */
    const rasterStep=1/(64*Math.max(1,Math.round(window.devicePixelRatio||1)));
    const scale=rawScale>=.999?1:Math.max(.5,Math.floor(rawScale/rasterStep)*rasterStep);
    const shell = $("#appShell");
    shell.style.width = (width / scale) + "px";
    shell.style.height = (height / scale) + "px";
    /* Chromium layout zoom keeps glyphs in the text rasterization pipeline.
       Scaling the complete shell as one texture made fractional-size text rough. */
    shell.style.transform = "none";
    shell.style.zoom = scale;
    document.documentElement.style.setProperty("--ui-scale", scale.toFixed(4));
    document.body.classList.toggle("compact-window", scale < .999);
    fitActiveView();
    requestAnimationFrame(()=>{
      updateNavGlider(false);updateAllGliders(false);updateReleaseGlider(false);
      refreshScrollEdgeFrames();GPUIRegistry.refresh(document,false);
      refreshNowTitleMarqueeForScale();
    });
  }

  function scheduleViewportFit(){
    if(viewportFitFrame) cancelAnimationFrame(viewportFitFrame);
    viewportFitFrame = requestAnimationFrame(applyViewportFit);
  }

  window.addEventListener("resize", scheduleViewportFit, {passive:true});
  window.addEventListener("resize",()=>requestAnimationFrame(initializeSelectionGliders),{passive:true});
  window.addEventListener("load",()=>requestAnimationFrame(initializeSelectionGliders),{once:true});
  document.addEventListener("fullscreenchange", scheduleViewportFit);
  if(window.visualViewport) window.visualViewport.addEventListener("resize", scheduleViewportFit, {passive:true});
  /* Window and visualViewport events are sufficient here. Observing main-area itself
     created a resize feedback loop that made the two facing glass borders shimmer. */

  /* Bind the existing, tested 3.5.3 player to /src/core/audio without changing
     any UI handler or playback call site in this Beta. */
  GPAudioCore.bindRuntime({
    play:playAudio,
    pause:pauseAudio,
    toggle:togglePlay,
    loadTrack,
    next:nextTrack,
    previous:prevTrack,
    getState:()=>({currentIndex,isPlaying,wantsPlayback,playMode,queueLength:playQueue.length})
  });

  /* ================= init ================= */
  renderChangelog();
  new ResizeObserver(()=>requestAnimationFrame(()=>updateReleaseGlider(false))).observe($("#releaseIndex"));
  loadPrefs();
  buildFontPicker();
  render();
  updateAmbient();
  updateArtDisplay();
  drawWaveform();
  applyLanguage();
  GP.ui.mount(document);GP.ui.observe(document.body);
  applyViewportFit();
  initializeSelectionGliders();
  requestAnimationFrame(initializeSelectionGliders);
  if(document.fonts?.ready)document.fonts.ready.then(()=>requestAnimationFrame(initializeSelectionGliders));
  setTimeout(scheduleViewportFit, 60); // re-measure once fonts/layout settle
  setTimeout(scheduleViewportFit, 300); // and once more after async layout settles fully
  setTimeout(initializeSelectionGliders, 80);
  setTimeout(initializeSelectionGliders, 340);
})();
