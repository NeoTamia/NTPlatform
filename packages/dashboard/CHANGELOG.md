# Changelog

## 0.1.0 (2026-12-29)


### ✨ Features

* Add the dashboard layer and make apps/web a thin host ([a763ce9](https://github.com/NeoTamia/NTPlatform/commit/a763ce9b73c2466bd42f4254208d0f9d61f50035))
* Add the dashboard layer and make apps/web a thin host ([c95364e](https://github.com/NeoTamia/NTPlatform/commit/c95364edbd225b9c187c61b55a05e0b7d7945ef1))
* **api-client:** Call the admin API with a typed Eden client ([6ea8612](https://github.com/NeoTamia/NTPlatform/commit/6ea86122d7c6e26189c30907ae971bcb8dee4ec3))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))
* **core:** Retry the plugins whose failure may pass, periodically ([42ed7b5](https://github.com/NeoTamia/NTPlatform/commit/42ed7b5cbb7ef2cc8c371b2693fb5f099dee9ca1))
* **dashboard:** List the packages the host could not load ([6f965c3](https://github.com/NeoTamia/NTPlatform/commit/6f965c3210b9a90d0cc3240da23ad6b525d7939c))
* **dashboard:** Send the session cookie when a layer signs in ([68073a8](https://github.com/NeoTamia/NTPlatform/commit/68073a870aa79974d4cdbcccda77796d2cbf124a))
* **dashboard:** Show the API versions a plugin mounted ([831e1a1](https://github.com/NeoTamia/NTPlatform/commit/831e1a16b858072bb9757da058b7d755cc9f7077))
* **dashboard:** Show the failures the host retries as a retry ([298d82c](https://github.com/NeoTamia/NTPlatform/commit/298d82cfc9ca8929d32bfbdc3e1416adf4f9898b))
* **dashboard:** Typed Eden admin client and API versions on the Plugins page ([c0635ef](https://github.com/NeoTamia/NTPlatform/commit/c0635ef6c76408e2cdc1487498406d4ab1cb4ffb))
* Expose the plugin loader's failures in the admin API and the dashboard ([5d74c80](https://github.com/NeoTamia/NTPlatform/commit/5d74c803d8755c782f3629a8d32ec2bf92321a24))
* **http:** Add the HTTP layer and turn the API into a playground host ([fde4863](https://github.com/NeoTamia/NTPlatform/commit/fde48633fb6b82195237c1f6e376e291f3e5be6b))
* Load the host's plugins with the loader, and retry transient failures ([efb5b50](https://github.com/NeoTamia/NTPlatform/commit/efb5b5027c30bb1752aa607c79d7a6ab6dc33ef0))
* Say whether a failed package still has an installed plugin ([e66b737](https://github.com/NeoTamia/NTPlatform/commit/e66b737bf3e27a4174741ccec7816eecaf318642))


### 🐛 Bug Fixes

* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* **dashboard:** Address the review of the dashboard layer ([a88e375](https://github.com/NeoTamia/NTPlatform/commit/a88e375a7ad65c41354a9830f8407b57cf6d6623))
* **dashboard:** Close the gaps found by the second review ([42ddd7a](https://github.com/NeoTamia/NTPlatform/commit/42ddd7ad0ea3d195ea6b832b8c3075ab2c59e80b))
* **dashboard:** Close the gaps found by the third review ([a5a9155](https://github.com/NeoTamia/NTPlatform/commit/a5a9155761f55424a5814b4631193a6a6339cc58))
* **dashboard:** Keep Eden's response types in the plugins client ([f761823](https://github.com/NeoTamia/NTPlatform/commit/f76182398d97d07b716ca06ba8558e3b8a7a9f78))
* **dashboard:** Key each package row uniquely ([ea9f720](https://github.com/NeoTamia/NTPlatform/commit/ea9f720e43d6f5271578ec1abd7d092c05c3dddf))
* **dashboard:** Name the packages section once ([b8ea095](https://github.com/NeoTamia/NTPlatform/commit/b8ea0952e3e5ee973ef70d2f8122dafad67388cb))
* **dashboard:** Resolve a relative API base URL against the page ([8ca5efc](https://github.com/NeoTamia/NTPlatform/commit/8ca5efc5996ec82639a6a467ace10bd37f23bd59))
* **dashboard:** Resolve only a path against the page's origin ([8549f78](https://github.com/NeoTamia/NTPlatform/commit/8549f78d4eeac0d9cace565f31b6d1a70305be75))
* **dashboard:** Say the list is what the host saw last ([a56ef2d](https://github.com/NeoTamia/NTPlatform/commit/a56ef2dde60f9affb7a51327035442abd44f4e68))
* **dashboard:** Share Nuxt UI and Tailwind CSS with the host ([1b5ee96](https://github.com/NeoTamia/NTPlatform/commit/1b5ee962aefcf558cd68adb93f65a704d5d4d890))
* **dashboard:** Share Nuxt UI and Tailwind CSS with the host ([b359ddc](https://github.com/NeoTamia/NTPlatform/commit/b359ddc6d5f2e711123d486da4aa64699da53b35))
* **dashboard:** Show a failure by its reason and error type ([2605cf7](https://github.com/NeoTamia/NTPlatform/commit/2605cf7510d1d54efbdca329ec7176e73874b3bf))
* **dashboard:** Show the host's failure message again ([4590e58](https://github.com/NeoTamia/NTPlatform/commit/4590e58453317cb70a5e1405eca357bebcb0f371))
* **dashboard:** Tell a deprecation announced for later ([da069bc](https://github.com/NeoTamia/NTPlatform/commit/da069bc6ea01c9c289d2ac0c1e387bcd326adba4))
* **dashboard:** Tell a failed upgrade from a package that never loaded ([28da996](https://github.com/NeoTamia/NTPlatform/commit/28da9965b94ca650550a1e482d7a08c12ef77966))
* **http:** Address the second review of the HTTP layer ([561710d](https://github.com/NeoTamia/NTPlatform/commit/561710d8bc707c1faef53ca71014ea9ee0ebfa8c))
* **http:** Address the third review of the HTTP layer ([3b548bc](https://github.com/NeoTamia/NTPlatform/commit/3b548bca3346bbbdca54d51003d3cb0a3cbfae64))
* Keep a plugin's error text out of logs and the admin status ([a740f58](https://github.com/NeoTamia/NTPlatform/commit/a740f580eaf17a640038ac4105f37c2328182e29))
* Mark a failure whose message is the host's own ([f1c5014](https://github.com/NeoTamia/NTPlatform/commit/f1c5014496fb55591b02ed798a93faa7de0c86ff))
* **release:** Share runtime dependencies with npm consumers ([43c8d67](https://github.com/NeoTamia/NTPlatform/commit/43c8d67bbc208a3a9f83cc4ccd100fec2a216904))


### 📚 Documentation

* **dashboard:** Describe the Eden client and the version badges ([33812f0](https://github.com/NeoTamia/NTPlatform/commit/33812f0b9e934c125e06717f0dd4b3f7880130fe))
* **dashboard:** Say that the retry label assumes retryFailedPlugins ([2349a44](https://github.com/NeoTamia/NTPlatform/commit/2349a442f716e5f732a7b15b88d198a506d35a71))


### 🧪 Tests

* **dashboard:** Cover the stricter plugin manifest in layer discovery ([4858fff](https://github.com/NeoTamia/NTPlatform/commit/4858fff262fd76b0c98515f1407bfc8d2a812292))
* **web:** Run the e2e tests against the production build ([b33d7af](https://github.com/NeoTamia/NTPlatform/commit/b33d7af1f29013dad15d34ac13ca90d00e724d91))


### 👷 Continuous Integration

* **release:** Publish NTPlatform packages to npm with Release Please ([93ade6d](https://github.com/NeoTamia/NTPlatform/commit/93ade6d371fd63b3b1778b57b3064b9778811ff1))
* **release:** Publish NTPlatform packages to npm with Release Please ([f465594](https://github.com/NeoTamia/NTPlatform/commit/f46559413d86e05ce778584436e63793c94bf58d))
* Run nuxt typecheck after its build in the same package ([72e80b9](https://github.com/NeoTamia/NTPlatform/commit/72e80b95be17770993958e8b45289431cb7c651d))
* Run nuxt typecheck after its build in the same package ([b90cf45](https://github.com/NeoTamia/NTPlatform/commit/b90cf4580613afe027ea8f46746f97c4ec78107c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-api-client bumped to 0.1.0
    * @neotamia/ntplatform-contracts bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
