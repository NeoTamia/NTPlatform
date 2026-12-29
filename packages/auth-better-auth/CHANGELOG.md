# Changelog

## 0.1.0 (2026-12-29)


### ✨ Features

* **auth-better-auth:** Add accounts, sessions and roles ([6c99c0a](https://github.com/NeoTamia/NTPlatform/commit/6c99c0ac3a6781ebb455f52865582208a68399f1))
* **auth-better-auth:** Disable accounts, revoke sessions, set passwords ([2831e26](https://github.com/NeoTamia/NTPlatform/commit/2831e2640c8ac1862b940f3eabb811ec5fb919f3))
* **auth-better-auth:** Limit sign-ins and password changes per account ([b828b67](https://github.com/NeoTamia/NTPlatform/commit/b828b67a25b8c693af65fa29a87cb0d5346d726c))
* **auth:** Add the Better Auth backend behind the RequestAbilities port ([5a40c18](https://github.com/NeoTamia/NTPlatform/commit/5a40c18dd8fa92d0d2fd6f0b840a2d32ab777a4d))


### 🐛 Bug Fixes

* **auth-better-auth:** Apply a plugin's denials after its grants ([cd0c9a4](https://github.com/NeoTamia/NTPlatform/commit/cd0c9a465b228e2fd1bec83df5d8ef65c17c9235))
* **auth-better-auth:** Check the base URL on its parsed form ([be858a5](https://github.com/NeoTamia/NTPlatform/commit/be858a55a6a713898199d1d99c27dc2f53b5e4bd))
* **auth-better-auth:** Close the Better Auth routes nobody needs ([39797c0](https://github.com/NeoTamia/NTPlatform/commit/39797c0940b1054f44e3d362a9e88367b588754d))
* **auth-better-auth:** Create the first administrator in one transaction ([f269034](https://github.com/NeoTamia/NTPlatform/commit/f269034a869ecd920c932315241c0666f57935de))
* **auth-better-auth:** Grant a plugin's roles on its own subjects only ([afd6074](https://github.com/NeoTamia/NTPlatform/commit/afd6074664126a966472370e1401b87922b8b48a))
* **auth-better-auth:** Log Better Auth's lines as fixed events ([bcd4790](https://github.com/NeoTamia/NTPlatform/commit/bcd479030dc553b32c35bf6bc458c2491c7e1e85))
* **auth-better-auth:** Log the plugin roles a sync rewrites ([4a9e205](https://github.com/NeoTamia/NTPlatform/commit/4a9e205e61868e314075edcfd64536c0abbab048))
* **auth-better-auth:** Name the HTTPS session cookie __Host- ([00cf3c1](https://github.com/NeoTamia/NTPlatform/commit/00cf3c17fb222414e3fd968e60cebfd0751ba606))
* **auth-better-auth:** Rate limit per client address ([528a3f7](https://github.com/NeoTamia/NTPlatform/commit/528a3f7735ef223d6605eb2974cd6e01c4338c60))
* **auth-better-auth:** Refuse Origin null on state-changing requests ([973acd9](https://github.com/NeoTamia/NTPlatform/commit/973acd94ad6c4de31df397c05dfe790c62f670d8))
* **auth-better-auth:** Refuse sessions created under old credentials ([f826e26](https://github.com/NeoTamia/NTPlatform/commit/f826e266aa8667e2e4b18a81f1947bc91aab91a5))
* **auth-better-auth:** Refuse the sessions of a disabled account ([0645fb8](https://github.com/NeoTamia/NTPlatform/commit/0645fb85e9db3cbbee17988b523bd85da3ab8432))
* **auth-better-auth:** Sign other sessions out on a password change ([8394eab](https://github.com/NeoTamia/NTPlatform/commit/8394eab87036b989f50677cce0e7a1d271aec676))
* **auth-better-auth:** Take the rightmost hop when every hop is trusted ([474ddfe](https://github.com/NeoTamia/NTPlatform/commit/474ddfe646e68fca2e64e48c5b08d0e7e1fa1673))
* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* Close review findings on cleanup and claim races ([83f5697](https://github.com/NeoTamia/NTPlatform/commit/83f56978db9f772ff9c3dd807ffb76f6ddb4b3be))
* **core:** End a subject's contest when its claimant goes ([76406c0](https://github.com/NeoTamia/NTPlatform/commit/76406c0faff009ca7672e18e84dec81fe3c18035))
* **core:** Refuse a plugin for every subject it contests, not the first ([0807d3a](https://github.com/NeoTamia/NTPlatform/commit/0807d3abdca5fbd85429245e7ad20eded5d186a8))
* **core:** Settle subject conflicts by record, not by discovery order ([f690bae](https://github.com/NeoTamia/NTPlatform/commit/f690bae0f349de3c55b284d4c31c5d682e24f488))


### ⚡ Performance Improvements

* **auth-better-auth:** Keep a user's role rules a few seconds ([66c8e60](https://github.com/NeoTamia/NTPlatform/commit/66c8e6029d16bf157e84542f5bd19ca00aef157d))


### 📚 Documentation

* **auth-better-auth:** Say that a plugin's code owns its roles ([1189eb0](https://github.com/NeoTamia/NTPlatform/commit/1189eb0b2c3a9ed3b4d11bd50e9ac4c7ec25f3a5))
* **auth-better-auth:** Say when a session stops counting ([71c795b](https://github.com/NeoTamia/NTPlatform/commit/71c795b049e283d67f280723275ed18df1f27873))
* **auth-better-auth:** Say who installs Better Auth, and how to drop it ([70ba5ca](https://github.com/NeoTamia/NTPlatform/commit/70ba5ca402ea8fb1ddc252e211970e9755e9f5c0))


### 🧪 Tests

* **auth-better-auth:** Check the base URL in linear time ([637502f](https://github.com/NeoTamia/NTPlatform/commit/637502fb290ad097fbb5de516325b3753de0412d))


### 🔧 Build System

* **api:** Install Better Auth in the image only when chosen ([0c1a258](https://github.com/NeoTamia/NTPlatform/commit/0c1a258138be367ef28a149e1210114f344b9acc))
* **auth-better-auth:** Declare the dashboard layer's optional peers ([14f566e](https://github.com/NeoTamia/NTPlatform/commit/14f566e34f0c0a89a9ee3762d763f502b63b30a0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-database bumped to 0.1.0
    * @neotamia/ntplatform-http bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
  * devDependencies
    * @neotamia/ntplatform-core bumped to 0.1.0
