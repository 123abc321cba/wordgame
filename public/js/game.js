const token = localStorage.getItem('token');
if (!token) location.href = '/login';

const gameArea = document.getElementById('gameArea');
const paywallEl = document.getElementById('paywall');
const redeemBtn = document.getElementById('redeemBtn');
let currentStage = 1;
let taskData = null;
let user = null;
let wordsBundle = { reviewWords: [], newWords: [], total: 0, paywall: false, isVip: false };
let skipMode = false; // dev skip mode, toggle with password
let queue = [];
let score = 0;
let answered = 0;
let stageFinished = false;
let mistakes = []; // { word, meaning, phonetic, pos, myAnswer, type }

/* ══════ Randomness fix: Fisher-Yates + crypto ══════ */
function fyshuffle(arr) {
  const a = [...arr];
  let i = a.length;
  const getRand = () => {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] / 0xFFFFFFFF;
  };
  while (i) {
    const j = Math.floor(getRand() * i);
    i--;
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function sample(arr, n) {
  const a = fyshuffle(arr);
  return a.slice(0, Math.min(n, a.length));
}

function weightedMix(reviewWords, newWords) {
  const result = [];
  const r = fyshuffle(reviewWords);
  const n = fyshuffle(newWords);
  let ri = 0, ni = 0;
  while (result.length < 15 && (ri < r.length || ni < n.length)) {
    if (ri < r.length && (ni >= n.length || Math.random() < 0.55)) {
      result.push(r[ri++]);
    } else if (ni < n.length) {
      result.push(n[ni++]);
    }
  }
  return result.slice(0, 10);
}

function distinctOptions(correct, pool, count) {
  const candidates = pool.filter(x => x !== correct);
  const shuffled = fyshuffle(candidates);
  return shuffled.slice(0, Math.min(count, shuffled.length));
}

/* ══════ Common ══════ */
function escapeHtml(s) { return String(s||'').replace(/[&<>"]/g, m=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[m])); }
function setButtonLoading(button, loading, text='处理中...') { if(!button) return; button.disabled=loading; button.dataset.originalText||=button.textContent; button.textContent=loading?text:button.dataset.originalText; }

const wordAudioCache = new Map();
let currentWordAudio = null;

function pronunciationButton(word, wordId, label='朗读单词') {
  return `<button type="button" class="pronounce-btn" data-pronounce="${escapeHtml(word)}" data-audio-id="${Number(wordId)}" aria-label="${label}" title="${label}">🔊 <span>朗读</span></button>`;
}

function getWordAudio(wordId) {
  const id = Number(wordId);
  if (!Number.isInteger(id) || id <= 0) return null;
  if (!wordAudioCache.has(id)) {
    const audio = new Audio(`/audio/words/${id}.mp3?v=20260815-1`);
    audio.preload = 'auto';
    wordAudioCache.set(id, audio);
    audio.load();
  }
  return wordAudioCache.get(id);
}

function preloadWordAudio(words) {
  words.forEach(word => getWordAudio(word.id));
}

function speakWithBrowserVoice(text, button=null) {
  if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
    if (button) button.title = '当前浏览器无法播放单词音频';
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'en-US';
  utterance.rate = 0.82;
  utterance.pitch = 1;
  const voices = window.speechSynthesis.getVoices();
  utterance.voice = voices.find(v => v.lang === 'en-US') || voices.find(v => /^en[-_]/i.test(v.lang)) || null;
  if (button) {
    button.classList.add('is-speaking');
    utterance.onend = utterance.onerror = () => button.classList.remove('is-speaking');
  }
  window.speechSynthesis.speak(utterance);
}

async function speakWord(word, button=null, wordId=null) {
  const text = String(word || '').trim();
  if (!text) return;
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  if (currentWordAudio) {
    currentWordAudio.pause();
    currentWordAudio.currentTime = 0;
  }
  const audio = getWordAudio(wordId);
  if (!audio) return speakWithBrowserVoice(text, button);
  currentWordAudio = audio;
  audio.currentTime = 0;
  if (button) {
    button.classList.add('is-speaking');
  }
  const finish = () => button?.classList.remove('is-speaking');
  audio.onended = finish;
  audio.onerror = () => {
    finish();
    speakWithBrowserVoice(text, button);
  };
  try {
    await audio.play();
  } catch (error) {
    finish();
    if (error.name !== 'NotAllowedError') speakWithBrowserVoice(text, button);
  }
}

function bindPronunciationButtons(root=gameArea) {
  root.querySelectorAll('[data-pronounce]').forEach(button => {
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      speakWord(button.dataset.pronounce, button, button.dataset.audioId);
    });
  });
}

async function api(url, options={}) {
  const res = await fetch(url, { ...options, headers: { ...(options.headers||{}), Authorization: 'Bearer '+token } });
  const data = await res.json().catch(() => ({ error: '服务器返回异常' }));
  if (res.status === 401) {
    localStorage.removeItem('token');
    location.href = '/login';
    throw new Error('登录已过期，请重新登录');
  }
  if (!res.ok) throw new Error(data.error || '请求失败');
  return data;
}

async function init() {
  user = await api('/api/user');
  taskData = await api('/api/daily-task');
  wordsBundle = await api('/api/words/to-learn');
  queue = weightedMix(wordsBundle.reviewWords, wordsBundle.newWords);
  renderUser();
  renderGoalEstimate();
  renderTask();
  await renderStats();
  bindUI();
  paywallEl.style.display = wordsBundle.paywall ? 'block' : 'none';
  renderStage(1);

  // Load announcements
  try {
    const anns = await api('/api/announcements');
    if (anns.length > 0) {
      const bar = document.getElementById('announceBar');
      const latest = anns[0];
      bar.style.display = 'block';
      bar.innerHTML = '<span class="ann-close" onclick="this.parentElement.style.display=\'none\'">✕</span><span>📢 '+latest.title+'</span><br><span style="font-size:11px;color:var(--muted)">'+latest.content+'</span>';
    }
  } catch(e) {}
}

function renderUser() {
  const vip = user.vip_level > 0 ? '会员' : '免费';
  document.getElementById('userInfo').textContent = `${user.username} · ${vip}`;
  // Daily goal info
  const goalPresets = { light: '🌱轻松', normal: '📖正常', serious: '🎯认真', hard: '💪刻苦', insane: '🔥疯狂', custom: '✏️自定义' };
  const goalLabel = goalPresets[user.daily_goal_preset] || '📖正常';
  const el = document.getElementById('goalInfo');
  if (el) {
    const todayCount = wordsBundle.total || 0;
    el.innerHTML = `<span>${goalLabel}·每日${user.daily_goal||10}词</span><span class="pill">今日 ${todayCount}</span>`;
  }
  // Streak card
  renderStreakCard();
  // Goal editing
  renderGoalEditor();
}

function renderGoalEstimate() {
  const el = document.getElementById('goalEstimate');
  if (!el) return;
  const learned = user.learned_count || 0;
  const totalW = user.total_words || 100;
  const daysLeft = user.estimated_days != null ? user.estimated_days : Math.ceil((totalW - learned) / (user.daily_goal || 10));
  el.textContent = `已学 ${learned}/${totalW} 词 · 预计 ${daysLeft} 天学完${user.vip_level > 0 ? '' : '免费词库'}`;
}

function renderTask() {
  document.getElementById('dailyTask').innerHTML = `
    <div class="row"><span class="pill">今日单词 ${queue.length}</span><span class="pill">复习 ${wordsBundle.reviewWords.length}</span><span class="pill">新词 ${wordsBundle.newWords.length}</span></div>
    <div class="space"></div>
    <div>1 选择题：${taskData.stage1_done ? '✅' : '⬜'}</div>
    <div>2 打字消灭：${taskData.stage2_done ? '✅' : '⬜'}</div>
    <div>3 翻翻看：${taskData.stage3_done ? '✅' : '⬜'}</div>
    <div>4 填词：${taskData.stage4_done ? '✅' : '⬜'}</div>
  `;
}

async function renderStats() {
  const stats = await api('/api/stats');
  const levels = stats.levels.map(r=>`<div>Lv${r.familiarity_level}: ${r.count}</div>`).join('') || '<div class="muted">还没有数据</div>';
  document.getElementById('stats').innerHTML = `
    <div>已学单词：${stats.totals?.total || 0}</div>
    <div>答对：${stats.totals?.corrects || 0}</div>
    <div>答错：${stats.totals?.wrongs || 0}</div>
    <div class="space"></div>${levels}
  `;
}

/* ══════ Streak & Check-in ══════ */
function renderStreakCard() {
  const streak = user.streak_days || 0;
  const maxStreak = user.max_streak || 0;
  const signed = user.streak_signed;
  const daysEl = document.getElementById('streakDays');
  const checkinBtn = document.getElementById('checkinBtn');
  const maxEl = document.getElementById('streakMax');

  const fireEmoji = streak > 0 ? '🔥'.repeat(Math.min(streak, 5)) : '';
  const numEl = document.querySelector('.streak-num');
  if (numEl) {
    numEl.textContent = streak;
    numEl.classList.remove('popping');
    void numEl.offsetWidth; // trigger reflow
    numEl.classList.add('popping');
  }
  if (daysEl) daysEl.innerHTML = `<span class="streak-num">${streak}</span> <span class="streak-label">天${fireEmoji}</span>`;
  maxEl.textContent = `最长记录：${maxStreak} 天`;

  // Fire animation
  const fireDiv = document.getElementById('streakFire');
  if (fireDiv) {
    if (streak >= 7) {
      fireDiv.innerHTML = '<span class="fire-particle">🔥</span><span class="fire-particle">🔥</span><span class="fire-particle">🔥</span>';
      fireDiv.className = 'streak-fire burn';
    } else if (streak >= 3) {
      fireDiv.innerHTML = '<span class="fire-particle">🔥</span>';
      fireDiv.className = 'streak-fire burn';
    } else {
      fireDiv.innerHTML = '';
      fireDiv.className = 'streak-fire';
    }
  }

  if (signed) {
    checkinBtn.textContent = '✅ 已签到';
    checkinBtn.className = 'checkin-btn signed';
    checkinBtn.disabled = true;
  } else {
    checkinBtn.textContent = '📅 今日签到';
    checkinBtn.className = 'checkin-btn';
    checkinBtn.disabled = false;
  }
}

async function doCheckin() {
  const checkinBtn = document.getElementById('checkinBtn');
  try {
    setButtonLoading(checkinBtn, true, '签到中...');
    const result = await api('/api/daily-checkin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    if (result.signed) {
      checkinBtn.textContent = '✅ 已签到';
      checkinBtn.className = 'checkin-btn signed';
      checkinBtn.disabled = true;
      return;
    }
    user.streak_days = result.streak_days;
    user.max_streak = result.max_streak;
    user.streak_signed = true;
    renderStreakCard();
    // Show milestone if any
    if (result.milestone) {
      const msgEl = document.getElementById('milestoneMsg');
      msgEl.textContent = `${result.milestone.emoji} ${result.milestone.text}`;
      msgEl.style.display = 'block';
      msgEl.className = 'milestone-msg show';
      setTimeout(() => { msgEl.className = 'milestone-msg'; }, 5000);
    }
  } catch (err) {
    alert(err.message);
  } finally {
    setButtonLoading(checkinBtn, false, '📅 今日签到');
  }
}

/* ══════ Goal Editor ══════ */
const goalPresetsSmall = [
  { key: 'light', label: '🌱 轻松', words: 5 },
  { key: 'normal', label: '📖 正常', words: 10 },
  { key: 'serious', label: '🎯 认真', words: 20 },
  { key: 'hard', label: '💪 刻苦', words: 30 },
  { key: 'insane', label: '🔥 疯狂', words: 50 },
  { key: 'custom', label: '✏️ 自定义', words: null },
];
let editingPreset = 'normal';

function renderGoalEditor() {
  const grid = document.getElementById('goalGridSmall');
  if (!grid) return;
  grid.innerHTML = goalPresetsSmall.map(p =>
    `<button class="goal-btn-small ${(user.daily_goal_preset||'normal')===p.key?'active':''}" data-key="${p.key}">${p.label}<br><span class="muted" style="font-size:10px">${p.words||'自定义'}词</span></button>`
  ).join('');
  editingPreset = user.daily_goal_preset || 'normal';

  grid.querySelectorAll('.goal-btn-small').forEach(btn => {
    btn.addEventListener('click', () => {
      grid.querySelectorAll('.goal-btn-small').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      editingPreset = btn.dataset.key;
      const cw = document.getElementById('customGoalWrapSmall');
      cw.style.display = editingPreset === 'custom' ? 'flex' : 'none';
      if (editingPreset === 'custom') {
        document.getElementById('customGoalInputSmall').focus();
      }
    });
  });

  const cw = document.getElementById('customGoalWrapSmall');
  cw.style.display = editingPreset === 'custom' ? 'flex' : 'none';
  if (editingPreset === 'custom') {
    document.getElementById('customGoalInputSmall').value = user.daily_goal || 10;
  }
}

function bindUI() {
  document.querySelectorAll('.stage-btn').forEach(btn=>btn.addEventListener('click', ()=>renderStage(Number(btn.dataset.stage))));
  document.getElementById('logoutBtn').addEventListener('click', ()=>{ localStorage.removeItem('token'); location.href='/login'; });
  // Toggle skip mode (password: 121213)
  document.getElementById('toggleSkipBtn').addEventListener('click', () => {
    if (skipMode) {
      skipMode = false;
    } else {
      const pw = prompt('请输入开发者密码：');
      if (pw !== '121213') { alert('密码错误'); return; }
      skipMode = true;
    }
    document.getElementById('toggleSkipBtn').textContent = skipMode ? '🔧 跳过模式：开' : '🔧 跳过模式：关';
    document.getElementById('toggleSkipBtn').className = skipMode ? 'danger' : 'secondary';
    if (skipMode) {
      document.body.classList.add('skip-on');
    } else {
      document.body.classList.remove('skip-on');
    }
  });
  document.getElementById('showRedeemBtn').addEventListener('click', ()=>{
    const p = document.getElementById('redeemPanel');
    p.style.display = p.style.display === 'none' ? 'block' : 'none';
  });
  document.getElementById('redeemBtn').addEventListener('click', async ()=>{
    try {
      const code = document.getElementById('redeemCode').value.trim();
      if(!code) return alert('请输入兑换码');
      setButtonLoading(redeemBtn, true, '兑换中...');
      await api('/api/redeem', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({code}) });
      alert('兑换成功，请刷新页面');
      location.reload();
    } catch(err) { alert(err.message); }
    finally { setButtonLoading(redeemBtn, false); }
  });
  // Checkin button
  document.getElementById('checkinBtn').addEventListener('click', doCheckin);
  // Debug: add streak days button (remove before production)
  const debugBtn = document.getElementById('debugAddDay');
  if (debugBtn) debugBtn.addEventListener('click', async () => {
    const days = prompt('增加几天签到记录？', '1');
    if (!days) return;
    try {
      const result = await api('/api/dev/add-streak', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ days: Number(days) || 1 }) });
      user.streak_days = result.streak_days;
      user.max_streak = result.max_streak;
      user.streak_signed = result.signed;
      renderStreakCard();
    } catch (err) { alert(err.message); }
  });
  // Edit goal
  document.getElementById('editGoalBtn').addEventListener('click', () => {
    const p = document.getElementById('editGoalPanel');
    p.style.display = p.style.display === 'none' ? 'block' : 'none';
    if (p.style.display === 'block') renderGoalEditor();
  });
  // Save goal
  document.getElementById('saveGoalBtn').addEventListener('click', async () => {
    try {
      const custom = Number(document.getElementById('customGoalInputSmall').value);
      const body = {
        daily_goal_preset: editingPreset,
        daily_goal_custom: editingPreset === 'custom' && Number.isInteger(custom) && custom >= 1 && custom <= 500 ? custom : 10
      };
      const result = await api('/api/user/goal', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      user.daily_goal = result.daily_goal;
      user.daily_goal_preset = result.daily_goal_preset;
      renderGoalEditor();
      document.getElementById('editGoalPanel').style.display = 'none';
      const goalLabel = result.label || '📖正常';
      const el = document.getElementById('goalInfo');
      if (el) {
        const todayCount = wordsBundle.total || 0;
        el.innerHTML = `<span>${goalLabel}·每日${result.daily_goal}词</span><span class="pill">今日 ${todayCount}</span>`;
      }
      renderGoalEstimate();
      alert(`目标已更新为每日 ${result.daily_goal} 词！`);
    } catch (err) { alert(err.message); }
  });
}

