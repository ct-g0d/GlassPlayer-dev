  /* ================= GP Neural Engine 2.2 — Listening DNA =================
     Preference and recommendation are deliberately separate. Until the model
     passes its evidence/confidence gate, shuffle and Daily Mix remain uniform. */
  const NEURAL_MODEL_VERSION=4;
  const NEURAL_HALF_LIFE_MS=45*86400000;
  const NEURAL_MIN_EVENTS=20;
  const NEURAL_MIN_DAYS=5;
  const NEURAL_MIN_CONFIDENCE=.70;
  const GP_DAILY_MIX_COHERENCE_EXPONENT=3.4;
  const GP_DAILY_MIX_SHORTLIST_RATIO=.45;
  const neuralSessionId=`session-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
  let neuralModel=null,neuralBuildTimer=0,lastNeuralBuildAt=0,neuralRefreshPromise=null,pendingSelectionSource="automatic";
  let behaviorRuntime={trackId:null,startedAt:0,lastWallAt:0,lastMediaAt:0,listened:0,checkpoint:0,source:"automatic"};
  const sessionPreference={signals:[],recentTrackIds:[],exploration:{}};
  const FLOW_ARC_SPAN=30;
  const flowSession={anchor:null,repulsions:[],pocketStreak:0,skipStreak:0,arc:null,sessionPlayCounts:new Map(),temperature:.56,lastAnchorId:null};
  const FLOW_MOOD_AROUSAL={calm:.16,smooth:.30,balanced:.50,dynamic:.62,punchy:.74,driving:.84,intense:.94};
  const FLOW_GENRE_AROUSAL={ambient:.18,classical:.24,ballad:.28,soundtrack:.38,folk:.38,jazz:.40,cpop:.42,blues:.44,soul:.44,reggae:.48,"r&b":.50,"indie pop":.50,country:.52,pop:.56,latin:.62,"hip hop":.68,funk:.72,rock:.72,"dance pop":.82,house:.84,electronic:.84,trance:.86,techno:.88,"drum and bass":.90,punk:.88,metal:.92};
  let flowLibraryCache={signature:"",ctx:null};

  function finiteNumber(value,fallback=null){const n=Number(value);return Number.isFinite(n)?n:fallback;}
  const clamp=(...args)=>GP.utils.clamp(...args);
  function listeningPeriodForHour(value){
    const hour=((Number(value)||0)%24+24)%24;
    if(hour>=22||hour<5)return "late";
    if(hour<10)return "morning";
    if(hour<15)return "noon";
    if(hour<18)return "afternoon";
    return "evening";
  }
  function neuralTrackId(track){return track?.spectrumId||track?.audioEssenceKey||track?.contentKey||track?.id||trackKey(track);}
  function neuralArtistKey(track){return String(track?.artist||"").trim().toLocaleLowerCase()||`track:${neuralTrackId(track)}`;}
  function cleanMfcc(track){
    const raw=Array.isArray(track?.mfcc?.mean)?track.mfcc.mean:Array.isArray(track?.mfcc)?track.mfcc:[];
    return raw.slice(0,13).map(value=>finiteNumber(value,0));
  }
  function detectTrackLanguage(track){
    const text=`${track?.artist||""} ${track?.title||""}`;
    if(/[\u3040-\u30ff\uac00-\ud7af]/.test(text))return "jpkr";
    if(/[\u4e00-\u9fff]/.test(text))return "cjk";
    if(/[a-zA-Z]/.test(text))return "latin";
    return "other";
  }
  function extractTrackYear(track){
    const raw=String(track?.year??track?.date??"").trim();
    const match=raw.match(/\b(19\d{2}|20\d{2})\b/)||raw.match(/^(19\d{2}|20\d{2})/);
    if(!match)return null;
    const year=Number(match[1]);
    return year>=1920&&year<=2035?year:null;
  }
  function genreArousalPrior(genre){
    const resolved=GP.genreRelations?.resolve(genre)?.id;
    if(resolved&&Number.isFinite(FLOW_GENRE_AROUSAL[resolved]))return FLOW_GENRE_AROUSAL[resolved];
    return null;
  }
  function trackVibeProfile(track){
    if(!track)return null;
    const mfccObj=track.mfcc&&typeof track.mfcc==="object"&&!Array.isArray(track.mfcc)?track.mfcc:null;
    const rawEnergy=finiteNumber(track.energy);
    const energy=Number.isFinite(rawEnergy)?clamp(rawEnergy>1?rawEnergy/100:rawEnergy,0,1):null;
    const fluxRaw=finiteNumber(mfccObj?.spectralFlux);
    const flux=Number.isFinite(fluxRaw)?clamp(fluxRaw/.75,0,1):null;
    const loudRaw=finiteNumber(track.loudnessDb??track.energyDb);
    const loudness=Number.isFinite(loudRaw)?clamp((loudRaw+42)/34,0,1):null;
    const dynRaw=finiteNumber(mfccObj?.dynamicRangeDb);
    const compression=Number.isFinite(dynRaw)?clamp(1-dynRaw/8,0,1):null;
    const moodArousal=FLOW_MOOD_AROUSAL[String(track.mood||"").toLowerCase()]??null;
    let arousalSum=0,arousalW=0;
    if(energy!==null){arousalSum+=energy*.46;arousalW+=.46;}
    if(flux!==null){arousalSum+=flux*.24;arousalW+=.24;}
    if(loudness!==null){arousalSum+=loudness*.14;arousalW+=.14;}
    if(compression!==null){arousalSum+=compression*.16;arousalW+=.16;}
    if(moodArousal!==null){const mw=arousalW>0?.14:.55;arousalSum+=moodArousal*mw;arousalW+=mw;}
    const tagGenre=track.genre||"";
    const inferredGenre=track.inferredGenre||null;
    const genre=tagGenre||inferredGenre||"Unknown";
    const prior=genreArousalPrior(tagGenre)||genreArousalPrior(inferredGenre);
    let arousal,arousalConf;
    if(arousalW>0){
      arousal=arousalSum/arousalW;
      arousalConf=clamp(.45+arousalW*.55,0,1);
    }else if(prior!==null){
      arousal=prior;arousalConf=.42;
    }else{
      arousal=.50;arousalConf=.15;
    }
    const bpm=finiteNumber(track.bpm);
    const logBpm=Number.isFinite(bpm)&&bpm>0?Math.log2(clamp(bpm,45,220)):null;
    const rawBpmConf=finiteNumber(track.bpmConfidence);
    const tempoConf=logBpm!==null?(Number.isFinite(rawBpmConf)?clamp(rawBpmConf/100,.25,1):.72):0;
    return {
      id:neuralTrackId(track),
      artistKey:neuralArtistKey(track),
      arousal,arousalConf,logBpm,tempoConf,
      mfcc:cleanMfcc(track),
      centroid:finiteNumber(mfccObj?.spectralCentroid),
      bass:finiteNumber(mfccObj?.bassRatio),
      mid:finiteNumber(mfccObj?.midRatio),
      high:finiteNumber(mfccObj?.highRatio),
      genre,inferredGenre,genreSecondary:track.genreSecondary||null,
      resolvedGenreId:GP.genreRelations?.resolve(genre)?.id||null,
      resolvedInferredId:inferredGenre?(GP.genreRelations?.resolve(inferredGenre)?.id||null):null,
      lang:detectTrackLanguage(track),
      year:extractTrackYear(track)
    };
  }
  function getLibraryVibeContext(){
    const len=playlist.length;
    let analyzed=0;
    for(let i=0;i<len;i++){const t=playlist[i];if(t&&Number.isFinite(Number(t.energy)))analyzed++;}
    const firstId=len?neuralTrackId(playlist[0]):"",midId=len>2?neuralTrackId(playlist[len>>1]):"",lastId=len>1?neuralTrackId(playlist[len-1]):"";
    const signature=`${len}|${analyzed}|${firstId}|${midId}|${lastId}`;
    if(flowLibraryCache.signature===signature&&flowLibraryCache.ctx)return flowLibraryCache.ctx;
    const vibes=new Array(len);
    const artistCounts=new Map();
    const byId=new Map();
    const arousals=[];
    const genreAgg=new Map();
    let sum=0,sumSq=0,wSum=0;
    for(let i=0;i<len;i++){
      const t=playlist[i],v=trackVibeProfile(t);
      vibes[i]=v;
      if(!v)continue;
      byId.set(v.id,t);
      arousals.push(v.arousal);
      artistCounts.set(v.artistKey,(artistCounts.get(v.artistKey)||0)+1);
      sum+=v.arousal*v.arousalConf;sumSq+=v.arousal*v.arousal*v.arousalConf;wSum+=v.arousalConf;
      const gid=v.resolvedGenreId||v.resolvedInferredId;
      if(gid){
        const entry=genreAgg.get(gid)||{count:0,arousalSum:0};
        entry.count++;entry.arousalSum+=v.arousal;
        genreAgg.set(gid,entry);
      }
    }
    arousals.sort((a,b)=>a-b);
    const qAt=q=>arousals.length?arousals[Math.min(arousals.length-1,Math.max(0,Math.floor(q*(arousals.length-1))))]:.5;
    const genreCenters=[...genreAgg.entries()].map(([id,g])=>({id,count:g.count,meanArousal:g.arousalSum/g.count}));
    const mean=wSum>0?sum/wSum:.5;
    const variance=wSum>0?Math.max(0,sumSq/wSum-mean*mean):.04;
    const arousalStd=Math.max(.14,Math.sqrt(variance));
    const ctx={vibes,artistCounts,byId,arousalMean:mean,arousalStd,arousalLow:qAt(.15),arousalMid:qAt(.50),arousalHigh:qAt(.85),genreCenters,uniqueArtists:artistCounts.size};
    flowLibraryCache={signature,ctx};
    return ctx;
  }
  function blendMfccVectors(prev,next,alpha){
    if(!next?.length)return prev||[];
    if(!prev?.length)return next.slice();
    const out=[];for(let i=0;i<Math.min(prev.length,next.length);i++)out.push(prev[i]*(1-alpha)+next[i]*alpha);
    return out;
  }
  function blendNullable(prev,next,alpha){
    if(!Number.isFinite(next))return Number.isFinite(prev)?prev:null;
    if(!Number.isFinite(prev))return next;
    return prev*(1-alpha)+next*alpha;
  }
  function effectiveGenreSimilarity(a,b){
    if(!a||!b)return 0;
    const aResolved=a.resolvedGenreId!==undefined?a.resolvedGenreId:(GP.genreRelations?.resolve(a.genre)?.id||null);
    const bResolved=b.resolvedGenreId!==undefined?b.resolvedGenreId:(GP.genreRelations?.resolve(b.genre)?.id||null);
    const tagSim=aResolved&&bResolved?(aResolved===bResolved?1:genreSimilarity(aResolved,bResolved)):genreSimilarity(a.genre,b.genre);
    const tagMissing=!aResolved||!bResolved;
    const aContradicts=a.inferredGenre&&aResolved==="dance pop"&&a.arousalConf>=.5&&a.arousal<.42;
    const bContradicts=b.inferredGenre&&bResolved==="dance pop"&&b.arousalConf>=.5&&b.arousal<.42;
    if((tagMissing||aContradicts||bContradicts)&&(a.inferredGenre||b.inferredGenre)){
      const aInf=a.resolvedInferredId||aResolved||a.inferredGenre||a.genre;
      const bInf=b.resolvedInferredId||bResolved||b.inferredGenre||b.genre;
      const infSim=aInf===bInf?1:genreSimilarity(aInf,bInf);
      return tagMissing?infSim:tagSim*.45+infSim*.55;
    }
    return tagSim;
  }
  function spectralBalanceSimilarity(a,b){
    let sum=0,count=0;
    if(Number.isFinite(a.centroid)&&Number.isFinite(b.centroid)){sum+=Math.exp(-Math.abs(a.centroid-b.centroid)/.18);count++;}
    if(Number.isFinite(a.bass)&&Number.isFinite(b.bass)){sum+=Math.exp(-Math.abs(a.bass-b.bass)/.22);count++;}
    if(Number.isFinite(a.mid)&&Number.isFinite(b.mid)){sum+=Math.exp(-Math.abs(a.mid-b.mid)/.22);count++;}
    if(Number.isFinite(a.high)&&Number.isFinite(b.high)){sum+=Math.exp(-Math.abs(a.high-b.high)/.20);count++;}
    return count?sum/count:null;
  }
  function trackTransitionMetrics(fromVibe,toVibe,ctx,sigmaArousal=.85,sigmaTempo=.32){
    if(!fromVibe||!toVibe)return {flowSim:.5,whiplash:0,dArousal:0,dTempo:0,langSwitch:0,genreSim:.5};
    const arousalWeight=Math.sqrt(fromVibe.arousalConf*toVibe.arousalConf);
    const dArousal=(Math.abs(fromVibe.arousal-toVibe.arousal)/ctx.arousalStd)*arousalWeight;
    let dTempo=0,tempoWeight=0;
    if(Number.isFinite(fromVibe.logBpm)&&Number.isFinite(toVibe.logBpm)){
      tempoWeight=Math.sqrt(fromVibe.tempoConf*toVibe.tempoConf);
      const rawDiff=Math.abs(fromVibe.logBpm-toVibe.logBpm);
      const octaveDiff=dArousal<.75?Math.min(rawDiff,Math.abs(rawDiff-1)):rawDiff;
      dTempo=octaveDiff*tempoWeight;
    }
    const arousalMatch=Math.exp(-.5*Math.pow(dArousal/Math.max(.35,sigmaArousal),2));
    const tempoMatch=tempoWeight>0?Math.exp(-.5*Math.pow(dTempo/Math.max(.18,sigmaTempo),2)):null;
    const mfccSim=fromVibe.mfcc?.length&&toVibe.mfcc?.length?mfccSimilarity(fromVibe.mfcc,toVibe.mfcc):null;
    const specSim=spectralBalanceSimilarity(fromVibe,toVibe);
    const timbreSim=mfccSim!==null&&specSim!==null?(mfccSim*.65+specSim*.35):(mfccSim??specSim);
    const genreSim=effectiveGenreSimilarity(fromVibe,toVibe);
    const eraSim=Number.isFinite(fromVibe.year)&&Number.isFinite(toVibe.year)?Math.exp(-Math.abs(fromVibe.year-toVibe.year)/14):null;
    const langSwitch=fromVibe.lang!=="other"&&toVibe.lang!=="other"&&fromVibe.lang!==toVibe.lang?1:0;
    let flowSum=arousalMatch*.38+genreSim*.20,flowW=.58;
    if(tempoMatch!==null){flowSum+=tempoMatch*.16;flowW+=.16;}
    if(timbreSim!==null){flowSum+=timbreSim*.20;flowW+=.20;}
    if(eraSim!==null){flowSum+=eraSim*.06;flowW+=.06;}
    const flowSim=clamp(flowSum/flowW,0,1);
    const excessArousal=Math.max(0,dArousal-.65);
    const excessTempo=Math.max(0,dTempo-.22);
    const baseWhiplash=1.45*excessArousal*excessArousal+2.10*excessTempo*excessTempo;
    const genreCliff=genreSim<.34&&dArousal>.85?.45:0;
    const whiplash=Math.min(5.5,baseWhiplash+genreCliff);
    return {flowSim,whiplash,dArousal,dTempo,langSwitch,genreSim};
  }
  function createFlowArc(fromVibe,ctx,previousTargetGenreId=null){
    const startArousal=fromVibe.arousal;
    const startGenreId=fromVibe.resolvedGenreId||fromVibe.resolvedInferredId||null;
    const goUp=startArousal<=ctx.arousalMid;
    const targetArousal=goUp?Math.max(ctx.arousalHigh,Math.min(.92,startArousal+.36)):Math.min(ctx.arousalLow,Math.max(.18,startArousal-.36));
    const pool=ctx.genreCenters.filter(g=>g.id!==startGenreId&&g.id!==previousTargetGenreId&&g.count>=4);
    const candidates=pool.length?pool:ctx.genreCenters.filter(g=>g.id!==startGenreId);
    let targetGenreId=null;
    if(candidates.length){
      const weights=candidates.map(g=>{
        const prox=Math.exp(-Math.abs(g.meanArousal-targetArousal)/.22);
        const contrast=1-(startGenreId?genreSimilarity(startGenreId,g.id):0);
        return Math.max(.05,prox*(.4+contrast)*Math.sqrt(g.count));
      });
      targetGenreId=weightedRandom(candidates,weights).id;
    }
    return {step:0,span:FLOW_ARC_SPAN,startArousal,targetArousal,startGenreId,targetGenreId};
  }
  function anchorFlowSession(track,reason="manual"){
    const vibe=trackVibeProfile(track);if(!vibe)return;
    const ctx=getLibraryVibeContext();
    if(reason==="manual"||!flowSession.anchor){
      flowSession.anchor={...vibe,mfcc:vibe.mfcc.slice()};
      flowSession.pocketStreak=0;
      flowSession.skipStreak=0;
      flowSession.arc=createFlowArc(vibe,ctx);
      flowSession.temperature=.48;
      flowSession.lastAnchorId=vibe.id;
      return;
    }
    const step=trackTransitionMetrics(flowSession.anchor,vibe,ctx);
    const alpha=.60;
    flowSession.anchor={
      id:vibe.id,
      artistKey:vibe.artistKey,
      arousal:flowSession.anchor.arousal*(1-alpha)+vibe.arousal*alpha,
      arousalConf:Math.max(flowSession.anchor.arousalConf,vibe.arousalConf),
      logBpm:blendNullable(flowSession.anchor.logBpm,vibe.logBpm,alpha),
      tempoConf:Math.max(flowSession.anchor.tempoConf*.5,vibe.tempoConf),
      mfcc:blendMfccVectors(flowSession.anchor.mfcc,vibe.mfcc,alpha),
      centroid:blendNullable(flowSession.anchor.centroid,vibe.centroid,alpha),
      bass:blendNullable(flowSession.anchor.bass,vibe.bass,alpha),
      mid:blendNullable(flowSession.anchor.mid,vibe.mid,alpha),
      high:blendNullable(flowSession.anchor.high,vibe.high,alpha),
      genre:vibe.genre,
      inferredGenre:vibe.inferredGenre,
      genreSecondary:vibe.genreSecondary,
      resolvedGenreId:vibe.resolvedGenreId,
      resolvedInferredId:vibe.resolvedInferredId,
      lang:vibe.lang,
      year:blendNullable(flowSession.anchor.year,vibe.year,alpha)
    };
    flowSession.skipStreak=0;
    if(!flowSession.arc)flowSession.arc=createFlowArc(vibe,ctx);
    else{
      flowSession.arc.step++;
      if(flowSession.arc.step>=flowSession.arc.span){
        flowSession.arc=createFlowArc(vibe,ctx,flowSession.arc.targetGenreId);
      }
    }
    flowSession.pocketStreak=step.dArousal<.95?Math.min(12,flowSession.pocketStreak+1):1;
    flowSession.temperature=clamp(.50+Math.max(0,flowSession.pocketStreak-3)*.05,.48,.76);
    flowSession.lastAnchorId=vibe.id;
  }
  function updateFlowSession(type,track,context={}){
    if(!track)return;
    if(type==="manual_select"||type==="search_select"||type==="replay"){
      anchorFlowSession(track,"manual");
      return;
    }
    if(type==="complete"){
      anchorFlowSession(track,"complete");
      return;
    }
    if(type==="skip"){
      const ratio=clamp(finiteNumber(context.progressRatio,0),0,1);
      if(ratio<.30){
        const vibe=trackVibeProfile(track);
        if(vibe){
          flowSession.repulsions.push({vibe,strength:ratio<.08?1.0:.65,timestamp:Date.now()});
          if(flowSession.repulsions.length>4)flowSession.repulsions.shift();
        }
        if(flowSession.arc)flowSession.arc.step=Math.min(flowSession.arc.span-1,flowSession.arc.step+2);
        flowSession.skipStreak=Math.min(6,flowSession.skipStreak+1);
        flowSession.temperature=clamp(flowSession.temperature+.16,.54,1.10);
      }
    }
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
    // 7.4.0: an explicit like outweighs passive signals; unliking only flips
    // stored state (signal 0 persists without touching the model).
    if(type==="like")return context?.liked===false?0:3.0;
    if(type==="complete")return 1.35;
    if(type==="listen_duration")return clamp((finiteNumber(context.actualPlaybackSeconds,0)/180)*.65,0,.65);
    if(type==="skip"){
      const ratio=clamp(finiteNumber(context.progressRatio,0),0,1);
      if(ratio<.08)return-2.6;if(ratio<.25)return-1.65;if(ratio<.55)return-.8;if(ratio<.9)return-.2;return 0;
    }
    return 0;
  }
  function scheduleUserModelRefresh(minIntervalMs=60000){
    clearTimeout(neuralBuildTimer);
    const interval=Math.max(60000,Number(minIntervalMs)||60000);const delay=Math.max(700,interval-(Date.now()-lastNeuralBuildAt));
    neuralBuildTimer=setTimeout(()=>refreshUserModel(),delay);
  }
  async function recordBehaviorEvent(type,track=null,context={}){
    if(typeof studyModeActive!=="undefined"&&studyModeActive)return null;
    const features=trackFeatureSnapshot(track);
    const event={id:`${Date.now()}-${Math.random().toString(36).slice(2,10)}`,type,timestamp:Date.now(),sessionId:neuralSessionId,spectrumId:features?.spectrumId||null,features,context:{...context},signal:behaviorSignal(type,context)};
    if(event.signal&&features){
      sessionPreference.signals.push({timestamp:event.timestamp,signal:event.signal,features});
      if(sessionPreference.signals.length>80)sessionPreference.signals.splice(0,sessionPreference.signals.length-80);
      if(type==="complete"&&context.selectionSource==="shuffle")sessionPreference.exploration[features.genre]=(sessionPreference.exploration[features.genre]||0)+1;
      updateFlowSession(type,track,context);
    }
    try{await GPDatabase.addBehaviorEvent(event);}catch(error){console.warn("Behavior event persistence failed",error);}
    if(event.signal) scheduleUserModelRefresh(type==="listen_duration"?300000:60000);return event;
  }
  function mapAdd(map,key,value){if(!key)return;map[key]=(map[key]||0)+value;}
  function weightedMeanAdd(acc,value,weight){if(!Number.isFinite(value)||weight===0)return;acc.sum+=value*weight;acc.weight+=Math.abs(weight);}
  function modelConfidence(effectiveEvents,activeDays,featureEvents,acousticEvents){
    const evidence=clamp(effectiveEvents/45,0,1),days=clamp(activeDays/10,0,1),features=featureEvents?clamp(acousticEvents/featureEvents,0,1):0;
    return clamp(evidence*.52+days*.28+features*.20,0,1);
  }
  async function buildUserPreferenceModel(){
    const cutoff=Date.now()-270*86400000;
    let events=[];
    try{
      events=typeof GPDatabase.getRecentBehaviorEvents==="function"
        ? (await GPDatabase.getRecentBehaviorEvents(cutoff,12000)||[])
        : (await GPDatabase.getBehaviorEvents()||[]).filter(event=>Date.now()-finiteNumber(event.timestamp,Date.now())<=270*86400000).sort((a,b)=>a.timestamp-b.timestamp).slice(-12000);
    }catch(error){return neuralModel;}
    const now=Date.now(),artist={},album={},genre={},timeGenre={},lastPlayed={},trackEvidence={};
    const bpm={sum:0,weight:0},energy={sum:0,weight:0},mfcc={sum:Array(13).fill(0),weight:0};
    const days=new Set(),explorationFeedback={};let effectiveEvents=0,featureEvents=0,acousticEvents=0;
    const byId=new Map();
    playlist.forEach(track=>{
      [neuralTrackId(track),track?.spectrumId,track?.audioEssenceKey,track?.contentKey,...(track?.legacyContentKeys||[])].forEach(id=>{if(id&&!byId.has(id))byId.set(id,track);});
    });
    let neuralEventsProcessed=0;
    for(const event of events){
      if(neuralEventsProcessed>0&&neuralEventsProcessed%32===0)await yieldToInputPriority();
      neuralEventsProcessed++;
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
  function refreshUserModel(){
    if(neuralRefreshPromise)return neuralRefreshPromise;
    clearTimeout(neuralBuildTimer);neuralBuildTimer=0;lastNeuralBuildAt=Date.now();
    neuralRefreshPromise=(async()=>{
      await yieldToInputPriority();
      neuralModel=await buildUserPreferenceModel()||neuralModel;
      await yieldToInputPriority();
      return neuralModel;
    })().finally(()=>{neuralRefreshPromise=null;});
    return neuralRefreshPromise;
  }
  function normalizedMapScore(map,key){
    if(!map||!key)return 0;const values=Object.values(map).map(Math.abs),max=Math.max(1,...values);return clamp((map[key]||0)/max,-1,1);
  }
  function genrePreferenceScore(map,key){return GP.genreRelations?.relatedScore(map,key)??normalizedMapScore(map,key);}
  function genreSimilarity(a,b){return GP.genreRelations?.similarity(a,b)??(a&&b&&a===b?1:0);}
  function mfccSimilarity(a,b){if(!a?.length||!b?.length)return 0;let distance=0;for(let i=0;i<Math.min(a.length,b.length);i++){const scale=Math.max(8,Math.abs(b[i]||0));distance+=Math.abs((a[i]||0)-(b[i]||0))/scale;}return Math.exp(-distance/Math.min(a.length,b.length));}
  function currentSessionScore(features){
    const now=Date.now();let total=0,weight=0;
    for(const item of sessionPreference.signals){const age=now-item.timestamp,decay=Math.exp(-age/(45*60000));if(decay<.02)continue;let sim=0;if(item.features.artist===features.artist)sim+=.3;if(item.features.album===features.album)sim+=.18;sim+=genreSimilarity(item.features.genre,features.genre)*.25;sim+=mfccSimilarity(features.mfcc,item.features.mfcc)*.27;total+=item.signal*decay*sim;weight+=decay;}
    return weight?clamp(total/weight,-1,1):0;
  }
  function recommendationScore(track,context={}){
    const model=neuralModel,features=context.features||trackFeatureSnapshot(track);if(!model?.mature||!features)return{score:1,parts:{fallback:"uniform"}};
    const p=model.preference,longTerm=normalizedMapScore(p.artist,features.artist)*.30+normalizedMapScore(p.album,features.album)*.13+genrePreferenceScore(p.genre,features.genre)*.25;
    const bpmMatch=Number.isFinite(features.bpm)&&Number.isFinite(p.bpm)?Math.exp(-Math.abs(features.bpm-p.bpm)/35):0;
    const energyMatch=Number.isFinite(features.energy)&&Number.isFinite(p.energy)?Math.exp(-Math.abs(features.energy-p.energy)/.3):0;
    const acoustic=mfccSimilarity(features.mfcc,p.mfcc);const slot=listeningPeriodForHour(new Date().getHours());
    const time=genrePreferenceScore(p.timeGenre?.[slot],features.genre)*model.confidence;
    const session=currentSessionScore(features),last=model.lastPlayed?.[features.spectrumId]||0,ageHours=(Date.now()-last)/3600000;
    const freshness=last?clamp((ageHours-8)/72,-1,.7):.7;
    const recent=sessionPreference.recentTrackIds.slice(-5).map(id=>playlist.find(t=>neuralTrackId(t)===id)).filter(Boolean);
    const diversity=recent.reduce((penalty,t)=>penalty+(t.artist===features.artist ? .15 : 0)+genreSimilarity(t.genre||t.inferredGenre,features.genre)*.08,0);
    const exploration=model.trackEvidence?.[features.spectrumId]?.support?0:.12;
    const raw=longTerm+acoustic*.12+bpmMatch*.08+energyMatch*.07+time*.12+session*.34+freshness*.20+exploration-diversity;
    return{score:clamp(Math.exp(raw),.35,3.4),parts:{longTerm,acoustic,bpmMatch,energyMatch,time,session,freshness,diversity,exploration}};
  }
  function uniformPick(candidates){return candidates[Math.floor(Math.random()*candidates.length)];}
  function weightedRandom(candidates,weights){const total=weights.reduce((a,b)=>a+b,0);if(!(total>0))return uniformPick(candidates);let r=Math.random()*total;for(let i=0;i<candidates.length;i++){r-=weights[i];if(r<=0)return candidates[i];}return uniformPick(candidates);}
  function recentRecommendationIdSet({includeLastMix=false,poolSize=playlist.length}={}){
    const baseLimit=Math.min(45,Math.max(12,Math.ceil(poolSize*.08)));
    const limit=poolSize>1?Math.min(baseLimit,Math.max(1,poolSize-2)):baseLimit;
    const ids=sessionPreference.recentTrackIds.slice(-limit);
    shuffleTimeline.slice(Math.max(0,shuffleTimelineCursor-limit+1),shuffleTimelineCursor+1).forEach(index=>{if(playlist[index])ids.push(neuralTrackId(playlist[index]));});
    if(includeLastMix&&Array.isArray(lastMix))lastMix.forEach(index=>{if(playlist[index])ids.push(neuralTrackId(playlist[index]));});
    return new Set(ids.filter(Boolean));
  }
  function recentRecommendationArtistSet(limit=2,byId=null){
    const ids=sessionPreference.recentTrackIds.slice(-limit),artists=new Set();
    shuffleTimeline.slice(Math.max(0,shuffleTimelineCursor-limit+1),shuffleTimelineCursor+1).forEach(index=>{if(playlist[index])ids.push(neuralTrackId(playlist[index]));});
    const lookup=byId||getLibraryVibeContext().byId;
    ids.forEach(id=>{const track=lookup.get(id);if(track)artists.add(neuralArtistKey(track));});
    return artists;
  }
  function continuousDnaUtility(track,vibe){
    const model=neuralModel;
    if(!model||!model.preference)return {dna:0,freshness:0};
    const p=model.preference,id=vibe.id;
    const confidence=clamp(finiteNumber(model.confidence,0),0,1);
    const blend=clamp(confidence/NEURAL_MIN_CONFIDENCE,0,1)*(model.mature?1:.55);
    const last=model.lastPlayed?.[id]||0,ageHours=(Date.now()-last)/3600000;
    const freshness=last?clamp((ageHours-8)/72,-1,.7):.7;
    if(!(blend>0))return {dna:0,freshness};
    const longTerm=normalizedMapScore(p.artist,track.artist||"")*.30+normalizedMapScore(p.album,track.album||"")*.13+genrePreferenceScore(p.genre,vibe.genre)*.25;
    const slot=listeningPeriodForHour(new Date().getHours());
    const time=genrePreferenceScore(p.timeGenre?.[slot],vibe.genre)*confidence;
    const exploration=model.trackEvidence?.[id]?.support?0:.12;
    return {dna:blend*(longTerm+time*.14+exploration),freshness};
  }
  function flowRepulsionPenalty(candidateVibe,ctx,now){
    if(!flowSession.repulsions.length)return 0;
    let penalty=0;
    for(let i=flowSession.repulsions.length-1;i>=0;i--){
      const item=flowSession.repulsions[i],age=now-item.timestamp,decay=Math.exp(-age/(15*60000));
      if(decay<.05){flowSession.repulsions.splice(i,1);continue;}
      const sim=trackTransitionMetrics(item.vibe,candidateVibe,ctx,.75,.28).flowSim;
      if(sim>.55)penalty+=item.strength*decay*(sim-.55)*2.4;
    }
    return Math.min(2.6,penalty);
  }
  function weightedPickIndex(excludeIdx,pool){
    const rawPool=(pool||playlist.map((_,i)=>i)).filter(i=>Number.isInteger(i)&&i>=0&&i<playlist.length);
    let candidates=rawPool.filter(i=>i!==excludeIdx);
    if(!candidates.length)return excludeIdx;
    if(candidates.length===1)return candidates[0];
    if(typeof studyModeActive!=="undefined"&&studyModeActive)return uniformPick(candidates);
    const ctx=getLibraryVibeContext();
    const recent=recentRecommendationIdSet({poolSize:rawPool.length});
    const fresh=candidates.filter(index=>!recent.has(neuralTrackId(playlist[index])));
    if(fresh.length)candidates=fresh;
    const artistCooldown=Math.min(4,Math.max(2,Math.floor(ctx.uniqueArtists/15)));
    const recentArtists=recentRecommendationArtistSet(artistCooldown,ctx.byId);
    const alternateArtists=candidates.filter(index=>!recentArtists.has(neuralArtistKey(playlist[index])));
    if(alternateArtists.length)candidates=alternateArtists;
    if(candidates.length===1)return candidates[0];
    const prevVibe=excludeIdx>=0&&excludeIdx<playlist.length?(ctx.vibes[excludeIdx]||trackVibeProfile(playlist[excludeIdx])):null;
    const anchorVibe=flowSession.anchor||prevVibe;
    if(!prevVibe&&!anchorVibe)return uniformPick(candidates);
    const now=Date.now();
    const driftBoost=Math.min(.95,Math.max(0,flowSession.pocketStreak-2)*.22)+Math.min(.70,flowSession.skipStreak*.28);
    const sigmaArousal=.85+driftBoost,sigmaTempo=.32+driftBoost*.28;
    if(!flowSession.arc&&(prevVibe||anchorVibe))flowSession.arc=createFlowArc(prevVibe||anchorVibe,ctx);
    const arc=flowSession.arc;
    const arcProgress=arc?clamp(arc.step/Math.max(1,arc.span),0,1):0;
    const arcEase=.5-.5*Math.cos(Math.PI*arcProgress);
    const arcTargetArousal=arc?(arc.startArousal+(arc.targetArousal-arc.startArousal)*arcEase):(anchorVibe?.arousal??.5);
    const arcPull=arc?(.40+.95*Math.sin(Math.PI*Math.min(1,arcProgress*.90+.05))):0;
    const arcStartStub=arc?.startGenreId?{genre:arc.startGenreId,resolvedGenreId:arc.startGenreId}:null;
    const arcTargetStub=arc?.targetGenreId?{genre:arc.targetGenreId,resolvedGenreId:arc.targetGenreId}:null;
    const scored=new Array(candidates.length);
    for(let i=0;i<candidates.length;i++){
      const idx=candidates[i],track=playlist[idx],vibe=ctx.vibes[idx]||trackVibeProfile(track);
      const fromPrev=prevVibe?trackTransitionMetrics(prevVibe,vibe,ctx,sigmaArousal,sigmaTempo):null;
      const fromAnchor=anchorVibe?trackTransitionMetrics(anchorVibe,vibe,ctx,sigmaArousal,sigmaTempo):fromPrev;
      const flowSim=fromPrev&&fromAnchor?(fromPrev.flowSim*.58+fromAnchor.flowSim*.42):(fromAnchor?.flowSim??.5);
      const whiplash=fromPrev?fromPrev.whiplash:(fromAnchor?.whiplash??0);
      let arcUtility=0;
      if(arc){
        const arcArousalMatch=Math.exp(-.5*Math.pow((vibe.arousal-arcTargetArousal)/Math.max(.12,ctx.arousalStd*.85),2));
        const startGSim=arcStartStub?effectiveGenreSimilarity(arcStartStub,vibe):.5;
        const targetGSim=arcTargetStub?effectiveGenreSimilarity(arcTargetStub,vibe):.5;
        const arcGenreMatch=(1-arcEase)*startGSim+arcEase*targetGSim;
        arcUtility=(arcArousalMatch*.65+arcGenreMatch*.35)*arcPull;
      }
      const {dna,freshness}=continuousDnaUtility(track,vibe);
      const repulsion=flowRepulsionPenalty(vibe,ctx,now);
      const artistCount=ctx.artistCounts.get(vibe.artistKey)||1;
      const catalogFairness=-.07*Math.log(Math.max(1,artistCount));
      const sessionPlays=flowSession.sessionPlayCounts.get(vibe.id)||0;
      const repeatBagPenalty=sessionPlays*.85;
      const utility=flowSim*2.05+arcUtility+dna*.95+freshness*.28+catalogFairness-whiplash-repulsion-repeatBagPenalty;
      scored[i]={index:idx,vibe,utility};
    }
    scored.sort((a,b)=>b.utility-a.utility);
    const lookK=Math.min(16,scored.length),peerM=Math.min(20,scored.length);
    if(lookK>=3){
      for(let i=0;i<lookK;i++){
        const a=scored[i];let bestFollow=0;
        for(let j=0;j<peerM;j++){
          if(i===j)continue;
          const b=scored[j];
          if(b.vibe.artistKey===a.vibe.artistKey)continue;
          const step=trackTransitionMetrics(a.vibe,b.vibe,ctx,sigmaArousal,sigmaTempo);
          const q=step.flowSim-step.whiplash*.35;
          if(q>bestFollow)bestFollow=q;
        }
        a.utility+=bestFollow*.22;
      }
      scored.sort((a,b)=>b.utility-a.utility);
    }
    const tau=clamp(flowSession.temperature,.44,1.15);
    const maxU=scored[0].utility;
    const weights=new Array(scored.length);
    let totalW=0;
    for(let i=0;i<scored.length;i++){
      const w=Math.exp(clamp((scored[i].utility-maxU)/tau,-18,0));
      weights[i]=w;totalW+=w;
    }
    if(!(totalW>0))return uniformPick(candidates);
    const topP=clamp(.75+flowSession.skipStreak*.04,.72,.90);
    const minNucleus=Math.min(5,scored.length);
    let cum=0,cutoff=scored.length;
    for(let i=0;i<scored.length;i++){
      cum+=weights[i]/totalW;
      if(i+1>=minNucleus&&cum>=topP){cutoff=i+1;break;}
    }
    const nucleus=scored.slice(0,cutoff),nucleusWeights=weights.slice(0,cutoff);
    return weightedRandom(nucleus,nucleusWeights).index;
  }
  function dailyGenreTokens(features){
    return [features?.genre,features?.genreSecondary].filter(Boolean).flatMap(value=>String(value).toLowerCase().split(/[\/,;&+|]+/)).map(value=>GP.genreRelations?.resolve(value)?.id||value.trim()).filter(value=>value&&value!=="unknown"&&value!=="mixed");
  }
  function dailyFeatureCompleteness(features){return (features?.spectrumId?1:0)+(features?.mfcc?.length>=8?2:0)+(dailyGenreTokens(features).length?1.5:0)+(Number.isFinite(features?.bpm)?.6:0)+(Number.isFinite(features?.energy)?.4:0);}
  function dailyFeatureSimilarity(anchor,candidate){
    if(!anchor||!candidate)return 0;
    // 7.3.2: pure local similarity from cached features only.
    const timbre=mfccSimilarity(anchor.mfcc,candidate.mfcc);
    const genre=genreSimilarity(anchor.genre,candidate.genre);
    const tempo=(Number.isFinite(anchor.bpm)&&Number.isFinite(candidate.bpm))?Math.exp(-Math.abs(anchor.bpm-candidate.bpm)/35):.5;
    return clamp(timbre*.55+genre*.25+tempo*.20,0,1);
  }
  function generateDailyMix(count){
    let remaining=playlist.map((track,index)=>{const features=trackFeatureSnapshot(track);return{index,features,completeness:dailyFeatureCompleteness(features)};}).filter(item=>item.index!==currentIndex),picked=[],pickedFeatures=[],artistCounts=new Map(),preferenceScores=new Map();
    const preferenceScoreFor=item=>{if(!neuralModel?.mature)return 1;if(preferenceScores.has(item.index))return preferenceScores.get(item.index);const score=recommendationScore(playlist[item.index],{surface:"daily",features:item.features}).score;preferenceScores.set(item.index,score);return score;};
    const recent=recentRecommendationIdSet({includeLastMix:true}),fresh=remaining.filter(item=>!recent.has(item.features?.spectrumId));
    if(fresh.length>=Math.min(count,remaining.length))remaining=fresh;
    if(!remaining.length)return picked;
    const currentFeatures=currentIndex>=0?trackFeatureSnapshot(playlist[currentIndex]):null;
    let anchor=currentFeatures&&dailyFeatureCompleteness(currentFeatures)>=3?currentFeatures:null;
    if(!anchor){
      const anchorPool=remaining.filter(item=>item.completeness>=2.5),pool=anchorPool.length?anchorPool:remaining;
      const anchorItem=weightedRandom(pool,pool.map(item=>Math.max(.1,item.completeness)*preferenceScoreFor(item)));
      anchor=anchorItem.features;
    }
    const targetCount=Math.min(count,remaining.length);
    while(picked.length<targetCount){
      const scored=remaining.map(item=>{
        const anchorScore=dailyFeatureSimilarity(anchor,item.features);
        const clusterScore=pickedFeatures.length?pickedFeatures.reduce((sum,features)=>sum+dailyFeatureSimilarity(features,item.features),0)/pickedFeatures.length:anchorScore;
        const coherence=anchorScore*.76+clusterScore*.24,preference=preferenceScoreFor(item),artist=neuralArtistKey(playlist[item.index]),artistRepeat=artistCounts.get(artist)||0,diversityPenalty=Math.pow(.48,artistRepeat);
        return{item,coherence,weight:Math.pow(Math.max(.025,coherence),GP_DAILY_MIX_COHERENCE_EXPONENT)*Math.sqrt(preference)*Math.max(.65,item.completeness/4.5)*diversityPenalty};
      }).sort((a,b)=>b.coherence-a.coherence);
      const shortlist=scored.slice(0,Math.max(3,Math.ceil(scored.length*GP_DAILY_MIX_SHORTLIST_RATIO))),choice=weightedRandom(shortlist,shortlist.map(entry=>entry.weight));
      picked.push(choice.item.index);pickedFeatures.push(choice.item.features);const artist=neuralArtistKey(playlist[choice.item.index]);artistCounts.set(artist,(artistCounts.get(artist)||0)+1);remaining.splice(remaining.indexOf(choice.item),1);
    }
    recommendationPersistPromise=GPDatabase.saveRecommendations({id:"daily",generatedAt:Date.now(),modelConfidence:neuralModel?.confidence||0,mode:"feature-clustered",anchorSpectrumId:anchor?.spectrumId||null,tracks:picked.map(i=>neuralTrackId(playlist[i]))}).then(()=>true).catch(()=>false);return picked;
  }
  async function generateDailyMixForImport(count){
    const remaining=[];
    for(let index=0;index<playlist.length;index++){
      if(index!==currentIndex){const features=trackFeatureSnapshot(playlist[index]);remaining.push({index,features,completeness:dailyFeatureCompleteness(features)});}
      if(index&&index%48===0)await yieldToInputPriority();
    }
    let pool=remaining,picked=[],pickedFeatures=[],artistCounts=new Map(),preferenceScores=new Map();const preferenceScoreFor=item=>{if(!neuralModel?.mature)return 1;if(preferenceScores.has(item.index))return preferenceScores.get(item.index);const score=recommendationScore(playlist[item.index],{surface:"daily",features:item.features}).score;preferenceScores.set(item.index,score);return score;};const recent=recentRecommendationIdSet({includeLastMix:true}),fresh=pool.filter(item=>!recent.has(item.features?.spectrumId));
    if(fresh.length>=Math.min(count,pool.length))pool=fresh;if(!pool.length)return picked;
    const currentFeatures=currentIndex>=0?trackFeatureSnapshot(playlist[currentIndex]):null;let anchor=currentFeatures&&dailyFeatureCompleteness(currentFeatures)>=3?currentFeatures:null;
    if(!anchor){const anchorPool=pool.filter(item=>item.completeness>=2.5),choices=anchorPool.length?anchorPool:pool;anchor=weightedRandom(choices,choices.map(item=>Math.max(.1,item.completeness)*preferenceScoreFor(item))).features;}
    const targetCount=Math.min(count,pool.length);
    while(picked.length<targetCount){
      const scored=[];let scoreSliceStarted=performance.now();
      for(const item of pool){
        const anchorScore=dailyFeatureSimilarity(anchor,item.features),clusterScore=pickedFeatures.length?pickedFeatures.reduce((sum,features)=>sum+dailyFeatureSimilarity(features,item.features),0)/pickedFeatures.length:anchorScore,coherence=anchorScore*.76+clusterScore*.24,preference=preferenceScoreFor(item);
        const artist=neuralArtistKey(playlist[item.index]),artistRepeat=artistCounts.get(artist)||0,diversityPenalty=Math.pow(.48,artistRepeat);
        scored.push({item,coherence,weight:Math.pow(Math.max(.025,coherence),GP_DAILY_MIX_COHERENCE_EXPONENT)*Math.sqrt(preference)*Math.max(.65,item.completeness/4.5)*diversityPenalty});
        if(performance.now()-scoreSliceStarted>=8){await yieldToInputPriority();scoreSliceStarted=performance.now();}
      }
      scored.sort((a,b)=>b.coherence-a.coherence);
      const shortlist=scored.slice(0,Math.max(3,Math.ceil(scored.length*GP_DAILY_MIX_SHORTLIST_RATIO))),choice=weightedRandom(shortlist,shortlist.map(entry=>entry.weight));picked.push(choice.item.index);pickedFeatures.push(choice.item.features);const artist=neuralArtistKey(playlist[choice.item.index]);artistCounts.set(artist,(artistCounts.get(artist)||0)+1);pool.splice(pool.indexOf(choice.item),1);
      await yieldToInputPriority();
    }
    recommendationPersistPromise=GPDatabase.saveRecommendations({id:"daily",generatedAt:Date.now(),modelConfidence:neuralModel?.confidence||0,mode:"feature-clustered",anchorSpectrumId:anchor?.spectrumId||null,tracks:picked.map(i=>neuralTrackId(playlist[i]))}).then(()=>true).catch(()=>false);return picked;
  }
  function settleBehaviorProgress(){
    if(!behaviorRuntime.trackId||!audio||(audio.paused&&!audio.ended))return;const now=performance.now(),media=finiteNumber(audio.currentTime,behaviorRuntime.lastMediaAt),mediaDelta=media-behaviorRuntime.lastMediaAt,wallDelta=(now-behaviorRuntime.lastWallAt)/1000,rate=Math.max(.5,finiteNumber(audio.playbackRate,1));
    if(mediaDelta>0&&mediaDelta<=Math.max(5,wallDelta*rate+1.5))behaviorRuntime.listened+=mediaDelta;behaviorRuntime.lastWallAt=now;behaviorRuntime.lastMediaAt=media;
  }
  function resetBehaviorMediaClock(){behaviorRuntime.lastWallAt=performance.now();behaviorRuntime.lastMediaAt=finiteNumber(audio.currentTime,0);}
  function beginBehaviorTrack(track,source="automatic"){
    if(typeof studyModeActive!=="undefined"&&studyModeActive){
      behaviorRuntime={trackId:null,startedAt:Date.now(),lastWallAt:performance.now(),lastMediaAt:finiteNumber(audio.currentTime,0),listened:0,checkpoint:0,source,playCounted:false};
      return;
    }
    const id=neuralTrackId(track);
    behaviorRuntime={trackId:id,startedAt:Date.now(),lastWallAt:performance.now(),lastMediaAt:finiteNumber(audio.currentTime,0),listened:0,checkpoint:0,source,playCounted:false};sessionPreference.recentTrackIds.push(id);if(sessionPreference.recentTrackIds.length>48)sessionPreference.recentTrackIds.shift();flowSession.sessionPlayCounts.set(id,(flowSession.sessionPlayCounts.get(id)||0)+1);if(!flowSession.anchor&&track)anchorFlowSession(track,"manual");pendingSelectionSource="automatic";
  }
  function emitListeningCheckpoint(reason="periodic"){
    if(typeof studyModeActive!=="undefined"&&studyModeActive)return;
    settleBehaviorProgress();const t=playlist[currentIndex];if(!t)return;const delta=behaviorRuntime.listened-behaviorRuntime.checkpoint;if(delta<8&&reason==="periodic")return;if(delta>0){behaviorRuntime.checkpoint=behaviorRuntime.listened;recordBehaviorEvent("listen_duration",t,{actualPlaybackSeconds:delta,totalActualPlaybackSeconds:behaviorRuntime.listened,reason,selectionSource:behaviorRuntime.source});}
  }
  function recordSkip(track,context={}){settleBehaviorProgress();const duration=finiteNumber(audio.duration,finiteNumber(track?.duration,0)),position=finiteNumber(audio.currentTime,0),ratio=duration?position/duration:0;recordBehaviorEvent("skip",track,{...context,position,duration,progressRatio:ratio,actualPlaybackSeconds:behaviorRuntime.listened,selectionSource:behaviorRuntime.source});behaviorRuntime.checkpoint=behaviorRuntime.listened;}
  function recordComplete(track,context={}){
    settleBehaviorProgress();const duration=finiteNumber(audio.duration,finiteNumber(track?.duration,0)),progressRatio=duration?behaviorRuntime.listened/duration:0;
    if(progressRatio<.75){recordSkip(track,{...context,progressRatio});return false;}
    if(behaviorRuntime.playCounted)return false;
    behaviorRuntime.playCounted=true;recordBehaviorEvent("complete",track,{...context,duration,progressRatio,actualPlaybackSeconds:behaviorRuntime.listened,selectionSource:behaviorRuntime.source});behaviorRuntime.checkpoint=behaviorRuntime.listened;incrementPlayCount();return true;
  }
  function judgeAndRecordTransition(reason="transition"){if(typeof studyModeActive!=="undefined"&&studyModeActive)return;const t=playlist[currentIndex];if(!t||!audio.duration)return;settleBehaviorProgress();const ratio=behaviorRuntime.listened/audio.duration;if(ratio>=.75)recordComplete(t,{reason});else recordSkip(t,{reason,progressRatio:ratio});}
  setInterval(()=>emitListeningCheckpoint("periodic"),30000);
  setTimeout(async()=>{
    try{const cached=await GPDatabase.getUserModel("default");if(cached?.version===NEURAL_MODEL_VERSION)neuralModel=cached;if(!cached||cached.version!==NEURAL_MODEL_VERSION||Date.now()-cached.updatedAt>6*3600000)scheduleUserModelRefresh();}catch(error){scheduleUserModelRefresh();}
  },0);
  let overrideQueue = null; // array of playlist indices, used by 每日推荐 playback
  let lastMix = null,dailyMixRefreshTimer=0,dailyMixImportBatchPromise=null,recommendationPersistPromise=Promise.resolve();
  function refreshDailyMix(){
    if(typeof studyModeActive!=="undefined"&&studyModeActive){$("#playMixBtn").style.display="none";return null;}
    if(dailyMixImportBatchPromise)return dailyMixImportBatchPromise;
    lastMix=playlist.length>=2?generateDailyMix(10):null;
    $("#playMixBtn").style.display=lastMix?.length?"inline-flex":"none";
    renderRecommendList();
    return lastMix;
  }
  async function finalizeDailyMixForImport(){
    if(typeof studyModeActive!=="undefined"&&studyModeActive)return null;
    if(dailyMixImportBatchPromise)return dailyMixImportBatchPromise;
    clearTimeout(dailyMixRefreshTimer);
    dailyMixImportBatchPromise=(async()=>{
      let mix=playlist.length>=2?await generateDailyMixForImport(10):null;lastMix=mix;$("#playMixBtn").style.display=mix?.length?"inline-flex":"none";renderRecommendList();
      await recommendationPersistPromise;
      await yieldToInputPriority();
      const expected=Math.min(10,Math.max(0,playlist.length-1));
      let rendered=$("#recommendList")?.querySelectorAll(".recommend-track").length||0;
      if(expected>0&&(!Array.isArray(mix)||mix.length===0||rendered!==mix.length)){
        renderRecommendList();
        await yieldToInputPriority();
        rendered=$("#recommendList")?.querySelectorAll(".recommend-track").length||0;
      }
      if(expected>0&&(!Array.isArray(mix)||mix.length===0||rendered!==mix.length))throw new Error("Daily Mix generation did not complete");
      return mix;
    })().finally(()=>{dailyMixImportBatchPromise=null;});
    return dailyMixImportBatchPromise;
  }
  function scheduleDailyMixRefresh(delay=80){clearTimeout(dailyMixRefreshTimer);dailyMixRefreshTimer=setTimeout(refreshDailyMix,delay);}
  function renderRecommendList(){
    const el = $("#recommendList");
    if(typeof studyModeActive!=="undefined"&&studyModeActive){
      $("#playMixBtn").style.display="none";
      if(el)el.innerHTML="";
      return;
    }
    if(playlist.length < 2){
      el.innerHTML = `<div class="recommend-empty">${tr("歌单里至少要有 2 首歌才能生成推荐","At least 2 songs are required to generate a mix")}</div>`;
      return;
    }
    if(!lastMix){lastMix=generateDailyMix(10);$("#playMixBtn").style.display=lastMix.length?"inline-flex":"none";}
    el.innerHTML = "";
    lastMix.forEach(idx => el.insertAdjacentHTML("beforeend", trackRowHTML(playlist[idx], idx, {compact:true,rowClass:"recommend-track"})));
    wireRows(el);
  }
  bindMicroMotion($("#playMixBtn"),"gp-mix-play-motion",500);
  $("#playMixBtn").addEventListener("click", () => {
    if(!lastMix || !lastMix.length) return;
    const mixTrackIds=[...new Set(lastMix.map(index=>playlist[index]?.id).filter(Boolean))];
    if(!mixTrackIds.length)return;
    overrideQueue=null;
    playQueue.length=0;
    playQueue.push(...mixTrackIds);
    manualQueueActive=true;
    playingQueuedTrack=false;
    queueResumeIndex=null;
    mixTrackIds.forEach(trackId=>{
      const track=playlist.find(item=>item.id===trackId);
      if(track)recordBehaviorEvent("queue_add",track,{placement:"daily_mix",movedExisting:false});
    });
    renderMiniQueue();
    showToast(tr(`今日推荐已加入手动播放队列（${mixTrackIds.length} 首）`,`Daily Mix added to Manual Queue (${mixTrackIds.length} tracks)`));
    const firstMixIndex=takeNextQueuedIndex();
    if(firstMixIndex===null)return;
    beginQueuedPlayback();
    pendingSelectionSource="queue";
    loadTrack(firstMixIndex,true);
  });
