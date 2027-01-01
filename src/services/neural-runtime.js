  /* ================= GP Neural Engine 3.0 — Multi-Pocket Listening DNA & Radio =================
     Preference and recommendation are deliberately separate. Uses multi-label genres,
     multi-pocket taste clustering (K=2..5), album-filler suppression, and a 45/35/20
     Familiar / Taste-Discovery / Frontier radio budget with modular surface scorers. */
  const NEURAL_MODEL_VERSION=5;
  const NEURAL_HALF_LIFE_MS=45*86400000;
  const NEURAL_MIN_EVENTS=20;
  const NEURAL_MIN_DAYS=5;
  const NEURAL_MIN_CONFIDENCE=.70;
  const GP_DAILY_MIX_COHERENCE_EXPONENT=2.8;
  const GP_DAILY_MIX_SHORTLIST_RATIO=.45;
  const RADIO_TARGET_SHARES=Object.freeze({familiar:.45,taste_discovery:.35,frontier:.20});
  const FILLER_TITLE_RE=/\b(intro|outro|interlude|skit|prologue|epilogue|prelude|overture|reprise|transition|monologue|dialogue|narration|hidden track|commentary|voice memo|home movie|voicemail)\b|(?:^|[\s(\[（【\-—])(?:序曲|序幕|前奏|间奏|尾声|引子|过场|独白|开场白)(?:$|[\s)\]）】\-—])/i;
  const ALT_VERSION_TITLE_RE=/\b(demo|demo version|instrumental|karaoke|a\s?capella|acapella|minus one)\b|(?:^|[\s(\[（【\-—])(?:伴奏|纯音乐版|无声版)(?:$|[\s)\]）】\-—])/i;
  const HOLIDAY_TITLE_RE=/\b(christmas|xmas|jingle bells|silent night|santa claus|merry christmas|all i want for christmas)\b|圣诞/i;
  const neuralSessionId=`session-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
  let neuralModel=null,neuralBuildTimer=0,lastNeuralBuildAt=0,neuralRefreshPromise=null,pendingSelectionSource="automatic";
  let behaviorRuntime={trackId:null,startedAt:0,lastWallAt:0,lastMediaAt:0,listened:0,checkpoint:0,source:"automatic"};
  const sessionPreference={signals:[],recentTrackIds:[],exploration:{}};
  const FLOW_ARC_SPAN=30;
  const flowSession={anchor:null,repulsions:[],pocketStreak:0,skipStreak:0,arc:null,sessionPlayCounts:new Map(),skippedArtists:new Map(),bucketHistory:[],temperature:.56,lastAnchorId:null};
  const FLOW_MOOD_AROUSAL={calm:.16,smooth:.30,balanced:.48,dynamic:.60,punchy:.72,driving:.84,intense:.94};
  const FLOW_GENRE_AROUSAL={ambient:.18,classical:.24,ballad:.28,soundtrack:.38,folk:.38,jazz:.40,cpop:.42,blues:.44,soul:.44,reggae:.48,"r&b":.50,"indie pop":.50,country:.52,holiday:.46,pop:.56,latin:.62,"hip hop":.68,funk:.72,rock:.72,"dance pop":.82,house:.84,electronic:.84,trance:.86,techno:.88,"drum and bass":.90,punk:.88,metal:.92};
  let flowLibraryCache={signature:"",ctx:null};

  function finiteNumber(value,fallback=null){if(value===null||value===undefined||value==="")return fallback;const n=Number(value);return Number.isFinite(n)?n:fallback;}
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
  function neuralAlbumKey(track){const a=String(track?.album||"").trim().toLocaleLowerCase();return a?`${neuralArtistKey(track)}::${a}`:"";}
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
  function isHolidaySeason(nowDate=new Date()){
    const month=nowDate.getMonth(),day=nowDate.getDate();
    return month===11||(month===10&&day>=20);
  }
  function getLivePlayCountsMap(){
    try{return typeof getLibraryPlayCounts==="function"?getLibraryPlayCounts():null;}catch{return null;}
  }
  function isTrackLovedByUser(track,ev,playCount){
    if(!track)return false;
    if(track.liked||track.favorite)return true;
    try{if(typeof isLikedTrack==="function"&&isLikedTrack(track))return true;}catch{}
    return Boolean((ev&&ev.completes>=2&&ev.support>1.2)||playCount>=2);
  }
  function classifyTrackRole(track,model=neuralModel,nowDate=new Date(),playCountsMap=null){
    if(!track)return {role:"standard",radioMultiplier:1,excludeFromDailyMix:false};
    const id=neuralTrackId(track);
    const ev=model?.trackEvidence?.[id];
    const mapPlays=playCountsMap&&track.id!==undefined?(Number(playCountsMap.get(track.id))||0):0;
    const playCount=Math.max(Number(track.playCount)||0,Number(ev?.completes)||0,mapPlays);
    if(isTrackLovedByUser(track,ev,playCount))return {role:"standard",radioMultiplier:1,excludeFromDailyMix:false};
    const title=String(track.title||track.name||"").trim();
    const duration=finiteNumber(track.duration,0);
    const genres=GP.genreRelations?.resolveAll?.(track.genre||"")||[];
    const isHoliday=genres.some(g=>g.id==="holiday")||HOLIDAY_TITLE_RE.test(title);
    if(isHoliday&&!isHolidaySeason(nowDate))return {role:"seasonal",radioMultiplier:.05,excludeFromDailyMix:true};
    if((duration>0&&duration<75)||FILLER_TITLE_RE.test(title))return {role:"filler",radioMultiplier:.04,excludeFromDailyMix:true};
    if(ALT_VERSION_TITLE_RE.test(title))return {role:"alt_version",radioMultiplier:.18,excludeFromDailyMix:true};
    if(duration>600)return {role:"long_form",radioMultiplier:.35,excludeFromDailyMix:false};
    return {role:"standard",radioMultiplier:1,excludeFromDailyMix:false};
  }
  function genreArousalPrior(genre){
    const all=GP.genreRelations?.resolveAll?.(genre)||[];
    if(all.length){
      let sum=0,w=0;
      for(const g of all){if(Number.isFinite(FLOW_GENRE_AROUSAL[g.id])){sum+=FLOW_GENRE_AROUSAL[g.id]*g.weight;w+=g.weight;}}
      if(w>0)return sum/w;
    }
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
    const dynRaw=finiteNumber(mfccObj?.dynamicRangeDb);
    const compression=Number.isFinite(dynRaw)?clamp(1-dynRaw/8,0,1):null;
    const moodArousal=FLOW_MOOD_AROUSAL[String(track.mood||"").toLowerCase()]??null;
    let arousalSum=0,arousalW=0;
    // Spectrum 3.0 energy is already loudness-independent; combine gently with mood/flux/compression
    if(energy!==null){arousalSum+=energy*.52;arousalW+=.52;}
    if(moodArousal!==null){const mw=arousalW>0?.22:.55;arousalSum+=moodArousal*mw;arousalW+=mw;}
    if(flux!==null){arousalSum+=flux*.14;arousalW+=.14;}
    if(compression!==null){arousalSum+=compression*.12;arousalW+=.12;}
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
    // Honest confidence gating: weak/unreliable BPM detections drop smoothly to 0 instead of a 0.25 floor
    const tempoConf=logBpm!==null?(Number.isFinite(rawBpmConf)?(rawBpmConf<18?0:clamp((rawBpmConf-15)/60,0,1)):.65):0;
    const resolvedGenres=GP.genreRelations?.resolveAll?.(genre)||[];
    const resolvedInferred=inferredGenre?(GP.genreRelations?.resolveAll?.(inferredGenre)||[]):[];
    return {
      id:neuralTrackId(track),
      artistKey:neuralArtistKey(track),
      albumKey:neuralAlbumKey(track),
      arousal,arousalConf,logBpm,tempoConf,
      mfcc:cleanMfcc(track),
      centroid:finiteNumber(mfccObj?.spectralCentroid),
      bass:finiteNumber(mfccObj?.bassRatio),
      mid:finiteNumber(mfccObj?.midRatio),
      high:finiteNumber(mfccObj?.highRatio),
      genre,inferredGenre,genreSecondary:track.genreSecondary||null,
      resolvedGenreId:resolvedGenres[0]?.id||null,
      resolvedGenres,
      resolvedInferredId:resolvedInferred[0]?.id||null,
      lang:detectTrackLanguage(track),
      year:extractTrackYear(track),
      duration:finiteNumber(track.duration,0)
    };
  }
  function getLibraryVibeContext(){
    const len=playlist.length;
    let analyzed=0,v3Analyzed=0;
    const targetVer=typeof GP_SPECTRUM_ALGORITHM_VERSION==="string"?GP_SPECTRUM_ALGORITHM_VERSION:"";
    for(let i=0;i<len;i++){
      const t=playlist[i];
      if(!t)continue;
      if(finiteNumber(t.energy)!==null)analyzed++;
      if(t.spectrumStatus==="complete"&&(!targetVer||t.spectrumVersion===targetVer))v3Analyzed++;
    }
    const specDone=GP?.performance?.spectrum?.completed||0;
    const firstId=len?neuralTrackId(playlist[0]):"",midId=len>2?neuralTrackId(playlist[len>>1]):"",lastId=len>1?neuralTrackId(playlist[len-1]):"";
    const signature=`${len}|${analyzed}|${v3Analyzed}|${specDone}|${firstId}|${midId}|${lastId}`;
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
      if(gid&&gid!=="holiday"){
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
    const aGenre=a.genre||a.resolvedGenreId||"";
    const bGenre=b.genre||b.resolvedGenreId||"";
    const tagSim=genreSimilarity(aGenre,bGenre);
    const aMissing=!a.resolvedGenreId;
    const bMissing=!b.resolvedGenreId;
    if((aMissing||bMissing)&&(a.inferredGenre||b.inferredGenre)){
      const aInf=a.resolvedGenreId?aGenre:(a.inferredGenre||aGenre);
      const bInf=b.resolvedGenreId?bGenre:(b.inferredGenre||bGenre);
      return genreSimilarity(aInf,bInf);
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
    if(Number.isFinite(fromVibe.logBpm)&&Number.isFinite(toVibe.logBpm)&&fromVibe.tempoConf>0&&toVibe.tempoConf>0){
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
    let flowSum=arousalMatch*.38+genreSim*.22,flowW=.60;
    if(tempoMatch!==null){flowSum+=tempoMatch*.16;flowW+=.16;}
    if(timbreSim!==null){flowSum+=timbreSim*.18;flowW+=.18;}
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
    const pool=ctx.genreCenters.filter(g=>g.id!==startGenreId&&g.id!==previousTargetGenreId&&g.id!=="holiday"&&g.count>=4);
    const candidates=pool.length?pool:ctx.genreCenters.filter(g=>g.id!==startGenreId&&g.id!=="holiday");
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
      albumKey:vibe.albumKey,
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
      resolvedGenres:vibe.resolvedGenres,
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
      const aKey=neuralArtistKey(track);
      if(flowSession.skippedArtists.has(aKey))flowSession.skippedArtists.delete(aKey);
      return;
    }
    if(type==="skip"){
      const ratio=clamp(finiteNumber(context.progressRatio,0),0,1);
      if(ratio<.30){
        const vibe=trackVibeProfile(track);
        if(vibe){
          flowSession.repulsions.push({vibe,strength:ratio<.08?1.0:.65,timestamp:Date.now()});
          if(flowSession.repulsions.length>5)flowSession.repulsions.shift();
          const nowSkip=Date.now(),prevSkip=flowSession.skippedArtists.get(vibe.artistKey);
          const prevCount=prevSkip&&(nowSkip-prevSkip.at<45*60000)?prevSkip.count:0;
          flowSession.skippedArtists.set(vibe.artistKey,{count:prevCount+1,at:nowSkip});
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
    return {spectrumId:neuralTrackId(track),artist:track.artist||"",album:track.album||"",genre:track.genre||track.inferredGenre||"Unknown",genreSecondary:track.genreSecondary||null,bpm:finiteNumber(track.bpm),bpmConfidence:finiteNumber(track.bpmConfidence),energy,mfcc:cleanMfcc(track)};
  }
  function behaviorSignal(type,context={}){
    if(type==="search_select")return 2.8;
    if(type==="manual_select")return 2.4;
    if(type==="queue_add")return 2.6;
    if(type==="replay")return 2.5;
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
  function addMultiLabelGenre(map,rawGenre,signal){
    if(!rawGenre||!signal)return;
    const resolved=GP.genreRelations?.resolveAll?.(rawGenre)||[];
    if(resolved.length){
      for(const g of resolved)mapAdd(map,g.id,signal*g.weight);
    }else{
      mapAdd(map,rawGenre,signal);
    }
  }
  function weightedMeanAdd(acc,value,weight){if(!Number.isFinite(value)||weight===0)return;acc.sum+=value*weight;acc.weight+=Math.abs(weight);}
  function modelConfidence(effectiveEvents,activeDays,featureEvents,acousticEvents){
    const evidence=clamp(effectiveEvents/45,0,1),days=clamp(activeDays/10,0,1),features=featureEvents?clamp(acousticEvents/featureEvents,0,1):0;
    return clamp(evidence*.52+days*.28+features*.20,0,1);
  }
  function buildTastePockets(trackSamples){
    // Deterministic lightweight K-means (K=2..5) over positively evidenced tracks
    if(!Array.isArray(trackSamples)||trackSamples.length<6)return [];
    const sorted=trackSamples.slice().sort((a,b)=>b.weight-a.weight).slice(0,240);
    const k=Math.min(5,Math.max(2,Math.floor(Math.sqrt(sorted.length/10))));
    const toVec=s=>[
      clamp(s.arousal??.5,0,1),
      Number.isFinite(s.logBpm)?clamp((s.logBpm-Math.log2(55))/(Math.log2(185)-Math.log2(55)),0,1):.5,
      Number.isFinite(s.centroid)?clamp(s.centroid/.35,0,1):.45,
      Number.isFinite(s.bass)?clamp(s.bass/.75,0,1):.45,
      s.lang==="cjk"?.9:s.lang==="jpkr"?.5:0,
      s.lang==="latin"?.9:0
    ];
    const distSq=(a,b)=>{let d=0;for(let i=0;i<a.length;i++){const x=a[i]-b[i];d+=x*x;}return d;};
    const vecs=sorted.map(toVec);
    // Deterministic farthest-first seeding starting from highest-weight track
    const centers=[vecs[0].slice()];
    while(centers.length<k){
      let bestIdx=0,bestD=-1;
      for(let i=0;i<vecs.length;i++){
        let minD=Infinity;
        for(const c of centers){const d=distSq(vecs[i],c);if(d<minD)minD=d;}
        const score=minD*Math.sqrt(sorted[i].weight);
        if(score>bestD){bestD=score;bestIdx=i;}
      }
      centers.push(vecs[bestIdx].slice());
    }
    const assign=new Int32Array(vecs.length);
    for(let iter=0;iter<6;iter++){
      const sums=Array.from({length:k},()=>new Float64Array(6));
      const wSums=new Float64Array(k);
      for(let i=0;i<vecs.length;i++){
        let bestC=0,bestD=Infinity;
        for(let c=0;c<k;c++){const d=distSq(vecs[i],centers[c]);if(d<bestD){bestD=d;bestC=c;}}
        assign[i]=bestC;
        const w=sorted[i].weight;
        wSums[bestC]+=w;
        for(let j=0;j<6;j++)sums[bestC][j]+=vecs[i][j]*w;
      }
      for(let c=0;c<k;c++){
        if(wSums[c]>0)for(let j=0;j<6;j++)centers[c][j]=sums[c][j]/wSums[c];
      }
    }
    const totalWeight=sorted.reduce((s,x)=>s+x.weight,0)||1;
    const pockets=[];
    for(let c=0;c<k;c++){
      let wSum=0,arSum=0,bpmSum=0,bpmW=0,cenSum=0,cenW=0,bassSum=0,bassW=0,mfccW=0;
      const mfccSum=new Array(13).fill(0),genres={},lang={cjk:0,latin:0,jpkr:0,other:0},timeWeights={morning:0,noon:0,afternoon:0,evening:0,late:0};
      let count=0;
      for(let i=0;i<sorted.length;i++){
        if(assign[i]!==c)continue;
        const s=sorted[i],w=s.weight;
        count++;wSum+=w;arSum+=(s.arousal??.5)*w;
        if(Number.isFinite(s.logBpm)&&s.tempoConf>.2){bpmSum+=s.logBpm*w*s.tempoConf;bpmW+=w*s.tempoConf;}
        if(Number.isFinite(s.centroid)){cenSum+=s.centroid*w;cenW+=w;}
        if(Number.isFinite(s.bass)){bassSum+=s.bass*w;bassW+=w;}
        if(s.mfcc?.length>=13){for(let m=0;m<13;m++)mfccSum[m]+=(s.mfcc[m]||0)*w;mfccW+=w;}
        for(const g of (s.resolvedGenres||[]))mapAdd(genres,g.id,w*g.weight);
        lang[s.lang||"other"]=(lang[s.lang||"other"]||0)+w;
        for(const [slot,tw] of Object.entries(s.timeSlots||{}))timeWeights[slot]=(timeWeights[slot]||0)+tw;
      }
      if(count<2||wSum<=0)continue;
      const gMax=Math.max(1e-6,...Object.values(genres));
      const normGenres={};for(const [gid,gv] of Object.entries(genres))normGenres[gid]=Math.round((gv/gMax)*1000)/1000;
      const normLang={};for(const [lk,lv] of Object.entries(lang))if(lv>0)normLang[lk]=Math.round((lv/wSum)*1000)/1000;
      const tSum=Object.values(timeWeights).reduce((a,b)=>a+b,0)||1;
      const normTime={};for(const [tk,tv] of Object.entries(timeWeights))normTime[tk]=Math.round((tv/tSum)*1000)/1000;
      pockets.push({
        weight:Math.round((wSum/totalWeight)*1000)/1000,
        count,
        arousal:Math.round((arSum/wSum)*1000)/1000,
        logBpm:bpmW>0?Math.round((bpmSum/bpmW)*1000)/1000:null,
        centroid:cenW>0?Math.round((cenSum/cenW)*1000)/1000:null,
        bass:bassW>0?Math.round((bassSum/bassW)*1000)/1000:null,
        mfcc:mfccW>0?mfccSum.map(v=>Math.round((v/mfccW)*1000)/1000):[],
        genres:normGenres,
        lang:normLang,
        timeWeights:normTime
      });
    }
    pockets.sort((a,b)=>b.weight-a.weight);
    return pockets;
  }
  async function buildUserPreferenceModel(){
    const cutoff=Date.now()-270*86400000;
    let events=[];
    try{
      events=typeof GPDatabase.getRecentBehaviorEvents==="function"
        ? (await GPDatabase.getRecentBehaviorEvents(cutoff,12000)||[])
        : (await GPDatabase.getBehaviorEvents()||[]).filter(event=>Date.now()-finiteNumber(event.timestamp,Date.now())<=270*86400000).sort((a,b)=>a.timestamp-b.timestamp).slice(-12000);
    }catch(error){return neuralModel;}
    const now=Date.now(),artist={},album={},genre={},timeGenre={},lastPlayed={},trackEvidence={},artistSkips={};
    const bpm={sum:0,weight:0},energy={sum:0,weight:0},mfcc={sum:Array(13).fill(0),weight:0};
    const days=new Set(),explorationFeedback={};let effectiveEvents=0,featureEvents=0,acousticEvents=0;
    const byId=new Map();
    playlist.forEach(track=>{
      [neuralTrackId(track),track?.spectrumId,track?.audioEssenceKey,track?.contentKey,...(track?.legacyContentKeys||[])].forEach(id=>{if(id&&!byId.has(id))byId.set(id,track);});
    });
    const trackTimeSlots=new Map();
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
      mapAdd(artist,features.artist,signal);mapAdd(album,features.album,signal);
      addMultiLabelGenre(genre,features.genre,signal);
      const slot=listeningPeriodForHour(new Date(event.timestamp).getHours());
      timeGenre[slot]=timeGenre[slot]||{};
      addMultiLabelGenre(timeGenre[slot],features.genre,signal);
      if(event.type==="skip"&&finiteNumber(event.context?.progressRatio,1)<.30&&features.artist){
        const aKey=String(features.artist).trim().toLocaleLowerCase();
        mapAdd(artistSkips,aKey,decay);
      }
      if(signal>0){
        if(!Number.isFinite(features.bpmConfidence)||features.bpmConfidence>=20)weightedMeanAdd(bpm,features.bpm,signal);
        weightedMeanAdd(energy,features.energy,signal);
        if(features.mfcc?.length){for(let i=0;i<13;i++)mfcc.sum[i]+=(features.mfcc[i]||0)*signal;mfcc.weight+=signal;acousticEvents++;}
      }
      const id=features.spectrumId;trackEvidence[id]=trackEvidence[id]||{support:0,skips:0,completes:0};trackEvidence[id].support+=signal;
      if(event.type==="skip")trackEvidence[id].skips++;if(event.type==="complete")trackEvidence[id].completes++;
      if(["complete","skip","listen_duration"].includes(event.type))lastPlayed[id]=Math.max(lastPlayed[id]||0,event.timestamp);
      if(signal>0){
        let slotMap=trackTimeSlots.get(id);
        if(!slotMap){slotMap={};trackTimeSlots.set(id,slotMap);}
        slotMap[slot]=(slotMap[slot]||0)+signal;
      }
    }
    // Build multi-pocket Taste DNA clusters from positively evidenced tracks
    const pocketSamples=[];
    for(const [id,ev] of Object.entries(trackEvidence)){
      if(!(ev.support>.25))continue;
      const track=byId.get(id);if(!track)continue;
      const vibe=trackVibeProfile(track);if(!vibe)continue;
      pocketSamples.push({
        weight:ev.support,arousal:vibe.arousal,logBpm:vibe.logBpm,tempoConf:vibe.tempoConf,
        centroid:vibe.centroid,bass:vibe.bass,mfcc:vibe.mfcc,resolvedGenres:vibe.resolvedGenres,
        lang:vibe.lang,timeSlots:trackTimeSlots.get(id)||{}
      });
    }
    const pockets=buildTastePockets(pocketSamples);
    const confidence=modelConfidence(effectiveEvents,days.size,featureEvents,acousticEvents);
    const model={id:"default",version:NEURAL_MODEL_VERSION,updatedAt:now,confidence,effectiveEvidence:effectiveEvents,activeDays:days.size,mature:effectiveEvents>=NEURAL_MIN_EVENTS&&days.size>=NEURAL_MIN_DAYS&&confidence>=NEURAL_MIN_CONFIDENCE,preference:{artist,album,genre,bpm:bpm.weight?bpm.sum/bpm.weight:null,energy:energy.weight?energy.sum/energy.weight:null,mfcc:mfcc.weight?mfcc.sum.map(v=>v/mfcc.weight):[],timeGenre,pockets,artistSkips},lastPlayed,trackEvidence};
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
  const mapMaxCache=new WeakMap();
  function normalizedMapScore(map,key){
    if(!map||!key)return 0;
    const raw=map[key];if(!raw)return 0;
    let max=mapMaxCache.get(map);
    if(max===undefined){
      max=1;
      for(const k in map){const a=Math.abs(Number(map[k])||0);if(a>max)max=a;}
      mapMaxCache.set(map,max);
    }
    return clamp(raw/max,-1,1);
  }
  function genrePreferenceScore(map,key){return GP.genreRelations?.relatedScore(map,key)??normalizedMapScore(map,key);}
  function genreSimilarity(a,b){return GP.genreRelations?.similarity(a,b)??(a&&b&&a===b?1:0);}
  function mfccSimilarity(a,b){if(!a?.length||!b?.length)return 0;let distance=0;for(let i=0;i<Math.min(a.length,b.length);i++){const scale=Math.max(8,Math.abs(b[i]||0));distance+=Math.abs((a[i]||0)-(b[i]||0))/scale;}return Math.exp(-distance/Math.min(a.length,b.length));}
  function pocketAffinity(vibe,model=neuralModel,slot=listeningPeriodForHour(new Date().getHours())){
    const pockets=model?.preference?.pockets;
    if(!vibe||!Array.isArray(pockets)||!pockets.length)return null;
    let best=0;
    for(const p of pockets){
      const arMatch=Math.exp(-.5*Math.pow((vibe.arousal-p.arousal)/.24,2));
      let gMatch=.45;
      if(vibe.resolvedGenres?.length&&p.genres&&Object.keys(p.genres).length){
        let gs=0,gw=0;
        for(const g of vibe.resolvedGenres){
          let topSim=0;
          for(const [pg,pw] of Object.entries(p.genres)){
            const s=genreSimilarity(g.id,pg)*pw;
            if(s>topSim)topSim=s;
          }
          gs+=topSim*g.weight;gw+=g.weight;
        }
        gMatch=gw>0?clamp(gs/gw,0,1):.45;
      }
      const bpmMatch=(Number.isFinite(vibe.logBpm)&&Number.isFinite(p.logBpm)&&vibe.tempoConf>0)
        ? Math.exp(-.5*Math.pow(Math.min(Math.abs(vibe.logBpm-p.logBpm),Math.abs(Math.abs(vibe.logBpm-p.logBpm)-1))/.34,2))
        : null;
      const timMatch=vibe.mfcc?.length&&p.mfcc?.length?mfccSimilarity(vibe.mfcc,p.mfcc):null;
      const langBoost=p.lang?.[vibe.lang]?(.78+.22*p.lang[vibe.lang]):.78;
      let sum=arMatch*.36+gMatch*.36,w=.72;
      if(bpmMatch!==null){sum+=bpmMatch*.14;w+=.14;}
      if(timMatch!==null){sum+=timMatch*.14;w+=.14;}
      const slotShare=Number.isFinite(p.timeWeights?.[slot])?p.timeWeights[slot]:.2;
      const timeFactor=.86+.28*slotShare;
      const weightFactor=.78+.22*Math.sqrt(clamp(p.weight,0,1));
      const score=clamp((sum/w)*langBoost*timeFactor*weightFactor,0,1);
      if(score>best)best=score;
    }
    return best;
  }
  function artistSkipPenalty(artistKey,model=neuralModel){
    let pen=0;
    const sess=flowSession.skippedArtists.get(artistKey);
    if(sess&&Date.now()-sess.at<45*60000)pen+=Math.min(2.2,sess.count*.85);
    const hist=Number(model?.preference?.artistSkips?.[artistKey])||0;
    if(hist>=1.6)pen+=Math.min(1.3,(hist-1.2)*.42);
    return pen;
  }
  function radioBucketForTrack(track,vibe,model=neuralModel,slot=listeningPeriodForHour(new Date().getHours()),hints=null){
    const id=vibe?.id||neuralTrackId(track);
    const ev=model?.trackEvidence?.[id];
    const mapPlays=hints?.playCountsMap&&track?.id!==undefined?(Number(hints.playCountsMap.get(track.id))||0):0;
    const playCount=Math.max(Number(track?.playCount)||0,Number(ev?.completes)||0,mapPlays);
    let liked=Boolean(track?.liked||track?.favorite);
    if(!liked){try{if(typeof isLikedTrack==="function"&&isLikedTrack(track))liked=true;}catch{}}
    if(liked||playCount>=1||(ev&&ev.support>.35&&ev.skips<=ev.completes+1))return "familiar";
    const pAff=hints&&hints.pocketAff!==undefined?hints.pocketAff:pocketAffinity(vibe,model,slot);
    const aScore=hints&&hints.artistScore!==undefined?hints.artistScore:normalizedMapScore(model?.preference?.artist,track?.artist||"");
    const gScore=hints&&hints.genreScore!==undefined?hints.genreScore:genrePreferenceScore(model?.preference?.genre,vibe?.genre||track?.genre||"");
    if((pAff!==null&&pAff>=.50)||aScore>.06||gScore>.18)return "taste_discovery";
    return "frontier";
  }
  function radioBucketDeficitBoost(bucket){
    const hist=flowSession.bucketHistory;
    if(!hist.length)return bucket==="taste_discovery"?.14:0;
    let count=0;
    for(let i=0;i<hist.length;i++)if(hist[i]===bucket)count++;
    const actual=count/hist.length;
    const target=RADIO_TARGET_SHARES[bucket]??.25;
    return clamp(target-actual,-.35,.45)*1.45;
  }
  function currentSessionScore(features){
    const now=Date.now();let total=0,weight=0;
    for(const item of sessionPreference.signals){const age=now-item.timestamp,decay=Math.exp(-age/(45*60000));if(decay<.02)continue;let sim=0;if(item.features.artist===features.artist)sim+=.3;if(item.features.album===features.album)sim+=.18;sim+=genreSimilarity(item.features.genre,features.genre)*.25;sim+=mfccSimilarity(features.mfcc,item.features.mfcc)*.27;total+=item.signal*decay*sim;weight+=decay;}
    return weight?clamp(total/weight,-1,1):0;
  }
  function recommendationScore(track,context={}){
    const model=neuralModel,features=context.features||trackFeatureSnapshot(track);if(!model?.mature||!features)return{score:1,parts:{fallback:"uniform"}};
    const p=model.preference,vibe=context.vibe||trackVibeProfile(track),slot=context.slot||listeningPeriodForHour(new Date().getHours());
    const artistScore=normalizedMapScore(p.artist,features.artist),genreScore=genrePreferenceScore(p.genre,features.genre);
    const longTerm=artistScore*.26+normalizedMapScore(p.album,features.album)*.11+genreScore*.24;
    const pAff=context.pocketAff!==undefined?context.pocketAff:pocketAffinity(vibe,model,slot);
    const bpmMatch=pAff!==null?0:(Number.isFinite(features.bpm)&&Number.isFinite(p.bpm)&&(!Number.isFinite(features.bpmConfidence)||features.bpmConfidence>=20)?Math.exp(-Math.abs(features.bpm-p.bpm)/35):0);
    const energyMatch=pAff!==null?0:(Number.isFinite(features.energy)&&Number.isFinite(p.energy)?Math.exp(-Math.abs(features.energy-p.energy)/.3):0);
    const acoustic=pAff!==null?(pAff-.45)*.55:mfccSimilarity(features.mfcc,p.mfcc)*.14;
    const time=genrePreferenceScore(p.timeGenre?.[slot],features.genre)*model.confidence;
    const session=currentSessionScore(features),last=model.lastPlayed?.[features.spectrumId]||0,ageHours=(Date.now()-last)/3600000;
    const freshness=last?clamp((ageHours-8)/72,-1,.7):.7;
    const recentTracks=context.recentTracks||(()=>{const byId=getLibraryVibeContext().byId;return sessionPreference.recentTrackIds.slice(-5).map(id=>byId.get(id)).filter(Boolean);})();
    let diversity=0;
    for(let i=0;i<recentTracks.length;i++){const t=recentTracks[i];diversity+=(t.artist===features.artist?.18:0)+genreSimilarity(t.genre||t.inferredGenre,features.genre)*.08;}
    const exploration=model.trackEvidence?.[features.spectrumId]?.support?0:.18;
    const roleInfo=context.roleInfo||classifyTrackRole(track,model,context.nowDate,context.playCountsMap);
    const skipPen=artistSkipPenalty(neuralArtistKey(track),model)*.35;
    const raw=longTerm+acoustic+bpmMatch*.08+energyMatch*.07+time*.12+session*.32+freshness*.20+exploration-diversity-skipPen+Math.log(Math.max(.02,roleInfo.radioMultiplier))*.65;
    return{score:clamp(Math.exp(raw),.05,3.4),parts:{longTerm,acoustic,pocketAffinity:pAff,bpmMatch,energyMatch,time,session,freshness,diversity,exploration,role:roleInfo.role}};
  }
  function uniformPick(candidates){return candidates[Math.floor(Math.random()*candidates.length)];}
  function weightedRandom(candidates,weights){const total=weights.reduce((a,b)=>a+b,0);if(!(total>0))return uniformPick(candidates);let r=Math.random()*total;for(let i=0;i<candidates.length;i++){r-=weights[i];if(r<=0)return candidates[i];}return uniformPick(candidates);}
  function recentRecommendationIdSet({includeLastMix=false,poolSize=playlist.length}={}){
    const baseLimit=Math.min(60,Math.max(12,Math.ceil(poolSize*.08)));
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
  function recentRecommendationAlbumSet(limit=2,byId=null){
    const ids=sessionPreference.recentTrackIds.slice(-limit),albums=new Set();
    shuffleTimeline.slice(Math.max(0,shuffleTimelineCursor-limit+1),shuffleTimelineCursor+1).forEach(index=>{if(playlist[index])ids.push(neuralTrackId(playlist[index]));});
    const lookup=byId||getLibraryVibeContext().byId;
    ids.forEach(id=>{const track=lookup.get(id);const ak=track?neuralAlbumKey(track):"";if(ak)albums.add(ak);});
    return albums;
  }
  function continuousDnaUtility(track,vibe,slot=listeningPeriodForHour(new Date().getHours())){
    const model=neuralModel;
    if(!model||!model.preference)return {dna:0,freshness:0,pocketAff:null,artistScore:0,genreScore:0};
    const p=model.preference,id=vibe.id;
    const confidence=clamp(finiteNumber(model.confidence,0),0,1);
    const blend=clamp(confidence/NEURAL_MIN_CONFIDENCE,0,1)*(model.mature?1:.55);
    const last=model.lastPlayed?.[id]||0,ageHours=(Date.now()-last)/3600000;
    const freshness=last?clamp((ageHours-8)/72,-1,.7):.7;
    if(!(blend>0))return {dna:0,freshness,pocketAff:null,artistScore:0,genreScore:0};
    const artistScore=normalizedMapScore(p.artist,track.artist||"");
    const genreScore=genrePreferenceScore(p.genre,vibe.genre);
    const longTerm=artistScore*.24+normalizedMapScore(p.album,track.album||"")*.10+genreScore*.22;
    const pocketAff=pocketAffinity(vibe,model,slot);
    const pocketBoost=pocketAff!==null?(pocketAff-.42)*.55:0;
    const time=genrePreferenceScore(p.timeGenre?.[slot],vibe.genre)*confidence;
    const exploration=model.trackEvidence?.[id]?.support?0:.18;
    return {dna:blend*(longTerm+pocketBoost+time*.14+exploration),freshness,pocketAff,artistScore,genreScore};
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
    const artistCooldown=Math.min(7,Math.max(2,Math.floor(ctx.uniqueArtists/35)));
    const recentArtists=recentRecommendationArtistSet(artistCooldown,ctx.byId);
    const alternateArtists=candidates.filter(index=>!recentArtists.has(neuralArtistKey(playlist[index])));
    if(alternateArtists.length)candidates=alternateArtists;
    const recentAlbums=recentRecommendationAlbumSet(2,ctx.byId);
    const alternateAlbums=candidates.filter(index=>{const ak=neuralAlbumKey(playlist[index]);return !ak||!recentAlbums.has(ak);});
    if(alternateAlbums.length>=3)candidates=alternateAlbums;
    if(candidates.length===1)return candidates[0];
    const prevVibe=excludeIdx>=0&&excludeIdx<playlist.length?(ctx.vibes[excludeIdx]||trackVibeProfile(playlist[excludeIdx])):null;
    const anchorVibe=flowSession.anchor||prevVibe;
    if(!prevVibe&&!anchorVibe)return uniformPick(candidates);
    const now=Date.now(),nowDate=new Date(now),slot=listeningPeriodForHour(nowDate.getHours());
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
    const useBuckets=Boolean(neuralModel&&neuralModel.confidence>=.35&&candidates.length>=8);
    const playCountsMap=getLivePlayCountsMap();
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
      const {dna,freshness,pocketAff,artistScore,genreScore}=continuousDnaUtility(track,vibe,slot);
      const repulsion=flowRepulsionPenalty(vibe,ctx,now);
      const artistCount=ctx.artistCounts.get(vibe.artistKey)||1;
      // Stronger catalog fairness so 150-track discographies never flood smaller artists
      const catalogFairness=-.22*Math.log(Math.max(1,artistCount));
      const sessionPlays=flowSession.sessionPlayCounts.get(vibe.id)||0;
      const repeatBagPenalty=sessionPlays*.85;
      const roleInfo=classifyTrackRole(track,neuralModel,nowDate,playCountsMap);
      const rolePenalty=roleInfo.radioMultiplier<1?Math.log(Math.max(.02,roleInfo.radioMultiplier)):0;
      const skipArtistPen=artistSkipPenalty(vibe.artistKey,neuralModel);
      const bucket=useBuckets?radioBucketForTrack(track,vibe,neuralModel,slot,{pocketAff,artistScore,genreScore,playCountsMap}):null;
      const bucketBoost=bucket?radioBucketDeficitBoost(bucket):0;
      const utility=flowSim*2.05+arcUtility+dna*.95+freshness*.28+catalogFairness+bucketBoost+rolePenalty-whiplash-repulsion-repeatBagPenalty-skipArtistPen;
      scored[i]={index:idx,vibe,bucket,utility};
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
    const chosen=weightedRandom(nucleus,nucleusWeights);
    if(chosen?.bucket){
      flowSession.bucketHistory.push(chosen.bucket);
      if(flowSession.bucketHistory.length>20)flowSession.bucketHistory.shift();
    }
    return chosen.index;
  }
  function dailyGenreTokens(features){
    return [features?.genre,features?.genreSecondary].filter(Boolean).flatMap(value=>String(value).toLowerCase().split(/[\/,;&+|]+/)).map(value=>GP.genreRelations?.resolve(value)?.id||value.trim()).filter(value=>value&&value!=="unknown"&&value!=="mixed");
  }
  function dailyFeatureCompleteness(features){return (features?.spectrumId?1:0)+(features?.mfcc?.length>=8?2:0)+(dailyGenreTokens(features).length?1.5:0)+(Number.isFinite(features?.bpm)?.6:0)+(Number.isFinite(features?.energy)?.4:0);}
  function dailyFeatureSimilarity(anchor,candidate){
    if(!anchor||!candidate)return 0;
    const timbre=mfccSimilarity(anchor.mfcc,candidate.mfcc);
    const genre=genreSimilarity(anchor.genre,candidate.genre);
    const aTempoOk=Number.isFinite(anchor.bpm)&&(!Number.isFinite(anchor.bpmConfidence)||anchor.bpmConfidence>=20);
    const bTempoOk=Number.isFinite(candidate.bpm)&&(!Number.isFinite(candidate.bpmConfidence)||candidate.bpmConfidence>=20);
    let tempo=.5;
    if(aTempoOk&&bTempoOk){
      const raw=Math.abs(Math.log2(clamp(anchor.bpm,45,220))-Math.log2(clamp(candidate.bpm,45,220)));
      const oct=Math.min(raw,Math.abs(raw-1));
      tempo=Math.exp(-oct/.32);
    }
    return clamp(timbre*.48+genre*.32+tempo*.20,0,1);
  }
  function dailyBucketTargets(total){
    const familiar=Math.round(total*RADIO_TARGET_SHARES.familiar);
    const discovery=Math.round(total*RADIO_TARGET_SHARES.taste_discovery);
    const frontier=Math.max(0,total-familiar-discovery);
    return {familiar,taste_discovery:discovery,frontier};
  }
  function generateDailyMix(count){
    const nowDate=new Date(),slot=listeningPeriodForHour(nowDate.getHours()),ctx=getLibraryVibeContext(),playCountsMap=getLivePlayCountsMap();
    const recentTracks=sessionPreference.recentTrackIds.slice(-5).map(id=>ctx.byId.get(id)).filter(Boolean);
    let remaining=[];
    for(let index=0;index<playlist.length;index++){
      if(index===currentIndex)continue;
      const track=playlist[index],features=trackFeatureSnapshot(track),vibe=ctx.vibes[index]||trackVibeProfile(track),roleInfo=classifyTrackRole(track,neuralModel,nowDate,playCountsMap);
      const pAff=neuralModel?.mature?pocketAffinity(vibe,neuralModel,slot):null;
      const bucket=radioBucketForTrack(track,vibe,neuralModel,slot,{pocketAff:pAff,playCountsMap});
      remaining.push({index,features,vibe,roleInfo,pAff,bucket,completeness:dailyFeatureCompleteness(features)});
    }
    let picked=[],pickedFeatures=[],artistCounts=new Map(),preferenceScores=new Map();
    const nonFiller=remaining.filter(item=>!item.roleInfo.excludeFromDailyMix);
    if(nonFiller.length>=Math.min(count,remaining.length))remaining=nonFiller;
    const preferenceScoreFor=item=>{if(!neuralModel?.mature)return 1;if(preferenceScores.has(item.index))return preferenceScores.get(item.index);const score=recommendationScore(playlist[item.index],{surface:"daily",features:item.features,vibe:item.vibe,slot,nowDate,playCountsMap,roleInfo:item.roleInfo,pocketAff:item.pAff,recentTracks}).score;preferenceScores.set(item.index,score);return score;};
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
    const quotas=dailyBucketTargets(targetCount);
    const bucketCounts={familiar:0,taste_discovery:0,frontier:0};
    const useQuotas=Boolean(neuralModel?.mature&&remaining.length>=targetCount*2);
    // Precompute anchorScore and preference once (O(N)) and update cluster sum incrementally (O(N) per pick instead of O(N*K^2))
    const itemMeta=remaining.map(item=>({item,anchorScore:dailyFeatureSimilarity(anchor,item.features),clusterSum:0,preference:preferenceScoreFor(item),artist:neuralArtistKey(playlist[item.index])}));
    while(picked.length<targetCount){
      const pickedLen=pickedFeatures.length;
      const scored=itemMeta.map(entry=>{
        const {item,anchorScore,clusterSum,preference,artist}=entry;
        const clusterScore=pickedLen?clusterSum/pickedLen:anchorScore;
        const coherence=anchorScore*.74+clusterScore*.26,artistRepeat=artistCounts.get(artist)||0,diversityPenalty=Math.pow(.42,artistRepeat);
        const quotaOpen=!useQuotas||(bucketCounts[item.bucket]<(quotas[item.bucket]||0));
        const quotaMult=quotaOpen?1.65:.35;
        return{entry,coherence,weight:Math.pow(Math.max(.025,coherence),GP_DAILY_MIX_COHERENCE_EXPONENT)*Math.sqrt(preference)*Math.max(.65,item.completeness/4.5)*diversityPenalty*quotaMult*item.roleInfo.radioMultiplier};
      }).sort((a,b)=>b.weight-a.weight);
      const shortlist=scored.slice(0,Math.max(4,Math.ceil(scored.length*GP_DAILY_MIX_SHORTLIST_RATIO))),choice=weightedRandom(shortlist,shortlist.map(e=>e.weight));
      const chosen=choice.entry;
      picked.push(chosen.item.index);pickedFeatures.push(chosen.item.features);bucketCounts[chosen.item.bucket]=(bucketCounts[chosen.item.bucket]||0)+1;
      artistCounts.set(chosen.artist,(artistCounts.get(chosen.artist)||0)+1);
      itemMeta.splice(itemMeta.indexOf(chosen),1);
      if(picked.length<targetCount){
        for(let i=0;i<itemMeta.length;i++)itemMeta[i].clusterSum+=dailyFeatureSimilarity(chosen.item.features,itemMeta[i].item.features);
      }
    }
    recommendationPersistPromise=GPDatabase.saveRecommendations({id:"daily",generatedAt:Date.now(),modelConfidence:neuralModel?.confidence||0,mode:"multi-pocket-45-35-20",anchorSpectrumId:anchor?.spectrumId||null,tracks:picked.map(i=>neuralTrackId(playlist[i]))}).then(()=>true).catch(()=>false);return picked;
  }
  async function generateDailyMixForImport(count){
    const nowDate=new Date(),slot=listeningPeriodForHour(nowDate.getHours()),ctx=getLibraryVibeContext(),playCountsMap=getLivePlayCountsMap();
    const recentTracks=sessionPreference.recentTrackIds.slice(-5).map(id=>ctx.byId.get(id)).filter(Boolean);
    const remaining=[];
    for(let index=0;index<playlist.length;index++){
      if(index!==currentIndex){
        const track=playlist[index],features=trackFeatureSnapshot(track),vibe=ctx.vibes[index]||trackVibeProfile(track),roleInfo=classifyTrackRole(track,neuralModel,nowDate,playCountsMap);
        const pAff=neuralModel?.mature?pocketAffinity(vibe,neuralModel,slot):null;
        remaining.push({index,features,vibe,roleInfo,pAff,bucket:radioBucketForTrack(track,vibe,neuralModel,slot,{pocketAff:pAff,playCountsMap}),completeness:dailyFeatureCompleteness(features)});
      }
      if(index&&index%48===0)await yieldToInputPriority();
    }
    let pool=remaining,picked=[],pickedFeatures=[],artistCounts=new Map(),preferenceScores=new Map();
    const nonFiller=pool.filter(item=>!item.roleInfo.excludeFromDailyMix);
    if(nonFiller.length>=Math.min(count,pool.length))pool=nonFiller;
    const preferenceScoreFor=item=>{if(!neuralModel?.mature)return 1;if(preferenceScores.has(item.index))return preferenceScores.get(item.index);const score=recommendationScore(playlist[item.index],{surface:"daily",features:item.features,vibe:item.vibe,slot,nowDate,playCountsMap,roleInfo:item.roleInfo,pocketAff:item.pAff,recentTracks}).score;preferenceScores.set(item.index,score);return score;};
    const recent=recentRecommendationIdSet({includeLastMix:true}),fresh=pool.filter(item=>!recent.has(item.features?.spectrumId));
    if(fresh.length>=Math.min(count,pool.length))pool=fresh;if(!pool.length)return picked;
    const currentFeatures=currentIndex>=0?trackFeatureSnapshot(playlist[currentIndex]):null;let anchor=currentFeatures&&dailyFeatureCompleteness(currentFeatures)>=3?currentFeatures:null;
    if(!anchor){const anchorPool=pool.filter(item=>item.completeness>=2.5),choices=anchorPool.length?anchorPool:pool;anchor=weightedRandom(choices,choices.map(item=>Math.max(.1,item.completeness)*preferenceScoreFor(item))).features;}
    const targetCount=Math.min(count,pool.length);
    const quotas=dailyBucketTargets(targetCount);
    const bucketCounts={familiar:0,taste_discovery:0,frontier:0};
    const useQuotas=Boolean(neuralModel?.mature&&pool.length>=targetCount*2);
    const itemMeta=[];
    let prepSlice=performance.now();
    for(const item of pool){
      itemMeta.push({item,anchorScore:dailyFeatureSimilarity(anchor,item.features),clusterSum:0,preference:preferenceScoreFor(item),artist:neuralArtistKey(playlist[item.index])});
      if(performance.now()-prepSlice>=8){await yieldToInputPriority();prepSlice=performance.now();}
    }
    while(picked.length<targetCount){
      const pickedLen=pickedFeatures.length,scored=[];let scoreSliceStarted=performance.now();
      for(const entry of itemMeta){
        const {item,anchorScore,clusterSum,preference,artist}=entry;
        const clusterScore=pickedLen?clusterSum/pickedLen:anchorScore,coherence=anchorScore*.74+clusterScore*.26;
        const artistRepeat=artistCounts.get(artist)||0,diversityPenalty=Math.pow(.42,artistRepeat);
        const quotaOpen=!useQuotas||(bucketCounts[item.bucket]<(quotas[item.bucket]||0));
        const quotaMult=quotaOpen?1.65:.35;
        scored.push({entry,coherence,weight:Math.pow(Math.max(.025,coherence),GP_DAILY_MIX_COHERENCE_EXPONENT)*Math.sqrt(preference)*Math.max(.65,item.completeness/4.5)*diversityPenalty*quotaMult*item.roleInfo.radioMultiplier});
        if(performance.now()-scoreSliceStarted>=8){await yieldToInputPriority();scoreSliceStarted=performance.now();}
      }
      scored.sort((a,b)=>b.weight-a.weight);
      const shortlist=scored.slice(0,Math.max(4,Math.ceil(scored.length*GP_DAILY_MIX_SHORTLIST_RATIO))),choice=weightedRandom(shortlist,shortlist.map(e=>e.weight));
      const chosen=choice.entry;
      picked.push(chosen.item.index);pickedFeatures.push(chosen.item.features);bucketCounts[chosen.item.bucket]=(bucketCounts[chosen.item.bucket]||0)+1;
      artistCounts.set(chosen.artist,(artistCounts.get(chosen.artist)||0)+1);
      itemMeta.splice(itemMeta.indexOf(chosen),1);
      if(picked.length<targetCount){
        for(let i=0;i<itemMeta.length;i++)itemMeta[i].clusterSum+=dailyFeatureSimilarity(chosen.item.features,itemMeta[i].item.features);
      }
      await yieldToInputPriority();
    }
    recommendationPersistPromise=GPDatabase.saveRecommendations({id:"daily",generatedAt:Date.now(),modelConfidence:neuralModel?.confidence||0,mode:"multi-pocket-45-35-20",anchorSpectrumId:anchor?.spectrumId||null,tracks:picked.map(i=>neuralTrackId(playlist[i]))}).then(()=>true).catch(()=>false);return picked;
  }
  /* Modular surface scorers: cleanly separated for Daily Mix, Discover New Tracks, Albums & Artists */
  function scoreDiscoverNewTracks(limit=20){
    const ctx=getLibraryVibeContext(),nowDate=new Date(),slot=listeningPeriodForHour(nowDate.getHours()),playCountsMap=getLivePlayCountsMap(),scored=[];
    for(let i=0;i<playlist.length;i++){
      const track=playlist[i],vibe=ctx.vibes[i];if(!track||!vibe)continue;
      const role=classifyTrackRole(track,neuralModel,nowDate,playCountsMap);if(role.excludeFromDailyMix)continue;
      const pAff=pocketAffinity(vibe,neuralModel,slot);
      const gScore=genrePreferenceScore(neuralModel?.preference?.genre,vibe.genre);
      const bucket=radioBucketForTrack(track,vibe,neuralModel,slot,{pocketAff:pAff,genreScore:gScore,playCountsMap});
      if(bucket==="familiar")continue;
      const artistCount=ctx.artistCounts.get(vibe.artistKey)||1;
      const skipPen=artistSkipPenalty(vibe.artistKey,neuralModel);
      const score=(pAff??.45)*1.6+gScore*.55-.18*Math.log(Math.max(1,artistCount))-skipPen+(bucket==="taste_discovery"?.35:0);
      scored.push({index:i,track,bucket,score});
    }
    scored.sort((a,b)=>b.score-a.score);
    const out=[],seenArtists=new Set();
    for(const item of scored){
      const ak=neuralArtistKey(item.track);
      if(seenArtists.has(ak))continue;
      seenArtists.add(ak);out.push(item);
      if(out.length>=limit)break;
    }
    return out;
  }
  function scoreRecommendedAlbums(limit=12){
    const ctx=getLibraryVibeContext(),nowDate=new Date(),slot=listeningPeriodForHour(nowDate.getHours()),playCountsMap=getLivePlayCountsMap(),albums=new Map();
    for(let i=0;i<playlist.length;i++){
      const track=playlist[i],vibe=ctx.vibes[i];if(!track||!vibe||!vibe.albumKey)continue;
      const role=classifyTrackRole(track,neuralModel,nowDate,playCountsMap);if(role.excludeFromDailyMix)continue;
      const entry=albums.get(vibe.albumKey)||{album:track.album,artist:track.artist,albumKey:vibe.albumKey,tracks:0,unplayed:0,scoreSum:0};
      const pAff=pocketAffinity(vibe,neuralModel,slot);
      const bucket=radioBucketForTrack(track,vibe,neuralModel,slot,{pocketAff:pAff,playCountsMap});
      entry.tracks++;if(bucket!=="familiar")entry.unplayed++;
      entry.scoreSum+=(pAff??.45)+(bucket==="taste_discovery"?.25:0);
      albums.set(vibe.albumKey,entry);
    }
    return [...albums.values()].filter(a=>a.tracks>=3).map(a=>({
      ...a,score:(a.scoreSum/a.tracks)+Math.min(.4,(a.unplayed/a.tracks)*.4)-artistSkipPenalty(String(a.artist||"").trim().toLocaleLowerCase(),neuralModel)*.5
    })).sort((a,b)=>b.score-a.score).slice(0,limit);
  }
  function scoreRecommendedArtists(limit=12){
    const ctx=getLibraryVibeContext(),nowDate=new Date(),slot=listeningPeriodForHour(nowDate.getHours()),playCountsMap=getLivePlayCountsMap(),artists=new Map();
    for(let i=0;i<playlist.length;i++){
      const track=playlist[i],vibe=ctx.vibes[i];if(!track||!vibe)continue;
      const role=classifyTrackRole(track,neuralModel,nowDate,playCountsMap);if(role.excludeFromDailyMix)continue;
      const entry=artists.get(vibe.artistKey)||{artist:track.artist,artistKey:vibe.artistKey,tracks:0,unplayed:0,scoreSum:0};
      const pAff=pocketAffinity(vibe,neuralModel,slot);
      const bucket=radioBucketForTrack(track,vibe,neuralModel,slot,{pocketAff:pAff,playCountsMap});
      entry.tracks++;if(bucket!=="familiar")entry.unplayed++;
      entry.scoreSum+=(pAff??.45);
      artists.set(vibe.artistKey,entry);
    }
    return [...artists.values()].map(a=>({
      ...a,score:(a.scoreSum/Math.max(1,a.tracks))+(a.unplayed>0?.20:0)-artistSkipPenalty(a.artistKey,neuralModel)*.6
    })).sort((a,b)=>b.score-a.score).slice(0,limit);
  }
  GP.neuralScorers=Object.freeze({classifyTrackRole,pocketAffinity,radioBucketForTrack,scoreDiscoverNewTracks,scoreRecommendedAlbums,scoreRecommendedArtists});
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
