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