function setStageActive(stage) { currentStage=stage; document.querySelectorAll('.stage-btn').forEach(btn=>btn.classList.toggle('active', Number(btn.dataset.stage)===stage)); }

async function renderStage(stage) {
  setStageActive(stage);
  score=0; answered=0; stageFinished=false; mistakes=[];
  if (!queue.length) {
    wordsBundle = await api('/api/words/to-learn');
    paywallEl.style.display = wordsBundle.paywall ? 'block' : 'none';
    queue = weightedMix(wordsBundle.reviewWords, wordsBundle.newWords);
  }
  if (!queue.length) {
    if (wordsBundle.paywall) {
      gameArea.innerHTML = `<h2>🎉 免费词库学完了！</h2><p class="muted">升级会员解锁完整 1693 词词库</p>`;
    } else {
      gameArea.innerHTML = `<h2>今天暂时没有待学习单词了 🎉</h2><p class="muted">明天再来，或去<a href="/wrong-words">错题本</a>复习</p>`;
    }
    return;
  }
  // ── Step 1: Learn first, then play ──
  const wordsForStage = sample(queue, Math.min(stage===3?4:stage===2?8:stage===4?5:10, queue.length));
  showLearnCards(wordsForStage, () => {
    if (stage===1) renderQuizStageWords(wordsForStage);
    if (stage===2) renderTypingStageWords(wordsForStage);
    if (stage===3) renderMatchStageWords(wordsForStage);
    if (stage===4) renderSentenceStageWords(wordsForStage);
  });
}

