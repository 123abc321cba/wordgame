# WordGame

一个可自托管的初中英语词汇学习游戏。项目提供选择题、拼写、翻牌和填词等练习模式，并用熟练度、错词本和间隔复习记录学习进度。

## 功能

- 用户注册、登录、邮箱验证与可选的双因素认证
- 4 种词汇游戏模式
- 错词本、单词熟练度与间隔复习
- 管理后台、兑换码和会员词库范围
- 1,693 条可公开词库，包含音标、词性、释义、难度与例句
- 可选的本地 JSON 存储和单词发音缓存

## 快速开始

需要 Node.js 18 或更高版本。

```bash
git clone <your-repository-url>
cd wordgame
npm install
npm start
```

打开 [http://localhost:3600](http://localhost:3600)。

首次运行会在 `data/db.json` 创建一个空数据库。该文件只保存本地运行数据，已被 `.gitignore` 排除。

## 配置

复制 `.env.example`，或通过进程管理器设置相同的环境变量。应用本身不会自动读取 `.env` 文件。

生产环境必须设置三个独立的强随机值：

- `JWT_SECRET`
- `ADMIN_SECRET`
- `ADMIN_PASSWORD`

邮件注册和找回密码功能需要配置 `SMTP_HOST`、`SMTP_PORT`、`SMTP_USER`、`SMTP_PASS` 与 `SMTP_FROM`。

## 词库与发音

公开词库位于 `data/words.json`，共 1,693 条。仓库同时包含对应的 MP3 发音；浏览器也可使用语音回退，或重新生成缓存：

```bash
python -m pip install -r requirements-audio.txt
python scripts/generate_word_audio.py
```

生成文件位于 `public/audio/words/`。

## 隐私边界

本仓库不包含生产用户、邮箱、密码哈希、学习记录、验证码、TOTP 密钥、兑换码、服务器凭据、SMTP 密码、TLS 私钥或线上备份。请勿提交：

- `data/db.json`
- `.env` 或任何真实密钥文件
- 服务器证书、日志、备份与用户导出数据

## 开发检查

```bash
npm run check
```

安全问题请按 [SECURITY.md](SECURITY.md) 中的方式私下报告。

## License

WordGame 以 [GNU General Public License v3.0](LICENSE) 发布，SPDX 标识为 `GPL-3.0-only`。
