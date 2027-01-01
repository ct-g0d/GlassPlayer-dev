  /* ================= GP Neural Engine 3.0: offline multi-label genre graph =================
     Built from broad genre/style hierarchies (Discogs, MusicBrainz and the
     AcousticBrainz multi-label taxonomy). Supports multi-label compound tags
     (e.g. "Mandopop/R&B/Soul", "Dance & DJ/House") with seasonal tagging.
     Runtime lookup is deliberately local: zero network requests. */
  GP.genreRelations=(()=>{
    const families=Object.freeze({
      pop:["pop","teen pop","k-pop","j-pop","pop rock","soft pop","mainstream pop","emo pop","instrumental pop","afropop","international","children's music","childrens music"],
      cpop:["c-pop","cpop","mandopop","cantopop","chinese pop","chinese ballad","chinese ethnic-folk pop","chinese jazz-pop","华语流行","粤语流行"],
      ballad:["ballad","pop ballad","power ballad","adult contemporary","adult contemporary ballad","easy listening","piano ballad","pop rock ballad","mandopop ballad","soul ballad","folk ballad","抒情"],
      "dance pop":["dance-pop","dance pop","dance and dj","dance & dj","melodic dance-pop","dance","synth-pop","synthpop","electropop","disco-pop","disco pop","club pop","hyperpop","eurodance","nu-disco"],
      "indie pop":["indie pop","dream pop","chamber pop","art pop","bedroom pop","folk pop","alternative pop","alt-pop","singer-songwriter pop"],
      rock:["rock","alternative","alternative rock","indie rock","hard rock","soft rock","art rock","progressive rock","psychedelic rock","electronic rock","chinese rock"],
      metal:["metal","heavy metal","alternative metal","progressive metal","metalcore","nu metal"],
      punk:["punk","punk rock","post-punk","pop punk","hardcore punk","new wave"],
      electronic:["electronic","electronica","edm","electro","idm","downtempo","trip hop","future bass","dubstep","acoustic dubstep"],
      house:["house","deep house","progressive house","tropical house","melodic house","lounge house","electro house","future house","acid house","afro house","afrobeats"],
      techno:["techno","minimal techno","acid techno","industrial techno","hard techno"],
      trance:["trance","progressive trance","psytrance","goa trance","uplifting trance"],
      "drum and bass":["drum and bass","drum & bass","dnb","jungle","liquid funk","breakbeat"],
      ambient:["ambient","ambient pop","dark ambient","drone","chillout","chillwave","new age","space music","instrumental"],
      "hip hop":["hip hop","hip-hop","rap","rap and hip hop","rap & hip-hop","pop rap","trap","boom bap","abstract hip hop","cloud rap","chinese hip-hop","jazz-hop","jazz hop"],
      "r&b":["r&b","r and b","rnb","rhythm and blues","contemporary r&b","contemporary r and b","neo soul"],
      soul:["soul","pop soul","motown","northern soul","gospel","christian","blue-eyed soul"],
      funk:["funk","disco","boogie","p-funk","afro-funk"],
      jazz:["jazz","smooth jazz","bebop","hard bop","cool jazz","fusion","jazz fusion","latin jazz"],
      blues:["blues","electric blues","acoustic blues","blues rock"],
      classical:["classical","contemporary classical","semi-classical","classical crossover","baroque","romantic","modern classical","opera","chamber music","orchestral"],
      folk:["folk","indie folk","chinese folk","singer-songwriter","singer songwriter","folk rock","acoustic","traditional","world","folk world country","dark indie folk","narrative folk","contemporary folk"],
      country:["country","country pop","country rock","americana","bluegrass","alt-country"],
      reggae:["reggae","reggae pop","dub","ska","dancehall","roots reggae"],
      latin:["latin","salsa","bossa nova","reggaeton","latin pop"],
      soundtrack:["soundtrack","soundtracks","stage and screen","film score","video game music","musical","score"],
      holiday:["holiday","christmas","xmas","festive","圣诞"]
    });
    const display=Object.freeze({
      pop:"Pop",cpop:"C-Pop",ballad:"Ballad","dance pop":"Dance-Pop","indie pop":"Indie Pop",rock:"Rock",metal:"Metal",punk:"Punk",electronic:"Electronic",house:"House",techno:"Techno",trance:"Trance",
      "drum and bass":"Drum & Bass",ambient:"Ambient","hip hop":"Hip-Hop","r&b":"R&B",soul:"Soul",funk:"Funk",jazz:"Jazz",
      blues:"Blues",classical:"Classical",folk:"Folk",country:"Country",reggae:"Reggae",latin:"Latin",soundtrack:"Soundtrack",holiday:"Holiday"
    });
    const edges=[
      ["pop","cpop",.68],["pop","ballad",.62],["pop","dance pop",.72],["pop","indie pop",.74],["pop","rock",.58],["pop","electronic",.58],["pop","r&b",.67],["pop","soul",.55],["pop","folk",.46],["pop","soundtrack",.42],["pop","holiday",.28],
      ["cpop","ballad",.86],["cpop","indie pop",.56],["cpop","folk",.54],["cpop","r&b",.58],["cpop","soul",.55],["cpop","soundtrack",.50],["cpop","dance pop",.28],["cpop","electronic",.26],
      ["ballad","soul",.72],["ballad","folk",.72],["ballad","indie pop",.64],["ballad","r&b",.60],["ballad","soundtrack",.62],["ballad","classical",.44],["ballad","dance pop",.22],["ballad","electronic",.20],
      ["dance pop","electronic",.86],["dance pop","house",.84],["dance pop","funk",.72],["dance pop","indie pop",.52],["dance pop","r&b",.56],["dance pop","hip hop",.52],
      ["indie pop","folk",.70],["indie pop","rock",.64],["indie pop","ambient",.48],["indie pop","soul",.52],["indie pop","electronic",.48],
      ["rock","metal",.72],["rock","punk",.76],["rock","blues",.68],["rock","folk",.54],["rock","electronic",.48],
      ["metal","punk",.53],["punk","electronic",.42],["punk","pop",.44],
      ["electronic","house",.88],["electronic","techno",.84],["electronic","trance",.82],["electronic","drum and bass",.76],["electronic","ambient",.65],
      ["house","techno",.78],["house","trance",.72],["house","drum and bass",.45],["house","funk",.57],["house","pop",.62],
      ["techno","trance",.68],["techno","drum and bass",.54],["techno","ambient",.48],
      ["trance","ambient",.55],["drum and bass","hip hop",.48],["drum and bass","ambient",.38],
      ["hip hop","r&b",.78],["hip hop","soul",.62],["hip hop","funk",.67],["hip hop","electronic",.52],["hip hop","jazz",.46],
      ["r&b","soul",.9],["r&b","funk",.72],["r&b","jazz",.59],["soul","funk",.84],["soul","jazz",.68],
      ["funk","jazz",.7],["jazz","blues",.77],["blues","folk",.56],["blues","country",.6],
      ["folk","country",.82],["folk","classical",.35],["country","rock",.51],["country","pop",.48],["reggae","latin",.42],["reggae","hip hop",.43],["reggae","pop",.44],
      ["latin","pop",.52],["latin","jazz",.6],["soundtrack","classical",.67],["soundtrack","ambient",.55],["soundtrack","electronic",.43],["holiday","ballad",.32],["holiday","classical",.30]
    ];
    const genericTags=new Set(["music","unknown","mixed","other","none","various"]);
    const aliases=new Map(),graph=new Map(),resolveCache=new Map(),resolveAllCache=new Map(),similarityCache=new Map(),relatedMemo=new WeakMap();
    function cacheSet(cache,key,value,limit){if(cache.size>=limit)cache.delete(cache.keys().next().value);cache.set(key,value);return value;}
    const normalize=value=>String(value||"").normalize("NFKD").toLowerCase().replace(/&/g," and ").replace(/[^a-z0-9\u4e00-\u9fff]+/g," ").trim().replace(/\s+/g," ");
    Object.entries(families).forEach(([canonical,names])=>{aliases.set(normalize(canonical),canonical);names.forEach(name=>aliases.set(normalize(name),canonical));graph.set(canonical,new Map([[canonical,1]]));});
    function connect(a,b,weight){if(!graph.has(a)||!graph.has(b))return;graph.get(a).set(b,weight);graph.get(b).set(a,weight);}
    edges.forEach(edge=>connect(...edge));
    function dice(a,b){
      if(!a||!b)return 0;
      if(a===b)return 1;if(a.length<2||b.length<2)return 0;
      const counts=new Map();for(let i=0;i<a.length-1;i++){const pair=a.slice(i,i+2);counts.set(pair,(counts.get(pair)||0)+1);}
      let matches=0;for(let i=0;i<b.length-1;i++){const pair=b.slice(i,i+2),count=counts.get(pair)||0;if(count){matches++;counts.set(pair,count-1);}}
      return 2*matches/((a.length-1)+(b.length-1));
    }
    function resolveOne(value){
      const normalized=normalize(value);if(!normalized||genericTags.has(normalized))return null;
      if(resolveCache.has(normalized))return resolveCache.get(normalized);
      if(aliases.has(normalized)){const id=aliases.get(normalized);return cacheSet(resolveCache,normalized,{id,label:display[id],confidence:1,matched:normalized},512);}
      let best=null;
      for(const [name,id] of aliases){const score=dice(normalized,name);if(!best||score>best.confidence)best={id,label:display[id],confidence:score,matched:name};}
      return cacheSet(resolveCache,normalized,best&&best.confidence>=.48?best:null,512);
    }
    function resolveAll(value){
      const raw=String(value||"").trim();
      if(!raw)return [];
      if(resolveAllCache.has(raw))return resolveAllCache.get(raw);
      const rawParts=raw.split(/[\/,;|+]+/).map(s=>s.trim()).filter(Boolean);
      const byId=new Map();
      const addEntry=(hit,rank)=>{
        if(!hit)return;
        const posWeight=rank===0?1:rank===1?.68:.48;
        const w=posWeight*hit.confidence;
        const prev=byId.get(hit.id);
        if(!prev||w>prev.rawWeight)byId.set(hit.id,{id:hit.id,label:hit.label,confidence:hit.confidence,matched:hit.matched,rawWeight:w});
      };
      // Check whole string first if exact alias (e.g. "R&B", "Dance & DJ", "Rap & Hip-Hop")
      const wholeNorm=normalize(raw);
      if(aliases.has(wholeNorm)){
        addEntry(resolveOne(raw),0);
      }else{
        rawParts.forEach((part,idx)=>addEntry(resolveOne(part),idx));
        if(!byId.size){const fallback=resolveOne(raw);if(fallback)addEntry(fallback,0);}
      }
      const list=[...byId.values()].sort((a,b)=>b.rawWeight-a.rawWeight);
      const sum=list.reduce((acc,item)=>acc+item.rawWeight,0)||1;
      const out=Object.freeze(list.map(item=>Object.freeze({id:item.id,label:item.label,confidence:item.confidence,weight:item.rawWeight/sum})));
      return cacheSet(resolveAllCache,raw,out,512);
    }
    function resolve(value){
      const all=resolveAll(value);
      return all.length?all[0]:null;
    }
    function graphSimilarity(a,b){
      if(a===b)return 1;
      const direct=graph.get(a)?.get(b);if(Number.isFinite(direct))return direct;
      let best=0;
      for(const [middle,left] of graph.get(a)||[]){const right=graph.get(middle)?.get(b);if(Number.isFinite(right))best=Math.max(best,left*right*.88);}
      return best;
    }
    function pairSimilarity(a,b){
      const relation=graphSimilarity(a.id,b.id),certainty=Math.sqrt(a.confidence*b.confidence);
      return Math.max(.08,Math.min(1,relation*certainty));
    }
    function similarity(left,right){
      const leftRaw=String(left||"").trim(),rightRaw=String(right||"").trim();
      if(!leftRaw||!rightRaw)return 0;
      const cacheKey=leftRaw<rightRaw?`${leftRaw}\u0000${rightRaw}`:`${rightRaw}\u0000${leftRaw}`;
      if(similarityCache.has(cacheKey))return similarityCache.get(cacheKey);
      const aList=resolveAll(leftRaw),bList=resolveAll(rightRaw);
      if(!aList.length||!bList.length){
        const leftKey=normalize(leftRaw),rightKey=normalize(rightRaw);
        return cacheSet(similarityCache,cacheKey,.12*dice(leftKey,rightKey),8192);
      }
      if(aList.length===1&&bList.length===1){
        const a=aList[0],b=bList[0],relation=graphSimilarity(a.id,b.id),certainty=Math.sqrt(a.confidence*b.confidence);
        const fallbackDice=certainty<.999?dice(normalize(leftRaw),normalize(rightRaw)):0;
        return cacheSet(similarityCache,cacheKey,Math.max(.08,Math.min(1,relation*certainty+(1-certainty)*fallbackDice*.38)),8192);
      }
      let aToB=0,bToA=0;
      for(const a of aList){
        let best=0;
        for(const b of bList){const s=pairSimilarity(a,b);if(s>best)best=s;}
        aToB+=best*a.weight;
      }
      for(const b of bList){
        let best=0;
        for(const a of aList){const s=pairSimilarity(a,b);if(s>best)best=s;}
        bToA+=best*b.weight;
      }
      return cacheSet(similarityCache,cacheKey,Math.max(.08,Math.min(1,(aToB+bToA)*.5)),8192);
    }
    function relatedScore(map,genre){
      if(!map||!genre)return 0;
      const gKey=String(genre);
      let entry=relatedMemo.get(map);
      if(!entry){
        let max=1;
        const pairs=[];
        for(const [k,v] of Object.entries(map)){
          const num=Number(v)||0,abs=Math.abs(num);
          if(abs>max)max=abs;
          if(num!==0)pairs.push([k,num]);
        }
        entry={max,pairs,cache:new Map()};
        relatedMemo.set(map,entry);
      }
      if(entry.cache.has(gKey))return entry.cache.get(gKey);
      let weighted=0,weight=0;
      for(let i=0;i<entry.pairs.length;i++){
        const [candidate,value]=entry.pairs[i];
        const relation=similarity(candidate,gKey);
        if(relation<.18)continue;
        weighted+=value*relation;weight+=relation;
      }
      const res=Math.max(-1,Math.min(1,weight?weighted/(entry.max*Math.max(1,Math.sqrt(weight))):0));
      if(entry.cache.size<512)entry.cache.set(gKey,res);
      return res;
    }
    return Object.freeze({version:"2.0.0",source:"offline-static",families,resolve,resolveAll,similarity,relatedScore});
  })();
