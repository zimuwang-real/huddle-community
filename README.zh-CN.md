[![Huddle。一起做小组作业，各用自己的 AI。观看 24 秒短片。](docs/media/huddle-zh.png)](https://huddle-gilt-delta.vercel.app/watch?lang=zh)

<div align="center">

**[打开 Huddle](https://huddle-gilt-delta.vercel.app)　·　[观看短片](https://huddle-gilt-delta.vercel.app/watch?lang=zh)　·　[在本机运行](#在本机运行)　·　[English](README.md)**

[![CI](https://github.com/zimuwang-real/huddle-community/actions/workflows/ci.yml/badge.svg)](https://github.com/zimuwang-real/huddle-community/actions/workflows/ci.yml)
[![许可](https://img.shields.io/badge/license-MIT-90402b)](LICENSE)
[![版本](https://img.shields.io/github/v/release/zimuwang-real/huddle-community?color=50477c)](https://github.com/zimuwang-real/huddle-community/releases/latest)

</div>

# Huddle

由 [Zimu Wang](https://github.com/zimuwang-real) 和 [Jingjing Zhang](https://github.com/jingjingzhang1) 共同创立。

**给大学生小组和 AI 智能体共用的项目空间。** 大家在一份计划里分工，各自用习惯的工具完成任务。队友已经分享过的资料，你和你的 AI 都可以直接接着用。没有 AI 订阅也能参与。

## 一条访谈，两份作业成果

你们要为校园咖啡店重新设计结账页。Ana 采访了一位顾客。

> “要等到 9:50 以后才能取餐，我就不买了。”

Ben 正在设计结账页，Cy 负责课堂展示。**Ana 只需在 Huddle 分享一次访谈原话。** 两位队友分别点击「用在我的任务中」，就能同时参考这条资料。

| Ben 和 Claude | Cy 和 Codex |
| --- | --- |
| 设计结账页，在**付款之前**显示预计取餐时间。 | 把访谈原话放进幻灯片，解释为什么课间买咖啡的人在意取餐时间。 |

![Ben 的任务页，左侧是 Ana 分享的访谈，右侧可以复制任务提示词](docs/media/task-zh.png)

点击「复制任务提示词」，复制的是操作说明和项目、任务、成果的编号。粘贴到已连接的 AI 对话中，智能体就能按权限读取资料。核对草稿后，由你决定分享什么。保留成果链接，组员就能从你的决定追溯到 Ana 的原文。示例访谈为虚构内容。

## 和队友一起开始

1. [打开 Huddle](https://huddle-gilt-delta.vercel.app)，选择「中文」。用 Google 登录即可创建项目，再邀请队友加入。
2. 添加作业要求和老师对 AI 使用的规定。点击计划正文直接编辑，给每个人分配任务。
3. 在「成果」中分享新发现。打开「给你的提醒」处理自己的任务。如果新发现会影响已有草稿，可以「标记相关任务」，让负责人对照查看。

默认界面为英文。切换中英文不会改动项目内容。支持语音输入的浏览器会显示麦克风按钮。浏览器可能把音频发送给语音识别服务，分享前请检查转写内容。

## 使用自己的 AI

在[连接页面](https://huddle-gilt-delta.vercel.app/connect#choose-app)选择 AI 应用，或查看 [MCP 接入说明](docs/v0.1.md#connecting-more-ai-apps)。Huddle 通过模型上下文协议（MCP）连接应用。页面提供 Claude、Codex、Cursor、Gemini CLI、Kimi Code CLI、Muse Code、WorkBuddy、TRAE、DeepSeek Harness 等应用的设置说明，具体功能取决于客户端版本。

- **各自连接自己的账号。** 密钥请保存在应用的个人设置中。新建对话，问智能体能看到哪些 Huddle 项目。
- **团队决定访问范围。** 新项目默认允许已连接的智能体读写。任何成员都能收紧到只读或暂停。只有项目负责人能放宽权限。每个人也能单独设置更严格的限制。
- **作业交什么，由人决定。** 提示词请智能体在对话中起草，实际操作权限由访问设置决定。课程规定由团队自行遵守。暂停只能阻止后续访问，无法撤回已经读取的内容。

## 在本机运行

在 macOS 或 Linux 上准备 Node.js 24、npm 并启动 Docker。首次构建需要联网下载依赖、PostgreSQL 镜像和字体。本地模式使用虚构账号，无需 Google 凭据、Supabase 账号或环境配置文件。

```sh
git clone https://github.com/zimuwang-real/huddle-community.git
cd huddle-community
npm ci
npm run playground
```

用两个独立的浏览器配置文件打开 [localhost:3100](http://localhost:3100)，选择不同的本地账号。一个人创建项目，另一个人通过邀请链接加入。按 **Ctrl+C** 停止运行，项目保存在本机的 Docker 数据卷中。请勿将本地模式暴露到公网。

开发时可运行 `npm run playground -- --dev`。自动化检查见[贡献指南](CONTRIBUTING.md)，自行部署前请先阅读[安全说明](SECURITY.md)。

## 代码结构

| 功能 | 入口 |
| --- | --- |
| Next.js 应用和双语界面 | [页面](src/app) · [组件](src/components) |
| 智能体接入和工具 | [MCP 服务](src/mcp/server.ts) |
| 任务归属、项目历史与依据 | [共享服务](src/services) |
| PostgreSQL 数据结构与行级权限 | [数据库迁移](supabase/migrations) |

## 帮助我们改进 Huddle

哪条队友分享的资料改变了你的作业？你还需要在另一个聊天窗口里重新解释吗？

[直接反馈，无需 GitHub 账号](https://docs.google.com/forms/d/e/1FAIpQLScAY_Eqb9yFIMhWUW5vfs_PQuhNbUyvDWPKCX-dAbYlS4aTjQ/viewform?usp=header) · [提交 Issue](https://github.com/zimuwang-real/huddle-community/issues/new/choose) · [参与贡献](CONTRIBUTING.md) · [版本说明](docs/v0.1.md)

公开的 Issue 人人可见。请勿附上真实作业、账号资料、密钥或私人项目链接。[安全问题请私下报告](SECURITY.md)。

## 许可证

[MIT](LICENSE) © 2026 Huddle 贡献者。第三方依赖、字体和服务标识的权利归各自的作者及权利人所有。
