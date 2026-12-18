# Ling'er audio-driven lip-sync (HeadAudio) — implementation report

Status: shipped to production in PR #100; PR #101 (reply-emotion cue, loudness-lifted jaw) is under review.
Content-review state: no new theological, pastoral or curriculum text. Presentation only.

## What it does
- **HeadAudio** (MIT, met4citizen) classifies the *audio actually playing* into 15 Oculus visemes in an AudioWorklet. `HeadAudioViseme.js` folds them into the portrait rig's five mouth shapes (`REST/BILABIAL/ROUNDED/OPEN/DENTAL`).
- Two playback paths feed it: reviewed speech (`JdtVoiceSession`, AudioBuffer source) and ordinary/guest TTS (`<audio>` blob routed through Web Audio by `createMediaElementDriver`).
- **Safe fallback**: any failure (worklet blocked, context not running, cross-origin media, no AudioContext) keeps the previous text-timeline / RMS mouth. Audio is routed through Web Audio only after the driver loaded and the context is `running`; cross-origin media is never routed (it would be silenced without CORS).
- **Loudness lift**: the model is English-trained, so jaw opening is raised toward `min(1, rms*5)*0.75` (never for closed lips) so other languages still open the mouth.
- **Reply emotion cue** (`ReplyEmotion.js`): a presentation-only brow/tilt/nod emphasis chosen from the reply text being spoken. Not stored, not sent, not scored, no claim about anyone's inner state. Held 700 ms through speech gaps, released after speech, neutral under reduced motion.

## Files
- Added: `digital-human/HeadAudioViseme.js`, `digital-human/ReplyEmotion.js`, `src/vendor/headaudio/{headaudio.min.mjs,LICENSE}`, `public/vendor/headaudio/{headworklet.min.mjs,model-en-mixed.bin,LICENSE}`, tests `HeadAudioViseme.test.js`, `ReplyEmotion.test.js`.
- Changed: `JdtVoiceSession.js`, `JdtChat.jsx`, `JdtAvatarStage.jsx` (`data-emotion`), `JdtAvatarGeometry.js`, `LocalPortraitVisemeAdapter.js`, `eslint.config.js` (ignore vendored code and `labs/`).
- Not deployed: `labs/digital-human-lab/` (HeadAudio + TalkingHead + motion-engine demo; its `female_1.glb` is CC BY-NC-SA, non-commercial).

## Verification (commands and results)
- `npx vitest run src/features/spiritual-planet` — all green on an idle machine (490+ tests). Under a load average of ~180 some tests hit the 5 s timeout; the failing one passes alone in ~1 s.
- `npx eslint .` — 0 errors.
- Production build served with the exact `vercel.json` CSP, headless Chrome, backend mocked: no CSP violations; 179 and 261 viseme events during one reply; 3D canvas readouts (`data-mouth`, `data-viseme`, `data-emotion`) moved with the audio. Chinese TTS: max jaw 30% → 67% after the loudness lift; English 75%.
- CI on #100: all checks passed, merge `a8435bd`, Vercel production deployment completed, `/vendor/headaudio/*` return 200.

## Limitations / not verified
- No real-GPU, real-microphone or real-phone check yet; mouth *naturalness* is unreviewed by a human.
- No smile or hand morphs in the live rig, so WARM is brow/tilt/nod only. Full TalkingHead/motion-engine expression needs the licensed rigged model (pending asset review).
- HeadAudio's model is English-mixed; Chinese accuracy is unverified beyond the readouts above.
- The LiveSpeak (third-party) presenter path is unchanged.

## Rollback
Revert the merge commit(s) of PR #100/#101. The text-timeline/RMS mouth is the built-in fallback, so a partial failure degrades rather than breaks playback. No migrations, no data stores, no analytics events, no backend or HF changes.

## Open blockers
Licensed rigged avatar (ARKit 52 + Oculus 15 blend shapes) and its rights/theology/accessibility review IDs; human visual review on real devices.

## Expressive avatar (TalkingHead + motion-engine) — enabled on `/linger`