async function submitWord(wordId, isCorrect) {
  if (stageFinished) return;
  await api('/api/submit-answer', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ wordId, gameMode:'stage'+currentStage, isCorrect }) });
}

/* ══════ Stage finish with detailed results ══════ */
function buildMistakesHtml() {
  if (!mistakes.length) return '';
  const items = mistakes.map((m, i) => {
    const stageNames = { 1: '选择题', 2: '打字消灭', 3: '翻翻看', 4: '填词造句' };
    const stageLabel = stageNames[m.stage] || `关卡${m.stage}`;
    return `
      <div class="mistake-row">
        <div class="mistake-num">${i + 1}</div>
        <div class="mistake-body">
          <div class="mistake-head">
            <span class="mistake-word">${escapeHtml(m.word)}</span>
            <span class="pill" style="font-size:10px">${escapeHtml(stageLabel)}</span>
          </div>
          <div class="mistake-phonetic">[${escapeHtml(m.phonetic || '')}] ${escapeHtml(m.pos || '')}</div>
          <div class="mistake-line ${m.isCorrect ? 'mistake-correct' : 'mistake-wrong'}">
            <span class="mistake-label">正确答案：</span>
            <strong>${escapeHtml(m.meaning)}</strong>
          </div>
          <div class="mistake-line mistake-wrong">
            <span class="mistake-label">你的答案：</span>
            <span>${escapeHtml(m.myAnswer)}</span>
          </div>
        </div>
      </div>`;
  }).join('');
  return `
    <div class="mistakes-section">
      <div class="mistakes-header">❌ 答错 ${mistakes.length} 题</div>
      <div class="mistakes-list">${items}</div>
    </div>`;
}

