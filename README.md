<div align="center">

<img src="images/favicon.png?v=3" width="160" alt="InkMind Logo"/>

# InkMind

[![Python](https://img.shields.io/badge/Python-3.12+-blue.svg)](https://www.python.org/)
[![Node.js](https://img.shields.io/badge/Node.js-20+-green.svg)](https://nodejs.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115-green.svg)](https://fastapi.tiangolo.com/)
[![React](https://img.shields.io/badge/React-18-61dafb.svg)](https://react.dev/)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-red.svg)](LICENSE)

**为长篇创作而生的低干扰写作工作台。** 和 AI 从一个想法聊到大纲、人物与开篇，随时回到章节编辑器自己写。

[功能概览](#功能概览) · [界面预览](#界面预览) · [桌面版](#macos-本地桌面版) · [快速开始](#快速开始) · [配置](#配置) · [开发指南](#开发指南)

🌐 Language: [English](README.en.md)

</div>

---

## 功能概览

### 创作对话

首页默认进入「创作对话」（`/chat`），可从「最近对话」接着聊。也可以进入「作品库」（`/library`），从作品菜单选择「和 AI 聊这部作品」。

- **从想法开始**。试试「我想写一本关于失物招领员的悬疑小说，帮我设计人物、前三章大纲和开篇」。点「查看草稿」调整内容，满意后点「用这版创建作品」。大纲会保存为备忘录。
- **接着写或管理作品**。一次最多选择 20 部作品，第一部可指定章节。可以对照不同作品、归档作品，或选中一章后说「从本章结尾续写，先别揭晓寄信人」或「写下一章」。
- **切换到编辑器**。在宽屏上选择「边写边聊」延续同一段对话，或点「自己写」专心写正文。在编辑器中选中一段文字，打开「创作对话」即可请 AI 改写选文，单次最多 12,000 个字符。

对话提出的修改经你确认才写入作品。修订时可逐段对比原稿、手动编辑或让 AI 再改改。若原章已更新，旧草稿无法覆盖新版本。可在对话中撤销已采纳的修改，撤销新建作品会将其归档，撤销新增章节会将其移到最近删除。

### 专注写作

- **作品与章节管理**：按标题或类型搜索作品，按最近编辑排序，快速回到上次创作的位置。
- **舒适的编辑体验**：章节搜索、字号与行距调整、浅色与深色主题；专注模式隐藏导航和 AI 工具，按 `Esc` 返回。
- **自动保存与版本历史**：随时查看保存状态，恢复本地草稿，查看或回滚章节历史版本。详见[保存与恢复](#保存与恢复)。
- **作品设定、人物与备忘录**：用简洁表单整理创作风格、故事背景、角色与灵感，补充说明和 AI 取名按需展开。
- **书稿导入**支持 TXT 和 Markdown。在作品库选择「导入书稿」，核对卷名、章名和正文。误分的一章可以并入上一章，也可将光标放在正文中重新拆章。确认后会创建一部新作品。
- **修订与交稿**可以从全书搜索命中处写批注，逐条定位和处理，也可以按卷或章号范围导出 TXT、Markdown 和 PDF。

### AI 辅助创作

除了创作对话，章节编辑器也提供以下 AI 工具。

| 能力 | 用途 |
| --- | --- |
| 章节生成 | 结合作品设定、人物和前文生成概要、标题与正文 |
| 改写与续写 | 按自定义要求重写章节，或从正文末尾继续创作 |
| 选区扩写与润色 | 针对选中的段落丰富细节、润色或调整表达 |
| 质量检查 | 分析章节问题，提供修改建议；支持生成后自动评估 |
| 生成预览 | 开启后可先审阅生成章节，再确认保存 |

### 模型与用量

- 支持 OpenAI、Anthropic、通义千问、DeepSeek、MiniMax、Kimi / Moonshot 和 GLM。
- 为正文生成与对话助手分别选择连接和模型，支持自定义 API Key、Base URL 与模型名。
- 在“写作偏好”中设置生成预览、自动审核和语言，在“高级设置”中调整 Agent 模式与任务限制。
- 统计调用次数、输入与输出 Token、额度消耗和模型来源。
- 支持后台写作任务与状态查看；Web 版提供用户、额度和调用日志管理。

## 界面预览

支持中英文界面、浅色与深色主题，并适配桌面与手机屏幕。

### 从作品列表继续写作

搜索和排序作品，一键回到创作；通过“更多”菜单导出或管理作品。

![作品列表：搜索、排序与继续写作](images/readme/library.jpg)

### 更安静的章节编辑器

章节搜索、行内保存状态与紧凑的 AI 命令，让正文保持在视线中心。

![章节写作：章节导航、正文与保存状态](images/readme/writing.jpg)

<details>
<summary>展开查看：AI 工具与深色专注模式</summary>

在编辑器中按需展开 AI 工具，结合作品上下文生成章节。

![按需展开的 AI 生成面板](images/readme/ai-tools.jpg)

专注模式隐藏导航与 AI 工具，可调节行宽，保持舒适阅读。

![深色专注模式与居中正文阅读区](images/readme/focus-dark.jpg)

</details>

<details>
<summary>展开查看：手机浅色编辑器与深色 AI 面板</summary>

<table>
  <tr>
    <td align="center"><img src="images/readme/mobile-light.jpg" width="300" alt="手机尺寸下的浅色章节编辑器"/><br/>浅色编辑器</td>
    <td align="center"><img src="images/readme/mobile-dark.jpg" width="300" alt="手机尺寸下的深色 AI 生成底部面板"/><br/>深色 AI 面板</td>
  </tr>
</table>

</details>

### 作品资料与 AI 设置

作品资料使用紧凑表单；AI 设置按模型连接、写作偏好和高级设置分组，连接详情按需展开。

![AI 设置：分别选择正文与助手模型，管理已添加连接](images/readme/ai-settings.jpg)

<details>
<summary>展开查看：人物、备忘与作品设定</summary>

人物姓名、核心设定与补充描述集中编辑，AI 灵感与取名默认收起。

![人物编辑：姓名、性格与设定、其他描述](images/readme/character.jpg)

备忘保留可选标题和正文，专注记录灵感与情节线索。

![备忘编辑：可选标题与正文](images/readme/memo.jpg)

作品名称、类型、写作风格和背景集中管理，底部显示保存状态。

![作品设定：基本信息、创作风格与故事背景](images/readme/novel-settings.jpg)

</details>

<details>
<summary>展开查看：深色写作偏好</summary>

预览确认、自动审核、评分与语言集中设置；修改后点击“保存设置”。

![深色 AI 写作偏好与保存状态](images/readme/ai-preferences-dark.jpg)

</details>

截图使用虚构演示数据，模型连接仅用于界面展示。[截图说明与复现方式](images/readme/README.md)。

## 快速开始

### macOS 本地桌面版

**下载：** [最新 Release](https://github.com/jastfkjg/InkMind/releases/latest) · [Apple Silicon 安装包](https://github.com/jastfkjg/InkMind/releases/latest/download/InkMind-mac-arm64.dmg) · [Intel 安装包](https://github.com/jastfkjg/InkMind/releases/latest/download/InkMind-mac-x64.dmg)。固定下载链接在首次 Release 发布后生效；签名状态请查看对应发布说明。

桌面版无需注册或登录，作品保存在本机，不与 Web 版同步。安装包已包含 Python 后端，无需额外安装运行环境。

首次使用 AI 创作时，打开 **AI 设置 → 模型与连接**，点击“添加模型连接”并填写凭据，选择正文生成或对话助手模型，详见[应用内 AI 设置](#应用内-ai-设置)。桌面版不提供内置模型，也不读取 `.env` 中的模型凭据。

正文、设定、人物、备忘录、版本、对话和用量记录保存在这台 Mac 上。使用在线模型时，AI 请求会发送到所选模型服务。

备份与故障排查可查阅[桌面版指南](docs/DESKTOP.md)。

### 从源码运行

- Python 3.12+
- Node.js 20+
- npm 9+

#### 1. 克隆项目

```bash
git clone https://github.com/jastfkjg/InkMind.git
cd InkMind
```

#### 2. 准备后端环境

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp env.example .env
```

Windows PowerShell 激活方式：

```powershell
.\.venv\Scripts\Activate.ps1
```

如需为 Web 版提供默认模型，在 `backend/.env` 中配置对应的 Key，并让 `DEFAULT_LLM_PROVIDER` 指向该供应商。

```env
DEFAULT_LLM_PROVIDER=qwen
QWEN_API_KEY=sk-...
QWEN_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
QWEN_MODEL=qwen3-max
```

启动后端：

```bash
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

健康检查：

```bash
curl http://localhost:8000/health
```

#### 3. 准备前端环境

在项目根目录新开一个终端：

```bash
cd frontend
npm ci
npm run dev
```

默认访问地址：

- 前端：<http://localhost:5173>
- 后端：<http://localhost:8000>
- API 文档：<http://localhost:8000/docs>

前端开发服务器会把 `/api/*` 代理到后端，并去掉 `/api` 前缀。

#### 4. 一键启动开发环境

安装依赖后，在项目根目录激活后端虚拟环境并运行：

```bash
source backend/.venv/bin/activate
./start-dev.sh
```

自定义端口：

```bash
VITE_FRONTEND_PORT=5174 VITE_BACKEND_PORT=8001 ./start-dev.sh
```

## 配置

### 应用内 AI 设置

无需配置模型即可自己写作、发送「查看我的作品」或选中作品后发送「查看章节目录」。创作对话优先使用对话助手模型，未配置助手时使用正文生成模型。

在创作对话的「创作偏好」中可约定叙事视角、文风等。调用模型时会发送这些偏好、当前请求、近期对话和相关作品资料。长篇正文可能只取片段。切换作品会保留对话历史，想单独讨论另一个故事时请新建对话。

1. **模型与连接**：点击“添加模型连接”，填写供应商、API 协议、Key、服务地址和默认模型，再选择用途。可刷新模型列表或测试模型；测试会消耗少量 Token。
2. **分别选择模型**：正文生成与对话助手独立配置，助手连接须使用 Anthropic 兼容协议。切换供应商或选择预置模型会即时保存；手动输入模型 ID 后按 `Enter` 或点击模型字段的“保存”。
3. **写作偏好与高级设置**：调整生成预览、自动审核、语言、Agent 模式与任务限制后，点击“保存设置”。切换设置分类会保留修改；离开页面前可选择保存或放弃，保存失败可重试。

### Web 环境变量

仓库内有两份环境变量模板：

- `.env.example`：项目级开发配置，包含前端端口、后端端口、JWT、模型、Agent、观测配置。
- `backend/env.example`：后端运行所需配置模板，复制到 `backend/.env` 后生效。

常用配置：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | `sqlite:///./inkmind.db` | 数据库连接，默认使用后端目录下的 SQLite |
| `SECRET_KEY` | `change-me...` | JWT 签名密钥，生产环境必须替换 |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | 允许访问后端的前端来源 |
| `DEFAULT_LLM_PROVIDER` | `qwen` | 默认模型提供商 |
| `OPENAI_API_KEY` | 空 | OpenAI 或兼容网关 Key |
| `QWEN_API_KEY` | 空 | 通义千问 DashScope Key |
| `DEEPSEEK_API_KEY` | 空 | DeepSeek Key |
| `MINIMAX_API_KEY` | 空 | MiniMax Key |
| `MOONSHOT_API_KEY` / `KIMI_API_KEY` | 空 | Kimi / Moonshot Key |
| `ANTHROPIC_API_KEY` | 空 | Anthropic Key，也可用于 Claude Agent SDK |
| `GLM_API_KEY` | 空 | 智谱 GLM Key |
| `AGENT_MAX_TURNS` | `30` | Agent 最大推理轮数 |
| `AGENT_PERMISSION_MODE` | `bypassPermissions` | AI 助手 Agent 权限模式 |
| `CLAUDE_CLI_PATH` | 空 | Claude Code CLI 路径，默认自动检测 |
| `PROMETHEUS_ENABLED` | `false` | 是否启用 Prometheus 指标服务 |
| `OTEL_ENABLED` | `false` | 是否启用 OpenTelemetry |

> 不要提交真实 API Key、生产账号、数据库文件或本地 `.env`。

## Docker 部署

云端手动发布与迁移见 [部署指南](docs/DEPLOYMENT.md)。main 推送不会自动更新生产服务。

复制项目级配置：

```bash
cp .env.example .env
```

编辑 `.env`，至少设置 `SECRET_KEY` 和一个模型提供商 Key，然后启动：

```bash
docker compose up -d --build
```

默认服务：

- 前端 Nginx：<http://localhost>
- 后端容器内端口：`8000`
- SQLite 数据卷：`inkmind-data`

查看日志：

```bash
docker compose logs -f backend
docker compose logs -f frontend
```

停止服务：

```bash
docker compose down
```

## 技术栈

| 层级 | 技术 |
| --- | --- |
| 后端 | Python 3.12+ · FastAPI · Uvicorn · SQLAlchemy 2.0 · Pydantic 2 |
| 前端 | React 18 · TypeScript · Vite 6 · React Router 7 · Ant Design 6 · Axios |
| 数据库 | SQLite（默认） |
| 认证 | JWT · passlib/bcrypt |
| AI 接入 | OpenAI SDK · Anthropic SDK · OpenAI 兼容接口 |
| 可观测性 | OpenTelemetry · Prometheus 指标 |
| 桌面端 | Electron · electron-builder · PyInstaller |
| Web 部署 | Docker · Docker Compose · Nginx |

## 开发指南

前端测试与构建：

```bash
cd frontend
npm ci
npm test
npm run build
```

桌面开发（在项目根目录运行）：

```bash
./start-desktop.sh
```

构建 macOS 安装包：

```bash
cd desktop
npm install
npm run package:mac
```

| 目录 | 内容 |
| --- | --- |
| `backend/app/` | API、数据模型、AI 接入与写作业务逻辑 |
| `frontend/src/` | 页面、组件、主题与国际化 |
| `desktop/` | Electron 桌面端与打包脚本 |
| `docs/` | 桌面架构、备份与部署文档 |

视觉规范见 [DESIGN.md](DESIGN.md)，桌面构建与发布流程见[桌面版指南](docs/DESKTOP.md)。

## 常见问题

### 保存与恢复

- 章节正文的普通编辑会自动保存。失败时请留在当前页并点击重试；有未保存正文时，站内导航与退出登录会先等待保存成功。
- 作品设定、人物、备忘录和 AI 写作偏好需要点击对应保存按钮；离开时会提示处理未保存修改。AI 供应商与预置模型选择即时保存。
- 浏览器存储可用时，未同步正文也会保留为本地草稿；重新打开后可选择恢复，或保留服务器版本，不会静默覆盖。
- 草稿与阅读位置属于当前浏览器和账号，不是跨设备同步或可靠备份。隐私模式、清理缓存或存储空间限制都可能影响恢复，重要作品请定期导出。
- AI 流式生成内容和未确认的生成预览不会作为普通编辑自动保存；请先确认或取消预览，再继续编辑。
- 关闭浏览器不同于站内跳转：尤其在网络异常时，应等待“已保存”再关闭页面。

### 前端接口 404 或无法登录

确认后端已经启动在 `VITE_BACKEND_HOST:VITE_BACKEND_PORT`，默认是 `127.0.0.1:8000`。开发环境下前端会请求 `/api/*`，再由 Vite 代理到后端。

桌面版不会显示登录页。若桌面窗口无法进入作品库，请先完全退出 InkMind，再查看 `~/Library/Application Support/inkmind-desktop/logs/backend.log`；不要同时手动启动安装包内的后端程序。

### AI 功能提示未配置模型

在 **AI 设置 → 模型与连接** 中检查正文生成与对话助手的模型选择，确认连接协议、地址与凭据匹配。桌面版须添加自己的连接；Web 版也可检查 `backend/.env` 中的 API Key 是否与 `DEFAULT_LLM_PROVIDER` 匹配。配置步骤见[应用内 AI 设置](#应用内-ai-设置)。

### CORS 报错

把当前前端地址加入后端 `CORS_ORIGINS`，例如：

```env
CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174
```

## 许可证

本项目基于 [GNU General Public License v3.0](LICENSE) 开源。
