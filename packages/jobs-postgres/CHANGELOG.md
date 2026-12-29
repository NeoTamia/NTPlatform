# Changelog

## 0.1.0 (2026-12-29)


### ✨ Features

* Add the Jobs port with PostgreSQL and BullMQ backends ([acedb1d](https://github.com/NeoTamia/NTPlatform/commit/acedb1d05c3552d1bce11dc4620216c01319d5fb))
* **jobs-postgres:** Add the PostgreSQL jobs backend ([6153b6b](https://github.com/NeoTamia/NTPlatform/commit/6153b6b7149b3de46aef94a0a3e9fd2f5860612e))


### 🐛 Bug Fixes

* Address audit follow-ups ([b9cc841](https://github.com/NeoTamia/NTPlatform/commit/b9cc841fa01ca4c4703a9c36bc8459248044398a))
* Address audit follow-ups ([912c4b4](https://github.com/NeoTamia/NTPlatform/commit/912c4b463ca58040cc1c942202b6ed1eaee9efe0))
* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* Close review findings on cleanup and claim races ([83f5697](https://github.com/NeoTamia/NTPlatform/commit/83f56978db9f772ff9c3dd807ffb76f6ddb4b3be))
* **jobs-postgres:** Date a rate limit window when its jobs start ([4a2b7c1](https://github.com/NeoTamia/NTPlatform/commit/4a2b7c1a6489e1c966e0702721cb0b0a23b71881))
* **jobs-postgres:** Drop lost leases and harden flows and retention ([b5570fe](https://github.com/NeoTamia/NTPlatform/commit/b5570fe838751db279b6077848c5c925ea5d53a9))
* **jobs-postgres:** Keep unfinished flows out of retention ([6cc58c4](https://github.com/NeoTamia/NTPlatform/commit/6cc58c4786fa05c8249e6fbe47080330e174c81d))
* **jobs-postgres:** Keep unfinished flows out of retention ([b5b3834](https://github.com/NeoTamia/NTPlatform/commit/b5b38343e7aa7a962c1946218513c985f78a8ab5))
* **jobs-postgres:** Record the migrations next to the host's ([1326e88](https://github.com/NeoTamia/NTPlatform/commit/1326e886f5d988841066946cee7b53e85c62eda9))
* **jobs:** Interrupt a holder cut from its backend before its lease ends ([782b5f1](https://github.com/NeoTamia/NTPlatform/commit/782b5f103a5c9a14de10ee24ac072dca5e783391))
* **jobs:** Log a silently lost lease, not a failed attempt ([2fc80ef](https://github.com/NeoTamia/NTPlatform/commit/2fc80ef77659cbbbbf1ffa2af4e46cb92d643332))
* **jobs:** Refuse a shared rate limit with two settings ([4dcc6e8](https://github.com/NeoTamia/NTPlatform/commit/4dcc6e883c92678b6a60f2ac431582f83f8cd15c))


### 📚 Documentation

* Document the image's backends and the jobs limits ([815f34d](https://github.com/NeoTamia/NTPlatform/commit/815f34d785211ae742cb689351462d13f807a4fd))
* Document the jobs port and its backends ([5359ff3](https://github.com/NeoTamia/NTPlatform/commit/5359ff39d6fb0b70a98a6633e5ad03a91da50ea6))
* **jobs:** Say when BullMQ cancels a failed flow's siblings ([ac82ec9](https://github.com/NeoTamia/NTPlatform/commit/ac82ec9f1662b521d7d6aed370d7c53aaea7ec74))


### 🧪 Tests

* Clean up audit follow-up fixtures ([e904a1b](https://github.com/NeoTamia/NTPlatform/commit/e904a1bf3dc979b340b15c8997618fb5341c53b1))
* **jobs-postgres:** Cover completed roots and fresh descendants ([d6105a6](https://github.com/NeoTamia/NTPlatform/commit/d6105a646c6e45048aeb5adfb705b50099548176))
* **jobs-postgres:** Prove one host purges at a time ([c8e49b7](https://github.com/NeoTamia/NTPlatform/commit/c8e49b71959b28fb85497016875dbb87a7d9e719))
* **test-utils:** Cover crashes, several hosts and lost leases ([16bfa2f](https://github.com/NeoTamia/NTPlatform/commit/16bfa2f9ef3c8776010ff82f02bf6cb080f8f122))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-core bumped to 0.1.0
    * @neotamia/ntplatform-database bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