async function finishStage(summaryHtml, skipUpdate) {
  if (stageFinished) return;
  stageFinished = true;
  if (!skipUpdate) {
    await api('/api/daily-task/update', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ stage: currentStage }) });
    taskData['stage'+currentStage+'_done'] = 1;
    renderTask();
    await renderStats();
  }
  const mistakesHtml = buildMistakesHtml();
  // Auto checkin if all 4 stages done (no visual distinction needed)
  const doneAll = [1,2,3,4].every(s => taskData['stage'+s+'_done']);
  if (doneAll && !user.streak_signed) {
    doCheckin().catch(() => {});
  }
  // Always allow continuing — never dead-end
  const nextLabel = currentStage >= 4 ? '🔄 回到第一关' : '下一关 →';
  const nextStageHtml = `<button class="option" id="btnNextStage">${nextLabel}</button>`;
  const retryHtml = `<button class="option" id="btnRetry">🔄 再来一次</button>`;
  gameArea.innerHTML = `${summaryHtml}${mistakesHtml}<div class="space"></div><div class="options">${retryHtml}${nextStageHtml}</div><div class="space"></div><a href="/">← 返回首页</a>`;
  const btnRetry = document.getElementById('btnRetry');
  const btnNextStage = document.getElementById('btnNextStage');

  async function doRetry() {
    stageFinished = false; score = 0; answered = 0; mistakes = [];
    wordsBundle = await api('/api/words/to-learn');
    paywallEl.style.display = wordsBundle.paywall ? 'block' : 'none';
    queue = weightedMix(wordsBundle.reviewWords, wordsBundle.newWords);
    if (!queue.length) {
      if (wordsBundle.paywall) {
        gameArea.innerHTML = `<h2>🎉 免费词库学完了！</h2><p class="muted">升级会员解锁完整 1693 词词库</p><div class="paywall"><p>联系客服微信获取兑换码</p></div>`;
      } else {
        gameArea.innerHTML = `<h2>太厉害了！</h2><p class="muted">你今天已经复习了所有待复习单词，明天再来吧！</p><a href="/">← 返回首页</a>`;
      }
      return;
    }
    const stage = currentStage;
    const wordsForRetry = sample(queue, Math.min(stage===3?4:stage===2?8:stage===4?5:10, queue.length));
    showLearnCards(wordsForRetry, () => {
      if (stage===1) renderQuizStageWords(wordsForRetry);
      if (stage===2) renderTypingStageWords(wordsForRetry);
      if (stage===3) renderMatchStageWords(wordsForRetry);
      if (stage===4) renderSentenceStageWords(wordsForRetry);
    });
  }

  if (btnRetry) btnRetry.addEventListener('click', doRetry);
  if (btnNextStage) btnNextStage.addEventListener('click', ()=>{
    if (currentStage >= 4) {
      currentStage = 1;
    } else {
      currentStage = currentStage + 1;
    }
    renderStage(currentStage);
  });
}

