// GENERATED from src/minigame/minigame.ts by scripts/build-frontend.mjs. Edit the TypeScript, then rebuild.
// Homerun Derby mini-game (docs: AGENTS.md "Home Run Derby"). Browser TypeScript: type-checked by
// `npm run typecheck` in netlify/functions and built into assets/minigame.js by
// scripts/build-frontend.mjs. Its styles are assets/minigame.css. The page (index.html) supplies
// MINI_GAME_TEAMS and APP_CONTEXT (see globals.d.ts) and opens it through window.openMiniGame.
(function(){
                                                                                                                         
                                                                       
                          
                    
                  
                   
                    
                       
                           
                       
                          
   
                                            
  /** Where the swing meter's zones and cursor were when the last swing landed. */
                                                                                                                                         
                                                                                                    
                                                                  
  /** The batter and the defense on the field, by player name (null: an unlabeled default player). */
                                                                                   
                                                                                                                 
                                        
                                       

  // The game's screen. It is added to the page here, so index.html only carries the launcher. It
  // goes before the toast container: both sit at z-index 9999, so the later one is on top, and
  // score alerts must still show while the game is open.
  const mgOverlayHtml = `
<div id="mgOverlay">
  <div class="mg-head">
    <div class="mg-title">⚾ HOME RUN DERBY</div>
    <button id="mgPauseBtn" onclick="mgTogglePause()" aria-label="Pause game" title="Pause game" hidden>⏸</button>
    <button id="mgMuteBtn" onclick="mgToggleMute()" aria-label="Toggle sound" title="Toggle sound">🔊</button>
    <button onclick="closeMiniGame()" aria-label="Close">✕</button>
  </div>
  <div id="mgContent"></div>
</div>`;
  const mgToasts = document.getElementById('toast-container');
  if (mgToasts) mgToasts.insertAdjacentHTML('beforebegin', mgOverlayHtml);
  else document.body.insertAdjacentHTML('beforeend', mgOverlayHtml);

  // ==== MINI GAME ====
  // Roster comes from the team picked on the batter screen (MINI_GAME_TEAMS, set by applyMiniGame;
  // the first is this team + season); each player carries her jersey number, sprite look
  // (tone/hair), and handedness. The pick is kept by key so a refresh that reorders the list
  // doesn't swap teams mid-game.
  let mgTeamKey = '';
  const mgTeam = () => MINI_GAME_TEAMS.find(t => t.key === mgTeamKey) || MINI_GAME_TEAMS[0] || { roster:[] };
  const mgRoster = () => mgTeam().roster.map(p => p.name);
  const mgRosterEntry = (name               ) => mgTeam().roster.find(p => p.name === name) || null;
  const mgNumber = (name        ) => { const n = mgRosterEntry(name)?.number; return n === 0 || n ? n : null; };
  const MG_PITCH_DURATION_MS = 704;   // = old level-3 speed (1100 * 0.8^2): start where round 3 used to feel
  const MG_MAX_STRIKES = 3;
  const MG_MAX_OUTS = 3;
  const MG_HR_WINDOW_MS = 85;
  const MG_CONTACT_WINDOW_MS = 230;

  // Pitch speed ramps 20% faster each level (compounding) — except every 5th level (5, 10, 15, …),
  // which resets back to the level-1 pace so the ramp doesn't run away.
  function mgLevelPitchDuration(lvl        , prevDuration        ){
    return lvl % 5 === 0 ? MG_PITCH_DURATION_MS : Math.round(prevDuration * 0.8);
  }

  const mgFooter = document.getElementById('mgFooter');
  const mgOverlay = document.getElementById('mgOverlay') ;
  const mgContent = document.getElementById('mgContent') ;

  let mgState          = 'name';
  let mgPlayerName = '';
  let mgBatter = '';
  let mgOuts = 0;
  let mgHomeRuns = 0;
  let mgStrikes = 0;
  let mgStreak = 0;   // consecutive-HR streak; >=5 == flame mode (derived, not a separate flag)
  let mgLevel = 1;                              // bumps every 5 HR; each level pitches 20% faster
  let mgPitchDuration = MG_PITCH_DURATION_MS;   // level max (fastest) travel time; shrinks as level rises. Each pitch is this..+35%
  let mgTimers          = [];
  let mgPitchStartTs = 0;
  let mgPlateTs = 0;
  let mgPaused = false;
  let mgPausedState                 = null;
  let mgPausedAnimations              = [];
  let mgResumePitchState                 = null;
  let mgFlashKind                   = null;
  let mgActiveBonus = 1;
  let mgLastResult                    = null;
  let mgFrozenMeter                       = null;

  // ---- sound (synthesized 8-bit blips via Web Audio; no asset files) ----
  let mgAudioCtx                      = null;
  let mgMuted = localStorage.getItem('mgMuted') === '1';
  // Keep the recorded pitch sounds alive and preloaded. Creating a new Audio element at
  // release time was unreliable on slower/mobile connections, especially for changeup.wav.
  const mgRecordedAudio = {
    fastball: new Audio('assets/fastball.wav'),
    changeup: new Audio('assets/changeup.wav'),
    robbed: new Audio('assets/robbed.wav')
  };
  Object.values(mgRecordedAudio).forEach(el => {
    el.preload = 'auto';
    (el                                                ).playsInline = true;
    el.load();
  });
  ['happy-dumpling.png', 'sad-dumpling.png'].forEach(file => {
    const img = new Image();
    img.src = `assets/${file}`;
  });
  function mgAudio(){
    if (mgMuted) return null;
    if (mgAudioCtx?.state === 'closed') mgAudioCtx = null;
    if (!mgAudioCtx){
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { mgAudioCtx = new AC({ latencyHint: 'interactive' }); }
      catch { try { mgAudioCtx = new AC(); } catch { return null; } }
    }
    if (mgAudioCtx.state !== 'running') mgAudioCtx.resume().catch(()=>{});
    return mgAudioCtx;
  }
  function mgWithAudio(fn                             ){
    const ctx = mgAudio();
    if (!ctx) return;
    if (ctx.state === 'running') fn(ctx);
    else ctx.resume().then(() => { if (!mgMuted && ctx.state === 'running') fn(ctx); }).catch(()=>{});
  }
  // Call from a user gesture and play a silent sample to unlock Web Audio on mobile browsers.
  function mgPrimeAudio(){
    mgWithAudio(ctx => {
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      src.connect(ctx.destination);
      src.start();
    });
  }
  function mgTone(freq        , start        , dur        , type                 , gain         , slideTo         ){
    mgWithAudio(ctx => {
      const t0 = ctx.currentTime + start;
      const osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = type || 'square';
      osc.frequency.setValueAtTime(freq, t0);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(gain || 0.14, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g); g.connect(ctx.destination);
      osc.start(t0); osc.stop(t0 + dur + 0.03);
    });
  }
  function mgNoise(start        , dur        , gain         , filterFreq         , filterType                   ){
    mgWithAudio(ctx => {
      const t0 = ctx.currentTime + start;
      const n = Math.max(1, Math.floor(ctx.sampleRate * dur));
      const buf = ctx.createBuffer(1, n, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < n; i++) data[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource(); src.buffer = buf;
      const g = ctx.createGain();
      g.gain.setValueAtTime(gain || 0.15, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      let node            = src;
      if (filterFreq){
        const f = ctx.createBiquadFilter(); f.type = filterType || 'bandpass'; f.frequency.value = filterFreq;
        src.connect(f); node = f;
      }
      node.connect(g); g.connect(ctx.destination);
      src.start(t0); src.stop(t0 + dur + 0.03);
    });
  }
  const mgSfx = {
    beep(go         ){ mgTone(go ? 880 : 440, 0, 0.12, 'square', 0.13); },
    crack(){ mgNoise(0, 0.06, 0.32, 1900, 'bandpass'); mgTone(430, 0, 0.05, 'square', 0.18, 170); },
    whiff(){ mgNoise(0, 0.16, 0.12, 1100, 'lowpass'); mgTone(300, 0, 0.16, 'sawtooth', 0.05, 110); },
    homer(){ [523, 659, 784, 1047].forEach((f, i) => mgTone(f, i * 0.10, 0.20, 'square', 0.15)); mgNoise(0.08, 0.9, 0.09, 1000, 'bandpass'); },
    // crowd roar: overlapping noise bursts swelling for ~1.4s + a couple of celebratory whistles
    cheer(){ for (let i = 0; i < 7; i++) mgNoise(i * 0.16, 0.55, 0.085, 850 + Math.random() * 700, 'bandpass'); [659, 784, 988].forEach((f, i) => mgTone(f, 0.2 + i * 0.13, 0.45, 'sine', 0.05, f * 1.3)); },
    out(){ [330, 247].forEach((f, i) => mgTone(f, i * 0.15, 0.22, 'triangle', 0.13)); },
    robbed(){
      if (mgMuted) return;
      const el = mgRecordedAudio.robbed;
      el.pause();
      try { el.currentTime = 0; } catch {}
      el.volume = 1;
      if (el.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) el.load();
      el.play().catch(() => {});
    },
    strikeout(){ [392, 294, 196].forEach((f, i) => mgTone(f, i * 0.13, 0.22, 'sawtooth', 0.12)); },
    levelup(){ [523, 659, 784, 1047, 1319].forEach((f, i) => mgTone(f, i * 0.09, 0.18, 'square', 0.13)); },
    // pitch: real recorded fastball/changeup whooshes (assets/fastball.wav, assets/changeup.wav),
    // stretched to roughly span the ball's actual flight time so they stay recognizable
    // pitch-to-pitch even as the pitch speed ramps up across levels.
    pitch(isChangeup         , durSec        ){
      if (mgMuted) return;
      const el = isChangeup ? mgRecordedAudio.changeup : mgRecordedAudio.fastball;
      el.pause();
      try { el.currentTime = 0; } catch {}
      el.volume = 1;
      const naturalDur = isChangeup ? 1.88 : 1.51;
      el.playbackRate = Math.min(2, Math.max(0.5, naturalDur / durSec));
      if (el.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) el.load();
      el.play().catch(() => {});
    }
  };

  // ---- theme music (looping, plays only on the startup screens: name + select) ----
  let mgTheme                          = null;
  function mgPlayTheme(){
    if (mgMuted) return;
    if (!mgTheme){
      mgTheme = new Audio('assets/minigame-theme.mp3');
      mgTheme.loop = true;
      mgTheme.volume = 0.5;
    }
    mgTheme.play().catch(() => {});   // resolves once a user gesture has occurred (opening the game)
  }
  function mgStopTheme(){
    if (mgTheme){ mgTheme.pause(); try { mgTheme.currentTime = 0; } catch {} }
  }

  // ---- fire mode loop (looping crackle while a 5+ HR streak is active) ----
  let mgFireLoop                          = null;
  function mgPlayFireLoop(){
    if (mgMuted) return;
    if (!mgFireLoop){
      mgFireLoop = new Audio('assets/fireball.mp3');
      mgFireLoop.loop = true;
      mgFireLoop.volume = 0.5;
    }
    mgFireLoop.play().catch(() => {});
  }
  function mgStopFireLoop(){
    if (mgFireLoop){ mgFireLoop.pause(); try { mgFireLoop.currentTime = 0; } catch {} }
  }

  function mgClearTimers(){
    mgTimers.forEach(timer => {
      if (timer && typeof timer === 'object' && 'id' in timer) clearTimeout(timer.id);
      else { clearTimeout(timer); clearInterval(timer); }
    });
    mgTimers = [];
  }

  const MG_PLAY_STATES = new Set         (['countdown','bonus','pitch','flash','levelup']);
  function mgUpdatePauseButton(){
    const btn = document.getElementById('mgPauseBtn');
    if (!btn) return;
    btn.hidden = !MG_PLAY_STATES.has(mgState);
    btn.textContent = mgPaused ? '▶' : '⏸';
    btn.setAttribute('aria-label', mgPaused ? 'Resume game' : 'Pause game');
    btn.title = mgPaused ? 'Resume game' : 'Pause game';
  }

  window.mgTogglePause = function(){
    if (!MG_PLAY_STATES.has(mgState)) return;
    mgPaused = !mgPaused;
    mgOverlay.classList.toggle('mg-paused', mgPaused);
    if (mgPaused){
      mgPausedState = mgState;
      mgClearTimers();
      mgPausedAnimations = mgOverlay.getAnimations().filter(a => a.playState === 'running');
      mgPausedAnimations.forEach(a => a.pause());
      Object.values(mgRecordedAudio).forEach(a => a.pause());
      if (mgAudioCtx?.state === 'running') mgAudioCtx.suspend().catch(()=>{});
      if (mgFireLoop) mgFireLoop.pause();
    } else {
      mgPausedAnimations.forEach(a => { try { a.cancel(); } catch {} });
      mgPausedAnimations = [];
      if (!mgMuted && mgAudioCtx?.state === 'suspended') mgAudioCtx.resume().catch(()=>{});
      if (mgStreak >= 5) mgPlayFireLoop();
      if (mgPausedState === 'flash'){
        if (mgOuts >= MG_MAX_OUTS) mgSetState('turnResult');
        else if ((Math.floor(mgHomeRuns / 5) + 1) > mgLevel){
          mgLevel = Math.floor(mgHomeRuns / 5) + 1;
          mgPitchDuration = mgLevelPitchDuration(mgLevel, mgPitchDuration);
          mgQueueFreshPitchAfterCountdown();
        }
        else if (mgActiveBonus > 1 && (mgFlashKind === 'strike' || mgFlashKind === 'robbed')){
          mgResumePitchState = 'pitch';
          mgSetState('countdown');
        } else mgQueueFreshPitchAfterCountdown();
      } else if (mgPausedState === 'levelup'){
        mgPitchDuration = mgLevelPitchDuration(mgLevel, mgPitchDuration);
        mgQueueFreshPitchAfterCountdown();
      } else {
        // Discard the interrupted pitch and give the player a fresh countdown. Do not
        // reroll mgActiveBonus when a Golden Dumpling pitch was already selected.
        if (mgPausedState !== 'countdown' && !mgResumePitchState) mgResumePitchState = 'pitch';
        mgSetState('countdown');
      }
      mgPausedState = null;
      return;
    }
    mgUpdatePauseButton();
  };

  function mgSetState(next         , payload                                                    ){
    mgClearTimers();
    mgState = next;
    if (!MG_PLAY_STATES.has(next) && mgPaused){
      mgPaused = false;
      mgOverlay.classList.remove('mg-paused');
    }
    mgUpdatePauseButton();
    if (next === 'name' || next === 'select') mgPlayTheme(); else mgStopTheme();
    if (mgStreak >= 5) mgPlayFireLoop(); else mgStopFireLoop();
    mgContent.classList.toggle('mg-startup', next === 'name' || next === 'select');
    if (next === 'name') mgRenderName();
    else if (next === 'select') mgRenderSelect();
    else if (next === 'countdown') mgRenderCountdown();
    else if (next === 'bonus') mgRenderBonus();
    else if (next === 'pitch') mgRenderPitch();
    else if (next === 'flash') mgRenderFlash(payload                );
    else if (next === 'levelup') mgRenderLevelUp(payload                  );
    else if (next === 'turnResult') mgRenderTurnResult();
    else if (next === 'highscores') mgRenderHighscores(payload                     );
  }

  function mgEsc(s        ){
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
  }

  // ---- title wordmark + girl-batter sprite (Wicked red/gold) ----
  function mgTitleHtml(small         ){
    const word = String(APP_CONTEXT.teamShortName || APP_CONTEXT.teamName || '').trim().split(/\s+/)[0] || 'Team';
    const fit = `font-size:min(${small ? 24 : 40}px,${Math.floor(86 / word.length)}vw)`;
    return `
      <div class="mg-title-stars">★ ★ ★ ★ ★ ★ ★</div>
      <div class="mg-title-wrap">
        <div class="mg-tw${small ? ' mg-tw-sm' : ''}" style="${fit}">${mgEsc(word.toUpperCase())}</div>
        <div class="mg-ts${small ? ' mg-ts-sm' : ''}">HOME RUN DERBY</div>
        ${small ? '' : `<div><span class="mg-tbanner"><span>Go ${mgEsc(word)}!</span></span></div>`}
      </div>`;
  }
  function mgTitleBatterHtml(){
    return `<div class="mgb-batter"><div class="mgb-pony"></div><div class="mgb-helmet"></div><div class="mgb-brim"></div><div class="mgb-bat"></div><div class="mgb-armback"></div><div class="mgb-body"></div><div class="mgb-armfront"></div><div class="mgb-head"></div><div class="mgb-eye"></div><div class="mgb-legL"></div><div class="mgb-legR"></div><div class="mgb-shoeL"></div><div class="mgb-shoeR"></div></div>`;
  }

  // ---- name ----
  function mgRenderName(){
    const last = localStorage.getItem('mgLastName') || '';
    mgContent.innerHTML = `
      ${mgTitleHtml(false)}
      <input id="mgNameInput" class="mg-name-input" maxlength="20" placeholder="ENTER YOUR NAME" value="${mgEsc(last)}" style="margin-top:18px;">
      <button class="mg-btn" id="mgNameGo">CONTINUE ▶</button>
    `;
    const input = document.getElementById('mgNameInput')                    ;
    const go = document.getElementById('mgNameGo') ;
    const submit = () => {
      const v = input.value.trim() || 'Player';
      mgPlayerName = v;
      localStorage.setItem('mgLastName', v);
      mgSetState('select');
    };
    go.onclick = submit;
    input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
    setTimeout(() => input.focus(), 30);
  }

  // ---- select ----
  // With more than one team, an arcade-style ◀ TEAM ▶ picker sits above the roster: this team +
  // season first, then each completed season (gold plate + gold roster cards).
  function mgTeamPickerHtml(){
    if (MINI_GAME_TEAMS.length < 2) return '';
    const team = mgTeam(), idx = MINI_GAME_TEAMS.indexOf(team);
    return `
      <div class="mg-team-label">SELECT TEAM</div>
      <div class="mg-team-picker">
        <button class="mg-team-arrow" data-step="-1" aria-label="Previous team">◀</button>
        <div class="mg-team-plate${team.past ? ' mg-past' : ''}" aria-live="polite">
          <span class="mg-team-name">${mgEsc(team.teamName.toUpperCase())}</span>
          <span class="mg-team-season">${mgEsc(team.seasonName.toUpperCase())}</span>
        </div>
        <button class="mg-team-arrow" data-step="1" aria-label="Next team">▶</button>
      </div>
      <div class="mg-team-dots" aria-hidden="true">${MINI_GAME_TEAMS.map((_, i) => `<span class="mg-team-dot${i === idx ? ' on' : ''}"></span>`).join('')}</div>`;
  }
  function mgRenderSelect(focusStep         ){
    const past = mgTeam().past;
    mgContent.innerHTML = `
      ${mgTitleHtml(true)}
      ${mgTeamPickerHtml()}
      <div class="mg-screen-title" style="margin-top:14px;">${past ? 'PICK A LEGEND' : 'PICK YOUR BATTER'}</div>
      <div class="mg-roster-grid">
        ${mgRoster().map(n => `<button class="mg-roster-btn${past ? ' mg-past' : ''}" data-name="${mgEsc(n)}"><span class="mg-roster-sprite">${mgFielderSpriteHtml(n)}</span><span class="mg-roster-name">${mgEsc(n)}${mgNumber(n) != null ? `<br>#${mgNumber(n)}` : ''}</span></button>`).join('')}
      </div>
      <button class="mg-link" id="mgHsLink"><svg class="trophy-icon place-1" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M6 2h12v6c0 3.87-2.69 7-6 7s-6-3.13-6-7V2Z"/><path fill="currentColor" stroke="none" d="M6 4H1v3c0 3.31 2.69 6 6 6v-2a4 4 0 0 1-4-4V6h3V4Zm12 0v2h3v1a4 4 0 0 1-4 4v2c3.31 0 6-2.69 6-6V4h-5Z"/><path fill="currentColor" stroke="none" d="M10 14h4v5h-4zM7 18h10v2H7zM5 20h14v2H5z"/></svg> HIGH SCORES</button>
    `;
    mgContent.querySelectorAll                   ('.mg-roster-btn').forEach(btn => {
      btn.onclick = () => {
        mgPrimeAudio();
        mgBatter = btn.dataset.name ?? '';
        mgOuts = 0; mgHomeRuns = 0; mgStrikes = 0; mgStreak = 0;
        mgActiveBonus = 1;
        mgFrozenMeter = null;
        mgLevel = 1; mgPitchDuration = MG_PITCH_DURATION_MS;
        mgAssignSkins();                     // batter uses her own tone; fielders are random teammates
        mgSetState('countdown');
      };
    });
    document.getElementById('mgHsLink') .onclick = () => mgSetState('highscores', null);
    mgContent.querySelectorAll                   ('.mg-team-arrow').forEach(btn => {
      btn.onclick = () => {
        const n = MINI_GAME_TEAMS.length, step = Number(btn.dataset.step);
        const i = (MINI_GAME_TEAMS.indexOf(mgTeam()) + step + n) % n;
        mgTeamKey = MINI_GAME_TEAMS[i].key;
        mgRenderSelect(step);                 // keep keyboard focus on the arrow just pressed
      };
    });
    if (focusStep) mgContent.querySelector             (`.mg-team-arrow[data-step="${focusStep}"]`)?.focus();
  }

  // ---- pixel sprites (8-bit girls in red/white/black; char-grid maps -> crisp SVG rects) ----
  // '.'=transparent k=outline R=red r=dark-red W=white H=black s=skin S=blush/shade
  // p=hair q=hair-outline B=bat b=bat-dark M=mitt o=softball g=fielding-mask silver
  const MG_SPR_PAL          = {
    k:'#141418', R:'#d32830', r:'#8f1620', W:'#f5f5f8', H:'#1c1c22',
    s:'#f6c9a0', S:'#e0a878', p:'#6f4a26', q:'#141418', B:'#e3c07a', b:'#a67c3e',
    M:'#a5692f', o:'#f6e02c', g:'#b7bcc8',
  };
  // Per-player appearance: skin tone, hair color, and batting/fielding handedness. Rendered as a
  // per-sprite palette override (skin s/S, hair p + its outline q) plus an L/R sprite choice.
  const MG_TONES                                                 = {
    light: { s: '#f6c9a0', S: '#e0a878' },
    tan:   { s: '#e2a877', S: '#cb8b58' },
    brown: { s: '#b87a4d', S: '#9c6238' },
  };
  const MG_HAIRS                                                 = {                       // p = fill, q = outline (a darker shade of the hair)
    brown: { p: '#6f4a26', q: '#141418' },
    blond: { p: '#d0a63f', q: '#b58f38' },
    black: { p: '#241d18', q: '#141418' },
    red:   { p: '#b8283a', q: '#7d1826' },
  };
  const MG_DEFAULT_LOOK       = { tone: 'light', hair: 'brown', batsL: false, fieldsL: false };
  const mgPlayer = (name               )       => {
    const p = mgRosterEntry(name);
    return p ? { tone:p.tone || 'light', hair:p.hair || 'brown', batsL:!!p.batsL, fieldsL:!!p.fieldsL } : MG_DEFAULT_LOOK;
  };
  // {s,S,p,q} palette override for a girl's skin + hair.
  function mgLook(name               )          {
    const pl = mgPlayer(name), t = MG_TONES[pl.tone] || MG_TONES.light, h = MG_HAIRS[pl.hair] || MG_HAIRS.brown;
    return { s: t.s, S: t.S, p: h.p, q: h.q };
  }
  // Batter: viewed from behind home plate, standing SIDEWAYS in the box — chest toward the
  // plate (profile facing screen-right: helmet brim + eye on the plate side, ponytail + white
  // scrunchie off the back, white "1" on the jersey back edge). Left/front foot up-screen
  // toward the pitcher, right/back foot low toward the catcher. 3 swing frames — the
  // head/torso/legs are identical across frames, only arms + bat move, so the swap is jitter-free.
  const MG_HITTER_F1 = [   // READY — bat loaded UP over the back shoulder, barrel high past the
    "............BB................",   // helmet (drawn in front); front shoe points at the plate
    "............kBBkk.............",
    "...........kRRBBRk............",
    "..........kRRRRBBRk...........",
    "..........kRRRRRBBRk..........",
    ".........ppksssksBB...........",
    ".........WWkssssk.BB..........",
    ".........ppkRRRRRk.bb.........",
    "..........pkRRRRRkss..........",
    "...........kRWRRRkssb.........",
    "...........kRWRRRk............",
    "...........kRWRRRk............",
    "...........kRRRRRk............",
    "...........kHHHHHk............",
    "...........kWWWWWk............",
    "...........kWk.kWk............",
    "...........kRk.kWk............",
    "...........kHHkkWk............",
    "...............kRk............",
    "...............kHHHk..........",
  ];
  const MG_HITTER_F2 = [   // CONTACT — bat swung level through the zone, over the plate (slim build)
    "..............................",
    "............kkkkk.............",
    "...........kRRRRRk............",
    "..........kRRRRRRRk...........",
    "..........kRRRRRRRRk..........",
    ".........ppksssksk............",
    ".........WWkssssk.............",
    ".........ppkRRRRRk............",
    "..........pkRRRRRk............",
    "...........kRWRRRksssbbBBBBBBB",
    "...........kRWRRRksssbbBBBBBBB",
    "...........kRWRRRk............",
    "...........kRRRRRk............",
    "...........kHHHHHk............",
    "...........kWWWWWk............",
    "...........kWk.kWk............",
    "...........kRk.kWk............",
    "...........kHHkkWk............",
    "...............kRk............",
    "...............kHHHk..........",
  ];
  const MG_HITTER_F3 = [   // FOLLOW-THROUGH — bat wrapped past vertical, over her head (slim build)
    "..............BB..............",
    "............kkkBB.............",
    "...........kRRRRBB............",
    "..........kRRRRRRBB...........",
    "..........kRRRRRRRbb..........",
    ".........ppksssksk.ss.........",
    ".........WWkssssk.ss..........",
    ".........ppkRRRRRk............",
    "..........pkRRRRRk............",
    "...........kRWRRRk............",
    "...........kRWRRRk............",
    "...........kRWRRRk............",
    "...........kRRRRRk............",
    "...........kHHHHHk............",
    "...........kWWWWWk............",
    "...........kWk.kWk............",
    "...........kRk.kWk............",
    "...........kHHkkWk............",
    "...............kRk............",
    "...............kHHHk..........",
  ];
  // Left-handed batters stand on the other side of the plate with mirrored sprites —
  // per-row string reversal gives an exact mirror of the righty frames.
  const mgIsLefty = () => mgPlayer(mgBatter).batsL;   // batting handedness (per the roster)
  const mgMirror = (map          ) => map.map(row => [...row].reverse().join(''));
  const MG_HITTER_L1 = mgMirror(MG_HITTER_F1);
  const MG_HITTER_L2 = mgMirror(MG_HITTER_F2);
  const MG_HITTER_L3 = mgMirror(MG_HITTER_F3);
  // Pitcher/fielder: front view (facing home plate), pigtails, empty mitt raised.
  // No cap — hair on top with a silver fielding mask over the face (eyes show through the
  // opening; the lower g bar is the cage wire across the mouth). Rounder/narrower face
  // (6px, eyes still at cols 6 & 9) and a slimmed jersey to match the batter's build.
  const MG_FIELDER = [
    "......qqqq.........",
    ".....qppppq........",
    "....qppppppq.......",
    "...kggggggggk......",
    "..ppgppppppgpp.....",
    "..ppgskssksgpp.....",
    "..ppgskssksgpp.....",
    "..RRgSskksSgRR.....",
    "..ppggggggggpp.....",
    "..ppgssssssgpp.kMMk.",
    ".RRRkRRRRRRk..kMMMk.",
    ".ssRkRWWWWRksskMMMk.",
    "....kRRRRRRk..kMMk..",
    "....kHHHHHHk........",
    "....kWWWWWWk........",
    "...kWWk..kWWk.......",
    "...kWWk..kWWk.......",
    "..kWWk....kWWk......",
    "..kRRk....kRRk......",
    ".kHHHk....kHHHk.....",
  ];
  // Left-handed fielders: exact horizontal mirror (glove hand + throwing arm swap sides). Pad the
  // ragged rows to a uniform width first so the flip stays column-aligned.
  const mgMirrorPad = (map          ) => { const w = Math.max(...map.map(r => r.length)); return map.map(r => [...r.padEnd(w, '.')].reverse().join('')); };
  const MG_FIELDER_L = mgMirrorPad(MG_FIELDER);
  // Field lineup for this game: the batter is the girl you picked; the pitcher + 3 outfielders are
  // random teammates. Stored as names so mgFieldScene renders each in her own look + handedness.
  let mgSkins               = null;
  function mgAssignSkins()        {
    // On level-up, draw from teammates who are not already on the field so all four
    // defensive players visibly change. There are enough roster spots to do this.
    const current = mgSkins ? new Set([mgSkins.pitcher, ...mgSkins.of]) : new Set();
    let others = mgRoster().filter(n => n !== mgBatter && !current.has(n));
    if (others.length < 4) others = mgRoster().filter(n => n !== mgBatter);
    for (let i = others.length - 1; i > 0; i--){ const j = Math.floor(Math.random() * (i + 1)); [others[i], others[j]] = [others[j], others[i]]; }
    // Small rosters: repeat teammates to fill the four defensive spots; a roster of one fields
    // unlabeled default players (null).
    const pick = (i        ) => others.length ? others[i % others.length] : null;
    mgSkins = { batter: mgBatter, pitcher: pick(0), of: [pick(1), pick(2), pick(3)] };
    return mgSkins;
  }
  // `ov` = optional {s,S,p,q} palette override (a girl's skin + hair) — see mgLook.
  function mgSpriteSvg(map          , cls         , ov          ){
    const h = map.length, w = Math.max(...map.map(r => r.length));
    let rects = '';
    for (let y = 0; y < h; y++){
      const row = map[y];
      for (let x = 0; x < row.length; x++){
        const ch = row[x], c = (ov && ov[ch]) || MG_SPR_PAL[ch];
        if (c) rects += `<rect x="${x}" y="${y}" width="1.02" height="1.02" fill="${c}"/>`;
      }
    }
    return `<svg class="${cls || ''}" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
  }
  function mgFielderSpriteHtml(name               ){
    const sprite = mgPlayer(name).fieldsL ? MG_FIELDER_L : MG_FIELDER;
    return mgSpriteSvg(sprite, '', mgLook(name));
  }
  function mgFielderHtml(name               ){
    return `${mgFielderSpriteHtml(name)}${name ? `<span class="mg-fielder-label">${mgEsc(name)}</span>` : ''}`;
  }

  // ---- field scene (shared markup builder for countdown/pitch/flash) ----
  function mgFieldScene(extra         ){
    const lefty = mgIsLefty();
    const bf = lefty ? [MG_HITTER_L1, MG_HITTER_L2, MG_HITTER_L3]
                     : [MG_HITTER_F1, MG_HITTER_F2, MG_HITTER_F3];
    const invalidDefense = !mgSkins || mgSkins.batter !== mgBatter ||
      [mgSkins?.pitcher, ...(mgSkins?.of || [])].includes(mgBatter);
    const sk = invalidDefense ? mgAssignSkins() : mgSkins ;
    const bLook = mgLook(sk.batter);
    return `
      <div class="mg-hud">
        <div class="mg-hud-counts">
          <div class="mg-hud-row"><span class="mg-hud-lbl">STR</span><span class="mg-dots str">${'●'.repeat(Math.min(mgStrikes, MG_MAX_STRIKES - 1))}${'○'.repeat((MG_MAX_STRIKES - 1) - Math.min(mgStrikes, MG_MAX_STRIKES - 1))}</span></div>
          <div class="mg-hud-row"><span class="mg-hud-lbl">OUT</span><span class="mg-dots">${Array.from({length: MG_MAX_OUTS}, (_, i) => `<span class="mg-out-dot" id="mgOutDot${i}">${i < mgOuts ? '●' : '○'}</span>`).join('')}</span></div>
        </div>
        <div class="mg-hud-name">${mgEsc(mgBatter)}</div>
        <div>HR:<span class="mg-hud-hr">${mgHomeRuns}</span></div>
      </div>
      <div class="mg-field" id="mgField">
        <svg class="mg-field-svg" viewBox="0 0 100 110" aria-hidden="true">
          <!-- outfield grass -->
          <rect x="0" y="0" width="100" height="110" fill="#3cb043"/>
          <!-- stands behind the fence (grey ends right at the wall top — fans sit against it) -->
          <path d="M0,0 H100 V18 Q50,9 0,18 Z" fill="#50505b"/>
          <path d="M0,0 H100 V18 Q50,9 0,18 Z" fill="none" stroke="#3c3c46" stroke-width=".4"/>
          <!-- outfield wall: a tall filled band from y=18 down to the field edge at y=25.7 -->
          <path d="M0,18 Q50,9 100,18 L100,25.7 Q50,16.7 0,25.7 Z" fill="#1d7a37"/>
          <path d="M0,25.7 Q50,16.7 100,25.7" fill="none" stroke="#14582a" stroke-width=".8"/>
          <!-- home-run boundary line across the TOP of the wall -->
          <path d="M0,18 Q50,9 100,18" fill="none" stroke="#ffd700" stroke-width="1.2"/>
          <!-- skinned dirt infield (diamond) + batter's-box dirt at home.
               Diamond shrunk vs the fence so the outfield reads at a realistic depth:
               2nd base sits at y=45, leaving real outfield grass before the wall. -->
          <polygon points="50,101 81,70 50,39 19,70" fill="#c87137"/>
          <circle cx="50" cy="95" r="12" fill="#c87137"/>
          <!-- foul lines (home through 1st and 3rd, out to the fence) -->
          <line x1="50" y1="95" x2="100" y2="45" stroke="#f5f5f0" stroke-width=".9"/>
          <line x1="50" y1="95" x2="0" y2="45" stroke="#f5f5f0" stroke-width=".9"/>
          <!-- basepath diamond (home -> 1st -> 2nd -> 3rd) -->
          <polygon points="50,95 75,70 50,45 25,70" fill="none" stroke="#f5f5f0" stroke-width="1"/>
          <!-- pitching circle + rubber (rubber ~half way home->2nd, like a real softball field) -->
          <circle cx="50" cy="70" r="7" fill="#d18a52" stroke="#f5f5f0" stroke-width=".5"/>
          <rect x="46.8" y="69.1" width="6.4" height="1.8" rx=".4" fill="#f5f5f0"/>
          <!-- bases at the diamond corners -->
          <rect x="73" y="68" width="4" height="4" fill="#fff" stroke="#cfcfcf" stroke-width=".3" transform="rotate(45 75 70)"/>
          <rect x="48" y="43" width="4" height="4" fill="#fff" stroke="#cfcfcf" stroke-width=".3" transform="rotate(45 50 45)"/>
          <rect x="23" y="68" width="4" height="4" fill="#fff" stroke="#cfcfcf" stroke-width=".3" transform="rotate(45 25 70)"/>
          <!-- home plate (pentagon, point toward the catcher) -->
          <polygon points="47.1,92.2 52.9,92.2 52.9,95 50,97.6 47.1,95" fill="#fff" stroke="#cfcfcf" stroke-width=".3"/>
        </svg>
        <div class="mg-stands" id="mgStands">${mgFansHtml()}</div>
        <div class="mg-outfielder mg-of-left" data-mg-x="23" data-mg-y="39">${mgFielderHtml(sk.of[0])}</div>
        <div class="mg-outfielder mg-of-center" data-mg-x="50" data-mg-y="31">${mgFielderHtml(sk.of[1])}</div>
        <div class="mg-outfielder mg-of-right" data-mg-x="77" data-mg-y="39">${mgFielderHtml(sk.of[2])}</div>
        <div class="mg-pitcher" id="mgPitcher">${mgFielderHtml(sk.pitcher)}</div>
        <div class="mg-batter${lefty ? ' mg-lefty' : ''}" id="mgBatterEl">${mgSpriteSvg(bf[0], 'mg-bframe mg-bf1', bLook)}${mgSpriteSvg(bf[1], 'mg-bframe mg-bf2', bLook)}${mgSpriteSvg(bf[2], 'mg-bframe mg-bf3', bLook)}<span class="mg-batter-label">${mgEsc(mgBatter)}${mgNumber(mgBatter) != null ? `<br>#${mgNumber(mgBatter)}` : ''}</span></div>
        <div class="mg-ball-shadow" id="mgBallShadow"${lefty ? ' style="left:52%"' : ''}></div>
        <div class="mg-ball${mgStreak >= 5 ? ' mg-ball-flame' : (mgStreak === 4 ? ' mg-ball-hot' : '')}" id="mgBall"${lefty ? ' style="left:52%"' : ''}></div>
        ${extra || ''}
      </div>
    `;
  }

  // Size the whole gameplay stack from the smaller of the available width and height.
  // The fixed HUD/button space is measured from the live DOM, so the field never forces
  // vertical or horizontal scrolling even on short landscape screens.
  function mgFitGameplay(){
    const field = document.getElementById('mgField');
    const hud = mgContent.querySelector             ('.mg-hud');
    const swing = mgContent.querySelector             ('.mg-swing-wrap');
    if (!field || !hud || !swing) return;
    const cs = getComputedStyle(mgContent);
    const innerW = mgContent.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const innerH = mgContent.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const outerH = (el             ) => {
      const s = getComputedStyle(el);
      return el.offsetHeight + parseFloat(s.marginTop) + parseFloat(s.marginBottom);
    };
    const fs = getComputedStyle(field);
    const fieldMargins = parseFloat(fs.marginTop) + parseFloat(fs.marginBottom);
    const fixedH = outerH(hud) + outerH(swing) + fieldMargins;
    const heightBoundW = Math.max(100, (innerH - fixedH) / 1.1);
    const width = Math.max(100, Math.min(innerW, heightBoundW));
    mgContent.style.setProperty('--mg-field-width', `${width.toFixed(1)}px`);
    mgContent.style.setProperty('--mg-scale', Math.max(0.55, Math.min(2.25, width / 420)).toFixed(3));
  }

  // crowd of simple pixel fans for the stands behind the fence. Generated ONCE and cached:
  // mgFieldScene re-renders on every state change (countdown/pitch/flash/…), and the same
  // crowd must stay seated pitch to pitch rather than reshuffling.
  let mgFansCache                = null;
  function mgFansHtml(){
    if (mgFansCache) return mgFansCache;
    const shirts = ['#c0392b','#2c3e8c','#e6e6e6','#f1c40f','#7d3cb0','#1f8b4c','#d35400','#16a0a0'];
    const skins = ['#f1c27d','#e0ac69','#c68642','#8d5524','#ffdbac'];
    let h = '';
    // packed rows on a jittered grid so the stands read as full bleachers, each column
    // seated down to the wall top (which curves: y=18(1-t+t²) in SVG units at x=100t,
    // over a 110-tall viewBox), converted to % of the .mg-stands div (24% of field)
    for (let xf = 1; xf <= 99.7; xf += 3.4){
      const t = xf / 100;
      const wallTopPct = 16.36 * (1 - t + t * t) / 24 * 100;
      for (let yf = 2; yf <= wallTopPct - 8; yf += 8.5){
        // clamp so the sprite (~1.5% wide, left-anchored) never clips past the right edge
        const x = Math.min(98.4, xf + (Math.random() - 0.5) * 2.4).toFixed(1);
        const y = (yf + (Math.random() - 0.5) * 3).toFixed(1);
        const fc = shirts[Math.floor(Math.random() * shirts.length)];
        const hc = skins[Math.floor(Math.random() * skins.length)];
        const d = Math.floor(Math.random() * 420);
        h += `<span class="mg-fan" style="left:${x}%;top:${y}%;--fc:${fc};--hc:${hc};animation-delay:${d}ms"></span>`;
      }
    }
    mgFansCache = h;
    return h;
  }

  function mgStartNextPitch(){
    mgActiveBonus = Math.random() < 0.10 ? 2 + Math.floor(Math.random() * 4) : 1;
    mgSetState(mgActiveBonus > 1 ? 'bonus' : 'pitch');
  }

  function mgQueueFreshPitchAfterCountdown(){
    mgActiveBonus = Math.random() < 0.10 ? 2 + Math.floor(Math.random() * 4) : 1;
    mgResumePitchState = mgActiveBonus > 1 ? 'bonus' : 'pitch';
    mgSetState('countdown');
  }

  function mgBonusWatcher(cls         , sad          ){
    if (mgActiveBonus <= 1) return '';
    return `<img class="mg-dumpling-watch${cls ? ` ${cls}` : ''}" id="mgBonusWatcher" src="assets/${sad ? 'sad' : 'happy'}-dumpling.png" alt="Golden dumpling bonus">`;
  }

  // Keep the timing information above the touch target so a phone player's thumb
  // never hides it. After a swing, preserve the cursor and zones exactly where they
  // were until the next ball is released; before the first pitch, show a dim preview.
  function mgSwingControlsHtml(live         ){
    const frozen = mgFrozenMeter;
    const meterStyle = frozen
      ? ` style="--contact-start:${frozen.contactStart};--contact-end:${frozen.contactEnd};--hr-start:${frozen.hrStart};--hr-end:${frozen.hrEnd};--perfect:${frozen.perfect}"`
      : '';
    const progressStyle = frozen ? ` style="width:${frozen.progress}%"` : '';
    const cursorStyle = frozen ? ` style="left:${frozen.progress}%"` : '';
    return `
      <div class="mg-swing-wrap">
        <div class="mg-timing-meter${!live && !frozen ? ' mg-timing-idle' : ''}" id="mgTimingMeter" aria-hidden="true"${meterStyle}>
          <div class="mg-timing-fill"${progressStyle}></div>
          <div class="mg-contact-zone"></div>
          <div class="mg-hr-zone"></div>
          <div class="mg-perfect-line"></div>
          <div class="mg-timing-cursor"${cursorStyle}></div>
        </div>
        <button class="mg-swing-btn" id="mgSwingBtn"${live ? '' : ' disabled'}><span class="mg-swing-label">SWING!</span></button>
      </div>
    `;
  }

  function mgCaptureTimingMeter(){
    const meter = document.getElementById('mgTimingMeter');
    const cursor = meter?.querySelector             ('.mg-timing-cursor');
    if (!meter || !cursor) return;
    const meterWidth = meter.clientWidth || 1;
    const cursorLeft = parseFloat(getComputedStyle(cursor).left) || 0;
    const prop = (name        ) => meter.style.getPropertyValue(name) || getComputedStyle(meter).getPropertyValue(name);
    mgFrozenMeter = {
      contactStart: prop('--contact-start').trim(),
      contactEnd: prop('--contact-end').trim(),
      hrStart: prop('--hr-start').trim(),
      hrEnd: prop('--hr-end').trim(),
      perfect: prop('--perfect').trim(),
      progress: Math.max(0, Math.min(100, cursorLeft / meterWidth * 100)).toFixed(3)
    };
  }

  // Announce the multiplier, then let the dumpling slide into its watching position
  // before the pitcher begins the delivery.
  function mgRenderBonus(){
    mgContent.innerHTML = mgFieldScene(`
      <div class="mg-bonus-intro" id="mgBonusIntro">
        <img src="assets/happy-dumpling.png" alt="Happy golden dumpling">
        <div class="mg-bonus-copy">
          <div class="mg-bonus-title">GOLDEN DUMPLING<br>BONUS</div>
          <div class="mg-bonus-mult">HOME RUN ×${mgActiveBonus}</div>
        </div>
      </div>
    `) + mgSwingControlsHtml(false);
    mgFitGameplay();
    mgTimers.push(setTimeout(() => document.getElementById('mgBonusIntro')?.classList.add('mg-to-corner'), 1500));
    mgTimers.push(setTimeout(() => mgSetState('pitch'), 2400));
  }

  // ---- countdown ----
  function mgRenderCountdown(){
    // show the SWING button right away, but disabled until the countdown finishes (the pitch state re-renders it enabled)
    mgContent.innerHTML = mgFieldScene(`
      <div class="mg-countdown-wrap"><div class="mg-countdown-num" id="mgCdNum">3</div></div>
    `) + mgSwingControlsHtml(false);
    mgFitGameplay();
    let n = 3;
    mgSfx.beep(false);
    const num = document.getElementById('mgCdNum') ;
    const tick = () => {
      n--;
      if (n <= 0){
        mgSfx.beep(true);
        if (mgResumePitchState){
          const nextState = mgResumePitchState;
          mgResumePitchState = null;
          mgSetState(nextState);
        } else {
          mgStartNextPitch();
        }
        return;
      }
      mgSfx.beep(false);
      num.textContent = String(n);
      num.classList.remove('mg-countdown-num'); void num.offsetWidth; num.classList.add('mg-countdown-num');
      mgTimers.push(setTimeout(tick, 700));
    };
    mgTimers.push(setTimeout(tick, 700));
  }

  // ---- pitch ----
  function mgRenderPitch(){
    mgContent.innerHTML = mgFieldScene(mgBonusWatcher()) + mgSwingControlsHtml(true);
    mgFitGameplay();
    const pitcher = document.getElementById('mgPitcher') ;
    const ball = document.getElementById('mgBall') ;
    const swingBtn = document.getElementById('mgSwingBtn') ;
    const timingMeter = document.getElementById('mgTimingMeter') ;
    // The pitch-throw animation below is set as an inline style (needed since pitchDur varies
    // per-pitch), which fully overrides the .mg-ball-flame class's animated flicker — combining
    // both into one inline `animation` value broke the animationstart event this function relies
    // on for swing-timer sync, so the flying fire pitch never visibly caught and the swing bar
    // never filled. Simplest fix: while it's in flight, show the same static "hot" look as a
    // streak of 4 instead of the animated flame, leaving the pitch-throw animation untouched.
    if (mgStreak >= 5){ ball.classList.remove('mg-ball-flame'); ball.classList.add('mg-ball-hot'); }

    // Each pitch varies in speed: the level max (mgPitchDuration) is the FASTEST, and an
    // individual pitch can be up to 35% slower (longer travel time). 70% fastball / 30%
    // changeup: a changeup travels at 65% of fastball speed (1/0.65 as long to the plate).
    const isChangeup = Math.random() < 0.30;
    const baseDur = Math.round(mgPitchDuration * (1 + Math.random() * 0.35));
    const pitchDur = isChangeup ? Math.round(baseDur / 0.65) : baseDur;
    // Extend the meter through the late-contact window so perfect timing sits inside
    // the track instead of at its endpoint. All positions remain faithful to the
    // millisecond windows used by mgResolveSwing, even as pitch speed changes.
    const meterDur = pitchDur + MG_CONTACT_WINDOW_MS;
    const meterPct = (ms        ) => `${(Math.max(0, Math.min(meterDur, ms)) / meterDur * 100).toFixed(3)}%`;
    const nextMeter = {
      contactStart: meterPct(pitchDur - MG_CONTACT_WINDOW_MS),
      contactEnd: meterPct(pitchDur + MG_CONTACT_WINDOW_MS),
      hrStart: meterPct(pitchDur - MG_HR_WINDOW_MS),
      hrEnd: meterPct(pitchDur + MG_HR_WINDOW_MS),
      perfect: meterPct(pitchDur)
    };

    pitcher.classList.add('mg-windup');
    mgPitchStartTs = performance.now();
    mgPlateTs = mgPitchStartTs + pitchDur;
    // Resync the plate time to when the ball animation actually starts painting. The gap
    // between scheduling and the first animation frame is larger on slower devices (e.g.
    // iPhone vs iPad); without this the visual ball lags the clock and taps read as "late".
    // Kick off the swing-timing meter in lockstep so 100% fill == the ball reaching the plate.
    ball.addEventListener('animationstart', () => {
      mgPitchStartTs = performance.now();
      mgPlateTs = mgPitchStartTs + pitchDur;
      timingMeter.style.setProperty('--meterdur', meterDur + 'ms');
      timingMeter.style.setProperty('--contact-start', nextMeter.contactStart);
      timingMeter.style.setProperty('--contact-end', nextMeter.contactEnd);
      timingMeter.style.setProperty('--hr-start', nextMeter.hrStart);
      timingMeter.style.setProperty('--hr-end', nextMeter.hrEnd);
      timingMeter.style.setProperty('--perfect', nextMeter.perfect);
      timingMeter.querySelector             ('.mg-timing-fill') .style.width = '';
      timingMeter.querySelector             ('.mg-timing-cursor') .style.left = '';
      mgFrozenMeter = null;
      timingMeter.classList.add('go');
      mgSfx.pitch(isChangeup, pitchDur / 1000);   // stretched to span the full flight to the plate
      if (mgStreak >= 5) mgPlayFireLoop();        // guarantee the crackle is audible from the release
    }, { once: true });
    // ball travels from the pitching circle (~64% height) down to home plate (~86%):
    const fieldH = document.getElementById('mgField') .clientHeight || 360;
    ball.style.setProperty('--pitchY', (fieldH * 0.22) + 'px');
    ball.style.animation = `mgPitchThrow ${pitchDur}ms linear forwards`;

    // Judge the swing on pointerdown (fires the instant the finger lands) rather than
    // click, which on iOS can fire later/more variably than on iPad and pushes taps "late".
    let swung = false;
    const doSwing = (ev        ) => {
      if (swung) return;
      swung = true;
      if (ev && ev.cancelable) ev.preventDefault();
      mgPrimeAudio();
      mgClearTimers();
      onMgSwing();
    };
    swingBtn.addEventListener('pointerdown', doSwing);
    swingBtn.addEventListener('click', doSwing); // fallback where pointer events are unavailable

    mgTimers.push(setTimeout(() => {
      mgResolveSwing(null);
    }, pitchDur + 280));
  }

  function onMgSwing(){
    const batterEl = document.getElementById('mgBatterEl');
    if (batterEl) batterEl.classList.add('mg-swung');
    mgResolveSwing(performance.now());
  }

  function mgResolveSwing(tapTs               ){
    mgCaptureTimingMeter();
    if (tapTs !== null){
      const delta = tapTs - mgPlateTs;
      const absDelta = Math.abs(delta);
      if (absDelta <= MG_HR_WINDOW_MS){
        const nextStreak = mgStreak + 1;
        const flameActive = nextStreak >= 5;
        if (!flameActive && Math.random() < 1 / 10){
          mgSetState('flash', { kind: 'robbed', delta, bonus: mgActiveBonus });
        } else {
          const bonusPending = mgActiveBonus > 1;
          if (!bonusPending) mgHomeRuns++;
          mgStrikes = 0;
          mgStreak = nextStreak;
          let erasedOutIdx = -1;
          if (flameActive && mgOuts > 0){
            erasedOutIdx = mgOuts - 1;   // rightmost currently-filled dot, 0-based
            // mgOuts itself isn't decremented until the HR actually lands (see mgRenderFlash) —
            // the out shouldn't visibly (or actually) clear while the ball is still in the air.
          }
          let streakMsg = '';
          if (mgStreak === 4) streakMsg = "YOU'RE HEATING UP!";
          else if (mgStreak === 5) streakMsg = 'ON FIRE!';
          mgSetState('flash', { kind: 'homer', delta, bonus: mgActiveBonus, bonusPending, streakMsg, erasedOutIdx });
        }
        return;
      }
      if (absDelta <= MG_CONTACT_WINDOW_MS){
        mgOuts++; mgStrikes = 0; mgStreak = 0;
        mgSetState('flash', { kind: 'out', delta, bonus: mgActiveBonus });
        return;
      }
    }
    const swung = tapTs !== null;   // a real (mistimed) swing vs. letting the pitch go by
    mgStrikes++;
    mgStreak = 0;
    if (mgStrikes < MG_MAX_STRIKES){
      mgSetState('flash', { kind: 'strike', strikeNum: mgStrikes, swung, bonus: mgActiveBonus });
    } else {
      mgOuts++; mgStrikes = 0;
      mgSetState('flash', { kind: 'strikeout', swung, bonus: mgActiveBonus });
    }
  }

  // ---- flash ----
  function mgPixelBurstHtml(){
    let h = '';
    for (let i = 0; i < 14; i++) h += '<div class="mg-pixel-spark"></div>';
    return h;
  }

  // Send the nearest defender to the batted ball. Infield contact is fielded by the
  // pitcher; an outfielder catches every other playable ball. On home runs the closest
  // outfielder follows the flight only as far as the curved yellow fence line.
  function mgAnimateDefense(field             , kind           , lx        , ly        , hop        , dur        , distFactor        ){
    const W = field.clientWidth || 360, H = field.clientHeight || 396;
    const ballX = (mgIsLefty() ? 0.52 : 0.48) * W;
    const ballY = 0.86 * H;
    let targetX = ballX + lx, targetY = ballY + ly;
    const isWallShot = kind === 'homer' || kind === 'robbed';
    const isInfield = kind === 'out' && distFactor <= 0.30;
    let defender             ;

    if (isInfield){
      defender = document.getElementById('mgPitcher') ;
    } else {
      const fielders = [...field.querySelectorAll             ('.mg-outfielder')];
      defender = fielders.reduce                                       ((best, el) => {
        const x = Number(el.dataset.mgX) / 100 * W;
        const y = Number(el.dataset.mgY) / 100 * H;
        const d = Math.hypot(targetX - x, targetY - y);
        return !best || d < best.d ? { el, d } : best;
      }, null) .el;
    }

    let ballWallProgress = 1;
    // Find when the arcing ball crosses the curved top of the wall. The fielder runs
    // to the matching horizontal spot at the BASE of the wall, never onto the wall.
    if (isWallShot){
      let lo = 0, hi = 1;
      for (let i = 0; i < 14; i++){
        const p = (lo + hi) / 2;
        const x = ballX + lx * p;
        const y = ballY + ly * p - hop * Math.sin(Math.PI * p);
        const t = Math.max(0, Math.min(1, x / W));
        const wallTopY = (18 - 18 * t * (1 - t)) / 110 * H;
        if (y > wallTopY) lo = p; else hi = p;
      }
      ballWallProgress = (lo + hi) / 2;
      targetX = ballX + lx * ballWallProgress;
      const t = Math.max(0, Math.min(1, targetX / W));
      const wallBaseY = (25.7 - 18 * t * (1 - t)) / 110 * H;
      // CSS positions the sprite around its anchor; subtract the small portion below
      // that anchor so the fielder's feet finish directly on the grass/wall seam.
      targetY = wallBaseY - 6;
    }

    const startX = defender === document.getElementById('mgPitcher')
      ? 0.50 * W : Number(defender.dataset.mgX) / 100 * W;
    const startY = defender === document.getElementById('mgPitcher')
      ? 0.64 * H : Number(defender.dataset.mgY) / 100 * H;
    const dx = targetX - startX, dy = targetY - startY;
    // Non-HR fielders meet the ball at its landing time. For a homer, arrive exactly
    // when the ball clears the wall rather than waiting for its full flight to finish.
    const runDur = isWallShot ? Math.round(dur * ballWallProgress) : dur;
    const endTransform = `translate(calc(-50% + ${dx.toFixed(1)}px),calc(-78% + ${dy.toFixed(1)}px))`;
    if (isWallShot){
      const jumpTransform = `${endTransform} translateY(-9px)`;
      // Clearing the wall mathematically happens a little before the scaled ball sprite
      // reads as directly overhead. Keep the arrival tied to that crossing, but delay
      // the glove jump slightly so its peak matches the visible ball instead.
      const overheadDelay = Math.min(170, Math.round(dur * 0.12));
      const jumpPeakAt = runDur + overheadDelay;
      const wallArrivalOffset = runDur / jumpPeakAt;
      const jumpStartOffset = Math.min(0.94, wallArrivalOffset + (1 - wallArrivalOffset) * 0.42);
      if (kind === 'robbed'){
        // Run to the wall without jumping. At arrival, throw a loose glove up to the
        // ball; it carries the caught ball back down into the outfielder's hands.
        const throwDur = 650;
        const returnDur = 700;
        const gloveCatchAt = jumpPeakAt;
        const gloveLaunchAt = Math.max(0, gloveCatchAt - throwDur);
        defender.animate([
          { transform: 'translate(-50%,-78%)' },
          { transform: endTransform }
        ], { duration: gloveLaunchAt, easing: 'ease-in-out', fill: 'forwards' });
        const glove = document.createElement('div');
        glove.className = 'mg-rob-glove';
        glove.style.left = targetX.toFixed(1) + 'px';
        glove.style.top = targetY.toFixed(1) + 'px';
        glove.style.opacity = '0';
        field.appendChild(glove);
        const ballAtWallY = ballY + ly * ballWallProgress - hop * Math.sin(Math.PI * ballWallProgress);
        const gloveRise = ballAtWallY - targetY;
        const gloveApex = gloveRise - 36;
        mgTimers.push(setTimeout(() => {
          glove.style.opacity = '1';
          const totalGloveDur = throwDur + returnDur;
          const catchOffset = throwDur / totalGloveDur;
          glove.animate([
            { transform: 'translate(-50%,-50%) rotate(0deg)', offset: 0 },
            { transform: `translate(-50%,calc(-50% + ${gloveApex.toFixed(1)}px)) rotate(150deg)`, offset: catchOffset * 0.68 },
            { transform: `translate(-50%,calc(-50% + ${gloveRise.toFixed(1)}px)) rotate(220deg)`, offset: catchOffset },
            { transform: 'translate(-50%,-50%) rotate(360deg)', offset: 1 }
          ], { duration: totalGloveDur, easing: 'cubic-bezier(.35,.05,.3,1)', fill: 'forwards' });
        }, gloveLaunchAt));
        mgTimers.push(setTimeout(() => {
          const hitBall = document.getElementById('mgBall');
          const hitShadow = document.getElementById('mgBallShadow');
          if (hitBall) hitBall.style.visibility = 'hidden';
          if (hitShadow) hitShadow.style.visibility = 'hidden';
        }, gloveCatchAt));
        mgTimers.push(setTimeout(() => mgSfx.robbed(), gloveCatchAt + returnDur));
        return gloveCatchAt + returnDur;
      } else {
        defender.animate([
          { transform: 'translate(-50%,-78%)', offset: 0 },
          { transform: endTransform, offset: wallArrivalOffset },
          { transform: endTransform, offset: jumpStartOffset },
          { transform: jumpTransform, offset: 1 }
        ], { duration: jumpPeakAt, easing: 'ease-in-out', fill: 'forwards' });
        mgTimers.push(setTimeout(() => {
          // The ball got over the wall; land back at the same spot.
          defender.animate([
            { transform: jumpTransform },
            { transform: endTransform }
          ], { duration: 190, easing: 'ease-in', fill: 'forwards' });
        }, jumpPeakAt));
      }
    } else {
      defender.animate([
        { transform: 'translate(-50%,-78%)' },
        { transform: endTransform }
      ], { duration: runDur, easing: 'ease-in-out', fill: 'forwards' });
      mgTimers.push(setTimeout(() => {
        const ball = document.getElementById('mgBall');
        const shadow = document.getElementById('mgBallShadow');
        if (ball) ball.style.visibility = 'hidden';
        if (shadow) shadow.style.visibility = 'hidden';
      }, runDur));
    }
    return dur;
  }

  function mgCelebrateAndCollectBonus(bonus        ){
    const field = document.getElementById('mgField');
    const original = document.getElementById('mgBonusWatcher');
    if (!field || !original || bonus <= 1) return;
    const dumplings = [original];
    original.classList.add('mg-happy');

    // The watching dumpling represents the first awarded run; add the remaining
    // multiplier copies nearby so the number of visible dumplings equals the bonus.
    for (let i = 1; i < bonus; i++){
      const clone = original.cloneNode(false)               ;
      clone.removeAttribute('id');
      clone.classList.add('mg-bonus-clone');
      clone.style.right = `${3 + ((i - 1) % 2 + 1) * 14}%`;
      clone.style.top = `${3 + Math.floor((i - 1) / 2) * 13}%`;
      clone.style.animationDelay = `${-i * 110}ms`;
      field.appendChild(clone);
      dumplings.push(clone);
    }

    // Celebrate together for two seconds, then funnel every dumpling into the HUD HR
    // total. Only after the final shrink completes does the score actually change.
    mgTimers.push(setTimeout(() => {
      const total = mgContent.querySelector('.mg-hud-hr');
      if (!total) return;
      const tr = total.getBoundingClientRect();
      dumplings.forEach((dumpling, i) => {
        const dr = dumpling.getBoundingClientRect();
        const dx = tr.left + tr.width / 2 - (dr.left + dr.width / 2);
        const dy = tr.top + tr.height / 2 - (dr.top + dr.height / 2);
        dumpling.classList.remove('mg-happy');
        dumpling.animate([
          { transform: 'translate(0,0) scale(1)', opacity: 1 },
          { transform: `translate(${dx.toFixed(1)}px,${dy.toFixed(1)}px) scale(.05)`, opacity: .15 }
        ], { duration: 700, delay: i * 45, easing: 'cubic-bezier(.55,.05,.75,.35)', fill: 'forwards' });
      });
      mgTimers.push(setTimeout(() => {
        mgHomeRuns += bonus;
        total.textContent = String(mgHomeRuns);
        dumplings.forEach(d => d.remove());
        mgSfx.cheer();
      }, 700 + (dumplings.length - 1) * 45));
    }, 2000));
  }

  function mgRenderFlash(payload              ){
    const kind = payload.kind;
    mgFlashKind = kind;
    const bonus = payload.bonus || 1;
    const isHit = (kind === 'homer' || kind === 'robbed' || kind === 'out');
    const showBurst = kind === 'homer';
    let title = '', sub = '', cls = '';
    if (kind === 'homer'){ title = 'HOME RUN!'; }
    else if (kind === 'robbed'){ title = 'ROBBED!!'; }
    else if (kind === 'out'){ title = 'OUT!'; }
    else if (kind === 'strike'){ title = `STRIKE ${payload.strikeNum}!`; cls = 'mg-strike'; }
    else if (kind === 'strikeout'){ title = 'STRIKEOUT!'; cls = 'mg-strike'; }

    // render the field + ball; the result banner is revealed after the ball lands
    const bonusOut = bonus > 1 && (kind === 'out' || kind === 'strikeout');
    const bonusExtra = bonus > 1 ? mgBonusWatcher() : '';
    mgContent.innerHTML = mgFieldScene(bonusExtra) + mgSwingControlsHtml(false);
    mgFitGameplay();
    const ball = document.getElementById('mgBall') ;
    const shadow = document.getElementById('mgBallShadow') ;
    let bannerDelay = 0;

    // swing the bat whenever the player actually swung (a hit, or a mistimed whiff) —
    // but not when the pitch was let go by (no-swing strike).
    if (isHit || payload.swung){
      const batterEl = document.getElementById('mgBatterEl');
      if (batterEl) batterEl.classList.add('mg-swung');
    }

    if (!isHit){
      ball.classList.add('mg-whiff');
      mgSfx.whiff();
    } else {
      mgSfx.crack();
      // arc the batted ball to a landing spot derived from swing timing:
      //  - closer to perfect timing -> deeper (clears the fence for a HR)
      //  - early (delta<0) -> pull side (left field for a righty, right field for a lefty),
      //    on time -> center, late -> opposite field
      const field = document.getElementById('mgField') ;
      const W = field.clientWidth || 360, H = field.clientHeight || 396;
      const delta = payload.delta || 0;
      const ad = Math.abs(delta);
      let distFactor;
      if (kind === 'homer' || kind === 'robbed'){
        const r = Math.max(0, 1 - ad / MG_HR_WINDOW_MS);
        distFactor = 0.78 + r * 0.10;                 // .78..88 -> over the wall
      } else {
        const t = Math.min(1, Math.max(0, (ad - MG_HR_WINDOW_MS) / (MG_CONTACT_WINDOW_MS - MG_HR_WINDOW_MS)));
        distFactor = 0.62 - t * 0.42;                 // .62 (deep, at the track) .. .20 (shallow)
      }
      const ly = -distFactor * H;
      let lx = (delta / MG_CONTACT_WINDOW_MS) * 0.46 * W * (mgIsLefty() ? -1 : 1);
      lx = Math.max(-0.46 * W, Math.min(0.46 * W, lx));
      const hop = (0.10 + distFactor * 0.18) * H;
      const dur = Math.round(780 + distFactor * 720);
      const feet = Math.round(distFactor * 300 + 70);
      sub = kind === 'homer' && bonus > 1 ? `${feet} FT · +${bonus} HR` : `${feet} FT`;
      [ball, shadow].forEach(el => {
        el.style.setProperty('--lx', lx.toFixed(1) + 'px');
        el.style.setProperty('--ly', ly.toFixed(1) + 'px');
        el.style.setProperty('--hitdur', dur + 'ms');
      });
      ball.style.setProperty('--hop', hop.toFixed(1) + 'px');
      ball.classList.add('mg-hit');
      shadow.classList.add('mg-hit');
      const defenseDelay = mgAnimateDefense(field, kind, lx, ly, hop, dur, distFactor);
      bannerDelay = kind === 'robbed' ? defenseDelay : dur;
      if (kind === 'homer'){
        const stands = document.getElementById('mgStands');
        mgTimers.push(setTimeout(() => { if (stands) stands.classList.add('mg-cheer'); }, Math.round(dur * 0.55)));
      }
    }

    // reveal the result banner (immediately for whiffs, after the ball lands for hits)
    mgTimers.push(setTimeout(() => {
      if (kind === 'homer'){ mgSfx.homer(); mgSfx.cheer(); }
      else if (kind === 'robbed') mgSfx.out();
      else if (kind === 'out') mgSfx.out();
      else if (kind === 'strikeout') mgSfx.strikeout();
      const field = document.getElementById('mgField');
      if (!field) return;
      const dumpling = document.getElementById('mgBonusWatcher')                           ;
      if (dumpling && kind === 'homer'){
        if (payload.bonusPending) mgCelebrateAndCollectBonus(bonus);
        else dumpling.classList.add('mg-happy');
      }
      if (dumpling && bonusOut){
        dumpling.src = 'assets/sad-dumpling.png';
        dumpling.alt = 'Sad golden dumpling';
        dumpling.classList.add('mg-sad');
      }
      const wrap = document.createElement('div');
      wrap.className = 'mg-flash-wrap';
      wrap.innerHTML = `<div class="mg-flash-text ${cls}">${title}</div>` +
        (sub ? `<div class="mg-flash-sub">${mgEsc(sub)}</div>` : '') +
        (payload.streakMsg ? `<div class="mg-flash-sub mg-flash-streak">${mgEsc(payload.streakMsg)}</div>` : '') +
        (showBurst ? mgPixelBurstHtml() : '');
      field.appendChild(wrap);
      if (showBurst){
        wrap.querySelectorAll             ('.mg-pixel-spark').forEach(s => {
          const dx = (Math.random() - 0.5) * 220;
          const dy = (Math.random() - 0.5) * 220;
          s.style.setProperty('--dx', `${dx}px`);
          s.style.setProperty('--dy', `${dy}px`);
          s.classList.add('mg-burst');
        });
      }
      if (payload.erasedOutIdx !== undefined && payload.erasedOutIdx >= 0){
        mgOuts--;   // the HR has now landed — actually clear the out, not before
        const outDot = document.getElementById('mgOutDot' + payload.erasedOutIdx);
        if (outDot){
          outDot.insertAdjacentHTML('beforeend', '<span class="mg-out-x">✕</span>');
          // Hold the X over the filled dot, then reveal the empty dot while only the X fades.
          mgTimers.push(setTimeout(() => {
            if (outDot.firstChild) outDot.firstChild.nodeValue = '○';
            outDot.classList.add('mg-out-erasing');
          }, 450));
        }
      }
    }, bannerDelay));

    // advance to the next state after the banner has been shown — slowed-down pacing:
    // home runs linger 4s (let the cheer play); strikes and outs move on after 3s.
    const isOut = (kind === 'out' || kind === 'strikeout');
    const hold = (kind === 'homer') ? 4000 : 3000;
    mgTimers.push(setTimeout(() => {
      if (isOut){
        if (mgOuts >= MG_MAX_OUTS) mgSetState('turnResult'); else mgStartNextPitch();
      } else if (kind === 'homer' && (Math.floor(mgHomeRuns / 5) + 1) > mgLevel){
        mgSetState('levelup', { level: Math.floor(mgHomeRuns / 5) + 1 });   // every 5 HR -> next level
      } else if (bonus > 1 && (kind === 'strike' || kind === 'robbed')){
        // A Golden Dumpling round survives a strike or robbed-HR do-over. Keep the
        // same multiplier and watching dumpling for the next pitch without rerolling.
        mgSetState('pitch');
      } else {
        mgStartNextPitch();
      }
    }, bannerDelay + hold));
  }

  // ---- level up: shown for 3s after every 5th HR, then the pitch gets 10% faster ----
  function mgRenderLevelUp(payload                ){
    const lvl = payload.level;
    mgLevel = lvl;
    mgContent.innerHTML = mgFieldScene(`
      <div class="mg-flash-wrap">
        <div class="mg-flash-text mg-level">LEVEL ${lvl}</div>
        <div class="mg-flash-sub">SPEED UP!</div>
      </div>
    `) + mgSwingControlsHtml(false);
    mgFitGameplay();
    mgSfx.levelup();
    const defenders = [...mgContent.querySelectorAll             ('.mg-outfielder, .mg-pitcher')];
    defenders.forEach(el => el.classList.add('mg-def-exit'));
    mgTimers.push(setTimeout(() => {
      const sk = mgAssignSkins();
      const replacements = [sk.of[0], sk.of[1], sk.of[2], sk.pitcher];
      defenders.forEach((el, i) => {
        el.innerHTML = mgFielderHtml(replacements[i]);
        el.classList.remove('mg-def-exit');
        el.classList.add('mg-def-enter');
      });
    }, 750));
    mgTimers.push(setTimeout(() => {
      mgPitchDuration = mgLevelPitchDuration(lvl, mgPitchDuration);
      mgStartNextPitch();
    }, 3000));
  }

  // Play Again: same name + batter, no prompt -> straight into a new turn.
  function mgPlayAgain(){
    mgPrimeAudio();
    mgOuts = 0; mgHomeRuns = 0; mgStrikes = 0; mgStreak = 0;
    mgActiveBonus = 1;
    mgFrozenMeter = null;
    mgLevel = 1; mgPitchDuration = MG_PITCH_DURATION_MS;
    mgSetState('countdown');
  }

  // One high-score chart for every team and season, served from /api/highscores (Netlify Blobs). The board
  // is the single source of truth across all devices; localStorage is only an offline cache/fallback
  // (local `npx serve` dev 404s /api/*, same fallback story as fetchSnapshot()).
  let mgBoard               = [];
  const mgBoardCacheKey = () => 'minigameHighScores';
  const mgBoardUrl = () => '/api/highscores';
  async function mgFetchBoard(){
    try {
      const r = await fetch(mgBoardUrl(), { signal: AbortSignal.timeout(9000), cache: 'no-store' });
      if (r.ok) {
        const data                           = await r.json();
        mgBoard = Array.isArray(data.board) ? data.board : [];
        localStorage.setItem(mgBoardCacheKey(), JSON.stringify(mgBoard));
        return mgBoard;
      }
    } catch {}
    try { mgBoard = JSON.parse(localStorage.getItem(mgBoardCacheKey()) || '[]'); } catch { mgBoard = []; }
    return mgBoard;
  }

  // Shared arcade-style score chart. The first fifteen remain visible for five seconds,
  // then the viewport scrolls through the rest of the global board and loops.
  const MG_RANK_COLORS = ['#ff4545','#37d6d6','#5a6cff','#ffffff','#43d643','#ff5fe0','#ffd23a','#ff8c1a','#36c9a0','#ff8fa3'];
  function mgHighscoreTableHtml(result                    ){
    const board = mgBoard;
    const topHR = board.length ? board[0].homeRuns : 0;
    // Render at most the top 25, padding to fifteen rows when fewer scores exist.
    const rows = Array.from({ length: Math.max(15, Math.min(25, board.length)) }, (_, i) => {
      const e = board[i];
      const color = MG_RANK_COLORS[i % MG_RANK_COLORS.length];
      if (!e) return `
      <div class="mg-arc-row mg-arc-empty-row">
        <span class="mg-arc-rank" style="color:${color}">${i + 1}</span>
        <span class="mg-arc-score">–</span>
        <span class="mg-arc-sep">:</span>
        <span class="mg-arc-name">–––</span>
        <span class="mg-arc-bat">–</span>
      </div>`;
      return `
      <div class="mg-arc-row${result && e.id === result.id ? ' mine' : ''}">
        <span class="mg-arc-rank" style="color:${color}">${i + 1}</span>
        <span class="mg-arc-score">${e.homeRuns}</span>
        <span class="mg-arc-sep">:</span>
        <span class="mg-arc-name">${mgEsc(e.name)}</span>
        <span class="mg-arc-bat">${mgEsc(e.batter)}</span>
      </div>`;
    }).join('');
    let belowLine = '';
    if (result && result.rank > 15){
      belowLine = `<div class="mg-arc-note">YOUR RANK&nbsp;&nbsp;#${result.rank} OF ${result.total}&nbsp;&nbsp;—&nbsp;&nbsp;${mgHomeRuns} HR</div>`;
    } else if (result && result.rank === -1){
      belowLine = `<div class="mg-arc-note">DIDN'T CRACK THE TOP 500!</div>`;
    }
    return `
      <div class="mg-arc">
        <div class="mg-arc-bar"><span class="c-cyan">1UP</span> <span class="c-orange">${result ? mgHomeRuns : 0}</span> &nbsp;&nbsp; <span class="c-white">HI</span> <span class="c-orange">${topHR}</span></div>
        <div class="mg-arc-title">HIGH SCORES</div>
        <div class="mg-arc-divider"></div>
        <div class="mg-arc-viewport"><div class="mg-arc-rows">${rows}</div></div>
        ${belowLine}
      </div>`;
  }

  function mgStartHighscoreScroll(){
    const viewport = mgContent.querySelector('.mg-arc-viewport');
    if (!viewport || viewport.scrollHeight <= viewport.clientHeight + 1) return;
    const pauseThenScroll = () => {
      const pauseId = setTimeout(() => {
        const scrollId = setInterval(() => {
          viewport.scrollTop += 1;
          if (viewport.scrollTop >= viewport.scrollHeight - viewport.clientHeight - 1){
            clearInterval(scrollId);
            viewport.scrollTop = 0;
            pauseThenScroll();
          }
        }, 30);
        mgTimers.push(scrollId);
      }, 5000);
      mgTimers.push(pauseId);
    };
    viewport.scrollTop = 0;
    pauseThenScroll();
  }

  // Fit the score cabinet to both dimensions, mirroring the gameplay field's behavior.
  // Reserve room for the result buttons so the complete screen stays visible in landscape.
  function mgFitHighscores(){
    const arc = mgContent.querySelector('.mg-arc');
    if (!arc) return;
    const cs = getComputedStyle(mgContent);
    const innerW = mgContent.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const innerH = mgContent.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    // The unscaled 15-row cabinet + buttons are about 530px tall. Scale from that common
    // baseline so large portrait/desktop screens grow just as the 420px game field does.
    const scale = Math.max(0.55, Math.min(2.25, innerW / 420, innerH / 530));
    mgContent.style.setProperty('--mg-arc-scale', scale.toFixed(3));
  }

  // ---- turn result: the top-10 chart, with Play Again / Start Over below it ----
  async function mgRenderTurnResult(){
    mgContent.innerHTML = `<div class="mg-arc"><div class="mg-arc-title">SAVING SCORE…</div></div>`;
    mgLastResult = await mgSaveScore(mgPlayerName, mgBatter, mgHomeRuns);
    mgContent.innerHTML = `
      ${mgHighscoreTableHtml(mgLastResult)}
      <div class="mg-result-actions">
        <button class="mg-btn" id="mgPlayAgain">PLAY AGAIN</button>
        <button class="mg-btn mg-btn-sm" id="mgStartOver">START OVER</button>
      </div>
    `;
    document.getElementById('mgPlayAgain') .onclick = () => mgPlayAgain();        // same name + batter
    document.getElementById('mgStartOver') .onclick = () => mgSetState('name');   // prompt name + batter
    mgFitHighscores();
    mgStartHighscoreScroll();
  }

  // ---- high scores persistence (the one chart, via /api/highscores) ----
  async function mgSaveScore(name        , batter        , homeRuns        )                      {
    try {
      const r = await fetch(mgBoardUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, batter, homeRuns }),
        signal: AbortSignal.timeout(9000)
      });
      if (r.ok) {
        const data                                        = await r.json();
        mgBoard = Array.isArray(data.board) ? data.board : mgBoard;
        localStorage.setItem(mgBoardCacheKey(), JSON.stringify(mgBoard));
        return { id: data.id, rank: data.rank, total: data.total };
      }
    } catch {}
    // Offline / dev fallback: persist to the local cache so a score is never lost.
    let board               = [];
    try { board = JSON.parse(localStorage.getItem(mgBoardCacheKey()) || '[]'); } catch {}
    const id = Date.now() + '_' + Math.random().toString(36).slice(2);
    board.push({ id, name, batter, homeRuns, date: new Date().toLocaleDateString() });
    board.sort((a, b) => b.homeRuns - a.homeRuns);
    const idx = board.findIndex(e => e.id === id);
    const rank = idx < 500 ? idx + 1 : -1;
    const trimmed = board.slice(0, 500);
    mgBoard = trimmed;
    localStorage.setItem(mgBoardCacheKey(), JSON.stringify(trimmed));
    return { id, rank, total: trimmed.length };
  }

  // ---- high scores (browsed from the batter-select screen) ----
  async function mgRenderHighscores(result                    ){
    mgContent.innerHTML = `<div class="mg-arc"><div class="mg-arc-title">LOADING SCORES…</div></div>`;
    await mgFetchBoard();
    mgContent.innerHTML = `
      ${mgHighscoreTableHtml(result)}
      <div class="mg-result-actions">
        <button class="mg-btn" id="mgHsBack">◀ BACK</button>
      </div>
    `;
    document.getElementById('mgHsBack') .onclick = () => mgSetState('select');
    mgFitHighscores();
    mgStartHighscoreScroll();
  }

  // ---- entry/exit ----
  window.mgToggleMute = function(){
    mgMuted = !mgMuted;
    localStorage.setItem('mgMuted', mgMuted ? '1' : '0');
    const btn = document.getElementById('mgMuteBtn');
    if (btn) btn.textContent = mgMuted ? '🔇' : '🔊';
    if (mgMuted){
      mgStopTheme();
      mgStopFireLoop();
    } else {
      mgAudio(); mgSfx.beep(false);                                   // resume + audible confirm
      if (mgState === 'name' || mgState === 'select') mgPlayTheme();  // restart the startup music
      if (mgStreak >= 5) mgPlayFireLoop();
    }
  };

  window.openMiniGame = function(){
    if (!MINI_GAME_TEAMS.length) return;   // no team has a roster → the game is off
    mgTeamKey = '';                         // each visit starts on this team + season
    mgOverlay.classList.add('open');
    if (mgFooter) mgFooter.style.display = 'none';
    const btn = document.getElementById('mgMuteBtn');
    if (btn) btn.textContent = mgMuted ? '🔇' : '🔊';
    mgSetState('name');
  };

  window.closeMiniGame = function(){
    mgClearTimers();
    mgStopTheme();
    mgStopFireLoop();
    mgOverlay.classList.remove('open');
    if (mgFooter) mgFooter.style.display = 'flex';
  };
  window.addEventListener('resize', () => {
    if (!mgOverlay.classList.contains('open')) return;
    if (mgState === 'highscores' || mgState === 'turnResult') mgFitHighscores();
    else mgFitGameplay();
  });
  window.openMiniGamePlayRoute?.();   // the /play route, if the snapshot loaded first
})();
