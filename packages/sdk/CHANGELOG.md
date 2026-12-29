# Changelog

## 0.1.0 (2026-12-29)


### ⚠ BREAKING CHANGES

* **core:** ReplaceFailed reports a reason and whether the previous version restarted
* **core:** PluginStatus.error is replaced by failure { reason, message }, and the new waiting state reports waitingFor.

### ✨ Features

* Add the Jobs port with PostgreSQL and BullMQ backends ([acedb1d](https://github.com/NeoTamia/NTPlatform/commit/acedb1d05c3552d1bce11dc4620216c01319d5fb))
* Add the plugin runtime ([63af5bc](https://github.com/NeoTamia/NTPlatform/commit/63af5bcfda31e7506c6bbae5374b30139c9b931c))
* Add the plugin runtime ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* **cache:** Add the Cache port with memory and Redis backends ([bd2cf9a](https://github.com/NeoTamia/NTPlatform/commit/bd2cf9a43964c90b1e946253e57b6fb263bafc66))
* **core:** Add the plugin manager ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **core:** ReplaceFailed reports a reason and whether the previous version restarted ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* Give each plugin its own database schema and migrations ([4d935be](https://github.com/NeoTamia/NTPlatform/commit/4d935be6ca3b3696d91df4b55f66e1e35aba8ff6))
* **http:** Add the HTTP layer and turn the API into a playground host ([fde4863](https://github.com/NeoTamia/NTPlatform/commit/fde48633fb6b82195237c1f6e376e291f3e5be6b))
* **sdk:** Add definePlugin with services between plugins ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **sdk:** Add the Cache port for plugins ([228a8f5](https://github.com/NeoTamia/NTPlatform/commit/228a8f5b08ea4f4ddddb265eb5a562e27eca9069))
* **sdk:** Add the jobs port ([dea2962](https://github.com/NeoTamia/NTPlatform/commit/dea29623178e3583b9e89edec195456cc8ff08f9))
* **sdk:** Add the plugin manifest schema shared by the loader and the dashboard ([b4e20be](https://github.com/NeoTamia/NTPlatform/commit/b4e20bed66072c356258f409ea26f1e385024b29))
* **sdk:** Bound the size of a cached value ([a63c18e](https://github.com/NeoTamia/NTPlatform/commit/a63c18ee4f7546c1a4bf567521ab94ccd6030a76))
* **sdk:** Cap backoffs and share rate limits by key ([c52ce3c](https://github.com/NeoTamia/NTPlatform/commit/c52ce3cf681eb18c7c14771660331842150c30a3))
* **sdk:** Describe the caller's principal and plugin roles ([e4faa88](https://github.com/NeoTamia/NTPlatform/commit/e4faa887a264bee55c2c8d2aa8bb043f17770a27))
* **sdk:** Let plugins declare migrations and reach their database ([a0cbdb9](https://github.com/NeoTamia/NTPlatform/commit/a0cbdb934b1e8868abac0654d56a726c7af9257e))


### 🐛 Bug Fixes

* Address audit follow-ups ([b9cc841](https://github.com/NeoTamia/NTPlatform/commit/b9cc841fa01ca4c4703a9c36bc8459248044398a))
* Address audit follow-ups ([912c4b4](https://github.com/NeoTamia/NTPlatform/commit/912c4b463ca58040cc1c942202b6ed1eaee9efe0))
* Address the review of the plugin database ([c6b8cff](https://github.com/NeoTamia/NTPlatform/commit/c6b8cffbd42ae2145a1ffa71f07d151362ca86a2))
* **auth-better-auth:** Apply a plugin's denials after its grants ([cd0c9a4](https://github.com/NeoTamia/NTPlatform/commit/cd0c9a465b228e2fd1bec83df5d8ef65c17c9235))
* **auth-better-auth:** Close the Better Auth routes nobody needs ([39797c0](https://github.com/NeoTamia/NTPlatform/commit/39797c0940b1054f44e3d362a9e88367b588754d))
* **auth-better-auth:** Grant a plugin's roles on its own subjects only ([afd6074](https://github.com/NeoTamia/NTPlatform/commit/afd6074664126a966472370e1401b87922b8b48a))
* **cache:** Bound TTLs before anything is written ([1d251cf](https://github.com/NeoTamia/NTPlatform/commit/1d251cf51662b9ad82e7376eb7f2927ac6c40196))
* **cache:** Keep a value another version wrote since it was read ([fc925db](https://github.com/NeoTamia/NTPlatform/commit/fc925db8aeb36acac9b66adda8e51d8d60e36c12))
* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* **core:** A new version may not drop a service another plugin requires ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** A release that outlived its timeout is waited for once more, as documented ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** An interruption outside the waits leaves the next plugin untouched ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Apply the fourth review follow-ups ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Close is idempotent, register rejects a value that is not a definition ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Close the gaps found by the third review ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Make the plugin lifecycle safe under interruption and failure ([fad0431](https://github.com/NeoTamia/NTPlatform/commit/fad04319a9a75a52c567bfb31e3a53b92be7aae8))
* **core:** Never leak a plugin scope ([fad0431](https://github.com/NeoTamia/NTPlatform/commit/fad04319a9a75a52c567bfb31e3a53b92be7aae8))
* **core:** Never restart the previous version while the new one is still stopping ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Plugins and their finalizers run with the host runtime, never the caller's ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Plugins inherit only runtime References, never the host's services ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Reject an id that is not a string, keep suspendedBy across a replace ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **core:** Replace is no longer interruptible, and rolls back a version that would wait ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Replace resumes the plugins waiting for a replaced provider ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Show a tag that reads as data as Error ([c75a3b9](https://github.com/NeoTamia/NTPlatform/commit/c75a3b98d673c520937b80c460999e0855e6bab5))
* **core:** Track background cleanups beyond unregister, and wait for each one once ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **core:** Write an error among a log's fields as its type ([4d3a2db](https://github.com/NeoTamia/NTPlatform/commit/4d3a2db6e6bb2573327db51d6d93ff5598effb00))
* **http:** Address the review of the HTTP layer ([da07eb3](https://github.com/NeoTamia/NTPlatform/commit/da07eb342c0250db9213c4a4589e18b531f3f277))
* **http:** Address the second review of the HTTP layer ([561710d](https://github.com/NeoTamia/NTPlatform/commit/561710d8bc707c1faef53ca71014ea9ee0ebfa8c))
* **http:** Address the third review of the HTTP layer ([3b548bc](https://github.com/NeoTamia/NTPlatform/commit/3b548bca3346bbbdca54d51003d3cb0a3cbfae64))
* **http:** Fail an invalid deprecation with InvalidDeprecation ([ab99dfb](https://github.com/NeoTamia/NTPlatform/commit/ab99dfbaeed24efe6a0656beb5198dd906c60df8))
* **http:** Support strict Bun consumers without DOM types ([01dc405](https://github.com/NeoTamia/NTPlatform/commit/01dc405eefa8ab99c0d9394ab9bdf8ae5c20de20))
* **jobs:** Refuse a shared rate limit with two settings ([4dcc6e8](https://github.com/NeoTamia/NTPlatform/commit/4dcc6e883c92678b6a60f2ac431582f83f8cd15c))
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* **sdk:** Keep the id pattern in the JSON Schema, refuse encoded or control characters in paths ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **sdk:** Manifest paths must stay inside the package, unknown keys and long ids are refused ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* **sdk:** Refuse cache tags that are not an array and ill-formed strings ([a94b079](https://github.com/NeoTamia/NTPlatform/commit/a94b0794e6bd236af7ebd37ec9d5a663db9d3534))


### 📚 Documentation

* **jobs:** Say when BullMQ cancels a failed flow's siblings ([ac82ec9](https://github.com/NeoTamia/NTPlatform/commit/ac82ec9f1662b521d7d6aed370d7c53aaea7ec74))
* Say how a plugin explains a failure ([c41399c](https://github.com/NeoTamia/NTPlatform/commit/c41399c0d168006798daf36fd0b353e80e93ea02))
* **sdk:** Change the key when a cached value's schema changes ([f4a63cd](https://github.com/NeoTamia/NTPlatform/commit/f4a63cd050a4105e887de2ebec2465f70d67e54d))
* **sdk:** Report a job waiting for its backoff as delayed ([31fb706](https://github.com/NeoTamia/NTPlatform/commit/31fb706fab17926e8caff6cfc6d4ad75b730ae5f))
* **sdk:** Say what the cache's isolation protects from ([573e6bb](https://github.com/NeoTamia/NTPlatform/commit/573e6bb73bce103017201df1409affc47ad6a39a))


### 🧪 Tests

* **sdk:** Cover defineJob, flow keys and the services work requires ([ac53522](https://github.com/NeoTamia/NTPlatform/commit/ac53522af99ff15eee1a29517bf688191bfe41f8))


### 🔧 Build System

* Add Effect 4 to the catalog and the new packages to Docker and Release Please ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))


### 👷 Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))
