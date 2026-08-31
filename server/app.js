const express = require('express');
const cors = require('cors');
const path = require('path');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { TOTP } = require('otplib');
const QRCode = require('qrcode');
const nodemailer = require('nodemailer');
const { loadDb, saveDb, initDB, nextId } = require('./db');

function fyshuffle(arr) {
  const a = [...arr];
  let i = a.length;
  const getRand = () => crypto.randomBytes(4).readUInt32BE(0) / 0xFFFFFFFF;
  while (i) {
    const j = Math.floor(getRand() * i);
    i--;
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const app = express();
const PORT = Number(process.env.PORT || 3600);
const NODE_ENV = process.env.NODE_ENV || 'development';

function requiredSecret(name) {
  const value = String(process.env[name] || '').trim();
  if (value) return value;
  if (NODE_ENV === 'production') {
    throw new Error(`${name} is required when NODE_ENV=production`);
  }
  console.warn(`[wordgame] ${name} is unset; using an ephemeral development-only value`);
  return crypto.randomBytes(32).toString('hex');
}

const JWT_SECRET = requiredSecret('JWT_SECRET');
const ADMIN_SECRET = requiredSecret('ADMIN_SECRET');
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || '').trim() || ADMIN_SECRET;
const CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://localhost:3600';

// Email is optional. Registration and recovery email endpoints return a configuration error
// until SMTP_USER and SMTP_PASS are provided.
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.qq.com';
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);
const SMTP_SECURE = process.env.SMTP_SECURE !== 'false';
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';
const SMTP_FROM = process.env.SMTP_FROM || SMTP_USER || 'WordGame <noreply@example.com>';

const EMAIL_CODE_EXPIRY_SECONDS = 300; // 5 minutes
const EMAIL_CODE_MAX_ATTEMPTS = 5;

// Rate limiting for email codes: { [key]: { count, firstAt } }
const emailCodeRateLimit = new Map();

function getTransporter() {
  if (!SMTP_USER || !SMTP_PASS) return null;
  const transporter = nodemailer.createTransport({ host: SMTP_HOST, port: SMTP_PORT, secure: SMTP_SECURE, auth: { user: SMTP_USER, pass: SMTP_PASS } });
  const originalSendMail = transporter.sendMail.bind(transporter);
  transporter.sendMail = (mail, callback) => {
    if (!mail.html && mail.text) {
      const match = String(mail.text).match(/\b(\d{6})\b/);
      const code = match && match[1];
      if (code) {
        const title = String(mail.subject || 'Word Game');
        mail = { ...mail, html: `<!doctype html><html><body style="margin:0;background:#f5f7fb;font-family:Arial,'Microsoft YaHei',sans-serif;color:#25324a"><div style="max-width:560px;margin:32px auto;padding:0 16px"><div style="background:linear-gradient(135deg,#ff8fb3,#9b8cff);padding:28px 30px;border-radius:20px 20px 0 0;color:#fff"><div style="font-size:14px;opacity:.9;letter-spacing:1px">WORD GAME</div><h1 style="margin:12px 0 0;font-size:26px">${title}</h1></div><div style="background:#fff;padding:32px 30px;border-radius:0 0 20px 20px;box-shadow:0 8px 30px rgba(40,50,80,.08)"><p style="font-size:16px;line-height:1.7">您好，您的验证码是：</p><div style="margin:24px 0;padding:18px;text-align:center;background:#fff4f8;border:1px solid #ffd3e1;border-radius:14px;color:#e44d80;font-size:38px;font-weight:700;letter-spacing:10px">${code}</div><p style="color:#68748b;line-height:1.7">验证码 5 分钟内有效，请勿转发给他人。如果不是您本人操作，请忽略此邮件。</p><p style="margin-top:28px;color:#9aa4b5;font-size:13px">Word Game · 让单词学习更有趣</p></div></div></body></html>` };
      }
    }
    return originalSendMail(mail, callback);
  };
  return transporter;
}
const allWords = require('../data/words.json');
const rateLimitBuckets = new Map();

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  next();
});
app.use(express.json());
const allowedCorsOrigins = new Set((CORS_ORIGIN && CORS_ORIGIN !== '*' ? CORS_ORIGIN : 'https://xiaoming.online,https://www.xiaoming.online')
  .split(',')
  .map(v => v.trim())
  .filter(Boolean));
