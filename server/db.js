const fs = require('fs');
const path = require('path');

const dbPath = path.join(__dirname, '../data/db.json');

const defaultDb = {
  users: [],
  redeem_codes: [],
  user_word_progress: [],
  study_logs: [],
  daily_tasks: []
};

function ensureDb() {
  if (!fs.existsSync(dbPath)) {
    fs.writeFileSync(dbPath, JSON.stringify(defaultDb, null, 2), 'utf8');
  }
}

function loadDb() {
  ensureDb();
  return JSON.parse(fs.readFileSync(dbPath, 'utf8'));
}

function saveDb(data) {
  fs.writeFileSync(dbPath, JSON.stringify(data, null, 2), 'utf8');
}

function initDB() {
  ensureDb();
  console.log('JSON 数据库初始化完成');
}

function nextId(list) {
  return list.length ? Math.max(...list.map(x => x.id || 0)) + 1 : 1;
}

module.exports = { loadDb, saveDb, initDB, nextId };
