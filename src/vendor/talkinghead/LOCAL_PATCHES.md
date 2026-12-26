# Local patches to TalkingHead 1.8.2 (MIT, met4citizen)

Upstream file: `modules/talkinghead.mjs`. Unmodified copies: `dynamicbones.mjs`, `retargeter.mjs`, `playback-worklet.js`.

1. **Removed `MeshoptDecoder` import and `loader.setMeshoptDecoder(...)`.** `meshopt_decoder.module.js` compiles
   WebAssembly when imported; `vercel.json` has no `wasm-unsafe-eval`, so the import raised a CSP violation.
   Consequence: models must be uncompressed GLB (no Draco, no Meshopt).
2. **`showAvatar` accepts `avatar.buffer`** (an ArrayBuffer) and parses it with `GLTFLoader.parseAsync`. The stage
   verifies length and SHA-256 of the bytes, then parses those exact bytes. Fetching a `blob:` URL is blocked by
   `connect-src`, and re-fetching the URL would leave a gap between verification and use.
3. **Embedded textures use `TextureLoader`** via a `GLTFLoader.register` plugin. Three's default `ImageBitmapLoader`
   `fetch()`es `blob:` URLs, which `connect-src` blocks; `<img>` is covered by `img-src blob:`.

When upgrading TalkingHead, re-apply both and re-run `ExpressiveAvatarStage` checks under the production CSP.