app.use(cors({
  origin(origin, cb) {
    if (!origin || allowedCorsOrigins.has(origin)) return cb(null, true);
    return cb(null, false);
  },
  credentials: false,
  allowedHeaders: ['Content-Type', 'Authorization'],
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
}));
function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function rateLimit({ windowMs, max, keyFn }) {
  return (req, res, next) => {
    const now = Date.now();
    const key = keyFn ? keyFn(req) : `${req.path}:${getClientIp(req)}`;
    const hit = rateLimitBuckets.get(key);
    if (!hit || now > hit.resetAt) {
      rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (hit.count >= max) {
      return res.status(429).json({ error: '请求过于频繁，请稍后再试' });
    }
    hit.count += 1;
    next();
  };
}

function getTodayLocalDate() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function getEffectiveVipLevel(user, now = nowSeconds()) {
  if (!user) return 0;
  if (user.vip_level > 0 && user.vip_expire_at && user.vip_expire_at <= now) {
    user.vip_level = 0;
    user.vip_expire_at = null;
    return 0;
  }
  return user.vip_level || 0;
}

function normalizeUserVip(db, user) {
  const beforeLevel = user?.vip_level || 0;
  const beforeExpireAt = user?.vip_expire_at || null;
  const vipLevel = getEffectiveVipLevel(user);
  if (user && (user.vip_level !== beforeLevel || user.vip_expire_at !== beforeExpireAt)) {
    saveDb(db);
  }
  return vipLevel;
}

function getUserWordsByVip(vipLevel) {
  return vipLevel > 0 ? allWords : allWords.slice(0, 100);
}

// ── Sentence generator ──
const sentenceParts = {
  n: [
    { before: ['I have a','She bought a','He saw a','We found a','This is a','That is a','I like the','She lost her'], after: ['on the table.','in the room.','at school.','in the garden.','under the tree.','today.','for you.'] },
    { before: ['My','Her','His','The'], middle: ['is','was','looks'], after: ['nice.','beautiful.','great.','important.','interesting.'] },
    { before: ['He gave me a','She wants a','I need a','Can you see the','Do you like this'], after: ['right now.','for my birthday.','to help me.','today.'] },
  ],
  v: [
    { before: ['I','You','We','He','She','They'], after: ['every day.','in the morning.','at school.','with my friends.','after class.','carefully.'] },
    { before: ['Can you','Please'], after: ['me what happened.','this for me.','the door.','the question.','your homework.'] },
    { before: ['Let us','We should'], after: ['together.','right now.','before it gets dark.','after school.'] },
  ],
  adj: [
    { before: ['It is a','That is a','This is a','He is a','She is a'], after: ['idea.','person.','thing.','book.','day.'] },
    { before: ['The','This','That'], middle: ['is','looks','feels','seems'], after: ['.','to me.','today.'] },
    { before: ['I feel','She looks','He seems','It tastes'], after: ['today.','right now.','about it.'] },
  ],
  adv: [
    { before: ['He','She','They','We'], after: ['finished the work.','answered.','walked to the door.','ran home.','helped me.'] },
    { before: ['Please do it','She speaks','He walks','They worked'], after: ['.','every time.'] },
  ],
  pron: [
    { before: [''], middle: ['is','are','was','will be'], after: ['my best friend.','very kind.','at school.','happy today.','coming with us.'] },
  ],
  prep: [
    { before: ['The cat is','She sat','He stood','The book is','She walked','He ran'], after: ['the bed.','the door.','the room.','the table.','the window.'] },
  ],
  num: [
    { before: ['There are','I have','She has','We need','He counted','There were'], after: ['apples.','books.','people.','more minutes.','days to finish.','tickets.'] },
  ],
  conj: [
    { before: ['I like tea','He is smart','She ran fast'], after: ['coffee.','kind.','she won.','he failed.'] },
  ],
  int: [
    { before: [''], after: ['I dropped my phone!','that was close!','what a beautiful day!','I passed the test!'] },
  ],
  art: [
    { before: ['He ate','She is','That is'], after: ['apple.','teacher.','good idea.','honest answer.'] },
  ],
};

const specialSentences = {
  'what': '<What> is your name?',
  'is': 'She <is> my best friend.',
  'are': 'They <are> playing in the park.',
  'am': 'I <am> a student at this school.',
  'I': '<I> am very happy today.',
  'a': '<A> cat is sitting on the wall.',
  'an': 'He ate <an> apple for breakfast.',
  'the': 'Please close <the> door.',
  'yes': '<Yes>, I would like some tea.',
  'no': '<No>, thank you. I am fine.',
  'not': 'I am <not> hungry right now.',
  'in': 'The cat is <in> the box.',
  'on': 'The book is <on> the desk.',
  'at': 'I will meet you <at> the gate.',
  'to': 'I want <to> learn English.',
  'for': 'This gift is <for> you.',
  'with': 'I like to play <with> my friends.',
  'from': 'She comes <from> China.',
  'by': 'I go to school <by> bus.',
  'about': 'The book is <about> animals.',
  'do': 'Please <do> your homework now.',
  'does': 'She <does> her work carefully.',
  'did': 'He <did> a great job on the test.',
  'have': 'I <have> two brothers.',
  'has': 'She <has> a beautiful garden.',
  'had': 'We <had> a wonderful time.',
  'go': 'Let us <go> to the park.',
  'goes': 'He <goes> to school by bus.',
  'went': 'We <went> shopping yesterday.',
  'come': 'Please <come> to my party.',
  'came': 'He <came> back home late.',
  'see': 'Can you <see> the bird?',
  'saw': 'I <saw> a movie yesterday.',
  'say': 'What did you <say> just now?',
  'said': 'She <said> she would help us.',
  'get': 'Can you <get> me some water?',
  'got': 'He <got> a present from his friend.',
  'make': 'Let us <make> a birthday card.',
  'made': 'She <made> a cake for the party.',
  'know': 'Do you <know> the answer?',
  'think': 'I <think> it is going to rain.',
  'take': 'Please <take> care of yourself.',
  'look': '<Look> at that rainbow!',
  'want': 'I <want> to learn English well.',
  'give': 'Can you <give> me some advice?',
  'use': 'You can <use> my pen.',
  'find': 'I cannot <find> my keys.',
  'tell': 'Please <tell> me a story.',
  'ask': 'You can <ask> the teacher.',
  'work': 'My parents <work> very hard.',
  'try': 'I will <try> my best.',
  'call': 'Please <call> me after school.',
  'need': 'I <need> your help with this.',
  'feel': 'I <feel> much better now.',
  'put': 'Please <put> the book on the desk.',
  'mean': 'What does this word <mean>?',
  'keep': 'You should <keep> trying.',
  'let': '<Let> me help you with that.',
  'begin': 'Let us <begin> the class now.',
  'help': 'Can you <help> me?',
  'show': 'Please <show> me your phone.',
  'hear': 'I can <hear> the music.',
  'play': 'The children <play> in the park.',
  'run': 'He can <run> very fast.',
  'move': 'Please <move> your chair.',
  'live': 'I <live> in a small town.',
  'bring': 'Can you <bring> your book?',
  'happen': 'What will <happen> next?',
  'write': 'Please <write> your name here.',
  'sit': 'Please <sit> down.',
  'stand': 'Please <stand> up.',
  'lose': 'Do not <lose> your ticket.',
  'pay': 'You need to <pay> for it.',
  'meet': 'Nice to <meet> you.',
  'learn': 'I want to <learn> English.',
  'watch': 'Do you <watch> TV?',
  'stop': 'The bus will <stop> here.',
  'speak': 'Can you <speak> English?',
  'read': 'I like to <read> books.',
  'open': 'Please <open> the window.',
  'walk': 'I like to <walk> in the park.',
  'love': 'I <love> my family.',
  'wait': 'Please <wait> for me.',
  'send': 'Can you <send> me a message?',
  'pass': 'I hope I can <pass> the exam.',
  'decide': 'You need to <decide> soon.',
  'who': '<Who> is your teacher?',
  'where': '<Where> do you live?',
  'when': '<When> does the movie start?',
  'why': '<Why> are you late?',
  'how': '<How> do you go to school?',
  'there': '<There> is a cat under the table.',
  'here': '<Here> is your new book.',
  'very': 'She is <very> kind.',
  'too': 'I like this song <too>.',
  'just': 'I <just> finished my homework.',
  'now': 'I am doing my homework <now>.',
  'then': 'First we eat, <then> we go.',
  'always': 'She <always> arrives on time.',
  'never': 'I <never> eat junk food.',
  'often': 'We <often> play basketball.',
  'really': 'I <really> like this movie.',
  'still': 'I am <still> working on it.',
  'only': 'I have <only> one dollar left.',
  'again': 'Can you say that <again>?',
  'today': 'I have a lot to do <today>.',
  'yesterday': 'I went to the park <yesterday>.',
  'tomorrow': 'We have a test <tomorrow>.',
  'soon': 'Dinner will be ready <soon>.',
  'before': 'Wash your hands <before> dinner.',
  'after': 'We can play <after> school.',
  'this': '<This> is my new computer.',
  'that': '<That> sounds like a good idea.',
  'these': '<These> are my favorite books.',
  'those': '<Those> flowers are beautiful.',
  'some': 'I have <some> good news.',
  'many': 'There are <many> people here.',
  'more': 'I need <more> time to finish.',
  'new': 'I got a <new> phone.',
  'good': 'That is a <good> idea.',
  'great': 'We had a <great> time today.',
  'big': 'We live in a <big> city.',
  'small': 'She has a <small> dog.',
  'long': 'It was a <long> journey.',
  'old': 'My grandpa is very <old>.',
  'young': 'She is still very <young>.',
  'right': 'I think you are <right>.',
  'happy': 'She looks very <happy> today.',
  'beautiful': 'The sunset is <beautiful>.',
  'because': 'I am late <because> I missed the bus.',
  'if': '<If> it rains, we will stay home.',
  'than': 'She is taller <than> me.',
  'or': 'Do you want tea <or> coffee?',
  'but': 'I like dogs <but> not cats.',
  'so': 'I was tired, <so> I went to bed.',
  'up': 'Please stand <up>.',
  'out': 'Please go <out> and play.',
  'down': 'Please sit <down>.',
  'over': 'The bird flew <over> the house.',
  'under': 'The cat is <under> the table.',
  'one': 'I have <one> sister.',
  'two': 'I have <two> hands.',
  'three': 'I see <three> birds.',
  'four': 'I have <four> apples in my bag.',
  'five': 'Give me <five> minutes.',
  'six': 'There are <six> eggs in the box.',
  'seven': 'A week has <seven> days.',
  'eight': 'There are <eight> planets.',
  'nine': 'She scored <nine> points.',
  'ten': 'There are <ten> students here.',
  'and': 'I like apples <and> oranges.',
  'each': '<Each> student has a book.',
  'every': '<Every> child likes to play.',
  'any': 'Do you have <any> questions?',
};

function pick(items) { return items[Math.floor(Math.random() * items.length)]; }

function normalizePos(raw) {
  let pos = (raw || '').trim().toLowerCase();
  pos = pos.replace(/^\(.*?\)\s*/, '').split(/[&;,\/]/)[0].trim().split('.')[0].trim();
  if (!pos) pos = (raw || '').split(/[&;, /]/)[0].trim();
  if (pos === 'num') return 'num';
  if (pos === 'conj') return 'conj';
  if (pos === 'int' || pos === 'interj') return 'int';
  if (pos === 'art') return 'art';
  if (pos === 'pron' || pos === 'i' || pos === 'me' || pos === 'we' || pos === 'he' || pos === 'she' || pos === 'it' || pos === 'they') return 'pron';
  if (pos.startsWith('n')) return 'n';
  if (pos.startsWith('v')) return 'v';
  if (pos.startsWith('adj')) return 'adj';
  if (pos.startsWith('adv')) return 'adv';
  if (pos.startsWith('prep')) return 'prep';
  return 'n';
}

// Fix for contractions with weird pos values:
Object.assign(specialSentences, {
  "what's": "<What's> your favorite color?",
  "I'm": "<I'm> very happy to see you.",
  "it's": "<It's> a beautiful day today.",
  "isn't": "This <isn't> the right answer.",
  "don't": "I <don't> like spicy food.",
  "aren't": "You <aren't> late for class.",
  "let's": "<Let's> go to the park together.",
  "I'll": "<I'll> call you after school.",
  "can't": "I <can't> find my keys.",
  "there's": "<There's> a bird in the tree.",
  "your": "Is this <your> English book?",
  "my": "This is <my> new phone.",
  "I": "<I> am a middle school student.",
});

function generateSentence(word) {
  if (!word || !word.word) return `The word "??" is new.`;
  const exactKey = word.word;
  if (specialSentences[exactKey]) return specialSentences[exactKey];
  const key = word.word.toLowerCase();
  if (specialSentences[key]) return specialSentences[key];
  const pos = normalizePos(word.pos);
  const partsList = sentenceParts[pos] || sentenceParts.n;
  const part = pick(partsList);
  const before = pick(part.before);
  const after = pick(part.after);
  const w = before === '' ? word.word.charAt(0).toUpperCase() + word.word.slice(1) : word.word;
  let s;
  if (part.middle) {
    s = `${before} <${w}> ${pick(part.middle)} ${after}`;
  } else {
    s = `${before} <${w}> ${after}`;
  }
  s = s.replace(/\s+/g, ' ').trim();
  if (!/[.!?]$/.test(s)) s += '.';
  return s;
}

function normalizeUsername(username) {
  return String(username || '').trim();
}

function validateUsername(username) {
  const value = normalizeUsername(username);
  if (value.length < 2 || value.length > 20) return '用户名长度需为 2-20 个字符';
  if (!/^[\u4e00-\u9fa5a-zA-Z0-9_-]+$/.test(value)) return '用户名只支持中文、字母、数字、下划线和中划线';
  return null;
}

function validatePassword(password) {
  const value = String(password || '');
  if (value.length < 6 || value.length > 50) return '密码长度需为 6-50 位';
  return null;
}

function safeUser(user, vipLevel = user?.vip_level || 0) {
  return {
    id: user.id,
    username: user.username,
    vip_level: vipLevel,
    vip_expire_at: user.vip_expire_at,
    streak_days: user.streak_days || 0,
    max_streak: user.max_streak || 0,
    totp_enabled: !!user.totp_secret,
    email: user.email || null,
    email_verified: !!user.email_verified,
  };
}

function issueToken(userId) {
  return jwt.sign({ userId }, JWT_SECRET, { expiresIn: '30d' });
}

function authMiddleware(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: '未登录' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.userId = decoded.userId;
    const db = loadDb();
    const user = db.users.find(u => u.id === decoded.userId);
    if (user && user.banned) return res.status(403).json({ error: '账号已被封禁' });
    next();
  } catch {
    res.status(401).json({ error: '登录已过期，请重新登录' });
  }
}

function adminAuthMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.split(' ')[1];
    try {
      const decoded = jwt.verify(token, ADMIN_SECRET);
      if (decoded.role === 'admin') { req.adminAuthed = true; return next(); }
    } catch { /* fall through to secret check */ }
  }
  const adminSecret = req.headers['x-admin-secret'];
  if (adminSecret && adminSecret === ADMIN_SECRET) {
    req.adminAuthed = true;
    return next();
  }
  return res.status(401).json({ error: '请先登录管理后台' });
}

function requireAdmin(req, res, next) {
  adminAuthMiddleware(req, res, next);
}

function adminLoginPassword(password) {
  const pwd = String(password || '').trim();
  if (!pwd || pwd.length < 6) return false;
  return pwd === ADMIN_PASSWORD;
}

