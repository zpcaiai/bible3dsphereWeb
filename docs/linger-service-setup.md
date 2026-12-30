# 灵儿数字人配置与验收

[打开灵儿](https://holiness.uk/linger) · [本地 3D 说明](linger-headaudio-lipsync.md) · [照片视频接口](linger-talking-video-backend.md) · [GPU 部署与回退](linger-ditto-modal-deployment.md)

## 先用现有功能

访问 `/linger` 无需登录。首次发送前确认对话许可。录音另需用户同意和浏览器麦克风权限。按住说话，松手转写，核对文字再发送。访客模式不保存账号偏好。专属声线、偏好记忆、LiveKit 和第三方头像能力有独立条件。

网页公开设置保留 `VITE_API_BASE=/api`。Vercel 已在 `vercel.json` 中设置。现有 HF Space 是 `StephenZao/biblesphere`，服务地址为 `https://stephenzao-biblesphere.hf.space`。保留原有服务端配置。不要将空模板整份覆盖到已运行的服务，也不要把几个环境的变量合并到前端。

| 位置 | 配置 | 何时需要 |
| --- | --- | --- |
| Web 构建 | `VITE_API_BASE=/api` | 现有聊天、语音和身份调用 |
| HF 后端 | 复用已启用的模型服务。使用 DeepSeek 路径时提供 `DEEPSEEK_API_KEY`，代码默认 `JDT_DEEPSEEK_MODEL=deepseek-flash` | 对话 |
| HF 后端 | `DEEPGRAM_API_KEY`、`ELEVENLABS_API_KEY` | 录音转写、供应商朗读 |
| HF 后端 | `TAVILY_API_KEY` | 用户选择联网检索时 |
| HF 后端 | `JDT_DATABASE_URL` | 已登录账号的偏好和服务记录。使用普通数据库角色，保留行级隔离 |
| 后端清理任务 | `JDT_MAINTENANCE_DATABASE_URL` | 仅用于 `xiaodi-expiry-cleanup`，与应用账号分开 |
| LiveKit Worker | 与后端绑定同一项目，按下方设置 | 实时语音 |
| Vercel 服务端与 Modal | 见[照片视频接口](linger-talking-video-backend.md) | 可选的逐句照片视频，默认关闭 |

## 男女声怎么选

在语音设置中选择“跟随系统”“女声”或“男声”。默认性别由 HF 后端的 `JDT_VOICE_GENDER` 控制。留空为跟随系统，也可明确设成 `female` 或 `male`。用户明确选择时按所选档位朗读。

| 档位 | 快捷朗读的预设 ID | 登录后逐条核对的专属声线 | 专属显示名 |
| --- | --- | --- | --- |
| 女声 | `QtY3JBOUKEB5xzrRfOKc` | `JDT_ELEVENLABS_FEMALE_VOICE_ID` | `JDT_VOICE_FEMALE_DISPLAY_NAME` |
| 男声 | `AaOhDHYJ1XLZk74lXhdE` | `JDT_ELEVENLABS_MALE_VOICE_ID` | `JDT_VOICE_MALE_DISPLAY_NAME` |

快捷朗读走 `/api/tts`。登录用户在“设置语音、记忆与工具”中展开“语音、记忆与工具”，选择“为新回答准备朗读”，逐条核对同意后才走私密朗读。专属 ID 留空时，同档使用默认声音。若供应商不可用，普通朗读可能使用其他备用引擎。声音能播放不代表某条指定声线已获授权或已被实际使用。

- 快捷路径采用 `ELEVENLABS_MODEL=eleven_multilingual_v2`，默认稳定度 0.45、相似度 0.8、风格 0.35、速度 0.94。对应 `ELEVENLABS_STABILITY`、`ELEVENLABS_SIMILARITY`、`ELEVENLABS_STYLE`、`ELEVENLABS_SPEED`。
- 私密路径用 `JDT_ELEVENLABS_MODEL=eleven_multilingual_v2`，档案参数为 0.6、0.8、0.2、0.96。原有无性别单声线配置 `JDT_ELEVENLABS_VOICE_ID`、`JDT_VOICE_DISPLAY_NAME` 可继续保留。设置默认性别后请重新核对所选档案。
- 仅采用来源和使用范围已核准的原创合成声线。不要上传真人录音克隆。记录两档的审核依据和试听结论后再填写专属 ID。改变 ID、模型或档案后，重新核对口型资产绑定。

## 三种头像路径

1. **本地 3D** 支持 WebGL 2 的浏览器打开 `/linger` 时，“3D 形象”默认选中“灵儿原貌”。`public/assets/digital-human/xiaodi/linger-preview.json` 绑定原图 `linger.webp` 和面部网格 `linger-preview.glb`。HeadAudio 根据实际播放的声音驱动口型。此路径无需新增环境变量、上传照片或启用付费 GPU。保留减少动态效果的设置。页面显示“照片建模预览 · 待审核”标记，资产仍为 `PREVIEW_ONLY`。关闭预览可使用静态头像，加载失败时仍可使用文字和语音。

   选择“通用模型”才请求 `public/assets/digital-human/expressive/manifest.json` 和过渡模型 `linger-interim-cc0.glb`。可随时切回“灵儿原貌”。选择只在当前对话组件内生效，刷新后恢复默认。切换形象不改变声线、录音许可或第三方视频授权。正式角色资产和逐音素同步仍需单独验收。

2. **LiveSpeak** 仅供已登录、同意并核对过的朗读。HF 服务端设置 `DIGITAL_HUMAN_METAPERSON_CLIENT_ID`、`DIGITAL_HUMAN_METAPERSON_CLIENT_SECRET`、`DIGITAL_HUMAN_LIVESPEAK_EMBED_URL=https://metaperson.avatarsdk.com/livespeak/index.html`、`DIGITAL_HUMAN_LIVESPEAK_ALLOWED_ORIGINS=https://metaperson.avatarsdk.com` 和 `DIGITAL_HUMAN_ASSET_MANIFEST_JSON`。采用同一段声音的 `raw_stream` 路径。不得用公开预览模型的审核记录代替新肖像和第三方播放授权。
3. **照片口型视频** 只在服务可用、账号登录且用户额外同意后，将灵儿头像和已生成的朗读音频发给指定服务。和 LiveSpeak 互斥。可选择“直接朗读”，也可删除已存头像特征和短片。[完整接口和删除范围](linger-talking-video-backend.md)。

LiveSpeak 清单采用 `digital-human-assets/v1`。在 `characters.jdt` 中绑定 `characterId=jdt`、版本、固定 HTTPS 模型与肖像地址、两份文件的 SHA-256、`voiceProvider`、`voiceId`、`voiceProfileSha256`，并验证 `visemeBlendshapes`。提供真实的 `rightsReviewId`、`theologyReviewId` 和 `accessibilityReviewId`，由授权人员完成审核。草稿不能用于开通。当前后端一次只接受匹配的一份声线档案，测试另一档时要单独核验。不得把一种声线的确认外推到另一种。

## 实时输入与偏好记忆

后端和 Worker 分别通过私有部署环境配置 `LIVEKIT_URL`、`LIVEKIT_API_KEY`、`LIVEKIT_API_SECRET`。Worker 名为 `spiritual-planet-digital-human`，默认 `DIGITAL_HUMAN_STT_MODEL=deepgram/nova-3:multi`。后端令牌有效期默认 `DIGITAL_HUMAN_LIVEKIT_TOKEN_TTL=300`。在隔离验收环境测试房间、派发、语音识别、打断、停止及麦克风释放，正式环境确认后再打开 `DIGITAL_HUMAN_LIVEKIT_AGENT_READY=true`。未就绪时使用录音转写。设备不支持所需回声消除时保留半双工。

偏好记忆默认关闭。登录后在“设置语音、记忆与工具”中展开同名面板，选择“我同意保存并使用偏好记忆”，填写非敏感偏好并点击“确认保存偏好”。核对保留期 7 天、退出后不可读、重登能恢复、另一账号不可见、撤回后删除且重登为空。不要保存聊天原文或敏感经历。清理任务的执行结果需要单独核验。

## 检查和回退

在后端仓库 `backend/` 目录中用该项目的 Python 环境执行 `python -m scripts.check_xiaodi_services --offline`。此命令只报告配置情况。去掉 `--offline` 会进行供应商只读查询，须在获授权的环境使用。照片视频有独立的[离线检查](linger-talking-video-backend.md)。

发布前用获授权的手机逐项实测录音、松手、上滑取消、确认发送、所选声线、外放回声、打断与停止。正式模型另测中文闭唇音、中英混读及同音频同步。保留人工内容审核，AI 回复为待核对草稿。

回退时先取消本次第三方视频授权，按需删除存储，再停用可选服务。恢复先前的声线变量、审核清单和 Worker 就绪状态，必要时使用上个已验证的 Web 构建。无需为本次 Web 改动运行数据库迁移。不要撤销已有隐私清理任务。
