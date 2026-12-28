# 灵儿逐句照片视频的 Modal 部署与回退

这是[灵儿](linger-service-setup.md)的可选路径。没有开通 GPU 服务时不需要新增云资源。普通文字、语音和本地 3D 可独立工作。本文给出部署步骤，实际 GPU 推理、第三方存储和真机同步需要执行后再确认。

## 部署前

- 先核实肖像、语音、代码和模型权重的使用及第三方处理许可，确认区域、预算和删除责任人。构建镜像和启动 GPU 可能收费。
- 在 Modal 的密钥管理界面创建或更新 `linger-ditto-secret`。通过安全渠道注入 `TALKING_VIDEO_API_KEY` 和独立、随机且稳定的 `OWNER_HASH_SALT`。前者要与 Vercel 服务端相同。不要把值写进命令行、聊天、代码或前端。更换盐值会改变旧数据的所属路径，需要事先完成处置。
- 当前版本只用 `linger-ditto-private-v2` 私有卷。旧卷 `linger-ditto-avatars` 的账号映射与新版不同。升级前由有权限的运营人员盘点旧卷、外部对象、公开地址和备份。停止旧写入和公开访问，按原账号授权处理迁移或删除并保留结果。无法确认归属时保持隔离，不要自动合并。新版删除接口只覆盖新卷中当前账号的媒体和版本。
- 使用一个指定写入方。任意时刻只能有一个接受写入的部署实例连接这个卷。先停旧版写入并排空进行中的请求，再切换版本。禁止两个部署共用同一生产卷并发写入。

## 固定输入与本地检查

本仓库使用 Python 3.11、`modal==1.7.1`、Linux CUDA 12.1.1、PyTorch 2.5.1 + cu121、TensorRT 8.6.1 和 L4。模型的引擎兼容性要在目标 GPU 上确认。代码与权重分别固定到下列版本。

- [Ditto 离线推理](https://github.com/antgroup/ditto-talkinghead/blob/c3e47eee2e626500017a0556b470d6d4182f85e8/inference.py) 使用提交 `c3e47eee2e626500017a0556b470d6d4182f85e8`，并对照[上游依赖](https://github.com/antgroup/ditto-talkinghead/blob/c3e47eee2e626500017a0556b470d6d4182f85e8/environment.yaml)。
- [模型快照](https://huggingface.co/digital-avatar/ditto-talkinghead/tree/e4a2f60328ee7c32af585ac4b3cce299e4c8e254) 固定到 `e4a2f60328ee7c32af585ac4b3cce299e4c8e254`。[校验程序](../scripts/talking_video/ditto_assets.py) 只核对 1 个配置和 12 个引擎的长度及 SHA-256。文件摘要不授予使用许可。构建和启动均须通过校验。
- 参考 [Modal SDK](https://pypi.org/project/modal/1.7.1/)、[Volume 一致性](https://modal.com/docs/guide/volumes)、[内存快照](https://modal.com/docs/guide/memory-snapshots) 与 [PyTorch 版本](https://pytorch.org/get-started/previous-versions/)。首次部署前在隔离环境实测冷启动和快照恢复。

在仓库根目录使用已有的隔离 Python 环境。先设置本次部署的四个数值，再检查。单写入实例必须为 1，缩容等待最少 2 秒，短片有效期最少 300 秒，账号每日渲染额度至少 1 次。检查程序会拒绝无效整数和需要系统自动调高的值。

```sh
export DITTO_MAX_CONTAINERS=1
export DITTO_SCALEDOWN_WINDOW=8
export DITTO_CLIP_TTL_SEC=3600
export DITTO_DAILY_QUOTA=60
```

仅在已安全注入两项工作端密钥的受信任环境中执行本地配置检查。它不会读取 Modal 上的密钥，也不会验证两端密钥是否一致。测试命令使用无凭据的独立环境，需预装 pytest 和 NumPy。

```sh
python3 -B -m scripts.talking_video.check_linger_config worker
python3 -B -m pytest -q -p no:cacheprovider tests/test_ditto*.py tests/test_talking_video_api.py tests/test_linger_config.py
```

## 获准后的部署

确认当前 Modal 工作区、费用限额和目标环境。部署时使用上面核对的四个数值，生产密钥由 Modal 注入运行容器。先在隔离的非生产环境使用相同构建步骤，单独配置该环境的卷和密钥。安装及部署均需要网络。

```sh
python3.11 -m pip install modal==1.7.1
modal deploy scripts/talking_video/modal_ditto_app.py
```

应用名为 `linger-ditto-talking-video`。将实际 ASGI 地址加上 `/render` 作为 Vercel 服务端的 `TALKING_VIDEO_ENDPOINT`，并按[网关指南](linger-talking-video-backend.md)填写其余三项。使用已有可信会话服务。不要将 GPU 地址用作前端 API 根地址。

默认 8 秒为缩容等待设置。每日每个账号按 UTC 限制 60 次渲染，服务端在推理之前记账，失败或中止也可能消耗额度。这个额度不是云平台的总费用上限。短片默认 3600 秒后不再提供读取，后续渲染会清扫过期文件。服务空闲时文件可能暂留，存在严格物理删除时限时，必须先验证独立的清理机制及备份策略。头像特征随账号删除请求清理。

## 实测清单

1. 从受控服务端用工作端凭据检查 `GET /health`。该响应不能证明推理成功。
2. 登录获准测试账号，主动选择视频。勾选时用空正文 `POST /avatars/me` 打开媒体版本。此请求可能启动 GPU 实例，但不会上传头像或音频。每次新上传前，浏览器用空正文 `GET /avatars/me` 核对版本，网关转发到工作端 `POST /avatars/check`。确认核对不会创建版本或消耗渲染额度。只有核对通过才带 `X-Linger-Media-Revision` 发出渲染。验证相同头像可重复使用，不同音频生成新片段。
3. 用真实 L4 分别执行冷、热两次，检查请求耗时、视频帧、时长、无重复声音及口型同步。确认网络慢时“直接朗读”可用。使用第二个测试账号确认短片不能跨账号播放。
4. 确认删除后旧短片无法读取，迟到写入返回 409，重新勾选后旧版本仍不可用。检查当日额度保持、TTL 到期拒读和实际物理删除情况。不得记录原始头像、音频、对话、账号标识或会话令牌。
5. 用同一账号在两个页面勾选视频。在第一页删除后才在第二页首次朗读。确认第二页收到 409，没有上传任何文件，自动切回普通朗读。若删除与已核对通过的上传并发，数据可能已发送，仍须核实工作端拒绝过期写入。单独模拟播放器脚本加载失败，确认当前音频只播放一次，刷新页面前不再上传。

## 回退

先停止新上传，按账号核对在途请求和删除结果。撤下 Vercel 视频配置，重新部署 Web 并确认配置检查返回 `configured=false`。停用相应 Modal 部署，保留受控删除和清理能力。不要将新卷挂回旧代码，不要用公开 URL 绕过同源校验。必要时回退至上一个经验证的无视频版本。