function safeAdminUser(user) {
  return {
    id: user.id,
    username: user.username,
    vip_level: typeof user.vip_level === 'number' ? user.vip_level : 0,
    vip_expire_at: user.vip_expire_at || null,
    created_at: user.created_at,
    is_vip: (user.vip_level > 0 && user.vip_expire_at && user.vip_expire_at > nowSeconds()),
  };
}

function paginate(list, page = 1, pageSize = 20) {
  const p = Math.max(1, Number(page) || 1);
  const ps = Math.max(1, Math.min(200, Number(pageSize) || 20));
  const total = list.length;
  const totalPages = Math.ceil(total / ps);
  const offset = (p - 1) * ps;
  const items = list.slice(offset, offset + ps);
  return { page: p, pageSize: ps, total, totalPages, items };
}

function requireWordAccess(req, res, next) {
  const { wordId } = req.body;
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  const vipLevel = normalizeUserVip(db, user);
  const wordsData = getUserWordsByVip(vipLevel);
  const word = wordsData.find(w => w.id === Number(wordId));
  if (!word) return res.status(400).json({ error: '单词不存在或无权限访问' });
  req.db = db;
  req.currentUser = user;
  req.currentVipLevel = vipLevel;
  req.currentWord = word;
  next();
}

const DAILY_GOAL_PRESETS = [
  { key: 'light', label: '轻松', words: 5 },
  { key: 'normal', label: '正常', words: 10 },
  { key: 'serious', label: '认真', words: 20 },
  { key: 'hard', label: '刻苦', words: 30 },
  { key: 'insane', label: '疯狂', words: 50 },
  { key: 'custom', label: '自定义', words: null },
];

function resolveDailyGoal(body) {
  const presetKey = String(body.daily_goal_preset || '').trim() || 'normal';
  const customWords = Number(body.daily_goal_custom);
  const preset = DAILY_GOAL_PRESETS.find(p => p.key === presetKey);
  if (preset && preset.key !== 'custom') {
    return { goal: preset.words, preset: preset.key };
  }
  // custom
  const goal = Number.isInteger(customWords) && customWords >= 1 && customWords <= 500 ? customWords : 10;
  return { goal, preset: 'custom' };
}

function calcEstimatedDays(totalWords, dailyGoal, learnedCount) {
  const remaining = Math.max(0, totalWords - learnedCount);
  return Math.ceil(remaining / dailyGoal);
}

const pendingRegistrations = new Map();
app.post('/api/register/check-username', (req,res)=>{ const username=normalizeUsername(req.body.username); const e=validateUsername(username); if(e)return res.status(400).json({valid:false,error:e}); const db=loadDb(); if(db.users.some(u=>u.username.toLowerCase()===username.toLowerCase())) return res.status(400).json({valid:false,error:'用户名已存在'}); res.json({valid:true}); });
app.post('/api/register/send-code', rateLimit({windowMs:60000,max:3,keyFn:req=>'reg-email:'+getClientIp(req)}), async (req,res)=>{ const email=String(req.body.email||'').trim(); if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({error:'请输入有效的邮箱地址'}); const db=loadDb(); if(db.users.some(u=>u.email===email&&u.email_verified)) return res.status(400).json({error:'该邮箱已被注册'}); const transporter=getTransporter(); if(!transporter)return res.status(500).json({error:'邮件服务未配置'}); const code=generateEmailCode(); pendingRegistrations.set(email,{code,expires_at:Date.now()+EMAIL_CODE_EXPIRY_SECONDS*1000,attempts:0}); try{await transporter.sendMail({from:SMTP_FROM,to:email,subject:'Word Game 注册验证码',text:`您的注册验证码是：${code}\n5分钟内有效。`}); res.json({success:true,message:'验证码已发送'});}catch(e){pendingRegistrations.delete(email);res.status(500).json({error:'邮件发送失败'});} });
app.post('/api/register/verify', async (req,res)=>{ const email=String(req.body.email||'').trim(), code=String(req.body.code||'').trim(), username=normalizeUsername(req.body.username), password=String(req.body.password||''), confirm=String(req.body.confirm_password||''); const pending=pendingRegistrations.get(email); if(!pending)return res.status(400).json({error:'请先获取验证码'}); if(Date.now()>pending.expires_at)return res.status(400).json({error:'验证码已过期'}); if(pending.code!==code)return res.status(400).json({error:'验证码错误'}); const ue=validateUsername(username); if(ue)return res.status(400).json({error:ue}); const pe=validatePassword(password); if(pe)return res.status(400).json({error:pe}); if(password!==confirm)return res.status(400).json({error:'两次密码不一致'}); const db=loadDb(); if(db.users.some(u=>u.username.toLowerCase()===username.toLowerCase()))return res.status(400).json({error:'用户名已存在'}); const user={id:nextId(db.users),username,password:await bcrypt.hash(password,10),email,email_verified:true,require_email_code:false,vip_level:0,vip_expire_at:null,daily_goal:10,daily_goal_preset:'normal',checkin_history:[],streak_days:0,max_streak:0,created_at:Date.now()}; db.users.push(user); saveDb(db); pendingRegistrations.delete(email); res.json({token:issueToken(user.id),user:safeUser(user,0)}); });
app.post('/api/password-reset/send-code', rateLimit({windowMs:60000,max:3,keyFn:req=>'reset:'+getClientIp(req)}), async (req,res)=>{ const username=normalizeUsername(req.body.username); const db=loadDb(); const user=db.users.find(u=>u.username.toLowerCase()===username.toLowerCase()); if(!user||!user.email_verified)return res.status(400).json({error:'用户名或邮箱验证失败'}); const transporter=getTransporter(); if(!transporter)return res.status(500).json({error:'邮件服务未配置'}); const code=generateEmailCode(); user._password_reset_code={code,expires_at:Date.now()+EMAIL_CODE_EXPIRY_SECONDS*1000,attempts:0}; saveDb(db); try{await transporter.sendMail({from:SMTP_FROM,to:user.email,subject:'Word Game 重置密码验证码',text:`您的密码重置验证码是：${code}\n5分钟内有效。`});res.json({success:true,require_2fa:!!user.totp_secret,message:'验证码已发送'});}catch(e){user._password_reset_code=undefined;saveDb(db);res.status(500).json({error:'邮件发送失败'});} });
app.post('/api/password-reset/confirm', async (req,res)=>{ const username=normalizeUsername(req.body.username), code=String(req.body.code||'').trim(), totp=String(req.body.totp_token||'').trim(), password=String(req.body.password||''), confirm=String(req.body.confirm_password||''); const db=loadDb(); const user=db.users.find(u=>u.username.toLowerCase()===username.toLowerCase()); if(!user)return res.status(400).json({error:'用户名错误'}); const st=user._password_reset_code; if(!st||Date.now()>st.expires_at||st.code!==code)return res.status(400).json({error:'验证码错误或已过期'}); if(user.totp_secret&&!verifyTotpToken(user.totp_secret,totp))return res.status(400).json({error:'两步验证码错误'}); const pe=validatePassword(password); if(pe)return res.status(400).json({error:pe}); if(password!==confirm)return res.status(400).json({error:'两次密码不一致'}); user.password=await bcrypt.hash(password,10); user._password_reset_code=undefined; saveDb(db); res.json({success:true}); });
app.post('/api/register', rateLimit({ windowMs: 10 * 60 * 1000, max: 20, keyFn: req => `register:${getClientIp(req)}` }), async (req, res) => {
  const username = normalizeUsername(req.body.username);
  const password = String(req.body.password || '');
  const usernameError = validateUsername(username);
  if (usernameError) return res.status(400).json({ error: usernameError });
  const passwordError = validatePassword(password);
  if (passwordError) return res.status(400).json({ error: passwordError });
  const db = loadDb();
  if (db.users.find(u => u.username.toLowerCase() === username.toLowerCase())) return res.status(400).json({ error: '用户名已存在' });
  const { goal, preset } = resolveDailyGoal(req.body);
  const user = {
    id: nextId(db.users),
    username,
    password: await bcrypt.hash(password, 10),
    vip_level: 0,
    vip_expire_at: null,
    daily_goal: goal,
    daily_goal_preset: preset,
    checkin_history: [],
    streak_days: 0,
    max_streak: 0,
    created_at: Date.now()
  };
  db.users.push(user);
  saveDb(db);
  const token = issueToken(user.id);
  res.json({ token, user: safeUser(user, 0) });
});

app.post('/api/login', rateLimit({ windowMs: 10 * 60 * 1000, max: 30, keyFn: req => `login:${getClientIp(req)}` }), async (req, res) => {
  const username = normalizeUsername(req.body.username);
  const password = String(req.body.password || '');
  const totpToken = String(req.body.totp_token || '').trim();
  if (!username || !password) return res.status(400).json({ error: '用户名和密码不能为空' });
  const db = loadDb();
  const user = db.users.find(u => u.username.toLowerCase() === username.toLowerCase());
  if (!user) return res.status(400).json({ error: '用户名或密码错误' });
  if (user.banned) return res.status(403).json({ error: '账号已被封禁，请联系开发者' });
  const valid = await bcrypt.compare(password, user.password);
  if (!valid) return res.status(400).json({ error: '用户名或密码错误' });

  // Check 2FA / Email verification
  const emailCode = String(req.body.email_code || '').trim();
  let emailVerified = false;
  
  // If user has email 2FA enabled (email_verified AND require_email_code)
  if (user.email_verified && user.require_email_code) {
    // TOTP and email are alternatives — if TOTP is provided first, accept it
    if (totpToken && user.totp_secret) {
      // Check TOTP
      if (totpToken.length !== 6 || !/^\d{6}$/.test(totpToken)) {
        return res.status(400).json({ error: '验证码格式不正确（6位数字）' });
      }
      const isValidTOTP = verifyTotpToken(user.totp_secret, totpToken);
      if (!isValidTOTP) {
        return res.status(400).json({ error: '两步验证码错误，请检查后重试' });
      }
      emailVerified = true; // skip email check
    } else if (emailCode) {
      // Check email code
      if (emailCode.length !== 6 || !/^\d{6}$/.test(emailCode)) {
        return res.status(400).json({ error: '邮箱验证码格式不正确（6位数字）' });
      }
      const stored = user._email_login_code;
      if (!stored) {
        return res.status(400).json({ error: '请先获取邮箱验证码' });
      }
      if (Date.now() > stored.expires_at) {
        user._email_login_code = undefined;
        saveDb(db);
        return res.status(400).json({ error: '验证码已过期，请重新获取' });
      }
      if (stored.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
        user._email_login_code = undefined;
        saveDb(db);
        return res.status(400).json({ error: '验证码尝试次数过多，请重新获取' });
      }
      stored.attempts += 1;
      if (stored.code !== emailCode) {
        saveDb(db);
        return res.status(400).json({ error: '邮箱验证码错误' });
      }
      user._email_login_code = undefined;
      emailVerified = true;
    } else {
      // No code provided
      const methods = [];
      if (user.totp_secret) methods.push('totp');
      methods.push('email');
      return res.json({ require_2fa: true, methods, message: '请输入验证码' });
    }
  } else if (user.totp_secret) {
    // Only TOTP enabled
    if (!totpToken) {
      return res.json({ require_totp: true, message: '请输入两步验证码' });
    }
    if (totpToken.length !== 6 || !/^\d{6}$/.test(totpToken)) {
      return res.status(400).json({ error: '验证码格式不正确（6位数字）' });
    }
    const isValidTOTP = verifyTotpToken(user.totp_secret, totpToken);
    if (!isValidTOTP) {
      return res.status(400).json({ error: '两步验证码错误，请检查后重试' });
    }
  }

  const vipLevel = normalizeUserVip(db, user);
  const token = issueToken(user.id);
  res.json({ token, user: safeUser(user, vipLevel) });
});

