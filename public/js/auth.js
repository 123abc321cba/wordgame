const API='';
const msg=document.getElementById('message');
const tabs=document.querySelectorAll('.tab');
const panels=document.querySelectorAll('.panel');
const loginBtn=document.querySelector('#loginForm button[type="submit"]');
const registerBtn=document.querySelector('#registerForm button[type="submit"]');
const registerEmail=document.querySelector('#registerEmail');
const registerCode=document.querySelector('#registerCode');
const registerConfirm=document.querySelector('#registerConfirm');
const registerSendCode=document.querySelector('#registerSendCode');

let lastLoginBody = null;

if (localStorage.getItem('token')) {
  location.href='/';
}

tabs.forEach(tab=>tab.addEventListener('click',()=>{
  tabs.forEach(t=>t.classList.remove('active'));
  panels.forEach(p=>p.classList.remove('active'));
  msg.className='';
  msg.textContent='';
  tab.classList.add('active');
  document.getElementById(tab.dataset.tab+'Form').classList.add('active');
}));

function showMessage(text, ok=false){msg.className=ok?'message-ok':'message-bad';msg.textContent=text;}
function setLoading(button, loading, text){button.disabled=loading; button.dataset.originalText ||= button.textContent; button.textContent = loading ? text : button.dataset.originalText;}

async function post(url, body){
  const res=await fetch(API+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await res.json().catch(()=>({ error:'服务器返回异常' }));
  if(!res.ok) throw new Error(data.error||'请求失败');
  return data;
}

// ══════ Daily Goal selector ══════
const goalPresets = [
  { key: 'light', label: '轻松', words: 5, emoji: '🌱', desc: '每天5词' },
  { key: 'normal', label: '正常', words: 10, emoji: '📖', desc: '每天10词' },
  { key: 'serious', label: '认真', words: 20, emoji: '🎯', desc: '每天20词' },
  { key: 'hard', label: '刻苦', words: 30, emoji: '💪', desc: '每天30词' },
  { key: 'insane', label: '疯狂', words: 50, emoji: '🔥', desc: '每天50词' },
];

const goalBtns = document.querySelectorAll('.goal-btn');
const customGoalWrap = document.getElementById('customGoalWrap');
const customGoalInput = document.getElementById('customGoalInput');
let selectedPreset = 'normal';

const TOTAL_FREE_WORDS = 100;

function updateGoalEstimate() {
  const el = document.getElementById('goalEstimate');
  if (!el) return;
  let goal;
  if (selectedPreset === 'custom') {
    goal = Number(customGoalInput.value) || 10;
  } else {
    const p = goalPresets.find(p => p.key === selectedPreset);
    goal = p ? p.words : 10;
  }
  const days = Math.ceil(TOTAL_FREE_WORDS / goal);
  el.textContent = `预计约 ${days} 天学完免费词库（${TOTAL_FREE_WORDS}词）`;
}

goalBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    goalBtns.forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    selectedPreset = btn.dataset.key;
    if (selectedPreset === 'custom') {
      customGoalWrap.style.display = 'flex';
      customGoalInput.focus();
    } else {
      customGoalWrap.style.display = 'none';
    }
    updateGoalEstimate();
  });
});

// Also update when custom input changes
if (customGoalInput) {
  customGoalInput.addEventListener('input', updateGoalEstimate);
}

document.getElementById('loginForm').addEventListener('submit', async e=>{
  e.preventDefault();
  try{
    setLoading(loginBtn, true, '登录中...');
    lastLoginBody = { username: loginUsername.value.trim(), password: loginPassword.value };
    const data=await post('/api/login', lastLoginBody);
    if (data.require_totp || data.require_2fa) {
      show2FAInput(data.methods || ['totp']);
      return;
    }
    localStorage.setItem('token',data.token);
    location.href='/';
  }catch(err){showMessage(err.message)}
  finally{setLoading(loginBtn, false);}
});

