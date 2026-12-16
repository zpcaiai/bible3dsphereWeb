# 数字人实验室

HeadAudio（音频→viseme 口型）+ TalkingHead（3D 渲染/眼神/待机）+ motion-engine（FACS 表情、头部与手势，自动让位给口型）。

运行：`cd public/digital-human-lab && python3 -m http.server 8765`，打开 http://localhost:8765/ （或 `pnpm dev` 后访问 /digital-human-lab/index.html）。
需联网加载 three.js 与 Draco 解码器（jsdelivr）。浏览器需支持 JSON import attributes（Chrome/Edge 123+、Safari 17.2+、Firefox 138+）。

- 点“播放演示脚本”：逐句播放 macOS `say` 生成的中英文样例，本地规则导演按句选择表情/点头/手势。
- 麦克风：直连 HeadAudio，实时对口型（不回放）。音频文件：任意音频。
- 头像 `female_1.glb` 为 Ready Player Me（CC BY-NC-SA，仅非商业）；`julia.glb` 来自 HeadAudio 仓库，商用前请确认授权。
- 接入正式灵儿：用自有 GLB（需 ARKit 52 + Oculus 15 viseme）替换 avatars/，TTS 音频接入 `head.audioSpeechGainNode` 即可。