app.get('/api/user', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  const vipLevel = normalizeUserVip(db, user);
  const learnedCount = db.user_word_progress.filter(p => p.user_id === req.userId).length;
  const wordsData = getUserWordsByVip(vipLevel);
  const estimatedDays = calcEstimatedDays(wordsData.length, user.daily_goal || 10, learnedCount);
  // Initialize streak fields if missing
  const today = getTodayLocalDate();
  if (!user.checkin_history) user.checkin_history = [];
  if (typeof user.streak_days !== 'number') user.streak_days = 0;
  if (typeof user.max_streak !== 'number') user.max_streak = 0;
  const todaySigned = user.checkin_history.some(c => c.date === today);
  res.json({
    ...safeUser(user, vipLevel),
    daily_goal: user.daily_goal || 10,
    daily_goal_preset: user.daily_goal_preset || 'normal',
    learned_count: learnedCount,
    total_words: wordsData.length,
    estimated_days: estimatedDays,
    streak_days: user.streak_days,
    max_streak: user.max_streak,
    streak_signed: todaySigned,
  });
});

app.post('/api/redeem', authMiddleware, rateLimit({ windowMs: 10 * 60 * 1000, max: 20, keyFn: req => `redeem:${req.userId}` }), (req, res) => {
  const code = String(req.body.code || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: '请输入兑换码' });
  const db = loadDb();
  const redeemCode = db.redeem_codes.find(c => c.code === code);
  if (!redeemCode) return res.status(400).json({ error: '兑换码不存在' });
  if (redeemCode.used_by_user_id) return res.status(400).json({ error: '兑换码已使用' });
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  const now = nowSeconds();
  const currentExpireAt = user.vip_expire_at && user.vip_expire_at > now ? user.vip_expire_at : now;
  const expireAt = currentExpireAt + redeemCode.duration_days * 86400;
  user.vip_level = 1;
  user.vip_expire_at = expireAt;
  redeemCode.used_by_user_id = req.userId;
  redeemCode.used_at = now;
  saveDb(db);
  res.json({ success: true, expireAt, user: safeUser(user, 1) });
});

app.post('/api/admin/generate-code', requireAdmin, rateLimit({ windowMs: 10 * 60 * 1000, max: 50, keyFn: req => `admin:${getClientIp(req)}` }), (req, res) => {
  const type = String(req.body.type || 'premium').trim() || 'premium';
  const duration_days = Number(req.body.duration_days || 30);
  const count = Number(req.body.count || 1);
  if (!Number.isInteger(duration_days) || duration_days <= 0 || duration_days > 3650) return res.status(400).json({ error: 'duration_days 必须是 1-3650 的整数' });
  if (!Number.isInteger(count) || count <= 0 || count > 200) return res.status(400).json({ error: 'count 必须是 1-200 的整数' });
  const db = loadDb();
  const codes = [];
  for (let i = 0; i < count; i++) {
    let code;
    do {
      code = crypto.randomBytes(6).toString('hex').toUpperCase();
    } while (db.redeem_codes.find(item => item.code === code));
    db.redeem_codes.push({ code, type, duration_days, used_by_user_id: null, used_at: null, created_at: Date.now() });
    codes.push(code);
  }
  saveDb(db);
  res.json({ codes, count: codes.length, duration_days, type });
});

app.get('/api/words', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  const vipLevel = normalizeUserVip(db, user);
  res.json(getUserWordsByVip(vipLevel));
});

app.get('/api/daily-task', authMiddleware, (req, res) => {
  const db = loadDb();
  const today = getTodayLocalDate();
  let task = db.daily_tasks.find(t => t.user_id === req.userId && t.date === today);
  if (!task) {
    task = { user_id: req.userId, date: today, new_words_count: 0, review_words_count: 0, stage1_done: 0, stage2_done: 0, stage3_done: 0, stage4_done: 0 };
    db.daily_tasks.push(task);
    saveDb(db);
  }
  res.json(task);
});

app.get('/api/words/to-learn', authMiddleware, (req, res) => {
  const db = loadDb();
  const now = nowSeconds();
  const user = db.users.find(u => u.id === req.userId);
  const vipLevel = normalizeUserVip(db, user);
  const dailyGoal = user.daily_goal || 10;
  const wordsData = getUserWordsByVip(vipLevel);
  const wordMap = new Map(wordsData.map(w => [w.id, w]));
  const progress = db.user_word_progress.filter(p => p.user_id === req.userId);
  const reviewLimit = Math.max(5, Math.floor(dailyGoal * 0.4));
  const reviewWords = fyshuffle(progress.filter(p => p.next_review_at && p.next_review_at <= now).sort((a,b)=>(a.next_review_at||0)-(b.next_review_at||0))).map(p => wordMap.get(p.word_id)).filter(Boolean).slice(0, reviewLimit);
  const learnedIds = new Set(progress.map(p => p.word_id));
  const newWordsLimit = Math.max(3, dailyGoal - reviewWords.length);
  const newWords = fyshuffle(wordsData.filter(w => !learnedIds.has(w.id))).slice(0, newWordsLimit);
  const total = reviewWords.length + newWords.length;
  const learnedCount = learnedIds.size;
  const estimatedDays = calcEstimatedDays(wordsData.length, total, learnedCount);
  res.json({ reviewWords, newWords, total, isVip: vipLevel > 0, paywall: vipLevel === 0 && learnedCount >= 100, dailyGoal, learnedCount, totalWords: wordsData.length, estimatedDays });
});

app.post('/api/submit-answer', authMiddleware, rateLimit({ windowMs: 60 * 1000, max: 180, keyFn: req => `answer:${req.userId}` }), requireWordAccess, (req, res) => {
  const wordId = Number(req.body.wordId);
  const gameMode = String(req.body.gameMode || '').trim();
  const isCorrect = !!req.body.isCorrect;
  if (!['stage1', 'stage2', 'stage3', 'stage4'].includes(gameMode)) {
    return res.status(400).json({ error: '无效游戏模式' });
  }
  const db = req.db;
  const now = nowSeconds();
  db.study_logs.push({ id: nextId(db.study_logs), user_id: req.userId, word_id: wordId, game_mode: gameMode, is_correct: isCorrect, answered_at: now });
  let progress = db.user_word_progress.find(p => p.user_id === req.userId && p.word_id === wordId);
  let newLevel, nextReviewAt;
  if (!progress) {
    newLevel = isCorrect ? 2 : 1;
    nextReviewAt = now + (isCorrect ? 3600 : 300);
    progress = { user_id: req.userId, word_id: wordId, familiarity_level: newLevel, last_reviewed_at: now, next_review_at: nextReviewAt, correct_count: isCorrect ? 1 : 0, wrong_count: isCorrect ? 0 : 1 };
    db.user_word_progress.push(progress);
  } else {
    if (isCorrect) {
      newLevel = Math.min(progress.familiarity_level + 1, 5);
      const intervals = [0, 300, 3600, 86400, 259200, 604800];
      nextReviewAt = now + intervals[newLevel];
    } else {
      newLevel = 1;
      nextReviewAt = now + 300;
    }
    progress.familiarity_level = newLevel;
    progress.last_reviewed_at = now;
    progress.next_review_at = nextReviewAt;
    progress.correct_count += isCorrect ? 1 : 0;
    progress.wrong_count += isCorrect ? 0 : 1;
  }
  saveDb(db);
  res.json({ success: true, newLevel, nextReviewAt });
});

app.get('/api/stats', authMiddleware, (req, res) => {
  const db = loadDb();
  const progress = db.user_word_progress.filter(p => p.user_id === req.userId);
  const map = new Map();
  progress.forEach(p => map.set(p.familiarity_level, (map.get(p.familiarity_level) || 0) + 1));
  const levels = [...map.entries()].sort((a,b)=>a[0]-b[0]).map(([familiarity_level, count]) => ({ familiarity_level, count }));
  const totals = progress.reduce((acc, p) => {
    acc.total += 1; acc.corrects += p.correct_count; acc.wrongs += p.wrong_count; return acc;
  }, { total: 0, corrects: 0, wrongs: 0 });
  res.json({ levels, totals });
});

app.post('/api/daily-task/update', authMiddleware, (req, res) => {
  const { stage } = req.body;
  const db = loadDb();
  const today = getTodayLocalDate();
  const task = db.daily_tasks.find(t => t.user_id === req.userId && t.date === today);
  if (!task) return res.status(404).json({ error: '任务不存在' });
  if (![1,2,3,4].includes(Number(stage))) return res.status(400).json({ error: '无效关卡' });
  task[`stage${stage}_done`] = 1;
  saveDb(db);
  res.json({ success: true });
});

