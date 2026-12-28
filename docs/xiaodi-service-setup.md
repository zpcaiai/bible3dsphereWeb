# 小迪：原创音色、精确口型与 LiveKit 开通配置

> 历史记录。当前名称为灵儿，入口为 `/linger`。请使用[灵儿配置与验收指南](linger-service-setup.md)。下面的旧账号状态、部署记录、审批范围与早期配置不能作为当前开通或发布依据。

核对日期：2026-12-03。用户已选择**原创合成音色，不使用真人录音克隆**。本文区分已实现、已配置和真实运行验收；填好配置不代表完成验收。

## 本轮实际复用结果

- **HF 无需新账号或 Token**：已使用现有 StephenZao 写入凭据，官方 Space 为 `StephenZao/biblesphere`。本机 `HF_ENDPOINT` 指向镜像，管理客户端已显式使用 `https://huggingface.co`，全局设置保持原值。代码已提交至 [HF PR #1](https://huggingface.co/spaces/StephenZao/biblesphere/discussions/1)，尚未合并，线上仍是原版本。
- **小迪数据库配置已自动写入**：复用指定 Neon `empty-frog-24172101 / br-spring-wildflower-ao7nxwgb / neondb / public`，0250 未重复执行。新普通登录 `xiaodi_app_01a235e3` 无 superuser、BYPASSRLS、建库或建角色权限；仅显式授予四张 JDT 表 CRUD、迁移台账 SELECT 和 schema USAGE。既有三项 PostGIS 公共元数据只读权限保留，未给其他业务表授权。真实连接只读预检 `ready=true`、`binding.state=MATCH`，但运行地点不是 HF，不能据此宣布线上绑定通过。
- **HF 新 Secret `JDT_DATABASE_URL` 已配置**，全站 `DATABASE_URL` 未覆盖。PR 中小迪专用适配器复用既有 `ConcurrentConnectionPool`，检查登录角色及有效角色；专用连接失败不会退回全站账号。状态为 `CONFIGURED_PENDING_DEPLOY`，合并并启动后仍须检查实际 HF 进程诊断、登录和数据隔离。
- **LiveKit 已复用并完成真实房间验收**：HF 已有 `LIVEKIT_URL`、`LIVEKIT_API_KEY`、`LIVEKIT_API_SECRET`；现有 Nexus 项目 `p_3vm4lee20k9`、Cloud agent `CA_oCnhk7UW3jdZ` 的 Inference/worker 已实际返回中文 final transcript，任务房间已清理。真实生成的语音往返测试在音频后0.52秒收到匹配的最终转写。HF与该项目的一致性、网页和真人麦克风仍待发布后验收，不设置虚假的 READY。
- **模型与普通语音配置可复用**：HF 已有 DeepSeek、ElevenLabs 和录音转写相关配置。账号检查时为 Free、已用音色槽 0/3，没有小迪原创专属 Voice ID。已有预设音色的真实中文合成、普通SQL播放凭证和音频解码已通过；已单独配置小迪的 `JDT_ELEVENLABS_VOICE_ID=XrExE9yKIg1WjnnlVkGX`、`JDT_ELEVENLABS_MODEL=eleven_multilingual_v2`、`JDT_VOICE_DISPLAY_NAME=小迪临时预设音色`，待受控发布后验收。该临时预设不代表原创、克隆或独占声音；之后由保存的原创 Voice ID 替换。HF原有professional音色首次真实合成失败，全站音色配置未覆盖。历史 Voice Design 的403仍待解决，未自动购买。
- **联网检索配置已自动复用**：本机已有 Tavily Key，实际公开关键词检索返回5条来源；已将 `TAVILY_API_KEY` 写入HF Secrets，未覆盖其他配置。无需重新开通或提供该Key；HF新版检索路径仍待受控发布后验收。
- **正式 3D 口型仍未完成**：David 肖像已复用；现有 GLB 仅 jawOpen 预览。尚缺正式 viseme 模型、MetaPerson 集成配置和真实审核资产清单。

### 只需你处理的外部事项

1. **原创声音权限与选择**：进入现有 [ElevenLabs Voice Design](https://elevenlabs.io/docs/eleven-creative/voices/voice-design)，核对账号/API Key 的设计权限和用途许可；若提示升级，由你决定是否购买。权限可用后可继续自动生成候选；试听选定并保存后取得最终 Voice ID，配置 `JDT_ELEVENLABS_VOICE_ID`、`JDT_ELEVENLABS_MODEL`、`JDT_VOICE_DISPLAY_NAME`，并保留许可记录。无需真人录音。[设计与保存 API](https://elevenlabs.io/docs/api-reference/text-to-voice/create)
2. **正式模型与 LiveSpeak 权限**：在 Avatar SDK/MetaPerson 开通支持集成的试用或权限，提供配置所在环境的 `DIGITAL_HUMAN_METAPERSON_CLIENT_ID`、`DIGITAL_HUMAN_METAPERSON_CLIENT_SECRET`、播放地址及允许 Origin；交付具有真实 viseme 几何、可商用授权的 GLB 固定版本 URL 与 SHA256，并由授权人员审核。第二节有导出和资产清单步骤；现有 David 图片不具备口型几何。
3. **可信发布门禁接入**：用户已批准HF PR#1在门禁通过后合并，无需再次征求同一批准。当前API仓库缺少可信Agent Governance基线，原校验器实际报manifest missing。应由治理维护者独立审核并安装项目适用基线、校验器摘要、runner和审批流程；Quality通过不能替代该检查。不得由功能候选自行创建信任根批准自身。
4. **最终声音、资产及真人验收**：完成上述门禁后可按已有批准发布，自动核对HF进程、普通数据库角色和LiveKit项目绑定。真实麦克风、听感、打断、正式模型口型以及资产/内容审核仍由授权人员确认。当前无需新HF、Neon、LiveKit或Tavily账号与密钥。

## 按交付项逐项准备

### 已复用的大卫人物资产

按用户本次指示，小迪默认人物展示已复用现有大卫艺术肖像：`public/assets/digital-human/portraits-v1/david.webp`，384×384、22858字节，SHA256 `a13f8451d2a1e16d714a9c80f2ad966493acdd53480d9394d07a5d94f40da0d1`。直接使用既有肖像目录及加载失败/重试组件，不复制或改写原文件和元数据。界面标明“复用大卫艺术肖像 · 对话角色仍为小迪”；请求的agent仍是jdt，音色与单次朗读审核继续独立。

现有大卫元数据为 `PREVIEW_ONLY`，属于非历史真实肖像、待人工审核的艺术重建，不是带viseme的GLB。无需再提供一张小迪预览肖像；若正式资产审核方允许沿用该图，可在真实批准后将其不可变HTTPS URL、摘要与审核记录纳入jdt正式清单。用户允许复用不等于已获得全部生产资产/神学/无障碍审核。现有本地GLB仍只有小迪jawOpen预览，未发现已配置的正式大卫GLB，因此不能凭这次肖像复用开启精确3D口型或供应商播放。

以下是完整外部交接清单。已有账号和部署环境优先复用；无需为每一行购买新服务。密钥仅存服务器密钥管理，不放浏览器、Git、构建产物或聊天。

| 优先级／交付项 | 需要开通或复用的账号／负责人 | 必须准备的配置或文件 | 实际操作与验收 |
| --- | --- | --- | --- |
| 1．数据库与后端绑定 | 已复用指定 Neon/PostgreSQL、现有 HF 后端 | HF Secret `JDT_DATABASE_URL` 已写入；全局 `DATABASE_URL` 保持原值 | 专用普通账号及只读目标预检已通过；待 PR 合并后核对实际 HF 进程及真实登录。无需重新提供数据库密码，不能将外部连接的 MATCH 当作 HF 运行验收。 |
| 2．过期物理清理 | 复用 GitHub Actions 仓库内置工作流 `.github/workflows/xiaodi-expiry-cleanup.yml`；运维／数据库负责人 | 独立服务器／GitHub Actions Secret `JDT_MAINTENANCE_DATABASE_URL` | 单独维护角色明确授予BYPASSRLS及目标表DELETE权限；内置每小时工作流（`0 * * * *` 及手动 `workflow_dispatch`）调用脱敏 `purge_xiaodi_expired.py`，核对退出码、计数和失败告警，验证跨租户过期数据清理且未过期数据保留。未配置该 Secret 时定时运行仅输出告警、手动触发失败关闭；不得把该DSN注入Web应用的DATABASE_URL。 |
| 3．原创合成音色 | 复用ElevenLabs工作区，确认Voice Design API与用途许可；音色权利负责人 | `ELEVENLABS_API_KEY`密钥位置；保存后的 `JDT_ELEVENLABS_VOICE_ID`、`JDT_ELEVENLABS_MODEL`、`JDT_VOICE_DISPLAY_NAME`、许可记录路径 | 按第一节生成候选→试听→保存原创声音→复制最终Voice ID→配置→真实合成和设备试听。历史403须先查权限；不假设某套餐必然解决，不自动购买。 |
| 4．同音频精确口型服务 | Avatar SDK账号的LiveSpeak Pro试用／集成权限；MetaPerson项目持有人 | `DIGITAL_HUMAN_METAPERSON_CLIENT_ID`、`DIGITAL_HUMAN_METAPERSON_CLIENT_SECRET`；`DIGITAL_HUMAN_LIVESPEAK_EMBED_URL`、`DIGITAL_HUMAN_LIVESPEAK_ALLOWED_ORIGINS` | 按第二节B创建应用凭证，先用试用验证同一段原创中文音频、闭唇音和混读；服务端换临时token，永久Secret不得发前端。此路线无需Azure账号。 |
| 5．正式人物与资产存储 | 可复用现有HTTPS/CDN；资产制作、权利与内容审核负责人 | 带14个所需viseme实际几何的正式GLB与肖像，固定版本HTTPS URL、SHA256；真实审核编号；`DIGITAL_HUMAN_ASSET_MANIFEST_JSON` | 启用visemes_15导出→检查资源内嵌和大小→设置网页Origin的CORS→核对模型摘要与映射→真实人工批准后填清单。现有jawOpen预览不能冒充正式口型模型。完整清单结构见第二节B。 |
| 6．LiveKit实时输入 | 先复用已有项目与三项 HF Secrets | 无需重复提供 URL／Key／Secret；模型默认 `DIGITAL_HUMAN_STT_MODEL=deepgram/nova-3:multi` | 核对已有项目可用的 Inference→部署 worker→实测房间 final transcript。Cloud Inference 无须另开独立 Deepgram Key；只有实际权限或额度报错才提出对应开通项。 |
| 7．LiveKit worker运行 | 已复用现有Agents Cloud项目；部署负责人 | agent `CA_oCnhk7UW3jdZ`，注册名 `spiritual-planet-digital-human`；原版本Br9wR4ekD4SN | 真实房间dispatch和最终转写已通过；新候选部署未获成功回执。HF项目绑定和真实网页/麦克风验收后再设 `DIGITAL_HUMAN_LIVEKIT_AGENT_READY=true`。只填READY不等于验收。当前输入为半双工。 |
| 8．现有基础服务 | 复用现有模型、Deepgram和Tavily；各服务器配置负责人 | 已有真实模型配置（`AGENT_MODE=real`与实际provider/model/key或现有DeepSeek服务端回退）；上传转写 `DEEPGRAM_API_KEY`；检索 `TAVILY_API_KEY` | 不要求重新购买；在目标部署环境确认真实配置可用。工具仅开放现有计算器/时间与公开关键词检索，不扩大任意执行权限。普通模型、录音上传和预设音色曾取得真实本地证据，不能替代新部署的验收。 |
| 9．网页与API运行条件 | 复用现有Web/API托管及域名；发布负责人 | Web的 `VITE_API_BASE`、后端 `ALLOWED_FRONTENDS`／`ALLOWED_ORIGINS`、实际HTTPS Origin、既有身份与租户配置 | 保持既有登录和权限架构；网页HTTPS麦克风授权，精确API/CORS与资产CORS，手机音频交互、取消/退出和权限撤回实测。未经受控发布不能把本地候选当线上版本。 |

**不需要现在开通：Azure Speech。** 第二节A是可选替代路线，尚未接入SDK；当前选择的ElevenLabs原创声音＋LiveSpeak同音频路线不依赖Azure。

### 无外部账号也能先执行的检查

在现有API源码与Python依赖环境执行（不新装依赖、不连接供应商）：

```sh
cd /Users/stephen/Documents/Projects/DoctorPro/bible3dsphere
PYTHONPATH=backend .venv/bin/python -m scripts.check_xiaodi_services --offline --output /tmp/xiaodi-offline-status.json
```

`--offline`仅读取进程已注入的配置；不会自动加载你指定的另一个密钥文件，不创建HTTP客户端，也不查询数据库。`account.state`与`voice.accessCheck.state`为 `NOT_CHECKED_OFFLINE`；`missing`可显示尚缺哪些字段，`configured=true`只表示相应本地配置判断通过。退出0表示报告成功生成，不表示账号权限、数据库绑定、音色授权、worker或真实口型验收通过。去掉 `--offline` 会进行第五节说明的ElevenLabs只读网络查询。

### 可直接填写的安全交接单

只发下面的非密钥信息。Secret/Key/DSN正文保存在服务器，告诉开发人员条目名称即可。

```text
Web/API部署环境及负责人：
密钥管理位置或本地配置文件绝对路径（不贴内容）：
数据库预期host / port / database / schema / 普通role：
小迪JDT_DATABASE_URL条目已配置；如另有环境，填该环境条目名称：
维护DSN密钥条目名称 / 调度任务名 / 每小时执行环境：
ElevenLabs工作区 / 已保存Voice ID / 显示名称 / 模型 / 许可记录路径：
ElevenLabs API Key密钥条目名称：
MetaPerson应用名 / Client ID / Secret密钥条目名称 / 播放URL和Origin：
正式GLB与肖像URL、SHA256 / 资产清单路径 / 审核编号及审核人：
LiveKit项目名 / 区域 / Project URL / Key和Secret密钥条目名称：
LiveKit agent ID / livekit.toml路径 / worker部署位置及运行记录：
基础模型 / Deepgram / Tavily沿用的部署密钥条目名称：
```

收到资料后的顺序为：数据库真实绑定→独立过期清理→原创音色→正式模型与同音频口型→LiveKit worker与实际房间→手机与发布验收。依赖未齐的路径保留NOT_RUN，其余路径独立验证。小迪设置面板现已独立读取记忆与语音状态：某一路失败可单独重读；记忆写入结果不确定时暂停使用，重新读取确认后恢复。

## 先开哪些账号

| 目标 | 账号／权限 | 当前情况 | 你要提供什么 |
| --- | --- | --- | --- |
| 小迪原创合成音色 | 复用现有 ElevenLabs；开通 Voice Design API 和目标用途所需许可 | 现有账号 Free，0/3 音色槽；真实设计请求返回 403 `feature_unavailable`；普通 TTS 与时间戳 TTS 实测可用 | 原创音色 Voice ID、显示名称、模型、使用许可记录；API Key 放服务器密钥配置 |
| 实时语音输入 | 复用已有 LiveKit 项目及 HF Secrets | 三项项目凭据已存在；worker 与真实房间未验收 | 暂不需要新密钥；部署后如现有项目报权限或额度限制，再处理对应控制台设置 |
| Azure 事件驱动口型（可选路线） | Azure 订阅及 Speech 资源 | 当前没有 Azure 口型适配器或凭证。需要后续接入 SDK viseme 事件，不能仅填 Key 即启用 | Speech Key、Region、选定中文 Voice Name、适配表情的正式 GLB 与审核记录 |
| MetaPerson／LiveSpeak 同音频口型 | Avatar SDK 账号的 Pro 试用／Pro 集成权限 | 小迪 `raw_stream` 代码已接入；真实账号、正式模型及中文效果尚未验收 | Client ID、Client Secret、播放 URL／允许 Origin、下述审核资产清单 |

**建议先完成 ElevenLabs 原创音色和 LiveKit。** 小迪本轮已接入“原 ElevenLabs 音频 → 本机原生 Web Audio 转为单声道16k Float32 PCM → LiveSpeak `raw_stream` 口型播放”，不会改用另一段 Azure 声音。这条路线不需要额外开 Azure Speech。购买前仍应确认 LiveSpeak 权限与中文音频口型效果，先使用试用验收；本轮没有开通、升级或购买服务。当前原创 GLB 仅是 jawOpen 预览，不能用于正式口型，需提供带真实 viseme 几何的审核模型。

## 一、原创合成音色：复用 ElevenLabs

### 灵儿的男声、女声配置

进入灵儿对话页，打开「设置语音、记忆与工具 → 语音回答 → 回答声线」，选择「跟随系统」「男声」或「女声」。选择仅用于当前对话。快捷朗读使用该档的默认声线。逐条核对后的朗读优先使用该档已配置的专属音色，没配置时使用对应的默认声线。默认声线使用 ElevenLabs 的 Infinity 音色 Caleb 和 Maisie。 [官方音色清单](https://elevenlabs.io/docs/help-center/product/voices/my-voices/what-are-default-voices)

在后端部署环境配置以下字段。继续复用现有 `ELEVENLABS_API_KEY` 和 `JDT_ELEVENLABS_MODEL`。音色完成设计或授权采集后，保存到已有 ElevenLabs 工作区，再填写保存后的 Voice ID。显示名称可留空。

```dotenv
JDT_VOICE_GENDER=female
JDT_ELEVENLABS_MALE_VOICE_ID=
JDT_ELEVENLABS_FEMALE_VOICE_ID=
JDT_VOICE_MALE_DISPLAY_NAME=
JDT_VOICE_FEMALE_DISPLAY_NAME=
```

`JDT_VOICE_GENDER` 可填 `male`、`female`、`男`、`女`。留空时，「跟随系统」沿用原单音色配置。切换声线后，请为新回答准备朗读。现有口型审核清单需要与实际播放的音色 ID 和指纹一致。

默认音色服务故障时，已核对的朗读会使用同档备用语音，并由本地头像随声音活动。逐字时间轴与正式同音频口型使用原已审核音色。

### 创建原创音色

1. 登录现有 [ElevenLabs](https://elevenlabs.io/) 工作区，不需要另注册克隆平台。
2. 在订阅／权限页确认 **Voice Design API** 可用及目标用途许可。本次 Free 账号 API 设计请求被拒绝，不能仅凭“3个槽位”认定可设计。若网页能设计而API返回403，先核对Key所属工作区、声音设计权限及所选模型的可用性，必要时向官方支持确认；一次403本身不证明升级必然解决。若需升级，先在 [官方套餐页](https://elevenlabs.io/pricing) 确认支持所需 API 和许可的套餐；不要把某个套餐名称当永久权限保证。没有替你升级或购买。
3. 进入 **Voices → 新增声音／Voice Design**。选择文本描述生成，不选 Instant／Professional Voice Clone，不上传真人样本。官方流程是先生成候选、试听，再保存选择。[Voice Design 官方指南](https://elevenlabs.io/docs/eleven-api/guides/how-to/voices/voice-design/)
4. 可用的初始描述：`原创普通话 AI 助手声音，年轻成年、中性音色、温暖自然、清晰标准普通话、中等音高、语速适中，不模仿任何真人或名人。` 用约100—180字的普通学习／生活文本试听，避免敏感内容。
5. 听候选在中文、数字、英文术语、长短句中的表现，选定后保存为“小迪原创”。**保存音色不等于声音在法律或商业上独占**；独占权需要另行明确的权利安排。本应用不会自动宣称独占或自动批准授权。
6. 在保存后的 My Voices／声音详情复制 **Voice ID**。若通过 API 设计，`generated_voice_id` 只是候选 ID；还需调用创建声音接口保存，最终接入用保存后的 Voice ID。当前没有候选成功生成或被保存。[设计 API](https://elevenlabs.io/docs/api-reference/text-to-voice/design)、[创建声音 API](https://elevenlabs.io/docs/api-reference/text-to-voice/create)
7. 在服务器部署环境配置以下字段。继续复用现有服务端 API Key；运行密钥只需相应 TTS 和声音读取能力，开发人员如需 API 创建音色，另按供应商界面开对应权限。不要把永久 Key 放入 `VITE_*`、网页或聊天。

```dotenv
ELEVENLABS_API_KEY=<服务器密钥配置中的Key>
JDT_ELEVENLABS_VOICE_ID=<保存后的小迪VoiceID>
JDT_ELEVENLABS_MODEL=eleven_multilingual_v2
JDT_VOICE_DISPLAY_NAME=小迪原创合成
```

8. 按现有发布流程应用配置后，执行下文只读检查：`voice.accessible=true` 只说明当前 Key 可访问该音色；授权记录、音色选择与发布批准仍需负责人核对。
9. 在小迪设置中启用“为新回答准备朗读”，先用普通非敏感问题生成新回答，逐条核对后试听。旧凭证绑定原音色，换配置后不能复用；重新生成新回答即可取得新凭证。信仰与敏感内容仍需独立人工审核。

本轮已复用 `/with-timestamps`：音频和字符时间戳来自同一次 ElevenLabs 生成，播放器按 AudioContext 时间对齐，验证音频 SHA256，并在停止／打断时清空嘴型和时间轴。供应商中文归一化可能返回拼音字符；它是**字符对齐，不是音素 viseme**。[时间戳 API](https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps)

## 二、精确口型：先确定与同一段声音兼容的路线

### 路线 A：Azure Speech 的音频＋viseme／blendshape 事件

1. 登录 Azure，创建订阅后创建 Speech 资源；在资源的 Keys and Endpoint 页取得 **Key 和 Region**，选择支持所需中文表情输出的神经音色 Voice Name。按 [Speech SDK 快速开始](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/get-started-text-to-speech) 核对区域与语音支持。
2. 服务器后续通过官方 Speech SDK 的 `VisemeReceived` 收集**该次合成音频自身**的事件／偏移。中文表情输出使用支持的 `FacialExpression`；不能假定英文 SVG 模式也支持中文。官方描述的3D输出包含60FPS、每帧55个面部位置。[viseme 官方说明](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/how-to-speech-synthesis-viseme)、[SSML viseme 语言限制](https://learn.microsoft.com/en-us/azure/cognitive-services/speech-service/speech-synthesis-markup-voice)
3. 提供正式 GLB，带实际几何变形与明确的 morph/blendshape 命名／映射（例如 jawOpen、mouthClose、mouthFunnel、mouthPucker 等），以及授权／内容审核。不能把目前单一 jawOpen 预览模型说成已适配完整表情。
4. 把 Speech Key、Region、Voice Name、GLB URL／SHA256、morph 名称表及审核记录放到指定部署环境／本地文件。`SPEECH_KEY`、`SPEECH_REGION` 目前**只被检查工具识别**；Azure 合成与事件播放链路尚未接入。
5. 接入后必须检查事件单调性、音频时长、停播清空、嘴唇闭合辅音、中文与英文混读，再做手机／外放实测。

**声音兼容边界：** Azure viseme 必须对应同一次 Azure 合成的音频；它不能直接驱动另一段 ElevenLabs 原创音频。若坚持保留 ElevenLabs 原创音色，需要能对**同一段 ElevenLabs 音频**生成嘴型的音频驱动服务，另行验收，不能把两家时间轴直接拼接。

### 路线 B：已接入的小迪同音频 MetaPerson／LiveSpeak 播放

1. 在 [Avatar SDK](https://accounts.avatarsdk.com/) 注册，开通符合 LiveSpeak 集成要求的 **Pro 试用／Pro 权限**；开发者凭证页创建应用，取得 App Client ID／Secret。[账号与权限官方步骤](https://docs.metaperson.avatarsdk.com/livespeak/account/)
2. 确认播放地址和生产允许 Origin，准备经审核、HTTPS可访问的 GLB。小迪复用下列服务端配置；永久 Secret 不会发到浏览器，浏览器只取得临时 access token。

```dotenv
DIGITAL_HUMAN_METAPERSON_CLIENT_ID=<ClientID>
DIGITAL_HUMAN_METAPERSON_CLIENT_SECRET=<服务器Secret>
DIGITAL_HUMAN_LIVESPEAK_EMBED_URL=https://metaperson.avatarsdk.com/livespeak/index.html
DIGITAL_HUMAN_LIVESPEAK_ALLOWED_ORIGINS=https://metaperson.avatarsdk.com
DIGITAL_HUMAN_ASSET_MANIFEST_JSON=<包含jdt条目的现有资产审核JSON>
```

3. **导出正式模型。** 在 MetaPerson Creator 导出时启用 Visemes blendshapes（`visemes_15`）。小迪会检查 GLB v2、SHA256、场景中可达的网格与实际非零 Float32 POSITION morph 数据，要求包含 `PP, FF, TH, DD, kk, CH, SS, nn, RR, aa, E, ih, oh, ou`；支持对应名称及 `viseme_`／`viseme.`／`viseme:` 前缀。仅把 morph 改名、填审核标志或使用单一 jawOpen 预览均不能通过。模型需嵌入资源、非稀疏的口型目标，最大32MiB，直接 HTTPS 地址（无跳转），并允许你的网页 Origin 通过 CORS 读取。使用固定版本、不可变的资产地址；供应商会再次读取该URL。[官方口型集说明](https://docs.metaperson.avatarsdk.com/lipsync/)
4. **填入真实审核记录。** 复用现有 `digital-human-assets/v1` 清单，加入 `characters.jdt`。以下是结构示例，`APPROVED` 必须由负责人完成真实审核后设置，示例编号不能作为审批证明：

```json
{
  "schemaVersion": "digital-human-assets/v1",
  "characters": {
    "jdt": {
      "characterId": "jdt",
      "version": "xiaodi-v1",
      "reviewState": "APPROVED",
      "modelUrl": "https://<资产域名>/xiaodi/v1/model.glb",
      "modelSha256": "<正式GLB的64位SHA256>",
      "portraitUrl": "https://<资产域名>/xiaodi/v1/portrait.webp",
      "portraitSha256": "<正式肖像的64位SHA256>",
      "voiceProvider": "elevenlabs",
      "voiceId": "<保存后的小迪VoiceID>",
      "voiceProfileSha256": "<下方检查工具输出的voice.voiceProfileSha256>",
      "theologyReviewId": "<真实内容审核编号>",
      "rightsReviewId": "<真实资产及音色权利审核编号>",
      "accessibilityReviewId": "<真实无障碍审核编号>",
      "visemeBlendshapes": true
    }
  }
}
```

音色ID、模型或显示名称变化会改变音色指纹；应重新核对审核清单，旧指纹不能启用播放。配置文件中的批准记录不代替独立认证，也不批准后续全部AI回答。每条回答仍需原有内容边界及单次朗读凭证。

5. 执行下方只读检查，确认 `precision.sameAudioAvatarIntegrated=true`、`precision.avatar.configured=true`。这只表示代码和配置就绪，`runtimeVerified=false` 仍需真实账号验收。
6. 登录小迪 → 打开语音设置 → 勾选准备朗读 → **单独同意将已核对的语音交给第三方数字人口型服务** → 生成普通测试回答 → 逐条核对 → 朗读。只有此时才申请临时 token、校验正式模型并连接 iframe；缺配置或审核时该开关不可用，普通语音继续可用。
7. 本应用用原音频转换的PCM驱动 `raw_stream`，不使用 `tts_elevenlabs` 的内置声音列表，也不发送 `prompt` 或另一次 `speak`。官方内置 ElevenLabs TTS 的列表仅列英文男女声；这不能替代对本路线中文实际效果的验收。[官方集成模式与 PCM 协议](https://docs.metaperson.avatarsdk.com/livespeak/integration/)
8. 验收中文、数字、混读、闭唇音、手机触屏与外放。当前单次口型音频上限180秒；`raw_stream` 收完 `pcm` 并发送 `audio_end` 后才播放。浏览器阻止自动播放时应轻点人物；取消／清空／打断通过卸载播放 iframe 停止音频，不发送未公开的停止命令。它不是已验证的全双工流式方案。

**本轮证据边界：** 原生浏览器已测试真实解码、重采样、PCM摘要一致、状态与取消；MetaPerson未配置时，相关测试明确采用外部协议替身，不能证明真实服务的口型精度、中文效果、人物兼容性或授权。提供真实账号和正式资产后仍须实际验收。

## 三、LiveKit：项目账号、服务端配置和真实 worker

### 你在控制台完成

1. 本次已发现现有项目凭据，先在 [LiveKit Cloud](https://cloud.livekit.io/) 核对该项目的名称、区域、可用额度、Agents 与 Inference 能力。仅在已有项目不可复用且明确决定另建时，才创建新项目。
2. 在该项目的开发设置／API Keys 取得 **Project URL、API Key、API Secret**。Web API 与实际 worker 必须属于同一项目；只配置网页不能代替 worker。
3. 把凭证放服务器密钥配置，保留 `DIGITAL_HUMAN_LIVEKIT_AGENT_READY=false`，先部署和验收 worker，再打开入口。

```dotenv
LIVEKIT_URL=wss://<项目域名>.livekit.cloud
LIVEKIT_API_KEY=<服务器APIKey>
LIVEKIT_API_SECRET=<服务器APISecret>
DIGITAL_HUMAN_STT_MODEL=deepgram/nova-3:multi
DIGITAL_HUMAN_LIVEKIT_AGENT_READY=false
```

这里复用既有 **LiveKit Inference** 转写 worker；该路线不要求另开 Deepgram 独立 Key。原有录音上传路线继续使用服务器 `DEEPGRAM_API_KEY`。自托管 LiveKit 并不自动拥有 Cloud Inference 权限，需另核对转写供应商接入。[Deepgram／LiveKit 官方说明](https://docs.livekit.io/agents/models/stt/deepgram/)

### 部署人员执行：独立 worker，不误用主 API Dockerfile

API仓库根目录有主应用 Dockerfile；请先运行本轮提供的**只在本地生成构建目录**工具：

```sh
cd /Users/stephen/Documents/Projects/DoctorPro/bible3dsphere
PYTHONPATH=backend .venv/bin/python -m scripts.prepare_xiaodi_worker --output /tmp/xiaodi-livekit-build
```

输出目录必须不存在，工具拒绝覆盖。仅复制现有 worker Dockerfile、worker Python、包初始化与固定依赖文件，写出 SHA256 清单，排除 `.env`／私钥。它不构建镜像、不注册 Cloud agent、不部署、不产生项目凭证。可在已安装依赖的本地环境先检查：

```sh
PYTHONPATH=/tmp/xiaodi-livekit-build .venv/bin/python -P /tmp/xiaodi-livekit-build/backend/digital_human/agent_worker.py --help
```

如需后续部署新版本，按 [官方 CLI 认证](https://docs.livekit.io/reference/developer-tools/livekit-cli/auth/) 登录并确认项目与区域，再参考以下命令。本次已复用现有在线worker完成真实房间测试；一次新部署提交被桌面重启中断，没有成功回执，也未观察到新版本，未盲目重复部署：

```sh
lk cloud auth
lk agent create --region <所选区域代码> /tmp/xiaodi-livekit-build
```

CLI会在构建目录生成 `livekit.toml`，记录 agent ID；以后更新使用 `lk agent deploy /tmp/xiaodi-livekit-build`。若已有 agent，使用对应配置，避免重复创建。也可用既有 `Dockerfile.livekit-agent` 在自有服务器部署；使用独立 worker 依赖 `backend/digital_human/requirements-agent.txt`，不要把整个主应用依赖混入。[部署命令官方参考](https://docs.livekit.io/reference/developer-tools/livekit-cli/agent/deployment/)

worker 注册名必须为 `spiritual-planet-digital-human`（本仓库已定义），与服务器 token 的 dispatch 名一致。worker 仅转写，不生成回答、不调用工具、不输出TTS。

### 验收后才切换 READY

1. 确认真实 worker 已在线、属于同一项目，并能接收上述注册名的 dispatch。
2. 部署人员在受控验收环境连接实际房间，确认本地麦克风 final transcript 到达；保存 worker 日志中的版本／源摘要，避免保存私密语音和转写正文。
3. 验收通过后，将 Web API 环境的 `DIGITAL_HUMAN_LIVEKIT_AGENT_READY=true`，按现有发布流程应用配置。
4. 登录小迪，打开设置，同意录音，选择“LiveKit 实时（半双工）”，点击开始；转写需填入输入框且能核对后发送，取消／清空／退出后应停止收音。缺配置返回503，仍可使用录音上传路线。
5. 当前 LiveKit 输入为**半双工**：生成／朗读时停麦；当前“持续说话打断”属于浏览器录音路径。不要把改 READY 标志等同于完成全双工或真实设备验收。

## 四、开通后给我的最小配置清单

- **原创音色**：Voice ID、显示名称、选定模型、许可记录；API Key所在部署环境／密钥条目名称。
- **同音频口型**：MetaPerson Pro集成权限、Client ID／Secret所在位置、播放地址，以及上述 `jdt` 资产清单、正式GLB、肖像与真实审核编号。选用这条已接入路线时不需要Azure配置；若另外选择Azure，则其SDK合成／viseme路线仍需另行接入。
- **LiveKit**：已有 HF 的 URL／Key／Secret，暂不重复提供；后续记录 worker 部署位置、agent ID／注册名与实际房间验收。

在聊天中只提供本地配置文件路径或部署环境／密钥条目名称，不发送密钥正文。没有这些账号时，现有模型、录音转写、标准语音、逐字时间轴、GLB预览、记忆和检索工具仍可运行。

## 五、只读配置检查和完成边界

### 在实际后端环境核对数据库，连接串无需导出

部署负责人可在已注入 **小迪普通角色** `JDT_DATABASE_URL` 的 HF／预发布后端环境执行下列预检。检查脚本仍以 `DATABASE_URL` 为默认输入，因此只在该检查子进程中传入小迪连接，不改全站配置：

```sh
DATABASE_URL="$JDT_DATABASE_URL" PYTHONPATH=backend .venv/bin/python -m scripts.check_xiaodi_database
```

容器若没有 `.venv`，使用该容器已安装依赖的 `python`。命令只查询数据库目录与0250迁移元数据，不读取用户记录、不执行迁移、不打印连接串或原始异常；输出可作为部署检查记录。返回0仅表示此组数据库前置检查通过，返回2表示缺配置、查询失败或前置条件不满足。

检查包括普通应用角色不能是superuser／BYPASSRLS、当前schema中四张表及读写权限、强制RLS和准确的owner／tenant策略、0250台账与本地迁移文件摘要一致。应用角色还需要只读访问 `schema_migrations` 元数据；缺权限会失败关闭，由部署负责人按现有权限流程处理，不得给应用角色提权绕过RLS。

此命令不是完整数据库结构审计，也不证明HF与其他环境使用同一数据库，不代替现有 `strict=True` 全部待执行迁移／漂移门禁、维护调度、真实登录和服务／设备验收。若尚未部署本次脚本，先按既有审阅流程把脚本交付给实际验收环境；不要仅因其他环境返回0就认定生产通过。

#### 核对指定目标与实际登录角色

要核对绑定，必须在**需要验收的 HF／受控后端运行环境**中执行带预期目标的命令。预期值应来自部署负责人独立确认的项目配置，不能从当前 `DATABASE_URL` 自动提取后再与自身比较。

```sh
DATABASE_URL="$JDT_DATABASE_URL" PYTHONPATH=backend python -m scripts.check_xiaodi_database \
  --require-binding \
  --expected-host 'ep-curly-bonus-aocmgneh-pooler.c-2.ap-southeast-1.aws.neon.tech' \
  --expected-port 5432 \
  --expected-database neondb \
  --expected-schema public \
  --expected-role 'xiaodi_app_01a235e3'
```

五项预期参数必须完整；主机名、端口、数据库、schema、有效角色逐项精确匹配。直连与 pooler 主机名不自动视为相同，不凭项目名称推断关联。连接信息取自原生 libpq 的实际连接，数据库/schema/角色由只读 SQL 查询；实现依据 [Psycopg ConnectionInfo 官方文档](https://www.psycopg.org/docs/extensions.html#psycopg2.extensions.ConnectionInfo)。

绑定模式还检查登录角色与有效角色均不能是 superuser／BYPASSRLS，防止高权限登录后 `SET ROLE` 掩盖登录权限。结果只输出身份 SHA-256、差异字段及权限布尔值，不输出 DSN、密码、主机或原始角色名。参数缺失、目标不符、登录角色过高权限均返回2；返回0仍只代表该次连接的前置检查通过。

不带预期参数的原命令保留 schema 检查行为，但 `binding.state=NOT_CHECKED`；它的成功不能用于绑定验收。即使带参数得到 `binding.state=MATCH`，`binding.runtimeLocation=NOT_ATTESTED`、`runtimeAcceptance=NOT_RUN` 仍保留：需要同时保存运行环境名称、实际执行命令／PID／退出码、受控日志及摘要，才能将其归属于对应 HF 环境。脚本不会自行认证自身部署位置。

#### 小迪实际事务中的角色门禁

记忆、工具审计和语音播放凭证共用的小迪事务入口，会在每次取得连接后查询当前**有效角色**，要求其既非 superuser，也无 BYPASSRLS；通过后才设置 owner／tenant 上下文、执行业务 SQL。高权限角色或无法确认角色时，事务回滚并归还连接，只返回通用暂不可用错误。连接池同一连接的后续事务也重新检查，不缓存之前的角色判断，不自动降权或修改数据库权限。

原有事务检查约束当前有效角色；本轮专用连接适配器还在每次借出时检查原始登录角色和有效角色，防止高权限登录通过角色/会话切换掩盖权限。检查不证明目标绑定、完整表结构或 HF 环境归属，仍需上文预检与真实环境验收。普通角色配置已写入，等待发布后验证实际使用。

在已注入服务端配置的API环境运行：

```sh
cd /Users/stephen/Documents/Projects/DoctorPro/bible3dsphere
PYTHONPATH=backend .venv/bin/python -m scripts.check_xiaodi_services --output /tmp/xiaodi-service-status.json
```

该工具只做 ElevenLabs 账号／声音读取和本地配置检查；不生成声音、不创建音色、不升级、不部署，不输出Key或账单。`OBSERVED`仅表示读取成功；`remoteRuntimeAcceptance=NOT_RUN`、`runtimeVerified=false` 不能当作通过。`phonemeVisemesImplemented=false` 表示本应用没有自行输出音素事件；已接入的同音频口型由供应商计算，配置不是其精度的运行证据。

部署仍复用既有身份、租户与 PostgreSQL：先按现有迁移流程核对 API 仓库的 `backend/migrations/0250_xiaodi_runtime.sql`。2026-12-03 已在本次指定的 Neon `bible3dspheredb/main/neondb` 提交并只读复核0250；这不证明 HF 正连接该库。其他目标须独立核对台账，不能重复套用该凭证或盲目重跑。应用连接保持普通角色，不能给 Web 请求 BYPASSRLS 权限。

API 仓库现已内置每小时清理工作流 `.github/workflows/xiaodi-expiry-cleanup.yml`（`0 * * * *` 与手动 `workflow_dispatch`）及脱敏加固后的 `backend/scripts/purge_xiaodi_expired.py`（强制 `connect_timeout=10`，连接或权限异常时返回退出码 2 且不输出 DSN／主机名／原始异常正文）。运维只需在 GitHub Actions Secrets（或自有调度环境）配置独立的 `JDT_MAINTENANCE_DATABASE_URL`：维护角色需明确的 BYPASSRLS 及四张小迪表 DELETE 权限，脚本只输出计数。未注入该 Secret 前，定时调度仅输出未配置提示而不伪造成功，手动触发会显式失败关闭；访问时清理仍不能替代长期不活跃账号的物理过期清理。偏好记忆需用户显式同意，仅保存非敏感偏好并在7天后到期，不保存整段对话。

正式上线前继续沿用内容／资产审核与发布流程。普通私有朗读确认不能批准信仰和敏感内容。本应用清空页面不等于供应商零保留；需按所选套餐的实际条款核对数据处理。