/* ══════ Learn Cards (show before playing) ══════ */
function showLearnCards(words, onDone) {
  let i = 0;
  preloadWordAudio(words);
  const showNext = () => {
    if (i >= words.length) { onDone(); return; }
    const w = words[i];
    const rawSentence = w.sentence || `The word \"${w.word}\" means ${w.meaning}.`;
    const displaySentence = rawSentence.replace(/<[^>]*>/g, `____`);
    gameArea.innerHTML = `
      <div class="learn-card">
        <div class="learn-stage-badge">📖 学习 · 关卡 ${currentStage}</div>
        <div class="word-with-audio"><div class="learn-word">${escapeHtml(w.word)}</div>${pronunciationButton(w.word, w.id)}</div>
        <div class="learn-phonetic">[${escapeHtml(w.phonetic||'')}] ${escapeHtml(w.pos||'')}</div>
        <div class="learn-meaning">${escapeHtml(w.meaning)}</div>
        <div class="learn-sentence">${escapeHtml(displaySentence)}</div>
        <div class="space"></div>
        <div class="muted text-sm">第 ${i+1}/${words.length} 个单词</div>
        <div class="space"></div>
        <div class="learn-actions" style="display:flex;gap:8px;justify-content:center">
          <button id="btnSkip" class="btn-skip" class="option" style="font-size:16px;background:#475569;flex:1;max-width:180px">⏭️ 跳过</button>
          <button id="btnRemember" class="option" style="font-size:16px;flex:1;max-width:180px">✅ 记住了</button>
        </div>
      </div>`;
    bindPronunciationButtons();
    speakWord(w.word, gameArea.querySelector('.pronounce-btn'), w.id);
    document.getElementById('btnRemember').addEventListener('click', ()=>{ i++; showNext(); });
    document.getElementById('btnSkip').addEventListener('click', ()=>{ i++; showNext(); });
  };
  showNext();
}

