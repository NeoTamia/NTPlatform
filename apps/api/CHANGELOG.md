# Changelog

## 0.1.0 (2026-12-26)


### ✨ Features

* **api:** Load the plugins with the plugin loader ([da8fa4a](https://github.com/NeoTamia/NTPlatform/commit/da8fa4a386e4db0dc887a6a7d7a20ee22c5d238c))
* **api:** Show the loader's failures in the admin API ([d73cea8](https://github.com/NeoTamia/NTPlatform/commit/d73cea81ccebe39b4157ed9913009b74bf1faad9))
* Expose the plugin loader's failures in the admin API and the dashboard ([5d74c80](https://github.com/NeoTamia/NTPlatform/commit/5d74c803d8755c782f3629a8d32ec2bf92321a24))
* **http:** Add the HTTP layer and turn the API into a playground host ([fde4863](https://github.com/NeoTamia/NTPlatform/commit/fde48633fb6b82195237c1f6e376e291f3e5be6b))
* **http:** Add the HTTP layer and turn the API into a playground host ([5d0cb58](https://github.com/NeoTamia/NTPlatform/commit/5d0cb582cb41599125891f9b7d066423f3bc975a))
* **http:** Reload a plugin's code through the admin API ([bec2f14](https://github.com/NeoTamia/NTPlatform/commit/bec2f14c812cdca99c70c03ce0ad974426390a43))
* Load the host's plugins with the loader, and retry transient failures ([efb5b50](https://github.com/NeoTamia/NTPlatform/commit/efb5b5027c30bb1752aa607c79d7a6ab6dc33ef0))
* Say whether a failed package still has an installed plugin ([e66b737](https://github.com/NeoTamia/NTPlatform/commit/e66b737bf3e27a4174741ccec7816eecaf318642))


### 🐛 Bug Fixes

* **api:** Apply the plugin development defaults only in development ([aef1932](https://github.com/NeoTamia/NTPlatform/commit/aef19321a395199214c6439e353ad40f3738c564))
* **api:** Bound the wait for the watcher when the host stops ([4c329f0](https://github.com/NeoTamia/NTPlatform/commit/4c329f0e16a4383f80ff1d76db90734ff1c04ee7))
* **api:** Halt the plugin manager first when the host stops ([7ef27bc](https://github.com/NeoTamia/NTPlatform/commit/7ef27bcbf655a4a8067798f638426cf0b6273b44))
* **api:** Log startup and watcher failures by errorType ([4553677](https://github.com/NeoTamia/NTPlatform/commit/45536772d748c168bea3be8c4a2ecc26b74c334e))
* Bound the host shutdown and cancel the migrations it meets ([17131f2](https://github.com/NeoTamia/NTPlatform/commit/17131f26da18cabe0c35b1e59436fbaee4be931c))
* **core:** Keep the retry delay a number, and the interval above zero ([3534a43](https://github.com/NeoTamia/NTPlatform/commit/3534a4336534bd84ed234272a466f0ef5002332a))
* **core:** Start nothing from retryFailed while the plugins stop ([1ff7443](https://github.com/NeoTamia/NTPlatform/commit/1ff74434260436e8c990cd93212d17c4dc9991cf))
* **core:** Stop reloading a plugin that rewrites its package.json ([6b5ad39](https://github.com/NeoTamia/NTPlatform/commit/6b5ad39f1aadcbd4857c7583558410965ad6de35))
* **core:** Watch for a plugins directory that does not exist yet ([daf582d](https://github.com/NeoTamia/NTPlatform/commit/daf582d65a4317aacfba3d70593f21a02824f3f6))
* **http:** Address the review of the HTTP layer ([da07eb3](https://github.com/NeoTamia/NTPlatform/commit/da07eb342c0250db9213c4a4589e18b531f3f277))
* **http:** Address the second review of the HTTP layer ([561710d](https://github.com/NeoTamia/NTPlatform/commit/561710d8bc707c1faef53ca71014ea9ee0ebfa8c))
* **http:** Address the third review of the HTTP layer ([3b548bc](https://github.com/NeoTamia/NTPlatform/commit/3b548bca3346bbbdca54d51003d3cb0a3cbfae64))
* **http:** Cut a failed plugin stream without a runtime report ([043c2c8](https://github.com/NeoTamia/NTPlatform/commit/043c2c88c3ded3cc98aeb7b3794bb3f4533e6b9c))
* **http:** Never hand a plugin's stream error to the runtime ([02c388a](https://github.com/NeoTamia/NTPlatform/commit/02c388a68f395a1c836b2ec4c2a3009ab9ba313b))
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* Mark a failure whose message is the host's own ([f1c5014](https://github.com/NeoTamia/NTPlatform/commit/f1c5014496fb55591b02ed798a93faa7de0c86ff))
* **release:** Share runtime dependencies with npm consumers ([43c8d67](https://github.com/NeoTamia/NTPlatform/commit/43c8d67bbc208a3a9f83cc4ccd100fec2a216904))


### 📚 Documentation

* **api:** Say that the process exit cuts background releases ([0a2146f](https://github.com/NeoTamia/NTPlatform/commit/0a2146fc62615f3959c6d3032d5df579c7321aed))


### ♻️ Code Refactoring

* **api:** Listen with Bun's longest idle timeout ([dd02c02](https://github.com/NeoTamia/NTPlatform/commit/dd02c027eb1d0092698ab65c0b3f93b1900d3a4c))


### 🧪 Tests

* **api:** Check that a package off the allowlist runs no code ([33880b1](https://github.com/NeoTamia/NTPlatform/commit/33880b14555d186eb51392ba111ac14dd98da57d))
* **api:** Keep a plugin's error text out of logs and admin API ([c6f52ce](https://github.com/NeoTamia/NTPlatform/commit/c6f52ced0aac79d56670c34b2740bc18eebc9cf4))
* **http:** Cover the error handler outside the runner ([1b57363](https://github.com/NeoTamia/NTPlatform/commit/1b5736328c448f8ce8bfdeb637514f25c0f8984b))


### 👷 Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-core bumped to 0.1.0
    * @neotamia/ntplatform-database bumped to 0.1.0
    * @neotamia/ntplatform-http bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
