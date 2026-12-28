---
name: 错误报告 / Bug report
about: 报告本地桌面应用中可复现的问题 / Report a reproducible problem in the local desktop application
title: "bug: "
labels: [bug]
assignees: []
---

## 问题 / Problem

<!-- 发生了什么，你原本期望什么？不要包含密钥或私人聊天内容。
What happened, and what did you expect? Do not include secrets or private chat content. -->

## 复现步骤 / Reproduction

1.
2.
3.

## 环境 / Environment

- Yuizaki 提交或版本 / Yuizaki commit or version：
- 启动入口（源码启动器或已安装应用） / Entry point (source launcher or installed app)：
- 操作系统和桌面会话 / OS and desktop session：
- Python 版本 / Python version：
- Node.js 版本 / Node.js version：
- 启动参数 / Launcher flags：
- 服务商/模型 / Provider/model：
- 相关的音频/GPU 详情 / Audio/GPU details when relevant：

## 证据 / Evidence

<!-- 仅在安全时添加脱敏日志、错误信息或截图。绝不要包含 API 密钥或控制令牌。
Add redacted logs, error messages, or screenshots only when safe. Never include API keys or control tokens. -->

## 已尝试的检查 / Checks tried

- [ ] 源码启动器预检（未启动服务） / Source launcher preflight: `start --check`
- [ ] 实际运行 `start`，记录失败阶段、退出码及脱敏后的 `logs` 摘录 / Run `start` and record the failing stage, exit code and redacted `logs` excerpt
- [ ] 健康探测 / Electron `/api/health` and Python `/api/ping`
- [ ] 相关测试或冒烟命令 / Relevant test or smoke command
