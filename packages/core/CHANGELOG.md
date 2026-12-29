# Changelog

## 0.1.0 (2026-12-29)


### ⚠ BREAKING CHANGES

* **core:** ReplaceFailed reports a reason and whether the previous version restarted
* **core:** PluginStatus.error is replaced by failure { reason, message }, and the new waiting state reports waitingFor.

### ✨ Features

* Add the plugin runtime ([63af5bc](https://github.com/NeoTamia/NTPlatform/commit/63af5bcfda31e7506c6bbae5374b30139c9b931c))
* Add the plugin runtime ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* **core:** Add close, used by the layer to refuse operations after shutdown ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Add replace to upgrade a plugin in place, with rollback ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Add the plugin manager ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **core:** Date each failure the loader keeps ([b11c110](https://github.com/NeoTamia/NTPlatform/commit/b11c11021abf73138fbae89c15181527abe194f7))
* **core:** Discover plugins and install them while the host runs ([aafa18a](https://github.com/NeoTamia/NTPlatform/commit/aafa18aa18598f01222fa2209ff8656689d1e6c0))
* **core:** Discover plugins and install them while the host runs ([1ad9007](https://github.com/NeoTamia/NTPlatform/commit/1ad90077c55f1d363b0ae15eafa56adb06f042a1))
* **core:** Let the host provide services to plugins ([3758fe4](https://github.com/NeoTamia/NTPlatform/commit/3758fe48e3f59b5ff8bfe776d09d1877be176787))
* **core:** Migrate plugins before enabling them ([f969d06](https://github.com/NeoTamia/NTPlatform/commit/f969d06dc10b5663e8ad690ca5e91677f964ab3c))
* **core:** Name the SQLSTATE of a failed migration ([5564224](https://github.com/NeoTamia/NTPlatform/commit/5564224542019decc9c4a2ac4da1ecc6b781fc84))
* **core:** ReplaceFailed reports a reason and whether the previous version restarted ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Retry the plugins whose failure may pass, periodically ([42ed7b5](https://github.com/NeoTamia/NTPlatform/commit/42ed7b5cbb7ef2cc8c371b2693fb5f099dee9ca1))
* Expose the plugin loader's failures in the admin API and the dashboard ([5d74c80](https://github.com/NeoTamia/NTPlatform/commit/5d74c803d8755c782f3629a8d32ec2bf92321a24))
* Give each plugin its own database schema and migrations ([4d935be](https://github.com/NeoTamia/NTPlatform/commit/4d935be6ca3b3696d91df4b55f66e1e35aba8ff6))
* Load the host's plugins with the loader, and retry transient failures ([efb5b50](https://github.com/NeoTamia/NTPlatform/commit/efb5b5027c30bb1752aa607c79d7a6ab6dc33ef0))
* **sdk:** Add definePlugin with services between plugins ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **sdk:** Describe the caller's principal and plugin roles ([e4faa88](https://github.com/NeoTamia/NTPlatform/commit/e4faa887a264bee55c2c8d2aa8bb043f17770a27))


### 🐛 Bug Fixes

* Address audit follow-ups ([b9cc841](https://github.com/NeoTamia/NTPlatform/commit/b9cc841fa01ca4c4703a9c36bc8459248044398a))
* Address audit follow-ups ([912c4b4](https://github.com/NeoTamia/NTPlatform/commit/912c4b463ca58040cc1c942202b6ed1eaee9efe0))
* Address the review of the plugin database ([c6b8cff](https://github.com/NeoTamia/NTPlatform/commit/c6b8cffbd42ae2145a1ffa71f07d151362ca86a2))
* **api:** Store plugin roles again on every registry change ([9697df8](https://github.com/NeoTamia/NTPlatform/commit/9697df8c24aacd131f46952f45f218b8da86639a))
* **auth-better-auth:** Grant a plugin's roles on its own subjects only ([afd6074](https://github.com/NeoTamia/NTPlatform/commit/afd6074664126a966472370e1401b87922b8b48a))
* Bound the host shutdown and cancel the migrations it meets ([17131f2](https://github.com/NeoTamia/NTPlatform/commit/17131f26da18cabe0c35b1e59436fbaee4be931c))
* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* Close review findings on cleanup and claim races ([83f5697](https://github.com/NeoTamia/NTPlatform/commit/83f56978db9f772ff9c3dd807ffb76f6ddb4b3be))
* **core:** A failing dependent no longer keeps the other waiting plugins waiting ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** A new version may not drop a service another plugin requires ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** A release that outlived its timeout is waited for once more, as documented ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Age plugin failures by the monotonic clock ([bfa9a82](https://github.com/NeoTamia/NTPlatform/commit/bfa9a828d0065169f4368bec782bbab8911b186c))
* **core:** An interrupted caller no longer marks the plugins after it as failed ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** An interruption outside the waits leaves the next plugin untouched ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Apply the fourth review follow-ups ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Back off the retries of a plugin that failed to start ([fe00a14](https://github.com/NeoTamia/NTPlatform/commit/fe00a145fa133a4b916fcfa9322664234c10f5e6))
* **core:** Bound the shutdown and cancel the migrations it meets ([c5f4ffc](https://github.com/NeoTamia/NTPlatform/commit/c5f4ffcd354dbda6eef1842af7aa5d2cc5e484eb))
* **core:** Catch ABA changes during an import, and retry a plugin that failed to start ([5128950](https://github.com/NeoTamia/NTPlatform/commit/51289508fb34fb38413f23c0410a0928bd19e253))
* **core:** Close is idempotent, register rejects a value that is not a definition ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Close the gaps found by the second review ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Close the gaps found by the third review ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Close the gaps found by the third review of plugin reloads ([9e94bcd](https://github.com/NeoTamia/NTPlatform/commit/9e94bcd9b7f20a8143c5d53e5838ef76162e4785))
* **core:** Date a failed upgrade by its outcome, not its reason ([f87910d](https://github.com/NeoTamia/NTPlatform/commit/f87910da6949087e03d8b7fddfb887a8768ffaa1))
* **core:** Date a load failure again when its message changes ([6afba50](https://github.com/NeoTamia/NTPlatform/commit/6afba50da4dee8b0464613a1d5a2c765f08cc336))
* **core:** Decide a watcher upgrade again under the lock, always ([e820072](https://github.com/NeoTamia/NTPlatform/commit/e8200727a392f42b1e027357f0e3fbcce1375fe8))
* **core:** Detect stale loads by fingerprinting before and after the import ([e4f249f](https://github.com/NeoTamia/NTPlatform/commit/e4f249f5266618b4cb17ec746d6757039fdce077))
* **core:** End a subject's contest when its claimant goes ([76406c0](https://github.com/NeoTamia/NTPlatform/commit/76406c0faff009ca7672e18e84dec81fe3c18035))
* **core:** Follow the stricter replace and manifest of the plugin runtime ([64c0a9b](https://github.com/NeoTamia/NTPlatform/commit/64c0a9ba9db3e4a0be554cc40605529b1bae387c))
* **core:** Follow up on the fifth review of plugin reloads ([6d49dd7](https://github.com/NeoTamia/NTPlatform/commit/6d49dd76bb5e88ddb42eda71690391bb78a3aacb))
* **core:** Forget a plugin's failure when it is uninstalled ([086e2bb](https://github.com/NeoTamia/NTPlatform/commit/086e2bb8566b0a5b980c64169cbc91e0ee2486b0))
* **core:** Forget load failures that no longer apply ([21c43e9](https://github.com/NeoTamia/NTPlatform/commit/21c43e917bf7e855e30102d65f40a55daa33e200))
* **core:** Give plugins only their own context, never the caller's ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Give the growing delay to code a failed version did not read ([9ed6328](https://github.com/NeoTamia/NTPlatform/commit/9ed63283af8b4b4dfe0514634ddeeadfaeea950a))
* **core:** Ignore package.json times while a stopped version runs ([aabc1cf](https://github.com/NeoTamia/NTPlatform/commit/aabc1cfa65c009c2f6142fe06440d2b6b620bd4e))
* **core:** Ignore roots started with a captured plugin context ([c722f06](https://github.com/NeoTamia/NTPlatform/commit/c722f06bdf198ea865195813d1f33cb00e7f0791))
* **core:** Ignore what a plugin writes before it fails to start ([b381002](https://github.com/NeoTamia/NTPlatform/commit/b381002af7709f208deffa8ad18c33ba53533a0b))
* **core:** Keep a disable that comes during the upgrade of a failed plugin ([01e9113](https://github.com/NeoTamia/NTPlatform/commit/01e9113500c6b23b0a8cba8dddd5f2c83f3be61c))
* **core:** Keep a new version's modules while its release still runs ([e0fd53b](https://github.com/NeoTamia/NTPlatform/commit/e0fd53b00bb2149d2f6bd0af0c8629a3ddbc25b8))
* **core:** Keep a refused replacement or a gone plugin from contesting ([a97a4e8](https://github.com/NeoTamia/NTPlatform/commit/a97a4e80930d01800861eb66e7b280cfaf1fd4ab))
* **core:** Keep a retry from holding the manager behind migrations ([f5ca671](https://github.com/NeoTamia/NTPlatform/commit/f5ca671d43fe52a93ec3df87c821bf3df67b2d60))
* **core:** Keep every field of a loaded plugin definition ([80679b7](https://github.com/NeoTamia/NTPlatform/commit/80679b727c9c36b85b9ab630f8cf600efdd5b6f1))
* **core:** Keep the host's fields of a log line last to be set ([c87309b](https://github.com/NeoTamia/NTPlatform/commit/c87309bc95b5692aafe7cd94cc12c399d6f93ff3))
* **core:** Keep the new version of an upgrade whose migrations started ([26825df](https://github.com/NeoTamia/NTPlatform/commit/26825df41cf075083cfefd927318ea1fb4e80e48))
* **core:** Keep the periodic retry going after a check dies ([b6a59c3](https://github.com/NeoTamia/NTPlatform/commit/b6a59c3eebb4de58045dcce50b1557da41e22d29))
* **core:** Keep the retry delay a number, and the interval above zero ([3534a43](https://github.com/NeoTamia/NTPlatform/commit/3534a4336534bd84ed234272a466f0ef5002332a))
* **core:** Let enable resume the retries after a stop ([f4c5350](https://github.com/NeoTamia/NTPlatform/commit/f4c5350a1d3364d853cbc4435a1aa12f57f4254c))
* **core:** Log and report only the type of a plugin's error ([fa94bb8](https://github.com/NeoTamia/NTPlatform/commit/fa94bb8b6675241c4b920b7ae395e359b3d0d6e1))
* **core:** Log failed plugin fibers ([eb71719](https://github.com/NeoTamia/NTPlatform/commit/eb71719a333f56b22bf9722ff91991aac972a174))
* **core:** Look plugins up when an operation runs ([08e7382](https://github.com/NeoTamia/NTPlatform/commit/08e7382a798401856e82914d0202361b3f9f1d1f))
* **core:** Make errorType total ([7bbe752](https://github.com/NeoTamia/NTPlatform/commit/7bbe75240adc131af9b226e40d18489a3bdf73e8))
* **core:** Make plugin reloads isolated, safe and quiet ([cdb08e1](https://github.com/NeoTamia/NTPlatform/commit/cdb08e11acb823da5c179a8a8e1d79374a4bd88e))
* **core:** Make the plugin lifecycle safe under interruption and failure ([fad0431](https://github.com/NeoTamia/NTPlatform/commit/fad04319a9a75a52c567bfb31e3a53b92be7aae8))
* **core:** Make the plugin watcher retry, follow and release safely ([b2107ff](https://github.com/NeoTamia/NTPlatform/commit/b2107ff4065f4ba04ca63a6f4ef6cc90d051a903))
* **core:** Never leak a plugin scope ([fad0431](https://github.com/NeoTamia/NTPlatform/commit/fad04319a9a75a52c567bfb31e3a53b92be7aae8))
* **core:** Never restart the previous version while the new one is still stopping ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Plugins and their finalizers run with the host runtime, never the caller's ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Plugins inherit only runtime References, never the host's services ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Quote an exported plugin id only when it is one ([d9f520b](https://github.com/NeoTamia/NTPlatform/commit/d9f520b4cab719784c6794fda6f592fdfe3b2563))
* **core:** Record a failed install or upgrade under the lock ([01c17c8](https://github.com/NeoTamia/NTPlatform/commit/01c17c8e31be6f8002ae35c09940dd2a103aa17c))
* **core:** Record what a failed attempt rewrote without reading it ([3a104c0](https://github.com/NeoTamia/NTPlatform/commit/3a104c03fd6b639a79c1a8a4e104b811cec9ea8e))
* **core:** Refuse a plugin for every subject it contests, not the first ([0807d3a](https://github.com/NeoTamia/NTPlatform/commit/0807d3abdca5fbd85429245e7ad20eded5d186a8))
* **core:** Reject an id that is not a string, keep suspendedBy across a replace ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Releases always complete, even during a shutdown driven by an interruption ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Reload a version whose file was written back during its import ([8e1b2da](https://github.com/NeoTamia/NTPlatform/commit/8e1b2da46b2b6f629cb294da2d3a09fe9e28f6a9)), refs [#12](https://github.com/NeoTamia/NTPlatform/issues/12)
* **core:** Replace is no longer interruptible, and rolls back a version that would wait ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Replace resumes the plugins waiting for a replaced provider ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Report a system watch the loader cannot set again ([571a2ff](https://github.com/NeoTamia/NTPlatform/commit/571a2ff1d85b43d120bce73f20a880fd867b6496))
* **core:** Retry a failed start for its code, not for the data it writes ([c6bf4f9](https://github.com/NeoTamia/NTPlatform/commit/c6bf4f93be6bc47ab1f047f2fa98efe28393017f))
* **core:** Retry a failed upgrade for code, not for what the old version writes ([7a5f9fe](https://github.com/NeoTamia/NTPlatform/commit/7a5f9fe7a51ade5920d5da513da865bee3336a20))
* **core:** Retry a plugin that failed to start once its package changes ([ba5196b](https://github.com/NeoTamia/NTPlatform/commit/ba5196b229fe97fbe81ec5be71df44e21e32d876)), refs [#13](https://github.com/NeoTamia/NTPlatform/issues/13)
* **core:** Retry what a plugin writes as it loads or starts with the growing delay ([47ad01f](https://github.com/NeoTamia/NTPlatform/commit/47ad01fb2bd48d7f57b6604626e36fe9053719ba))
* **core:** Say once that a plugin waits for its own migrations ([f8fe7ab](https://github.com/NeoTamia/NTPlatform/commit/f8fe7abf7825c84e68798caaab9db60192c7d0c0))
* **core:** Say once that an upgrade did not start, not that it upgraded ([af76b85](https://github.com/NeoTamia/NTPlatform/commit/af76b852f62ead5e0fab54232ef3bbcf011a4a23))
* **core:** Settle subject conflicts by record, not by discovery order ([f690bae](https://github.com/NeoTamia/NTPlatform/commit/f690bae0f349de3c55b284d4c31c5d682e24f488))
* **core:** Show a tag that reads as data as Error ([c75a3b9](https://github.com/NeoTamia/NTPlatform/commit/c75a3b98d673c520937b80c460999e0855e6bab5))
* **core:** Start a package the watcher adds unless it was disabled ([fee5573](https://github.com/NeoTamia/NTPlatform/commit/fee55736a5c38af47e0300771903ca5c00df1485))
* **core:** Start nothing from retryFailed while the plugins stop ([1ff7443](https://github.com/NeoTamia/NTPlatform/commit/1ff74434260436e8c990cd93212d17c4dc9991cf))
* **core:** Start nothing with unlessDisabled while the host stops ([19d4e07](https://github.com/NeoTamia/NTPlatform/commit/19d4e076cc83fbcaa4b492158c7051e1317c6cec))
* **core:** Stop an enable waiting for a release when the host halts ([443baff](https://github.com/NeoTamia/NTPlatform/commit/443bafff72fd41bc29acef48622586c9d7a9b2ef))
* **core:** Stop reloading a plugin that rewrites its package.json ([6b5ad39](https://github.com/NeoTamia/NTPlatform/commit/6b5ad39f1aadcbd4857c7583558410965ad6de35))
* **core:** Stop reloading a plugin that rewrites its package.json ([5f4529b](https://github.com/NeoTamia/NTPlatform/commit/5f4529bd27406ad0f554b485d7ec77dda0585d87)), refs [#22](https://github.com/NeoTamia/NTPlatform/issues/22)
* **core:** Tie the failed-start baseline and its warning to one failure ([2e763b8](https://github.com/NeoTamia/NTPlatform/commit/2e763b87dcbda72f0a89b151c14d558650fec8df))
* **core:** Track background cleanups and wait for them before reusing a provider ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Track background cleanups beyond unregister, and wait for each one once ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Validate hand-written definitions and fail cleanly on a non-Context result ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))
* **core:** Wait the retry delay when the decision under the lock asks for it ([f06af2a](https://github.com/NeoTamia/NTPlatform/commit/f06af2adc3668d0e002aef5d9105b542a9ecf04b))
* **core:** Walk every object of a log's fields without its toJSON ([f5d4a28](https://github.com/NeoTamia/NTPlatform/commit/f5d4a284bb75831423c440b839ab0acc1e7b9eec))
* **core:** Watch for a plugins directory that does not exist yet ([daf582d](https://github.com/NeoTamia/NTPlatform/commit/daf582d65a4317aacfba3d70593f21a02824f3f6))
* **core:** Write an error among a log's fields as its type ([4d3a2db](https://github.com/NeoTamia/NTPlatform/commit/4d3a2db6e6bb2573327db51d6d93ff5598effb00))
* **http:** Name an import's cause only from known classes ([9221316](https://github.com/NeoTamia/NTPlatform/commit/9221316aa06fb509460a292129f02fdd6ff34ba9))
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* Mark a failure whose message is the host's own ([f1c5014](https://github.com/NeoTamia/NTPlatform/commit/f1c5014496fb55591b02ed798a93faa7de0c86ff))
* **release:** Share runtime dependencies with npm consumers ([43c8d67](https://github.com/NeoTamia/NTPlatform/commit/43c8d67bbc208a3a9f83cc4ccd100fec2a216904))
* **sdk:** Keep the id pattern in the JSON Schema, refuse encoded or control characters in paths ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **sdk:** Manifest paths must stay inside the package, unknown keys and long ids are refused ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))


### ⚡ Performance Improvements

* **core:** Explore each provider once when looking for a cycle ([dbed57f](https://github.com/NeoTamia/NTPlatform/commit/dbed57fd86e81ff00d2877254426989b3d3a33ea))


### 📚 Documentation

* **core:** Count a waiting plugin's start among those the loader does not see ([4d2fa45](https://github.com/NeoTamia/NTPlatform/commit/4d2fa458ac72c06fd44d50e88281bccc426f0a19))
* **core:** Describe the limits of the loader's stale and failed-start checks ([26b22fe](https://github.com/NeoTamia/NTPlatform/commit/26b22fea2b15de5d2fb92bd1053c24de6e641d0c))
* **core:** Name every start the loader does not see ([4933917](https://github.com/NeoTamia/NTPlatform/commit/49339171478ad7b94192f810376ecc3fbae45c0a))
* **core:** Say what the loader logs of a failure ([eb7769f](https://github.com/NeoTamia/NTPlatform/commit/eb7769f8f3fd7a8811866b0e640465597a8a93d8))
* Say what reloads an installed plugin, and what enable does not ([5121f5f](https://github.com/NeoTamia/NTPlatform/commit/5121f5feea463b2a6576ab2fbf4db18e7b1eb3ab))
* Tidy what the host says about a plugin's errors ([7fc4df0](https://github.com/NeoTamia/NTPlatform/commit/7fc4df08b9debe9433cd37a6dfbb6b5588222b2a))


### ♻️ Code Refactoring

* **core:** Date load failures with the Clock ([0b6ea5b](https://github.com/NeoTamia/NTPlatform/commit/0b6ea5ba328f5491f92176c89b39ca2536381c88))
* **core:** Hoist the context membership check ([90be941](https://github.com/NeoTamia/NTPlatform/commit/90be9415cb863b42c23e831657d919a896485e8a))
* **core:** Share the manager's retryable failures with the loader ([4942736](https://github.com/NeoTamia/NTPlatform/commit/4942736081d8bc174535fdbb86eae0da44a37136))


### 🧪 Tests

* **core:** Check that enableAll lets the retries resume after a stop ([c985dba](https://github.com/NeoTamia/NTPlatform/commit/c985dbae81951e6afef40e3e2af1f79bd9e943e4))
* **core:** Check that the backoff starts over after a disable ([a2e3fee](https://github.com/NeoTamia/NTPlatform/commit/a2e3feeb37b917d3d0c2eb406d4dc73266c8cab0))
* **core:** Cover an upgrade after which the previous version did not restart ([90960f2](https://github.com/NeoTamia/NTPlatform/commit/90960f2886e49f82715f3d4ba1f81ec134cebbb8))
* **core:** Cover the stopping flag after halt, and a diamond ([a9c1cfa](https://github.com/NeoTamia/NTPlatform/commit/a9c1cfa47b08dc7aa1c4be1caf358b3fd376a8a5))
* **core:** Cover what does not retry a plugin that failed to start ([c3a6d2a](https://github.com/NeoTamia/NTPlatform/commit/c3a6d2a1238a9dc09b8e6444f5a205ef6a22449f))
* **core:** Fix the TOML file only once the failed attempt is recorded ([73fbf19](https://github.com/NeoTamia/NTPlatform/commit/73fbf190745334424d863e1ffcab27fc55059816))
* **core:** Give the release wait test room on a busy machine ([84b1251](https://github.com/NeoTamia/NTPlatform/commit/84b1251f0cd4605d5c0595be4605965ea78cb34c))
* **core:** Hoist the plugin of the loader upgrade test ([959df3e](https://github.com/NeoTamia/NTPlatform/commit/959df3e81cceaf675355e9d96bd148cfc5ade3c3))
* **core:** Pin down the failure identity the loader relies on ([692581b](https://github.com/NeoTamia/NTPlatform/commit/692581ba60d73a6640f62fa9ce3f365b55a36d8b))
* **core:** Race the periodic retry against an admin disable ([13c4227](https://github.com/NeoTamia/NTPlatform/commit/13c4227571e347a8833533efa02ba51889a4f8fe))
* **core:** Wait for the failed start before the next edit in [#13](https://github.com/NeoTamia/NTPlatform/issues/13) ([69b49ff](https://github.com/NeoTamia/NTPlatform/commit/69b49ffbe1f6ab8b91cf49af482858feac186102))
* **core:** Wait for the loader before counting the upgrade log ([febae65](https://github.com/NeoTamia/NTPlatform/commit/febae655af3effd82eb0df3b9c06a2278ba528c7))
* **core:** Wait for the loader before counting the upgrade log ([efe45d9](https://github.com/NeoTamia/NTPlatform/commit/efe45d91b2105db4fca21dff7e2bff7d0f3e6e22))
* Sort without mutating in the subject contest tests ([c43b15e](https://github.com/NeoTamia/NTPlatform/commit/c43b15e5a11b69e1ff96a83863cfb99c2bcd5cf6))


### 🔧 Build System

* Add Effect 4 to the catalog and the new packages to Docker and Release Please ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))


### 👷 Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-sdk bumped to 0.1.0