// ── Effort / Streak System ──

const CHECKIN_MILESTONES = [
  { days: 3, emoji: '🌟', text: '连续签到 3 天！小小的坚持值得鼓励！' },
  { days: 7, emoji: '🔥', text: '连续签到一周！你已经比大多数人坚持更久了！' },
  { days: 14, emoji: '💪', text: '连续两周签到！这个习惯正在改变你！' },
  { days: 30, emoji: '👑', text: '连续一个月签到！王者段位的坚持，继续加油！' },
  { days: 60, emoji: '🏆', text: '连续签到两个月！你已经超越了 99% 的学习者！' },
  { days: 100, emoji: '💎', text: '连续签到 100 天！百折不挠，你是真正的学霸！' },
  { days: 365, emoji: '🚀', text: '连续签到一整年！史诗级的坚持，传奇由你书写！' },
];

app.post('/api/daily-checkin', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });

  const today = getTodayLocalDate();

  // Initialize streak fields if missing
  if (!user.checkin_history) user.checkin_history = [];
  if (typeof user.streak_days !== 'number') user.streak_days = 0;
  if (typeof user.max_streak !== 'number') user.max_streak = 0;

  // Check if already checked in today
  const todayRecord = user.checkin_history.find(c => c.date === today);
  if (todayRecord) {
    saveDb(db);
    return res.json({
      signed: true,
      streak_days: user.streak_days,
      max_streak: user.max_streak,
    });
  }

  // Calculate new streak
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yyyy = yesterday.getFullYear();
  const mm = String(yesterday.getMonth() + 1).padStart(2, '0');
  const dd = String(yesterday.getDate()).padStart(2, '0');
  const yesterdayStr = `${yyyy}-${mm}-${dd}`;

  const yesterdayRecord = user.checkin_history.find(c => c.date === yesterdayStr);
  const newStreak = yesterdayRecord ? user.streak_days + 1 : 1;

  user.streak_days = newStreak;
  if (newStreak > user.max_streak) user.max_streak = newStreak;

  user.checkin_history.push({ date: today, streak: newStreak });

  // Keep only last 365 checkin records to avoid bloat
  if (user.checkin_history.length > 365) {
    user.checkin_history = user.checkin_history.slice(-365);
  }

  saveDb(db);

  // Find milestone
  const milestone = CHECKIN_MILESTONES.find(m => m.days === newStreak) || null;

  res.json({
    signed: false,
    streak_days: newStreak,
    max_streak: user.max_streak,
    milestone,
  });
});

// ── Dev-only: simulate checkin streak (remove before production) ──
app.post('/api/dev/add-streak', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  if (!user.checkin_history) user.checkin_history = [];
  if (typeof user.streak_days !== 'number') user.streak_days = 0;
  if (typeof user.max_streak !== 'number') user.max_streak = 0;
  const days = Number(req.body.days || 1);
  for (let d = 0; d < days; d++) {
    const date = new Date();
    date.setDate(date.getDate() - d);
    const ds = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    if (!user.checkin_history.find(c => c.date === ds)) {
      user.streak_days++;
      user.checkin_history.push({ date: ds, streak: user.streak_days });
    }
  }
  if (user.streak_days > user.max_streak) user.max_streak = user.streak_days;
  saveDb(db);
  res.json({ signed: true, streak_days: user.streak_days, max_streak: user.max_streak });
});

app.get('/api/streak', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });

  const today = getTodayLocalDate();

  // Initialize if missing
  if (!user.checkin_history) user.checkin_history = [];
  if (typeof user.streak_days !== 'number') user.streak_days = 0;
  if (typeof user.max_streak !== 'number') user.max_streak = 0;

  const todaySigned = user.checkin_history.some(c => c.date === today);

  saveDb(db);

  res.json({
    signed: todaySigned,
    streak_days: user.streak_days,
    max_streak: user.max_streak,
    checkin_history: user.checkin_history.slice(-30), // last 30 days
  });
});

app.put('/api/user/goal', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });

  const { goal, preset } = resolveDailyGoal(req.body);
  user.daily_goal = goal;
  user.daily_goal_preset = preset;

  saveDb(db);

  const goalPresets = { light: '🌱轻松', normal: '📖正常', serious: '🎯认真', hard: '💪刻苦', insane: '🔥疯狂', custom: '✏️自定义 '};
  res.json({
    success: true,
    daily_goal: goal,
    daily_goal_preset: preset,
    label: goalPresets[preset] || '📖正常',
  });
});

app.get('/api/today-progress', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });

  const today = getTodayLocalDate();
  const task = db.daily_tasks.find(t => t.user_id === req.userId && t.date === today);

  const dailyGoal = user.daily_goal || 10;
  const todayLearned = task ? (task.new_words_count || 0) + (task.review_words_count || 0) : 0;
  const percent = Math.min(100, Math.round((todayLearned / dailyGoal) * 100));

  res.json({
    today_learned: todayLearned,
    daily_goal: dailyGoal,
    percent,
    stages: {
      stage1: task?.stage1_done ? true : false,
      stage2: task?.stage2_done ? true : false,
      stage3: task?.stage3_done ? true : false,
      stage4: task?.stage4_done ? true : false,
    },
    stages_done: [1, 2, 3, 4].filter(s => task?.[`stage${s}_done`]).length,
  });
});

// ── Admin API ──

app.post('/api/admin/login', (req, res) => {
  const { password } = req.body;
  if (!adminLoginPassword(password)) {
    return res.status(401).json({ error: '密码错误' });
  }
  const token = jwt.sign({ role: 'admin' }, ADMIN_SECRET, { expiresIn: '12h' });
  res.json({ token, expiresIn: 43200 });
});

app.get('/api/admin/check', adminAuthMiddleware, (req, res) => {
  res.json({ authed: true });
});

app.get('/api/admin/dashboard', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  const now = nowSeconds();
  const totalUsers = db.users.length;
  const vipUsers = db.users.filter(u => u.vip_level > 0 && u.vip_expire_at && u.vip_expire_at > now).length;
  const totalCodes = db.redeem_codes.length;
  const usedCodes = db.redeem_codes.filter(c => c.used_by_user_id).length;
  const totalLogs = db.study_logs.length;
  const totalWords = db.user_word_progress.length;
  const today = getTodayLocalDate();
  const todayTasks = db.daily_tasks.filter(t => t.date === today);
  const todayActiveUsers = todayTasks.length;
  const todayNewWords = todayTasks.reduce((s, t) => s + (t.new_words_count || 0), 0);
  const todayReviewWords = todayTasks.reduce((s, t) => s + (t.review_words_count || 0), 0);

  const recentRegistrations = [...db.users].sort((a, b) => (b.created_at || 0) - (a.created_at || 0)).slice(0, 5);
  const recentLogs = db.study_logs.slice(-10).reverse();

  const dailyStats = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const tasks = db.daily_tasks.filter(t => t.date === ds);
    dailyStats.push({ date: ds, activeUsers: tasks.length, newWords: tasks.reduce((s, t) => s + (t.new_words_count || 0), 0), reviewWords: tasks.reduce((s, t) => s + (t.review_words_count || 0), 0) });
  }

  const nowMs = Date.now();
  const oneDayMs = 86400000;
  const users24h = db.users.filter(u => u.created_at && u.created_at > nowMs - oneDayMs).length;
  const logs24h = db.study_logs.filter(l => l.answered_at && l.answered_at > nowSeconds() - 86400).length;
  const correct24h = db.study_logs.filter(l => l.is_correct && l.answered_at && l.answered_at > nowSeconds() - 86400).length;
  const accuracy24h = logs24h > 0 ? Math.round((correct24h / logs24h) * 100) : 0;

  res.json({
    totalUsers, vipUsers, totalCodes, usedCodes, totalLogs, totalWords,
    todayActiveUsers, todayNewWords, todayReviewWords,
    users24h, logs24h, accuracy24h,
    recentRegistrations: recentRegistrations.map(safeAdminUser),
    recentLogs,
    dailyStats,
  });
});

app.get('/api/admin/users', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  const now = nowSeconds();
  let list = [...db.users];

  const search = (req.query.search || '').trim().toLowerCase();
  if (search) {
    list = list.filter(u => u.username.toLowerCase().includes(search) || String(u.id).includes(search));
  }

  const vip = req.query.vip;
  if (vip === 'yes') list = list.filter(u => u.vip_level > 0 && u.vip_expire_at && u.vip_expire_at > now);
  if (vip === 'no') list = list.filter(u => !(u.vip_level > 0 && u.vip_expire_at && u.vip_expire_at > now));

  const sort = req.query.sort || '-created_at';
  const sortKey = sort.replace(/^[-+]/, '');
  const sortDir = sort.startsWith('-') ? -1 : 1;

  list.sort((a, b) => {
    let va = a[sortKey], vb = b[sortKey];
    if (sortKey === 'vip_expire_at') { va = va || 0; vb = vb || 0; }
    if (va == null) va = 0;
    if (vb == null) vb = 0;
    if (typeof va === 'string') return sortDir * va.localeCompare(vb);
    return sortDir * (va - vb);
  });

  const result = paginate(list, req.query.page, req.query.pageSize);
  result.items = result.items.map(u => {
    const wordCount = db.user_word_progress.filter(p => p.user_id === u.id).length;
    const logCount = db.study_logs.filter(l => l.user_id === u.id).length;
    const lastLog = db.study_logs.filter(l => l.user_id === u.id).slice(-1)[0];
    return {
      ...safeAdminUser(u),
      word_count: wordCount,
      log_count: logCount,
      daily_goal: u.daily_goal || 10,
      daily_goal_preset: u.daily_goal_preset || 'normal',
      streak_days: u.streak_days || 0,
      max_streak: u.max_streak || 0,
      last_active_at: lastLog?.answered_at || null,
      last_active_date: lastLog ? new Date(lastLog.answered_at * 1000).toISOString().split('T')[0] : null,
    };
  });
  res.json(result);
});