/* ══════ Stage 1: Quiz ─ animated answer buttons ══════ */
function renderQuizStageWords(questions) {
  let idx = 0;
  const next = () => {
    if (idx >= questions.length) {
      finishStage(`<h2>选择题完成</h2><p>得分：${score}/${questions.length}</p>`);
      return;
    }
    const word = questions[idx];
    const distractors = distinctOptions(word.meaning, questions.filter(w=>w.id!==word.id).map(w=>w.meaning), 3);
    if (distractors.length < 3) distractors.push('(无更多选项)');
    const options = fyshuffle([word.meaning, ...distractors]);
    gameArea.innerHTML = `
      <div class="word-with-audio"><div class="question">${escapeHtml(word.word)}</div>${pronunciationButton(word.word, word.id)}</div>
      <div class="muted">[${escapeHtml(word.phonetic||'')}] ${escapeHtml(word.pos||'')}</div>
      <div class="space"></div>
      <div class="options">${options.map(op=>`<button class="option" data-v="${escapeHtml(op)}">${escapeHtml(op)}</button>`).join('')}</div>
      <div class="space"></div>
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div>进度：${idx+1}/${questions.length}</div>
        <button id="btnSkipQuiz" class="btn-skip" class="secondary small">⏭️ 跳过</button>
      </div>`;

    bindPronunciationButtons();

    const btns = [...gameArea.querySelectorAll('.option')];

    btns.forEach(btn=>btn.addEventListener('click', async ()=>{
      const correct = btn.dataset.v === word.meaning;
      // Collect results first
      if (correct) {
        score++;
      } else {
        mistakes.push({
          word: word.word, meaning: word.meaning,
          phonetic: word.phonetic, pos: word.pos,
          myAnswer: btn.dataset.v, isCorrect: false,
          stage: currentStage
        });
      }
      // Disable all buttons immediately to prevent double-click
      btns.forEach(b => b.disabled = true);

      // Find correct answer button
      const correctBtn = btns.find(b => b.dataset.v === word.meaning);

      // Animate: wrong answer -> red shake, correct answer -> green pulse
      if (!correct) {
        btn.classList.add('option-wrong');
        correctBtn.classList.add('option-correct');
        // Wait for shake animation + delay, then advance
        setTimeout(() => {
          submitWord(word.id, correct);
          idx++; next();
        }, 800);
      } else {
        btn.classList.add('option-correct');
        // Quick advance for correct
        setTimeout(() => {
          submitWord(word.id, correct);
          idx++; next();
        }, 200);
      }
    }));

    // Skip button — skip ALL remaining questions in one click
    const skipBtn = document.getElementById('btnSkipQuiz');
    if (skipBtn) skipBtn.addEventListener('click', async () => {
      btns.forEach(b => b.disabled = true);
      const correctBtn = btns.find(b => b.dataset.v === word.meaning);
      if (correctBtn) correctBtn.classList.add('option-correct');
      // Submit current + all remaining
      await submitWord(word.id, false);
      for (let k = idx + 1; k < questions.length; k++) {
        await submitWord(questions[k].id, false);
      }
      idx = questions.length; // jump to end
      next();
    });
  };
  next();
}

