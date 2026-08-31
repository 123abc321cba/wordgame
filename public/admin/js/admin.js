/* ═════════════════════════════════════════════════════
   Word Game Admin Panel — Complete SPA
   ═════════════════════════════════════════════════════ */

(function() {
  'use strict';

  let adminToken = localStorage.getItem('admin_token');

  /* ── Utils ── */
  const H = s => String(s||'').replace(/[&<>\"]/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;' }[m]));
  const T = ts => { if(!ts) return '-'; const d = new Date(ts<1e12?ts*1000:ts); return `${d.getMonth()+1}/${d.getDate()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`; };
  const D = ts => { if(!ts) return '-'; const d = new Date(ts<1e12?ts*1000:ts); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
  const FM = m => ({ stage1:'选择题', stage2:'打字消灭', stage3:'翻翻看', stage4:'填词' }[m] || m || '-');

  function toast(msg, ok=true) {
    const t = document.createElement('div'); t.className = 'admin-toast '+(ok?'t-ok':'t-err'); t.textContent=msg;
    document.body.appendChild(t); setTimeout(()=>t.remove(),2500);
  }

  async function api(url, opts={}) {
    const h = { ...(opts.headers||{}) };
    if (adminToken) h['Authorization'] = 'Bearer '+adminToken;
    let res;
    try { res = await fetch(url, { ...opts, headers: h }); }
    catch(e) { throw new Error('网络请求失败，请检查服务器连接'); }
    let data;
    try { data = await res.json(); } catch(e) { throw new Error('服务器返回异常'); }
    if (res.status === 401) {
      localStorage.removeItem('admin_token');
      adminToken = null;
      if (url !== '/api/admin/login') showLogin();
      throw new Error('密码错误或登录已过期，请重新登录');
    }
    if (!res.ok) throw new Error(data.error || '请求失败');
    return data;
  }

  function pagination(el, data, cb) {
    if (data.totalPages <= 1) { el.innerHTML=''; return; }
    let h = '';
    for (let p=1;p<=data.totalPages;p++) {
      h += `<button class="pg-btn${p===data.page?' active':''}" onclick="void(0)">${p}</button>`;
    }
    h += `<span>共 ${data.total} 条</span>`;
    el.innerHTML = h;
    Array.from(el.querySelectorAll('.pg-btn')).forEach(b => {
      b.addEventListener('click', ()=>{ const p=Number(b.textContent); if(p!==data.page) cb(p); });
    });
  }

  /* ── Auth ── */
  function showLogin() {
    document.body.innerHTML = renderLogin();
    const pw = document.getElementById('loginPw');
    const btn = document.getElementById('loginBtn');
    btn.onclick = async () => {
      const v = pw.value.trim(); if(!v) return toast('请输入密码',false);
      btn.disabled = true; btn.textContent = '登录中...';
      try {
        const d = await api('/api/admin/login', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({password:v}) });
        localStorage.setItem('admin_token', d.token);
        adminToken = d.token;
        init();
      } catch(e) { toast(e.message,false); btn.disabled=false; btn.textContent='登录'; }
    };
    pw.addEventListener('keydown', e => { if(e.key==='Enter') btn.click(); });
  }

  function renderLogin() {
    return `<div class="login-wrap"><div class="login-card">
  <h2>🗡️ Word Game</h2><p class="sub">管理后台</p>
  <input id="loginPw" type="password" placeholder="管理员密码" autofocus />
  <button id="loginBtn" class="btn">登录</button>
  <div class="sub" style="font-size:12px;margin-top:8px">请输入管理员密码</div>
</div></div>`;
  }

  /* ── Init ── */
  async function init() {
    if (!adminToken) { showLogin(); return; }
    try {
      await api('/api/admin/check');
    } catch(e) {
      showLogin();
      return;
    }
    buildLayout();
  }

  /* ── Build the entire DOM ── */
  function buildLayout() {
    document.title = 'Word Game 管理后台';
    document.body.innerHTML = `<div class="admin-layout">
  <nav class="side">
    <div class="side-hd"><strong>🗡️ Word Game</strong><div class="sm">管理后台</div></div>
    <a data-p="dashboard" class="active"><span class="ic">📊</span> 仪表盘</a>
    <a data-p="users"><span class="ic">👥</span> 用户管理</a>
    <a data-p="codes"><span class="ic">🎫</span> 兑换码</a>
    <a data-p="announcements"><span class="ic">📢</span> 公告管理</a>
    <a data-p="feedback"><span class="ic">💬</span> 投诉反馈</a>
    <a data-p="logs"><span class="ic">📋</span> 学习记录</a>
    <a data-p="stats"><span class="ic">📈</span> 数据统计</a>
    <a id="navLogout"><span class="ic">🚪</span> 退出</a>
  </nav>
  <main class="content">
    <div class="view active" id="v-dashboard"></div>
    <div class="view" id="v-users"></div>
    <div class="view" id="v-codes"></div>
    <div class="view" id="v-announcements"></div>
    <div class="view" id="v-feedback"></div>
    <div class="view" id="v-logs"></div>
    <div class="view" id="v-stats"></div>
  </main>
</div>`;

    /* ── Nav ── */
    document.querySelectorAll('.side a[data-p]').forEach(a => {
      a.addEventListener('click', e => {
        e.preventDefault();
        const p = a.dataset.p;
        document.querySelectorAll('.side a[data-p]').forEach(x=>x.classList.remove('active'));
        document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));
        a.classList.add('active');
        document.getElementById('v-'+p).classList.add('active');
        loadView(p);
      });
    });
    document.getElementById('navLogout').addEventListener('click', () => {
      localStorage.removeItem('admin_token'); adminToken = null; showLogin();
    });

    loadView('dashboard');
  }

  const loaders = {};
  function loadView(name) {
    if (!loaders[name]) loaders[name] = createLoader(name);
    loaders[name]();
  }

  function createLoader(name) {
    const m = { dashboard:loadDashboard, users:loadUsers, codes:loadCodes, announcements:loadAnnouncements, feedback:loadFeedback, logs:loadLogs, stats:loadStats };
    return m[name] || (()=>{});
  }

  /* ══════ DASHBOARD ══════ */
  async function loadDashboard() {
    const el = document.getElementById('v-dashboard');
    el.innerHTML = '<h2>仪表盘</h2><div class="loading">加载中...</div>';
    const d = await api('/api/admin/dashboard');
    const s = d;
    el.innerHTML = `<h2>仪表盘</h2>
<div class="stats-row">
  <div class="scard s-blue"><div class="sn">${s.totalUsers}</div><div class="sl">总用户</div><div class="ss">24h新增 +${s.users24h}</div></div>
  <div class="scard s-green"><div class="sn">${s.vipUsers}</div><div class="sl">付费会员</div><div class="ss">${s.totalUsers?Math.round(s.vipUsers/s.totalUsers*100):0}% 付费率</div></div>
  <div class="scard s-warn"><div class="sn">${s.todayActiveUsers}</div><div class="sl">今日活跃</div><div class="ss">${s.logs24h}次答题 ${s.accuracy24h}%正确</div></div>
  <div class="scard"><div class="sn">${s.totalWords}</div><div class="sl">学习词条</div><div class="ss">${s.totalLogs}次练习</div></div>
</div>
<div class="grid2">
  <div class="card"><div class="ch"><h3>近7日活跃</h3></div><div class="chart-bar">${chartBars(s.dailyStats, 'activeUsers', 120)}</div></div>
  <div class="card"><div class="ch"><h3>最近注册</h3></div>
    <table><thead><tr><th>用户</th><th>注册时间</th><th>身份</th></tr></thead>
    <tbody>${s.recentRegistrations.map(u=>`<tr><td>${H(u.username)}</td><td>${D(u.created_at)}</td><td>${u.is_vip?'<b class="t-vip">会员</b>':'<b class="t-free">免费</b>'}</td></tr>`).join('')||'<tr><td colspan="3" class="muted">暂无</td></tr>'}</tbody></table>
  </div>
</div>
<div class="card"><div class="ch"><h3>最近学习记录</h3></div>
<table><thead><tr><th>时间</th><th>用户</th><th>单词</th><th>模式</th><th>结果</th></tr></thead>
<tbody>${s.recentLogs.map(l=>`<tr><td>${T(l.answered_at)}</td><td>${H(l.username||'#')}</td><td>${H(l.word_text||'#')}</td><td>${FM(l.game_mode)}</td><td>${l.is_correct?'<b class="t-ok">✓</b>':'<b class="t-err2">✗</b>'}</td></tr>`).join('')||'<tr><td colspan="5" class="muted">暂无</td></tr>'}</tbody></table>
</div>`;
  }

  /* ══════ USERS ══════ */
  let userPage=1, userQuery='';
  async function loadUsers() {
    const el = document.getElementById('v-users');
    el.innerHTML = `<h2>用户管理</h2><div class="card">
<div class="ch"><h3>用户列表</h3><div class="row">
  <input id="uSearch" placeholder="搜索用户名/ID" value="${H(userQuery)}"/>
  <select id="uVip"><option value="">全部</option><option value="yes">会员</option><option value="no">非会员</option></select>
  <select id="uSort"><option value="-created_at">注册时间↓</option><option value="created_at">注册时间↑</option><option value="-log_count">学习次数↓</option><option value="username">用户名</option></select>
  <button id="uBtn" class="btn">搜索</button>
</div></div>
<table><thead><tr><th>ID</th><th>用户名</th><th>身份</th><th>到期</th><th>目标</th><th>已学</th><th>次数</th><th>活跃</th><th>注册</th><th>操作</th></tr></thead><tbody id="uTbl"></tbody></table>
<div id="uPg" class="pgn"></div></div>`;

    document.getElementById('uBtn').addEventListener('click', ()=>{ userPage=1; doLoadUsers(); });
    document.getElementById('uSearch').addEventListener('keydown', e=>{ if(e.key==='Enter'){ userPage=1; doLoadUsers(); } });
    doLoadUsers();
  }
  async function doLoadUsers() {
    const search = document.getElementById('uSearch').value;
    const vip = document.getElementById('uVip').value;
    const sort = document.getElementById('uSort').value;
    const p = new URLSearchParams({ page:userPage, pageSize:20, search, vip, sort });
    const d = await api('/api/admin/users?'+p);
    document.getElementById('uTbl').innerHTML = d.items.map(u => {
      let tag = '<b class="t-free">免费</b>';
      if (u.is_vip) tag = '<b class="t-vip">会员</b>';
      const goalPresets = { light:'🌱', normal:'📖', serious:'🎯', hard:'💪', insane:'🔥', custom:'✏️' };
      const goalEmoji = goalPresets[u.daily_goal_preset] || '📖';
      return `<tr><td>${u.id}</td><td><strong>${H(u.username)}</strong></td><td>${tag}</td><td>${u.vip_expire_at?D(u.vip_expire_at):'-'}</td><td>${goalEmoji} ${u.daily_goal||10}词</td><td>${u.word_count}</td><td>${u.log_count}</td><td>${u.last_active_date||'-'}</td><td>${D(u.created_at)}</td><td><button class="btn-sm" data-uid="${u.id}">详情</button></td></tr>`;
    }).join('') || '<tr><td colspan="10" class="muted text-center">无匹配</td></tr>';
    pagination(document.getElementById('uPg'), d, p=>{ userPage=p; doLoadUsers(); });
    document.querySelectorAll('#uTbl button[data-uid]').forEach(b => b.addEventListener('click', ()=>{ viewUser(Number(b.dataset.uid)); }));
  }

  async function viewUser(id) {
    const u = await api('/api/admin/users/'+id);
    let vipTag = u.is_vip ? '<b class="t-vip">会员</b>' : '<b class="t-free">免费</b>';
    if (u.vip_level>0 && !u.is_vip) vipTag += ' <b class="t-exp">已过期</b>';
    const totalA = u.logs.length, correctA = u.logs.filter(l=>l.is_correct).length;
    const acc = totalA>0?Math.round(correctA/totalA*100):0;

    const lc = {1:0,2:0,3:0,4:0,5:0};
    u.word_progress.forEach(p=>{ lc[p.familiarity_level]=(lc[p.familiarity_level]||0)+1; });
    const maxL = Math.max(1,...Object.values(lc));
    const lvBars = [1,2,3,4,5].map(lv=>{
      const w = Math.max(2, (lc[lv]/maxL)*100);
      const cc = ['#f87171','#fbbf24','#3b82f6','#22c55e','#a855f7'];
      return `<div class="lseg"><div class="lfill" style="width:${w}%;background:${cc[lv-1]}"></div><span class="ltxt">Lv${lv}: ${lc[lv]}</span></div>`;
    }).join('');

    const recentL = u.logs.slice(0,15);
    const emailStatus = u.email_verified ? `<b class="t-ok">已绑定</b> ${H(u.email || '')}${u.require_email_code ? ' · 登录验证开启' : ' · 登录验证关闭'}` : '<b class="t-free">未绑定</b>';

    showModal(`
  <div style="display:flex;justify-content:space-between;align-items:start">
    <div><h3>${H(u.username)} ${vipTag}</h3><span class="text-sm muted">ID:${u.id} · 注册:${D(u.created_at)}${u.vip_expire_at?' · 到期:'+D(u.vip_expire_at):''}</span></div>
    <div class="row"><button class="btn-sm" onclick="window._editUser(${u.id})">编辑</button><button class="btn-sm btn-d" onclick="window._delUser(${u.id})">删除</button></div>
  </div>
  <hr/>
  <div class="stats-row stats-row-3"><div class="scard"><div class="sn">${u.word_progress.length}</div><div class="sl">已学单词</div></div><div class="scard"><div class="sn">${totalA}</div><div class="sl">答题次数</div></div><div class="scard s-green"><div class="sn">${acc}%</div><div class="sl">正确率</div></div></div>
  <div class="stats-row stats-row-3"><div class="scard s-blue"><div class="sn">${u.daily_goal||10} 词</div><div class="sl">每日目标</div></div><div class="scard"><div class="sn">${u.learned_count||0}/${u.total_words||100}</div><div class="sl">学习进度</div></div><div class="scard s-warn"><div class="sn">${u.estimated_days||0} 天</div><div class="sl">预计完成</div></div></div>
  <div class="card"><div class="ch"><h3>安全设置</h3></div><p class="muted">邮箱：${emailStatus}</p><p class="muted">认证器：${u.totp_enabled ? '<b class="t-ok">已开启</b>' : '<b class="t-free">未开启</b>'}</p></div>
  <div class="card"><div class="ch"><h3>熟练度分布</h3></div><div class="lv-row">${lvBars}</div></div>
  <div class="card"><div class="ch"><h3>最近答题</h3></div><table><thead><tr><th>单词</th><th>释义</th><th>级别</th><th>结果</th><th>时间</th></tr></thead><tbody>${recentL.map(l=>`<tr><td>${H(l.word||'#')}</td><td class="trunc">${H(l.meaning||'')}</td><td>${l.familiarity_level||'-'}</td><td>${l.is_correct?'<b class="t-ok">✓</b>':'<b class="t-err2">✗</b>'}</td><td>${T(l.answered_at)}</td></tr>`).join('')||'<tr><td colspan="5" class="muted">暂无</td></tr>'}</tbody></table></div>
  <div class="card"><div class="ch"><h3>单词学习详情</h3></div><div style="max-height:300px;overflow-y:auto"><table><thead><tr><th>单词</th><th>释义</th><th>熟练度</th><th>正确/错误</th><th>最近复习</th></tr></thead><tbody>${u.word_progress.map(p=>`<tr><td>${H(p.word)}</td><td class="trunc">${H(p.meaning)}</td><td>Lv${p.familiarity_level}</td><td>${p.correct_count}/${p.wrong_count}</td><td>${D(p.last_reviewed_at)}</td></tr>`).join('')||'<tr><td colspan="5" class="muted">暂无</td></tr>'}</tbody></table></div></div>
  ${u.redeemed_codes.length?`<div class="card"><div class="ch"><h3>已用兑换码</h3></div><table><thead><tr><th>兑换码</th><th>天数</th><th>使用时间</th></tr></thead><tbody>${u.redeemed_codes.map(c=>`<tr><td class="mono">${c.code}</td><td>${c.duration_days}天</td><td>${D(c.used_at)}</td></tr>`).join('')}</tbody></table></div>`:''}
  `);
    window._editUser = async function(_id) {
      closeModal();
      // Quick actions modal
      const userData = await api('/api/admin/users/' + _id);
      showModal(`
        <h3>编辑用户: ${H(userData.username)}</h3>
        <div class="mt8"><label>加会员天数:</label><div class="row mt8">
          <button class="btn-sm" onclick="window._addVip(${_id},7)">+7天</button>
          <button class="btn-sm" onclick="window._addVip(${_id},30)">+30天</button>
          <button class="btn-sm" onclick="window._addVip(${_id},90)">+90天</button>
          <button class="btn-sm" onclick="window._addVip(${_id},365)">+365天</button>
        </div></div>
        ${userData.banned
          ? `<button class="btn btn-accent mt8" onclick="window._toggleBan(${_id},false)">🔓 解封用户</button>`
          : `<button class="btn btn-d mt8" onclick="window._toggleBan(${_id},true)">🚫 封禁用户</button>`}
        ${(userData.totp_enabled || userData.totp_pending)
          ? `<button class="btn btn-d mt8" onclick="window._disableTotp(${_id})">🔐 关闭2FA认证器</button>`
          : `<div class="muted mt8">认证器：未开启</div>`}
        ${userData.email_verified
          ? `<button class="btn btn-d mt8" onclick="window._disableEmail(${_id})">📧 关闭邮箱验证</button>`
          : `<div class="muted mt8">邮箱验证：未绑定</div>`}
        <hr class="mt8"/>
        <div class="mt8"><label>修改用户名:</label><input id="editName" value="${H(userData.username)}" class="mt8"/></div>
        <button class="btn mt8" onclick="window._saveEdit(${_id})">保存修改</button>
      `);
    };
    window._addVip = async function(_id, days) {
      await api(`/api/admin/users/` + _id, { method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({add_vip_days:days}) });
      toast('已增加 ' + days + ' 天会员');
      closeModal();
      loadUsers();
    };
    window._disableTotp = async function(_id) {
      if(!confirm('确定关闭该用户的2FA认证器？关闭后用户可改用其他已开启验证方式登录。')) return;
      await api(`/api/admin/users/` + _id, { method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({disable_totp:true}) });
      toast('2FA认证器已关闭');
      closeModal();
      loadUsers();
    };
    window._disableEmail = async function(_id) {
      if(!confirm('确定关闭该用户的邮箱验证？会解绑邮箱并关闭邮箱登录验证码。')) return;
      await api(`/api/admin/users/` + _id, { method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({disable_email:true}) });
      toast('邮箱验证已关闭');
      closeModal();
      loadUsers();
    };
    window._toggleBan = async function(_id, ban) {
      if(!confirm(ban?'确定封禁该用户？封禁后无法登录。':'确定解封该用户？')) return;
      await api(`/api/admin/users/` + _id, { method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({banned:ban}) });
      toast(ban?'用户已封禁':'用户已解封');
      closeModal();
      loadUsers();
    };
    window._saveEdit = async function(_id) {
      const name = document.getElementById('editName').value.trim();
      await api(`/api/admin/users/` + _id, { method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({username:name}) });
      toast('修改已保存');
      closeModal();
      loadUsers();
    };
    window._delUser = async function(_id) { closeModal(); if(!confirm('确定删除该用户及其所有数据？此操作不可恢复！')) return; await api(`/api/admin/users/${_id}`,{method:'DELETE'}); toast('已删除'); loadUsers(); };
  }

  /* ══════ CODES ══════ */
  let codePage=1;
  async function loadCodes() {
    const el = document.getElementById('v-codes');
    el.innerHTML = `<h2>兑换码管理</h2>
<div class="card"><div class="ch"><h3>生成兑换码</h3><div class="row"><select id="cDur"><option value="7">7天</option><option value="30" selected>30天</option><option value="90">90天</option><option value="180">180天</option><option value="365">365天</option></select><input id="cCnt" type="number" value="10" min="1" max="200" style="width:80px"/><button id="cGen" class="btn btn-accent">生成</button></div></div><div id="cResult" class="mt8"></div></div>
<div class="card"><div class="ch"><h3>兑换码列表</h3><div class="row"><input id="cSearch" placeholder="搜索兑换码"/><select id="cUsed"><option value="">全部</option><option value="no">未使用</option><option value="yes">已使用</option></select><button id="cBtn" class="btn">搜索</button></div></div>
<table><thead><tr><th>兑换码</th><th>天数</th><th>状态</th><th>使用者</th><th>使用时间</th><th>创建时间</th><th>操作</th></tr></thead><tbody id="cTbl"></tbody></table>
<div id="cPg" class="pgn"></div></div>`;

    document.getElementById('cGen').addEventListener('click', async ()=>{
      const d = document.getElementById('cDur').value, c = Number(document.getElementById('cCnt').value);
      const r = await api('/api/admin/generate-code', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({duration_days:Number(d),count:c}) });
      document.getElementById('cResult').innerHTML = `<div><b>已生成 ${r.count} 个兑换码（${r.duration_days}天）:</b></div><div class="mt8 mono-wrap">${r.codes.map(c=>`<span class="code-chip" onclick="navigator.clipboard.writeText('${c}');toast('已复制: ${c}')">${c}</span>`).join(' ')}</div>`;
      doLoadCodes();
    });

    document.getElementById('cBtn').addEventListener('click', ()=>{ codePage=1; doLoadCodes(); });
    doLoadCodes();
  }
  async function doLoadCodes() {
    const s = document.getElementById('cSearch').value, u = document.getElementById('cUsed').value;
    const p = new URLSearchParams({ page:codePage, pageSize:20, search:s, used:u });
    const d = await api('/api/admin/codes?'+p);
    document.getElementById('cTbl').innerHTML = d.items.map(c => `
      <tr><td class="mono">${c.code}</td><td>${c.duration_days}天</td>
        <td>${c.used_by_user_id?`<b class="t-err2">已使用</b>`:'<b class="t-ok">未使用</b>'}</td>
        <td>${c.used_by_username ? H(c.used_by_username) : '-'}</td>
        <td>${c.used_at?D(c.used_at):'-'}</td><td>${D(c.created_at)}</td>
        <td>${!c.used_by_user_id?`<button class="btn-sm btn-d" data-code="${c.code}">删除</button>`:''}</td></tr>
    `).join('') || '<tr><td colspan="7" class="muted text-center">无匹配</td></tr>';
    pagination(document.getElementById('cPg'), d, p=>{ codePage=p; doLoadCodes(); });
    document.querySelectorAll('#cTbl button[data-code]').forEach(b => b.addEventListener('click', async ()=>{
      if(!confirm(`删除未使用的兑换码 ${b.dataset.code}？`)) return;
      await api(`/api/admin/codes/${b.dataset.code}`, { method:'DELETE' });
      toast('已删除'); doLoadCodes();
    }));
  }

  /* ══════ LOGS ══════ */
  let logPage=1;
  async function loadLogs() {
    const el = document.getElementById('v-logs');
    el.innerHTML = `<h2>学习记录</h2><div class="card">
<div class="ch"><h3>记录列表</h3><div class="row"><input id="lSearch" placeholder="用户ID/单词ID"/><input id="lDate" type="date"/><select id="lMode"><option value="">全部模式</option><option value="stage1">选择题</option><option value="stage2">打字消灭</option><option value="stage3">翻翻看</option><option value="stage4">填词</option></select><select id="lCorrect"><option value="">全部</option><option value="yes">正确</option><option value="no">错误</option></select><button id="lBtn" class="btn">搜索</button></div></div>
<table><thead><tr><th>ID</th><th>用户</th><th>单词</th><th>释义</th><th>模式</th><th>结果</th><th>时间</th></tr></thead><tbody id="lTbl"></tbody></table>
<div id="lPg" class="pgn"></div></div>`;
    document.getElementById('lBtn').addEventListener('click', ()=>{ logPage=1; doLoadLogs(); });
    doLoadLogs();
  }
  async function doLoadLogs() {
    const s = document.getElementById('lSearch').value, d = document.getElementById('lDate').value;
    const m = document.getElementById('lMode').value, c = document.getElementById('lCorrect').value;
    const p = new URLSearchParams({ page:logPage, pageSize:20, search:s, date:d, mode:m, correct:c });
    const data = await api('/api/admin/logs?'+p);
    document.getElementById('lTbl').innerHTML = data.items.map(l => `
      <tr><td>${l.id}</td><td>${H(l.username)}</td><td>${H(l.word_text)}</td><td class="trunc">${H(l.word_meaning)}</td>
        <td>${FM(l.game_mode)}</td><td>${l.is_correct?'<b class="t-ok">✓</b>':'<b class="t-err2">✗</b>'}</td><td>${T(l.answered_at)}</td></tr>
    `).join('') || '<tr><td colspan="7" class="muted text-center">无匹配</td></tr>';
    pagination(document.getElementById('lPg'), data, p=>{ logPage=p; doLoadLogs(); });
  }

  /* ══════ STATS ══════ */
  async function loadStats() {
    const el = document.getElementById('v-stats');
    el.innerHTML = '<h2>数据统计</h2><div class="loading">加载中...</div>';
    const d = await api('/api/admin/stats');
    const o = d.overview;
    el.innerHTML = `<h2>数据统计</h2>
<div class="stats-row">
  <div class="scard s-blue"><div class="sn">${o.totalUsers}</div><div class="sl">总用户</div><div class="ss">付费率 ${o.vipRate}%</div></div>
  <div class="scard s-green"><div class="sn">${o.totalWordsLearned}</div><div class="sl">已学词条</div><div class="ss">${o.totalLogs}次练习</div></div>
  <div class="scard s-warn"><div class="sn">${o.accuracy}%</div><div class="sl">累计正确率</div><div class="ss">${o.correctLogs} / ${o.totalLogs}</div></div>
  <div class="scard"><div class="sn">${o.todayActiveUsers}</div><div class="sl">今日活跃</div><div class="ss">${o.todayLogs}次答题 ${o.todayAccuracy}%</div></div>
</div>
<div class="grid2">
  <div class="card"><div class="ch"><h3>熟练度分布</h3></div><div class="lv-row">${[1,2,3,4,5].map(lv=>{ const v=d.levelDistribution['lv'+lv]||0; const mx=Math.max(1,...Object.values(d.levelDistribution))||1; const w=Math.max(2,(v/mx)*100); const cc=['#f87171','#fbbf24','#3b82f6','#22c55e','#a855f7']; return `<div class="lseg"><div class="lfill" style="width:${w}%;background:${cc[lv-1]}"></div><span class="ltxt">Lv${lv}: ${v}</span></div>`; }).join('')}</div></div>
  <div class="card"><div class="ch"><h3>各模式正确率</h3></div>${Object.entries(d.modeDistribution).map(([k,v])=>`<div class="mb8"><b>${FM(k)}</b>: ${v.total}次 · 正确率 ${v.accuracy}% <div class="mini-bar"><div style="width:${v.accuracy}%;height:8px;background:var(--accent2);border-radius:4px"></div></div></div>`).join('')}</div>
</div>
<div class="card"><div class="ch"><h3>30天趋势</h3></div><div class="chart-bar chart-tall">${chartBars(d.dailyStats30,'activeUsers',150)}</div></div>
<div class="card"><div class="ch"><h3>时段分布</h3></div><div class="chart-bar">${chartHourly(d.hourlyDistribution)}</div></div>`;
  }

  /* ── Helpers ── */
  function chartBars(stats, key, h) {
    const max = Math.max(1, ...stats.map(d=>d[key]));
    return stats.map(d => {
      const hh = Math.max(4, (d[key]/max)*h);
      return `<div class="bcol" style="height:${hh}px" title="${d.date}: ${d[key]}"><div class="btip">${d.date}<br>${key==='activeUsers'?'活跃':''} ${d[key]}</div></div>`;
    }).join('');
  }
  function chartHourly(data) {
    const max = Math.max(1, ...data.map(d=>d.count));
    return data.map(d => {
      const hh = Math.max(4, (d.count/max)*80);
      return `<div class="bcol" style="height:${hh}px"><div class="btip">${d.hour}:00<br>${d.count}次</div></div>`;
    }).join('');
  }

  function showModal(html) {
    closeModal();
    const ov = document.createElement('div');
    ov.id = 'modalOverlay'; ov.className = 'modal-overlay';
    ov.innerHTML = `<div class="modal-wrap"><div class="modal-close" onclick="(function(){document.getElementById('modalOverlay').remove()})()">✕</div>${html}</div>`;
    ov.addEventListener('click', e => { if(e.target===ov) ov.remove(); });
    document.body.appendChild(ov);
  }
  function closeModal() { const e = document.getElementById('modalOverlay'); if(e) e.remove(); }
  window._editUser = async function(){}; window._delUser = async function(){};

  /* ══════ ANNOUNCEMENTS ══════ */
  async function loadAnnouncements() {
    const el = document.getElementById('v-announcements');
    el.innerHTML = `<h2>公告管理</h2>
<div class="card"><div class="ch"><h3>新建公告</h3></div>
  <div><input id="aTitle" placeholder="公告标题"/></div>
  <div class="mt8"><textarea id="aContent" placeholder="公告内容" rows="3"></textarea></div>
  <div class="row mt8"><button id="aSave" class="btn btn-accent">发布</button></div>
  <div id="aMsg" class="mt8"></div></div>
<div class="card mt8"><div class="ch"><h3>公告列表</h3></div>
<table><thead><tr><th>标题</th><th>内容</th><th>状态</th><th>时间</th><th>操作</th></tr></thead><tbody id="aTbl"></tbody></table></div>`;
    document.getElementById('aSave').addEventListener('click', async ()=>{
      const title = document.getElementById('aTitle').value.trim();
      const content = document.getElementById('aContent').value.trim();
      if(!title||!content) return toast('标题和内容不能为空', false);
      await api('/api/admin/announcements',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title,content})});
      toast('公告发布成功'); document.getElementById('aTitle').value=''; document.getElementById('aContent').value='';
      loadAnnouncements();
    });
    await doLoadAnnouncements();
  }
  async function doLoadAnnouncements() {
    const list = await api('/api/admin/announcements');
    const typeNames = { complaint:'投诉', suggestion:'建议', bug:'Bug反馈', other:'其他' };
    document.getElementById('aTbl').innerHTML = list.map(a => `
      <tr><td>${H(a.title)}</td><td class="trunc" style="max-width:300px">${H(a.content)}</td>
        <td><button class="btn-sm ${a.active?'t-ok':'t-err2'}" data-aid="${a.id}" data-act="toggle">${a.active?'已发布':'已隐藏'}</button></td>
        <td>${T(a.created_at)}</td>
        <td><button class="btn-sm btn-d" data-aid="${a.id}" data-act="del">删除</button></td></tr>
    `).join('') || '<tr><td colspan="5" class="muted text-center">暂无公告</td></tr>';
    document.querySelectorAll('#aTbl button[data-act="toggle"]').forEach(b => b.addEventListener('click', async ()=>{
      const a = list.find(a => a.id === Number(b.dataset.aid));
      if(!a) return;
      await api(`/api/admin/announcements/${a.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({active:!a.active})});
      toast(a.active?'公告已隐藏':'公告已发布'); doLoadAnnouncements();
    }));
    document.querySelectorAll('#aTbl button[data-act="del"]').forEach(b => b.addEventListener('click', async ()=>{
      if(!confirm('确定删除该公告？')) return;
      await api(`/api/admin/announcements/${b.dataset.aid}`,{method:'DELETE'});
      toast('公告已删除'); doLoadAnnouncements();
    }));
  }

  /* ══════ FEEDBACK ══════ */
  async function loadFeedback() {
    const el = document.getElementById('v-feedback');
    el.innerHTML = '<h2>投诉反馈</h2><div class="card"><table><thead><tr><th>用户</th><th>类型</th><th>内容</th><th>状态</th><th>回复</th><th>时间</th><th>操作</th></tr></thead><tbody id="fTbl"></tbody></table></div>';
    doLoadFeedback();
    // Refresh every 30s
    const iv = setInterval(doLoadFeedback, 30000);
    window._feedbackInterval = iv;
  }
  async function doLoadFeedback() {
    const list = await api('/api/admin/feedback');
    const typeNames = { complaint:'投诉', suggestion:'建议', bug:'Bug', other:'其他' };
    document.getElementById('fTbl').innerHTML = list.map(f => `
      <tr><td>${H(f.username)}</td><td>${typeNames[f.type]||f.type}</td><td class="trunc" style="max-width:250px">${H(f.content)}</td>
        <td><select data-fid="${f.id}" data-act="status" style="padding:4px;font-size:12px">
          <option value="pending" ${f.status==='pending'?'selected':''}>待处理</option>
          <option value="reviewing" ${f.status==='reviewing'?'selected':''}>处理中</option>
          <option value="resolved" ${f.status==='resolved'?'selected':''}>已解决</option>
          <option value="closed" ${f.status==='closed'?'selected':''}>已关闭</option>
        </select></td>
        <td><input value="${H(f.reply||'')}" data-fid="${f.id}" data-act="reply" placeholder="回复..." style="width:120px;padding:4px;font-size:12px"/></td>
        <td>${T(f.created_at)}</td>
        <td><button class="btn-sm" data-fid="${f.id}" data-act="save">保存</button></td></tr>
    `).join('') || '<tr><td colspan="7" class="muted text-center">暂无反馈</td></tr>';
    document.querySelectorAll('#fTbl select[data-act="status"]').forEach(s => s.addEventListener('change', async ()=>{
      const fid = Number(s.dataset.fid);
      const f = list.find(f => f.id === fid);
      if(!f) return;
      await api(`/api/admin/feedback/${fid}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:s.value})});
      toast('状态已更新');
    }));
    document.querySelectorAll('#fTbl button[data-act="save"]').forEach(b => b.addEventListener('click', async ()=>{
      const fid = Number(b.dataset.fid);
      const f = list.find(f => f.id === fid);
      if(!f) return;
      const replyInput = document.querySelector(`#fTbl input[data-fid="${fid}"]`);
      const statusSelect = document.querySelector(`#fTbl select[data-fid="${fid}"]`);
      await api(`/api/admin/feedback/${fid}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({reply:(replyInput?.value||''),status:statusSelect?.value||f.status})});
      toast('已保存');
    }));
  }

  init();

})();
