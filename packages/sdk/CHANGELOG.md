# Changelog

## 0.1.0 (2026-12-26)


### ⚠ BREAKING CHANGES

* **core:** ReplaceFailed reports a reason and whether the previous version restarted
* **core:** PluginStatus.error is replaced by failure { reason, message }, and the new waiting state reports waitingFor.

### ✨ Features

* Add the plugin runtime ([63af5bc](https://github.com/NeoTamia/NTPlatform/commit/63af5bcfda31e7506c6bbae5374b30139c9b931c))
* Add the plugin runtime ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **core:** Add the plugin manager ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **core:** ReplaceFailed reports a reason and whether the previous version restarted ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))
* Give each plugin its own database schema and migrations ([4d935be](https://github.com/NeoTamia/NTPlatform/commit/4d935be6ca3b3696d91df4b55f66e1e35aba8ff6))
* **http:** Add the HTTP layer and turn the API into a playground host ([fde4863](https://github.com/NeoTamia/NTPlatform/commit/fde48633fb6b82195237c1f6e376e291f3e5be6b))
* **sdk:** Add definePlugin with services between plugins ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))
* **sdk:** Add the plugin manifest schema shared by the loader and the dashboard ([b4e20be](https://github.com/NeoTamia/NTPlatform/commit/b4e20bed66072c356258f409ea26f1e385024b29))
* **sdk:** Let plugins declare migrations and reach their database ([a0cbdb9](https://github.com/NeoTamia/NTPlatform/commit/a0cbdb934b1e8868abac0654d56a726c7af9257e))


### 🐛 Bug Fixes

* Address the review of the plugin database ([c6b8cff](https://github.com/NeoTamia/NTPlatform/commit/c6b8cffbd42ae2145a1ffa71f07d151362ca86a2))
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
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* **sdk:** Keep the id pattern in the JSON Schema, refuse encoded or control characters in paths ([5464625](https://github.com/NeoTamia/NTPlatform/commit/54646259e8e6311015e02d744ce3901e65213a33))
* **sdk:** Manifest paths must stay inside the package, unknown keys and long ids are refused ([ca6c14d](https://github.com/NeoTamia/NTPlatform/commit/ca6c14d7890cf4115df88b7686db29d46600c21d))


### 📚 Documentation

* Say how a plugin explains a failure ([c41399c](https://github.com/NeoTamia/NTPlatform/commit/c41399c0d168006798daf36fd0b353e80e93ea02))


### 🔧 Build System

* Add Effect 4 to the catalog and the new packages to Docker and Release Please ([96ff86a](https://github.com/NeoTamia/NTPlatform/commit/96ff86aff8b94f6ca076c5eb13ec6a87f312fa27))


### 👷 Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))