/* ══════ Stage 2: Typing ─ animated word zapping + input feedback ══════ */
function renderTypingStageWords(words) {
  const boxW = 520, boxH = 360;
  const count = words.length;
  // Distribute words evenly across the width with random jitter
  const cols = Math.min(count, 5);
  const colWidth = Math.floor(boxW / cols);
  let active = words.map((w, i) => {
    const col = i % cols;
    const baseX = col * colWidth + 10;
    const jitterX = Math.floor(Math.random() * Math.max(colWidth - 110, 20));
    const jitterY = Math.floor(Math.random() * 25);
    return {
      ...w,
      x: Math.min(baseX + jitterX, boxW - 110),
      y: 5 + jitterY + Math.floor(i / cols) * 30
    };
  });
  gameArea.innerHTML = `
    <div class="typing-game" id="typingBox" style="height:${boxH}px;overflow:hidden"></div>
    <div class="space"></div>
    <div class="muted">输入中文释义，打掉英文单词</div>
    <input class="typing-input" id="typingInput" placeholder="输入释义..." autocomplete="off" />
    <div class="space"></div>
    <button id="btnSkipTyping" class="btn-skip" class="secondary small" style="width:100%">⏭️ 跳过当前词</button>
    <div id="typingStatus"></div>`;
  const box = document.getElementById('typingBox');
  const input = document.getElementById('typingInput');
  const statusEl = document.getElementById('typingStatus');
  let finished = false;
  let lastTyped = '';

  function draw() {
    box.innerHTML = '';
    active.forEach(item => {
      const el = document.createElement('div');
      el.className = 'falling';
      el.style.left = item.x + 'px';
      el.style.top = item.y + 'px';
      el.textContent = item.word;
      el.title = '点击朗读 ' + item.word;
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.addEventListener('click', () => speakWord(item.word, el, item.id));
      el.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          speakWord(item.word, el, item.id);
        }
      });
      box.appendChild(el);
    });
  }
  draw();

  const timer = setInterval(async () => {
    if (finished) return;
    active.forEach(a => a.y += 6);
    draw();
    if (active.some(a => a.y > boxH - 30)) {
      finished = true; clearInterval(timer);
      // Record all remaining words as mistakes
      for (const a of active) {
        mistakes.push({
          word: a.word, meaning: a.meaning,
          phonetic: a.phonetic, pos: a.pos,
          myAnswer: '(未消灭)', isCorrect: false,
          stage: currentStage
        });
        await submitWord(a.id, false);
      }
      finishStage(`<h2>有单词掉到底了</h2><p>得分 ${score}/${words.length}</p>`);
    }
  }, 800);

  input.addEventListener('keydown', async e => {
    if (e.key !== 'Enter' || finished) return;
    const val = input.value.trim();
    if (!val) return;
    lastTyped = val;
    input.value = '';
    const idx = active.findIndex(a => a.meaning.includes(val) || val.includes(a.meaning));
    if (idx >= 0) {
      const hit = active[idx];

      // Animate: zap the falling word
      const fallingWords = box.querySelectorAll('.falling');
      if (fallingWords[idx]) {
        const el = fallingWords[idx];
        el.classList.add('zapped');
        // Create burst particles (small text elements)
        for (let p = 0; p < 5; p++) {
          const particle = document.createElement('div');
          particle.className = 'falling';
          particle.style.cssText = `
            left:${hit.x + Math.random()*30 - 15}px;
            top:${hit.y}px;
            background:rgba(34,197,94,.8);
            font-size:10px;
            pointer-events:none;
            animation: floatUp .4s ease forwards;
          `;
          particle.textContent = '✨';
          box.appendChild(particle);
          setTimeout(() => particle.remove(), 500);
        }
      }

      active.splice(idx, 1); score++; await submitWord(hit.id, true);

      // Green flash on input
      input.classList.add('match-hit');
      setTimeout(() => input.classList.remove('match-hit'), 300);

      draw();
      if (!active.length) {
        finished = true; clearInterval(timer);
        finishStage(`<h2>全消灭了！</h2><p>得分 ${score}/${words.length}</p>`);
      }
    } else {
      // Red shake on input for miss
      statusEl.textContent = `❌ "${val}" 无匹配单词`;
      input.classList.add('match-miss');
      setTimeout(() => {
        statusEl.textContent = '';
        input.classList.remove('match-miss');
      }, 1500);
    }
  });
  input.focus();

  // Skip button: skip ALL remaining
  document.getElementById('btnSkipTyping').addEventListener('click', async () => {
    if (finished || !active.length) return;
    // Submit all remaining as skipped
    for (const a of active) {
      await submitWord(a.id, false);
    }
    active.length = 0;
    finished = true; clearInterval(timer);
    draw();
    finishStage(`<h2>已全部跳过</h2><p>得分 ${score}/${words.length}</p>`);
  });
}

/* ══════ Stage 3: Match ─ animated pair feedback ══════ */
function renderMatchStageWords(words) {
  const cards = fyshuffle(words.flatMap(w => [{ type:'word', key:w.id, text:w.word, word:w }, { type:'meaning', key:w.id, text:w.meaning, word:w }]));
  let open = [], matched = 0;
  let locked = false; // prevent clicks during animation
  const mistakeSet = new Set(); // track word ids that were mismatched at least once
  gameArea.innerHTML = `<div class="match-grid">${cards.map((c,i)=>`<button class="match-card" data-i="${i}">?</button>`).join('')}</div><div class="space"></div><div style="display:flex;gap:8px;align-items:center"><div id="matchStatus" style="flex:1"></div><button id="btnSkipMatch" class="btn-skip" class="secondary small">⏭️ 跳过全部</button></div>`;
  const btns = [...gameArea.querySelectorAll('.match-card')];
  function refresh() {
    btns.forEach((btn,i) => {
      const c = cards[i];
      btn.textContent = (open.includes(i) || c.matched) ? c.text : '?';
      btn.classList.toggle('open', open.includes(i));
      btn.classList.toggle('matched', !!c.matched);
    });
  }
  btns.forEach(btn=>btn.addEventListener('click', async ()=>{
    if (locked) return;
    const i = Number(btn.dataset.i);
    if (cards[i].matched || open.includes(i) || open.length===2) return;
    if (cards[i].type === 'word') speakWord(cards[i].word.word, btn, cards[i].word.id);
    open.push(i); refresh();
    if (open.length === 2) {
      locked = true;
      const [a,b] = open;
      if (cards[a].key === cards[b].key && cards[a].type !== cards[b].type) {
        // Match success: add matched class with burst animation
        cards[a].matched = cards[b].matched = true;
        matched++; score++;
        await submitWord(cards[a].word.id, true);
        open = []; locked = false; refresh();
        // Briefly glow the matched pair
        btns[a].classList.add('matched');
        btns[b].classList.add('matched');
        if (matched === words.length) {
          // Record words that were mismatched
          words.forEach(w => {
            if (mistakeSet.has(w.id)) {
              mistakes.push({
                word: w.word, meaning: w.meaning,
                phonetic: w.phonetic, pos: w.pos,
                myAnswer: '(翻错后配对成功)', isCorrect: false,
                stage: currentStage
              });
            }
          });
          if (!mistakes.length) mistakes.push({ word: '—', meaning: '—', phonetic: '', pos: '', myAnswer: '—', isCorrect: true, stage: currentStage });
          finishStage(`<h2>配对完成</h2><p>得分 ${score}/${words.length}</p>`);
        }
      } else {
        // Mismatch: red flash then flip back
        [a, b].forEach(idx => { mistakeSet.add(cards[idx].key); });
        const wa = cards[a].word.id, wb = cards[b].word.id;

        // Flash red
        btns[a].classList.add('match-miss');
        btns[b].classList.add('match-miss');

        setTimeout(() => {
          btns[a].classList.remove('match-miss');
          btns[b].classList.remove('match-miss');
          open = [];
          locked = false;
          refresh();
        }, 600);

        await submitWord(wa, false); if (wa!==wb) await submitWord(wb, false);
      }
    }
  }));
  refresh();

  // Skip all: auto-complete remaining
  document.getElementById('btnSkipMatch').addEventListener('click', () => {
    if (locked) return;
    locked = true;
    words.forEach(w => {
      cards.forEach(c => { if (c.key === w.id) c.matched = true; });
    });
    matched = words.length;
    refresh();
    finishStage(`<h2>配对完成（已跳过）</h2><p>得分 ${score}/${words.length}</p>`);
  });
}