app.get('/api/admin/users/:id', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === Number(req.params.id));
  if (!user) return res.status(404).json({ error: '用户不存在' });
  const wordProgress = db.user_word_progress.filter(p => p.user_id === user.id);
  const logs = db.study_logs.filter(l => l.user_id === user.id);
  const tasks = db.daily_tasks.filter(t => t.user_id === user.id).sort((a, b) => b.date.localeCompare(a.date));
  const redeemedCodes = db.redeem_codes.filter(c => c.used_by_user_id === user.id);
  const wordMap = new Map(allWords.map(w => [w.id, w]));
  const progressDetail = wordProgress.map(p => ({
    ...p,
    word: wordMap.get(p.word_id)?.word || `#${p.word_id}`,
    meaning: wordMap.get(p.word_id)?.meaning || '',
  })).sort((a, b) => (b.last_reviewed_at || 0) - (a.last_reviewed_at || 0));
  const learnedCount = wordProgress.length;
  const wordsData = getUserWordsByVip(safeAdminUser(user).is_vip ? 1 : 0);
  res.json({
    ...safeAdminUser(user),
    daily_goal: user.daily_goal || 10,
    daily_goal_preset: user.daily_goal_preset || 'normal',
    learned_count: learnedCount,
    total_words: wordsData.length,
    estimated_days: calcEstimatedDays(wordsData.length, user.daily_goal || 10, learnedCount),
    totp_enabled: !!user.totp_secret,
    totp_pending: !!user.totp_pending_secret,
    email: user.email || null,
    email_verified: !!user.email_verified,
    require_email_code: !!user.require_email_code,
    word_progress: progressDetail,
    logs: logs.slice(-50).reverse(),
    tasks: tasks.slice(0, 30),
    redeemed_codes: redeemedCodes,
    password_hash: user.password,
  });
});

app.put('/api/admin/users/:id', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === Number(req.params.id));
  if (!user) return res.status(404).json({ error: '用户不存在' });
  const { vip_level, vip_expire_at, username, add_vip_days, banned, disable_totp } = req.body;
  if (username !== undefined) {
    const nameError = validateUsername(username);
    if (nameError) return res.status(400).json({ error: nameError });
    const dup = db.users.find(u => u.username.toLowerCase() === String(username).trim().toLowerCase() && u.id !== user.id);
    if (dup) return res.status(400).json({ error: '用户名已被占用' });
    user.username = normalizeUsername(username);
  }
  if (vip_level !== undefined) {
    user.vip_level = Number(vip_level) || 0;
    if (user.vip_level <= 0) user.vip_expire_at = null;
  }
  if (typeof add_vip_days === 'number' && add_vip_days !== 0) {
    const now = nowSeconds();
    const currentExpireAt = user.vip_expire_at && user.vip_expire_at > now ? user.vip_expire_at : now;
    user.vip_expire_at = currentExpireAt + add_vip_days * 86400;
    user.vip_level = 1;
  }
  if (vip_expire_at !== undefined) {
    user.vip_expire_at = vip_expire_at ? Number(vip_expire_at) : null;
  }
  if (typeof banned === 'boolean') {
    user.banned = banned;
  }
  if (disable_totp === true) {
    user.totp_secret = undefined;
    user.totp_pending_secret = undefined;
    user.totp_recovery_codes = undefined;
    user.totp_recovery_codes_used = undefined;
  }
  if (req.body.disable_email === true) {
    user.email = undefined;
    user.email_verified = false;
    user.require_email_code = false;
    user._email_bind_code = undefined;
    user._email_login_code = undefined;
  }
  saveDb(db);
  res.json({ success: true, user: safeAdminUser(user) });
});

app.delete('/api/admin/users/:id', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  const uid = Number(req.params.id);
  const idx = db.users.findIndex(u => u.id === uid);
  if (idx < 0) return res.status(404).json({ error: '用户不存在' });
  db.users.splice(idx, 1);
  db.user_word_progress = db.user_word_progress.filter(p => p.user_id !== uid);
  db.study_logs = db.study_logs.filter(l => l.user_id !== uid);
  db.daily_tasks = db.daily_tasks.filter(t => t.user_id !== uid);
  db.redeem_codes.forEach(c => { if (c.used_by_user_id === uid) { c.used_by_user_id = null; c.used_at = null; } });
  saveDb(db);
  res.json({ success: true, deleted: uid });
});

app.get('/api/admin/codes', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  let list = [...db.redeem_codes].reverse();

  const search = (req.query.search || '').trim().toUpperCase();
  if (search) {
    list = list.filter(c => c.code.includes(search));
  }

  const used = req.query.used;
  if (used === 'yes') list = list.filter(c => !!c.used_by_user_id);
  if (used === 'no') list = list.filter(c => !c.used_by_user_id);

  const result = paginate(list, req.query.page, req.query.pageSize);
  result.items = result.items.map(c => {
    const user = c.used_by_user_id ? db.users.find(u => u.id === c.used_by_user_id) : null;
    return { ...c, used_by_username: user?.username || null };
  });
  res.json(result);
});

app.delete('/api/admin/codes/:code', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  const code = req.params.code.toUpperCase();
  const idx = db.redeem_codes.findIndex(c => c.code === code);
  if (idx < 0) return res.status(404).json({ error: '兑换码不存在' });
  if (db.redeem_codes[idx].used_by_user_id) return res.status(400).json({ error: '已使用的兑换码不能删除' });
  db.redeem_codes.splice(idx, 1);
  saveDb(db);
  res.json({ success: true, deleted: code });
});

app.get('/api/admin/logs', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  let list = [...db.study_logs].reverse();

  const userId = Number(req.query.user_id);
  if (userId && !isNaN(userId)) list = list.filter(l => l.user_id === userId);

  const correct = req.query.correct;
  if (correct === 'yes') list = list.filter(l => l.is_correct);
  if (correct === 'no') list = list.filter(l => !l.is_correct);

  const date = req.query.date;
  if (date) {
    const dayStart = Math.floor(new Date(date + 'T00:00:00').getTime() / 1000);
    const dayEnd = dayStart + 86400;
    list = list.filter(l => l.answered_at >= dayStart && l.answered_at < dayEnd);
  }

  const mode = req.query.mode;
  if (mode) list = list.filter(l => l.game_mode === mode);

  const search = (req.query.search || '').trim().toLowerCase();
  if (search) {
    list = list.filter(l => String(l.user_id).includes(search) || String(l.word_id).includes(search));
  }

  const result = paginate(list, req.query.page, req.query.pageSize);
  const userMap = new Map(db.users.map(u => [u.id, u.username]));
  const wordMap = new Map(allWords.map(w => [w.id, w]));
  result.items = result.items.map(l => ({
    ...l,
    username: userMap.get(l.user_id) || `#${l.user_id}`,
    word_text: wordMap.get(l.word_id)?.word || `#${l.word_id}`,
    word_meaning: wordMap.get(l.word_id)?.meaning || '',
  }));
  res.json(result);
});

app.get('/api/admin/stats', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  const now = nowSeconds();
  const nowMs = Date.now();

  const totalUsers = db.users.length;
  const vipUsers = db.users.filter(u => u.vip_level > 0 && u.vip_expire_at && u.vip_expire_at > now).length;
  const totalWordsLearned = db.user_word_progress.length;
  const totalLogs = db.study_logs.length;
  const correctLogs = db.study_logs.filter(l => l.is_correct).length;

  const levelDist = {};
  for (let i = 1; i <= 5; i++) {
    levelDist[`lv${i}`] = db.user_word_progress.filter(p => p.familiarity_level === i).length;
  }

  const modeDist = {};
  ['stage1', 'stage2', 'stage3', 'stage4'].forEach(m => {
    const items = db.study_logs.filter(l => l.game_mode === m);
    const correct = items.filter(l => l.is_correct).length;
    modeDist[m] = { total: items.length, correct, accuracy: items.length > 0 ? Math.round((correct / items.length) * 100) : 0 };
  });

  const hourlyDist = Array.from({ length: 24 }, (_, h) => {
    const count = db.study_logs.filter(l => {
      if (!l.answered_at) return false;
      const hour = new Date(l.answered_at * 1000).getHours();
      return hour === h;
    }).length;
    return { hour: h, count };
  });

  const dailyStats30 = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const dayStart = Math.floor(new Date(ds + 'T00:00:00').getTime() / 1000);
    const dayEnd = dayStart + 86400;
    const tasks = db.daily_tasks.filter(t => t.date === ds);
    const logs = db.study_logs.filter(l => l.answered_at >= dayStart && l.answered_at < dayEnd);
    dailyStats30.push({
      date: ds,
      activeUsers: tasks.length,
      newWords: tasks.reduce((s, t) => s + (t.new_words_count || 0), 0),
      reviewWords: tasks.reduce((s, t) => s + (t.review_words_count || 0), 0),
      logs: logs.length,
      correct: logs.filter(l => l.is_correct).length,
    });
  }

  const today = getTodayLocalDate();
  const todayDayStart = Math.floor(new Date(today + 'T00:00:00').getTime() / 1000);
  const todayDayEnd = todayDayStart + 86400;
  const todayLogs = db.study_logs.filter(l => l.answered_at >= todayDayStart && l.answered_at < todayDayEnd);
  const todayTasks = db.daily_tasks.filter(t => t.date === today);

  res.json({
    overview: {
      totalUsers, vipUsers, vipRate: totalUsers > 0 ? Math.round((vipUsers / totalUsers) * 100) : 0,
      totalWordsLearned, totalLogs, correctLogs,
      accuracy: totalLogs > 0 ? Math.round((correctLogs / totalLogs) * 100) : 0,
      todayActiveUsers: todayTasks.length,
      todayLogs: todayLogs.length,
      todayCorrect: todayLogs.filter(l => l.is_correct).length,
      todayAccuracy: todayLogs.length > 0 ? Math.round((todayLogs.filter(l => l.is_correct).length / todayLogs.length) * 100) : 0,
    },
    levelDistribution: levelDist,
    modeDistribution: modeDist,
    hourlyDistribution: hourlyDist,
    dailyStats30,
  });
});