Status: enabled in production on `holiness.uk/linger` (PR #107 `2ba2ca6`, manifest + CC0 interim model); mouth movement on audible speech hardened in PR #108 (`604163b`, viseme fallback + loudness-lifted jaw); faith-vocabulary read-aloud policy updated in PR #109 (`5c1d9c2`); CI regression worker scheduling parallelized in PR #110 (`79a40f9`).

### How it turns on
Commit a manifest at `public/assets/digital-human/expressive/manifest.json` (schema `expressive-avatar/v1`, see
`ExpressiveAvatarManifest.js`) plus the model it names. Enabling the feature is therefore an ordinary reviewed pull request.
Without that file `/linger` makes one cached request for it, gets 404 (or the SPA HTML), and shows nothing new.

### What a manifest must carry
`modelUrl` (same-origin or https), `modelBytes` (≤ 40 MB), `modelSha256`, `licenseNote`, `reviewState: "APPROVED"`,
`productionApproved: true`, and non-placeholder `rightsReviewId`, `theologyReviewId`, `accessibilityReviewId`. The stage checks
presence only; **the release process must verify the review ids are real** (the repository's five-reviewer gate still applies).
A `DEV_ONLY` manifest is honoured solely in non-production builds (`import.meta.env.MODE !== 'production'`).

### Model requirements
- Uncompressed GLB. `vercel.json` has no `wasm-unsafe-eval`, so Draco/Meshopt cannot run.
- ARKit blend shapes (`jawOpen`, `mouthSmileLeft/Right`, `eyeBlinkLeft/Right`, `browInnerUp`, `browDownLeft/Right`, `eyeLook*`) and the Oculus
  visemes `viseme_aa … viseme_CH` (14, no `viseme_sil`). A missing target fails closed to the standard preview and logs `[expressive-avatar]`.
- Rigged for TalkingHead (Mixamo-compatible armature).

### Behaviour
- Bytes are length- and SHA-256-verified, then those exact bytes are parsed (no second fetch).
- HeadAudio's raw viseme values drive all 14 visemes; the reply-emotion cue selects a held face (`happy/sad/surprise/pensive/neutral`) and head/hand gestures;
  reduced motion keeps the face only. Any failure falls back to the existing portrait stage.
- Vendored: `src/vendor/talkinghead` (3 local patches, see `LOCAL_PATCHES.md`) and `src/vendor/motion-engine` (MIT). The chunk is fetched only after a valid manifest is found.

### Verification
- Unit tests: manifest contract, driver helpers, stage absence/error/fallback behaviour.
- Browser, production CSP, staging build (`vite build --mode staging`), CC0 MPFB dev avatar (not committed): stage READY; 47 of 71 playing samples
  had viseme weights > 3 %, peak 65 %; emotion NONE → WARM during the reply. Three CSP problems found and fixed on the way (wasm import, `fetch(blob:)`, texture decoding).
- Not verified: a real licensed Ling'er model, GPU browsers/phones, visual quality, Chinese mouth shapes on a full rig.

### Rollback
Delete `manifest.json` (instant, via a normal deploy) or revert the PR. No data, backend or analytics changes.

## Read-aloud review policy (changed 2026-12-17)
Replies are held back from being read aloud ("朗读需独立人工内容审核。") when any of these is true:
1. the backend marks the reply non-draft or `INDEPENDENT_REVIEW_REQUIRED` (safety level decided server-side), or
2. the text matches `SENSITIVE_SPEECH_RE` in `JdtChat.jsx`: minors, medical/legal/financial advice, sexual content, dangerous items, self-harm.

**Faith/theology vocabulary (圣经、上帝、耶稣、祷告、教会 …, Bible, God, Jesus, church, prayer …) no longer triggers the hold.** Decision recorded from the
product owner (Ethan, acting as theology reviewer) on 2026-12-17: it is the product's ordinary subject, and such replies remain visibly labelled "AI draft · verify before use".
Self-harm, sexual, minors, medical/legal/financial and backend-flagged replies are unchanged, and a held reply also gets a neutral avatar cue (`replyEmotionFor`).
Rollback: restore the removed alternatives in `SENSITIVE_SPEECH_RE`.