/* ══════ Stage 4: Sentence ─ animated answer buttons ══════ */
function renderSentenceStageWords(words) {
  let idx = 0;
  const next = () => {
    if (idx >= words.length) {
      finishStage(`<h2>填词完成</h2><p>得分：${score}/${words.length}</p>`);
      return;
    }
    const w = words[idx];
    const rawSentence = w.sentence || `The word \"${w.word}\" means ${w.meaning}.`;
    const sentence = rawSentence.replace(/<[^>]*>/g, `____`);
    const distractors = distinctOptions(w.word, queue.filter(x=>x.id!==w.id).map(x=>x.word), 3);
    if (distractors.length < 3) distractors.push(w.word === 'I' ? 'me' : 'I');
    const options = fyshuffle([w.word, ...distractors]);
    gameArea.innerHTML = `
      <div class="sentence-box">${escapeHtml(sentence)}</div>
      <div class="sentence-audio">${pronunciationButton(w.word, w.id, '朗读答案单词')}</div>
      <div class="muted">提示：${escapeHtml(w.meaning)}</div>
      <div class="space"></div>
      <div class="options">${options.map(op=>`<button class="option" data-v="${escapeHtml(op)}">${escapeHtml(op)}</button>`).join('')}</div>
      <div class="space"></div>
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div>进度：${idx+1}/${words.length}</div>
        <button id="btnSkipSent" class="btn-skip" class="secondary small">⏭️ 跳过</button>
      </div>`;

    bindPronunciationButtons();

    const btns = [...gameArea.querySelectorAll('.option')];

    btns.forEach(btn=>btn.addEventListener('click', async ()=>{
      const correct = btn.dataset.v === w.word;
      if (correct) {
        score++;
      } else {
        mistakes.push({
          word: w.word, meaning: w.word,
          phonetic: w.phonetic, pos: w.pos,
          myAnswer: btn.dataset.v, isCorrect: false,
          stage: currentStage
        });
      }
      // Disable all buttons
      btns.forEach(b => b.disabled = true);

      const correctBtn = btns.find(b => b.dataset.v === w.word);

      if (!correct) {
        btn.classList.add('option-wrong');
        correctBtn.classList.add('option-correct');
        setTimeout(() => {
          submitWord(w.id, correct);
          idx++; next();
        }, 800);
      } else {
        btn.classList.add('option-correct');
        setTimeout(() => {
          submitWord(w.id, correct);
          idx++; next();
        }, 200);
      }
    }));

    // Skip button for sentence — skip ALL remaining
    const skipBtn = document.getElementById('btnSkipSent');
    if (skipBtn) skipBtn.addEventListener('click', async () => {
      btns.forEach(b => b.disabled = true);
      const correctBtn = btns.find(b => b.dataset.v === w.word);
      if (correctBtn) correctBtn.classList.add('option-correct');
      await submitWord(w.id, false);
      for (let k = idx + 1; k < words.length; k++) {
        await submitWord(words[k].id, false);
      }
      idx = words.length;
      next();
    });
  };
  next();
}

init().catch(err => {
  gameArea.innerHTML = `<p class="message-bad">${escapeHtml(err.message)}</p>`;
});