app.get('/api/wrong-words', authMiddleware, (req, res) => {
  const db = loadDb();
  const wrongLogs = db.study_logs.filter(l => l.user_id === req.userId && !l.is_correct);
  const wordMap = new Map(allWords.map(w => [w.id, w]));
  const seen = new Map();
  wrongLogs.forEach(l => {
    const existing = seen.get(l.word_id);
    if (!existing) {
      seen.set(l.word_id, {
        id: l.word_id,
        word: wordMap.get(l.word_id)?.word || `#${l.word_id}`,
        phonetic: wordMap.get(l.word_id)?.phonetic || '',
        pos: wordMap.get(l.word_id)?.pos || '',
        meaning: wordMap.get(l.word_id)?.meaning || '',
        wrong_count: 1,
        last_wrong_at: l.answered_at
      });
    } else {
      existing.wrong_count += 1;
      if (l.answered_at > existing.last_wrong_at) existing.last_wrong_at = l.answered_at;
    }
  });
  const result = [...seen.values()].sort((a, b) => b.wrong_count - a.wrong_count);
  res.json(result);
});

app.post('/api/wrong-words/review', authMiddleware, (req, res) => {
  const { wordIds } = req.body;
  if (!Array.isArray(wordIds) || wordIds.length === 0) return res.status(400).json({ error: '请提供单词ID列表' });
  const db = loadDb();
  const now = nowSeconds();
  wordIds.forEach(wordId => {
    const word = allWords.find(w => w.id === wordId);
    if (!word) return;
    const existing = db.user_word_progress.find(p => p.user_id === req.userId && p.word_id === wordId);
    if (existing) {
      existing.familiarity_level = Math.max(1, existing.familiarity_level - 1);
      existing.next_review_at = now;
      existing.last_reviewed_at = now;
    }
  });
  saveDb(db);
  res.json({ success: true, count: wordIds.length });
});

app.get('/api/health', (req, res) => res.json({ ok: true, app: 'word-game', env: NODE_ENV, words: allWords.length, port: Number(PORT) }));

// ── Email Verification ──

function generateEmailCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function checkEmailCodeRate(key) {
  const now = Date.now();
  const bucket = emailCodeRateLimit.get(key);
  if (!bucket || now > bucket.firstAt + 600000) {
    emailCodeRateLimit.set(key, { count: 1, firstAt: now });
    return { allowed: true };
  }
  if (now < bucket.firstAt + 60000) {
    return { allowed: false, error: '发送过于频繁，请60秒后再试' };
  }
  if (bucket.count >= 10) {
    return { allowed: false, error: '短时间内发送次数过多，请10分钟后再试' };
  }
  bucket.count += 1;
  return { allowed: true };
}

// Get email status
app.get('/api/email/status', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  res.json({
    email: user.email || null,
    email_verified: !!user.email_verified,
    require_email_code: !!user.require_email_code,
  });
});

// Send email verification code (for binding)
app.post('/api/email/send-code', authMiddleware, rateLimit({ windowMs: 60000, max: 3, keyFn: req => `email-bind:${req.userId}` }), async (req, res) => {
  const email = String(req.body.email || '').trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: '请输入有效的邮箱地址' });
  }
  const rateKey = `email-send:${req.userId}`;
  const rate = checkEmailCodeRate(rateKey);
  if (!rate.allowed) return res.status(429).json({ error: rate.error });

  const transporter = getTransporter();
  if (!transporter) return res.status(500).json({ error: '邮件服务未配置（缺少 SMTP 授权码）' });

  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  if (user.email_verified && user.email === email) {
    return res.status(400).json({ error: '该邮箱已验证，无需重复绑定' });
  }
  // Check if email already used by another verified user
  const dup = db.users.find(u => u.email === email && u.email_verified && u.id !== req.userId);
  if (dup) return res.status(400).json({ error: '该邮箱已被其他账号绑定' });

  const code = generateEmailCode();
  user._email_bind_code = {
    code,
    email,
    expires_at: Date.now() + EMAIL_CODE_EXPIRY_SECONDS * 1000,
    attempts: 0,
  };
  saveDb(db);

  try {
    await transporter.sendMail({
      from: SMTP_FROM,
      to: email,
      subject: 'Word Game 邮箱验证码',
      text: `您的邮箱验证码是：${code}\n\n验证码5分钟内有效，请勿分享给他人。\n\n如果这不是您的操作，请忽略此邮件。`,
    });
  } catch (err) {
    console.error('[email] send error:', err.message);
    user._email_bind_code = undefined;
    saveDb(db);
    return res.status(500).json({ error: '邮件发送失败，请检查 SMTP 配置' });
  }

  res.json({ success: true, message: `验证码已发送到 ${email}，5分钟内有效` });
});

// Verify email binding code
app.post('/api/email/verify', authMiddleware, (req, res) => {
  const code = String(req.body.code || '').trim();
  if (!code || code.length !== 6 || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: '验证码格式不正确（6位数字）' });
  }
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  const stored = user._email_bind_code;
  if (!stored) return res.status(400).json({ error: '请先获取邮箱验证码' });
  if (Date.now() > stored.expires_at) {
    user._email_bind_code = undefined;
    saveDb(db);
    return res.status(400).json({ error: '验证码已过期，请重新获取' });
  }
  if (stored.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
    user._email_bind_code = undefined;
    saveDb(db);
    return res.status(400).json({ error: '验证码尝试次数过多，请重新获取' });
  }
  stored.attempts += 1;
  if (stored.code !== code) {
    saveDb(db);
    return res.status(400).json({ error: '验证码错误' });
  }
  user.email = stored.email;
  user.email_verified = true;
  user.require_email_code = true; // enable email 2FA by default after binding
  user._email_bind_code = undefined;
  saveDb(db);
  res.json({ success: true, email: user.email, email_verified: true });
});

// Unbind email
app.post('/api/email/unbind', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  if (!user.email_verified) return res.status(400).json({ error: '未绑定邮箱' });
  user.email = undefined;
  user.email_verified = false;
  user.require_email_code = false;
  user._email_bind_code = undefined;
  user._email_login_code = undefined;
  saveDb(db);
  res.json({ success: true, message: '邮箱已解绑' });
});

// Send email login code (to already-verified email)
app.post('/api/login/send-email-code', rateLimit({ windowMs: 60000, max: 3, keyFn: req => `login-email:${getClientIp(req)}` }), async (req, res) => {
  const username = normalizeUsername(req.body.username);
  const password = String(req.body.password || '');
  if (!username || !password) return res.status(400).json({ error: '用户名和密码不能为空' });

  const db = loadDb();
  const user = db.users.find(u => u.username.toLowerCase() === username.toLowerCase());
  if (!user) return res.status(400).json({ error: '用户名或密码错误' });
  if (user.banned) return res.status(403).json({ error: '账号已被封禁' });
  if (!user.email_verified || !user.require_email_code) {
    return res.status(400).json({ error: '该账号未开启邮箱验证' });
  }

  // Validate password first
  try {
    const valid = await bcrypt.compare(password, user.password);
    if (!valid) return res.status(400).json({ error: '用户名或密码错误' });

    const transporter = getTransporter();
    if (!transporter) return res.status(500).json({ error: '邮件服务未配置（缺少 SMTP 授权码）' });

    const rateKey = `email-login:${user.id}`;
    const rate = checkEmailCodeRate(rateKey);
    if (!rate.allowed) return res.status(429).json({ error: rate.error });

    const code = generateEmailCode();
    user._email_login_code = {
      code,
      expires_at: Date.now() + EMAIL_CODE_EXPIRY_SECONDS * 1000,
      attempts: 0,
    };
    saveDb(db);

    try {
      await transporter.sendMail({
        from: SMTP_FROM,
        to: user.email,
        subject: 'Word Game 登录验证码',
        text: `您的登录验证码是：${code}\n\n验证码5分钟内有效，请勿分享给他人。\n\n如果这不是您的操作，请立即修改密码。`,
      });
    } catch (err) {
      console.error('[email] login code send error:', err.message);
      user._email_login_code = undefined;
      saveDb(db);
      return res.status(500).json({ error: '邮件发送失败，请检查 SMTP 配置' });
    }

    res.json({ success: true, message: `验证码已发送到 ${user.email.replace(/(.{3}).*(@.*)/, '$1***$2')}，5分钟内有效` });
  } catch (err) {
    console.error('[email] login code error:', err.message);
    res.status(500).json({ error: '服务器错误' });
  }
});

// Toggle email 2FA on/off
app.post('/api/email/toggle', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  if (!user.email_verified) return res.status(400).json({ error: '请先绑定并验证邮箱' });
  user.require_email_code = !user.require_email_code;
  saveDb(db);
  res.json({ success: true, require_email_code: user.require_email_code });
});

// ── TOTP 2FA ──

function generateRecoveryCodes() {
  const codes = [];
  for (let i = 0; i < 8; i++) {
    codes.push(crypto.randomBytes(6).toString('hex').toUpperCase());
  }
  return codes;
}

function base32Decode(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(secret || '').replace(/=+$/g, '').replace(/\s+/g, '').toUpperCase();
  let bits = '';
  for (const char of clean) {
    const value = alphabet.indexOf(char);
    if (value < 0) throw new Error('Invalid base32 secret');
    bits += value.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

function generateTotpCode(secret, timeStep = Math.floor(Date.now() / 30000)) {
  const key = base32Decode(secret);
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(timeStep / 0x100000000), 0);
  counter.writeUInt32BE(timeStep >>> 0, 4);
  const hmac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = ((hmac[offset] & 0x7f) << 24) | ((hmac[offset + 1] & 0xff) << 16) | ((hmac[offset + 2] & 0xff) << 8) | (hmac[offset + 3] & 0xff);
  return String(binary % 1000000).padStart(6, '0');
}

function verifyTotpToken(secret, token, window = 1) {
  const normalized = String(token || '').trim();
  if (!/^\d{6}$/.test(normalized)) return false;
  const currentStep = Math.floor(Date.now() / 30000);
  for (let offset = -window; offset <= window; offset += 1) {
    if (generateTotpCode(secret, currentStep + offset) === normalized) return true;
  }
  return false;
}

function generateTotpSecret(length = 32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes = crypto.randomBytes(length);
  let secret = '';
  for (const byte of bytes) secret += alphabet[byte % alphabet.length];
  return secret;
}

function hashRecoveryCode(code) {
  return crypto.createHash('sha256').update(code).digest('hex');
}

// Get 2FA status
app.get('/api/totp/status', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  res.json({ enabled: !!user.totp_secret });
});

