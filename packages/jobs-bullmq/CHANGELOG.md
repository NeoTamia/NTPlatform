# Changelog

## 0.1.0 (2026-12-29)


### ✨ Features

* Add the Jobs port with PostgreSQL and BullMQ backends ([acedb1d](https://github.com/NeoTamia/NTPlatform/commit/acedb1d05c3552d1bce11dc4620216c01319d5fb))
* **jobs-bullmq:** Add the BullMQ jobs backend ([49f5e1c](https://github.com/NeoTamia/NTPlatform/commit/49f5e1ccdb1e40983abf1cc3c5937338d8de9c1b))


### 🐛 Bug Fixes

* Address audit follow-ups ([b9cc841](https://github.com/NeoTamia/NTPlatform/commit/b9cc841fa01ca4c4703a9c36bc8459248044398a))
* Address audit follow-ups ([912c4b4](https://github.com/NeoTamia/NTPlatform/commit/912c4b463ca58040cc1c942202b6ed1eaee9efe0))
* Close audit reliability gaps ([6ac8b8b](https://github.com/NeoTamia/NTPlatform/commit/6ac8b8bcfb1e2a4f8d17ac37cb195425b7564a96))
* Close audit reliability gaps ([d27978d](https://github.com/NeoTamia/NTPlatform/commit/d27978da235cda4f54fa28e74f0506c487c77696))
* **jobs-bullmq:** Count every rate limit on its key ([ba2da45](https://github.com/NeoTamia/NTPlatform/commit/ba2da459746c3048dba12379cce90d22b05bb85a))
* **jobs-bullmq:** Drop lost locks and bound the shutdown ([2dc774d](https://github.com/NeoTamia/NTPlatform/commit/2dc774debcbebf38eb51b275328a8ae9c698c7f2))
* **jobs-bullmq:** Let BullMQ keep a re-added flow ([c87c214](https://github.com/NeoTamia/NTPlatform/commit/c87c21420f591e6b762da53d7de1c5e3878c5191))
* **jobs:** Interrupt a holder cut from its backend before its lease ends ([782b5f1](https://github.com/NeoTamia/NTPlatform/commit/782b5f103a5c9a14de10ee24ac072dca5e783391))
* **jobs:** Log a silently lost lease, not a failed attempt ([2fc80ef](https://github.com/NeoTamia/NTPlatform/commit/2fc80ef77659cbbbbf1ffa2af4e46cb92d643332))
* **jobs:** Refuse a shared rate limit with two settings ([4dcc6e8](https://github.com/NeoTamia/NTPlatform/commit/4dcc6e883c92678b6a60f2ac431582f83f8cd15c))


### 📚 Documentation

* Document the jobs port and its backends ([5359ff3](https://github.com/NeoTamia/NTPlatform/commit/5359ff39d6fb0b70a98a6633e5ad03a91da50ea6))
* **jobs:** Say when BullMQ cancels a failed flow's siblings ([ac82ec9](https://github.com/NeoTamia/NTPlatform/commit/ac82ec9f1662b521d7d6aed370d7c53aaea7ec74))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @neotamia/ntplatform-core bumped to 0.1.0
    * @neotamia/ntplatform-sdk bumped to 0.1.0
