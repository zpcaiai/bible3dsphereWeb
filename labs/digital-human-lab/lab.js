import { TalkingHead } from 'talkinghead';
import { HeadAudio } from 'headaudio';
import { MotionEngine } from 'motion-engine';

const $ = (id) => document.getElementById(id);
const logEl = $('log');
const log = (...a) => {
  logEl.textContent += a.join(' ') + '\n';
  logEl.scrollTop = logEl.scrollHeight;
};
const setStatus = (t) => ($('status').textContent = t);

// ---------- 1. TalkingHead: 3D 渲染 / 骨骼 / 眼神 / 待机动画 ----------
const head = new TalkingHead($('avatar'), {
  cameraView: 'upper',
  cameraRotateEnable: true,
  showProgressBar: false,
  dracoEnabled: true,
  dracoDecoderPath: 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/',
  lipsyncModules: [], // 口型完全由 HeadAudio 的音频分析驱动，不用文本口型
  modelFPS: 30,
});

// ---------- 2. HeadAudio: 音频 → viseme ----------
let headaudio = null;
let visemeGain = 1;
const visemeKeys = ['aa', 'E', 'I', 'O', 'U', 'PP', 'SS', 'TH', 'DD', 'FF', 'kk', 'nn', 'RR', 'CH', 'sil'].map((k) => 'viseme_' + k);
const vizEls = {};
for (const k of visemeKeys.slice(0, 15)) {
  const d = document.createElement('div');
  d.className = 'vz';
  d.innerHTML = `<i></i><span>${k.slice(7)}</span>`;
  $('visemes').append(d);
  vizEls[k] = d.firstChild;
}

async function setupHeadAudio() {
  await head.audioCtx.audioWorklet.addModule('./vendor/headaudio/headworklet.min.mjs');
  headaudio = new HeadAudio(head.audioCtx, {
    visemeMinMs: 120,
    parameterData: { vadMode: 1, vadGateActiveDb: -40, vadGateInactiveDb: -60 },
  });
  await headaudio.loadModel('./vendor/headaudio/model-en-mixed.bin');

  // 语音增益节点 → HeadAudio，并给播放加 0.1s 延迟，让口型略微领先声音
  head.audioSpeechGainNode.connect(headaudio);
  const delay = new DelayNode(head.audioCtx, { delayTime: 0.1 });
  head.audioSpeechGainNode.disconnect(head.audioReverbNode);
  head.audioSpeechGainNode.connect(delay);
  delay.connect(head.audioReverbNode);

  headaudio.onvalue = (key, value) => {
    const v = Math.min(1, value * visemeGain);
    const mt = head.mtAvatar?.[key];
    if (mt) Object.assign(mt, { newvalue: v, needsUpdate: true });
    if (vizEls[key]) vizEls[key].style.height = v * 100 + '%';
  };
  headaudio.onstarted = () => {
    head.lookAtCamera?.(500); // 开口时看向镜头
  };
  head.opt.update = headaudio.update.bind(headaudio); // 必须在创建 MotionEngine 之前
}

// ---------- 3. MotionEngine: 表情 / 头部 / 手势，与口型自动避让 ----------
let engine = null;
function setupEngine() {
  engine?.dispose();
  // 官方提示：头像默认 side/hip 站姿会低头，这里校正
  if (head.poseTemplates?.side) head.poseTemplates.side.props['Head.rotation'].x = -0.05;
  if (head.poseTemplates?.hip) head.poseTemplates.hip.props['Head.rotation'].x = 0.1;
  engine = new MotionEngine(head, {}); // 无云端分类器；由下面的本地规则导演决策
  window.engine = engine;
}

function buildButtons() {
  $('faces').replaceChildren();
  $('bodies').replaceChildren();
  for (const n of engine.face.names) {
    const b = document.createElement('button');
    b.textContent = n.replaceAll('_', ' ');
    b.onclick = () => engine.face.play(n);
    $('faces').append(b);
  }
  for (const n of engine.body.names) {
    const b = document.createElement('button');
    b.textContent = n.replaceAll('_', ' ');
    b.onclick = () => engine.body.play(n);
    $('bodies').append(b);
  }
}

// ---------- 本地规则导演：句子文本 → {face, head, hand} ----------
const RULES = [
  { re: /(together|陪|别难过|take a deep breath|放心)/i, face: 'tender', head: 'nod', hand: 'open_palms' },
  { re: /(nervous|shy|害羞|紧张)/i, face: 'shy', head: 'nod_small', hand: null },
  { re: /(sorry|sad|难过|抱歉|伤心|terrible|lost|失去)/i, face: 'sad', head: 'nod_small', hand: 'hand_on_heart' },
  { re: /(\?|？|wait|真的吗|意外|surpris)/i, face: 'surprise', head: 'tilt', hand: 'hand_raise' },
  { re: /(hello|hi\b|你好|nice|glad|高兴|welcome|happy|great)/i, face: 'happy', head: 'nod', hand: 'wave' },
  { re: /(no\b|不是|不要|wrong|不对)/i, face: 'skeptical', head: 'shake', hand: null },
  { re: /(think|maybe|也许|觉得|perhaps)/i, face: 'pensive', head: 'tilt', hand: 'think' },
];
function direct(text) {
  const r = RULES.find((x) => x.re.test(text)) ?? { face: 'neutral', head: 'nod_small', hand: null };
  if (r.face) engine.face.play(r.face);
  if (r.head) engine.body.play(r.head);
  if (r.hand) engine.body.play(r.hand);
  log(`导演: "${text.slice(0, 24)}" → ${r.face}/${r.head ?? '-'}/${r.hand ?? '-'}`);
}