// Step 1: Begin TOTP setup ?returns secret + QR code URL
app.post('/api/totp/setup', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  if (user.totp_secret) return res.status(400).json({ error: '两步验证已开启，请先关闭再重新设置' });

  const secret = generateTotpSecret();
  const otpauthUrl = `otpauth://totp/WordGame:${encodeURIComponent(user.username)}?secret=${secret}&issuer=WordGame`;

  // Store pending TOTP secret temporarily
  user.totp_pending_secret = secret;
  saveDb(db);

  QRCode.toDataURL(otpauthUrl, { width: 256, margin: 2, color: { dark: '#000', light: '#fff' } }, (err, qrDataUrl) => {
    if (err) return res.status(500).json({ error: '生成二维码失败' });
    res.json({ secret, otpauth_url: otpauthUrl, qr: qrDataUrl });
  });
});

// Step 2: Verify TOTP token and activate 2FA
app.post('/api/totp/verify', authMiddleware, (req, res) => {
  const token = String(req.body.token || '').trim();
  if (token.length !== 6 || !/^\d{6}$/.test(token)) {
    return res.status(400).json({ error: '验证码格式不正确（6位数字）' });
  }
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  if (!user.totp_pending_secret) return res.status(400).json({ error: '请先发起两步验证设置' });

  const isValid = verifyTotpToken(user.totp_pending_secret, token);
  if (!isValid) return res.status(400).json({ error: '验证码错误，请检查应用中的最新码' });

  // Activate TOTP
  user.totp_secret = user.totp_pending_secret;
  user.totp_pending_secret = undefined;

  // Generate recovery codes
  const rawCodes = generateRecoveryCodes();
  user.totp_recovery_codes = rawCodes.map(c => hashRecoveryCode(c));
  user.totp_recovery_codes_used = [];

  saveDb(db);
  res.json({ success: true, recovery_codes: rawCodes });
});
// Cancel pending TOTP setup
app.post('/api/totp/cancel', authMiddleware, (req, res) => {
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  user.totp_pending_secret = undefined;
  saveDb(db);
  res.json({ success: true });
});

// Disable 2FA (requires TOTP code)
app.post('/api/totp/disable', authMiddleware, (req, res) => {
  const token = String(req.body.token || '').trim();
  if (token.length !== 6 || !/^\d{6}$/.test(token)) {
    return res.status(400).json({ error: '验证码格式不正确（6位数字）' });
  }
  const db = loadDb();
  const user = db.users.find(u => u.id === req.userId);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  if (!user.totp_secret) return res.status(400).json({ error: '两步验证未开启' });

  const isValid = verifyTotpToken(user.totp_secret, token);
  if (!isValid) return res.status(400).json({ error: '验证码错误，请检查应用中的最新码' });

  user.totp_secret = undefined;
  user.totp_recovery_codes = undefined;
  user.totp_recovery_codes_used = undefined;
  saveDb(db);
  res.json({ success: true, message: '两步验证已关闭' });
});

// Login with recovery code
app.post('/api/login/recovery', (req, res) => {
  const username = normalizeUsername(req.body.username);
  const password = String(req.body.password || '');
  const recoveryCode = String(req.body.recovery_code || '').trim().toUpperCase();

  if (!username || !password || !recoveryCode) {
    return res.status(400).json({ error: '请填写用户名、密码和恢复码' });
  }

  const db = loadDb();
  const user = db.users.find(u => u.username.toLowerCase() === username.toLowerCase());
  if (!user) return res.status(400).json({ error: '用户名或密码错误' });
  if (user.banned) return res.status(403).json({ error: '账号已被封禁' });
  if (!user.totp_secret) return res.status(400).json({ error: '该账号未开启两步验证' });

  bcrypt.compare(password, user.password).then(valid => {
    if (!valid) return res.status(400).json({ error: '用户名或密码错误' });

    const hashed = hashRecoveryCode(recoveryCode);
    const idx = user.totp_recovery_codes?.indexOf(hashed);
    if (idx === undefined || idx < 0) {
      return res.status(400).json({ error: '恢复码无效' });
    }
    if (user.totp_recovery_codes_used?.includes(hashed)) {
      return res.status(400).json({ error: '该恢复码已使用' });
    }

    // Mark recovery code as used
    if (!user.totp_recovery_codes_used) user.totp_recovery_codes_used = [];
    user.totp_recovery_codes_used.push(hashed);

    // Disable 2FA on this user since they used a recovery code
    // (optional: you might want to keep it enabled; I'll disable for security)
    user.totp_secret = undefined;
    user.totp_recovery_codes = undefined;
    user.totp_recovery_codes_used = undefined;

    const vipLevel = normalizeUserVip(db, user);
    saveDb(db);

    const token = issueToken(user.id);
    res.json({
      token,
      user: safeUser(user, vipLevel),
      message: '已通过恢复码登录，两步验证已自动关闭。如需重新开启，请前往设置',
    });
  }).catch(() => res.status(500).json({ error: '服务器错误' }));
});

// Get 2FA setup page route
app.get('/settings', (req, res) => res.sendFile(path.join(__dirname, '../public/settings.html')));

app.get('/', (req, res) => res.sendFile(path.join(__dirname, '../public/index.html')));
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, '../public/login.html')));
app.get('/forgot-password', (req, res) => res.sendFile(path.join(__dirname, '../public/forgot-password.html')));
app.get('/game', (req, res) => res.sendFile(path.join(__dirname, '../public/game.html')));
app.get('/wrong-words', (req, res) => res.sendFile(path.join(__dirname, '../public/wrong-words.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, '../public/admin/index.html')));
app.get('/feedback', (req, res) => res.sendFile(path.join(__dirname, '../public/feedback.html')));

// ── Announcements ──
app.get('/api/announcements', authMiddleware, (req, res) => {
  const db = loadDb();
  const active = (db.announcements || []).filter(a => a.active).sort((a,b) => b.created_at - a.created_at);
  res.json(active);
});
app.get('/api/admin/announcements', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  const list = (db.announcements || []).sort((a,b) => b.created_at - a.created_at);
  res.json(list);
});
app.post('/api/admin/announcements', adminAuthMiddleware, (req, res) => {
  const { title, content, active } = req.body;
  if (!title || !content) return res.status(400).json({ error: '标题和内容不能为空' });
  const db = loadDb();
  if (!db.announcements) db.announcements = [];
  const a = {
    id: nextId(db.announcements),
    title: String(title).trim(),
    content: String(content).trim(),
    active: active !== false,
    created_at: Date.now(),
    updated_at: Date.now()
  };
  db.announcements.push(a);
  saveDb(db);
  res.json({ success: true, announcement: a });
});
app.put('/api/admin/announcements/:id', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  const a = (db.announcements || []).find(a => a.id === Number(req.params.id));
  if (!a) return res.status(404).json({ error: '公告不存在' });
  const { title, content, active } = req.body;
  if (title !== undefined) a.title = String(title).trim();
  if (content !== undefined) a.content = String(content).trim();
  if (active !== undefined) a.active = !!active;
  a.updated_at = Date.now();
  saveDb(db);
  res.json({ success: true, announcement: a });
});
app.delete('/api/admin/announcements/:id', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  if (!db.announcements) return res.status(404).json({ error: '公告不存在' });
  const idx = db.announcements.findIndex(a => a.id === Number(req.params.id));
  if (idx < 0) return res.status(404).json({ error: '公告不存在' });
  db.announcements.splice(idx, 1);
  saveDb(db);
  res.json({ success: true });
});

// ── Feedback / Complaints ──
app.post('/api/feedback', authMiddleware, (req, res) => {
  const { content, type } = req.body;
  if (!content || !String(content).trim()) return res.status(400).json({ error: '内容不能为空' });
  const db = loadDb();
  if (!db.feedback) db.feedback = [];
  const f = {
    id: nextId(db.feedback),
    user_id: req.userId,
    type: String(type||'complaint').trim(),
    content: String(content).trim(),
    status: 'pending',
    created_at: Date.now()
  };
  db.feedback.push(f);
  saveDb(db);
  res.json({ success: true, feedback: f });
});
app.get('/api/feedback/my', authMiddleware, (req, res) => {
  const db = loadDb();
  const list = (db.feedback || []).filter(f => f.user_id === req.userId).sort((a,b) => b.created_at - a.created_at);
  res.json(list);
});
app.get('/api/admin/feedback', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  const list = (db.feedback || []).sort((a,b) => b.created_at - a.created_at);
  const withUser = list.map(f => {
    const user = db.users.find(u => u.id === f.user_id);
    return { ...f, username: user?.username || `#${f.user_id}` };
  });
  res.json(withUser);
});
app.put('/api/admin/feedback/:id', adminAuthMiddleware, (req, res) => {
  const db = loadDb();
  const f = (db.feedback || []).find(f => f.id === Number(req.params.id));
  if (!f) return res.status(404).json({ error: '反馈不存在 '});
  const { status, reply } = req.body;
  if (status) f.status = String(status).trim();
  if (reply !== undefined) f.reply = String(reply).trim();
  saveDb(db);
  res.json({ success: true, feedback: f });
});

app.use('/audio/words', express.static(path.join(__dirname, '../public/audio/words'), {
  maxAge: '30d',
  immutable: true
}));
app.use(express.static(path.join(__dirname, '../public')));

app.use((req, res) => {
  res.status(404).json({ error: '接口不存在' });
});

app.use((err, req, res, next) => {
  console.error('[word-game]', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: '服务器开小差了，请稍后再试'});
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`🎮 Word Game 服务器运行在 http://localhost:${PORT}`);
});
