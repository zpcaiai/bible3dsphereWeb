# 灵儿照片口型视频接口

网页入口为 `/linger`。访客和未选择视频的用户继续使用普通语音和本地头像。照片视频只用于已登录、已同意对话并在本次对话主动选择视频的用户。LiveSpeak 与照片视频互斥。普通朗读或经本人逐条核对的朗读都使用已生成的同一段音频。浏览器系统语音没有可用音频文件时不发起照片渲染。

## 配置位置

`api/talking_video.py` 与 `api/v1/digital-human/talking-video/` 提供同源 Vercel Python 函数。保留现有 `VITE_API_BASE=/api` 和其他业务的 HF 转发规则。视频的设置只填写在 Vercel 服务端和对应的 GPU 服务端。不要把密钥放进 `VITE_*`、公开链接、日志或前端存储。按[部署说明](linger-ditto-modal-deployment.md)先验证 GPU 端，再启用网页端。

| Vercel 服务端字段 | 取值 |
| --- | --- |
| `TALKING_VIDEO_PROVIDER` | `custom_gpu`，要求实现下方私有接口 |
| `TALKING_VIDEO_ENDPOINT` | 使用实际 HTTPS 服务地址，以 `/render` 结尾，不带参数和片段 |
| `TALKING_VIDEO_API_KEY` | 与 GPU 服务端同名密钥一致，仅由密钥管理器注入 |
| `TALKING_VIDEO_AUTH_ME_URL` | 默认 `https://stephenzao-biblesphere.hf.space/api/auth/me`，必须为本产品受信任的 HTTPS 会话服务，禁止附带参数、查询串或片段 |

在仓库根目录、对应角色已注入变量的隔离环境中运行下面的检查。每个角色单独运行，程序不加载 dotenv 文件，不访问网络，只列出问题字段名。

```sh
python3 -B -m scripts.talking_video.check_linger_config web
python3 -B -m scripts.talking_video.check_linger_config worker
```

返回码 0 表示 `LOCAL_CONFIG_OK`，只确认该角色的本地配置形式。返回码 2 表示 `DISABLED`、`INCOMPLETE` 或 `INVALID`。未启用可选视频时，空白模板应返回 2。两端密钥的一致性、供应商授权、部署、真实推理、音画同步和删除都要单独验收。

## 浏览器与网关

下表路径相对 `/api/v1/digital-human/talking-video`。媒体请求仅使用当前会话。网关用 Cookie 或 Bearer 向受信任的 `/api/auth/me` 确认身份，绑定用户及返回的租户，将身份摘要作为 `X-Linger-Owner` 发给 GPU 服务。浏览器不能指定所属人。响应禁止缓存。

| 方法和路径 | 约束和结果 |
| --- | --- |
| `GET` 根路径 | 返回 `{"schema":"linger-video/v1","configured":false}` 或同结构的 true。只检查本地配置，不请求 GPU。 |
| `POST /avatars/me` | 勾选时发出，携带 `X-Linger-Video-Consent: audio-portrait-v1`，空正文。返回 `revision`，为当前账号的 32 位小写十六进制媒体版本。仅保存在本次授权的内存中。 |
| `GET /avatars/me` | 每次新上传前携带同意头和 `X-Linger-Media-Revision`，空正文。网关向工作端发出空正文 `POST /avatars/check`。仅当 `current=true` 且版本完全相同时继续。核对不会创建或续期授权，也不扣渲染额度。 |
| `POST` 根路径 | 携带同意头及 `X-Linger-Media-Revision`。multipart 包含 `audio`、`lang`、`portrait` 和 `portraitSha256`。可复用已登记的同摘要头像。网页不上传回复正文、对话记录或账号 ID。 |
| `POST /avatars/bake` | 同样要求同意和当前版本。multipart 的 `portrait` 必须为图片文件。返回 `ok`、`portraitSha256` 和 `cacheHit`。 |
| `GET /clips?clip=<32位小写十六进制>.mp4` | 同源代理每次核验所属人。网关只接受私有路径。Cookie 和 Bearer 会话都先下载，检查非空、大小、MIME 以及服务端给出的 SHA-256，再创建临时 Blob URL。 |
| `DELETE /avatars/me` | 用户确认后停止本次视频功能，清空网页缓存，服务端删除当前账号的头像特征、短片和媒体版本，保留当日额度记录。仅 `ok=true` 与布尔值 `deleted` 算作确认。未找到数据和删除失败分别提示。 |

同一轮渲染返回 `videoUrl`、`mimeType`、`durationSec`、`sha256`、`provider`、`cacheHit`。网关将服务端路径规范为表中的同源查询地址。网页会话只缓存按账号、租户、头像、声线和音频摘要分隔的短片引用，默认 45 分钟，最多 16 条。再次播放仍要重新取回文件。

每个页面在勾选时先申请媒体版本，最多等待 15 秒。此时可触发远端实例启动，不发送头像和语音。申请失败后恢复普通朗读，需重新勾选。已有短片的重播只通过同源代理取回，服务端会重新检查所有权和有效期。

删除会使各页面已经取得的旧版本失效，包括尚未播放过的页面。页面之间不会实时同步勾选状态。若上传前的核对失败、超时或取消，本轮不上传头像或音频。若返回 409，网页关闭该次授权，重新勾选前只做普通朗读。核对通过后如果另一个页面才删除，已经发出的数据无法撤回。工作端仍会在写入锁内核对版本并拒绝过期写入。

网关限制整个 multipart 和单个短片分别不超过 4 MiB。视频没有第二条音轨。每次朗读从准备到播放器取得可显示首帧的总等待上限为 15 到 30 秒，取决于文本长度。按“直接朗读”可提前跳过。解码失败或超时会释放当前视频，继续普通朗读。停止、切换账号或失效后忽略迟到结果。已经送到服务端的任务可能仍会运行或计费。

若播放器脚本加载失败，本次朗读继续播放一次。网页会取消勾选并停止后续视频上传。刷新页面后可重新勾选。

## 故障与回退

- 401 检查会话，403 检查用户是否明确选择，409 要求重新选择，429 表示当日额度用尽。未配置时写入返回 503。上游不可达或返回无效结果时网关拒绝使用该结果。
- 验收时使用两套获准测试账号。确认未勾选时无任何媒体上传，同一账号能播放，另一账号无法取回，删除后旧引用失效且旧版本写入返回 409。核实第三方删除和备份保留政策。
- 正常停用前先处理用户删除请求，确认私有存储处置，随后移除 Vercel 服务端视频配置并重新部署。紧急停用时优先关掉入口，保留受控的服务端数据处置渠道。关闭配置不会自动清除远端文件。