// ---------- 音频源：脚本 / 文件 / 麦克风 ----------
let source = null;
let micStream = null, micNode = null;
let running = false;

async function playBuffer(buf) {
  await head.audioCtx.resume();
  source = head.audioCtx.createBufferSource();
  source.buffer = buf;
  source.connect(head.audioSpeechGainNode);
  const done = new Promise((res) => (source.onended = res));
  source.start();
  await done;
  source = null;
}

async function runScript() {
  if (running) return;
  running = true;
  $('play').disabled = true;
  $('stop').disabled = false;
  const manifest = await (await fetch('./audio/manifest.json')).json();
  for (const line of manifest) {
    if (!running) break;
    $('subtitle').textContent = line.text;
    direct(line.text);
    const ab = await (await fetch('./' + line.file)).arrayBuffer();
    const buf = await head.audioCtx.decodeAudioData(ab);
    await playBuffer(buf);
    await new Promise((r) => setTimeout(r, 350));
  }
  stopAll();
}

function stopAll() {
  running = false;
  try { source?.stop(); } catch {}
  source = null;
  $('subtitle').textContent = '';
  $('play').disabled = false;
  $('stop').disabled = false;
  engine?.face.play('neutral');
  engine?.body.stop();
  headaudio?.resetAll();
}

async function toggleMic() {
  if (!micStream) {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    await head.audioCtx.resume();
    micNode = head.audioCtx.createMediaStreamSource(micStream);
    head.audioSpeechGainNode.disconnect(headaudio);
    micNode.connect(headaudio); // 麦克风直连 HeadAudio，不回放，避免啸叫
    headaudio.resetAll();
    $('mic').classList.add('on');
    log('麦克风已开启：说话即可对口型');
  } else {
    micNode.disconnect();
    micStream.getTracks().forEach((t) => t.stop());
    micStream = micNode = null;
    head.audioSpeechGainNode.connect(headaudio);
    headaudio.resetAll();
    $('mic').classList.remove('on');
  }
}

async function loadAvatar(url) {
  setStatus('加载头像…');
  await head.showAvatar({ url, body: 'F', avatarMood: 'neutral', lipsyncLang: 'en' }, (e) => {
    if (e.lengthComputable) setStatus(`加载头像 ${Math.round((e.loaded / e.total) * 100)}%`);
  });
  if (headaudio) head.opt.update = headaudio.update.bind(headaudio);
  setupEngine();
  buildButtons();
  setStatus('就绪');
}

// ---------- UI ----------
$('play').onclick = runScript;
$('stop').onclick = stopAll;
$('mic').onclick = () => toggleMic().catch((e) => log('麦克风失败:', e.message));
$('file').onclick = () => $('fileInput').click();
$('fileInput').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const buf = await head.audioCtx.decodeAudioData(await f.arrayBuffer());
  $('subtitle').textContent = f.name;
  direct('hello');
  await playBuffer(buf);
  $('subtitle').textContent = '';
  engine.face.play('neutral');
};
for (const b of document.querySelectorAll('[data-avatar]')) {
  b.onclick = async () => {
    stopAll();
    document.querySelectorAll('[data-avatar]').forEach((x) => x.classList.toggle('on', x === b));
    await loadAvatar(b.dataset.avatar);
  };
}
$('vMin').oninput = (e) => { $('vMinV').textContent = e.target.value; headaudio.visemeMinMs = +e.target.value; };
$('vRamp').oninput = (e) => { $('vRampV').textContent = e.target.value; headaudio.visemeRampMs = +e.target.value; };
$('vGain').oninput = (e) => { $('vGainV').textContent = (+e.target.value).toFixed(2); visemeGain = +e.target.value; };
$('vad').oninput = (e) => {
  $('vadV').textContent = e.target.value;
  headaudio.parameters.get('vadGateActiveDb').value = +e.target.value;
  headaudio.parameters.get('vadGateInactiveDb').value = +e.target.value - 20;
};

try {
  await loadAvatar('avatars/julia.glb');
  await setupHeadAudio();
  head.opt.update = headaudio.update.bind(headaudio);
  setupEngine(); // 重新挂钩，使其包裹 headaudio.update
  buildButtons();
  for (const id of ['play', 'mic', 'file']) $(id).disabled = false;
  setStatus('就绪 · 点击“播放演示脚本”');
  window.head = head;
  window.headaudio = headaudio;
} catch (err) {
  console.error(err);
  setStatus('错误: ' + err.message);
  log(err.stack || err.message);
}