document.querySelectorAll('#registerForm').forEach(form=>{
  const email=form.querySelector('#registerEmail'), code=form.querySelector('#registerCode'), send=form.querySelector('#registerSendCode'), username=form.querySelector('#registerUsername'), password=form.querySelector('#registerPassword'), confirm=form.querySelector('#registerConfirm'), submit=form.querySelector('button[type="submit"]');
  send.addEventListener('click',async()=>{try{await post('/api/register/send-code',{email:email.value.trim()});send.disabled=true;send.textContent='已发送';setTimeout(()=>{send.disabled=false;send.textContent='重新发送'},60000);showMessage('验证码已发送，请查收邮箱',true)}catch(err){showMessage(err.message)}});
  username.addEventListener('blur',async()=>{if(!username.value.trim())return;try{await post('/api/register/check-username',{username:username.value.trim()})}catch(err){showMessage(err.message)}});
  form.addEventListener('submit',async e=>{e.preventDefault();try{setLoading(submit,true,'注册中...');const custom=Number(form.querySelector('#customGoalInput')?.value);const preset=form.querySelector('.goal-btn.active')?.dataset.key||'normal';const data=await post('/api/register/verify',{email:email.value.trim(),code:code.value.trim(),username:username.value.trim(),password:password.value,confirm_password:confirm.value,daily_goal_preset:preset,daily_goal_custom:preset==='custom'&&Number.isInteger(custom)?custom:10});localStorage.setItem('token',data.token);location.href='/'}catch(err){showMessage(err.message)}finally{setLoading(submit,false)}});
});
// ══════ TOTP 2FA Flow ══════
function show2FAInput(methods=['totp']) {
  const card=document.querySelector('.auth-card'), originalHtml=card.innerHTML, hasEmail=methods.includes('email'), hasTotp=methods.includes('totp');
  card.innerHTML=`<h1>🔐 两步验证</h1><p class="sub">${hasEmail?'请输入邮箱验证码完成验证':'打开认证器应用，输入6位验证码'}</p><div class="space"></div>${hasEmail?'<button id="sendLoginEmailCode" class="secondary" style="width:100%">发送邮箱验证码</button><div class="space"></div>':''}${hasEmail&&hasTotp?'<div style="text-align:center;color:var(--muted);font-size:13px">也可使用认证器验证码</div><div class="space"></div>':''}<input id="totpInput" type="text" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code" style="font-size:28px;text-align:center;letter-spacing:10px;font-family:monospace" /><div class="space"></div><button id="totpSubmit" style="width:100%">验证登录</button>${hasTotp?'<div class="space"></div><div style="text-align:center"><a href="#" id="showRecovery" style="color:var(--muted);font-size:13px">无法访问认证器？使用恢复码</a></div>':''}<div class="space"></div><button id="totpCancel" class="secondary small" style="width:100%">取消</button><div class="space"></div><div id="totpMsg"></div>`;
  const input=document.getElementById('totpInput'), submit=document.getElementById('totpSubmit'), msg2=document.getElementById('totpMsg'); let method=hasTotp?'totp':'email';
  if(hasEmail)document.getElementById('sendLoginEmailCode').onclick=async()=>{try{const d=await post('/api/login/send-email-code',lastLoginBody);method='email';msg2.className='message-ok';msg2.textContent=d.message||'验证码已发送'}catch(e){msg2.className='message-bad';msg2.textContent=e.message}};
  input.addEventListener('input',()=>{input.value=input.value.replace(/\D/g,'').slice(0,6)});
  submit.onclick=async()=>{if(input.value.length!==6){msg2.className='message-bad';msg2.textContent='请输入6位验证码';return}submit.disabled=true;try{const data=await post('/api/login',{...lastLoginBody,[method==='email'?'email_code':'totp_token']:input.value});localStorage.setItem('token',data.token);location.href='/'}catch(e){msg2.className='message-bad';msg2.textContent=e.message;submit.disabled=false;input.value=''}};
  if(hasTotp)document.getElementById('showRecovery').onclick=e=>{e.preventDefault();showRecoveryInput(card,originalHtml)};
  document.getElementById('totpCancel').onclick=()=>{card.innerHTML=originalHtml;setLoading(loginBtn,false)}; input.focus();
}
function showRecoveryInput(card, originalHtml) {
  card.innerHTML = `
    <h1>🆘 恢复码登录</h1>
    <p class="sub">使用开启2FA时保存的恢复码</p>
    <div class="space"></div>
    <input id="recoveryInput" type="text" placeholder="恢复码（如 ABCD1234...）" style="text-transform:uppercase;font-family:monospace;font-size:16px" />
    <div class="space"></div>
    <button id="recoverySubmit" style="width:100%">使用恢复码登录</button>
    <div class="space"></div>
    <button id="recoveryBack" class="secondary small" style="width:100%">← 返回验证码登录</button>
    <div class="space"></div>
    <div id="recoveryMsg"></div>
  `;
  const recoveryMsg = document.getElementById('recoveryMsg');

  document.getElementById('recoveryBack').addEventListener('click', () => {
    show2FAInput();
    // Override cancel to return to original
    document.getElementById('totpCancel').addEventListener('click', () => {
      card.innerHTML = originalHtml;
      setLoading(loginBtn, false);
    });
  });

  document.getElementById('recoverySubmit').addEventListener('click', async () => {
    const code = document.getElementById('recoveryInput').value.trim().toUpperCase();
    if (!code) { recoveryMsg.className = 'message-bad'; recoveryMsg.textContent = '请输入恢复码'; return; }
    document.getElementById('recoverySubmit').disabled = true;
    document.getElementById('recoverySubmit').textContent = '验证中...';
    try {
      const data = await post('/api/login/recovery', { ...lastLoginBody, recovery_code: code });
      localStorage.setItem('token', data.token);
      alert(data.message || '登录成功');
      location.href = '/';
    } catch(err) {
      recoveryMsg.className = 'message-bad';
      recoveryMsg.textContent = err.message;
      document.getElementById('recoverySubmit').disabled = false;
      document.getElementById('recoverySubmit').textContent = '使用恢复码登录';
    }
  });
}
